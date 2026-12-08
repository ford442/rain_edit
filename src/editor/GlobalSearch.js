// @ts-check
/**
 * Depth-aware global search for the dock's `#global-search`.
 *
 * Searches every open tab's Monaco model and the reference cards
 * (searchCore.js), then shows hits three ways:
 *   - a keyboard-navigable result list under the input (textContent only);
 *   - echo-layer "pings": radar rings over each matching echo document and
 *     reference card, and blips on the holographic minimap through
 *     ConnectionManager's search-ping channel;
 *   - inline decorations for hits in the active editor.
 * Choosing a hit activates its tab, brings it to the front depth (2), and
 * selects + reveals the match; a reference hit spotlights its card.
 */
import { MIN_TERM_LENGTH, searchWorkspace } from "./searchCore.js";

/** @typedef {import("./searchCore.js").SearchHit} SearchHit */
/** @typedef {import("./searchCore.js").SearchResult} SearchResult */
/** @typedef {import("../TabManager.js").TabManager} TabManager */

/**
 * @typedef {object} SearchPing
 * @property {number} x Viewport x in [0, 1].
 * @property {number} y Viewport y in [0, 1].
 * @property {"tab" | "reference"} kind
 * @property {number} depth 0 deep … 2 front.
 * @property {number} count
 */

/**
 * @typedef {object} GlobalSearchOptions
 * @property {HTMLInputElement | null} input
 * @property {TabManager} tabManager
 * @property {{ getCards(): Element[] } | null} [referenceManager]
 * @property {{ setSearchPings?(pings: SearchPing[]): void } | null} [connectionManager]
 * @property {import("monaco-editor/editor.js").editor.IStandaloneCodeEditor} editor
 * @property {Document} [doc]
 * @property {Window} [win]
 */

const SEARCH_DELAY_MS = 90;
/** Echo cards animate into place after a tab switch / depth change. */
const PING_SETTLE_MS = 650;
const LIST_LIMIT = 60;

export class GlobalSearch {
  /** @param {GlobalSearchOptions} options */
  constructor({ input, tabManager, referenceManager = null, connectionManager = null, editor, doc = document, win = window }) {
    this.input = input;
    this.tabManager = tabManager;
    this.referenceManager = referenceManager;
    this.connectionManager = connectionManager;
    this.editor = editor;
    this.doc = doc;
    this.win = win;
    /** @type {HTMLElement | null} */
    this.list = null;
    /** @type {HTMLElement | null} */
    this.pingLayer = null;
    /** @type {SearchResult | null} */
    this.result = null;
    this.selected = -1;
    /** @type {ReturnType<typeof setTimeout> | null} */
    this._timer = null;
    /** @type {ReturnType<typeof setTimeout> | null} */
    this._pingTimer = null;
    /** @type {import("monaco-editor/editor.js").editor.IEditorDecorationsCollection | null} */
    this._decorations = null;
    /** @type {Array<() => void>} */
    this._cleanup = [];
  }

  init() {
    const input = this.input;
    if (!input) return this;
    input.setAttribute("aria-controls", "global-search-results");
    input.setAttribute("autocomplete", "off");

    const list = this.doc.createElement("div");
    list.id = "global-search-results";
    list.className = "global-search-results";
    list.setAttribute("role", "listbox");
    list.hidden = true;
    input.insertAdjacentElement("afterend", list);
    this.list = list;

    const pings = this.doc.createElement("div");
    pings.id = "search-ping-layer";
    pings.setAttribute("aria-hidden", "true");
    this.doc.body.appendChild(pings);
    this.pingLayer = pings;
    this._decorations = this.editor.createDecorationsCollection();

    const onInput = () => this._schedule();
    /** @param {KeyboardEvent} e */
    const onKey = (e) => this._onKeyDown(e);
    input.addEventListener("input", onInput);
    input.addEventListener("keydown", onKey);
    this._cleanup.push(() => input.removeEventListener("input", onInput));
    this._cleanup.push(() => input.removeEventListener("keydown", onKey));
    // Pings follow echoes as view modes / tabs change.
    const onResize = () => this._renderPings();
    this.win.addEventListener("resize", onResize);
    this._cleanup.push(() => this.win.removeEventListener("resize", onResize));
    const sub = this.editor.onDidChangeModel(() => this._decorateActive());
    this._cleanup.push(() => sub.dispose());
    return this;
  }

  destroy() {
    if (this._timer) clearTimeout(this._timer);
    if (this._pingTimer) clearTimeout(this._pingTimer);
    this._cleanup.forEach((fn) => fn());
    this._cleanup = [];
    this._decorations?.clear();
    this.list?.remove();
    this.pingLayer?.remove();
  }

  /**
   * Run a search now and render it (also used by tests/automation).
   * @param {string} term
   * @returns {SearchResult}
   */
  search(term) {
    if (this.input && this.input.value !== term) this.input.value = term;
    const tm = this.tabManager;
    const result = searchWorkspace({
      term,
      files: tm.files,
      references: this._references(),
      activeId: tm.activeId,
    });
    this.result = result;
    this.selected = result.hits.length > 0 ? 0 : -1;
    this._renderList();
    this._renderPings();
    this._markEchoes();
    this._decorateActive();
    this._settlePings();
    return result;
  }

