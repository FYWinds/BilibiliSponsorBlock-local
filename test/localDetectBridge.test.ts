import { prepareSegmentPolicies } from "../src/content/skipRules/policy";
import { RuleInput } from "../src/content/skipRules/types";
import { validateLocalDetectResult } from "../src/localDetect/bridge";
import { localModelSkipOption } from "../src/localDetect/policy";
import { LocalDetectResult } from "../src/localDetect/types";
import { CategorySkipOption, SponsorTime } from "../src/types";

const PAGE = "https://www.bilibili.com/video/BV1fn85zFEnZ/?p=1";
const result = (overrides: Partial<LocalDetectResult> = {}): LocalDetectResult => ({
    mediaKey: "media", pageUrl: PAGE, duration: 680,
    segments: [{ id: "a", category: "sponsor", start: 245.7, end: 293.9, confidence: 0.92 }],
    scannedRanges: [{ start: 0, end: 680 }], ...overrides,
});
const context = { cid: "1001", href: PAGE, videoDuration: 680.4 };

describe("validateLocalDetectResult", () => {
    test("accepts a result for the current page and duration", () => {
        expect(validateLocalDetectResult(result(), context)?.segments).toHaveLength(1);
    });

    test("ignores the URL hash", () => {
        expect(validateLocalDetectResult(result({ pageUrl: PAGE + "#reply" }), { ...context, href: PAGE + "#t=10" })).not.toBeNull();
    });

    test("rejects a result bound to another page", () => {
        expect(validateLocalDetectResult(result({ pageUrl: PAGE.replace("p=1", "p=2") }), context)).toBeNull();
    });

    test("rejects durations more than 2 s apart and accepts unknown ones", () => {
        expect(validateLocalDetectResult(result({ duration: 683 }), context)).toBeNull();
        expect(validateLocalDetectResult(result({ duration: 682 }), context)).not.toBeNull();
        expect(validateLocalDetectResult(result({ duration: 0 }), context)).not.toBeNull();
        expect(validateLocalDetectResult(result(), { ...context, videoDuration: NaN })).not.toBeNull();
    });

    test("rejects results while BSB has no current video", () => {
        expect(validateLocalDetectResult(result(), { ...context, cid: null })).toBeNull();
        expect(validateLocalDetectResult(null, context)).toBeNull();
    });

    test("drops malformed segments and unknown categories", () => {
        const accepted = validateLocalDetectResult(result({ segments: [
            { id: "a", category: "sponsor", start: 10, end: 5, confidence: 1 },
            { id: "b", category: "filler" as never, start: 10, end: 20, confidence: 1 },
            { id: "c", category: "outro", start: 600, end: Infinity, confidence: 1 },
            { id: "d", category: "intro", start: 0, end: 12, confidence: 0.7 },
        ] }), context);
        expect(accepted?.segments.map(segment => segment.id)).toEqual(["d"]);
    });
});

describe("local model policy", () => {
    const config = { enableLocalDetect: true, localDetectCategories: ["sponsor", "selfpromo", "interaction", "intro", "outro"] };
    const segment = (category: string, fullVideoGuard = false) =>
        ({ category, localModel: { confidence: 0.9, fullVideoGuard } }) as Pick<SponsorTime, "category" | "localModel">;

    test("sponsor follows the category option; other categories cap at manual skip", () => {
        expect(localModelSkipOption(segment("sponsor"), CategorySkipOption.AutoSkip, config)).toBe(CategorySkipOption.AutoSkip);
        expect(localModelSkipOption(segment("selfpromo"), CategorySkipOption.AutoSkip, config)).toBe(CategorySkipOption.ManualSkip);
        expect(localModelSkipOption(segment("intro"), CategorySkipOption.ShowOverlay, config)).toBe(CategorySkipOption.ShowOverlay);
        expect(localModelSkipOption(segment("outro"), CategorySkipOption.Disabled, config)).toBe(CategorySkipOption.Disabled);
    });

    test("full-video segments never skip automatically", () => {
        expect(localModelSkipOption(segment("sponsor", true), CategorySkipOption.AutoSkip, config)).toBe(CategorySkipOption.ManualSkip);
    });

    test("disabled feature or category turns the segment off", () => {
        expect(localModelSkipOption(segment("sponsor"), CategorySkipOption.AutoSkip, { ...config, enableLocalDetect: false }))
            .toBe(CategorySkipOption.Disabled);
        expect(localModelSkipOption(segment("intro"), CategorySkipOption.ManualSkip, { ...config, localDetectCategories: ["sponsor"] }))
            .toBe(CategorySkipOption.Disabled);
    });

    test("the rule engine keeps capped segments manual even on music videos", () => {
        const input: RuleInput = {
            time: 0, paused: false, waiting: false, disabled: false, speedUp: false, skipOnEntry: true, previewLead: 0,
            editing: false, includeOtherSegments: false,
            policySettings: { autoSkipOnMusicVideos: true, manualSkipOnFullVideo: false, muteSegments: true, minDuration: 0 },
            videoFacts: { hasMusic: true, fullVideoCategories: [] },
            segments: [
                { id: "capped", start: 10, end: 20, action: "skip", category: "selfpromo", policy: "mark", autoCapped: true },
                { id: "sponsor", start: 30, end: 40, action: "skip", category: "sponsor", policy: "manual", autoCapped: false },
            ],
        };
        const prepared = prepareSegmentPolicies(input).segments;
        expect(prepared.map(segment => segment.policy)).toEqual(["manual", "auto"]);
        expect(prepared[0].policyTrace?.map(trace => trace.rule)).toEqual(["SOURCE-MUSIC", "SOURCE-LOCAL-MODEL"]);
    });
});
