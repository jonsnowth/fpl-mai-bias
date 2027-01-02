/* Lazy tab module: Scout table, watchlist stars & Shortlist (static/tabs/scout.js) */
(function () {
/* ==================== SCOUT: filter table, watchlist, shortlist ==================== */

let scoutTimer = null;
let scoutRequestSeq = 0;

let scoutPlayersCache = [];
let scoutSortKey = "horizon_xpts";
let scoutSortDesc = true;
let scoutQuickFilter = "all";

function renderWatchlistAlerts() {
  const bar = $("#watchlistAlertsBar");
  if (!bar) return;
  const watchSet = getWatchlistSet();
  if (!watchSet || !watchSet.size) {
    bar.classList.add("hidden");
    bar.innerHTML = "";
    return;
  }
  const source = scoutPlayersCache.length ? scoutPlayersCache : (state.playersIndex || []);
  const esc = (v) =>
    String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const pills = [];
  source.forEach((p) => {
    if (!watchSet.has(Number(p.id))) return;
    const net = Number(p.net_transfers ?? 0);
    const chance = p.chance_of_playing_next_round;
    const isInj = ["i", "d", "s", "u"].includes(String(p.status || "")) || (chance != null && Number(chance) < 100);
    if (isInj) {
      pills.push(`<span class="wl-alert-pill is-inj">⚠️ ${esc(p.web_name)}${chance != null ? ` ${Number(chance)}%` : ""}</span>`);
    } else if (net >= 20000) {
      pills.push(`<span class="wl-alert-pill is-up">📈 ${esc(p.web_name)}</span>`);
    } else if (net <= -20000) {
      pills.push(`<span class="wl-alert-pill is-down">📉 ${esc(p.web_name)}</span>`);
    }
  });
  if (!pills.length) {
    bar.classList.add("hidden");
    bar.innerHTML = "";
    return;
  }
  bar.innerHTML = `<strong>⭐ Watchlist แจ้งเตือน:</strong> ${pills.slice(0, 8).join("")}`;
  bar.classList.remove("hidden");
}

// U1: column groups for the scout table (21 columns is a lot on a phone). Phones start on "core".
function applyScoutColset(name) {
  const set = ["core", "attack", "value", "all"].includes(name) ? name : window.innerWidth < 760 ? "core" : "all";
  $("#scoutTable")?.setAttribute("data-colset", set);
  $$(".scout-colset-btn").forEach((b) => {
    const on = b.dataset.colset === set;
    b.classList.toggle("btn-primary", on);
    b.classList.toggle("btn-secondary", !on);
    b.setAttribute("aria-pressed", on ? "true" : "false");
  });
  return set;
}
$$(".scout-colset-btn").forEach((b) =>
  b.addEventListener("click", () => {
    try {
      localStorage.setItem("fpl_scout_colset", applyScoutColset(b.dataset.colset));
    } catch (_) {}
  })
);
try {
  applyScoutColset(localStorage.getItem("fpl_scout_colset"));
} catch (_) {
  applyScoutColset(null);
}

function populateScoutTeamSelect() {
  const sel = $("#scoutTeam");
  if (!sel) return;
  const prev = sel.value;
  const seen = new Set();
  const sources = [
    ...(state.fixturesData?.teams || []),
    ...(state.playersIndex || []),
    ...scoutPlayersCache,
  ];
  const teams = [];
  sources.forEach((x) => {
    const code = String(x.short_name || x.team_short || "").trim();
    if (!code || seen.has(code)) return;
    seen.add(code);
    teams.push(code);
  });
  teams.sort();
  if (!teams.length) return;
  sel.innerHTML = `<option value="">ทุกทีม</option>` + teams.map((t) => `<option value="${t}">${t}</option>`).join("");
  if (prev && seen.has(prev)) sel.value = prev;
}

function normSearch(s) {
  return String(s ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[øßæœđðþ]/g, (c) => ({
      'ø': 'o', 'ß': 'ss', 'æ': 'ae', 'œ': 'oe', 'đ': 'd', 'ð': 'd', 'þ': 'th'
    }[c]));
}

function renderScoutRows() {
  populateScoutTeamSelect();
  const getVal = (p, k) => {
    if (k === "eff_xgi90" || k === "eff_defcon90") return Number(p.rolling?.[k] ?? 0);
    if (k === "ga") return Number(p.goals ?? 0) + Number(p.assists ?? 0);
    if ((k === "xg90_home" || k === "xg90_away") && p[k] == null) return -1;
    if (k.startsWith("sh_") && p[k] == null) return -1;
    return Number(p[k] ?? 0);
  };
  const watchSet = getWatchlistSet();
  let rows = [...scoutPlayersCache];
  if (scoutQuickFilter === "diff") rows = rows.filter((p) => Number(p.selected_by_percent ?? 0) < 10);
  else if (scoutQuickFilter === "rise") rows = rows.filter((p) => Number(p.net_transfers ?? 0) >= 15000);
  else if (scoutQuickFilter === "under") rows = rows.filter((p) => Number(p.goals_minus_xg ?? 0) <= -0.5);
  else if (scoutQuickFilter === "watch") rows = rows.filter((p) => watchSet.has(Number(p.id)));

  // Phase 3 item 13: Max Price / Max EO% + Team / Status filters
  const maxCost = scoutMaxPriceTenths();
  const maxEo = scoutMaxEoPct();
  const teamFilter = ($("#scoutTeam")?.value || "").trim().toUpperCase();
  const statusFilter = $("#scoutStatus")?.value || "all";
  if (maxCost != null) rows = rows.filter((p) => Number(p.now_cost ?? 0) <= maxCost);
  if (maxEo != null) rows = rows.filter((p) => Number(p.selected_by_percent ?? 0) <= maxEo);
  if (teamFilter) rows = rows.filter((p) => String(p.team_short || "").toUpperCase() === teamFilter);
  if (statusFilter === "fit") {
    rows = rows.filter((p) => String(p.status || "a") === "a" && (p.chance_of_playing_next_round == null || Number(p.chance_of_playing_next_round) === 100));
  } else if (statusFilter === "doubt") {
    rows = rows.filter((p) => String(p.status || "a") !== "a" || (p.chance_of_playing_next_round != null && Number(p.chance_of_playing_next_round) < 100));
  }

  rows.sort((a, b) =>
    scoutSortDesc ? getVal(b, scoutSortKey) - getVal(a, scoutSortKey) : getVal(a, scoutSortKey) - getVal(b, scoutSortKey)
  );
  if (!rows.length) {
    renderWatchlistAlerts();
    $("#scoutTable tbody").innerHTML = `<tr><td colspan="22" class="muted" style="text-align:center;padding:18px;">ไม่พบนักเตะในเงื่อนไขนี้ (หากเลือก ⭐ Watchlist ให้กดดาว ☆ หน้าชื่อนักเตะเพื่อเพิ่มก่อนครับ)<div class="mt-sm"><button class="btn btn-secondary btn-sm" type="button" data-reset-filters="scout">🔄 ล้างตัวกรอง</button></div></td></tr>`;
    return;
  }
  renderWatchlistAlerts();
  const rowHtml = (p) => {
      const starred = watchSet.has(Number(p.id));
      const net = Number(p.net_transfers ?? 0);
      const priceIcon = net >= 20000 ? ' <span title="ย้ายเข้าเยอะ ใกล้ขึ้นราคา">📈</span>' : net <= -20000 ? ' <span title="ย้ายออกเยอะ ใกล้ลงราคา">📉</span>' : "";
      const gxg = Number(p.goals_minus_xg ?? 0);
      const gxgTag = Math.abs(gxg) >= 0.5 ? ` <span class="muted" style="font-size:10px;color:${gxg < 0 ? "#059669" : "#d97706"};" title="Goals - xG">${gxg >= 0 ? `+${gxg}` : gxg} G-xG</span>` : "";
      const calPills = [];
      if (p.p_60 != null && Number(p.p_60) < 0.75) calPills.push(`<span class="cp-pill cp-pill-warn" title="โอกาสลง 60+ นาที">${Math.round(Number(p.p_60) * 100)}% 60m</span>`);
      if (p.range?.p_ge10 != null && Number(p.range.p_ge10) >= 15) calPills.push(`<span class="cp-pill" title="โอกาสทำ 10+ แต้มนัดหน้า">🚀${Math.round(Number(p.range.p_ge10))}%</span>`);
      if (p.dc_prob != null && Number(p.dc_prob) >= 0.30) calPills.push(`<span class="cp-pill" title="โอกาสได้แต้ม DefCon นัดหน้า">🛡️${Math.round(Number(p.dc_prob) * 100)}%</span>`);
      const calTag = calPills.length ? ` ${calPills.join(" ")}` : "";
      return `
      <tr>
        <td class="scout-id-cell"><div class="scout-id-main"><button class="btn-ghost watch-star-btn" data-id="${p.id}" type="button" style="border:none;background:none;cursor:pointer;padding:0 4px 0 0;font-size:14px;" title="เก็บเข้า Watchlist">${starred ? "⭐" : "☆"}</button><span class="pos-pill pos-${p.pos}">${escHtml(p.pos_name)}</span> <button type="button" class="scout-player-name" data-pid="${p.id}" title="ดูรายละเอียดนักเตะ">${escHtml(p.web_name)}</button> <span class="muted scout-team">${escHtml(p.team_short)}</span>${availabilityBadgeHtml(availabilityIndex?.get(Number(p.id)))}${priceIcon}</div><div class="scout-id-extra">${gxgTag}${calTag}</div><div class="scout-id-actions"><button class="btn-ghost quick-cmp-btn" data-id="${p.id}" type="button" title="เทียบ 1v1" style="border:1px solid var(--border);background:none;cursor:pointer;padding:0 6px;font-size:11px;border-radius:6px;">⚔️ 1v1</button> <button class="btn-ghost shortlist-add-btn" data-id="${p.id}" data-on="${shortlistHas(p.id) ? 1 : 0}" type="button" title="เพิ่มเข้า Shortlist (สูงสุด 3 คน)" style="border:1px solid var(--border);background:none;cursor:pointer;padding:0 6px;font-size:11px;border-radius:6px;">${shortlistHas(p.id) ? "✅ Shortlist" : "➕ Shortlist"}</button></div></td>
        <td>${fmtCost(p.now_cost)}</td>
        <td>${Math.round(Number(p.xmins ?? 0))}'</td>
        <td><strong>${p.next_gw_xpts.toFixed(1)}</strong></td>
        <td><strong>${Number(p.xpts_3gw ?? 0).toFixed(1)}</strong></td>
        <td><strong>${p.horizon_xpts.toFixed(1)}</strong></td>
        <td>${Number(p.xg90 ?? 0).toFixed(2)}</td>
        <td>${p.xg90_home == null ? '<span class="muted">-</span>' : Number(p.xg90_home).toFixed(2)}</td>
        <td>${p.xg90_away == null ? '<span class="muted">-</span>' : Number(p.xg90_away).toFixed(2)}</td>
        <td>${Number(p.xa90 ?? 0).toFixed(2)}</td>
        <td>${p.rolling.eff_xgi90.toFixed(2)}</td>
        <td>${p.sh_shots90 == null ? '<span class="muted" title="ไม่มีข้อมูล หรือลงไม่ถึง 90 นาที">—</span>' : Number(p.sh_shots90).toFixed(2)}</td>
        <td>${p.sh_sot90 == null ? '<span class="muted" title="ไม่มีข้อมูล หรือลงไม่ถึง 90 นาที">—</span>' : Number(p.sh_sot90).toFixed(2)}</td>
        <td>${p.sh_kp90 == null ? '<span class="muted" title="ไม่มีข้อมูล หรือลงไม่ถึง 90 นาที">—</span>' : Number(p.sh_kp90).toFixed(2)}</td>
        <td>${Number(p.bps90 ?? 0).toFixed(1)}</td>
        <td>${Number(p.pts_per_m ?? 0).toFixed(2)}</td>
        <td>${Number(p.form ?? 0).toFixed(1)}</td>
        <td>${Number(p.goals ?? 0)}/${Number(p.assists ?? 0)}</td>
        <td>${p.rolling.eff_defcon90.toFixed(1)}</td>
        <td>${p.selected_by_percent}%</td>
        <td class="muted">${p.upcoming_fixtures.slice(0, 3).map((f) => f.label).join(", ")}</td>
        <td>${Number(p.points_per_game ?? 0).toFixed(1)}</td>
      </tr>`;
  };
  // Paginated rendering (60 rows initially + "Load More") keeps mobile DOM lean and scroll silky
  const tbody = $("#scoutTable tbody");
  const PAGE = 60;
  let shown = Math.min(PAGE, rows.length);
  const renderMoreBtn = () => {
    const rem = rows.length - shown;
    if (rem <= 0) return "";
    const step = Math.min(80, rem);
    return `<tr class="scout-more-row"><td colspan="22" style="text-align:center;padding:10px 6px;">
      <button type="button" class="btn btn-secondary btn-sm scout-load-more">แสดงเพิ่มอีก ${step} คน (เหลือ ${rem} คน)</button>
      ${rem > step ? ` <button type="button" class="btn btn-secondary btn-sm scout-load-all">ดูทั้งหมด (${rows.length})</button>` : ""}
    </td></tr>`;
  };
  tbody.innerHTML = rows.slice(0, shown).map(rowHtml).join("") + renderMoreBtn();
  tbody._scoutAppend = (all) => {
    const next = all ? rows.length : Math.min(rows.length, shown + 80);
    const moreRow = tbody.querySelector(".scout-more-row");
    if (moreRow) moreRow.remove();
    tbody.insertAdjacentHTML("beforeend", rows.slice(shown, next).map(rowHtml).join("") + (() => { shown = next; return renderMoreBtn(); })());
  };
  // One delegated listener instead of 3 per row
  if (!tbody.dataset.delegated) {
    tbody.dataset.delegated = "1";
    tbody.addEventListener("click", (e) => {
      if (e.target.closest(".scout-load-more")) { tbody._scoutAppend?.(false); return; }
      if (e.target.closest(".scout-load-all")) { tbody._scoutAppend?.(true); return; }
      const btn = e.target.closest(".watch-star-btn, .quick-cmp-btn, .shortlist-add-btn");
      if (!btn || !tbody.contains(btn)) return;
      const id = Number(btn.dataset.id);
      if (btn.classList.contains("watch-star-btn")) toggleWatchlist(id);
      else if (btn.classList.contains("quick-cmp-btn")) quickComparePick(id);
      else toggleShortlist(id);
    });
  }
  renderShortlist();
}

// ---- Shortlist: เทียบ 3 นักเตะด้วยตัวเลขจากตารางค้นหาปัจจุบัน (เก็บเฉพาะ id ใน localStorage) ----
const SHORTLIST_KEY = "fpl_shortlist_v1";
const SHORTLIST_MAX = 4;

function getShortlist() {
  try {
    const arr = JSON.parse(localStorage.getItem(SHORTLIST_KEY) || "[]");
    return Array.isArray(arr) ? arr.map(Number).filter(Number.isFinite).slice(0, SHORTLIST_MAX) : [];
  } catch {
    return [];
  }
}

function setShortlist(ids) {
  try {
    localStorage.setItem(SHORTLIST_KEY, JSON.stringify(ids.slice(0, SHORTLIST_MAX)));
  } catch {
    /* private mode: ignore */
  }
}

function shortlistHas(id) {
  return getShortlist().includes(Number(id));
}

function toggleShortlist(id) {
  id = Number(id);
  const ids = getShortlist();
  if (ids.includes(id)) {
    setShortlist(ids.filter((x) => x !== id));
  } else if (ids.length >= SHORTLIST_MAX) {
    showQuickToast(`Shortlist เต็มแล้ว (${SHORTLIST_MAX} คน) — เอาคนใดคนหนึ่งออกก่อนครับ`);
    return;
  } else {
    setShortlist([...ids, id]);
  }
  renderScoutRows();
}

function renderShortlist() {
  const host = $("#shortlistCard");
  if (!host) return;
  const ids = getShortlist();
  if (!ids.length) {
    host.classList.add("hidden");
    host.innerHTML = "";
    return;
  }
  host.classList.remove("hidden");
  const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const players = ids.map((id) => scoutPlayersCache.find((p) => Number(p.id) === id) || (state.playersIndex || []).find((p) => Number(p.id) === id) || null);
  const missing = players.some((p) => !p);
  const hz = Math.max(1, Math.min(7, Number($("#scoutHorizon")?.value || 6)));
  const metrics = [
    { label: "ราคา", get: (p) => p.now_cost != null ? Number(p.now_cost) / 10 : null, fmt: (v) => `£${v.toFixed(1)}m`, better: "low" },
    { label: "xMin", get: (p) => p.xmins != null ? Number(p.xmins) : null, fmt: (v) => `${Math.round(v)}'`, better: "high" },
    { label: "GW ถัดไป xPts", get: (p) => p.next_gw_xpts != null ? Number(p.next_gw_xpts) : null, fmt: (v) => v.toFixed(1), better: "high" },
    { label: `รวม ${hz} GW xPts`, get: (p) => p.horizon_xpts != null ? Number(p.horizon_xpts) : null, fmt: (v) => v.toFixed(1), better: "high" },
    { label: "xG/90", get: (p) => p.xg90 != null ? Number(p.xg90) : null, fmt: (v) => v.toFixed(2), better: "high" },
    { label: "xA/90", get: (p) => p.xa90 != null ? Number(p.xa90) : null, fmt: (v) => v.toFixed(2), better: "high" },
    { label: "xGI/90", get: (p) => p.rolling && p.rolling.eff_xgi90 != null ? Number(p.rolling.eff_xgi90) : null, fmt: (v) => v.toFixed(2), better: "high" },
    { label: "Pts/£m", get: (p) => p.pts_per_m != null ? Number(p.pts_per_m) : null, fmt: (v) => v.toFixed(2), better: "high" },
    { label: "Form", get: (p) => p.form != null ? Number(p.form) : null, fmt: (v) => v.toFixed(1), better: "high" },
    { label: "DefCon/90", get: (p) => p.rolling && p.rolling.eff_defcon90 != null ? Number(p.rolling.eff_defcon90) : null, fmt: (v) => v.toFixed(1), better: "high" },
    { label: "ถือครอง", get: (p) => p.selected_by_percent != null ? Number(p.selected_by_percent) : null, fmt: (v) => `${v}%`, better: null },
    { label: "60m+", get: (p) => p.p_60 != null ? Number(p.p_60) * (Number(p.p_60) <= 1 ? 100 : 1) : null, fmt: (v) => `${Math.round(v)}%`, better: "high" },
    { label: "3 GW xPts", get: (p) => p.xpts_3gw != null ? Number(p.xpts_3gw) : null, fmt: (v) => v.toFixed(1), better: "high" },
    { label: "BPS/90", get: (p) => p.bps90 != null ? Number(p.bps90) : null, fmt: (v) => v.toFixed(1), better: "high" },
  ];
  const head = players
    .map((p, i) =>
      p
        ? `<th><div><strong>${esc(p.web_name)}</strong></div><div class="muted ui-fs-11">${esc(p.team_short)} • ${esc(p.pos_name)}</div><button class="btn-ghost shortlist-remove-btn sl-remove-btn" data-id="${ids[i]}" type="button">✕ เอาออก</button></th>`
        : `<th><span class="muted">#${ids[i]} (โหลดรายชื่อก่อน)</span><br><button class="btn-ghost shortlist-remove-btn sl-remove-btn" data-id="${ids[i]}" type="button">✕ เอาออก</button></th>`
    )
    .join("");
  const rows = metrics
    .map((m) => {
      const vals = players.map((p) => (p ? m.get(p) : null));
      const valid = vals.filter((v) => v != null);
      const best = m.better && valid.length > 1 ? (m.better === "low" ? Math.min(...valid) : Math.max(...valid)) : null;
      const cells = vals
        .map((v) => {
          if (v == null) return '<td class="num">-</td>';
          const isBest = best != null && v === best;
          return `<td class="num${isBest ? " sl-best" : ""}">${m.fmt(v)}</td>`;
        })
        .join("");
      return `<tr><th scope="row" class="muted">${m.label}</th>${cells}</tr>`;
    })
    .join("");
  host.innerHTML = `
    <div class="section-toolbar">
      <h2>🧾 Shortlist เทียบ ${ids.length}/${SHORTLIST_MAX} คน</h2>
      <button id="shortlistClearBtn" class="btn btn-secondary btn-sm" type="button">🗑️ ล้างทั้งหมด</button>
    </div>
    ${missing ? '<p class="muted ui-fs-12">บางคนยังไม่มีตัวเลข — กด 🔍 โหลดรายชื่อในตารางด้านบนก่อนครับ</p>' : ""}
    <div class="table-wrap mt-8">
      <table class="data-table compact ui-table sl-table">
        <thead><tr><th></th>${head}</tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
    <p class="muted ui-fs-11 sl-note">ตัวเลขที่ดีที่สุดของแต่ละแถวจะถูกไฮไลต์ (ราคาต่ำดีกว่า, ถือครองไม่ตัดสิน)</p>`;
  host.querySelectorAll(".shortlist-remove-btn").forEach((btn) => {
    btn.addEventListener("click", () => toggleShortlist(Number(btn.dataset.id)));
  });
  $("#shortlistClearBtn")?.addEventListener("click", () => {
    setShortlist([]);
    renderScoutRows();
  });
}

// Max price in tenths of £m (API unit), or null when unset
function scoutMaxPriceTenths() {
  const v = parseFloat($("#scoutMaxPrice")?.value);
  return Number.isFinite(v) && v > 0 ? Math.round(v * 10) : null;
}

function scoutMaxEoPct() {
  const v = parseFloat($("#scoutMaxEo")?.value);
  return Number.isFinite(v) && v >= 0 ? v : null;
}

// Adds real shooting stats (Sofascore/FBref/Understat file) to scout rows: null when no match or < 90 mins
async function enrichScoutShooting(players) {
  const data = await loadShootingStats();
  for (const p of players) {
    const m = data ? matchShooting(data, p) : null;
    p.sh_shots90 = m?.shots_per90 ?? null;
    p.sh_sot90 = m?.sot_per90 ?? null;
    p.sh_kp90 = m?.key_passes_per90 ?? null;
  }
  return data;
}

// Called directly from DOM events too, so only an explicit { forceRefresh: true } object forces a reload
async function loadScoutTable(options) {
  const seq = ++scoutRequestSeq;
  const feedback = $("#scoutFeedback");
  if (feedback) {
    feedback.textContent = "กำลังค้นหานักเตะ…";
    feedback.classList.toggle("hidden", !scoutPlayersCache.length);
  }
  $("#scoutTable")?.setAttribute("aria-busy", "true");
  const forceRefresh = options?.forceRefresh === true;
  const tbody = $("#scoutTable tbody");
  if (tbody && (!scoutPlayersCache.length || forceRefresh)) {
    const sk = typeof renderSkeletonHtml === "function" ? renderSkeletonHtml("rows", 6) : "⏳ กำลังโหลดรายชื่อนักเตะ...";
    tbody.innerHTML = `<tr><td colspan="22" style="padding:10px;">${sk}</td></tr>`;
  }
  try {
    const hz = Math.max(1, Math.min(7, Number($("#scoutHorizon")?.value || 6)));
    const hOpt = $("#scoutSortHorizon");
    if (hOpt) hOpt.textContent = `เรียง ${hz}-GW xPts`;
    const hTh = $("#scoutHorizonTh");
    if (hTh) hTh.textContent = `รวม ${hz} GW ⇅`;
    const params = new URLSearchParams({
      q: normSearch($("#scoutQuery")?.value || ""),
      pos: $("#scoutPos")?.value || "",
      sort: $("#scoutSort")?.value || "horizon",
      horizon: String(hz),
      limit: "200",
      slim: "1",
    });
    const maxCost = scoutMaxPriceTenths();
    if (maxCost != null) params.set("max_cost", String(maxCost));
    params.set("mw", getModelWeightsParam());
    if (forceRefresh) params.set("force_refresh", "1");
    const playersUrl = `/api/players?${params.toString()}`;
    const res = forceRefresh ? await apiGet(playersUrl) : await cachedApiGet(playersUrl, 5 * 60 * 1000);
    if (seq !== scoutRequestSeq) return;
    const players = res.players || [];
    try {
      await enrichScoutShooting(players);
    } catch {
      // shooting stats are optional
    }
    if (seq !== scoutRequestSeq) return;
    scoutPlayersCache = players;
    renderScoutRows();
    feedback?.classList.add("hidden");
  } catch (err) {
    if (seq !== scoutRequestSeq) return;
    if (scoutPlayersCache.length) renderScoutRows();
    else if (tbody) tbody.innerHTML = "";
    if (feedback) {
      feedback.textContent = scoutPlayersCache.length
        ? "อัปเดตไม่ได้ กำลังแสดงผลการค้นหาครั้งก่อน กดโหลดรายชื่อเพื่อลองอีกครั้ง"
        : "โหลดนักเตะไม่สำเร็จ กดโหลดรายชื่อเพื่อลองอีกครั้ง";
      feedback.classList.remove("hidden");
    }
  } finally {
    if (seq === scoutRequestSeq) $("#scoutTable")?.setAttribute("aria-busy", "false");
  }
}

// Empty-state "ล้างตัวกรอง" buttons: reset filter controls, then re-render the table
function resetScoutFilters() {
  clearTimeout(scoutTimer);
  const q = $("#scoutQuery");
  if (q) q.value = "";
  const pos = $("#scoutPos");
  if (pos) pos.value = "";
  const team = $("#scoutTeam");
  if (team) team.value = "";
  const status = $("#scoutStatus");
  if (status) status.value = "all";
  const maxPrice = $("#scoutMaxPrice");
  if (maxPrice) maxPrice.value = "";
  const maxEo = $("#scoutMaxEo");
  if (maxEo) maxEo.value = "";
  applyQuickFilter("all");
  loadScoutTable(); // max price is a server-side filter, so reload (this also re-renders)
}

// Used by the preset code in app.js: set the quick-filter chips without re-rendering
function applyQuickFilter(qf) {
  scoutQuickFilter = qf || "all";
  $$(".scout-qf-btn").forEach((b) => {
    const active = b.dataset.qf === scoutQuickFilter;
    b.classList.toggle("btn-primary", active);
    b.classList.toggle("btn-secondary", !active);
  });
}

// Bind the scout controls once, when this module first loads
function bindScoutControls() {
  if (bindScoutControls.done) return;
  bindScoutControls.done = true;
  $("#scoutSort")?.addEventListener("change", () => {
    const keyByOption = { horizon: "horizon_xpts", next: "next_gw_xpts", xgi: "eff_xgi90", defcon: "eff_defcon90", value: "pts_per_m" };
    scoutSortKey = keyByOption[$("#scoutSort")?.value] || "horizon_xpts";
    scoutSortDesc = true;
    loadScoutTable();
  });
  $("#scoutHorizon")?.addEventListener("change", () => loadScoutTable());
  $("#scoutPos")?.addEventListener("change", loadScoutTable);
  $("#scoutTeam")?.addEventListener("change", renderScoutRows);
  $("#scoutStatus")?.addEventListener("change", renderScoutRows);
  $("#scoutMaxPrice")?.addEventListener("change", loadScoutTable);
  let scoutEoTimer = null;
  $("#scoutMaxEo")?.addEventListener("input", () => {
    clearTimeout(scoutEoTimer);
    scoutEoTimer = setTimeout(renderScoutRows, 150);
  });
  $("#scoutQuery")?.addEventListener("input", () => {
    ++scoutRequestSeq; // Invalidate earlier queries even during the debounce window.
    clearTimeout(scoutTimer);
    scoutTimer = setTimeout(loadScoutTable, 250);
  });
  $$(".scout-qf-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      applyQuickFilter(btn.dataset.qf || "all");
      renderScoutRows();
    });
  });
  $("#scoutLoadBtn")?.addEventListener("click", loadScoutTable);
  $$("#scoutTable th[data-sort]").forEach((th) => {
    th.tabIndex = 0;
    th.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      th.click();
    });
    th.addEventListener("click", () => {
      const key = th.dataset.sort;
      if (scoutSortKey === key) {
        scoutSortDesc = !scoutSortDesc;
      } else {
        scoutSortKey = key;
        scoutSortDesc = true;
      }
      $$("#scoutTable th[aria-sort]").forEach((el) => el.removeAttribute("aria-sort"));
      th.setAttribute("aria-sort", scoutSortDesc ? "descending" : "ascending");
      renderScoutRows();
    });
  });
}
bindScoutControls();

