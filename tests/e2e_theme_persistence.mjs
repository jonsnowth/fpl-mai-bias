import assert from 'node:assert/strict';
import {launch, localSite, isolatedPage} from './ui_fixture.mjs';

const browser = await launch(), site = await localSite();
try {
  const context = await browser.newContext({serviceWorkers:'block'});
  const {page} = await isolatedPage(context);
  await page.addInitScript(() => {
    if (!sessionStorage.getItem('seeded')) {
      localStorage.setItem('fpl_theme', 'dark');
      sessionStorage.setItem('seeded', '1');
    }
  });
  await page.goto(site.origin);
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'light');
  assert.equal(await page.evaluate(() => localStorage.getItem('fpl_theme_revision')), 'logo-light-1');
  await page.click('#settingsToggleBtn');
  await page.click('#themeToggleBtn');
  assert.equal(await page.evaluate(() => localStorage.getItem('fpl_theme_user_choice')), '1');
  await page.reload();
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'dark');
  assert.equal(await page.evaluate(() => localStorage.getItem('fpl_theme_revision')), 'logo-light-1');
  assert.equal(await page.evaluate(() => localStorage.getItem('fpl_theme_user_choice')), '1');
  console.log('Legacy migration and explicit theme choice persist across reload');
  await context.close();
} finally { await browser.close(); site.close(); }
