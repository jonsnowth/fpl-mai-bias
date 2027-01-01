import assert from "node:assert/strict";
import {launch, localSite} from "./ui_fixture.mjs";

const site = await localSite();
const browser = await launch();
try {
  const ctx = await browser.newContext({viewport: {width: 390, height: 844}, serviceWorkers: "block"});
  const p = await ctx.newPage();
  p.setDefaultTimeout(12000);
  await p.goto(site.origin + "/?team=100#pitch");
  await p.waitForSelector("#pitchRowGK .player-node");
  await p.locator("#nextGwPitchBtn").click();
  await p.locator("#prevGwPitchBtn").click();
  await p.locator("#pitchRowGK .player-node").first().press("Enter");
  await p.locator("#setCaptainModalBtn").click();
  await p.locator("#saveSquadBtn").click();
  await p.locator(".bn-btn[data-group=explore]").click();
  await p.locator(".gc-chip[data-tab=compare]").click();
  await p.fill("#cmpSearch1", "Player 9");
  await p.locator("#cmpAc1 .cmp-ac-item").first().click();
  await p.fill("#cmpSearch2", "Player 10");
  await p.locator("#cmpAc2 .cmp-ac-item").first().click();
  await p.waitForSelector("#compareResult .h2h-row");
  await p.locator(".cmp-history summary").click();
  await p.locator('[data-cmp-win="3"]').click();
  await p.locator("#cmpSwapBtn").click();
  await p.waitForFunction(() => document.querySelector("#cmpSearch1").dataset.playerId === "10");
  await p.locator("#settingsToggleBtn").click();
  await p.waitForSelector("#settingsPopover:not(.hidden)");
  const box = await p.locator("#settingsPopover").boundingBox();
  assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= 391 && box.y + box.height <= 845);
  await p.keyboard.press("Escape");
  assert.equal(await p.locator("#settingsToggleBtn").getAttribute("aria-expanded"), "false");
  await p.goBack();
  console.log("redesign flow OK", p.url());
} finally {
  await browser.close();
  site.close();
}
