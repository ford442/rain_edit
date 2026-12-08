import assert from "node:assert/strict";
import test from "node:test";
import {
  GLSL_BUILTINS,
  GLSL_EXTENSIONS,
  GLSL_KEYWORDS,
  GLSL_TYPES,
  glslLanguageConfiguration,
  glslMonarch,
} from "../src/editor/languages/glsl.js";
import {
  extensionOf,
  glslStageFor,
  isShaderLanguage,
  languageForFileName,
  normalizeLanguageId,
  resolveDocumentLanguage,
  sniffShaderLanguage,
} from "../src/editor/languages/fileLanguages.js";

test("shader files map to the registered glsl / wgsl ids", () => {
  for (const ext of GLSL_EXTENSIONS) {
    assert.equal(languageForFileName(`shaders/rain${ext}`), "glsl", ext);
  }
  assert.equal(languageForFileName("water.WGSL"), "wgsl");
  assert.equal(languageForFileName("main.js"), "javascript");
  assert.equal(languageForFileName("README"), "plaintext");
  assert.equal(languageForFileName(".env"), "plaintext", "dotfiles have no extension");
  assert.equal(languageForFileName("x.unknown", ""), "");
  assert.equal(extensionOf("C:\\dir\\a.b.Frag"), "frag");
});

test("legacy shader language ids normalize to glsl", () => {
  assert.equal(normalizeLanguageId("frag"), "glsl");
  assert.equal(normalizeLanguageId("vert"), "glsl");
  assert.equal(normalizeLanguageId("WGSL"), "wgsl");
  assert.equal(normalizeLanguageId(null), "plaintext");
  assert.ok(isShaderLanguage("frag"));
  assert.ok(isShaderLanguage("wgsl"));
  assert.ok(!isShaderLanguage("javascript"));
});

test("sniffShaderLanguage tells WGSL from GLSL", () => {
  assert.equal(sniffShaderLanguage("@fragment fn fs() -> @location(0) vec4f { return vec4f(1.0); }"), "wgsl");
  assert.equal(sniffShaderLanguage("@group(0) @binding(0) var<uniform> u: U;"), "wgsl");
  assert.equal(sniffShaderLanguage("#version 300 es\nout vec4 c; void main(){}"), "glsl");
  assert.equal(sniffShaderLanguage("void mainImage(out vec4 c, in vec2 p) {}"), "glsl");
  assert.equal(sniffShaderLanguage("precision mediump float;"), "glsl");
  assert.equal(sniffShaderLanguage("{ \"json\": true }"), null);
});

test("resolveDocumentLanguage: extension wins, then a shader sniff, then the hint", () => {
  // The cabinet's shader endpoint reports "wgsl" for every shader.
  assert.equal(resolveDocumentLanguage({ name: "rain.frag", content: "", hint: "wgsl" }), "glsl");
  assert.equal(
    resolveDocumentLanguage({ name: "Rain Shader", content: "void main(){ gl_FragColor = vec4(1.0); }", hint: "wgsl" }),
    "glsl",
  );
  assert.equal(resolveDocumentLanguage({ name: "Rain Shader", content: "fn f() {}", hint: "wgsl" }), "wgsl");
  assert.equal(resolveDocumentLanguage({ name: "Rain Shader", content: "???", hint: "wgsl" }), "wgsl");
  assert.equal(resolveDocumentLanguage({ name: "song", content: "{}", hint: "json" }), "json");
});

test("glslStageFor reads the extension, then gl_Position", () => {
  assert.equal(glslStageFor("a.vert"), "vertex");
  assert.equal(glslStageFor("a.vs"), "vertex");
  assert.equal(glslStageFor("a.frag"), "fragment");
  assert.equal(glslStageFor("a.comp"), "compute");
  assert.equal(glslStageFor("a.glsl", "void main(){ gl_Position = vec4(0.0); }"), "vertex");
  assert.equal(glslStageFor("a.glsl", "void main(){ gl_FragColor = gl_FragCoord; }"), "fragment");
  assert.equal(glslStageFor("a.glsl", ""), "fragment");
});

test("GLSL Monarch grammar is well-formed data", () => {
  for (const list of [GLSL_KEYWORDS, GLSL_TYPES, GLSL_BUILTINS]) {
    assert.equal(new Set(list).size, list.length, "no duplicate words");
  }
  for (const word of ["uniform", "precision", "layout", "discard"]) assert.ok(GLSL_KEYWORDS.includes(word));
  for (const word of ["vec4", "mat3", "sampler2D"]) assert.ok(GLSL_TYPES.includes(word));
  for (const word of ["gl_FragCoord", "texture", "smoothstep"]) assert.ok(GLSL_BUILTINS.includes(word));
  // Every `@state` a rule jumps to exists, and every regex compiles.
  const states = new Set(Object.keys(glslMonarch.tokenizer));
  for (const [state, rules] of Object.entries(glslMonarch.tokenizer)) {
    for (const rule of rules) {
      if (!Array.isArray(rule)) {
        assert.ok(states.has(rule.include.slice(1)), `${state} includes missing ${rule.include}`);
        continue;
      }
      assert.ok(rule[0] instanceof RegExp, `${state}: rule regex`);
      const next = typeof rule[1] === "object" ? rule[1].next : rule[2];
      if (next && next !== "@pop") assert.ok(states.has(next.slice(1)), `${state} → ${next}`);
    }
  }
  assert.deepEqual(glslLanguageConfiguration.comments, { lineComment: "//", blockComment: ["/*", "*/"] });
});