  clear() {
    this.search("");
  }

  /**
   * Jump to a hit: activate + front-depth its tab and reveal the match, or
   * spotlight the reference card.
   * @param {SearchHit} hit
   */
  jumpTo(hit) {
    if (hit.kind === "reference") {
      const card = /** @type {HTMLElement | undefined} */ (this.referenceManager?.getCards()[hit.index]);
      if (!card) return;
      card.classList.add("matched-card", "search-focus");
      card.style.zIndex = "999";
      card.scrollIntoView?.({ block: "center", inline: "center", behavior: "smooth" });
      setTimeout(() => card.classList.remove("search-focus"), 1600);
      return;
    }
    const tm = this.tabManager;
    if (tm.activeId !== hit.fileId) tm.setActive(hit.fileId);
    const file = tm.files.find((f) => f.id === hit.fileId);
    if (file && file.depth !== 2) tm.setDepth(hit.fileId, 2);
    if (hit.lineNumber != null && !file?.isImage) {
      const range = {
        startLineNumber: hit.lineNumber,
        startColumn: hit.startColumn,
        endLineNumber: hit.lineNumber,
        endColumn: hit.endColumn,
      };
      this.editor.setSelection(range);
      this.editor.revealRangeInCenter(range);
      this.editor.focus();
    }
    this._renderPings();
    this._markEchoes();
    this._decorateActive();
    this._settlePings();
  }

  /** Re-place pings once echo cards finish moving. */
  _settlePings() {
    if (this._pingTimer) clearTimeout(this._pingTimer);
    this._pingTimer = setTimeout(() => {
      this._pingTimer = null;
      this._renderPings();
      this._markEchoes();
    }, PING_SETTLE_MS);
  }

  /** Current diagnostics: hit counts and rendered pings. */
  getDiagnostics() {
    return {
      term: this.result?.term ?? "",
      hits: this.result?.hits.length ?? 0,
      total: this.result?.total ?? 0,
      files: this.result ? [...this.result.fileCounts.keys()] : [],
      references: this.result ? [...this.result.referenceCounts.keys()] : [],
      pings: this.pingLayer?.childElementCount ?? 0,
      decorations: this._decorations?.length ?? 0,
    };
  }

  // ── Internals ────────────────────────────────────────────────────────────

  _schedule() {
    if (this._timer) clearTimeout(this._timer);
    this._timer = setTimeout(() => {
      this._timer = null;
      this.search(this.input?.value ?? "");
    }, SEARCH_DELAY_MS);
  }

