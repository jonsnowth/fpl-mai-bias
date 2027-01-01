import {launch, localSite} from "./ui_fixture.mjs";
import {mkdir} from "node:fs/promises";

await mkdir("test-results/redesign-after", {recursive: true});
const site = await localSite();
const browser = await launch();
try {
  for (const width of [320, 390, 430]) {
    const ctx = await browser.newContext({viewport: {width, height: 700}, serviceWorkers: "block"});
    const p = await ctx.newPage();
    await p.goto(site.origin + "/?team=100#pitch");
    await p.waitForSelector("#pitchRowGK .player-node");
    const info = await p.evaluate(() => {
      const team = document.querySelector("#topbarTeamName")?.getBoundingClientRect();
      const title = document.querySelector("#topbarPageTitle")?.getBoundingClientRect();
      const brand = document.querySelector(".topbar .brand")?.getBoundingClientRect();
      return {
        teamW: team?.width, teamR: team?.right,
        titleL: title?.left, titleW: title?.width,
        brandW: brand?.width, brandDisplay: getComputedStyle(document.querySelector(".topbar .brand")).display,
        overlap: team && title ? team.right - title.left : null,
        overflow: document.documentElement.scrollWidth - innerWidth,
      };
    });
    console.log(width, info);
    if (info.overlap > 1) throw new Error(`overlap at ${width}: ${info.overlap}`);
    if (info.teamW < 40) throw new Error(`team hidden at ${width}`);
    await p.screenshot({path: `test-results/redesign-after/${width}-local-header.png`});
    await ctx.close();
  }
} finally {
  await browser.close();
  site.close();
}
