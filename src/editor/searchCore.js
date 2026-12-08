// @ts-check
/**
 * Pure workspace search behind the dock's `#global-search`
 * (src/editor/GlobalSearch.js): every open tab's model text plus the
 * reference cards. No DOM or Monaco import — tests/global-search.test.js.
 */

/**
 * @typedef {object} TextMatch
 * @property {number} lineNumber 1-based.
 * @property {number} startColumn 1-based, Monaco convention.
 * @property {number} endColumn Exclusive, 1-based.
 * @property {string} preview Trimmed line excerpt (≤ PREVIEW_CHARS).
 * @property {number} previewStart Offset of the match inside `preview`.
 */

/**
 * @typedef {object} SearchableFile
 * @property {number} id
 * @property {string} name
 * @property {number} [depth]
 * @property {boolean} [isImage]
 * @property {{ getValue(): string } | null} [model]
 */

/**
 * @typedef {object} SearchableReference
 * @property {number} index Position in ReferenceManager.getCards().
 * @property {string} title
 * @property {string} text
 */

/**
 * @typedef {object} TabHit
 * @property {"tab"} kind
 * @property {number} fileId
 * @property {string} name
 * @property {number} depth
 * @property {boolean} active
 * @property {number | null} lineNumber null = the file *name* matched.
 * @property {number} startColumn
 * @property {number} endColumn
 * @property {string} preview
 * @property {number} previewStart
 */

/**
 * @typedef {object} ReferenceHit
 * @property {"reference"} kind
 * @property {number} index
 * @property {string} title
 * @property {string} preview
 * @property {number} previewStart
 */

/** @typedef {TabHit | ReferenceHit} SearchHit */

/**
 * @typedef {object} SearchResult
 * @property {string} term
 * @property {SearchHit[]} hits
 * @property {Map<number, number>} fileCounts Matches per file id (uncapped up to `countLimit`).
 * @property {Map<number, number>} referenceCounts Matches per reference index.
 * @property {number} total
 * @property {boolean} truncated True when `hits` was capped.
 */

export const PREVIEW_CHARS = 80;
export const MIN_TERM_LENGTH = 2;

/**
 * Every case-insensitive occurrence of `term` in `text`, one per position,
 * stopping after `limit`.
 * @param {string} text
 * @param {string} term
 * @param {{ limit?: number }} [options]
 * @returns {TextMatch[]}
 */
export function findTextMatches(text, term, { limit = 50 } = {}) {
  const needle = String(term || "").toLowerCase();
  if (!needle) return [];
  /** @type {TextMatch[]} */
  const matches = [];
  const lines = String(text || "").split(/\r?\n/);
  for (let i = 0; i < lines.length && matches.length < limit; i++) {
    const line = lines[i];
    const haystack = line.toLowerCase();
    let from = 0;
    while (matches.length < limit) {
      const at = haystack.indexOf(needle, from);
      if (at === -1) break;
      matches.push({ lineNumber: i + 1, startColumn: at + 1, endColumn: at + 1 + needle.length, ...excerpt(line, at) });
      from = at + Math.max(1, needle.length);
    }
  }
  return matches;
}

/**
 * Trim a line around a match so the hit stays visible in a narrow list.
 * @param {string} line
 * @param {number} at
 */
function excerpt(line, at) {
  const lead = line.length - line.trimStart().length;
  let start = Math.max(lead, at - 24);
  let preview = line.slice(start, start + PREVIEW_CHARS).trimEnd();
  if (start > lead) {
    preview = `…${preview}`;
    start -= 1;
  }
  return { preview, previewStart: at - start };
}

/**
 * Search open tabs and reference cards.
 * @param {{
 *   term: string,
 *   files: SearchableFile[],
 *   references?: SearchableReference[],
 *   activeId?: number | null,
 *   perFileLimit?: number,
 *   totalLimit?: number,
 *   countLimit?: number,
 * }} input
 * @returns {SearchResult}
 */
export function searchWorkspace({
  term,
  files,
  references = [],
  activeId = null,
  perFileLimit = 20,
  totalLimit = 200,
  countLimit = 999,
}) {
  const needle = String(term || "").trim();
  /** @type {SearchResult} */
  const result = {
    term: needle,
    hits: [],
    fileCounts: new Map(),
    referenceCounts: new Map(),
    total: 0,
    truncated: false,
  };
  if (needle.length < MIN_TERM_LENGTH) return result;
  const lowered = needle.toLowerCase();

  /** @param {SearchHit} hit */
  const push = (hit) => {
    if (result.hits.length >= totalLimit) {
      result.truncated = true;
      return;
    }
    result.hits.push(hit);
  };

  // Active tab first, then the rest in tab order.
  const ordered = [...files].sort((a, b) => Number(b.id === activeId) - Number(a.id === activeId));
  for (const file of ordered) {
    const base = {
      kind: /** @type {const} */ ("tab"),
      fileId: file.id,
      name: file.name,
      depth: file.depth ?? 1,
      active: file.id === activeId,
    };
    const text = !file.isImage && file.model ? file.model.getValue() : "";
    const matches = text ? findTextMatches(text, needle, { limit: countLimit }) : [];
    if (matches.length > 0) {
      result.fileCounts.set(file.id, matches.length);
      result.total += matches.length;
      matches.slice(0, perFileLimit).forEach((m) => push({ ...base, ...m }));
      if (matches.length > perFileLimit) result.truncated = true;
    } else if (file.name.toLowerCase().includes(lowered)) {
      result.fileCounts.set(file.id, 1);
      result.total += 1;
      const at = file.name.toLowerCase().indexOf(lowered);
      push({ ...base, lineNumber: null, startColumn: 1, endColumn: 1, preview: file.name, previewStart: at });
    }
  }

  for (const ref of references) {
    const matches = findTextMatches(`${ref.title}\n${ref.text}`, needle, { limit: countLimit });
    if (matches.length === 0) continue;
    result.referenceCounts.set(ref.index, matches.length);
    result.total += matches.length;
    const first = matches[0];
    push({ kind: "reference", index: ref.index, title: ref.title, preview: first.preview, previewStart: first.previewStart });
  }
  return result;
}
