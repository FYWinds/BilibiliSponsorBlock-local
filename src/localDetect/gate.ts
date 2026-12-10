import { ActionType, SponsorTime } from "../types";
import type { LocalDetectGateVerdict } from "./types";

/**
 * What the server lookups said about the current video. "empty" and "found" are final for the
 * video: a later lookup (for example after the user submits a model segment) changes nothing.
 */
export type ServerLookup = "pending" | "failed" | "empty" | "found";

/** Full-video labels and highlight points are not ranges the detector would compete with. */
export function hasServerRanges(segments: readonly Pick<SponsorTime, "actionType">[]): boolean {
    return segments.some(segment => segment.actionType === ActionType.Skip || segment.actionType === ActionType.Mute);
}

/** `status` is the HTTP status of the lookup; anything but 200 and 404 is a failed request. */
export function nextServerLookup(current: ServerLookup, status: number, hasRanges: boolean): ServerLookup {
    if (current === "empty" || current === "found") return current;
    if (hasRanges) return "found";
    return status === 200 || status === 404 ? "empty" : "failed";
}

/** A failed lookup allows detection: the model is all there is when the server is unreachable. */
export function gateVerdict(skipIfServerSegments: boolean, lookup: ServerLookup): LocalDetectGateVerdict {
    if (!skipIfServerSegments) return "allow";
    if (lookup === "pending") return "pending";
    return lookup === "found" ? "deny" : "allow";
}

/** The site adds a trailing slash and query parameters to the address of a page in place. */
export function samePagePath(a: string, b: string): boolean {
    const path = (value: string) => {
        const url = new URL(value);
        return url.origin + url.pathname.replace(/\/+$/, "");
    };
    try {
        return path(a) === path(b);
    } catch {
        return false;
    }
}