/* ==================== WATCHLIST HUB (Phase 3: ศูนย์รวมนักเตะที่เล็งไว้) ==================== */
let watchlistHubStarred = [];
let watchlistHubWired = false;

function wlPriceTrendHtml(p) {
  const net = Number(p.net_transfers ?? 0);
  if (net >= 20000) return '<span class="price-badge rise" title="ย้ายเข้าเยอะ — โอกาสราคาขึ้นสูง">📈 เสี่ยงขึ้น</span>';
  if (net <= -20000) return '<span class="price-badge fall" title="ย้ายออกเยอะ — โอกาสราคาลงสูง">📉 เสี่ยงลง</span>';
  return '<span class="price-badge wl-steady" title="ราคาทรงตัว">– ทรงตัว</span>';
}

function wlFdrPillsHtml(fixtures) {
  const list = Array.isArray(fixtures) ? fixtures.slice(0, 4) : [];
  if (!list.length) return '<span class="muted">–</span>';
  return list.map((f) => {
    const cls = fdrClass(Number(f.fdr ?? 3), Boolean(f.is_blank));
    const label = f.is_blank ? "ว่าง" : escHtml(f.label || "-");
    return `<span class="wl-fdr ${cls}" title="${label} • FDR ${Number(f.fdr || 3).toFixed(1)}">${label} <strong>${Number(f.fdr || 3).toFixed(1)}</strong></span>`;
  }).join(" ");
}

