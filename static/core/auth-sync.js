/* FPL NBA — Core cloud auth sync, saved teams, admin & model weights (static/core/auth-sync.js) */

let pendingLeagueLoad = false;

/* ==================== CLOUD PROFILE SYNC ==================== */

let isApplyingCloudData = false;

function syncProfileToCloud(partial) {
  if (isApplyingCloudData) return;
  window.FPLCloud?.saveUserProfile(partial);
}

window.onFplCloudAuthChange = function (user, saved) {
  refreshAdminStatus(user);
  const changed = (state.planUid || "") !== (user?.uid || "");
  state.planUid = user?.uid || "";
  state.cloudProfile = user && saved ? saved : null;
  if (changed) {
    ++planSyncSeq;
    planNotice("");
    state.savedSquadTid = null;
    if (state.teamId && !state.pendingTeamId && (!saved?.teamId || urlTeamId())) loadTeam(state.teamId, false, false);
  }
  renderScoutPresetSelect();
  if (!user || !saved) return;
  if (Array.isArray(saved.savedTeams) && saved.savedTeams.length) {
    // union: cloud list + teams added on this device before sign-in
    const seen = new Set();
    state.savedTeams = [...state.savedTeams, ...saved.savedTeams]
      .filter((x) => x && Number(x.id) > 0 && !seen.has(Number(x.id)) && seen.add(Number(x.id)))
      .slice(0, 8);
    try { localStorage.setItem("fpl_saved_teams", JSON.stringify(state.savedTeams)); } catch {}
    renderSavedTeamsPills();
  }
  if (Array.isArray(saved.watchlist) && saved.watchlist.length) {
    // union: cloud watchlist + stars added on this device before sign-in
    saved.watchlist.forEach((id) => {
      const n = Number(id);
      if (n > 0) state.watchlist.add(n);
    });
    try { localStorage.setItem("fpl_watchlist", JSON.stringify([...state.watchlist])); } catch {}
  }
  isApplyingCloudData = true;
  const prevHorizon = state.horizon;
  try {
    // Ignore legacy cloud preferences until the user explicitly chooses a theme
    // on this device. This prevents a stale profile from undoing the migration.
    if (localStorage.getItem("fpl_theme_user_choice") === "1" &&
        (saved.theme === "light" || saved.theme === "dark")) {
      applyTheme(saved.theme, false);
    }
    if (saved.horizon && saved.horizon >= 1 && saved.horizon <= 38) {
      state.horizon = Math.round(Number(saved.horizon));
      const hz = $("#horizonInput");
      if (hz) hz.value = String(state.horizon);
    }
    if (saved.wcMode === "wildcard" || saved.wcMode === "freehit") {
      $("#wcModeSelect").value = saved.wcMode;
      window.FPLTabs?.transfers?.syncWcModeUi();
    }
    if (saved.wcBudget) {
      $("#wcBudgetInput").value = Number(saved.wcBudget).toFixed(1);
    }
    if (Array.isArray(saved.wcLocked)) state.wcLocked = saved.wcLocked;
    if (Array.isArray(saved.wcExcluded)) state.wcExcluded = saved.wcExcluded;
    window.FPLTabs?.transfers?.renderWcTags();

    const savedId = Number(saved.teamId || 0);
    const urlId = urlTeamId();
    if (savedId && !state.pendingTeamId && !(urlId && urlId !== savedId)) {
      // (a shared ?team= link for another team keeps that team on screen)
      $("#teamIdInput").value = saved.teamId;
      const curNextGw = Number(state.overview?.gw_ctx?.next_gw || state.teamData?.gw_ctx?.next_gw || 0);
      const ovGw = Number(saved.overrideGw || 0);
      const rawHasOverride =
        (saved.ftOverride !== undefined && saved.ftOverride !== null) ||
        (saved.bankOverride !== undefined && saved.bankOverride !== null);
      const ovValid = ovGw > 0 && (!curNextGw || ovGw === curNextGw);
      const hasOverride = rawHasOverride && ovValid;
      if (hasOverride) {
        if (saved.ftOverride !== undefined && saved.ftOverride !== null) {
          $("#ftOverrideInput").value = saved.ftOverride;
        }
        if (saved.bankOverride !== undefined && saved.bankOverride !== null) {
          $("#bankOverrideInput").value = Number(saved.bankOverride).toFixed(1);
        }
      } else if (rawHasOverride) {
        state.cloudProfile = { ...(state.cloudProfile || {}), ftOverride: null, bankOverride: null, overrideGw: null };
        syncProfileToCloud({ ftOverride: null, bankOverride: null, overrideGw: null });
      }
      // The same team may already be loading from the ?team= link; only reload when the saved
      // settings change what the server would return.
      const sameTeam = state.teamId === savedId;
      const needSaved = !!getSavedSquad(savedId) && state.savedSquadTid !== savedId;
      if (!sameTeam || hasOverride || state.horizon !== prevHorizon || needSaved) loadTeam(saved.teamId, hasOverride, false);
    }
  if (saved.lastLeagueId && $("#leagueIdInput") && !$("#leagueIdInput").value) {
    $("#leagueIdInput").value = saved.lastLeagueId;
    // Load the saved league only when its page is open (or opened later), not on every visit
    pendingLeagueLoad = true;
    if ($("#tab-league")?.classList.contains("active")) runPendingLeagueLoad();
  }
  } finally {
    isApplyingCloudData = false;
  }
};

