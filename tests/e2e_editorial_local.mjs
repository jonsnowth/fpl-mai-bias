import assert from "node:assert/strict";
import {launch, localSite} from "./ui_fixture.mjs";

const site = await localSite();
const browser = await launch();
try {
  const ctx = await browser.newContext({viewport: {width: 390, height: 844}, serviceWorkers: "block"});
  const p = await ctx.newPage();
  p.setDefaultTimeout(15000);
  await p.goto(site.origin + "/?team=100#pitch");
  await p.waitForSelector("#pitchRowGK .player-node");
  await p.waitForFunction(() => (state?.playersIndex || []).length > 5);
  const metrics = await p.evaluate(() => {
    const team = document.querySelector("#topbarTeamName");
    const toast = document.querySelector(".quick-toast");
    return {
      teamWidth: team?.getBoundingClientRect().width || 0,
      teamText: team?.textContent?.trim() || "",
      overflow: document.documentElement.scrollWidth - innerWidth,
      toastBottom: toast ? getComputedStyle(toast).bottom : null,
    };
  });
  await p.locator(".bn-btn[data-group=explore]").click();
  await p.locator(".gc-chip[data-tab=standings]").click();
  await p.waitForSelector("#tab-standings.active");
  const standingsBg = await p.evaluate(() => getComputedStyle(document.querySelector(".standings-mode-btn.btn-primary")).backgroundColor);
  await p.locator(".gc-chip[data-tab=compare]").click();
  await p.fill("#cmpSearch1", "Player 9");
  await p.locator("#cmpAc1 .cmp-ac-item").first().click();
  await p.fill("#cmpSearch2", "Player 10");
  await p.locator("#cmpAc2 .cmp-ac-item").first().click();
  await p.waitForSelector("#compareResult .h2h-row");
  console.log(JSON.stringify({metrics, standingsBg}, null, 2));
  assert.ok(metrics.teamWidth >= 48, `team width ${metrics.teamWidth}`);
  assert.ok(metrics.overflow <= 4, `overflow ${metrics.overflow}`);
  assert.match(standingsBg, /194,\s*65,\s*12|rgb\(194, 65, 12\)/);
} finally {
  await browser.close();
  site.close();
}
