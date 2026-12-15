# Build baseline

Measured at commit `bb4397d` (the release track's starting point), Node 22.23,
fresh `npm ci`. Use this table to prove (or refute) improvement in the
performance issue. Sizes are minified bytes / `gzip -9` bytes, source maps
excluded. `dist/` is **16 MB, 34 files** without maps (the maps add ~46 MB and
are never deployed).

| Asset | Raw | Gzip |
| --- | ---: | ---: |
| `monaco-*.js` (tree-shaken entry points) | 4,020.7 kB | 1,033.1 kB |
| `ts.worker-*.js` | 7,031.8 kB | 1,537.5 kB |
| `css.worker-*.js` | 1,051.4 kB | 236.9 kB |
| `html.worker-*.js` | 714.1 kB | 186.4 kB |
| `json.worker-*.js` | 404.0 kB | 119.3 kB |
| `editor.worker-*.js` | 272.8 kB | 81.6 kB |
| `vendor-*.js` (three) | 525.0 kB | 130.1 kB |
| `index-*.js` (app) | 354.6 kB | 103.9 kB |
| `index-*.css` | 231.1 kB | 35.3 kB |
| `monaco-*.css` | 162.2 kB | 24.7 kB |
| `codicon-*.ttf` | 141.0 kB | 68.6 kB |
| `rain_sim-*.wasm` | 35.6 kB | 14.9 kB |
| `rainSimWorker-*.js` | 14.6 kB | — |
| `img/night.jpg`, `img/city.jpg` | 478.0 / 183.2 kB | 471.2 / 167.5 kB |
| **All files (34)** | **16,246 kB** | **4,804 kB** |

The same commit built with the original Vite 5.4.21 gave monaco 4,060 kB
(1,051.5 kB gz), ts.worker 7,042 kB, index 359.9 kB (106.2 kB gz): the Vite 7
upgrade did not grow the bundle. (The issue's older table — monaco 3.7 MB,
ts.worker 4.8 MB — came from an earlier commit.)

`night.jpg`, `city.jpg`, `iphone.svg`, `logo.svg`, `drop-shine*.png` and the
`texture-{drizzle,fallout,storm-lightning}-*` PNGs are copied from `public/img/`
whether or not they are referenced; auditing them is a performance-issue task.

## Compile policy (`vite.config.mjs`)

- **`build.target`** — see `supported-browsers.md`.
- **`build.sourcemap: "hidden"`** — `.map` files are written but unlinked; CI
  uploads them as a separate artifact, `deploy.py` never uploads them.
- **`build.chunkSizeWarningLimit: 4200`** — not a silencer: it sits just above the
  largest main-graph chunk (monaco, 4,021 kB), so *any* growth warns. Monaco can
  only shrink via lazy loading (performance issue); lower the limit as it does.
  Worker bundles are emitted separately and are not subject to the warning.
- **`build.assetsDir: "assets"`** is pinned because `src/runtime/publicAsset.js`
  finds the deploy root as `../` from any chunk (test-enforced).

## Toolchain

- Node 22 (`.nvmrc`, `engines.node >=22`). **`npm ci`, not `npm install`,** is the
  reproducible path: it installs exactly `package-lock.json`.
- Vite 7.3 (was 5.4). Vite 8 (Rolldown) was **not** evaluated: it is a different
  bundler, and a chunking change of that size belongs with the performance work.
- `vite.config.js` became `vite.config.mjs`, which removes Vite's "CJS build of
  Vite's Node API is deprecated" warning without changing `package.json` type.

## `npm audit`

`npm audit` reports **0 vulnerabilities** (prod and dev). To get there:

- `npm audit fix` (rollup, postcss, nanoid, source-map-js).
- `vite` 5 → 7 and `esbuild` 0.21 → 0.28 (dev-server request-forgery advisory).
- `monaco-editor@0.56` depends on `dompurify@3.4.8`, which has several advisories
  fixed in 3.5.x, and no monaco release bundles a fixed copy (0.58 pins 3.4.17).
  `package.json` therefore carries `"overrides": { "dompurify": "^3.5.1" }`.
  Monaco's use of DOMPurify is its internal markdown/hover rendering; the build,
  tests and smoke suite pass with the override. Drop the override once Monaco
  ships a patched dependency.

## Lint position

There is no linter, deliberately: adding ESLint repo-wide before the release
would be churn across ~hundreds of files. The gate is `npm run check` (esbuild
parse of every `src/**/*.js` + lens audit), `npm run typecheck` (the
`// @ts-check` seams in `jsconfig.json`), `tests/architecture.test.js`
(structural rules) and `npm run check:secrets`. Revisit a warn-only ESLint
baseline scoped to `src/` after the release.
