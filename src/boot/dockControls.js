import { toggleExplodeView } from "../interactions/explodeView.js";
import { interactionState } from "../interactions/interactionState.js";
import { triggerZScan } from "../effects/zScan.js";
import { VIEW_MODE_TOGGLES } from "../workspace/sessionSchema.js";
import { normalizeTimeMode } from "../rain/DayCycle.js";
import { readEchoVeil, writeEchoVeil } from "../tabManager/echoVeil.js";

/** `localStorage`, or null where merely touching it throws (sandboxed frames). */
function safeLocalStorage() {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

/**
 * The "Background Docs" sliders: how translucent / rain-blurred the inactive
 * documents rest. Restores the saved veil, applies it, then applies + saves on
 * every drag. This only sets the *resting* look: hovering an echo (or its tab)
 * brings it fully forward via the `.peek` / `:hover` rule in
 * styles_views/echo-transition-effects.css, whatever the sliders say.
 *
 * @param {import("./domRefs.js").DomRefs} refs
 * @param {import("../TabManager.js").TabManager} tabManager
 * @param {Pick<Storage, "getItem" | "setItem"> | null} storage
 */
function bindEchoVeilControls(refs, tabManager, storage) {
  const { echoOpacitySlider, echoBlurSlider } = refs;
  const veil = tabManager.setEchoVeil(readEchoVeil(storage));
  if (echoOpacitySlider) echoOpacitySlider.value = String(veil.opacity);
  if (echoBlurSlider) echoBlurSlider.value = String(veil.blur);

  const apply = () => {
    const next = tabManager.setEchoVeil({
      opacity: echoOpacitySlider ? parseFloat(echoOpacitySlider.value) : undefined,
      blur: echoBlurSlider ? parseFloat(echoBlurSlider.value) : undefined,
    });
    writeEchoVeil(storage, next);
  };
  on(echoOpacitySlider, "input", apply);
  on(echoBlurSlider, "input", apply);
}

/**
 * @param {EventTarget | null} target
 * @param {string} type
 * @param {(e: any) => void} handler
 */
function on(target, type, handler) {
  if (target) target.addEventListener(type, handler);
}

/**
 * Wire the dock's controls (layer toggles, view mode, sliders, mode
 * checkboxes, effect buttons, search, reference editor) to their owners.
 *
 * @param {{
 *   refs: import("./domRefs.js").DomRefs,
 *   tabManager: import("../TabManager.js").TabManager,
 *   referenceManager: any,
 *   connectionManager: any,
 *   weatherSystem: import("../rain/WeatherSystem.js").WeatherSystem,
 *   weatherAudio: import("../audio/WeatherAudio.js").WeatherAudio,
 *   dayCycle: import("../rain/DayCycle.js").DayCycle,
 *   atmosphere: import("../rain/Atmosphere.js").Atmosphere,
 *   ctx: Partial<typeof import("../appContext.js")>,
 *   focusDepth: import("../effects/FocusDepth.js").FocusDepth,
 *   cinematicFocus: import("../effects/CinematicFocus.js").CinematicFocus,
 *   wiper: import("../effects/Wiper.js").Wiper,
 *   sonar: import("../effects/Sonar.js").Sonar,
 *   initialMarkdown: string,
 * }} deps
 */
export function bindDockControls(deps) {
  const { refs, tabManager, referenceManager, weatherSystem, weatherAudio, ctx, focusDepth } = deps;
  const body = document.body;
  /** @param {string} cls */
  const bodyClassToggle = (cls) => (/** @type {Event} */ e) =>
    body.classList.toggle(cls, /** @type {HTMLInputElement} */ (e.target).checked);

  on(refs.toggleBack, "change", (e) => ctx.bgLayer?.setVisible(e.target.checked));
  on(refs.toggleFront, "change", (e) => ctx.fgLayer?.setVisible(e.target.checked));
  on(refs.toggleFrontOnTop, "change", (e) => {
    refs.frontCanvas.style.zIndex = e.target.checked ? "10" : "0";
  });

  on(refs.btnNewTab, "click", () => tabManager.newFile());
  on(refs.btnDepthForward, "click", () => tabManager.cycleDepth(1));
  on(refs.btnDepthBack, "click", () => tabManager.cycleDepth(-1));

  // One select-value → toggle table, shared with workspace-session restore.
  // Unknown values (and the empty "default" option) deactivate every view.
  on(refs.viewModeSelect, "change", (e) => {
    const method = VIEW_MODE_TOGGLES[e.target.value];
    const tm = /** @type {any} */ (tabManager);
    if (method && typeof tm[method] === "function") tm[method]();
    else tm._deactivateAllViews();
  });

  on(refs.theaterToggle, "change", bodyClassToggle("theater-active"));
  on(refs.portalToggle, "change", (e) => {
    interactionState.isPortalModeActive = e.target.checked;
    body.classList.toggle("portal-mode-active", e.target.checked);
  });
  on(refs.cinematicToggle, "change", (e) => deps.cinematicFocus.setEnabled(e.target.checked));
  on(refs.opacitySlider, "input", () => focusDepth.updateVisuals());
  bindEchoVeilControls(refs, tabManager, safeLocalStorage());

  on(refs.intensitySlider, "input", (e) => weatherSystem.setManualIntensity(parseInt(e.target.value, 10)));
  if (refs.weatherModeSelect) {
    refs.weatherModeSelect.value = weatherSystem.getMode();
    on(refs.weatherModeSelect, "change", (e) => weatherSystem.setMode(e.target.value));
  }
  on(refs.weatherAudioToggle, "change", (e) => {
    if (e.target.checked) weatherAudio.enable();
    else weatherAudio.disable();
  });
  if (refs.timeOfDaySelect) {
    refs.timeOfDaySelect.value = deps.dayCycle.getMode();
    on(refs.timeOfDaySelect, "change", (e) => deps.dayCycle.setMode(normalizeTimeMode(e.target.value)));
  }
  // Mute world: every weather audio layer and the lightning together.
  on(refs.worldMuteToggle, "change", (e) => {
    weatherAudio.setWorldMuted(e.target.checked);
    deps.atmosphere.setMuted(e.target.checked);
  });

  on(refs.focusModeToggle, "change", bodyClassToggle("focus-readable"));
  on(refs.lanternToggle, "change", (e) => referenceManager.setLanternMode(e.target.checked));
  on(refs.wiperToggle, "change", (e) => deps.wiper.setEnabled(e.target.checked));
  on(refs.exposeToggle, "change", bodyClassToggle("expose-active"));
  on(refs.ghostToggle, "change", (e) => focusDepth.setGhostMode(e.target.checked));

  on(refs.blueprintToggle, "change", (e) => {
    if (!refs.referenceLayer) return;
    refs.referenceLayer.classList.toggle("blueprint-mode", e.target.checked);
    // Blueprint mode makes the editor slightly see-through.
    refs.editorEl.style.opacity = e.target.checked ? "0.7" : refs.opacitySlider.value;
  });

  on(refs.themeSelect, "change", (e) => {
    body.classList.remove("theme-journal", "theme-blueprint", "theme-cyberpunk");
    if (e.target.value !== "cyberpunk") body.classList.add(`theme-${e.target.value}`);
  });
  if (refs.dock && refs.dockToggle) {
    on(refs.dockToggle, "click", () => refs.dock?.classList.toggle("dock-collapsed"));
  }

  on(refs.btnSonar, "click", () => deps.sonar.trigger());
  on(refs.btnZScan, "click", () => triggerZScan());
  on(refs.btnBlackHole, "click", () => tabManager.toggleBlackHoleView());
  on(refs.btnExplode, "click", () => toggleExplodeView());

  // #global-search is owned by src/editor/GlobalSearch.js (createApp).

  if (refs.referenceInput) {
    refs.referenceInput.value = deps.initialMarkdown;
    on(refs.referenceInput, "input", (e) => referenceManager.update(e.target.value));
  }
}
