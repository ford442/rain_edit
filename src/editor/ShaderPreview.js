// @ts-check
/**
 * Live shader preview: when the active tab is GLSL or WGSL, compile it as you
 * type, surface compiler errors as Monaco markers, and render fragment
 * shaders into a small pane floating above the storm.
 *
 * - GLSL compiles in a WebGL context from createGLContext() through
 *   rendering/shaderProgram.js `buildProgram`, so logs parse exactly like the
 *   rain passes. `mainImage` (Shadertoy) bodies are wrapped; uniforms
 *   `iTime`/`u_time`, `iResolution`/`u_resolution`, `iMouse`/`u_mouse` are fed.
 * - WGSL compiles on the shared WebGPU device (rendering/createGPUContext.js);
 *   `getCompilationInfo()` becomes markers. A module with a `@fragment` entry
 *   renders over a built-in fullscreen triangle; an optional
 *   `@group(0) @binding(0) var<uniform>` receives `PreviewUniforms`.
 * - Animation is the AppClock `shader-preview` task (active only while the
 *   expanded pane shows a running program); no private RAF.
 */
import { createGLContext, getGLContextInfo, resizeCanvasToDisplaySize } from "../rendering/createGLContext.js";
import { buildProgram } from "../rendering/shaderProgram.js";
import { createGPUCanvasContext, getNavigatorGPU, requestSharedGPU } from "../rendering/createGPUContext.js";
import { glslStageFor, isShaderLanguage, normalizeLanguageId } from "./languages/fileLanguages.js";
import {
  PREVIEW_UNIFORMS,
  findWgslFragmentEntry,
  glslLogToMarkers,
  packWgslPreviewUniforms,
  prepareGlslPreview,
  wgslMessagesToMarkers,
  wgslWantsPreviewUniforms,
} from "./shaderPreviewCore.js";

/** @typedef {typeof import("monaco-editor/editor.js")} MonacoApi */
/** @typedef {import("monaco-editor/editor.js").editor.ITextModel} TextModel */
/** @typedef {import("./shaderPreviewCore.js").PreviewMarker} PreviewMarker */

/** Owner id for `monaco.editor.setModelMarkers`. */
export const SHADER_MARKER_OWNER = "shader-preview";
const COMPILE_DELAY_MS = 250;
const PANE_WIDTH = 280;
const PANE_HEIGHT = 158;

const WGSL_VERTEX = `@vertex
fn rain_edit_preview_vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  var p = array<vec2f, 3>(vec2f(-1.0, -3.0), vec2f(-1.0, 1.0), vec2f(3.0, 1.0));
  return vec4f(p[i], 0.0, 1.0);
}`;

/**
 * @typedef {object} ShaderPreviewDiagnostics
 * @property {"idle" | "ok" | "error" | "unavailable" | "compiling"} status
 * @property {string | null} language
 * @property {string | null} stage
 * @property {"webgl2" | "webgl1" | "webgpu" | null} api
 * @property {number} markers
 * @property {string} message
 * @property {boolean} previewing A program is drawing into the pane.
 * @property {boolean} visible
 * @property {number} compiles
 * @property {number} frames
 */

/**
 * @typedef {object} ShaderPreviewOptions
 * @property {import("monaco-editor/editor.js").editor.IStandaloneCodeEditor} editor
 * @property {MonacoApi} monaco
 * @property {{ files: Array<{ id: number, name: string, model?: TextModel | null }>, activeId: number | null }} tabManager
 * @property {import("../runtime/AppClock.js").AppClock} clock
 * @property {HTMLElement | null} host Element the pane is appended to.
 * @property {Document} [doc]
 * @property {any} [nav] navigator (WebGPU feature detection).
 */

