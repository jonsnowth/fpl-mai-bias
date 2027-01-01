// P2.8 Full 8-Viewport Light/Dark Playwright QA Matrix
// Tests: 320x568, 375x812, 390x844, 430x932, 768x1024, 1366x768, 1440x900, 1920x1080
// Checks: 0 unhandled JS errors, horizontal overflow <= 4px, cached tab switch <= 300ms, CLS <= 0.1
import assert from "node:assert/strict";
import { launch, localSite, isolatedPage } from "./ui_fixture.mjs";

const VIEWPORTS = [
  [320, 568],
  [375, 812],
  [390, 844],
  [430, 932],
  [768, 1024],
  [1366, 768],
  [1440, 900],
  [1920, 1080],
];
const TABS = ["pitch", "live", "transfers", "postreview", "model", "league", "scout"];

const browser = await launch();
const site = await localSite(process.env.UI_ROOT);
const summary = [];

try {
  for (const [width, height] of VIEWPORTS) {
    for (const theme of ["light", "dark"]) {
      const label = `${width}x${height}-${theme}`;
      const context = await browser.newContext({
        viewport: { width, height },
        serviceWorkers: "block",
      });
      const { page } = await isolatedPage(context);
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));

      await page.addInitScript((t) => {
        try { localStorage.setItem("fpl_theme", t); } catch {}
        window.__cls = 0;
        window.__clsSources = [];
        try {
          new PerformanceObserver((list) => {
            for (const entry of list.getEntries()) {
              if (!entry.hadRecentInput) {
                window.__cls += entry.value;
                window.__clsSources.push({ value: entry.value, sources: (entry.sources || []).map((source) => ({ node: source.node?.id || source.node?.className || source.node?.tagName, previous: source.previousRect, current: source.currentRect })) });
              }
            }
          }).observe({ type: "layout-shift", buffered: true });
        } catch {}
      }, theme);

      await page.goto(`${site.origin}/?team=100#pitch`, { waitUntil: "domcontentloaded" });
      await page.waitForSelector("#tab-pitch.active");
      await page.waitForSelector("#pitchRowGK .player-node");
      await page.waitForTimeout(200);
      const loadCls = await page.evaluate(() => Number((window.__cls || 0).toFixed(4)));
      if (loadCls > 0.1) console.error(`${label} layout shifts`, JSON.stringify(await page.evaluate(() => window.__clsSources)));

      let maxOverflow = 0;
      let maxSwitchMs = 0;

      for (const tab of TABS) {
        const t0 = Date.now();
        await page.evaluate((t) => switchToTab(t), tab);
        await page.waitForSelector(`#tab-${tab}.active`);
        const dt = Date.now() - t0;
        if (dt > maxSwitchMs) maxSwitchMs = dt;
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        if (overflow > maxOverflow) maxOverflow = overflow;
        assert.ok(overflow <= 4, `${label} ${tab}: horizontal overflow ${overflow}px > 4px`);
      }

      // Settle pending async render/layout from the previous tab before measuring INP proxy
      await page.waitForTimeout(150);
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      // Measure cached switch back to pitch + INP proxy (click/switch-to-paint latency)
      const inpMs = await page.evaluate(() => new Promise((resolve) => {
        const t0 = performance.now();
        const btn = Array.from(document.querySelectorAll('.tab-btn[data-tab="pitch"]')).find((el) => el.offsetParent !== null);
        if (btn) btn.click();
        else switchToTab("pitch");
        requestAnimationFrame(() => resolve(Math.round(performance.now() - t0)));
      }));
      await page.waitForSelector("#tab-pitch.active");
      assert.ok(inpMs <= 200, `${label} cached switch INP proxy took ${inpMs}ms > 200ms`);
      assert.ok(loadCls <= 0.1, `${label}: loadCLS ${loadCls} > 0.1`);

      assert.deepEqual(errors, [], `${label} pageerrors: ${errors.join("; ")}`);

      summary.push({ label, maxOverflow, inpMs, loadCls });
      console.log(`OK ${label} | overflow=${maxOverflow}px | inp=${inpMs}ms | loadCLS=${loadCls}`);
      await context.close();
    }
  }
  console.log(`\n8-Viewport QA Matrix PASSED (${summary.length} combinations, 0 errors)`);
} finally {
  await browser.close();
  site.close();
}

assert.equal(VIEWPORTS.length, 8, "Viewport QA must keep all eight device sizes");
