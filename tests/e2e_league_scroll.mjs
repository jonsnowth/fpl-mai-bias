import assert from 'node:assert/strict';
import {launch, localSite, isolatedPage} from './ui_fixture.mjs';

const browser = await launch(), site = await localSite();
try {
  for (const width of [320, 390, 820]) {
    const context = await browser.newContext({viewport:{width, height:844}, serviceWorkers:'block'});
    const {page} = await isolatedPage(context);
    await page.goto(`${site.origin}/?team=100#league`);
    await page.waitForSelector('#tab-league.active');
    const result = await page.evaluate(() => {
      const table = document.querySelector('#leagueTable');
      const wrap = table.closest('.table-wrap');
      const body = table.tBodies[0];
      body.innerHTML = '<tr><td>1</td><td>Long manager team name for mobile scrolling</td><td>42</td><td>100</td><td>Captain</td><td>Chip</td><td>View</td></tr>';
      const rank = body.rows[0].cells[0], name = body.rows[0].cells[1];
      const header = table.tHead.rows[0].cells[0];
      const start = name.getBoundingClientRect().left;
      wrap.scrollLeft = wrap.scrollWidth;
      return {maxScroll:wrap.scrollWidth-wrap.clientWidth, scroll:wrap.scrollLeft,
        movement:start-name.getBoundingClientRect().left,
        rankPosition:getComputedStyle(rank).position, namePosition:getComputedStyle(name).position,
        headerPosition:getComputedStyle(header).position, headerLeft:getComputedStyle(header).left};
    });
    assert.ok(result.maxScroll > 0 && result.scroll > 0, `${width}: table must scroll`);
    assert.ok(result.movement > 0, `${width}: name must move with table`);
    assert.equal(result.rankPosition, 'static');
    assert.equal(result.namePosition, 'static');
    assert.equal(result.headerPosition, 'sticky');
    assert.equal(result.headerLeft, 'auto');
    console.log(width, result);
    await context.close();
  }
} finally { await browser.close(); site.close(); }
