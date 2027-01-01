import {launch, localSite} from "./ui_fixture.mjs";

const browser = await launch();
const site = await localSite();
const bad = [];
try {
  for (const [width, height] of [[390, 844], [820, 1180]]) {
    const ctx = await browser.newContext({viewport: {width, height}, serviceWorkers: "block"});
    const p = await ctx.newPage();
    p.setDefaultTimeout(30000);
    await p.addInitScript(() => localStorage.setItem("fpl_theme", "light"));
    await p.goto(`${site.origin}/?team=199219#pitch`, {waitUntil: "domcontentloaded", timeout: 60000});
    await p.waitForSelector("#pitchRowGK .player-node", {timeout: 45000});
    const pitch = await p.evaluate(() => {
      const field = document.querySelector("#pitchGraphic")?.getBoundingClientRect().top ?? 9999;
      const kpi = document.querySelector(".pitch-column .fplr-kpi-bar")?.getBoundingClientRect().top ?? 0;
      return {field, kpi, overflow: document.documentElement.scrollWidth - innerWidth, title: document.querySelector("#topbarPageTitle")?.textContent};
    });
    if (!(pitch.field < pitch.kpi)) bad.push({width, page: "pitch-order", pitch});
    if (pitch.overflow > 4) bad.push({width, page: "pitch-overflow", pitch});
    await p.screenshot({path: `test-results/hierarchy-${width}-pitch.png`});

    if (width <= 760) await p.locator(".bn-btn[data-tab=live]").click();
    else await p.locator(".sidebar-item[data-tab=live]").click();
    await p.waitForSelector(".live-hero-score strong, #welcomeCard:not(.hidden)", {timeout: 45000});
    const live = await p.evaluate(() => {
      const score = document.querySelector("#livePointsCard")?.getBoundingClientRect().top ?? 9999;
      const stats = document.querySelector("#liveManagerStats")?.getBoundingClientRect().top ?? 0;
      return {score, stats, overflow: document.documentElement.scrollWidth - innerWidth};
    });
    if (live.stats && !(live.score < live.stats)) bad.push({width, page: "live-order", live});
    await p.screenshot({path: `test-results/hierarchy-${width}-live.png`});

    if (width <= 760) {
      await p.locator(".bn-btn[data-group=explore]").click();
      await p.locator(".gc-chip[data-tab=scout]").click();
    } else await p.locator(".sidebar-item[data-tab=scout]").click();
    await p.waitForSelector("#scoutQuery");
    await p.screenshot({path: `test-results/hierarchy-${width}-scout.png`});

    if (width <= 760) {
      await p.locator(".gc-chip[data-tab=compare]").click();
    } else await p.locator(".sidebar-item[data-tab=compare]").click();
    await p.fill("#cmpSearch1", "Player 9");
    await p.locator("#cmpAc1 .cmp-ac-item").first().waitFor({timeout: 15000});
    await p.locator("#cmpAc1 .cmp-ac-item").first().click();
    await p.fill("#cmpSearch2", "Player 10");
    await p.locator("#cmpAc2 .cmp-ac-item").first().waitFor({timeout: 15000});
    await p.locator("#cmpAc2 .cmp-ac-item").first().click();
    await p.waitForSelector("#compareResult .h2h-row", {timeout: 20000});
    await p.screenshot({path: `test-results/hierarchy-${width}-compare.png`});

    if (width <= 760) await p.locator(".gc-chip[data-tab=fixtures]").click();
    else await p.locator(".sidebar-item[data-tab=fixtures]").click();
    try { await p.waitForSelector("#fdrTable tbody tr", {timeout: 8000}); } catch {}
    await p.screenshot({path: `test-results/hierarchy-${width}-fixtures.png`});

    if (width <= 760) await p.locator(".gc-chip[data-tab=injuries]").click();
    else await p.locator(".sidebar-item[data-tab=injuries]").click();
    try { await p.waitForSelector("#injuriesTable tbody tr", {timeout: 8000}); } catch {}
    await p.screenshot({path: `test-results/hierarchy-${width}-injuries.png`});

    if (width <= 760) {
      await p.locator(".bn-btn[data-group=league]").click();
      await p.locator(".gc-chip[data-tab=league]").click();
    } else await p.locator(".sidebar-item[data-tab=league]").click();
    try {
      const first = await p.locator("#leagueSelect option").nth(1).getAttribute("value");
      if (first) {
        await p.selectOption("#leagueSelect", first);
        await p.locator("#loadLeagueBtn").click();
        await p.waitForSelector("#leagueTable tbody tr td", {timeout: 25000});
      }
    } catch {}
    await p.screenshot({path: `test-results/hierarchy-${width}-league.png`});
    await ctx.close();
    console.log(`${width} hierarchy checked`, pitch, live);
  }
} finally {
  await browser.close();
  site.close();
}
if (bad.length) {
  console.log(JSON.stringify(bad, null, 2));
  process.exit(1);
}
console.log("hierarchy OK");
