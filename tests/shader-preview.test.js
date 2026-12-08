import assert from "node:assert/strict";
import test from "node:test";
import { parseShaderInfoLog } from "../src/rendering/shaderProgram.js";
import {
  PREVIEW_VERTEX,
  findWgslFragmentEntry,
  glslLogToMarkers,
  packWgslPreviewUniforms,
  prepareGlslPreview,
  wgslMessagesToMarkers,
  wgslWantsPreviewUniforms,
} from "../src/editor/shaderPreviewCore.js";

const FRAG_100 = "precision mediump float;\nvoid main() { gl_FragColor = vec4(1.0); }\n";
const FRAG_300 = "#version 300 es\nprecision mediump float;\nout vec4 c;\nvoid main() { c = vec4(1.0); }\n";
const TOY = "void mainImage(out vec4 c, in vec2 p) {\n  c = vec4(p / iResolution.xy, iTime, 1.0);\n}\n";

/** A ShaderLog as buildProgram returns it, for one failing fragment. */
function failingLog(rawLog, source, { stage = "fragment" } = {}) {
  const stageLog = { stage, name: "x", version: "100", ok: false, log: rawLog, messages: parseShaderInfoLog(rawLog, source), compileMs: 0 };
  return {
    status: "error",
    api: "webgl2",
    vertex: stage === "vertex" ? stageLog : { ...stageLog, stage: "vertex", ok: true, log: "", messages: [] },
    fragment: stage === "fragment" ? stageLog : null,
    link: null,
    error: "compile failed",
    totalMs: 0,
  };
}

test("fragment documents compile verbatim against a matching-version quad", () => {
  const es100 = prepareGlslPreview(FRAG_100, { stage: "fragment", api: "webgl2" });
  assert.equal(es100.fragment, FRAG_100);
  assert.equal(es100.vertex, PREVIEW_VERTEX.es100, "ES 1.00 fragment links with an ES 1.00 vertex");
  assert.equal(es100.lineOffset, 0);
  const es300 = prepareGlslPreview(FRAG_300, { stage: "fragment", api: "webgl2" });
  assert.equal(es300.vertex, PREVIEW_VERTEX.es300);
  assert.equal(es300.version, "300 es");
  const tooNew = prepareGlslPreview(FRAG_300, { stage: "fragment", api: "webgl1" });
  assert.match(tooNew.error, /WebGL2/);
});

test("Shadertoy mainImage bodies are wrapped and line offsets recorded", () => {
  const gl2 = prepareGlslPreview(TOY, { stage: "fragment", api: "webgl2" });
  assert.ok(gl2.wrapped);
  assert.equal(gl2.version, "300 es");
  assert.ok(gl2.fragment.startsWith("#version 300 es\n"));
  assert.match(gl2.fragment, /void main\(\) \{ mainImage\(rainEditFragColor, gl_FragCoord\.xy\); \}/);
  // Line 1 of the document sits right after the prelude.
  assert.equal(gl2.fragment.split("\n")[gl2.lineOffset], TOY.split("\n")[0]);
  const gl1 = prepareGlslPreview(TOY, { stage: "fragment", api: "webgl1" });
  assert.equal(gl1.version, "100");
  assert.equal(gl1.fragment.split("\n")[gl1.lineOffset], TOY.split("\n")[0]);
  assert.match(gl1.fragment, /mainImage\(gl_FragColor, gl_FragCoord\.xy\)/);
  // A document with its own main() is never wrapped.
  const both = prepareGlslPreview(`${TOY}void main() {}\n`, { stage: "fragment", api: "webgl2" });
  assert.equal(both.wrapped, false);
});

test("vertex documents get a flat fragment; compute is highlight-only", () => {
  const v = prepareGlslPreview("attribute vec2 p; void main(){ gl_Position = vec4(p, 0.0, 1.0); }", {
    stage: "vertex",
    api: "webgl2",
  });
  assert.equal(v.userStage, "vertex");
  assert.match(v.fragment, /gl_FragColor/);
  assert.match(prepareGlslPreview("", { stage: "compute", api: "webgl2" }).error, /compute/);
});

