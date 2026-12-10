import { DEFAULT_SETTINGS } from "./categories";
import { MODEL_FILES, type ModelFile } from "./model-manifest";
import type {
  CachedMediaResult,
  ComputeThrottleMode,
  ExtensionSettings,
  InferenceBackendPreference,
} from "./types";

const CACHE_KEY = "localDetectCache";
const MAX_CACHE_ENTRIES = 500;

const MODEL_DB_NAME = "bsbLocalDetectModels";
const MODEL_STORE_NAME = "blobs";

/** BilibiliSponsorBlock sync-config keys the local detector reads. */
export const BSB_SETTING_KEYS = [
  "enableLocalDetect",
  "localDetectSponsorThreshold",
  "localDetectOtherThreshold",
  "localDetectBackend",
  "localDetectThrottle",
  "localDetectPauseOnBattery",
] as const;

export const MODEL_BASE_URL_KEY = "localDetectModelBaseUrl";

function pickThreshold(raw: unknown, fallback: number): number {
  return typeof raw === "number" && Number.isFinite(raw) && raw > 0 && raw < 1 ? raw : fallback;
}

/** Map BilibiliSponsorBlock config values onto the detector's settings shape. */
export function settingsFromBsbConfig(raw: Record<string, unknown>): ExtensionSettings {
  const backend = raw.localDetectBackend;
  const throttle = raw.localDetectThrottle;
  return {
    ...DEFAULT_SETTINGS,
    enabled: raw.enableLocalDetect === true,
    inferenceBackend:
      backend === "webgpu" || backend === "wasm" ? (backend as InferenceBackendPreference) : "auto",
    computeThrottleMode:
      throttle === "full" || throttle === "eco" ? (throttle as ComputeThrottleMode) : "quiet",
    pauseOnBattery: raw.localDetectPauseOnBattery !== false,
    sponsorThreshold: pickThreshold(raw.localDetectSponsorThreshold, DEFAULT_SETTINGS.sponsorThreshold),
    otherThreshold: pickThreshold(raw.localDetectOtherThreshold, DEFAULT_SETTINGS.otherThreshold),
  };
}

export async function loadSettings(): Promise<ExtensionSettings> {
  const raw = await chrome.storage.sync.get([...BSB_SETTING_KEYS]);
  return settingsFromBsbConfig(raw);
}

type CacheMap = Record<string, CachedMediaResult>;

export async function getCachedResult(
  mediaKey: string,
  ttlHours: number
): Promise<CachedMediaResult | null> {
  if (ttlHours <= 0) return null;
  const result = await chrome.storage.local.get(CACHE_KEY);
  const map = (result[CACHE_KEY] ?? {}) as CacheMap;
  const entry = map[mediaKey];
  if (!entry) return null;

  const ageMs = Date.now() - entry.createdAt;
  if (ageMs > ttlHours * 3600 * 1000) {
    delete map[mediaKey];
    await chrome.storage.local.set({ [CACHE_KEY]: map });
    return null;
  }

  return entry;
}

export async function setCachedResult(entry: CachedMediaResult): Promise<void> {
  const result = await chrome.storage.local.get(CACHE_KEY);
  const map = (result[CACHE_KEY] ?? {}) as CacheMap;
  map[entry.mediaKey] = entry;

  const keys = Object.keys(map);
  if (keys.length > MAX_CACHE_ENTRIES) {
    keys
      .sort((a, b) => map[a].createdAt - map[b].createdAt)
      .slice(0, keys.length - MAX_CACHE_ENTRIES)
      .forEach((k) => delete map[k]);
  }

  await chrome.storage.local.set({ [CACHE_KEY]: map });
}

export async function removeCachedResult(mediaKey: string): Promise<void> {
  const result = await chrome.storage.local.get(CACHE_KEY);
  const map = (result[CACHE_KEY] ?? {}) as CacheMap;
  if (mediaKey in map) {
    delete map[mediaKey];
    await chrome.storage.local.set({ [CACHE_KEY]: map });
  }
}

export async function clearSegmentCache(): Promise<void> {
  await chrome.storage.local.remove(CACHE_KEY);
}

// --- IndexedDB storage for the downloaded ONNX weights ---

interface StoredModelRecord {
  bytes: ArrayBuffer;
  sha256: string;
}

function openModelDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(MODEL_DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(MODEL_STORE_NAME)) {
        db.createObjectStore(MODEL_STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("Failed to open IndexedDB"));
  });
}

async function withModelStore<T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T> | null
): Promise<T | undefined> {
  const db = await openModelDb();
  try {
    return await new Promise<T | undefined>((resolve, reject) => {
      const tx = db.transaction(MODEL_STORE_NAME, mode);
      const req = run(tx.objectStore(MODEL_STORE_NAME));
      tx.oncomplete = () => resolve(req?.result);
      tx.onerror = () => reject(tx.error ?? new Error("IndexedDB transaction failed"));
      tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
    });
  } finally {
    db.close();
  }
}

export async function saveModelFile(file: ModelFile, bytes: ArrayBuffer): Promise<void> {
  await withModelStore("readwrite", (store) =>
    store.put({ bytes, sha256: file.sha256 } satisfies StoredModelRecord, file.name)
  );
}

/** Stored bytes of a pinned model file, or null when absent or from another model version. */
export async function loadModelFile(file: ModelFile): Promise<ArrayBuffer | null> {
  const record = await withModelStore<StoredModelRecord | undefined>("readonly", (store) =>
    store.get(file.name)
  );
  if (!record || record.sha256 !== file.sha256 || record.bytes.byteLength !== file.size) return null;
  return record.bytes;
}

export async function hasInstalledModels(): Promise<boolean> {
  const keys = await withModelStore<IDBValidKey[]>("readonly", (store) => store.getAllKeys());
  if (!MODEL_FILES.every((file) => keys?.includes(file.name))) return false;
  for (const file of MODEL_FILES) {
    if (!(await loadModelFile(file))) return false;
  }
  return true;
}

export async function deleteModelFiles(): Promise<void> {
  await withModelStore("readwrite", (store) => store.clear());
}
