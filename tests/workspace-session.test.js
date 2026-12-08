import assert from "node:assert/strict";
import test, { mock } from "node:test";
import {
  applyViewMode,
  buildSession,
  clampDepth,
  detectViewMode,
  normalizeSession,
  serializeTabFile,
  SESSION_PENDING_KEY,
  SESSION_STORAGE_KEY,
  sessionHasDirtyTabs,
  VIEW_MODE_TOGGLES,
} from "../src/workspace/sessionSchema.js";
import {
  clearPersistedSession,
  loadPersistedSession,
  writePendingSession,
} from "../src/workspace/idbStore.js";
import { WorkspaceSession } from "../src/workspace/WorkspaceSession.js";

test("clampDepth keeps values in 0..2", () => {
  assert.equal(clampDepth(-3), 0);
  assert.equal(clampDepth(1.9), 1);
  assert.equal(clampDepth(9), 2);
  assert.equal(clampDepth("nope"), 1);
});

test("normalizeSession upgrades legacy tab arrays", () => {
  const session = normalizeSession([
    { fileId: 3, name: "a.js", language: "javascript", vpsPath: "/x" },
  ]);
  assert.equal(session.version, 1);
  assert.equal(session.tabs.length, 1);
  assert.equal(session.tabs[0].name, "a.js");
  assert.equal(session.tabs[0].depth, 1);
  assert.equal(session.tabs[0].vpsPath, "/x");
  assert.equal(session.activeId, 3);
});

test("normalizeSession round-trips buildSession", () => {
  const raw = buildSession({
    activeId: 2,
    viewMode: "orbit",
    tabs: [
      {
        id: 2,
        name: "storm.js",
        language: "javascript",
        depth: 2,
        dirty: true,
        content: "console.log(1)",
      },
    ],
    reference: { markdown: "# Hello", cards: [{ index: 0, left: "10%" }] },
  });
  const again = normalizeSession(JSON.parse(JSON.stringify(raw)));
  assert.equal(again.viewMode, "orbit");
  assert.equal(again.tabs[0].dirty, true);
  assert.equal(again.tabs[0].content, "console.log(1)");
  assert.equal(again.reference.cards[0].left, "10%");
  assert.equal(sessionHasDirtyTabs(again), true);
});

test("serializeTabFile reads model.getValue and depth", () => {
  const file = {
    id: 1,
    name: "x.js",
    language: "javascript",
    depth: 0,
    dirty: false,
    model: { getValue: () => "abc" },
  };
  const serialized = serializeTabFile(file);
  assert.equal(serialized.content, "abc");
  assert.equal(serialized.depth, 0);
});

test("detectViewMode reads body class tokens", () => {
  const classList = {
    _set: new Set(["orbit-active"]),
    contains(name) {
      return this._set.has(name);
    },
  };
  assert.equal(detectViewMode({ classList }), "orbit");
  classList._set = new Set(["quantum-superposition-active"]);
  assert.equal(detectViewMode({ classList }), "quantum");
  classList._set = new Set();
  assert.equal(detectViewMode({ classList }), "");
});

test("applyViewMode deactivates then toggles", () => {
  const calls = [];
  const tm = {
    _deactivateAllViews() {
      calls.push("off");
    },
    toggleOrbitView() {
      calls.push("orbit");
    },
  };
  applyViewMode(tm, "orbit");
  assert.deepEqual(calls, ["off", "orbit"]);
  calls.length = 0;
  applyViewMode(tm, "");
  assert.deepEqual(calls, ["off"]);
});

test("VIEW_MODE_TOGGLES covers core spatial modes", () => {
  for (const key of ["waterfall", "orbit", "galaxy", "outline", "helix"]) {
    assert.equal(typeof VIEW_MODE_TOGGLES[key], "string");
  }
});

test("quantum superposition toggle removes class on deactivate", async () => {
  const { TabManager } = await import("../src/TabManager.js");

  // Mock document body and classList
  globalThis.document = {
    body: {
      classList: {
        _classes: new Set(),
        add(...cls) { cls.forEach(c => this._classes.add(c)); },
        remove(...cls) { cls.forEach(c => this._classes.delete(c)); },
        contains(c) { return this._classes.has(c); }
      }
    },
    querySelectorAll() { return []; },
    getElementById() { return null; }
  };

  const tm = new TabManager();
  tm._renderEchoes = () => {};

  // Turn on
  tm.toggleQuantumSuperpositionView();
  assert.equal(tm.isQuantumSuperpositionView, true);
  assert.equal(document.body.classList.contains("quantum-superposition-active"), true);

  // Turn off
  tm.toggleQuantumSuperpositionView();
  assert.equal(tm.isQuantumSuperpositionView, false);
  assert.equal(document.body.classList.contains("quantum-superposition-active"), false);

  // Clean up
  delete globalThis.document;
});

// ── Autosave / unload durability ───────────────────────────────────────────

