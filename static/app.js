/* FPL MAI BIAS — Clean UX/UI Frontend Controller */

const state = {
  cloudProfile: null,
  overview: null,
  playersIndex: [],
  teamId: null,
  teamData: null,
  transferData: null,
  fixturesData: null,
  fdrMode: "overall",
  horizon: 5,
  sandboxOutIds: [],
  sandboxSwaps: [],
  wcLocked: [],
  wcExcluded: [],
  teamBias: {},
};

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

function fmtCost(tenths) {
  return `£${(Number(tenths || 0) / 10).toFixed(1)}m`;
}

function fmtGain(val) {
  const num = Number(val || 0);
  const sign = num > 0 ? "+" : "";
  const cls = num > 0 ? "gain-pos" : num < 0 ? "gain-neg" : "";
  return `<span class="${cls}">${sign}${num.toFixed(1)}</span>`;
}

function fdrClass(fdr, isBlank) {
  if (isBlank) return "fdr-blank";
  const r = Math.round(Number(fdr || 3));
  return `fdr-${Math.max(1, Math.min(5, r))}`;
}

/* Original club-tone jersey palette (all 20 PL clubs covered, copyright-free silhouettes) */
const CLUB_KIT_COLORS = {
  ARS: { body: "#dc2626", sleeve: "#f8fafc", collar: "#f8fafc" },
  AVL: { body: "#6c1d45", sleeve: "#67e8f9", collar: "#67e8f9" },
  BOU: { body: "#dc2626", sleeve: "#111827", collar: "#111827", stripe: "#111827" },
  BRE: { body: "#dc2626", sleeve: "#f8fafc", collar: "#111827", stripe: "#f8fafc" },
  BHA: { body: "#1d4ed8", sleeve: "#1d4ed8", collar: "#f8fafc", stripe: "#f8fafc" },
  BUR: { body: "#6c1d45", sleeve: "#7dd3fc", collar: "#7dd3fc" },
  CHE: { body: "#1d4ed8", sleeve: "#1d4ed8", collar: "#f8fafc" },
  COV: { body: "#7dd3fc", sleeve: "#7dd3fc", collar: "#0f172a" },
  CRY: { body: "#1d4ed8", sleeve: "#dc2626", collar: "#facc15", stripe: "#dc2626" },
  EVE: { body: "#1e40af", sleeve: "#1e40af", collar: "#f8fafc" },
  FUL: { body: "#f8fafc", sleeve: "#111827", collar: "#111827" },
  HUL: { body: "#f59e0b", sleeve: "#111827", collar: "#111827", stripe: "#111827" },
  IPS: { body: "#1d4ed8", sleeve: "#f8fafc", collar: "#f8fafc" },
  LEE: { body: "#f8fafc", sleeve: "#f8fafc", collar: "#facc15" },
  LEI: { body: "#1d4ed8", sleeve: "#1d4ed8", collar: "#facc15" },
  LIV: { body: "#c8102e", sleeve: "#c8102e", collar: "#f8fafc" },
  MCI: { body: "#6cabdd", sleeve: "#6cabdd", collar: "#f8fafc" },
  MUN: { body: "#da291c", sleeve: "#da291c", collar: "#111827" },
  NEW: { body: "#111827", sleeve: "#111827", collar: "#f8fafc", stripe: "#f8fafc" },
  NFO: { body: "#dc2626", sleeve: "#dc2626", collar: "#f8fafc" },
  SOU: { body: "#dc2626", sleeve: "#dc2626", collar: "#111827", stripe: "#f8fafc" },
  SUN: { body: "#dc2626", sleeve: "#f8fafc", collar: "#111827", stripe: "#f8fafc" },
  TOT: { body: "#f8fafc", sleeve: "#1e293b", collar: "#1e293b" },
  WHU: { body: "#7a263a", sleeve: "#7dd3fc", collar: "#7dd3fc" },
  WOL: { body: "#f59e0b", sleeve: "#f59e0b", collar: "#111827" },
};

const LIGHT_KIT_TEAMS = new Set(["TOT", "FUL", "LEE", "MCI", "COV", "WOL"]);

function renderKitSvg(teamShort, pos) {
  const isGk = Number(pos) === 1;
  const kit = isGk
    ? { body: "#22c55e", sleeve: "#15803d", collar: "#052e16" }
    : CLUB_KIT_COLORS[teamShort] || { body: "#475569", sleeve: "#334155", collar: "#e2e8f0" };
  const stripes = kit.stripe
    ? `<rect x="24" y="13" width="5" height="39" fill="${kit.stripe}" opacity="0.9"/>
       <rect x="35" y="13" width="5" height="39" fill="${kit.stripe}" opacity="0.9"/>`
    : "";
  return `
    <svg class="kit-svg" viewBox="0 0 64 58" aria-hidden="true">
      <path d="M18 10 L6 20 L13 31 L19 26 L19 53 L45 53 L45 26 L51 31 L58 20 L46 10 L38 8 C36 13 28 13 26 8 Z"
            fill="${kit.body}" stroke="rgba(15,23,42,0.45)" stroke-width="2" stroke-linejoin="round"/>
      <path d="M18 10 L6 20 L13 31 L19 26 L19 15 Z" fill="${kit.sleeve}"/>
      <path d="M46 10 L58 20 L51 31 L45 26 L45 15 Z" fill="${kit.sleeve}"/>
      ${stripes}
      <path d="M26 8 C28 14 36 14 38 8" fill="none" stroke="${kit.collar}" stroke-width="3" stroke-linecap="round"/>
    </svg>`;
}

let loadingTimer = null;
let loadingPct = 0;

function setLoadingProgress(pct) {
  loadingPct = Math.max(0, Math.min(100, Math.round(pct)));
  const bar = $("#loadingProgressBar");
  const lbl = $("#loadingPercent");
  if (bar) bar.style.width = `${loadingPct}%`;
  if (lbl) lbl.textContent = `${loadingPct}%`;
}

function showLoading(text = "กำลังดึงข้อมูลและคำนวณ...") {
  $("#loadingText").textContent = text;
  $("#loadingOverlay").classList.remove("hidden");
  clearInterval(loadingTimer);
  setLoadingProgress(5);
  loadingTimer = setInterval(() => {
    const cap = 97;
    if (loadingPct < cap) {
      const step = Math.max(0.35, (cap - loadingPct) * 0.055);
      setLoadingProgress(Math.min(cap, loadingPct + step));
    }
  }, 260);
}

function hideLoading() {
  clearInterval(loadingTimer);
  setLoadingProgress(100);
  setTimeout(() => {
    $("#loadingOverlay").classList.add("hidden");
    setLoadingProgress(0);
  }, 120);
}

function showError(msg) {
  const toast = $("#alertToast");
  if (!toast) return;
  if (!msg) {
    toast.classList.add("hidden");
    toast.textContent = "";
    return;
  }
  const friendlyMsg = /failed to fetch|networkerror|load failed/i.test(String(msg))
    ? "เชื่อมต่อเซิร์ฟเวอร์ไม่ได้ (เซิร์ฟเวอร์อาจกำลังปลุกตัว ราว 30 วินาที กรุณาลองใหม่อีกครั้ง)"
    : msg;
  toast.textContent = `⚠️ ${friendlyMsg}`;
  toast.classList.remove("hidden");
}

window.showFplToast = showError;

/* ==================== CLOUD PROFILE SYNC ==================== */

let isApplyingCloudData = false;

function syncProfileToCloud(partial) {
  if (isApplyingCloudData) return;
  window.FPLCloud?.saveUserProfile(partial);
}

// Restore saved squad/overrides for a team from cloud into localStorage when missing locally.
function restoreSavedFromCloud(tid) {
  const cloudSquad = state.cloudProfile?.savedSquads?.[tid];
  const cloudOv = state.cloudProfile?.savedOverrides?.[tid];
  try {
    if (cloudSquad && !localStorage.getItem(`fpl_saved_squad_${tid}`)) {
      localStorage.setItem(`fpl_saved_squad_${tid}`, JSON.stringify(cloudSquad));
    }
  } catch {}
  try {
    if (cloudOv && !localStorage.getItem(`fpl_saved_overrides_${tid}`)) {
      localStorage.setItem(`fpl_saved_overrides_${tid}`, JSON.stringify(cloudOv));
    }
  } catch {}
}

window.onFplCloudAuthChange = function (user, saved) {
  renderCreatorAdminControls(user);
  updateDevModeAdminUI(user);
  state.cloudProfile = user && saved ? saved : null;
  if (!user || !saved) return;
  const cloudTids = new Set([
    ...Object.keys(saved.savedSquads || {}),
    ...Object.keys(saved.savedOverrides || {}),
  ]);
  cloudTids.forEach((tid) => restoreSavedFromCloud(Number(tid)));
  isApplyingCloudData = true;
  try {
    if (saved.theme === "light" || saved.theme === "dark") {
      applyTheme(saved.theme, false);
    }
    if (saved.horizon && saved.horizon >= 3 && saved.horizon <= 6) {
      state.horizon = Number(saved.horizon);
      $("#horizonSelect").value = String(state.horizon);
    }
    if (saved.wcMode === "wildcard" || saved.wcMode === "freehit") {
      $("#wcModeSelect").value = saved.wcMode;
    }
    if (saved.wcBudget) {
      $("#wcBudgetInput").value = Number(saved.wcBudget).toFixed(1);
    }
    if (Array.isArray(saved.wcLocked)) state.wcLocked = saved.wcLocked;
    if (Array.isArray(saved.wcExcluded)) state.wcExcluded = saved.wcExcluded;
    renderWcTags();

    if (saved.teamId) {
      $("#teamIdInput").value = saved.teamId;
      const hasOverride =
        (saved.ftOverride !== undefined && saved.ftOverride !== null) ||
        (saved.bankOverride !== undefined && saved.bankOverride !== null);
      if (saved.ftOverride !== undefined && saved.ftOverride !== null) {
        $("#ftOverrideInput").value = saved.ftOverride;
      }
      if (saved.bankOverride !== undefined && saved.bankOverride !== null) {
        $("#bankOverrideInput").value = Number(saved.bankOverride).toFixed(1);
      }
      loadTeam(saved.teamId, hasOverride, false);
    }
  } finally {
    isApplyingCloudData = false;
  }
};

const API_BASE =
  window.location.hostname.endsWith(".web.app") || window.location.hostname.endsWith(".firebaseapp.com")
    ? "https://fpl-mai-bias.onrender.com"
    : "";

