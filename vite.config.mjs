import { defineConfig } from "vite";
import { buildIdentityPlugin } from "./scripts/build-identity.mjs";

// Shaders are imported with Vite's built-in `?raw` (src/shaders/index.js):
// GLSL ES 3.00 for WebGL2 plus ES 1.00 copies for the WebGL1 fallback, no
// preprocessing. Do not reintroduce glslify unless a shader genuinely needs
// shared #pragma includes.

// Supported browsers (docs/release/supported-browsers.md). Keep the two in sync.
// Module workers + WebGL2 need Safari 15+; the Vite 7 default
// ("baseline-widely-available") is Chrome/Edge 107, Firefox 104, Safari 16.
const BROWSER_TARGET = ["chrome107", "edge107", "firefox104", "safari16"];

export default defineConfig({
  // Relative base: the bundle works from a site root or any sub-path. Runtime
  // (non-module) URLs must go through src/runtime/publicAsset.js, because a
  // plain "./img/x.png" string resolves against the page URL, not the module.
  base: "./",
  plugins: [buildIdentityPlugin()],
  // Keep .wasm in the module graph so rain-sim imports resolve without a
  // manual public/ copy (see src/rain/wasmEngine.js `?url` import).
  assetsInclude: ["**/*.wasm"],
  worker: {
    format: "es",
  },
  server: {
    fs: {
      // allow access to parent folder so we can reuse images from the original repo
      allow: [".."],
    },
  },
  build: {
    target: BROWSER_TARGET,
    // publicAsset.js finds the deploy root as `../` from any chunk, so every
    // chunk must stay one directory below it.
    assetsDir: "assets",
    // "hidden" emits .map files without a sourceMappingURL comment: stack traces
    // can be symbolicated from the CI artifact, but the public deploy neither
    // links nor serves them (deploy.py never uploads *.map).
    sourcemap: "hidden",
    // Regression tripwire, not a silencer: the largest chunk is the tree-shaken
    // Monaco entry (~4.0 MB min, 1.04 MB gz, see docs/release/build-baseline.md).
    // The limit sits just above it so any growth warns; lower it as the
    // performance issue splits Monaco.
    chunkSizeWarningLimit: 4200,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes("monaco-editor")) {
            return "monaco";
          }
          if (id.includes("node_modules")) {
            return "vendor";
          }
        },
      },
    },
  },
});
