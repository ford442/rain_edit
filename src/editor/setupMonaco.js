// @ts-check
/**
 * The sole Monaco language/worker registration point (monaco-editor 0.56).
 *
 * 0.56 split the package into tree-shakeable entry points: the bare
 * `monaco-editor` import still pulls every language, feature and the LSP
 * client, so this module composes a smaller editor instead:
 *
 *   monaco-editor/editor                        core API (no features, no languages)
 *   monaco-editor/features/register.all         find, multi-cursor, folding, sticky scroll, …
 *   monaco-editor/languages/definitions/<id>/register   lazy Monarch tokenizers
 *   monaco-editor/languages/features/<id>/register      css/html/json/ts language services
 *
 * plus the in-repo GLSL Monarch (src/editor/languages/glsl.js). WGSL uses
 * Monaco's own definition. Workers stay ESM `?worker` imports resolved by
 * `MonacoEnvironment.getWorker` (tests/architecture.test.js: this is the only
 * file that may import a Monaco worker).
 */
import * as monaco from "monaco-editor/editor.js";
import "monaco-editor/features/register.all.js";
// Language definitions: every id the file-language map (languages/fileLanguages.js) can produce.
import "monaco-editor/languages/definitions/javascript/register.js";
import "monaco-editor/languages/definitions/typescript/register.js";
import "monaco-editor/languages/definitions/html/register.js";
import "monaco-editor/languages/definitions/css/register.js";
import "monaco-editor/languages/definitions/scss/register.js";
import "monaco-editor/languages/definitions/less/register.js";
import "monaco-editor/languages/definitions/markdown/register.js";
import "monaco-editor/languages/definitions/python/register.js";
import "monaco-editor/languages/definitions/shell/register.js";
import "monaco-editor/languages/definitions/xml/register.js";
import "monaco-editor/languages/definitions/yaml/register.js";
import "monaco-editor/languages/definitions/ini/register.js";
import "monaco-editor/languages/definitions/cpp/register.js";
import "monaco-editor/languages/definitions/rust/register.js";
import "monaco-editor/languages/definitions/go/register.js";
import "monaco-editor/languages/definitions/java/register.js";
import "monaco-editor/languages/definitions/sql/register.js";
import "monaco-editor/languages/definitions/wgsl/register.js";
// Language services (validation, completion, formatting) run in the workers below.
import "monaco-editor/languages/features/json/register.js";
import "monaco-editor/languages/features/css/register.js";
import "monaco-editor/languages/features/html/register.js";
import "monaco-editor/languages/features/typescript/register.js";
import editorWorker from "monaco-editor/editor/editor.worker.js?worker";
import jsonWorker from "monaco-editor/languages/features/json/json.worker.js?worker";
import cssWorker from "monaco-editor/languages/features/css/css.worker.js?worker";
import htmlWorker from "monaco-editor/languages/features/html/html.worker.js?worker";
import tsWorker from "monaco-editor/languages/features/typescript/ts.worker.js?worker";
import {
  GLSL_EXTENSIONS,
  GLSL_LANGUAGE_ID,
  glslLanguageConfiguration,
  glslMonarch,
} from "./languages/glsl.js";

/**
 * Route each Monaco worker label to its bundled ESM worker.
 * @param {string} label
 * @returns {Worker}
 */
export function createMonacoWorker(label) {
  if (label === "json") return new jsonWorker();
  if (label === "css" || label === "scss" || label === "less") return new cssWorker();
  if (label === "html" || label === "handlebars" || label === "razor") return new htmlWorker();
  if (label === "typescript" || label === "javascript") return new tsWorker();
  return new editorWorker();
}

/**
 * Install `MonacoEnvironment` on `target` (default: globalThis).
 * @param {any} [target]
 */
export function configureMonacoEnvironment(target = globalThis) {
  const environment = {
    getWorker(/** @type {string} */ _workerId, /** @type {string} */ label) {
      return createMonacoWorker(label);
    },
  };
  // Monaco reads globalThis.MonacoEnvironment; this is its documented
  // configuration hook, not an app global.
  Reflect.set(target, "MonacoEnvironment", environment);
  return environment;
}

let languagesRegistered = false;

/**
 * Register the in-repo languages Monaco does not ship (GLSL). Idempotent.
 * @param {typeof import("monaco-editor/editor.js")} api
 */
export function registerCustomLanguages(api) {
  if (languagesRegistered) return;
  languagesRegistered = true;
  api.languages.register({
    id: GLSL_LANGUAGE_ID,
    extensions: [...GLSL_EXTENSIONS],
    aliases: ["GLSL", "glsl", "OpenGL Shading Language"],
  });
  api.languages.setMonarchTokensProvider(GLSL_LANGUAGE_ID, /** @type {any} */ (glslMonarch));
  api.languages.setLanguageConfiguration(GLSL_LANGUAGE_ID, glslLanguageConfiguration);
}

configureMonacoEnvironment();
registerCustomLanguages(monaco);

export { monaco };