async function apiGet(url) {
  const res = await fetch(`${API_BASE}${url}`);
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

async function apiPost(url, payload) {
  const res = await fetch(`${API_BASE}${url}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

/* ==================== DISPLAY SETTINGS & PWA ==================== */

function applyTheme(theme, persistCloud = true) {
  const normalized = theme === "light" ? "light" : "dark";
  document.documentElement.setAttribute("data-theme", normalized);
  localStorage.setItem("fpl_theme", normalized);
  const btn = $("#themeToggleBtn");
  if (btn) {
    btn.textContent = normalized === "light" ? "🌙 สลับโหมดมืด" : "☀️ สลับโหมดสว่าง";
  }
  const meta = $("#themeColorMeta");
  if (meta) {
    meta.setAttribute("content", normalized === "light" ? "#f4f7fb" : "#0b1120");
  }
  if (persistCloud) syncProfileToCloud({ theme: normalized });
}

function initDisplayAndPwa() {
  const current = document.documentElement.getAttribute("data-theme") || "dark";
  applyTheme(current, false);

  $("#themeToggleBtn")?.addEventListener("click", () => {
    const next = document.documentElement.getAttribute("data-theme") === "light" ? "dark" : "light";
    applyTheme(next);
  });

  // Settings popover toggle
  const popBtn = $("#settingsToggleBtn");
  const popMenu = $("#settingsPopover");
  if (popBtn && popMenu) {
    popBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      popMenu.classList.toggle("hidden");
    });
    popMenu.addEventListener("click", (e) => e.stopPropagation());
    document.addEventListener("click", () => popMenu.classList.add("hidden"));
  }

  // Font selector
  const fontSel = $("#fontSelect");
  if (fontSel) {
    const savedFont = localStorage.getItem("fpl_font");
    if (savedFont) {
      fontSel.value = savedFont;
      document.documentElement.style.setProperty("--font-family", savedFont);
    }
    fontSel.addEventListener("change", (e) => {
      const val = e.target.value;
      document.documentElement.style.setProperty("--font-family", val);
      localStorage.setItem("fpl_font", val);
    });
  }

  // Font size scale (default 1.12 = +2 sizes)
  let currentScale = parseFloat(localStorage.getItem("fpl_font_scale") || "1.12");
  const applyScale = (val) => {
    currentScale = Math.max(0.88, Math.min(1.36, Math.round(val * 100) / 100));
    document.documentElement.style.setProperty("--ui-scale", String(currentScale));
    localStorage.setItem("fpl_font_scale", String(currentScale));
    const lbl = $("#fontScaleLabel");
    if (lbl) lbl.textContent = `${Math.round(currentScale * 100)}%`;
  };
  applyScale(currentScale);
  $("#fontDecBtn")?.addEventListener("click", () => applyScale(currentScale - 0.06));
  $("#fontIncBtn")?.addEventListener("click", () => applyScale(currentScale + 0.06));

  if ("serviceWorker" in navigator) {
    let swRefreshing = false;
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (swRefreshing) return;
      swRefreshing = true;
      window.location.reload();
    });
    navigator.serviceWorker
      .register("/sw.js", { updateViaCache: "none" })
      .then((reg) => {
        reg.update().catch(() => {});
      })
      .catch(() => {});
  }
}

/* ==================== INIT & OVERVIEW ==================== */

async function initApp() {
  initDisplayAndPwa();
  bindEvents();

  const applyOverview = (overview) => {
    state.overview = overview;
    state.playersIndex = overview.players_index || [];
    renderHeaderContext(overview.gw_ctx);
    renderSpotlight(overview.top_spotlight || []);
    populateDatalist(state.playersIndex);
    if (state.teamData?.lineup && $("#captainMatrixBox")) {
      renderPitchTab(state.teamData);
    }
  };

  let usedCache = false;
  try {
    const cachedRaw = localStorage.getItem("fpl_overview_cache_v1");
    if (cachedRaw) {
      const cached = JSON.parse(cachedRaw);
      if (cached?.data && cached?.ts && Date.now() - cached.ts < 30 * 60 * 1000) {
        applyOverview(cached.data);
        usedCache = true;
      }
    }
  } catch {
    // ignore cache parse errors
  }

  try {
    if (!usedCache) {
      showLoading("กำลังโหลดข้อมูลนักเตะและโปรแกรมพรีเมียร์ลีก...");
    }
    const overview = await apiGet("/api/overview");
    applyOverview(overview);
    try {
      localStorage.setItem("fpl_overview_cache_v1", JSON.stringify({ ts: Date.now(), data: overview }));
    } catch {
      // ignore storage quota errors
    }
    syncSharedCreatorsFromCloud();
    initDevTextOverrides();
    initModelWeights();
    const urlTeam = new URLSearchParams(window.location.search).get("team");
    if (urlTeam && /^\d+$/.test(urlTeam)) {
      loadTeam(Number(urlTeam));
    }
  } catch (err) {
    if (!usedCache) showError(err.message);
  } finally {
    if (!usedCache) hideLoading();
  }
}

function renderHeaderContext(gwCtx) {
  if (!gwCtx) return;
  const shortDl = (gwCtx.deadline_thai || "-").replace(" (เวลาไทย)", "");
  const fetchedAt = gwCtx.fetched_at_thai ? ` • ดึงข้อมูล ${gwCtx.fetched_at_thai}` : "";
  $("#deadlinePill").textContent = `GW${gwCtx.next_gw} • ปิด ${shortDl}`;
  $("#deadlinePill").title = gwCtx.timing_advice || "";
  $("#gwSubtitle").textContent = `${gwCtx.timing_advice || `วางแผนสำหรับ ${gwCtx.next_gw_name}`}${fetchedAt}`;

  const wcGwSel = $("#wcTargetGwSelect");
  if (wcGwSel && wcGwSel.options.length === 0) {
    const start = Number(gwCtx.next_gw || 1);
    const opts = [];
    for (let gw = start; gw <= 38; gw++) {
      opts.push(`<option value="${gw}">GW${gw}${gw === start ? " (ถัดไป)" : ""}</option>`);
    }
    wcGwSel.innerHTML = opts.join("");
  }
}

function renderSpotlight(list) {
  const grid = $("#spotlightGrid");
  if (!grid) return;
  grid.innerHTML = list
    .slice(0, 8)
    .map(
      (p) => `
    <div class="spot-card">
      <div>
        <span class="pos-pill pos-${p.pos}">${p.pos_name}</span>
        <strong>${p.web_name}</strong>
        <div class="muted">${p.team_short} • ${fmtCost(p.now_cost)}</div>
      </div>
      <div style="text-align:right">
        <div class="node-xpts">${p.next_gw_xpts.toFixed(1)}</div>
        <div class="muted">6GW: ${p.horizon_xpts.toFixed(1)}</div>
      </div>
    </div>`
    )
    .join("");
}

function populateDatalist(players) {
  const dl = $("#playersDatalist");
  if (!dl) return;
  dl.innerHTML = players
    .map((p) => `<option value="${p.web_name} (${p.team_short}) - ${fmtCost(p.now_cost)} [#${p.id}]"></option>`)
    .join("");
}

function parseDatalistPlayerId(inputVal) {
  if (!inputVal) return null;
  const m = inputVal.match(/\[#(\d+)\]/);
  if (m) return Number(m[1]);
  const q = inputVal.trim().toLowerCase();
  const hit = state.playersIndex.find(
    (p) => p.web_name.toLowerCase() === q || p.full_name.toLowerCase() === q
  );
  return hit ? hit.id : null;
}

/* ==================== LOAD TEAM & MANAGER BAR ==================== */

function getModelWeightsParam() {
  const readVal = (sel, def) => {
    const v = $(sel)?.value;
    return v === "" || v === undefined ? def : Number(v);
  };
  return [
    readVal("#mwPrevMax", 10),
    readVal("#mwL5", 35),
    readVal("#mwSeason", 25),
    readVal("#mwL3", 15),
    readVal("#mwL1", 10),
    readVal("#mwL10", 5),
    readVal("#mwVenue", 30),
  ].join(",");
}

let transfersLoadedForTeam = null;

async function loadTransfersForTeam(teamId) {
  if (!teamId) return;
  const params = new URLSearchParams({ horizon: String(state.horizon) });
  const ftVal = $("#ftOverrideInput").value;
  const bankVal = $("#bankOverrideInput").value;
  if (ftVal !== "") params.set("ft", String(parseInt(ftVal, 10)));
  if (bankVal !== "") params.set("bank", String(Math.round(parseFloat(bankVal) * 10)));
  params.set("mw", getModelWeightsParam());
  const biasPairs = Object.entries(state.teamBias || {})
    .filter(([, v]) => Math.abs(Number(v)) > 0)
    .map(([k, v]) => `${k}:${Number(v).toFixed(2)}`);
  if (biasPairs.length > 0) params.set("bias", biasPairs.join(","));

  try {
    showLoading("กำลังคำนวณแผนเปลี่ยนตัว (Top 100)...");
    const transferData = await apiGet(`/api/transfers/${teamId}?${params.toString()}`);
    state.transferData = transferData;
    transfersLoadedForTeam = teamId;
    renderTransfersTab(transferData);
  } catch (err) {
    const eb = $("#errorBanner");
    if (eb) {
      eb.innerHTML = `<span>❌ โหลดทีมไม่สำเร็จ: ${err.message || "เกิดข้อผิดพลาด"}</span> <button type="button" id="retryLoadTeamBtn" class="btn btn-secondary btn-sm" style="margin-left:8px;">🔄 ลองใหม่</button>`;
      eb.classList.remove("hidden");
      $("#retryLoadTeamBtn")?.addEventListener("click", () => {
        eb.classList.add("hidden");
        loadTeam(teamId, useOverrides, saveCloud, true);
      });
    } else {
      showError(`โหลดทีมไม่สำเร็จ: ${err.message}`);
    }
  } finally {
    hideLoading();
  }
}

async function loadTeam(teamId, useOverrides = false, saveCloud = true, forceRefresh = false) {
  if (!teamId) {
    showError("กรุณากรอกเลข FPL Team ID ก่อนครับ");
    return;
  }
  showError("");
  state.teamId = Number(teamId);
  $("#teamIdInput").value = state.teamId;
  $$(".demo-trigger-btn").forEach((b) => b.classList.add("hidden"));
  restoreSavedFromCloud(state.teamId);

  const params = new URLSearchParams({ horizon: String(state.horizon) });
  if (useOverrides) {
    const ftVal = $("#ftOverrideInput").value;
    const bankVal = $("#bankOverrideInput").value;
    if (ftVal !== "") params.set("ft", String(parseInt(ftVal, 10)));
    if (bankVal !== "") params.set("bank", String(Math.round(parseFloat(bankVal) * 10)));
  }
  const biasPairs = Object.entries(state.teamBias || {})
    .filter(([, v]) => Math.abs(Number(v)) > 0)
    .map(([k, v]) => `${k}:${Number(v).toFixed(2)}`);
  if (biasPairs.length > 0) {
    params.set("bias", biasPairs.join(","));
  }

  params.set("mw", getModelWeightsParam());
  const cacheKey = `fpl_team_cache_v1_${teamId}_${params.toString()}`;
  let usedTeamCache = false;
  if (!useOverrides && !forceRefresh) {
    try {
      const raw = localStorage.getItem(cacheKey);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed?.data && parsed?.ts && Date.now() - parsed.ts < 30 * 60 * 1000) {
          try {
            const ovRaw = localStorage.getItem(`fpl_saved_overrides_${teamId}`);
            if (ovRaw) {
              const ov = JSON.parse(ovRaw);
              if (ov.ft !== undefined && ov.ft !== null && $("#ftOverrideInput")) $("#ftOverrideInput").value = ov.ft;
              if (ov.bank !== undefined && ov.bank !== null && $("#bankOverrideInput")) $("#bankOverrideInput").value = ov.bank;
            }
          } catch {}
          const teamData = parsed.data;
          try {
            const savedRaw = localStorage.getItem(`fpl_saved_squad_${teamId}`);
            if (savedRaw) {
              const savedLu = JSON.parse(savedRaw);
              if (savedLu?.starters?.length === 11) {
                teamData.lineup = { ...teamData.lineup, ...savedLu };
                $("#resetSavedSquadBtn")?.classList.remove("hidden");
              }
            }
          } catch {}
          state.teamData = teamData;
          state.transferData = null;
          transfersLoadedForTeam = null;
          state.sandboxOutIds = [];
          state.sandboxSwaps = [];
          renderHeaderContext(teamData.gw_ctx);
          renderManagerMeta(teamData.manager);
          renderPitchTab(teamData);
          usedTeamCache = true;
        }
      }
    } catch {
      // ignore cache errors
    }
  }
  if (usedTeamCache) return;

  try {
    showLoading(`กำลังโหลดทีม #${teamId}...`);
    const teamData = await apiGet(`/api/team/${teamId}?${params.toString()}`);
    try {
      localStorage.setItem(cacheKey, JSON.stringify({ ts: Date.now(), data: teamData }));
    } catch {
      // ignore quota errors
    }
    state.teamData = teamData;
    state.transferData = null;
    transfersLoadedForTeam = null;
    state.sandboxOutIds = [];
    state.sandboxSwaps = [];

    if (!useOverrides && !forceRefresh) {
      $("#ftOverrideInput").value = teamData.manager.available_ft;
      $("#bankOverrideInput").value = (teamData.manager.bank / 10).toFixed(1);
    }
    try {
      const ovRaw = localStorage.getItem(`fpl_saved_overrides_${teamId}`);
      if (ovRaw && !forceRefresh) {
        const ov = JSON.parse(ovRaw);
        if (ov.ft !== undefined && ov.ft !== null && $("#ftOverrideInput")) $("#ftOverrideInput").value = ov.ft;
        if (ov.bank !== undefined && ov.bank !== null && $("#bankOverrideInput")) $("#bankOverrideInput").value = ov.bank;
      }
    } catch {}
    try {
      const savedRaw = localStorage.getItem(`fpl_saved_squad_${teamId}`);
      if (savedRaw && !forceRefresh) {
        const savedLu = JSON.parse(savedRaw);
        if (savedLu?.starters?.length === 11) {
          teamData.lineup = { ...teamData.lineup, ...savedLu };
          $("#resetSavedSquadBtn")?.classList.remove("hidden");
        }
      } else {
        $("#resetSavedSquadBtn")?.classList.add("hidden");
      }
    } catch {
      // ignore
    }
    $("#wcBudgetInput").value = (teamData.manager.total_sellable_value / 10).toFixed(1);

    if (saveCloud) {
      syncProfileToCloud({
        teamId: state.teamId,
        ftOverride:
          useOverrides && $("#ftOverrideInput").value !== "" ? parseInt($("#ftOverrideInput").value, 10) : null,
        bankOverride:
          useOverrides && $("#bankOverrideInput").value !== "" ? parseFloat($("#bankOverrideInput").value) : null,
        horizon: state.horizon,
      });
    }

    renderHeaderContext(teamData.gw_ctx);
    renderManagerMeta(teamData.manager);
    renderPitchTab(teamData);
    try { renderSandbox(); } catch {}
    if ($("#tab-live")?.classList.contains("active")) {
      loadLivePoints(teamId);
    }
    preloadCreatorsSequentially();
    setTimeout(() => {
      if (state.teamId === teamId && !state.transferData) {
        apiGet(`/api/transfers/${teamId}?horizon=${state.horizon}&mw=${encodeURIComponent(getModelWeightsParam())}`)
          .then((tr) => {
            if (state.teamId === teamId && tr) {
              state.transferData = tr;
              transfersLoadedForTeam = teamId;
            }
          })
          .catch(() => {});
      }
    }, 1500);
  } catch (err) {
    const eb = $("#errorBanner");
    if (eb) {
      eb.innerHTML = `<span>❌ โหลดทีมไม่สำเร็จ: ${err.message || "เกิดข้อผิดพลาด"}</span> <button type="button" id="retryLoadTeamBtn" class="btn btn-secondary btn-sm" style="margin-left:8px;">🔄 ลองใหม่</button>`;
      eb.classList.remove("hidden");
      $("#retryLoadTeamBtn")?.addEventListener("click", () => {
        eb.classList.add("hidden");
        loadTeam(teamId, useOverrides, saveCloud, true);
      });
    } else {
      showError(`โหลดทีมไม่สำเร็จ: ${err.message}`);
    }
  } finally {
    hideLoading();
  }
}

function renderManagerMeta(mgr) {
  $("#managerBar")?.classList.remove("hidden");
  const chipFullNames = { WC: "Wildcard", FH: "Free Hit", BB: "Bench Boost", TC: "Triple Captain" };
  const chipsHtml = (mgr.available_chips || [])
    .map((c) => {
      const fullName = chipFullNames[c.short] || c.label || c.short;
      const statusText = c.available ? "ยังไม่ได้ใช้ (พร้อมใช้)" : "ใช้แล้ว";
      const bg = c.available ? "rgba(16, 185, 129, 0.16)" : "rgba(100, 116, 139, 0.18)";
      const fg = c.available ? "#10b981" : "var(--muted)";
      const brd = c.available ? "rgba(16, 185, 129, 0.45)" : "var(--border)";
      return `<button type="button" class="chip-badge ${c.available ? "avail" : "used"}" title="${fullName} — ${statusText}" onclick="window.showFplToast && window.showFplToast('${fullName}: ${statusText}')" style="font-size:12px;font-weight:800;padding:4px 10px;border-radius:8px;background:${bg};color:${fg};border:1px solid ${brd};cursor:pointer;text-decoration:none;">${c.short}</button>`;
    })
    .join("");

  const currRank = Number(mgr.overall_rank || 0);
  const prevRank = Number(mgr.prev_overall_rank || 0);
  const rankBadge =
    prevRank > 0 && currRank > 0
      ? currRank < prevRank
        ? `<span style="display:inline-flex;align-items:center;justify-content:center;width:18px;height:18px;border-radius:999px;background:#16a34a;color:#fff;font-size:10px;font-weight:900;" title="อันดับดีขึ้นจาก #${prevRank.toLocaleString()}">▼</span>`
        : currRank > prevRank
        ? `<span style="display:inline-flex;align-items:center;justify-content:center;width:18px;height:18px;border-radius:999px;background:#dc2626;color:#fff;font-size:10px;font-weight:900;" title="อันดับลดลงจาก #${prevRank.toLocaleString()}">▲</span>`
        : ""
      : "";

  const kpiCard = "display:inline-flex;flex-direction:column;justify-content:center;padding:5px 11px;border-radius:10px;background:var(--bg-card);color:var(--text);border:1px solid var(--border);line-height:1.25;";
  $("#managerMeta").innerHTML = `
    <span style="display:inline-flex;align-items:center;gap:6px;padding:6px 12px;border-radius:12px;background:linear-gradient(135deg,#ea580c,#f97316);color:#ffffff;font-weight:800;font-size:13.5px;box-shadow:0 2px 8px rgba(234,88,12,0.25);">👤 ${mgr.team_name}</span>
    <div style="${kpiCard}"><span class="muted" style="font-size:11px;">แต้มรวม • อันดับโลก</span><span style="display:inline-flex;align-items:center;gap:5px;font-size:13px;color:var(--text);"><strong>${Number(mgr.overall_points).toLocaleString()}</strong> <span class="muted">(#${currRank.toLocaleString()})</span> ${rankBadge}</span></div>
    <div style="${kpiCard}"><span class="muted" style="font-size:11px;">💎 มูลค่าทีม</span><strong style="font-size:13px;color:var(--emerald-bright);">${fmtCost(mgr.total_market_value || mgr.total_sellable_value)}</strong></div>
    <div style="${kpiCard}"><span class="muted" style="font-size:11px;">💰 ขายจริง</span><strong style="font-size:13px;color:var(--text);">${fmtCost(mgr.total_sellable_value)}</strong></div>
    <div style="${kpiCard}"><span class="muted" style="font-size:11px;">💵 เงินสด</span><strong style="font-size:13px;color:#10b981;">${fmtCost(mgr.bank ?? mgr.entry_bank ?? 0)}</strong></div>
    <span style="display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap;">${chipsHtml}</span>
  `;

  const wcBudget = $("#wcBudgetInput");
  if (wcBudget && mgr.total_sellable_value) {
    wcBudget.value = (Number(mgr.total_sellable_value) / 10).toFixed(1);
  }

  const lgSel = $("#leagueSelect");
  if (lgSel) {
    const leagues = mgr.classic_leagues || [];
    lgSel.innerHTML = `<option value="">-- เลือกลีกของทีมฉัน (${leagues.length}) --</option>` +
      leagues.map((l) => `<option value="${l.id}">${l.name} (#${l.rank || "-"})</option>`).join("");
  }
  const slot = $("#settingsTeamSlot");
  const searchBox = $("#topbarSearchBox");
  const overridesBox = $("#overridesBox");
  if (slot) {
    if (searchBox && searchBox.parentElement !== slot) slot.appendChild(searchBox);
    if (overridesBox && overridesBox.parentElement !== slot) slot.appendChild(overridesBox);
    slot.classList.remove("hidden");
  }

  // Save to Multi-Team Switcher (#13)
  try {
    const list = JSON.parse(localStorage.getItem("fpl_saved_teams_v1") || "[]").filter((x) => Number(x.id) !== Number(mgr.team_id));
    list.unshift({ id: Number(mgr.team_id), name: mgr.team_name || `Team #${mgr.team_id}` });
    localStorage.setItem("fpl_saved_teams_v1", JSON.stringify(list.slice(0, 5)));
    renderSavedTeamsPills();
  } catch {
    // ignore
  }
}

function renderSavedTeamsPills() {
  const row = $("#savedTeamsRow");
  const box = $("#savedTeamsPills");
  if (!row || !box) return;
  let list = [];
  try {
    list = JSON.parse(localStorage.getItem("fpl_saved_teams_v1") || "[]");
  } catch {
    list = [];
  }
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

async function loadLivePoints(tid) {
  if (!tid) return;
  $("#welcomeCard")?.classList.add("hidden");
  $("#livePointsCard")?.classList.remove("hidden");
  const strip = $("#livePointsStrip");
  if (!strip) return;
  strip.classList.remove("hidden");
  strip.innerHTML = `<span class="muted">🔴 กำลังดึงคะแนนสด GW ปัจจุบัน...</span>`;
  try {
    const res = await apiGet(`/api/live/${tid}`);
    state.lastLiveData = res;
    const all = res.players || [];
    const nameCounts = {};
    all.forEach((p) => {
      const nm = p.web_name || "";
      nameCounts[nm] = (nameCounts[nm] || 0) + 1;
    });
    const starters = all.filter((p) => p.mult > 0);
    const bench = all.filter((p) => p.mult === 0);
    const rows = { 1: [], 2: [], 3: [], 4: [] };
    starters.forEach((p) => (rows[p.pos] || rows[3]).push(p));

    const liveCard = (p) => {
      const badge =
        p.mult >= 2
          ? `<span class="cap-badge badge-c">${p.mult >= 3 ? "TC" : "C"}</span>`
          : p.is_vice
          ? `<span class="cap-badge badge-vc">VC</span>`
          : `<span class="cap-spacer"></span>`;
      const ptsShown = p.pts * Math.max(1, p.mult);
      const bonusVal = Number(p.bonus ?? p.est_bonus ?? 0);
      const bonusBadge = bonusVal > 0 ? ` <span style="color:#d97706;font-weight:700;">(+${bonusVal}B)</span>` : "";
      const evIcons = [];
      if (Number(p.goals_scored || 0) > 0) evIcons.push("⚽".repeat(Math.min(3, Number(p.goals_scored))));
      if (Number(p.assists || 0) > 0) evIcons.push("🅰️".repeat(Math.min(3, Number(p.assists))));
      if (Number(p.clean_sheets || 0) > 0 && Number(p.pos) <= 3) evIcons.push("🧤");
      if (Number(p.defensive_contribution || 0) >= 10) evIcons.push("🛡️");
      const ev = evIcons.join("");
      return `
        <div class="player-node">
          <div class="kit-row">
            <span class="cap-spacer"></span>
            <div class="kit-wrap">${renderKitSvg(p.team_short || "", p.pos)}</div>
            ${badge}
          </div>
          <div class="node-name">${nameCounts[p.web_name] > 1 ? `${p.web_name} (${p.team_short})` : p.web_name}</div>
          <div class="node-footer">
            <span class="node-xpts" style="font-size:16px;font-weight:900;">${ptsShown}</span>
          </div>
          <div class="node-xg-row" style="font-size:10px;font-weight:700;opacity:0.75;color:var(--text);">${p.minutes}' &bull; BPS ${p.bps}</div>${ev || bonusBadge ? `
          <div class="node-ev-row" style="font-size:11px;line-height:1.2;margin-top:2px;">${ev || ""}${bonusBadge || ""}</div>` : ""}
        </div>`;
    };

    const autoSubHtml = (res.auto_subs || []).length
      ? `<div class="muted" style="font-size:12px;margin-bottom:8px;">🔄 Auto-Sub: ${res.auto_subs.join(" • ")}</div>`
      : "";
    strip.innerHTML = `
      <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;margin-bottom:6px;">
        <strong>🔴 คะแนนสด GW${res.gw}: <span style="color:var(--emerald);font-size:18px;">${res.total_live_pts} แต้ม</span></strong>
      </div>
      ${autoSubHtml}
      <div class="football-pitch">
        <div class="pitch-row">${rows[1].map(liveCard).join("")}</div>
        <div class="pitch-row">${rows[2].map(liveCard).join("")}</div>
        <div class="pitch-row">${rows[3].map(liveCard).join("")}</div>
        <div class="pitch-row">${rows[4].map(liveCard).join("")}</div>
      </div>
      <div class="bench-dock">
        <div class="bench-label">ตัวสำรอง</div>
        <div class="bench-row">${bench.map(liveCard).join("")}</div>
      </div>`;
  } catch (err) {
    strip.innerHTML = `<span class="muted">❌ ${err.message}</span>`;
  }
}

/* ==================== TAB 1: PITCH & SIDEBAR ==================== */

function renderChipStrategy(data) {
  const el = $("#chipStrategyContent");
  const availChips = data?.manager?.available_chips || [];
  if (!el || !availChips.length) return;
  const nextGw = Number(data.gw_ctx?.next_gw || 1);
  const tips = {
    WC: `แนะนำเก็บไว้ปรับโครงสร้างทีมช่วงโปรแกรมเปลี่ยน (GW${Math.min(38, nextGw + 3)}–GW${Math.min(38, nextGw + 6)})`,
    FH: "แนะนำเก็บไว้ใช้ช่วง Blank GW ที่มีทีมเตะน้อยกว่า 8 คู่",
    BB: "ใช้ช่วง Double GW หรือสัปดาห์ที่ตัวสำรอง 4 คนคาดหวัง ≥ 14 xPts",
    TC: "ใช้กับตัวท็อป (xPts ≥ 8.0) ในเกมเหย้าที่เจอทีมท้ายตารางหรือ Double GW",
  };
  el.innerHTML = availChips
    .map((c) => {
      const tip = tips[c.short] || "";
      return `<div style="margin-top:4px;">${!c.available ? `✅ <s>${c.label} (${c.short})</s> (ใช้แล้ว)` : `🟢 <strong>${c.label} (${c.short})</strong>: ${tip}`}</div>`;
    })
    .join("");
}

// Formation derived from the active starting XI (DEF-MID-FWD), not the backend label
function formationOf(lu) {
  const count = (pos) => (lu?.starters || []).filter((p) => Number(p.pos) === pos).length;
  return `${count(2)}-${count(3)}-${count(4)}`;
}

/* ==================== SHARED PLANNING HELPERS (Chip Advisor / Bench Boost / Transfer Planner) ==================== */

const BB_THRESHOLD_XPTS = 14; // bench xPts needed before a Bench Boost is considered worth it

// Multiplier for one fixture relative to a neutral 1.0 fixture. Blank = 0, double ≈ 1.8x (two games).
function gwFixtureMult(fx) {
  if (!fx) return 1;
  if (fx.is_blank || fx.label === "BLANK") return 0;
  const fdr = Number(fx.fdr ?? fx.overall_fdr ?? 3);
  const fdrMult = Math.max(0.6, 1 + (3 - fdr) * 0.12);
  const isHome = fx.is_home ?? String(fx.label || "").includes("(H)");
  const mult = fdrMult * (isHome ? 1.06 : 0.94);
  return fx.is_double ? mult * 1.8 : mult;
}

// Fixture of a player at GW offset k (0 = next GW). Falls back to the FDR matrix when the player has no fixture list.
function playerFixtureAt(p, k) {
  if (Array.isArray(p.upcoming_fixtures) && p.upcoming_fixtures.length) return p.upcoming_fixtures[k] || null;
  const team = state.fixturesData?.teams?.find((t) => t.short_name === p.team_short);
  const cell = team?.cells?.[k];
  if (!cell) return null;
  return {
    fdr: cell.overall_fdr,
    is_blank: cell.is_blank,
    is_double: cell.is_double,
    is_home: cell.fixtures?.[0]?.is_home,
    label: cell.label,
  };
}

const isBlankAt = (p, k) => {
  const fx = playerFixtureAt(p, k);
  return !!fx && (!!fx.is_blank || fx.label === "BLANK");
};
const isDoubleAt = (p, k) => !!playerFixtureAt(p, k)?.is_double;

// Average xPts per GW across the current horizon (used when the next GW itself is a blank)
function avgGwXpts(p) {
  return Number(p.horizon_xpts || 0) / Math.max(1, Number(state.horizon || 5));
}

// Estimated xPts for a player in GW offset k: normalise the backend next-GW value by its own fixture, then rescale by fixture k
function estGwXpts(p, k) {
  const ptsNext = Number(p.xpts ?? p.next_gw_xpts ?? 0);
  const refMult = gwFixtureMult(playerFixtureAt(p, 0));
  const unit = refMult > 0 ? ptsNext / refMult : avgGwXpts(p);
  return Math.max(0, unit * gwFixtureMult(playerFixtureAt(p, k)));
}

// Average FDR over n GWs starting at offset k (blank counts as 5)
function avgFdrRun(p, k, n) {
  const vals = [];
  for (let j = k; j < k + n; j++) {
    const fx = playerFixtureAt(p, j);
    if (!fx) continue;
    vals.push(fx.is_blank ? 5 : Number(fx.fdr ?? fx.overall_fdr ?? 3));
  }
  return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : 3;
}

// Best XI from [{pos, pts}] under FPL formation limits; captain counted twice
function bestXiPoints(items) {
  const byPos = { 1: [], 2: [], 3: [], 4: [] };
  items.forEach((i) => byPos[i.pos] && byPos[i.pos].push(i.pts));
  Object.values(byPos).forEach((arr) => arr.sort((a, b) => b - a));
  const mins = { 2: 3, 3: 2, 4: 1 };
  const maxs = { 2: 5, 3: 5, 4: 3 };
  const core = [2, 3, 4].flatMap((pos) => byPos[pos].slice(0, mins[pos]));
  const extras = [2, 3, 4].flatMap((pos) => byPos[pos].slice(mins[pos], maxs[pos])).sort((a, b) => b - a);
  const remaining = 10 - core.length;
  const starters = [...byPos[1].slice(0, 1), ...core, ...extras.slice(0, Math.max(0, remaining))];
  if (!starters.length) return 0;
  return starters.reduce((s, v) => s + v, 0) + Math.max(...starters);
}

/* ---------- Bench Boost value (badge + box next to the bench) ---------- */

function renderBenchBoost(lu, getGwXpts, gwOffset) {
  const box = $("#benchBoostScoreBox");
  const badge = $("#bbBadge");
  if (!lu || !box) return;
  const bench = lu.bench || [];
  const benchXpts = bench.reduce((s, p) => s + getGwXpts(p), 0);
  const playing = bench.filter((p) => Number(p.xmins || 0) >= 60).length;
  const doubles = bench.filter((p) => isDoubleAt(p, gwOffset)).length;
  const worth = benchXpts >= BB_THRESHOLD_XPTS && playing >= 3;
  const gwNo = Number(lu.gw || 1) + gwOffset;

  if (badge) {
    badge.className = `verdict-pill ${worth ? "worth" : "avoid"}`;
    badge.textContent = worth ? "✅ คุ้ม BB" : "❌ ไม่คุ้ม BB";
    badge.title = `เกณฑ์: สำรองรวม ≥ ${BB_THRESHOLD_XPTS} xPts และลงเล่น ≥60 นาที อย่างน้อย 3 คน`;
  }
  box.innerHTML = `<strong>🪑 Bench Boost:</strong> สำรองรวม <strong>${benchXpts.toFixed(1)} xPts</strong> (ค่า BB ≈ +${benchXpts.toFixed(1)}) • ลงเล่น ≥60' ${playing}/${bench.length} คน • DGW ในสำรอง ${doubles} คน • <span>${
    worth
      ? `🔥 คุ้มกด BB ใน GW${gwNo}`
      : `⏳ ยังไม่คุ้มใน GW${gwNo} (เกณฑ์ ${BB_THRESHOLD_XPTS}+ xPts)${doubles ? "" : " — รอ Double GW"}`
  }</span>`;
}

/* ---------- Chip Strategy Advisor (WC / FH / BB / TC over 5 GWs) ---------- */

const CHIP_NAMES = { WC: "Wildcard", FH: "Free Hit", BB: "Bench Boost", TC: "Triple Captain" };
const CHIP_ORDER = ["WC", "FH", "BB", "TC"];

function renderChipAdvisor(data) {
  const box = $("#chipAdvisorCard");
  if (!box) return;
  const lu = data?.lineup;
  const chips = data?.manager?.available_chips || [];
  if (!lu?.starters?.length || !chips.length) {
    box.classList.add("hidden");
    return;
  }
  box.classList.remove("hidden");

  const starters = lu.starters || [];
  const bench = lu.bench || [];
  const squad = [...starters, ...bench];
  const startGw = Number(data.gw_ctx?.next_gw || lu.gw || 1);
  const pct = (v) => Math.max(0, Math.min(100, Math.round(v)));

  const weeks = Array.from({ length: 5 }, (_, k) => {
    const benchXpts = bench.reduce((s, p) => s + estGwXpts(p, k), 0);
    const doubleBench = bench.filter((p) => isDoubleAt(p, k)).length;
    const top = starters
      .map((p) => ({ name: p.web_name, v: estGwXpts(p, k) }))
      .sort((a, b) => b.v - a.v)[0] || { name: "-", v: 0 };
    const blanked = squad.filter((p) => isBlankAt(p, k));
    const fhLost = blanked.reduce((s, p) => s + avgGwXpts(p), 0);
    const poorRun = squad.filter((p) => avgFdrRun(p, k, 3) >= 3.5).length;
    return {
      gw: startGw + k,
      blanks: blanked.length,
      doubles: squad.filter((p) => isDoubleAt(p, k)).length,
      benchXpts,
      doubleBench,
      top,
      fhLost,
      poorRun,
      scores: {
        BB: pct((benchXpts / BB_THRESHOLD_XPTS) * 100),
        TC: pct((top.v / 9) * 100),
        FH: pct((fhLost / 16) * 100),
        WC: pct((poorRun / 10) * 100),
      },
    };
  });

  const reasonOf = (code, w) => {
    if (code === "BB") return `สำรองรวม ${w.benchXpts.toFixed(1)} xPts • DGW ในสำรอง ${w.doubleBench} คน`;
    if (code === "TC") return `ตัวท็อป ${w.top.name} ${w.top.v.toFixed(1)} xPts`;
    if (code === "FH") return `Blank ${w.blanks} คนในทีม • เสียประมาณ ${w.fhLost.toFixed(1)} แต้ม`;
    return `โปรแกรมยาก ${w.poorRun} คน (3 นัดข้างหน้า)`;
  };
  const verdictOf = (s) =>
    s >= 70 ? { cls: "free", txt: "🟢 แนะนำ" } : s >= 45 ? { cls: "worth", txt: "🟡 พอใช้" } : { cls: "roll", txt: "⚪ ยังไม่ควร" };

  const rows = CHIP_ORDER.map((code) => {
    const chip = chips.find((c) => c.short === code);
    if (!chip) return "";
    if (!chip.available) {
      return `<div class="adv-row used"><span class="adv-chip">${code}</span><span class="muted">${CHIP_NAMES[code]} • ใช้แล้ว</span></div>`;
    }
    const best = weeks.reduce((a, b) => (b.scores[code] > a.scores[code] ? b : a));
    const s = best.scores[code];
    const v = verdictOf(s);
    return `
      <div class="adv-row">
        <span class="adv-chip">${code}</span>
        <div class="adv-main">
          <div class="adv-top"><strong>GW${best.gw}</strong> <span class="verdict-pill ${v.cls}">${v.txt}</span> <span class="muted" style="font-size:11px;">${CHIP_NAMES[code]}</span></div>
          <div class="adv-bar"><span style="width:${s}%"></span></div>
          <div class="muted adv-reason">${reasonOf(code, best)}</div>
        </div>
        <span class="adv-score">${s}</span>
      </div>`;
  }).join("");

  const strip = weeks.map((w) => `GW${w.gw} B${w.blanks}/D${w.doubles}`).join(" · ");
  box.innerHTML = `
    <div class="eo-head"><h3>🧠 Chip Strategy Advisor</h3></div>
    <p class="muted" style="font-size:11px;margin:4px 0 8px;">คะแนน 0–100 จาก xPts ประมาณการ + Blank/Double ใน 5 GW (B = ตัวที่ Blank, D = ตัวที่ Double)</p>
    <div class="adv-list">${rows}</div>
    <div class="muted adv-foot">${strip}</div>`;
}

/* ---------- EO vs Template Safety (sidebar) ---------- */

function renderEoSafety(data) {
  const box = $("#eoSafetyCard");
  if (!box) return;
  const xi = data?.lineup?.starters || [];
  if (!xi.length) {
    box.classList.add("hidden");
    return;
  }
  box.classList.remove("hidden");

  const eoOf = (p) => Number(p.selected_by_percent || 0);
  const squadEo = xi.reduce((s, p) => s + eoOf(p), 0) / xi.length;
  // Safety: each XI slot contributes up to 40% EO → 100 = every starter is a mainstream pick
  const safety = Math.round((xi.reduce((s, p) => s + Math.min(eoOf(p), 40), 0) / (xi.length * 40)) * 100);
  const template = [...(state.playersIndex || [])].sort((a, b) => eoOf(b) - eoOf(a)).slice(0, 11);
  const templateIds = new Set(template.map((p) => Number(p.id)));
  const templateEo = template.length ? template.reduce((s, p) => s + eoOf(p), 0) / template.length : 0;
  const overlap = xi.filter((p) => templateIds.has(Number(p.id))).length;
  const diffs = xi.filter((p) => eoOf(p) < 10).length;
  const shields = xi.filter((p) => eoOf(p) >= 30).length;
  const tone =
    safety >= 70
      ? { cls: "free", txt: "🛡️ ตามฝูงใหญ่" }
      : safety >= 45
      ? { cls: "worth", txt: "⚖️ สมดุล" }
      : { cls: "avoid", txt: "⚔️ Differential สูง" };

  box.innerHTML = `
    <div class="eo-head"><h3>🛡️ EO &amp; Template Safety</h3><span class="verdict-pill ${tone.cls}">${tone.txt}</span></div>
    <div class="eo-score-row">
      <div><div class="muted" style="font-size:11px;">Safety Score</div><strong class="eo-big">${safety}</strong><span class="muted">/100</span></div>
      <div><div class="muted" style="font-size:11px;">ตรงกับ Template</div><strong>${overlap}/11</strong> <span class="muted" style="font-size:11px;">คน</span></div>
    </div>
    <div class="eo-meter-row"><span>EO เฉลี่ย XI</span><div class="eo-bar"><span style="width:${Math.min(100, squadEo)}%"></span></div><strong>${squadEo.toFixed(1)}%</strong></div>
    <div class="eo-meter-row"><span>Template (11 ยอดนิยม)</span><div class="eo-bar eo-bar-ref"><span style="width:${Math.min(100, templateEo)}%"></span></div><strong>${templateEo.toFixed(1)}%</strong></div>
    <div class="muted eo-foot">🛡️ EO≥30%: ${shields} คน • ⚔️ EO&lt;10%: ${diffs} คน • Safety = EO ของ XI (cap 40% ต่อคน)</div>`;
}

/* ==================== WIDGETS: ROTATION / SUSPENSION / CAPTAINCY / CLUB xG / BDGW / FORM-FIXTURE ==================== */

const ROTATION_XMIN_THRESHOLD = 75; // xMin below this flags a rotation risk
const OUT_STATUSES = new Set(["i", "s", "u", "n"]);
const FORM_MATRIX_HORIZON = 5; // GWs used to compute fixture ease
const FORM_MATRIX_TOP_N = 30; // players plotted on the 4-quadrant matrix

// Per-player availability (chance_of_playing, yellow_cards) from /api/injuries, loaded once
let availabilityIndex = null; // Map<player id, row>
let availabilityLoading = false;

async function ensureAvailabilityIndex() {
  if (availabilityIndex || availabilityLoading) return;
  availabilityLoading = true;
  try {
    const res = await apiGet("/api/injuries?min_eo=0&status=all");
    availabilityIndex = new Map((res.players || []).map((p) => [Number(p.id), p]));
  } catch {
    availabilityIndex = new Map(); // fall back to xMin-only signals; avoids retry loops
  } finally {
    availabilityLoading = false;
  }
  if (state.teamData?.lineup) renderPitchTab(state.teamData);
}

function rotationRiskOf(p) {
  const xm = Number(p.xmins || 0);
  const avail = availabilityIndex?.get(Number(p.id));
  const chance = avail ? Number(avail.chance_of_playing ?? 100) : 100;
  return { risky: xm < ROTATION_XMIN_THRESHOLD || chance < 100, xm, chance };
}

// #12 Suspension & yellow-card tracker: squad players on 4 or 9 yellows (one card from a ban)
function renderSuspensionStrip(data) {
  const box = $("#suspensionStrip");
  if (!box) return;
  const squadIds = new Set((data?.squad || []).map((s) => Number(s.id)));
  const rows = [...(availabilityIndex?.values() || [])]
    .filter((p) => squadIds.has(Number(p.id)) && [4, 9].includes(Number(p.yellow_cards)))
    .sort((a, b) => Number(b.yellow_cards) - Number(a.yellow_cards) || String(a.web_name).localeCompare(String(b.web_name)));
  if (!rows.length) {
    box.classList.add("hidden");
    box.innerHTML = "";
    return;
  }
  box.classList.remove("hidden");
  box.innerHTML =
    `<span class="susp-title">🟨 Suspension Watch</span>` +
    rows
      .map((p) => `<span class="susp-chip"><strong>${p.web_name}</strong> <span class="muted">${p.team_short}</span> • ${p.yellow_cards} เหลือง • อีก 1 ใบโดนแบน</span>`)
      .join("");
}

// #16 Captaincy poll: community favourite (highest EO) vs model pick (highest xPts)
function renderCaptaincyPoll() {
  const box = $("#captaincyPollBox");
  if (!box) return;
  const pool = (state.playersIndex || []).filter((p) => !OUT_STATUSES.has(String(p.status)));
  if (!pool.length) {
    box.classList.add("hidden");
    return;
  }
  const eoOf = (p) => Number(p.selected_by_percent || 0);
  const xpOf = (p) => Number(p.next_gw_xpts || 0);
  const favourite = pool.reduce((best, p) => (eoOf(p) > eoOf(best) ? p : best));
  const modelPick = pool.reduce((best, p) => (xpOf(p) > xpOf(best) ? p : best));
  const maxX = Math.max(xpOf(favourite), xpOf(modelPick), 0.1);
  const barRow = (label, p, cls) => `
      <div class="cap-poll-row">
        <span class="cap-poll-label">${label}</span>
        <div class="cap-poll-main">
          <div><strong>${p.web_name}</strong> <span class="muted">${p.team_short} • EO ${eoOf(p).toFixed(1)}% • ${xpOf(p).toFixed(1)} xPts</span></div>
          <div class="cap-poll-bar"><span class="${cls}" style="width:${((xpOf(p) / maxX) * 100).toFixed(1)}%"></span></div>
        </div>
      </div>`;

  box.classList.remove("hidden");
  box.innerHTML = `
    <div class="cap-poll-head"><strong>🗳️ Captaincy Poll: ชุมชน vs โมเดล</strong><span class="muted">GW ถัดไป</span></div>
    ${
      favourite.id === modelPick.id
        ? `<div class="cap-poll-same">✅ ชุมชนและโมเดลเลือกตรงกัน: <strong>${modelPick.web_name}</strong> (EO ${eoOf(modelPick).toFixed(1)}% • ${xpOf(modelPick).toFixed(1)} xPts)</div>`
        : barRow("👥 ชุมชน", favourite, "is-community") + barRow("🧠 โมเดล", modelPick, "is-model")
    }
    <div class="muted cap-poll-foot">แถบ = xPts GW ถัดไป (สเกลเดียวกัน) • ชุมชน = EO สูงสุด • โมเดล = xPts สูงสุด</div>`;
}

// #10 Club xG / xGA summary (team totals from /api/standings)
async function renderClubXgCard() {
  const box = $("#clubXgCard");
  if (!box) return;
  if (!standingsData) {
    try {
      standingsData = await apiGet("/api/standings");
    } catch {
      box.classList.remove("hidden");
      box.innerHTML = `<p class="muted">โหลด xG / xGA รายสโมสรไม่สำเร็จ</p>`;
      return;
    }
  }
  const rows = [...(standingsData.all || [])].sort((a, b) => Number(b.xg || 0) - Number(a.xg || 0));
  if (!rows.length) {
    box.classList.add("hidden");
    return;
  }
  const maxXg = Math.max(...rows.map((r) => Number(r.xg || 0)), 0.01);
  const maxXga = Math.max(...rows.map((r) => Number(r.xga || 0)), 0.01);
  box.classList.remove("hidden");
  box.innerHTML = `
    <div class="section-toolbar">
      <h3 style="margin:0;">📊 xG / xGA รายสโมสร</h3>
      <span class="muted" style="font-size:11px;">xG = เกมรุกสะสม (สูง = ดี) • xGA = เกมรับสะสม (ต่ำ = ดี)</span>
    </div>
    <div class="xg-club-grid mt-12">
      ${rows
        .map(
          (r) => `
        <div class="xg-club-row">
          <strong class="xg-club-name">${r.team_short}</strong>
          <div class="xg-club-bars">
            <div class="xg-bar-line"><span class="xg-bar is-att" style="width:${((Number(r.xg || 0) / maxXg) * 100).toFixed(1)}%"></span><em>xG ${Number(r.xg || 0).toFixed(1)}</em></div>
            <div class="xg-bar-line"><span class="xg-bar is-def" style="width:${((Number(r.xga || 0) / maxXga) * 100).toFixed(1)}%"></span><em>xGA ${Number(r.xga || 0).toFixed(1)}</em></div>
          </div>
        </div>`
        )
        .join("")}
    </div>`;
}

// #14 Blank / Double GW strip across every GW in the loaded fixture window
function renderBdgwSeasonStrip(data) {
  const box = $("#bdgwSeasonStrip");
  if (!box || !data?.gws?.length) return;
  const teams = data.teams || [];
  let blankGws = 0;
  let doubleGws = 0;
  const chips = data.gws.map((gw, idx) => {
    const blanks = teams.filter((t) => t.cells?.[idx]?.is_blank).length;
    const doubles = teams.filter((t) => t.cells?.[idx]?.is_double).length;
    if (blanks) blankGws++;
    if (doubles) doubleGws++;
    const kind = blanks && doubles ? "mixed" : blanks ? "blank" : doubles ? "double" : "normal";
    return `<div class="bdgw-chip is-${kind}" title="GW${gw}: Blank ${blanks} ทีม • Double ${doubles} ทีม">
      <span>GW${gw}</span><b>${blanks ? `B${blanks}` : "–"}</b><b>${doubles ? `D${doubles}` : "–"}</b></div>`;
  });
  box.classList.remove("hidden");
  box.innerHTML = `
    <div class="bdgw-head"><strong>📆 Blank / Double GW</strong>
      <span class="muted">GW${data.gws[0]}–GW${data.gws[data.gws.length - 1]} • Blank ${blankGws} GW • Double ${doubleGws} GW</span></div>
    <div class="bdgw-chips">${chips.join("")}</div>`;
}

// ⭐ Best 11 (this GW): exact max-xPts XI under FPL rules via min-cost flow.
// Graph: source -> position (need = k) -> player (cap 1, cost -xPts) -> club (cap 1) -> sink (cap 3 per club).
const BEST11_POS_NAMES = { 1: "GK", 2: "DEF", 3: "MID", 4: "FWD" };
const BEST11_FORMATIONS = [];
for (let d = 3; d <= 5; d++)
  for (let m = 2; m <= 5; m++)
    for (let f = 1; f <= 3; f++)
      if (d + m + f === 10) BEST11_FORMATIONS.push({ 1: 1, 2: d, 3: m, 4: f });

function solveBest11ForFormation(players, need) {
  const n = players.length;
  const clubIds = [...new Set(players.map((p) => Number(p.team_id)))];
  const clubNode = new Map(clubIds.map((c, i) => [c, 6 + n + i]));
  const N = 6 + n + clubIds.length;
  const S = 0;
  const T = 1;
  const g = Array.from({ length: N }, () => []);
  const addEdge = (u, v, cap, cost) => {
    g[u].push({ to: v, cap, cost, rev: g[v].length });
    g[v].push({ to: u, cap: 0, cost: -cost, rev: g[u].length - 1 });
  };
  const needTotal = Object.values(need).reduce((s, v) => s + v, 0);
  for (let k = 1; k <= 4; k++) addEdge(S, 1 + k, need[k], 0);
  players.forEach((p, i) => {
    const k = Number(p.pos);
    addEdge(1 + k, 6 + i, 1, -Number(p.next_gw_xpts || 0));
    addEdge(6 + i, clubNode.get(Number(p.team_id)), 1, 0);
  });
  clubIds.forEach((c) => addEdge(clubNode.get(c), T, 3, 0));

  // Successive shortest paths (SPFA handles negative costs; residual graph has no negative cycles)
  let flow = 0;
  while (flow < needTotal) {
    const dist = new Array(N).fill(Infinity);
    const prevNode = new Array(N).fill(-1);
    const prevEdge = new Array(N).fill(-1);
    const inQ = new Array(N).fill(false);
    const queue = [S];
    dist[S] = 0;
    inQ[S] = true;
    for (let qi = 0; qi < queue.length; qi++) {
      const u = queue[qi];
      inQ[u] = false;
      g[u].forEach((e, ei) => {
        if (e.cap > 0 && dist[u] + e.cost < dist[e.to]) {
          dist[e.to] = dist[u] + e.cost;
          prevNode[e.to] = u;
          prevEdge[e.to] = ei;
          if (!inQ[e.to]) {
            inQ[e.to] = true;
            queue.push(e.to);
          }
        }
      });
    }
    if (dist[T] === Infinity) break;
    let f = needTotal - flow;
    for (let v = T; v !== S; v = prevNode[v]) f = Math.min(f, g[prevNode[v]][prevEdge[v]].cap);
    for (let v = T; v !== S; v = prevNode[v]) {
      const e = g[prevNode[v]][prevEdge[v]];
      e.cap -= f;
      g[v][e.rev].cap += f;
    }
    flow += f;
  }
  if (flow < needTotal) return null;

  // A player is selected when its player->club edge is saturated
  const picked = players.filter((p, i) => g[6 + i].some((e) => e.to >= 6 + n && e.cap === 0));
  if (picked.length !== needTotal) return null;
  const total = picked.reduce((s, p) => s + Number(p.next_gw_xpts || 0), 0);
  return { picked, total, need };
}

function computeBest11Lineup(allPlayers) {
  const pool = (allPlayers || []).filter(
    (p) => !OUT_STATUSES.has(String(p.status)) && BEST11_POS_NAMES[Number(p.pos)] && Number.isFinite(Number(p.next_gw_xpts))
  );
  let best = null;
  BEST11_FORMATIONS.forEach((need) => {
    const res = solveBest11ForFormation(pool, need);
    if (res && (!best || res.total > best.total)) best = res;
  });
  if (!best) return null;
  const order = { 1: 0, 2: 1, 3: 2, 4: 3 };
  best.picked.sort((a, b) => order[Number(a.pos)] - order[Number(b.pos)] || Number(b.next_gw_xpts) - Number(a.next_gw_xpts));
  return best;
}

function renderBest11FormCard() {
  const card = $("#best11FormCard");
  if (!card) return;
  if (!state.playersIndex?.length) {
    card.innerHTML = `<h2 style="margin-top:0;">⭐ แนะนำ 11 ตัวที่ดีที่สุดในวีคนี้</h2><p class="muted">กำลังโหลดข้อมูลนักเตะ...</p>`;
    return;
  }
  const best = computeBest11Lineup(state.playersIndex);
  if (!best) {
    card.innerHTML = `<h2 style="margin-top:0;">⭐ แนะนำ 11 ตัวที่ดีที่สุดในวีคนี้</h2><p class="muted">ไม่สามารถจัดทีมที่ถูกกฎได้จากนักเตะที่มีอยู่</p>`;
    return;
  }
  const formation = `${best.need[2]}-${best.need[3]}-${best.need[4]}`;
  const rows = best.picked
    .map(
      (p) => `
        <tr>
          <td><span class="pos-pill pos-${p.pos}">${BEST11_POS_NAMES[Number(p.pos)]}</span></td>
          <td><strong>${p.web_name}</strong>${p.status === "d" ? ' <span title="Doubtful" style="color:#d97706;">⚠️</span>' : ""}</td>
          <td class="muted">${p.team_short}</td>
          <td>${fmtCost(p.now_cost)}</td>
          <td><strong>${Number(p.next_gw_xpts).toFixed(1)}</strong></td>
        </tr>`
    )
    .join("");
  const totalCost = best.picked.reduce((s, p) => s + Number(p.now_cost || 0), 0);

  card.innerHTML = `
    <div class="section-toolbar">
      <div>
        <h2 style="margin:0;">⭐ แนะนำ 11 ตัวที่ดีที่สุดในวีคนี้</h2>
        <p class="muted" style="font-size:11.5px;margin:2px 0 0;">Formation ${formation} • เลือกจาก xPts GW ถัดไป • ไม่เกิน 3 คนต่อทีม • ไม่รวมนักเตะที่ไม่พร้อมลงสนาม</p>
      </div>
      <div><strong>รวม ${best.total.toFixed(1)} xPts</strong> <span class="muted">• ${fmtCost(totalCost)}</span></div>
    </div>
    <div class="mt-12" style="overflow-x:auto;">
      <table>
        <thead><tr><th>ตำแหน่ง</th><th>ชื่อ</th><th>ทีม</th><th>ราคา</th><th>xPts GW ถัดไป</th></tr></thead>
        <tbody>${rows}</tbody>
        <tfoot><tr><td colspan="4"><strong>Total projected xPts (GW ถัดไป)</strong></td><td><strong>${best.total.toFixed(1)}</strong></td></tr></tfoot>
      </table>
    </div>`;
}

// #13 Form vs Fixture: 4-quadrant SVG. X = fixture ease (5 = easiest), Y = xPts (GW ถัดไป)
function fixtureEaseByTeam(fixturesData, horizon) {
  const ease = new Map();
  (fixturesData?.teams || []).forEach((t) => {
    const cells = (t.cells || []).slice(0, horizon);
    if (!cells.length) return;
    const avgFdr = cells.reduce((s, c) => s + (c.is_blank ? 5 : Number(c.overall_fdr ?? 3)), 0) / cells.length;
    ease.set(Number(t.team_id ?? t.id), 6 - avgFdr);
  });
  return ease;
}

function renderFormFixtureMatrix() {
  const card = $("#formFixtureCard");
  if (!card) return;
  const ease = fixtureEaseByTeam(state.fixturesData, FORM_MATRIX_HORIZON);
  const points = (state.playersIndex || [])
    .filter((p) => !OUT_STATUSES.has(String(p.status)) && ease.has(Number(p.team_id)))
    .sort((a, b) => Number(b.next_gw_xpts || 0) - Number(a.next_gw_xpts || 0))
    .slice(0, FORM_MATRIX_TOP_N)
    .map((p) => ({ p, x: ease.get(Number(p.team_id)), y: Number(p.next_gw_xpts || 0) }));

  if (!points.length) {
    card.innerHTML = `<h2 style="margin-top:0;">🧭 Form vs Fixture</h2><p class="muted">กำลังโหลดตารางแข่งเพื่อคำนวณ Fixture Ease...</p>`;
    return;
  }

  const W = 380;
  const H = 280;
  const pad = { l: 46, r: 14, t: 14, b: 38 };
  const plotW = W - pad.l - pad.r;
  const plotH = H - pad.t - pad.b;
  const xMin = 1;
  const xMax = 5;
  const xMid = 3;
  const yMax = Math.max(1, Math.ceil(Math.max(...points.map((pt) => pt.y))));
  const ysSorted = points.map((pt) => pt.y).sort((a, b) => a - b);
  const yMid = ysSorted[Math.floor(ysSorted.length / 2)];
  const sx = (v) => pad.l + ((v - xMin) / (xMax - xMin)) * plotW;
  const sy = (v) => pad.t + (1 - v / yMax) * plotH;
  const quadOf = (pt) => (pt.x >= xMid ? (pt.y >= yMid ? "q-target" : "q-watch") : pt.y >= yMid ? "q-tough" : "q-avoid");
  const colors = { "q-target": "#059669", "q-watch": "#0ea5e9", "q-tough": "#d97706", "q-avoid": "#e11d48" };
  const counts = { "q-target": 0, "q-watch": 0, "q-tough": 0, "q-avoid": 0 };
  points.forEach((pt) => counts[quadOf(pt)]++);

  const labelIds = new Set(
    [...points].sort((a, b) => b.y - a.y).slice(0, 10).map((pt) => Number(pt.p.id))
  );
  const xMidPx = sx(xMid);
  const yMidPx = sy(yMid);
  const circles = points
    .map((pt) => {
      const q = quadOf(pt);
      const cx = sx(pt.x).toFixed(1);
      const cy = sy(pt.y).toFixed(1);
      const label = labelIds.has(Number(pt.p.id))
        ? `<text x="${(Number(cx) + 6).toFixed(1)}" y="${(Number(cy) + 3).toFixed(1)}" class="fxm-label">${pt.p.web_name}</text>`
        : "";
      return `<g><title>${pt.p.web_name} (${pt.p.team_short}) • Ease ${pt.x.toFixed(2)} • ${pt.y.toFixed(1)} xPts • EO ${Number(pt.p.selected_by_percent || 0).toFixed(1)}%</title>
        <circle cx="${cx}" cy="${cy}" r="4.5" fill="${colors[q]}" fill-opacity="0.85" stroke="#fff" stroke-width="1"/>${label}</g>`;
    })
    .join("");

  card.innerHTML = `
    <div class="section-toolbar">
      <div>
        <h2 style="margin:0;">🧭 Form vs Fixture (4 Quadrant)</h2>
        <p class="muted" style="font-size:11.5px;margin:2px 0 0;">X = Fixture Ease ${FORM_MATRIX_HORIZON} GW ข้างหน้า (ขวา = ง่าย) • Y = xPts GW ถัดไป (บน = สูง) • Top ${points.length} นักเตะ</p>
      </div>
    </div>
    <div class="fxm-wrap mt-12">
      <svg class="fxm-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="Form vs Fixture matrix">
        <rect x="${pad.l}" y="${pad.t}" width="${xMidPx - pad.l}" height="${yMidPx - pad.t}" class="fxm-q q-tough"/>
        <rect x="${xMidPx}" y="${pad.t}" width="${pad.l + plotW - xMidPx}" height="${yMidPx - pad.t}" class="fxm-q q-target"/>
        <rect x="${pad.l}" y="${yMidPx}" width="${xMidPx - pad.l}" height="${pad.t + plotH - yMidPx}" class="fxm-q q-avoid"/>
        <rect x="${xMidPx}" y="${yMidPx}" width="${pad.l + plotW - xMidPx}" height="${pad.t + plotH - yMidPx}" class="fxm-q q-watch"/>
        <line x1="${xMidPx}" y1="${pad.t}" x2="${xMidPx}" y2="${pad.t + plotH}" class="fxm-axis"/>
        <line x1="${pad.l}" y1="${yMidPx}" x2="${pad.l + plotW}" y2="${yMidPx}" class="fxm-axis"/>
        <text x="${pad.l + 6}" y="${pad.t + 14}" class="fxm-quad-label" fill="#b45309">ของดีแต่คู่ยาก (${counts["q-tough"]})</text>
        <text x="${pad.l + plotW - 6}" y="${pad.t + 14}" text-anchor="end" class="fxm-quad-label" fill="#047857">🎯 ลุยได้ (${counts["q-target"]})</text>
        <text x="${pad.l + 6}" y="${pad.t + plotH - 6}" class="fxm-quad-label" fill="#be123c">หลีกเลี่ยง (${counts["q-avoid"]})</text>
        <text x="${pad.l + plotW - 6}" y="${pad.t + plotH - 6}" text-anchor="end" class="fxm-quad-label" fill="#0369a1">คู่ง่ายแต่ฟอร์มต่ำ (${counts["q-watch"]})</text>
        <text x="${pad.l - 6}" y="${sy(yMax) + 4}" text-anchor="end" class="fxm-tick">${yMax}</text>
        <text x="${pad.l - 6}" y="${sy(0) + 4}" text-anchor="end" class="fxm-tick">0</text>
        <text x="${pad.l}" y="${H - 14}" class="fxm-tick">ยาก (1)</text>
        <text x="${pad.l + plotW}" y="${H - 14}" text-anchor="end" class="fxm-tick">ง่าย (5)</text>
        <text x="${pad.l + plotW / 2}" y="${H - 2}" text-anchor="middle" class="fxm-tick">Fixture Ease →</text>
        <text transform="translate(12 ${pad.t + plotH / 2}) rotate(-90)" text-anchor="middle" class="fxm-tick">xPts GW ถัดไป ↑</text>
        ${circles}
      </svg>
    </div>
    <div class="muted fxm-foot">เส้นแบ่ง: Ease ${xMid} (FDR กลาง) และ xPts มัธยฐาน ${yMid.toFixed(1)} • ป้ายชื่อ = xPts สูงสุด 10 คน</div>`;
}

let captainMatrixFixturesRequested = false;

function renderPitchTab(data) {
  $("#pitchEmptyState").classList.add("hidden");
  $("#pitchContent").classList.remove("hidden");
  ensureAvailabilityIndex(); // one-time /api/injuries load; re-renders this tab when ready

  const lu = data.lineup;
  $("#pitchTitle").textContent = `แผน ${formationOf(lu)}`;
  $("#readinessScore").textContent = `พร้อม ${data.readiness_score}/10`;
  $("#pitchSub").textContent = `คาดว่าลงสนาม ${data.playable_starters}/11 คน • สำรองรวม ${lu.bench_xpts.toFixed(1)} แต้ม`;
  $("#totalXiXpts").textContent = lu.starting_xpts_with_captain.toFixed(1);

  const gradeBanner = $("#teamGradeBanner");
  if (gradeBanner) {
    const xpts = Number(lu.starting_xpts_with_captain || 0);
    const rd = Number(data.readiness?.score ?? 8);
    const grade = xpts >= 65 && rd >= 9 ? "A+" : xpts >= 58 ? "A" : xpts >= 50 ? "B+" : xpts >= 43 ? "B" : "C";
    const roast =
      grade === "A+"
        ? "🔥 ทีมโหดระดับท็อป 10k! พร้อมลุยเต็มสูบ"
        : grade === "A"
        ? "💪 ทีมสมดุลดีมาก มีลุ้นแต้มพุ่งสัปดาห์นี้"
        : grade === "B+"
        ? "👍 ทีมโอเคเลย แต่ลองเช็กกัปตันหรือตัวสำรองอีกนิด"
        : "⚠️ ระวังตัวเจ็บ/โรเตชัน ลองเช็กแผนเปลี่ยนตัวด่วน!";
    gradeBanner.innerHTML = `<span><strong>เกรดทีมสัปดาห์นี้: <span style="color:var(--emerald);font-size:15px;">${grade}</span></strong> • ${roast}</span>`;
    gradeBanner.classList.remove("hidden");
  }

  renderChipStrategy(data);
  renderChipAdvisor(data);
  renderEoSafety(data);
  renderSuspensionStrip(data);

  // Bench Boost badge + value is rendered inside renderPitchNodes (follows the GW selector)
  renderPitchNodes(lu, "pitch");
  renderBiasGrid();
  renderPriceWatch();

  // Captain Picks (clean & concise)
  const cp = lu.captain_picks || {};
  const styles = [
    { key: "safe", badge: "🛡️ เซฟอันดับ" },
    { key: "upside", badge: "🚀 เพดานแต้มสูง" },
    { key: "differential", badge: "🎯 ตัวฉีก" },
  ];
  $("#captainCards").innerHTML = styles
    .filter((s) => cp[s.key])
    .map((s) => {
      const c = cp[s.key];
      const eo = Number(c.selected_by_percent || 0);
      const risk = eo >= 30 ? "🛡️ ความเสี่ยงต่ำ" : eo >= 12 ? "⚖️ สมดุล" : "🔥 เสี่ยงสูง/ตัวฉีก";
      return `
        <div class="cap-card">
          <div>
            <span class="cap-tag-label">${s.badge} • <span class="muted" style="font-weight:600;">${risk}</span></span>
            <div><strong>${c.web_name}</strong> <span class="muted">${c.team_short} • ${c.fixture} • ถือ ${c.selected_by_percent}%</span></div>
          </div>
          <div class="node-xpts" style="font-size:15px">${c.xpts.toFixed(1)}</div>
        </div>`;
    })
    .join("");

  const cmBox = $("#captainMatrixBox");
  if (cmBox) {
    if (!state.fixturesData && !captainMatrixFixturesRequested) {
      captainMatrixFixturesRequested = true;
      ensureFixturesLoaded().then(() => {
        if (state.teamData?.lineup) renderPitchTab(state.teamData);
      });
    }
    const capCandidates = [...(lu.starters || [])]
      .sort((a, b) => Number(b.xpts || 0) - Number(a.xpts || 0))
      .slice(0, 5);
    const nextGw = Number(lu.gw || state.overview?.gw_ctx?.next_gw || 1);
    const gws = [0, 1, 2, 3, 4].map((i) => `GW${nextGw + i}`);
    cmBox.innerHTML = `
      <div style="font-size:12.5px;font-weight:800;margin-bottom:6px;">🎯 Captain Matrix (5 นัด) &amp; ความเสี่ยง EO</div>
      <table class="data-table compact" style="font-size:11.5px;">
        <thead><tr><th>นักเตะ</th><th>EO Risk</th>${gws.map((g) => `<th>${g}</th>`).join("")}</tr></thead>
        <tbody>
          ${capCandidates
            .map((p) => {
              const eo = Number(p.selected_by_percent || 0);
              const eoRisk = (eo * 0.06).toFixed(1);
              const teamCells =
                (state.fixturesData?.teams?.find((t) => t.short_name === p.team_short || Number(t.team_id ?? t.id) === Number(p.team))?.cells || []).map(
                  (c) => ({ fdr: c.overall_fdr, label: c.label, is_blank: c.is_blank })
                );
              const upcoming = p.upcoming_fixtures?.length
                ? p.upcoming_fixtures
                : state.playersIndex?.find((x) => Number(x.id) === Number(p.id))?.upcoming_fixtures ||
                  state.overview?.fdr_rows?.find((r) => r.team === p.team_short || r.team_id === p.team)?.fixtures ||
                  teamCells;
              const fxs = upcoming.slice(0, 5);
              const cells = [0, 1, 2, 3, 4]
                .map((i) => {
                  const fx = fxs[i] || (i === 0 ? p.fixture : null);
                  if (!fx) return `<td class="muted">-</td>`;
                  const cls = fdrClass(fx.fdr, fx.is_blank);
                  return `<td><span class="node-fx ${cls}" style="font-size:10.5px;">${fx.label || "-"}</span></td>`;
                })
                .join("");
              return `<tr><td><strong>${p.web_name}</strong></td><td class="muted">-${eoRisk}%/ประตู</td>${cells}</tr>`;
            })
            .join("")}
        </tbody>
      </table>`;
  }
  renderCaptaincyPoll();

  const tgList = $("#templateGapList");
  if (tgList && state.overview?.top_players) {
    const myIds = new Set((data.squad || []).map((s) => Number(s.id)));
    const gaps = (state.overview.top_players || [])
      .filter((p) => Number(p.selected_by_percent || 0) >= 30 && !myIds.has(Number(p.id)))
      .slice(0, 4);
    tgList.innerHTML = gaps.length
      ? gaps.map((p) => `<span style="display:inline-block;margin:2px 6px 2px 0;padding:2px 8px;border-radius:99px;background:#fff;border:1px solid var(--border);">⚠️ <strong>${p.web_name}</strong> (${p.selected_by_percent}%)</span>`).join("")
      : `<span style="color:#059669;font-weight:700;">✅ ทีมคุณมีตัว Template หลักครบแล้ว</span>`;
  }

  // Actionable Alerts (filter out minor info noise)
  const importantAlerts = (data.alerts || []).filter(
    (a) => a.type !== "info" || !a.title.includes("กำไรที่ล็อก")
  );
  const alertsEl = $("#teamAlertsList");
  if (importantAlerts.length === 0) {
    alertsEl.innerHTML = `<div class="alert-item"><strong>✅ 11 ตัวจริงพร้อมสมบูรณ์</strong>ไม่มีนักเตะเจ็บหรือติดโทษแบนในชุดหลัก</div>`;
  } else {
    alertsEl.innerHTML = importantAlerts
      .map((a) => `<div class="alert-item ${a.type || "info"}"><strong>${a.title}</strong><span>${a.detail}</span></div>`)
      .join("");
  }
}

function renderPitchNodes(lu, prefix) {
  const rows = { 1: [], 2: [], 3: [], 4: [] };
  (lu.starters || []).forEach((p) => rows[p.pos].push(p));
  const nameCounts = {};
  [...(lu.starters || []), ...(lu.bench || [])].forEach((p) => {
    const nm = p.web_name || "";
    nameCounts[nm] = (nameCounts[nm] || 0) + 1;
  });

  const gwOffset = Number(state.pitchGwOffset || 0);
  const nextGw = Number(state.overview?.gw_ctx?.next_gw || state.teamData?.gw_ctx?.next_gw || 1);
  const gwSel = $("#pitchGwSelect");
  if (gwSel && nextGw) {
    if (!gwSel.options.length || Number(gwSel.dataset.baseGw || 0) !== nextGw) {
      gwSel.dataset.baseGw = String(nextGw);
      gwSel.innerHTML = Array.from({ length: Math.max(1, 38 - nextGw + 1) }, (_, i) => `<option value="${i}">GW${nextGw + i}</option>`).join("");
    }
    gwSel.value = String(gwOffset);
  }

  const statMode = $("#pitchStatSelect")?.value || "xpts";
  const getGwXpts = (p) => (gwOffset === 0 ? Number(p.xpts || 0) : estGwXpts(p, gwOffset));
  if ($("#totalXiXpts") && gwOffset > 0) {
    const xiSum = (lu.starters || []).reduce((s, p) => s + getGwXpts(p) * (p.is_captain ? 2 : 1), 0);
    $("#totalXiXpts").textContent = xiSum.toFixed(1);
  } else if ($("#totalXiXpts") && lu.starting_xpts_with_captain !== undefined) {
    $("#totalXiXpts").textContent = Number(lu.starting_xpts_with_captain).toFixed(1);
  }
  if (prefix === "pitch") {
    const titleEl = $("#pitchTitle");
    if (titleEl && lu.gw) titleEl.textContent = `แผน ${formationOf(lu)}`;
  }

  const cardHtml = (p, benchRole = "") => {
    const fx = (gwOffset > 0 && p.upcoming_fixtures?.[gwOffset]) ? p.upcoming_fixtures[gwOffset] : (p.fixture || {});
    const cardXpts = getGwXpts(p);
    const fdrCls = fdrClass(fx.fdr, fx.is_blank);
    const capBadge = p.is_captain
      ? `<span class="cap-tag">C</span>`
      : p.is_vice_captain
      ? `<span class="cap-tag vc">VC</span>`
      : "";
    const xm = Math.round(Number(p.xmins || 0));
    const xmCls =
      p.status && p.status !== "a"
        ? "xmin-low"
        : xm >= 70
        ? "xmin-high"
        : xm >= 45
        ? "xmin-mid"
        : "xmin-low";
    const statusSuffix = p.status && p.status !== "a" ? (xm === 0 ? " • เจ็บ/แบน" : " • เช็กฟิต") : "";
    const rot = rotationRiskOf(p);
    const rotBadge = rot.risky
      ? `<span class="rot-badge" title="xMin ${rot.xm}' • โอกาสลงเล่น ${rot.chance}%">⚠️ โรเตชั่น</span>`
      : "";
    const last3Xg = Number(p.last3_xg ?? p.rolling?.last3_xg ?? 0).toFixed(2);
    const last3Xgi = Number(p.last3_xgi ?? p.rolling?.last3_xgi ?? 0).toFixed(2);
    const tooltip =
      p.selling_cost !== undefined
        ? `${p.full_name || p.web_name} | xMin ${xm} นาที | 3 นัดหลัง xG ${last3Xg} / xGI ${last3Xgi} | ขายจริง ${fmtCost(p.selling_cost)}`
        : `${p.full_name || p.web_name} | xMin ${xm} นาที | 3 นัดหลัง xG ${last3Xg} / xGI ${last3Xgi} | ${fmtCost(p.now_cost)}`;

    const formTier = p.team_form_tier || "mid";
    const isHome = fx.is_home ?? String(fx.label || "").includes("(H)");
    const venueCls = fx.label && fx.label !== "BLANK" ? (isHome ? "is-home-card" : "is-away-card") : "";
    const venueIcon = fx.label && fx.label !== "BLANK" ? (isHome ? "🏠 " : "✈️ ") : "";
    const wdlStr = p.team_form_wdl || (formTier === "good" ? "WWD" : formTier === "bad" ? "LLD" : "WDL");
    const wdlHtml = wdlStr
      .split("")
      .slice(-3)
      .map((ch) => `<span class="wdl-pill wdl-${ch.toLowerCase()}">${ch}</span>`)
      .join("");
    const eoVal = Number(p.selected_by_percent ?? 0);
    const eoTag = eoVal >= 30 ? `<span title="Shield (EO ${eoVal}%)">🛡️</span>` : eoVal > 0 && eoVal < 10 ? `<span title="Differential (EO ${eoVal}%)">⚔️</span>` : "";
    const spTag = `${p.penalties_order === 1 ? '<span title="Penalty Taker #1">🎯</span>' : ""}${p.direct_freekicks_order === 1 ? '<span title="Free Kick Taker #1">⚡</span>' : ""}`;
    const csVal = Number(p.cs_prob ?? 0);
    const csBadge = p.pos <= 2 && csVal > 0 ? `<span class="muted" style="font-size:9px;font-weight:700;color:#059669;" title="โอกาสคลีนชีต">CS ${Math.round(csVal)}%</span>` : "";
    return `
      <div class="player-node ${venueCls}" data-team-id="${p.team_id}" data-pid="${p.id}" style="cursor:pointer;" title="${tooltip} | EO ${eoVal}%">
        <span class="card-tags card-tags-left">${eoTag}${spTag}</span>
        ${capBadge || rotBadge ? `<span class="card-tags card-tags-right">${rotBadge}${capBadge}</span>` : ""}
        <div class="kit-row">
          <div class="kit-wrap">${renderKitSvg(p.team_short, p.pos)}</div>
        </div>
        <div class="node-name">${nameCounts[p.web_name] > 1 ? `${p.web_name} (${p.team_short})` : p.web_name}</div>
        ${benchRole ? `<div class="muted" style="font-size:11px;font-weight:700;color:#ea580c;text-align:center;">${benchRole}</div>` : ""}
        <div class="node-footer" style="flex-direction:column;align-items:center;gap:3px;">
          <span class="node-fx ${fdrCls}">${venueIcon}${fx.label || "-"}</span>
          ${statMode === "xpts" ? `<span class="node-xpts">${cardXpts.toFixed(1)}</span>` : statMode === "xg" ? `<span class="node-xpts" style="font-size:11px;">${last3Xg}/${last3Xgi}</span>` : statMode === "xmin" ? `<span class="node-xpts ${xmCls}" style="font-size:11px;">${xm}'</span>` : `<span class="wdl-row" style="gap:2px;">${wdlHtml}</span>`}
        </div>
      </div>`;
  };

  $(`#${prefix}RowGK`).innerHTML = rows[1].map((p) => cardHtml(p)).join("");
  $(`#${prefix}RowDEF`).innerHTML = rows[2].map((p) => cardHtml(p)).join("");
  $(`#${prefix}RowMID`).innerHTML = rows[3].map((p) => cardHtml(p)).join("");
  $(`#${prefix}RowFWD`).innerHTML = rows[4].map((p) => cardHtml(p)).join("");
  let outIdx = 0;
  $(`#${prefix}Bench`).innerHTML = (lu.bench || [])
    .map((p) => {
      const role = p.pos === 1 ? "GK สำรอง" : `สำรอง #${++outIdx}`;
      return cardHtml(p, role);
    })
    .join("");

  if (prefix === "pitch") renderBenchBoost(lu, getGwXpts, gwOffset);
}

/* ==================== TAB 2: TRANSFERS & SANDBOX ==================== */

function renderPlanCardHtml(item, idx, nextGwLabel, horizon) {
  const p = item.plan;
  if (!p) {
    return `<div class="plan-card"><div class="plan-card-head"><h3>${item.title}</h3></div><p class="muted">ไม่มีดีลที่เข้าเงื่อนไข</p></div>`;
  }

  const swapsHtml =
    p.swaps && p.swaps.length
      ? p.swaps
          .map(
            (s) => `
          <div class="swap-line">
            <span>❌ <span class="pos-pill pos-${s.out.pos}">${s.out.pos_name || ""}</span> <strong>${s.out.web_name}</strong> <span class="muted">(${fmtCost(s.out.selling_cost)})</span></span>
            <span>➔</span>
            <span>✅ <span class="pos-pill pos-${s.in.pos}">${s.in.pos_name || ""}</span> <strong>${s.in.web_name}</strong> <span class="muted">(${fmtCost(s.in.now_cost)})</span></span>
          </div>`
          )
          .join("")
      : `<div class="swap-line"><span>ไม่เปลี่ยนตัวสัปดาห์นี้ ➔ สัปดาห์หน้ามี <strong>${p.remaining_ft_next_gw} FT</strong></span></div>`;

  const lockedNote =
    p.locked_value_lost > 0 ? ` • เสียกำไรล็อก ${fmtCost(p.locked_value_lost)}` : "";
  const simBtn =
    p.swaps && p.swaps.length
      ? `<button class="btn btn-secondary btn-sm apply-plan-btn" data-plan-idx="${idx}">ลองดีลนี้</button>`
      : "";
  const hitNote = p.hit_cost > 0 ? ` (หัก -${p.hit_cost})` : "";

  return `
    <div class="plan-card ${item.cls || ""}">
      <div class="plan-card-head">
        <h3>${item.title}</h3>
        <span class="verdict-pill ${item.pillCls}">${item.shortBadge || p.hit_verdict_label}</span>
      </div>
      <div class="swap-list">${swapsHtml}</div>

      <div class="plan-footer">
        <div class="plan-summary" title="${horizon} GW${lockedNote ? lockedNote : ""}">
          ${fmtGain(p.net_horizon_gain)} xPts (${nextGwLabel}: ${fmtGain(p.next_gw_gain)}${hitNote}) •
          ITB <span style="color:var(--cyan)">${fmtCost(p.bank_after)}</span> •
          ${p.remaining_ft_next_gw} FT
        </div>
        ${simBtn}
      </div>
    </div>`;
}

function renderTransfersTab(tr = state.transferData) {
  if (!tr) return;
  $("#transfersEmptyState").classList.add("hidden");
  $("#transfersContent").classList.remove("hidden");

  const nextGw = tr.gws?.[0] || state.overview?.gw_ctx?.next_gw || "";
  const nextGwLabel = nextGw ? `GW${nextGw}` : "GW ถัดไป";
  const altTh = $("#altNextGwTh");
  if (altTh) altTh.textContent = nextGwLabel;

  $("#transferBaselineSummary").textContent =
    `ตั้งต้น (${tr.available_ft} FT • เงินเหลือ ${fmtCost(tr.bank)}) — ${nextGwLabel}: ${tr.baseline.next_gw_xpts.toFixed(1)} แต้ม | รวม ${tr.horizon} สัปดาห์: ${tr.baseline.horizon_xpts.toFixed(1)} แต้ม`;

  const tl = $("#multiGwTimeline");
  if (tl) {
    const g0 = Number(nextGw || 1);
    const ft0 = Number(tr.available_ft || 1);
    const roll1 = Math.min(5, ft0 + 1);
    const roll2 = Math.min(5, roll1 + 1);
    const thList = state.teamData?.manager?.transfer_history || [];
    const thHtml = thList.length
      ? `<div style="margin-top:8px;font-size:12px;"><strong>📜 ประวัติการเปลี่ยนตัวล่าสุด:</strong> ${thList.slice(0, 5).map((t) => `GW${t.gw}: ${t.out_name} ➔ ${t.in_name}`).join(" • ")}</div>`
      : "";
    tl.innerHTML = `
      <div style="font-weight:700;margin-bottom:6px;">📅 Multi-GW Transfer Timeline (วางแผน 3 สัปดาห์ล่วงหน้า)</div>
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:8px;font-size:12.5px;">
        <div style="padding:8px;border-radius:8px;background:var(--bg-soft);"><strong>GW${g0} (ถัดไป)</strong><div>FT มี: <strong>${ft0}</strong> • Base: ${tr.baseline.next_gw_xpts.toFixed(1)} xPts</div></div>
        <div style="padding:8px;border-radius:8px;background:var(--bg-soft);"><strong>GW${g0 + 1}</strong><div>ถ้าเก็บ FT: <strong>${roll1} FT</strong> • ถ้าใช้ 1: <strong>${Math.max(1, ft0)} FT</strong></div></div>
        <div style="padding:8px;border-radius:8px;background:var(--bg-soft);"><strong>GW${g0 + 2}</strong><div>ถ้าเก็บต่อ: <strong>${roll2} FT</strong> (พร้อมมินิ-ไวลด์การ์ด)</div></div>
      </div>${thHtml}`;
  }

  const hitPlans = tr.hit_plans || {};
  const allCards = [
    {
      title: "✨ แผนแนะนำ (ใช้ FT ฟรี)",
      plan: tr.best_free_plan,
      cls: "recommended",
      pillCls: "free",
      shortBadge: "ไม่เสียแต้ม",
    },
    {
      title: "🏦 ดอง FT ไว้สัปดาห์หน้า",
      plan: tr.roll_ft_plan,
      cls: "",
      pillCls: "roll",
      shortBadge: `เก็บเป็น ${tr.roll_ft_plan?.remaining_ft_next_gw || 2} FT`,
    },
    {
      title: "ติดลบ -4 แต้ม",
      plan: hitPlans.hit_4 || tr.best_hit_plan,
      pillCls: (hitPlans.hit_4 || tr.best_hit_plan)?.hit_verdict === "WORTH_HIT" ? "worth" : "avoid",
      shortBadge: (hitPlans.hit_4 || tr.best_hit_plan)?.hit_verdict === "WORTH_HIT" ? "✅ คุ้มติดลบ" : "❌ ไม่คุ้ม",
    },
    {
      title: "ติดลบ -8 แต้ม",
      plan: hitPlans.hit_8,
      pillCls: hitPlans.hit_8?.hit_verdict === "WORTH_HIT" ? "worth" : "avoid",
      shortBadge: hitPlans.hit_8?.hit_verdict === "WORTH_HIT" ? "✅ คุ้มติดลบ" : "❌ ไม่คุ้ม",
    },
    {
      title: "ติดลบ -12 แต้ม",
      plan: hitPlans.hit_12,
      pillCls: hitPlans.hit_12?.hit_verdict === "WORTH_HIT" ? "worth" : "avoid",
      shortBadge: hitPlans.hit_12?.hit_verdict === "WORTH_HIT" ? "✅ คุ้มติดลบ" : "❌ ไม่คุ้ม",
    },
  ];

  $("#primaryPlansGrid").innerHTML = allCards
    .slice(0, 2)
    .map((c, i) => renderPlanCardHtml(c, i, nextGwLabel, tr.horizon))
    .join("");

  $("#hitPlansGrid").innerHTML = allCards
    .slice(2)
    .map((c, i) => renderPlanCardHtml(c, i + 2, nextGwLabel, tr.horizon))
    .join("");

  $$(".apply-plan-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const chosen = allCards[Number(btn.dataset.planIdx)]?.plan;
      if (chosen) applyPlanToSandbox(chosen);
    });
  });

  // Top alternatives table
  const altBody = $("#altPlansTable tbody");
  altBody.innerHTML = (tr.top_alternatives || [])
    .map((p, idx) => {
      const dealStr = p.swaps.map((s) => `${s.out.web_name} ➔ ${s.in.web_name}`).join(" | ");
      const hitStr = p.hit_cost > 0 ? `<span class="gain-neg">-${p.hit_cost}</span>` : `${p.ft_used} FT`;
      return `
        <tr>
          <td><strong>${dealStr}</strong></td>
          <td>${hitStr}</td>
          <td>${fmtCost(p.bank_after)}</td>
          <td>${fmtGain(p.next_gw_gain)}</td>
          <td>${fmtGain(p.net_horizon_gain)}</td>
          <td><button class="btn btn-ghost btn-sm alt-sim-btn" data-alt-idx="${idx}">ลองดีลนี้</button></td>
        </tr>`;
    })
    .join("");

  $$(".alt-sim-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const p = tr.top_alternatives[Number(btn.dataset.altIdx)];
      if (p) applyPlanToSandbox(p);
    });
  });

  renderSandbox();
  renderMultiGwPlanner();
}

