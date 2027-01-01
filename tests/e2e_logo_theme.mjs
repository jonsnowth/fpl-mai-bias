import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {launch, localSite, isolatedPage} from './ui_fixture.mjs';

const browser = await launch(), site = await localSite();
await mkdir('test-results/logo-theme', {recursive: true});
try {
  for (const width of [390, 820, 1440]) for (const legacy of [false, true]) {
    const context = await browser.newContext({viewport: {width, height: 900}, serviceWorkers: 'block'});
    const {page} = await isolatedPage(context);
    if (legacy) await page.addInitScript(() => localStorage.setItem('fpl_theme', 'dark'));
    await page.goto(`${site.origin}/?team=100#live`);
    await page.waitForSelector('#livePointsCard:not(.hidden)');
    await page.waitForSelector('#livePointsStrip .live-kpis');
    const colors = await page.evaluate(() => {
      const color = selector => {
        const e = document.querySelector(selector), s = getComputedStyle(e);
        return {color:s.color, background:s.backgroundColor};
      };
      return {theme:document.documentElement.dataset.theme, header:color('.topbar'),
        sidebar:color('.app-sidebar'), card:color('#livePointsCard'),
        score:color('.live-hero-score strong'), kpi:color('#livePointsCard .lk-v')};
    });
    assert.equal(colors.theme, 'light');
    for (const key of ['header', 'sidebar', 'card']) assert.equal(colors[key].background, 'rgb(255, 255, 255)', key);
    for (const key of ['score', 'kpi']) assert.equal(colors[key].color, 'rgb(20, 44, 61)', key);
    await page.screenshot({path:`test-results/logo-theme/${width}-${legacy?'legacy':'new'}.png`, fullPage:true});
    console.log(width, legacy ? 'legacy' : 'new', JSON.stringify(colors));
    await context.close();
  }
} finally { await browser.close(); site.close(); }