export class ShaderPreview {
  /** @param {ShaderPreviewOptions} options */
  constructor({ editor, monaco, tabManager, clock, host, doc = document, nav = globalThis.navigator }) {
    this.editor = editor;
    this.monaco = monaco;
    this.tabManager = tabManager;
    this.clock = clock;
    this.host = host;
    this.doc = doc;
    this.nav = nav;
    /** @type {HTMLElement | null} */
    this.pane = null;
    /** @type {HTMLElement | null} */
    this.statusEl = null;
    /** @type {HTMLElement | null} */
    this.titleEl = null;
    /** @type {HTMLCanvasElement | null} */
    this.glCanvas = null;
    /** @type {HTMLCanvasElement | null} */
    this.gpuCanvas = null;
    /** @type {import("../rendering/createGLContext.js").GLContext | null} */
    this.gl = null;
    /** @type {WebGLBuffer | null} */
    this.quad = null;
    /** @type {{ program: WebGLProgram, uniforms: Array<{ role: "time" | "resolution" | "mouse", location: WebGLUniformLocation, type: number }> } | null} */
    this.glProgram = null;
    /** @type {{ context: any, device: any, pipeline: any, bindGroup: any, uniformBuffer: any } | null} */
    this.gpuProgram = null;
    /** @type {ReturnType<typeof setTimeout> | null} */
    this._timer = null;
    this._generation = 0;
    this._startTime = 0;
    /** @type {[number, number, number, number]} */
    this._mouse = [0, 0, 0, 0];
    /** @type {Array<{ dispose(): void }>} */
    this._disposables = [];
    /** @type {(() => void) | null} */
    this._unregisterTask = null;
    this.collapsed = false;
    /** @type {ShaderPreviewDiagnostics} */
    this.state = {
      status: "idle",
      language: null,
      stage: null,
      api: null,
      markers: 0,
      message: "",
      previewing: false,
      visible: false,
      compiles: 0,
      frames: 0,
    };
  }

  init() {
    this._buildPane();
    this._disposables.push(
      this.editor.onDidChangeModel(() => this.refresh()),
      this.editor.onDidChangeModelLanguage(() => this.refresh()),
      this.editor.onDidChangeModelContent(() => this._schedule()),
    );
    this._unregisterTask = this.clock.register({
      id: "shader-preview",
      // Essential: the pane is the user's own work, so low LOD keeps drawing it.
      active: () => this.state.visible && !this.collapsed && this.state.previewing,
      render: (_dt, t) => this._draw(t),
    });
    this.refresh();
    return this;
  }

  destroy() {
    if (this._timer) clearTimeout(this._timer);
    this._disposables.forEach((d) => d.dispose());
    this._disposables = [];
    this._unregisterTask?.();
    this._releaseGl();
    this._releaseGpu();
    this.pane?.remove();
  }

  /** @returns {ShaderPreviewDiagnostics} */
  getDiagnostics() {
    return { ...this.state };
  }

  /** Re-evaluate the active model now (tab switch, language change). */
  refresh() {
    if (this._timer) clearTimeout(this._timer);
    this._timer = null;
    return this.compile();
  }

  /** Compile the active model; resolves once markers are set. */
  async compile() {
    const model = this.editor.getModel();
    const language = model ? normalizeLanguageId(model.getLanguageId()) : null;
    if (!model || !isShaderLanguage(language)) {
      this._setVisible(false);
      this.state.previewing = false;
      this.state.status = "idle";
      this.state.language = language;
      return this.getDiagnostics();
    }
    const generation = ++this._generation;
    const file = this.tabManager.files.find((f) => f.model === model);
    const name = file?.name ?? model.uri.path;
    this._setVisible(true);
    if (this.titleEl) this.titleEl.textContent = `Shader preview: ${name}`;
    this.state.language = language;
    this.state.compiles++;
    this._setStatus("compiling", "compiling…");
    if (language === "wgsl") await this._compileWgsl(model, generation);
    else this._compileGlsl(model, name);
    return this.getDiagnostics();
  }

  // ── GLSL / WebGL ─────────────────────────────────────────────────────────

  /**
   * @param {TextModel} model
   * @param {string} name
   */
  _compileGlsl(model, name) {
    this._showCanvas("gl");
    const gl = this._ensureGl();
    const source = model.getValue();
    const stage = glslStageFor(name, source);
    this.state.stage = stage;
    if (!gl) {
      this._applyMarkers(model, []);
      this._setStatus("unavailable", "WebGL unavailable: syntax highlighting only");
      return;
    }
    const api = getGLContextInfo(gl)?.api ?? "webgl1";
    this.state.api = api;
    const prepared = prepareGlslPreview(source, { stage, api });
    this._releaseGlProgram();
    if (prepared.error) {
      this._applyMarkers(model, []);
      this._setStatus("unavailable", prepared.error);
      return;
    }
    const { program, log } = buildProgram(gl, api, {
      vertex: { name: "preview.vert", es300: prepared.vertex, es100: prepared.vertex },
      fragment: { name, es300: prepared.fragment, es100: prepared.fragment },
    });
    const lineLength = (/** @type {number} */ line) => model.getLineLength(line);
    const markers = glslLogToMarkers(log, {
      userStage: prepared.userStage,
      lineOffset: prepared.lineOffset,
      lineCount: model.getLineCount(),
      lineLength,
    });
    this._applyMarkers(model, markers);
    if (!program) {
      const first = markers.find((m) => m.severity === "error");
      this._setStatus("error", first ? `L${first.startLineNumber}: ${first.message}` : log.error || "build failed");
      return;
    }
    if (stage === "vertex") {
      gl.deleteProgram(program);
      this._setStatus("ok", `vertex stage compiled (GLSL ${prepared.version}, ${api})`);
      return;
    }
    this.glProgram = { program, uniforms: this._collectUniforms(gl, program) };
    this.state.previewing = true;
    this._startTime = 0;
    const wrapped = prepared.wrapped ? ", mainImage wrapped" : "";
    this._setStatus("ok", `GLSL ${prepared.version} on ${api}${wrapped}`);
  }

