import { knownRanges, mergeLocalModelSegments, MergeInput, MergeOutput } from "../src/localDetect/merge";
import type { LocalDetectCategory, LocalDetectSegment } from "../src/localDetect/types";
import { ActionType, SponsorHideType, SponsorTime } from "../src/types";

const model = (start: number, end: number, category: LocalDetectCategory = "sponsor"): LocalDetectSegment =>
    ({ id: `${start}`, category, start, end, confidence: 0.9 });

const merge = (input: Partial<MergeInput>) => mergeLocalModelSegments({
    cid: "100", duration: 600, model: [], covered: [], identities: [], nextSeq: 1, ...input,
});

const bounds = (result: MergeOutput) => result.segments.map(({ start, end }) => [start, end]);

test("a model segment inside a server segment is dropped", () => {
    expect(merge({ model: [model(245.7, 293.9)], covered: [{ start: 245.15, end: 293.61 }] }).segments).toEqual([]);
});

test("a mostly covered model segment is dropped whole, not trimmed", () => {
    // 60% covered: the 8 s residual would be long enough, but the server already owns the segment.
    expect(merge({ model: [model(100, 120)], covered: [{ start: 100, end: 112 }] }).segments).toEqual([]);
});

test("partial overlap keeps the uncovered residual", () => {
    expect(bounds(merge({ model: [model(100, 140)], covered: [{ start: 90, end: 110 }] }))).toEqual([[110, 140]]);
});

test("a gap between server segments splits the model segment", () => {
    const result = merge({ model: [model(100, 200)], covered: [{ start: 120, end: 130 }, { start: 150, end: 160 }] });
    expect(bounds(result)).toEqual([[100, 120], [130, 150], [160, 200]]);
    expect(new Set(result.segments.map(segment => segment.uuid)).size).toBe(3);
});

test("residual pieces shorter than 5 s are dropped", () => {
    expect(bounds(merge({ model: [model(100, 130)], covered: [{ start: 104, end: 114 }] }))).toEqual([[114, 130]]);
    expect(merge({ model: [model(100, 108)], covered: [{ start: 96, end: 103.5 }] }).segments).toEqual([]);
    expect(bounds(merge({ model: [model(100, 108)], covered: [{ start: 96, end: 103 }] }))).toEqual([[103, 108]]);
});

test("a dismissed range suppresses the model segment, also after boundary jitter", () => {
    const dismissed = knownRanges([], [{ start: 60, end: 123.7 }]);
    expect(merge({ model: [model(60, 123.7)], covered: dismissed }).segments).toEqual([]);
    expect(merge({ model: [model(59.2, 125.1)], covered: dismissed }).segments).toEqual([]);
});

test("hidden and downvoted server segments still suppress the model", () => {
    const server: SponsorTime[] = [SponsorHideType.Hidden, SponsorHideType.Downvoted].map((hidden, index) => ({
        cid: "100", UUID: `server-${index}`, category: "sponsor", actionType: ActionType.Skip,
        segment: [index * 100 + 10, index * 100 + 50], hidden, source: undefined,
    } as unknown as SponsorTime));
    const result = merge({ model: [model(12, 48), model(111, 149)], covered: knownRanges(server, []) });
    expect(result.segments).toEqual([]);
});

test("full and point segments do not cover model ranges", () => {
    const labels = [ActionType.Full, ActionType.Poi].map(actionType => ({ segment: [0, 600], actionType } as SponsorTime));
    expect(knownRanges(labels, [])).toEqual([]);
    expect(bounds(merge({ model: [model(10, 40)], covered: knownRanges(labels, []) }))).toEqual([[10, 40]]);
});

test("segments covering at least 75% of the video are guarded from automatic skipping", () => {
    const result = merge({ duration: 600, model: [model(0, 450), model(460, 500)] });
    expect(result.segments.map(segment => segment.fullVideoGuard)).toEqual([true, false]);
    expect(merge({ duration: 0, model: [model(0, 450)] }).segments[0].fullVideoGuard).toBe(false);
});

test("UUIDs stay stable across boundary jitter and are assigned once per new segment", () => {
    const first = merge({ model: [model(62.2, 125), model(300, 330)] });
    expect(first.segments.map(segment => segment.uuid)).toEqual(["lm-100-1", "lm-100-2"]);

    const second = merge({
        model: [model(60.9, 123.7), model(298.4, 331.2), model(400, 420)],
        identities: first.identities, nextSeq: first.nextSeq,
    });
    expect(second.segments.map(segment => segment.uuid)).toEqual(["lm-100-1", "lm-100-2", "lm-100-3"]);

    // A segment that disappeared and returns keeps its UUID; matching is one-to-one.
    const third = merge({
        model: [model(61, 124), model(61.5, 124.5)],
        identities: second.identities, nextSeq: second.nextSeq,
    });
    expect(third.segments.map(segment => segment.uuid)).toEqual(["lm-100-1", "lm-100-4"]);
    const fourth = merge({ model: [model(299, 330)], identities: third.identities, nextSeq: third.nextSeq });
    expect(fourth.segments.map(segment => segment.uuid)).toEqual(["lm-100-2"]);
});

test("a large boundary change is a new segment", () => {
    const first = merge({ model: [model(100, 140)] });
    const second = merge({ model: [model(130, 190)], identities: first.identities, nextSeq: first.nextSeq });
    expect(second.segments[0].uuid).toBe("lm-100-2");
});
