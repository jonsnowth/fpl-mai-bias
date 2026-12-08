/* FPL ไร้อคติ — Set-Piece takers matrix (lazy-loaded by app.js via loadTabModule("setpieces")).
 * Shares app.js globals ($, $$, apiGet, state, showError, ...).
 * Exposes window.FPLTabs.setpieces = { render, load }.
 */
(function () {
  "use strict";
// Item 22: the API returns each list already sorted by FPL order (index 0 = 1st choice).
// Renders the 1st choice as the primary row and 2nd/3rd as backups, each with a priority badge.
const SP_PRIORITY_LABEL = ["1st ตัวหลัก", "2nd สำรอง", "3rd"];

function setPieceTakersHtml(names, teamShort, availByKey) {
  if (!names?.length) return `<span class="muted">-</span>`;
  const takerRow = (name, idx) => {
    const badge = availabilityBadgeHtml(availByKey.get(`${teamShort}|${name}`));
    const pri = Math.min(idx, 2);
    return `<div class="sp-row sp-row-${pri + 1}"><span class="sp-pri sp-pri-${pri + 1}" title="${idx + 1}${idx === 0 ? "st" : idx === 1 ? "nd" : "rd"} choice">${SP_PRIORITY_LABEL[pri]}</span> <strong>${name}</strong>${badge}</div>`;
  };
  const [first, ...backups] = names;
  return `${takerRow(first, 0)}${
    backups.length ? `<div class="sp-backups">${backups.map((n, i) => takerRow(n, i + 1)).join("")}</div>` : ""
  }`;
}

function renderSetPieceMatrix() {
  const tbody = $("#setPieceTable tbody");
  if (!tbody || !setPieceCache) return;
  const availByKey = new Map([...(availabilityIndex?.values() || [])].map((p) => [`${p.team_short}|${p.web_name}`, p]));
  tbody.innerHTML = (setPieceCache.teams || [])
    .map(
      (t) => `
      <tr>
        <td><strong>${t.team_short}</strong> <span class="muted">${t.team_name}</span></td>
        <td>${setPieceTakersHtml(t.penalties, t.team_short, availByKey)}</td>
        <td>${setPieceTakersHtml(t.free_kicks, t.team_short, availByKey)}</td>
        <td>${setPieceTakersHtml(t.corners, t.team_short, availByKey)}</td>
      </tr>`
    )
    .join("");
}

async function loadSetPieceMatrix() {
  const tbody = $("#setPieceTable tbody");
  if (!tbody) return;
  ensureAvailabilityIndex(); // badges update via refreshAvailabilityViews() once loaded
  try {
    setPieceCache = await apiGet("/api/set-pieces");
    renderSetPieceMatrix();
  } catch (err) {
    tbody.innerHTML = `<tr><td colspan="4" class="muted">โหลด Set-Piece Matrix ไม่สำเร็จ</td></tr>`;
  }
}

  window.FPLTabs = window.FPLTabs || {};
  window.FPLTabs.setpieces = { render: renderSetPieceMatrix, load: loadSetPieceMatrix };
})();
