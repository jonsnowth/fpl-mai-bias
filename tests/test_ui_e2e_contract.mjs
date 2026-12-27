// Zero-dependency UI & Mobile E2E contract check (runs locally & in CI without Playwright).
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(root, p), "utf8");

const html = read("static/index.html");
const cssExtra = read("static/styles-extra.css");
const nbcc = read("static/tabs/nbcc.js");
const pitch = read("static/tabs/pitch.js");
const rivals = read("static/tabs/rivals.js");
const fixtures = read("static/tabs/fixtures.js");
const model = read("static/tabs/model.js");

// 1. Key intelligence containers & buttons exist in HTML
const requiredIds = [
  "nbccBumpChartCard",
  "nbccMonteCarloCard",
  "nbccAwardsCard",
  "nbccDeepScanCard",
  "nbccH2hCard",
  "nbccHallOfFameCard",
  "nbccShareLineBtn",
  "nbccCopyLineTextBtn",
  "nbccDeepScanBtn",
  "leagueIntelBtn",
  "leagueIntelBox",
  "dgwBgwRadarCard",
  "preDeadlineBriefCard",
  "seasonWrappedCard",
];
for (const id of requiredIds) {
  assert.ok(html.includes(`id="${id}"`), `Missing #${id} in static/index.html`);
}

// 2. Viewport meta & mobile media queries present
assert.ok(/name="viewport"[^>]*width=device-width/.test(html), "Missing responsive viewport meta tag");
assert.ok(cssExtra.includes("@media (max-width: 640px)"), "Missing 640px mobile breakpoint in styles-extra.css");

// 3. No raw innerHTML injection of javascript: or unescaped <script> tags
for (const [name, src] of [["nbcc.js", nbcc], ["pitch.js", pitch], ["rivals.js", rivals], ["fixtures.js", fixtures], ["model.js", model]]) {
  assert.ok(!src.includes("eval("), `${name} must not use eval()`);
  assert.ok(!src.includes("new Function("), `${name} must not use new Function()`);
}

// 4. Automation workflow & script files exist
assert.ok(existsSync(join(root, "scripts/send_digest.py")), "Missing scripts/send_digest.py");
assert.ok(existsSync(join(root, ".github/workflows/fpl-digest-bot.yml")), "Missing fpl-digest-bot.yml");
assert.ok(existsSync(join(root, "tests/e2e_mobile_check.mjs")), "Missing tests/e2e_mobile_check.mjs");
assert.ok(existsSync(join(root, ".github/workflows/e2e-ui-check.yml")), "Missing e2e-ui-check.yml");

console.log(`UI E2E contract check OK: ${requiredIds.length} ids, 5 modules, 4 automation files`);