function activateSubTab(attrName, targetVal, panelPrefix) {
  $$(`[${attrName}]`).forEach((b) => {
    const val = b.getAttribute(attrName);
    b.classList.toggle("active", val === targetVal);
    const panel = $(`#${panelPrefix}${val}`);
    if (panel) panel.classList.toggle("hidden", val !== targetVal);
  });
}

function applyPlanToSandbox(plan) {
  activateSubTab("data-tr-sub", "sandbox", "tr-sub-");
  state.sandboxOutIds = plan.swaps.map((s) => s.out.id);
  state.sandboxSwaps = plan.swaps.map((s) => ({ out_id: s.out.id, in_id: s.in.id }));
  renderSandbox();
  runSandboxSimulation();
  $("#sandboxBanner")?.scrollIntoView({ behavior: "smooth", block: "center" });
}

function renderSandbox() {
  const tr = state.transferData;
  if (!tr) return;

  const squadMap = new Map(tr.squad_table.map((p) => [p.id, p]));
  const idxMap = new Map(state.playersIndex.map((p) => [p.id, p]));
  const outSet = new Set(state.sandboxOutIds);

  $("#sandboxSquadTable tbody").innerHTML = tr.squad_table
    .map((p) => {
      const isOut = outSet.has(p.id);
      const swapObj = state.sandboxSwaps.find((s) => s.out_id === p.id);
      const inName = swapObj ? idxMap.get(swapObj.in_id)?.web_name : null;
      const actionBtn = isOut
        ? `<button class="btn btn-danger-outline btn-sm sb-toggle-out" data-id="${p.id}">ยกเลิก</button>`
        : `<button class="btn btn-secondary btn-sm sb-toggle-out" data-id="${p.id}">ขายออก</button>`;
      const subLine = inName
        ? `<div style="font-size:11px;color:var(--emerald)">➔ ${inName}</div>`
        : isOut
        ? `<div style="font-size:11px;color:var(--amber)">รอเลือกตัวเข้า...</div>`
        : "";

      return `
        <tr style="${isOut ? "background:rgba(244,63,94,0.07)" : ""}">
          <td><span class="pos-pill pos-${p.pos}">${p.pos_name}</span></td>
          <td><strong>${p.web_name}</strong> <span class="muted">${p.team_short}</span>${subLine}</td>
          <td class="muted">${fmtCost(p.purchase_cost)}</td>
          <td><strong>${fmtCost(p.selling_cost)}</strong></td>
          <td>${p.horizon_xpts.toFixed(1)}</td>
          <td>${actionBtn}</td>
        </tr>`;
    })
    .join("");

  $$(".sb-toggle-out").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = Number(btn.dataset.id);
      if (outSet.has(id)) {
        state.sandboxOutIds = state.sandboxOutIds.filter((x) => x !== id);
        state.sandboxSwaps = state.sandboxSwaps.filter((s) => s.out_id !== id);
      } else {
        state.sandboxOutIds.push(id);
      }
      renderSandbox();
    });
  });

  const matchedOutIds = new Set(state.sandboxSwaps.map((s) => s.out_id));
  const pendingOutIds = state.sandboxOutIds.filter((id) => !matchedOutIds.has(id));

  let totalSell = 0;
  state.sandboxOutIds.forEach((id) => {
    const p = squadMap.get(id);
    if (p) totalSell += p.selling_cost;
  });

  let totalBuy = 0;
  state.sandboxSwaps.forEach((s) => {
    const inp = idxMap.get(s.in_id);
    if (inp) totalBuy += inp.now_cost;
  });

  const availBudget = tr.bank + totalSell - totalBuy;
  const numTrades = state.sandboxSwaps.length;
  const hitCost = Math.max(0, numTrades - tr.available_ft) * 4;

  const clubCounts = {};
  tr.squad_table.forEach((p) => {
    if (!outSet.has(p.id)) clubCounts[p.team_id] = (clubCounts[p.team_id] || 0) + 1;
  });
  state.sandboxSwaps.forEach((s) => {
    const inp = idxMap.get(s.in_id);
    if (inp) clubCounts[inp.team_id] = (clubCounts[inp.team_id] || 0) + 1;
  });
  const overClub = Object.values(clubCounts).some((c) => c > 3);

  $("#sandboxBanner").innerHTML = `
    <div class="sandbox-metrics">
      <span>เงินเหลือจริง: <strong class="${availBudget < 0 ? "gain-neg" : "gain-pos"}">${fmtCost(availBudget)}</strong></span>
      <span>โควตา: <strong>${Math.min(numTrades, tr.available_ft)} FT ${hitCost > 0 ? `(<span class="gain-neg">-${hitCost}</span>)` : "(ฟรี)"}</strong></span>
      <span>สโมสร: <strong class="${overClub ? "gain-neg" : "gain-pos"}">${overClub ? "เกิน 3 คน!" : "ผ่าน"}</strong></span>
    </div>
    <button id="runSandboxBtn" class="btn btn-primary btn-sm" ${numTrades === 0 ? "disabled" : ""}>คำนวณผลจำลอง</button>
  `;

  $("#runSandboxBtn")?.addEventListener("click", runSandboxSimulation);

  // Filter candidate picker
  const q = ($("#candSearchInput").value || "").trim().toLowerCase();
  let posFilter = $("#candPosSelect").value ? Number($("#candPosSelect").value) : null;
  if (!posFilter && pendingOutIds.length > 0) {
    posFilter = squadMap.get(pendingOutIds[0])?.pos || null;
  }
  const affordableOnly = $("#candAffordableOnly").checked;
  const poolFlat = Object.values(tr.candidate_pool || {}).flat();
  const poolById = new Map(poolFlat.map((c) => [c.id, c]));

  const currentOrIn = new Set(tr.squad_table.map((p) => p.id));
  state.sandboxSwaps.forEach((s) => currentOrIn.add(s.in_id));

  let cands = state.playersIndex
    .filter((p) => !currentOrIn.has(p.id))
    .filter((p) => !posFilter || p.pos === posFilter)
    .filter((p) => !affordableOnly || p.now_cost <= availBudget)
    .filter(
      (p) =>
        !q ||
        p.web_name.toLowerCase().includes(q) ||
        p.full_name.toLowerCase().includes(q) ||
        p.team_short.toLowerCase().includes(q)
    );

  cands.sort((a, b) => b.horizon_xpts - a.horizon_xpts);
  cands = cands.slice(0, 25);

  $("#sandboxCandTable tbody").innerHTML = cands
    .map((p) => {
      const rich = poolById.get(p.id);
      const canAssign = pendingOutIds.some((oid) => squadMap.get(oid)?.pos === p.pos);
      const fxStr = rich?.upcoming_fixtures ? rich.upcoming_fixtures.map((f) => f.label).join(", ") : "-";
      return `
        <tr>
          <td><span class="pos-pill pos-${p.pos}">${p.pos_name}</span> <strong>${p.web_name}</strong> <span class="muted">${p.team_short}</span></td>
          <td>${fmtCost(p.now_cost)}</td>
          <td><strong>${p.horizon_xpts.toFixed(1)}</strong></td>
          <td class="muted">${fxStr}</td>
          <td>
            <button class="btn btn-primary btn-sm sb-pick-in" data-id="${p.id}" data-pos="${p.pos}" ${!canAssign ? "disabled title='กด [ขายออก] ตำแหน่งเดียวกันทางซ้ายก่อน'" : ""}>เลือกเข้า</button>
          </td>
        </tr>`;
    })
    .join("");

  $$(".sb-pick-in").forEach((btn) => {
    btn.addEventListener("click", () => {
      const inId = Number(btn.dataset.id);
      const inPos = Number(btn.dataset.pos);
      const targetOutId = pendingOutIds.find((oid) => squadMap.get(oid)?.pos === inPos);
      if (!targetOutId) return;
      state.sandboxSwaps.push({ out_id: targetOutId, in_id: inId });
      renderSandbox();
    });
  });
}

