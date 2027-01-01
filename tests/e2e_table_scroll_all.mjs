import assert from 'node:assert/strict';
import {launch, localSite, isolatedPage} from './ui_fixture.mjs';

const browser = await launch(), site = await localSite();
try {
  for (const width of [320, 390, 820]) for (const theme of ['light', 'dark']) {
    const context = await browser.newContext({viewport:{width, height:844}, serviceWorkers:'block'});
    const {page} = await isolatedPage(context);
    await page.addInitScript(value => {
      localStorage.setItem('fpl_theme_revision', 'logo-light-1');
      localStorage.setItem('fpl_theme', value);
    }, theme);
    await page.goto(`${site.origin}/?team=100#pitch`);
    await page.waitForSelector('#pitchRowGK .player-node');
    for (const id of ['fdrTable', 'standingsTable', 'scoutTable', 'nbccLeaderboardTable', 'injuriesTable', 'suspensionsTable', 'leagueTable']) {
      const result = await page.evaluate(id => {
        const table = document.getElementById(id), panel = table.closest('.tab-panel');
        document.querySelectorAll('.tab-panel').forEach(el => el.classList.remove('active'));
        panel.classList.add('active');
        const wrap = table.closest('.table-wrap');
        wrap.style.cssText += ';display:block;overflow:auto;max-height:150px;width:100%';
        for (let el = table; el && el !== panel; el = el.parentElement) {
          el.classList.remove('hidden');
          el.style.setProperty('display', 'block', 'important');
        }
        table.style.setProperty('display', 'table', 'important');
        table.style.setProperty('width', '900px', 'important');
        table.style.minWidth = '900px';
        table.tHead.innerHTML = '<tr><th>Rank</th><th>Team</th><th>Points</th><th>Fixtures</th></tr>';
        let body = table.tBodies[0] || table.createTBody();
        body.innerHTML = Array.from({length:20}, (_,i) => `<tr><td>Rank ${i}</td><td>Example team ${i}</td><td>42</td><td>100</td></tr>`).join('');
        const cell = body.rows[0].cells[1], head = [...table.tHead.rows[0].cells].find(el => getComputedStyle(el).display !== 'none');
        const before = cell.getBoundingClientRect().left;
        wrap.scrollLeft = 180;
        const moved = before - cell.getBoundingClientRect().left;
        wrap.scrollTop = 80;
        return {scroll:wrap.scrollLeft, moved, bodyPosition:getComputedStyle(cell).position,
          headPosition:getComputedStyle(head).position, headLeft:getComputedStyle(head).left,
          headTop:head.getBoundingClientRect().top - wrap.getBoundingClientRect().top};
      }, id);
      assert.ok(result.scroll > 0 && result.moved > 50, `${width}/${theme}/${id}: column did not scroll ${JSON.stringify(result)}`);
      assert.equal(result.bodyPosition, 'static', `${id}: body sticky`);
      assert.equal(result.headPosition, 'sticky', `${id}: header not sticky`);
      assert.equal(result.headLeft, 'auto', `${id}: header fixed horizontally`);
      assert.ok(Math.abs(result.headTop) < 5, `${id}: header did not stay at top ${JSON.stringify(result)}`);
    }
    console.log(`${width} ${theme}: all seven tables scroll and retain the header`);
    await context.close();
  }
} finally { await browser.close(); site.close(); }
