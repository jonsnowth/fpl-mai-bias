// Production smoke: wait for overview index, then complete 1v1 compare with current players.
import {launch} from "./ui_fixture.mjs";

const origin = process.env.FPL_ORIGIN || "https://fplnba.web.app";
const browser = await launch();
const ctx = await browser.newContext({viewport: {width: 390, height: 844}, serviceWorkers: "block"});
const p = await ctx.newPage();
p.setDefaultTimeout(25000);
await p.goto(`${origin}/?team=199219#pitch`, {waitUntil: "domcontentloaded", timeout: 60000});
await p.waitForSelector("#pitchRowGK .player-node", {timeout: 60000});
await p.waitForFunction(() => (state?.playersIndex || []).length > 50, null, {timeout: 60000});
const header = await p.evaluate(() => {
  const team = document.querySelector("#topbarTeamName");
  return {
    teamText: team?.textContent?.trim() || "",
    teamWidth: team?.getBoundingClientRect().width || 0,
    overflow: document.documentElement.scrollWidth - innerWidth,
    editorial: document.documentElement.classList.contains("editorial-ui"),
    indexSize: state.playersIndex.length,
  };
});
await p.locator(".bn-btn[data-group=explore]").click();
await p.locator(".gc-chip[data-tab=compare]").click();
await p.fill("#cmpSearch1", "Haaland");
await p.locator("#cmpAc1 .cmp-ac-item").first().waitFor({timeout: 10000});
await p.locator("#cmpAc1 .cmp-ac-item").first().click();
await p.fill("#cmpSearch2", "Saka");
await p.locator("#cmpAc2 .cmp-ac-item").first().waitFor({timeout: 10000});
await p.locator("#cmpAc2 .cmp-ac-item").first().click();
await p.waitForSelector("#compareResult .h2h-row", {timeout: 25000});
const names = await p.locator(".h2h-player strong").allTextContents();
await p.locator(".cmp-history summary").click();
await p.locator('[data-cmp-win="3"]').click();
await p.locator("#cmpSwapBtn").click();
await p.waitForFunction(() => document.querySelector("#cmpSearch1")?.value.includes("Saka"));
await p.locator("#settingsToggleBtn").click();
await p.waitForSelector("#settingsPopover:not(.hidden)");
await p.keyboard.press("Escape");
await p.screenshot({path: "test-results/redesign-after/390-prod-compare-ready.png"});
console.log(JSON.stringify({header, names, url: p.url()}, null, 2));
if (header.teamWidth < 48) throw new Error(`team name too narrow: ${header.teamWidth}`);
if (!names.some((n) => /Haaland|Saka/.test(n))) throw new Error("compare names missing");
await browser.close();
