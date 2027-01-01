import {launch, localSite} from "./ui_fixture.mjs";

const site = await localSite();
const browser = await launch();
const sizes = [[320,568],[390,844],[430,932],[820,1180],[1180,820],[1440,900]];
const tabs = ["pitch","compare","fixtures","standings","league"];
const results = [];
try {
  for (const [width, height] of sizes) {
    for (const theme of ["light", "dark"]) {
      const ctx = await browser.newContext({viewport: {width, height}, serviceWorkers: "block"});
      const p = await ctx.newPage();
      p.setDefaultTimeout(15000);
      await p.addInitScript((t) => localStorage.setItem("fpl_theme", t), theme);
      await p.goto(site.origin + "/?team=100#pitch");
      await p.waitForSelector("#pitchRowGK .player-node");
      for (const tab of tabs) {
        if (width <= 760) {
          if (tab === "pitch") await p.locator(".bn-btn[data-tab=pitch]").click();
          else {
            const group = tab === "league" ? "league" : "explore";
            const chip = p.locator(`.gc-chip[data-tab=${tab}]`);
            if (!await chip.isVisible()) await p.locator(`.bn-btn[data-group=${group}]`).click();
            if (await p.locator("#bnSheet:not(.hidden)").count()) {
              await p.locator(`#bnSheet [data-tab=${tab}]`).click();
            } else {
              await chip.click();
            }
          }
        } else {
          await p.locator(`.sidebar-item[data-tab=${tab}]`).click();
        }
        await p.waitForSelector(`#tab-${tab}.active`);
        const metrics = await p.evaluate(() => ({
          overflow: document.documentElement.scrollWidth - innerWidth,
          teamWidth: document.querySelector("#topbarTeamName")?.getBoundingClientRect().width || 0,
        }));
        results.push({width, height, theme, tab, ...metrics});
        if (metrics.overflow > 4) throw new Error(`overflow ${width} ${theme} ${tab}: ${metrics.overflow}`);
        if (width <= 760 && tab === "pitch" && metrics.teamWidth < 40) {
          throw new Error(`team width ${width}: ${metrics.teamWidth}`);
        }
      }
      await ctx.close();
    }
  }
  console.log("viewport checks", results.length, "ok");
} finally {
  await browser.close();
  site.close();
}
