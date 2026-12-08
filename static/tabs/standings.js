/* FPL ไร้อคติ — Tab: Premier League standings + zonal table (lazy-loaded by app.js via loadTabModule("standings")).
 * Shares app.js globals ($, $$, apiGet, state, showError, ...).
 * Exposes window.FPLTabs.standings = { renderStandingsTable, renderZonalTable, loadStandings }.
 */
(function () {
"use strict";

function renderStandingsTable(mode = standingsMode) {
  standingsMode = mode;
  $$(".standings-mode-btn").forEach((b) => {
    const active = b.dataset.mode === mode;
    b.classList.toggle("btn-primary", active);
    b.classList.toggle("btn-secondary", !active);
  });
  const tbody = $("#standingsTable tbody");
  if (!tbody || !standingsData) return;
  // Item 23: home / away xG & xGA split, joined by team_id from the home and away tables.
  // NOTE: the backend derives these as season xG x (home or away games / total games), so they are estimates.
  const homeById = new Map((standingsData.home || []).map((r) => [r.team_id, r]));
  const awayById = new Map((standingsData.away || []).map((r) => [r.team_id, r]));
  const rows = [...(standingsData[mode] || [])]
    .map((r) => ({
      ...r,
      xgH: Number(homeById.get(r.team_id)?.xg ?? 0),
      xgaH: Number(homeById.get(r.team_id)?.xga ?? 0),
      xgA: Number(awayById.get(r.team_id)?.xg ?? 0),
      xgaA: Number(awayById.get(r.team_id)?.xga ?? 0),
    }))
    .sort((a, b) => {
      const va = Number(a[standingsSortKey] ?? 0);
      const vb = Number(b[standingsSortKey] ?? 0);
      return standingsSortDesc ? vb - va : va - vb;
    });
  tbody.innerHTML = rows
    .map(
      (r) => {
        const wdlDots = (r.wdl5 || [])
          .map((res) => {
            const bg = res === "W" ? "#10b981" : res === "D" ? "#94a3b8" : "#ef4444";
            return `<span title="${res}" style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${bg};margin-right:2px;"></span>`;
          })
          .join("");
        return `
      <tr>
        <td><strong>${r.rank}</strong></td>
        <td><strong>${r.team_short}</strong> <span class="muted">${r.team_name}</span></td>
        <td>${r.p}</td>
        <td>${r.w}</td>
        <td>${r.d}</td>
        <td>${r.l}</td>
        <td>${r.gf}</td>
        <td>${r.ga}</td>
        <td>${r.gd >= 0 ? `+${r.gd}` : r.gd}</td>
        <td>${r.cs ?? 0}</td>
        <td>${wdlDots || "-"}</td>
        <td>${r.xg.toFixed(2)}</td>
        <td>${r.xga.toFixed(2)}</td>
        <td>${r.xgd >= 0 ? `+${r.xgd.toFixed(2)}` : r.xgd.toFixed(2)}</td>
        <td class="standings-split">${r.xgH.toFixed(2)}</td>
        <td class="standings-split">${r.xgaH.toFixed(2)}</td>
        <td class="standings-split">${r.xgA.toFixed(2)}</td>
        <td class="standings-split">${r.xgaA.toFixed(2)}</td>
        <td><strong>${r.pts}</strong></td>
      </tr>`;
      }
    )
    .join("");
}

async function renderZonalTable() {
  const tbody = $("#zonalTable tbody");
  if (!tbody) return;
  if (!standingsData) {
    try {
      standingsData = await apiGet("/api/standings");
    } catch {
      tbody.innerHTML = `<tr><td colspan="5" class="muted">โหลดข้อมูลไม่สำเร็จ</td></tr>`;
      return;
    }
  }
  await ensureFixturesLoaded();
  const rows = standingsData?.all || [];
  const fdrRows = state.fixturesData?.teams || [];
  const nextByTeam = new Map(fdrRows.map((t) => [t.team_id, t.cells?.[0]?.label || "-"]));
  const topAtkIds = new Set([...rows].sort((a, b) => b.xg - a.xg).slice(0, 5).map((r) => r.team_id));
  const topDefIds = new Set([...rows].sort((a, b) => a.xga - b.xga).slice(0, 5).map((r) => r.team_id));
  const weakDefIds = new Set([...rows].sort((a, b) => b.xga - a.xga).slice(0, 5).map((r) => r.team_id));
  tbody.innerHTML = rows
    .map((r) => {
      const zoneNote = topAtkIds.has(r.team_id)
        ? "🔥 เกมรุกท็อป 5 (เจาะได้ทุกโซน)"
        : weakDefIds.has(r.team_id)
        ? "⚠️ โซนรับเปิดพื้นที่เยอะ"
        : topDefIds.has(r.team_id)
        ? "🛡️ เกมรับเหนียวแน่น"
        : "⚖️ สมดุล / เกมสวนกลับ";
      return `
      <tr>
        <td><strong>${r.team_short}</strong> <span class="muted">${r.team_name}</span></td>
        <td class="muted">${nextByTeam.get(r.team_id) || "-"}</td>
        <td>${r.xg.toFixed(2)}</td>
        <td>${r.xga.toFixed(2)}</td>
        <td class="muted">${zoneNote}</td>
      </tr>`;
    })
    .join("");
}

async function loadStandings() {
  standingsLoadedOnce = true;
  try {
    standingsData = await apiGet("/api/standings");
    renderStandingsTable(standingsMode);
  } catch (err) {
    standingsLoadedOnce = false;
    showError(err.message);
  }
}

window.FPLTabs = window.FPLTabs || {};
window.FPLTabs.standings = { renderStandingsTable, renderZonalTable, loadStandings };
})();
