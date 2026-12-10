import { gateVerdict, hasServerRanges, nextServerLookup, samePagePath } from "../src/localDetect/gate";
import { ActionType } from "../src/types";

describe("hasServerRanges", () => {
    test("counts skip and mute segments only", () => {
        expect(hasServerRanges([{ actionType: ActionType.Skip }])).toBe(true);
        expect(hasServerRanges([{ actionType: ActionType.Mute }])).toBe(true);
        expect(hasServerRanges([{ actionType: ActionType.Full }, { actionType: ActionType.Poi }])).toBe(false);
        expect(hasServerRanges([])).toBe(false);
    });
});

describe("nextServerLookup", () => {
    test("an answer from the server decides, a failed request does not", () => {
        expect(nextServerLookup("pending", 200, true)).toBe("found");
        expect(nextServerLookup("pending", 200, false)).toBe("empty");
        expect(nextServerLookup("pending", 404, false)).toBe("empty");
        expect(nextServerLookup("pending", -1, false)).toBe("failed");
        expect(nextServerLookup("pending", 502, false)).toBe("failed");
        expect(nextServerLookup("failed", 200, true)).toBe("found");
        expect(nextServerLookup("failed", 404, false)).toBe("empty");
    });

    test("the first answer stands for the video", () => {
        // The user's own submission shows up in the next lookup; detection must not stop for it.
        expect(nextServerLookup("empty", 200, true)).toBe("empty");
        expect(nextServerLookup("found", 404, false)).toBe("found");
        expect(nextServerLookup("found", -1, false)).toBe("found");
    });
});

describe("gateVerdict", () => {
    test("holds detection until the lookup answered, then only for videos with ranges", () => {
        expect(gateVerdict(true, "pending")).toBe("pending");
        expect(gateVerdict(true, "found")).toBe("deny");
        expect(gateVerdict(true, "empty")).toBe("allow");
        expect(gateVerdict(true, "failed")).toBe("allow");
    });

    test("always allows with the option off", () => {
        for (const lookup of ["pending", "failed", "empty", "found"] as const) {
            expect(gateVerdict(false, lookup)).toBe("allow");
        }
    });
});

describe("samePagePath", () => {
    test("ignores the trailing slash, query and hash", () => {
        expect(samePagePath("https://www.bilibili.com/video/BV1fn85zFEnZ",
            "https://www.bilibili.com/video/BV1fn85zFEnZ/?spm_id_from=333.1007&vd_source=x#reply")).toBe(true);
    });

    test("tells videos and hosts apart", () => {
        expect(samePagePath("https://www.bilibili.com/video/BV1fn85zFEnZ/", "https://www.bilibili.com/video/BV1JfLg6qEtf/")).toBe(false);
        expect(samePagePath("https://www.bilibili.com/video/BV1fn85zFEnZ/", "https://m.bilibili.com/video/BV1fn85zFEnZ/")).toBe(false);
        expect(samePagePath("not a url", "https://www.bilibili.com/")).toBe(false);
    });
});
