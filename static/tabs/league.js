/* Lazy tab module: Classic League table, live league & rival diff (static/tabs/league.js) */
(function () {
  "use strict";

/* ==================== PHASE 5 (items 24-26) ==================== */

const RIVAL_CHIP_DEFS = [
  { name: "wildcard", short: "WC", label: "Wildcard" },
  { name: "freehit", short: "FH", label: "Free Hit" },
  { name: "bboost", short: "BB", label: "Bench Boost" },
  { name: "3xc", short: "TC", label: "Triple Captain" },
];

// Item 25: per-chip status for the current half-season window (GW1-19 / GW20-38).
// Expects chips_history = [{ name, event }] from the server; without it, all chips show as unknown.
function renderRivalChips(history, currentGw) {
  if (!Array.isArray(history)) {
    return RIVAL_CHIP_DEFS.map(
      (d) => `<span class="chip-badge rival-chip unknown" title="${d.label}: ยังไม่มีข้อมูล Chip">${d.short} ?</span>`
    ).join(" ");
  }
  const gw = Number(currentGw) || 1;
  const [winStart, winEnd] = gw <= 19 ? [1, 19] : [20, 38];
  return RIVAL_CHIP_DEFS.map((d) => {
    const usedGws = history
      .filter((h) => h.name === d.name)
      .map((h) => Number(h.event))
      .filter((ev) => ev >= winStart && ev <= winEnd);
    if (usedGws.length) {
      return `<span class="chip-badge rival-chip used" title="${d.label}: ใช้แล้ว GW${usedGws[0]} (งวดนี้)">${d.short} GW${usedGws[0]}</span>`;
    }
    return `<span class="chip-badge rival-chip avail" title="${d.label}: ยังเหลือ (งวดนี้)">${d.short} ✓</span>`;
  }).join(" ");
}

// Item 24: head-to-head diff between my 15 and a rival's 15.
async function openRivalDiff(entry, name) {
  const box = $("#leagueDiffBox");
  if (!box) return;
  if (!state.teamData?.lineup) {
    return showError("กรุณาโหลดทีมของคุณก่อนเทียบ Diff ครับ");
  }
  box.classList.remove("hidden");
  box.innerHTML = `<span class="muted">⏳ กำลังเทียบทีมกับ ${escHtml(name)}...</span>`;
  try {
    const rival = await apiGet(`/api/creator/${entry}`);
    const my15 = [...(state.teamData.lineup.starters || []), ...(state.teamData.lineup.bench || [])];
    const cr15 = [...(rival.lineup?.starters || []), ...(rival.lineup?.bench || [])];
    const myIds = new Set(my15.map((p) => p.id));
    const crIds = new Set(cr15.map((p) => p.id));
    const shared = my15.filter((p) => crIds.has(p.id)).length;
    const onlyMine = my15.filter((p) => !crIds.has(p.id)).sort((a, b) => a.pos - b.pos || b.xpts - a.xpts);
    const onlyRival = cr15.filter((p) => !myIds.has(p.id)).sort((a, b) => a.pos - b.pos || b.xpts - a.xpts);
    const myCap = my15.find((p) => p.is_captain);
    const rivalCap = cr15.find((p) => p.is_captain);
    const capSame = myCap && rivalCap && myCap.id === rivalCap.id;

    const renderItem = (p) => `
      <div class="copy-diff-item">
        <span><span class="pos-pill pos-${p.pos}">${p.pos_name}</span> <strong>${escHtml(p.web_name)}</strong> <span class="muted">${escHtml(p.team_short)}</span></span>
        <span>${fmtCost(p.now_cost)} • <strong>${Number(p.xpts).toFixed(1)}</strong></span>
      </div>`;

    box.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
        <strong>⚔️ Head-to-Head: เรา vs ${escHtml(name)} (GW${Number(rival.gw) || ""})</strong>
        <button type="button" class="btn btn-ghost btn-sm" data-close-el="leagueDiffBox">✕ ปิด</button>
      </div>
      <div class="copy-summary-bar">
        <span>เหมือนกัน <strong class="gain-pos">${shared}/15 ตัว</strong> • ต่างกัน <strong>${onlyMine.length}</strong> / <strong>${onlyRival.length}</strong></span>
        <span>🎖️ C: เรา <strong>${escHtml(myCap?.web_name ?? "-")}</strong> ${capSame ? "(ตรงกัน)" : `• เขา <strong>${escHtml(rivalCap?.web_name ?? "-")}</strong>`}</span>
      </div>
      <div style="margin-bottom:8px;">${renderRivalChips(rival.chips_history ?? rival.manager?.chips_history, rival.gw)}</div>
      <div class="copy-diff-grid">
        <div class="copy-diff-col">
          <h4 style="color:var(--emerald)">🟢 เรามี / เขาไม่มี (${onlyMine.length})</h4>
          ${onlyMine.map(renderItem).join("") || "<div class='muted'>ไม่มี</div>"}
        </div>
        <div class="copy-diff-col">
          <h4 style="color:var(--red)">🔴 เขามี / เราไม่มี (${onlyRival.length})</h4>
          ${onlyRival.map(renderItem).join("") || "<div class='muted'>ไม่มี</div>"}
        </div>
      </div>`;
  } catch (err) {
    box.innerHTML = `<span class="muted">❌ ${escHtml(err.message)}</span>`;
  }
}





async function runLiveLeague() {
    const tbody = $("#leagueTable tbody");
    const rows = $$("#leagueTable tbody tr").slice(0, 5);
    if (!rows.length || !tbody) return showError("กรุณาโหลดตารางลีกก่อนครับ");
    await Promise.all(
      rows.map(async (tr) => {
        const entry = tr.querySelector(".scout-rival-btn")?.dataset.entry;
        if (!entry) return;
        try {
          const lv = await apiGet(`/api/live/${entry}`);
          tr.dataset.livePts = String(lv.total_live_pts ?? 0);
          const gwCell = tr.children[2];
          if (gwCell) gwCell.innerHTML = `<strong style="color:#dc2626;">🔴 ${lv.total_live_pts}</strong>`;
        } catch {
          // ignore
        }
      })
    );
    const allRows = Array.from(tbody.querySelectorAll("tr"));
    allRows.sort((a, b) => Number(b.dataset.livePts ?? -1) - Number(a.dataset.livePts ?? -1));
    allRows.forEach((tr) => tbody.appendChild(tr));
}

async function loadLeague() {
    const lid = Number($("#leagueIdInput")?.value);
    if (!lid) return showError("กรุณากรอกเลข Classic League ID ก่อนครับ");
    if (navigator.onLine === false) {
      return showError("ออฟไลน์ — ยังโหลดตารางลีกไม่ได้ กรุณาเชื่อมต่ออินเทอร์เน็ตแล้วลองใหม่");
    }
    try {
      showLoading(`กำลังโหลดตารางลีก #${lid}...`);
      const res = await cachedApiGet(`/api/league/${lid}`, 60 * 1000);
      if ($("#leagueTitle")) $("#leagueTitle").textContent = `🏅 ${res.league_name}`;
      syncProfileToCloud({ lastLeagueId: lid });
      const tbody = $("#leagueTable tbody");
      if (tbody) {
        const leaderPts = Number((res.standings || [])[0]?.total || 0);
        const gwNow = Number(state.overview?.gw_ctx?.current_gw || 0);
        // F9: show my rank ±10 by default (if my row is in the returned standings); toggle to show all
        const myIdx = (res.standings || []).findIndex((r) => Number(r.entry) === Number(state.teamId));
        const showAllLeague = $("#leagueShowAll")?.dataset.all === "1";
        const standingsAll = res.standings || [];
        const standingsShown = !showAllLeague && myIdx >= 0 && standingsAll.length > 21
          ? standingsAll.slice(Math.max(0, myIdx - 10), myIdx + 11)
          : standingsAll;
        tbody.innerHTML = standingsShown
          .map(
            (r) => {
              const gap = Number(r.total || 0) - leaderPts;
              const gapHtml = gap < 0 ? ` <span class="muted" style="font-size:11.5px;">(${gap})</span>` : "";
              const nameAttr = escapeHtmlAttr(r.entry_name || "");
              const safeEntryName = escapeHtmlAttr(r.entry_name || "");
              const safePlayerName = escapeHtmlAttr(r.player_name || "");
              const safeCapName = escapeHtmlAttr(r.captain?.name || "");
              const safeViceName = escapeHtmlAttr(r.captain?.vice || "");
              const isMine = Number(r.entry) === Number(state.teamId);
              const orHtml = r.overall_rank ? `<div class="muted" style="font-size:11px;font-weight:400;">OR #${Number(r.overall_rank).toLocaleString("th-TH")}</div>` : "";
              return `
          <tr${isMine ? ' class="league-my-row" style="background:rgba(16,185,129,0.14);font-weight:700;"' : ""}>
            <td><strong>#${r.rank}</strong>${isMine ? ' <span title="ทีมของคุณ">⭐</span>' : ""}</td>
            <td><strong class="rival-name-link" data-entry="${r.entry}" data-name="${nameAttr}" title="คลิกเพื่อเทียบ Diff" style="cursor:pointer;">${safeEntryName}</strong> <span class="muted">(${safePlayerName})</span>${orHtml}</td>
            <td>${r.event_total}</td>
            <td><strong>${r.total}</strong>${gapHtml}</td>
            <td class="league-cap-cell">${r.captain?.name ? `<strong>${safeCapName}</strong>${r.captain.mult >= 3 ? ' <span class="cap-mini">TC</span>' : ""}${r.captain.vice ? `<div class="muted league-vc">VC ${safeViceName}</div>` : ""}` : '<span class="muted">–</span>'}</td>
            <td class="rival-chips-cell">${renderRivalChips(r.chips_history, gwNow)}</td>
            <td>
              <button class="btn btn-secondary btn-sm scout-rival-btn" data-entry="${r.entry}" type="button">👁️ ส่องทีม</button>
              <button class="btn btn-primary btn-sm diff-rival-btn" data-entry="${r.entry}" data-name="${nameAttr}" type="button">⚔️ เทียบ Diff</button>
            </td>
          </tr>`;
            }
          )
          .join("");
        // Phase 5 (item 24): head-to-head diff from either the button or the rival name
        $$("#leagueTable .diff-rival-btn, #leagueTable .rival-name-link").forEach((b) => {
          b.addEventListener("click", () => openRivalDiff(Number(b.dataset.entry), b.dataset.name));
        });

        $$("#leagueTable .scout-rival-btn").forEach((b) => {
          b.addEventListener("click", () => {
            loadTabModule("creators").then((m) => m.openTeamScoutModal(Number(b.dataset.entry))).catch((err) => showError(err.message));
          });
        });
      }
    } catch (err) {
      showError(err.message);
    } finally {
      hideLoading();
    }
}

  window.FPLTabs = window.FPLTabs || {};
  window.FPLTabs.league = { loadLeague, runLiveLeague, openRivalDiff, renderRivalChips };
})();
