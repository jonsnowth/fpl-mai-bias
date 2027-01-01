import assert from 'node:assert/strict';
import {launch, localSite, isolatedPage} from './ui_fixture.mjs';

const browser = await launch(), site = await localSite();
try {
  const context = await browser.newContext({viewport:{width:390,height:844}, serviceWorkers:'block'});
  const {page} = await isolatedPage(context);
  const requests = [];
  await page.route('**/api/standings**', async route => {
    const url = new URL(route.request().url());
    const count = Number(url.searchParams.get('last_matches') || 0);
    requests.push(count);
    const row = (p, pts) => ({team_id:1, team_short:'TST', team_name:'Test', rank:1, p, pts, w:0,d:0,l:0,gf:0,ga:0,gd:0,cs:0,wdl5:[],xg:null,xga:null,xgd:null});
    await route.fulfill({json:{max_gw:18, all:[row(count || 18,1)], home:[row(count || 9,2)], away:[row(count || 9,3)]}});
  });
  await page.goto(`${site.origin}/?team=100#standings`);
  await page.waitForSelector('#standingsTable tbody tr');
  await page.locator('#tab-standings details.compact-analysis summary').click();
  await page.click('[data-gw-preset="last3"]');
  await page.waitForFunction(() => document.querySelector('#standingsRangeBadge').textContent.includes('3 นัดล่าสุดของแต่ละทีม'));
  assert.equal(requests.at(-1), 3);
  assert.equal(await page.inputValue('#standingsLastMatches'), '3');
  assert.match(await page.locator('#standingsTable tbody tr').first().innerText(), /–/);
  await page.selectOption('#standingsLastMatches', '7');
  await page.waitForFunction(() => document.querySelector('#standingsRangeBadge').textContent.includes('7 นัดล่าสุดของแต่ละทีม'));
  assert.equal(requests.at(-1), 7);
  await page.click('.standings-mode-btn[data-mode="away"]');
  assert.equal(requests.at(-1), 7);
  assert.match(await page.locator('#standingsTable tbody tr').first().innerText(), /3/);
  console.log('3 and custom 7 matches use the API and away mode retains the selection');
  await context.close();
} finally { await browser.close(); site.close(); }
