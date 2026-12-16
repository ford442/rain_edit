import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  BLUR_MAX_PX,
  ECHO_VEIL_DEFAULTS,
  ECHO_VEIL_LIMITS,
  ECHO_VEIL_STORAGE_KEY,
  echoVeilFor,
  gravityVeilFor,
  mergeEchoVeil,
  normalizeEchoVeil,
  readEchoVeil,
  writeEchoVeil,
} from "../src/tabManager/echoVeil.js";

/** The fixed falloff echoCard.js used before the veil existed. */
const legacyOpacity = (index) => Math.max(0.15, 0.7 - index * 0.2);
const legacyBlur = (index) => Math.min(15, 3 + index * 3);

/** A minimal in-memory Storage. */
const memoryStorage = (initial = {}) => {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (k) => (data.has(k) ? data.get(k) : null),
    setItem: (k, v) => void data.set(k, String(v)),
    data,
  };
};

test("defaults reproduce the previous hard-coded echo falloff exactly", () => {
  for (let i = 0; i < 20; i++) {
    const { opacity, blur } = echoVeilFor(i, ECHO_VEIL_DEFAULTS);
    assert.ok(Math.abs(opacity - legacyOpacity(i)) < 1e-9, `opacity at index ${i}`);
    assert.equal(blur, legacyBlur(i), `blur at index ${i}`);
  }
  // Omitting the veil means "defaults".
  assert.deepEqual(echoVeilFor(2), echoVeilFor(2, ECHO_VEIL_DEFAULTS));
});

test("opacity: peak sets the nearest echo, farther echoes fade, never below the floor", () => {
  const veil = { opacity: 1, blur: 3 };
  assert.equal(echoVeilFor(0, veil).opacity, 1);
  assert.equal(echoVeilFor(1, veil).opacity, 0.8);
  assert.equal(echoVeilFor(2, veil).opacity, 0.6);
  for (const peak of [0.1, 0.35, 0.7, 1]) {
    let last = Infinity;
    for (let i = 0; i < 30; i++) {
      const { opacity } = echoVeilFor(i, { opacity: peak, blur: 3 });
      assert.ok(opacity <= last + 1e-9, `non-increasing at peak ${peak}, index ${i}`);
      assert.ok(opacity <= peak + 1e-9, `never brighter than the peak (${peak}, index ${i})`);
      assert.ok(opacity >= Math.min(0.15, peak) - 1e-9, `floor holds (${peak}, index ${i})`);
      last = opacity;
    }
  }
});

test("blur: 0 keeps every echo sharp; otherwise it scales with recency and is capped", () => {
  for (let i = 0; i < 20; i++) assert.equal(echoVeilFor(i, { opacity: 0.7, blur: 0 }).blur, 0);
  assert.equal(echoVeilFor(0, { opacity: 0.7, blur: 4 }).blur, 4);
  assert.equal(echoVeilFor(1, { opacity: 0.7, blur: 4 }).blur, 8);
  for (let i = 0; i < 40; i++) {
    const { blur } = echoVeilFor(i, { opacity: 0.7, blur: ECHO_VEIL_LIMITS.blur.max });
    assert.ok(blur <= BLUR_MAX_PX, `blur ${blur} at index ${i} exceeds the ${BLUR_MAX_PX}px cap`);
  }
});

test("same-language (gravity) echoes keep 0.4 / 2px at the defaults and follow the sliders", () => {
  assert.deepEqual(gravityVeilFor(ECHO_VEIL_DEFAULTS), { opacity: 0.4, blur: 2 });
  assert.deepEqual(gravityVeilFor(), { opacity: 0.4, blur: 2 });
  // Proportional: doubling the blur doubles it, halving the peak halves it.
  assert.deepEqual(gravityVeilFor({ opacity: 0.35, blur: 6 }), { opacity: 0.2, blur: 4 });
  assert.equal(gravityVeilFor({ opacity: 1, blur: 0 }).blur, 0, "blur 0 stays sharp");
  // The sliders must reach these echoes: a different veil gives a different result.
  assert.notDeepEqual(gravityVeilFor({ opacity: 0.1, blur: 12 }), gravityVeilFor(ECHO_VEIL_DEFAULTS));
  // Always a valid CSS opacity (0–1) and a sane blur.
  for (const opacity of [0.1, 0.5, 1]) {
    for (const blur of [0, 3, 12]) {
      const g = gravityVeilFor({ opacity, blur });
      assert.ok(g.opacity > 0 && g.opacity <= 1, `opacity ${g.opacity}`);
      assert.ok(g.blur >= 0 && g.blur <= BLUR_MAX_PX, `blur ${g.blur}`);
    }
  }
});

test("the gravity rule reads the veil instead of hard-coding opacity/blur", () => {
  const css = readFileSync(
    new URL("../src/styles_views/view-modes-layered.css", import.meta.url),
    "utf8",
  );
  const rule = css.match(/\.echo-document\.semantic-gravity-pull\s*\{[^}]*?\}/s)?.[0] ?? "";
  assert.match(rule, /--base-opacity:\s*var\(--echo-gravity-opacity,\s*0\.4\)\s*!important/);
  assert.match(rule, /--base-blur:\s*var\(--echo-gravity-blur,\s*2px\)\s*!important/);
});

