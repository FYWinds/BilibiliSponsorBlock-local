/**
 * Local-detect background module. Loaded into BilibiliSponsorBlock's service worker with
 * `importScripts`; it only answers messages keyed by `type`, the host extension's own
 * messages are keyed by `message`.
 */
import { mergeDiscoveredSegments, mergeTimeRanges } from "../core/scan-window";
import { BATTERY_PAUSE_MESSAGE } from "../shared/messages";
import type {
  BatteryPauseChanged,
  BatteryPauseState,
  ClearOffscreenVideoCacheRequest,
  ClearVideoCacheRequest,
  EncodeAudioBatchRequest,
  EncodeAudioBatchResponse,
  GetCachedSegmentsRequest,
  GetCachedSegmentsResponse,
  GetModelInfoRequest,
  GetModelInfoResponse,
  ModelChangedMessage,
  ModelManageRequest,
  ModelManageResponse,
  PredictSponsorHeadRequest,
  PredictSponsorHeadResponse,
  RuntimeRequest,
  SaveLocalScanResultRequest,
  SaveLocalScanResultResponse,
} from "../shared/messages";
import { resolveModelBaseUrl } from "../shared/model-manifest";
import {
  clearSegmentCache,
  getCachedResult,
  loadSettings,
  MODEL_BASE_URL_KEY,
  removeCachedResult,
  setCachedResult,
} from "../shared/storage";
import type { SponsorSegment, TimeRange } from "../shared/types";
import { createChromeOffscreenBridge } from "./bridge-chrome";

const MAIN_SCRIPT_ID = "bsb-local-detect-main";
const CONTENT_SCRIPT_ID = "bsb-local-detect-content";
const SCRIPT_MATCHES = ["https://*.bilibili.com/*"];
const SCRIPT_EXCLUDES = ["https://live.bilibili.com/*"];
const OFFSCREEN_IDLE_ALARM = "bsb-local-detect-offscreen-idle";
const OFFSCREEN_IDLE_MINUTES = 5;

const bridge = createChromeOffscreenBridge();

let cacheQueue: Promise<unknown> = Promise.resolve();
let scriptSyncQueue: Promise<unknown> = Promise.resolve();
let inflightInference = 0;

function enqueueCacheOp<T>(fn: () => Promise<T>): Promise<T> {
  const next = cacheQueue.then(fn);
  cacheQueue = next.catch(() => undefined);
  return next;
}

/** Register the detector's page scripts only while the feature is switched on. */
function syncContentScripts(): Promise<void> {
  const next = scriptSyncQueue.then(async () => {
    const { enableLocalDetect } = await chrome.storage.sync.get("enableLocalDetect");
    const ids = [MAIN_SCRIPT_ID, CONTENT_SCRIPT_ID];
    const existing = await chrome.scripting.getRegisteredContentScripts({ ids });
    if (enableLocalDetect !== true) {
      if (existing.length > 0) {
        await chrome.scripting.unregisterContentScripts({ ids: existing.map((s) => s.id) });
      }
      return;
    }
    if (existing.length === ids.length) return;
    if (existing.length > 0) {
      await chrome.scripting.unregisterContentScripts({ ids: existing.map((s) => s.id) });
    }
    await chrome.scripting.registerContentScripts([
      {
        id: MAIN_SCRIPT_ID,
        js: ["localdetect/injected.js"],
        matches: SCRIPT_MATCHES,
        excludeMatches: SCRIPT_EXCLUDES,
        runAt: "document_start",
        world: "MAIN",
        persistAcrossSessions: true,
      },
      {
        id: CONTENT_SCRIPT_ID,
        js: ["localdetect/content.js"],
        matches: SCRIPT_MATCHES,
        excludeMatches: SCRIPT_EXCLUDES,
        runAt: "document_start",
        persistAcrossSessions: true,
      },
    ]);
  });
  scriptSyncQueue = next.catch((error) => console.error("[BSB] local-detect script sync failed", error));
  return next;
}

async function forwardToInference<T>(message: RuntimeRequest): Promise<T> {
  inflightInference++;
  try {
    return await bridge.forward<T>(message);
  } finally {
    inflightInference--;
    void chrome.alarms.create(OFFSCREEN_IDLE_ALARM, { delayInMinutes: OFFSCREEN_IDLE_MINUTES });
  }
}

let batteryPauseSync: Promise<void> | null = null;
let tabBroadcast = Promise.resolve();
let batteryPaused: boolean | undefined;
let batteryWork = new AbortController();

/** Messages are sent in call order, so a quick unplug and reconnect cannot be reordered. */
function broadcastToTabs(message: BatteryPauseChanged | ModelChangedMessage): void {
  tabBroadcast = tabBroadcast.then(async () => {
    const tabs = await chrome.tabs.query({ url: SCRIPT_MATCHES });
    for (const { id } of tabs) {
      if (id !== undefined) {
        void chrome.tabs.sendMessage(id, message).catch(() => undefined);
      }
    }
  }).catch(() => undefined);
}

