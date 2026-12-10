import Config from "../config";
import { getContentApp } from "../content/app";
import { CONTENT_EVENTS } from "../content/app/events";
import type { LocalDetectStatusResponse } from "../messageTypes";
import { refreshMinimumDuration } from "../content/segmentVisibility";
import { contentState } from "../content/state";
import { ActionType, Category, CategorySkipOption, SegmentUUID, SponsorSourceType, SponsorTime } from "../types";
import Utils from "../utils";
import { addCleanupListener } from "../utils/cleanup";
import { generateUserID } from "../utils/setup";
import { getCid, getVideo, getVideoID } from "../utils/video";
import { getLocalDetectBridge, validateLocalDetectResult } from "./bridge";
import { dismissedRangesFor, withDismissedRanges } from "./dismissed";
import { gateVerdict, hasServerRanges, nextServerLookup, samePagePath, ServerLookup } from "./gate";
import { knownRanges, LocalModelIdentity, mergeLocalModelSegments } from "./merge";
import { isLocalModelSegment, localModelCategoryOption } from "./policy";
import type { LocalDetectGate, LocalDetectStatus } from "./types";

const utils = new Utils();

let publishSegments: (source: string) => void = () => undefined;
let detachBridge: (() => void) | null = null;
/** Latest raw "result"; validated against the current video on every use. */
let latestResult: unknown = null;
let latestStatus: LocalDetectStatus | null = null;
let identityCid: string | null = null;
let identities: LocalModelIdentity[] = [];
let nextSeq = 1;
let publishedSignature = "[]";
let serverLookup: ServerLookup = "pending";
/** The address when BSB last adopted or confirmed its video: the page `serverLookup` is about. */
let lookupPageUrl = location.href;

function roundTime(time: number): number {
    return Math.round((time + Number.EPSILON) * 1000) / 1000;
}

function modelSegmentsFor(base: readonly SponsorTime[]): SponsorTime[] {
    if (!Config.config.enableLocalDetect || latestResult === null) return [];
    const cid = getVideoID() ? getCid() : null;
    const video = getVideo();
    const result = validateLocalDetectResult(latestResult, { cid, href: location.href, videoDuration: video?.duration ?? 0 });
    if (!result || !cid) return [];
    if (identityCid !== cid) {
        identityCid = cid;
        identities = [];
        nextSeq = 1;
    }

    const covered = knownRanges([...(contentState.rawSegments ?? []), ...base, ...contentState.sponsorTimesSubmitting],
        dismissedRangesFor(Config.local.localDetectDismissed, cid));

    const merged = mergeLocalModelSegments({
        cid,
        duration: video && Number.isFinite(video.duration) && video.duration > 0 ? video.duration : result.duration,
        model: result.segments.filter(segment => localModelCategoryOption(segment.category,
            utils.getCategorySelection(segment.category).option, Config.config) !== CategorySkipOption.Disabled),
        covered,
        identities,
        nextSeq,
    });
    identities = merged.identities;
    nextSeq = merged.nextSeq;

    const segments: SponsorTime[] = merged.segments.map(segment => ({
        cid,
        UUID: segment.uuid as SegmentUUID,
        segment: [roundTime(segment.start), roundTime(segment.end)],
        category: segment.category as Category,
        actionType: ActionType.Skip,
        source: SponsorSourceType.LocalModel,
        localModel: { confidence: segment.confidence, fullVideoGuard: segment.fullVideoGuard },
    }));
    refreshMinimumDuration(segments, Config.config.minDuration);
    return segments;
}

/**
 * Replaces the model segments in `segments` with a fresh merge against everything else BSB
 * knows for this cid. Every writer of `contentState.sponsorTimes` calls this before publishing.
 */
export function applyLocalModelSegments(segments: readonly SponsorTime[]): SponsorTime[] {
    const base = segments.filter(segment => !isLocalModelSegment(segment));
    const model = modelSegmentsFor(base);
    publishedSignature = JSON.stringify(model.map(({ UUID, segment, category, hidden, localModel }) =>
        [UUID, segment, category, hidden, localModel?.fullVideoGuard]));
    return model.length > 0 ? [...base, ...model] : base;
}

function refresh(reason: string): void {
    if (!getVideoID() || (!Config.config.enableLocalDetect && publishedSignature === "[]")) return;
    const previous = publishedSignature;
    const next = applyLocalModelSegments(contentState.sponsorTimes ?? []);
    if (publishedSignature === previous) return;
    contentState.sponsorTimes = next;
    publishSegments(`localDetect.${reason}`);
}

function requestState(): void {
    if (detachBridge) getLocalDetectBridge().dispatchEvent(new Event("request-state"));
}

/** Tells the detector whether it may analyse; it starts nothing for a page without an "allow". */
function emitGate(): void {
    if (!detachBridge) return;
    // The site rewrites the address of the page in place; the lookup is still about that page.
    if (samePagePath(lookupPageUrl, location.href)) lookupPageUrl = location.href;
    const skipIfServerSegments = Config.config.localDetectSkipIfServerSegments;
    const detail: LocalDetectGate = {
        // Without the option nothing depends on the lookup, so the verdict holds for any page.
        pageUrl: skipIfServerSegments ? lookupPageUrl : location.href,
        verdict: gateVerdict(skipIfServerSegments, serverLookup),
    };
    getLocalDetectBridge().dispatchEvent(new CustomEvent("gate", { detail }));
}

