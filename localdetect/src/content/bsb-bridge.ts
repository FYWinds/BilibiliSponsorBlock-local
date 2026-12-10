/**
 * Hand-off to BilibiliSponsorBlock's content script. Both scripts run in the same isolated
 * world and share one `EventTarget` on `globalThis`; nothing is exposed to the page.
 *
 *   detector -> host: "result" (full segment list for the bound media), "status",
 *                     "request-gate" (replay the gate)
 *   host -> detector: "request-state" (replay the latest result and status), "reanalyze",
 *                     "gate" (whether a page may be analysed)
 */
import { buildCanonicalPageBase } from "../core/media-sniffer";
import type { AnalysisStatus, ExtensionSettings, SponsorSegment, TimeRange } from "../shared/types";

const BRIDGE_GLOBAL_KEY = "__BSB_LOCAL_DETECT_BRIDGE__";

export interface LocalDetectResult {
  mediaKey: string;
  /** `location.href` when the media was bound. */
  pageUrl: string;
  /** Seconds, 0 if unknown. */
  duration: number;
  segments: Array<Pick<SponsorSegment, "id" | "category" | "start" | "end" | "confidence">>;
  scannedRanges: TimeRange[];
}

export type LocalDetectStatus = Pick<
  AnalysisStatus,
  "mediaKey" | "phase" | "message" | "progress" | "error"
>;

/** The host's say on analysing one page; "pending" while it has not decided. */
export interface HostGate {
  pageUrl: string;
  verdict: "pending" | "allow" | "deny";
}

/** "wait": the host has no verdict for the page yet. */
export type HostGateState = "allow" | "deny" | "wait";

/**
 * Receives what the orchestrator would otherwise hand to its own skip UI: the host
 * extension owns skipping, notices and the progress bar.
 */
export class BsbBridge {
  private readonly target: EventTarget;
  private media: HTMLMediaElement | null = null;
  private mediaKey = "";
  private pageUrl = window.location.href;
  private pageBase = buildCanonicalPageBase(window.location.href);
  private monitor: ((time: number) => void) | null = null;
  private result: LocalDetectResult;
  private lastStatus: LocalDetectStatus | null = null;
  private enabled = false;
  private navigationSuspended = false;
  private adSuspended = false;
  private gate: HostGate | null = null;

  constructor(onReanalyze: (forceRefresh: boolean) => void, onGateChange: () => void) {
    const holder = globalThis as unknown as Record<string, EventTarget | undefined>;
    this.target = holder[BRIDGE_GLOBAL_KEY] ??= new EventTarget();
    this.result = this.emptyResult();
    this.target.addEventListener("request-state", () => {
      this.publishResult();
      if (this.lastStatus) this.emit("status", this.lastStatus);
    });
    this.target.addEventListener("reanalyze", (event) => {
      onReanalyze((event as CustomEvent<{ forceRefresh?: boolean }>).detail?.forceRefresh === true);
    });
    this.target.addEventListener("gate", (event) => {
      const gate = (event as CustomEvent<Partial<HostGate> | null>).detail;
      if (
        typeof gate?.pageUrl !== "string" ||
        (gate.verdict !== "pending" && gate.verdict !== "allow" && gate.verdict !== "deny")
      ) return;
      this.gate = { pageUrl: gate.pageUrl, verdict: gate.verdict };
      onGateChange();
    });
  }

  /** The host's verdict for `pageBase`, by default the page now in the address bar. */
  gateState(pageBase = buildCanonicalPageBase(window.location.href)): HostGateState {
    if (!this.gate || buildCanonicalPageBase(this.gate.pageUrl) !== pageBase) return "wait";
    return this.gate.verdict === "pending" ? "wait" : this.gate.verdict;
  }

  /** The host named `pageBase` and has not decided: it is looking that page up (again). */
  isGatePendingFor(pageBase: string): boolean {
    return this.gate?.verdict === "pending" && buildCanonicalPageBase(this.gate.pageUrl) === pageBase;
  }

