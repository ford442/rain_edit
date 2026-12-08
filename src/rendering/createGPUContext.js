// @ts-check
/**
 * The WebGPU half of the context policy (createGLContext.js is the WebGL
 * half). Today only the shader preview (src/editor/ShaderPreview.js) uses
 * WebGPU: one shared adapter/device, requested lazily on first need, and a
 * canvas context configured with the preferred format.
 *
 * WebGPU types are not in TypeScript's DOM lib, so the surface used here is
 * declared loosely (`any`) instead of adding @webgpu/types.
 */

/**
 * @typedef {object} GPUHandle
 * @property {any} gpu `navigator.gpu`
 * @property {any} adapter
 * @property {any} device
 * @property {string} format Preferred canvas texture format.
 */

/** @type {Promise<GPUHandle | null> | null} */
let shared = null;

/**
 * `navigator.gpu`, or null when WebGPU is unavailable.
 * @param {any} [nav]
 */
export function getNavigatorGPU(nav = globalThis.navigator) {
  return nav && "gpu" in nav && nav.gpu ? nav.gpu : null;
}

/**
 * Request (once) and return the shared adapter + device; null when WebGPU is
 * missing or no adapter is offered. A lost device clears the cache so the
 * next call requests a fresh one.
 * @param {{ nav?: any, label?: string }} [options]
 * @returns {Promise<GPUHandle | null>}
 */
export function requestSharedGPU({ nav = globalThis.navigator, label = "rain-edit" } = {}) {
  if (shared) return shared;
  const gpu = getNavigatorGPU(nav);
  if (!gpu) return Promise.resolve(null);
  shared = (async () => {
    try {
      const adapter = await gpu.requestAdapter();
      if (!adapter) return null;
      const device = await adapter.requestDevice({ label });
      device.lost?.then?.(() => {
        shared = null;
      });
      return { gpu, adapter, device, format: gpu.getPreferredCanvasFormat?.() ?? "bgra8unorm" };
    } catch (error) {
      console.warn(`[${label}] WebGPU device request failed.`, error);
      return null;
    }
  })();
  const pending = shared;
  pending.then((handle) => {
    if (!handle && shared === pending) shared = null;
  });
  return pending;
}

/**
 * Create and configure a WebGPU canvas context for `handle.device`.
 * @param {HTMLCanvasElement} canvas
 * @param {GPUHandle} handle
 * @param {{ alphaMode?: "opaque" | "premultiplied" }} [options]
 * @returns {any | null} GPUCanvasContext
 */
export function createGPUCanvasContext(canvas, handle, { alphaMode = "premultiplied" } = {}) {
  /** @type {any} */
  let context = null;
  try {
    context = canvas.getContext(/** @type {any} */ ("webgpu"));
  } catch (error) {
    console.warn("[WebGPU] canvas context creation failed.", error);
  }
  if (!context) return null;
  context.configure({ device: handle.device, format: handle.format, alphaMode });
  return context;
}