/** Called when a segment lookup for the current video finished, whatever its outcome. */
export function noteServerLookup(status: number, serverSegments: readonly SponsorTime[]): void {
    const next = nextServerLookup(serverLookup, status, hasServerRanges(serverSegments));
    if (next === serverLookup) return;
    serverLookup = next;
    emitGate();
}

function syncBridge(): void {
    if (!Config.config.enableLocalDetect) {
        detachBridge?.();
        detachBridge = null;
        latestResult = null;
        latestStatus = null;
        return;
    }
    if (detachBridge) return;

    const bridge = getLocalDetectBridge();
    const onResult = (event: Event) => {
        latestResult = (event as CustomEvent<unknown>).detail ?? null;
        refresh("result");
    };
    const onStatus = (event: Event) => {
        latestStatus = (event as CustomEvent<LocalDetectStatus>).detail ?? null;
    };
    bridge.addEventListener("result", onResult);
    bridge.addEventListener("status", onStatus);
    bridge.addEventListener("request-gate", emitGate);
    detachBridge = () => {
        bridge.removeEventListener("result", onResult);
        bridge.removeEventListener("status", onStatus);
        bridge.removeEventListener("request-gate", emitGate);
    };
    requestState();
    emitGate();
}

function resetLocalModelSource(): void {
    latestResult = null;
    latestStatus = null;
    identityCid = null;
    identities = [];
    nextSeq = 1;
    publishedSignature = "[]";
    serverLookup = "pending";
    lookupPageUrl = location.href;
    emitGate();
}

/** "误判": remember the ranges for this cid and drop the segments. */
function dismissLocalModelSegments(segments: readonly SponsorTime[]): void {
    const cid = getCid();
    const ranges = segments.filter(segment => isLocalModelSegment(segment) && segment.segment.length === 2)
        .map(({ segment: [start, end] }) => ({ start, end }));
    if (!cid || ranges.length === 0) return;
    Config.local.localDetectDismissed = withDismissedRanges(Config.local.localDetectDismissed, cid, ranges, Date.now());
    Config.forceLocalUpdate("localDetectDismissed");
    refresh("dismiss");
}

/** "微调并提交": clone as ordinary drafts and open the submission editor. */
function draftLocalModelSegments(segments: readonly SponsorTime[]): void {
    const app = getContentApp();
    for (const segment of segments) {
        if (!isLocalModelSegment(segment) || segment.segment.length !== 2) continue;
        const [start, end] = segment.segment;
        if (contentState.sponsorTimesSubmitting.some(draft => draft.segment[0] === start && draft.segment[1] === end)) continue;
        void app.commands.execute("segments/addSubmitting", {
            segment: {
                cid: getCid(),
                segment: [start, end],
                UUID: generateUserID() as SegmentUUID,
                category: segment.category,
                actionType: segment.actionType,
                source: SponsorSourceType.Local,
                fromLocalModel: true,
            },
            source: "localDetect.draft",
        });
    }
    if (!app.ui.getState().submissionNotice) void app.commands.execute("segment/openSubmissionMenu", undefined);
}

/** Popup status line; null status while the detector has not reported. */
export function getLocalDetectState(): LocalDetectStatusResponse {
    return { enabled: Config.config.enableLocalDetect, status: Config.config.enableLocalDetect ? latestStatus : null };
}

/** `publish` emits `segments/loaded` for a model-only change of `contentState.sponsorTimes`. */
export function registerLocalModelSource(publish: (source: string) => void): void {
    publishSegments = publish;
    const app = getContentApp();
    app.commands.register("localDetect/dismiss", ({ segments }) => dismissLocalModelSegments(segments));
    app.commands.register("localDetect/draft", ({ segments }) => draftLocalModelSegments(segments));
    app.bus.on(CONTENT_EVENTS.VIDEO_RESET_REQUESTED, () => resetLocalModelSource());
    app.bus.on(CONTENT_EVENTS.VIDEO_ID_CHANGED, () => {
        lookupPageUrl = location.href;
        emitGate();
        requestState();
    });
    // Drafts are part of the covered ranges.
    app.bus.on(CONTENT_EVENTS.SEGMENTS_SUBMITTING_CHANGED, ({ videoID }) => {
        if (videoID === getVideoID()) refresh("submittingChanged");
    });
    app.bus.on(CONTENT_EVENTS.CONFIG_CHANGED, ({ changes }) => {
        if ("enableLocalDetect" in changes) syncBridge();
        if ("localDetectSkipIfServerSegments" in changes) emitGate();
        if ("enableLocalDetect" in changes || "localDetectCategories" in changes) refresh("config");
    });
    addCleanupListener(() => {
        detachBridge?.();
        detachBridge = null;
    });
    syncBridge();
}
