/* Lazy tab module: Price Change Predictor (static/tabs/price.js) */
(function () {
/* ==================== PRICE CHANGE PREDICTOR (Scout tab) ==================== */

let priceWatchCache = [];
let priceWatchLoadedAt = 0;
let priceWatchInFlight = false;
const PRICE_WATCH_TTL_MS = 10 * 60 * 1000;

// Same heuristic as the backend price alert: |net| vs ownership (EO% × 100k managers)
function priceRiskLevel(net, eoPct) {
  const abs = Math.abs(net);
  const ratio = Number(eoPct) > 0 ? abs / (Number(eoPct) * 100000) : 0;
  if (abs >= 120000 || (abs >= 50000 && ratio >= 0.08)) return "สูง";
  if (abs >= 50000) return "กลาง";
  return "ต่ำ";
}

async function loadPriceWatch(force = false) {
  const body = $("#priceWatchBody");
  if (!body || priceWatchInFlight) return;
  if (!force && priceWatchCache.length && Date.now() - priceWatchLoadedAt < PRICE_WATCH_TTL_MS) {
    renderPriceWatch();
    return;
  }
  priceWatchInFlight = true;
  body.innerHTML = `<span class="muted">⏳ กำลังดึงยอดย้ายเข้า-ออกของนักเตะทั้งหมด...</span>`;
  try {
    const map = await ensurePlayerListCache(force);
    priceWatchCache = Array.from(map.values());
    priceWatchLoadedAt = Date.now();
    renderPriceWatch();
  } catch (err) {
    body.innerHTML = `<span class="muted">❌ โหลดไม่สำเร็จ: ${err.message}</span>`;
  } finally {
    priceWatchInFlight = false;
  }
}

// Phase 3 item 18: "My Squad Only" toggle for the price watch card
let priceSquadOnly = false;
let priceWatchActionsBound = false;

function mySquadIdSet() {
  const lu = state.teamData?.lineup;
  const ids = [...(lu?.starters || []), ...(lu?.bench || [])].map((p) => Number(p.id));
  (state.transferData?.squad_table || []).forEach((p) => ids.push(Number(p.id)));
  return new Set(ids);
}

function syncPriceSquadBtn(hasSquad, count) {
  const btn = $("#priceSquadOnlyBtn");
  if (!btn) return;
  btn.classList.toggle("is-on", priceSquadOnly);
  btn.setAttribute("aria-pressed", String(priceSquadOnly));
  const n = $("#priceSquadCount");
  if (n) n.textContent = hasSquad && count != null ? `(${count})` : "";
  btn.title = hasSquad
    ? "แสดงเฉพาะนักเตะในทีมของคุณ"
    : "ยังไม่ได้โหลดทีม — กรอก Team ID แล้วโหลดทีมก่อนใช้ตัวกรองนี้";
}

let priceMobileSide = "up";

// Phase 3 item 17: season price-change summary (uses cost_change_start, in tenths of £m)
function renderPriceSeasonSummary(list) {
  const el = $("#priceSeasonSummary");
  if (!el) return;
  const withData = list.filter((p) => p.cost_change_start != null && Number.isFinite(Number(p.cost_change_start)));
  if (!withData.length) {
    el.innerHTML = `<span class="muted">📅 ราคาสะสมตั้งแต่ต้นฤดูกาล: ยังไม่มีข้อมูล cost_change_start จาก /api/players</span>`;
    return;
  }
  const changed = withData.filter((p) => Number(p.cost_change_start) !== 0);
  const up = changed.filter((p) => Number(p.cost_change_start) > 0).length;
  const down = changed.length - up;
  const netTenths = changed.reduce((s, p) => s + Number(p.cost_change_start), 0);
  el.innerHTML = `<span>เปลี่ยนราคาแล้ว <strong>${changed.length}</strong> คน • <span class="pw-up-txt">↑${up}</span> / <span class="pw-down-txt">↓${down}</span> • สุทธิ <strong class="${netTenths >= 0 ? "pw-up-txt" : "pw-down-txt"}">${netTenths > 0 ? "+" : ""}${(netTenths / 10).toFixed(1)}m</strong></span>`;
}

function bindPriceWatchActions() {
  if (priceWatchActionsBound) return;
  const body = $("#priceWatchBody");
  if (!body) return;
  priceWatchActionsBound = true;
  body.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-act]");
    if (!btn || !body.contains(btn)) return;
    const id = Number(btn.dataset.id);
    if (btn.dataset.act === "watch") toggleWatchlist(id);
    else if (btn.dataset.act === "cmp") quickComparePick(id);
  });
  $("#priceTeamAlert")?.addEventListener("click", () => {
    if (!mySquadIdSet().size) return;
    priceSquadOnly = !priceSquadOnly;
    renderPriceWatch();
  });
  document.querySelectorAll("[data-pw-side]").forEach((t) =>
    t.addEventListener("click", () => {
      priceMobileSide = t.dataset.pwSide;
      renderPriceWatch();
    })
  );
}

function priceRowsFrom(list) {
  return list
    .map((p) => {
      const net = Number(p.net_transfers ?? 0);
      const eo = Number(p.selected_by_percent || 0);
      return {
        id: Number(p.id),
        web_name: p.web_name,
        team_short: p.team_short,
        pos: Number(p.pos),
        pos_name: p.pos_name,
        now_cost: Number(p.now_cost || 0),
        eo,
        net,
        level: priceRiskLevel(net, eo),
      };
    })
    .filter((r) => Math.abs(r.net) >= 10000);
}