const MW_CACHE_KEY = "fpl_mw_cache";
const MW_FIELDS = { prev_max: "#mwPrevMax", l5: "#mwL5", season: "#mwSeason", l3: "#mwL3", l1: "#mwL1", l10: "#mwL10", venue: "#mwVenue" };
function applyModelWeightValues(w) {
  if (!w) return;
  Object.entries(MW_FIELDS).forEach(([k, sel]) => {
    if (w[k] !== undefined && $(sel)) $(sel).value = w[k];
  });
}
function applyCachedModelWeights() {
  try {
    applyModelWeightValues(JSON.parse(localStorage.getItem(MW_CACHE_KEY) || "null"));
  } catch {}
}

function getModelWeightsParam() {
  const readVal = (sel, def) => {
    const v = $(sel)?.value;
    return v === "" || v === undefined ? def : Number(v);
  };
  return [
    readVal("#mwPrevMax", 25),
    readVal("#mwL5", 15),
    readVal("#mwSeason", 40),
    readVal("#mwL3", 5),
    readVal("#mwL1", 0),
    readVal("#mwL10", 15),
    readVal("#mwVenue", 5),
  ].join(",");
}

function persistSavedTeams() {
  try {
    localStorage.setItem("fpl_saved_teams", JSON.stringify(state.savedTeams));
  } catch {
    // storage unavailable
  }
  syncProfileToCloud({ savedTeams: state.savedTeams });
}

function renderSavedTeamsPills() {
  const row = $("#savedTeamsRow");
  const box = $("#savedTeamsPills");
  if (!row || !box) return;
  const list = state.savedTeams;
  if (!list.length) {
    row.classList.add("hidden");
    return;
  }
  row.classList.remove("hidden");
  box.innerHTML = list
    .map((t) => `<button type="button" class="btn btn-secondary btn-sm saved-team-pill" data-tid="${t.id}" style="font-size:11px;padding:3px 8px;">${t.name} (#${t.id})</button>`)
    .join("");
  $$(".saved-team-pill").forEach((b) => {
    b.addEventListener("click", () => {
      $("#settingsPopover")?.classList.add("hidden");
      loadTeam(Number(b.dataset.tid));
    });
  });
}

// Admin status comes from the Firestore probe (FPLCloud.checkAdmin), refreshed on auth change.
let isAdminUser = false;
let adminRefreshSeq = 0;

async function refreshAdminStatus(user) {
  const seq = ++adminRefreshSeq;
  // Reset to non-admin immediately so a previous user's rights never linger
  isAdminUser = false;
  renderCreatorAdminControls();
  updateDevModeAdminUI(user);
  if (!user) return;
  const isAdmin = Boolean(await window.FPLCloud?.checkAdmin?.(user));
  if (seq !== adminRefreshSeq) return; // a newer auth change superseded this check
  isAdminUser = isAdmin;
  renderCreatorAdminControls();
  updateDevModeAdminUI(user);
}

let creatorEditMode = false;

async function syncSharedCreatorsFromCloud() {
  const data = await window.FPLCloud?.loadSharedCreators?.();
  if (!data) return;
  if (Array.isArray(data.custom)) {
    state.customCreators = data.custom;
  }
  if (Array.isArray(data.hidden)) {
    state.hiddenCreators = data.hidden;
  }
  renderCustomCreatorPills();
  renderCreatorAdminControls();
}

