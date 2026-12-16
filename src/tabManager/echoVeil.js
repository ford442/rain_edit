// @ts-check
/**
 * Echo veil — how translucent and rain-blurred the inactive documents are.
 *
 * Inactive documents live in the echo layer, between the back and front rain
 * passes. Each echo is dimmer and blurrier than the one before it (recency
 * index 0 = most recently used). The veil is the user's dial on that falloff:
 *
 *   - `opacity`: peak opacity of the nearest echo (0.1–1). Each farther echo
 *     drops by `OPACITY_STEP`, never below `OPACITY_FLOOR`.
 *   - `blur`: blur in px of the nearest echo (0–12). Each farther echo adds
 *     another multiple of it, up to `BLUR_STEPS_MAX` times and never past
 *     `BLUR_MAX_PX`. 0 keeps every echo sharp, which is what you want for a
 *     pure reference layer.
 *
 * The defaults reproduce the previous hard-coded falloff exactly
 * (`max(0.15, 0.7 - 0.2 i)` opacity, `min(15, 3 + 3 i)` px blur).
 *
 * Pure: no DOM, no globals. `EchoLayer` owns applying it; the dock owns the
 * sliders and persistence (`readEchoVeil` / `writeEchoVeil`).
 */

/** @typedef {{ opacity: number, blur: number }} EchoVeil */

/** `localStorage` key for the persisted veil (JSON `{ opacity, blur }`). */
export const ECHO_VEIL_STORAGE_KEY = "rain-edit:echoVeil";

/** @type {Readonly<EchoVeil>} */
export const ECHO_VEIL_DEFAULTS = Object.freeze({ opacity: 0.7, blur: 3 });

export const ECHO_VEIL_LIMITS = Object.freeze({
  opacity: Object.freeze({ min: 0.1, max: 1 }),
  blur: Object.freeze({ min: 0, max: 12 }),
});

/** Opacity each farther echo loses. */
export const OPACITY_STEP = 0.2;
/** Farther echoes never fade below this (or below the peak, if that is lower). */
export const OPACITY_FLOOR = 0.15;
/** Blur stops growing once an echo is this many multiples of the base blur. */
export const BLUR_STEPS_MAX = 5;
/**
 * Hard ceiling (px) on any echo's blur. The slider tops out at 12px for the
 * nearest echo, and 12 × 5 = 60px of `filter: blur` on a large card is both
 * unreadable and costly; the old fixed falloff never exceeded 15px.
 */
export const BLUR_MAX_PX = 24;
/** Rest opacity / blur (px) of a same-language echo at the default veil. */
export const GRAVITY_OPACITY = 0.4;
export const GRAVITY_BLUR_PX = 2;

/**
 * A finite number from a number or numeric string (slider values), else null.
 * @param {unknown} value
 * @returns {number | null}
 */
function toFinite(value) {
  const n = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  return typeof n === "number" && Number.isFinite(n) ? n : null;
}

/**
 * @param {unknown} value
 * @param {{ min: number, max: number }} range
 * @param {number} fallback
 */
function clampNumber(value, range, fallback) {
  const n = toFinite(value);
  return n === null ? fallback : Math.min(range.max, Math.max(range.min, n));
}

/** Avoid float noise like 0.49999999999999994 leaking into CSS. */
const round3 = (/** @type {number} */ n) => Math.round(n * 1000) / 1000;

/**
 * Coerce anything (slider strings, stale/corrupt storage) into a valid veil.
 * Missing or non-numeric fields fall back to the defaults; numbers are clamped.
 * @param {unknown} raw
 * @returns {EchoVeil}
 */
export function normalizeEchoVeil(raw) {
  const src = /** @type {Record<string, unknown>} */ (raw && typeof raw === "object" ? raw : {});
  return {
    opacity: round3(clampNumber(src.opacity, ECHO_VEIL_LIMITS.opacity, ECHO_VEIL_DEFAULTS.opacity)),
    blur: round3(clampNumber(src.blur, ECHO_VEIL_LIMITS.blur, ECHO_VEIL_DEFAULTS.blur)),
  };
}

/**
 * Same-language echoes ("semantic gravity", see view-modes-layered.css) ignore
 * the recency falloff and rest at a fixed 0.4 opacity / 2px blur at the default
 * veil. They follow the sliders by scaling those constants in proportion to the
 * veil, so the defaults are unchanged and the sliders still reach them.
 * @param {unknown} [veil]
 * @returns {EchoVeil}
 */
export function gravityVeilFor(veil = ECHO_VEIL_DEFAULTS) {
  const { opacity, blur } = normalizeEchoVeil(veil);
  return {
    opacity: round3(opacity * (GRAVITY_OPACITY / ECHO_VEIL_DEFAULTS.opacity)),
    blur: round3(blur * (GRAVITY_BLUR_PX / ECHO_VEIL_DEFAULTS.blur)),
  };
}

/**
 * Apply a partial update to a veil. Only fields that are present and numeric
 * replace the current value (so `{ blur: undefined }` or `{ opacity: NaN }`
 * leave it alone rather than resetting it to the default); the result is
 * clamped.
 * @param {unknown} current
 * @param {unknown} patch
 * @returns {EchoVeil}
 */
export function mergeEchoVeil(current, patch) {
  const base = normalizeEchoVeil(current);
  const p = /** @type {Record<string, unknown>} */ (patch && typeof patch === "object" ? patch : {});
  return normalizeEchoVeil({
    opacity: toFinite(p.opacity) ?? base.opacity,
    blur: toFinite(p.blur) ?? base.blur,
  });
}

/**
 * Resting opacity and blur (px) for the echo at recency `index`.
 * @param {number} index  0 = most recently used inactive document
 * @param {unknown} [veil]
 * @returns {EchoVeil}
 */
export function echoVeilFor(index, veil = ECHO_VEIL_DEFAULTS) {
  const { opacity: peak, blur } = normalizeEchoVeil(veil);
  const i = Number.isFinite(index) ? Math.max(0, Math.floor(index)) : 0;
  const floor = Math.min(OPACITY_FLOOR, peak);
  return {
    opacity: round3(Math.max(floor, peak - OPACITY_STEP * i)),
    blur: round3(Math.min(BLUR_MAX_PX, blur * Math.min(BLUR_STEPS_MAX, 1 + i))),
  };
}

/** @typedef {Pick<Storage, "getItem" | "setItem"> | null | undefined} VeilStorage */

/**
 * Read the persisted veil; any failure (no storage, blocked, corrupt JSON)
 * yields the defaults.
 * @param {VeilStorage} storage
 * @returns {EchoVeil}
 */
export function readEchoVeil(storage) {
  try {
    const raw = storage?.getItem(ECHO_VEIL_STORAGE_KEY);
    return normalizeEchoVeil(raw ? JSON.parse(raw) : null);
  } catch {
    return normalizeEchoVeil(null);
  }
}

/**
 * Persist the veil. Storage being unavailable or full is not an error: the
 * veil still applies for this session.
 * @param {VeilStorage} storage
 * @param {unknown} veil
 */
export function writeEchoVeil(storage, veil) {
  try {
    storage?.setItem(ECHO_VEIL_STORAGE_KEY, JSON.stringify(normalizeEchoVeil(veil)));
  } catch {
    /* private mode / quota: keep the in-memory value */
  }
}