async function runSandboxSimulation() {
  if (!state.teamId || state.sandboxSwaps.length === 0) return;
  showError("");
  try {
    showLoading("กำลังคำนวณผลจำลอง...");
    const ftVal = $("#ftOverrideInput").value;
    const bankVal = $("#bankOverrideInput").value;
    const res = await apiPost("/api/simulate-transfers", {
      team_id: state.teamId,
      swaps: state.sandboxSwaps,
      ft: ftVal !== "" ? parseInt(ftVal, 10) : null,
      bank: bankVal !== "" ? Math.round(parseFloat(bankVal) * 10) : null,
      horizon: state.horizon,
    });
    const box = $("#sandboxSimResult");
    box.classList.remove("hidden");
    if (!res.valid) {
      box.innerHTML = `<strong class="gain-neg">ดีลไม่ผ่านกฎ FPL:</strong> ${(res.errors || []).join(" • ")}`;
      return;
    }
    const p = res.plan;
    const lu = res.new_lineup;
    if (state.teamData && lu) {
      state.teamData.lineup = lu;
      renderPitchTab(state.teamData);
    }
    box.innerHTML = `
      <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;">
        <div>
          <strong>${p.hit_verdict_label}</strong>
          <div class="muted">GW${lu.gw}: ${fmtGain(p.next_gw_gain)} แต้ม • สุทธิ ${state.horizon} GW: ${fmtGain(p.net_horizon_gain)} แต้ม • เงินเหลือ ${fmtCost(p.bank_after)}</div>
        </div>
        <div>
          <strong>11 ตัวจริงใหม่ (${lu.formation}): ${lu.starting_xpts_with_captain.toFixed(1)} แต้ม</strong>
          <div class="muted">กัปตัน: ${lu.starters.find((x) => x.is_captain)?.web_name || "-"}</div>
        </div>
      </div>`;
    switchToTab("pitch");
  } catch (err) {
    const eb = $("#errorBanner");
    if (eb) {
      eb.innerHTML = `<span>❌ โหลดทีมไม่สำเร็จ: ${err.message || "เกิดข้อผิดพลาด"}</span> <button type="button" id="retryLoadTeamBtn" class="btn btn-secondary btn-sm" style="margin-left:8px;">🔄 ลองใหม่</button>`;
      eb.classList.remove("hidden");
      $("#retryLoadTeamBtn")?.addEventListener("click", () => {
        eb.classList.add("hidden");
        loadTeam(teamId, useOverrides, saveCloud, true);
      });
    } else {
      showError(`โหลดทีมไม่สำเร็จ: ${err.message}`);
    }
  } finally {
    hideLoading();
  }
}

/* ==================== MULTI-GW TRANSFER PLANNER (next 3 GWs) ==================== */

const MGW_WEEKS = 3;
const MGW_POS_LABEL = { 1: "GK", 2: "DEF", 3: "MID", 4: "FWD" };
const mgwPlan = { teamId: null, deals: [[], [], []], draft: [{}, {}, {}] };

function mgwStartingFt() {
  const v = $("#ftOverrideInput")?.value;
  const raw = v !== undefined && v !== "" ? parseInt(v, 10) : Number(state.teamData?.manager?.available_ft ?? 1);
  return Math.max(0, Math.min(5, Number.isFinite(raw) ? raw : 1));
}

function mgwStartingBank() {
  const v = $("#bankOverrideInput")?.value;
  if (v !== undefined && v !== "") return Math.round(parseFloat(v) * 10);
  return Number(state.teamData?.manager?.bank ?? 0);
}

function mgwSources() {
  const idx = new Map((state.playersIndex || []).map((p) => [Number(p.id), p]));
  const pool = new Map(Object.values(state.transferData?.candidate_pool || {}).flat().map((c) => [Number(c.id), c]));
  return { idx, pool };
}

function mgwCandidate(id, src) {
  const meta = src.idx.get(id);
  if (!meta) return null;
  return {
    id,
    pos: Number(meta.pos),
    team_id: Number(meta.team_id),
    team_short: meta.team_short,
    web_name: meta.web_name,
    now_cost: Number(meta.now_cost || 0),
    ref: src.pool.get(id) || meta,
  };
}

function mgwBaseSquad() {
  const lu = state.teamData?.lineup;
  return [...(lu?.starters || []), ...(lu?.bench || [])].map((p) => ({
    id: Number(p.id),
    pos: Number(p.pos),
    team_id: Number(p.team_id),
    team_short: p.team_short,
    web_name: p.web_name,
    now_cost: Number(p.now_cost || 0),
    sell: Number(p.selling_cost ?? p.now_cost ?? 0),
    ref: p,
  }));
}

// Simulate deals week by week: FT accrual (max 5), -4 per extra transfer, bank tracking, club/position rules
function simulateMgwPlan(deals, src) {
  let squad = mgwBaseSquad();
  let ft = mgwStartingFt();
  let bank = mgwStartingBank();
  const steps = [];
  for (let g = 0; g < MGW_WEEKS; g++) {
    const squadBefore = squad.map((s) => ({ ...s }));
    const bankStart = bank;
    const ftStart = ft;
    const errors = [];
    let sells = 0;
    let buys = 0;
    (deals[g] || []).forEach((d) => {
      const idx = squad.findIndex((s) => s.id === d.outId);
      const inP = mgwCandidate(d.inId, src);
      if (idx < 0 || !inP) {
        errors.push("นักเตะที่เลือกไม่อยู่ในทีมแล้ว (ลบดีลก่อนหน้า?)");
        return;
      }
      const out = squad[idx];
      if (out.pos !== inP.pos) {
        errors.push(`ตำแหน่งไม่ตรงกัน (${out.web_name} ➔ ${inP.web_name})`);
        return;
      }
      sells += out.sell;
      buys += inP.now_cost;
      squad[idx] = { ...inP, sell: inP.now_cost };
    });

    bank = bankStart + sells - buys;
    const ids = squad.map((s) => s.id);
    if (new Set(ids).size !== ids.length) errors.push("มีนักเตะซ้ำในทีม");
    const clubs = {};
    squad.forEach((s) => (clubs[s.team_id] = (clubs[s.team_id] || 0) + 1));
    if (Object.values(clubs).some((c) => c > 3)) errors.push("มีนักเตะจากสโมสรเดียวกันเกิน 3 คน");
    if (bank < 0) errors.push(`งบไม่พอ (ขาด ${fmtCost(-bank)})`);

    const transfers = (deals[g] || []).length;
    const hits = Math.max(0, transfers - ftStart) * 4;
    const ftEnd = ftStart - Math.min(transfers, ftStart);
    const xi = bestXiPoints(squad.map((s) => ({ pos: s.pos, pts: estGwXpts(s.ref, g) })));
    steps.push({ g, squadBefore, bankStart, bankEnd: bank, ftStart, ftEnd, transfers, hits, xi, net: xi - hits, errors });
    ft = Math.min(5, ftEnd + 1);
  }
  return steps;
}

