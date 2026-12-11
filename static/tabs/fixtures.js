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
  const tS = $("#fdrTagStart"), tE = $("#fdrTagEnd");
  if (tS) { tS.textContent = `GW${lo}`; tS.style.left = `${pct(lo)}%`; }
  if (tE) { tE.textContent = `GW${hi}`; tE.style.left = `${pct(hi)}%`; tE.hidden = hi === lo; }
  // when the thumbs meet, keep the one that can still move on top
  sIn.style.zIndex = lo >= last ? "5" : "4";
  eIn.style.zIndex = lo >= last ? "4" : "5";
  void first;
}

function renderFdrTable() {
  const data = state.fixturesData;
  if (!data) return;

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
    fdrHeading.textContent = `ตารางแข่ง GW${lo}${hi > lo ? `–GW${hi}` : ""} (${gws.length} นัด)`;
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
        return { short: t.short_name, diff: first2 - next4, next4 };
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
    swingBox.innerHTML =
      `<span class="fx-swing-l">🔄 Fixture Swing</span>` +
      (swings.length
        ? `<div class="fx-swing-row">${swings.map((s) => `<span class="fx-swing-pill" title="FDR เฉลี่ย 4 นัดถัดไป ${s.next4.toFixed(1)} (ง่ายขึ้นจาก 2 นัดแรก)"><b>${s.short}</b> <span class="num">${s.next4.toFixed(1)}</span></span>`).join("")}</div>`
        : `<span class="muted">ยังไม่มีทีมที่โปรแกรมเปลี่ยนจากยากเป็นง่ายในช่วงนี้</span>`) +
      bdgwHtml;
  }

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
          const titleTxt = c.is_blank ? "Blank GW: ไม่มีแข่ง" : `FDR ${val}${c.is_double ? " (Double GW: 2 นัด)" : ""}`;
          return `<td class="fdr-cell ${cls}${extra}" title="${titleTxt}">${c.label}${badge ? `<div class="gw-tags">${badge}</div>` : ""}</td>`;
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

// ---- Shooting stats (static/data/shooting_stats.json, refreshed twice a day by GitHub Actions) ----
// Read straight from the repo via CDN so new data shows without a Firebase redeploy; local copy as last resort.
const SHOOT_URLS = [
  "https://raw.githubusercontent.com/jonsnowth/fpl-mai-bias/main/static/data/shooting_stats.json",
  "https://cdn.jsdelivr.net/gh/jonsnowth/fpl-mai-bias@main/static/data/shooting_stats.json",
  "/data/shooting_stats.json",
];
let shootingPromise = null;
function loadShootingStats() {
  if (!shootingPromise) {
    shootingPromise = (async () => {
      for (const url of SHOOT_URLS) {
        try {
          const r = await fetch(url, { cache: "no-cache" });
          if (!r.ok) continue;
          const j = await r.json();
          if (Array.isArray(j?.players) && j.players.length) return j;
        } catch {
          // try the next source
        }
      }
      return null;
    })();
  }
  return shootingPromise;
}
const TRANSLIT = { ø: "o", Ø: "O", æ: "ae", Æ: "Ae", ß: "ss", ł: "l", Ł: "L", đ: "d", Đ: "D", ı: "i" };
const normName = (s) =>
  String(s || "")
    .replace(/[øØæÆßłŁđĐı]/g, (c) => TRANSLIT[c])
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[-.]/g, " ")
    .replace(/[^a-z0-9 ]+/g, "")
    .trim();
