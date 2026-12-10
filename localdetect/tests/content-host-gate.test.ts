// @vitest-environment happy-dom
// @vitest-environment-options {"url":"https://video.example.com/video/first"}

import { afterEach, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS } from "../src/shared/categories";
import { MEDIA_HOOK_CHANNEL } from "../src/shared/messages";

vi.mock("../src/core/media-element-finder", () => ({
  findPrimaryMediaElement: () => document.querySelector("video"),
}));

vi.mock("../src/shared/storage", () => ({
  BSB_SETTING_KEYS: [],
  loadSettings: async () => DEFAULT_SETTINGS,
}));

function sendHookMessage(data: Record<string, unknown>): void {
  window.dispatchEvent(new MessageEvent("message", {
    source: window,
    data: { channel: MEDIA_HOOK_CHANNEL, ...data },
  }));
}

afterEach(() => {
  window.dispatchEvent(new Event("beforeunload"));
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("requests no audio before the host allows the page, and stops when it denies it", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
  vi.stubGlobal("chrome", {
    runtime: {
      sendMessage: vi.fn((_message, callback) => callback({ ok: false })),
      onMessage: { addListener: vi.fn() },
    },
    storage: { onChanged: { addListener: vi.fn() } },
  });
  const fetchMedia = vi.spyOn(window, "fetch").mockImplementation(async () =>
    new Response(null, { status: 404 })
  );
  const player = document.createElement("video");
  let source = "blob:https://video.example.com/first";
  let duration = 300;
  Object.defineProperties(player, {
    currentSrc: { get: () => source },
    duration: { get: () => duration },
    readyState: { value: 1 },
  });
  document.body.append(player);

  const observeStream = (url: string) => sendHookMessage({
    kind: "NETWORK_AUDIO_URL",
    url,
    requestRange: "bytes=0-65535",
    status: 206,
    contentType: "audio/mp4",
    timestamp: Date.now(),
    requestStartedAt: Date.now(),
  });

  const holder = globalThis as unknown as Record<string, EventTarget | undefined>;
  const bridge = holder.__BSB_LOCAL_DETECT_BRIDGE__ ??= new EventTarget();
  const statuses: string[] = [];
  bridge.addEventListener("status", (event) => {
    statuses.push((event as CustomEvent<{ phase: string }>).detail.phase);
  });
  let gate = { pageUrl: window.location.href, verdict: "pending" };
  const announce = (verdict: string, pageUrl = window.location.href) => {
    gate = { pageUrl, verdict };
    bridge.dispatchEvent(new CustomEvent("gate", { detail: gate }));
  };
  bridge.addEventListener("request-gate", () => bridge.dispatchEvent(new CustomEvent("gate", { detail: gate })));

  // Bootstraps on import, so it has to load after the stubs above.
  await import("../src/content/index");
  document.dispatchEvent(new Event("DOMContentLoaded"));
  observeStream("https://cdn.example.com/tracks/first-audio.m4s");
  await vi.advanceTimersByTimeAsync(5000);
  expect(fetchMedia).not.toHaveBeenCalled();

  announce("allow");
  await vi.advanceTimersByTimeAsync(500);
  expect(fetchMedia).toHaveBeenCalledTimes(1);

  // The verdict for the first page says nothing about the next one.
  window.history.pushState({}, "", "/video/second");
  sendHookMessage({ kind: "URL_CHANGED", method: "pushState" });
  source = "blob:https://video.example.com/second";
  duration = 420;
  player.dispatchEvent(new Event("emptied"));
  player.dispatchEvent(new Event("loadedmetadata"));
  observeStream("https://cdn.example.com/tracks/second-audio.m4s");
  await vi.advanceTimersByTimeAsync(8000);
  expect(fetchMedia).toHaveBeenCalledTimes(1);

  announce("deny");
  await vi.advanceTimersByTimeAsync(3000);
  expect(fetchMedia).toHaveBeenCalledTimes(1);
  expect(statuses.at(-1)).toBe("held_by_host");

  // The host changed its mind for this page (the option was turned off).
  announce("allow");
  await vi.advanceTimersByTimeAsync(3000);
  expect(fetchMedia).toHaveBeenCalledTimes(2);
  expect(fetchMedia.mock.calls[1][0]).toBe("https://cdn.example.com/tracks/second-audio.m4s");
});
