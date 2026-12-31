// Resilience & Edge-Case E2E QA Suite (Append-only)
// Covers: Guest (no team), Team + Reload, Slow API, API Failure/Incomplete Data, Multi-tab
import assert from "node:assert/strict";
import { launch, localSite, isolatedPage } from "./ui_fixture.mjs";

const browser = await launch();
const site = await localSite(process.env.UI_ROOT);

try {
  // 1. Guest with no team
  {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: "block" });
    const { page } = await isolatedPage(ctx);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(`${site.origin}/#pitch`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector("#tab-pitch.active");
    await page.waitForSelector("#pitchEmptyState:not(.hidden)");
    assert.deepEqual(errors, [], `guest pageerrors: ${errors.join("; ")}`);
    console.log("OK Case 1: Guest (no team)");
    await ctx.close();
  }

  // 2. Team loaded + Reload
  {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: "block" });
    const { page } = await isolatedPage(ctx);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(`${site.origin}/?team=100#pitch`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector("#tab-pitch.active");
    await page.waitForTimeout(300);
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector("#tab-pitch.active");
    await page.waitForTimeout(300);
    assert.deepEqual(errors, [], `reload pageerrors: ${errors.join("; ")}`);
    console.log("OK Case 2: Team loaded + Reload");
    await ctx.close();
  }

  // 3. Slow API (400ms delay)
  {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: "block" });
    const { page } = await isolatedPage(ctx);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.route("**/api/**", async (route) => {
      await new Promise((r) => setTimeout(r, 400));
      await route.continue();
    });
    await page.goto(`${site.origin}/?team=100#pitch`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector("#tab-pitch.active");
    await page.waitForTimeout(1000);
    assert.deepEqual(errors, [], `slow-api pageerrors: ${errors.join("; ")}`);
    console.log("OK Case 3: Slow API (400ms delay)");
    await ctx.close();
  }

  // 4. API failure / incomplete data (HTTP 500 + empty {})
  {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: "block" });
    const { page } = await isolatedPage(ctx);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.route("**/api/team/**", (route) =>
      route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "Simulated 500" }) })
    );
    await page.route("**/api/players**", (route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: "{}" })
    );
    await page.goto(`${site.origin}/?team=999999#pitch`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector("#teamLoadNotice:not(.hidden)", { timeout: 10000 });
    const hasInitialTeam = await page.evaluate(() => document.documentElement.classList.contains("has-initial-team"));
    assert.equal(hasInitialTeam, false, "has-initial-team should be removed on team load failure so #topbarSearchBox reappears");
    assert.deepEqual(errors, [], `api-failure pageerrors: ${errors.join("; ")}`);
    console.log("OK Case 4: API failure / incomplete data fallback");
    await ctx.close();
  }

  // 5. Multi-tab state consistency
  {
    const ctx = await browser.newContext({ viewport: { width: 1366, height: 768 }, serviceWorkers: "block" });
    const { page: p1 } = await isolatedPage(ctx);
    const p2 = await ctx.newPage();
    const errors = [];
    p1.on("pageerror", (e) => errors.push(`tab1: ${e.message}`));
    p2.on("pageerror", (e) => errors.push(`tab2: ${e.message}`));
    await p1.goto(`${site.origin}/#pitch`, { waitUntil: "domcontentloaded" });
    await p2.goto(`${site.origin}/#pitch`, { waitUntil: "domcontentloaded" });
    await p1.waitForSelector("#tab-pitch.active");
    await p2.waitForSelector("#tab-pitch.active");
    await p1.evaluate(() => localStorage.setItem("fpl_theme", "light"));
    await p2.reload({ waitUntil: "domcontentloaded" });
    await p2.waitForSelector("#tab-pitch.active");
    const t2Theme = await p2.evaluate(() => document.documentElement.getAttribute("data-theme"));
    assert.equal(t2Theme, "light", "tab2 should reflect updated theme from tab1 after reload");
    assert.deepEqual(errors, [], `multi-tab pageerrors: ${errors.join("; ")}`);
    console.log("OK Case 5: Multi-tab consistency");
    await ctx.close();
  }

  console.log("\nResilience E2E QA Suite PASSED (5/5 cases, 0 errors)");
} finally {
  await browser.close();
  site.close();
}
