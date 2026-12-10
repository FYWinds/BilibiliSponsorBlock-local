/**
 * Bundles the local detector (ported from SponsorSkipperNet) into `dist/localdetect/`.
 * Runs after webpack; Chromium builds only.
 *
 *   node localdetect/build.mjs [--dev]
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";

const rootDir = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.resolve(rootDir, "../dist/localdetect");
const ortDistDir = path.resolve(rootDir, "../node_modules/onnxruntime-web/dist");
const devMode = process.argv.includes("--dev");

// onnxruntime-web/webgpu loads the asyncify WASM runtime.
const ORT_ASSETS = ["ort-wasm-simd-threaded.asyncify.mjs", "ort-wasm-simd-threaded.asyncify.wasm"];

const entries = [
  { in: "src/background/index.ts", out: "background.js", format: "iife" },
  { in: "src/content/index.ts", out: "content.js", format: "iife" },
  { in: "src/injected/media-hook.ts", out: "injected.js", format: "iife" },
  { in: "src/offscreen/index.ts", out: "offscreen.js", format: "esm" },
  { in: "src/offscreen/inference-worker.ts", out: "inference-worker.js", format: "esm" },
];

fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(path.join(outDir, "ort"), { recursive: true });

fs.cpSync(path.join(rootDir, "public/offscreen.html"), path.join(outDir, "offscreen.html"));
fs.cpSync(path.join(rootDir, "public/models"), path.join(outDir, "models"), { recursive: true });
for (const file of ORT_ASSETS) {
  fs.cpSync(path.join(ortDistDir, file), path.join(outDir, "ort", file));
}

await Promise.all(
  entries.map((entry) =>
    esbuild.build({
      entryPoints: [path.join(rootDir, entry.in)],
      outfile: path.join(outDir, entry.out),
      bundle: true,
      minify: !devMode,
      sourcemap: devMode ? "inline" : false,
      format: entry.format,
      target: "chrome116",
      logLevel: "warning",
    })
  )
);

console.log(`[localdetect] built ${entries.length} bundles into ${path.relative(process.cwd(), outDir)}`);