function getHiddenCreators() {
  return state.hiddenCreators.map(Number);
}

function getCustomCreators() {
  return state.customCreators;
}

function renderCustomCreatorPills() {
  const thaiContainer = $("#creatorPresetsThai");
  const globalContainer = $("#creatorPresets");
  getCustomCreators().forEach((c) => {
    const existing = document.querySelector(`[data-creator-id="${c.id}"]`);
    const targetContainer = c.group === "thai" ? thaiContainer : globalContainer;
    if (!targetContainer) return;
    if (existing) {
      const nodeToMove = existing.parentElement?.classList.contains("creator-pill-wrap")
        ? existing.parentElement
        : existing;
      if (nodeToMove.parentElement !== targetContainer) {
        targetContainer.appendChild(nodeToMove);
      }
      return;
    }
    const btn = document.createElement("button");
    btn.className = "pill-btn";
    btn.dataset.creatorId = String(c.id);
    btn.type = "button";
    btn.textContent = `${c.group === "thai" ? "🇹🇭" : "⭐"} ${c.label}`;
    btn.addEventListener("click", () => loadCreatorTeam(Number(c.id)));
    targetContainer.appendChild(btn);
  });
}

function renderCreatorAdminControls() {
  const isAdmin = isAdminUser;
  if (!isAdmin) creatorEditMode = false;
  const editBtn = $("#creatorEditBtn");
  if (editBtn) {
    editBtn.classList.toggle("hidden", !isAdmin);
    editBtn.textContent = creatorEditMode ? "✅ เสร็จสิ้น" : "✏️ แก้ไข";
  }

  const showDel = isAdmin && creatorEditMode;
  const hiddenSet = new Set(getHiddenCreators());

  $$("[data-creator-id]").forEach((btn) => {
    const cid = Number(btn.dataset.creatorId);
    const parent = btn.parentElement;
    if (parent && parent.classList.contains("creator-pill-wrap")) {
      parent.classList.toggle("hidden", hiddenSet.has(cid));
      const existingDel = parent.querySelector(".creator-del-btn");
      if (existingDel) existingDel.classList.toggle("hidden", !showDel);
      return;
    }

    const wrap = document.createElement("span");
    wrap.className = `creator-pill-wrap${hiddenSet.has(cid) ? " hidden" : ""}`;
    btn.parentNode.insertBefore(wrap, btn);
    wrap.appendChild(btn);

    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = `creator-del-btn${showDel ? "" : " hidden"}`;
    delBtn.title = "ลบรายชื่อนี้ (เฉพาะแอดมิน)";
    delBtn.textContent = "×";
    delBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      const next = Array.from(new Set([...getHiddenCreators(), cid]));
      state.hiddenCreators = next;
      renderCreatorAdminControls();
      window.FPLCloud?.saveSharedCreators?.(getCustomCreators(), next);
    });
    wrap.appendChild(delBtn);
  });

  populateCopyCreatorSelect();
}

function populateCopyCreatorSelect() {
  const sel = $("#copyCreatorSelect");
  if (!sel) return;
  const prevVal = sel.value;
  const hiddenSet = new Set(getHiddenCreators());
  const opts = [`<option value="">-- เลือกทีมคนดังเพื่อเทียบ --</option>`];
  $$("[data-creator-id]").forEach((btn) => {
    const cid = Number(btn.dataset.creatorId);
    if (!cid || hiddenSet.has(cid)) return;
    opts.push(`<option value="${cid}">${btn.textContent.trim()}</option>`);
  });
  sel.innerHTML = opts.join("");
  if (prevVal && sel.querySelector(`option[value="${prevVal}"]`)) {
    sel.value = prevVal;
  }
}


