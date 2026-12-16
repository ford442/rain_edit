import { expect, test } from "playwright/test";

/**
 * Inactive documents ("echoes"): the Background Docs sliders, and keeping them
 * reachable as a reference layer. Runs at the short 1024×594 window the
 * feature was reported against.
 *
 * Fixture: main.js is active; alpha.js shares its language (so it takes the
 * "semantic gravity" path, which forces its own opacity/blur in CSS) and
 * beta.css doesn't (the plain recency falloff). Both must follow the sliders.
 */
test.use({ viewport: { width: 1024, height: 594 } });

async function openDocs(page) {
  await page.goto("/");
  await expect(page.locator("#editor .monaco-editor")).toBeVisible();
  await page.waitForFunction(() => window.tabManager?.files.length > 0);
  await page.evaluate(() => {
    const tm = window.tabManager;
    tm.addFile("alpha.js", "// ALPHA reference\nfunction alpha() {}\n", "javascript");
    tm.addFile("beta.css", "/* BETA */\n.beta { color: red; }\n", "css");
    tm.setActive(tm.files[0].id);
  });
  await expect(page.locator(".echo-document")).toHaveCount(2);
}

/** The dock's controls only take pointer input while the dock is hovered. */
async function overDock(page) {
  const box = await page.locator("#dock").boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
}

const echoByName = (page, name) =>
  page.locator(".echo-document").filter({ has: page.locator(".echo-file-name", { hasText: name }) });

const inlineVar = (echo, name) => echo.evaluate((el, n) => el.style.getPropertyValue(n), name);

/**
 * The resting opacity after the cascade (so a stylesheet `!important` such as
 * the gravity rule counts). Rendered `opacity` is this plus up to 0.5 of
 * pointer-proximity "wake", so it can't be asserted exactly.
 */
const baseOpacity = (echo) =>
  echo.evaluate((el) => getComputedStyle(el).getPropertyValue("--base-opacity").trim());
const renderedOpacity = (echo) => echo.evaluate((el) => parseFloat(getComputedStyle(el).opacity));

test("the editor fills the window and echoes stay put as the pointer moves", async ({ page }) => {
  await openDocs(page);

  // Regression: a stray `#editor { position: relative }` collapsed it to ~7px,
  // and the pointer parallax (normalised against that rect) then flung every
  // echo thousands of px off-screen on the first mouse move. Layout size, not
  // getBoundingClientRect, which a warp-in animation transiently scales.
  const size = await page.evaluate(() => {
    const el = document.getElementById("editor");
    return { w: el.offsetWidth, h: el.offsetHeight };
  });
  expect(size.h).toBeGreaterThanOrEqual(594 - 2);
  expect(size.w).toBeGreaterThanOrEqual(1024 - 2);

  for (const [x, y] of [[2, 590], [512, 300], [1020, 10], [300, 450]]) {
    await page.mouse.move(x, y);
    await page.waitForTimeout(80);
  }
  const offsets = await page.evaluate(() =>
    [...document.querySelectorAll(".echo-document")].map((e) => ({
      tx: parseFloat(e.style.getPropertyValue("--tx")),
      ty: parseFloat(e.style.getPropertyValue("--ty")),
    })),
  );
  expect(offsets.length).toBe(2);
  for (const { tx, ty } of offsets) {
    expect(Math.abs(tx)).toBeLessThan(400);
    expect(Math.abs(ty)).toBeLessThan(400);
  }
});

