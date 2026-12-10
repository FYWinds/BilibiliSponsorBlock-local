import type { BrowserContext, Page, Worker } from "@playwright/test";
import { expect, test } from "./fixtures/extension";
import { readLocalStorage, writeSyncStorage } from "./support/extensionStorage";
import { openRealBilibiliPage } from "./support/realBilibili";
import { sponsorBlockApiPattern } from "./support/serverConfig";
import { routeMockSponsorSegments } from "./support/sponsorBlockApi";
import { waitForBilibiliContentScript } from "./support/submissionNotice";

// The community database lists one sponsor read at 245.15–293.61 s for this video (2026-12).
const realVideoUrl = "https://www.bilibili.com/video/BV1fn85zFEnZ/";
const sponsorStart = 245.4;
const sponsorEnd = 293.8;
const boundaryTolerance = 2;
const localModelSource = 4;

type SendContentMessage = <TResponse = unknown>(message: unknown) => Promise<TResponse>;
type PageSegment = { UUID: string; segment: number[]; category: string; source?: number };
type ModelStatus = { ok: boolean; state: string; receivedBytes: number; totalBytes: number; error?: string };

/** Enables the feature and downloads the pinned weights through the options page. */
async function enableLocalDetectWithModel(
    context: BrowserContext,
    serviceWorker: Worker,
    extensionId: string
): Promise<void> {
    await writeSyncStorage(serviceWorker, { enableLocalDetect: true, localDetectThrottle: "full" });
    await expect.poll(() => serviceWorker.evaluate(async () =>
        (await chrome.scripting.getRegisteredContentScripts()).map((script) => script.id).sort()
    )).toEqual(["bsb-document-main", "bsb-local-detect-content", "bsb-local-detect-main"]);

    const options = await context.newPage();
    await options.goto(`chrome-extension://${extensionId}/options/options.html`);
    const send = (type: string) =>
        options.evaluate((messageType) => chrome.runtime.sendMessage({ type: messageType }), type) as Promise<ModelStatus>;
    const started = await send("LD_MODEL_DOWNLOAD");
    expect(started, JSON.stringify(started)).toMatchObject({ ok: true, state: "downloading" });
    await expect.poll(async () => {
        const status = await send("LD_MODEL_STATUS");
        if (status.state === "error") throw new Error(`Model download failed: ${status.error}`);
        return status.state;
    }, { timeout: 180_000, intervals: [2000] }).toBe("ready");
    await options.close();
}

async function localModelSegments(sendContentMessage: SendContentMessage): Promise<PageSegment[]> {
    const info = await sendContentMessage<{ sponsorTimes?: PageSegment[] }>({ message: "isInfoFound" });
    return (info?.sponsorTimes ?? []).filter((segment) => segment.source === localModelSource);
}

/** Boundaries move while the scan is partial; "ready" means the whole video was scanned. */
async function waitForFullScan(sendContentMessage: SendContentMessage): Promise<void> {
    await expect.poll(async () => (await sendContentMessage<{ status: { phase?: string } | null }>({
        message: "getLocalDetectStatus",
    })).status?.phase, { timeout: 120_000, intervals: [1000] }).toBe("ready");
}

/** Waits for the detector's sponsor segment and returns it. */
async function waitForDetectedSponsor(sendContentMessage: SendContentMessage): Promise<PageSegment> {
    await waitForFullScan(sendContentMessage);
    await expect.poll(async () => (await localModelSegments(sendContentMessage)).length).toBe(1);
    const [segment] = await localModelSegments(sendContentMessage);
    expect(segment.category).toBe("sponsor");
    expect(Math.abs(segment.segment[0] - sponsorStart)).toBeLessThan(boundaryTolerance);
    expect(Math.abs(segment.segment[1] - sponsorEnd)).toBeLessThan(boundaryTolerance);
    return segment;
}

async function videoTime(page: Page): Promise<number> {
    return await page.locator("#bilibili-player video").first().evaluate((video: HTMLVideoElement) => video.currentTime);
}

/** Plays from just before the detected segment and waits for the automatic skip past its end. */
async function playThroughSkip(page: Page, segment: PageSegment): Promise<void> {
    const video = page.locator("#bilibili-player video").first();
    await video.evaluate((element: HTMLVideoElement, time) => {
        element.muted = true;
        element.currentTime = time;
    }, segment.segment[0] - 3);
    // Signed-out sessions get a login dialog that pauses the player until it is closed.
    await expect.poll(() => video.evaluate((element: HTMLVideoElement) => {
        document.querySelector<HTMLElement>(".bili-mini-close-icon")?.click();
        if (element.paused) void element.play().catch(() => undefined);
        return element.currentTime;
    }), { timeout: 45_000, intervals: [500] }).toBeGreaterThan(segment.segment[1] - 1);
}

