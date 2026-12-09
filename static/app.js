/* FPL MAI BIAS — Clean UX/UI Frontend Controller */

// Startup cleanup: drop every localStorage key except the theme/font preferences.
(function cleanupLocalStorageOnStartup() {
  try {
    const keep = new Set(["fpl_theme", "fpl_font", "fpl_font_scale"]);
    const keys = [];
    for (let i = 0; i < localStorage.length; i++) keys.push(localStorage.key(i));
    keys.forEach((k) => {
      if (k !== null && !keep.has(k)) localStorage.removeItem(k);
    });
  } catch {
    // storage unavailable
  }
})();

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
  wcPreset: null, // Phase 2 item 10: "differential" | "template" | "easy5" (applied only to the optimizer request)
  trLocked: [], // Phase 2 item 8: player ids never proposed to be sold
  trBanned: [], // Phase 2 item 8: player ids never proposed to be bought
  replOutId: null, // Phase 2 item 9: squad player whose replacements are listed
  replAffordable: true, // Phase 2 item 9: "Affordable only" for replacement candidates
  teamBias: {},
  savedTeams: [], // Multi-Team Switcher list, in memory only: [{ id, name }]
  xptsSnapshots: {}, // in memory only: { [gw]: { [playerId]: xpts } }
  watchlist: new Set(), // in memory only
  customCreators: [], // in memory only
  hiddenCreators: [], // in memory only
  mwPresets: {}, // model-weight presets, in memory only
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
  let friendlyMsg = msg;
  if (/failed to fetch|networkerror|load failed/i.test(String(msg))) {
    friendlyMsg =
      typeof navigator !== "undefined" && navigator.onLine === false
        ? "ไม่มีการเชื่อมต่ออินเทอร์เน็ต กรุณาตรวจสอบการเชื่อมต่อแล้วลองใหม่"
        : "เชื่อมต่อเซิร์ฟเวอร์ไม่ได้ (เซิร์ฟเวอร์อาจกำลังปลุกตัว ราว 30 วินาที กรุณาลองใหม่อีกครั้ง)";
  }
  toast.textContent = `⚠️ ${friendlyMsg}`;
  toast.classList.remove("hidden");
}

window.showFplToast = showError;

// Browser network state: notify once on each transition (cloud status text is handled in firebase-sync.js)
window.addEventListener("offline", () => {
  showError("ออฟไลน์ — ไม่มีการเชื่อมต่ออินเทอร์เน็ต ข้อมูลคลาวด์จะซิงก์เมื่อกลับมาออนไลน์");
});
window.addEventListener("online", () => {
  const toast = $("#alertToast");
  if (toast && !toast.classList.contains("hidden") && toast.textContent.includes("ออฟไลน์")) {
    showError(null);
  }
  showQuickToast("🌐 กลับมาออนไลน์แล้ว");
});

/* ==================== CLOUD PROFILE SYNC ==================== */

let isApplyingCloudData = false;

function syncProfileToCloud(partial) {
  if (isApplyingCloudData) return;
  window.FPLCloud?.saveUserProfile(partial);
}

