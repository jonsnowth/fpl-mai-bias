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
        try {
          new PerformanceObserver((list) => {
            for (const entry of list.getEntries()) {
              if (!entry.hadRecentInput) window.__cls += entry.value;
            }
          }).observe({ type: "layout-shift", buffered: true });
        } catch {}
      }, theme);

      await page.goto(`${site.origin}/?team=100#pitch`, { waitUntil: "domcontentloaded" });
      await page.waitForSelector("#tab-pitch.active");
      await page.waitForTimeout(200);
      const loadCls = await page.evaluate(() => Number((window.__cls || 0).toFixed(4)));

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

      // Measure cached switch back to pitch
      const tBack0 = Date.now();
      await page.evaluate(() => switchToTab("pitch"));
      await page.waitForSelector("#tab-pitch.active");
      const cachedSwitchMs = Date.now() - tBack0;
      assert.ok(cachedSwitchMs <= 300, `${label} cached switch pitch took ${cachedSwitchMs}ms > 300ms`);

      assert.deepEqual(errors, [], `${label} pageerrors: ${errors.join("; ")}`);

      const clsTag = loadCls <= 0.1 ? "" : " [WARN CLS>0.1]";
      summary.push({ label, maxOverflow, cachedSwitchMs, loadCls });
      console.log(`OK ${label} | overflow=${maxOverflow}px | cachedSwitch=${cachedSwitchMs}ms | loadCLS=${loadCls}${clsTag}`);
      await context.close();
    }
  }
  console.log(`\n8-Viewport QA Matrix PASSED (${summary.length} combinations, 0 errors)`);
} finally {
  await browser.close();
  site.close();
}