// FBref / Understat club names -> FPL short codes
const CLUB_SHORT = {
  arsenal: "ARS", "aston villa": "AVL", bournemouth: "BOU", brentford: "BRE", brighton: "BHA", "brighton and hove albion": "BHA", "brighton & hove albion": "BHA", "liverpool fc": "LIV",
  burnley: "BUR", chelsea: "CHE", "crystal palace": "CRY", everton: "EVE", fulham: "FUL", ipswich: "IPS", "ipswich town": "IPS",
  leeds: "LEE", "leeds united": "LEE", leicester: "LEI", "leicester city": "LEI", liverpool: "LIV", "luton town": "LUT",
  "manchester city": "MCI", "man city": "MCI", "manchester united": "MUN", "manchester utd": "MUN", "man utd": "MUN",
  "newcastle united": "NEW", "newcastle utd": "NEW", newcastle: "NEW", "nottingham forest": "NFO", "nottm forest": "NFO", "nott'm forest": "NFO",
  southampton: "SOU", sunderland: "SUN", "tottenham": "TOT", "tottenham hotspur": "TOT", spurs: "TOT", "west ham": "WHU", "west ham united": "WHU",
  wolves: "WOL", "wolverhampton wanderers": "WOL", coventry: "COV", "coventry city": "COV", "hull city": "HUL", hull: "HUL",
  "sheffield utd": "SHU", "sheffield united": "SHU", watford: "WAT", norwich: "NOR", "norwich city": "NOR", middlesbrough: "MID",
};
const clubShort = (t) => CLUB_SHORT[String(t || "").toLowerCase().replace(/^the /, "").trim()] || "";
function matchShooting(data, p) {
  if (!data || !p) return null;
  const rows = data.players;
  const full = normName(p.full_name), web = normName(p.web_name);
  const sameClub = (r) => !clubShort(r.team) || clubShort(r.team) === p.team_short;
  let hit = rows.find((r) => normName(r.name) === full) || rows.find((r) => normName(r.name) === web && sameClub(r));
  if (!hit) {
    // web_name is usually the surname: match a token of the source name, same club only
    const last = web.split(" ").pop();
    const cands = rows.filter((r) => clubShort(r.team) === p.team_short && normName(r.name).split(" ").includes(last));
    if (cands.length === 1) hit = cands[0];
  }
  return hit || null;
}

