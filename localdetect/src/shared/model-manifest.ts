/**
 * Pinned SponsorSkipperNet weights. The ONNX files are downloaded on first use
 * and verified against these digests before they are stored.
 */

export const MODEL_VERSION = "v1.3";

/** std-microblock/SponsorSkipperNet commit the weights are pinned to. */
export const MODEL_UPSTREAM_COMMIT = "b42c960cd99d88538ff6a4ac37a04ee5cb15af32";

export const MODEL_DEFAULT_BASE_URL = `https://raw.githubusercontent.com/std-microblock/SponsorSkipperNet/${MODEL_UPSTREAM_COMMIT}/weights/`;

export interface ModelFile {
  name: string;
  size: number;
  sha256: string;
}

export const MODEL_ENCODER_FILE: ModelFile = {
  name: "sensevoice_encoder.onnx",
  size: 30255375,
  sha256: "c76ee2093fec70f6b2bc97db932296c5477cf46c538d6b54cfc1124b5706851c",
};

export const MODEL_HEAD_FILE: ModelFile = {
  name: "sponsor_head.onnx",
  size: 6039221,
  sha256: "a310d6ad9ddec5da1fdb335dc2cd0f8ed93bf9ddc8bb07c21d260c953dde34e0",
};

export const MODEL_FILES: readonly ModelFile[] = [MODEL_ENCODER_FILE, MODEL_HEAD_FILE];

export const MODEL_TOTAL_BYTES = MODEL_FILES.reduce((sum, file) => sum + file.size, 0);

/** Error prefix the content orchestrator treats as fatal for the current page. */
export const MODEL_NOT_INSTALLED_ERROR = "Local model not installed";

export function resolveModelBaseUrl(raw: unknown): string {
  const base = typeof raw === "string" ? raw.trim() : "";
  if (!base) return MODEL_DEFAULT_BASE_URL;
  return base.endsWith("/") ? base : `${base}/`;
}