test("glslLogToMarkers maps driver lines back to the document", () => {
  const prepared = prepareGlslPreview(TOY, { stage: "fragment", api: "webgl2" });
  const errorLine = prepared.lineOffset + 2; // document line 2
  const log = failingLog(`ERROR: 0:${errorLine}: 'iTme' : undeclared identifier\nWARNING: 0:1: unused`, prepared.fragment);
  const markers = glslLogToMarkers(log, {
    userStage: "fragment",
    lineOffset: prepared.lineOffset,
    lineCount: 3,
    lineLength: (line) => [0, 40, 44, 1][line],
  });
  assert.deepEqual(markers[0], {
    severity: "error",
    message: "'iTme' : undeclared identifier",
    startLineNumber: 2,
    startColumn: 1,
    endLineNumber: 2,
    endColumn: 45,
  });
  // Prelude lines clamp to line 1 instead of going negative.
  assert.equal(markers[1].startLineNumber, 1);
  assert.equal(markers[1].severity, "warning");
});

test("glslLogToMarkers pins helper/link failures to line 1", () => {
  const linkFail = {
    status: "error",
    api: "webgl2",
    vertex: null,
    fragment: { stage: "fragment", name: "x", version: "100", ok: true, log: "", messages: [], compileMs: 0 },
    link: { ok: false, log: "varying mismatch", linkMs: 0 },
    error: "webgl2 program link error: varying mismatch",
    totalMs: 0,
  };
  const markers = glslLogToMarkers(linkFail, { userStage: "fragment", lineCount: 10 });
  assert.equal(markers.length, 1);
  assert.equal(markers[0].startLineNumber, 1);
  assert.match(markers[0].message, /link error/);
  assert.deepEqual(glslLogToMarkers(null, { userStage: "fragment", lineCount: 1 }), []);
});

test("WGSL compilation messages become ranged markers", () => {
  const markers = wgslMessagesToMarkers(
    [
      { type: "error", message: "unresolved value 'nope'", lineNum: 3, linePos: 21, length: 4 },
      { type: "warning", message: "unused", lineNum: 0, linePos: 0 },
      { type: "info", message: "fyi", lineNum: 99, linePos: 1, length: 1 },
    ],
    { lineCount: 5, lineLength: () => 9 },
  );
  assert.deepEqual(markers[0], {
    severity: "error",
    message: "unresolved value 'nope'",
    startLineNumber: 3,
    startColumn: 21,
    endLineNumber: 3,
    endColumn: 25,
  });
  assert.equal(markers[1].startLineNumber, 1, "location-less messages pin to line 1");
  assert.equal(markers[1].endColumn, 10);
  assert.equal(markers[2].startLineNumber, 5, "lines clamp to the document");
  assert.equal(markers[2].severity, "info");
});

test("WGSL preview helpers: entry point, uniform slot, packed uniforms", () => {
  assert.equal(findWgslFragmentEntry("@vertex fn vs() {}\n@fragment\nfn rain_fs(@builtin(position) p: vec4f)"), "rain_fs");
  assert.equal(findWgslFragmentEntry("@compute @workgroup_size(1) fn main() {}"), null);
  assert.ok(wgslWantsPreviewUniforms("@group(0) @binding(0) var<uniform> u: U;"));
  assert.ok(!wgslWantsPreviewUniforms("@group(0) @binding(1) var<uniform> u: U;"));
  const packed = packWgslPreviewUniforms({ width: 280, height: 158, time: 1.5, frame: 3, mouse: [1, 2, 0, 0] });
  assert.deepEqual([...packed], [280, 158, 1.5, 3, 1, 2, 0, 0]);
  assert.equal(packed.byteLength, 32);
});