test("echoVeilFor tolerates odd indexes", () => {
  const first = echoVeilFor(0);
  assert.deepEqual(echoVeilFor(-3), first);
  assert.deepEqual(echoVeilFor(NaN), first);
  assert.deepEqual(echoVeilFor(0.9), first);
});

test("normalizeEchoVeil clamps, coerces slider strings, and falls back per field", () => {
  assert.deepEqual(normalizeEchoVeil({ opacity: 5, blur: -4 }), {
    opacity: ECHO_VEIL_LIMITS.opacity.max,
    blur: ECHO_VEIL_LIMITS.blur.min,
  });
  assert.deepEqual(normalizeEchoVeil({ opacity: 0, blur: 99 }), {
    opacity: ECHO_VEIL_LIMITS.opacity.min,
    blur: ECHO_VEIL_LIMITS.blur.max,
  });
  assert.deepEqual(normalizeEchoVeil({ opacity: "0.5", blur: "6" }), { opacity: 0.5, blur: 6 });
  assert.deepEqual(normalizeEchoVeil({ opacity: "abc", blur: NaN }), ECHO_VEIL_DEFAULTS);
  assert.deepEqual(normalizeEchoVeil({ opacity: 0.4 }), { opacity: 0.4, blur: ECHO_VEIL_DEFAULTS.blur });
  for (const junk of [null, undefined, 7, "x", [], true]) {
    assert.deepEqual(normalizeEchoVeil(junk), ECHO_VEIL_DEFAULTS);
  }
  assert.deepEqual(normalizeEchoVeil({ opacity: "", blur: "  " }), ECHO_VEIL_DEFAULTS);
});

test("mergeEchoVeil only applies provided numeric fields (undefined/NaN never reset)", () => {
  const current = { opacity: 0.4, blur: 8 };
  assert.deepEqual(mergeEchoVeil(current, { opacity: 0.9 }), { opacity: 0.9, blur: 8 });
  assert.deepEqual(mergeEchoVeil(current, { blur: 1 }), { opacity: 0.4, blur: 1 });
  assert.deepEqual(mergeEchoVeil(current, { opacity: undefined, blur: undefined }), current);
  assert.deepEqual(mergeEchoVeil(current, { opacity: NaN }), current);
  assert.deepEqual(mergeEchoVeil(current, null), current);
  assert.deepEqual(mergeEchoVeil(current, { opacity: 50 }), { opacity: 1, blur: 8 });
  // A corrupt "current" is repaired rather than propagated.
  assert.deepEqual(mergeEchoVeil({ opacity: "zzz" }, { blur: 2 }), { opacity: 0.7, blur: 2 });
});

test("readEchoVeil/writeEchoVeil round-trip and never throw", () => {
  const storage = memoryStorage();
  assert.deepEqual(readEchoVeil(storage), ECHO_VEIL_DEFAULTS, "empty storage → defaults");

  writeEchoVeil(storage, { opacity: 0.25, blur: 9 });
  assert.deepEqual(JSON.parse(storage.data.get(ECHO_VEIL_STORAGE_KEY)), { opacity: 0.25, blur: 9 });
  assert.deepEqual(readEchoVeil(storage), { opacity: 0.25, blur: 9 });

  // What is written is always normalized.
  writeEchoVeil(storage, { opacity: 9, blur: -1 });
  assert.deepEqual(readEchoVeil(storage), { opacity: 1, blur: 0 });

  // Corrupt, hostile or wrong-shape stored values fall back to defaults.
  for (const raw of ["{not json", "null", "[]", "42", '"str"', '{"opacity":"x","blur":null}']) {
    assert.deepEqual(
      readEchoVeil(memoryStorage({ [ECHO_VEIL_STORAGE_KEY]: raw })),
      ECHO_VEIL_DEFAULTS,
      `raw ${raw}`,
    );
  }

  // Missing or throwing storage (private mode, quota, blocked) is not an error.
  assert.deepEqual(readEchoVeil(null), ECHO_VEIL_DEFAULTS);
  assert.deepEqual(readEchoVeil(undefined), ECHO_VEIL_DEFAULTS);
  const throwing = {
    getItem() {
      throw new Error("SecurityError");
    },
    setItem() {
      throw new Error("QuotaExceededError");
    },
  };
  assert.deepEqual(readEchoVeil(throwing), ECHO_VEIL_DEFAULTS);
  assert.doesNotThrow(() => writeEchoVeil(throwing, { opacity: 0.5, blur: 2 }));
  assert.doesNotThrow(() => writeEchoVeil(null, { opacity: 0.5, blur: 2 }));
});

test("the dock sliders' bounds match the veil limits", () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const attr = (id, name) =>
    html.match(new RegExp(`<input[^>]*id="${id}"[^>]*?${name}="([^"]*)"`, "s"))?.[1];
  assert.equal(Number(attr("echo-opacity", "min")), ECHO_VEIL_LIMITS.opacity.min);
  assert.equal(Number(attr("echo-opacity", "max")), ECHO_VEIL_LIMITS.opacity.max);
  assert.equal(Number(attr("echo-opacity", "value")), ECHO_VEIL_DEFAULTS.opacity);
  assert.equal(Number(attr("echo-blur", "min")), ECHO_VEIL_LIMITS.blur.min);
  assert.equal(Number(attr("echo-blur", "max")), ECHO_VEIL_LIMITS.blur.max);
  assert.equal(Number(attr("echo-blur", "value")), ECHO_VEIL_DEFAULTS.blur);
});