function setBatteryPaused(paused: boolean): void {
  if (paused === batteryPaused) return;
  batteryPaused = paused;
  if (paused) {
    batteryWork.abort(new Error(BATTERY_PAUSE_MESSAGE));
  } else {
    batteryWork = new AbortController();
  }
  broadcastToTabs({ type: "BATTERY_PAUSE_CHANGED", paused });
}

function syncBatteryPauseSetting(): Promise<void> {
  // Serialize setting changes so a delayed battery read cannot re-enable an old preference.
  const next = (batteryPauseSync ?? Promise.resolve()).then(async () => {
    const { pauseOnBattery } = await loadSettings();
    if (pauseOnBattery || await bridge.hasActiveHost()) {
      const response = await forwardToInference<{ ok: boolean }>({
        type: "SET_BATTERY_PAUSE",
        enabled: pauseOnBattery,
      });
      if (!response?.ok) throw new Error("Unable to read battery power state");
    } else {
      setBatteryPaused(false);
    }
  }).catch(() => {
    if (batteryPauseSync === next) {
      batteryPauseSync = null;
      setBatteryPaused(false);
    }
  });
  batteryPauseSync = next;
  return next;
}

async function getBatteryPauseState(): Promise<BatteryPauseState> {
  await (batteryPauseSync ?? syncBatteryPauseSetting());
  return { paused: batteryPaused === true };
}

/** Release the offscreen document (and the model memory it holds) once nothing uses it. */
async function closeIdleOffscreen(): Promise<void> {
  if (!(await bridge.hasActiveHost())) return;
  // The offscreen document is the battery monitor; a paused detector needs it to resume.
  const busy = inflightInference > 0 || batteryPaused === true ||
    (await bridge.forward<ModelManageResponse>({ type: "LD_MODEL_STATUS" }).catch(() => null))
      ?.state === "downloading";
  if (busy) {
    void chrome.alarms.create(OFFSCREEN_IDLE_ALARM, { delayInMinutes: OFFSCREEN_IDLE_MINUTES });
    return;
  }
  await bridge.close();
  // The next request re-creates the document and must re-arm its battery monitor.
  batteryPauseSync = null;
}

let cachedHeadVersion: string | null = null;

/** Cache entries are bound to the model that produced them. */
async function getHeadVersion(): Promise<string> {
  if (cachedHeadVersion) return cachedHeadVersion;
  const resp = await fetch(chrome.runtime.getURL("localdetect/models/sponsor_head_meta.json"));
  const meta = (await resp.json()) as {
    arch?: string;
    trained_at?: string;
    encoder_quantization?: string;
  };
  cachedHeadVersion = `builtin:${meta.arch}:${meta.trained_at}:${meta.encoder_quantization}`;
  return cachedHeadVersion;
}

function isSegmentCoveredByRanges(seg: SponsorSegment, ranges: TimeRange[]): boolean {
  const mid = (seg.start + seg.end) / 2;
  for (const r of ranges) {
    if (mid >= r.start && mid <= r.end) return true;
  }
  return false;
}

async function handleInference<T extends { ok: boolean; error?: string }>(
  req: EncodeAudioBatchRequest | PredictSponsorHeadRequest
): Promise<T> {
  try {
    await getBatteryPauseState();
    batteryWork.signal.throwIfAborted();
    const resp = await forwardToInference<T>(req);
    return resp ?? ({ ok: false, error: "Local inference returned empty response" } as T);
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) } as T;
  }
}

