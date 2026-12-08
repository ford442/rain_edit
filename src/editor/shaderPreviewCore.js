// @ts-check
/**
 * Pure helpers behind the live shader preview (src/editor/ShaderPreview.js):
 * preparing a GLSL document for compilation (Shadertoy-style `mainImage`
 * wrapping, matching vertex stage) and mapping compiler output — the
 * structured `ShaderLog` from rendering/shaderProgram.js, or WebGPU
 * `GPUCompilationMessage`s — onto editor line ranges.
 *
 * No DOM, GL or `monaco-editor` import: tests/shader-preview.test.js loads
 * this in Node.
 */
import { glslVersionOf } from "../rendering/shaderProgram.js";

/** @typedef {import("../rendering/shaderProgram.js").ShaderLog} ShaderLog */
/** @typedef {import("../rendering/shaderProgram.js").GLApi} GLApi */
/** @typedef {"vertex" | "fragment" | "compute"} ShaderStage */

/**
 * Editor-agnostic marker; ShaderPreview maps `severity` onto
 * `monaco.MarkerSeverity`.
 * @typedef {object} PreviewMarker
 * @property {"error" | "warning" | "info"} severity
 * @property {string} message
 * @property {number} startLineNumber
 * @property {number} startColumn
 * @property {number} endLineNumber
 * @property {number} endColumn
 */

/**
 * @typedef {object} PreparedGlsl
 * @property {ShaderStage} stage
 * @property {string} vertex Vertex stage source to compile.
 * @property {string} fragment Fragment stage source to compile.
 * @property {"vertex" | "fragment"} userStage Which compiled stage holds the document.
 * @property {number} lineOffset Lines prepended before the document's line 1.
 * @property {boolean} wrapped True when a Shadertoy `mainImage` was wrapped.
 * @property {"300 es" | "100"} version
 * @property {string | null} error Set when the document cannot compile on `api` at all.
 */

/** Fullscreen quad vertex stages (attribute `a_position`, location 0). */
export const PREVIEW_VERTEX = Object.freeze({
  es300: "#version 300 es\nin vec2 a_position;\nvoid main() { gl_Position = vec4(a_position, 0.0, 1.0); }\n",
  es100: "attribute vec2 a_position;\nvoid main() { gl_Position = vec4(a_position, 0.0, 1.0); }\n",
});

/** Flat fragment stages used when the document is a vertex shader. */
export const PREVIEW_FRAGMENT = Object.freeze({
  es300: "#version 300 es\nprecision mediump float;\nout vec4 o_color;\nvoid main() { o_color = vec4(1.0); }\n",
  es100: "precision mediump float;\nvoid main() { gl_FragColor = vec4(1.0); }\n",
});

/** Uniform names the preview feeds each frame (first match per role wins). */
export const PREVIEW_UNIFORMS = Object.freeze({
  time: ["iTime", "u_time", "uTime", "time"],
  resolution: ["iResolution", "u_resolution", "uResolution", "resolution"],
  mouse: ["iMouse", "u_mouse", "uMouse", "mouse"],
});

