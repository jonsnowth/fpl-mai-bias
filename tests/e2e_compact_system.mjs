import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import {launch,localSite,isolatedPage} from './ui_fixture.mjs';

const sizes=[[320,568],[360,800],[390,844],[430,932],[768,1024],[820,1180],[1024,768],[1180,820],[1440,900]];
const routes=['pitch','live','transfers','postreview','scout','compare','fixtures','injuries','standings','model','league','nbcc','creators'];
const label=process.env.QA_LABEL||'after';
const out=`test-results/compact-${label}`;
await mkdir(out,{recursive:true});
const browser=await launch(),site=await localSite(process.env.UI_ROOT),results=[];
try {
 for(const [width,height] of sizes) for(const theme of ['light','dark']) {
  const ctx=await browser.newContext({viewport:{width,height},serviceWorkers:'block'});
  const {page:p}=await isolatedPage(ctx),errors=[];
  p.on('pageerror',e=>errors.push(e.message));
  await p.addInitScript(t=>localStorage.setItem('fpl_theme',t),theme);
  await p.route('**/api/compare?**',async route=>{
   const url=new URL(route.request().url()),ids=[+url.searchParams.get('id1'),+url.searchParams.get('id2')];
   const players=ids.map(id=>({id,web_name:`Player ${id}`,team_short:'TST',now_cost:55,pos:3,next_gw_xpts:id,horizon_xpts:id*6,rolling:{rolling_xgi90:0.5},upcoming_fixtures:[],gw_history:[{gw:12,minutes:90,xg:0.3,xa:0.2,xgi:0.5,goals:0,assists:1,points:5,defcon:3}]}));
   await route.fulfill({json:{player1:players[0],player2:players[1],horizon:6,verdict:'เปรียบเทียบนักเตะทดสอบ',gws:[13,14]}});
  });
  await p.goto(`${site.origin}/?team=100#pitch`);
  await p.waitForSelector('#pitchRowGK .player-node');
  for(const tab of routes){
   if(width<=760){
    if(tab==='postreview'){await p.locator('.bn-btn[data-tab=live]').click();await p.locator('.gc-chip[data-tab=postreview]').click();}
    else if(['pitch','live','transfers'].includes(tab))await p.locator(`.bn-btn[data-tab=${tab}]`).click();
    else {const chip=p.locator(`.gc-chip[data-tab=${tab}]`);if(!await chip.isVisible())await p.locator(`.bn-btn[data-group=${['league','nbcc','creators'].includes(tab)?'league':'explore'}]`).click();await chip.click();}
   }else await p.locator(`.sidebar-item[data-tab=${tab}]`).click();
   await p.waitForSelector(`#tab-${tab}.active`);
   if(tab==='compare'){
    for(const [n,id] of [[1,9],[2,10]]){await p.fill(`#cmpSearch${n}`,`Player ${id}`);await p.locator(`#cmpAc${n} button`).first().click();}
    await p.waitForSelector('#compareResult .h2h-row');
    if(label!=='before')for(const selector of ['#cmpSearch1','#cmpSearch2','#cmpSwapBtn']){
     const box=await p.locator(selector).boundingBox();
     assert.ok(box.width>=43.5&&box.height>=43.5,`${width}/${theme} ${selector} needs a 44px touch target`);
    }
    const history=p.locator('.cmp-history summary');
    if(await history.count())await history.click();
    await p.click('[data-cmp-win="3"]');
    await p.waitForSelector('[data-cmp-win="3"].active',{state:'attached'});
    await p.click('#cmpSwapBtn');
    await p.waitForFunction(()=>document.querySelector('#cmpSearch1').dataset.playerId==='10');
    await p.waitForSelector('#compareResult .h2h-row');
   }
   await p.waitForTimeout(70);
   const metrics=await p.evaluate(()=>{
    const rect=s=>{const e=document.querySelector(s);if(!e)return null;const r=e.getBoundingClientRect();return {top:r.top,height:r.height,width:r.width};};
    return {overflow:document.documentElement.scrollWidth-innerWidth,header:rect('.topbar'),nav:rect('#groupChips'),content:rect('main.active'),pitch:rect('#pitchGraphic'),result:rect('#compareResult'),smallControls:[...document.querySelectorAll('main.active button,main.active select,main.active input:not([type=checkbox],[type=range])')].filter(e=>{const r=e.getBoundingClientRect();return r.width>0&&r.height>0&&getComputedStyle(e).visibility!=='hidden'&&(r.height<43.5||r.width<43.5)}).map(e=>e.id||e.className).slice(0,12)};
   });
   assert.ok(metrics.overflow<=4,`${width}/${theme}/${tab} overflow ${metrics.overflow}`);
   results.push({width,height,theme,tab,...metrics});
   if([390,820,1180].includes(width))await p.screenshot({path:`${out}/${width}-${theme}-${tab}.png`,animations:'disabled'});
  }
  await p.click('#settingsToggleBtn');
  await p.waitForSelector('#settingsPopover:not(.hidden)');
  let r=await p.locator('#settingsPopover').boundingBox();
  assert.ok(r.x>=0&&r.x+r.width<=width+1&&r.y>=0&&r.y+r.height<=height+1,`${width} settings outside viewport`);
  await p.keyboard.press('Escape');
  assert.equal(await p.locator('#settingsToggleBtn').getAttribute('aria-expanded'),'false');
  assert.equal(await p.evaluate(()=>document.activeElement.id),'settingsToggleBtn');
  assert.deepEqual(errors,[]);
  await ctx.close();
  console.log(`${width}x${height} ${theme}: 13 routes, compare, settings PASS`);
 }
} finally {await writeFile(`${out}/results.json`,JSON.stringify(results,null,2));await browser.close();site.close();}