/* ==================== DEV MODE (code in /tabs/devmode.js) ==================== */
let devModeActive = false;
function initDevMode() {
  const btn = document.getElementById("devModeBtn");
  try {
    Promise.resolve(window.FPLCloud?.loadUiTexts?.())
      .then((saved) => {
        if (saved && typeof saved === "object" && Object.keys(saved).length > 0) {
          loadTabModule("devmode")
            .then((m) => m.applyUiTextOverrides(saved))
            .catch(() => {});
        }
      })
      .catch(() => {});
  } catch {}
  btn?.addEventListener("click", () => {
    loadTabModule("devmode").then((m) => m.init()).catch((e) => showError(e.message));
  }, { once: true });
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
/* ==================== ITEM 27: BYPASS CACHE & RECALCULATE ==================== */

async function bypassCacheAndRecalculate() {
  const btn = $("#modelBypassBtn");
  const label = btn?.textContent;
  if (btn) {
    btn.disabled = true;
    btn.textContent = "⏳ กำลังคำนวณใหม่...";
  }
  setMwPresetStatus("");
  try {
    const tasks = [loadScoutTable({ forceRefresh: true })];
    if (state.teamId) tasks.push(loadTeam(state.teamId, false, true, true));
    else setMwPresetStatus("ยังไม่ได้โหลดทีม: โหลดเฉพาะรายชื่อนักเตะ");
    await Promise.allSettled(tasks);
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = label || "♻️ Bypass Cache & Recalculate";
    }
  }
}

/* ==================== ITEM 28: MODEL WEIGHT PRESETS (LOCAL) ==================== */

const MW_BUILTIN_PRESETS = {
  ฟอร์มสด: { prev_max: 5, l5: 25, season: 10, l3: 25, l1: 30, l10: 5, venue: 30 },
  สถิติระยะยาว: { prev_max: 15, l5: 15, season: 40, l3: 10, l1: 5, l10: 15, venue: 30 },
};

function setMwPresetStatus(msg) {
  const el = $("#mwPresetStatus");
  if (el) el.textContent = msg;
}

function readModelWeightInputs() {
  const readNum = (sel, def) => {
    const v = $(sel)?.value;
    return v === "" || v === undefined ? def : Number(v);
  };
  return {
    prev_max: readNum("#mwPrevMax", 25),
    l5: readNum("#mwL5", 15),
    season: readNum("#mwSeason", 40),
    l3: readNum("#mwL3", 5),
    l1: readNum("#mwL1", 0),
    l10: readNum("#mwL10", 15),
    venue: readNum("#mwVenue", 5),
  };
}

function writeModelWeightInputs(p) {
  const set = (sel, v) => {
    const el = $(sel);
    if (el) el.value = v;
  };
  set("#mwPrevMax", p.prev_max);
  set("#mwL5", p.l5);
  set("#mwSeason", p.season);
  set("#mwL3", p.l3);
  set("#mwL1", p.l1);
  set("#mwL10", p.l10);
  set("#mwVenue", p.venue);
  updateModelWeightSummary();
}

function loadCustomMwPresets() {
  return { ...state.mwPresets };
}

function saveCustomMwPresets(presets) {
  state.mwPresets = { ...presets };
  try {
    localStorage.setItem("fpl_mw_presets", JSON.stringify(state.mwPresets));
    return true;
  } catch {
    return false;
  }
}

function renderMwPresetSelect(selectedValue = "") {
  const sel = $("#mwPresetSelect");
  if (!sel) return;
  sel.innerHTML = '<option value="">📁 เลือกพรีเซ็ต (โหลดทันที)</option>';
  const addGroup = (label, names, prefix) => {
    if (!names.length) return;
    const group = document.createElement("optgroup");
    group.label = label;
    names.forEach((name) => {
      const opt = document.createElement("option");
      opt.value = `${prefix}:${name}`;
      opt.textContent = name;
      group.appendChild(opt);
    });
    sel.appendChild(group);
  };
  addGroup("ค่าสำเร็จรูป", Object.keys(MW_BUILTIN_PRESETS), "builtin");
  addGroup("พรีเซ็ตของฉัน", Object.keys(loadCustomMwPresets()), "custom");
  if (selectedValue) sel.value = selectedValue;
}

function getSelectedMwPreset() {
  const raw = $("#mwPresetSelect")?.value || "";
  const idx = raw.indexOf(":");
  if (idx < 0) return null;
  const kind = raw.slice(0, idx);
  const name = raw.slice(idx + 1);
  if (kind === "builtin" && MW_BUILTIN_PRESETS[name]) {
    return { kind, name, values: MW_BUILTIN_PRESETS[name] };
  }
  if (kind === "custom") {
    const values = loadCustomMwPresets()[name];
    if (values) return { kind, name, values };
  }
  return null;
}

function loadSelectedMwPreset() {
  const sel = getSelectedMwPreset();
  if (!sel) return;
  writeModelWeightInputs(sel.values);
  setMwDirty(true);
  setMwPresetStatus(`โหลดพรีเซ็ต "${sel.name}" แล้ว`);
  if (state.teamId) loadTeam(state.teamId);
}