function wlAvailHtml(p) {
  return availabilityBadgeHtml(availabilityIndex?.get(Number(p.id))) || '<span class="muted" style="font-size:10.5px;opacity:.75;">ฟิต</span>';
}

function wlCompareCard(p) {
  const x4 = Number(p.xpts_4gw ?? p.xpts_3gw ?? 0);
  return `
  <div class="wl-cmp-card">
    <div class="wl-cmp-name">${escHtml(p.web_name)}</div>
    <div class="wl-cmp-meta">${escHtml(p.team_short)} <span class="pos-pill pos-${p.pos}">${escHtml(p.pos_name || "")}</span></div>
    <div class="wl-cmp-meta">${fmtCost(p.now_cost)} • GWถัดไป ${Number(p.next_gw_xpts ?? 0).toFixed(1)} • 4GW ${x4.toFixed(1)}</div>
    <div class="wl-cmp-meta wl-cmp-avail">${wlAvailHtml(p)}</div>
    <button class="wl-btn wl-act-compare" data-id="${Number(p.id)}" type="button">⚔️ เทียบ 1v1 กับคนนี้</button>
  </div>`;
}

function wlHubHtml(starred) {
  const size = starred.length;
  const rows = starred.map((p) => {
    const id = Number(p.id);
    const x4 = Number(p.xpts_4gw ?? p.xpts_3gw ?? 0);
    const fixtures = Array.isArray(p.upcoming_fixtures) ? p.upcoming_fixtures : [];
    return `
    <tr class="wl-row">
      <td class="wl-cell wl-name-cell">
        <div class="wl-avatar">${renderKitSvg(p.team_short, p.pos)}</div>
        <div class="wl-name-wrap">
          <div class="wl-name">${escHtml(p.web_name)}</div>
          <div class="wl-meta">${escHtml(p.team_short)} <span class="pos-pill pos-${p.pos}">${escHtml(p.pos_name || "")}</span> ${wlAvailHtml(p)}</div>
        </div>
      </td>
      <td class="wl-cell wl-cost-cell">
        <div class="wl-cost">${fmtCost(p.now_cost)}</div>
        <div class="wl-price-trend">${wlPriceTrendHtml(p)}</div>
      </td>
      <td class="wl-cell wl-num"><strong>${Number(p.next_gw_xpts ?? 0).toFixed(1)}</strong></td>
      <td class="wl-cell wl-num"><strong>${x4.toFixed(1)}</strong></td>
      <td class="wl-cell wl-fdr-cell">${wlFdrPillsHtml(fixtures)}</td>
      <td class="wl-cell wl-act-cell">
        <button class="wl-btn wl-act-compare" data-id="${id}" type="button">⚔️ เทียบ 1v1</button>
        <button class="wl-btn wl-act-mgw" data-id="${id}" type="button">🗓️ เอาเข้า Multi-GW Planner</button>
        <button class="wl-btn wl-act-remove" data-id="${id}" type="button">🗑️ ลบออกจากลิสต์</button>
      </td>
    </tr>`;
  }).join("");
  return `
  <div class="wl-toolbar">
    <h2 class="wl-hub-title">⭐ ลิสต์ที่เล็งไว้ <span id="watchlistHubCount" class="wl-count">(${size})</span></h2>
    <div class="wl-toolbar-actions">
      <button id="watchlistCompareAll" class="btn btn-primary" type="button">🆚 เปรียบเทียบพร้อมกัน (สูงสุด 4 คน)</button>
    </div>
  </div>
  ${size ? `
  <div class="wl-compare-strip" id="wlCompareStrip">
    <div class="wl-compare-head"><strong>🆚 เปรียบเทียบพร้อมกันสูงสุด 4 คน</strong> <span class="muted ui-fs-11">แตะการ์ดเพื่อเทียบ 1v1</span></div>
    <div class="wl-compare-cards">${starred.slice(0, 4).map(wlCompareCard).join("")}</div>
  </div>
  ` : ""}
  <div class="table-wrap mt-8">
    <table class="data-table compact wl-table">
      <thead>
        <tr>
          <th>นักเตะ</th>
          <th>ราคา</th>
          <th class="wl-num">GW ถัดไป xPts</th>
          <th class="wl-num">4 GW xPts</th>
          <th>โปรแกรม 4 นัดหน้า (FDR)</th>
          <th class="wl-act-th">ทำรายการ</th>
        </tr>
      </thead>
      <tbody>${rows}</tbody>
    </table>
  </div>
  <p class="muted ui-fs-11 wl-note">ดาว ⭐ / ☆ ลบได้จากตารางค้นหา แผงราคา และหน้ารายละเอียดนักเตะ • ลิสต์ซิงก์กันทั้งเว็บและเก็บไว้ในเครื่องของคุณ</p>`;
}

