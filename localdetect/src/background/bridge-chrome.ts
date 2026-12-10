import type { RuntimeRequest } from "../shared/messages";


const OFFSCREEN_DOCUMENT_PATH = "localdetect/offscreen.html";

export function createChromeOffscreenBridge() {
  let creatingOffscreen: Promise<void> | null = null;

  async function hasOffscreenDocument(): Promise<boolean> {
    const offscreenUrl = chrome.runtime.getURL(OFFSCREEN_DOCUMENT_PATH);

    if (typeof chrome.runtime.getContexts === "function") {
      const contexts = await chrome.runtime.getContexts({
        contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT],
        documentUrls: [offscreenUrl],
      });
      return contexts.length > 0;
    }

    const globalClients = (
      globalThis as unknown as {
        clients?: { matchAll?: () => Promise<Array<{ url: string }>> };
      }
    ).clients;
    if (globalClients && typeof globalClients.matchAll === "function") {
      const matched = await globalClients.matchAll();
      return matched.some((c) => c.url === offscreenUrl);
    }

    return false;
  }

  async function ensureOffscreenDocument(): Promise<void> {
    const exists = await hasOffscreenDocument();
    // A document that is still loading already counts as existing but cannot receive
    // messages yet, so a creation in flight is awaited before trusting `exists`.
    if (creatingOffscreen) {
      await creatingOffscreen;
      return;
    }
    if (exists) return;

    creatingOffscreen = (async () => {
      try {
        const reasons = [chrome.offscreen.Reason.WORKERS];
        if ("BATTERY_STATUS" in chrome.offscreen.Reason) {
          reasons.push(chrome.offscreen.Reason.BATTERY_STATUS);
        }
        await chrome.offscreen.createDocument({
          url: OFFSCREEN_DOCUMENT_PATH,
          reasons,
          justification:
            "Run local ONNX sponsor detection and monitor battery power when requested",
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (!msg.toLowerCase().includes("only a single offscreen document")) {
          throw err;
        }
      } finally {
        creatingOffscreen = null;
      }
    })();

    await creatingOffscreen;
  }

  return {
    hasActiveHost: hasOffscreenDocument,

    async forward<T>(message: RuntimeRequest): Promise<T> {
      await ensureOffscreenDocument();
      return new Promise<T>((resolve, reject) => {
        chrome.runtime.sendMessage({ ...message, target: "offscreen" }, (response: T) => {
          if (chrome.runtime.lastError) {
            reject(new Error(chrome.runtime.lastError.message || "Local inference IPC failed"));
            return;
          }
          resolve(response);
        });
      });
    },

    async close(): Promise<void> {
      if (!(await hasOffscreenDocument())) return;
      try {
        if (typeof chrome.offscreen?.closeDocument === "function") {
          await chrome.offscreen.closeDocument();
        }
      } catch {
        // Ignore if already closed
      }
    },

    isOffscreenSender(sender: chrome.runtime.MessageSender): boolean {
      return sender.url === chrome.runtime.getURL(OFFSCREEN_DOCUMENT_PATH);
    },
  };
}