function saveCurrentAsMwPreset() {
  const input = window.prompt("ตั้งชื่อพรีเซ็ตน้ำหนักโมเดล (สูงสุด 30 ตัวอักษร):", "");
  if (input === null) return;
  const name = input.trim().slice(0, 30);
  if (!name) {
    setMwPresetStatus("ยังไม่ได้ตั้งชื่อพรีเซ็ต");
    return;
  }
  if (MW_BUILTIN_PRESETS[name]) {
    setMwPresetStatus(`ชื่อ "${name}" ใช้กับค่าสำเร็จรูปแล้ว กรุณาเลือกชื่ออื่น`);
    return;
  }
  const presets = loadCustomMwPresets();
  if (presets[name] && !window.confirm(`มีพรีเซ็ต "${name}" อยู่แล้ว ต้องการเขียนทับหรือไม่?`)) return;
  presets[name] = readModelWeightInputs();
  if (!saveCustomMwPresets(presets)) {
    setMwPresetStatus("บันทึกพรีเซ็ตไม่สำเร็จ (พื้นที่เก็บข้อมูลในเบราว์เซอร์เต็มหรือถูกปิด)");
    return;
  }
  renderMwPresetSelect(`custom:${name}`);
  setMwPresetStatus(`บันทึกพรีเซ็ต "${name}" แล้ว`);
}

function deleteSelectedMwPreset() {
  const sel = getSelectedMwPreset();
  if (!sel) {
    setMwPresetStatus("เลือกได้เฉพาะพรีเซ็ตของฉัน (ค่าสำเร็จรูปลบไม่ได้)");
    return;
  }
  if (sel.kind !== "custom") {
    setMwPresetStatus("ค่าสำเร็จรูปลบไม่ได้");
    return;
  }
  if (!window.confirm(`ลบพรีเซ็ต "${sel.name}" ?`)) return;
  const presets = loadCustomMwPresets();
  delete presets[sel.name];
  saveCustomMwPresets(presets);
  renderMwPresetSelect();
  setMwPresetStatus(`ลบพรีเซ็ต "${sel.name}" แล้ว`);
}

document.addEventListener("click", async (e) => {
  if (!devModeActive) return;
  const raw = e.target;
  if (!raw || raw === document.body || raw === document.documentElement) return;
  if (raw.closest("#devModeBtn, #devModeRow, #devModeExitBtn")) return;
  if (["INPUT", "TEXTAREA", "SELECT", "OPTION"].includes(raw.tagName)) return;

  const target = raw.closest("[data-dev-key]") || raw;
  const current = target.textContent.trim();
  if (!current) return;

  e.preventDefault();
  e.stopPropagation();

  const devMod = await loadTabModule("devmode");
  const key = devMod.getDevElementKey(target);
  const next = window.prompt("แก้ไขข้อความ (บันทึกลงคลาวด์ให้ทุกคนเห็น):", current);
  if (next === null || next.trim() === "" || next.trim() === current) return;

  target.textContent = next.trim();
  const ok = await devMod.saveOverride(key, next.trim());
  if (ok) {
    showError("");
  }
}, true);

