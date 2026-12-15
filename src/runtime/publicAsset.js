// @ts-check
// Resolve files from `public/` (copied verbatim to the deploy root) so they
// load from any deploy location, including a sub-path with or without a
// trailing slash (`/rain-edit` and `/rain-edit/`).
//
// A plain string such as "./img/x.png" resolves against the *page URL*; for a
// page served at `/rain-edit` (no slash) that is `/img/x.png` and 404s.
// Module-relative resolution does not have that problem: every built chunk is
// emitted into `assets/` (vite.config.mjs pins `build.assetsDir`), so the
// deploy root is one level above `import.meta.url`.

/**
 * @param {string} path  e.g. "img/texture-rain-bg.png" (a leading "./" or "/" is ignored)
 * @param {string | URL} root  absolute URL of the deploy root (ends with "/")
 */
export function resolvePublicAsset(path, root) {
  return new URL(path.replace(/^(?:\.?\/)+/, ""), root).href;
}

/** @returns {URL} */
function deployRoot() {
  // Dev server: always served from "/". Build: this chunk is `<root>/assets/*.js`.
  if (import.meta.env.DEV) return new URL("/", location.href);
  // Not written as `new URL("../", import.meta.url)`: Vite would try to treat
  // that pattern as an asset import and warn that "../" does not exist.
  const chunkUrl = new URL(import.meta.url);
  return new URL("../", chunkUrl);
}

/** @param {string} path */
export function publicAssetUrl(path) {
  return resolvePublicAsset(path, deployRoot());
}