  /** @param {KeyboardEvent} e */
  _onKeyDown(e) {
    const hits = this.result?.hits ?? [];
    if (e.key === "Escape") {
      e.preventDefault();
      this.clear();
      return;
    }
    if (hits.length === 0) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const step = e.key === "ArrowDown" ? 1 : -1;
      this.selected = (this.selected + step + Math.min(hits.length, LIST_LIMIT)) % Math.min(hits.length, LIST_LIMIT);
      this._renderList();
    } else if (e.key === "Enter") {
      e.preventDefault();
      this.jumpTo(hits[Math.max(0, this.selected)]);
    }
  }

  /** @returns {import("./searchCore.js").SearchableReference[]} */
  _references() {
    const cards = this.referenceManager?.getCards() ?? [];
    return cards.map((card, index) => {
      const heading = card.querySelector("h1, h2, h3, h4");
      const text = card.textContent || "";
      const title = (heading?.textContent || text.trim().split("\n")[0] || `card ${index + 1}`).trim();
      return { index, title: title.slice(0, 60), text };
    });
  }

  _renderList() {
    const list = this.list;
    if (!list) return;
    const result = this.result;
    if (!result || result.term.length < MIN_TERM_LENGTH) {
      list.replaceChildren();
      list.hidden = true;
      return;
    }
    const doc = this.doc;
    const rows = [];
    const summary = doc.createElement("div");
    summary.className = "global-search-summary";
    const places = result.fileCounts.size + result.referenceCounts.size;
    summary.textContent =
      result.total === 0
        ? "No matches"
        : `${result.total} match${result.total === 1 ? "" : "es"} in ${places} place${places === 1 ? "" : "s"}${result.truncated ? " (showing first)" : ""}`;
    rows.push(summary);
    result.hits.slice(0, LIST_LIMIT).forEach((hit, i) => {
      const row = doc.createElement("button");
      row.type = "button";
      row.className = "global-search-result";
      row.setAttribute("role", "option");
      row.dataset.kind = hit.kind;
      if (i === this.selected) {
        row.classList.add("selected");
        row.setAttribute("aria-selected", "true");
      }
      const where = doc.createElement("span");
      where.className = "global-search-result__where";
      where.textContent =
        hit.kind === "reference"
          ? `📝 ${hit.title}`
          : `${hit.active ? "▶ " : ""}${hit.name}${hit.lineNumber != null ? `:${hit.lineNumber}` : ""}`;
      where.title = hit.kind === "tab" ? `depth ${hit.depth}` : "reference card";
      const text = doc.createElement("span");
      text.className = "global-search-result__text";
      const len = result.term.length;
      const before = hit.preview.slice(0, hit.previewStart);
      const mark = doc.createElement("mark");
      mark.textContent = hit.preview.slice(hit.previewStart, hit.previewStart + len);
      text.append(before, mark, hit.preview.slice(hit.previewStart + len));
      row.append(where, text);
      row.addEventListener("mousedown", (e) => e.preventDefault()); // keep input focus
      row.addEventListener("click", () => {
        this.selected = i;
        this.jumpTo(hit);
        this._renderList();
      });
      rows.push(row);
    });
    list.replaceChildren(...rows);
    list.hidden = false;
    list.querySelector(".selected")?.scrollIntoView?.({ block: "nearest" });
  }

  /** Radar pings over matching echoes / reference cards (+ minimap blips). */
  _renderPings() {
    const layer = this.pingLayer;
    if (!layer) return;
    const result = this.result;
    /** @type {SearchPing[]} */
    const pings = [];
    const nodes = [];
    const vw = Math.max(1, this.win.innerWidth);
    const vh = Math.max(1, this.win.innerHeight);
    if (result && result.total > 0) {
      for (const [fileId, count] of result.fileCounts) {
        if (fileId === this.tabManager.activeId) continue;
        const el = this.doc.querySelector(
          `#echo-layer .echo-document[data-id="${fileId}"], #echo-layer .echo-stub[data-id="${fileId}"]`,
        );
        const file = this.tabManager.files.find((f) => f.id === fileId);
        if (!el || !file) continue;
        const rect = el.getBoundingClientRect();
        if (rect.width === 0 && rect.height === 0) continue;
        const x = rect.left + Math.min(rect.width / 2, 40);
        const y = rect.top + Math.min(rect.height / 2, 30);
        pings.push({ x: x / vw, y: y / vh, kind: "tab", depth: file.depth ?? 1, count });
        nodes.push(this._pingNode(x, y, "tab", count, file.depth ?? 1, nodes.length));
      }
      const cards = this.referenceManager?.getCards() ?? [];
      for (const [index, count] of result.referenceCounts) {
        const card = cards[index];
        if (!card) continue;
        const rect = card.getBoundingClientRect();
        if (rect.width === 0 && rect.height === 0) continue;
        const x = rect.left + 12;
        const y = rect.top + 12;
        pings.push({ x: x / vw, y: y / vh, kind: "reference", depth: 1, count });
        nodes.push(this._pingNode(x, y, "reference", count, 1, nodes.length));
      }
    }
    layer.replaceChildren(...nodes);
    this.connectionManager?.setSearchPings?.(pings);
  }

  /**
   * @param {number} x
   * @param {number} y
   * @param {"tab" | "reference"} kind
   * @param {number} count
   * @param {number} depth
   * @param {number} i
   */
  _pingNode(x, y, kind, count, depth, i) {
    const ping = this.doc.createElement("div");
    ping.className = `search-ping ${kind}`;
    ping.style.left = `${x}px`;
    ping.style.top = `${y}px`;
    ping.style.setProperty("--ping-delay", `${(i % 6) * 0.15}s`);
    // Deeper documents ping fainter: the hit is "under" the rain.
    ping.style.setProperty("--ping-opacity", String(0.55 + 0.225 * depth));
    const label = this.doc.createElement("span");
    label.className = "search-ping__label";
    label.textContent = String(count);
    ping.appendChild(label);
    return ping;
  }

  /** Keep the legacy "pull matching echoes forward" cue. */
  _markEchoes() {
    const ids = this.result?.fileCounts ?? new Map();
    this.doc.querySelectorAll("#echo-layer .echo-document").forEach((node) => {
      const el = /** @type {HTMLElement} */ (node);
      el.classList.toggle("search-hit", ids.has(Number(el.dataset.id)));
    });
  }

  _decorateActive() {
    const deco = this._decorations;
    if (!deco) return;
    const result = this.result;
    const activeId = this.tabManager.activeId;
    if (!result || result.term.length < MIN_TERM_LENGTH) {
      deco.clear();
      return;
    }
    const hits = result.hits.filter(
      (h) => h.kind === "tab" && h.fileId === activeId && h.lineNumber != null,
    );
    deco.set(
      hits.map((h) => {
        const hit = /** @type {import("./searchCore.js").TabHit} */ (h);
        return {
          range: {
            startLineNumber: /** @type {number} */ (hit.lineNumber),
            startColumn: hit.startColumn,
            endLineNumber: /** @type {number} */ (hit.lineNumber),
            endColumn: hit.endColumn,
          },
          options: { inlineClassName: "editor-search-hit", stickiness: 1 },
        };
      }),
    );
  }
}