  _ensureGl() {
    if (this.gl && !this.gl.isContextLost()) return this.gl;
    if (!this.glCanvas) return null;
    this.gl = createGLContext(this.glCanvas, {
      attributes: { alpha: true, premultipliedAlpha: false, powerPreference: "low-power" },
      label: "shader-preview",
    });
    if (!this.gl) return null;
    const gl = this.gl;
    this.quad = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quad);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    return gl;
  }

  /**
   * @param {WebGL2RenderingContext | WebGLRenderingContext} gl
   * @param {WebGLProgram} program
   */
  _collectUniforms(gl, program) {
    /** @type {Array<{ role: "time" | "resolution" | "mouse", location: WebGLUniformLocation, type: number }>} */
    const uniforms = [];
    const count = Number(gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS)) || 0;
    for (let i = 0; i < count; i++) {
      const info = gl.getActiveUniform(program, i);
      if (!info) continue;
      for (const role of /** @type {const} */ (["time", "resolution", "mouse"])) {
        if (!PREVIEW_UNIFORMS[role].includes(info.name)) continue;
        const location = gl.getUniformLocation(program, info.name);
        if (location) uniforms.push({ role, location, type: info.type });
      }
    }
    return uniforms;
  }

  /** @param {number} t */
  _drawGl(t) {
    const gl = this.gl;
    const prog = this.glProgram;
    if (!gl || !prog || !this.glCanvas || gl.isContextLost()) return;
    const { bufferWidth: w, bufferHeight: h } = resizeCanvasToDisplaySize(
      this.glCanvas,
      PANE_WIDTH,
      PANE_HEIGHT,
      Math.min(2, globalThis.devicePixelRatio || 1),
    );
    gl.viewport(0, 0, w, h);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(prog.program);
    const time = (t - this._startTime) / 1000;
    const [mx, my, mz, mw] = this._mouse;
    for (const u of prog.uniforms) {
      const values =
        u.role === "time" ? [time] : u.role === "resolution" ? [w, h, 1] : [mx * w, my * h, mz, mw];
      if (u.type === gl.FLOAT) gl.uniform1f(u.location, values[0]);
      else if (u.type === gl.FLOAT_VEC2) gl.uniform2f(u.location, values[0], values[1] ?? 0);
      else if (u.type === gl.FLOAT_VEC3) gl.uniform3f(u.location, values[0], values[1] ?? 0, values[2] ?? 0);
      else if (u.type === gl.FLOAT_VEC4) {
        gl.uniform4f(u.location, values[0], values[1] ?? 0, values[2] ?? 0, values[3] ?? 0);
      }
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quad);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  _releaseGlProgram() {
    if (this.glProgram && this.gl) this.gl.deleteProgram(this.glProgram.program);
    this.glProgram = null;
    this.state.previewing = false;
  }

  _releaseGl() {
    this._releaseGlProgram();
    if (this.gl && this.quad) this.gl.deleteBuffer(this.quad);
    this.quad = null;
    this.gl = null;
  }

  // ── WGSL / WebGPU ────────────────────────────────────────────────────────

  /**
   * @param {TextModel} model
   * @param {number} generation
   */
  async _compileWgsl(model, generation) {
    this._showCanvas("gpu");
    this.state.stage = null;
    this._releaseGpu();
    if (!getNavigatorGPU(this.nav)) {
      this.state.api = null;
      this._applyMarkers(model, []);
      this._setStatus("unavailable", "WebGPU unavailable: syntax highlighting only");
      return;
    }
    const handle = await requestSharedGPU({ nav: this.nav, label: "shader-preview" });
    if (generation !== this._generation) return;
    if (!handle) {
      this.state.api = null;
      this._applyMarkers(model, []);
      this._setStatus("unavailable", "no WebGPU adapter: syntax highlighting only");
      return;
    }
    this.state.api = "webgpu";
    const source = model.getValue();
    const { device } = handle;
    const module = device.createShaderModule({ label: "shader-preview", code: source });
    const info = await module.getCompilationInfo();
    if (generation !== this._generation || model.isDisposed()) return;
    const markers = wgslMessagesToMarkers(info.messages, {
      lineCount: model.getLineCount(),
      lineLength: (line) => model.getLineLength(line),
    });
    this._applyMarkers(model, markers);
    const firstError = markers.find((m) => m.severity === "error");
    if (firstError) {
      this._setStatus("error", `L${firstError.startLineNumber}: ${firstError.message}`);
      return;
    }
    const entry = findWgslFragmentEntry(source);
    if (!entry) {
      this.state.stage = "module";
      this._setStatus("ok", "WGSL compiled (no @fragment entry to preview)");
      return;
    }
    this.state.stage = "fragment";
    const message = await this._buildGpuPipeline(handle, module, entry, source);
    if (generation !== this._generation) {
      this._releaseGpu();
      return;
    }
    if (message) {
      this._setStatus("error", `preview: ${message}`);
      return;
    }
    this.state.previewing = true;
    this._startTime = 0;
    this._setStatus("ok", `WGSL @fragment ${entry} on webgpu`);
  }

  /**
   * @param {import("../rendering/createGPUContext.js").GPUHandle} handle
   * @param {any} module
   * @param {string} entry
   * @param {string} source
   * @returns {Promise<string | null>} error message, or null on success
   */
  async _buildGpuPipeline(handle, module, entry, source) {
    if (!this.gpuCanvas) return "no canvas";
    const context = createGPUCanvasContext(this.gpuCanvas, handle);
    if (!context) return "WebGPU canvas context unavailable";
    const { device } = handle;
    device.pushErrorScope("validation");
    const vertexModule = device.createShaderModule({ label: "shader-preview-vs", code: WGSL_VERTEX });
    const pipeline = device.createRenderPipeline({
      label: "shader-preview",
      layout: "auto",
      vertex: { module: vertexModule, entryPoint: "rain_edit_preview_vs" },
      fragment: { module, entryPoint: entry, targets: [{ format: handle.format }] },
      primitive: { topology: "triangle-list" },
    });
    let uniformBuffer = null;
    let bindGroup = null;
    if (wgslWantsPreviewUniforms(source)) {
      // 256 bytes: any uniform struct up to that size binds; the first 32 are PreviewUniforms.
      uniformBuffer = device.createBuffer({ size: 256, usage: 0x40 | 0x08 }); // UNIFORM | COPY_DST
      bindGroup = device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [{ binding: 0, resource: { buffer: uniformBuffer } }],
      });
    }
    const error = await device.popErrorScope();
    if (error) {
      uniformBuffer?.destroy?.();
      return String(error.message || error).split("\n")[0];
    }
    this.gpuProgram = { context, device, pipeline, bindGroup, uniformBuffer };
    return null;
  }

  /** @param {number} t */
  _drawGpu(t) {
    const prog = this.gpuProgram;
    if (!prog || !this.gpuCanvas) return;
    const { bufferWidth: w, bufferHeight: h } = resizeCanvasToDisplaySize(
      this.gpuCanvas,
      PANE_WIDTH,
      PANE_HEIGHT,
      Math.min(2, globalThis.devicePixelRatio || 1),
    );
    const { device, context, pipeline, bindGroup, uniformBuffer } = prog;
    if (uniformBuffer) {
      const time = (t - this._startTime) / 1000;
      const [mx, my, mz, mw] = this._mouse;
      device.queue.writeBuffer(
        uniformBuffer,
        0,
        packWgslPreviewUniforms({ width: w, height: h, time, frame: this.state.frames, mouse: [mx * w, my * h, mz, mw] }),
      );
    }
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginRenderPass({
      colorAttachments: [
        { view: context.getCurrentTexture().createView(), loadOp: "clear", storeOp: "store", clearValue: { r: 0, g: 0, b: 0, a: 0 } },
      ],
    });
    pass.setPipeline(pipeline);
    if (bindGroup) pass.setBindGroup(0, bindGroup);
    pass.draw(3);
    pass.end();
    device.queue.submit([encoder.finish()]);
  }

  _releaseGpu() {
    if (this.gpuProgram) {
      this.gpuProgram.uniformBuffer?.destroy?.();
      this.gpuProgram.context?.unconfigure?.();
    }
    this.gpuProgram = null;
    if (this.state.api === "webgpu") this.state.previewing = false;
  }

  // ── Shared ───────────────────────────────────────────────────────────────

  /** @param {number} t */
  _draw(t) {
    if (!this._startTime) this._startTime = t;
    if (this.glProgram) this._drawGl(t);
    else if (this.gpuProgram) this._drawGpu(t);
    this.state.frames++;
  }

  _schedule() {
    const model = this.editor.getModel();
    if (!model || !isShaderLanguage(model.getLanguageId())) return;
    if (this._timer) clearTimeout(this._timer);
    this._timer = setTimeout(() => {
      this._timer = null;
      this.compile();
    }, COMPILE_DELAY_MS);
  }

  /**
   * @param {TextModel} model
   * @param {PreviewMarker[]} markers
   */
  _applyMarkers(model, markers) {
    const S = this.monaco.MarkerSeverity;
    this.monaco.editor.setModelMarkers(
      model,
      SHADER_MARKER_OWNER,
      markers.map((m) => ({
        ...m,
        source: "shader-preview",
        severity: m.severity === "error" ? S.Error : m.severity === "warning" ? S.Warning : S.Info,
      })),
    );
    this.state.markers = markers.length;
  }

  /**
   * @param {ShaderPreviewDiagnostics["status"]} status
   * @param {string} message
   */
  _setStatus(status, message) {
    this.state.status = status;
    this.state.message = message;
    if (status !== "ok") {
      this._releaseGlProgram();
      if (this.state.api === "webgpu") this._releaseGpu();
    }
    if (this.statusEl) this.statusEl.textContent = message;
    if (this.pane) this.pane.dataset.status = status;
  }

  /** @param {boolean} visible */
  _setVisible(visible) {
    this.state.visible = visible;
    if (this.pane) this.pane.hidden = !visible;
  }

  /** @param {"gl" | "gpu"} which */
  _showCanvas(which) {
    if (this.glCanvas) this.glCanvas.hidden = which !== "gl";
    if (this.gpuCanvas) this.gpuCanvas.hidden = which !== "gpu";
    if (which === "gl") this._releaseGpu();
    else this._releaseGlProgram();
  }

  _buildPane() {
    const doc = this.doc;
    const pane = doc.createElement("section");
    pane.id = "shader-preview";
    pane.className = "shader-preview";
    pane.hidden = true;
    pane.setAttribute("aria-label", "Shader preview");

    const header = doc.createElement("header");
    header.className = "shader-preview__header";
    const title = doc.createElement("span");
    title.className = "shader-preview__title";
    title.textContent = "Shader preview";
    const toggle = doc.createElement("button");
    toggle.type = "button";
    toggle.className = "shader-preview__toggle";
    toggle.title = "Collapse / expand the shader preview";
    toggle.textContent = "–";
    toggle.addEventListener("click", () => {
      this.collapsed = !this.collapsed;
      pane.classList.toggle("collapsed", this.collapsed);
      toggle.textContent = this.collapsed ? "+" : "–";
    });
    header.append(title, toggle);

    const stage = doc.createElement("div");
    stage.className = "shader-preview__stage";
    const glCanvas = doc.createElement("canvas");
    glCanvas.className = "shader-preview__canvas";
    const gpuCanvas = doc.createElement("canvas");
    gpuCanvas.className = "shader-preview__canvas";
    gpuCanvas.hidden = true;
    for (const canvas of [glCanvas, gpuCanvas]) {
      canvas.width = PANE_WIDTH;
      canvas.height = PANE_HEIGHT;
    }
    glCanvas.addEventListener("webglcontextlost", (e) => {
      e.preventDefault();
      this.glProgram = null;
      this.quad = null;
      this.state.previewing = false;
    });
    glCanvas.addEventListener("webglcontextrestored", () => {
      this.gl = null;
      this.refresh();
    });
    stage.addEventListener("pointermove", (e) => {
      const rect = stage.getBoundingClientRect();
      this._mouse[0] = (e.clientX - rect.left) / Math.max(1, rect.width);
      this._mouse[1] = 1 - (e.clientY - rect.top) / Math.max(1, rect.height);
    });
    stage.addEventListener("pointerdown", () => {
      this._mouse[2] = 1;
    });
    stage.addEventListener("pointerup", () => {
      this._mouse[2] = 0;
    });
    stage.append(glCanvas, gpuCanvas);

    const status = doc.createElement("div");
    status.className = "shader-preview__status";
    status.setAttribute("role", "status");

    pane.append(header, stage, status);
    (this.host || doc.body).appendChild(pane);
    this.pane = pane;
    this.titleEl = title;
    this.statusEl = status;
    this.glCanvas = glCanvas;
    this.gpuCanvas = gpuCanvas;
  }
}
