/**
 * Hand-off to BilibiliSponsorBlock's content script. Both scripts run in the same isolated
 * world and share one `EventTarget` on `globalThis`; nothing is exposed to the page.
 *
 *   detector -> host: "result" (full segment list for the bound media), "status"
 *   host -> detector: "request-state" (replay the latest result and status), "reanalyze"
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

  constructor(onReanalyze: (forceRefresh: boolean) => void) {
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
