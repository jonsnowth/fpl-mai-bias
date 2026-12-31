// Local synthetic benchmark, no team identifiers, tokens or requests to production.
import {launch,localSite,isolatedPage} from "../tests/ui_fixture.mjs";
import { writeFile } from "node:fs/promises";
const rounds=Number(process.env.UI_RUNS||10);
const browser=await launch(), site=await localSite(process.env.UI_ROOT);
const rows=[];
try {
  for (const target of ["pitch","transfers"]) for(const mode of ["cold","warm","slow"]) {
    const samples=[];
    for(let i=0;i<rounds;i++){
      const context=await browser.newContext({viewport:{width:1280,height:850},serviceWorkers:"block"});
      const {page,cdp}=await isolatedPage(context);
      page.setDefaultTimeout(12000);
      const url=site.origin+"/?team=100#"+target;
      const waitForTarget=async()=>{
        await page.goto(url,{waitUntil:"domcontentloaded"});
        if(target==="pitch"){
          await page.locator("#pitchRowGK .player-node").first().click();
          await page.waitForSelector("#playerDetailModal:not(.hidden)");
        } else await page.waitForSelector("#trHero .tr-hero-title");
      };
      if(mode==="warm") {await waitForTarget();await page.waitForTimeout(300);await page.goto('about:blank')}
      if(mode==="slow")await cdp.send("Network.emulateNetworkConditions",{offline:false,latency:100,downloadThroughput:1_000_000,uploadThroughput:500_000});
      site.metrics.requests.length=0;
      let bytes=0;
      cdp.on("Network.loadingFinished",e=>{bytes+=e.encodedDataLength});
      await waitForTarget();
      const ms=Math.round(await page.evaluate(()=>performance.now()));
      const paths=site.metrics.requests;
      samples.push({ms,requests:paths.length,bytes});
      await context.close();
    }
    const quant=(k,p)=>samples.map(s=>s[k]).sort((a,b)=>a-b)[Math.ceil(rounds*p)-1];
    const row={target,mode,rounds,p50:quant("ms",.5),p95:quant("ms",.95),requests:quant("requests",.5),bytes:quant("bytes",.5)};
    console.log(JSON.stringify(row));rows.push(row);
  }
  if(process.env.UI_REPORT) await writeFile(process.env.UI_REPORT,JSON.stringify(rows,null,2));
} finally {await browser.close();site.close()}
