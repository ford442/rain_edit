import { expect, test } from "playwright/test";

/**
 * Editor tooling on Monaco 0.56: GLSL/WGSL from the cabinet, live shader
 * diagnostics, depth-aware global search, widget depth, cursor round-trip.
 * Reads the live app modules (same instances the app uses) instead of globals.
 */
async function boot(page) {
  await page.goto("/");
  await expect(page.locator("#editor .monaco-editor")).toBeVisible();
  await page.evaluate(async () => {
    globalThis.__appCtx = await import("/src/appContext.js");
    globalThis.__monaco = (await import("/src/editor/setupMonaco.js")).monaco;
  });
  await page.waitForFunction(() => Boolean(__appCtx.shaderPreview && __appCtx.globalSearch));
}

const FRAG = `precision mediump float;
uniform float u_time;
uniform vec2 u_resolution;
// rain-adjacent: tint by time
void main() {
  vec2 uv = gl_FragCoord.xy / u_resolution;
  gl_FragColor = vec4(uv, 0.5 + 0.5 * sin(u_time), 1.0);
}
`;

const WGSL = `struct PreviewUniforms { resolution: vec2f, time: f32, frame: f32 }
@group(0) @binding(0) var<uniform> u: PreviewUniforms;

@fragment
fn fs(@builtin(position) p: vec4f) -> @location(0) vec4f {
  return vec4f(p.xy / u.resolution, fract(u.time), 1.0);
}
`;

/** Serve the cabinet's shader endpoint from fixtures. */
async function mockShaderApi(page, shaders) {
  await page.route("**/api/**", (route) => {
    const url = new URL(route.request().url());
    const match = /\/api\/shaders\/([^/]+)\/code$/.exec(url.pathname);
    if (match && shaders[decodeURIComponent(match[1])]) {
      const { name, code } = shaders[decodeURIComponent(match[1])];
      return route.fulfill({ json: { id: match[1], name, code } });
    }
    return route.fulfill({ json: {} });
  });
}

/** Open a file the way a cabinet cube click does. */
async function openFromCabinet(page, id, name) {
  await page.evaluate(
    ({ id, name }) =>
      window.dispatchEvent(new CustomEvent("fileCubeClicked", { detail: { id, type: "shaders", name } })),
    { id, name },
  );
  await page.waitForFunction((name) => {
    const tm = window.tabManager;
    return tm.files.find((f) => f.id === tm.activeId)?.name === name;
  }, name);
}

test("a .frag opened from the cabinet gets GLSL highlighting, a live preview, and inline errors", async ({ page }) => {
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await mockShaderApi(page, { "ripple-1": { name: "ripple.frag", code: FRAG } });
  await boot(page);
  await openFromCabinet(page, "ripple-1", "ripple.frag");

  const opened = await page.evaluate(() => {
    const model = __appCtx.editor.getModel();
    const tokens = __monaco.editor.tokenize("uniform vec2 u; // c\n#version 300 es", "glsl");
    return {
      language: model.getLanguageId(),
      tokenTypes: tokens.map((line) => line.map((t) => t.type)),
    };
  });
  // StorageAPI reports "wgsl" for every shader; the .frag name wins.
  expect(opened.language).toBe("glsl");
  expect(opened.tokenTypes[0]).toEqual(
    expect.arrayContaining(["keyword.glsl", "type.glsl", "comment.glsl"]),
  );
  expect(opened.tokenTypes[1]).toEqual(["keyword.directive.glsl"]);

  await expect(page.locator("#shader-preview")).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => __appCtx.shaderPreview.getDiagnostics()))
    .toMatchObject({ status: "ok", language: "glsl", stage: "fragment", previewing: true, markers: 0 });
  // The AppClock task animates the pane.
  await expect
    .poll(() => page.evaluate(() => __appCtx.shaderPreview.getDiagnostics().frames))
    .toBeGreaterThan(2);

  // Typing a mistake: debounced recompile → Monaco marker on the right line.
  await page.evaluate(() => {
    const model = __appCtx.editor.getModel();
    model.applyEdits([{ range: new __monaco.Range(7, 3, 7, 15), text: "gl_FragColr" }]);
  });
  await expect
    .poll(() =>
      page.evaluate(() =>
        __monaco.editor
          .getModelMarkers({ owner: "shader-preview", resource: __appCtx.editor.getModel().uri })
          .map((m) => ({ line: m.startLineNumber, severity: m.severity })),
      ),
    )
    .toContainEqual({ line: 7, severity: 8 /* MarkerSeverity.Error */ });
  await expect(page.locator("#shader-preview")).toHaveAttribute("data-status", "error");
  await expect(page.locator("#shader-preview .shader-preview__status")).toContainText("L7");

  // Leaving the shader tab hides the pane.
  await page.evaluate(() => {
    const tm = window.tabManager;
    tm.setActive(tm.addFile("notes.md", "# hi", "markdown"));
  });
  await expect(page.locator("#shader-preview")).toBeHidden();
  expect(pageErrors).toEqual([]);
});

