# Editor: Monaco 0.56, shader languages, preview, search

## Monaco wiring (`src/editor/setupMonaco.js`)

`monaco-editor` 0.56 ships tree-shakeable entry points. The bare
`monaco-editor` import still loads every language, feature and the LSP client,
so `setupMonaco.js` composes a smaller editor and is the **only** runtime
importer of Monaco (`tests/architecture.test.js`):

| Import | Provides |
| --- | --- |
| `monaco-editor/editor.js` | core API (`monaco.editor`, `monaco.languages`, …) |
| `monaco-editor/features/register.all.js` | find widget, multi-cursor, folding, sticky scroll, unicode highlight, … |
| `monaco-editor/languages/definitions/<id>/register.js` | lazy Monarch grammars for every id `fileLanguages.js` can produce |
| `monaco-editor/languages/features/{json,css,html,typescript}/register.js` | language services (validation, completion) |

Workers stay ESM `?worker` imports routed by `MonacoEnvironment.getWorker`
(labels `json`, `css`/`scss`/`less`, `html`/`handlebars`/`razor`,
`typescript`/`javascript`, else the editor worker). Always use the `.js`
subpath: Vite 5 fails to resolve some extensionless subpaths (e.g.
`monaco-editor/languages/features/json/register`). Everything else imports
`{ monaco }` from `setupMonaco.js`; JSDoc types use
`import("monaco-editor/editor.js")`.

Bundle (production build, `dist/assets/monaco-*.js`): 3,719.75 kB
(937 kB gzip) on 0.43 → 4,060.06 kB (1,051.5 kB gzip) on 0.56 with the
trimmed language set; the bare `monaco-editor` entry measured 4,490.26 kB
(1,154.4 kB gzip). The 0.56 core itself is the growth, not the shader
tooling (the app chunk `index-*.js` is ~355 kB).

## Languages

- **GLSL**: Monaco has none. `src/editor/languages/glsl.js` is a data-only
  Monarch tokenizer + language configuration (keywords, types, built-ins,
  `#` directives), registered by `registerCustomLanguages()` for `.glsl`,
  `.frag`, `.vert`, `.fs`, `.vs`, `.comp`, `.geom`, `.tesc`, `.tese`.
- **WGSL**: Monaco's own `wgsl` definition.
- `src/editor/languages/fileLanguages.js` is the one file-name → language
  map (cabinet, VPS browser, local folder/OPFS, session restore).
  `resolveDocumentLanguage()` lets a known extension win, then sniffs shader
  source (`sniffShaderLanguage`) — the cabinet's shader endpoint reports
  `"wgsl"` for GLSL and WGSL alike. Sessions saved with shader tabs as
  `plaintext` are re-derived from the file name on restore.

## Live shader preview (`src/editor/ShaderPreview.js`)

When the active model is `glsl` or `wgsl`, the `#shader-preview` pane
(fixed, top-right, above every rain layer) compiles it 250 ms after each edit
and on every tab switch, then writes compiler errors as Monaco markers
(owner `shader-preview`). Pure logic lives in `shaderPreviewCore.js`
(tested in `tests/shader-preview.test.js`).

**GLSL** compiles through `rendering/shaderProgram.js` `buildProgram` in a
WebGL context from `createGLContext` (WebGL2 preferred).

- Fragment shaders render over a fullscreen quad (`a_position`, location 0)
  whose vertex stage matches the document's GLSL version.
- Shadertoy bodies (`mainImage(out vec4, in vec2)` and no `main`) are wrapped:
  `iResolution` (vec3), `iTime`, `iMouse` are declared for you; error lines
  are shifted back past the prelude.
- Fed uniforms, by name and declared type: time `iTime`/`u_time`/`uTime`/`time`,
  resolution `iResolution`/`u_resolution`/`uResolution`/`resolution`
  (vec2 or vec3), mouse `iMouse`/`u_mouse`/`uMouse`/`mouse`.
- `.vert` files compile against a flat fragment stage (no picture);
  `.comp` is highlight-only (WebGL has no compute stage).

**WGSL** compiles on the shared WebGPU device; `getCompilationInfo()`
messages become ranged markers. A module with a `@fragment` entry renders over
a built-in fullscreen triangle (the entry may read only
`@builtin(position)`). If it declares `@group(0) @binding(0) var<uniform>`, a
256-byte buffer is bound there whose first 32 bytes are:

```wgsl
struct PreviewUniforms { resolution: vec2f, time: f32, frame: f32, mouse: vec4f }
```

Without `navigator.gpu` (or an adapter) the pane says so and the tab keeps
syntax highlighting only.

Animation is the AppClock `shader-preview` task, active only while the pane
is visible, expanded and holding a program. Inspect with
`appContext.shaderPreview.getDiagnostics()`.

## Global search (`src/editor/GlobalSearch.js`)

The dock's `#global-search` searches every open tab's model plus the
reference cards (`searchCore.js`, tested in `tests/global-search.test.js`):

- a result list under the input (↑/↓ choose, Enter jumps, Esc clears), built
  with `textContent` only;
- echo-layer pings: radar rings over each matching echo document / stub and
  reference card (`#search-ping-layer`, dimmer for deeper documents), mirrored
  as blips on the holographic minimap through
  `ConnectionManager.setSearchPings()` / `drawSearchPings()`;
- inline decorations for hits in the active editor.

Jumping to a tab hit activates it, brings it to depth 2
(`tabManager.setDepth`), selects the match and reveals it centred. A
reference hit spotlights its card. Inspect with
`appContext.globalSearch.getDiagnostics()`.

## Editor widgets and depth

The find widget, secondary cursors and hover/suggest widgets render inside
`#editor`, so they share its depth stacking context: above `#rain-front` at
depth 2, below both rain layers at depth 0. `applyDepth()` mirrors the level
to `#editor[data-depth]` for depth-specific widget styling
(`src/styles_base/shader-preview.css`).