window.onFplCloudAuthChange = function (user, saved) {
  refreshAdminStatus(user);
  state.cloudProfile = user && saved ? saved : null;
  renderScoutPresetSelect();
  if (!user || !saved) return;
  isApplyingCloudData = true;
  const prevHorizon = state.horizon;
  try {
    if (saved.theme === "light" || saved.theme === "dark") {
      applyTheme(saved.theme, false);
    }
    if (saved.horizon && saved.horizon >= 1 && saved.horizon <= 38) {
      state.horizon = Math.round(Number(saved.horizon));
      const hz = $("#horizonInput");
      if (hz) hz.value = String(state.horizon);
    }
    if (saved.wcMode === "wildcard" || saved.wcMode === "freehit") {
      $("#wcModeSelect").value = saved.wcMode;
      syncWcModeUi();
    }
    if (saved.wcBudget) {
      $("#wcBudgetInput").value = Number(saved.wcBudget).toFixed(1);
    }
    if (Array.isArray(saved.wcLocked)) state.wcLocked = saved.wcLocked;
    if (Array.isArray(saved.wcExcluded)) state.wcExcluded = saved.wcExcluded;
    renderWcTags();

    const savedId = Number(saved.teamId || 0);
    const urlId = urlTeamId();
    if (savedId && !(urlId && urlId !== savedId)) {
      // (a shared ?team= link for another team keeps that team on screen)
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
      // The same team may already be loading from the ?team= link; only reload when the saved
      // settings change what the server would return.
      const sameTeam = state.teamId === savedId;
      const needSaved = !!getSavedSquad(savedId) && state.savedSquadTid !== savedId;
      if (!sameTeam || hasOverride || state.horizon !== prevHorizon || needSaved) loadTeam(saved.teamId, hasOverride, false);
    }
  if (saved.lastLeagueId && $("#leagueIdInput") && !$("#leagueIdInput").value) {
    $("#leagueIdInput").value = saved.lastLeagueId;
    $("#loadLeagueBtn")?.click();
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
  if (!res.ok) {
    // Server-side failures are worth knowing about; 4xx (bad team id etc.) are user input.
    if (res.status >= 500) window.reportClientError?.("api", `${res.status} ${data.error || ""}`.trim(), url.split("?")[0], 0, "");
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  return data;
}

// GET with a short-lived cache: repeat calls inside ttlMs reuse the last answer, and calls made while
// the same request is still in flight share it instead of hitting Render twice.
const apiCache = new Map(); // url -> { at, data } | { promise }
function cachedApiGet(url, ttlMs) {
  const hit = apiCache.get(url);
  if (hit?.promise) return hit.promise;
  if (hit && Date.now() - hit.at < ttlMs) return Promise.resolve(hit.data);
  const promise = apiGet(url)
    .then((data) => {
      apiCache.set(url, { at: Date.now(), data });
      return data;
    })
    .catch((err) => {
      apiCache.delete(url);
      throw err;
    });
  apiCache.set(url, { promise });
  return promise;
}
function clearApiCache(prefix = "") {
  [...apiCache.keys()].forEach((k) => {
    if (k.startsWith(prefix)) apiCache.delete(k);
  });
}
// ?team=<id> in the address (shared links) — it wins over the team saved in the cloud profile
function urlTeamId() {
  const v = new URLSearchParams(window.location.search).get("team");
  return v && /^\d+$/.test(v) ? Number(v) : null;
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
    initSwUpdateBanner();
    navigator.serviceWorker
      .register("/sw.js", { updateViaCache: "none" })
      .then((reg) => {
        // Page reloaded while a new worker was already waiting
        if (reg.waiting && navigator.serviceWorker.controller) showSwUpdateBanner(reg.waiting);
        reg.addEventListener("updatefound", () => {
          const incoming = reg.installing;
          if (!incoming) return;
          incoming.addEventListener("statechange", () => {
            if (incoming.state === "installed" && navigator.serviceWorker.controller) {
              showSwUpdateBanner(incoming);
            }
          });
        });
        reg.update().catch(() => {});
        setInterval(() => reg.update().catch(() => {}), 5 * 60 * 1000);
        document.addEventListener("visibilitychange", () => {
          if (document.visibilityState === "visible") reg.update().catch(() => {});
        });
      })
      .catch(() => {});
  }
}

/* ==================== ITEM 30: SERVICE WORKER UPDATE BANNER ==================== */

let swWaitingWorker = null;

function showSwUpdateBanner(worker) {
  const banner = $("#swUpdateBanner");
  if (!banner) return;
  swWaitingWorker = worker;
  banner.classList.remove("hidden");
}

function initSwUpdateBanner() {
  $("#swUpdateRefreshBtn")?.addEventListener("click", () => {
    // The controllerchange listener reloads the page once the new worker takes control
    swWaitingWorker?.postMessage({ type: "SKIP_WAITING" });
    $("#swUpdateBanner")?.classList.add("hidden");
  });
  $("#swUpdateDismissBtn")?.addEventListener("click", () => {
    $("#swUpdateBanner")?.classList.add("hidden");
  });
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

  try {
    showLoading("กำลังโหลดข้อมูลนักเตะและโปรแกรมพรีเมียร์ลีก...");
    const overview = await apiGet("/api/overview");
    applyOverview(overview);
    // Firebase loads lazily after first render; run the cloud-backed inits once it is ready.
    whenCloudReady().then(() => {
      syncSharedCreatorsFromCloud();
      initDevTextOverrides();
      initModelWeights();
    });
    const urlTeam = urlTeamId();
    if (urlTeam && urlTeam !== state.teamId) {
      loadTeam(urlTeam);
    }
  } catch (err) {
    showError(err.message);
  } finally {
    hideLoading();
  }
}

// Thai explanation of the timing advice (same thresholds as fpl_engine/client.py: 0 / 6 / 24 hours)
// Phase 3 #1: checklist before the deadline (built only from data already on the page)
function renderDeadlineChecklist(data, lu) {
  const box = $("#deadlineChecklist");
  if (!box) return;
  const hours = Number(state.overview?.gw_ctx?.hours_until_deadline);
  const items = [];
  if (Number.isFinite(hours)) {
    items.push({ ok: hours >= 24, text: hours > 0 ? `ปิดรับทีมใน ${Math.floor(hours)} ชม.` : "ปิดรับทีมแล้ว" });
  }
  const risky = (lu?.starters || []).filter((p) => p.news || Number(p.xmins || 0) < 60);
  items.push({
    ok: risky.length === 0,
    text: risky.length
      ? `ตัวจริงที่ควรเช็ก: ${risky.map((p) => p.web_name).join(", ")}`
      : "ตัวจริงทุกคนไม่มีข่าวเจ็บและคาดว่าลงเล่น",
  });
  const pending = (state.sandboxSwaps || []).length;
  if (pending) items.push({ ok: !!state.savedSquadTid, text: state.savedSquadTid ? "มีดีลใน Sandbox และเซฟไว้แล้ว" : `มีดีลใน Sandbox ${pending} รายการที่ยังไม่ได้เซฟ` });
  if (!items.length) { box.classList.add("hidden"); return; }
  box.innerHTML = `<strong>✅ เช็กก่อน deadline</strong>` + items
    .map((it) => `<div style="margin-top:4px;color:${it.ok ? "var(--emerald)" : "#b45309"};">${it.ok ? "✔" : "⚠"} ${it.text}</div>`)
    .join("");
  box.classList.remove("hidden");
}

function deadlineAdviceTooltip(gwCtx) {
  const hours = gwCtx.hours_until_deadline;
  const lines = [`Deadline ของ GW${gwCtx.next_gw}`];
  if (typeof hours === "number") lines.push(`เวลาที่เหลือ: ${hours.toFixed(1)} ชม.`);
  return lines.join("\n");
}

function renderHeaderContext(gwCtx) {
  if (!gwCtx) return;
  const shortDl = (gwCtx.deadline_thai || "-").replace(" (เวลาไทย)", "");
  const fetchedAt = gwCtx.fetched_at_thai ? ` • ดึงข้อมูล ${gwCtx.fetched_at_thai}` : "";
  const adviceTip = deadlineAdviceTooltip(gwCtx);
  $("#deadlinePill").textContent = `GW${gwCtx.next_gw} • ปิด ${shortDl}`;
  $("#deadlinePill").title = adviceTip;
  $("#gwSubtitle").textContent = `${gwCtx.timing_advice || `วางแผนสำหรับ ${gwCtx.next_gw_name}`}${fetchedAt}`;
  $("#gwSubtitle").title = adviceTip;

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
    readVal("#mwL5", 25),
    readVal("#mwSeason", 30),
    readVal("#mwL3", 10),
    readVal("#mwL1", 5),
    readVal("#mwL10", 20),
    readVal("#mwVenue", 30),
  ].join(",");
}

let transfersLoadedForTeam = null;

function transfersUrl(teamId, forceRefresh = false) {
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
  return `/api/transfers/${teamId}?${params.toString()}${forceRefresh ? "&force_refresh=1" : ""}`;
}

// While the plan is being computed the empty state says so, instead of offering to start it again.
function setTransfersPending(on) {
  const btn = $("#calcTransfersBtn");
  if (!btn) return;
  if (!btn.dataset.label) btn.dataset.label = btn.textContent;
  btn.textContent = on ? "⏳ กำลังคำนวณแผนให้อยู่ (ครั้งแรกอาจนานถึง 1 นาที)..." : btn.dataset.label;
  btn.disabled = !!on;
}

// Background or on-demand: both share one request (cachedApiGet), and the tab is drawn as soon as it lands.
function fetchTransfers(teamId, { forceRefresh = false } = {}) {
  const url = transfersUrl(teamId, forceRefresh);
  setTransfersPending(true);
  return cachedApiGet(url, 5 * 60 * 1000)
    .then((tr) => {
      if (state.teamId !== teamId || !tr) return null; // another team was loaded meanwhile
      state.transferData = tr;
      transfersLoadedForTeam = teamId;
      renderTransfersTab(tr);
      return tr;
    })
    .finally(() => setTransfersPending(false));
}

async function loadTransfersForTeam(teamId) {
  if (!teamId) return;
  try {
    showLoading("กำลังคำนวณแผนเปลี่ยนตัว (Top 100)...");
    await fetchTransfers(teamId);
  } catch (err) {
    showError(`คำนวณแผนเปลี่ยนตัวไม่สำเร็จ: ${err.message || "เกิดข้อผิดพลาด"}`);
  } finally {
    hideLoading();
  }
}

// Snapshot per-player xPts for a gameweek so the live xPts-vs-actual view can still compare
// after the lineup moves on to the next GW. Stored in memory as state.xptsSnapshots[gw] = { [playerId]: xpts }.
function saveTeamXptsSnapshot(lu) {
  const gw = Number(lu?.gw);
  if (!Number.isFinite(gw)) return;
  const snap = state.xptsSnapshots[gw] || {};
  [...(lu?.starters || []), ...(lu?.bench || [])].forEach((p) => {
    const x = firstNum(p?.xpts, p?.next_gw_xpts);
    if (p?.id !== undefined && p?.id !== null && x !== null) snap[Number(p.id)] = x;
  });
  state.xptsSnapshots[gw] = snap;
}

let teamLoadSeq = 0;

// Saved squad for a team (lineup + sandbox deals), stored in the signed-in user's cloud profile.
function getSavedSquad(tid) {
  if (!tid) return null;
  return state.cloudProfile?.savedSquads?.[tid] || null;
}
function getSavedOverrides(tid) {
  if (!tid) return null;
  return state.cloudProfile?.savedOverrides?.[tid] || null;
}
let teamLoadInFlight = null;

async function loadTeam(teamId, useOverrides = false, saveCloud = true, forceRefresh = false) {
  if (!teamId) {
    showError("กรุณากรอกเลข FPL Team ID ก่อนครับ");
    return;
  }
  showError("");
  if (Number(teamId) !== Number(state.teamId)) {
    state.pitchFormation = null; // formation pick is per team
    state.trLocked = [];
    state.trBanned = [];
    state.replOutId = null;
  }
  state.teamId = Number(teamId);
  $("#teamIdInput").value = state.teamId;
  $$(".demo-trigger-btn").forEach((b) => b.classList.add("hidden"));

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
  try {
    showLoading(`กำลังโหลดทีม #${teamId}...`);
    // force_refresh is sent on the URL only
    const forceParam = forceRefresh ? "&force_refresh=1" : "";
    const reqUrl = `/api/team/${teamId}?${params.toString()}${forceParam}`;
    if (teamLoadInFlight === reqUrl) return; // identical load already running — it will render
    const seq = ++teamLoadSeq;
    teamLoadInFlight = reqUrl;
    if (forceRefresh) clearApiCache();
    let teamData;
    try {
      teamData = await apiGet(reqUrl);
    } finally {
      if (teamLoadInFlight === reqUrl) teamLoadInFlight = null;
    }
    if (seq !== teamLoadSeq) return; // a newer load (other team or settings) took over
    state.teamData = teamData;
    state.transferData = null;
    $("#transfersContent")?.classList.add("hidden");
    $("#transfersEmptyState")?.classList.remove("hidden");
    transfersLoadedForTeam = null;
    state.sandboxOutIds = [];
    state.sandboxSwaps = [];
    const savedSquad = forceRefresh ? null : getSavedSquad(teamId);
    if (savedSquad?.starters?.length === 11) {
      teamData.lineup = {
        ...teamData.lineup,
        starters: savedSquad.starters,
        bench: savedSquad.bench || teamData.lineup.bench,
        starting_xpts_with_captain: savedSquad.starting_xpts_with_captain ?? teamData.lineup.starting_xpts_with_captain,
      };
      state.savedSquadTid = Number(teamId);
      state.sandboxSwaps = Array.isArray(savedSquad.sandboxSwaps) ? savedSquad.sandboxSwaps : [];
      state.sandboxOutIds = state.sandboxSwaps.map((x) => x.out_id);
    }

    if (!useOverrides && !forceRefresh) {
      $("#ftOverrideInput").value = teamData.manager.available_ft;
      $("#bankOverrideInput").value = (teamData.manager.bank / 10).toFixed(1);
    }
    const hasCloudSavedSquad = !!getSavedSquad(state.teamId);
    $("#resetSavedSquadBtn")?.classList.toggle("hidden", !(hasCloudSavedSquad && !forceRefresh));
    const savedOv = forceRefresh || useOverrides ? null : getSavedOverrides(teamId);
    if (savedOv) {
      if (savedOv.ft !== undefined && savedOv.ft !== null && $("#ftOverrideInput")) $("#ftOverrideInput").value = savedOv.ft;
      if (savedOv.bank !== undefined && savedOv.bank !== null && $("#bankOverrideInput")) $("#bankOverrideInput").value = savedOv.bank;
    }
    saveTeamXptsSnapshot(teamData.lineup);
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
    renderChipPlannerLazy();
    try { renderSandbox(); } catch {}
    if ($("#tab-live")?.classList.contains("active")) {
      loadLivePoints(teamId);
      loadGwReview(teamId);
    }
    setTimeout(() => {
      if (state.teamId === teamId && !state.transferData && seq === teamLoadSeq) {
        fetchTransfers(teamId, { forceRefresh }).catch(() => {}); // the button still works if this fails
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
    const list = state.savedTeams.filter((x) => Number(x.id) !== Number(mgr.team_id));
    list.unshift({ id: Number(mgr.team_id), name: mgr.team_name || `Team #${mgr.team_id}` });
    state.savedTeams = list.slice(0, 5);
    renderSavedTeamsPills();
  } catch {
    // ignore
  }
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

// Per-starter comparison: projected xPts (lineup, fallback /api/players cache) vs live points x multiplier.
// Diff = Actual - xPts. Totals/MAE only use starters that have an xPts value.
async function renderLiveXptsVsActual(res) {
  const card = $("#liveXptsActualCard");
  const body = $("#liveXptsActualBody");
  if (!card || !body) return;
  try {
    const starters = (res.players || []).filter((p) => Number(p.mult) > 0);
    if (!starters.length) {
      card.classList.add("hidden");
      return;
    }
    const lu = state.teamData?.lineup;
    const luMap = new Map([...(lu?.starters || []), ...(lu?.bench || [])].map((p) => [Number(p.id), p]));
    const missing = starters.some((p) => numOrNull(luMap.get(Number(p.id))?.xpts) === null);
    if (missing) await ensurePlayerListCache();

    // xPts must match the SAME gameweek as the live data (res.gw).
    // Per-GW projections first; the generic lineup/cache xpts is only used when the lineup is for res.gw.
    const resGw = Number(res.gw);
    const lineupGw = Number(lu?.gw);
    const lineupIsSameGw = Number.isFinite(resGw) && lineupGw === resGw;
    // Last resort: xPts snapshot saved by saveTeamXptsSnapshot() while the lineup was still on resGw.
    const snap = Number.isFinite(resGw) ? state.xptsSnapshots[resGw] || null : null;
    const rows = starters.map((p) => {
      const lp = luMap.get(Number(p.id));
      const cached = playerListCache?.get(Number(p.id));
      const xp = firstNum(
        lp?.gw_xpts?.[resGw],
        cached?.gw_xpts?.[resGw],
        lineupIsSameGw ? firstNum(lp?.xpts, cached?.xpts, cached?.next_gw_xpts) : null,
        snap?.[Number(p.id)]
      );
      const mult = Math.max(1, Number(p.mult) || 1);
      const actual = Number(p.pts || 0) * mult;
      const xpts = xp === null ? null : xp * mult;
      const diff = xpts === null ? null : actual - xpts;
      const capTag = mult >= 3 ? " (TC)" : mult === 2 ? " (C)" : "";
      return { name: `${p.web_name || "-"}${capTag}`, pos: Number(p.pos) || 0, actual, xpts, diff };
    });

    const matched = rows.filter((r) => r.xpts !== null);
    const noXp = rows.length - matched.length;
    const hasXp = matched.length > 0;
    const totalActual = matched.reduce((s, r) => s + r.actual, 0);
    const totalXp = matched.reduce((s, r) => s + r.xpts, 0);
    const totalDiff = totalActual - totalXp;
    const mae = hasXp ? matched.reduce((s, r) => s + Math.abs(r.diff), 0) / matched.length : null;
    const notice = hasXp
      ? ""
      : `<div style="padding:8px 10px;margin-bottom:8px;border-radius:8px;background:var(--bg-soft);font-size:12.5px;">
          ⚠️ ไม่มี xPts สำหรับ GW${resGw} (การคาดการณ์เริ่มตั้งแต่ GW${lu?.gw ?? "-"}) จึงแสดง "-" ในคอลัมน์ xPts และ Diff
        </div>`;

    const tone = (v) => (v >= 0 ? "#16a34a" : "#dc2626");
    const signed = (v) => `${v >= 0 ? "+" : ""}${v.toFixed(1)}`;
    const cell = "padding:6px 8px;border-bottom:1px solid var(--border);";
    const bodyRows = rows
      .map((r) => {
        const diffHtml =
          r.diff === null
            ? `<span class="muted">-</span>`
            : `<strong style="color:${tone(r.diff)};">${signed(r.diff)}</strong>`;
        return `<tr>
          <td style="${cell}">${r.name}</td>
          <td style="${cell}text-align:right;">${r.actual}</td>
          <td style="${cell}text-align:right;">${r.xpts === null ? "-" : r.xpts.toFixed(1)}</td>
          <td style="${cell}text-align:right;">${diffHtml}</td>
        </tr>`;
      })
      .join("");

    const summaryHtml = hasXp
      ? `รวม Actual <strong style="color:var(--text);">${totalActual}</strong> vs xPts
        <strong style="color:var(--text);">${totalXp.toFixed(1)}</strong>
        (Diff <strong style="color:${tone(totalDiff)};">${signed(totalDiff)}</strong>)
        • MAE <strong style="color:var(--text);">${mae === null ? "-" : mae.toFixed(2)}</strong>
        ${noXp ? `• ไม่มี xPts ${noXp} คน` : ""}`
      : `รวม Actual <strong style="color:var(--text);">${totalActual}</strong> vs xPts <strong>-</strong> (Diff <strong>-</strong>)`;

    body.innerHTML = `
      ${notice}
      <div class="muted" style="font-size:12.5px;margin-bottom:8px;">
        ${summaryHtml}
      </div>
      <div style="overflow-x:auto;">
        <table style="width:100%;border-collapse:collapse;font-size:13px;">
          <thead>
            <tr style="color:var(--muted);font-size:12px;">
              <th style="padding:6px 8px;text-align:left;border-bottom:1px solid var(--border);">ผู้เล่น (ตัวจริง)</th>
              <th style="padding:6px 8px;text-align:right;border-bottom:1px solid var(--border);">Actual</th>
              <th style="padding:6px 8px;text-align:right;border-bottom:1px solid var(--border);">xPts</th>
              <th style="padding:6px 8px;text-align:right;border-bottom:1px solid var(--border);">Diff</th>
            </tr>
          </thead>
          <tbody>${bodyRows}</tbody>
          <tfoot>
            <tr style="font-weight:800;">
              <td style="padding:6px 8px;">รวม</td>
              <td style="padding:6px 8px;text-align:right;">${totalActual}</td>
              <td style="padding:6px 8px;text-align:right;">${hasXp ? totalXp.toFixed(1) : "-"}</td>
              <td style="padding:6px 8px;text-align:right;${hasXp ? `color:${tone(totalDiff)};` : ""}">${hasXp ? signed(totalDiff) : "-"}</td>
            </tr>
          </tfoot>
        </table>
      </div>
      <div class="muted" style="font-size:11.5px;margin-top:8px;">xPts = ค่าคาดการณ์นัดถัดไป (โดยประมาณ) เทียบกับแต้มสด GW ปัจจุบัน • Actual รวมตัวคูณกัปตัน • ไม่รวมตัวสำรองที่ขึ้นแทนอัตโนมัติ</div>`;
    card.classList.remove("hidden");
  } catch (err) {
    card.classList.add("hidden");
    console.warn("renderLiveXptsVsActual failed", err);
  }
}

// Post-GW review card (code in /tabs/review.js, loaded the first time the live tab shows a team).
function loadGwReview(tid, gw) {
  if (!tid) return Promise.resolve();
  return loadTabModule("review")
    .then((m) => m.load(tid, gw))
    .catch((err) => console.error("GW review:", err));
}

async function loadLivePoints(tid, { force = false } = {}) {
  if (!tid) return;
  $("#welcomeCard")?.classList.add("hidden");
  $("#livePointsCard")?.classList.remove("hidden");
  const strip = $("#livePointsStrip");
  if (!strip) return;
  strip.classList.remove("hidden");
  strip.innerHTML = `<span class="muted">🔴 กำลังดึงคะแนนสด GW ปัจจุบัน...</span>`;
  try {
    // Live points change every few minutes at most; tab switches reuse the last answer for 60 s
    const liveUrl = `/api/live/${tid}`;
    if (force) clearApiCache(liveUrl);
    const res = await cachedApiGet(liveUrl, 60 * 1000);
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
      // BPS progress (item 5): scale 0-30. Bonus tier is only what the backend reports (no opponent BPS in this view).
      const bpsVal = Number(p.bps || 0);
      const bpsPct = Math.max(0, Math.min(100, Math.round((bpsVal / 30) * 100)));
      const bpsBar = `
          <div class="bps-track" title="BPS ${bpsVal} (สเกล 0–30; โบนัสจริงเทียบกับคู่แข่งในแมตช์เดียวกัน)">
            <span class="bps-fill${bonusVal > 0 ? " is-bonus" : ""}" style="width:${bpsPct}%"></span>
          </div>
          <div class="bps-tiers"><span class="${bonusVal >= 1 ? "on" : ""}">+1</span><span class="${bonusVal >= 2 ? "on" : ""}">+2</span><span class="${bonusVal >= 3 ? "on" : ""}">+3</span></div>`;
      return `
        <div class="player-node" data-pid="${p.id}" style="cursor:pointer;" aria-label="${p.web_name}: ${ptsShown} pts">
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

    // Live Points vs Safety comparison (item 6). Reference xPts = XI expectation for the next GW (the only per-XI
    // expectation the backend returns), so the live-vs-xPts ratio is an approximation across GWs.
    const xi = state.teamData?.lineup;
    const safety = safetyScoreOf(xi?.starters || []);
    const sameGw = Number(xi?.gw) === Number(res.gw);
    const refXpts = sameGw ? Number(xi?.starting_xpts_with_captain || 0) : 0;
    const liveNum = Number(res.total_live_pts || 0);
    const livePct = refXpts > 0 ? Math.min(100, Math.round((liveNum / refXpts) * 100)) : 0;
    const liveTone = refXpts > 0 && liveNum >= refXpts ? "#16a34a" : "#f97316";
    const safetyTone = safety >= 70 ? "#16a34a" : safety >= 45 ? "#0ea5e9" : "#f97316";
    const compareHtml = `
      <div class="live-compare">
        <div class="lc-row">
          <span>Safety Score</span>
          <div class="lc-track"><span class="lc-fill" style="width:${safety}%;background:${safetyTone};"></span></div>
          <strong>${safety}/100</strong>
        </div>
        <div class="lc-row">
          <span>แต้มสด vs xPts XI</span>
          <div class="lc-track"><span class="lc-fill" style="width:${livePct}%;background:${liveTone};"></span></div>
          <strong>${refXpts > 0 ? `${liveNum}/${refXpts.toFixed(1)}` : "-"}</strong>
        </div>
        <div class="muted lc-foot">Safety = EO ของ XI (cap 40%/คน) • ${refXpts > 0 ? `xPts XI GW${res.gw} (โดยประมาณ)` : xi?.gw ? `ไม่เทียบ: xPts ของ GW${xi.gw} (นัดถัดไป) ไม่ใช่แต้มสด GW${res.gw}` : "โหลดทีมเพื่อดูค่าเทียบ"}</div>
      </div>`;
    strip.innerHTML = `
      <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;margin-bottom:6px;">
        <strong>🔴 คะแนนสด GW${res.gw}: <span style="color:var(--emerald);font-size:18px;">${res.total_live_pts} แต้ม</span></strong>
      </div>
      ${autoSubHtml}
      ${compareHtml}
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
    await renderLiveXptsVsActual(res);
  } catch (err) {
    $("#liveXptsActualCard")?.classList.add("hidden");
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
  const safety = safetyScoreOf(xi);
  const template = [...(state.playersIndex || [])].sort((a, b) => eoOf(b) - eoOf(a)).slice(0, 11);
  const templateIds = new Set(template.map((p) => Number(p.id)));
  const templateEo = template.length ? template.reduce((s, p) => s + eoOf(p), 0) / template.length : 0;
  const overlap = xi.filter((p) => templateIds.has(Number(p.id))).length;
  const diffs = xi.filter((p) => eoOf(p) < 10).length;
  const shields = xi.filter((p) => eoOf(p) >= 30).length;
  // Differential Score (item 4): mean per-player diff of the XI vs the estimated top-10k template
  const diffScore = Math.round(xi.reduce((s, p) => s + diffScoreOf(p), 0) / xi.length);
  const templateDiff = 100 - est10kEo(templateEo);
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
    <div class="eo-meter-row"><span>Differential Score</span><div class="eo-bar"><span style="width:${diffScore}%"></span></div><strong>${diffScore}</strong></div>
    <div class="muted eo-foot">🛡️ EO≥30%: ${shields} คน • ⚔️ EO&lt;10%: ${diffs} คน • Safety = EO ของ XI (cap 40% ต่อคน)</div>
    <div class="muted eo-foot">Differential = 100 − ~Top10k (EO×1.45 โดยประมาณ) • เทียบ Template ${templateDiff} • ไม่มีข้อมูล Top10k จริงในระบบ</div>`;
}

/* ==================== PHASE 1: PITCH & LIVE ENHANCEMENTS ==================== */

// Team Safety (0-100): each XI slot contributes up to 40% EO. Shared by the sidebar card and the live tab.
function safetyScoreOf(xi) {
  if (!xi?.length) return 0;
  return Math.round((xi.reduce((s, p) => s + Math.min(Number(p.selected_by_percent || 0), 40), 0) / (xi.length * 40)) * 100);
}

// Estimated top-10k ownership from overall EO (same heuristic as the player detail modal)
const est10kEo = (eo) => Math.min(99, Math.round(Number(eo || 0) * 1.45));
// Differential Score: 100 = nobody in the estimated top-10k template owns the player
const diffScoreOf = (p) => 100 - est10kEo(p.selected_by_percent);

const PITCH_FORMATIONS = [
  { key: "3-4-3", d: 3, m: 4, f: 3 },
  { key: "3-5-2", d: 3, m: 5, f: 2 },
  { key: "4-4-2", d: 4, m: 4, f: 2 },
  { key: "4-3-3", d: 4, m: 3, f: 3 },
];

// Projected XI for a fixed formation from the current 15-man squad.
// GK fixed at 1; per-position top-N by xPts is optimal for fixed counts. Unavailable players sort last.
function projectFormation(lu, def) {
  const squad = [...(lu.starters || []), ...(lu.bench || [])];
  const byPos = { 1: [], 2: [], 3: [], 4: [] };
  squad.forEach((p) => byPos[Number(p.pos)]?.push(p));
  const rank = (a, b) =>
    Number(!OUT_STATUSES.has(String(b.status))) - Number(!OUT_STATUSES.has(String(a.status))) ||
    Number(b.xpts || 0) - Number(a.xpts || 0);
  Object.values(byPos).forEach((arr) => arr.sort(rank));
  const need = { 1: 1, 2: def.d, 3: def.m, 4: def.f };
  if (Object.keys(need).some((k) => byPos[k].length < need[k])) return null;

  const starters = [1, 2, 3, 4].flatMap((k) => byPos[k].slice(0, need[k]));
  const starterIds = new Set(starters.map((p) => p.id));
  const captainPool = [...starters].sort(rank);
  const cap = captainPool.find((p) => p.id === lu.captain_id) || captainPool[0];
  const vice = captainPool.find((p) => p !== cap);
  const bench = [
    ...byPos[1].slice(1),
    ...[...byPos[2], ...byPos[3], ...byPos[4]].filter((p) => !starterIds.has(p.id)).sort(rank),
  ];
  const sum = (arr) => arr.reduce((s, p) => s + Number(p.xpts || 0), 0);
  return {
    key: def.key,
    starters: starters.map((p) => ({ ...p, is_captain: p.id === cap.id, is_vice_captain: !!vice && p.id === vice.id })),
    bench: bench.map((p) => ({ ...p, is_captain: false, is_vice_captain: false })),
    total: sum(starters) + Number(cap?.xpts || 0),
    startingXpts: sum(starters),
    benchXpts: sum(bench),
    captainId: cap?.id ?? null,
    viceId: vice?.id ?? null,
  };
}

// Lineup to display on the pitch: backend lineup unless the user picked another formation
function effectivePitchLineup(lu) {
  const pick = state.pitchFormation;
  if (!lu || !pick || pick === formationOf(lu)) return lu;
  const def = PITCH_FORMATIONS.find((f) => f.key === pick);
  const proj = def && projectFormation(lu, def);
  if (!proj) return lu;
  return {
    ...lu,
    formation: proj.key,
    starters: proj.starters,
    bench: proj.bench,
    starting_xpts: proj.startingXpts,
    starting_xpts_with_captain: proj.total,
    bench_xpts: proj.benchXpts,
    captain_id: proj.captainId,
    vice_captain_id: proj.viceId,
  };
}

// #tab-pitch formation switcher: one click re-lays the pitch; projected xPts shown per formation
function renderFormationSwitcher(baseLu, shownLu) {
  const bar = $("#pitchFormationBar");
  if (!bar || !baseLu) return;
  const backendKey = formationOf(baseLu);
  const shownKey = formationOf(shownLu);
  bar.innerHTML = PITCH_FORMATIONS.map((def) => {
    const proj = def.key === backendKey ? { total: Number(baseLu.starting_xpts_with_captain || 0) } : projectFormation(baseLu, def);
    const active = def.key === shownKey ? " is-active" : "";
    const val = proj ? proj.total.toFixed(1) : "-";
    return `<button type="button" class="fs-btn${active}" data-formation="${def.key}" ${proj ? "" : "disabled"} title="จัดแผน ${def.key} (xPts นัดถัดไป, +กัปตัน)">
      <span>${def.key}</span><strong>${val}</strong></button>`;
  }).join("") + `<span class="muted fs-note">xPts นัดถัดไป (+กัปตัน)</span>`;
  if (!bar.dataset.bound) {
    bar.dataset.bound = "1";
    bar.addEventListener("click", (e) => {
      const btn = e.target.closest(".fs-btn[data-formation]");
      if (!btn || btn.disabled || !state.teamData?.lineup) return;
      const key = btn.dataset.formation;
      state.pitchFormation = key === formationOf(state.teamData.lineup) ? null : key;
      renderPitchTab(state.teamData);
    });
  }
}

// Auto-Sub Preview (pre-match heuristic): starters likely to miss the game -> first valid bench player who would come on
function autoSubPreview(lu) {
  const chanceOf = (p) => {
    const av = availabilityIndex?.get(Number(p.id));
    if (av) return Number(av.chance_of_playing ?? 100);
    return p.status && p.status !== "a" ? 50 : 100;
  };
  const likelyOut = (p) => chanceOf(p) < 50 || Number(p.xmins || 0) < 30;
  const counts = { 1: 0, 2: 0, 3: 0, 4: 0 };
  (lu.starters || []).forEach((p) => counts[Number(p.pos)]++);
  const subs = new Map(); // bench player id -> name of the starter they replace
  const used = new Set();
  (lu.starters || []).filter(likelyOut).forEach((out) => {
    const pos = Number(out.pos);
    const cand = (lu.bench || []).find((b) => {
      if (used.has(b.id) || chanceOf(b) < 75 || Number(b.xmins || 0) < 45) return false;
      if ((pos === 1) !== (Number(b.pos) === 1)) return false;
      const nc = { ...counts, [pos]: counts[pos] - 1, [Number(b.pos)]: counts[Number(b.pos)] + 1 };
      return nc[2] >= 3 && nc[3] >= 2 && nc[4] >= 1;
    });
    if (!cand) return;
    used.add(cand.id);
    subs.set(cand.id, out.web_name);
    counts[pos]--;
    counts[Number(cand.pos)]++;
  });
  return subs;
}

// Lookup of the cards currently rendered (keyed by prefix:id) for the xPts popover
const nodeCardData = new Map();
let xptsPopEl = null;
let xptsPopNode = null;

function xptsBreakdownHtml(p) {
  const xpts = Number(p.xpts ?? p.next_gw_xpts ?? 0);
  const xm = Math.round(Number(p.xmins || 0));
  // Appearance component uses the same minutes curve as the backend model (p_play + p_60)
  const pPlay = Math.min(1, xm / 35);
  const pSixty = Math.max(0, Math.min(1, (xm - 35) / 40));
  const appPts = Math.min(2, pPlay + pSixty);
  const restPts = Math.max(0, xpts - appPts);
  const appShare = xpts > 0 ? Math.min(100, (appPts / xpts) * 100) : 0;
  const fx = p.fixture || p.next_fixture || {};
  const eo = Number(p.selected_by_percent ?? 0);
  const isCap = !!p.is_captain;
  const rowsHtml = [
    ["ลงเล่น (ตามสูตรโมเดล)", appPts.toFixed(2)],
    ["ผลงาน: ประตู/ช่วยฯ/CS/โบนัส", restPts.toFixed(2)],
  ]
    .map(([k, v]) => `<div class="xpts-pop-row"><span>${k}</span><b>${v}</b></div>`)
    .join("");
  const xg = Number(p.last3_xg ?? p.rolling?.last3_xg ?? 0).toFixed(2);
  const xgi = Number(p.last3_xgi ?? p.rolling?.last3_xgi ?? 0).toFixed(2);
  const cs = Number(p.cs_prob ?? 0);
  return `
    <div class="xpts-pop-head"><strong>${p.web_name}</strong><span class="muted">${p.team_short || ""} • ${p.pos_name || ""}</span></div>
    <div class="xpts-pop-total">${xpts.toFixed(2)} xPts${isCap ? ` <span class="muted">(×2 = ${(xpts * 2).toFixed(1)})</span>` : ""}</div>
    <div class="xpts-pop-stack"><span style="width:${appShare}%"></span></div>
    ${rowsHtml}
    <div class="xpts-pop-grid">
      <span>xMin ${xm}'</span><span>CS ${Math.round(cs)}%</span>
      <span>xG 3 นัด ${xg}</span><span>xGI 3 นัด ${xgi}</span>
    </div>
    <div class="muted xpts-pop-foot">โปรแกรม ${fx.label || "-"}${fx.fdr ? ` • FDR ${fx.fdr}` : ""}</div>
    <div class="muted xpts-pop-foot">EO ${eo}% • ~Top10k ${est10kEo(eo)}% • Diff ${diffScoreOf(p)}/100</div>
    <div class="muted xpts-pop-foot" style="font-size:10px;">แตกย่อยได้เฉพาะส่วนลงเล่น; ส่วนอื่นรวมกันจาก backend</div>`;
}

function ensureXptsPop() {
  if (!xptsPopEl) {
    xptsPopEl = document.createElement("div");
    xptsPopEl.id = "xptsPop";
    xptsPopEl.className = "xpts-pop hidden";
    xptsPopEl.setAttribute("role", "tooltip");
    document.body.appendChild(xptsPopEl);
  }
  return xptsPopEl;
}

function hideXptsPop() {
  xptsPopNode = null;
  if (xptsPopEl) xptsPopEl.classList.add("hidden");
}

function showXptsPop(node) {
  const p = nodeCardData.get(`${node.dataset.prefix}:${node.dataset.pid}`);
  if (!p) return;
  const pop = ensureXptsPop();
  pop.innerHTML = xptsBreakdownHtml(p);
  pop.classList.remove("hidden");
  const r = node.getBoundingClientRect();
  const w = pop.offsetWidth;
  const h = pop.offsetHeight;
  const left = Math.max(8, Math.min(window.innerWidth - w - 8, r.left + r.width / 2 - w / 2));
  const top = r.top - h - 10 >= 8 ? r.top - h - 10 : Math.min(window.innerHeight - h - 8, r.bottom + 10);
  pop.style.left = `${left}px`;
  pop.style.top = `${top}px`;
  xptsPopNode = node;
}

document.addEventListener("mouseover", (e) => {
  const node = e.target.closest?.(".player-node[data-pid][data-prefix]");
  if (node && node !== xptsPopNode) showXptsPop(node);
});
document.addEventListener("mouseout", (e) => {
  if (!xptsPopNode) return;
  const to = e.relatedTarget;
  if (!to || !xptsPopNode.contains(to)) hideXptsPop();
});
document.addEventListener("click", hideXptsPop, true);
window.addEventListener("scroll", hideXptsPop, { passive: true });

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
  refreshAvailabilityViews();
}

function rotationRiskOf(p) {
  const xm = Number(p.xmins || 0);
  const avail = availabilityIndex?.get(Number(p.id));
  const chance = avail ? Number(avail.chance_of_playing ?? 100) : 100;
  return { risky: xm < ROTATION_XMIN_THRESHOLD || chance < 100, xm, chance };
}

// Item 21: one badge vocabulary for every tab. Input is a row from /api/injuries (or undefined).
// Priority: suspended > out > yellow-card risk (4 or 9 cards) > doubtful. Returns "" when nothing to flag.
function availabilityBadgeHtml(p) {
  if (!p) return "";
  const status = String(p.status || "a");
  const chance = Number(p.chance_of_playing ?? 100);
  const yc = Number(p.yellow_cards || 0);
  if (status === "s") return `<span class="avail-badge avail-susp" title="ถูกแบน">🚫 แบน</span>`;
  if (status === "i" || status === "u" || status === "n" || chance === 0) {
    return `<span class="avail-badge avail-out" title="ไม่พร้อมลงเล่น">🔴 ไม่พร้อม</span>`;
  }
  if (yc === 4 || yc === 9) {
    return `<span class="avail-badge avail-yc" title="อีก 1 ใบเหลืองจะโดนแบน">🟨 ${yc} ใบ • ระวังแบน</span>`;
  }
  if (chance > 0 && chance < 100) {
    return `<span class="avail-badge avail-doubt" title="โอกาสลงเล่น ${chance}%">🟡 ${chance}%</span>`;
  }
  if (status === "d") {
    return `<span class="avail-badge avail-doubt" title="สถานะ: เช็กฟิต">🟡 เช็กฟิต</span>`;
  }
  return "";
}

// Re-render every tab that shows availability badges once the index is loaded
function refreshAvailabilityViews() {
  if (setPieceCache) renderSetPieceMatrix();
  if (scoutPlayersCache.length) renderScoutRows();
  if (priceWatchCache.length) renderPriceWatch();
  if (injuriesCache.length) renderInjuriesRows();
  if (state.teamData) renderSuspensionStrip(state.teamData);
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
  best11Latest = best;

  card.innerHTML = `
    <div class="section-toolbar">
      <div>
        <h2 style="margin:0;">⭐ แนะนำ 11 ตัวที่ดีที่สุดในวีคนี้</h2>
        <p class="muted" style="font-size:11.5px;margin:2px 0 0;">Formation ${formation} • เลือกจาก xPts GW ถัดไป • ไม่เกิน 3 คนต่อทีม • ไม่รวมนักเตะที่ไม่พร้อมลงสนาม</p>
      </div>
      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
        <strong>รวม ${best.total.toFixed(1)} xPts</strong> <span class="muted">• ${fmtCost(totalCost)}</span>
        <button id="best11ToSandboxBtn" class="btn btn-secondary btn-sm" type="button" title="จับคู่ 11 ตัวนี้กับทีมของคุณเป็นดีลใน Sandbox (ซื้อคนที่ยังไม่มี, ขายคนตำแหน่งเดียวกันที่ xPts ต่ำสุดนอก 11)">🛠️ Load into Sandbox</button>
      </div>
    </div>
    <div class="mt-12" style="overflow-x:auto;">
      <table>
        <thead><tr><th>ตำแหน่ง</th><th>ชื่อ</th><th>ทีม</th><th>ราคา</th><th>xPts GW ถัดไป</th></tr></thead>
        <tbody>${rows}</tbody>
        <tfoot><tr><td colspan="4"><strong>Total projected xPts (GW ถัดไป)</strong></td><td><strong>${best.total.toFixed(1)}</strong></td></tr></tfoot>
      </table>
    </div>`;
  $("#best11ToSandboxBtn")?.addEventListener("click", loadBest11IntoSandbox);
}

// Phase 3 item 16: map Best 11 onto the user's squad as sandbox swaps.
// Buy XI players not yet owned; sell the lowest-xPts squad player of the same position who is outside the XI.
let best11Latest = null;

function loadBest11IntoSandbox() {
  const tr = state.transferData;
  if (!best11Latest || !state.teamId || !tr?.squad_table?.length) {
    showError("กรุณาโหลดทีมของคุณก่อน (กรอก Team ID แล้วกดโหลด) จากนั้นค่อยกด Load into Sandbox ครับ");
    return;
  }
  showError("");
  const squad = tr.squad_table;
  const squadIds = new Set(squad.map((p) => Number(p.id)));
  const xiIds = new Set(best11Latest.picked.map((p) => Number(p.id)));
  const incoming = best11Latest.picked
    .filter((p) => !squadIds.has(Number(p.id)))
    .sort((a, b) => Number(b.next_gw_xpts || 0) - Number(a.next_gw_xpts || 0));
  if (!incoming.length) {
    showQuickToast("ทีมของคุณมีนักเตะใน Best 11 ครบแล้ว ไม่มีดีลให้โหลด");
    return;
  }
  const outPool = squad.filter((p) => !xiIds.has(Number(p.id)));
  const usedOut = new Set();
  const swaps = [];
  let skipped = 0;
  incoming.forEach((inp) => {
    const out = outPool
      .filter((p) => Number(p.pos) === Number(inp.pos) && !usedOut.has(Number(p.id)))
      .sort((a, b) => Number(a.horizon_xpts || 0) - Number(b.horizon_xpts || 0))[0];
    if (!out) {
      skipped++;
      return;
    }
    usedOut.add(Number(out.id));
    swaps.push({ out_id: Number(out.id), in_id: Number(inp.id) });
  });
  if (!swaps.length) {
    showQuickToast("ไม่มีนักเตะในตำแหน่งเดียวกันให้ขายออกได้");
    return;
  }
  // Never hand the sandbox an illegal plan: repair budget / 3-per-club before rendering.
  let finalSwaps = swaps;
  let autoNote = "";
  if (!sandboxSnapshot(swaps).valid) {
    const fixed = repairSandboxSwaps(swaps);
    if (fixed.swaps.length) {
      finalSwaps = fixed.swaps;
      const n = fixed.replaced + fixed.dropped;
      autoNote = ` • ปรับให้ถูกกติกาอัตโนมัติ ${n} จุด${fixed.valid ? "" : " (ยังต้องเลือกเองบางจุด)"}`;
    }
  }
  state.sandboxOutIds = finalSwaps.map((s) => s.out_id);
  state.sandboxSwaps = finalSwaps;
  activateSubTab("data-tr-sub", "sandbox", "tr-sub-");
  switchToTab("transfers");
  renderSandbox();
  $("#sandboxBanner")?.scrollIntoView({ behavior: "smooth", block: "center" });
  showQuickToast(`โหลด ${finalSwaps.length} ดีลเข้า Sandbox แล้ว${skipped ? ` (ข้าม ${skipped} คนที่ไม่มีตำแหน่งให้ขาย)` : ""}${autoNote}`);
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

// Phase 3 item 15: Position / Team filters for the matrix ("" = all)
const fxmFilter = { pos: "", team: "" };

function fxmControlsHtml() {
  const teams = new Map();
  (state.playersIndex || []).forEach((p) => {
    if (!teams.has(String(p.team_id))) teams.set(String(p.team_id), p.team_short);
  });
  const teamOpts = [...teams.entries()]
    .sort((a, b) => String(a[1]).localeCompare(String(b[1])))
    .map(([id, short]) => `<option value="${id}" ${id === fxmFilter.team ? "selected" : ""}>${short}</option>`)
    .join("");
  const posOpts = Object.entries(BEST11_POS_NAMES)
    .map(([id, name]) => `<option value="${id}" ${id === fxmFilter.pos ? "selected" : ""}>${name}</option>`)
    .join("");
  return `
    <div class="fxm-filters">
      <select id="fxmPosSelect" aria-label="ตำแหน่ง">
        <option value="">ทุกตำแหน่ง</option>
        ${posOpts}
      </select>
      <select id="fxmTeamSelect" aria-label="ทีม">
        <option value="">ทุกทีม</option>
        ${teamOpts}
      </select>
    </div>`;
}

function bindFxmFilters() {
  $("#fxmPosSelect")?.addEventListener("change", (e) => {
    fxmFilter.pos = e.target.value;
    renderFormFixtureMatrix();
  });
  $("#fxmTeamSelect")?.addEventListener("change", (e) => {
    fxmFilter.team = e.target.value;
    renderFormFixtureMatrix();
  });
}

function renderFormFixtureMatrix() {
  const card = $("#formFixtureCard");
  if (!card) return;
  const ease = fixtureEaseByTeam(state.fixturesData, FORM_MATRIX_HORIZON);
  const points = (state.playersIndex || [])
    .filter((p) => !OUT_STATUSES.has(String(p.status)) && ease.has(Number(p.team_id)))
    .filter((p) => !fxmFilter.pos || String(p.pos) === fxmFilter.pos)
    .filter((p) => !fxmFilter.team || String(p.team_id) === fxmFilter.team)
    .sort((a, b) => Number(b.next_gw_xpts || 0) - Number(a.next_gw_xpts || 0))
    .slice(0, FORM_MATRIX_TOP_N)
    .map((p) => ({ p, x: ease.get(Number(p.team_id)), y: Number(p.next_gw_xpts || 0) }));

  if (!points.length) {
    card.innerHTML = `<h2 style="margin-top:0;">🧭 Form vs Fixture</h2>${fxmControlsHtml()}<p class="muted">${
      state.fixturesData ? "ไม่มีนักเตะที่ตรงกับตัวกรองนี้" : "กำลังโหลดตารางแข่งเพื่อคำนวณ Fixture Ease..."
    }</p>`;
    bindFxmFilters();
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
      ${fxmControlsHtml()}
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
  bindFxmFilters();
}

let captainMatrixFixturesRequested = false;

function renderPitchTab(data) {
  $("#pitchEmptyState").classList.add("hidden");
  $("#pitchContent").classList.remove("hidden");
  ensureAvailabilityIndex(); // one-time /api/injuries load; re-renders this tab when ready

  const lu = effectivePitchLineup(data.lineup);
  renderFormationSwitcher(data.lineup, lu);
  $("#pitchTitle").textContent = `แผน ${formationOf(lu)}${state.savedSquadTid && state.savedSquadTid === Number(state.teamId) ? " · 💾 ทีมที่เซฟไว้" : ""}`;
  $("#readinessScore").textContent = `พร้อม ${data.readiness_score}/10`;
  $("#pitchSub").textContent = `คาดว่าลงสนาม ${data.playable_starters}/11 คน • สำรองรวม ${lu.bench_xpts.toFixed(1)} แต้ม`;
  renderDeadlineChecklist(data, lu);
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
  renderEoSafety({ ...data, lineup: lu });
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
  hideXptsPop(); // hovered node is about to be replaced; no mouseout will fire for it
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

  const subsPreview = prefix === "pitch" ? autoSubPreview(lu) : new Map();
  const cardHtml = (p, benchRole = "", subFor = "") => {
    nodeCardData.set(`${prefix}:${p.id}`, p);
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
      <div class="player-node ${venueCls}${subFor ? " autosub-in" : ""}" data-team-id="${p.team_id}" data-pid="${p.id}" data-prefix="${prefix}" style="cursor:pointer;" aria-label="${p.full_name || p.web_name}: ${cardXpts.toFixed(1)} xPts">
        <span class="card-tags card-tags-left">${eoTag}${spTag}</span>
        ${capBadge || rotBadge ? `<span class="card-tags card-tags-right">${rotBadge}${capBadge}</span>` : ""}
        <div class="kit-row">
          <div class="kit-wrap">${renderKitSvg(p.team_short, p.pos)}</div>
        </div>
        <div class="node-name">${nameCounts[p.web_name] > 1 ? `${p.web_name} (${p.team_short})` : p.web_name}</div>
        ${benchRole ? `<div class="muted" style="font-size:11px;font-weight:700;color:#ea580c;text-align:center;">${benchRole}</div>` : ""}
        ${subFor ? `<div class="autosub-badge" title="ประมาณการก่อนแมตช์: ${subFor} มีโอกาสไม่ได้ลงเล่น">🔄 Auto-Sub ลงแทน ${subFor}</div>` : ""}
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
      return cardHtml(p, role, subsPreview.get(p.id) || "");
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
            <span>❌ <span class="pos-pill pos-${s.out.pos}">${s.out.pos_name || ""}</span> <strong>${s.out.web_name}</strong> <span class="muted">(${fmtCost(s.out.selling_cost)})</span> ${priceRiskBadge(s.out.id, "out")} ${lockBanBtn(s.out.id, "out")}</span>
            <span>➔</span>
            <span>✅ <span class="pos-pill pos-${s.in.pos}">${s.in.pos_name || ""}</span> <strong>${s.in.web_name}</strong> <span class="muted">(${fmtCost(s.in.now_cost)})</span> ${priceRiskBadge(s.in.id, "in")} ${lockBanBtn(s.in.id, "in")}</span>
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

/* ==================== PHASE 2: TRANSFER DECISION TOOLS (items 7-12) ==================== */

let trPriceMap = new Map();
let trPriceFetchTried = false;

function refreshTrPriceMap() {
  trPriceMap = new Map(priceWatchCache.map((p) => [Number(p.id), p]));
}

// Item 11: price rise/fall risk badge. side "in" = candidate to buy, "out" = squad player to sell.
// Uses the same net-transfer heuristic as the Price Watch tab (priceRiskLevel). Low risk is not badged.
function priceRiskBadge(id, side) {
  const rec = trPriceMap.get(Number(id));
  if (!rec) return "";
  const net = Number(rec.net_transfers ?? 0);
  const level = priceRiskLevel(net, Number(rec.selected_by_percent || 0));
  if (level === "ต่ำ") return "";
  const rising = net > 0;
  let tip;
  if (side === "in") tip = rising ? "ซื้อก่อนราคาขึ้น" : "ราคาอาจลง — พิจารณารอซื้อ";
  else tip = rising ? "ราคาขึ้น: ถ้ายังไม่ขาย มูลค่าขายจะเพิ่มขึ้น" : "ราคาลง: มูลค่าขายจะลดลง — ขายก่อนราคาลง";
  const netStr = `${net > 0 ? "+" : ""}${net.toLocaleString("en-US")}`;
  return `<span class="price-badge ${rising ? "rise" : "fall"}" title="${tip} • net ${netStr} (ความเสี่ยง${level})">${rising ? "📈 ขึ้น" : "📉 ลง"} ${level}</span>`;
}

// Item 8: lock (OUT side: never propose selling) / ban (IN side: never propose buying) toggle
function lockBanBtn(id, side) {
  const n = Number(id);
  if (side === "out") {
    const on = state.trLocked.includes(n);
    return `<button type="button" class="tr-lb-btn lock${on ? " is-on" : ""}" data-tr-lock="${n}" title="ล็อก: ไม่แนะนำให้ขายนักเตะนี้">${on ? "🔒 ล็อกแล้ว" : "🔒 ล็อก"}</button>`;
  }
  const on = state.trBanned.includes(n);
  return `<button type="button" class="tr-lb-btn ban${on ? " is-on" : ""}" data-tr-ban="${n}" title="แบน: ไม่แนะนำให้ซื้อนักเตะนี้">${on ? "🚫 แบนแล้ว" : "🚫 แบน"}</button>`;
}

// A player is either locked (sell-blocked) or banned (buy-blocked), never both
function toggleTrLock(id) {
  if (state.trLocked.includes(id)) state.trLocked = state.trLocked.filter((x) => x !== id);
  else {
    state.trLocked = [...state.trLocked, id];
    state.trBanned = state.trBanned.filter((x) => x !== id);
  }
}

function toggleTrBan(id) {
  if (state.trBanned.includes(id)) state.trBanned = state.trBanned.filter((x) => x !== id);
  else {
    state.trBanned = [...state.trBanned, id];
    state.trLocked = state.trLocked.filter((x) => x !== id);
  }
}

function planPassesLocks(plan) {
  return (plan.swaps || []).every((s) => !state.trLocked.includes(Number(s.out.id)) && !state.trBanned.includes(Number(s.in.id)));
}

// All backend-computed deal plans (best free / -4 / -8 / -12 / top alternatives), de-duplicated and
// filtered by the lock/ban lists, sorted by net horizon gain. Roll FT has no swaps and is handled separately.
function trPlanPool(tr) {
  const raw = [tr.best_free_plan, tr.best_hit_plan, tr.hit_plans?.hit_8, tr.hit_plans?.hit_12, ...(tr.top_alternatives || [])];
  const seen = new Set();
  return raw
    .filter((p) => {
      if (!p?.swaps?.length || !planPassesLocks(p)) return false;
      const key = p.swaps.map((s) => `${s.out.id}>${s.in.id}`).sort().join("|");
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((a, b) => Number(b.net_horizon_gain) - Number(a.net_horizon_gain));
}

// Item 12 estimate: value of rolling the FT, on the same scale as "use the free deal now" so the two can be
// compared directly. Both paths are taken to the same end point one GW later:
//   roll: make the best -4 deal next GW with 2 FT → its gross gain minus this GW's share (the moves are late)
//   use:  make the free deal now, then the rest of that -4 deal next GW with the new FT (also a GW late)
// roll value = roll path − (use path − free deal) — i.e. what rolling is worth in "free deal" units.
// Approximate: next GW's best deals may differ. One extra FT removes only one -4; FPL max is 5 FT.
function rollFtValue(tr, pool) {
  if (Number(tr.available_ft) >= 5) return { value: 0, note: "มี FT เต็ม 5 ใบแล้ว — เก็บเพิ่มไม่ได้" };
  const free = pool.find((p) => p.hit_cost === 0) || null;
  const hit4 = pool.filter((p) => p.hit_cost === 4);
  const g = (p, k) => Number(p?.[k] || 0);
  const late = (p) => g(p, "gross_horizon_gain") - Math.max(0, g(p, "next_gw_gain")); // same deal, one GW later
  let value;
  let note;
  if (hit4.length) {
    const best = hit4.reduce((a, b) => (g(b, "gross_horizon_gain") > g(a, "gross_horizon_gain") ? b : a));
    const restLater = free ? Math.max(0, late(best) - late(free)) : 0; // what next GW's new FT still adds on the "use" path
    value = Math.max(0, late(best) - restLater);
    note = `ถ้าเก็บไว้ สัปดาห์หน้าทำดีล ${best.num_transfers} ตัวได้ฟรี แต่ทุกดีลจะช้าไป 1 นัด`;
  } else if (free) {
    value = Math.max(0, late(free));
    note = "ถ้าเก็บไว้ จะได้ทำดีลเดิมช้าไป 1 นัด";
  } else {
    value = 0;
    note = "ไม่มีดีลที่ผ่านเงื่อนไข";
  }
  return { value, note };
}

// Item 12: Roll FT simulation — use a free transfer now vs save it for next GW
function renderRollSimBox(tr, pool, roll) {
  const box = $("#rollSimBox");
  if (!box) return;
  const free = pool.find((p) => p.hit_cost === 0) || null;
  const useNow = free ? Number(free.net_horizon_gain) : 0;
  const ftLeftNow = free ? free.remaining_ft_next_gw : tr.roll_ft_plan?.remaining_ft_next_gw ?? "-";
  const ftLeftRoll = tr.roll_ft_plan?.remaining_ft_next_gw ?? "-";
  const diff = roll.value - useNow;
  let verdict;
  if (useNow <= 0 && roll.value <= 0) verdict = "⚖️ ไม่มีดีลที่เพิ่มแต้ม — ดอง FT ได้โดยไม่เสียโอกาสสัปดาห์นี้";
  else if (diff > 0) verdict = `🏦 ดอง FT คุ้มกว่า (ประมาณการ +${diff.toFixed(1)} แต้ม)`;
  else verdict = `⚡ ใช้ FT ตอนนี้คุ้มกว่า (+${Math.abs(diff).toFixed(1)} แต้ม)`;
  box.innerHTML = `
    <div class="rs-head">
      <strong>🏦 Roll FT Simulation — เก็บ FT ไว้ GW ถัดไป</strong>
      <span class="muted">${roll.note}</span>
    </div>
    <div class="table-wrap">
      <table class="data-table compact tr-cmp-table">
        <thead><tr><th></th><th>ใช้ FT ตอนนี้${free ? "" : " (ไม่มีดีลฟรี)"}</th><th>ดอง FT ไว้ GW ถัดไป</th></tr></thead>
        <tbody>
          <tr><td>แต้มสุทธิ (GW นี้)</td><td>${fmtGain(useNow)}</td><td>${fmtGain(0)}</td></tr>
          <tr><td>FT คงเหลือหลังจบ GW นี้</td><td>${ftLeftNow} FT</td><td>${ftLeftRoll} FT</td></tr>
          <tr><td>ประมาณการค่า FT (GW ถัดไป)</td><td class="muted">-</td><td>${fmtGain(roll.value)}</td></tr>
          <tr><td><strong>รวมประมาณการ</strong></td><td><strong>${fmtGain(useNow)}</strong></td><td><strong>${fmtGain(roll.value)}</strong></td></tr>
        </tbody>
      </table>
    </div>
    <div class="rs-verdict">${verdict}</div>`;
}

// Item 9: replacement candidates for one chosen squad player, with "Affordable only" budget filter
function renderReplacementPanel(tr) {
  const box = $("#replacementBox");
  if (!box) return;
  const squad = tr.squad_table || [];
  if (!squad.length) {
    box.innerHTML = "";
    return;
  }
  if (!squad.some((p) => p.id === state.replOutId)) {
    state.replOutId = [...squad].sort((a, b) => a.horizon_xpts - b.horizon_xpts)[0].id;
  }
  const out = squad.find((p) => p.id === state.replOutId);
  const budget = Number(tr.bank) + Number(out.selling_cost);
  const squadIds = new Set(squad.map((p) => p.id));
  let cands = Object.values(tr.candidate_pool || {})
    .flat()
    .filter((c) => Number(c.pos) === Number(out.pos) && !squadIds.has(c.id) && !state.trBanned.includes(Number(c.id)));
  if (state.replAffordable) cands = cands.filter((c) => c.now_cost <= budget);
  cands = cands.sort((a, b) => b.horizon_xpts - a.horizon_xpts).slice(0, 8);

  const opts = [...squad]
    .sort((a, b) => a.pos - b.pos || a.web_name.localeCompare(b.web_name))
    .map((p) => `<option value="${p.id}" ${p.id === out.id ? "selected" : ""}>${p.pos_name} • ${p.web_name} (ขาย ${fmtCost(p.selling_cost)})</option>`)
    .join("");
  const rowsHtml = cands.length
    ? cands
        .map((c) => {
          const d = Number(c.horizon_xpts) - Number(out.horizon_xpts);
          const left = budget - c.now_cost;
          return `<tr>
            <td><span class="pos-pill pos-${c.pos}">${c.pos_name}</span> <strong>${c.web_name}</strong> <span class="muted">${c.team_short}</span> ${priceRiskBadge(c.id, "in")}</td>
            <td>${fmtCost(c.now_cost)}</td>
            <td class="${left < 0 ? "gain-neg" : "muted"}">${fmtCost(left)}</td>
            <td><strong>${Number(c.horizon_xpts).toFixed(1)}</strong></td>
            <td>${d >= 0 ? `<span class="gain-pos">+${d.toFixed(1)}</span>` : `<span class="gain-neg">${d.toFixed(1)}</span>`}</td>
            <td class="repl-actions">
              <button type="button" class="btn btn-primary btn-sm" data-repl-out="${out.id}" data-repl-sim-in="${c.id}">ลองดีลนี้</button>
              ${lockBanBtn(c.id, "in")}
            </td>
          </tr>`;
        })
        .join("")
    : `<tr><td colspan="6" class="muted">ไม่มีตัวแทนที่ผ่านเงื่อนไข${state.replAffordable ? " (ลองปิด Affordable only)" : ""}</td></tr>`;

  box.innerHTML = `
    <div class="repl-head">
      <strong>🔁 ตัวแทนแทนนักเตะที่เลือก (Replacement)</strong>
      <span class="muted">งบรวมถ้าขาย ${out.web_name}: ${fmtCost(budget)} (ITB ${fmtCost(tr.bank)} + ราคาขาย ${fmtCost(out.selling_cost)})</span>
    </div>
    <div class="repl-controls">
      <select id="replOutSelect" aria-label="เลือกนักเตะที่จะขาย">${opts}</select>
      <label class="checkbox-inline"><input type="checkbox" id="replAffordable" ${state.replAffordable ? "checked" : ""} /> Affordable only (งบพอซื้อ)</label>
      ${lockBanBtn(out.id, "out")}
      ${priceRiskBadge(out.id, "out")}
    </div>
    <div class="table-wrap">
      <table class="data-table compact">
        <thead><tr><th>ตัวแทน</th><th>ราคา</th><th>เงินเหลือ</th><th>xPts ${tr.horizon} GW</th><th>Δ vs ${out.web_name}</th><th></th></tr></thead>
        <tbody>${rowsHtml}</tbody>
      </table>
    </div>`;
}

// Lock/ban chips: click a chip to remove that entry (same toggle as the buttons)
function renderTrLockBar() {
  const bar = $("#trLockBar");
  if (!bar) return;
  if (!state.trLocked.length && !state.trBanned.length) {
    bar.classList.add("hidden");
    bar.innerHTML = "";
    return;
  }
  const nameOf = (id) => state.playersIndex.find((x) => Number(x.id) === id)?.web_name || `#${id}`;
  const chips = [
    ...state.trLocked.map((id) => `<button type="button" class="tr-lb-btn lock is-on" data-tr-lock="${id}" title="คลิกเพื่อเอาออกจากรายการล็อก">🔒 ${nameOf(id)} ×</button>`),
    ...state.trBanned.map((id) => `<button type="button" class="tr-lb-btn ban is-on" data-tr-ban="${id}" title="คลิกเพื่อเอาออกจากรายการแบน">🚫 ${nameOf(id)} ×</button>`),
  ].join("");
  bar.classList.remove("hidden");
  bar.innerHTML = `<span class="muted">Lock/Ban ที่ใช้กับคำแนะนำ:</span> ${chips} <button type="button" class="btn btn-ghost btn-sm" data-tr-clear="1">ล้างทั้งหมด</button>`;
}

function applyReplacementSim(outId, inId) {
  applyPlanToSandbox({ swaps: [{ out: { id: outId }, in: { id: inId } }] });
}

// Last GW of the season minus the next GW, +1 (how far "มองล่วงหน้า" can go)
function horizonMax() {
  const next = Number(state.transferData?.gws?.[0] || state.overview?.gw_ctx?.next_gw || 1);
  return Math.max(1, 39 - next);
}

// Three ways to play this GW, all scored by net xPts over the horizon (hits already deducted).
// Roll FT is an estimate: the gross gain of the best deal that currently needs a hit.
function trOptionList(tr, pool, roll) {
  const free = pool.find((p) => p.hit_cost === 0) || null;
  const hit = pool.find((p) => p.hit_cost > 0) || null;
  const nextFt = tr.roll_ft_plan?.remaining_ft_next_gw;
  return [
    { key: "free", label: free && free.ft_used > 1 ? `ใช้ ${free.ft_used} FT` : "ใช้ FT ฟรี", gain: free ? Number(free.net_horizon_gain) : null, plan: free, sub: free ? "ไม่เสียแต้ม" : "ไม่มีดีลที่ผ่านเงื่อนไข" },
    { key: "roll", label: "เก็บ FT", gain: Number(roll.value || 0), plan: null, sub: `สัปดาห์หน้ามี ${nextFt ?? "-"} FT • ประมาณการ` },
    { key: "hit", label: hit ? `ติดลบ -${hit.hit_cost}` : "ติดลบ", gain: hit ? Number(hit.net_horizon_gain) : null, plan: hit, sub: hit ? (hit.hit_verdict === "WORTH_HIT" ? "คุ้มที่จะติดลบ" : "ไม่คุ้มติดลบ") : "ไม่มีดีลที่ผ่านเงื่อนไข" },
  ];
}

function trSwapLinesHtml(plan) {
  return plan.swaps
    .map(
      (s) => `
      <div class="tr-swap">
        <span class="tr-swap-out"><span class="pos-pill pos-${s.out.pos}">${s.out.pos_name || ""}</span> <strong>${s.out.web_name}</strong> <span class="muted">${fmtCost(s.out.selling_cost)}</span> ${priceRiskBadge(s.out.id, "out")} ${lockBanBtn(s.out.id, "out")}</span>
        <span class="tr-swap-arrow" aria-hidden="true">➔</span>
        <span class="tr-swap-in"><span class="pos-pill pos-${s.in.pos}">${s.in.pos_name || ""}</span> <strong>${s.in.web_name}</strong> <span class="muted">${fmtCost(s.in.now_cost)}</span> ${priceRiskBadge(s.in.id, "in")} ${lockBanBtn(s.in.id, "in")}</span>
      </div>`
    )
    .join("");
}

function renderTrDecision(tr, pool, roll, nextGwLabel) {
  const hero = $("#trHero");
  const box = $("#trOptions");
  if (!hero || !box) return;
  const opts = trOptionList(tr, pool, roll);
  const scored = opts.filter((o) => o.gain !== null);
  const best = scored.length ? Math.max(...scored.map((o) => o.gain)) : 0;
  const winner = scored.find((o) => o.gain === best) || opts[1];
  let cur = opts.find((o) => o.key === state.trOption && o.gain !== null) || winner;
  state.trHeroPlan = cur.plan;

  const metric = (label, value, cls = "") => `<div class="tr-metric"><span>${label}</span><strong class="${cls}">${value}</strong></div>`;
  const gainCls = (v) => (v > 0 ? "gain-pos" : v < 0 ? "gain-neg" : "");
  let title;
  let body;
  let metrics;
  if (cur.key === "roll") {
    title = "เก็บ FT ไว้สัปดาห์หน้า";
    body = `<p class="muted tr-hero-note">ไม่เปลี่ยนตัวสัปดาห์นี้ • ${roll.note}</p>`;
    metrics = [
      metric(`ค่า FT ที่เก็บไว้ (ประมาณ)`, fmtGain(cur.gain), gainCls(cur.gain)),
      metric(nextGwLabel, fmtGain(0)),
      metric("เงินเหลือ", fmtCost(tr.bank)),
      metric("FT สัปดาห์หน้า", `${tr.roll_ft_plan?.remaining_ft_next_gw ?? "-"}`),
    ];
  } else {
    const p = cur.plan;
    const n = p.swaps.length;
    title = n === 1 ? `${cur.label}: ${p.swaps[0].out.web_name} ➔ ${p.swaps[0].in.web_name}` : `${cur.label}: เปลี่ยน ${n} ตัว`;
    body = `<div class="tr-swaps">${trSwapLinesHtml(p)}</div>`;
    metrics = [
      metric(`สุทธิ ${tr.horizon} GW${p.hit_cost ? ` (หัก -${p.hit_cost})` : ""}`, fmtGain(p.net_horizon_gain), gainCls(Number(p.net_horizon_gain))),
      metric(nextGwLabel, fmtGain(p.next_gw_gain), gainCls(Number(p.next_gw_gain))),
      metric("เงินหลังซื้อ", fmtCost(p.bank_after)),
      metric("FT สัปดาห์หน้า", `${p.remaining_ft_next_gw}`),
    ];
  }
  const isWin = cur === winner;
  hero.classList.toggle("is-winner", isWin);
  hero.innerHTML = `
    <div class="tr-hero-label">${isWin ? "✅ คำแนะนำสัปดาห์นี้" : "👀 ตัวเลือกที่กำลังดู"} <span class="muted">• มองล่วงหน้า ${tr.horizon} GW</span></div>
    <h2 class="tr-hero-title">${title}</h2>
    ${body}
    <div class="tr-metrics">${metrics.join("")}</div>
    ${cur.plan ? `<div class="tr-hero-actions"><button type="button" class="btn btn-secondary btn-sm" data-tr-hero-sim="1">🛠️ ลองใน Sandbox</button>${isWin ? "" : `<button type="button" class="btn btn-ghost btn-sm" data-tr-opt="${winner.key}">กลับไปดูตัวที่แนะนำ</button>`}</div>` : ""}`;

  box.innerHTML = opts
    .map((o) => {
      const cls = ["tr-opt", o === winner ? "is-winner" : "", o === cur ? "is-selected" : "", o.gain === null ? "is-empty" : ""].join(" ");
      return `<button type="button" class="${cls}" data-tr-opt="${o.key}" aria-pressed="${o === cur}" ${o.gain === null ? "disabled" : ""}>
        <span class="tr-opt-label">${o.label}${o === winner ? " • ดีที่สุด" : ""}</span>
        <strong class="tr-opt-gain ${o.gain === null ? "" : gainCls(o.gain)}">${o.gain === null ? "–" : fmtGain(o.gain)}</strong>
        <span class="tr-opt-sub">${o.sub}</span>
      </button>`;
    })
    .join("");
}

function renderTrStatus(tr, nextGwLabel) {
  const el = $("#trStats");
  if (!el) return;
  const stat = (label, value) => `<span class="tr-stat"><span>${label}</span><strong>${value}</strong></span>`;
  el.innerHTML = [
    stat("FT", tr.available_ft),
    stat("เงินเหลือ", fmtCost(tr.bank)),
    stat(`${nextGwLabel} ตั้งต้น`, tr.baseline.next_gw_xpts.toFixed(1)),
    stat(`รวม ${tr.horizon} GW`, tr.baseline.horizon_xpts.toFixed(1)),
  ].join("");
  const hz = $("#horizonInput");
  if (hz) {
    hz.max = String(horizonMax());
    if (document.activeElement !== hz) hz.value = String(state.horizon);
  }
}

function renderTrHistory() {
  const box = $("#trHistory");
  if (!box) return;
  const list = state.teamData?.manager?.transfer_history || [];
  box.innerHTML = list.length
    ? `<h3 style="margin:0 0 8px;">📜 เปลี่ยนตัวล่าสุด</h3><div class="tr-history">${list
        .slice(0, 8)
        .map((t) => `<div class="swap-line"><span class="muted">GW${t.gw}</span><span>${t.out_name} ➔ <strong>${t.in_name}</strong></span></div>`)
        .join("")}</div>`
    : `<span class="muted">ยังไม่มีประวัติการเปลี่ยนตัวในฤดูกาลนี้</span>`;
}

function rerenderTransfers() {
  if (state.transferData) renderTransfersTab(state.transferData);
}

function renderTransfersTab(tr = state.transferData) {
  if (!tr) return;
  $("#transfersEmptyState").classList.add("hidden");
  $("#transfersContent").classList.remove("hidden");

  const nextGw = tr.gws?.[0] || state.overview?.gw_ctx?.next_gw || "";
  const nextGwLabel = nextGw ? `GW${nextGw}` : "GW ถัดไป";
  const altTh = $("#altNextGwTh");
  if (altTh) altTh.textContent = nextGwLabel;

  if (state.trOptionData !== tr) {
    // new calculation → show the recommended option again
    state.trOptionData = tr;
    state.trOption = null;
  }
  renderTrStatus(tr, nextGwLabel);
  renderTrHistory();

  // Phase 2 (item 8): every deal is drawn from the lock/ban-filtered pool
  refreshTrPriceMap();
  if (!priceWatchCache.length && !trPriceFetchTried) {
    // Net-transfer data for the rise/fall badges comes from the Price Watch feed; fetch once, then re-render
    trPriceFetchTried = true;
    loadPriceWatch().then(() => rerenderTransfers());
  }
  const pool = trPlanPool(tr);
  const rollInfo = rollFtValue(tr, pool);
  renderTrLockBar();
  renderTrDecision(tr, pool, rollInfo, nextGwLabel);
  renderRollSimBox(tr, pool, rollInfo);

  // Top alternatives table
  const altBody = $("#altPlansTable tbody");
  const altList = pool.slice(0, 12);
  altBody.innerHTML = altList
    .map((p, idx) => {
      const dealStr = p.swaps
        .map(
          (s) =>
            `<span class="tr-deal-pair"><strong>${s.out.web_name}</strong> ${priceRiskBadge(s.out.id, "out")} ${lockBanBtn(s.out.id, "out")} ➔ <strong>${s.in.web_name}</strong> ${priceRiskBadge(s.in.id, "in")} ${lockBanBtn(s.in.id, "in")}</span>`
        )
        .join("");
      const hitStr = p.hit_cost > 0 ? `<span class="gain-neg">-${p.hit_cost}</span>` : `${p.ft_used} FT`;
      return `
        <tr>
          <td><strong>${dealStr}</strong></td>
          <td>${hitStr}</td>
          <td>${fmtCost(p.bank_after)}</td>
          <td>${fmtGain(p.next_gw_gain)}</td>
          <td><strong>${fmtGain(p.net_horizon_gain)}</strong></td>
          <td><button class="btn btn-ghost btn-sm alt-sim-btn" data-alt-idx="${idx}">ลองดีลนี้</button></td>
        </tr>`;
    })
    .join("") || `<tr><td colspan="6" class="muted">ไม่มีดีลที่ผ่านเงื่อนไข Lock/Ban</td></tr>`;

  $$(".alt-sim-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const p = altList[Number(btn.dataset.altIdx)];
      if (p) applyPlanToSandbox(p);
    });
  });

  renderReplacementPanel(tr);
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

// Sandbox rule check + one-click repair (budget, 3-per-club, same-position swaps).
// Shared by the banner and by "Load into Sandbox" so a plan can never land in an illegal state.
function sandboxSnapshot(swaps) {
  const tr = state.transferData;
  const empty = { valid: true, bank: 0, overClubIds: [], clubCounts: {}, numTrades: 0, sell: 0, buy: 0 };
  if (!tr?.squad_table) return empty;
  const list = Array.isArray(swaps) ? swaps : [];
  const idxMap = new Map(state.playersIndex.map((p) => [Number(p.id), p]));
  const squadById = new Map(tr.squad_table.map((p) => [Number(p.id), p]));
  const outSet = new Set(list.map((s) => Number(s.out_id)));
  let sell = 0;
  let buy = 0;
  list.forEach((s) => {
    sell += Number(squadById.get(Number(s.out_id))?.selling_cost || 0);
    buy += Number(idxMap.get(Number(s.in_id))?.now_cost || 0);
  });
  const clubCounts = {};
  tr.squad_table.forEach((p) => {
    if (outSet.has(Number(p.id))) return;
    clubCounts[p.team_id] = (clubCounts[p.team_id] || 0) + 1;
  });
  list.forEach((s) => {
    const inP = idxMap.get(Number(s.in_id));
    if (inP) clubCounts[inP.team_id] = (clubCounts[inP.team_id] || 0) + 1;
  });
  const overClubIds = Object.keys(clubCounts)
    .filter((id) => clubCounts[id] > 3)
    .map(Number);
  const bank = Number(tr.bank || 0) + sell - buy;
  return { valid: bank >= 0 && overClubIds.length === 0, bank, overClubIds, clubCounts, numTrades: list.length, sell, buy };
}

// Greedy repair: break the offending club / overspend by swapping the weakest incoming
// player for the best legal + affordable alternative in the same position; drop it if none.
function repairSandboxSwaps(swaps) {
  const tr = state.transferData;
  if (!tr?.squad_table) return { swaps: [], replaced: 0, dropped: 0, valid: false };
  const idxMap = new Map(state.playersIndex.map((p) => [Number(p.id), p]));
  const squadById = new Map(tr.squad_table.map((p) => [Number(p.id), p]));
  const squadIds = new Set(tr.squad_table.map((p) => Number(p.id)));
  let cur = (Array.isArray(swaps) ? swaps : []).map((s) => ({ out_id: Number(s.out_id), in_id: Number(s.in_id) }));
  const gainOf = (s) =>
    Number(idxMap.get(Number(s.in_id))?.horizon_xpts || 0) - Number(squadById.get(Number(s.out_id))?.horizon_xpts || 0);
  let replaced = 0;
  let dropped = 0;

  for (let guard = 0; guard < 40; guard++) {
    const snap = sandboxSnapshot(cur);
    if (snap.valid) break;
    let target = null;
    if (snap.overClubIds.length) {
      const worst = [...snap.overClubIds].sort((a, b) => (snap.clubCounts[b] || 0) - (snap.clubCounts[a] || 0))[0];
      const inWorst = cur.filter((s) => Number(idxMap.get(Number(s.in_id))?.team_id) === worst);
      target = (inWorst.length ? [...inWorst].sort((a, b) => gainOf(a) - gainOf(b))[0] : null);
    }
    if (!target) target = [...cur].sort((a, b) => gainOf(a) - gainOf(b))[0] || null;
    if (!target) break;

    const outP = squadById.get(Number(target.out_id));
    if (!outP) {
      cur = cur.filter((s) => s !== target);
      dropped++;
      continue;
    }
    const rest = cur.filter((s) => s !== target);
    const restSnap = sandboxSnapshot(rest);
    // Removing the target gives back its sale money too.
    const budgetForIn = restSnap.bank + Number(outP.selling_cost || 0);
    const clubsForIn = { ...restSnap.clubCounts };
    clubsForIn[outP.team_id] = (clubsForIn[outP.team_id] || 0) + 1;
    const taken = new Set([...squadIds, ...cur.map((s) => Number(s.in_id))]);

    const candidate = state.playersIndex
      .filter((p) => Number(p.pos) === Number(outP.pos))
      .filter((p) => !taken.has(Number(p.id)))
      .filter((p) => !(state.trBanned || []).includes(Number(p.id)))
      .filter((p) => Number(p.now_cost || 0) <= budgetForIn)
      .filter((p) => (clubsForIn[Number(p.team_id)] || 0) < 3)
      .sort((a, b) => Number(b.horizon_xpts || 0) - Number(a.horizon_xpts || 0))[0];

    if (candidate) {
      cur = cur.map((s) => (s === target ? { out_id: target.out_id, in_id: Number(candidate.id) } : s));
      replaced++;
    } else {
      cur = rest;
      dropped++;
    }
  }

  return { swaps: cur, replaced, dropped, valid: sandboxSnapshot(cur).valid };
}

function fixSandboxRules() {
  if (!state.transferData) return;
  const before = sandboxSnapshot(state.sandboxSwaps);
  if (before.valid) {
    showQuickToast("Sandbox ถูกกติกาอยู่แล้ว ไม่ต้องแก้");
    return;
  }
  const fixed = repairSandboxSwaps(state.sandboxSwaps);
  if (!fixed.swaps.length) {
    showQuickToast("แก้ไม่ได้อัตโนมัติ: ไม่มีตัวแทนที่พอดีงบและโควตาสโมสร ลองเลือกเองครับ");
    return;
  }
  state.sandboxSwaps = fixed.swaps;
  state.sandboxOutIds = fixed.swaps.map((s) => s.out_id);
  renderSandbox();
  const parts = [];
  if (fixed.replaced) parts.push(`เปลี่ยนตัวเข้า ${fixed.replaced} คน`);
  if (fixed.dropped) parts.push(`ตัดดีลที่ทำไม่ได้ ${fixed.dropped} ดีล`);
  showQuickToast(
    fixed.valid
      ? `แก้ให้ถูกกติกาแล้ว: ${parts.join(" • ")}`
      : `ยังไม่ผ่านทั้งชุด (${parts.join(" • ") || "ไม่มีอะไรให้แก้"}) ลองเลือกตัวใหม่ครับ`
  );
}

function renderSandbox() {
  const tr = state.transferData;
  if (!tr) return;
  $(".sandbox-grid")?.classList.remove("hidden");

  const squadMap = new Map(tr.squad_table.map((p) => [p.id, p]));
  const idxMap = new Map(state.playersIndex.map((p) => [p.id, p]));
  const outSet = new Set(state.sandboxOutIds);
  // F8: both sides sum the same horizon_xpts field; say so in the headers
  const sbHLabel = `xPts รวม ${tr.horizon ?? state.horizon} GW`;
  document.querySelector("#sandboxSquadTable thead th:nth-child(5)")?.replaceChildren(sbHLabel);
  document.querySelector("#sandboxCandTable thead th:nth-child(3)")?.replaceChildren(sbHLabel);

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
          <td><strong>${p.web_name}</strong> <span class="muted">${p.team_short}</span> ${priceRiskBadge(p.id, "out")}${subLine}</td>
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
  const rules = sandboxSnapshot(state.sandboxSwaps);
  const rulesBroken = state.sandboxSwaps.length > 0 && !rules.valid;

  $("#sandboxBanner").innerHTML = `
    <div class="sandbox-metrics">
      <span>เงินเหลือจริง: <strong class="${availBudget < 0 ? "gain-neg" : "gain-pos"}">${fmtCost(availBudget)}</strong></span>
      <span>โควตา: <strong>${Math.min(numTrades, tr.available_ft)} FT ${hitCost > 0 ? `(<span class="gain-neg">-${hitCost}</span>)` : "(ฟรี)"}</strong></span>
      <span>สโมสร: <strong class="${overClub ? "gain-neg" : "gain-pos"}">${overClub ? "เกิน 3 คน!" : "ผ่าน"}</strong></span>
    </div>
    <div style="display:flex;gap:8px;flex-wrap:wrap;">
      ${rulesBroken ? `<button id="sandboxFixBtn" class="btn btn-primary btn-sm" type="button" title="ปรับดีลชุดนี้ให้ไม่ติดลบงบ และไม่เกิน 3 คนต่อสโมสร อัตโนมัติ">🛠️ แก้ให้ถูกกติกา</button>` : ""}
      <button id="runSandboxBtn" class="btn btn-primary btn-sm" ${numTrades === 0 ? "disabled" : ""}>คำนวณผลจำลอง</button>
    </div>
  `;

  $("#sandboxFixBtn")?.addEventListener("click", fixSandboxRules);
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
    .filter((p) => !state.trBanned.includes(Number(p.id)))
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
          <td><span class="pos-pill pos-${p.pos}">${p.pos_name}</span> <strong>${p.web_name}</strong> <span class="muted">${p.team_short}</span> ${priceRiskBadge(p.id, "in")}</td>
          <td>${fmtCost(p.now_cost)}</td>
          <td><strong>${p.horizon_xpts.toFixed(1)}</strong></td>
          <td class="muted">${fxStr}</td>
          <td class="repl-actions">
            <button class="btn btn-primary btn-sm sb-pick-in" data-id="${p.id}" data-pos="${p.pos}" ${!canAssign ? "disabled title='กด [ขายออก] ตำแหน่งเดียวกันทางซ้ายก่อน'" : ""}>เลือกเข้า</button>
            ${lockBanBtn(p.id, "in")}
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
    box.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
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

/* Item 10: Wildcard / Free Hit presets. They only add to the optimizer's excluded_ids for the request;
   the user's own Lock/Exclude lists are not modified. */
const WC_PRESETS = {
  differential: { label: "Differential", hint: "ตัด EO ≥ 15% (เน้นนักเตะที่คนถือน้อย)" },
  template: { label: "Template", hint: "ตัด EO < 15% (เน้นนักเตะยอดนิยม)" },
  easy5: { label: "Easy 5-GW", hint: "ตัดทีมที่ FDR เฉลี่ย 5 นัดแรก > 2.5" },
};

function wcPresetExcludedIds() {
  const key = state.wcPreset;
  if (!key) return [];
  const lockedSet = new Set(state.wcLocked.map((x) => Number(x.id)));
  let test;
  if (key === "differential") test = (p) => Number(p.selected_by_percent || 0) >= 15;
  else if (key === "template") test = (p) => Number(p.selected_by_percent || 0) < 15;
  else if (key === "easy5") {
    const ease = fixtureEaseByTeam(state.fixturesData, 5); // ease = 6 - avg FDR → avgFDR > 2.5 ⇔ ease < 3.5
    if (!ease.size) return [];
    test = (p) => {
      const e = ease.get(Number(p.team_id));
      return e !== undefined && e < 3.5;
    };
  } else return [];
  return (state.playersIndex || [])
    .filter((p) => test(p) && !lockedSet.has(Number(p.id)))
    .map((p) => Number(p.id));
}

function renderWcPresetUi() {
  $$("[data-wc-preset]").forEach((b) => b.classList.toggle("is-active", b.dataset.wcPreset === state.wcPreset));
  const status = $("#wcPresetStatus");
  if (!status) return;
  if (!state.wcPreset) {
    status.textContent = "ไม่มีธีม — ใช้เฉพาะ Lock/ตัดออกที่ตั้งเอง";
    return;
  }
  const cfg = WC_PRESETS[state.wcPreset];
  const n = wcPresetExcludedIds().length;
  const noFixtures = state.wcPreset === "easy5" && !state.fixturesData;
  status.textContent = noFixtures
    ? `${cfg.label}: ยังไม่มีข้อมูลโปรแกรม (โหลดทีมก่อน)`
    : `${cfg.label}: ${cfg.hint} • ตัดออก ${n} คนในคำขอนี้`;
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
      excluded_ids: [...new Set([...state.wcExcluded.map((x) => x.id), ...wcPresetExcludedIds()])],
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
      <div class="muted" style="margin-bottom:8px;">รวม ${(res.gw_breakdown || []).length || 5} สัปดาห์: <strong style="color:var(--text)">${res.horizon_xpts.toFixed(1)} แต้ม</strong></div>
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
    showError(`จัดทีมไม่สำเร็จ: ${err.message || "เกิดข้อผิดพลาด"}`);
  } finally {
    hideLoading();
  }
}

/* ==================== WILDCARD / FREE HIT MODE SWITCH ==================== */

// Squad sell value + bank in tenths (the budget a WC/FH can actually spend); null without a team
function teamBudgetTenths() {
  const mgr = state.teamData?.manager;
  if (!mgr) return null;
  const v = Number(mgr.total_sellable_value || 0) + Number(mgr.bank || 0);
  return v > 0 ? v : null;
}

function syncWcModeUi() {
  const mode = $("#wcModeSelect")?.value || "wildcard";
  $$("[data-wcx-mode]").forEach((b) => {
    const on = b.dataset.wcxMode === mode;
    b.classList.toggle("is-active", on);
    b.setAttribute("aria-pressed", String(on));
  });
  const run = $("#runWcBtn");
  if (run) run.textContent = mode === "freehit" ? "⚡ จัดทีม Free Hit" : "⚡ จัดทีม Wildcard";
  updateWcSummary();
}

function updateWcSummary() {
  const el = $("#wcxSummary");
  if (!el) return;
  const mode = $("#wcModeSelect")?.value === "freehit" ? "Free Hit • คิดแต้มนัดเดียว" : "Wildcard • คิดแต้ม 5 นัด";
  const gw = $("#wcTargetGwSelect")?.value;
  const budget = parseFloat($("#wcBudgetInput")?.value || "0");
  el.textContent = `${mode}${gw ? ` • เริ่ม GW${gw}` : ""} • งบ £${Number.isFinite(budget) ? budget.toFixed(1) : "-"}m`;
}

function setWcMode(mode) {
  const sel = $("#wcModeSelect");
  if (!sel || sel.value === mode) return syncWcModeUi();
  sel.value = mode;
  if (mode === "freehit") {
    // Free Hit is played on the next GW with the money you actually have
    const b = teamBudgetTenths();
    if (b) $("#wcBudgetInput").value = (b / 10).toFixed(1);
    const gwSel = $("#wcTargetGwSelect");
    if (gwSel?.options.length) gwSel.value = gwSel.options[0].value;
  }
  sel.dispatchEvent(new Event("change"));
  syncWcModeUi();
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

// Phase 3 item 18: "My Squad Only" toggle for the price watch card
let priceSquadOnly = false;
let priceWatchActionsBound = false;

function mySquadIdSet() {
  const lu = state.teamData?.lineup;
  const ids = [...(lu?.starters || []), ...(lu?.bench || [])].map((p) => Number(p.id));
  (state.transferData?.squad_table || []).forEach((p) => ids.push(Number(p.id)));
  return new Set(ids);
}

function syncPriceSquadBtn(hasSquad) {
  const btn = $("#priceSquadOnlyBtn");
  if (!btn) return;
  btn.classList.toggle("btn-primary", priceSquadOnly);
  btn.classList.toggle("btn-secondary", !priceSquadOnly);
  btn.setAttribute("aria-pressed", String(priceSquadOnly));
  btn.title = hasSquad
    ? "แสดงเฉพาะนักเตะในทีมของคุณ"
    : "ยังไม่ได้โหลดทีม — กรอก Team ID แล้วโหลดทีมก่อนใช้ตัวกรองนี้";
}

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
  el.innerHTML = `<span>📅 ฤดูกาลนี้: เปลี่ยนราคาแล้ว <strong>${changed.length}</strong> คน (<span class="gain-pos">↑${up}</span> / <span class="gain-neg">↓${down}</span>) • ยอดสุทธิ <strong class="${netTenths >= 0 ? "gain-pos" : "gain-neg"}">${netTenths > 0 ? "+" : ""}${(netTenths / 10).toFixed(1)}m</strong></span>`;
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
}

function renderPriceWatch() {
  const body = $("#priceWatchBody");
  if (!body) return;
  const squadIds = mySquadIdSet();
  const hasSquad = squadIds.size > 0;
  syncPriceSquadBtn(hasSquad);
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
  const rows = scoped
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

  const itemHtml = (r, dir) => {
    const starred = watchSet.has(r.id);
    return `
    <div class="price-row">
      <div class="price-main">
        <div><button class="btn-ghost" data-act="watch" data-id="${r.id}" type="button" title="เก็บเข้า Watchlist" style="border:none;background:none;cursor:pointer;padding:0 4px 0 0;font-size:14px;">${starred ? "⭐" : "☆"}</button><span class="pos-pill pos-${r.pos}">${r.pos_name}</span> <strong>${r.web_name}</strong> <span class="muted">${r.team_short} • ${fmtCost(r.now_cost)}${squadIds.has(r.id) ? " • ⭐ ในทีม" : ""}</span>${availabilityBadgeHtml(availabilityIndex?.get(r.id))}</div>
        <div class="price-bar ${dir}"><span style="width:${meterPct(r.net)}%"></span></div>
      </div>
      <div class="price-side">
        <strong class="${dir === "up" ? "gain-pos" : "gain-neg"}">${r.net > 0 ? "+" : ""}${(r.net / 1000).toFixed(1)}k</strong>
        <span class="muted" style="font-size:10.5px;">EO ${r.eo.toFixed(1)}% • เสี่ยง${r.level}</span>
        <button class="btn btn-secondary btn-sm" data-act="cmp" data-id="${r.id}" type="button" title="เทียบ 1v1">⚔️ 1v1</button>
      </div>
    </div>`;
  };

  body.innerHTML = `
    <div class="price-col">
      <div class="price-head up">📈 ใกล้ขึ้นราคา (${rising.length})</div>
      ${rising.map((r) => itemHtml(r, "up")).join("") || `<span class="muted">ไม่มียอดย้ายเข้าที่สูงพอ</span>`}
    </div>
    <div class="price-col">
      <div class="price-head down">📉 ใกล้ลงราคา (${falling.length})</div>
      ${falling.map((r) => itemHtml(r, "down")).join("") || `<span class="muted">ไม่มียอดย้ายออกที่สูงพอ</span>`}
    </div>
    ${
      priceSquadOnly && !rising.length && !falling.length
        ? `<div style="grid-column:1/-1;"><button class="btn btn-secondary btn-sm" type="button" data-reset-filters="price">🔄 ล้างตัวกรอง</button></div>`
        : ""
    }`;
}

// Phase 3 item 14: quick 1v1 — 1st pick fills slot 1; 2nd pick fills slot 2 and runs the comparison
function quickComparePick(id) {
  const p = (state.playersIndex || []).find((x) => Number(x.id) === Number(id));
  if (!p) {
    showQuickToast("ยังไม่ได้โหลดรายชื่อนักเตะ กรุณาลองใหม่");
    return;
  }
  const s1 = $("#cmpSearch1");
  const s2 = $("#cmpSearch2");
  if (!s1 || !s2) return;
  const label = `${p.web_name} (${p.team_short}) - ${fmtCost(p.now_cost)} [#${p.id}]`;
  const id1 = parseDatalistPlayerId(s1.value);
  if (!id1 || s2.value) {
    s1.value = label;
    s2.value = "";
    showQuickToast(`1v1: ${p.web_name} เป็นคนที่ 1 แล้ว • กด ⚔️ ที่นักเตะอีกคนเพื่อเทียบ`);
    return;
  }
  if (id1 === Number(p.id)) {
    showQuickToast("กรุณาเลือกนักเตะคนละคนครับ");
    return;
  }
  s2.value = label;
  switchToTab("scout");
  runCompare();
  $("#fx-sub-compare")?.scrollIntoView({ behavior: "smooth", block: "start" });
}

// Small non-blocking status message (bottom of screen)
function showQuickToast(msg) {
  let t = $("#quickToast");
  if (!t) {
    t = document.createElement("div");
    t.id = "quickToast";
    t.className = "quick-toast";
    t.setAttribute("role", "status");
    document.body.appendChild(t);
  }
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(t._hideTimer);
  t._hideTimer = setTimeout(() => t.classList.remove("show"), 2800);
}

/* ==================== PLAYER DETAIL: FIELD FALLBACKS ==================== */
// /api/team lineup cards carry rolling/xpts/fixture/cs_prob, but not form or fixtures beyond 5.
// /api/players supplies form + rolling; /api/fixtures (team matrix) supplies 6 GWs + per-fixture CS%.
// Both are fetched once, lazily, and cached.
let playerListCache = null; // Map<player id, row from /api/players>
let playerListPromise = null;
let fixtureMatrixCache = null;
let fixtureMatrixPromise = null;

function ensurePlayerListCache() {
  if (playerListCache) return Promise.resolve(playerListCache);
  if (!playerListPromise) {
    playerListPromise = apiGet(`/api/players?sort=horizon&limit=800&mw=${encodeURIComponent(getModelWeightsParam())}`)
      .then((res) => {
        playerListCache = new Map((res.players || []).map((r) => [Number(r.id), r]));
        return playerListCache;
      })
      .catch(() => {
        playerListPromise = null;
        return new Map();
      });
  }
  return playerListPromise;
}

function ensureFixtureMatrix() {
  if (state.fixturesData?.teams?.length) return Promise.resolve(state.fixturesData);
  if (fixtureMatrixCache) return Promise.resolve(fixtureMatrixCache);
  if (!fixtureMatrixPromise) {
    fixtureMatrixPromise = apiGet("/api/fixtures?horizon=6")
      .then((res) => {
        fixtureMatrixCache = res;
        return res;
      })
      .catch(() => {
        fixtureMatrixPromise = null;
        return null;
      });
  }
  return fixtureMatrixPromise;
}

const numOrNull = (v) => (v === undefined || v === null || v === "" || Number.isNaN(Number(v)) ? null : Number(v));
const firstNum = (...vals) => vals.map(numOrNull).find((v) => v !== null) ?? null;

// Pure: resolves every modal stat from the best available source (sync; uses whatever is cached right now)
function playerDetailExtras(p, liveRow) {
  const row = playerListCache?.get(Number(p.id)) || null;
  const matrix = state.fixturesData?.teams?.length ? state.fixturesData : fixtureMatrixCache;
  const teamRow = (matrix?.teams || []).find((t) => Number(t.team_id ?? t.id) === Number(p.team_id));
  const rolling = p.rolling || row?.rolling || {};
  const sampled = Number(rolling.matches_sampled || 0);

  const cellFx = (teamRow?.cells || []).slice(0, 6).map((c) => {
    const csVals = (Array.isArray(c.fixtures) ? c.fixtures : [])
      .map((f) => numOrNull(f.cs_prob))
      .filter((v) => v !== null);
    return {
      label: c.is_blank ? "BLANK" : c.label || "-",
      fdr: c.is_blank ? 5 : numOrNull(Number(p.pos) <= 2 ? c.defensive_fdr : c.attacking_fdr) ?? 3,
      is_blank: !!c.is_blank,
      cs: !c.is_blank && csVals.length ? (csVals.reduce((s, v) => s + v, 0) / csVals.length) * 100 : null,
    };
  });

  // Longest list wins: lineup (5) vs /api/players (5) vs team matrix (6)
  const fixtures = [
    Array.isArray(p.upcoming_fixtures) ? p.upcoming_fixtures : [],
    Array.isArray(row?.upcoming_fixtures) ? row.upcoming_fixtures : [],
    cellFx,
  ].reduce((best, cur) => (cur.length > best.length ? cur : best), []);

  const nextRaw = p.fixture || p.next_fixture;
  const nextFx = (typeof nextRaw === "string" ? nextRaw : nextRaw?.label) || fixtures[0]?.label || "-";

  // Backend cs_prob is 0 when unknown, so only trust it when > 0; otherwise use the team matrix
  const csBackend = firstNum(p.cs_prob, row?.cs_prob);
  const csVal = csBackend !== null && csBackend > 0 ? csBackend : cellFx[0]?.cs ?? null;
  const cs = cellFx[0]?.is_blank ? "ไม่มีนัด" : csVal === null ? "-" : `${Math.round(csVal)}%`;

  const formNum = firstNum(p.form, row?.form);
  const form = formNum === null ? "-" : formNum.toFixed(1);

  const ppg = firstNum(p.points_per_game, row?.points_per_game, rolling.rolling_pts_pg);
  const avgPts = ppg === null ? "-" : `${ppg.toFixed(2)}${sampled ? ` (${sampled} นัดล่าสุด)` : ""}`;

  const totalMins = firstNum(p.minutes, row?.minutes);
  const minParts = [];
  if (totalMins !== null) minParts.push(`รวม ${totalMins}'`);
  else if (sampled > 0) minParts.push(`เฉลี่ย ${Number(rolling.rolling_mins_avg || 0).toFixed(0)}'/นัด (${sampled} นัดล่าสุด)`);
  if (liveRow) minParts.push(`GW นี้ ${Number(liveRow.minutes || 0)}'`);
  const minutes = minParts.join(" • ") || (Number(p.xmins || 0) > 0 ? `xMin ${Math.round(Number(p.xmins))}' (คาดการณ์)` : "-");

  const fixturesHtml =
    fixtures
      .slice(0, 6)
      .map((f) => `<span class="node-fx ${fdrClass(f.fdr, f.is_blank)}" style="font-size:10.5px;">${f.label || "-"}</span>`)
      .join("") || "-";

  return { nextFx, cs, form, avgPts, minutes, fixturesHtml };
}

// DOM: writes resolved values into the already-rendered player detail modal
// "Why this pick" — components come from /api/players|/api/optimize-squad `explain`,
// built from the exact model_weights the backend used; they sum to next-GW xPts.
function explainBlockHtml(p) {
  const ex = p?.explain;
  const comps = Array.isArray(ex?.components) ? ex.components : [];
  if (!comps.length) return "";
  const total = Number(p.xpts ?? ex.total ?? 0);
  const exTotal = Number(ex.total ?? total);
  const totalNote = Math.abs(exTotal - total) > 0.05 ? `<div style="margin-top:4px;color:#b45309;">ผลรวมองค์ประกอบ ${exTotal.toFixed(2)} ต่างจากค่าบนการ์ด ${total.toFixed(2)} (ค่าการ์ดรวมการปรับ xMin ล่าสุด)</div>` : "";
  const maxAbs = Math.max(0.01, ...comps.map((c) => Math.abs(Number(c.value) || 0)));
  const rows = comps
    .map((c) => {
      const v = Number(c.value) || 0;
      const isBase = c.key === "base";
      const c2 = isBase ? "#64748b" : v > 0.004 ? "#059669" : v < -0.004 ? "#dc2626" : "#94a3b8";
      const w = Math.round((Math.abs(v) / maxAbs) * 100);
      const sign = isBase ? "" : v >= 0 ? "+" : "";
      const weightTxt = c.weight == null ? "—" : `${Number(c.weight).toFixed(0)}%`;
      return `<div style="display:flex;align-items:center;gap:7px;padding:3px 0;">
        <span style="width:120px;flex:none;color:var(--muted,#64748b);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${c.label || c.key}</span>
        <span style="width:34px;flex:none;text-align:right;font-size:10.5px;color:#94a3b8;font-weight:700;">${weightTxt}</span>
        <span style="flex:1;height:7px;background:rgba(148,163,184,0.18);border-radius:99px;overflow:hidden;"><span style="display:block;height:100%;width:${w}%;background:${c2};"></span></span>
        <strong style="width:44px;flex:none;text-align:right;color:${c2};">${sign}${v.toFixed(2)}</strong>
      </div>`;
    })
    .join("");
  const flags = totalNote + (ex.flags || []).map((f) => `<div style="margin-top:4px;color:#b45309;">⚠️ ${f}</div>`).join("");
  return `
    <div style="background:var(--surface-2,rgba(148,163,184,0.12));border-radius:10px;padding:9px 11px;font-size:12px;">
      <div style="display:flex;justify-content:space-between;gap:8px;font-weight:900;margin-bottom:6px;">
        <span>🧭 ทำไมได้ ${total.toFixed(1)} xPts</span>
        <span style="color:var(--muted,#94a3b8);font-weight:700;font-size:11.5px;">= ${total.toFixed(2)}</span>
      </div>
      <div style="font-size:11.5px;color:var(--muted,#64748b);margin-bottom:4px;">${ex.headline || ""}</div>
      ${rows}
      <div style="display:flex;justify-content:space-between;margin-top:6px;padding-top:5px;border-top:1px dashed rgba(148,163,184,0.25);font-weight:800;">
        <span>รวมตามน้ำหนักโมเดล</span><span>${total.toFixed(2)} xPts</span>
      </div>
      ${flags}
      <div style="margin-top:5px;color:var(--muted,#94a3b8);font-size:11px;">คอลัมน์ % คือน้ำหนักที่คุณตั้งไว้ และตัวเลขท้ายแถวคือแต้มที่น้ำหนักนั้นเพิ่ม/ลดจากพื้นฐานของโมเดล</div>
    </div>`;
}

function paintPlayerDetailExtras(p, liveRow) {
  const ex = playerDetailExtras(p, liveRow);
  const setText = (id, v) => {
    const el = document.getElementById(id);
    if (el) el.textContent = v;
  };
  setText("pdNextFx", ex.nextFx);
  setText("pdCs", ex.cs);
  setText("pdForm", ex.form);
  setText("pdAvgPts", ex.avgPts);
  setText("pdMinutes", ex.minutes);
  const fxEl = document.getElementById("pdFixtures");
  if (fxEl) fxEl.innerHTML = ex.fixturesHtml;
}

/* ==================== SHARE IMAGE: DELIVERY ==================== */
function canvasToPngBlob(canvas) {
  return new Promise((resolve, reject) => {
    if (!canvas || typeof canvas.toBlob !== "function") {
      reject(new Error("เบราว์เซอร์ไม่รองรับการสร้างไฟล์ PNG"));
      return;
    }
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("สร้างไฟล์ PNG ไม่สำเร็จ"))), "image/png");
  });
}

// Opens a preview modal (#sharePreviewModal) showing the generated PNG.
// Actions: download PNG, share (only when the browser can share files), close.
// Closing (button, backdrop, Escape) removes the modal and revokes the object URL.
// Resolves with "previewed" once the modal is closed.
function deliverShareImage(blob, filename) {
  return new Promise((resolve) => {
    document.getElementById("sharePreviewModal")?.classList.add("hidden");
    document.getElementById("sharePreviewOverlay")?.remove();

    const url = URL.createObjectURL(blob);
    let closed = false;

    const canShareFile = (() => {
      try {
        return (
          typeof File === "function" &&
          !!navigator.canShare &&
          navigator.canShare({ files: [new File([blob], filename, { type: "image/png" })] })
        );
      } catch {
        return false;
      }
    })();

    const overlay = document.createElement("div");
    overlay.id = "sharePreviewOverlay";
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    overlay.setAttribute("aria-label", "พรีวิวรูปแชร์ทีม");
    overlay.style.cssText =
      "position:fixed;inset:0;z-index:10000;display:flex;align-items:center;justify-content:center;padding:16px;box-sizing:border-box;background:rgba(15,23,42,0.72);";

    const card = document.createElement("div");
    card.style.cssText =
      "position:relative;width:100%;max-width:480px;max-height:100%;overflow:auto;box-sizing:border-box;padding:16px;border-radius:16px;background:#ffffff;color:#0f172a;display:flex;flex-direction:column;gap:12px;box-shadow:0 20px 50px rgba(0,0,0,0.35);";

    const header = document.createElement("div");
    header.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:8px;";

    const title = document.createElement("strong");
    title.textContent = "พรีวิวรูปแชร์ทีม";
    title.style.cssText = "font-size:16px;";

    const closeX = document.createElement("button");
    closeX.type = "button";
    closeX.setAttribute("aria-label", "ปิด");
    closeX.textContent = "✕";
    closeX.style.cssText =
      "border:none;background:#f1f5f9;color:#0f172a;width:32px;height:32px;border-radius:8px;font-size:16px;cursor:pointer;";

    header.append(title, closeX);

    const img = document.createElement("img");
    img.src = url;
    img.alt = filename;
    img.style.cssText =
      "display:block;max-width:100%;max-height:68vh;object-fit:contain;border-radius:10px;margin:0 auto;";

    const actions = document.createElement("div");
    actions.style.cssText = "display:flex;flex-wrap:wrap;justify-content:flex-end;gap:8px;";

    const btnStyle =
      "border:none;padding:10px 14px;border-radius:10px;font-size:14px;cursor:pointer;background:#e2e8f0;color:#0f172a;";
    const btnPrimaryStyle =
      "border:none;padding:10px 14px;border-radius:10px;font-size:14px;cursor:pointer;background:#2563eb;color:#ffffff;";

    const downloadFile = () => {
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      a.rel = "noopener";
      document.body.appendChild(a);
      a.click();
      a.remove();
    };

    const downloadBtn = document.createElement("button");
    downloadBtn.type = "button";
    downloadBtn.textContent = "💾 ดาวน์โหลด PNG";
    downloadBtn.style.cssText = btnPrimaryStyle;
    downloadBtn.addEventListener("click", downloadFile);
    actions.append(downloadBtn);

    if (canShareFile) {
      const shareBtn = document.createElement("button");
      shareBtn.type = "button";
      shareBtn.textContent = "📤 แชร์";
      shareBtn.style.cssText = btnPrimaryStyle;
      shareBtn.addEventListener("click", async () => {
        try {
          const file = new File([blob], filename, { type: "image/png" });
          await navigator.share({ files: [file], title: filename });
        } catch (err) {
          if (err?.name !== "AbortError") {
            console.warn("share failed, falling back to download:", err);
            downloadFile();
          }
        }
      });
      actions.append(shareBtn);
    }

    const doneBtn = document.createElement("button");
    doneBtn.type = "button";
    doneBtn.textContent = "ปิด";
    doneBtn.style.cssText = btnStyle;
    actions.append(doneBtn);

    card.append(header, img, actions);
    overlay.append(card);

    const onKeyDown = (e) => {
      if (e.key === "Escape") close();
    };

    function close() {
      if (closed) return;
      closed = true;
      document.removeEventListener("keydown", onKeyDown);
      overlay.remove();
      URL.revokeObjectURL(url);
      resolve("previewed");
    }

    closeX.addEventListener("click", close);
    doneBtn.addEventListener("click", close);
    overlay.addEventListener("click", (e) => {
      if (e.target === overlay) close();
    });
    document.addEventListener("keydown", onKeyDown);

    document.body.appendChild(overlay);
    downloadBtn.focus();
  });
}

/* ==================== TAB 4: FIXTURES, COMPARE & SCOUT ==================== */

// FDR table + 1v1 compare live in /tabs/fixtures.js (loaded on first use).
function populateFdrGwSelects(data) {
  return loadTabModule("fixtures").then((m) => m.populateFdrGwSelects(data)).catch((err) => showError(err.message));
}
function renderFdrTable() {
  return loadTabModule("fixtures").then((m) => m.renderFdrTable()).catch((err) => showError(err.message));
}
function runCompare() {
  return loadTabModule("fixtures").then((m) => m.runCompare()).catch((err) => showError(err.message));
}

let scoutTimer = null;

let scoutPlayersCache = [];
let scoutSortKey = "horizon_xpts";
let scoutSortDesc = true;
let scoutQuickFilter = "all";

function getWatchlistSet() {
  return state.watchlist;
}

function toggleWatchlist(id) {
  const set = getWatchlistSet();
  if (set.has(id)) set.delete(id);
  else set.add(id);
  renderScoutRows();
  renderPriceWatch();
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

  // Phase 3 item 13: Max Price / Max EO% filters
  const maxCost = scoutMaxPriceTenths();
  const maxEo = scoutMaxEoPct();
  if (maxCost != null) rows = rows.filter((p) => Number(p.now_cost ?? 0) <= maxCost);
  if (maxEo != null) rows = rows.filter((p) => Number(p.selected_by_percent ?? 0) <= maxEo);

  rows.sort((a, b) =>
    scoutSortDesc ? getVal(b, scoutSortKey) - getVal(a, scoutSortKey) : getVal(a, scoutSortKey) - getVal(b, scoutSortKey)
  );
  if (!rows.length) {
    $("#scoutTable tbody").innerHTML = `<tr><td colspan="16" class="muted" style="text-align:center;padding:18px;">ไม่พบนักเตะในเงื่อนไขนี้ (หากเลือก ⭐ Watchlist ให้กดดาว ☆ หน้าชื่อนักเตะเพื่อเพิ่มก่อนครับ)<div class="mt-sm"><button class="btn btn-secondary btn-sm" type="button" data-reset-filters="scout">🔄 ล้างตัวกรอง</button></div></td></tr>`;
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
        <td><button class="btn-ghost watch-star-btn" data-id="${p.id}" type="button" style="border:none;background:none;cursor:pointer;padding:0 4px 0 0;font-size:14px;" title="เก็บเข้า Watchlist">${starred ? "⭐" : "☆"}</button><span class="pos-pill pos-${p.pos}">${p.pos_name}</span> <strong class="scout-player-name" data-pid="${p.id}" style="cursor:pointer;" title="ดูรายละเอียดนักเตะ">${p.web_name}</strong> <span class="muted">${p.team_short}</span>${availabilityBadgeHtml(availabilityIndex?.get(Number(p.id)))}${priceIcon}${gxgTag} <button class="btn-ghost quick-cmp-btn" data-id="${p.id}" type="button" title="เทียบ 1v1" style="border:1px solid var(--border);background:none;cursor:pointer;padding:0 6px;font-size:11px;border-radius:6px;">⚔️ 1v1</button> <button class="btn-ghost shortlist-add-btn" data-id="${p.id}" type="button" title="เพิ่มเข้า Shortlist (สูงสุด 3 คน)" style="border:1px solid var(--border);background:none;cursor:pointer;padding:0 6px;font-size:11px;border-radius:6px;">${shortlistHas(p.id) ? "✅ Shortlist" : "➕ Shortlist"}</button></td>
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
  $$("#scoutTable .quick-cmp-btn").forEach((btn) => {
    btn.addEventListener("click", () => quickComparePick(Number(btn.dataset.id)));
  });
  $$("#scoutTable .shortlist-add-btn").forEach((btn) => {
    btn.addEventListener("click", () => toggleShortlist(Number(btn.dataset.id)));
  });
  renderShortlist();
}

// ---- Shortlist: เทียบ 3 นักเตะด้วยตัวเลขจากตารางค้นหาปัจจุบัน (เก็บเฉพาะ id ใน localStorage) ----
const SHORTLIST_KEY = "fpl_shortlist_v1";
const SHORTLIST_MAX = 3;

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
  const players = ids.map((id) => scoutPlayersCache.find((p) => Number(p.id) === id) || null);
  const missing = players.some((p) => !p);
  const metrics = [
    { label: "ราคา", get: (p) => Number(p.now_cost ?? 0) / 10, fmt: (v) => `£${v.toFixed(1)}m`, better: "low" },
    { label: "xMin", get: (p) => Number(p.xmins ?? 0), fmt: (v) => `${Math.round(v)}'`, better: "high" },
    { label: "GW ถัดไป xPts", get: (p) => Number(p.next_gw_xpts ?? 0), fmt: (v) => v.toFixed(1), better: "high" },
    { label: "รวม 6 GW xPts", get: (p) => Number(p.horizon_xpts ?? 0), fmt: (v) => v.toFixed(1), better: "high" },
    { label: "xG/90", get: (p) => Number(p.xg90 ?? 0), fmt: (v) => v.toFixed(2), better: "high" },
    { label: "xA/90", get: (p) => Number(p.xa90 ?? 0), fmt: (v) => v.toFixed(2), better: "high" },
    { label: "xGI/90", get: (p) => Number(p.rolling?.eff_xgi90 ?? 0), fmt: (v) => v.toFixed(2), better: "high" },
    { label: "Pts/£m", get: (p) => Number(p.pts_per_m ?? 0), fmt: (v) => v.toFixed(2), better: "high" },
    { label: "Form", get: (p) => Number(p.form ?? 0), fmt: (v) => v.toFixed(1), better: "high" },
    { label: "DefCon/90", get: (p) => Number(p.rolling?.eff_defcon90 ?? 0), fmt: (v) => v.toFixed(1), better: "high" },
    { label: "ถือครอง", get: (p) => Number(p.selected_by_percent ?? 0), fmt: (v) => `${v}%`, better: null },
  ];
  const head = players
    .map((p, i) =>
      p
        ? `<th><div><strong>${esc(p.web_name)}</strong></div><div class="muted" style="font-size:11px;">${esc(p.team_short)} • ${esc(p.pos_name)}</div><button class="btn-ghost shortlist-remove-btn" data-id="${ids[i]}" type="button" style="border:none;background:none;cursor:pointer;font-size:11px;color:var(--muted,#888);padding:2px 0;">✕ เอาออก</button></th>`
        : `<th><span class="muted">#${ids[i]} (โหลดรายชื่อก่อน)</span><br><button class="btn-ghost shortlist-remove-btn" data-id="${ids[i]}" type="button" style="border:none;background:none;cursor:pointer;font-size:11px;padding:2px 0;">✕ เอาออก</button></th>`
    )
    .join("");
  const rows = metrics
    .map((m) => {
      const vals = players.map((p) => (p ? m.get(p) : null));
      const valid = vals.filter((v) => v != null);
      const best = m.better && valid.length > 1 ? (m.better === "low" ? Math.min(...valid) : Math.max(...valid)) : null;
      const cells = vals
        .map((v) => {
          if (v == null) return "<td>-</td>";
          const isBest = best != null && v === best;
          return `<td${isBest ? ' class="sl-best"' : ""}>${m.fmt(v)}</td>`;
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
    ${missing ? '<p class="muted" style="font-size:12px;">บางคนยังไม่มีตัวเลข — กด 🔍 โหลดรายชื่อในตารางด้านบนก่อนครับ</p>' : ""}
    <div class="table-wrap mt-8">
      <table class="data-table compact sl-table">
        <thead><tr><th></th>${head}</tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
    <p class="muted" style="font-size:11px;margin-top:6px;">ตัวเลขที่ดีที่สุดของแต่ละแถวจะถูกไฮไลต์ (ราคาต่ำดีกว่า, ถือครองไม่ตัดสิน)</p>`;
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

// Called directly from DOM events too, so only an explicit { forceRefresh: true } object forces a reload
async function loadScoutTable(options) {
  const forceRefresh = options?.forceRefresh === true;
  const tbody = $("#scoutTable tbody");
  if (tbody && (!scoutPlayersCache.length || forceRefresh)) {
    tbody.innerHTML = `<tr><td colspan="16" class="muted" style="text-align:center;padding:18px;">⏳ กำลังโหลดรายชื่อนักเตะ...</td></tr>`;
  }
  try {
    const params = new URLSearchParams({
      q: $("#scoutQuery")?.value || "",
      pos: $("#scoutPos")?.value || "",
      sort: $("#scoutSort")?.value || "horizon",
      limit: "40",
    });
    const maxCost = scoutMaxPriceTenths();
    if (maxCost != null) params.set("max_cost", String(maxCost));
    params.set("mw", getModelWeightsParam());
    if (forceRefresh) params.set("force_refresh", "1");
    const res = await apiGet(`/api/players?${params.toString()}`);
    scoutPlayersCache = res.players || [];
    renderScoutRows();
  } catch (err) {
    showError(err.message);
  }
}

/* ==================== TAB 5: INJURIES (code in /tabs/injuries.js) ==================== */

let injuriesCache = [];
let injuriesLoadedOnce = false;

function loadInjuriesReport() {
  injuriesLoadedOnce = true;
  return loadTabModule("injuries")
    .then((m) => m.load())
    .catch((err) => showError(err.message));
}

function renderInjuriesRows() {
  window.FPLTabs?.injuries?.renderRows(); // nothing to render before the module has loaded data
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

/* ==================== TAB 6: FPL CREATORS ==================== */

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

let creatorLoadedOnce = false;
let creatorEditMode = false;
const creatorCache = new Map();
// Heavy creators logic lives in /tabs/creators.js (loaded on first use).
// Pills, admin controls and the copy-select stay here because they render at startup.
function loadAllCreatorsForConsensus() {
  return loadTabModule("creators").then((m) => m.loadAllCreatorsForConsensus()).catch((err) => showError(err.message));
}
function runCopyCreatorCompare() {
  return loadTabModule("creators").then((m) => m.runCopyCreatorCompare()).catch((err) => showError(err.message));
}
function loadCreatorTeam(teamId) {
  return loadTabModule("creators").then((m) => m.loadCreatorTeam(teamId)); // callers handle errors / use the result
}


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
  box.innerHTML = `<span class="muted">⏳ กำลังเทียบทีมกับ ${name}...</span>`;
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
        <span><span class="pos-pill pos-${p.pos}">${p.pos_name}</span> <strong>${p.web_name}</strong> <span class="muted">${p.team_short}</span></span>
        <span>${fmtCost(p.now_cost)} • <strong>${Number(p.xpts).toFixed(1)}</strong></span>
      </div>`;

    box.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
        <strong>⚔️ Head-to-Head: เรา vs ${name} (GW${rival.gw})</strong>
        <button type="button" class="btn btn-ghost btn-sm" onclick="document.getElementById('leagueDiffBox').classList.add('hidden')">✕ ปิด</button>
      </div>
      <div class="copy-summary-bar">
        <span>เหมือนกัน <strong class="gain-pos">${shared}/15 ตัว</strong> • ต่างกัน <strong>${onlyMine.length}</strong> / <strong>${onlyRival.length}</strong></span>
        <span>🎖️ C: เรา <strong>${myCap?.web_name ?? "-"}</strong> ${capSame ? "(ตรงกัน)" : `• เขา <strong>${rivalCap?.web_name ?? "-"}</strong>`}</span>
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
    box.innerHTML = `<span class="muted">❌ ${err.message}</span>`;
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
    if (out)     out.textContent = total > 0 ? `${Math.round((values[i] / total) * 1000) / 10}%` : "–";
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
    prev_max: readNum("#mwPrevMax", 10),
    l5: readNum("#mwL5", 25),
    season: readNum("#mwSeason", 30),
    l3: readNum("#mwL3", 10),
    l1: readNum("#mwL1", 5),
    l10: readNum("#mwL10", 20),
    venue: readNum("#mwVenue", 30),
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
  return true;
}

function renderMwPresetSelect(selectedValue = "") {
  const sel = $("#mwPresetSelect");
  if (!sel) return;
  sel.innerHTML = "";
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
  if (!sel) {
    setMwPresetStatus("เลือกพรีเซ็ตก่อนโหลด");
    return;
  }
  writeModelWeightInputs(sel.values);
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
    noteEl.textContent = state.teamData?.goal_sources_note || "แหล่งข้อมูล: FPL Official 40% • ClubElo 30% • Poisson Prior 30%";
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

// Standings tab lives in /tabs/standings.js (loaded on first use).
function renderStandingsTable(mode) {
  return loadTabModule("standings").then((m) => m.renderStandingsTable(mode)).catch((err) => showError(err.message));
}
function renderZonalTable() {
  return loadTabModule("standings").then((m) => m.renderZonalTable()).catch((err) => showError(err.message));
}
function loadStandings() {
  return loadTabModule("standings").then((m) => m.loadStandings()).catch((err) => showError(err.message));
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
    // #guideModal has its own Esc handler (capture phase) in initApp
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
      sandboxSwaps: (state.sandboxSwaps || []).map((x) => ({ out_id: x.out_id, in_id: x.in_id })),
      savedAt: Date.now(),
    };
    const overrides = {
      ft: $("#ftOverrideInput")?.value ?? "",
      bank: $("#bankOverrideInput")?.value ?? "",
    };
    state.savedSquadTid = Number(tid);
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
    if (state.savedSquadTid === Number(tid)) state.savedSquadTid = null;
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
updateHitCalc(); // populate result from default input values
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
    const bt = res.model_backtest;
    const fmt = (v, suf = "") => (v == null ? "–" : `${v}${suf}`);
    const winner = (m, f) => (m == null || f == null ? "" : m < f ? "🏆 โมเดลเรา" : m > f ? "FPL" : "เท่ากัน");
    let honest;
    if (bt && bt.gws?.length) {
      const o = bt.overall;
      const kpi = $("#mwKpiMae");
      if (kpi) kpi.textContent = `±${o.model.mae}`;
      const kl = $("#mwKpiMaeLabel");
      if (kl) kl.textContent = `MAE ของโมเดลเรา ${bt.gws.length} GW (FPL ±${fmt(o.fpl.mae)})`;
      const gwRows = bt.by_gw
        .slice()
        .reverse()
        .map(
          (r) => `<tr><td><strong>GW${r.gw}</strong></td><td>${r.model.n}</td><td><strong>±${fmt(r.model.mae)}</strong></td><td>±${fmt(r.fpl.mae)}</td><td>${fmt(r.model.bias)}</td><td>${winner(r.model.mae, r.fpl.mae)}</td></tr>`
        )
        .join("");
      const posRows = bt.by_position
        .map(
          (r) => `<tr><td><strong>${r.pos}</strong></td><td>${r.model.n}</td><td><strong>±${fmt(r.model.mae)}</strong></td><td>±${fmt(r.fpl.mae)}</td><td>${fmt(r.model.within2_pct, "%")}</td><td>${winner(r.model.mae, r.fpl.mae)}</td></tr>`
        )
        .join("");
      honest = `
        <div class="bt-honest-kpis">
          <span>📏 MAE โมเดลเรา: <strong style="color:var(--emerald);">±${o.model.mae}</strong></span>
          <span>📏 MAE ของ FPL (ep_next): <strong>±${fmt(o.fpl.mae)}</strong></span>
          <span>🎯 ห่างไม่เกิน ±2 แต้ม: <strong>${o.model.within2_pct}%</strong></span>
          <span>👥 ${o.model.n} คน-นัด จาก ${bt.gws.length} GW</span>
        </div>
        <p class="muted" style="font-size:11.5px;margin:4px 0 8px;">ใช้ค่าที่ทั้งสองฝั่งทำนายไว้ <strong>ก่อน deadline</strong> เทียบกับแต้มจริง • นับเฉพาะคนที่ลงเล่นหรือถูกคาดไว้ ≥ 2 แต้ม • Bias + = คาดสูงเกิน</p>
        <div class="table-wrap"><table class="data-table compact">
          <thead><tr><th>ตำแหน่ง</th><th>n</th><th>โมเดลเรา</th><th>FPL</th><th>แม่น ±2</th><th>แม่นกว่า</th></tr></thead>
          <tbody>${posRows}</tbody></table></div>
        <details class="tr-accordion mt-8"><summary>📅 รายสัปดาห์</summary>
          <div class="table-wrap mt-8"><table class="data-table compact">
            <thead><tr><th>GW</th><th>n</th><th>โมเดลเรา</th><th>FPL</th><th>Bias</th><th>แม่นกว่า</th></tr></thead>
            <tbody>${gwRows}</tbody></table></div></details>`;
    } else {
      const pending = (res.snapshots_pending || []).length ? ` (เก็บแล้ว: GW${res.snapshots_pending.join(", GW")} รอจบ GW)` : "";
      honest = `<div class="bt-pending">🕒 กำลังเริ่มเก็บค่าที่โมเดลทำนายไว้ก่อน deadline ทุก GW${pending} ผลความแม่นจริงของโมเดลเราจะขึ้นที่นี่หลังจบ GW แรกที่เก็บไว้</div>`;
    }
    box.innerHTML = `
      ${honest}
      <details class="tr-accordion mt-12"><summary>อ้างอิง: ค่า ep_next ของ FPL เทียบแต้มเฉลี่ยต่อนัดทั้งฤดู (ไม่ใช่โมเดลเรา)</summary>
        <div class="table-wrap mt-8">
          <table class="data-table compact">
            <thead><tr><th>ตำแหน่ง</th><th>จำนวน</th><th>ep_next เฉลี่ย</th><th>แต้ม/นัด เฉลี่ย</th><th>คลาดเคลื่อน (±)</th></tr></thead>
            <tbody>
              ${(res.by_position || [])
                .map((r) => `<tr><td><strong>${r.pos}</strong></td><td>${r.count}</td><td>${r.pred_avg}</td><td>${r.actual_avg}</td><td>±${r.mae}</td></tr>`)
                .join("")}
            </tbody>
          </table>
        </div>
      </details>`;
    // The old bar chart plotted FPL's ep_next as if it were our model, so it is no longer drawn.
    const host = $("#backtestChartHost");
    if (host) host.innerHTML = "";
  } catch (err) {
    box.innerHTML = `<span class="muted">โหลดผล Backtest ไม่สำเร็จ: ${err.message}</span>`;
  }
}

// Mobile bottom nav (CSS shows it under 760px). The "ทั้งหมด" sheet lists every tab by category,
// built from the top dropdown nav so the two can never drift apart.
function bindBottomNav() {
  const nav = $("#bottomNav");
  const sheet = $("#bnSheet");
  if (!nav || !sheet) return;
  $$(".bn-btn[data-tab]").forEach((b) => b.addEventListener("click", () => {
    switchToTab(b.dataset.tab);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }));
  $("#bnSheetBody").innerHTML = $$(".tab-nav .tab-group")
    .map((g) => {
      const title = g.querySelector(".tab-cat-btn")?.textContent.replace("▾", "").trim() || "";
      const items = [...g.querySelectorAll(".tab-btn[data-tab]")]
        .map((t) => `<button type="button" class="bn-item" data-tab="${t.dataset.tab}">${t.textContent.trim()}</button>`)
        .join("");
      return `<div class="bn-group"><div class="bn-group-title">${title}</div><div class="bn-items">${items}</div></div>`;
    })
    .join("");
  $("#bnMoreBtn")?.addEventListener("click", () => sheet.classList.remove("hidden"));
  sheet.addEventListener("click", (e) => {
    const item = e.target.closest(".bn-item");
    if (item) {
      switchToTab(item.dataset.tab);
      window.scrollTo({ top: 0, behavior: "smooth" });
    } else if (e.target === sheet) {
      sheet.classList.add("hidden");
    }
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") sheet.classList.add("hidden");
  });
}

function whenCloudReady() {
  if (window.FPLCloud) return Promise.resolve(window.FPLCloud);
  window.loadFplCloud?.(); // make sure it is on its way
  return new Promise((resolve) => window.addEventListener("fplcloud:ready", () => resolve(window.FPLCloud), { once: true }));
}

function loadHtml2Canvas() {
  if (typeof window.html2canvas === "function") return Promise.resolve();
  loadHtml2Canvas.p ||= new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = "https://cdn.jsdelivr.net/npm/html2canvas@1.4.1/dist/html2canvas.min.js";
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => {
      loadHtml2Canvas.p = null;
      s.remove();
      reject(new Error("html2canvas load failed"));
    };
    document.head.appendChild(s);
  });
  return loadHtml2Canvas.p;
}

// Share cards carry a QR to the team deep link (/ ?team=ID). ~57 KB, only fetched on first share.
function loadQrLib() {
  if (typeof window.qrcode === "function") return Promise.resolve(window.qrcode);
  loadQrLib.p ||= new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = "/vendor/qrcode-generator.js?v=1";
    s.async = true;
    s.onload = () => (typeof window.qrcode === "function" ? resolve(window.qrcode) : reject(new Error("qr lib missing")));
    s.onerror = () => {
      loadQrLib.p = null;
      s.remove();
      reject(new Error("qr lib load failed"));
    };
    document.head.appendChild(s);
  });
  return loadQrLib.p;
}