function renderMultiGwPlanner() {
  const box = $("#mgwPlanner");
  if (!box) return;
  const lu = state.teamData?.lineup;
  if (!lu?.starters?.length) {
    box.classList.add("hidden");
    box.innerHTML = "";
    return;
  }
  box.classList.remove("hidden");
  if (mgwPlan.teamId !== state.teamId) {
    mgwPlan.teamId = state.teamId;
    mgwPlan.deals = [[], [], []];
    mgwPlan.draft = [{}, {}, {}];
  }

  const src = mgwSources();
  const steps = simulateMgwPlan(mgwPlan.deals, src);
  const baseSteps = simulateMgwPlan([[], [], []], src);
  const totalNet = steps.reduce((s, x) => s + x.net, 0);
  const diff = totalNet - baseSteps.reduce((s, x) => s + x.net, 0);
  const startGw = Number(lu.gw || state.teamData.gw_ctx?.next_gw || 1);
  const hasDeals = mgwPlan.deals.some((d) => d.length > 0);

  const cols = steps
    .map((st, g) => {
      const gw = startGw + g;
      const draft = mgwPlan.draft[g];
      if (draft.outId && !st.squadBefore.some((s) => s.id === draft.outId)) draft.outId = undefined;
      const outSel = st.squadBefore.find((s) => s.id === draft.outId);
      const inList = outSel
        ? (state.playersIndex || [])
            .filter(
              (p) =>
                Number(p.pos) === outSel.pos &&
                p.status !== "u" &&
                !st.squadBefore.some((s) => s.id === Number(p.id)) &&
                Number(p.now_cost) <= st.bankStart + outSel.sell
            )
            .sort((a, b) => Number(b.horizon_xpts || 0) - Number(a.horizon_xpts || 0))
            .slice(0, 30)
        : [];
      if (draft.inId && !inList.some((p) => Number(p.id) === draft.inId)) draft.inId = undefined;

      const outOpts = st.squadBefore
        .map(
          (s) =>
            `<option value="${s.id}" ${draft.outId === s.id ? "selected" : ""}>${MGW_POS_LABEL[s.pos]} ${s.web_name} (${s.team_short}) ${fmtCost(s.sell)}</option>`
        )
        .join("");
      const inOpts = inList
        .map(
          (p) =>
            `<option value="${p.id}" ${draft.inId === Number(p.id) ? "selected" : ""}>${p.web_name} (${p.team_short}) ${fmtCost(p.now_cost)} • ${Number(p.horizon_xpts || 0).toFixed(1)}</option>`
        )
        .join("");

      const dealsHtml =
        mgwPlan.deals[g]
          .map((d, i) => {
            const o = st.squadBefore.find((s) => s.id === d.outId);
            const inM = src.idx.get(d.inId);
            return `<div class="mgw-deal"><span>❌ ${o?.web_name || "?"} ➔ ✅ <strong>${inM?.web_name || "?"}</strong> <span class="muted">${fmtCost(o?.sell ?? 0)} → ${fmtCost(inM?.now_cost ?? 0)}</span></span><button type="button" class="mgw-rm" data-g="${g}" data-i="${i}" title="ลบดีลนี้">×</button></div>`;
          })
          .join("") || `<div class="muted" style="font-size:11.5px;">ยังไม่มีดีล</div>`;
      const errHtml = st.errors.map((e) => `<div class="gain-neg" style="font-size:11px;">⚠️ ${e}</div>`).join("");

      return `
        <div class="mgw-col">
          <div class="mgw-col-head"><strong>GW${gw}</strong><span class="muted">FT ${st.ftStart} • ITB ${fmtCost(st.bankStart)}</span></div>
          <div class="mgw-deals">${dealsHtml}</div>
          <div class="mgw-add">
            <select class="mgw-out" data-g="${g}"><option value="">— ขายออก —</option>${outOpts}</select>
            <select class="mgw-in" data-g="${g}" ${outSel ? "" : "disabled"}><option value="">— ซื้อเข้า —</option>${inOpts}</select>
            <button type="button" class="btn btn-secondary btn-sm mgw-add-btn" data-g="${g}" ${draft.outId && draft.inId ? "" : "disabled"}>+ เพิ่ม</button>
          </div>
          ${errHtml}
          <div class="mgw-result">
            <div>XI ≈ <strong>${st.xi.toFixed(1)}</strong> ${st.hits ? `<span class="gain-neg">-${st.hits}</span>` : `<span class="muted">ฟรี</span>`}</div>
            <div>สุทธิ <strong style="color:var(--emerald);">${st.net.toFixed(1)}</strong></div>
            <div class="muted" style="font-size:11px;">FT เหลือ ${st.ftEnd} • ITB เหลือ ${fmtCost(st.bankEnd)}</div>
          </div>
        </div>`;
    })
    .join("");

  box.innerHTML = `
    <div class="section-toolbar" style="margin-bottom:8px;">
      <div>
        <h3 style="margin:0;">🗓️ Multi-GW Transfer Planner (${MGW_WEEKS} GW)</h3>
        <p class="muted" style="font-size:11.5px;margin:2px 0 0;">GW${startGw}–GW${startGw + MGW_WEEKS - 1} • FT สะสมสูงสุด 5 • เกิน FT หัก -4 • ประมาณการ xPts ต่อ GW (ไม่รวมการเปลี่ยนราคา)</p>
      </div>
      <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
        <span class="verdict-pill ${diff >= 0 ? "free" : "avoid"}">รวม ${totalNet.toFixed(1)} • ${diff >= 0 ? "+" : ""}${diff.toFixed(1)} vs ไม่เปลี่ยน</span>
        <button type="button" id="mgwResetBtn" class="btn btn-ghost btn-sm" ${hasDeals ? "" : "disabled"}>ล้างแผน</button>
      </div>
    </div>
    <div class="mgw-grid">${cols}</div>`;

  box.querySelectorAll(".mgw-out").forEach((sel) =>
    sel.addEventListener("change", (e) => {
      const g = Number(e.target.dataset.g);
      mgwPlan.draft[g] = { outId: e.target.value ? Number(e.target.value) : undefined };
      renderMultiGwPlanner();
    })
  );
  box.querySelectorAll(".mgw-in").forEach((sel) =>
    sel.addEventListener("change", (e) => {
      const g = Number(e.target.dataset.g);
      mgwPlan.draft[g] = { ...mgwPlan.draft[g], inId: e.target.value ? Number(e.target.value) : undefined };
      renderMultiGwPlanner();
    })
  );
  box.querySelectorAll(".mgw-add-btn").forEach((btn) =>
    btn.addEventListener("click", () => {
      const g = Number(btn.dataset.g);
      const d = mgwPlan.draft[g];
      if (!d?.outId || !d?.inId) return;
      mgwPlan.deals[g].push({ outId: d.outId, inId: d.inId });
      mgwPlan.draft[g] = {};
      renderMultiGwPlanner();
    })
  );
  box.querySelectorAll(".mgw-rm").forEach((btn) =>
    btn.addEventListener("click", () => {
      mgwPlan.deals[Number(btn.dataset.g)].splice(Number(btn.dataset.i), 1);
      renderMultiGwPlanner();
    })
  );
  $("#mgwResetBtn")?.addEventListener("click", () => {
    mgwPlan.deals = [[], [], []];
    mgwPlan.draft = [{}, {}, {}];
    renderMultiGwPlanner();
  });
}

/* ==================== TAB 3: WILDCARD / FREE HIT ==================== */

function renderWcTags() {
  $("#wcLockedTags").innerHTML = state.wcLocked
    .map((x) => `<span class="tag-chip lock">🔒 ${x.label} <button data-rm-lock="${x.id}">×</button></span>`)
    .join("");
  $("#wcExcludedTags").innerHTML = state.wcExcluded
    .map((x) => `<span class="tag-chip excl">🚫 ${x.label} <button data-rm-excl="${x.id}">×</button></span>`)
    .join("");

  $$("[data-rm-lock]").forEach((b) =>
    b.addEventListener("click", () => {
      state.wcLocked = state.wcLocked.filter((x) => x.id !== Number(b.dataset.rmLock));
      renderWcTags();
      syncProfileToCloud({ wcLocked: state.wcLocked });
    })
  );
  $$("[data-rm-excl]").forEach((b) =>
    b.addEventListener("click", () => {
      state.wcExcluded = state.wcExcluded.filter((x) => x.id !== Number(b.dataset.rmExcl));
      renderWcTags();
      syncProfileToCloud({ wcExcluded: state.wcExcluded });
    })
  );
}

async function runWildcardOptimizer() {
  showError("");
  const mode = $("#wcModeSelect").value;
  const budget = Math.round(parseFloat($("#wcBudgetInput").value || "100.0") * 10);
  const targetGw = $("#wcTargetGwSelect")?.value ? Number($("#wcTargetGwSelect").value) : null;
  try {
    showLoading(`กำลังจัดทีม 15 คนสำหรับ ${targetGw ? "GW" + targetGw : "สัปดาห์ถัดไป"}...`);
    const mwParts = getModelWeightsParam().split(",").map(Number);
    const modelWeights = {
      prev_max: mwParts[0] ?? 10,
      l5: mwParts[1] ?? 35,
      season: mwParts[2] ?? 25,
      l3: mwParts[3] ?? 15,
      l1: mwParts[4] ?? 10,
      l10: mwParts[5] ?? 5,
      venue: mwParts[6] ?? 30,
    };
    const res = await apiPost("/api/optimize-squad", {
      mode,
      budget,
      target_gw: targetGw,
      locked_ids: state.wcLocked.map((x) => x.id),
      excluded_ids: state.wcExcluded.map((x) => x.id),
      model_weights: modelWeights,
    });
    if (!res.valid) {
      showError((res.errors || ["จัดทีมไม่สำเร็จ"]).join(" | "));
      return;
    }

    $("#wcResultArea").classList.remove("hidden");
    const lu = res.lineup;
    $("#wcResultTitle").textContent = `${mode === "freehit" ? "Free Hit" : "Wildcard"} • แผน ${lu.formation} (GW${lu.gw})`;
    $("#wcResultSub").textContent = `ใช้งบ ${fmtCost(res.total_cost)} / ${fmtCost(res.budget)} (เหลือ ${fmtCost(res.bank_left)})`;
    $("#wcNextXpts").textContent = res.next_gw_xpts.toFixed(1);

    renderPitchNodes(lu, "wc");

    $("#wcBreakdown").innerHTML = `
      <div class="muted" style="margin-bottom:8px;">รวม 5 สัปดาห์: <strong style="color:var(--text)">${res.horizon_xpts.toFixed(1)} แต้ม</strong></div>
      ${(res.gw_breakdown || [])
        .map((g) => `<div class="swap-line" style="margin-bottom:5px;"><span>GW${g.gw} (${g.formation})</span><strong>${g.xpts.toFixed(1)}</strong></div>`)
        .join("")}
    `;

    $("#wcFullList").innerHTML = [...lu.starters, ...lu.bench]
      .map(
        (p) => `
      <div class="swap-line" style="margin-bottom:5px;">
        <span><span class="pos-pill pos-${p.pos}">${p.pos_name}</span> <strong>${p.web_name}</strong> <span class="muted">${p.team_short}</span></span>
        <span>${fmtCost(p.now_cost)} • <strong>${p.xpts.toFixed(1)}</strong></span>
      </div>`
      )
      .join("");
  } catch (err) {
    const eb = $("#errorBanner");
    if (eb) {
      eb.innerHTML = `<span>❌ โหลดทีมไม่สำเร็จ: ${err.message || "เกิดข้อผิดพลาด"}</span> <button type="button" id="retryLoadTeamBtn" class="btn btn-secondary btn-sm" style="margin-left:8px;">🔄 ลองใหม่</button>`;
      eb.classList.remove("hidden");
      $("#retryLoadTeamBtn")?.addEventListener("click", () => {
        eb.classList.add("hidden");
        loadTeam(teamId, useOverrides, saveCloud, true);
      });
    } else {
      showError(`โหลดทีมไม่สำเร็จ: ${err.message}`);
    }
  } finally {
    hideLoading();
  }
}

/* ==================== FREE HIT MODE (1 GW) ==================== */

// Free Hit = optimize the single next GW. The engine's freehit mode already scores only gws[0].
// Budget = squad sell value + bank (current team value); falls back to 100.0m without a loaded team.
async function runFreeHitOptimizer() {
  const mgr = state.teamData?.manager;
  const budgetTenths = mgr ? Number(mgr.total_sellable_value || 0) + Number(mgr.bank || 0) : 1000;
  $("#wcModeSelect").value = "freehit";
  $("#wcBudgetInput").value = (budgetTenths > 0 ? budgetTenths / 10 : 100).toFixed(1);
  const gwSel = $("#wcTargetGwSelect");
  if (gwSel?.options.length) gwSel.value = gwSel.options[0].value;
  await runWildcardOptimizer();
}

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
    const res = await apiGet("/api/players?sort=horizon&limit=800");
    priceWatchCache = res.players || [];
    priceWatchLoadedAt = Date.now();
    renderPriceWatch();
  } catch (err) {
    body.innerHTML = `<span class="muted">❌ โหลดไม่สำเร็จ: ${err.message}</span>`;
  } finally {
    priceWatchInFlight = false;
  }
}

function renderPriceWatch() {
  const body = $("#priceWatchBody");
  if (!body || !priceWatchCache.length) return;
  const lu = state.teamData?.lineup;
  const squadIds = new Set([...(lu?.starters || []), ...(lu?.bench || [])].map((p) => Number(p.id)));
  const rows = priceWatchCache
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
  const rising = rows.filter((r) => r.net > 0).sort((a, b) => b.net - a.net).slice(0, 8);
  const falling = rows.filter((r) => r.net < 0).sort((a, b) => a.net - b.net).slice(0, 8);
  const meterPct = (net) => Math.min(100, Math.round((Math.abs(net) / 120000) * 100));

  const itemHtml = (r, dir) => `
    <div class="price-row">
      <div class="price-main">
        <div><span class="pos-pill pos-${r.pos}">${r.pos_name}</span> <strong>${r.web_name}</strong> <span class="muted">${r.team_short} • ${fmtCost(r.now_cost)}${squadIds.has(r.id) ? " • ⭐ ในทีม" : ""}</span></div>
        <div class="price-bar ${dir}"><span style="width:${meterPct(r.net)}%"></span></div>
      </div>
      <div class="price-side">
        <strong class="${dir === "up" ? "gain-pos" : "gain-neg"}">${r.net > 0 ? "+" : ""}${(r.net / 1000).toFixed(1)}k</strong>
        <span class="muted" style="font-size:10.5px;">EO ${r.eo.toFixed(1)}% • เสี่ยง${r.level}</span>
      </div>
    </div>`;

  body.innerHTML = `
    <div class="price-col">
      <div class="price-head up">📈 ใกล้ขึ้นราคา (${rising.length})</div>
      ${rising.map((r) => itemHtml(r, "up")).join("") || `<span class="muted">ไม่มียอดย้ายเข้าที่สูงพอ</span>`}
    </div>
    <div class="price-col">
      <div class="price-head down">📉 ใกล้ลงราคา (${falling.length})</div>
      ${falling.map((r) => itemHtml(r, "down")).join("") || `<span class="muted">ไม่มียอดย้ายออกที่สูงพอ</span>`}
    </div>`;
}

/* ==================== TAB 4: FIXTURES, COMPARE & SCOUT ==================== */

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

  $("#fdrTable thead").innerHTML = `
    <tr>
      <th>ทีม</th>
      <th>เฉลี่ย</th>
      ${gws.map((gw) => `<th>GW${gw}</th>`).join("")}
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
      ? `<div style="margin-top:6px;"><strong>⚡ Blank / Double GW Detector:</strong> ${bdgw.join(" • ")}</div>`
      : "";
    swingBox.innerHTML = (swings.length
      ? `<strong>🔄 Fixture Swing (ทีมที่โปรแกรมกำลังเปลี่ยนจาก ยาก ➔ ง่าย):</strong> ${swings.map((s) => `<span style="margin-left:8px;"><strong>${s.short}</strong> <span class="muted">(FDR ถัดไป ${s.next4.toFixed(1)})</span></span>`).join(" • ")}`
      : `<span class="muted">ยังไม่มีทีมที่โปรแกรมสวิงชัดเจนในช่วงนี้</span>`) + bdgwHtml;
  }

  $("#fdrTable tbody").innerHTML = sortedTeams
    .map((t) => {
      const avgVal =
        mode === "attacking" ? t.avg_attacking_fdr : mode === "defensive" ? t.avg_defensive_fdr : t.avg_overall_fdr;
      const cellsHtml = t.cells
        .map((c) => {
          const val = mode === "attacking" ? c.attacking_fdr : mode === "defensive" ? c.defensive_fdr : c.overall_fdr;
          const cls = fdrClass(val, c.is_blank);
          return `<td class="fdr-cell ${cls}" title="FDR: ${val}">${c.label}${c.is_double ? " ★" : ""}</td>`;
        })
        .join("");

      return `
        <tr>
          <td><strong>${t.short_name}</strong> <span class="muted">${t.name}</span></td>
          <td><strong>${avgVal.toFixed(2)}</strong></td>
          ${cellsHtml}
        </tr>`;
    })
    .join("");
}

async function runCompare() {
  const id1 = parseDatalistPlayerId($("#cmpSearch1").value);
  const id2 = parseDatalistPlayerId($("#cmpSearch2").value);
  if (!id1 || !id2) {
    showError("กรุณาเลือกนักเตะทั้ง 2 คนจากรายการค้นหาก่อนครับ");
    return;
  }
  if (id1 === id2) {
    showError("กรุณาเลือกนักเตะคนละ 2 คน (ห้ามเลือกคนเดียวกันครับ)");
    return;
  }
  showError("");
  try {
    showLoading("กำลังเปรียบเทียบสถิติ...");
    const res = await apiGet(`/api/compare?id1=${id1}&id2=${id2}`);
    const p1 = res.player1;
    const p2 = res.player2;
    const box = $("#compareResult");
    box.classList.remove("hidden");
    box.innerHTML = `
      <div class="verdict-box">🏆 ${res.verdict}</div>
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>ตัวชี้วัด</th>
              <th>${p1.web_name} (${p1.team_short} • ${fmtCost(p1.now_cost)})</th>
              <th>${p2.web_name} (${p2.team_short} • ${fmtCost(p2.now_cost)})</th>
            </tr>
          </thead>
          <tbody>
            <tr><td>แต้มคาดหวังสัปดาห์ถัดไป</td><td><strong>${p1.next_gw_xpts.toFixed(2)}</strong></td><td><strong>${p2.next_gw_xpts.toFixed(2)}</strong></td></tr>
            <tr><td>แต้มคาดหวังรวม 6 สัปดาห์</td><td><strong>${p1.horizon_xpts.toFixed(2)}</strong></td><td><strong>${p2.horizon_xpts.toFixed(2)}</strong></td></tr>
            <tr><td>xGI ต่อ 90 นาที (5 นัดล่าสุด)</td><td>${p1.rolling.rolling_xgi90.toFixed(2)}</td><td>${p2.rolling.rolling_xgi90.toFixed(2)}</td></tr>
            <tr><td>xG / xA ต่อ 90 นาที</td><td>${p1.rolling.rolling_xg90.toFixed(2)} / ${p1.rolling.rolling_xa90.toFixed(2)}</td><td>${p2.rolling.rolling_xg90.toFixed(2)} / ${p2.rolling.rolling_xa90.toFixed(2)}</td></tr>
            <tr><td>ช่วยเกมรับ (DefCon/90)</td><td>${p1.rolling.rolling_defcon90.toFixed(1)}</td><td>${p2.rolling.rolling_defcon90.toFixed(1)}</td></tr>
            <tr><td>เวลาลงเล่นคาดหวัง</td><td>${Math.round(p1.next_gw_xmins)} นาที</td><td>${Math.round(p2.next_gw_xmins)} นาที</td></tr>
            <tr><td>ยอดถือครอง</td><td>${p1.selected_by_percent}%</td><td>${p2.selected_by_percent}%</td></tr>
            <tr><td>5 นัดถัดไป</td><td>${p1.upcoming_fixtures.slice(0, 5).map((f) => f.label).join(", ")}</td><td>${p2.upcoming_fixtures.slice(0, 5).map((f) => f.label).join(", ")}</td></tr>
          </tbody>
        </table>
      </div>`;
  } catch (err) {
    const eb = $("#errorBanner");
    if (eb) {
      eb.innerHTML = `<span>❌ โหลดทีมไม่สำเร็จ: ${err.message || "เกิดข้อผิดพลาด"}</span> <button type="button" id="retryLoadTeamBtn" class="btn btn-secondary btn-sm" style="margin-left:8px;">🔄 ลองใหม่</button>`;
      eb.classList.remove("hidden");
      $("#retryLoadTeamBtn")?.addEventListener("click", () => {
        eb.classList.add("hidden");
        loadTeam(teamId, useOverrides, saveCloud, true);
      });
    } else {
      showError(`โหลดทีมไม่สำเร็จ: ${err.message}`);
    }
  } finally {
    hideLoading();
  }
}

let scoutTimer = null;

let scoutPlayersCache = [];
let scoutSortKey = "horizon_xpts";
let scoutSortDesc = true;
let scoutQuickFilter = "all";

function getWatchlistSet() {
  try {
    return new Set(JSON.parse(localStorage.getItem("fpl_watchlist_v1") || "[]").map(Number));
  } catch {
    return new Set();
  }
}

function toggleWatchlist(id) {
  const set = getWatchlistSet();
  if (set.has(id)) set.delete(id);
  else set.add(id);
  try {
    localStorage.setItem("fpl_watchlist_v1", JSON.stringify([...set]));
  } catch {
    // ignore
  }
  renderScoutRows();
}

function renderScoutRows() {
  const getVal = (p, k) => {
    if (k === "eff_xgi90" || k === "eff_defcon90") return Number(p.rolling?.[k] ?? 0);
    if (k === "ga") return Number(p.goals ?? 0) + Number(p.assists ?? 0);
    return Number(p[k] ?? 0);
  };
  const watchSet = getWatchlistSet();
  let rows = [...scoutPlayersCache];
  if (scoutQuickFilter === "diff") rows = rows.filter((p) => Number(p.selected_by_percent ?? 0) < 10);
  else if (scoutQuickFilter === "rise") rows = rows.filter((p) => Number(p.net_transfers ?? 0) >= 15000);
  else if (scoutQuickFilter === "under") rows = rows.filter((p) => Number(p.goals_minus_xg ?? 0) <= -0.5);
  else if (scoutQuickFilter === "watch") rows = rows.filter((p) => watchSet.has(Number(p.id)));

  rows.sort((a, b) =>
    scoutSortDesc ? getVal(b, scoutSortKey) - getVal(a, scoutSortKey) : getVal(a, scoutSortKey) - getVal(b, scoutSortKey)
  );
  if (!rows.length) {
    $("#scoutTable tbody").innerHTML = `<tr><td colspan="16" class="muted" style="text-align:center;padding:18px;">ไม่พบนักเตะในเงื่อนไขนี้ (หากเลือก ⭐ Watchlist ให้กดดาว ☆ หน้าชื่อนักเตะเพื่อเพิ่มก่อนครับ)</td></tr>`;
    return;
  }
  $("#scoutTable tbody").innerHTML = rows
    .map((p) => {
      const starred = watchSet.has(Number(p.id));
      const net = Number(p.net_transfers ?? 0);
      const priceIcon = net >= 20000 ? ' <span title="ย้ายเข้าเยอะ ใกล้ขึ้นราคา">📈</span>' : net <= -20000 ? ' <span title="ย้ายออกเยอะ ใกล้ลงราคา">📉</span>' : "";
      const gxg = Number(p.goals_minus_xg ?? 0);
      const gxgTag = Math.abs(gxg) >= 0.5 ? ` <span class="muted" style="font-size:10px;color:${gxg < 0 ? "#059669" : "#d97706"};" title="Goals - xG">${gxg >= 0 ? `+${gxg}` : gxg} G-xG</span>` : "";
      return `
      <tr>
        <td><button class="btn-ghost watch-star-btn" data-id="${p.id}" type="button" style="border:none;background:none;cursor:pointer;padding:0 4px 0 0;font-size:14px;" title="เก็บเข้า Watchlist">${starred ? "⭐" : "☆"}</button><span class="pos-pill pos-${p.pos}">${p.pos_name}</span> <strong>${p.web_name}</strong> <span class="muted">${p.team_short}</span>${priceIcon}${gxgTag}</td>
        <td>${fmtCost(p.now_cost)}</td>
        <td>${Math.round(Number(p.xmins ?? 0))}'</td>
        <td><strong>${p.next_gw_xpts.toFixed(1)}</strong></td>
        <td><strong>${p.horizon_xpts.toFixed(1)}</strong></td>
        <td>${Number(p.xg90 ?? 0).toFixed(2)}</td>
        <td>${Number(p.xa90 ?? 0).toFixed(2)}</td>
        <td>${p.rolling.eff_xgi90.toFixed(2)}</td>
        <td>${Number(p.shots_p90 ?? 0).toFixed(2)}</td>
        <td>${Number(p.bps90 ?? 0).toFixed(1)}</td>
        <td>${Number(p.pts_per_m ?? 0).toFixed(2)}</td>
        <td>${Number(p.form ?? 0).toFixed(1)}</td>
        <td>${Number(p.goals ?? 0)}/${Number(p.assists ?? 0)}</td>
        <td>${p.rolling.eff_defcon90.toFixed(1)}</td>
        <td>${p.selected_by_percent}%</td>
        <td class="muted">${p.upcoming_fixtures.slice(0, 3).map((f) => f.label).join(", ")}</td>
      </tr>`;
    })
    .join("");
  $$("#scoutTable .watch-star-btn").forEach((btn) => {
    btn.addEventListener("click", () => toggleWatchlist(Number(btn.dataset.id)));
  });
}

async function loadScoutTable() {
  const tbody = $("#scoutTable tbody");
  if (tbody && !scoutPlayersCache.length) {
    tbody.innerHTML = `<tr><td colspan="16" class="muted" style="text-align:center;padding:18px;">⏳ กำลังโหลดรายชื่อนักเตะ...</td></tr>`;
  }
  try {
    const params = new URLSearchParams({
      q: $("#scoutQuery")?.value || "",
      pos: $("#scoutPos")?.value || "",
      sort: $("#scoutSort")?.value || "horizon",
      limit: "40",
    });
    const res = await apiGet(`/api/players?${params.toString()}`);
    scoutPlayersCache = res.players || [];
    renderScoutRows();
  } catch (err) {
    showError(err.message);
  }
}

/* ==================== TAB 5: INJURIES ==================== */

let injuriesCache = [];
let injuriesLoadedOnce = false;

async function loadInjuriesReport() {
  injuriesLoadedOnce = true;
  try {
    const minEo = $("#injMinEoSelect")?.value ?? "5";
    const status = $("#injStatusSelect")?.value ?? "all";
    const res = await apiGet(`/api/injuries?min_eo=${encodeURIComponent(minEo)}&status=${encodeURIComponent(status)}`);
    injuriesCache = res.players || [];

    const s = res.summary || {};
    const kpi = $("#injKpiGrid");
    if (kpi) {
      kpi.innerHTML = `
        <span>🔥 ตัวหลัก EO>=5%: <strong>${s.high_eo_count ?? 0}</strong></span>
        <span>🔴 เจ็บ/แบน 0%: <strong>${s.out_count ?? 0}</strong></span>
        <span>🟡 เช็กฟิต: <strong>${s.doubt_count ?? 0}</strong></span>
      `;
    }

    const srcBar = $("#injSourcesBar");
    if (srcBar) {
      const links = (res.trusted_sources || [])
        .map((src) => `<a class="source-link" href="${src.url}" target="_blank" rel="noopener noreferrer">${src.name} ↗</a>`)
        .join(" • ");
      srcBar.innerHTML = `<span class="muted">ซิงก์ ${res.fetched_at_thai || "-"} |</span> ${links}`;
    }

    renderInjuriesRows();
    renderBbcInjuryNews(res.bbc_news || [], res.ffs_team_news || {});
  } catch (err) {
    showError(err.message);
  }
}

function renderBbcInjuryNews(bbcNews, ffsTeamNews) {
  const grid = $("#ffsTeamNewsGrid");
  if (!grid) return;
  const bbcList = Array.isArray(bbcNews) ? bbcNews : [];
  if (bbcList.length) {
    grid.innerHTML = bbcList
      .map(
        (n) => `
      <div class="card" style="padding:12px 14px;">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:4px;">
          <span style="font-size:11px;font-weight:800;color:${n.is_injury ? "#dc2626" : "var(--emerald)"};">${n.is_injury ? "🏥 ข่าวเจ็บ / ทีม" : "⚽ พรีเมียร์ลีก"}</span>
          <span class="muted" style="font-size:10.5px;">${(n.pub_date || "").replace("+0000", "GMT")}</span>
        </div>
        <a href="${n.link}" target="_blank" rel="noopener noreferrer" style="font-weight:700;color:var(--text);text-decoration:none;display:block;margin-bottom:4px;">${n.title} ↗</a>
        <div class="muted" style="font-size:12px;line-height:1.45;">${n.summary || ""}</div>
      </div>`
      )
      .join("");
    return;
  }
  const entries = Object.entries(ffsTeamNews || {}).filter(([, v]) => v && String(v).trim());
  if (!entries.length) {
    grid.innerHTML = `<div class="muted">ยังไม่มีข้อมูลข่าวรายทีมในขณะนี้</div>`;
    return;
  }
  grid.innerHTML = entries
    .map(
      ([team, text]) => `
      <div class="card" style="padding:12px 14px;">
        <div style="font-weight:700;color:var(--emerald);margin-bottom:4px;">${team}</div>
        <div class="muted" style="font-size:12.5px;line-height:1.5;color:var(--text);">${String(text).replace(/</g, "&lt;")}</div>
      </div>`
    )
    .join("");
}