// Both playback engines carry their own policy branch for model segments.
(["legacy", "rules"] as const).forEach((engine) => test.describe(`@real local model segment source (${engine} engine)`, () => {
    test.beforeEach(async ({ extensionContext, extensionPage, extensionServiceWorker, extensionId }, testInfo) => {
        testInfo.setTimeout(360_000);
        await writeSyncStorage(extensionServiceWorker, { skipEngineMode: engine });
        await enableLocalDetectWithModel(extensionContext, extensionServiceWorker, extensionId);
        await openRealBilibiliPage(extensionPage, testInfo, realVideoUrl);
    });

    test("detects the sponsor read, skips it, and submits it after refinement", async ({
        extensionContext,
        extensionPage,
        sendContentMessage,
    }) => {
        const submissions: Array<Record<string, unknown>> = [];
        await extensionContext.route(sponsorBlockApiPattern("/api/skipSegments"), async (route) => {
            if (route.request().method() !== "POST") return route.fallback();
            const body = route.request().postDataJSON() as { segments: PageSegment[] };
            submissions.push(body);
            await route.fulfill({
                status: 200,
                contentType: "application/json; charset=utf-8",
                body: JSON.stringify(body.segments.map((segment, index) => ({ ...segment, UUID: `e2e-submitted-${index}` }))),
            });
        });

        await waitForBilibiliContentScript(extensionPage, sendContentMessage);
        const detected = await waitForDetectedSponsor(sendContentMessage);
        expect(detected.UUID).toMatch(/^lm-/);
        await expect(extensionPage.locator(".previewbar.sbLocalModel").first()).toBeAttached();

        await playThroughSkip(extensionPage, detected);
        const notice = extensionPage.locator(".sponsorSkipNotice").filter({ hasText: "微调并提交" });
        await expect(notice).toBeVisible();
        await expect(notice.getByRole("button", { name: "误判" })).toBeVisible();

        await notice.getByRole("button", { name: "微调并提交" }).click();
        const editor = extensionPage.locator("#sponsorTimeEditContainerSubmissionNotice0");
        await expect(editor).toBeVisible();
        await expect(extensionPage.locator("#sponsorTimeCategoriesSubmissionNotice0")).toHaveValue("sponsor");

        await extensionPage.locator("#sponsorTimePreviewButtonSubmissionNotice0").click();
        await extensionPage.locator("#submissionNoticeContainer").getByRole("button", { name: "提交", exact: true }).click();
        await expect.poll(() => submissions.length).toBe(1);

        const [submission] = submissions;
        expect(String(submission.userAgent)).toMatch(/\+ssn\/v1\.3$/);
        const submitted = submission.segments as Array<PageSegment & Record<string, unknown>>;
        expect(submitted).toHaveLength(1);
        expect(submitted[0].segment).toEqual(detected.segment);
        expect(submitted[0].category).toBe("sponsor");
        expect(submitted[0].UUID).not.toMatch(/^lm-/);
        expect(submitted[0]).not.toHaveProperty("fromLocalModel");

        // The accepted submission now covers the range, so the model segment is withdrawn.
        await expect.poll(() => localModelSegments(sendContentMessage)).toEqual([]);
    });

    test("a false-positive verdict undoes the skip and hides the range for this video", async ({
        extensionPage,
        extensionServiceWorker,
        sendContentMessage,
    }) => {
        await waitForBilibiliContentScript(extensionPage, sendContentMessage);
        const detected = await waitForDetectedSponsor(sendContentMessage);

        await playThroughSkip(extensionPage, detected);
        const notice = extensionPage.locator(".sponsorSkipNotice").filter({ hasText: "误判" });
        await notice.getByRole("button", { name: "误判" }).click();

        await expect.poll(() => videoTime(extensionPage)).toBeLessThan(detected.segment[1] - 5);
        await expect.poll(() => localModelSegments(sendContentMessage)).toEqual([]);
        const dismissed = await readLocalStorage<Record<string, unknown>>(extensionServiceWorker, "localDetectDismissed");
        expect(Object.keys(dismissed ?? {})).toHaveLength(1);

        // The verdict survives a reload: the same detection must not come back.
        await extensionPage.reload({ waitUntil: "domcontentloaded" });
        await waitForBilibiliContentScript(extensionPage, sendContentMessage);
        await waitForFullScan(sendContentMessage);
        expect(await localModelSegments(sendContentMessage)).toEqual([]);
    });
}));

test.describe("@real local detection gate", () => {
    test("leaves a video with server segments alone until the option is turned off", async ({
        extensionContext,
        extensionPage,
        extensionServiceWorker,
        extensionId,
        sendContentMessage,
    }, testInfo) => {
        testInfo.setTimeout(360_000);
        const bvid = new URL(realVideoUrl).pathname.split("/")[2];
        const pageList = await (await extensionContext.request.get(
            `https://api.bilibili.com/x/player/pagelist?bvid=${bvid}`
        )).json() as { data: Array<{ cid: number; duration: number }> };
        const [{ cid, duration }] = pageList.data;
        await routeMockSponsorSegments(extensionContext, bvid, [{
            segment: [10, 20], UUID: "1".repeat(64), category: "sponsor", actionType: "skip",
            cid: String(cid), videoDuration: duration,
        }]);
        await enableLocalDetectWithModel(extensionContext, extensionServiceWorker, extensionId);
        await openRealBilibiliPage(extensionPage, testInfo, realVideoUrl);
        await waitForBilibiliContentScript(extensionPage, sendContentMessage);

        const phase = async () => (await sendContentMessage<{ status: { phase?: string } | null }>({
            message: "getLocalDetectStatus",
        })).status?.phase;
        await expect.poll(phase, { timeout: 60_000, intervals: [500] }).toBe("held_by_host");
        // Held is final for the video: nothing may start the detector behind the host's back.
        const phases = new Set<string | undefined>();
        for (let second = 0; second < 8; second++) {
            await extensionPage.waitForTimeout(1000);
            phases.add(await phase());
        }
        expect([...phases]).toEqual(["held_by_host"]);
        expect(await localModelSegments(sendContentMessage)).toEqual([]);

        await writeSyncStorage(extensionServiceWorker, { localDetectSkipIfServerSegments: false });
        await waitForDetectedSponsor(sendContentMessage);
    });
});