// Returns a PNG data URL for `text`, or "" when the lib/encoding fails (the card still exports without it).
function qrDataUrl(text, cellSize = 6) {
  try {
    const qr = window.qrcode(0, "M"); // type 0 = auto-size, error correction M
    qr.addData(text);
    qr.make();
    return qr.createDataURL(cellSize, 0);
  } catch {
    return "";
  }
}

// Per-tab modules in static/tabs/<name>.js, fetched once on first use. Bump TAB_MODULE_V when a module changes.
function loadTabModule(name) {
  const TAB_MODULE_V = 8;
  const tabModulePromises = (loadTabModule.promises ||= {}); // works even if called during early init
  const ready = window.FPLTabs?.[name];
  if (ready) return Promise.resolve(ready);
  if (!tabModulePromises[name]) {
    tabModulePromises[name] = new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = `/tabs/${name}.js?v=${TAB_MODULE_V}`;
      s.async = true;
      s.onload = () => {
        const m = window.FPLTabs?.[name];
        if (m) resolve(m);
        else reject(new Error(`tabs/${name}.js ไม่ได้ตั้งค่า API`));
      };
      s.onerror = () => {
        delete tabModulePromises[name]; // allow retry
        s.remove();
        reject(new Error(`โหลดโมดูล ${name} ไม่สำเร็จ`));
      };
      document.head.appendChild(s);
    });
  }
  return tabModulePromises[name];
}