test("Background Docs sliders restyle inactive docs live and persist", async ({ page }) => {
  await openDocs(page);
  const alpha = echoByName(page, "alpha.js"); // same language → gravity path
  const beta = echoByName(page, "beta.css"); // plain falloff, index 1

  // Defaults are the original look: gravity echoes 0.4, then 0.7→0.5 falloff.
  expect(await baseOpacity(alpha)).toBe("0.4");
  expect(await baseOpacity(beta)).toBe("0.5");
  expect(await inlineVar(beta, "--base-blur")).toBe("6px");

  await page.evaluate(() => {
    window.__firstEcho = document.querySelector(".echo-document");
  });
  await overDock(page);
  await page.locator("#echo-opacity").fill("1");
  await page.locator("#echo-blur").fill("0");

  // Both paths respond, computed (not just the inline variables).
  expect(await baseOpacity(beta)).toBe("0.8");
  expect(await baseOpacity(alpha)).toBe("0.571");
  expect(await inlineVar(beta, "--base-blur")).toBe("0px");
  // ...and the rendered opacity actually gets there (base + at most 0.5 wake).
  await expect.poll(() => renderedOpacity(beta)).toBeGreaterThanOrEqual(0.79);
  await expect.poll(() => renderedOpacity(beta)).toBeLessThanOrEqual(1);
  // Applied in place: dragging a slider does not rebuild or rebind the cards.
  expect(await page.evaluate(() => window.__firstEcho === document.querySelector(".echo-document"))).toBe(true);

  await page.locator("#echo-opacity").fill("0.1");
  await page.locator("#echo-blur").fill("12");
  expect(await baseOpacity(beta)).toBe("0.1");
  expect(await baseOpacity(alpha)).toBe("0.057");
  await expect.poll(() => renderedOpacity(beta)).toBeLessThanOrEqual(0.61);
  // Far echoes' blur is capped rather than growing without bound.
  expect(await inlineVar(beta, "--base-blur")).toBe("24px");

  // Survives a reload, and documents bound afterwards pick the veil up too.
  await page.reload();
  await page.waitForFunction(() => window.tabManager?.files.length > 0);
  expect(await page.evaluate(() => window.tabManager.getEchoVeil())).toEqual({ opacity: 0.1, blur: 12 });
  await expect(page.locator("#echo-opacity")).toHaveValue("0.1");
  await expect(page.locator("#echo-blur")).toHaveValue("12");
  await page.evaluate(() => {
    const tm = window.tabManager;
    tm.addFile("late.css", "", "css");
    tm.setActive(tm.files[0].id); // re-renders the echoes, including the new one
  });
  const late = echoByName(page, "late.css");
  await expect(late).toBeAttached();
  expect(await baseOpacity(late)).toBe("0.1");
});

test("corrupt saved veil falls back to the defaults", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("rain-edit:echoVeil", "{not json"));
  await page.goto("/");
  await page.waitForFunction(() => window.tabManager);
  expect(await page.evaluate(() => window.tabManager.getEchoVeil())).toEqual({ opacity: 0.7, blur: 3 });
  await expect(page.locator("#echo-opacity")).toHaveValue("0.7");
});

test("hovering or clicking an inactive doc's tab brings it forward, whatever the veil", async ({ page }) => {
  await openDocs(page);
  // Most ghosted setting: resting echoes are barely there and heavily blurred.
  await overDock(page);
  await page.locator("#echo-opacity").fill("0.1");
  await page.locator("#echo-blur").fill("12");

  for (const name of ["beta.css", "alpha.js"]) {
    const echo = echoByName(page, name);
    expect(await baseOpacity(echo)).toMatch(/^0\.(1|057)$/);

    const tab = page.locator(".tab-item", { hasText: name });
    await tab.scrollIntoViewIfNeeded();
    const tabBox = await tab.boundingBox();
    await page.mouse.move(tabBox.x + tabBox.width / 2, tabBox.y + tabBox.height / 2);
    // Hover pulls the echo to full opacity and sharp, and fades the active editor.
    await expect(echo).toHaveClass(/\bpeek\b/);
    await expect(echo).toHaveCSS("opacity", "1");
    await expect(echo).toHaveCSS("filter", "blur(0px)");
    await expect(page.locator("#editor")).toHaveClass(/editor-peek-fade/);

    // Moving away puts it back to its veiled resting state.
    await page.mouse.move(512, 300);
    await expect(echo).not.toHaveClass(/\bpeek\b/);
    await expect.poll(() => renderedOpacity(echo)).toBeLessThanOrEqual(0.61);
  }

  // Clicking makes it the active document.
  const tab = page.locator(".tab-item", { hasText: "beta.css" });
  await tab.scrollIntoViewIfNeeded();
  await tab.click();
  expect(await page.evaluate(() => tabManager.files.find((f) => f.id === tabManager.activeId).name)).toBe("beta.css");
});
