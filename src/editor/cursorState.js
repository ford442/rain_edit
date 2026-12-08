// @ts-check
/**
 * Per-document cursor/selection round-trip. TabManager captures the outgoing
 * tab's state and restores the incoming one on every switch; WorkspaceSession
 * uses the same helpers so the state survives reloads (`TabFile.cursor` /
 * `TabFile.selection`).
 */

/**
 * @typedef {object} CursorPosition
 * @property {number} lineNumber
 * @property {number} column
 */

/**
 * @typedef {object} SelectionRange
 * @property {number} startLineNumber
 * @property {number} startColumn
 * @property {number} endLineNumber
 * @property {number} endColumn
 */

/**
 * Minimal editor surface (Monaco's IStandaloneCodeEditor satisfies it).
 * @typedef {object} CursorEditor
 * @property {() => CursorPosition | null} getPosition
 * @property {() => SelectionRange | null} getSelection
 * @property {(position: CursorPosition) => void} setPosition
 * @property {(selection: SelectionRange) => void} setSelection
 * @property {(position: CursorPosition, scrollType?: number) => void} [revealPositionInCenterIfOutsideViewport]
 */

/**
 * @typedef {object} CursorHolder
 * @property {boolean} [isImage]
 * @property {CursorPosition | null} [cursor]
 * @property {SelectionRange | null} [selection]
 */

/**
 * Copy the editor's cursor/selection onto `file` (plain objects, JSON-safe).
 * @param {CursorEditor | null | undefined} editor
 * @param {CursorHolder | null | undefined} file
 */
export function captureCursorState(editor, file) {
  if (!editor || !file || file.isImage) return;
  const pos = editor.getPosition();
  const sel = editor.getSelection();
  if (pos) file.cursor = { lineNumber: pos.lineNumber, column: pos.column };
  if (sel) {
    file.selection = {
      startLineNumber: sel.startLineNumber,
      startColumn: sel.startColumn,
      endLineNumber: sel.endLineNumber,
      endColumn: sel.endColumn,
    };
  }
}

/**
 * Apply `file`'s saved selection (or cursor) to the editor and keep it in
 * view. Returns true when something was restored.
 * @param {CursorEditor | null | undefined} editor
 * @param {CursorHolder | null | undefined} file
 */
export function restoreCursorState(editor, file) {
  if (!editor || !file || file.isImage) return false;
  const target = file.selection ?? null;
  if (target) {
    editor.setSelection(target);
  } else if (file.cursor) {
    editor.setPosition(file.cursor);
  } else {
    return false;
  }
  const focus = file.cursor ?? (target && { lineNumber: target.endLineNumber, column: target.endColumn });
  if (focus) editor.revealPositionInCenterIfOutsideViewport?.(focus);
  return true;
}