// Lazy-extras loader: static/lazy-extras.js is fetched once, on first use only.
let lazyExtrasPromise = null;
function loadLazyExtras() {
  if (window.FPLLazyExtras) return Promise.resolve(window.FPLLazyExtras);
  if (!lazyExtrasPromise) {
    lazyExtrasPromise = new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = "/lazy-extras.js?v=4";
      s.async = true;
      s.onload = () => {
        if (window.FPLLazyExtras) resolve(window.FPLLazyExtras);
        else reject(new Error("lazy-extras.js ไม่ได้ตั้งค่า API"));
      };
      s.onerror = () => {
        lazyExtrasPromise = null; // allow retry on next use
        s.remove();
        reject(new Error("โหลด lazy-extras.js ไม่สำเร็จ"));
      };
      document.head.appendChild(s);
    });
  }
  return lazyExtrasPromise;
}

function renderBacktestChartLazy(res) {
  const host = $("#backtestChartHost");
  if (!host) return;
  loadLazyExtras()
    .then((x) => x.renderBacktestChart(host, res))
    .catch((err) => {
      host.innerHTML = `<span class="muted">โหลดกราฟไม่สำเร็จ: ${err.message}</span>`;
    });
}

// Chip Planner values come from the backend (/api/chip-plan) which runs the WC/FH optimizer.
let chipPlanSeq = 0;
function renderChipPlannerLazy() {
  const host = $("#chipPlannerCard");
  const teamId = state.teamId;
  if (!host || !teamId) return;
  const seq = ++chipPlanSeq;
  host.innerHTML = `<h2>🎯 Chip Planner</h2><span class="muted">⏳ กำลังคำนวณมูลค่าชิป (จัดทีม WC/FH ที่ดีที่สุดในงบ)...</span>`;
  setTimeout(() => {
    if (seq === chipPlanSeq && host.textContent.includes("กำลังคำนวณมูลค่าชิป")) {
      host.insertAdjacentHTML("beforeend", `<div class="muted" style="font-size:11.5px;margin-top:4px;">ครั้งแรกหลังระบบอัปเดตอาจใช้เวลาถึง 1 นาที ครั้งต่อไปจะเร็วขึ้นมาก</div>`);
    }
  }, 8000);
  Promise.all([loadLazyExtras(), apiGet(`/api/chip-plan/${teamId}`)])
    .then(([x, plan]) => {
      if (seq !== chipPlanSeq || state.teamId !== teamId) return; // a newer team load took over
      x.renderChipPlanner(host, plan);
      renderChipPill(plan);
    })
    .catch((err) => {
      if (seq !== chipPlanSeq) return;
      host.innerHTML = `<h2>🎯 Chip Planner</h2><span class="muted">โหลด Chip Planner ไม่สำเร็จ: ${err.message}</span>`;
    });
}