/** Minimal Storage stand-in (Node has no localStorage; no indexedDB either). */
function fakeStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => void map.set(k, String(v)),
    removeItem: (k) => void map.delete(k),
    has: (k) => map.has(k),
  };
}

function sessionWith(content, savedAt) {
  return buildSession({
    savedAt,
    activeId: 1,
    tabs: [{ id: 1, name: "main.js", language: "javascript", depth: 1, content }],
  });
}

/** A TabManager stand-in with one open document. */
function fakeTabManager(content) {
  const model = { getValue: () => content };
  return {
    files: [{ id: 1, name: "main.js", language: "javascript", depth: 1, model }],
    activeId: 1,
    editor: null,
    _renderTabs() {},
  };
}

test("loadPersistedSession prefers an unload stash that is newer than the stored copy", async () => {
  const local = fakeStorage({
    [SESSION_STORAGE_KEY]: JSON.stringify(sessionWith("old", "2026-01-01T00:00:00.000Z")),
  });
  assert.equal(writePendingSession(sessionWith("typed", "2026-01-01T00:00:05.000Z"), local), true);

  const loaded = await loadPersistedSession(local);
  assert.equal(loaded.tabs[0].content, "typed");
});

test("loadPersistedSession ignores an older stash and one with no tabs", async () => {
  const stored = sessionWith("saved", "2026-01-01T00:00:10.000Z");
  const local = fakeStorage({ [SESSION_STORAGE_KEY]: JSON.stringify(stored) });

  writePendingSession(sessionWith("stale", "2026-01-01T00:00:01.000Z"), local);
  assert.equal((await loadPersistedSession(local)).tabs[0].content, "saved");

  local.setItem(SESSION_PENDING_KEY, "{not json");
  assert.equal((await loadPersistedSession(local)).tabs[0].content, "saved");

  local.setItem(SESSION_PENDING_KEY, JSON.stringify({ savedAt: "9999", nope: true }));
  assert.equal((await loadPersistedSession(local)).tabs[0].content, "saved");
});

test("loadPersistedSession falls back to the stash when nothing else is stored", async () => {
  const local = fakeStorage();
  writePendingSession(sessionWith("only copy", "2026-01-01T00:00:00.000Z"), local);
  assert.equal((await loadPersistedSession(local)).tabs[0].content, "only copy");
});

test("clearPersistedSession also drops the unload stash", async () => {
  const local = fakeStorage();
  writePendingSession(sessionWith("x", "2026-01-01T00:00:00.000Z"), local);
  await clearPersistedSession(local);
  assert.equal(await loadPersistedSession(local), null);
});

test("writePendingSession reports a full or unavailable store instead of throwing", () => {
  const full = { setItem() { throw new Error("QuotaExceededError"); } };
  const warn = mock.method(console, "warn", () => {});
  try {
    assert.equal(writePendingSession(sessionWith("x", "t"), full), false);
    assert.equal(writePendingSession(sessionWith("x", "t"), null), false);
  } finally {
    warn.mock.restore();
  }
});

test("flushSync stashes the current buffer synchronously, before any async write lands", () => {
  const local = fakeStorage();
  const session = new WorkspaceSession({
    tabManager: fakeTabManager("typed just before reload"),
    localStorage: local,
  });
  const warn = mock.method(console, "warn", () => {});
  try {
    assert.equal(session.flushSync(), true);
    // Checked with no await in between: this is all that survives an unload.
    const stash = JSON.parse(local.getItem(SESSION_PENDING_KEY));
    assert.equal(stash.tabs[0].content, "typed just before reload");
    assert.equal(stash.tabs[0].name, "main.js");
  } finally {
    warn.mock.restore();
  }
});

test("flushSync does nothing while a restore is in progress", () => {
  const local = fakeStorage();
  const session = new WorkspaceSession({ tabManager: fakeTabManager("half-restored"), localStorage: local });
  session._restoring = true;
  assert.equal(session.flushSync(), false);
  assert.equal(local.has(SESSION_PENDING_KEY), false);
});

test("autosave is debounced, but continuous typing still saves within the max wait", () => {
  mock.timers.enable({ apis: ["setTimeout", "Date"] });
  try {
    const session = new WorkspaceSession({ tabManager: fakeTabManager("x"), localStorage: fakeStorage() });
    let saves = 0;
    session.persistNow = async () => {
      saves += 1;
      return null;
    };

    // One edit, then quiet: saved after the debounce, not before.
    session.schedulePersist();
    mock.timers.tick(399);
    assert.equal(saves, 0);
    mock.timers.tick(1);
    assert.equal(saves, 1);

    // A keystroke every 100 ms never leaves a 400 ms gap, yet must still save.
    for (let t = 0; t < 2500; t += 100) {
      session.schedulePersist();
      mock.timers.tick(100);
    }
    assert.ok(saves >= 2, `expected a save during continuous typing, got ${saves - 1}`);
  } finally {
    mock.timers.reset();
  }
});
