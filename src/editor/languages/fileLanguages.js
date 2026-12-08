// @ts-check
/**
 * One file-name → Monaco language map for every way a document gets opened
 * (cabinet, VPS browser, local folder / OPFS). Pure: no `monaco-editor`
 * import, so tests and Node tooling can use it.
 */
import { GLSL_EXTENSIONS, GLSL_LANGUAGE_ID } from "./glsl.js";

export const WGSL_LANGUAGE_ID = "wgsl";

/** Languages the live shader preview compiles. */
export const SHADER_LANGUAGES = Object.freeze([GLSL_LANGUAGE_ID, WGSL_LANGUAGE_ID]);

/** @type {Readonly<Record<string, string>>} */
export const LANGUAGE_BY_EXT = Object.freeze({
  js: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  jsx: "javascript",
  ts: "typescript",
  tsx: "typescript",
  mts: "typescript",
  json: "json",
  html: "html",
  htm: "html",
  css: "css",
  scss: "scss",
  less: "less",
  md: "markdown",
  markdown: "markdown",
  py: "python",
  sh: "shell",
  bash: "shell",
  xml: "xml",
  svg: "xml",
  yaml: "yaml",
  yml: "yaml",
  toml: "ini",
  ini: "ini",
  c: "cpp",
  h: "cpp",
  cpp: "cpp",
  hpp: "cpp",
  rs: "rust",
  go: "go",
  java: "java",
  sql: "sql",
  txt: "plaintext",
  wgsl: WGSL_LANGUAGE_ID,
  ...Object.fromEntries(GLSL_EXTENSIONS.map((ext) => [ext.slice(1), GLSL_LANGUAGE_ID])),
});

/**
 * Lower-case extension without the dot ("" when there is none).
 * @param {string} name
 */
export function extensionOf(name) {
  const base = String(name || "").split(/[\\/]/).pop() || "";
  const i = base.lastIndexOf(".");
  return i > 0 ? base.slice(i + 1).toLowerCase() : "";
}

/**
 * Monaco language id for a file name; `fallback` when the extension is unknown.
 * @param {string} name
 * @param {string} [fallback]
 */
export function languageForFileName(name, fallback = "plaintext") {
  return LANGUAGE_BY_EXT[extensionOf(name)] || fallback;
}

/**
 * Normalise legacy/alias shader ids ("frag", "vert", "glsl", "wgsl") to the
 * registered Monaco ids. Other languages pass through unchanged.
 * @param {string | null | undefined} language
 */
export function normalizeLanguageId(language) {
  const id = String(language || "").toLowerCase();
  if (id === "frag" || id === "vert" || id === "comp" || id === "shader") return GLSL_LANGUAGE_ID;
  return id || "plaintext";
}

/** @param {string | null | undefined} language */
export function isShaderLanguage(language) {
  return SHADER_LANGUAGES.includes(normalizeLanguageId(language));
}

/**
 * Guess GLSL vs WGSL from source text — for remote shaders whose endpoint
 * reports one language for both. Returns null when neither looks likely.
 * @param {string} source
 * @returns {"glsl" | "wgsl" | null}
 */
export function sniffShaderLanguage(source) {
  const text = String(source || "");
  const wgsl =
    /@(?:vertex|fragment|compute|group|binding|builtin|location|workgroup_size)\b/.test(text) ||
    /\bfn\s+\w+\s*\(/.test(text) ||
    /\bvar<(?:uniform|storage|private|workgroup)/.test(text);
  if (wgsl) return WGSL_LANGUAGE_ID;
  const glsl =
    /^\s*#version\b/m.test(text) ||
    /\bvoid\s+(?:main|mainImage)\s*\(/.test(text) ||
    /\b(?:gl_FragColor|gl_FragCoord|gl_Position)\b/.test(text) ||
    /\bprecision\s+(?:lowp|mediump|highp)\s+float\b/.test(text);
  return glsl ? GLSL_LANGUAGE_ID : null;
}

/**
 * Language for a document: a known file extension wins, then a shader
 * sniff when the hint is a shader language (or unknown), then the hint.
 * @param {{ name?: string, content?: string, hint?: string | null }} input
 */
export function resolveDocumentLanguage({ name = "", content = "", hint = null }) {
  const byName = languageForFileName(name, "");
  if (byName) return byName;
  const normalized = normalizeLanguageId(hint);
  if (!hint || normalized === "plaintext" || isShaderLanguage(normalized)) {
    const sniffed = sniffShaderLanguage(content);
    if (sniffed) return sniffed;
  }
  return normalized;
}

/**
 * Pipeline stage for a GLSL file name (`.vert`/`.vs` → vertex,
 * `.comp` → compute, everything else → fragment).
 * @param {string} name
 * @param {string} [source]
 * @returns {"vertex" | "fragment" | "compute"}
 */
export function glslStageFor(name, source = "") {
  const ext = extensionOf(name);
  if (ext === "vert" || ext === "vs") return "vertex";
  if (ext === "comp") return "compute";
  if (ext === "frag" || ext === "fs") return "fragment";
  // .glsl / unknown: a shader that writes gl_Position is a vertex stage.
  if (/\bgl_Position\s*=/.test(source) && !/\bgl_Frag(?:Color|Coord|Data)\b/.test(source)) {
    return "vertex";
  }
  return "fragment";
}
