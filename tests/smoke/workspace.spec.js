import { expect, test } from "playwright/test";

/**
 * Autosave: what you type survives a reload, even when the async IndexedDB
 * write can't land before the page goes away, and Ctrl+S saves the draft on
 * the spot.
 */
const MARKER = "// survives the reload";
const SESSION_KEY = "rain_edit_workspace_session";
const PENDING_KEY = "rain_edit_workspace_pending";

/** Open the app on a first visit, focus the editor and type MARKER on a new line. */
async function bootAndType(page, { beforeTyping } = {}) {
  // A dirty tab raises the leave-page prompt on reload; accept it.
  page.on("dialog", (dialog) => dialog.accept());
  await page.goto("/");
  await expect(page.locator("#editor .monaco-editor")).toBeVisible();
  // First visit: wait for the (async) restore to settle on the demo file.
  await page.waitForFunction(() => window.tabManager?.files.length > 0);
  await beforeTyping?.();
  await page.locator("#editor .monaco-editor .view-lines").click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(`\n${MARKER}`);
}

const activeText = (page) =>
  page.evaluate(() => {
    const tm = window.tabManager;
    return tm.files.find((f) => f.id === tm.activeId)?.model?.getValue() ?? null;
  });

test("typed text is autosaved and restored after a reload", async ({ page }) => {
  await bootAndType(page);
  expect(await activeText(page)).toContain(MARKER);

  await page.reload();
  await page.waitForFunction(() => window.tabManager?.files.length > 0);

  await expect.poll(() => activeText(page)).toContain(MARKER);
  await expect.poll(() => activeText(page)).toContain("// rain-2 demo");
});

test("an edit whose IndexedDB write never lands is still restored", async ({ page }) => {
  // Stand-in for "the page is torn down before the async write commits":
  // once `__hangIdbOpen` is set, indexedDB.open() never answers. The flag
  // lives on this document only, so the reloaded page reads IndexedDB normally.
  await page.addInitScript(() => {
    const open = IDBFactory.prototype.open;
    IDBFactory.prototype.open = function (...args) {
      if (window.__hangIdbOpen) return {};
      return open.apply(this, args);
    };
  });
  await bootAndType(page, {
    beforeTyping: () => page.evaluate(() => (window.__hangIdbOpen = true)),
  });
  expect(await activeText(page)).toContain(MARKER);

  await page.reload();
  await page.waitForFunction(() => window.tabManager?.files.length > 0);

  // Only the synchronous unload stash could have carried this across.
  await expect.poll(() => activeText(page)).toContain(MARKER);
  // And once IndexedDB is writable again the stash is folded in and dropped.
  await expect.poll(() => page.evaluate((key) => localStorage.getItem(key), PENDING_KEY)).toBeNull();
  const stored = await page.evaluate(async (key) => {
    const { idbGet } = await import("/src/workspace/idbStore.js");
    return (await idbGet(key))?.tabs?.[0]?.content ?? null;
  }, SESSION_KEY);
  expect(stored).toContain(MARKER);
});

test("Ctrl+S saves the draft immediately and says so", async ({ page }) => {
  await bootAndType(page);

  await page.keyboard.press("Control+S");
  await expect(page.locator("#note-save-toast")).toContainText("Draft saved");

  // The toast only shows after the write resolved, so IndexedDB already has it.
  const stored = await page.evaluate(async (key) => {
    const { idbGet } = await import("/src/workspace/idbStore.js");
    return (await idbGet(key))?.tabs?.[0]?.content ?? null;
  }, SESSION_KEY);
  expect(stored).toContain(MARKER);
});

test("Ctrl+S saves the active document to OPFS and clears its dirty marker", async ({ page }) => {
  await bootAndType(page);
  await page.evaluate(async () => {
    const { localProject } = await import("/src/appContext.js");
    await localProject.openOpfsSandbox();
  });
  await expect(page.locator(".tab-item.dirty")).toHaveCount(1);

  await page.keyboard.press("Control+S");
  await expect(page.locator("#note-save-toast")).toContainText("Saved");
  await expect(page.locator(".tab-item.dirty")).toHaveCount(0);
  const saved = await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const project = await root.getDirectoryHandle("rain-edit-project");
    const handle = await project.getFileHandle("main.js");
    return (await handle.getFile()).text();
  });
  expect(saved).toContain(MARKER);

  await page.keyboard.type("\n// second edit");
  await expect(page.locator(".tab-item.dirty")).toHaveCount(1);
  await page.keyboard.press("Meta+S");
  await expect(page.locator(".tab-item.dirty")).toHaveCount(0);
  const updated = await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const project = await root.getDirectoryHandle("rain-edit-project");
    const handle = await project.getFileHandle("main.js");
    return (await handle.getFile()).text();
  });
  expect(updated).toContain("// second edit");
});

test("folder save failures leave the active tab dirty and show an error", async ({ page }) => {
  await bootAndType(page);
  await page.evaluate(async () => {
    const { localProject } = await import("/src/appContext.js");
    localProject.mode = "fsa";
    localProject.dirHandle = {
      async getFileHandle() {
        return {
          async createWritable() {
            return {
              async write() { throw new Error("Permission denied"); },
              async close() {},
            };
          },
        };
      },
    };
  });

  await page.keyboard.press("Control+S");
  await expect(page.locator("#note-save-toast")).toContainText("Permission denied");
  await expect(page.locator(".tab-item.dirty")).toHaveCount(1);
});
