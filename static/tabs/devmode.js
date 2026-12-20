/* Lazy tab module: Dev Mode Inline Text Editor (static/tabs/devmode.js) */
(function () {
/* ==================== DEV MODE (INLINE TEXT EDITOR) ==================== */

let devModeActive = false;
let uiTextOverrides = {};

// Editable-text keys used to be "ui_<index>_<tag>" = the Nth heading on the page. Any heading
// added or rendered earlier shifted every index, so saved texts landed on the wrong headings
// (e.g. the fixtures heading showed the model page title). Keys now come from getDevElementKey
// (tab / element id / DOM path), and old positional keys are ignored when applying.
const LEGACY_POSITIONAL_KEY = /^ui_\d+_[a-z0-9]+$/;
function tagEditableElements() {}

function getDevElementKey(el) {
  if (el?.dataset?.devKey) return el.dataset.devKey;
  if (el?.dataset?.tab) return `tab:${el.dataset.tab}`;
  if (el?.id) return `sel:#${CSS.escape(el.id)}`;
  const parts = [];
  let cur = el;
  while (cur && cur !== document.body && cur.nodeType === 1) {
    if (cur.id) {
      parts.unshift(`#${CSS.escape(cur.id)}`);
      break;
    }
    const tag = cur.tagName.toLowerCase();
    const siblings = cur.parentElement
      ? Array.from(cur.parentElement.children).filter((c) => c.tagName === cur.tagName)
      : [];
    const idx = siblings.indexOf(cur) + 1;
    parts.unshift(siblings.length > 1 ? `${tag}:nth-of-type(${idx})` : tag);
    cur = cur.parentElement;
  }
  return `sel:${parts.join(" > ")}`;
}

function applyUiTextOverrides(map) {
  uiTextOverrides = map || {};
  tagEditableElements();
  Object.entries(uiTextOverrides).forEach(([key, val]) => {
    if (LEGACY_POSITIONAL_KEY.test(key)) return;
    if (key.startsWith("sel:") && key.includes("nav") && key.includes("button:nth-of-type")) return;
    const el = key.startsWith("tab:")
      ? document.querySelector(`.tab-btn[data-tab="${key.slice(4)}"]`)
      : key.startsWith("sel:")
      ? document.querySelector(key.slice(4))
      : document.querySelector(`[data-dev-key="${key}"]`);
    if (el && typeof val === "string" && val.trim() !== "") {
      el.textContent = val;
    }
  });
}

async function initDevTextOverrides() {
  tagEditableElements();
  const saved = await window.FPLCloud?.loadUiTexts?.();
  if (saved && Object.keys(saved).length > 0) {
    applyUiTextOverrides(saved);
  }
}

function updateDevModeAdminUI(user = window.FPLCloud?.getCurrentUser?.()) {
  const isAdmin = isAdminUser;
  $("#devModeRow")?.classList.toggle("hidden", !isAdmin);
  if (!isAdmin && devModeActive) {
    devModeActive = false;
    document.body.classList.remove("dev-mode-on");
  }
  updateModelTabAdminUI(isAdmin);
  $$(".demo-trigger-btn").forEach((b) => b.classList.toggle("hidden", Boolean(user || state.teamId)));
}

function updateModelTabAdminUI(isAdmin) {
  const badge = $("#modelAdminBadge");
  const actions = $("#modelAdminActions");
  if (badge) {
    badge.textContent = isAdmin ? "🛡️ สิทธิ์แอดมิน" : "🔒 ดูอย่างเดียว";
    badge.classList.toggle("is-admin", Boolean(isAdmin));
    badge.title = isAdmin ? "แก้ไขและบันทึกน้ำหนักโมเดลได้" : "เฉพาะแอดมินที่แก้ไขจูนสดได้";
  }
  if (actions) actions.classList.toggle("hidden", !isAdmin);
  // Non-admins only pick a preset: sliders, formula and Backtest are admin tools
  $("#tab-model")?.classList.toggle("mwx-guest", !isAdmin);
  ["#mwPrevMax", "#mwL5", "#mwSeason", "#mwL3", "#mwL1", "#mwL10", "#mwVenue"].forEach((sel) => {
    const el = $(sel);
    if (el) el.disabled = !isAdmin;
  });
  $$("[data-mw-for]").forEach((r) => (r.disabled = !isAdmin));
  updateModelWeightSummary();
}

// Form horizon inputs, ordered shortest -> longest window
const MW_FORM_HORIZON_IDS = ["mwL1", "mwL3", "mwL5", "mwL10", "mwSeason"];

// Live summary: total (5 horizons + prev season, must be 100 to save), stacked bar,
// each horizon's share of the form weight, and the sliders kept in step with the number boxes.
function updateModelWeightSummary() {
  const values = MW_FORM_HORIZON_IDS.map((id) => {
    const n = Number($(`#${id}`)?.value);
    return Number.isFinite(n) && n > 0 ? n : 0;
  });
  const horizons = values.reduce((sum, n) => sum + n, 0);
  const prev = Math.max(0, Number($("#mwPrevMax")?.value) || 0);
  const total = Math.round((horizons + prev) * 100) / 100;

  const badge = $("#mwFormSumBadge");
  if (badge) {
    badge.textContent = `รวมทั้งหมด: ${total} ส่วน`;
    badge.title = `5 ช่วงฟอร์ม ${horizons} + ฤดูกาลก่อน ${prev}`;
    badge.classList.toggle("is-off", total !== 100);
  }
  const fix = $("#mwNormalizeBtn");
  if (fix) fix.classList.toggle("hidden", total === 100 || horizons <= 0 || !$("#mwL1") || $("#mwL1").disabled);

  MW_FORM_HORIZON_IDS.forEach((id, i) => {
    const pct = horizons > 0 ? Math.round((values[i] / horizons) * 1000) / 10 : 0;
    const out = $(`[data-mw-pct="${id}"]`);
    if (out) out.textContent = horizons > 0 ? `${pct}%` : "–";
    const seg = $(`[data-mw-seg="${id}"]`);
    if (seg) {
      seg.style.flexGrow = String(values[i]);
      seg.title = `${pct}%`;
    }
  });
  $$("[data-mw-for]").forEach((r) => {
    const v = $(`#${r.dataset.mwFor}`)?.value;
    if (v !== undefined && v !== "" && r.value !== String(v)) r.value = v;
  });
}

function setMwDirty(on) {
  $("#mwDirty")?.classList.toggle("hidden", !on);
}

// Scales the 5 horizons proportionally so they plus ฤดูกาลก่อน add up to exactly 100
function normalizeMwTo100() {
  const prev = Math.max(0, Number($("#mwPrevMax")?.value) || 0);
  const target = Math.max(0, 100 - prev);
  const vals = MW_FORM_HORIZON_IDS.map((id) => Math.max(0, Number($(`#${id}`)?.value) || 0));
  const sum = vals.reduce((x, y) => x + y, 0);
  if (sum <= 0) return;
  const scaled = vals.map((v) => Math.floor((v / sum) * target));
  let left = target - scaled.reduce((x, y) => x + y, 0);
  const order = vals.map((v, i) => [(v / sum) * target - scaled[i], i]).sort((x, y) => y[0] - x[0]);
  for (let k = 0; left > 0; k = (k + 1) % order.length, left--) scaled[order[k][1]] += 1;
  MW_FORM_HORIZON_IDS.forEach((id, i) => ($(`#${id}`).value = scaled[i]));
  updateModelWeightSummary();
  setMwDirty(true);
}

async function initModelWeights() {
  const saved = await window.FPLCloud?.loadModelWeights?.();
  if (saved) {
    applyModelWeightValues(saved);
    try {
      const keep = {};
      Object.keys(MW_FIELDS).forEach((k) => saved[k] !== undefined && (keep[k] = saved[k]));
      localStorage.setItem(MW_CACHE_KEY, JSON.stringify(keep));
    } catch {}
  }
  updateModelWeightSummary();
  setMwDirty(false);
  // The team / overview may have loaded before the saved weights arrived (default inputs):
  // reload whatever was computed with different weights so every page shows the same xPts.
  const mw = getModelWeightsParam();
  if (state.teamId && state.teamMw && state.teamMw !== mw) loadTeam(state.teamId, false, false);
  syncOverviewWeights();
}


window.FPLTabs = window.FPLTabs || {};
window.FPLTabs.devmode = { init: typeof initDevMode === "function" ? initDevMode : () => {} };
})();