/** @param {string} source */
const hasMain = (source) => /\bvoid\s+main\s*\(\s*(?:void)?\s*\)/.test(source);
/** @param {string} source */
const hasMainImage = (source) => /\bvoid\s+mainImage\s*\(/.test(source);

/**
 * Prepare a GLSL document for compilation on `api`.
 *
 * - Fragment documents compile against the matching-version fullscreen quad.
 * - A fragment with `mainImage(out vec4, in vec2)` and no `main()` is wrapped
 *   Shadertoy-style (uniforms `iResolution`, `iTime`, `iMouse` declared);
 *   `lineOffset` records the prepended lines so errors map back.
 * - Vertex documents compile against a flat fragment stage.
 *
 * @param {string} source
 * @param {{ stage: ShaderStage, api: GLApi }} options
 * @returns {PreparedGlsl}
 */
export function prepareGlslPreview(source, { stage, api }) {
  const text = String(source ?? "");
  const declared = glslVersionOf(text);
  /** @type {PreparedGlsl} */
  const out = {
    stage,
    vertex: "",
    fragment: "",
    userStage: stage === "vertex" ? "vertex" : "fragment",
    lineOffset: 0,
    wrapped: false,
    version: declared,
    error: null,
  };
  if (stage === "compute") {
    out.error = "WebGL has no compute stage: syntax highlighting only";
    return out;
  }
  if (declared === "300 es" && api === "webgl1") {
    out.error = "GLSL ES 3.00 needs WebGL2, which this browser did not provide";
    return out;
  }

  if (stage === "vertex") {
    out.vertex = text;
    out.fragment = declared === "300 es" ? PREVIEW_FRAGMENT.es300 : PREVIEW_FRAGMENT.es100;
    return out;
  }

  if (!hasMain(text) && hasMainImage(text) && !/^\s*#version\b/m.test(text)) {
    // Shadertoy body: wrap with the newest GLSL the context supports.
    const es300 = api === "webgl2";
    const prelude = es300
      ? [
          "#version 300 es",
          "precision highp float;",
          "precision highp int;",
          "uniform vec3 iResolution;",
          "uniform float iTime;",
          "uniform vec4 iMouse;",
          "out vec4 rainEditFragColor;",
        ]
      : [
          "precision highp float;",
          "uniform vec3 iResolution;",
          "uniform float iTime;",
          "uniform vec4 iMouse;",
        ];
    const epilogue = es300
      ? "void main() { mainImage(rainEditFragColor, gl_FragCoord.xy); }"
      : "void main() { mainImage(gl_FragColor, gl_FragCoord.xy); }";
    out.fragment = `${prelude.join("\n")}\n${text}\n${epilogue}\n`;
    out.lineOffset = prelude.length;
    out.wrapped = true;
    out.version = es300 ? "300 es" : "100";
  } else {
    out.fragment = text;
  }
  out.vertex = out.version === "300 es" ? PREVIEW_VERTEX.es300 : PREVIEW_VERTEX.es100;
  return out;
}

/**
 * @param {number} line
 * @param {number} lineCount
 */
const clampLine = (line, lineCount) => Math.min(Math.max(1, line), Math.max(1, lineCount));

/**
 * Map a ShaderLog (rendering/shaderProgram.js `buildProgram`) onto markers in
 * the document. Messages from the helper stage are dropped unless nothing
 * else explains a failure; lines are shifted by `lineOffset` and clamped.
 *
 * @param {ShaderLog | null} log
 * @param {{ userStage: "vertex" | "fragment", lineOffset?: number, lineCount: number, lineLength?: (line: number) => number }} options
 * @returns {PreviewMarker[]}
 */
export function glslLogToMarkers(log, { userStage, lineOffset = 0, lineCount, lineLength = () => 1 }) {
  if (!log) return [];
  /** @type {PreviewMarker[]} */
  const markers = [];
  const stageLog = userStage === "vertex" ? log.vertex : log.fragment;
  for (const message of stageLog?.messages ?? []) {
    const raw = message.line == null ? 1 : message.line - lineOffset;
    const line = clampLine(raw, lineCount);
    markers.push({
      severity: message.severity,
      message: message.message,
      startLineNumber: line,
      startColumn: 1,
      endLineNumber: line,
      endColumn: Math.max(2, lineLength(line) + 1),
    });
  }
  if (log.status === "error" && !markers.some((m) => m.severity === "error")) {
    // Link failures, helper-stage failures, or version errors: pin to line 1.
    markers.push({
      severity: "error",
      message: log.error || log.link?.log || "shader failed to build",
      startLineNumber: 1,
      startColumn: 1,
      endLineNumber: 1,
      endColumn: Math.max(2, lineLength(1) + 1),
    });
  }
  return markers;
}

/**
 * WebGPU `GPUCompilationMessage`-like input.
 * @typedef {object} WgslMessage
 * @property {"error" | "warning" | "info"} type
 * @property {string} message
 * @property {number} lineNum 1-based; 0 when the message has no location.
 * @property {number} linePos 1-based UTF-16 column.
 * @property {number} [length]
 */

/**
 * @param {ArrayLike<WgslMessage>} messages
 * @param {{ lineCount: number, lineLength?: (line: number) => number }} options
 * @returns {PreviewMarker[]}
 */
export function wgslMessagesToMarkers(messages, { lineCount, lineLength = () => 1 }) {
  return Array.from(messages || []).map((m) => {
    const line = clampLine(m.lineNum || 1, lineCount);
    const startColumn = Math.max(1, m.linePos || 1);
    const length = Math.max(1, m.length || 0);
    const severity = m.type === "warning" ? "warning" : m.type === "info" ? "info" : "error";
    const endColumn = m.lineNum ? startColumn + length : Math.max(2, lineLength(line) + 1);
    return {
      severity,
      message: m.message,
      startLineNumber: line,
      startColumn: m.lineNum ? startColumn : 1,
      endLineNumber: line,
      endColumn,
    };
  });
}

/**
 * The first `@fragment` entry point in a WGSL module, or null.
 * @param {string} source
 */
export function findWgslFragmentEntry(source) {
  const match = /@fragment\s+fn\s+([A-Za-z_]\w*)/.exec(String(source || ""));
  return match ? match[1] : null;
}

/**
 * True when a WGSL module declares a uniform at @group(0) @binding(0) — the
 * slot the preview fills with `PreviewUniforms` (resolution, time, mouse).
 * @param {string} source
 */
export function wgslWantsPreviewUniforms(source) {
  return /@group\(\s*0\s*\)\s*@binding\(\s*0\s*\)\s*var\s*<\s*uniform\s*>/.test(String(source || ""));
}

/**
 * Float32 payload for the WGSL preview uniform slot. Layout (std140-like,
 * 32 bytes): `struct PreviewUniforms { resolution: vec2f, time: f32,
 * frame: f32, mouse: vec4f }`.
 * @param {{ width: number, height: number, time: number, frame: number, mouse?: [number, number, number, number] }} state
 */
export function packWgslPreviewUniforms({ width, height, time, frame, mouse = [0, 0, 0, 0] }) {
  return new Float32Array([width, height, time, frame, ...mouse]);
}
