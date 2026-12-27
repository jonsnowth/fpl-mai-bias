// Playwright Mobile & Desktop E2E verification script.
// Run in CI (.github/workflows/e2e-ui-check.yml) or locally if Playwright is installed:
//   BASE_URL=https://fplnba.web.app node tests/e2e_mobile_check.mjs
import { chromium } from "playwright";

const BASE_URL = process.env.BASE_URL || "http://127.0.0.1:8000";
const TABS = ["pitch", "live", "transfers", "fixtures", "nbcc", "league", "model"];
const VIEWPORTS = [
  { name: "desktop", width: 1280, height: 800 },
  { name: "mobile", width: 375, height: 812 },
];

const browser = await chromium.launch({ headless: true });
const errors = [];

try {
  for (const vp of VIEWPORTS) {
    const context = await browser.newContext({ viewport: { width: vp.width, height: vp.height } });
    const page = await context.newPage();
    page.on("pageerror", (err) => errors.push(`[${vp.name} pageerror] ${err.message}`));
    page.on("console", (msg) => {
      if (msg.type() === "error") {
        const text = msg.text();
        if (!/favicon|fonts\.googleapis|ERR_BLOCKED_BY_CLIENT/i.test(text)) {
          errors.push(`[${vp.name} console.error] ${text}`);
        }
      }
    });

    await page.goto(BASE_URL, { waitUntil: "domcontentloaded", timeout: 30000 });
    await page.waitForTimeout(800);

    for (const tab of TABS) {
      await page.evaluate((t) => {
        if (typeof window.switchToTab === "function") window.switchToTab(t, true);
      }, tab);
      await page.waitForTimeout(350);
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth
      );
      if (overflow > 4) {
        errors.push(`[${vp.name} ${tab}] horizontal overflow: ${overflow}px`);
      }
    }
    await context.close();
  }
} finally {
  await browser.close();
}

if (errors.length) {
  console.error(`E2E mobile check FAILED (${errors.length}):`);
  for (const e of errors) console.error(" - " + e);
  process.exit(1);
}
console.log(`E2E mobile check OK: ${VIEWPORTS.length} viewports x ${TABS.length} tabs`);