function translateInjuryNews(news) {
  if (!news) return "";
  const dict = [
    [/hamstring/gi, "แฮมสตริง (ต้นขาหลัง)"],
    [/knee/gi, "หัวเข่า"],
    [/ankle/gi, "ข้อเท้า"],
    [/calf/gi, "น่อง"],
    [/groin/gi, "ขาหนีบ"],
    [/thigh/gi, "ต้นขา"],
    [/shoulder/gi, "หัวไหล่"],
    [/back/gi, "หลัง"],
    [/illness/gi, "ป่วย"],
    [/suspended/gi, "ติดโทษแบน"],
    [/knock/gi, "เจ็บเล็กน้อย"],
    [/unknown return date/gi, "ยังไม่กำหนดวันคืนสนาม"],
    [/expected back/gi, "คาดว่าจะกลับมา"],
  ];
  let out = news;
  dict.forEach(([re, th]) => {
    if (re.test(out)) out += ` [${th}]`;
  });
  return out;
}

function renderInjuriesRows() {
  const tbody = $("#injuriesTable tbody");
  if (!tbody) return;
  const q = ($("#injSearchInput")?.value || "").trim().toLowerCase();
  const myOnly = $("#injMyTeamOnly")?.checked;
  const myIds = new Set((state.teamData?.squad || []).map((p) => Number(p.id)));
  const rows = injuriesCache.filter(
    (p) =>
      (!myOnly || myIds.has(Number(p.id))) &&
      (!q ||
        p.web_name.toLowerCase().includes(q) ||
        p.full_name.toLowerCase().includes(q) ||
        p.team_short.toLowerCase().includes(q) ||
        (p.news || "").toLowerCase().includes(q))
  );

  if (!rows.length) {
    tbody.innerHTML = `<tr><td colspan="6" class="muted" style="text-align:center;padding:18px;">ไม่พบนักเตะในเงื่อนไขที่เลือก</td></tr>`;
  }

  const sortBy = $("#injSortSelect")?.value || "latest";
  rows.sort((a, b) => {
    if (sortBy === "latest") {
      return String(b.news_added || "").localeCompare(String(a.news_added || ""));
    }
    return Number(b.selected_by_percent || 0) - Number(a.selected_by_percent || 0);
  });

  const kpi = $("#injKpiGrid");
  if (kpi) {
    const outCnt = rows.filter((x) => x.chance_of_playing === 0).length;
    const doubtCnt = rows.filter((x) => x.chance_of_playing > 0 && x.chance_of_playing < 100).length;
    const highEoCnt = rows.filter((x) => x.selected_by_percent >= 5.0).length;
    kpi.innerHTML = `
      <span>📋 แสดง: <strong>${rows.length}</strong> คน</span>
      <span>🔥 ตัวหลัก EO≥5%: <strong>${highEoCnt}</strong></span>
      <span>🔴 เจ็บ/แบน 0%: <strong>${outCnt}</strong></span>
      <span>🟡 เช็กฟิต: <strong>${doubtCnt}</strong></span>`;
  }
  if (!rows.length) return;

  tbody.innerHTML = rows
    .map((p) => {
      const eoHtml = p.is_high_eo
        ? `<span class="eo-hot">${p.selected_by_percent.toFixed(1)}%</span>`
        : `${p.selected_by_percent.toFixed(1)}%`;
      const chCls =
        p.status === "yc" ? "chance-yc" : p.chance_of_playing === 0 ? "chance-0" : "chance-mid";
      const chText =
        p.status === "yc"
          ? `${p.yellow_cards} เหลือง`
          : `${p.chance_of_playing}% • ${p.chance_of_playing === 0 ? "ไม่พร้อม" : "เช็กฟิต"}`;
      const isStale = p.news_added && Date.now() - Date.parse(p.news_added) > 7 * 86400 * 1000;
      const staleTag = isStale ? ` • <span style="color:#d97706;font-weight:700;">⚠️ ข่าวเก่า (&gt;7 วัน)</span>` : "";
      const timeInfo =
        p.news_updated_thai && p.news_updated_thai !== "-"
          ? `อัปเดต ${p.news_updated_thai}${p.news_age_th ? ` (${p.news_age_th})` : ""}${staleTag}`
          : `ข้อมูลจาก FPL Official${staleTag}`;

      return `
        <tr>
          <td>${eoHtml}</td>
          <td><span class="pos-pill pos-${p.pos}">${p.pos_name}</span> <strong>${p.web_name}</strong> <span class="muted">${p.team_short}</span></td>
          <td>${fmtCost(p.now_cost)}</td>
          <td><span class="${chCls}">${chText}</span></td>
          <td class="inj-news-cell">
            <div>${translateInjuryNews(p.news)}</div>
            <div class="muted" style="font-size:11px;">${timeInfo} • <a class="source-link" href="${p.source_url}" target="_blank" rel="noopener noreferrer">${p.source_name || "เช็กข่าว"} ↗</a></div>
          </td>
          <td class="muted">${p.next_fixture}</td>
        </tr>`;
    })
    .join("");
}

/* ==================== TAB 6: FPL CREATORS ==================== */

const ADMIN_EMAILS = new Set(["jakkrit.sskj@gmail.com", "maikokgark@gmail.com"]);
let creatorLoadedOnce = false;
let creatorsPreloadStarted = false;
let creatorEditMode = false;
const creatorCache = new Map();

async function preloadCreatorsSequentially() {
  if (creatorsPreloadStarted) return;
  creatorsPreloadStarted = true;

  const hiddenSet = new Set(getHiddenCreators());
  const ids = $$("[data-creator-id]")
    .map((el) => Number(el.dataset.creatorId))
    .filter((id) => id && !hiddenSet.has(id) && !creatorCache.has(id));

  for (const id of ids) {
    if (!creatorCache.has(id)) {
      try {
        const res = await apiGet(`/api/creator/${id}`);
        creatorCache.set(id, res);
      } catch {
        // Silent background preload
      }
      await new Promise((r) => setTimeout(r, 400));
    }
  }
}

async function syncSharedCreatorsFromCloud() {
  const data = await window.FPLCloud?.loadSharedCreators?.();
  if (!data) return;
  if (Array.isArray(data.custom)) {
    localStorage.setItem("fpl_custom_creators", JSON.stringify(data.custom));
  }
  if (Array.isArray(data.hidden)) {
    localStorage.setItem("fpl_hidden_creators", JSON.stringify(data.hidden));
  }
  renderCustomCreatorPills();
  renderCreatorAdminControls();
}

function getHiddenCreators() {
  try {
    return JSON.parse(localStorage.getItem("fpl_hidden_creators") || "[]").map(Number);
  } catch {
    return [];
  }
}

function getCustomCreators() {
  try {
    return JSON.parse(localStorage.getItem("fpl_custom_creators") || "[]");
  } catch {
    return [];
  }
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

function renderCreatorAdminControls(user = window.FPLCloud?.getCurrentUser?.()) {
  const isAdmin = Boolean(user?.email && ADMIN_EMAILS.has(user.email.toLowerCase()));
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
      localStorage.setItem("fpl_hidden_creators", JSON.stringify(next));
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

async function runCopyCreatorCompare() {
  const creatorId = Number($("#copyCreatorSelect")?.value);
  if (!creatorId) {
    $("#copyCreatorResult")?.classList.add("hidden");
    return;
  }
  if (!state.teamData?.lineup) {
    return showError("กรุณาโหลดทีมของคุณก่อนครับ");
  }

  let creatorData = creatorCache.get(creatorId);
  if (!creatorData) {
    try {
      showLoading(`กำลังดึงทีม #${creatorId} มาเปรียบเทียบ...`);
      creatorData = await apiGet(`/api/creator/${creatorId}`);
      creatorCache.set(creatorId, creatorData);
    } catch (err) {
      showError(err.message);
      return;
    } finally {
      hideLoading();
    }
  }

  const my15 = [...(state.teamData.lineup.starters || []), ...(state.teamData.lineup.bench || [])];
  const cr15 = [...(creatorData.lineup.starters || []), ...(creatorData.lineup.bench || [])];
  const myIds = new Set(my15.map((p) => p.id));
  const crIds = new Set(cr15.map((p) => p.id));

  const sameCount = my15.filter((p) => crIds.has(p.id)).length;
  const onlyMine = my15.filter((p) => !crIds.has(p.id)).sort((a, b) => a.pos - b.pos || b.xpts - a.xpts);
  const onlyCreator = cr15.filter((p) => !myIds.has(p.id)).sort((a, b) => a.pos - b.pos || b.xpts - a.xpts);

  const renderItem = (p, showCap = false) => {
    const cap = showCap && p.is_captain ? " <span class='cap-tag'>C</span>" : "";
    return `
      <div class="copy-diff-item">
        <span><span class="pos-pill pos-${p.pos}">${p.pos_name}</span> <strong>${p.web_name}</strong> <span class="muted">${p.team_short}</span>${cap}</span>
        <span>${fmtCost(p.now_cost)} • <strong>${Number(p.xpts).toFixed(1)}</strong></span>
      </div>`;
  };

  const box = $("#copyCreatorResult");
  box.classList.remove("hidden");
  box.innerHTML = `
    <div class="copy-summary-bar">
      <span>เทียบกับ <strong>${creatorData.manager.team_name}</strong> (GW${creatorData.gw})</span>
      <span>เหมือนกัน <strong class="gain-pos">${sameCount}/15 ตัว</strong> • ต่างกัน <strong>${onlyCreator.length} ตำแหน่ง</strong></span>
    </div>
    <div class="copy-diff-grid">
      <div class="copy-diff-col">
        <h4 style="color:var(--red)">❌ ตัวที่เรามี (แต่คนดังไม่มี)</h4>
        ${onlyMine.length ? onlyMine.map((p) => renderItem(p, false)).join("") : "<div class='muted'>ไม่มี (ทีมเหมือนกันหมด!)</div>"}
      </div>
      <div class="copy-diff-col">
        <h4 style="color:var(--emerald)">✅ ตัวที่คนดังมี (ถ้าจะลอกต้องซื้อเข้า)</h4>
        ${onlyCreator.length ? onlyCreator.map((p) => renderItem(p, true)).join("") : "<div class='muted'>ไม่มี (ทีมเหมือนกันหมด!)</div>"}
      </div>
    </div>
  `;
}

function renderCreatorResult(res) {
  creatorLoadedOnce = true;
  $("#creatorResultArea")?.classList.remove("hidden");
  const m = res.manager;
  const chipStr = res.active_chip ? ` • ใช้ Chip: ${res.active_chip.toUpperCase()}` : "";
  $("#creatorTeamTitle").textContent = `${m.team_name} (${m.player_name})`;
  $("#creatorTeamSub").textContent = `อันดับโลก #${Number(m.overall_rank || 0).toLocaleString()}${chipStr}`;
  $("#creatorGwBadge").textContent = `ข้อมูล GW${res.gw}`;
  $("#creatorPtsBadge").textContent = `${Number(m.overall_points).toLocaleString()} pts`;
  $("#creatorFetchMeta").innerHTML = `🕒 <strong>ดึงข้อมูลล่าสุดเมื่อ: ${res.fetched_at_thai} (เวลาไทย)</strong> • แสดงทีม GW${res.gw}`;
  renderPitchNodes(res.lineup, "creator");
}

async function loadCreatorTeam(teamId) {
  if (!teamId) return null;
  const id = Number(teamId);
  showError("");
  $$("[data-creator-id]").forEach((b) =>
    b.classList.toggle("active", Number(b.dataset.creatorId) === id)
  );
  if (creatorCache.has(id)) {
    const cached = creatorCache.get(id);
    renderCreatorResult(cached);
    return cached;
  }
  try {
    showLoading(`กำลังดึงทีมล่าสุดของ #${id}...`);
    const res = await apiGet(`/api/creator/${id}`);
    creatorCache.set(id, res);
    renderCreatorResult(res);
    return res;
  } catch (err) {
    showError(err.message);
    return null;
  } finally {
    hideLoading();
  }
}

/* ==================== DEV MODE (INLINE TEXT EDITOR) ==================== */

let devModeActive = false;
let uiTextOverrides = {};

function tagEditableElements() {
  const selectors = "h1, h2, h3, .section-label, .bench-label, .hero-empty p";
  $$(selectors).forEach((el, idx) => {
    if (!el.dataset.devKey) {
      el.dataset.devKey = `ui_${idx}_${el.tagName.toLowerCase()}`;
    }
  });
}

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
  const isAdmin = Boolean(user?.email && ADMIN_EMAILS.has(user.email.toLowerCase()));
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
    badge.textContent = isAdmin
      ? "🛠️ สิทธิ์แอดมิน: แก้ไขและบันทึกน้ำหนักโมเดลได้"
      : "🔒 ดูได้อย่างเดียว (เฉพาะแอดมินที่สามารถแก้ไขจูนสดได้)";
  }
  if (actions) actions.classList.toggle("hidden", !isAdmin);
  ["#mwPrevMax", "#mwL5", "#mwSeason", "#mwL3", "#mwL1", "#mwL10", "#mwVenue"].forEach((sel) => {
    const el = $(sel);
    if (el) el.disabled = !isAdmin;
  });
}

// Form horizon inputs, ordered shortest -> longest window
const MW_FORM_HORIZON_IDS = ["mwL1", "mwL3", "mwL5", "mwL10", "mwSeason"];

// Updates the live "รวมทั้งหมด" badge and each horizon's normalized % of form weight
function updateModelWeightSummary() {
  const values = MW_FORM_HORIZON_IDS.map((id) => {
    const n = Number($(`#${id}`)?.value);
    return Number.isFinite(n) && n > 0 ? n : 0;
  });
  const total = values.reduce((sum, n) => sum + n, 0);

  const badge = $("#mwFormSumBadge");
  if (badge) badge.textContent = `รวมทั้งหมด: ${Math.round(total * 100) / 100} ส่วน`;

  MW_FORM_HORIZON_IDS.forEach((id, i) => {
    const out = $(`[data-mw-pct="${id}"]`);
    if (out) out.textContent = total > 0 ? `${Math.round((values[i] / total) * 1000) / 10}%` : "0%";
  });
}

async function initModelWeights() {
  const saved = await window.FPLCloud?.loadModelWeights?.();
  if (saved) {
    if (saved.prev_max !== undefined) $("#mwPrevMax").value = saved.prev_max;
    if (saved.l5 !== undefined) $("#mwL5").value = saved.l5;
    if (saved.season !== undefined) $("#mwSeason").value = saved.season;
    if (saved.l3 !== undefined) $("#mwL3").value = saved.l3;
    if (saved.l1 !== undefined) $("#mwL1").value = saved.l1;
    if (saved.l10 !== undefined) $("#mwL10").value = saved.l10;
    if (saved.venue !== undefined) $("#mwVenue").value = saved.venue;
  }
  updateModelWeightSummary();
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

  const key = getDevElementKey(target);
  const next = window.prompt("แก้ไขข้อความ (บันทึกลงคลาวด์ให้ทุกคนเห็น):", current);
  if (next === null || next.trim() === "" || next.trim() === current) return;

  target.textContent = next.trim();
  uiTextOverrides[key] = next.trim();
  const ok = await window.FPLCloud?.saveUiTexts?.(uiTextOverrides);
  if (ok) {
    showError("");
  }
}, true);

/* ==================== BIAS MODE (20 TEAMS LIVE) ==================== */

let biasDebounceTimer = null;

async function refreshTeamWithBias() {
  if (!state.teamId) return;
  const statusEl = $("#biasLiveStatus");
  if (statusEl) statusEl.textContent = "กำลังคำนวณ...";

  const params = new URLSearchParams({ horizon: String(state.horizon) });
  const ftVal = $("#ftOverrideInput").value;
  const bankVal = $("#bankOverrideInput").value;
  if (ftVal !== "") params.set("ft", String(parseInt(ftVal, 10)));
  if (bankVal !== "") params.set("bank", String(Math.round(parseFloat(bankVal) * 10)));
  const biasPairs = Object.entries(state.teamBias || {})
    .filter(([, v]) => Math.abs(Number(v)) > 0)
    .map(([k, v]) => `${k}:${Number(v).toFixed(2)}`);
  if (biasPairs.length > 0) {
    params.set("bias", biasPairs.join(","));
  }

  try {
    const teamData = await apiGet(`/api/team/${state.teamId}?${params.toString()}`);
    state.teamData = teamData;
    renderPitchTab(teamData);
    if (statusEl) {
      statusEl.textContent = biasPairs.length > 0 ? `ปรับแล้ว ${biasPairs.length} ทีม` : "กด +/− คำนวณทันที";
    }
  } catch (err) {
    showError(err.message);
    if (statusEl) statusEl.textContent = "คำนวณไม่สำเร็จ";
  }
}

function scheduleBiasRecalc() {
  clearTimeout(biasDebounceTimer);
  biasDebounceTimer = setTimeout(refreshTeamWithBias, 220);
}

function renderBiasGrid() {
  const grid = $("#biasTeamsGrid");
  const matches = state.teamData?.next_gw_matches || [];
  const noteEl = $("#biasSourcesNote");
  if (noteEl) {
    noteEl.textContent = state.teamData?.goal_sources_note || "แหล่งข้อมูล: FPL Official 50% • ClubElo 25% • Poisson Prior 25%";
  }
  if (!grid) return;
  if (!matches.length) {
    grid.innerHTML = `<div class="muted">โหลดทีมเพื่อดูตารางทายผล 10 คู่</div>`;
    return;
  }

  const squadTeamIds = new Set();
  if (state.teamData?.lineup) {
    [...(state.teamData.lineup.starters || []), ...(state.teamData.lineup.bench || [])].forEach((p) =>
      squadTeamIds.add(Number(p.team_id))
    );
  }

  const renderSide = (tid, shortName, predGoals, sideCls) => {
    const delta = Number(state.teamBias[tid] || 0);
    const val = Math.max(0.1, Number(predGoals)).toFixed(2);
    const baseVal = Math.max(0.1, Number(predGoals) - delta);
    const isDimmed = squadTeamIds.size > 0 && !squadTeamIds.has(Number(tid));
    const kit = CLUB_KIT_COLORS[shortName] || { body: "#334155" };
    const isLight = LIGHT_KIT_TEAMS.has(shortName);
    const fg = isLight ? "#0f172a" : "#ffffff";
    const valCls = delta > 0 ? "gain-pos" : delta < 0 ? "gain-neg" : "";
    return `
      <div class="bias-side ${sideCls} ${isDimmed ? "dimmed" : ""}" data-hover-tid="${tid}">
        <span class="bias-team-pill" style="background:${kit.body};color:${fg};">${shortName}</span>
        <div class="bias-stepper">
          <button class="bias-step-btn" type="button" data-bias-tid="${tid}" data-delta="-0.25">−</button>
          <input class="bias-num-input ${valCls}" type="number" step="0.25" min="0.1" max="5.0" value="${val}" data-bias-input-tid="${tid}" data-base-goal="${baseVal.toFixed(2)}" title="พิมพ์แก้ประตูคาดหวัง (ทีละ 0.25)" />
          <button class="bias-step-btn" type="button" data-bias-tid="${tid}" data-delta="0.25">+</button>
        </div>
      </div>`;
  };

  grid.innerHTML = matches
    .map((m) => {
      const hasMatchBias = Math.abs(Number(state.teamBias[m.home_id] || 0)) > 0 || Math.abs(Number(state.teamBias[m.away_id] || 0)) > 0;
      return `
      <div class="bias-match-row">
        ${renderSide(m.home_id, m.home_short, m.pred_home, "home")}
        <div class="bias-mid-col">
          <span class="bias-vs">vs</span>
          ${hasMatchBias ? `<button class="bias-row-reset" type="button" data-reset-h="${m.home_id}" data-reset-a="${m.away_id}" title="รีเซ็ตคู่นี้">↺</button>` : ""}
        </div>
        ${renderSide(m.away_id, m.away_short, m.pred_away, "away")}
      </div>`;
    })
    .join("");

  $$(".bias-step-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const tid = Number(btn.dataset.biasTid);
      const delta = Number(btn.dataset.delta);
      const curr = Number(state.teamBias[tid] || 0);
      const next = Math.max(-1.5, Math.min(2.0, Math.round((curr + delta) * 100) / 100));
      if (Math.abs(next) < 0.01) delete state.teamBias[tid];
      else state.teamBias[tid] = next;
      renderBiasGrid();
      scheduleBiasRecalc();
    });
  });

  $$(".bias-num-input").forEach((inp) => {
    inp.addEventListener("change", () => {
      const tid = Number(inp.dataset.biasInputTid);
      const base = Number(inp.dataset.baseGoal || 1.2);
      const target = Math.max(0.1, Math.min(5.0, parseFloat(inp.value || base)));
      const nextBias = Math.max(-2.0, Math.min(3.0, Math.round((target - base) * 100) / 100));
      if (Math.abs(nextBias) < 0.01) delete state.teamBias[tid];
      else state.teamBias[tid] = nextBias;
      renderBiasGrid();
      scheduleBiasRecalc();
    });
  });

  $$(".bias-row-reset").forEach((btn) => {
    btn.addEventListener("click", () => {
      delete state.teamBias[Number(btn.dataset.resetH)];
      delete state.teamBias[Number(btn.dataset.resetA)];
      renderBiasGrid();
      scheduleBiasRecalc();
    });
  });

  $$(".bias-side[data-hover-tid]").forEach((el) => {
    const tid = el.dataset.hoverTid;
    el.addEventListener("mouseenter", () => {
      $$(`.player-node[data-team-id="${tid}"]`).forEach((n) => n.classList.add("bias-highlight"));
    });
    el.addEventListener("mouseleave", () => {
      $$(`.player-node.bias-highlight`).forEach((n) => n.classList.remove("bias-highlight"));
    });
  });
}

const VALID_TABS = new Set(["pitch", "live", "transfers", "scout", "price", "form", "fixtures", "standings", "setpieces", "league", "injuries", "creators", "model"]);

let standingsData = null;
let standingsLoadedOnce = false;
let standingsMode = "all";
let standingsSortKey = "pts";
let standingsSortDesc = true;

function renderStandingsTable(mode = standingsMode) {
  standingsMode = mode;
  $$(".standings-mode-btn").forEach((b) => {
    const active = b.dataset.mode === mode;
    b.classList.toggle("btn-primary", active);
    b.classList.toggle("btn-secondary", !active);
  });
  const tbody = $("#standingsTable tbody");
  if (!tbody || !standingsData) return;
  const rows = [...(standingsData[mode] || [])].sort((a, b) => {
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

let fixturesLoadedOnce = false;
let scoutLoadedOnce = false;

function exportTableToCsv(tableId, filename) {
  const table = document.getElementById(tableId);
  if (!table) return;
  const rows = Array.from(table.querySelectorAll("tr"));
  const csv = rows
    .map((tr) =>
      Array.from(tr.querySelectorAll("th,td"))
        .map((cell) => `"${(cell.innerText || "").replace(/\s+/g, " ").trim().replace(/"/g, '""')}"`)
        .join(",")
    )
    .join("\n");
  const blob = new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8;" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
}

$("#injMyTeamOnly")?.addEventListener("change", renderInjuriesRows);
$("#exportStandingsCsvBtn")?.addEventListener("click", () => exportTableToCsv("standingsTable", "fpl-standings.csv"));
$(".brand")?.addEventListener("click", () => switchToTab("live"));
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    $("#guideModal")?.classList.add("hidden");
    $("#playerDetailModal")?.classList.add("hidden");
    $("#sharePreviewModal")?.classList.add("hidden");
  }
});
$("#prevGwPitchBtn")?.addEventListener("click", () => {
  state.pitchGwOffset = Math.max(0, Number(state.pitchGwOffset || 0) - 1);
  if (state.teamData?.lineup) renderPitchNodes(state.teamData.lineup, "pitch");
});
$("#nextGwPitchBtn")?.addEventListener("click", () => {
  const nextGw = Number(state.overview?.gw_ctx?.next_gw || state.teamData?.gw_ctx?.next_gw || 1);
  const maxOff = Math.max(0, 38 - nextGw);
  state.pitchGwOffset = Math.min(maxOff, Number(state.pitchGwOffset || 0) + 1);
  if (state.teamData?.lineup) renderPitchNodes(state.teamData.lineup, "pitch");
});
$("#pitchGwSelect")?.addEventListener("change", (e) => {
  state.pitchGwOffset = Math.max(0, Number(e.target.value || 0));
  if (state.teamData?.lineup) renderPitchNodes(state.teamData.lineup, "pitch");
});
$("#autoBenchBtn")?.addEventListener("click", () => {
  const lu = state.teamData?.lineup;
  if (!lu?.bench) return;
  const gks = lu.bench.filter((p) => Number(p.pos) === 1);
  const out = lu.bench.filter((p) => Number(p.pos) !== 1).sort((a, b) => Number(b.xpts || 0) - Number(a.xpts || 0));
  lu.bench = [...gks, ...out];
  renderPitchNodes(lu, "pitch");
});
$("#saveSquadBtn")?.addEventListener("click", () => {
  const tid = state.teamId || Number($("#teamIdInput")?.value);
  const lu = state.teamData?.lineup;
  if (!tid || !lu?.starters?.length) return showError("กรุณาโหลดทีมก่อนเซฟครับ");
  try {
    const payload = {
      starters: lu.starters,
      bench: lu.bench,
      starting_xpts_with_captain: lu.starting_xpts_with_captain,
      savedAt: Date.now(),
    };
    const overrides = {
      ft: $("#ftOverrideInput")?.value ?? "",
      bank: $("#bankOverrideInput")?.value ?? "",
    };
    localStorage.setItem(`fpl_saved_squad_${tid}`, JSON.stringify(payload));
    localStorage.setItem(`fpl_saved_overrides_${tid}`, JSON.stringify(overrides));

    const savedSquads = { ...(state.cloudProfile?.savedSquads || {}), [tid]: payload };
    const savedOverrides = { ...(state.cloudProfile?.savedOverrides || {}), [tid]: overrides };
    state.cloudProfile = { ...(state.cloudProfile || {}), savedSquads, savedOverrides };
    syncProfileToCloud({ savedSquads, savedOverrides });

    $("#resetSavedSquadBtn")?.classList.remove("hidden");
    const btn = $("#saveSquadBtn");
    if (btn) {
      const orig = btn.textContent;
      btn.textContent = "✅ เซฟทีมแล้ว!";
      setTimeout(() => (btn.textContent = orig), 2000);
    }
  } catch (err) {
    showError("เซฟทีมไม่สำเร็จ: " + err.message);
  }
});
$("#resetSavedSquadBtn")?.addEventListener("click", () => {
  const tid = state.teamId || Number($("#teamIdInput")?.value);
  if (tid) {
    localStorage.removeItem(`fpl_saved_squad_${tid}`);
    localStorage.removeItem(`fpl_saved_overrides_${tid}`);

    const savedSquads = { ...(state.cloudProfile?.savedSquads || {}) };
    const savedOverrides = { ...(state.cloudProfile?.savedOverrides || {}) };
    delete savedSquads[tid];
    delete savedOverrides[tid];
    state.cloudProfile = { ...(state.cloudProfile || {}), savedSquads, savedOverrides };
    syncProfileToCloud({ savedSquads, savedOverrides });
  }
  $("#resetSavedSquadBtn")?.classList.add("hidden");
  if (tid) loadTeam(tid, false, false, true);
});
$$(".fmt-switch-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    const lu = state.teamData?.lineup;
    if (!lu?.starters || !lu?.bench) return;
    const [dCnt, mCnt, fCnt] = btn.dataset.fmt.split("-").map(Number);
    const all = [...lu.starters, ...lu.bench].sort((a, b) => Number(b.xpts || 0) - Number(a.xpts || 0));
    const gks = all.filter((p) => Number(p.pos) === 1);
    const defs = all.filter((p) => Number(p.pos) === 2);
    const mids = all.filter((p) => Number(p.pos) === 3);
    const fwds = all.filter((p) => Number(p.pos) === 4);
    const newStarters = [...gks.slice(0, 1), ...defs.slice(0, dCnt), ...mids.slice(0, mCnt), ...fwds.slice(0, fCnt)];
    const stIds = new Set(newStarters.map((p) => Number(p.id)));
    const newBench = all.filter((p) => !stIds.has(Number(p.id)));
    lu.starters = newStarters;
    lu.bench = newBench;
    const base = lu.starters.reduce((sum, s) => sum + Number(s.xpts || 0), 0);
    const cap = lu.starters.find((s) => s.is_captain);
    lu.starting_xpts_with_captain = base + (cap ? Number(cap.xpts || 0) : 0);
    renderPitchTab(state.teamData);
  });
});
const updateHitCalc = () => {
  const nw = Number($("#hitNewXpts")?.value || 0);
  const od = Number($("#hitOldXpts")?.value || 0);
  const out = $("#hitBreakEvenOut");
  if (!out) return;
  const diff = nw - od;
  out.textContent = diff > 0 ? `คุ้มทุนใน ${Math.ceil(4 / diff)} นัด` : "ไม่คุ้มทุน (-4)";
};
$("#hitNewXpts")?.addEventListener("input", updateHitCalc);
$("#hitOldXpts")?.addEventListener("input", updateHitCalc);
// Pitch legend (i) popover: toggle on click, close on outside click
{
  const legendWrap = $("#pitchLegendWrap");
  const legendBtn = $("#pitchLegendBtn");
  legendBtn?.addEventListener("click", (e) => {
    e.stopPropagation();
    const open = legendWrap.classList.toggle("is-open");
    legendBtn.setAttribute("aria-expanded", String(open));
  });
  document.addEventListener("click", (e) => {
    if (legendWrap && !legendWrap.contains(e.target)) {
      legendWrap.classList.remove("is-open");
      legendBtn?.setAttribute("aria-expanded", "false");
    }
  });
}