async function runCompare() {
  const id1 = parseDatalistPlayerId($("#cmpSearch1").value);
  const id2 = parseDatalistPlayerId($("#cmpSearch2").value);
  if (!id1 || !id2) return; // auto-compare runs once both players are picked
  if (id1 === id2) {
    showError("กรุณาเลือกนักเตะคนละ 2 คน (ห้ามเลือกคนเดียวกันครับ)");
    return;
  }
  showError("");
  try {
    showLoading("กำลังเปรียบเทียบสถิติ...");
    const res = await apiGet(`/api/compare?id1=${id1}&id2=${id2}&mw=${encodeURIComponent(getModelWeightsParam())}`);
    const p1 = res.player1;
    const p2 = res.player2;
    const shootData = await loadShootingStats();
    const s1 = matchShooting(shootData, p1) || {}, s2 = matchShooting(shootData, p2) || {};
    const ppm = (p) => Number(p.horizon_xpts) / Math.max(3.5, Number(p.now_cost) / 10);
    const num = (v) => (v === null || v === undefined || Number.isNaN(Number(v)) ? null : Number(v));
    // [label, valueA, valueB, decimals, suffix, higherIsBetter]
    const groups = [
      ["คาดการณ์ & ความคุ้มค่า", [
        ["xPts นัดถัดไป", p1.next_gw_xpts, p2.next_gw_xpts, 2],
        ["xPts รวม 6 นัด", p1.horizon_xpts, p2.horizon_xpts, 2],
        ["ความคุ้มค่า (xPts / £1m)", ppm(p1), ppm(p2), 2],
      ]],
      ["สถิติเกมรุก (ต่อ 90 นาที)", [
        ["xGI / 90", p1.rolling?.rolling_xgi90, p2.rolling?.rolling_xgi90, 2],
        ["xG / 90", p1.rolling?.rolling_xg90, p2.rolling?.rolling_xg90, 2],
        ["xA / 90", p1.rolling?.rolling_xa90, p2.rolling?.rolling_xa90, 2],
        ["โอกาสยิง / 90 (Shots)", s1.shots_per90, s2.shots_per90, 2],
        ["ยิงตรงกรอบ / 90 (SoT)", s1.sot_per90, s2.sot_per90, 2],
        ["จ่ายสร้างโอกาส / 90 (Key Passes)", s1.key_passes_per90, s2.key_passes_per90, 2],
      ]],
      ["เกมรับ & โอกาสลงสนาม", [
        ["ช่วยเกมรับ (DefCon/90)", p1.rolling?.rolling_defcon90, p2.rolling?.rolling_defcon90, 1],
        ["เวลาลงเล่นคาดหวัง", p1.next_gw_xmins, p2.next_gw_xmins, 0, " นาที"],
        ["ยอดถือครอง (%)", p1.selected_by_percent, p2.selected_by_percent, 1, "%"],
      ]],
    ];
    const row = ([label, ra, rb, d, suf = ""]) => {
      const a = num(ra), b = num(rb);
      const fmt = (v) => (v === null ? `<span class="h2h-na" title="ยังไม่มีข้อมูลนี้">—</span>` : `${v.toFixed(d)}${suf}`);
      const both = a !== null && b !== null;
      const winA = both && a > b, winB = both && b > a;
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
        <strong>${p.web_name}</strong><span class="muted">${p.team_short} • ${p.pos_name} • ${fmtCost(p.now_cost)}</span></div>`;
    const box = $("#compareResult");
    box.classList.remove("hidden");
    box.innerHTML = `
      <div class="verdict-box">🏆 ${res.verdict}</div>
      <div class="h2h">
        <div class="h2h-heads">${head(p1, "a")}<span class="h2h-vs">VS</span>${head(p2, "b")}</div>
        ${groups.map(([title, rows]) => `<div class="h2h-group"><div class="h2h-group-title">${title}</div>${rows.map(row).join("")}</div>`).join("")}
        <div class="h2h-group"><div class="h2h-group-title">5 นัดถัดไป</div>
          <div class="h2h-fx-row"><div class="h2h-fx-list h2h-a">${pills(p1)}</div><div class="h2h-fx-list h2h-b">${pills(p2)}</div></div></div>
        <p class="muted h2h-note">ค่าที่ดีกว่าเป็นสีเขียว • ${shootData ? `Shots/SoT/Key Passes จาก ${({ fbref: "FBref", sofascore: "Sofascore", understat_fallback: "Understat" })[shootData.source] || String(shootData.source).replace(/\+/g, " + ").replace(/\b\w/g, (c) => c.toUpperCase())} (อัปเดต ${new Date(shootData.updated_at).toLocaleString("th-TH", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })})` : "สถิติยิงยังไม่มีข้อมูล"} • — = ไม่มีข้อมูล หรือลงเล่นไม่ถึง 90 นาที</p>
      </div>`;
  } catch (err) {
    showError(`เทียบนักเตะไม่สำเร็จ: ${err.message}`);
  } finally {
    hideLoading();
  }
}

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
    const res = await apiGet(`/api/players?team=${teamId}&sort=value&limit=8`);
    if (seq !== fdrTeamSeq) return;
    const rows = (res.players || [])
      .map(
        (p, i) => `<tr>
          <td>${i + 1}</td>
          <td><span class="pos-pill pos-${p.pos}">${p.pos_name}</span> <strong>${p.web_name}</strong>${p.status && p.status !== "a" ? ` <span title="${p.news || ""}">⚠️</span>` : ""}</td>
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
    if (seq === fdrTeamSeq) panel.innerHTML = `<span class="muted">โหลดไม่สำเร็จ: ${err.message}</span>`;
  }
}

$("#fdrTable")?.addEventListener("click", (e) => {
  const btn = e.target.closest?.(".fdr-team-btn");
  if (btn) showFdrTeamPlayers(Number(btn.dataset.teamId), btn.dataset.teamName);
});

  window.FPLTabs = window.FPLTabs || {};
  window.FPLTabs.fixtures = { populateFdrGwSelects: populateFdrGwSelects, renderFdrTable: renderFdrTable, runCompare: runCompare };
})();