/* ---- Team switcher sheet + "viewing someone else's team" bar ---- */
function myTeamId() {
  const v = Number(localStorage.getItem("fpl_my_team") || 0);
  return v > 0 ? v : null;
}
function setMyTeam(id) {
  try {
    localStorage.setItem("fpl_my_team", String(id));
  } catch (_) {}
}
const DEMO_TEAM_ID = 100;
function updateViewingBar() {
  const bar = $("#viewingBar");
  const tid = Number(state.teamId);
  if (!bar || !tid) return;
  // the first real team opened on this device becomes "my team" (the switcher can change it)
  if (!myTeamId() && tid !== DEMO_TEAM_ID) setMyTeam(tid);
  const mine = myTeamId();
  if (!mine || mine === tid) {
    bar.classList.add("hidden");
    return;
  }
  const name = state.teamData?.manager?.team_name || `#${tid}`;
  const myName = state.savedTeams.find((t) => Number(t.id) === mine)?.name || `#${mine}`;
  bar.innerHTML = `<span>👀 กำลังดูทีม <b>${escapeHtmlAttr(name)}</b></span><button type="button" class="btn btn-secondary btn-sm" data-vb="back">กลับทีมฉัน (${escapeHtmlAttr(myName)})</button><button type="button" class="btn btn-ghost btn-sm" data-vb="mine" title="ใช้ทีมนี้เป็นทีมหลักแทน">⭐ ตั้งเป็นทีมฉัน</button>`;
  bar.classList.remove("hidden");
}
function renderTeamSheet() {
  const body = $("#teamSheetBody");
  if (!body) return;
  const mine = myTeamId();
  const cur = Number(state.teamId);
  const rows = state.savedTeams
    .map((t) => {
      const id = Number(t.id);
      return `<div class="ts-row${id === cur ? " current" : ""}">
        <button type="button" class="ts-team" data-ts-load="${id}"><b>${escapeHtmlAttr(t.name)}</b><small>#${id}${id === cur ? " · กำลังดู" : ""}</small></button>
        <button type="button" class="ts-star${id === mine ? " on" : ""}" data-ts-mine="${id}" title="${id === mine ? "ทีมหลักของฉัน" : "ตั้งเป็นทีมหลัก"}" aria-label="ตั้งเป็นทีมหลัก">${id === mine ? "⭐" : "☆"}</button>
      </div>`;
    })
    .join("");
  body.innerHTML = `<div class="ts-title">สลับทีม</div>
    ${rows || '<div class="muted" style="padding:6px 0">ยังไม่มีทีมที่เคยเปิด</div>'}
    <form class="ts-add" id="teamSheetForm"><input id="teamSheetInput" inputmode="numeric" placeholder="Team ID หรือลิงก์ทีม FPL" aria-label="Team ID หรือลิงก์ทีม FPL" /><button type="submit" class="btn btn-primary btn-sm">เปิดทีม</button></form>
    <div class="muted ts-hint">⭐ = ทีมหลัก ใช้กับปุ่ม "กลับทีมฉัน" เวลาเปิดดูทีมคนอื่น</div>`;
}
function openTeamSheet() {
  renderTeamSheet();
  $("#teamSheet")?.classList.remove("hidden");
}
function bindTeamSwitcher() {
  const sheet = $("#teamSheet");
  const name = $("#topbarTeamName");
  name?.addEventListener("click", (e) => {
    e.stopPropagation();
    openTeamSheet();
  });
  sheet?.addEventListener("click", (e) => {
    const load = e.target.closest("[data-ts-load]");
    const star = e.target.closest("[data-ts-mine]");
    if (load) {
      sheet.classList.add("hidden");
      loadTeam(Number(load.dataset.tsLoad));
    } else if (star) {
      setMyTeam(Number(star.dataset.tsMine));
      renderTeamSheet();
      updateViewingBar();
    } else if (e.target === sheet) {
      sheet.classList.add("hidden");
    }
  });
  sheet?.addEventListener("submit", (e) => {
    if (e.target.id !== "teamSheetForm") return;
    e.preventDefault();
    const raw = $("#teamSheetInput")?.value || "";
    const m = raw.match(/entry\/(\d+)/) || raw.match(/(\d+)/);
    if (!m) return showQuickToast("ใส่เลข Team ID หรือวางลิงก์ทีม FPL");
    sheet.classList.add("hidden");
    loadTeam(Number(m[1]), false, true, true);
  });
  $("#viewingBar")?.addEventListener("click", (e) => {
    const b = e.target.closest("[data-vb]");
    if (!b) return;
    if (b.dataset.vb === "back" && myTeamId()) loadTeam(myTeamId());
    if (b.dataset.vb === "mine") {
      setMyTeam(Number(state.teamId));
      updateViewingBar();
      showQuickToast("ตั้งเป็นทีมหลักแล้ว");
    }
  });
}


// ---- Scout filter presets: built-ins for everyone, custom ones saved to the signed-in user's cloud profile
// (localStorage is reserved for theme/font, see startup cleanup)
const SCOUT_BUILTIN_PRESETS = [
  { name: "กองกลางไม่เกิน 7.0m EO ต่ำ", pos: "3", sort: "value", maxPrice: 7.0, maxEo: 10, qf: "all" },
  { name: "กองหน้าคุ้มค่าที่สุด", pos: "4", sort: "value", maxPrice: null, maxEo: null, qf: "all" },
  { name: "กองหลังเกมรับดี (DefCon)", pos: "2", sort: "defcon", maxPrice: null, maxEo: null, qf: "all" },
  { name: "ตัวฉีก EO < 5% ฟอร์มแรง", pos: "", sort: "horizon", maxPrice: null, maxEo: 5, qf: "all" },
  { name: "ใกล้ขึ้นราคา", pos: "", sort: "horizon", maxPrice: null, maxEo: null, qf: "rise" },
];

