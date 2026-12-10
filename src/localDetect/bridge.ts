import {
    LOCAL_DETECT_BRIDGE_KEY,
    LOCAL_DETECT_CATEGORIES,
    LocalDetectRange,
    LocalDetectResult,
    LocalDetectSegment,
} from "./types";

/** Result and video durations may differ by this much (seconds) and still match. */
export const DURATION_TOLERANCE = 2;

/** The bridge both content scripts share; whichever runs first creates it. */
export function getLocalDetectBridge(): EventTarget {
    const holder = globalThis as unknown as Record<string, EventTarget | undefined>;
    return holder[LOCAL_DETECT_BRIDGE_KEY] ??= new EventTarget();
}

export interface LocalDetectVideoContext {
    /** Current BSB cid; null before BSB identified the video. */
    cid: string | null;
    href: string;
    /** `video.duration`; NaN or 0 when unknown. */
    videoDuration: number;
}

function withoutHash(url: string): string {
    const index = url.indexOf("#");
    return index < 0 ? url : url.slice(0, index);
}

function finite(value: unknown): value is number {
    return typeof value === "number" && Number.isFinite(value);
}

function isRange(value: unknown): value is LocalDetectRange {
    const range = value as LocalDetectRange;
    return !!range && finite(range.start) && finite(range.end) && range.start >= 0 && range.end > range.start;
}

function isSegment(value: unknown): value is LocalDetectSegment {
    return isRange(value) && (LOCAL_DETECT_CATEGORIES as readonly unknown[]).includes((value as LocalDetectSegment).category);
}

/**
 * LD does not know BSB's cid: a result belongs to the current video only when BSB knows the
 * video, the page URL matches (hash ignored) and known durations agree within 2 s.
 * Returns the sanitized result, or null to treat the video as having no model segments.
 */
export function validateLocalDetectResult(value: unknown, context: LocalDetectVideoContext): LocalDetectResult | null {
    const result = value as Partial<LocalDetectResult> | null;
    if (!context.cid || !result || typeof result.pageUrl !== "string" || !Array.isArray(result.segments)) return null;
    if (withoutHash(result.pageUrl) !== withoutHash(context.href)) return null;
    const duration = finite(result.duration) && result.duration > 0 ? result.duration : 0;
    const videoDuration = finite(context.videoDuration) && context.videoDuration > 0 ? context.videoDuration : 0;
    if (duration > 0 && videoDuration > 0 && Math.abs(duration - videoDuration) > DURATION_TOLERANCE) return null;
    return {
        mediaKey: typeof result.mediaKey === "string" ? result.mediaKey : "",
        pageUrl: result.pageUrl,
        duration,
        segments: result.segments.filter(isSegment).map(({ id, category, start, end, confidence }) =>
            ({ id: String(id), category, start, end, confidence: finite(confidence) ? confidence : 0 })),
        scannedRanges: Array.isArray(result.scannedRanges)
            ? result.scannedRanges.filter(isRange).map(({ start, end }) => ({ start, end }))
            : [],
    };
}