function wlEmptyHtml() {
  return `
  <div class="wl-empty">
    <span class="wl-empty-icon">📭</span>
    <h2 class="wl-empty-title">ยังไม่มีนักเตะใน Watchlist</h2>
    <p class="wl-empty-desc">กดดาว ⭕ ข้างชื่อนักเตะในตารางค้นหา (หรือในแผงราคา / หน้ารายละเอียดนักเตะ) เพื่อเก็บนักเตะที่สนใจไว้เปรียบเทียบและวางแผนย้ายตัวที่นี่</p>
    <button id="watchlistGoScout" class="btn btn-primary" type="button" data-go-scout-search>🔍 กลับไปค้นหานักเตะ</button>
  </div>`;
}

async function renderWatchlistHub() {
  const host = $("#watchlistHub");
  if (!host) return;
  try {
    const watchSet = getWatchlistSet();
    updateWatchlistBadge();
    if (!watchSet.size) {
      host.innerHTML = wlEmptyHtml();
      return;
    }
    await ensureAvailabilityIndex();
    const playersMap = await ensurePlayerListCache();
    const starred = [...watchSet]
      .map((id) => playersMap.get(Number(id))
        || scoutPlayersCache.find((p) => Number(p.id) === id)
        || (state.playersIndex || []).find((p) => Number(p.id) === id))
      .filter(Boolean)
      .sort((a, b) => Number(b.next_gw_xpts ?? 0) - Number(a.next_gw_xpts ?? 0));
    watchlistHubStarred = starred;
    host.innerHTML = wlHubHtml(starred);
    wireWatchlistHub();
  } catch (err) {
    host.innerHTML = `<div class="wl-empty"><span class="wl-empty-icon">⚠️</span><h2 class="wl-empty-title">โหลด Watchlist ไม่สำเร็จ</h2><p class="wl-empty-desc">${escHtml(String(err.message || err))}</p><button id="watchlistGoScout" class="btn btn-secondary" type="button" data-go-scout-search>🔍 กลับไปค้นหานักเตะ</button></div>`;
  }
}