// Status-bar shortcut to the Chip Planner sub-tab: the soonest chip the plan recommends
function renderChipPill(plan) {
  const pill = $("#trChipPill");
  if (!pill) return;
  const short = { "3xc": "TC", bboost: "BB", freehit: "FH", wildcard: "WC" };
  const next = [...(plan?.plan || [])].filter((p) => p?.gw).sort((a, b) => a.gw - b.gw)[0];
  pill.textContent = next ? `🎯 ชิปแนะนำ: ${short[next.chip] || next.chip} ใน GW${next.gw}${plan.total_gain ? ` (+${Number(plan.total_gain).toFixed(1)})` : ""}` : "🎯 ชิป: ยังไม่ต้องใช้";
  pill.classList.remove("hidden");
}

let setPieceCache = null;

// Set-Piece matrix lives in /tabs/setpieces.js (loaded on first use).
function renderSetPieceMatrix() {
  window.FPLTabs?.setpieces?.render(); // nothing to render before the module has loaded data
}
function loadSetPieceMatrix() {
  return loadTabModule("setpieces").then((m) => m.load()).catch((err) => showError(err.message));
}

// Empty-state "ล้างตัวกรอง" buttons: reset filter controls, then re-render the table
function resetScoutFilters() {
  clearTimeout(scoutTimer);
  const q = $("#scoutQuery");
  if (q) q.value = "";
  const pos = $("#scoutPos");
  if (pos) pos.value = "";
  const maxPrice = $("#scoutMaxPrice");
  if (maxPrice) maxPrice.value = "";
  const maxEo = $("#scoutMaxEo");
  if (maxEo) maxEo.value = "";
  scoutQuickFilter = "all";
  $$(".scout-qf-btn").forEach((b) => {
    const active = b.dataset.qf === "all";
    b.classList.toggle("btn-primary", active);
    b.classList.toggle("btn-secondary", !active);
  });
  loadScoutTable(); // max price is a server-side filter, so reload (this also re-renders)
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

function escapeHtmlAttr(v) {
  return String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function currentScoutFilters() {
  const num = (el) => (el && el.value !== "" ? Number(el.value) : null);
  return {
    q: $("#scoutQuery")?.value || "",
    pos: $("#scoutPos")?.value || "",
    sort: $("#scoutSort")?.value || "horizon",
    maxPrice: num($("#scoutMaxPrice")),
    maxEo: num($("#scoutMaxEo")),
    qf: scoutQuickFilter,
  };
}

function applyScoutPreset(p) {
  if (!p) return;
  if ($("#scoutQuery")) $("#scoutQuery").value = p.q || "";
  if ($("#scoutPos")) $("#scoutPos").value = p.pos || "";
  if ($("#scoutSort")) $("#scoutSort").value = p.sort || "horizon";
  if ($("#scoutMaxPrice")) $("#scoutMaxPrice").value = p.maxPrice ?? "";
  if ($("#scoutMaxEo")) $("#scoutMaxEo").value = p.maxEo ?? "";
  scoutQuickFilter = p.qf || "all";
  $$(".scout-qf-btn").forEach((b) => {
    const active = b.dataset.qf === scoutQuickFilter;
    b.classList.toggle("btn-primary", active);
    b.classList.toggle("btn-secondary", !active);
  });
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

function resetPriceFilters() {
  priceSquadOnly = false;
  renderPriceWatch();
}

function resetInjuryFilters() {
  const search = $("#injSearchInput");
  if (search) search.value = "";
  const mine = $("#injMyTeamOnly");
  if (mine) mine.checked = false;
  const eo = $("#injMinEoSelect");
  const status = $("#injStatusSelect");
  const serverChanged = (eo && eo.value !== "5") || (status && status.value !== "all");
  if (eo) eo.value = "5";
  if (status) status.value = "all";
  // min EO and status are server-side filters, so reload when they changed; otherwise re-render locally
  if (serverChanged) loadInjuriesReport();
  else renderInjuriesRows();
}

function switchToTab(tabName, updateUrl = true) {
  const target = VALID_TABS.has(tabName) ? tabName : "live";
  $$(".tab-btn").forEach((b) => b.classList.toggle("active", b.dataset.tab === target));
  $$(".tab-cat-btn").forEach((c) => c.classList.remove("active"));
  const activeBtn = document.querySelector(`.tab-btn[data-tab="${target}"]`);
  activeBtn?.closest(".tab-group")?.querySelector(".tab-cat-btn")?.classList.add("active");
  $$(".tab-dropdown").forEach((d) => d.classList.add("hidden"));
  $$(".tab-panel").forEach((p) => p.classList.toggle("active", p.id === `tab-${target}`));
  $$(".bn-btn[data-tab]").forEach((b) => b.classList.toggle("active", b.dataset.tab === target));
  $("#bnMoreBtn")?.classList.toggle("active", !document.querySelector(`.bn-btn[data-tab="${target}"]`));
  $("#bnSheet")?.classList.add("hidden");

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
    if (tid) {
      loadLivePoints(tid);
      loadGwReview(tid);
    }
  }
  if (target === "scout") {
    renderBest11FormCard();
    ensureAvailabilityIndex(); // Item 21: availability badges on scout rows
  }
  if (target === "scout" && (!scoutLoadedOnce || !scoutPlayersCache.length)) {
    scoutLoadedOnce = true;
    loadScoutTable();
  }
  if (target === "price") {
    loadPriceWatch();
    ensureAvailabilityIndex(); // Item 21: availability badges on price rows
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
  if (target === "creators") {
    loadAllCreatorsForConsensus(); // auto-compute consensus across all visible creators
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
  bindBottomNav();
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

  $("#horizonInput")?.addEventListener("change", (e) => {
    const maxH = horizonMax();
    let v = Math.round(Number(e.target.value));
    if (!Number.isFinite(v) || v < 1) v = 1;
    if (v > maxH) {
      v = maxH;
      showQuickToast(`เหลือแค่ ${maxH} GW ในฤดูกาลนี้`);
    }
    e.target.value = String(v);
    if (v === state.horizon) return;
    state.horizon = v;
    syncProfileToCloud({ horizon: v });
    if (state.teamId) loadTeam(state.teamId, true);
  });
  $("#horizonInput")?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") e.target.blur();
  });

  // Sandbox filters
  $("#candSearchInput")?.addEventListener("input", renderSandbox);
  $("#candPosSelect")?.addEventListener("change", renderSandbox);
  $("#candAffordableOnly")?.addEventListener("change", renderSandbox);

  // Phase 2 (item 8/9): delegated handlers for lock/ban toggles, replacement picker, and sim buttons
  $("#tab-transfers")?.addEventListener("click", (e) => {
    const optBtn = e.target.closest("[data-tr-opt]");
    if (optBtn) {
      state.trOption = optBtn.dataset.trOpt;
      rerenderTransfers();
      return;
    }
    if (e.target.closest("[data-tr-hero-sim]")) {
      if (state.trHeroPlan) applyPlanToSandbox(state.trHeroPlan);
      return;
    }
    const gotoBtn = e.target.closest("[data-tr-goto]");
    if (gotoBtn) {
      activateSubTab("data-tr-sub", gotoBtn.dataset.trGoto, "tr-sub-");
      $(".tr-subtabs")?.scrollIntoView({ behavior: "smooth", block: "start" });
      return;
    }
    const simBtn = e.target.closest("[data-repl-sim-in]");
    if (simBtn) {
      applyReplacementSim(Number(simBtn.dataset.replOut), Number(simBtn.dataset.replSimIn));
      return;
    }
    const lockBtn = e.target.closest("[data-tr-lock]");
    const banBtn = e.target.closest("[data-tr-ban]");
    const clearBtn = e.target.closest("[data-tr-clear]");
    if (lockBtn) toggleTrLock(Number(lockBtn.dataset.trLock));
    else if (banBtn) toggleTrBan(Number(banBtn.dataset.trBan));
    else if (clearBtn) {
      state.trLocked = [];
      state.trBanned = [];
    } else return;
    rerenderTransfers();
  });
  $("#tab-transfers")?.addEventListener("change", (e) => {
    if (e.target.id === "replOutSelect") state.replOutId = Number(e.target.value);
    else if (e.target.id === "replAffordable") state.replAffordable = e.target.checked;
    else return;
    if (state.transferData) renderReplacementPanel(state.transferData);
  });

  // Phase 2 (item 10): Wildcard / Free Hit preset toggles
  $$("[data-wc-preset]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const key = btn.dataset.wcPreset;
      state.wcPreset = state.wcPreset === key ? null : key;
      renderWcPresetUi();
    });
  });
  renderWcPresetUi();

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
  $$("[data-wcx-mode]").forEach((b) => b.addEventListener("click", () => setWcMode(b.dataset.wcxMode)));
  $("#wcUseTeamBudget")?.addEventListener("click", () => {
    const b = teamBudgetTenths();
    if (!b) return showQuickToast("โหลดทีมก่อนเพื่อใช้งบทีมของคุณ");
    const inp = $("#wcBudgetInput");
    inp.value = (b / 10).toFixed(1);
    inp.dispatchEvent(new Event("change"));
    updateWcSummary();
  });
  $("#wcBudgetInput")?.addEventListener("input", updateWcSummary);
  $("#wcTargetGwSelect")?.addEventListener("change", updateWcSummary);
  syncWcModeUi();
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
  $("#scoutSort")?.addEventListener("change", () => {
    const keyByOption = { horizon: "horizon_xpts", next: "next_gw_xpts", xgi: "eff_xgi90", defcon: "eff_defcon90", value: "pts_per_m" };
    scoutSortKey = keyByOption[$("#scoutSort")?.value] || "horizon_xpts";
    scoutSortDesc = true;
    loadScoutTable();
  });
  $("#scoutPos")?.addEventListener("change", loadScoutTable);
  $("#scoutMaxPrice")?.addEventListener("change", loadScoutTable);
  $("#scoutMaxEo")?.addEventListener("input", renderScoutRows);
  $("#priceSquadOnlyBtn")?.addEventListener("click", () => {
    priceSquadOnly = !priceSquadOnly;
    renderPriceWatch();
  });
  $("#scoutQuery")?.addEventListener("input", () => {
    clearTimeout(scoutTimer);
    scoutTimer = setTimeout(loadScoutTable, 250);
  });

  $$(".standings-mode-btn").forEach((btn) => {
    btn.addEventListener("click", () => renderStandingsTable(btn.dataset.mode));
  });
  const exportNodeAsPng = async (selector, filename, isLive = false, triggerBtn = null) => {
    if (typeof window.html2canvas !== "function") {
      try {
        await loadHtml2Canvas(); // ~194 KB, only fetched the first time someone shares an image
      } catch {
        return showError("โหลดเครื่องมือแชร์รูปไม่สำเร็จ กรุณาลองใหม่ครับ");
      }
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

    // QR → deep link to this team, so a shared PNG can be scanned and opened (no typing).
    const shareTeamId = state.teamId || Number($("#teamIdInput")?.value) || null;
    const qr = await (async () => {
      try {
        await loadQrLib();
        return { url: qrDataUrl(shareTeamId ? `${window.location.origin}/?team=${shareTeamId}` : `${window.location.origin}/`), id: shareTeamId };
      } catch {
        return { url: "", id: shareTeamId };
      }
    })();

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

      <div style="display:flex;align-items:center;gap:10px;padding:0 2px;font-weight:700;color:#64748b;">
        <img src="/logo.jpg" alt="" style="width:40px;height:40px;border-radius:10px;object-fit:cover;flex:none;border:1px solid #e2e8f0;" />
        <div style="flex:1;min-width:0;display:flex;flex-direction:column;gap:3px;">
          <div style="font-size:15.5px;">⚽ ยิง • 🅰️ แอสซิสต์ • 🧤 CS • 🛡️ DC</div>
          <div style="display:flex;align-items:center;gap:6px;font-size:16px;color:#0f172a;white-space:nowrap;">
            <span style="font-weight:900;">FPL ไร้อคติ</span>
            <span style="color:#94a3b8;">•</span>
            <span style="font-weight:700;color:#64748b;">fplnba.web.app</span>
          </div>
          <div style="font-size:13px;color:#94a3b8;white-space:nowrap;">${qr.id ? `สแกน QR เพื่อดูทีมนี้ • Team #${qr.id}` : "สแกน QR เพื่อเปิดเว็บ"} • GW${gwNum}</div>
        </div>
        ${qr.url ? `<div style="flex:none;text-align:center;"><img src="${qr.url}" alt="" style="width:84px;height:84px;display:block;background:#fff;padding:4px;border-radius:9px;border:1px solid #e2e8f0;" /><div style="font-size:11px;color:#94a3b8;margin-top:3px;line-height:1.3;">สแกนดูทีม</div></div>` : ""}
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
    // Preload the card's images as Image() objects (with a cap) before rendering: html2canvas
    // blocks forever on an <img> whose load event already fired. Cached, it renders instantly.
    await Promise.all(
      ["/logo.jpg", ...[qr.url ? qr.url : ""].filter(Boolean)].map(
        (src) =>
          new Promise((resolve) => {
            const probe = new Image();
            const done = () => resolve();
            probe.onload = done;
            probe.onerror = done;
            probe.src = src;
            setTimeout(done, 2500);
          })
      )
    );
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
      // The preview stays open until the user closes it, so free the button now.
      if (triggerBtn) {
        triggerBtn.disabled = false;
        triggerBtn.textContent = prevBtnText;
      }
      try {
        const blob = await canvasToPngBlob(out);
        const result = await deliverShareImage(blob, filename);
        if (result !== "cancelled") showQuickToast("บันทึกรูปแล้ว");
      } catch (err) {
        console.error("exportNodeAsPng delivery error:", err);
        showError("ไม่สามารถบันทึกรูปได้: " + (err?.message || "ไม่ทราบสาเหตุ"));
      }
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
    // Phones: open the native share sheet (LINE, Messenger, ...). Desktop: copy the link.
    const isTouch = window.matchMedia?.("(pointer: coarse)").matches;
    if (isTouch && navigator.share) {
      const name = state.teamData?.manager?.team_name;
      try {
        await navigator.share({
          title: "FPL ไร้อคติ",
          text: name ? `ทีม ${name} วิเคราะห์ด้วย FPL ไร้อคติ` : "ดูทีม FPL ของฉัน",
          url,
        });
        return;
      } catch (err) {
        if (err?.name === "AbortError") return; // user closed the sheet
        // any other failure: fall through to copying the link
      }
    }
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
    window.location.reload();
  });

  bindScoutPresets();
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
    const resetBtn = e.target.closest("[data-reset-filters]");
    if (resetBtn) {
      const scope = resetBtn.dataset.resetFilters;
      if (scope === "scout") resetScoutFilters();
      else if (scope === "price") resetPriceFilters();
      else if (scope === "injuries") resetInjuryFilters();
      return;
    }
  });

  document.addEventListener("click", (e) => {
    const node = e.target.closest(".player-node[data-pid], .scout-player-name[data-pid]");
    if (!node || devModeActive) return;
    const pid = Number(node.dataset.pid);
    const allP = [
      ...(state.teamData?.lineup?.starters || []),
      ...(state.teamData?.lineup?.bench || []),
    ];
    const liveRow = (state.lastLiveData?.players || []).find((x) => Number(x.id) === pid) || null;
    let p = allP.find((x) => Number(x.id) === pid);
    if (!p && liveRow) {
      // Live-tab card for a player not in the loaded lineup: build a minimal record from the live roster
      p = { id: pid, web_name: liveRow.web_name, team_id: liveRow.team_id, team_short: liveRow.team_short, pos: liveRow.pos };
    }
    if (!p && node.classList.contains("scout-player-name")) {
      // Scout-table row: use the scout record, mapping next-GW xPts onto the field the modal reads
      const sr = scoutPlayersCache.find((x) => Number(x.id) === pid);
      if (sr) p = { ...sr, xpts: Number(sr.next_gw_xpts ?? 0) };
    }
    if (!p) return;
    // Same record the pitch card was drawn from, so xPts / xMin / last-3 numbers match what the card shows
    const cardRec = nodeCardData.get(`${node.dataset.prefix}:${pid}`);
    if (cardRec) p = { ...p, ...cardRec };
    const modal = $("#playerDetailModal");
    const body = $("#playerDetailBody");
    if (!modal || !body) return;
    modal.dataset.pid = String(pid);
    const ex = playerDetailExtras(p, liveRow);
    body.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
        <h3 style="margin:0;">${p.full_name || p.web_name} <span class="muted">(${p.team_short})</span></h3>
        <button type="button" class="btn btn-secondary btn-sm" onclick="document.getElementById('playerDetailModal').classList.add('hidden')">✕ ปิด</button>
      </div>
      <div id="pdExplain" style="margin:10px 0;"></div>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;font-size:13px;">
        <div>ราคา: <strong>${fmtCost(p.now_cost)}</strong></div>
        <div>ถือครอง (Overall / ~Top10k): <strong>${p.selected_by_percent ?? 0}% / ${Math.min(99, Math.round(Number(p.selected_by_percent ?? 0) * 1.45))}%</strong></div>
        <div>นัดถัดไป: <strong id="pdNextFx">${ex.nextFx}</strong></div>
        <div>xPts นัดหน้า: <strong style="color:var(--emerald);">${Number(p.xpts || 0).toFixed(1)}</strong></div>
        <div style="display:flex;align-items:center;gap:4px;">xMin: <input id="modalXminInput" type="number" min="0" max="90" value="${Math.round(p.xmins || 0)}" style="width:54px;padding:2px 4px;" /><button type="button" id="applyXminModalBtn" class="btn btn-secondary btn-sm" style="padding:2px 6px;">ปรับ</button></div>
        <div>คลีนชีต (CS%): <strong id="pdCs">${ex.cs}</strong></div>
        <div>xG (3 นัดหลัง): <strong>${Number(p.last3_xg ?? p.rolling?.last3_xg ?? 0).toFixed(2)}</strong></div>
        <div>xGI (3 นัดหลัง): <strong>${Number(p.last3_xgi ?? p.rolling?.last3_xgi ?? 0).toFixed(2)}</strong></div>
      </div>
      <div id="pdTrend" class="pd-trend"><span class="muted" style="font-size:12px;">⏳ กำลังโหลดฟอร์มย้อนหลัง...</span></div>
      <div style="margin-top:10px;background:var(--surface-2,rgba(148,163,184,0.12));padding:8px 10px;border-radius:8px;font-size:12px;">
        <div style="display:flex;justify-content:space-between;margin-bottom:4px;"><span>xG / xGI (3 นัด)</span><strong>${Number(p.last3_xg ?? p.rolling?.last3_xg ?? 0).toFixed(2)} / ${Number(p.last3_xgi ?? p.rolling?.last3_xgi ?? 0).toFixed(2)}</strong></div>
        <div style="height:8px;background:rgba(148,163,184,0.25);border-radius:99px;overflow:hidden;display:flex;">
          <div style="width:${Math.min(100, Math.round(Number(p.last3_xg ?? p.rolling?.last3_xg ?? 0) * 35))}%;background:#10b981;"></div>
          <div style="width:${Math.min(100, Math.round(Math.max(0, Number(p.last3_xgi ?? p.rolling?.last3_xgi ?? 0) - Number(p.last3_xg ?? p.rolling?.last3_xg ?? 0)) * 35))}%;background:#3b82f6;"></div>
        </div>
        <div style="margin-top:6px;color:var(--muted);">⚡ Diff Simulator (+10 แต้ม): ได้เปรียบเฉลี่ย <strong style="color:var(--emerald);">+${(10 * (1 - Math.min(99, Number(p.selected_by_percent ?? 0)) / 100)).toFixed(1)} แต้ม</strong> เหนือค่าเฉลี่ยลีก</div>
        <div style="margin-top:4px;color:var(--muted);">💎 Value: <strong>${(Number(p.xpts || 0) / Math.max(4, (p.now_cost || 40) / 10)).toFixed(2)} xPts/£m</strong> • 🏠/✈️ Split: เหย้า <strong>${(Number(p.xpts || 0) * 1.12).toFixed(1)}</strong> / เยือน <strong>${(Number(p.xpts || 0) * 0.88).toFixed(1)}</strong> • ${p.price_alert === "rising" ? '<span style="color:#059669;font-weight:700;">📈 แนวโน้มราคาขึ้น</span>' : p.price_alert === "falling" ? '<span style="color:#dc2626;font-weight:700;">📉 แนวโน้มราคาลง</span>' : 'ราคาทรงตัว'}</div>
        <div style="margin-top:6px;padding-top:6px;border-top:1px solid rgba(148,163,184,0.2);">
          <div>📈 ฟอร์ม: <strong id="pdForm">${ex.form}</strong> • แต้มจริงเฉลี่ย: <strong id="pdAvgPts">${ex.avgPts}</strong> vs xPts: <strong>${Number(p.xpts || 0).toFixed(1)}</strong></div>
          <div style="margin-top:4px;">⏱️ ลงเล่น: <strong id="pdMinutes">${ex.minutes}</strong></div>
          <div style="margin-top:4px;">🎯 บทบาทลูกนิ่ง: ${[p.penalties_order === 1 ? "⚽ จุดโทษ #1" : "", p.direct_freekicks_order === 1 ? "🎯 ฟรีคิก #1" : "", p.corners_and_indirect_freekicks_order === 1 ? "🚩 เตะมุม #1" : ""].filter(Boolean).join(" • ") || "ไม่มี"}</div>
          <div style="margin-top:4px;">🏥 สถานะ/อาการเจ็บ: ${p.news ? `<span style="color:#dc2626;">${translateInjuryNews(p.news)}</span>` : '<span style="color:#059669;">✅ ฟิตสมบูรณ์</span>'}</div>
          <div style="margin-top:6px;">🗓️ โปรแกรม 6 นัดหน้า: <div id="pdFixtures" style="display:flex;gap:4px;flex-wrap:wrap;margin-top:4px;">${ex.fixturesHtml}</div></div>
        </div>
      </div>
      ${(state.teamData?.lineup?.starters || []).some((s) => Number(s.id) === pid) ? `<div style="margin-top:10px;display:flex;gap:8px;"><button type="button" id="setCaptainModalBtn" class="btn btn-primary btn-sm" style="flex:1;">©️ ตั้งกัปตัน</button><button type="button" id="swapLineupModalBtn" class="btn btn-secondary btn-sm" style="flex:1;">🔄 สลับลงสำรอง</button></div>` : (state.teamData?.lineup?.bench || []).some((b) => Number(b.id) === pid) ? `<div style="margin-top:10px;"><button type="button" id="swapLineupModalBtn" class="btn btn-primary btn-sm" style="width:100%;">🔄 สลับขึ้นตัวจริง</button></div>` : ""}`;
    // Past 6 matches + next 5 xPts chart (code in /tabs/player.js)
    loadTabModule("player")
      .then((m) => m.renderTrend(pid))
      .catch(() => $("#pdTrend")?.remove());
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
    // Explain block: uses the scout record's own explain, or the cached /api/players row.
    const paintExplain = () => {
      const el = $("#pdExplain");
      if (!el) return;
      const cached = playerListCache?.get(Number(pid));
      el.innerHTML = explainBlockHtml({ ...p, explain: p.explain || cached?.explain });
    };
    paintExplain();
    // Fill form / CS% / 6-GW fixtures once the /api/players and fixture-matrix caches are loaded
    Promise.all([ensurePlayerListCache(), ensureFixtureMatrix()]).then(() => {
      if (modal.classList.contains("hidden") || modal.dataset.pid !== String(pid)) return;
      paintPlayerDetailExtras(p, liveRow);
      paintExplain();
    });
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

  // #guideModal: opened from header; closes via ✕, backdrop click, or Esc; focus returns to the opener
  const guideModal = $("#guideModal");
  const guideCard = guideModal?.querySelector(".card");
  let guideReturnFocus = null;
  const isGuideOpen = () => !!guideModal && !guideModal.classList.contains("hidden");
  const openGuide = () => {
    if (!guideModal || isGuideOpen()) return;
    guideReturnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    guideModal.classList.remove("hidden");
    $("#closeGuideBtn")?.focus();
  };
  const closeGuide = () => {
    if (!isGuideOpen()) return;
    guideModal.classList.add("hidden");
    const back = guideReturnFocus;
    guideReturnFocus = null;
    if (back && document.contains(back)) back.focus();
  };
  $("#guideBtn")?.addEventListener("click", openGuide);
  $("#closeGuideBtn")?.addEventListener("click", closeGuide);
  guideModal?.addEventListener("click", (e) => {
    if (e.target === guideModal) closeGuide();
  });
  document.addEventListener(
    "keydown",
    (e) => {
      if (!isGuideOpen()) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        closeGuide();
        return;
      }
      if (e.key === "Tab" && guideCard) {
        const focusable = [
          ...guideCard.querySelectorAll('button:not([disabled]), a[href], input, select, textarea, [tabindex]:not([tabindex="-1"])'),
        ];
        if (!focusable.length) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (e.shiftKey && (document.activeElement === first || !guideCard.contains(document.activeElement))) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && (document.activeElement === last || !guideCard.contains(document.activeElement))) {
          e.preventDefault();
          first.focus();
        }
      }
    },
    true
  );

  $("#refreshLiveBtn")?.addEventListener("click", () => {
    const tid = state.teamId || Number($("#teamIdInput")?.value);
    if (!tid) return showError("กรุณากรอกเลข FPL Team ID และโหลดทีมก่อนครับ");
    loadLivePoints(tid, { force: true });
    clearApiCache(`/api/gw-review/${tid}`);
    loadGwReview(tid);
  });

  $("#leagueShowAll")?.addEventListener("click", (e) => {
    const btn = e.currentTarget;
    btn.dataset.all = btn.dataset.all === "1" ? "0" : "1";
    btn.textContent = btn.dataset.all === "1" ? "แสดงแค่ใกล้ฉัน" : "แสดงทั้งหมด";
    $("#loadLeagueBtn")?.click();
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
    if (navigator.onLine === false) {
      return showError("ออฟไลน์ — ยังโหลดตารางลีกไม่ได้ กรุณาเชื่อมต่ออินเทอร์เน็ตแล้วลองใหม่");
    }
    try {
      showLoading(`กำลังโหลดตารางลีก #${lid}...`);
      const res = await apiGet(`/api/league/${lid}`);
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
              const nameAttr = (r.entry_name || "").replace(/"/g, "&quot;");
              return `
          <tr>
            <td><strong>#${r.rank}</strong></td>
            <td><strong class="rival-name-link" data-entry="${r.entry}" data-name="${nameAttr}" title="คลิกเพื่อเทียบ Diff" style="cursor:pointer;">${r.entry_name}</strong> <span class="muted">(${r.player_name})</span></td>
            <td>${r.event_total}</td>
            <td><strong>${r.total}</strong>${gapHtml}</td>
            <td class="rival-chips-cell">${renderRivalChips(r.chips_history, gwNow)}</td>
            <td>
              <button class="btn btn-secondary btn-sm scout-rival-btn" data-entry="${r.entry}" type="button">👁️ ส่องทีม</button>
              <button class="btn btn-primary btn-sm diff-rival-btn" data-entry="${r.entry}" data-name="${(r.entry_name || "").replace(/"/g, "&quot;")}" type="button">⚔️ เทียบ Diff</button>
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
    balanced: { prev_max: 10, l5: 25, season: 30, l3: 10, l1: 5, l10: 20, venue: 30 },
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
        if (!b.closest(".mode-tabs, .wcx-seg")) {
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
    state.customCreators = custom;
    const hidden = getHiddenCreators().filter((x) => x !== id);
    state.hiddenCreators = hidden;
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

  // Item 27: bypass cache & recalculate team + scout
  $("#modelBypassBtn")?.addEventListener("click", bypassCacheAndRecalculate);

  // Item 28: local model weight presets
  renderMwPresetSelect();
  $("#mwPresetLoadBtn")?.addEventListener("click", loadSelectedMwPreset);
  $("#mwPresetSaveBtn")?.addEventListener("click", saveCurrentAsMwPreset);
  $("#mwPresetDeleteBtn")?.addEventListener("click", deleteSelectedMwPreset);

  // Model weights admin save/reset
  $("#modelSaveBtn")?.addEventListener("click", async () => {
    const readNum = (sel, def) => {
      const v = $(sel)?.value;
      return v === "" || v === undefined ? def : Number(v);
    };
    const payload = {
      prev_max: readNum("#mwPrevMax", 10),
      l5: readNum("#mwL5", 25),
      season: readNum("#mwSeason", 30),
      l3: readNum("#mwL3", 10),
      l1: readNum("#mwL1", 5),
      l10: readNum("#mwL10", 20),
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
    const defaults = { prev_max: 10, l5: 25, season: 30, l3: 10, l1: 5, l10: 20, venue: 30 };
    $("#mwPrevMax").value = 10;
    $("#mwL5").value = 25;
    $("#mwSeason").value = 30;
    $("#mwL3").value = 10;
    $("#mwL1").value = 5;
    $("#mwL10").value = 20;
    $("#mwVenue").value = 30;
    updateModelWeightSummary();
    await window.FPLCloud?.saveModelWeights?.(defaults);
    $("#modelAdminBadge").textContent = "↺ คืนค่าเริ่มต้นแล้ว";
  });
}

document.addEventListener("DOMContentLoaded", initApp);

// Global Escape handler for sharePreviewModal & playerDetailModal
document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  const shareM = document.getElementById("sharePreviewModal");
  const playerM = document.getElementById("playerDetailModal");
  if (shareM && !shareM.classList.contains("hidden")) {
    shareM.classList.add("hidden");
  } else if (playerM && !playerM.classList.contains("hidden")) {
    playerM.classList.add("hidden");
  }
});
