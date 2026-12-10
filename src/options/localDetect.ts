import Config from "../config";
import { StorageChangesObject } from "../config/config";
import { LOCAL_DETECT_CATEGORIES, LocalModelManageResponse } from "../localDetect/types";
import { showMessage } from "../render/MessageNotice";
import { Category } from "../types";
import { categoryDisplayName } from "../utils/categoryUtils";

type ModelCommand = "LD_MODEL_STATUS" | "LD_MODEL_DOWNLOAD" | "LD_MODEL_DELETE";
type ThresholdKey = "localDetectSponsorThreshold" | "localDetectOtherThreshold";

const MODEL_POLL_INTERVAL = 1000;

/** Resolves undefined where no detector background answers (Firefox, Safari, Chrome < 109). */
function sendModelCommand(type: ModelCommand): Promise<LocalModelManageResponse | undefined> {
    return new Promise((resolve) => {
        try {
            chrome.runtime.sendMessage({ type }, (response?: LocalModelManageResponse) => {
                // Read so a missing receiver is not reported as an unchecked error.
                void chrome.runtime.lastError;
                resolve(response);
            });
        } catch (e) {
            resolve(undefined);
        }
    });
}

function megabytes(bytes: number): string {
    return (bytes / 1024 / 1024).toFixed(1);
}

function setupCategories(container: HTMLElement): void {
    const checkboxes = LOCAL_DETECT_CATEGORIES.map((category) => {
        const checkbox = document.createElement("input");
        checkbox.type = "checkbox";
        checkbox.checked = Config.config.localDetectCategories.includes(category);
        checkbox.addEventListener("change", () => {
            Config.config.localDetectCategories = LOCAL_DETECT_CATEGORIES.filter((_, index) => checkboxes[index].checked);
        });
        const label = document.createElement("label");
        label.className = "local-detect-category";
        label.append(checkbox, categoryDisplayName(category as Category));
        container.append(label);
        return checkbox;
    });
}

function setupThresholds(element: HTMLElement): void {
    for (const input of element.querySelectorAll<HTMLInputElement>("input[data-threshold]")) {
        const key = input.dataset.threshold as ThresholdKey;
        input.value = String(Config.config[key]);
        input.addEventListener("change", () => {
            const value = Number(input.value);
            // The detector ignores values outside (0, 1); keep the last valid one.
            if (Number.isFinite(value) && value > 0 && value < 1) Config.config[key] = value;
            else input.value = String(Config.config[key]);
        });
    }
}

function setupModel(container: HTMLElement): void {
    const status = container.querySelector<HTMLElement>(".local-detect-model-status");
    const progress = container.querySelector<HTMLProgressElement>(".local-detect-model-progress");
    const download = container.querySelector<HTMLButtonElement>(".local-detect-model-download");
    const remove = container.querySelector<HTMLButtonElement>(".local-detect-model-delete");
    let pollTimer: ReturnType<typeof setTimeout> | undefined;

    const render = (response: LocalModelManageResponse | undefined): void => {
        download.disabled = remove.disabled = false;
        if (!response?.ok) {
            status.textContent = chrome.i18n.getMessage("localDetectModelUnsupported");
            progress.hidden = download.hidden = remove.hidden = true;
            return;
        }
        const { state, receivedBytes, totalBytes, version, error } = response;
        status.textContent = {
            missing: chrome.i18n.getMessage("localDetectModelMissing"),
            downloading: chrome.i18n.getMessage("localDetectModelDownloading",
                [megabytes(receivedBytes), totalBytes > 0 ? megabytes(totalBytes) : "?"]),
            ready: chrome.i18n.getMessage("localDetectModelReady", version),
            error: chrome.i18n.getMessage("localDetectModelError", error ?? ""),
        }[state];
        progress.hidden = state !== "downloading";
        if (totalBytes > 0) {
            progress.max = totalBytes;
            progress.value = receivedBytes;
        } else {
            progress.removeAttribute("value");
        }
        download.hidden = state === "ready" || state === "downloading";
        remove.hidden = state === "missing" || state === "downloading";
    };

    const run = async (command: ModelCommand): Promise<LocalModelManageResponse | undefined> => {
        clearTimeout(pollTimer);
        download.disabled = remove.disabled = true;
        const response = await sendModelCommand(command);
        if (command !== "LD_MODEL_STATUS" && response?.ok === false) {
            showMessage(chrome.i18n.getMessage("localDetectModelActionFailed", response.error), "error");
            return run("LD_MODEL_STATUS");
        }
        render(response);
        if (response?.ok && response.state === "downloading" && Config.config.enableLocalDetect) {
            pollTimer = setTimeout(() => void run("LD_MODEL_STATUS"), MODEL_POLL_INTERVAL);
        }
        return response;
    };

    // Weights are not bundled: turning the feature on fetches them once.
    const refresh = async (downloadIfMissing: boolean): Promise<void> => {
        const response = await run("LD_MODEL_STATUS");
        if (downloadIfMissing && response?.ok && response.state === "missing") await run("LD_MODEL_DOWNLOAD");
    };

    download.addEventListener("click", () => void run("LD_MODEL_DOWNLOAD"));
    remove.addEventListener("click", () => {
        if (confirm(chrome.i18n.getMessage("localDetectModelDeleteConfirm"))) void run("LD_MODEL_DELETE");
    });
    Config.configSyncListeners.push((changes: StorageChangesObject) => {
        if (!("enableLocalDetect" in changes)) return;
        clearTimeout(pollTimer);
        if (Config.config.enableLocalDetect) void refresh(true);
    });
    // Disabled: the detector stays untouched until the user opts in.
    if (Config.config.enableLocalDetect) void refresh(false);
}

/** Categories, thresholds and model download controls of the local detection section. */
export function setupLocalDetectOptions(element: HTMLElement): void {
    setupCategories(element.querySelector<HTMLElement>(".local-detect-categories"));
    setupThresholds(element);
    setupModel(element.querySelector<HTMLElement>(".local-detect-model"));
}
