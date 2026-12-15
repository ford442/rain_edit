# Supported browsers

`build.target` in `vite.config.mjs` is `chrome107, edge107, firefox104, safari16`
(Vite 7's "baseline widely available" set, written down explicitly). Keep this
file and `BROWSER_TARGET` in sync.

| Browser | Minimum | Why |
| --- | --- | --- |
| Chrome / Edge (desktop + Android) | 107 | build target; WebGL2, module workers, OffscreenCanvas |
| Firefox | 104 | build target; module workers need 114 — see below |
| Safari (macOS / iOS) | 16 | build target; module workers need 15, worker `OffscreenCanvas` needs 16.4 |

Feature fallbacks the app already has (see `docs/rendering-contexts.md`,
`docs/water-map-sim.md`):

- **WebGL2 → WebGL1**: rain uses the `*.es100.*` shader copies.
- **Water-map worker → main thread**: without worker `OffscreenCanvas` support
  (Safari < 16.4) the sim falls back to `src/vendor/raindrops.js`.
- **WebGPU** is optional and only used by the WGSL shader preview.

Module workers are required (`worker.format: "es"`): the Monaco language
workers and the rain-sim worker are ES-module workers. **Firefox needs 114+
for module workers**, so the effective Firefox floor for a fully working editor
is 114, even though the syntax target is 104. Raising `firefox104` to
`firefox114` in `BROWSER_TARGET` would make the two agree; that is deliberately
left to the compatibility audit in the polish/hardening issues rather than
changed in the build-baseline release track.

Not supported: Internet Explorer, legacy Edge, browsers without WebGL.

The app does **not** need cross-origin isolation (no `SharedArrayBuffer`), so
hosts should not send COOP/COEP headers (`docs/release/hosting.md`).