  /** Resolves once the host allows the current page, or when `signal` aborts. */
  waitUntilAllowed(signal: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      const settle = (): void => {
        if (!signal.aborted && this.gateState() !== "allow") return;
        this.target.removeEventListener("gate", settle);
        signal.removeEventListener("abort", settle);
        resolve();
      };
      // Registered after the constructor's listener, so `this.gate` is current when it runs.
      this.target.addEventListener("gate", settle);
      signal.addEventListener("abort", settle);
      this.target.dispatchEvent(new Event("request-gate"));
      settle();
    });
  }

  setMedia(media: HTMLMediaElement, mediaKey: string): void {
    if (this.media !== media) {
      this.detachMedia();
      this.media = media;
      media.addEventListener("timeupdate", this.onTimeUpdate);
      media.addEventListener("seeking", this.onTimeUpdate);
    }
    if (this.mediaKey !== mediaKey) {
      this.mediaKey = mediaKey;
      this.bindPage();
    }
  }

  setPlaybackMonitor(cb: ((time: number) => void) | null): void {
    this.monitor = cb;
  }

  setSegments(segments: SponsorSegment[], duration: number, scannedRanges: TimeRange[]): void {
    this.result = {
      mediaKey: this.mediaKey,
      pageUrl: this.currentPageUrl(),
      duration: Number.isFinite(duration) && duration > 0 ? duration : 0,
      segments: segments.map(({ id, category, start, end, confidence }) => ({
        id,
        category,
        start,
        end,
        confidence,
      })),
      scannedRanges,
    };
    this.publishResult();
  }

  setStatus(status: AnalysisStatus): void {
    const { mediaKey, phase, message, progress, error } = status;
    this.lastStatus = { mediaKey, phase, message, progress, error };
    this.emit("status", this.lastStatus);
  }

  setSettings(settings: ExtensionSettings): void {
    this.setWithholdFlag("enabled", settings.enabled);
  }

  /** The page is between two videos; the bound media's segments must not reach the new one. */
  setNavigationSuspended(suspended: boolean): void {
    this.setWithholdFlag("navigationSuspended", suspended);
  }

  /** A platform ad is playing in the media element; its timeline is not the video's. */
  setAdSuspended(suspended: boolean): void {
    this.setWithholdFlag("adSuspended", suspended);
  }

  /** The bound media is going away; withdraw its segments from the host. */
  resetForNavigation(): void {
    this.mediaKey = "";
    this.bindPage();
    this.result = this.emptyResult();
    this.publishResult();
  }

  destroy(): void {
    this.detachMedia();
    this.monitor = null;
  }

  private bindPage(): void {
    this.pageUrl = window.location.href;
    this.pageBase = buildCanonicalPageBase(this.pageUrl);
  }

  /**
   * The site rewrites tracking parameters in place after load. While the address still
   * names the bound page, report it as it is now; otherwise keep the stale one so the
   * host rejects the result.
   */
  private currentPageUrl(): string {
    const href = window.location.href;
    return buildCanonicalPageBase(href) === this.pageBase ? href : this.pageUrl;
  }

  private setWithholdFlag(flag: "enabled" | "navigationSuspended" | "adSuspended", value: boolean): void {
    if (this[flag] === value) return;
    this[flag] = value;
    this.publishResult();
  }

  private emptyResult(): LocalDetectResult {
    return { mediaKey: "", pageUrl: window.location.href, duration: 0, segments: [], scannedRanges: [] };
  }

  /** While withheld the host sees an empty result; the real one is replayed afterwards. */
  private publishResult(): void {
    const withheld = !this.enabled || this.navigationSuspended || this.adSuspended;
    this.emit("result", withheld ? this.emptyResult() : { ...this.result, pageUrl: this.currentPageUrl() });
  }

  private emit(type: "result" | "status", detail: LocalDetectResult | LocalDetectStatus): void {
    this.target.dispatchEvent(new CustomEvent(type, { detail }));
  }

  private readonly onTimeUpdate = (): void => {
    const time = this.media?.currentTime;
    if (this.monitor && typeof time === "number" && Number.isFinite(time)) this.monitor(time);
  };

  private detachMedia(): void {
    this.media?.removeEventListener("timeupdate", this.onTimeUpdate);
    this.media?.removeEventListener("seeking", this.onTimeUpdate);
    this.media = null;
  }
}