$("#pitchStatSelect")?.addEventListener("change", () => {
  if (state.teamData?.lineup) renderPitchNodes(state.teamData.lineup, "pitch");
});
if (window.matchMedia && window.matchMedia("(hover: hover)").matches) {
  $$(".tab-group").forEach((grp) => {
    grp.addEventListener("mouseleave", () => grp.classList.remove("just-clicked"));
  });
  $$(".tab-dropdown .tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      btn.closest(".tab-group")?.classList.add("just-clicked");
      btn.closest(".tab-dropdown")?.classList.add("hidden");
    });
  });
  $$("select").forEach((sel) => {
    sel.addEventListener("change", () => {
      sel.dataset.justPicked = "1";
      sel.blur();
    });
    sel.addEventListener("mouseleave", () => {
      delete sel.dataset.justPicked;
    });
    sel.addEventListener("mouseenter", () => {
      if (sel.dataset.justPicked) return;
      try {
        sel.showPicker?.();
      } catch {
        // ignore if browser blocks non-gesture showPicker
      }
    });
  });
}

async function ensureFixturesLoaded() {
  if (fixturesLoadedOnce && state.fixturesData) return;
  fixturesLoadedOnce = true;
  try {
    const horizon = Math.max(24, Number(state.fdrHorizon || 6));
    state.fixturesData = await apiGet(`/api/fixtures?horizon=${horizon}`);
    populateFdrGwSelects(state.fixturesData);
    renderFdrTable();
    renderBdgwSeasonStrip(state.fixturesData);
    renderFormFixtureMatrix();
    renderBiasGrid();
    loadSetPieceMatrix();
  } catch (err) {
    fixturesLoadedOnce = false;
    showError(err.message);
  }
}

async function loadModelBacktest() {
  const box = $("#backtestBody");
  if (!box) return;
  try {
    const res = await apiGet("/api/backtest");
    box.innerHTML = `
      <div style="display:flex;gap:12px;flex-wrap:wrap;margin-bottom:10px;">
        <span>📏 ความคลาดเคลื่อนเฉลี่ย (MAE): <strong style="color:var(--emerald);">±${res.mae} แต้ม</strong></span>
        <span>🎯 แม่นยำในช่วง ±2 แต้ม: <strong style="color:#059669;">${res.within_2pts_pct}%</strong></span>
        <span>👥 ตัวอย่าง: <strong>${res.sample_size}</strong> คน</span>
      </div>
      <div class="table-wrap">
        <table class="data-table compact">
          <thead><tr><th>ตำแหน่ง</th><th>จำนวน</th><th>ค่าเฉลี่ยคาดหวัง</th><th>ค่าเฉลี่ยจริง</th><th>คลาดเคลื่อน (±)</th></tr></thead>
          <tbody>
            ${(res.by_position || [])
              .map(
                (r) => `<tr><td><strong>${r.pos}</strong></td><td>${r.count}</td><td>${r.pred_avg}</td><td>${r.actual_avg}</td><td>±${r.mae}</td></tr>`
              )
              .join("")}
          </tbody>
        </table>
      </div>`;
  } catch (err) {
    box.innerHTML = `<span class="muted">โหลดผล Backtest ไม่สำเร็จ: ${err.message}</span>`;
  }
}

async function loadSetPieceMatrix() {
  const tbody = $("#setPieceTable tbody");
  if (!tbody) return;
  try {
    const res = await apiGet("/api/set-pieces");
    const teams = res.teams || [];
    tbody.innerHTML = teams
      .map(
        (t) => `
      <tr>
        <td><strong>${t.team_short}</strong> <span class="muted">${t.team_name}</span></td>
        <td>${(t.penalties || []).join(", ") || "-"}</td>
        <td>${(t.free_kicks || []).join(", ") || "-"}</td>
        <td>${(t.corners || []).join(", ") || "-"}</td>
      </tr>`
      )
      .join("");
  } catch (err) {
    tbody.innerHTML = `<tr><td colspan="4" class="muted">โหลด Set-Piece Matrix ไม่สำเร็จ</td></tr>`;
  }
}

function switchToTab(tabName, updateUrl = true) {
  const target = VALID_TABS.has(tabName) ? tabName : "live";
  $$(".tab-btn").forEach((b) => b.classList.toggle("active", b.dataset.tab === target));
  $$(".tab-cat-btn").forEach((c) => c.classList.remove("active"));
  const activeBtn = document.querySelector(`.tab-btn[data-tab="${target}"]`);
  activeBtn?.closest(".tab-group")?.querySelector(".tab-cat-btn")?.classList.add("active");
  $$(".tab-dropdown").forEach((d) => d.classList.add("hidden"));
  $$(".tab-panel").forEach((p) => p.classList.toggle("active", p.id === `tab-${target}`));

  if (updateUrl && window.location.hash !== `#${target}`) {
    history.pushState(null, "", `#${target}`);
  }
  if (target === "fixtures") {
    ensureFixturesLoaded();
    renderClubXgCard();
    if (!scoutLoadedOnce) {
      scoutLoadedOnce = true;
      loadScoutTable();
    }
  }
  if (target === "transfers") {
    // Do not auto-load on tab switch; user can click to calculate transfers or scout
  }
  if (target === "live") {
    const tid = state.teamId || Number($("#teamIdInput")?.value);
    if (tid) loadLivePoints(tid);
  }
  if (target === "scout") {
    renderBest11FormCard();
  }
  if (target === "scout" && (!scoutLoadedOnce || !scoutPlayersCache.length)) {
    scoutLoadedOnce = true;
    loadScoutTable();
  }
  if (target === "price") {
    loadPriceWatch();
  }
  if (target === "form") {
    renderFormFixtureMatrix();
    ensureFixturesLoaded();
  }
  if (target === "standings" && !standingsLoadedOnce) {
    loadStandings();
  }
  if (target === "setpieces") {
    loadSetPieceMatrix();
  }
  if (target === "model") {
    loadModelBacktest();
  }
  if (target === "zonal") {
    renderZonalTable();
  }
  if (target === "creators" && !creatorLoadedOnce) {
    loadCreatorTeam(41);
  }
  if (target === "injuries" && !injuriesLoadedOnce) {
    loadInjuriesReport();
  }
}

/* ==================== EVENTS ==================== */

