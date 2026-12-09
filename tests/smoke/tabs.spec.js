import { expect, test } from "playwright/test";

/** Multi-document tabs: new (+), switch, rename and close. */
test("new, switch, rename and close documents", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("#editor .monaco-editor")).toBeVisible();
  await page.waitForFunction(() => window.tabManager?.files.length > 0);

  const names = () => page.locator(".tab-item .tab-name").allTextContents();
  const original = (await names())[0];

  // + creates an empty, active, front-depth document.
  await page.locator("#btn-new-tab").click();
  await expect(page.locator(".tab-item")).toHaveCount(2);
  await expect(page.locator(".tab-item.active .tab-name")).toHaveText("untitled.js");
  expect(
    await page.evaluate(() => {
      const tm = window.tabManager;
      const f = tm.files.find((x) => x.id === tm.activeId);
      return { depth: f.depth, text: f.model.getValue() };
    }),
  ).toEqual({ depth: 2, text: "" });

  // Switching back activates the original document.
  await page.locator(".tab-item", { hasText: original }).click();
  await expect(page.locator(".tab-item.active .tab-name")).toHaveText(original);

  // Double-click renames inline; the extension drives the language.
  await page.locator(".tab-item", { hasText: "untitled.js" }).dblclick();
  const input = page.locator(".tab-rename-input");
  await expect(input).toBeFocused();
  await input.fill("shader.wgsl");
  await input.press("Enter");
  await expect(page.locator(".tab-rename-input")).toHaveCount(0);
  expect(await names()).toContain("shader.wgsl");
  expect(
    await page.evaluate(() =>
      window.tabManager.files.find((f) => f.name === "shader.wgsl").model.getLanguageId(),
    ),
  ).toBe("wgsl");

  // Escape cancels a rename.
  await page.keyboard.press("Control+Alt+R");
  await page.locator(".tab-rename-input").fill("nope.txt");
  await page.locator(".tab-rename-input").press("Escape");
  expect(await names()).not.toContain("nope.txt");

  // × closes (clean tab: no prompt) and the other tab becomes active.
  await page.locator(".tab-item", { hasText: "shader.wgsl" }).locator(".tab-close-btn").click();
  await expect(page.locator(".tab-item")).toHaveCount(1);
  await expect(page.locator(".tab-item.active .tab-name")).toHaveText(original);

  // Ctrl+Alt+N creates another.
  await page.keyboard.press("Control+Alt+N");
  await expect(page.locator(".tab-item")).toHaveCount(2);
});
