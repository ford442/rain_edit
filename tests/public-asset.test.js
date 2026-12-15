import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { resolvePublicAsset } from "../src/runtime/publicAsset.js";

// Built chunks live in `<root>/assets/`; the deploy root is `../` from there.
const chunk = (root) => new URL("../", `${root}assets/index-abc.js`);

test("public assets resolve from the deploy root for any mount path", () => {
  for (const root of [
    "https://example.test/",
    "https://example.test/rain-edit/",
    "https://example.test/pr-123/",
  ]) {
    assert.equal(
      resolvePublicAsset("img/texture-rain-bg.png", chunk(root)),
      `${root}img/texture-rain-bg.png`,
    );
  }
});

test("a leading ./ or / on the asset path is ignored", () => {
  const root = new URL("https://example.test/rain-edit/");
  const want = "https://example.test/rain-edit/img/drop-alpha.png";
  for (const path of ["img/drop-alpha.png", "./img/drop-alpha.png", "/img/drop-alpha.png"]) {
    assert.equal(resolvePublicAsset(path, root), want);
  }
});

test("runtime code never resolves public assets against the page URL", () => {
  for (const file of ["src/rain/RainScene.js", "src/boot/createApp.js"]) {
    const source = readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
    assert.doesNotMatch(source, /["'`]\.?\/img\//, `${file} has a page-relative image path`);
    assert.doesNotMatch(source, /\/ra1n\//, `${file} still references the sibling ra1n repo`);
  }
});

test("vite config keeps chunks one directory below the deploy root", () => {
  const config = readFileSync(new URL("../vite.config.mjs", import.meta.url), "utf8");
  assert.match(config, /assetsDir:\s*"assets"/);
});
