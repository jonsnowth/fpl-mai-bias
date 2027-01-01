import {launch} from "./ui_fixture.mjs";

const sizes = [[320,568],[390,844],[430,932],[820,1180],[1180,820],[1440,900]];
const tabs = ["pitch","live","transfers","postreview","scout","compare","fixtures","injuries","standings","model","league","nbcc","creators"];
const browser = await launch();
const bad = [];
try {
  for (const [width, height] of sizes) {
    for (const theme of ["light", "dark"]) {
      const ctx = await browser.newContext({viewport: {width, height}, serviceWorkers: "block"});
      const p = await ctx.newPage();
      p.setDefaultTimeout(20000);
      await p.addInitScript((t) => localStorage.setItem("fpl_theme", t), theme);
      await p.goto("https://fplnba.web.app/?team=199219#pitch", {waitUntil: "domcontentloaded", timeout: 60000});
      await p.waitForSelector("#pitchRowGK .player-node", {timeout: 60000});
      for (const tab of tabs) {
        if (width <= 760) {
          if (["pitch","live","transfers"].includes(tab)) await p.locator(`.bn-btn[data-tab=${tab}]`).click();
          else if (tab === "postreview") {
            await p.locator(".bn-btn[data-tab=live]").click();
            await p.locator(".gc-chip[data-tab=postreview]").click();
          } else {
            const group = ["league","nbcc","creators"].includes(tab) ? "league" : "explore";
            const chip = p.locator(`.gc-chip[data-tab=${tab}]`);
            if (!await chip.isVisible()) await p.locator(`.bn-btn[data-group=${group}]`).click();
            await chip.click();
          }
        } else {
          await p.locator(`.sidebar-item[data-tab=${tab}]`).click();
        }
        await p.waitForSelector(`#tab-${tab}.active`);
        const overflow = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth);
        if (overflow > 4) bad.push({width, theme, tab, overflow});
      }
      await ctx.close();
      console.log(`${width} ${theme} checked`);
    }
  }
} finally {
  await browser.close();
}
if (bad.length) {
  console.log(JSON.stringify(bad, null, 2));
  process.exit(1);
}
console.log("production overflow OK");
