import assert from "node:assert/strict";
import test from "node:test";
import { findTextMatches, searchWorkspace } from "../src/editor/searchCore.js";
import { captureCursorState, restoreCursorState } from "../src/editor/cursorState.js";

const model = (text) => ({ getValue: () => text });

test("findTextMatches is case-insensitive with Monaco columns", () => {
  const matches = findTextMatches("const Rain = 1;\n  rain(rain);\n", "rain");
  assert.deepEqual(
    matches.map((m) => [m.lineNumber, m.startColumn, m.endColumn]),
    [
      [1, 7, 11],
      [2, 3, 7],
      [2, 8, 12],
    ],
  );
  assert.equal(matches[1].preview, "rain(rain);");
  assert.equal(matches[1].previewStart, 0);
  assert.equal(findTextMatches("aaaa", "aa").length, 2, "matches do not overlap");
  assert.equal(findTextMatches("a\na\na", "a", { limit: 2 }).length, 2);
  assert.deepEqual(findTextMatches("abc", ""), []);
});

test("long lines are excerpted around the hit", () => {
  const line = `${"x".repeat(200)}needle${"y".repeat(200)}`;
  const [m] = findTextMatches(line, "needle");
  assert.ok(m.preview.startsWith("…"));
  assert.ok(m.preview.length <= 81);
  assert.equal(m.preview.slice(m.previewStart, m.previewStart + 6), "needle");
});

test("searchWorkspace covers every tab (active first) and the reference cards", () => {
  const files = [
    { id: 1, name: "a.js", depth: 0, model: model("// storm\nstorm()") },
    { id: 2, name: "b.frag", depth: 1, model: model("void main(){}") },
    { id: 3, name: "storm.png", depth: 1, isImage: true, model: null },
    { id: 4, name: "c.wgsl", depth: 2, model: model("// STORM front") },
  ];
  const references = [{ index: 0, title: "Notes", text: "the storm rolls in" }];
  const result = searchWorkspace({ term: "storm", files, references, activeId: 4 });
  assert.deepEqual(
    result.hits.map((h) => (h.kind === "tab" ? `${h.name}:${h.lineNumber}` : `ref:${h.index}`)),
    ["c.wgsl:1", "a.js:1", "a.js:2", "storm.png:null", "ref:0"],
  );
  assert.equal(result.hits[0].active, true);
  assert.equal(result.hits[1].depth, 0);
  assert.deepEqual([...result.fileCounts], [[4, 1], [1, 2], [3, 1]]);
  assert.deepEqual([...result.referenceCounts], [[0, 1]]);
  assert.equal(result.total, 5);
  assert.equal(result.truncated, false);
});

test("searchWorkspace ignores short terms and caps hits", () => {
  const files = [{ id: 1, name: "a", model: model("x\n".repeat(50)) }];
  assert.equal(searchWorkspace({ term: " x ", files }).hits.length, 0, "1-char terms are ignored");
  const many = [{ id: 1, name: "a", model: model("ab\n".repeat(50)) }];
  const capped = searchWorkspace({ term: "ab", files: many, perFileLimit: 5 });
  assert.equal(capped.hits.length, 5);
  assert.equal(capped.fileCounts.get(1), 50);
  assert.ok(capped.truncated);
  const total = searchWorkspace({ term: "ab", files: many, totalLimit: 3 });
  assert.equal(total.hits.length, 3);
  assert.ok(total.truncated);
});

/** Records what TabManager/WorkspaceSession ask of the editor. */
function fakeEditor() {
  const calls = [];
  return {
    calls,
    position: { lineNumber: 7, column: 3 },
    selection: { startLineNumber: 7, startColumn: 1, endLineNumber: 7, endColumn: 3 },
    getPosition() {
      return this.position;
    },
    getSelection() {
      return this.selection;
    },
    setPosition(p) {
      calls.push(["setPosition", p]);
    },
    setSelection(s) {
      calls.push(["setSelection", s]);
    },
    revealPositionInCenterIfOutsideViewport(p) {
      calls.push(["reveal", p]);
    },
  };
}

test("cursor/selection round-trips through a TabFile", () => {
  const editor = fakeEditor();
  const file = { id: 1 };
  captureCursorState(editor, file);
  assert.deepEqual(file.cursor, { lineNumber: 7, column: 3 });
  assert.deepEqual(file.selection, { startLineNumber: 7, startColumn: 1, endLineNumber: 7, endColumn: 3 });
  // JSON-safe (persisted in the workspace session).
  const restored = JSON.parse(JSON.stringify(file));
  const next = fakeEditor();
  assert.equal(restoreCursorState(next, restored), true);
  assert.deepEqual(next.calls, [
    ["setSelection", restored.selection],
    ["reveal", restored.cursor],
  ]);
  const cursorOnly = fakeEditor();
  assert.equal(restoreCursorState(cursorOnly, { cursor: { lineNumber: 2, column: 1 } }), true);
  assert.deepEqual(cursorOnly.calls[0], ["setPosition", { lineNumber: 2, column: 1 }]);
  assert.equal(restoreCursorState(fakeEditor(), {}), false);
  assert.equal(restoreCursorState(fakeEditor(), { isImage: true, cursor: { lineNumber: 1, column: 1 } }), false);
});