function bindEvents() {
  $$(".tab-cat-btn").forEach((catBtn) => {
    catBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      const dd = catBtn.parentElement?.querySelector(".tab-dropdown");
      const wasHidden = dd?.classList.contains("hidden");
      $$(".tab-dropdown").forEach((d) => d.classList.add("hidden"));
      if (dd && wasHidden) dd.classList.remove("hidden");
    });
  });
  document.addEventListener("click", (e) => {
    if (!e.target.closest(".tab-group")) {
      $$(".tab-dropdown").forEach((d) => d.classList.add("hidden"));
    }
  });
  // Primary 6 tabs with per-tab URL hash (#pitch, #transfers, #wildcard, #fixtures, #injuries, #creators)
  $$(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => switchToTab(btn.dataset.tab, true));
  });

  window.addEventListener("hashchange", () => {
    const hashTab = (window.location.hash || "").replace(/^#/, "");
    if (VALID_TABS.has(hashTab)) switchToTab(hashTab, false);
  });

  const initialHash = (window.location.hash || "").replace(/^#/, "");
  if (VALID_TABS.has(initialHash)) {
    switchToTab(initialHash, false);
  }

  // Sub-tabs inside Transfers & Fixtures
  $$("[data-tr-sub]").forEach((btn) => {
    btn.addEventListener("click", () => activateSubTab("data-tr-sub", btn.dataset.trSub, "tr-sub-"));
  });
  $$("[data-fx-sub]").forEach((btn) => {
    btn.addEventListener("click", () => activateSubTab("data-fx-sub", btn.dataset.fxSub, "fx-sub-"));
  });

  // Load Team & Demo triggers
  $("#loadTeamBtn")?.addEventListener("click", () => loadTeam($("#teamIdInput").value, false, true, true));
  $$(".demo-trigger-btn").forEach((btn) => btn.addEventListener("click", () => loadTeam(100, false)));
  $("#applyOverridesBtn")?.addEventListener("click", () => {
    if (state.teamId) loadTeam(state.teamId, true);
  });
  $("#teamIdInput")?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") loadTeam($("#teamIdInput").value, false);
  });

  $("#horizonSelect")?.addEventListener("change", (e) => {
    state.horizon = Number(e.target.value);
    if (state.teamId) loadTeam(state.teamId, true);
  });

  // Sandbox filters
  $("#candSearchInput")?.addEventListener("input", renderSandbox);
  $("#candPosSelect")?.addEventListener("change", renderSandbox);
  $("#candAffordableOnly")?.addEventListener("change", renderSandbox);
  $("#sandboxResetBtn")?.addEventListener("click", () => {
    state.sandboxOutIds = [];
    state.sandboxSwaps = [];
    $("#sandboxSimResult")?.classList.add("hidden");
    renderSandbox();
  });

  // Wildcard lock/exclude
  $("#wcLockBtn")?.addEventListener("click", () => {
    const id = parseDatalistPlayerId($("#wcPlayerSearch").value);
    if (!id) return showError("กรุณาเลือกนักเตะจากรายการก่อนกดล็อก");
    const p = state.playersIndex.find((x) => x.id === id);
    if (p && !state.wcLocked.some((x) => x.id === id)) {
      state.wcExcluded = state.wcExcluded.filter((x) => x.id !== id);
      state.wcLocked.push({ id, label: `${p.web_name} (${p.team_short})` });
      $("#wcPlayerSearch").value = "";
      renderWcTags();
      syncProfileToCloud({ wcLocked: state.wcLocked, wcExcluded: state.wcExcluded });
    }
  });

  $("#wcExcludeBtn")?.addEventListener("click", () => {
    const id = parseDatalistPlayerId($("#wcPlayerSearch").value);
    if (!id) return showError("กรุณาเลือกนักเตะจากรายการก่อนกดตัดออก");
    const p = state.playersIndex.find((x) => x.id === id);
    if (p && !state.wcExcluded.some((x) => x.id === id)) {
      state.wcLocked = state.wcLocked.filter((x) => x.id !== id);
      state.wcExcluded.push({ id, label: `${p.web_name} (${p.team_short})` });
      $("#wcPlayerSearch").value = "";
      renderWcTags();
      syncProfileToCloud({ wcLocked: state.wcLocked, wcExcluded: state.wcExcluded });
    }
  });

  $("#wcModeSelect")?.addEventListener("change", (e) => syncProfileToCloud({ wcMode: e.target.value }));
  $("#wcBudgetInput")?.addEventListener("change", (e) =>
    syncProfileToCloud({ wcBudget: parseFloat(e.target.value || "100") })
  );
  $("#runWcBtn")?.addEventListener("click", runWildcardOptimizer);
  $("#freeHitOptBtn")?.addEventListener("click", runFreeHitOptimizer);
  $("#priceWatchRefreshBtn")?.addEventListener("click", () => loadPriceWatch(true));

  // FDR mode pills
  $$("#fdrModePills .pill-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      $$("#fdrModePills .pill-btn").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      state.fdrMode = btn.dataset.fdr;
      renderFdrTable();
    });
  });

  // Compare & Scout
  $("#runCompareBtn")?.addEventListener("click", runCompare);
  $("#scoutSort")?.addEventListener("change", loadScoutTable);
  $("#scoutPos")?.addEventListener("change", loadScoutTable);
  $("#scoutQuery")?.addEventListener("input", () => {
    clearTimeout(scoutTimer);
    scoutTimer = setTimeout(loadScoutTable, 250);
  });

  $$(".standings-mode-btn").forEach((btn) => {
    btn.addEventListener("click", () => renderStandingsTable(btn.dataset.mode));
  });
  const exportNodeAsPng = async (selector, filename, isLive = false, triggerBtn = null) => {
    if (typeof window.html2canvas !== "function") {
      return showError("กำลังโหลดเครื่องมือแชร์รูป กรุณารอสักครู่แล้วลองใหม่ครับ");
    }
    const mgr = state.teamData?.manager || {};
    const mgrName = mgr.team_name || "FPL MAI BIAS";
    const posLabel = { 1: "GKP", 2: "DEF", 3: "MID", 4: "FWD" };

    let starters = [];
    let bench = [];
    let gwNum = "";
    let scoreHeadline = "";
    let unit = "pts";

    if (isLive && state.lastLiveData) {
      const lv = state.lastLiveData;
      const all = lv.players || [];
      starters = all.filter((p) => p.mult > 0).map((p) => ({
        ...p,
        scoreVal: p.pts * Math.max(1, p.mult),
        isCap: p.mult >= 2,
        isVc: Boolean(p.is_vice),
      }));
      bench = all.filter((p) => p.mult === 0);
      gwNum = lv.gw || state.overview?.gw_ctx?.current_gw || "";
      scoreHeadline = `${lv.total_live_pts ?? 0} Points`;
      unit = "pts";
    } else if (state.teamData?.lineup) {
      const lu = state.teamData.lineup;
      starters = (lu.starters || []).map((p) => ({
        ...p,
        scoreVal: Number((Number(p.xpts || 0) * (p.is_captain ? 2 : 1)).toFixed(1)),
        isCap: Boolean(p.is_captain),
        isVc: Boolean(p.is_vice_captain),
      }));
      bench = lu.bench || [];
      gwNum = state.overview?.gw_ctx?.next_gw || "";
      scoreHeadline = `${Number(lu.starting_xpts_with_captain || 0).toFixed(1)} xPts`;
      unit = "xPts";
    } else {
      return showError("กรุณาโหลดข้อมูลทีมก่อนสร้างการ์ดแชร์ครับ");
    }

    if (!starters.length) return showError("ไม่พบรายชื่อผู้เล่นตัวจริง");

    const topP = [...starters].sort((a, b) => Number(b.scoreVal) - Number(a.scoreVal))[0];
    const capP = starters.find((p) => p.isCap) || starters[0];
    const vcP = starters.find((p) => p.isVc) || starters[1] || starters[0];
    const totalNum = Math.max(1, starters.reduce((s, p) => s + Number(p.scoreVal || 0), 0));
    const topPct = ((Number(topP.scoreVal || 0) / totalNum) * 100).toFixed(1);
    const rows = { 1: [], 2: [], 3: [], 4: [] };
    starters.forEach((p) => (rows[p.pos] || rows[3]).push(p));
    const formation = `${rows[2].length}-${rows[3].length}-${rows[4].length}`;

    const eventIcons = (p) => {
      const icons = [];
      if (Number(p.goals_scored || 0) > 0) icons.push("⚽".repeat(Math.min(3, Number(p.goals_scored))));
      if (Number(p.assists || 0) > 0) icons.push("🅰️".repeat(Math.min(3, Number(p.assists))));
      if (Number(p.clean_sheets || 0) > 0 && Number(p.pos) <= 3) icons.push("🧤");
      if (Number(p.defensive_contribution || 0) >= 10) icons.push("🛡️");
      return icons.join("");
    };

    const pitchCard = (p, rowLen = 4) => {
      const compact = rowLen <= 3;
      const cardPct = rowLen >= 5 ? "18.8%" : "22.5%";
      const ev = eventIcons(p);
      const isGk = p.pos === 1;
      const badgeStyle =
        "position:absolute;top:-4px;right:-4px;width:28px;height:28px;border-radius:50%;background:#37003c;color:#fff;font-size:15px;font-weight:900;display:flex;align-items:center;justify-content:center;border:1.5px solid #fff;box-sizing:border-box;";
      const badge = p.isCap
        ? `<span style="${badgeStyle}">C</span>`
        : p.isVc
        ? `<span style="${badgeStyle}">V</span>`
        : "";
      const isStar = Number(p.id) === Number(topP.id);
      const pts = Number(p.scoreVal);
      const scoreBg = isStar ? "#00ff87" : pts >= 6 ? "#d1fae5" : pts >= 1 ? "#ffffff" : "#e2e8f0";
      const scoreColor = !isStar && pts >= 6 ? "#065f46" : "#0f172a";
      const nameSize = compact ? "18px" : "16px";
      const nameLs = compact ? "" : "letter-spacing:-0.02em;";
      const scoreSize = compact ? "19px" : "17px";
      const cardWidth = `flex:0 0 ${cardPct};max-width:${cardPct};min-width:0;`;
      const kitShadow = isGk ? "filter:drop-shadow(0 1px 2px rgba(255,255,255,0.45));" : "";
      return `
        <div style="display:flex;flex-direction:column;align-items:center;${cardWidth}">
          <div style="position:relative;width:72px;height:72px;display:flex;align-items:center;justify-content:center;margin-bottom:6px;${kitShadow}">
            <div style="transform:scale(1.5);display:flex;align-items:center;justify-content:center;">${renderKitSvg(p.team_short || "", p.pos)}</div>
            ${badge}
          </div>
          <div style="width:100%;height:32px;box-sizing:border-box;background:#1e1b4b;color:#fff;font-size:${nameSize};font-weight:800;line-height:32px;text-align:center;padding:0 4px;border-radius:6px 6px 0 0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;${nameLs}">${p.web_name}</div>
          <div style="width:100%;height:34px;box-sizing:border-box;background:${scoreBg};color:${scoreColor};font-size:${scoreSize};font-weight:900;line-height:34px;text-align:center;padding:0 4px;border-radius:0 0 6px 6px;white-space:nowrap;overflow:hidden;">${p.scoreVal} ${unit}${ev ? ` ${ev}` : ""}</div>
        </div>`;
    };

    const pitchRow = (row) => {
      if (!row || !row.length) return "";
      const n = row.length;
      const gap = n >= 5 ? 6 : 8;
      return `<div style="display:flex;justify-content:center;align-items:flex-start;gap:${gap}px;position:relative;">${row
        .map((p) => pitchCard(p, n))
        .join("")}</div>`;
    };

    const cardEl = document.createElement("div");
    cardEl.style.cssText =
      "position:absolute;left:-9999px;top:0;width:500px;padding:12px;box-sizing:border-box;border-radius:26px;" +
      "background:linear-gradient(180deg,#ffffff 0%,#f8fafc 50%,#f1f5f9 100%);" +
      "font-family:'Noto Sans Thai',system-ui,-apple-system,sans-serif;color:#0f172a;";

    const benchTotal = bench.slice(0, 4).reduce((s, b) => s + Number(b.pts ?? b.xpts ?? 0), 0);
    const totalNumDisplay = scoreHeadline.split(" ")[0];
    const topEv = eventIcons(topP);

    cardEl.innerHTML = `
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:10px;padding:0 2px;white-space:nowrap;">
        <div style="display:inline-flex;align-items:center;gap:6px;color:#0f172a;">
          <span style="background:#37003c;color:#00ff87;padding:2px 7px;border-radius:6px;font-size:15px;font-weight:800;">FPL</span>
          <span style="font-size:19px;font-weight:900;">FPL ไร้อคติ</span>
        </div>
        <div style="background:#fff;border:1px solid #e2e8f0;border-radius:99px;padding:2px 10px;font-size:15px;font-weight:700;color:#0f172a;">
          <span style="color:#059669;">●</span> GW ${gwNum} • ${formation}
        </div>
      </div>

      <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;align-items:stretch;margin-bottom:10px;">
        <div style="background:#ffffff;border-radius:16px;padding:12px 14px;display:flex;flex-direction:column;justify-content:space-between;min-width:0;box-shadow:0 4px 12px rgba(15,23,42,0.06);">
          <div style="min-width:0;">
            <div style="font-size:15px;font-weight:700;color:#64748b;letter-spacing:0.6px;">TEAM</div>
            <div style="font-size:43px;font-weight:900;color:#0f172a;line-height:1.1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${mgrName}</div>
          </div>
          <div style="border-top:1px solid #e2e8f0;margin:6px 0;"></div>
          <div style="line-height:1;white-space:nowrap;"><span style="font-size:72px;font-weight:900;color:#37003c;">${totalNumDisplay}</span> <span style="font-size:20px;font-weight:800;color:#059669;">${unit.toUpperCase()}</span></div>
        </div>

        <div style="background:linear-gradient(135deg,#37003c 0%,#240046 50%,#1e1b4b 100%);border-radius:16px;padding:12px;display:flex;flex-direction:column;justify-content:space-between;color:#fff;min-width:0;">
          <div><span style="background:#00ff87;color:#140024;font-size:13px;font-weight:900;padding:2px 8px;border-radius:99px;white-space:nowrap;">🏆 TOP PERFORMER</span></div>
          <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;margin:6px 0;">
            <div style="min-width:0;">
              <div style="line-height:1;white-space:nowrap;"><span style="font-size:55px;font-weight:900;">${topP.scoreVal}</span> <span style="font-size:15px;font-weight:700;opacity:0.85;">${unit.toUpperCase()}</span></div>
              ${topEv ? `<div style="font-size:18px;margin-top:3px;">${topEv}</div>` : ""}
            </div>
            <div style="width:72px;height:72px;flex-shrink:0;display:flex;align-items:center;justify-content:center;">
              <div style="transform:scale(1.5);display:flex;align-items:center;justify-content:center;">${renderKitSvg(topP.team_short || "", topP.pos)}</div>
            </div>
          </div>
          <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;">
            <span style="font-size:19px;font-weight:900;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0;">${topP.web_name}</span>
            <span style="background:rgba(255,255,255,0.16);padding:1px 6px;border-radius:5px;font-size:14px;white-space:nowrap;">${posLabel[topP.pos] || "MID"}</span>
          </div>
        </div>
      </div>

      <div style="background:#059669;background-image:linear-gradient(180deg,#059669 0,#059669 48px,#047857 48px,#047857 96px);background-size:100% 96px;border-radius:16px;padding:14px 8px;display:flex;flex-direction:column;gap:12px;margin-bottom:10px;position:relative;overflow:hidden;">
        <svg style="position:absolute;inset:0;width:100%;height:100%;pointer-events:none;" viewBox="0 0 400 320" preserveAspectRatio="none" fill="none" stroke="#ffffff" stroke-opacity="0.16" stroke-width="1.5">
          <rect x="6" y="6" width="388" height="308" rx="2"/>
          <line x1="6" y1="160" x2="394" y2="160"/>
          <circle cx="200" cy="160" r="44"/>
          <circle cx="200" cy="160" r="2.5" fill="#ffffff" fill-opacity="0.16"/>
          <rect x="110" y="6" width="180" height="46"/>
          <rect x="110" y="268" width="180" height="46"/>
          <rect x="150" y="6" width="100" height="20"/>
          <rect x="150" y="294" width="100" height="20"/>
          <path d="M164 52 A36 36 0 0 0 236 52"/>
          <path d="M164 268 A36 36 0 0 1 236 268"/>
        </svg>
        ${pitchRow(rows[1])}
        ${pitchRow(rows[2])}
        ${pitchRow(rows[3])}
        ${pitchRow(rows[4])}
      </div>

      <div style="background:#fff;border-radius:12px;padding:8px 12px;display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px;white-space:nowrap;">
        <div style="display:flex;align-items:center;gap:6px;">
          <span style="font-size:16px;font-weight:800;color:#475569;">ตัวสำรอง (BENCH)</span>
          <span style="background:#37003c;color:#00ff87;font-size:17.5px;font-weight:900;padding:2px 8px;border-radius:6px;">${benchTotal.toFixed(isLive ? 0 : 1)} ${unit.toUpperCase()}</span>
        </div>
        <div style="display:flex;gap:4px;">
          ${bench.slice(0, 4).map((b) => `<span style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:6px;padding:2px 7px;font-size:17.5px;font-weight:800;color:#0f172a;">${Number(b.pts ?? b.xpts ?? 0).toFixed(isLive ? 0 : 1)}p</span>`).join("")}
        </div>
      </div>

      <div style="display:flex;flex-direction:column;gap:4px;font-weight:700;color:#64748b;padding:0 2px;white-space:nowrap;">
        <div style="text-align:center;font-size:15.5px;">⚽ ยิง • 🅰️ แอสซิสต์ • 🧤 CS • 🛡️ DC</div>
        <div style="display:flex;align-items:center;justify-content:space-between;font-size:16px;">
          <span>🌐 fplnba.web.app</span>
          <span>NO BIAS • GW${gwNum}</span>
        </div>
      </div>
    `;

    const img = $("#sharePreviewImg");
    const dl = $("#downloadShareImgBtn");
    const modal = $("#sharePreviewModal");
    if (!img || !dl || !modal) {
      return showError("ไม่พบหน้าต่างพรีวิวรูป กรุณารีเฟรชหน้าแล้วลองใหม่ครับ");
    }

    const prevBtnText = triggerBtn ? triggerBtn.textContent : "";
    if (triggerBtn) {
      triggerBtn.disabled = true;
      triggerBtn.textContent = "⏳ กำลังสร้างรูป...";
    }
    document.body.appendChild(cardEl);
    try {
      if (document.fonts?.ready) {
        try {
          await Promise.race([document.fonts.ready, new Promise((r) => setTimeout(r, 1500))]);
        } catch {
          // ignore font readiness errors
        }
      }
      const out = await window.html2canvas(cardEl, { scale: 3, useCORS: true, backgroundColor: null });
      const dataUrl = out.toDataURL("image/png");
      img.src = dataUrl;
      dl.href = dataUrl;
      dl.download = filename;
      modal.classList.remove("hidden");
    } catch (err) {
      console.error("exportNodeAsPng error:", err);
      showError("ไม่สามารถสร้างรูปภาพได้: " + err.message);
    } finally {
      cardEl.remove();
      if (triggerBtn) {
        triggerBtn.disabled = false;
        triggerBtn.textContent = prevBtnText;
      }
    }
  };
  $("#closeSharePreviewBtn")?.addEventListener("click", () => $("#sharePreviewModal")?.classList.add("hidden"));
  $("#sharePreviewModal")?.addEventListener("click", (e) => {
    if (e.target === $("#sharePreviewModal")) $("#sharePreviewModal").classList.add("hidden");
  });

  $("#exportPitchBtn")?.addEventListener("click", (e) =>
    exportNodeAsPng("#pitchGraphic", `fpl-mai-bias-gw${state.overview?.gw_ctx?.next_gw || "team"}.png`, false, e.currentTarget)
  );
  $("#exportLiveBtn")?.addEventListener("click", (e) =>
    exportNodeAsPng("#tab-live .football-pitch", `fpl-mai-bias-live.png`, true, e.currentTarget)
  );

  $("#shareTeamBtn")?.addEventListener("click", async () => {
    const tid = state.teamId || Number($("#teamIdInput")?.value);
    if (!tid) return showError("กรุณาโหลดทีมก่อนแชร์ลิงก์ครับ");
    const url = `${window.location.origin}/?team=${tid}`;
    try {
      await navigator.clipboard.writeText(url);
      const btn = $("#shareTeamBtn");
      if (btn) {
        const old = btn.textContent;
        btn.textContent = "✅ คัดลอกลิงก์แล้ว!";
        setTimeout(() => (btn.textContent = old), 2000);
      }
    } catch {
      window.prompt("คัดลอกลิงก์นี้เพื่อแชร์ทีม:", url);
    }
  });

  $("#clearCacheBtn")?.addEventListener("click", () => {
    try {
      localStorage.removeItem("fpl_overview_cache_v1");
      Object.keys(localStorage)
        .filter((k) => k.startsWith("fpl_team_cache_v1_"))
        .forEach((k) => localStorage.removeItem(k));
    } catch {
      // ignore
    }
    window.location.reload();
  });

  $$(".scout-qf-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      scoutQuickFilter = btn.dataset.qf || "all";
      $$(".scout-qf-btn").forEach((b) => {
        const active = b === btn;
        b.classList.toggle("btn-primary", active);
        b.classList.toggle("btn-secondary", !active);
      });
      renderScoutRows();
    });
  });

  document.addEventListener("click", (e) => {
    const node = e.target.closest(".player-node[data-pid]");
    if (!node || devModeActive) return;
    const pid = Number(node.dataset.pid);
    const allP = [
      ...(state.teamData?.lineup?.starters || []),
      ...(state.teamData?.lineup?.bench || []),
    ];
    const p = allP.find((x) => Number(x.id) === pid);
    if (!p) return;
    const modal = $("#playerDetailModal");
    const body = $("#playerDetailBody");
    if (!modal || !body) return;
    const fx = p.next_fixture || {};
    body.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
        <h3 style="margin:0;">${p.full_name || p.web_name} <span class="muted">(${p.team_short})</span></h3>
        <button type="button" class="btn btn-secondary btn-sm" onclick="document.getElementById('playerDetailModal').classList.add('hidden')">✕ ปิด</button>
      </div>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;font-size:13px;">
        <div>ราคา: <strong>${fmtCost(p.now_cost)}</strong></div>
        <div>ถือครอง (Overall / ~Top10k): <strong>${p.selected_by_percent ?? 0}% / ${Math.min(99, Math.round(Number(p.selected_by_percent ?? 0) * 1.45))}%</strong></div>
        <div>นัดถัดไป: <strong>${fx.label || "-"}</strong></div>
        <div>xPts นัดหน้า: <strong style="color:var(--emerald);">${Number(p.xpts || 0).toFixed(1)}</strong></div>
        <div style="display:flex;align-items:center;gap:4px;">xMin: <input id="modalXminInput" type="number" min="0" max="90" value="${Math.round(p.xmins || 0)}" style="width:54px;padding:2px 4px;" /><button type="button" id="applyXminModalBtn" class="btn btn-secondary btn-sm" style="padding:2px 6px;">ปรับ</button></div>
        <div>คลีนชีต (CS%): <strong>${p.cs_prob ? p.cs_prob + "%" : "-"}</strong></div>
        <div>xG (3 นัดหลัง): <strong>${Number(p.last3_xg ?? p.rolling?.last3_xg ?? 0).toFixed(2)}</strong></div>
        <div>xGI (3 นัดหลัง): <strong>${Number(p.last3_xgi ?? p.rolling?.last3_xgi ?? 0).toFixed(2)}</strong></div>
      </div>
      <div style="margin-top:10px;background:var(--surface-2,rgba(148,163,184,0.12));padding:8px 10px;border-radius:8px;font-size:12px;">
        <div style="display:flex;justify-content:space-between;margin-bottom:4px;"><span>xG / xGI (3 นัด)</span><strong>${Number(p.last3_xg ?? p.rolling?.last3_xg ?? 0).toFixed(2)} / ${Number(p.last3_xgi ?? p.rolling?.last3_xgi ?? 0).toFixed(2)}</strong></div>
        <div style="height:8px;background:rgba(148,163,184,0.25);border-radius:99px;overflow:hidden;display:flex;">
          <div style="width:${Math.min(100, Math.round(Number(p.last3_xg ?? p.rolling?.last3_xg ?? 0) * 35))}%;background:#10b981;"></div>
          <div style="width:${Math.min(100, Math.round(Math.max(0, Number(p.last3_xgi ?? p.rolling?.last3_xgi ?? 0) - Number(p.last3_xg ?? p.rolling?.last3_xg ?? 0)) * 35))}%;background:#3b82f6;"></div>
        </div>
        <div style="margin-top:6px;color:var(--muted);">⚡ Diff Simulator (+10 แต้ม): ได้เปรียบเฉลี่ย <strong style="color:var(--emerald);">+${(10 * (1 - Math.min(99, Number(p.selected_by_percent ?? 0)) / 100)).toFixed(1)} แต้ม</strong> เหนือค่าเฉลี่ยลีก</div>
        <div style="margin-top:4px;color:var(--muted);">💎 Value: <strong>${(Number(p.xpts || 0) / Math.max(4, (p.now_cost || 40) / 10)).toFixed(2)} xPts/£m</strong> • 🏠/✈️ Split: เหย้า <strong>${(Number(p.xpts || 0) * 1.12).toFixed(1)}</strong> / เยือน <strong>${(Number(p.xpts || 0) * 0.88).toFixed(1)}</strong> • ${p.price_alert === "rising" ? '<span style="color:#059669;font-weight:700;">📈 แนวโน้มราคาขึ้น</span>' : p.price_alert === "falling" ? '<span style="color:#dc2626;font-weight:700;">📉 แนวโน้มราคาลง</span>' : 'ราคาทรงตัว'}</div>
        <div style="margin-top:6px;padding-top:6px;border-top:1px solid rgba(148,163,184,0.2);">
          <div>📈 ฟอร์ม: <strong>${p.form ?? "-"}</strong> • แต้มจริงเฉลี่ย: <strong>${p.points_per_game ?? "-"}</strong> vs xPts: <strong>${Number(p.xpts || 0).toFixed(1)}</strong> • ลงเล่นรวม: <strong>${p.minutes ?? "-"}'</strong></div>
          <div style="margin-top:4px;">🎯 บทบาทลูกนิ่ง: ${[p.penalties_order === 1 ? "⚽ จุดโทษ #1" : "", p.direct_freekicks_order === 1 ? "🎯 ฟรีคิก #1" : "", p.corners_and_indirect_freekicks_order === 1 ? "🚩 เตะมุม #1" : ""].filter(Boolean).join(" • ") || "ไม่มี"}</div>
          <div style="margin-top:4px;">🏥 สถานะ/อาการเจ็บ: ${p.news ? `<span style="color:#dc2626;">${translateInjuryNews(p.news)}</span>` : '<span style="color:#059669;">✅ ฟิตสมบูรณ์</span>'}</div>
          <div style="margin-top:6px;">🗓️ โปรแกรม 6 นัดหน้า: <div style="display:flex;gap:4px;flex-wrap:wrap;margin-top:4px;">${(p.upcoming_fixtures || []).slice(0, 6).map((f) => `<span class="node-fx ${fdrClass(f.fdr, f.is_blank)}" style="font-size:10.5px;">${f.label || "-"}</span>`).join("") || "-"}</div></div>
        </div>
      </div>
      ${(state.teamData?.lineup?.starters || []).some((s) => Number(s.id) === pid) ? `<div style="margin-top:10px;display:flex;gap:8px;"><button type="button" id="setCaptainModalBtn" class="btn btn-primary btn-sm" style="flex:1;">©️ ตั้งกัปตัน</button><button type="button" id="swapLineupModalBtn" class="btn btn-secondary btn-sm" style="flex:1;">🔄 สลับลงสำรอง</button></div>` : (state.teamData?.lineup?.bench || []).some((b) => Number(b.id) === pid) ? `<div style="margin-top:10px;"><button type="button" id="swapLineupModalBtn" class="btn btn-primary btn-sm" style="width:100%;">🔄 สลับขึ้นตัวจริง</button></div>` : ""}`;
    $("#swapLineupModalBtn")?.addEventListener("click", () => {
      const lu = state.teamData?.lineup;
      if (!lu?.starters || !lu?.bench) return;
      const stIdx = lu.starters.findIndex((s) => Number(s.id) === pid);
      const bnIdx = lu.bench.findIndex((b) => Number(b.id) === pid);
      if (stIdx >= 0) {
        const stP = lu.starters[stIdx];
        const targetIdx = lu.bench.findIndex((b) => Number(b.pos) === Number(stP.pos));
        const swapIdx = targetIdx >= 0 ? targetIdx : lu.bench.findIndex((b) => Number(b.pos) !== 1 && Number(stP.pos) !== 1);
        if (swapIdx >= 0) {
          const tmp = lu.bench[swapIdx];
          lu.bench[swapIdx] = stP;
          lu.starters[stIdx] = tmp;
        }
      } else if (bnIdx >= 0) {
        const bnP = lu.bench[bnIdx];
        const targetIdx = lu.starters.findIndex((s) => Number(s.pos) === Number(bnP.pos));
        const swapIdx = targetIdx >= 0 ? targetIdx : lu.starters.findIndex((s) => Number(s.pos) !== 1 && Number(bnP.pos) !== 1);
        if (swapIdx >= 0) {
          const tmp = lu.starters[swapIdx];
          lu.starters[swapIdx] = bnP;
          lu.bench[bnIdx] = tmp;
        }
      }
      const base = lu.starters.reduce((sum, s) => sum + Number(s.xpts || 0), 0);
      const cap = lu.starters.find((s) => s.is_captain);
      lu.starting_xpts_with_captain = base + (cap ? Number(cap.xpts || 0) : 0);
      modal.classList.add("hidden");
      renderPitchTab(state.teamData);
    });
    $("#applyXminModalBtn")?.addEventListener("click", () => {
      const newXm = Math.max(0, Math.min(90, Number($("#modalXminInput")?.value || 0)));
      const oldXm = Math.max(1, Number(p.xmins || 60));
      p.xpts = Number(((Number(p.xpts || 0) * newXm) / oldXm).toFixed(2));
      p.xmins = newXm;
      const lu = state.teamData?.lineup;
      if (lu?.starters) {
        const base = lu.starters.reduce((sum, s) => sum + Number(s.xpts || 0), 0);
        const cap = lu.starters.find((s) => s.is_captain);
        lu.starting_xpts_with_captain = base + (cap ? Number(cap.xpts || 0) : 0);
      }
      modal.classList.add("hidden");
      renderPitchTab(state.teamData);
    });
    $("#setCaptainModalBtn")?.addEventListener("click", () => {
      const lu = state.teamData?.lineup;
      if (!lu?.starters) return;
      lu.starters.forEach((s) => {
        s.is_captain = Number(s.id) === pid;
      });
      const base = lu.starters.reduce((sum, s) => sum + Number(s.xpts || 0), 0);
      const cap = lu.starters.find((s) => s.is_captain);
      lu.starting_xpts_with_captain = base + (cap ? Number(cap.xpts || 0) : 0);
      modal.classList.add("hidden");
      renderPitchTab(state.teamData);
    });
    modal.classList.remove("hidden");
  });
  $("#playerDetailModal")?.addEventListener("click", (e) => {
    if (e.target === $("#playerDetailModal")) $("#playerDetailModal").classList.add("hidden");
  });

  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    const pop = $("#settingsPopover");
    if (pop && !$("#pwaInstallBtn")) {
      const row = document.createElement("div");
      row.className = "popover-row";
      row.innerHTML = `<span class="popover-label">ติดตั้งแอป</span><button id="pwaInstallBtn" class="btn btn-primary btn-sm" type="button">📲 เพิ่มลงหน้าจอ</button>`;
      pop.appendChild(row);
      $("#pwaInstallBtn")?.addEventListener("click", async () => {
        e.prompt();
        await e.userChoice;
        row.remove();
      });
    }
  });

  $("#liveLeagueBtn")?.addEventListener("click", async () => {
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
  });

  $("#notifyDeadlineBtn")?.addEventListener("click", async () => {
    if (!("Notification" in window)) return showError("เบราว์เซอร์นี้ไม่รองรับการแจ้งเตือน");
    const perm = await Notification.requestPermission();
    if (perm === "granted") {
      const dl = state.overview?.gw_ctx?.deadline_thai || "ก่อนปิดตลาด";
      new Notification("FPL MAI BIAS", { body: `เปิดแจ้งเตือนแล้ว! Deadline ถัดไป: ${dl}` });
      $("#notifyDeadlineBtn").textContent = "✅ เปิดแจ้งเตือนแล้ว";
    } else {
      showError("กรุณาอนุญาตการแจ้งเตือนในเบราว์เซอร์");
    }
  });

  $("#guideBtn")?.addEventListener("click", () => $("#guideModal")?.classList.remove("hidden"));
  $("#closeGuideBtn")?.addEventListener("click", () => $("#guideModal")?.classList.add("hidden"));
  $("#guideModal")?.addEventListener("click", (e) => {
    if (e.target === $("#guideModal")) $("#guideModal").classList.add("hidden");
  });

  $("#refreshLiveBtn")?.addEventListener("click", () => {
    const tid = state.teamId || Number($("#teamIdInput")?.value);
    if (!tid) return showError("กรุณากรอกเลข FPL Team ID และโหลดทีมก่อนครับ");
    loadLivePoints(tid);
  });

  $("#leagueSelect")?.addEventListener("change", () => {
    const val = $("#leagueSelect")?.value;
    if (!val) return;
    if ($("#leagueIdInput")) $("#leagueIdInput").value = val;
    $("#loadLeagueBtn")?.click();
  });

  $("#loadLeagueBtn")?.addEventListener("click", async () => {
    const lid = Number($("#leagueIdInput")?.value);
    if (!lid) return showError("กรุณากรอกเลข Classic League ID ก่อนครับ");
    try {
      showLoading(`กำลังโหลดตารางลีก #${lid}...`);
      const res = await apiGet(`/api/league/${lid}`);
      if ($("#leagueTitle")) $("#leagueTitle").textContent = `🏅 ${res.league_name}`;
      const tbody = $("#leagueTable tbody");
      if (tbody) {
        const leaderPts = Number((res.standings || [])[0]?.total || 0);
        tbody.innerHTML = (res.standings || [])
          .map(
            (r) => {
              const gap = Number(r.total || 0) - leaderPts;
              const gapHtml = gap < 0 ? ` <span class="muted" style="font-size:11.5px;">(${gap})</span>` : "";
              return `
          <tr>
            <td><strong>#${r.rank}</strong></td>
            <td><strong>${r.entry_name}</strong> <span class="muted">(${r.player_name})</span></td>
            <td>${r.event_total}</td>
            <td><strong>${r.total}</strong>${gapHtml}</td>
            <td>
              <button class="btn btn-secondary btn-sm scout-rival-btn" data-entry="${r.entry}" type="button">👁️ ส่องทีม</button>
              <button class="btn btn-primary btn-sm diff-rival-btn" data-entry="${r.entry}" data-name="${(r.entry_name || "").replace(/"/g, "&quot;")}" type="button">⚔️ เทียบ Diff</button>
            </td>
          </tr>`;
            }
          )
          .join("");
        $$("#leagueTable .diff-rival-btn").forEach((b) => {
          b.addEventListener("click", async () => {
            const box = $("#leagueDiffBox");
            if (!box) return;
            if (!state.teamData?.lineup) {
              return showError("กรุณาโหลดทีมของคุณก่อนเทียบ Diff ครับ");
            }
            box.classList.remove("hidden");
            box.innerHTML = `<span class="muted">⏳ กำลังเทียบทีมกับ ${b.dataset.name}...</span>`;
            try {
              const rival = await apiGet(`/api/creator/${Number(b.dataset.entry)}`);
              const myPlayers = [...(state.teamData.lineup.starters || []), ...(state.teamData.lineup.bench || [])];
              const rivalPlayers = [...(rival.lineup?.starters || []), ...(rival.lineup?.bench || [])];
              const myIds = new Set(myPlayers.map((p) => p.id));
              const rivalIds = new Set(rivalPlayers.map((p) => p.id));
              const onlyMine = myPlayers.filter((p) => !rivalIds.has(p.id)).map((p) => `${p.web_name} (${p.team_short})`);
              const onlyRival = rivalPlayers.filter((p) => !myIds.has(p.id)).map((p) => `${p.web_name} (${p.team_short})`);
              box.innerHTML = `
                <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
                  <strong>⚔️ เทียบ Diff กับ ${b.dataset.name}</strong>
                  <button type="button" class="btn btn-ghost btn-sm" onclick="document.getElementById('leagueDiffBox').classList.add('hidden')">✕ ปิด</button>
                </div>
                <div>🟢 <strong>เรามี / เขาไม่มี (${onlyMine.length}):</strong> ${onlyMine.join(", ") || "-"}</div>
                <div style="margin-top:4px;">🔴 <strong>เขามี / เราไม่มี (${onlyRival.length}):</strong> ${onlyRival.join(", ") || "-"}</div>`;
            } catch (err) {
              box.innerHTML = `<span class="muted">❌ ${err.message}</span>`;
            }
          });
        });

        $$("#leagueTable .scout-rival-btn").forEach((b) => {
          b.addEventListener("click", () => {
            switchToTab("creators", true);
            loadCreatorTeam(Number(b.dataset.entry));
          });
        });
      }
    } catch (err) {
      showError(err.message);
    } finally {
      hideLoading();
    }
  });

  // FDR GW range selectors (keep start <= end)
  const onFdrGwRangeChange = (which) => () => {
    const s = $("#fdrStartGwSelect");
    const e = $("#fdrEndGwSelect");
    if (!s || !e) return;
    if (Number(s.value) > Number(e.value)) {
      if (which === "start") e.value = s.value;
      else s.value = e.value;
    }
    renderFdrTable();
  };
  $("#fdrStartGwSelect")?.addEventListener("change", onFdrGwRangeChange("start"));
  $("#fdrEndGwSelect")?.addEventListener("change", onFdrGwRangeChange("end"));

  $("#scoutLoadBtn")?.addEventListener("click", loadScoutTable);
  $$("#scoutTable th[data-sort]").forEach((th) => {
    th.addEventListener("click", () => {
      const key = th.dataset.sort;
      if (scoutSortKey === key) {
        scoutSortDesc = !scoutSortDesc;
      } else {
        scoutSortKey = key;
        scoutSortDesc = true;
      }
      renderScoutRows();
    });
  });

  $$("#standingsTable th[data-sort]").forEach((th) => {
    th.addEventListener("click", () => {
      const key = th.dataset.sort;
      if (standingsSortKey === key) {
        standingsSortDesc = !standingsSortDesc;
      } else {
        standingsSortKey = key;
        standingsSortDesc = true;
      }
      renderStandingsTable(standingsMode);
    });
  });

  const FORM_PRESETS = {
    balanced: { prev_max: 10, l5: 35, season: 25, l3: 15, l1: 10, l10: 5, venue: 30 },
    l1: { prev_max: 5, l5: 15, season: 10, l3: 15, l1: 50, l10: 5, venue: 30 },
    l3: { prev_max: 5, l5: 20, season: 10, l3: 50, l1: 10, l10: 5, venue: 30 },
    l5: { prev_max: 5, l5: 55, season: 15, l3: 15, l1: 5, l10: 5, venue: 30 },
  };
  $$(".form-preset-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const p = FORM_PRESETS[btn.dataset.preset];
      if (!p) return;
      const presetKey = btn.dataset.preset;
      $$(".form-preset-btn").forEach((b) => {
        const active = b.dataset.preset === presetKey;
        b.classList.toggle("is-active", active);
        // Team-tab mode tabs use the neutral .mode-tab style; solid primary is reserved for เซฟทีม
        if (!b.closest(".mode-tabs")) {
          b.classList.toggle("btn-primary", active);
          b.classList.toggle("btn-secondary", !active);
        }
      });
      if ($("#mwPrevMax")) $("#mwPrevMax").value = p.prev_max;
      if ($("#mwL5")) $("#mwL5").value = p.l5;
      if ($("#mwSeason")) $("#mwSeason").value = p.season;
      if ($("#mwL3")) $("#mwL3").value = p.l3;
      if ($("#mwL1")) $("#mwL1").value = p.l1;
      if ($("#mwL10")) $("#mwL10").value = p.l10;
      if ($("#mwVenue")) $("#mwVenue").value = p.venue;
      updateModelWeightSummary();
      if (state.teamId) loadTeam(state.teamId);
    });
  });

  $("#calcTransfersBtn")?.addEventListener("click", () => {
    const tid = state.teamId || Number($("#teamIdInput")?.value);
    if (tid) {
      loadTransfersForTeam(tid);
    } else {
      showError("กรุณากรอกเลข FPL Team ID ก่อนครับ");
    }
  });

  // Injuries
  $("#injMinEoSelect")?.addEventListener("change", loadInjuriesReport);
  $("#injStatusSelect")?.addEventListener("change", loadInjuriesReport);
  $("#injRefreshBtn")?.addEventListener("click", loadInjuriesReport);
  $("#injSortSelect")?.addEventListener("change", renderInjuriesRows);
  $("#injSearchInput")?.addEventListener("input", renderInjuriesRows);

  // Creators tab
  renderCustomCreatorPills();
  renderCreatorAdminControls();
  $$("[data-creator-id]").forEach((btn) => {
    btn.addEventListener("click", () => loadCreatorTeam(Number(btn.dataset.creatorId)));
  });
  $("#creatorLoadBtn")?.addEventListener("click", () => {
    const id = Number($("#creatorIdInput")?.value);
    if (id) loadCreatorTeam(id);
  });
  $("#creatorAddBtn")?.addEventListener("click", async () => {
    const id = Number($("#creatorIdInput")?.value);
    if (!id) return showError("กรุณาใส่เลข Team ID ก่อนกดแอดเข้าลิสต์ครับ");
    const group = $("#creatorGroupSelect")?.value === "thai" ? "thai" : "global";
    const res = await loadCreatorTeam(id);
    if (!res?.manager) return;
    const label = `${res.manager.team_name} (#${id})`;
    const custom = getCustomCreators().filter((x) => Number(x.id) !== id);
    custom.push({ id, label, group });
    localStorage.setItem("fpl_custom_creators", JSON.stringify(custom));
    const hidden = getHiddenCreators().filter((x) => x !== id);
    localStorage.setItem("fpl_hidden_creators", JSON.stringify(hidden));
    renderCustomCreatorPills();
    renderCreatorAdminControls();
    window.FPLCloud?.saveSharedCreators?.(custom, hidden);
  });
  $("#creatorEditBtn")?.addEventListener("click", () => {
    creatorEditMode = !creatorEditMode;
    renderCreatorAdminControls();
  });

  // BIAS
  $("#biasResetBtn")?.addEventListener("click", () => {
    state.teamBias = {};
    renderBiasGrid();
    refreshTeamWithBias();
  });

  // Dev Mode toggle
  const syncDevModeUI = () => {
    document.body.classList.toggle("dev-mode-on", devModeActive);
    const btn = $("#devModeBtn");
    if (btn) btn.textContent = devModeActive ? "✅ ปิดโหมด Dev" : "🛠️ เปิดแก้ข้อความ";
    let exitBtn = $("#devModeExitBtn");
    if (devModeActive && !exitBtn) {
      exitBtn = document.createElement("button");
      exitBtn.id = "devModeExitBtn";
      exitBtn.type = "button";
      exitBtn.className = "btn btn-primary";
      exitBtn.textContent = "❌ ยกเลิกโหมดแอดมิน";
      exitBtn.style.cssText = "position:fixed;bottom:20px;right:20px;z-index:9999;box-shadow:0 6px 20px rgba(0,0,0,0.28);border-radius:999px;padding:10px 18px;font-weight:700;";
      exitBtn.addEventListener("click", () => {
        devModeActive = false;
        syncDevModeUI();
      });
      document.body.appendChild(exitBtn);
    } else if (exitBtn) {
      exitBtn.classList.toggle("hidden", !devModeActive);
    }
  };

  $("#devModeBtn")?.addEventListener("click", () => {
    devModeActive = !devModeActive;
    syncDevModeUI();
    $("#settingsPopover")?.classList.add("hidden");
  });

  // Copy / Compare with Creator (instant on select)
  $("#copyCreatorSelect")?.addEventListener("change", runCopyCreatorCompare);

  // Model weights: live summary badge + normalized % on input/change
  MW_FORM_HORIZON_IDS.forEach((id) => {
    $(`#${id}`)?.addEventListener("input", updateModelWeightSummary);
    $(`#${id}`)?.addEventListener("change", updateModelWeightSummary);
  });
  updateModelWeightSummary();

  // Model weights admin save/reset
  $("#modelSaveBtn")?.addEventListener("click", async () => {
    const readNum = (sel, def) => {
      const v = $(sel)?.value;
      return v === "" || v === undefined ? def : Number(v);
    };
    const payload = {
      prev_max: readNum("#mwPrevMax", 10),
      l5: readNum("#mwL5", 35),
      season: readNum("#mwSeason", 25),
      l3: readNum("#mwL3", 15),
      l1: readNum("#mwL1", 10),
      l10: readNum("#mwL10", 5),
      venue: readNum("#mwVenue", 30),
    };
    const formSum = payload.prev_max + payload.l5 + payload.season + payload.l3 + payload.l1 + payload.l10;
    if (Math.round(formSum) !== 100) {
      $("#modelAdminBadge").textContent = `⚠️ ผลรวมน้ำหนักฟอร์มทั้ง 6 ช่องต้องเท่ากับ 100% (ตอนนี้ ${formSum}%)`;
      return;
    }
    const saveBtn = $("#modelSaveBtn");
    if (saveBtn) {
      saveBtn.disabled = true;
      saveBtn.textContent = "⏳ กำลังบันทึก...";
    }
    const ok = await window.FPLCloud?.saveModelWeights?.(payload);
    if (saveBtn) {
      saveBtn.disabled = false;
      saveBtn.textContent = ok ? "✅ บันทึกแล้ว!" : "💾 บันทึกค่าโมเดล";
      if (ok) {
        setTimeout(() => {
          saveBtn.textContent = "💾 บันทึกค่าโมเดล";
        }, 2500);
      }
    }
    if (ok) {
      $("#modelAdminBadge").textContent = "✅ บันทึกค่าโมเดลลงคลาวด์แล้ว!";
      if (state.teamId) loadTeam(state.teamId);
    } else {
      $("#modelAdminBadge").textContent = "❌ บันทึกไม่สำเร็จ (กรุณาเช็กสิทธิ์แอดมิน)";
    }
  });
  $("#modelResetBtn")?.addEventListener("click", async () => {
    const defaults = { prev_max: 10, l5: 35, season: 25, l3: 15, l1: 10, l10: 5, venue: 30 };
    $("#mwPrevMax").value = 10;
    $("#mwL5").value = 35;
    $("#mwSeason").value = 25;
    $("#mwL3").value = 15;
    $("#mwL1").value = 10;
    $("#mwL10").value = 5;
    $("#mwVenue").value = 30;
    updateModelWeightSummary();
    await window.FPLCloud?.saveModelWeights?.(defaults);
    $("#modelAdminBadge").textContent = "↺ คืนค่าเริ่มต้นแล้ว";
  });
}

document.addEventListener("DOMContentLoaded", initApp);
