/* FPL ไร้อคติ — Tab 4: FDR fixtures table + 1v1 compare (lazy-loaded by app.js via loadTabModule("fixtures")).
 * Shares app.js globals ($, $$, apiGet, state, showError, ...).
 * Exposes window.FPLTabs.fixtures = { populateFdrGwSelects, renderFdrTable, runCompare }.
 */
(function () {
  "use strict";
function populateFdrGwSelects(data) {
  const startSel = $("#fdrStartGwSelect");
  const endSel = $("#fdrEndGwSelect");
  if (!startSel || !endSel || !data?.gws?.length) return;
  const opts = data.gws.map((gw) => `<option value="${gw}">GW${gw}</option>`).join("");
  startSel.innerHTML = opts;
  endSel.innerHTML = opts;
  startSel.value = String(data.gws[0]);
  endSel.value = String(data.gws[Math.min(5, data.gws.length - 1)]);
}

// Position the dual-thumb slider (GW1-GW38 track) for the current [lo, hi] window
function syncFdrRangeSlider(lo, hi, first, last) {
  const sIn = $("#fdrRangeStart"), eIn = $("#fdrRangeEnd");
  if (!sIn || !eIn) return;
  const pct = (gw) => ((gw - 1) / 37) * 100;
  if (document.activeElement !== sIn) sIn.value = String(lo);
  if (document.activeElement !== eIn) eIn.value = String(hi);
  const fill = $("#fdrRangeFill");
  if (fill) {
    fill.style.left = `${pct(lo)}%`;
    fill.style.width = `${pct(hi) - pct(lo)}%`;
  }
  const na = $("#fdrRangeNa");
  if (na) na.style.width = `${pct(first)}%`; // GWs already played (no fixtures left to show)
  // when the thumbs meet, keep the one that can still move on top
  sIn.style.zIndex = lo >= last ? "5" : "4";
  eIn.style.zIndex = lo >= last ? "4" : "5";
  void first;
}

function renderMarketOddsBoard(data) {
  const card = $("#marketOddsBoardCard");
  if (!card) return;
  const board = Array.isArray(data?.next_gw_board) ? data.next_gw_board : [];
  if (!board.length) {
    card.classList.add("hidden");
    return;
  }
  const gw = board[0].gw;
  const mktCount = board.filter((m) => m.odds_source === "market").length;
  const srcPill = mktCount > 0
    ? `<span class="cp-act cp-act-play">Sharp Odds ${mktCount}/${board.length} นัด</span>`
    : `<span class="cp-pill">FPL Model Only</span>`;
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const glsCls = (g) => (g >= 2.2 ? "mob-hi" : g >= 1.6 ? "mob-mid" : "");
  const csCls = (c) => (c >= 35 ? "mob-cs-hi" : c >= 25 ? "mob-cs-mid" : "");
  const rows = board.map((m) => `
    <div class="mob-match">
      <div class="mob-side">
        <strong>${esc(m.home_short)}</strong>
        <span class="mob-val ${glsCls(m.home_goals)}">${Number(m.home_goals).toFixed(2)}</span>
        <span class="mob-cs ${csCls(m.home_cs_pct)}">${Math.round(Number(m.home_cs_pct))}% CS</span>
      </div>
      <div class="mob-side">
        <strong>${esc(m.away_short)}</strong>
        <span class="mob-val ${glsCls(m.away_goals)}">${Number(m.away_goals).toFixed(2)}</span>
        <span class="mob-cs ${csCls(m.away_cs_pct)}">${Math.round(Number(m.away_cs_pct))}% CS</span>
      </div>
    </div>`).join("");
  card.innerHTML = `
    <div class="section-toolbar" style="flex-wrap:wrap;gap:6px;margin-bottom:8px;">
      <div>
        <h2 class="ui-card-title-16">🎯 Projected Goals &amp; CS% · GW${esc(gw)}</h2>
        <span class="muted ui-fs-115">เทียบประตูคาดหวัง &amp; โอกาสคลีนชีตจาก Dixon-Coles (${mktCount > 0 ? "65% Sharp Market + 35% FPL, CS×0.958" : "FPL-only, CS×0.88"})</span>
      </div>
      ${srcPill}
    </div>
    <div class="mob-grid">${rows}</div>`;
  card.classList.remove("hidden");
}

function renderFixturePivotRadar(radar) {
  const box = $("#fixturePivotRadar");
  if (!box) return;
  const buys = Array.isArray(radar?.buy_windows) ? radar.buy_windows : [];
  const sells = Array.isArray(radar?.sell_windows) ? radar.sell_windows : [];
  const pivots = Array.isArray(radar?.pivot_pairs) ? radar.pivot_pairs : [];
  if (!buys.length && !sells.length && !pivots.length) {
    box.classList.add("hidden");
    box.innerHTML = "";
    return;
  }
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const buyHtml = buys.slice(0, 4).map((b) => {
    const names = (b.top_players || []).map((p) => `${esc(p.web_name)} (£${(Number(p.now_cost || 0) / 10).toFixed(1)})`).join(", ");
    return `<div class="fx-pr-item">
      <span><strong>${esc(b.short_name)}</strong> <span class="muted">GW${b.entry_gw}–${b.run_end_gw}</span></span>
      <span class="gain-pos">${Number(b.before_fdr).toFixed(1)} ➔ ${Number(b.after_fdr).toFixed(1)}</span>
      ${names ? `<div class="fx-pr-players">🎯 เป้าหมาย: ${names}</div>` : ""}
    </div>`;
  }).join("") || `<div class="muted ui-fs-115">ยังไม่พบทีมเปลี่ยนจากแดงเป็นเขียว</div>`;

  const sellHtml = sells.slice(0, 4).map((s) => {
    const names = (s.top_players || []).map((p) => `${esc(p.web_name)}`).join(", ");
    return `<div class="fx-pr-item">
      <span><strong>${esc(s.short_name)}</strong> <span class="muted">GW${s.exit_gw}–${s.run_end_gw}</span></span>
      <span class="gain-neg">${Number(s.before_fdr).toFixed(1)} ➔ ${Number(s.after_fdr).toFixed(1)}</span>
      ${names ? `<div class="fx-pr-players">⚠️ จับตา/ปล่อย: ${names}</div>` : ""}
    </div>`;
  }).join("") || `<div class="muted ui-fs-115">ยังไม่พบทีมเปลี่ยนจากเขียวเป็นแดง</div>`;

  const pivotHtml = pivots.length
    ? `<div class="fx-pr-pivots">
        <strong style="font-size:12px;">🔀 Auto Pivot Pairs (สลับตำแหน่งเดียวกัน ราคาใกล้เคียง)</strong>
        <div class="fx-pr-pivot-list">
          ${pivots.slice(0, 4).map((pv) => {
            const diffM = Number(pv.cost_diff || 0) / 10;
            const diffTxt = diffM === 0 ? "เท่ากัน" : `${diffM > 0 ? "+" : ""}£${diffM.toFixed(1)}m`;
            const label = pv.out_player && pv.in_player
              ? `<strong>${esc(pv.out_player.web_name)}</strong> (${esc(pv.out_team)}) ➔ <strong>${esc(pv.in_player.web_name)}</strong> (${esc(pv.in_team)})`
              : `<strong>${esc(pv.out_team)}</strong> ➔ <strong>${esc(pv.in_team)}</strong>`;
            return `<div class="fx-pr-pivot-card">
              <span>${pv.pos_name ? `<span class="pos-pill pos-${pv.out_player?.pos || 3}">${esc(pv.pos_name)}</span> ` : ""}${label}</span>
              <span class="muted">GW${pv.pivot_gw} • ${diffTxt} • ΔFDR ${Number(pv.fdr_swing).toFixed(1)}</span>
            </div>`;
          }).join("")}
        </div>
      </div>`
    : "";

  box.classList.remove("hidden");
  box.innerHTML = `
    <div class="fx-pr-head">
      <strong>📡 Fixture Swing &amp; Pivot Radar</strong>
      <span class="muted ui-fs-11">สแกนหน้าต่าง Buy / Sell และคู่สลับอัตโนมัติ (window ${radar.window || 4} GW)</span>
    </div>
    <div class="fx-pr-grid">
      <div class="fx-pr-col"><div class="fx-pr-col-title is-buy">🟢 Buy Window (แดง ➔ เขียว)</div>${buyHtml}</div>
      <div class="fx-pr-col"><div class="fx-pr-col-title is-sell">🔴 Exit Window (เขียว ➔ แดง)</div>${sellHtml}</div>
    </div>
    ${pivotHtml}`;
}

function renderDgwBgwRadar(data) {
  const card = $("#dgwBgwRadarCard");
  if (!card) return;
  const radar = data?.dgw_bgw_radar;
  const gws = Array.isArray(radar?.gws) ? radar.gws : [];
  if (!gws.length) {
    card.classList.add("hidden");
    return;
  }
  const esc = (s) =>
    String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const chipBadge = (c) => {
    const cls = c === "FH" ? " is-fh" : c === "WC" ? " is-wc" : "";
    return `<span class="dgw-chip-tag${cls}">${esc(c)}</span>`;
  };
  const cards = gws
    .map((g) => {
      const hasD = Number(g.double_count || 0) > 0;
      const hasB = Number(g.blank_count || 0) > 0;
      const cls = hasD ? " has-dgw" : hasB ? " has-bgw" : "";
      const chips = (g.recommended_chips || []).map(chipBadge).join(" ");
      const dTxt = hasD
        ? `<div style="color:var(--brand);font-weight:700;">DGW (${g.double_count}): ${(g.double_teams || []).slice(0, 6).map((t) => esc(t.short)).join(", ")}${g.double_count > 6 ? "…" : ""}</div>`
        : "";
      const bTxt = hasB
        ? `<div style="color:var(--red);font-weight:700;">BGW (${g.blank_count}): ${(g.blank_teams || []).slice(0, 6).map((t) => esc(t.short)).join(", ")}${g.blank_count > 6 ? "…" : ""}</div>`
        : "";
      const okTxt = !hasD && !hasB ? `<div class="muted">ปกติ 20 ทีม</div>` : "";
      return `
      <div class="dgw-radar-card${cls}">
        <div class="dgw-radar-head">
          <strong>GW${Number(g.gw)}</strong>
          <span>${chips}</span>
        </div>
        ${dTxt}${bTxt}${okTxt}
      </div>`;
    })
    .join("");

  const tbd = Number(radar.unscheduled_count || 0);
  const tbdList = Array.isArray(radar.unscheduled_fixtures) ? radar.unscheduled_fixtures : [];
  const tbdHtml = tbd > 0
    ? `<div class="muted" style="font-size:11.5px;margin-top:8px;">⏳ แมตช์รอจัดวันแข่งใหม่ (TBD ${tbd} คู่): ${tbdList.slice(0, 6).map((f) => `${esc(f.home_short)}–${esc(f.away_short)}`).join(", ")}${tbd > 6 ? "…" : ""}</div>`
    : "";

  card.innerHTML = `
    <div class="section-toolbar" style="flex-wrap:wrap;gap:6px;margin-bottom:4px;">
      <div>
        <h2 class="ui-card-title-16">📡 DGW / BGW Radar &amp; Chip Window</h2>
        <span class="muted ui-fs-115">ตรวจจับสัปดาห์เตะเบิ้ล/ว่าง และหน้าต่างแนะนำกด WC / FH / BB / TC (${gws.length} GW ข้างหน้า)</span>
      </div>
      ${tbd > 0 ? `<span class="cp-pill cp-pill-warn">TBD ${tbd} นัด</span>` : `<span class="cp-act cp-act-play">ครบทุกคู่</span>`}
    </div>
    <div class="dgw-radar-grid">${cards}</div>
    ${tbdHtml}`;
  card.classList.remove("hidden");
}

function renderFdrTable() {
  const data = state.fixturesData;
  if (!data) return;
  renderMarketOddsBoard(data);
  renderDgwBgwRadar(data);

  const mode = state.fdrMode;
  const startVal = Number($("#fdrStartGwSelect")?.value || data.gws[0]);
  const endVal = Number($("#fdrEndGwSelect")?.value || data.gws[data.gws.length - 1]);
  const lo = Math.min(startVal, endVal);
  const hi = Math.max(startVal, endVal);

  // Slice gws and each team's cells to the selected [lo, hi] range
  const keepIdx = data.gws.map((_, i) => i).filter((i) => data.gws[i] >= lo && data.gws[i] <= hi);
  const gws = keepIdx.map((i) => data.gws[i]);
  const fdrHeading = $("#fdrHeading");
  if (fdrHeading) {
    fdrHeading.textContent = "ตารางแข่ง";
  }
  const round2 = (x) => Math.round(x * 100) / 100;
  const avgOf = (cells, key) => (cells.length ? round2(cells.reduce((s, c) => s + Number(c[key] ?? 3), 0) / cells.length) : 0);

  // Recompute averages over the selected cells only
  const teams = data.teams.map((t) => {
    const cells = keepIdx.map((i) => t.cells?.[i]).filter(Boolean);
    return {
      ...t,
      cells,
      avg_overall_fdr: avgOf(cells, "overall_fdr"),
      avg_attacking_fdr: avgOf(cells, "attacking_fdr"),
      avg_defensive_fdr: avgOf(cells, "defensive_fdr"),
    };
  });

  // Item 20: per-GW blank / double counts (cells are already sliced to `gws`)
  const gwStats = gws.map((gw, idx) => ({
    gw,
    blanks: teams.filter((t) => t.cells?.[idx]?.is_blank).length,
    doubles: teams.filter((t) => t.cells?.[idx]?.is_double).length,
  }));
  const modeShort = mode === "attacking" ? "ATK" : mode === "defensive" ? "DEF" : "รวม";

  $("#fdrTable thead").innerHTML = `
    <tr>
      <th>ทีม</th>
      <th title="ค่าเฉลี่ย FDR โหมด ${modeShort}">เฉลี่ย ${modeShort}</th>
      ${gwStats
        .map((s) => {
          const cls = s.blanks ? "gw-head-bgw" : s.doubles ? "gw-head-dgw" : "";
          const tags =
            (s.blanks ? `<span class="gw-tag gw-tag-bgw" title="Blank GW: ${s.blanks} ทีมไม่มีแข่ง">BGW ${s.blanks} ทีม</span>` : "") +
            (s.doubles ? `<span class="gw-tag gw-tag-dgw" title="Double GW: ${s.doubles} ทีมแข่ง 2 นัด">DGW ${s.doubles} ทีม</span>` : "");
          return `<th class="${cls}">GW${s.gw}${tags ? `<div class="gw-tags">${tags}</div>` : ""}</th>`;
        })
        .join("")}
    </tr>`;

  const sortedTeams = [...teams].sort((a, b) => {
    const k = mode === "attacking" ? "avg_attacking_fdr" : mode === "defensive" ? "avg_defensive_fdr" : "avg_overall_fdr";
    return a[k] - b[k];
  });

  const swingBox = $("#fixtureSwingBox");
  if (swingBox && teams.length) {
    // Swing needs at least 3 GWs (first 2 vs next up-to-4)
    const swings = teams
      .filter((t) => t.cells.length >= 3)
      .map((t) => {
        const c = t.cells || [];
        const first2 = c.slice(0, 2).reduce((s, x) => s + Number(x.overall_fdr || 3), 0) / Math.max(1, c.slice(0, 2).length);
        const next4 = c.slice(2, 6).reduce((s, x) => s + Number(x.overall_fdr || 3), 0) / Math.max(1, c.slice(2, 6).length);
        return { short: t.short_name, diff: first2 - next4, next4, first2 };
      })
      .filter((x) => x.diff > 0.15)
      .sort((a, b) => b.diff - a.diff)
      .slice(0, 5);
    const bdgw = [];
    gws.forEach((gw, idx) => {
      const blanks = teams.filter((t) => t.cells?.[idx]?.is_blank).length;
      const doubles = teams.filter((t) => t.cells?.[idx]?.is_double).length;
      if (blanks > 0) bdgw.push(`GW${gw}: Blank ${blanks} ทีม`);
      if (doubles > 0) bdgw.push(`GW${gw}: Double ${doubles} ทีม`);
    });
    const bdgwHtml = bdgw.length
      ? `<div class="fx-swing-bd"><strong>⚡ ในช่วงนี้:</strong> ${bdgw.join(" • ")}</div>`
      : "";
    // GW ranges the comparison covers: first 2 GWs on screen vs the up-to-4 after them
    const rng = (a, b) => (a === b ? `GW${a}` : `GW${a}–${b}`);
    const nowR = rng(gws[0], gws[Math.min(1, gws.length - 1)]);
    const nextR = gws.length > 2 ? rng(gws[2], gws[Math.min(5, gws.length - 1)]) : "";
    swingBox.innerHTML =
      `<span class="fx-swing-l" title="เทียบ FDR เฉลี่ย ${nowR} กับ ${nextR}">🔄 Fixture Swing <span class="muted" style="font-weight:500;">${nextR} ง่ายขึ้นจาก ${nowR}</span></span>` +
      (swings.length
        ? `<div class="fx-swing-row">${swings.map((s) => `<span class="fx-swing-pill" title="FDR เฉลี่ย ${nowR} = ${s.first2.toFixed(1)} → ${nextR} = ${s.next4.toFixed(1)} (ยิ่งต่ำยิ่งง่าย)"><b>${s.short}</b> <span class="num">${s.first2.toFixed(1)}→${s.next4.toFixed(1)}</span></span>`).join("")}</div>`
        : `<span class="muted">ยังไม่มีทีมที่โปรแกรมเปลี่ยนจากยากเป็นง่ายในช่วงนี้</span>`) +
      bdgwHtml;
  }

  renderFixturePivotRadar(data?.swing_radar);
  syncFdrRangeSlider(lo, hi, data.gws[0], data.gws[data.gws.length - 1]);

  $("#fdrTable tbody").innerHTML = sortedTeams
    .map((t) => {
      const avgVal =
        mode === "attacking" ? t.avg_attacking_fdr : mode === "defensive" ? t.avg_defensive_fdr : t.avg_overall_fdr;
      const cellsHtml = t.cells
        .map((c) => {
          const val = mode === "attacking" ? c.attacking_fdr : mode === "defensive" ? c.defensive_fdr : c.overall_fdr;
          const cls = fdrClass(val, c.is_blank);
          const extra = c.is_blank ? " is-bgw" : c.is_double ? " is-dgw" : "";
          const badge = c.is_blank
            ? `<span class="gw-tag gw-tag-bgw">BGW</span>`
            : c.is_double
            ? `<span class="gw-tag gw-tag-dgw">DGW</span>`
            : "";
          const pct = (v) => Math.round(Number(v) * 100);
          const wdl = (c.fixtures || []).filter((f) => f.win_prob != null);
          const wdlHtml = wdl
            .map((f) => `<div class="fdr-wdl"><span class="w">${pct(f.win_prob)}</span>·<span class="d">${pct(f.draw_prob)}</span>·<span class="l">${pct(f.loss_prob)}</span></div>`)
            .join("");
          const wdlTitle = wdl
            .map((f) => `${f.label}: ชนะ ${pct(f.win_prob)}% • เสมอ ${pct(f.draw_prob)}% • แพ้ ${pct(f.loss_prob)}% • คลีนชีต ${pct(f.cs_prob)}%`)
            .join("\n");
          const titleTxt = c.is_blank ? "Blank GW: ไม่มีแข่ง" : `FDR ${val}${c.is_double ? " (Double GW: 2 นัด)" : ""}${wdlTitle ? `\n${wdlTitle}` : ""}`;
          return `<td class="fdr-cell ${cls}${extra}" title="${titleTxt}">${c.label}${wdlHtml}${badge ? `<div class="gw-tags">${badge}</div>` : ""}</td>`;
        })
        .join("");

      return `
        <tr>
          <td><button type="button" class="fdr-team-btn" data-team-id="${t.team_id}" data-team-name="${t.name}" title="ดูนักเตะคุ้มค่าของทีมนี้"><strong>${t.short_name}</strong> <span class="muted">${t.name}</span> <span class="fdr-team-go">›</span></button></td>
          <td><strong>${avgVal.toFixed(2)}</strong></td>
          ${cellsHtml}
        </tr>`;
    })
    .join("");
}

// Shooting stats loader + name matcher live in app.js (shared with the scout table)
let compareSeq = 0;
// Last compare response, reused when the lookback window changes (no extra API call).
let compareLast = null;
// Selected lookback window: 'rolling' (model rolling stats), 'all' (full season), or a number N (1..38).
let compareWindow = 'rolling';
function clearComparison() {
  ++compareSeq;
  $("#compareResult")?.classList.add("hidden");
  $("#compareStatus")?.classList.add("hidden");
}
for (const sel of ["#cmpSearch1", "#cmpSearch2"]) $(sel)?.addEventListener("input", clearComparison);
async function runCompare() {
  clearComparison();
  const seq = compareSeq;
  const id1 = resolveCompareInputId($("#cmpSearch1"));
  const id2 = resolveCompareInputId($("#cmpSearch2"));
  if (!id1 || !id2) return; // auto-compare runs once both players are picked
  if (id1 === id2) {
    showError("กรุณาเลือกนักเตะคนละ 2 คน (ห้ามเลือกคนเดียวกันครับ)");
    return;
  }
  showError("");
  try {
    const status = $("#compareStatus");
    status.textContent = "กำลังเทียบสถิตินักเตะ…";
    status.classList.remove("hidden");
    const hz = Math.max(1, Math.min(7, Number($("#cmpHorizonSelect")?.value) || 6));
    const [res, shootData] = await Promise.all([cachedApiGet(`/api/compare?id1=${id1}&id2=${id2}&horizon=${hz}&mw=${encodeURIComponent(getModelWeightsParam())}`, 60_000), loadShootingStats()]);
    if (seq !== compareSeq) return;
    compareLast = { res, shootData, hz };
    renderCompareResult();
  } catch (err) {
    if (seq !== compareSeq) return;
    const status = $("#compareStatus");
    status.textContent = "โหลดผลเปรียบเทียบไม่สำเร็จ ";
    const retry = document.createElement("button");
    retry.type = "button";
    retry.className = "btn btn-secondary btn-sm";
    retry.textContent = "ลองอีกครั้ง";
    retry.onclick = runCompare;
    status.appendChild(retry);
  } finally {
    if (seq === compareSeq && !$("#compareStatus button")) $("#compareStatus")?.classList.add("hidden");
  }
}

// ---- Lookback window helpers for the 1v1 compare page ----

// Sum totals + per-90 rates over the selected GW window from a player's gw_history.
// maxGw is shared across both players (per requirement): for window N, keep rows where
// maxGw - N < gw <= maxGw; for 'all', keep every row.
function cmpWindowStats(p, window, maxGw) {
  const hist = Array.isArray(p.gw_history) ? p.gw_history : [];
  if (!hist.length || !maxGw) return null;
  let rows;
  if (window === "all") {
    rows = hist;
  } else {
    const N = Math.max(1, Math.min(38, Number(window) || 0));
    rows = hist.filter((h) => h.gw > maxGw - N && h.gw <= maxGw);
  }
  const t = { minutes: 0, xg: 0, xa: 0, xgi: 0, goals: 0, assists: 0, points: 0, defcon: 0 };
  for (const h of rows) {
    t.minutes += h.minutes;
    t.xg += h.xg;
    t.xa += h.xa;
    t.xgi += h.xgi;
    t.goals += h.goals;
    t.assists += h.assists;
    t.points += h.points;
    t.defcon += h.defcon;
  }
  const p90 = (v) => (t.minutes > 0 ? v / t.minutes * 90 : null);
  return { rows, totals: t, p90: { xgi: p90(t.xgi), xg: p90(t.xg), xa: p90(t.xa), defcon: p90(t.defcon) } };
}

const round3 = (v) => Math.round((v || 0) * 1000) / 1000;

// Render the compare result using the cached response + current lookback window (no extra API call).
function renderCompareResult() {
  const cached = compareLast;
  if (!cached) return;
  const { res, shootData, hz } = cached;
  const p1 = res.player1;
  const p2 = res.player2;
  const window = compareWindow;
  const usedHz = Number(res.horizon || hz);
  const s1 = matchShooting(shootData, p1) || {}, s2 = matchShooting(shootData, p2) || {};
  const ppm = (p) => Number(p.horizon_xpts) / Math.max(3.5, Number(p.now_cost) / 10);
  const num = (v) => (v === null || v === undefined || Number.isNaN(Number(v)) ? null : Number(v));

  // Shared max GW across both players' gw_history (per requirement).
  const allGw = [...(p1.gw_history || []), ...(p2.gw_history || [])].map((h) => h.gw).filter((g) => g);
  const sharedMaxGw = allGw.length ? Math.max(...allGw) : 0;

  const st1 = window === "rolling" ? null : cmpWindowStats(p1, window, sharedMaxGw);
  const st2 = window === "rolling" ? null : cmpWindowStats(p2, window, sharedMaxGw);

  const attackingRows = window === "rolling"
    ? [
      ["xGI / 90", p1.rolling?.rolling_xgi90, p2.rolling?.rolling_xgi90, 2],
      ["xG / 90", p1.rolling?.rolling_xg90, p2.rolling?.rolling_xg90, 2],
      ["xA / 90", p1.rolling?.rolling_xa90, p2.rolling?.rolling_xa90, 2],
      ["โอกาสยิง / 90 (Shots)", s1.shots_per90, s2.shots_per90, 2],
      ["ยิงตรงกรอบ / 90 (SoT)", s1.sot_per90, s2.sot_per90, 2],
      ["จ่ายสร้างโอกาส / 90 (Key Passes)", s1.key_passes_per90, s2.key_passes_per90, 2],
    ]
    : [
      ["xGI / 90", st1?.p90.xgi ?? null, st2?.p90.xgi ?? null, 2],
      ["xG / 90", st1?.p90.xg ?? null, st2?.p90.xg ?? null, 2],
      ["xA / 90", st1?.p90.xa ?? null, st2?.p90.xa ?? null, 2],
      [`โอกาสยิง / 90 (Shots) (ทั้งฤดูกาล)`, s1.shots_per90, s2.shots_per90, 2],
      [`ยิงตรงกรอบ / 90 (SoT) (ทั้งฤดูกาล)`, s1.sot_per90, s2.sot_per90, 2],
      [`จ่ายสร้างโอกาส / 90 (Key Passes) (ทั้งฤดูกาล)`, s1.key_passes_per90, s2.key_passes_per90, 2],
      ["xGI รวม", st1?.totals.xgi != null ? round3(st1.totals.xgi) : null, st2?.totals.xgi != null ? round3(st2.totals.xgi) : null, 3],
      ["xG รวม", st1?.totals.xg != null ? round3(st1.totals.xg) : null, st2?.totals.xg != null ? round3(st2.totals.xg) : null, 3],
      ["xA รวม", st1?.totals.xa != null ? round3(st1.totals.xa) : null, st2?.totals.xa != null ? round3(st2.totals.xa) : null, 3],
      ["ประตู + แอสซิสต์ (G+A)", st1?.totals.goals != null ? st1.totals.goals + st1.totals.assists : null, st2?.totals.goals != null ? st2.totals.goals + st2.totals.assists : null, 0],
      ["แต้มรวม (Pts)", st1?.totals.points != null ? st1.totals.points : null, st2?.totals.points != null ? st2.totals.points : null, 0],
      ["นาทีลงเล่น", st1?.totals.minutes != null ? st1.totals.minutes : null, st2?.totals.minutes != null ? st2.totals.minutes : null, 0],
    ];

  const attackingTitle = window === "rolling"
    ? "สถิติเกมรุก (ต่อ 90 นาที)"
    : window === "all"
      ? "สถิติเกมรุก (ทั้งฤดูกาล)"
      : `สถิติเกมรุก (${window} GW หลัง: GW${Math.max(1, sharedMaxGw - Number(window) + 1)}–GW${sharedMaxGw || 0})`;

  const defconValue1 = window === "rolling" ? (p1.rolling?.rolling_defcon90 ?? null) : (st1?.p90.defcon ?? null);
  const defconValue2 = window === "rolling" ? (p2.rolling?.rolling_defcon90 ?? null) : (st2?.p90.defcon ?? null);

  // [label, valueA, valueB, decimals, suffix, higherIsBetter]
  const groups = [
    ["คาดการณ์ & ความคุ้มค่า", [
      ["xPts นัดถัดไป", p1.next_gw_xpts, p2.next_gw_xpts, 2],
      [`xPts รวม ${usedHz} นัด`, p1.horizon_xpts, p2.horizon_xpts, 2],
      ["ความคุ้มค่า (xPts / £1m)", ppm(p1), ppm(p2), 2],
      ["ลุ้น 10+ แต้ม P(10+)", p1.next_gw_range?.p_ge10, p2.next_gw_range?.p_ge10, 1, "%"],
      ["เสี่ยงบอด ≤2 แต้ม P(blank)", p1.next_gw_range?.p_blank, p2.next_gw_range?.p_blank, 1, "%", false],
    ]],
    [attackingTitle, attackingRows],
    ["เกมรับ & โอกาสลงสนาม", [
      ["ช่วยเกมรับ (DefCon/90)", defconValue1, defconValue2, 1],
      ["ลุ้นแต้ม DC นัดหน้า", p1.dc_prob != null ? p1.dc_prob * 100 : null, p2.dc_prob != null ? p2.dc_prob * 100 : null, 0, "%"],
      ["โอกาสลง 60+ นาที (p_60)", p1.p_60 != null ? p1.p_60 * 100 : null, p2.p_60 != null ? p2.p_60 * 100 : null, 0, "%"],
      ["เวลาลงเล่นคาดหวัง", p1.next_gw_xmins, p2.next_gw_xmins, 0, " นาที"],
      ["ยอดถือครอง (%)", p1.selected_by_percent, p2.selected_by_percent, 1, "%"],
    ]],
  ];

  const row = ([label, ra, rb, d, suf = "", higherIsBetter = true]) => {
    const a = num(ra), b = num(rb);
    const fmt = (v) => (v === null ? `<span class="h2h-na" title="ยังไม่มีข้อมูลนี้">—</span>` : `${v.toFixed(d)}${suf}`);
    const both = a !== null && b !== null;
    const winA = both && (higherIsBetter ? a > b : a < b);
    const winB = both && (higherIsBetter ? b > a : b < a);
    const tot = both ? Math.abs(a) + Math.abs(b) : 0;
    const wa = tot > 0 ? (Math.abs(a) / tot) * 100 : 0, wb = tot > 0 ? (Math.abs(b) / tot) * 100 : 0;
    return `<div class="h2h-row">
      <div class="h2h-val h2h-a${winA ? " win" : ""}">${fmt(a)}</div>
      <div class="h2h-label">${label}</div>
      <div class="h2h-val h2h-b${winB ? " win" : ""}">${fmt(b)}</div>
      ${both ? `<div class="h2h-bar"><span class="h2h-bar-a${winA ? " win" : ""}" style="width:${wa.toFixed(1)}%"></span><span class="h2h-bar-b${winB ? " win" : ""}" style="width:${wb.toFixed(1)}%"></span></div>` : ""}
    </div>`;
  };
  const fdrCls = (f) => (f.is_blank ? "blank" : f.fdr <= 2.4 ? "e1" : f.fdr <= 2.9 ? "e2" : f.fdr <= 3.4 ? "e3" : f.fdr <= 3.9 ? "e4" : "e5");
  const pills = (p) =>
    (p.upcoming_fixtures || []).slice(0, 5).map((f) => `<span class="h2h-fx h2h-fx-${fdrCls(f)}" title="GW${f.gw} • FDR ${Number(f.fdr || 0).toFixed(1)}">${f.label || "ว่าง"}</span>`).join("") || `<span class="muted">—</span>`;
  const head = (p, side) => `<div class="h2h-player h2h-${side}${res.winner_id === p.id ? " win" : ""}">
      <strong>${escHtml(p.web_name)}</strong><span class="muted">${escHtml(p.team_short)} • ${escHtml(p.pos_name)} • ${fmtCost(p.now_cost)}</span></div>`;
  const box = $("#compareResult");
  box.classList.remove("hidden");
  const customVal = Number.isInteger(window) ? window : "";
  box.innerHTML = `
    <div class="verdict-box">🏆 ${res.verdict}</div>
    <details class="compact-analysis cmp-history">
    <summary>ช่วงสถิติย้อนหลัง · ${window === "rolling" ? "โมเดล Rolling" : window === "all" ? "ทั้งฤดูกาล" : `${window} GW`}</summary>
    <div class="cmp-window-bar">
      <span class="cmp-window-label">ช่วงสถิติย้อนหลัง:</span>
      <button type="button" class="cmp-win-btn${window === "rolling" ? " active" : ""}" data-cmp-win="rolling">โมเดล (Rolling)</button>
      <button type="button" class="cmp-win-btn${window === 3 ? " active" : ""}" data-cmp-win="3">3 GW</button>
      <button type="button" class="cmp-win-btn${window === 5 ? " active" : ""}" data-cmp-win="5">5 GW</button>
      <button type="button" class="cmp-win-btn${window === 10 ? " active" : ""}" data-cmp-win="10">10 GW</button>
      <button type="button" class="cmp-win-btn${window === "all" ? " active" : ""}" data-cmp-win="all">ทั้งฤดูกาล</button>
      <span class="cmp-win-custom">กี่ GW <input type="number" id="cmpCustomGw" min="1" max="38" placeholder="กี่ GW" value="${customVal}"></span>
    </div></details>
    <div class="h2h">
      <div class="h2h-heads">${head(p1, "a")}<span class="h2h-vs">VS</span>${head(p2, "b")}</div>
      ${groups.map(([title, rows]) => `<div class="h2h-group"><div class="h2h-group-title">${title}</div>${rows.map(row).join("")}</div>`).join("")}
      <div class="h2h-group"><div class="h2h-group-title">5 นัดถัดไป</div>
        <div class="h2h-fx-row"><div class="h2h-fx-list h2h-a">${pills(p1)}</div><div class="h2h-fx-list h2h-b">${pills(p2)}</div></div></div>
      <p class="muted h2h-note">ค่าที่ดีกว่าเป็นสีเขียว • ${shootData ? `Shots/SoT/Key Passes จาก ${({ fbref: "FBref", sofascore: "Sofascore", understat_fallback: "Understat" })[shootData.source] || String(shootData.source).replace(/\+/g, " + ").replace(/\b\w/g, (c) => c.toUpperCase())} (อัปเดต ${new Date(shootData.updated_at).toLocaleString("th-TH", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })})` : "สถิติยิงยังไม่มีข้อมูล"} • — = ไม่มีข้อมูล หรือลงเล่นไม่ถึง 90 นาที</p>
    </div>`;
  wireCompareWindowControls();
}

function wireCompareWindowControls() {
  const box = $("#compareResult");
  if (!box) return;
  box.querySelectorAll(".cmp-win-btn").forEach((btn) => {
    btn.onclick = () => {
      const v = btn.dataset.cmpWin;
      compareWindow = v === "all" ? "all" : (v === "rolling" ? "rolling" : Number(v));
      renderCompareResult();
    };
  });
  const inp = $("#cmpCustomGw");
  if (inp) {
    inp.oninput = () => {
      const v = Number(inp.value);
      if (v >= 1 && v <= 38) {
        compareWindow = v;
        renderCompareResult();
      }
    };
  }
}

$("#cmpHorizonSelect")?.addEventListener("change", () => {
  if (resolveCompareInputId($("#cmpSearch1")) && resolveCompareInputId($("#cmpSearch2"))) {
    runCompare();
  }
});

// Click a team in the FDR table -> its best-value players (by xPts per £m over the horizon)
let fdrTeamSeq = 0;
async function showFdrTeamPlayers(teamId, teamName) {
  const table = $("#fdrTable");
  if (!table) return;
  let panel = $("#fdrTeamPanel");
  if (!panel) {
    panel = document.createElement("div");
    panel.id = "fdrTeamPanel";
    panel.className = "fdr-team-panel mt-12";
    table.closest(".table-wrap")?.insertAdjacentElement("beforebegin", panel);
  }
  $$("#fdrTable .fdr-team-btn").forEach((b) => b.classList.toggle("active", Number(b.dataset.teamId) === teamId));
  panel.innerHTML = `<span class="muted">⏳ กำลังหานักเตะคุ้มค่าของ ${teamName}...</span>`;
  const seq = ++fdrTeamSeq;
  try {
    const res = await apiGet(`/api/players?team=${teamId}&sort=value&limit=8&mw=${encodeURIComponent(getModelWeightsParam())}`);
    if (seq !== fdrTeamSeq) return;
    const rows = (res.players || [])
      .map(
        (p, i) => `<tr>
          <td>${i + 1}</td>
          <td><span class="pos-pill pos-${p.pos}">${escHtml(p.pos_name)}</span> <strong>${escHtml(p.web_name)}</strong>${p.status && p.status !== "a" ? ` <span title="${p.news || ""}">⚠️</span>` : ""}</td>
          <td>${fmtCost(p.now_cost)}</td>
          <td><strong>${Number(p.horizon_xpts).toFixed(1)}</strong></td>
          <td>${Number(p.pts_per_m).toFixed(2)}</td>
          <td>${Number(p.selected_by_percent).toFixed(1)}%</td>
        </tr>`
      )
      .join("");
    panel.innerHTML = `
      <div class="fdr-team-panel-head">
        <strong>💎 นักเตะคุ้มค่าของ ${teamName}</strong>
        <button type="button" class="btn btn-secondary btn-sm" id="fdrTeamPanelClose">✕</button>
      </div>
      <div class="table-wrap mt-8"><table class="data-table compact">
        <thead><tr><th>#</th><th>นักเตะ</th><th>ราคา</th><th>xPts 6 GW</th><th>xPts/£m</th><th>EO</th></tr></thead>
        <tbody>${rows || `<tr><td colspan="6" class="muted">ไม่มีข้อมูล</td></tr>`}</tbody>
      </table></div>`;
    $("#fdrTeamPanelClose")?.addEventListener("click", () => {
      panel.remove();
      $$("#fdrTable .fdr-team-btn").forEach((b) => b.classList.remove("active"));
    });
  } catch (err) {
    if (seq === fdrTeamSeq) panel.innerHTML = `<span class="muted">โหลดไม่สำเร็จ: ${escHtml(err.message)}</span>`;
  }
}

$("#fdrTable")?.addEventListener("click", (e) => {
  const btn = e.target.closest?.(".fdr-team-btn");
  if (btn) showFdrTeamPlayers(Number(btn.dataset.teamId), btn.dataset.teamName);
});

// ==================== Phase 2: Swing Radar / Rotation Pairs / Captain Matrix sub-tabs ====================
let fxSub = "fdr";
let fxPos = "DEF";
let fxHz = 6;
let fxRotationCache = null; // {pos, hz, data}

function escAttr(s) { return String(s ?? "").replace(/"/g, "&quot;"); }

// Public: activate a fixtures sub-tab (fdr / swing / rotation / captain), called by the router and by buttons.
async function activateFxSub(sub) {
  if (!["fdr", "swing", "rotation", "captain"].includes(sub)) sub = "fdr";
  fxSub = sub;
  const isFdr = sub === "fdr";
  const isRot = sub === "rotation";
  $("#fxRotationControls")?.classList.toggle("hidden", !isRot);
  for (const id of ["marketOddsBoardCard", "dgwBgwRadarCard", "clubXgCard", "teamStrengthCard", "fixtureSwingBox", "fixturePivotRadar", "bdgwSeasonStrip"]) {
    const el = $(id);
    if (el) el.classList.toggle("hidden", !isFdr);
  }
  if (isFdr) {
    window.ensureFixturesLoaded("fdr");
    return;
  }
  if (!fxRotationCache || fxRotationCache.pos !== fxPos || fxRotationCache.hz !== fxHz) {
    fxRotationCache = null;
  }
  const data = fxRotationCache?.data || await loadRotationData(fxPos, fxHz);
  if (data) renderActiveSub(sub, data);
}

async function loadRotationData(pos, hz) {
  try {
    const data = await cachedApiGet(`/api/rotation-pairs?pos=${encodeURIComponent(pos)}&horizon=${hz}`, 60_000);
    fxRotationCache = { pos, hz, data };
    return data;
  } catch (err) {
    showError("โหลดข้อมูลคู่สลับและกัปตันไม่สำเร็จ: " + err.message);
    return null;
  }
}

function renderActiveSub(sub, data) {
  if (sub === "swing") renderSwingRadar(data?.swing_radar);
  else if (sub === "rotation") renderRotationPairs(data?.rotation_pairs, data?.pos, data?.horizon);
  else if (sub === "captain") renderCaptainMatrix(data?.captain_matrix);
}

function loadPlayerCompare(playerId, playerName) {
  const inp = $("#cmpSearch1");
  if (inp) {
    inp.value = playerName;
    inp.dataset.playerId = String(playerId);
  }
  if (typeof window.switchToTab === "function") window.switchToTab("compare");
  runCompare();
}

function fdrPickCls(f) {
  const fdr = Number(f || 0);
  return fdr <= 2.4 ? "f1" : fdr <= 2.9 ? "f2" : fdr <= 3.4 ? "f3" : fdr <= 3.9 ? "f4" : "f5";
}

function renderSwingRadar(radar) {
  const box = $("#swingRadarCard");
  if (!box) return;
  const buys = Array.isArray(radar?.buy_windows) ? radar.buy_windows : [];
  const sells = Array.isArray(radar?.sell_windows) ? radar.sell_windows : [];
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  if (!buys.length && !sells.length) {
    box.classList.remove("hidden");
    box.innerHTML = `<div class="fx-empty"><span class="muted">ยังไม่พบหน้าต่างซื้อ/ขายในช่วงโปรแกรมนี้ (window ${Number(radar?.window || 4)} GW)</span></div>`;
    return;
  }
  const section = (title, items, kind) => {
    const rows = items.slice(0, 4).map((w) => {
      const names = (w.top_players || []).map((p) => {
        const pressed = state.watchlist.has(p.id) ? " true" : "";
        return `<div class="fx-key-card">
          <div class="fx-key-head">
            <span class="pos-pill pos-${p.pos}">${esc(p.pos_name || "")}</span>
            <span class="fx-key-cost">£${(Number(p.now_cost || 0) / 10).toFixed(1)}</span>
            <span class="fx-key-xpts">xPts ${Number(p.xpts || 0).toFixed(1)}</span>
            <span class="fx-key-eo">EO ${Number(p.selected_by_percent || 0).toFixed(1)}%</span>
          </div>
          <strong class="fx-key-name">${esc(p.web_name)}</strong>
          <div class="fx-key-actions">
            <button type="button" class="fx-act fx-act-compare" data-pid="${p.id}" data-name="${escAttr(p.web_name)}" title="เทียบ 1v1 กับนักเตะอื่นในแท็บเทียบ">เทียบ 1v1</button>
            <button type="button" class="fx-act fx-act-watch${pressed ? " is-on" : ""}" data-pid="${p.id}" aria-pressed="${state.watchlist.has(p.id)}" title="${state.watchlist.has(p.id) ? "ลบออกจาก Watchlist" : "เพิ่มลง Watchlist"}">⭐ ${state.watchlist.has(p.id) ? "ลบจาก Watchlist" : "เพิ่มลง Watchlist"}</button>
          </div>
        </div>`;
      }).join("");
      return `<div class="fx-key-group">
        <div class="fx-key-head"><span class="fx-key-name">${esc(w.short_name)}</span> <span class="muted ui-fs-11">GW${kind === "buy" ? w.entry_gw : w.exit_gw}–${w.run_end_gw}</span></div>
        <span class="fx-kind-chip ${kind === "buy" ? "is-buy" : "is-sell"}">${kind === "buy" ? "🟢 ซื้อ" : "🔴 ขาย"}</span>
        <span class="fx-kind-fdr">${Number(w.before_fdr).toFixed(1)} ➔ ${Number(w.after_fdr).toFixed(1)} swing ${Number(w.swing).toFixed(1)}</span>
        ${rows}
      </div>`;
    });
  };

  box.classList.remove("hidden");
  box.innerHTML = `
    <div class="section-toolbar">
      <h2 class="ui-no-margin">📡 เรดาร์ตารางพลิก (Buy/Sell Window)</h2>
      <span class="muted ui-fs-115">ทีมที่โปรแกรมกำลังพลิกเข้าหน้าต่างซื้อ (ง่ายขึ้น) และหน้าต่างขาย (ยากขึ้น) พร้อมนักเตะสำคัญ 2–3 คนต่อทีม</span>
    </div>
    <div class="fx-radar-cols">
      ${section("ซื้อ", buys, "buy")}
      ${section("ขาย", sells, "sell")}
    </div>`;
  wireSwingCardActions();
}

function wireSwingCardActions() {
  const root = $("#tab-fixtures");
  if (!root || root.dataset.fxActionsWired) return;
  root.dataset.fxActionsWired = "1";
  root.addEventListener("click", (e) => {
    const cmp = e.target.closest(".fx-act-compare");
    if (cmp) {
      loadPlayerCompare(cmp.dataset.pid, cmp.dataset.name);
      return;
    }
    const w = e.target.closest(".fx-act-watch");
    if (w) {
      const pid = Number(w.dataset.pid);
      toggleWatchlist(pid);
      const on = state.watchlist.has(pid);
      w.classList.toggle("is-on", on);
      w.setAttribute("aria-pressed", String(on));
      w.textContent = `⭐ ${on ? "ลบจาก Watchlist" : "เพิ่มลง Watchlist"}`;
      w.setAttribute("title", on ? "ลบออกจาก Watchlist" : "เพิ่มลง Watchlist");
    }
  });
}

function renderRotationPairs(pairs, pos, hz) {
  const box = $("#rotationPairsCard");
  if (!box) return;
  const pairList = Array.isArray(pairs) ? pairs : [];
  const gws = (fxRotationCache?.data?.gws || []).map(String);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  if (!pairList.length) {
    box.classList.remove("hidden");
    box.innerHTML = `<div class="fx-empty"><span class="muted">ยังไม่พบคู่หมุนเวียนสำหรับตำแหน่ง ${esc(pos)} ช่วง ${esc(String(hz))} GW</span></div>`;
    return;
  }
  const rows = pairList.map((p) => {
    const picks = Array.isArray(p.picks) ? p.picks : [];
    const cells = picks.map((pk) => {
      if (pk.blank) return `<td class="fx-pick-cell is-blank"><span class="muted">ว่าง</span></td>`;
      const sideCls = pk.pick === "team_a" ? "pick-a" : "pick-b";
      return `<td class="fx-pick-cell ${sideCls}">
        <strong>${esc(pk.short_name || "-")}</strong> <span class="muted">${pk.home ? "H" : "A"} ${esc(pk.opponent || "-")}</span>
        <span class="fx-pick-fdr ${fdrPickCls(pk.fdr)}">${Number(pk.fdr).toFixed(1)}</span>
      </td>`;
    }).join("");
    return `<tr>
      <td><strong>${esc(p.team_a.short_name)}</strong> ⇄ <strong>${esc(p.team_b.short_name)}</strong> <span class="muted ui-fs-11">(${esc(p.pos)})</span></td>
      ${cells}
      <td class="fx-avg"><strong class="${Number(p.avg_fdr) <= 2.85 ? "gain-pos" : "gain-neg"}">${Number(p.avg_fdr).toFixed(2)}</strong></td>
    </tr>`;
  }).join("");
  const gh = gws.map((g) => `<th>GW${g}</th>`).join("");
  box.classList.remove("hidden");
  box.innerHTML = `
    <div class="section-toolbar">
      <h2 class="ui-no-margin">🔄 จัดคู่สลับลง (Rotation Pairs)</h2>
      <span class="muted ui-fs-115">หมุนเวียนระหว่าง 2 สโมสร เลือกข้างที่โปรแกรมง่ายกว่าในแต่ละ GW (ตำแหน่ง ${esc(pos)} • มองล่วงหน้า ${esc(String(hz))} GW)</span>
    </div>
    <div class="table-wrap mt-8">
      <table class="data-table compact">
        <thead><tr><th>คู่หมุนเวียน</th>${gh}<th>FDR เฉลี่ย</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
      <p class="muted ui-fs-115 mt-6">คู่ที่ FDR เฉลี่ยต่ำสุด = สลับลงข้างไหนก็ได้เปรียบ • สีเขียว = โปรแกรมง่าย (FDR ≤2.9) • สีแดง = โปรแกรมยาก</p>
    </div>`;
}

function renderCaptainMatrix(matrix) {
  const box = $("#captainMatrixCard");
  if (!box) return;
  const pairs = Array.isArray(matrix?.pairs) ? matrix.pairs : [];
  const gws = Array.isArray(matrix?.gws) ? matrix.gws : [];
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  if (!pairs.length) {
    box.classList.remove("hidden");
    box.innerHTML = `<div class="fx-empty"><span class="muted">ยังไม่พบคู่กัปตันแนะนำสำหรับ 6 GW ข้างหน้า</span></div>`;
    return;
  }
  const cards = pairs.map((pair) => {
    const picksHtml = Array.isArray(pair.gw_picks) ? pair.gw_picks.map((x) => {
      const cls = fdrPickCls(x.fdr);
      return `<span class="fx-cap-gw ${cls}">${esc(x.web_name)} <span class="muted">GW${x.gw} ${Number(x.xpts).toFixed(1)} (FDR ${Number(x.fdr).toFixed(1)})</span></span>`;
    }).join("") : `<span class="muted">—</span>`;
    const pl = pair.players || [];
    return `<div class="fx-cap-card">
      <div class="fx-cap-head">
        <div>
          <div style="display:flex;align-items:baseline;gap:6px;flex-wrap:wrap;">
            <strong>${esc(pl[0]?.web_name || "-")}</strong> <span class="pos-pill pos-${pl[0]?.pos || 3}">${esc(pl[0]?.pos_name || "")}</span>
            <span class="muted ui-fs-11">⇄</span>
            <strong>${esc(pl[1]?.web_name || "-")}</strong> <span class="pos-pill pos-${pl[1]?.pos || 3}">${esc(pl[1]?.pos_name || "")}</span>
          </div>
          <div class="muted ui-fs-11">${esc(pl[0]?.team_short || "")} £${(Number(pl[0]?.now_cost || 0) / 10).toFixed(1)} · ${esc(pl[1]?.team_short || "")} £${(Number(pl[1]?.now_cost || 0) / 10).toFixed(1)}</div>
        </div>
        <div class="fx-cap-total">${Number(pair.total_xpts || 0).toFixed(1)} xPts / ${pair.horizon || 6} GW</div>
      </div>
      <div class="fx-cap-gws">${picksHtml}</div>
      ${pair.combo_note ? `<p class="fx-cap-note">💡 ${esc(pair.combo_note)}</p>` : ""}
    </div>`;
  }).join("");
  box.classList.remove("hidden");
  box.innerHTML = `
    <div class="section-toolbar">
      <h2 class="ui-no-margin">🧢 กัปตัน 6 GW (Captain Matrix)</h2>
      <span class="muted ui-fs-115">คู่กัปตันหมุนเวียนที่ทำแต้มคาดหวังรวมสูงสุด • กัปตันรายวันเลือกคนที่ xPts สูงกว่าในแต่ละ GW</span>
    </div>
    <div class="fx-cap-grid mt-8">${cards}</div>`;
}

function wireFxControls() {
  $$("#fxRotationControls .pill-btn").forEach((b) => {
    b.addEventListener("click", () => {
      const group = b.dataset.pos ? "#fxRotationControls [data-pos]" : "#fxRotationControls [data-hz]";
      $$(group).forEach((x) => x.classList.toggle("active", x === b));
      fxPos = b.dataset.pos || fxPos;
      fxHz = b.dataset.hz ? Number(b.dataset.hz) : fxHz;
      if (fxSub === "rotation") {
        fxRotationCache = null;
        loadRotationData(fxPos, fxHz).then((d) => d && renderRotationPairs(d.rotation_pairs, d.pos, d.horizon));
      } else if (fxSub !== "fdr") {
        fxRotationCache = null;
        loadRotationData(fxPos, fxHz).then((d) => d && renderActiveSub(fxSub, d));
      }
    });
  });
  $$("#tab-fixtures .sub-tab-btn").forEach((b) => {
    b.addEventListener("click", () => {
      window.switchToTab("fixtures", true, b.dataset.fxSub);
      activateFxSub(b.dataset.fxSub);
    });
  });
}

// Keep FDR-table render scoped to the active sub-tab when entering the fixtures tab.
const _origEnsureFixturesLoaded = window.ensureFixturesLoaded;
window.ensureFixturesLoaded = async function (sub) {
  if (fixturesLoadedOnce && state.fixturesData) {
    if (sub === "fdr" || !sub) renderFdrTable();
    renderTeamStrength();
    return;
  }
  fixturesLoadedOnce = true;
  try {
    const horizon = Math.max(24, Number(state.fdrHorizon || 6));
    state.fixturesData = await apiGet(`/api/fixtures?horizon=${horizon}`);
    if (sub === "fdr" || !sub) {
      populateFdrGwSelects(state.fixturesData);
      renderFdrTable();
    }
    renderBdgwSeasonStrip(state.fixturesData);
    renderTeamStrength();
    if ($("#tab-scout.active #sc-sub-form.active")) renderFormFixtureMatrix();
    renderBiasGrid();
  } catch (err) {
    fixturesLoadedOnce = false;
    showError(err.message);
  }
};

// Team strength scatter: x = goals conceded per game (reversed: right = better defence), y = goals scored per game
let tsSelected = null;
function renderTeamStrength() {
  const box = $("#tsChart");
  const teams = (state.fixturesData?.teams || []).filter((t) => t.atk_rating && t.def_rating);
  if (!box || !teams.length) return;
  const mine = new Set(
    [...(state.teamData?.lineup?.starters || []), ...(state.teamData?.lineup?.bench || [])].map((p) => Number(p.team_id))
  );
  const atk = teams.map((t) => t.atk_rating);
  const def = teams.map((t) => t.def_rating);
  const pad = 0.08;
  const aMin = Math.min(...atk) - pad, aMax = Math.max(...atk) + pad;
  const dMin = Math.min(...def) - pad, dMax = Math.max(...def) + pad;
  const W = 600, H = 420, L = 34, R = 14, T = 16, B = 40;
  const x = (d) => L + ((dMax - d) / (dMax - dMin)) * (W - L - R);
  const y = (a) => T + ((aMax - a) / (aMax - aMin)) * (H - T - B);
  const avgA = atk.reduce((s, v) => s + v, 0) / atk.length;
  const avgD = def.reduce((s, v) => s + v, 0) / def.length;
  const sel = $("#tsTeamSelect");
  if (sel && !sel.options.length) {
    sel.innerHTML = [...teams].sort((a, b) => a.short_name.localeCompare(b.short_name)).map((t) => `<option value="${t.team_id}">${t.short_name}</option>`).join("");
    sel.addEventListener("change", () => {
      tsSelected = Number(sel.value);
      renderTeamStrength();
    });
  }
  if (!tsSelected) tsSelected = Number([...mine][0] || teams[0].team_id);
  if (sel) sel.value = String(tsSelected);
  const cur = teams.find((t) => Number(t.team_id) === tsSelected) || teams[0];
  const info = $("#tsInfo");
  if (info) info.innerHTML = `<b>${cur.name}</b> · ⚽ ยิง <b>${cur.atk_rating.toFixed(2)}</b>/นัด · เสีย <b>${cur.def_rating.toFixed(2)}</b>/นัด`;
  const labels = [...teams]
    .sort((a, b) => (Number(a.team_id) === tsSelected) - (Number(b.team_id) === tsSelected))
    .map((t) => {
      const kit = CLUB_KIT_COLORS[t.short_name] || { body: "#334155" };
      const light = LIGHT_KIT_TEAMS.has(t.short_name);
      const isSel = Number(t.team_id) === tsSelected;
      const own = mine.has(Number(t.team_id));
      const cx = x(t.def_rating), cy = y(t.atk_rating);
      const stroke = isSel ? "#f97316" : own ? "#10b981" : light ? "#cbd5e1" : "none";
      return `<g class="ts-team${isSel ? " is-sel" : ""}" data-tid="${t.team_id}" style="transform:translate(${cx.toFixed(1)}px,${cy.toFixed(1)}px)">
        <rect x="-21" y="-12" width="42" height="22" rx="3" fill="${kit.body}" stroke="${stroke}" stroke-width="${isSel || own ? 2.5 : 1}"/>
        <path d="M-4 10 L0 15 L4 10 Z" fill="${kit.body}"/>
        <text x="0" y="4" text-anchor="middle" fill="${light ? "#0f172a" : "#fff"}">${t.short_name}</text>
      </g>`;
    })
    .join("");
  // Grid every 0.1 goals (labels every 0.2)
  const tickVals = (lo, hi) => {
    const out = [];
    for (let v = Math.ceil(lo * 10) / 10; v <= hi + 1e-9; v = Math.round((v + 0.1) * 10) / 10) out.push(v);
    return out;
  };
  const major = (v) => Math.round(v * 10) % 2 === 0;
  const ticks =
    tickVals(aMin, aMax)
      .map((v) => `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}" class="ts-grid${major(v) ? " is-major" : ""}"/>` +
        (major(v) ? `<text x="${L - 4}" y="${y(v) + 4}" text-anchor="end" class="ts-axis">${v.toFixed(1)}</text>` : ""))
      .join("") +
    tickVals(dMin, dMax)
      .map((v) => `<line y1="${T}" y2="${H - B}" x1="${x(v)}" x2="${x(v)}" class="ts-grid${major(v) ? " is-major" : ""}"/>` +
        (major(v) ? `<text x="${x(v)}" y="${H - B + 14}" text-anchor="middle" class="ts-axis">${v.toFixed(1)}</text>` : ""))
      .join("");
  box.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="กราฟความแข็งแกร่งทีม บุกเทียบรับ">
    <line x1="${x(avgD)}" y1="${T}" x2="${x(avgD)}" y2="${H - B}" class="ts-avg"/>
    <line x1="${L}" y1="${y(avgA)}" x2="${W - R}" y2="${y(avgA)}" class="ts-avg"/>
    ${ticks}
    <text x="${(W + L) / 2}" y="${H - 8}" text-anchor="middle" class="ts-axis-title">เสียประตูน้อยลง →</text>
    <text x="${L + 30}" y="${T + 4}" class="ts-axis-title">↑ ยิงประตูได้มากขึ้น</text>
    ${labels}
  </svg>`;
  $$("#tsChart .ts-team").forEach((g) =>
    g.addEventListener("click", () => {
      tsSelected = Number(g.dataset.tid);
      renderTeamStrength();
    })
  );
}

  wireFxControls();

  window.FPLTabs = window.FPLTabs || {};
  window.FPLTabs.fixtures = {
    populateFdrGwSelects: populateFdrGwSelects,
    renderFdrTable: renderFdrTable,
    runCompare: runCompare,
    renderTeamStrength: renderTeamStrength,
    activateFxSub: activateFxSub,
    loadPlayerCompare: loadPlayerCompare,
  };
})();