test("a .wgsl from the cabinet is highlighted and compiled when WebGPU exists", async ({ page }) => {
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await mockShaderApi(page, { "drops-2": { name: "drops.wgsl", code: WGSL } });
  await boot(page);
  await openFromCabinet(page, "drops-2", "drops.wgsl");

  expect(await page.evaluate(() => __appCtx.editor.getModel().getLanguageId())).toBe("wgsl");
  // Monaco's own WGSL grammar loads lazily on first use.
  await expect
    .poll(() =>
      page.evaluate(() => __monaco.editor.tokenize("@fragment fn fs() {}", "wgsl")[0].map((t) => t.type)),
    )
    .toEqual(expect.arrayContaining(["annotation.wgsl", "keyword.wgsl"]));

  await expect
    .poll(() => page.evaluate(() => __appCtx.shaderPreview.getDiagnostics().status))
    .not.toMatch(/^(idle|compiling)$/);
  const diag = await page.evaluate(() => __appCtx.shaderPreview.getDiagnostics());
  if (diag.api === "webgpu") {
    expect(diag.status).toBe("ok");
    await page.evaluate(() => __appCtx.editor.getModel().setValue("@fragment fn fs() -> @location(0) vec4f { return nope; }\n"));
    await expect
      .poll(() => page.evaluate(() => __monaco.editor.getModelMarkers({ owner: "shader-preview" }).length))
      .toBeGreaterThan(0);
  } else {
    // No WebGPU in this browser: highlighting only, and the pane says so.
    expect(diag.status).toBe("unavailable");
    await expect(page.locator("#shader-preview .shader-preview__status")).toContainText("WebGPU");
  }
  expect(pageErrors).toEqual([]);
});

test("global search lists matches across tabs and jumps depth + view to the hit", async ({ page }) => {
  await boot(page);
  await page.evaluate(() => {
    const tm = window.tabManager;
    const filler = Array.from({ length: 60 }, (_, i) => `// line ${i}`).join("\n");
    tm.addFile("deep.js", `${filler}\nconst thunderhead = 1;\n`, "javascript");
    tm.addFile("other.frag", "// thunderhead tint\nvoid main(){}\n", "glsl");
    const active = tm.addFile("active.js", "// nothing here\n", "javascript");
    tm.setActive(active);
    const deep = tm.files.find((f) => f.name === "deep.js");
    tm.setDepth(deep.id, 0);
  });

  // Type into the dock's search box (it may be collapsed: drive the input directly).
  await page.evaluate(() => {
    const input = document.getElementById("global-search");
    input.value = "thunderhead";
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const rows = page.locator("#global-search-results .global-search-result");
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText("deep.js:61");
  await expect(rows.nth(1)).toContainText("other.frag:1");
  const diag = await page.evaluate(() => __appCtx.globalSearch.getDiagnostics());
  expect(diag.total).toBe(2);
  expect(diag.pings).toBeGreaterThan(0); // echo-layer pings over the matching documents
  expect(
    await page.evaluate(() => __appCtx.connectionManager.getSearchPings().length),
  ).toBe(diag.pings);

  await rows.first().dispatchEvent("click");
  const after = await page.evaluate(() => {
    const tm = window.tabManager;
    const file = tm.files.find((f) => f.id === tm.activeId);
    const sel = __appCtx.editor.getSelection();
    const ranges = __appCtx.editor.getVisibleRanges();
    return {
      name: file.name,
      depth: file.depth,
      editorDepth: document.getElementById("editor").dataset.depth,
      selected: __appCtx.editor.getModel().getValueInRange(sel),
      line: sel.startLineNumber,
      visible: ranges.some((r) => r.startLineNumber <= 61 && r.endLineNumber >= 61),
      decorations: __appCtx.globalSearch.getDiagnostics().decorations,
    };
  });
  expect(after).toMatchObject({
    name: "deep.js",
    depth: 2,
    editorDepth: "2",
    selected: "thunderhead",
    line: 61,
    visible: true,
    decorations: 1,
  });

  await page.locator("#global-search").press("Escape");
  await expect(page.locator("#global-search-results")).toBeHidden();
  expect(await page.locator("#search-ping-layer .search-ping").count()).toBe(0);
});

test("find widget follows editor depth; cursor and selection survive tab switches", async ({ page }) => {
  await boot(page);
  const result = await page.evaluate(async () => {
    const tm = window.tabManager;
    const a = tm.addFile("a.js", Array.from({ length: 80 }, (_, i) => `const a${i} = ${i};`).join("\n"), "javascript");
    const b = tm.addFile("b.js", "const b = 1;\n", "javascript");
    tm.setActive(a);
    const editor = __appCtx.editor;
    editor.setSelection({ startLineNumber: 42, startColumn: 7, endLineNumber: 42, endColumn: 10 });
    tm.setActive(b);
    tm.setActive(a);
    const sel = editor.getSelection();

    await editor.getAction("actions.find").run();
    await new Promise((r) => setTimeout(r, 300)); // widget reveal is animated
    const widget = document.querySelector("#editor .find-widget");
    const z = (el) => Number(getComputedStyle(el).zIndex);
    const rainFront = document.getElementById("rain-front");
    // Crossing the water surface plays a ~500 ms splash that lifts the
    // editor (`.rain-splash-active`); measure once it settles.
    const settle = () => new Promise((r) => setTimeout(r, 700));
    tm.setDepth(a, 2);
    await settle();
    const front = { editor: z(document.getElementById("editor")), rain: z(rainFront) };
    tm.setDepth(a, 0);
    await settle();
    const deep = { editor: z(document.getElementById("editor")), rain: z(rainFront) };
    return {
      sel: [sel.startLineNumber, sel.startColumn, sel.endLineNumber, sel.endColumn],
      widgetInsideEditor: Boolean(widget && widget.closest("#editor")),
      widgetVisible: Boolean(widget && widget.classList.contains("visible")),
      front,
      deep,
      depthAttr: document.getElementById("editor").dataset.depth,
    };
  });
  expect(result.sel).toEqual([42, 7, 42, 10]);
  // The widget lives in #editor's stacking context, so it sits above
  // #rain-front at depth 2 and below it at depth 0.
  expect(result.widgetInsideEditor).toBe(true);
  expect(result.widgetVisible).toBe(true);
  expect(result.front.editor).toBeGreaterThan(result.front.rain);
  expect(result.deep.editor).toBeLessThan(result.deep.rain);
  expect(result.depthAttr).toBe("0");
});
