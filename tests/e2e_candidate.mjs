// Test the files about to be released via real controls, with no production credentials.
import assert from "node:assert/strict";
import {mkdir} from "node:fs/promises";
import {launch,localSite,isolatedPage} from "./ui_fixture.mjs";
const tabs=["pitch","live","postreview","transfers","scout","compare","fixtures","injuries","standings","model","league","nbcc","creators"];
const browser=await launch();
const site=await localSite(process.env.UI_ROOT);
const out="test-results";
await mkdir(out,{recursive:true});
try {
  for (const width of [375,1280]) for(const theme of ["light","dark"]) {
    const label=`${width}-${theme}`;
    const context=await browser.newContext({viewport:{width,height:844},serviceWorkers:"block"});
    const {page}=await isolatedPage(context);
    const errors=[];
    page.on("pageerror",e=>errors.push(e.message));
    page.on("console",m=>{if(process.env.UI_DEBUG && m.type()==="error")console.log(m.text().slice(0,150))});
    await context.tracing.start({screenshots:true,snapshots:true});
    const click=selector=>page.locator(selector).first().click({noWaitAfter:true});
    const nav=async t=>{
      if(width>760) await click(`.sidebar-item[data-tab="${t}"]`);
      else if(["pitch","live","transfers"].includes(t)) await click(`.bn-btn[data-tab="${t}"]`);
      else {
        const chip=`.gc-chip[data-tab="${t}"]`;
        if(!await page.locator(chip).isVisible()) await click(`.bn-btn[data-group="${["league","nbcc","creators"].includes(t)?"league":"explore"}"]`);
        await click(chip);
      }
      await page.waitForSelector(`#tab-${t}.active`);
      await page.waitForTimeout(180);
      const overflow=await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth);
      assert.ok(overflow<=4,`${label} ${t}: overflow ${overflow}px`);
      assert.equal(new URL(page.url()).hash.split("/")[0],"#"+t);
      assert.deepEqual(errors,[]);
      await page.screenshot({path:`${out}/${label}-${t}.png`,timeout:10000,animations:"disabled"});
    };
    try{
      await page.goto(site.origin+"/#pitch",{waitUntil:"domcontentloaded"});
      await page.evaluate(t=>applyTheme(t,false),theme);
      await page.waitForSelector("#demoTeamBtn");
      site.metrics.failNextTeam=true;
      await click("#demoTeamBtn");
      await click("#retryTeamLoad");
      await page.waitForSelector("#pitchRowGK .player-node");
      assert.match(await page.textContent("#topbarTeamName"),/Demo <100> & FC/);
      await click("#nextGwPitchBtn");
      assert.equal(await page.inputValue("#pitchGwSelect"),"1");
      await click("#prevGwPitchBtn");
      const keeper=page.locator("#pitchRowGK .player-node").first();
      await keeper.press("Enter");
      await click("#setCaptainModalBtn");
      await page.waitForFunction(()=>state.teamData.lineup.starters[0].is_captain);
      await keeper.press("Enter");
      await click("#setViceModalBtn");
      await page.waitForFunction(()=>state.teamData.lineup.starters[0].is_vice_captain);
      for(const t of tabs) {
        const creatorCallsBefore = t === "creators" ? site.metrics.requests.filter(path => path.startsWith("/api/creator/")).length : 0;
        await nav(t);
        if (t === "creators") {
          await page.waitForFunction(() => document.querySelector("#creatorTeamTitle")?.textContent !== "–");
          assert.equal(site.metrics.requests.filter(path => path.startsWith("/api/creator/")).length - creatorCallsBefore, 1, "Opening creators loads only the selected team");
          await click("#tab-creators details.compact-analysis summary");
          await click("#creatorConsensusLoad");
          await page.waitForFunction(() => !document.querySelector("#creatorConsensusLoad").disabled);
          assert.ok(site.metrics.requests.filter(path => path.startsWith("/api/creator/")).length > creatorCallsBefore + 1, "Creator consensus loads only after its button is pressed");
        }
        if (t==="live") await page.waitForSelector("#liveHero .live-hero-score");
        if (t==="scout"){
          await page.fill("#scoutQuery","Player 1");
          await page.waitForRequest(r=>r.url().includes("q=player+1"));
          await page.fill("#scoutQuery","Player 9");
          await page.waitForTimeout(650);
          assert.deepEqual(await page.locator("#scoutTable .scout-player-name").allTextContents(),["Player 9"]);
          await click("[data-sc-sub=xi]");
          assert.equal(new URL(page.url()).hash,"#scout/xi");
        }
      }
      await page.goBack();
      await page.waitForSelector("#tab-nbcc.active");
      await page.goto(site.origin+"/#scout/xi");
      await page.reload({waitUntil:"domcontentloaded"});
      await page.waitForSelector("#sc-sub-xi.active");
      assert.deepEqual(errors,[]);
      console.log(label, "13 routes, retry, C/VC, GW, search, history OK");
      await context.tracing.stop();
    }catch(e){
      console.error(label, "FAILED:", e.message, page.url(), errors, await page.locator("#alertToast").textContent().catch(()=>""), await page.evaluate(()=>({tab:document.querySelector("#tab-creators")?.className,active:[...document.querySelectorAll(".tab-panel.active")].map(x=>x.id)})));
      await page.screenshot({path:`${out}/${label}-failed.png`,timeout:5000,animations:"disabled"}).catch(()=>{});
      await context.tracing.stop({path:`${out}/${label}-trace.zip`});
      throw e;
    }finally {await context.close()}
  }
}finally {await browser.close();site.close()}

assert.equal(tabs.length, 13, 'Candidate E2E must cover every main page');