async function handleGetModelInfo(req: GetModelInfoRequest): Promise<GetModelInfoResponse> {
  try {
    const resp = await forwardToInference<GetModelInfoResponse>(req);
    if (resp) return resp;
    throw new Error("Unable to read local model state");
  } catch (err) {
    return {
      ok: false,
      activeBackend: "unknown",
      encoderLoaded: false,
      headLoaded: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

async function handleSaveLocalScanResult(
  req: SaveLocalScanResultRequest
): Promise<SaveLocalScanResultResponse> {
  const settings = await loadSettings();
  const headVersion = await getHeadVersion();
  const mediaKey = req.media.mediaKey;
  const clampDur =
    typeof req.media.duration === "number" &&
    Number.isFinite(req.media.duration) &&
    req.media.duration > 0
      ? req.media.duration
      : Infinity;
  const addedElapsedMs = Math.max(0, Math.round(req.addedElapsedMs || 0));

  const merged = await enqueueCacheOp(async () => {
    const rawPrev = await getCachedResult(mediaKey, settings.cacheTtlHours);
    const prev = rawPrev && rawPrev.headVersion === headVersion ? rawPrev : null;

    const incomingRanges = mergeTimeRanges(req.scannedRanges ?? [], clampDur);
    const nextRanges = mergeTimeRanges(
      [...(prev?.scannedRanges ?? []), ...incomingRanges],
      clampDur
    );

    const preservedPrevSegments = (prev?.segments ?? []).filter(
      (seg) => !isSegmentCoveredByRanges(seg, incomingRanges)
    );
    const nextSegments = mergeDiscoveredSegments(preservedPrevSegments, req.segments ?? []);
    const videoElapsedMs = (prev?.videoElapsedMs ?? 0) + addedElapsedMs;

    await setCachedResult({
      mediaKey,
      hostname: req.media.hostname,
      title: req.media.title,
      headVersion,
      segments: nextSegments,
      scannedRanges: nextRanges,
      duration: req.media.duration,
      videoElapsedMs,
      createdAt: Date.now(),
    });

    return { segments: nextSegments, scannedRanges: nextRanges, videoElapsedMs };
  });

  return { ok: true, ...merged };
}

async function handleGetCachedSegments(
  req: GetCachedSegmentsRequest
): Promise<GetCachedSegmentsResponse> {
  const settings = await loadSettings();
  const headVersion = await getHeadVersion();
  const cached = await getCachedResult(req.mediaKey, settings.cacheTtlHours);

  if (!cached) return { ok: false };
  if (cached.headVersion !== headVersion) {
    await enqueueCacheOp(() => removeCachedResult(req.mediaKey));
    return { ok: false };
  }

  return {
    ok: true,
    segments: cached.segments,
    scannedRanges: cached.scannedRanges,
    videoElapsedMs: cached.videoElapsedMs,
  };
}

async function handleModelManage(req: ModelManageRequest): Promise<ModelManageResponse | { ok: false; error: string }> {
  try {
    const baseUrl = req.type === "LD_MODEL_DOWNLOAD"
      ? resolveModelBaseUrl((await chrome.storage.sync.get(MODEL_BASE_URL_KEY))[MODEL_BASE_URL_KEY])
      : undefined;
    const resp = await forwardToInference<ModelManageResponse>({ ...req, baseUrl });
    if (req.type === "LD_MODEL_DELETE") {
      await enqueueCacheOp(() => clearSegmentCache());
    }
    return resp;
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

chrome.runtime.onInstalled.addListener(() => void syncContentScripts());
chrome.runtime.onStartup.addListener(() => void syncContentScripts());
void syncContentScripts();

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== "sync") return;
  if ("enableLocalDetect" in changes) void syncContentScripts();
  if ("localDetectPauseOnBattery" in changes) void syncBatteryPauseSetting();
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === OFFSCREEN_IDLE_ALARM) void closeIdleOffscreen();
});

chrome.runtime.onMessage.addListener((message: RuntimeRequest, sender, sendResponse) => {
  if (!message || typeof message !== "object" || !("type" in message)) {
    return false;
  }

  if ("target" in message && message.target === "offscreen") {
    return false;
  }

  switch (message.type) {
    case "GET_BATTERY_PAUSE":
      void getBatteryPauseState().then(sendResponse);
      return true;

    case "BATTERY_PAUSE_CHANGED":
      if (bridge.isOffscreenSender(sender)) {
        setBatteryPaused(message.paused);
        sendResponse({ ok: true });
      }
      return false;

    case "ENCODE_AUDIO_BATCH":
      void handleInference<EncodeAudioBatchResponse>(message).then(sendResponse);
      return true;

    case "PREDICT_SPONSOR_HEAD":
      void handleInference<PredictSponsorHeadResponse>(message).then(sendResponse);
      return true;

    case "CLEAR_OFFSCREEN_VIDEO_CACHE": {
      const req = message as ClearOffscreenVideoCacheRequest;
      void (async () => {
        if (await bridge.hasActiveHost()) {
          await forwardToInference<{ ok: boolean }>(req).catch(() => ({ ok: true }));
        }
        sendResponse({ ok: true });
      })();
      return true;
    }

    case "GET_MODEL_INFO":
      void handleGetModelInfo(message).then(sendResponse);
      return true;

    case "LD_MODEL_STATUS":
    case "LD_MODEL_DOWNLOAD":
    case "LD_MODEL_DELETE":
      void handleModelManage(message).then(sendResponse);
      return true;

    case "LD_MODEL_CHANGED":
      if (bridge.isOffscreenSender(sender)) broadcastToTabs(message);
      return false;

    case "SAVE_LOCAL_SCAN_RESULT":
      void handleSaveLocalScanResult(message).then(sendResponse);
      return true;

    case "GET_CACHED_SEGMENTS":
      void handleGetCachedSegments(message).then(sendResponse);
      return true;

    case "CLEAR_VIDEO_CACHE": {
      const req = message as ClearVideoCacheRequest;
      void enqueueCacheOp(() => removeCachedResult(req.mediaKey)).then(() =>
        sendResponse({ ok: true })
      );
      return true;
    }

    case "CLEAR_CACHE":
      void enqueueCacheOp(() => clearSegmentCache()).then(() => sendResponse({ ok: true }));
      return true;

    default:
      return false;
  }
});