function customScoutPresets() {
  return Array.isArray(state.cloudProfile?.scoutPresets) ? state.cloudProfile.scoutPresets : [];
}

function renderScoutPresetSelect(selected = "") {
  const sel = $("#scoutPresetSelect");
  if (!sel) return;
  const custom = customScoutPresets();
  sel.innerHTML =
    `<option value="">⭐ ชุดตัวกรองสำเร็จรูป...</option>` +
    `<optgroup label="แนะนำ">${SCOUT_BUILTIN_PRESETS.map((p, i) => `<option value="b${i}">${p.name}</option>`).join("")}</optgroup>` +
    (custom.length
      ? `<optgroup label="ของฉัน">${custom.map((p, i) => `<option value="c${i}">${escapeHtmlAttr(p.name)}</option>`).join("")}</optgroup>`
      : "");
  sel.value = selected;
  $("#scoutPresetDeleteBtn")?.classList.toggle("hidden", !String(selected).startsWith("c"));
}

function currentScoutFilters() {
  const num = (el) => (el && el.value !== "" ? Number(el.value) : null);
  return {
    q: $("#scoutQuery")?.value || "",
    pos: $("#scoutPos")?.value || "",
    sort: $("#scoutSort")?.value || "horizon",
    maxPrice: num($("#scoutMaxPrice")),
    maxEo: num($("#scoutMaxEo")),
    qf: window.FPLTabs?.scout?.quickFilter?.() || "all",
  };
}

function applyScoutPreset(p) {
  if (!p) return;
  if ($("#scoutQuery")) $("#scoutQuery").value = p.q || "";
  if ($("#scoutPos")) $("#scoutPos").value = p.pos || "";
  if ($("#scoutSort")) $("#scoutSort").value = p.sort || "horizon";
  if ($("#scoutMaxPrice")) $("#scoutMaxPrice").value = p.maxPrice ?? "";
  if ($("#scoutMaxEo")) $("#scoutMaxEo").value = p.maxEo ?? "";
  window.FPLTabs?.scout?.applyQuickFilter?.(p.qf || "all");
  loadScoutTable();
}

function bindScoutPresets() {
  renderScoutPresetSelect();
  $("#scoutPresetSelect")?.addEventListener("change", (e) => {
    const v = e.target.value;
    $("#scoutPresetDeleteBtn")?.classList.toggle("hidden", !v.startsWith("c"));
    if (!v) return;
    const list = v.startsWith("b") ? SCOUT_BUILTIN_PRESETS : customScoutPresets();
    applyScoutPreset(list[Number(v.slice(1))]);
  });
  $("#scoutPresetSaveBtn")?.addEventListener("click", () => {
    if (!window.FPLCloud?.getCurrentUser?.()) {
      return showQuickToast("ล็อกอินด้วย Google ก่อน เพื่อบันทึกชุดตัวกรองไว้ใช้ทุกเครื่องครับ");
    }
    const custom = customScoutPresets();
    if (custom.length >= 10) return showQuickToast("บันทึกได้สูงสุด 10 ชุด ลบชุดเก่าก่อนนะครับ");
    const name = (window.prompt("ตั้งชื่อชุดตัวกรองนี้:", "") || "").trim().slice(0, 40);
    if (!name) return;
    const next = [...custom, { name, ...currentScoutFilters() }];
    state.cloudProfile = { ...(state.cloudProfile || {}), scoutPresets: next };
    window.FPLCloud.saveUserProfile({ scoutPresets: next });
    renderScoutPresetSelect(`c${next.length - 1}`);
    showQuickToast(`บันทึก "${name}" แล้ว`);
  });
  $("#scoutPresetDeleteBtn")?.addEventListener("click", () => {
    const v = $("#scoutPresetSelect")?.value || "";
    if (!v.startsWith("c")) return;
    const custom = customScoutPresets();
    const idx = Number(v.slice(1));
    if (!custom[idx] || !window.confirm(`ลบชุด "${custom[idx].name}" ?`)) return;
    const next = custom.filter((_, i) => i !== idx);
    state.cloudProfile = { ...(state.cloudProfile || {}), scoutPresets: next };
    window.FPLCloud?.saveUserProfile({ scoutPresets: next });
    renderScoutPresetSelect();
  });
}
