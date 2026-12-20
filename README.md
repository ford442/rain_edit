# rain-2 — Monaco + dual rain layers

## Quick start

1. Use Node 22 (`nvm use`, see `.nvmrc`) and install dependencies: `npm ci`
2. Run dev server: `npm run dev`
3. Open http://localhost:5173

## Validation

```bash
# Focused Node tests
npm test

# Parse every src/**/*.js file with esbuild
npm run check

# Type-check the annotated seams
npm run typecheck

# Production build
npm run build

# Canonical browser smoke (one-time setup: npx playwright install chromium)
npm run test:smoke

# Complete local CI gate: check, typecheck, test, build, check:secrets, test:smoke
npm run ci
```

The Playwright smoke starts Vite itself and verifies that Monaco initializes and
both rain canvases are visible and sized. `npm run ci` is the whole gate —
there are no other verification scripts in the tree.

## Notes

- Vite bundles Monaco directly. Worker and language registration lives in
  `src/editor/setupMonaco.js`; no Monaco Vite plugin is installed.
- Shaders are authored as GLSL ES 3.00 (`src/shaders/*.vert|frag`) with
  GLSL ES 1.00 copies (`*.es100.*`) for the WebGL1 fallback, imported verbatim
  with Vite's `?raw` through `src/shaders/index.js`. There is no shader
  preprocessor (glslify was removed). See `docs/rendering-contexts.md`.
- Textures live in `public/img/`. Load them through `publicAssetUrl()` (`src/runtime/publicAsset.js`) so they resolve wherever the app is mounted.
- Backend: File Cabinet / VPS Files talk to `https://storage.noahcohn.com`; override at build time with `VITE_STORAGE_BASE_URL` (see `.env.example`).
- `npm audit` is clean; `docs/release/build-baseline.md` records how, the lint position and the bundle-size baseline. Supported browsers: `docs/release/supported-browsers.md`.

## Deployment

1. Build: `npm run build` (writes `dist/version.json` with the commit SHA).
2. Get the storage manager's deploy token. Never commit it.
3. Export it, plus the public URL, in the current shell:
   `export DEPLOY_TOKEN='<token>' DEPLOY_PREVIEW_URL='<url>'` (`DEPLOY_ENDPOINT` defaults to the storage manager)
4. Rehearse, then deploy: `python deploy.py --target preview --dry-run`, then `python deploy.py --target preview`.

`deploy.py` reads only the process environment (never `.env`), exits before any
network request when credentials are missing, and refuses a dirty tree or a
stale `dist/`. Host headers, the storage manager contract, token rotation and the open
host decisions are in `docs/release/hosting.md`. Capture release evidence with
`node scripts/capture-state.mjs <url>` (template: `docs/release/state-of-the-app.md`).
