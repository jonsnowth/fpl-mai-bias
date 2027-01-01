/* FPL ไร้อคติ — Tab: Premier League standings (lazy-loaded by app.js via loadTabModule("standings")).
 * Shares app.js globals ($, $$, apiGet, state, showError, ...).
 * Exposes window.FPLTabs.standings = { renderStandingsTable, loadStandings }.
 */
(function () {
"use strict";

// ---- Column model (drag / popover reorder; order saved in localStorage "fpl_std_cols") ----
const STD_ORDER_KEY = "fpl_std_cols";
const f1 = (v) => v == null ? "–" : Number(v).toFixed(1);
const sgn = (v, d = 0) => v == null ? "–" : (v >= 0 ? `+${Number(v).toFixed(d)}` : Number(v).toFixed(d));
const formPts = (r) => (r.wdl5 || []).reduce((s, x) => s + (x === "W" ? 3 : x === "D" ? 1 : 0), 0);
const STD_COLS = [
  { key: "pts", label: "แต้ม", title: "แต้ม (Pts)", cls: "std-pts", cell: (r) => `<strong>${r.pts}</strong>` },
  { key: "p", label: "นัด", cell: (r) => r.p },
  { key: "w", label: "ช-ส-พ", title: "ชนะ-เสมอ-แพ้ (เรียงตามจำนวนชนะ)", cell: (r) => `${r.w}-${r.d}-${r.l}` },
  { key: "gf", label: "ได้", cell: (r) => r.gf },
  { key: "ga", label: "เสีย", cell: (r) => r.ga },
  { key: "gd", label: "+/-", cell: (r) => sgn(r.gd) },
  { key: "cs", label: "CS", title: "คลีนชีต", cell: (r) => r.cs ?? 0 },
  {
    key: "form", label: "ฟอร์ม", title: "ผล 5 นัดล่าสุด (เรียงตามแต้มจาก 5 นัด)",
    cell: (r) =>
      (r.wdl5 || []).map((x) => `<i class="std-dot std-${x}" title="${x}"></i>`).join("") || "-",
    csv: (r) => (r.wdl5 || []).join("") || "-",
  },
  { key: "xg", label: "xG", cell: (r) => f1(r.xg) },
  { key: "xga", label: "xGA", cell: (r) => f1(r.xga) },
  { key: "xgd", label: "xGD", cell: (r) => sgn(r.xgd, 1) },
  { key: "xgH", label: "xG เหย้า", title: "xG ในบ้าน (ประมาณการ)", cls: "standings-split", cell: (r) => f1(r.xgH) },
  { key: "xgaH", label: "xGA เหย้า", title: "xGA ในบ้าน (ประมาณการ)", cls: "standings-split", cell: (r) => f1(r.xgaH) },
  { key: "xgA", label: "xG เยือน", title: "xG เยือน (ประมาณการ)", cls: "standings-split", cell: (r) => f1(r.xgA) },
  { key: "xgaA", label: "xGA เยือน", title: "xGA เยือน (ประมาณการ)", cls: "standings-split", cell: (r) => f1(r.xgaA) },
];
const STD_DEFAULT = STD_COLS.map((c) => c.key);
function stdOrder() {
  try {
    const saved = JSON.parse(localStorage.getItem(STD_ORDER_KEY) || "null");
    if (Array.isArray(saved)) {
      const known = saved.filter((k) => STD_DEFAULT.includes(k));
      return [...known, ...STD_DEFAULT.filter((k) => !known.includes(k))];
    }
  } catch {
    // ignore
  }
  return [...STD_DEFAULT];
}
function stdSaveOrder(order) {
  try {
    if (order.join() === STD_DEFAULT.join()) localStorage.removeItem(STD_ORDER_KEY);
    else localStorage.setItem(STD_ORDER_KEY, JSON.stringify(order));
  } catch {
    // storage unavailable
  }
  renderStandingsTable(standingsMode);
  renderStdColsPanel();
}
const colByKey = (k) => STD_COLS.find((c) => c.key === k);
// sort key used by the existing comparator ("w" sorts W-D-L by wins; "form" by points from the last 5)
const sortVal = (r, k) => (k === "form" ? formPts(r) : Number(r[k] ?? 0));

function renderStandingsHead(order) {
  const thead = $("#standingsTable thead");
  if (!thead) return;
  const arrow = (k) => (standingsSortKey === k ? `<span class="std-arrow">${standingsSortDesc ? "▼" : "▲"}</span>` : "");
  thead.innerHTML = `<tr>
    <th class="std-fix std-fix-1">#</th>
    <th class="std-fix std-fix-2">ทีม</th>
    ${order
      .map((k) => {
        const c = colByKey(k);
        const on = standingsSortKey === k ? " is-sorted" : "";
        return `<th class="sortable std-drag ${c.cls || ""}${on}" data-sort="${k}" draggable="true"${c.title ? ` title="${c.title}"` : ""}>${c.label}${arrow(k)}</th>`;
      })
      .join("")}
  </tr>`;
}

let standingsViewData = null;
let standingsMaxGw = 0;
let standingsGwWired = false;
let standingsFromGwVal = 1;
let standingsToGwVal = 1;
let standingsRequestSeq = 0;

function updateStandingsPresetButtons(fromGw, toGw) {
  const activeKey =
    standingsMaxGw > 0 && fromGw === 1 && toGw === standingsMaxGw
      ? "all"
      : "";
  $$(".standings-gw-preset").forEach((btn) => {
    const on = btn.dataset.gwPreset === activeKey;
    btn.setAttribute("aria-pressed", String(on));
    btn.classList.toggle("btn-primary", on);
    btn.classList.toggle("btn-secondary", !on);
  });
  const badge = $("#standingsRangeBadge");
  if (badge) {
    badge.textContent =
      standingsMaxGw > 0 && (fromGw !== 1 || toGw !== standingsMaxGw)
        ? `แสดงช่วง GW ${fromGw}–${toGw} • xG/xGA จาก FPL รายแมตช์ (– คือข้อมูลไม่ครบ)`
        : "";
  }
}

async function applyStandingsGwRange(rawFrom, rawTo) {
  const seq = ++standingsRequestSeq;
  const countSelect = $("#standingsLastMatches");
  if (countSelect) countSelect.value = "";
  const maxGw = Math.max(1, standingsMaxGw || 1);
  let fromGw = Math.max(1, Math.min(maxGw, Number(rawFrom) || 1));
  let toGw = Math.max(1, Math.min(maxGw, Number(rawTo) || maxGw));
  if (fromGw > toGw) toGw = fromGw;
  standingsFromGwVal = fromGw;
  standingsToGwVal = toGw;
  const fromEl = $("#standingsFromGw");
  const toEl = $("#standingsToGw");
  if (fromEl) fromEl.value = String(fromGw);
  if (toEl) toEl.value = String(toGw);
  updateStandingsPresetButtons(fromGw, toGw);

  if (fromGw === 1 && toGw === maxGw && standingsData) {
    standingsViewData = standingsData;
    renderStandingsTable(standingsMode);
    return;
  }
  const badge = $("#standingsRangeBadge");
  if (badge) badge.textContent = `กำลังโหลด GW ${fromGw}–${toGw}...`;
  try {
    const data = await apiGet(`/api/standings?from_gw=${fromGw}&to_gw=${toGw}`);
    if (seq !== standingsRequestSeq) return;
    standingsViewData = data;
    updateStandingsPresetButtons(fromGw, toGw);
    renderStandingsTable(standingsMode);
  } catch (err) {
    if (seq !== standingsRequestSeq) return;
    if (badge) badge.textContent = "";
    showError(err.message);
  }
}

async function applyStandingsLastMatches(rawCount) {
  const count = Math.max(1, Math.min(38, Number(rawCount) || 3));
  const seq = ++standingsRequestSeq;
  const badge = $("#standingsRangeBadge");
  const select = $("#standingsLastMatches");
  if (select) select.value = String(count);
  $$(".standings-gw-preset").forEach(btn => {
    const on = btn.dataset.gwPreset === `last${count}`;
    btn.setAttribute("aria-pressed", String(on));
    btn.classList.toggle("btn-primary", on);
    btn.classList.toggle("btn-secondary", !on);
  });
  if (badge) badge.textContent = `กำลังโหลด ${count} นัดล่าสุด...`;
  try {
    const data = await apiGet(`/api/standings?last_matches=${count}`);
    if (seq !== standingsRequestSeq) return;
    standingsViewData = data;
    if (badge) badge.textContent = `${count} นัดล่าสุดของแต่ละทีมตามโหมดที่เลือก • xG/xGA จาก FPL รายแมตช์ (– คือข้อมูลไม่ครบ)`;
    renderStandingsTable(standingsMode);
  } catch (err) {
    if (seq !== standingsRequestSeq) return;
    if (badge) badge.textContent = "โหลดข้อมูลไม่สำเร็จ";
    showError(err.message);
  }
}

function initStandingsGwControls(maxGw) {
  const resolvedMax = Math.max(1, Number(maxGw) || 1);
  standingsMaxGw = resolvedMax;
  const fromEl = $("#standingsFromGw");
  const toEl = $("#standingsToGw");
  if (fromEl && toEl) {
    const opts = Array.from({ length: resolvedMax }, (_, i) => {
      const gw = i + 1;
      return `<option value="${gw}">GW ${gw}</option>`;
    }).join("");
    fromEl.innerHTML = opts;
    toEl.innerHTML = opts;
    standingsFromGwVal = Math.max(1, Math.min(resolvedMax, standingsFromGwVal || 1));
    standingsToGwVal = resolvedMax;
    fromEl.value = String(standingsFromGwVal);
    toEl.value = String(standingsToGwVal);
  }
  updateStandingsPresetButtons(standingsFromGwVal, standingsToGwVal);
  if (standingsGwWired) return;
  standingsGwWired = true;
  const lastSelect = $("#standingsLastMatches");
  if (lastSelect) {
    lastSelect.innerHTML = '<option value="">เลือกจำนวน</option>' + Array.from({length:38}, (_,i) => `<option value="${i+1}">${i+1} นัด</option>`).join('');
    lastSelect.addEventListener("change", () => { if (lastSelect.value) applyStandingsLastMatches(lastSelect.value); });
  }
  fromEl?.addEventListener("change", () => {
    applyStandingsGwRange(Number(fromEl.value), Number(toEl?.value || standingsMaxGw));
  });
  toEl?.addEventListener("change", () => {
    let f = Number(fromEl?.value || 1);
    const t = Number(toEl.value);
    if (t < f) f = t;
    applyStandingsGwRange(f, t);
  });
  $$(".standings-gw-preset").forEach((btn) => {
    btn.addEventListener("click", () => {
      const preset = btn.dataset.gwPreset;
      if (preset === "all") applyStandingsGwRange(1, standingsMaxGw);
      else if (/^last\d+$/.test(preset)) applyStandingsLastMatches(Number(preset.slice(4)));
    });
  });
}

function renderStandingsTable(mode = standingsMode) {
  standingsMode = mode;
  $$(".standings-mode-btn").forEach((b) => {
    const active = b.dataset.mode === mode;
    b.setAttribute("aria-pressed", String(active));
    b.classList.toggle("btn-primary", active);
    b.classList.toggle("btn-secondary", !active);
  });
  initStdInteractions();
  const order = stdOrder();
  renderStandingsHead(order);
  const tbody = $("#standingsTable tbody");
  const activeData = standingsViewData || standingsData;
  if (!tbody || !activeData) return;
  // Item 23: home / away xG & xGA split, joined by team_id from the home and away tables.
  // NOTE: the backend derives these as season xG x (home or away games / total games), so they are estimates.
  const homeById = new Map((activeData.home || []).map((r) => [r.team_id, r]));
  const awayById = new Map((activeData.away || []).map((r) => [r.team_id, r]));
  const rows = [...(activeData[mode] || [])]
    .map((r) => ({
      ...r,
      xgH: homeById.get(r.team_id)?.xg ?? null,
      xgaH: homeById.get(r.team_id)?.xga ?? null,
      xgA: awayById.get(r.team_id)?.xg ?? null,
      xgaA: awayById.get(r.team_id)?.xga ?? null,
    }))
    .sort((a, b) => {
      if (standingsSortKey !== 'form' && (a[standingsSortKey] == null || b[standingsSortKey] == null)) {
        if (a[standingsSortKey] == null && b[standingsSortKey] == null) return 0;
        return a[standingsSortKey] == null ? 1 : -1;
      }
      const va = sortVal(a, standingsSortKey);
      const vb = sortVal(b, standingsSortKey);
      return standingsSortDesc ? vb - va : va - vb;
    });
  const cols = order.map(colByKey);
  tbody.innerHTML = rows
    .map(
      (r) => `
      <tr>
        <td class="std-fix std-fix-1"><strong>${r.rank}</strong></td>
        <td class="std-fix std-fix-2"><strong>${escHtml(r.team_short)}</strong> <span class="muted std-full">${escHtml(r.team_name)}</span></td>
        ${cols.map((c) => `<td class="num ${c.cls || ""}"${c.csv ? ` data-csv="${escHtml(c.csv(r))}"` : ""}>${c.cell(r)}</td>`).join("")}
      </tr>`
    )
    .join("");
}

// ---- Sort (click) + Excel-style drag reorder on the header, touch-friendly panel ----
let stdWired = false;
let stdDragKey = null;
let stdJustDragged = false;
function initStdInteractions() {
  if (stdWired) return;
  const table = $("#standingsTable");
  if (!table) return;
  stdWired = true;
  const thead = table.querySelector("thead");
  thead.addEventListener("click", (e) => {
    const th = e.target.closest("th[data-sort]");
    if (!th || stdJustDragged) return;
    const key = th.dataset.sort;
    if (standingsSortKey === key) standingsSortDesc = !standingsSortDesc;
    else {
      standingsSortKey = key;
      standingsSortDesc = true;
    }
    renderStandingsTable(standingsMode);
  });
  const clearMarks = () => thead.querySelectorAll(".drop-before,.drop-after,.is-dragging").forEach((x) => x.classList.remove("drop-before", "drop-after", "is-dragging"));
  thead.addEventListener("dragstart", (e) => {
    const th = e.target.closest("th.std-drag");
    if (!th) return e.preventDefault();
    stdDragKey = th.dataset.sort;
    th.classList.add("is-dragging");
    e.dataTransfer.effectAllowed = "move";
    try {
      e.dataTransfer.setData("text/plain", stdDragKey);
    } catch {
      // ignore
    }
  });
  thead.addEventListener("dragover", (e) => {
    const th = e.target.closest("th.std-drag");
    if (!th || !stdDragKey) return;
    e.preventDefault();
    const after = e.clientX > th.getBoundingClientRect().left + th.offsetWidth / 2;
    thead.querySelectorAll(".drop-before,.drop-after").forEach((x) => x.classList.remove("drop-before", "drop-after"));
    if (th.dataset.sort !== stdDragKey) th.classList.add(after ? "drop-after" : "drop-before");
  });
  thead.addEventListener("dragleave", (e) => e.target.closest?.("th")?.classList.remove("drop-before", "drop-after"));
  const armClickGuard = () => {
    // a click can follow a drop in some browsers: don't let it sort
    stdJustDragged = true;
    setTimeout(() => (stdJustDragged = false), 250);
  };
  thead.addEventListener("drop", (e) => {
    const th = e.target.closest("th.std-drag");
    e.preventDefault();
    armClickGuard();
    if (th && stdDragKey && th.dataset.sort !== stdDragKey) {
      const after = th.classList.contains("drop-after");
      const order = stdOrder().filter((k) => k !== stdDragKey);
      const at = order.indexOf(th.dataset.sort) + (after ? 1 : 0);
      order.splice(at, 0, stdDragKey);
      stdSaveOrder(order);
    }
    clearMarks();
  });
  // the header is re-rendered on drop, so dragend may come from a detached <th>: listen on document
  document.addEventListener("dragend", () => {
    if (!stdDragKey) return;
    clearMarks();
    stdDragKey = null;
    armClickGuard();
  });

  $("#stdResetColsBtn")?.addEventListener("click", () => stdSaveOrder([...STD_DEFAULT]));
  const panel = $("#stdColsPanel");
  $("#stdColsBtn")?.addEventListener("click", (e) => {
    e.stopPropagation();
    panel?.classList.toggle("hidden");
    renderStdColsPanel();
  });
  document.addEventListener("click", (e) => {
    if (panel && !panel.classList.contains("hidden") && !e.target.closest("#stdColsPanel, #stdColsBtn")) panel.classList.add("hidden");
  });
  panel?.addEventListener("click", (e) => {
    e.stopPropagation();
    const b = e.target.closest("button[data-mv]");
    if (b) {
      const order = stdOrder();
      const i = order.indexOf(b.dataset.key);
      const j = i + Number(b.dataset.mv);
      if (i < 0 || j < 0 || j >= order.length) return;
      [order[i], order[j]] = [order[j], order[i]];
      stdSaveOrder(order);
    } else if (e.target.closest("[data-close]")) panel.classList.add("hidden");
  });
}

function renderStdColsPanel() {
  const panel = $("#stdColsPanel");
  if (!panel || panel.classList.contains("hidden")) return;
  const order = stdOrder();
  panel.innerHTML = `
    <div class="std-cols-head"><strong>จัดลำดับคอลัมน์</strong><button type="button" class="btn btn-ghost btn-sm" data-close>✕</button></div>
    <div class="std-cols-note muted"># และ ทีม ตรึงไว้ซ้ายเสมอ • ▲ ย้ายไปซ้าย ▼ ย้ายไปขวา</div>
    <ol class="std-cols-list">${order
      .map(
        (k, i) => `<li><span>${colByKey(k).title || colByKey(k).label}</span>
        <button type="button" data-mv="-1" data-key="${k}" aria-label="ย้ายไปซ้าย"${i === 0 ? " disabled" : ""}>▲</button>
        <button type="button" data-mv="1" data-key="${k}" aria-label="ย้ายไปขวา"${i === order.length - 1 ? " disabled" : ""}>▼</button></li>`
      )
      .join("")}</ol>`;
}

async function loadStandings() {
  standingsLoadedOnce = true;
  try {
    standingsData = await apiGet("/api/standings");
    standingsViewData = standingsData;
    const maxGw = Number(standingsData?.max_gw || standingsData?.gw_ctx?.current_gw || 1);
    initStandingsGwControls(maxGw);
    renderStandingsTable(standingsMode);
  } catch (err) {
    standingsLoadedOnce = false;
    showError(err.message);
  }
}

window.FPLTabs = window.FPLTabs || {};
window.FPLTabs.standings = { renderStandingsTable, loadStandings };
})();
