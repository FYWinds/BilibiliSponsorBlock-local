/**
 * Downloads the pinned ONNX weights into IndexedDB. Runs in the offscreen document so a
 * multi-megabyte transfer is not cut short by the service worker going idle.
 */
import type { ModelManageResponse } from "../shared/messages";
import {
  MODEL_FILES,
  MODEL_TOTAL_BYTES,
  MODEL_VERSION,
  type ModelFile,
} from "../shared/model-manifest";
import { deleteModelFiles, hasInstalledModels, loadModelFile, saveModelFile } from "../shared/storage";

let receivedBytes = 0;
let activeDownload: AbortController | null = null;
let lastError: string | undefined;

export async function getModelStatus(): Promise<ModelManageResponse> {
  const base = { ok: true as const, totalBytes: MODEL_TOTAL_BYTES, version: MODEL_VERSION };
  if (activeDownload) return { ...base, state: "downloading", receivedBytes };
  if (await hasInstalledModels()) return { ...base, state: "ready", receivedBytes: MODEL_TOTAL_BYTES };
  if (lastError) return { ...base, state: "error", receivedBytes: 0, error: lastError };
  return { ...base, state: "missing", receivedBytes: 0 };
}

async function downloadFile(baseUrl: string, file: ModelFile, signal: AbortSignal): Promise<void> {
  const resp = await fetch(baseUrl + file.name, { signal, cache: "no-store" });
  if (!resp.ok || !resp.body) throw new Error(`${file.name}: HTTP ${resp.status}`);

  const bytes = new Uint8Array(file.size);
  let offset = 0;
  const reader = resp.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (offset + value.byteLength > file.size) {
      await reader.cancel();
      throw new Error(`${file.name}: larger than the expected ${file.size} bytes`);
    }
    bytes.set(value, offset);
    offset += value.byteLength;
    receivedBytes += value.byteLength;
  }
  if (offset !== file.size) throw new Error(`${file.name}: got ${offset} of ${file.size} bytes`);

  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  const hex = Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
  if (hex !== file.sha256) throw new Error(`${file.name}: SHA-256 mismatch`);

  await saveModelFile(file, bytes.buffer);
}

/** Starts (or joins) the download; `onInstalled` runs once every file is verified and stored. */
export function startModelDownload(baseUrl: string, onInstalled: () => void): Promise<ModelManageResponse> {
  if (!activeDownload) {
    const ctrl = new AbortController();
    activeDownload = ctrl;
    receivedBytes = 0;
    lastError = undefined;
    void (async () => {
      try {
        for (const file of MODEL_FILES) {
          if (await loadModelFile(file)) {
            receivedBytes += file.size;
          } else {
            const before = receivedBytes;
            try {
              await downloadFile(baseUrl, file, ctrl.signal);
            } catch (error) {
              receivedBytes = before;
              throw error;
            }
          }
        }
        activeDownload = null;
        onInstalled();
      } catch (error) {
        activeDownload = null;
        if (!ctrl.signal.aborted) {
          lastError = error instanceof Error ? error.message : String(error);
        }
      }
    })();
  }
  return getModelStatus();
}

export async function deleteModels(): Promise<ModelManageResponse> {
  activeDownload?.abort();
  activeDownload = null;
  lastError = undefined;
  await deleteModelFiles();
  return getModelStatus();
}