function wireWatchlistHub() {
  if (watchlistHubWired) return;
  watchlistHubWired = true;
  const host = $("#watchlistHub");
  if (!host) return;
  host.addEventListener("click", (e) => {
    const btn = e.target.closest(".wl-act-compare, .wl-act-mgw, .wl-act-remove, [data-go-scout-search]");
    if (!btn) return;
    const id = Number(btn.dataset.id);
    if (btn.classList.contains("wl-act-compare")) {
      const p = watchlistHubStarred.find((x) => Number(x.id) === id);
      if (!p) return;
      const inp = $("#cmpSearch1");
      if (inp) {
        inp.value = `${escHtml(p.web_name)} (${escHtml(p.team_short)}) - ${fmtCost(p.now_cost)} [#${p.id}]`;
        inp.dataset.playerId = String(p.id);
      }
      switchToTab("compare", true, "");
      return;
    }
    if (btn.classList.contains("wl-act-mgw")) {
      const p = watchlistHubStarred.find((x) => Number(x.id) === id);
      if (p) sessionStorage.setItem("fpl_wl_mgw_pick", String(p.id));
      switchToTab("transfers", true, "mgw");
      showQuickToast(`${p?.web_name ?? ""} ถูกเตรียมไว้สำหรับแผนย้ายตัวหลาย GW — เปิดแท็บย้ายตัวแล้วเลือก “วางแผนล่วงหน้า (Multi-GW)”`);
      return;
    }
    if (btn.classList.contains("wl-act-remove")) {
      toggleWatchlist(id); // ui-helpers รีเซตอัปเดต-badge และวาด Hub ใหม่ทันที
      return;
    }
    if (btn.dataset.goScoutSearch) {
      switchToTab("scout", true, "scout");
    }
  });
  $("#watchlistCompareAll")?.addEventListener("click", () => {
    const strip = $("#wlCompareStrip");
    if (strip) strip.scrollIntoView({ behavior: "smooth", block: "start" });
  });
  $("#watchlistTopbarBtn")?.addEventListener("click", () => {
    switchToTab("scout", true, "watchlist");
  });
}

window.FPLTabs = window.FPLTabs || {};
window.FPLTabs.scout = {
  load: loadScoutTable,
  renderRows: renderScoutRows,
  renderWatchlistAlerts: renderWatchlistAlerts,
  renderWatchlistHub: renderWatchlistHub,
  hasCache: () => scoutPlayersCache.length > 0,
  cachedPlayers: () => scoutPlayersCache,
  resetFilters: resetScoutFilters,
  applyQuickFilter: applyQuickFilter,
  quickFilter: () => scoutQuickFilter,
};
})();