function renderPriceWatch() {
  const body = $("#priceWatchBody");
  if (!body) return;
  const squadIds = mySquadIdSet();
  const hasSquad = squadIds.size > 0;
  const allRows = priceWatchCache.length ? priceRowsFrom(priceWatchCache) : [];
  const mine = allRows.filter((r) => squadIds.has(r.id));
  const mineUp = mine.filter((r) => r.net > 0).length;
  const mineDown = mine.filter((r) => r.net < 0).length;
  syncPriceSquadBtn(hasSquad, mine.length);
  const alertEl = $("#priceTeamAlert");
  if (alertEl) {
    alertEl.classList.toggle("is-on", priceSquadOnly);
    alertEl.disabled = !hasSquad;
    alertEl.innerHTML = hasSquad
      ? `🔔 ทีมคุณ: <span class="pw-up-txt">🟢 จ่อขึ้น ${mineUp} คน</span> • <span class="pw-down-txt">🔴 จ่อลง ${mineDown} คน</span>`
      : `<span class="muted">🔔 โหลดทีมเพื่อดูผลกระทบต่อทีมคุณ</span>`;
  }
  body.classList.toggle("pw-show-up", priceMobileSide === "up");
  body.classList.toggle("pw-show-down", priceMobileSide === "down");
  document.querySelectorAll("[data-pw-side]").forEach((t) => t.classList.toggle("is-on", t.dataset.pwSide === priceMobileSide));
  if (!priceWatchCache.length) return;
  bindPriceWatchActions();
  if (priceSquadOnly && !hasSquad) {
    const sumEl = $("#priceSeasonSummary");
    if (sumEl) sumEl.innerHTML = "";
    body.innerHTML = `<span class="muted">โหลดทีมของคุณก่อน (กรอก Team ID ในแท็บทีมของฉัน) เพื่อใช้ตัวกรอง "เฉพาะทีมของฉัน"</span>
    <div class="mt-sm"><button class="btn btn-secondary btn-sm" type="button" data-reset-filters="price">🔄 ล้างตัวกรอง</button></div>`;
    return;
  }
  const scoped = priceWatchCache.filter((p) => !priceSquadOnly || squadIds.has(Number(p.id)));
  renderPriceSeasonSummary(scoped);
  const watchSet = getWatchlistSet();
  const rows = priceSquadOnly ? mine : allRows;
  const rising = rows.filter((r) => r.net > 0).sort((a, b) => b.net - a.net).slice(0, 8);
  const falling = rows.filter((r) => r.net < 0).sort((a, b) => a.net - b.net).slice(0, 8);
  const meterPct = (net) => Math.min(100, Math.round((Math.abs(net) / 120000) * 100));
  const levelLabel = (r, dir) =>
    dir === "up" ? (r.level === "สูง" ? "จ่อขึ้น" : r.level === "กลาง" ? "ลุ้นขึ้น" : "เฝ้าดู") : `เสี่ยง${r.level}`;

  const itemHtml = (r, dir) => {
    const starred = watchSet.has(r.id);
    const own = squadIds.has(r.id);
    return `
    <li class="pw-row ${own ? "is-mine" : ""}">
      <div class="pw-main">
        <div class="pw-name"><button class="pw-star" data-act="watch" data-id="${r.id}" type="button" title="เก็บเข้า Watchlist">${starred ? "⭐" : "☆"}</button><span class="pos-pill pos-${r.pos}">${r.pos_name}</span> <strong>${r.web_name}</strong>${own ? ` <span class="pw-mine-pill">ในทีม</span>` : ""}${availabilityBadgeHtml(availabilityIndex?.get(r.id))}</div>
        <div class="pw-meta muted">${r.team_short} • ${fmtCost(r.now_cost)} • EO ${r.eo.toFixed(1)}% • ${levelLabel(r, dir)}</div>
        <div class="pw-bar ${dir}"><span style="width:${meterPct(r.net)}%"></span></div>
      </div>
      <div class="pw-side">
        <strong class="pw-${dir}-txt">${r.net > 0 ? "+" : ""}${(r.net / 1000).toFixed(1)}k</strong>
        <button class="pw-cmp" data-act="cmp" data-id="${r.id}" type="button" title="เทียบ 1v1" aria-label="เทียบ 1v1">⚔️</button>
      </div>
    </li>`;
  };
  document.querySelectorAll("[data-pw-n]").forEach((n) => (n.textContent = `(${n.dataset.pwN === "up" ? rising.length : falling.length})`));

  body.innerHTML = `
    <section class="pw-col up">
      <div class="pw-col-head">📈 ใกล้ขึ้นราคา (${rising.length})</div>
      <ul class="pw-list" data-more="8">${rising.map((r) => itemHtml(r, "up")).join("") || `<li class="pw-empty muted">ไม่มียอดย้ายเข้าที่สูงพอ</li>`}</ul>
    </section>
    <section class="pw-col down">
      <div class="pw-col-head">📉 ใกล้ลงราคา (${falling.length})</div>
      <ul class="pw-list" data-more="8">${falling.map((r) => itemHtml(r, "down")).join("") || `<li class="pw-empty muted">ไม่มียอดย้ายออกที่สูงพอ</li>`}</ul>
    </section>
    ${
      priceSquadOnly && !rising.length && !falling.length
        ? `<div style="grid-column:1/-1;"><button class="btn btn-secondary btn-sm" type="button" data-reset-filters="price">🔄 ล้างตัวกรอง</button></div>`
        : ""
    }`;
}

window.FPLTabs = window.FPLTabs || {};
window.FPLTabs.price = { load: loadPriceWatch, render: renderPriceWatch, hasCache: () => priceWatchCache.length > 0 };
})();
