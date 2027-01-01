// Capture production or local screenshots for the editorial redesign.
// Usage: node tests/e2e_redesign_capture.mjs before|after [production|local]
import {mkdir, writeFile} from "node:fs/promises";
import {launch, localSite} from "./ui_fixture.mjs";

const label = process.argv[2] || "before";
const mode = process.argv[3] || "production";
const out = `test-results/redesign-${label}`;
await mkdir(out, {recursive: true});

const routes = ["pitch","live","transfers","postreview","scout","compare","fixtures","injuries","standings","model","league","nbcc","creators"];
const sizes = [[390,844],[820,1180],[1180,820]];
const team = process.env.FPL_TEAM || "199219";
const extraSizes = process.env.QA_EXTRA === "1" ? [[320,568],[430,932],[1440,900]] : [];

const browser = await launch();
const site = mode === "local" ? await localSite(process.env.UI_ROOT) : null;
const origin = site ? site.origin : "https://fplnba.web.app";
const results = [];

async function openNav(p, width, tab) {
  if (width <= 760) {
    if (tab === "postreview") {
      await p.locator(".bn-btn[data-tab=live]").click();
      await p.locator(".gc-chip[data-tab=postreview]").click();
    } else if (["pitch","live","transfers"].includes(tab)) {
      await p.locator(`.bn-btn[data-tab=${tab}]`).click();
    } else {
      const chip = p.locator(`.gc-chip[data-tab=${tab}]`);
      if (!await chip.isVisible()) {
        await p.locator(`.bn-btn[data-group=${["league","nbcc","creators"].includes(tab) ? "league" : "explore"}]`).click();
      }
      await chip.click();
    }
  } else {
    await p.locator(`.sidebar-item[data-tab=${tab}]`).click();
  }
  await p.waitForSelector(`#tab-${tab}.active`);
}

try {
  for (const [width, height] of [...sizes, ...extraSizes]) {
    for (const theme of ["light", "dark"]) {
      const ctx = await browser.newContext({viewport: {width, height}, serviceWorkers: "block"});
      const p = await ctx.newPage();
      p.setDefaultTimeout(20000);
      await p.addInitScript((t) => localStorage.setItem("fpl_theme", t), theme);
      await p.goto(`${origin}/?team=${team}#pitch`, {waitUntil: "domcontentloaded", timeout: 60000});
      try {
        await p.waitForSelector("#pitchRowGK .player-node, #pitchEmptyState:not(.hidden)", {timeout: 45000});
      } catch {}
      try {
        await p.waitForFunction(() => (state?.playersIndex || []).length > 50, null, {timeout: 45000});
      } catch {}
      try {
        await p.waitForFunction(() => !document.querySelector(".quick-toast.show"), null, {timeout: 8000});
      } catch {}
      await p.waitForTimeout(400);
      for (const tab of routes) {
        await openNav(p, width, tab);
        if (tab === "compare") {
          const hasResult = await p.locator("#compareResult .h2h-row").count();
          if (!hasResult) {
            const names = mode === "local" ? ["Player 9", "Player 10"] : ["Haaland", "Saka"];
            try {
              await p.fill("#cmpSearch1", names[0]);
              await p.locator("#cmpAc1 .cmp-ac-item").first().waitFor({timeout: 12000});
              await p.locator("#cmpAc1 .cmp-ac-item").first().click();
              await p.fill("#cmpSearch2", names[1]);
              await p.locator("#cmpAc2 .cmp-ac-item").first().waitFor({timeout: 12000});
              await p.locator("#cmpAc2 .cmp-ac-item").first().click();
              await p.waitForSelector("#compareResult .h2h-row", {timeout: 20000});
            } catch {}
          }
        }
        if (tab === "scout") {
          try { await p.waitForSelector("#scoutTable tbody tr td", {timeout: 20000}); } catch {}
        }
        if (tab === "fixtures") {
          try { await p.waitForSelector("#fdrTable tbody tr", {timeout: 20000}); } catch {}
        }
        if (tab === "standings") {
          try { await p.waitForSelector("#standingsTable tbody tr td", {timeout: 20000}); } catch {}
        }
        if (tab === "transfers") {
          try { await p.waitForSelector(".tr-hero-title, .tr-hero", {timeout: 25000}); } catch {}
        }
        if (tab === "injuries") {
          try { await p.waitForSelector("#injuriesSection tbody tr, #injuriesSection .inj-row, #injuriesSection .data-table tbody tr", {timeout: 20000}); } catch {}
        }
        if (tab === "league") {
          try {
            const first = await p.locator("#leagueSelect option").nth(1).getAttribute("value");
            if (first) {
              await p.selectOption("#leagueSelect", first);
              await p.locator("#loadLeagueBtn").click();
            }
            await p.waitForSelector("#leagueTable tbody tr td", {timeout: 25000});
          } catch {}
        }
        if (tab === "nbcc") {
          try { await p.waitForSelector("#nbccLeaderboardTable tbody tr td", {timeout: 25000}); } catch {}
        }
        if (tab === "model") {
          try { await p.waitForFunction(() => !/กำลังโหลด|กำลังคำนวณ/.test(document.querySelector("#tab-model")?.innerText || ""), null, {timeout: 20000}); } catch {}
        }
        if (tab === "live" || tab === "postreview" || tab === "nbcc" || tab === "league" || tab === "transfers") {
          await p.waitForTimeout(800);
        } else {
          await p.waitForTimeout(350);
        }
        const metrics = await p.evaluate(() => ({
          overflow: document.documentElement.scrollWidth - innerWidth,
          pitchTop: document.querySelector("#pitchGraphic")?.getBoundingClientRect().top ?? null,
          compareTop: document.querySelector("#compareResult")?.getBoundingClientRect().top ?? null,
        }));
        results.push({width, height, theme, tab, ...metrics});
        await p.screenshot({path: `${out}/${width}-${theme}-${tab}.png`, animations: "disabled"});
      }
      await ctx.close();
      console.log(`${width}x${height} ${theme}: captured 13 routes`);
    }
  }
} finally {
  await writeFile(`${out}/results.json`, JSON.stringify(results, null, 2));
  await browser.close();
  site?.close();
}
