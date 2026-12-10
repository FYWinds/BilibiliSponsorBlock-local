import type {
  ActiveInferenceBackend,
  InferenceBackendPreference,
  InferencePacingHint,
  MediaIdentity,
  SponsorSegment,
  TimeRange,
} from "./types";

export const MEDIA_HOOK_CHANNEL = "SPONSOR_SKIPPER_NET_MEDIA_HOOK_V1";
export const BATTERY_PAUSE_MESSAGE = "Paused on battery power";

export interface BatteryPauseState {
  paused: boolean;
}

export interface BatteryPauseChanged extends BatteryPauseState {
  type: "BATTERY_PAUSE_CHANGED";
}

export interface SetBatteryPauseRequest {
  type: "SET_BATTERY_PAUSE";
  target?: "offscreen";
  enabled: boolean;
}

// --- Content -> Background -> Offscreen Inference Messages ---

export interface EncodeAudioBatchRequest {
  type: "ENCODE_AUDIO_BATCH";
  target?: "offscreen";
  mediaKey: string;
  /** Base64 encoded audio container (fMP4, MP3, WebM, OGG, WAV) decoded via OfflineAudioContext. */
  audioBase64?: string;
  /** Base64 encoded raw mono Float32 PCM at `pcmSampleRate` Hz (for live AudioContext capture). */
  pcmFloat32Base64?: string;
  pcmSampleRate?: number;
  /** Actual decoded start timestamp (seconds, includes left overlap fragment if any). */
  decodeStartSec: number;
  /** Inclusive start of non-overlapping core region to retain in offscreen 4Hz cache. */
  keepStartSec: number;
  /** Exclusive end of core region (null = through end of decoded batch). */
  keepEndSec: number | null;
  totalDuration: number;
  backendPreference: InferenceBackendPreference;
  pacing?: InferencePacingHint;
}

export interface EncodeAudioBatchResponse {
  ok: boolean;
  /** Exact core region stored in offscreen 4Hz cache (seconds). */
  filledStartSec?: number;
  filledEndSec?: number;
  actualDurationSec?: number;
  activeBackend?: ActiveInferenceBackend;
  elapsedMs?: number;
  error?: string;
}

export interface PredictSponsorHeadRequest {
  type: "PREDICT_SPONSOR_HEAD";
  target?: "offscreen";
  mediaKey: string;
  islandStartSec: number;
  islandEndSec: number;
  totalDuration: number;
  sponsorThreshold: number;
  otherThreshold: number;
  backendPreference: InferenceBackendPreference;
  pacing?: InferencePacingHint;
}

export interface PredictSponsorHeadResponse {
  ok: boolean;
  segments?: SponsorSegment[];
  activeBackend?: ActiveInferenceBackend;
  headArch?: "v1" | "v2";
  elapsedMs?: number;
  error?: string;
}

export interface ClearOffscreenVideoCacheRequest {
  type: "CLEAR_OFFSCREEN_VIDEO_CACHE";
  target?: "offscreen";
  mediaKey?: string;
}

export interface GetModelInfoRequest {
  type: "GET_MODEL_INFO";
  target?: "offscreen";
}

export interface GetModelInfoResponse {
  ok: boolean;
  activeBackend: ActiveInferenceBackend;
  encoderLoaded: boolean;
  headLoaded: boolean;
  error?: string;
}

// --- Model weight management (options page -> background -> offscreen) ---

export interface ModelManageRequest {
  type: "LD_MODEL_STATUS" | "LD_MODEL_DOWNLOAD" | "LD_MODEL_DELETE";
  target?: "offscreen";
  /** Download source, filled in by the background from the user's config. */
  baseUrl?: string;
}

/** Offscreen -> background -> tabs: the installed weights were replaced or removed. */
export interface ModelChangedMessage {
  type: "LD_MODEL_CHANGED";
}

export interface ModelManageResponse {
  ok: true;
  state: "missing" | "downloading" | "ready" | "error";
  receivedBytes: number;
  totalBytes: number;
  version: string;
  error?: string;
}

// --- Cache Messages ---

export interface SaveLocalScanResultRequest {
  type: "SAVE_LOCAL_SCAN_RESULT";
  media: MediaIdentity;
  segments: SponsorSegment[];
  scannedRanges: TimeRange[];
  addedElapsedMs: number;
  addedAudioSec: number;
  isFirstScanForVideo: boolean;
}

export interface SaveLocalScanResultResponse {
  ok: boolean;
  segments: SponsorSegment[];
  scannedRanges: TimeRange[];
  videoElapsedMs: number;
}

export interface GetCachedSegmentsRequest {
  type: "GET_CACHED_SEGMENTS";
  mediaKey: string;
}

export interface GetCachedSegmentsResponse {
  ok: boolean;
  segments?: SponsorSegment[];
  scannedRanges?: TimeRange[];
  videoElapsedMs?: number;
}

export interface ClearVideoCacheRequest {
  type: "CLEAR_VIDEO_CACHE";
  mediaKey: string;
}

export interface ClearCacheRequest {
  type: "CLEAR_CACHE";
}

export type RuntimeRequest =
  | { type: "GET_BATTERY_PAUSE" }
  | BatteryPauseChanged
  | SetBatteryPauseRequest
  | EncodeAudioBatchRequest
  | PredictSponsorHeadRequest
  | ClearOffscreenVideoCacheRequest
  | GetModelInfoRequest
  | ModelManageRequest
  | ModelChangedMessage
  | SaveLocalScanResultRequest
  | GetCachedSegmentsRequest
  | ClearVideoCacheRequest
  | ClearCacheRequest;
