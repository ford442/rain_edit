// Capture the "State of the App" evidence for a URL (headless Chromium).
//   node scripts/capture-state.mjs <url> [--out DIR] [--expect-sha SHA] [--settle MS]
// Records the live version.json SHA, console + network errors,
// crossOriginIsolated and WebGL status, and screenshots at 1440x900,
// 1024x594 and 390x844. Writes DIR/state.json and DIR/*.png and prints a
// summary. Exits 1 on any console/network error, a missing/mismatched SHA, or
// when the rain canvases are not drawing, so it can gate a deploy.
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { chromium } from "playwright";

export const VIEWPORTS = [
  { name: "desktop", width: 1440, height: 900 },
  { name: "short", width: 1024, height: 594 },
  { name: "mobile", width: 390, height: 844 },
];

export async function captureState(url, { out, expectSha, settleMs = 4000 } = {}) {
  const base = url.endsWith("/") ? url : `${url}/`; // version.json lives beside index.html
  const browser = await chromium.launch({
    // Optional override when the installed Chromium build differs from the one
    // the pinned Playwright expects (e.g. CHROMIUM_PATH=/opt/pw-browsers/chromium).
    executablePath: process.env.CHROMIUM_PATH || undefined,
    args: ["--disable-dev-shm-usage", "--use-gl=swiftshader", "--enable-unsafe-swiftshader"],
  });
  const report = { url, capturedAt: new Date().toISOString(), viewports: [] };
  try {
    for (const vp of VIEWPORTS) {
      const context = await browser.newContext({
        viewport: { width: vp.width, height: vp.height },
        deviceScaleFactor: vp.name === "mobile" ? 2 : 1,
      });
      const page = await context.newPage();
      const consoleErrors = [];
      const networkErrors = [];
      page.on("console", (m) => {
        if (m.type() === "error") consoleErrors.push(m.text());
      });
      page.on("pageerror", (e) => consoleErrors.push(`uncaught: ${e.message}`));
      page.on("requestfailed", (r) =>
        networkErrors.push(`${r.method()} ${r.url()} — ${r.failure()?.errorText}`),
      );
      page.on("response", (r) => {
        if (r.status() >= 400) networkErrors.push(`${r.status()} ${r.url()}`);
      });

      const response = await page.goto(url, { waitUntil: "load" });
      await page.waitForTimeout(settleMs);

      const probe = await page.evaluate(async (versionUrl) => {
        let version = null;
        try {
          const res = await fetch(versionUrl, { cache: "no-store" });
          version = res.ok ? await res.json() : { error: `HTTP ${res.status}` };
        } catch (e) {
          version = { error: String(e) };
        }
        const gl = document.createElement("canvas").getContext("webgl2");
        const dbg = gl?.getExtension("WEBGL_debug_renderer_info");
        const rain = ["rain-back", "rain-front"].map((id) => {
          const c = document.getElementById(id);
          return c ? { id, width: c.width, height: c.height } : { id, missing: true };
        });
        return {
          version,
          metaSha: document.querySelector('meta[name="build-sha"]')?.content ?? null,
          crossOriginIsolated: window.crossOriginIsolated,
          webgl2: Boolean(gl),
          renderer: gl && dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : null,
          monacoMounted: Boolean(document.querySelector(".monaco-editor")),
          rain,
        };
      }, new URL("version.json", base).href);

      const shot = out ? resolve(out, `${vp.name}-${vp.width}x${vp.height}.png`) : null;
      if (shot) {
        mkdirSync(out, { recursive: true });
        await page.screenshot({ path: shot });
      }
      report.viewports.push({
        ...vp,
        status: response?.status(),
        finalUrl: page.url(),
        consoleErrors,
        networkErrors,
        screenshot: shot,
        ...probe,
      });
      await context.close();
    }
  } finally {
    await browser.close();
  }

  const first = report.viewports[0];
  report.sha = first.version?.sha ?? null;
  report.problems = [];
  if (!report.sha) report.problems.push(`no version.json sha (${JSON.stringify(first.version)})`);
  if (expectSha && report.sha !== expectSha) {
    report.problems.push(`live SHA ${report.sha} != expected ${expectSha}`);
  }
  for (const v of report.viewports) {
    if (v.metaSha !== report.sha) report.problems.push(`${v.name}: meta build-sha ${v.metaSha} != ${report.sha}`);
    if (!v.monacoMounted) report.problems.push(`${v.name}: Monaco did not mount`);
    if (!v.webgl2) report.problems.push(`${v.name}: WebGL2 unavailable`);
    for (const c of v.rain) {
      if (c.missing || !c.width || !c.height) report.problems.push(`${v.name}: ${c.id} canvas not sized`);
    }
    for (const e of v.consoleErrors) report.problems.push(`${v.name}: console error: ${e}`);
    for (const e of v.networkErrors) report.problems.push(`${v.name}: network error: ${e}`);
  }
  if (out) writeFileSync(resolve(out, "state.json"), `${JSON.stringify(report, null, 2)}\n`);
  return report;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      out: { type: "string" },
      "expect-sha": { type: "string" },
      settle: { type: "string" },
    },
  });
  if (!positionals[0]) {
    console.error("usage: node scripts/capture-state.mjs <url> [--out DIR] [--expect-sha SHA] [--settle MS]");
    process.exit(2);
  }
  const report = await captureState(positionals[0], {
    out: values.out,
    expectSha: values["expect-sha"],
    settleMs: values.settle ? Number(values.settle) : undefined,
  });
  console.log(`url:  ${report.url}\nsha:  ${report.sha}`);
  for (const v of report.viewports) {
    console.log(
      `${v.name} ${v.width}x${v.height}: HTTP ${v.status}, console errors ${v.consoleErrors.length}, ` +
        `network errors ${v.networkErrors.length}, webgl2 ${v.webgl2}, isolated ${v.crossOriginIsolated}`,
    );
  }
  if (report.problems.length) {
    console.error(`\n${report.problems.length} problem(s):\n- ${report.problems.join("\n- ")}`);
    process.exit(1);
  }
  console.log("\nOK: no console or network errors.");
}
