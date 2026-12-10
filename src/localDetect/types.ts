/**
 * Contract between BSB and the local detector content script (LD). Both run in the same
 * isolated world and share one `EventTarget` on `globalThis`.
 *
 *   LD -> BSB: "result" (CustomEvent<LocalDetectResult>, full list on every update), "status"
 *   BSB -> LD: "request-state" (LD replays its latest result and status), "reanalyze"
 */

export const LOCAL_DETECT_BRIDGE_KEY = "__BSB_LOCAL_DETECT_BRIDGE__";

export const LOCAL_DETECT_CATEGORIES = ["sponsor", "selfpromo", "interaction", "intro", "outro"] as const;
export type LocalDetectCategory = typeof LOCAL_DETECT_CATEGORIES[number];

export interface LocalDetectRange {
    start: number;
    end: number;
}

export interface LocalDetectSegment extends LocalDetectRange {
    /** LD's own id; BSB assigns its own stable UUIDs. */
    id: string;
    category: LocalDetectCategory;
    confidence: number;
}

export interface LocalDetectResult {
    mediaKey: string;
    /** `location.href` when LD bound the media. */
    pageUrl: string;
    /** Seconds, 0 if unknown. */
    duration: number;
    segments: LocalDetectSegment[];
    scannedRanges: LocalDetectRange[];
}

export type LocalDetectPhase = "idle" | "detecting_media" | "loading_model" | "fetching_audio" | "scanning_local" |
    "buffered" | "listening_live" | "ready" | "paused_on_battery" | "disabled" | "error";

export interface LocalDetectStatus {
    mediaKey: string;
    phase: LocalDetectPhase;
    message: string;
    /** 0..100 */
    progress?: number;
    error?: string;
}

export type LocalDetectBackend = "auto" | "webgpu" | "wasm";
export type LocalDetectThrottle = "full" | "quiet" | "eco";

/** Response of the LD background to `LD_MODEL_STATUS | LD_MODEL_DOWNLOAD | LD_MODEL_DELETE`. */
export type LocalModelManageResponse = {
    ok: true;
    state: "missing" | "downloading" | "ready" | "error";
    receivedBytes: number;
    totalBytes: number;
    version: string;
    error?: string;
} | { ok: false; error: string };

/** Appended to the submission `userAgent` when a draft came from the local model. */
export const LOCAL_MODEL_USER_AGENT_TAG = "+ssn/v1.3";
