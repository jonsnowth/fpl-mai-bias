/* FPL NBA — Clean UX/UI Frontend Controller */

// Startup cleanup: drop localStorage keys this app no longer uses. Every key the app writes
// must be listed here (exact or prefix), or it is wiped on the next page load.
(function cleanupLocalStorageOnStartup() {
  try {
    const keep = new Set([
      "fpl_theme", "fpl_font", "fpl_font_scale", "fpl_saved_teams", "fpl_std_cols",
      "fpl_mw_cache", "fpl_scout_colset", "fpl_tr_adv", "fpl_shortlist_v1", "fpl_last_team", "fpl_my_team", "fpl_density",
    ]);
    const keepPrefix = ["fpl_lineup_", "fpl_wk_ticks_", "fpl_snap_"];
    const keys = [];
    for (let i = 0; i < localStorage.length; i++) keys.push(localStorage.key(i));
    keys.forEach((k) => {
      if (k !== null && !keep.has(k) && !keepPrefix.some((p) => k.startsWith(p))) localStorage.removeItem(k);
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
  savedTeams: (() => {
    try {
      const a = JSON.parse(localStorage.getItem("fpl_saved_teams") || "[]");
      return Array.isArray(a) ? a.filter((x) => x && Number(x.id) > 0).slice(0, 8) : [];
    } catch {
      return [];
    }
  })(), // Multi-Team Switcher list (localStorage + cloud profile): [{ id, name }]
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
  const v = Math.max(1, Math.min(5, Number(fdr || 3)));
  // Base class (1-5) plus a finer 9-step shade (s10..s50, every 0.5) for fractional FDRs
  const step = Math.round(v * 2) * 5;
  return `fdr-${Math.round(v)} fdr-s${step}`;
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

// Photo shirts (static/shirts/XXX.png) for clubs we have; GKs and other clubs keep the SVG silhouette
const SHIRT_IMG_TEAMS = new Set("ARS BOU AVL BRE BHA CHE COV CRY EVE FUL HUL IPS LEE LIV MCI MUN NEW NFO SUN TOT".split(" "));

function renderKitSvg(teamShort, pos) {
  const isGk = Number(pos) === 1;
  if (!isGk && SHIRT_IMG_TEAMS.has(teamShort)) {
    return `<img class="kit-img" src="/shirts/${teamShort}.png?v=2" alt="" aria-hidden="true" decoding="async" draggable="false">`;
  }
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

const SK_LINES = '<div class="skeleton-line w-60"></div><div class="skeleton-line w-90"></div><div class="skeleton-line w-75"></div>';
const SK_PITCH = `<div class="sk-pitch">${[1, 4, 4, 2].map((n) => `<div class="sk-row">${'<div class="sk-shirt"></div>'.repeat(n)}</div>`).join("")}</div>`;
function showLoading(text = "กำลังดึงข้อมูลและคำนวณ...", { pitch = false } = {}) {
  $("#loadingText").textContent = text;
  const box = $("#loadingOverlay .skeleton-card-box");
  if (box) box.innerHTML = pitch ? SK_PITCH : SK_LINES;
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
  if (Array.isArray(saved.savedTeams) && saved.savedTeams.length) {
    // union: cloud list + teams added on this device before sign-in
    const seen = new Set();
    state.savedTeams = [...state.savedTeams, ...saved.savedTeams]
      .filter((x) => x && Number(x.id) > 0 && !seen.has(Number(x.id)) && seen.add(Number(x.id)))
      .slice(0, 8);
    try { localStorage.setItem("fpl_saved_teams", JSON.stringify(state.savedTeams)); } catch {}
    renderSavedTeamsPills();
  }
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
    if (savedId && !(urlId && urlId !== savedId)) {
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

const API_BASE =
  window.location.hostname.endsWith(".web.app") || window.location.hostname.endsWith(".firebaseapp.com")
    ? "https://fpl-mai-bias.onrender.com"
    : "";

// Global "loading" pill: any API call in flight shows it; slow calls explain the Render cold start.
const netLoad = { n: 0, slowTimer: null, hideTimer: null };
function netLoadUI() {
  let el = document.getElementById("netLoad");
  if (!el) {
    el = document.createElement("div");
    el.id = "netLoad";
    el.className = "net-load";
    el.setAttribute("role", "status");
    el.innerHTML = `<div class="net-load-bar"></div><div class="net-load-pill"><span class="load-spin"></span><span class="net-load-txt">กำลังโหลดข้อมูล…</span></div>`;
    document.body.appendChild(el);
  }
  return el;
}
function netLoadStart() {
  netLoad.n += 1;
  if (netLoad.n !== 1) return;
  clearTimeout(netLoad.hideTimer);
  const el = netLoadUI();
  el.classList.remove("is-soft");
  el.querySelector(".net-load-txt").textContent = "กำลังโหลดข้อมูล…";
  el.classList.remove("is-err");
  el.classList.add("on");
  clearTimeout(netLoad.slowTimer);
  clearInterval(netLoad.tick);
  const t0 = Date.now();
  // Render's free server sleeps when idle: after a few seconds say so, with a running count
  netLoad.slowTimer = setTimeout(() => {
    const paint = () => {
      if (netLoad.n <= 0) return clearInterval(netLoad.tick);
      const sec = Math.round((Date.now() - t0) / 1000);
      el.querySelector(".net-load-txt").textContent =
        sec < 45 ? "⏳ กำลังคำนวณข้อมูลล่าสุด อาจใช้เวลาสักครู่" : "ยังโหลดอยู่… ถ้านานเกิน 1 นาที ลองรีเฟรชหน้า";
    };
    paint();
    netLoad.tick = setInterval(paint, 1000);
  }, 5000);
}
// Wake the backend as soon as the page opens (cheap, fire-and-forget), so the first real request
// is less likely to land on a sleeping server.
if (typeof API_BASE !== "undefined") {
  try {
    fetch(`${API_BASE}/api/health`, { cache: "no-store" }).catch(() => {});
  } catch (_) {}
}
function netLoadEnd(failed) {
  netLoad.n = Math.max(0, netLoad.n - 1);
  const el = netLoadUI();
  if (failed) {
    el.classList.add("is-err");
    el.querySelector(".net-load-txt").textContent = "⚠️ โหลดข้อมูลไม่สำเร็จ";
  }
  if (netLoad.n > 0) return;
  clearTimeout(netLoad.slowTimer);
  clearInterval(netLoad.tick);
  netLoad.hideTimer = setTimeout(() => el.classList.remove("on", "is-err"), failed || el.classList.contains("is-err") ? 2500 : 150);
}
async function trackedFetch(url, opts, quiet = false) {
  if (quiet) return fetch(url, opts); // background refresh: the page already shows cached data
  netLoadStart();
  let ok = false;
  try {
    const res = await fetch(url, opts);
    ok = res.status < 500;
    return res;
  } finally {
    netLoadEnd(!ok);
  }
}

async function apiGet(url, { quiet = false } = {}) {
  let res;
  try {
    res = await trackedFetch(`${API_BASE}${url}`, undefined, quiet);
  } catch (err) {
    // No network (or server unreachable): fall back to this device's saved copy, up to a week old
    const snap = readSnap(url, 7 * 24 * 3600 * 1000);
    if (snap) {
      if (!quiet) showQuickToast?.(`📴 เชื่อมต่อไม่ได้ · แสดงข้อมูลที่บันทึกไว้เมื่อ ${snapAgeText(snap.at)}`);
      return snap.data;
    }
    throw err;
  }
  // FPL itself is down (usually the game update right after a deadline): use the saved copy if there is one
  if (res.status === 503) {
    const snap = readSnap(url, 7 * 24 * 3600 * 1000);
    if (snap) {
      if (!quiet) showQuickToast?.(`⏳ FPL กำลังอัปเดตเกม · แสดงข้อมูลที่บันทึกไว้เมื่อ ${snapAgeText(snap.at)}`);
      return snap.data;
    }
  }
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
// Saved answers (stale-while-revalidate): the page draws the last answer for the same request at once,
// then refreshes it in the background. Kept on this device, per exact URL, for at most maxAgeMs.
const SNAP_PREFIX = "fpl_snap_";
const SNAP_MAX_TEAMS = 3;
function snapKey(url) {
  return SNAP_PREFIX + url;
}
function readSnap(url, maxAgeMs) {
  try {
    const v = JSON.parse(localStorage.getItem(snapKey(url)) || "null");
    return v && Date.now() - v.at < maxAgeMs ? v : null;
  } catch (_) {
    return null;
  }
}
function writeSnap(url, data) {
  const put = () => localStorage.setItem(snapKey(url), JSON.stringify({ at: Date.now(), data }));
  try {
    // one snapshot per kind of page (overview) and the few most recent teams
    const kind = url.split("?")[0].replace(/\/\d+$/, "/");
    const same = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k?.startsWith(SNAP_PREFIX) && k !== snapKey(url) && k.slice(SNAP_PREFIX.length).split("?")[0].replace(/\/\d+$/, "/") === kind) same.push(k);
    }
    const keep = kind === "/api/team/" ? SNAP_MAX_TEAMS - 1 : 0;
    same
      .map((k) => [k, JSON.parse(localStorage.getItem(k) || "{}").at || 0])
      .sort((a, b) => b[1] - a[1])
      .slice(keep)
      .forEach(([k]) => localStorage.removeItem(k));
    put();
  } catch (_) {
    // quota full: drop every snapshot and try once more
    try {
      Object.keys(localStorage).filter((k) => k.startsWith(SNAP_PREFIX)).forEach((k) => localStorage.removeItem(k));
      put();
    } catch (__) {}
  }
}
function snapAgeText(at) {
  const min = Math.round((Date.now() - at) / 60000);
  if (min < 1) return "เมื่อสักครู่";
  if (min < 60) return `${min} นาทีที่แล้ว`;
  return `${Math.round(min / 60)} ชม.ที่แล้ว`;
}
// Public, team-independent answers copied to a CDN by .github/workflows/cdn-data.yml
const CDN_DATA = "https://raw.githubusercontent.com/jonsnowth/fpl-mai-bias/cdn-data/";
function cdnSnap(name, maxAgeMs) {
  return fetch(CDN_DATA + name, { cache: "no-cache" })
    .then((r) => (r.ok ? r.json() : null))
    .then((v) => {
      const atMs = v ? Date.parse(v.at) : NaN;
      return v && Date.now() - atMs < maxAgeMs ? { ...v, atMs } : null;
    })
    .catch(() => null);
}
// Small "showing saved data, refreshing" pill while a background refresh runs (no blocking overlay)
const refreshing = new Map(); // key -> snapshot time
function setRefreshing(key, on, at) {
  if (on) refreshing.set(key, at || Date.now());
  else refreshing.delete(key);
  const el = netLoadUI();
  if (netLoad.n > 0) return; // a real (blocking) load owns the pill
  if (refreshing.size > 0) {
    const oldest = Math.min(...refreshing.values());
    el.querySelector(".net-load-txt").textContent = `ข้อมูลเมื่อ ${snapAgeText(oldest)} · กำลังอัปเดต…`;
    el.classList.remove("is-err");
    el.classList.add("on", "is-soft");
  } else {
    el.classList.remove("on", "is-soft");
  }
}

// ?team=<id> in the address (shared links) — it wins over the team saved in the cloud profile
function urlTeamId() {
  const v = new URLSearchParams(window.location.search).get("team");
  return v && /^\d+$/.test(v) ? Number(v) : null;
}

async function apiPost(url, payload) {
  const res = await trackedFetch(`${API_BASE}${url}`, {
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

// The overview (players index, poll, matrix, Best XI) must use the same model weights as the team view,
// or the same player shows two different xPts. Re-fetch it whenever the weights in use have changed.
let overviewApplier = null;
let overviewSyncing = null;
function syncOverviewWeights() {
  const mw = getModelWeightsParam();
  if (!overviewApplier || state.overviewMw === mw || overviewSyncing === mw) return;
  overviewSyncing = mw;
  const url = `/api/overview?mw=${encodeURIComponent(mw)}`;
  apiGet(url)
    .then((ov) => {
      writeSnap(url, ov);
      if (getModelWeightsParam() !== mw) return;
      state.overviewMw = mw;
      playerListCache = null;
      playerListPromise = null;
      overviewApplier(ov);
    })
    .catch(() => {})
    .finally(() => {
      if (overviewSyncing === mw) overviewSyncing = null;
    });
}

// Model weights live in Firestore, which loads lazily after first render. Without this the first
// team/overview load used the HTML default weights and then loaded everything again ~2s later.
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

async function initApp() {
  applyCachedModelWeights();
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
    // Index-driven cards must redraw when the index is refetched with the user's model weights
    renderFormFixtureMatrix();
    renderBest11FormCard();
  };

  // Last team opened on this device: start it now from its snapshot, without waiting for Firebase
  const lastTeam = (() => {
    const v = Number(localStorage.getItem("fpl_last_team") || 0);
    return v > 0 ? v : null;
  })();
  try {
    overviewApplier = applyOverview;
    state.overviewMw = getModelWeightsParam();
    const ovUrl = `/api/overview?mw=${encodeURIComponent(state.overviewMw)}`;
    const ovSnap = readSnap(ovUrl, 24 * 3600 * 1000);
    if (ovSnap) {
      applyOverview(ovSnap.data);
      setRefreshing("overview", true, ovSnap.at);
      apiGet(ovUrl, { quiet: true })
        .then((fresh) => {
          writeSnap(ovUrl, fresh);
          if (state.overviewMw === getModelWeightsParam() && ovUrl.endsWith(encodeURIComponent(state.overviewMw))) {
            playerListCache = null;
            playerListPromise = null;
            applyOverview(fresh);
          }
        })
        .catch(() => {})
        .finally(() => setRefreshing("overview", false));
    }
    const urlTeamEarly = urlTeamId();
    if (!urlTeamEarly && lastTeam && !state.teamId) loadTeam(lastTeam, false, false);
    if (!ovSnap) {
      // No copy on this device: race Render against the CDN copy (same weights only); the live
      // answer replaces the CDN one when it lands.
      showLoading("กำลังโหลดข้อมูลนักเตะและโปรแกรมพรีเมียร์ลีก...");
      const live = apiGet(ovUrl);
      const cdn = cdnSnap("overview.json", 6 * 3600 * 1000).then((v) => (v && v.mw === state.overviewMw ? v : null));
      const first = await new Promise((resolve, reject) => {
        let liveErr = null;
        let cdnDone = false;
        live.then((d) => resolve({ d, src: "live" }), (e) => {
          liveErr = e;
          if (cdnDone) reject(e);
        });
        cdn.then((v) => {
          cdnDone = true;
          if (v) resolve({ d: v.data, src: "cdn", at: v.atMs });
          else if (liveErr) reject(liveErr);
        });
      });
      applyOverview(first.d);
      if (first.src === "live") writeSnap(ovUrl, first.d);
      else {
        hideLoading();
        setRefreshing("overview", true, first.at);
        live
          .then((fresh) => {
            writeSnap(ovUrl, fresh);
            if (state.overviewMw === getModelWeightsParam()) {
              playerListCache = null;
              playerListPromise = null;
              applyOverview(fresh);
            }
          })
          .catch(() => {})
          .finally(() => setRefreshing("overview", false));
      }
    }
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
    // Transfers tab code is needed right after any team load: fetch it once the page is idle.
    (window.requestIdleCallback || ((fn) => setTimeout(fn, 1500)))(() => loadTabModule("transfers").catch(() => {}));
  }
}

// Thai explanation of the timing advice (same thresholds as fpl_engine/client.py: 0 / 6 / 24 hours)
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
  void fetchedAt;
  const hrs = typeof gwCtx.hours_until_deadline === "number" && gwCtx.hours_until_deadline > 0 ? ` (เหลือ ${gwCtx.hours_until_deadline.toFixed(1)} ชม.)` : "";
  $("#deadlinePill").textContent = `GW${gwCtx.next_gw}`;
  $("#deadlinePill").title = adviceTip;
  const dt = $("#deadlineText");
  if (dt) { dt.textContent = `ปิด ${shortDl.replace(/\/\d{4}/, "").replace(/\s*น\.$/, "")}${hrs}`; dt.title = gwCtx.timing_advice || adviceTip; }
  $("#gwSubtitle").textContent = gwCtx.fetched_at_thai ? `อัปเดต ${gwCtx.fetched_at_thai}` : "";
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
  // Deals already simulated in the sandbox: recommendations start from that squad/FT/bank
  const sim = (state.appliedSim || []).map((x) => `${x.out_id}:${x.in_id}`);
  if (sim.length) params.set("sim", sim.join(","));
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
      updateSimBadge();
      return loadTabModule("transfers").then((m) => m.renderTransfersTab(tr)).then(() => tr);
    })
    .finally(() => setTransfersPending(false));
}

// Pitch sheet "sell this player": jump to the transfer tab's replacement finder with that player picked
async function openReplacementsFor(pid, modal) {
  modal?.classList.add("hidden");
  const tid = state.teamId;
  if (!tid) return;
  switchToTab("transfers");
  activateSubTab("data-tr-sub", "rec", "tr-sub-");
  if (!(state.transferData && transfersLoadedForTeam === tid)) await loadTransfersForTeam(tid);
  const sel = $("#replOutSelect");
  if (!sel) return;
  if ([...sel.options].some((o) => Number(o.value) === pid)) {
    sel.value = String(pid);
    sel.dispatchEvent(new Event("change", { bubbles: true }));
  }
  const box = $("#replacementBox");
  // the finder sits in nested accordions: open every one around it
  for (let d = box?.closest("details"); d; d = d.parentElement?.closest("details")) d.open = true;
  // after the tab switch / re-render settles, otherwise the page jumps back to the top
  setTimeout(() => box?.scrollIntoView({ behavior: "smooth", block: "start" }), 350);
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
// Lineup edits (swaps, C/VC, auto-pick) are also kept on this device per team + GW, so a refresh
// doesn't throw them away even when signed out. Only who starts / sits / wears the armband is stored.
const LOCAL_LINEUP_KEY = (tid) => `fpl_lineup_${tid}`;
function saveLocalLineup() {
  const tid = state.teamId;
  const lu = state.teamData?.lineup;
  if (!tid || !lu?.starters?.length) return;
  const slim = (p) => ({ id: Number(p.id), is_captain: !!p.is_captain, is_vice_captain: !!p.is_vice_captain });
  try {
    localStorage.setItem(LOCAL_LINEUP_KEY(tid), JSON.stringify({ gw: Number(lu.gw), starters: lu.starters.map(slim), bench: (lu.bench || []).map(slim), at: Date.now() }));
  } catch (_) {}
}
function getLocalLineup(tid, gw) {
  try {
    const v = JSON.parse(localStorage.getItem(LOCAL_LINEUP_KEY(tid)) || "null");
    return v && Number(v.gw) === Number(gw) && v.starters?.length === 11 ? v : null;
  } catch (_) {
    return null;
  }
}
function clearLocalLineup(tid) {
  try {
    localStorage.removeItem(LOCAL_LINEUP_KEY(tid));
  } catch (_) {}
}
function getSavedOverrides(tid, nextGw = 0) {
  if (!tid) return null;
  const ov = state.cloudProfile?.savedOverrides?.[tid];
  if (!ov || !ov.gw) return null;
  if (nextGw && Number(ov.gw) !== Number(nextGw)) return null;
  return ov;
}
let teamLoadInFlight = null;
const teamFresh = new Map(); // url -> fresh answer that replaces a snapshot already on screen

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

  const teamMw = getModelWeightsParam();
  params.set("mw", teamMw);
  try {
    // force_refresh is sent on the URL only
    const forceParam = forceRefresh ? "&force_refresh=1" : "";
    const reqUrl = `/api/team/${teamId}?${params.toString()}${forceParam}`;
    if (teamLoadInFlight === reqUrl) return; // identical load already running — it will render
    const seq = ++teamLoadSeq;
    teamLoadInFlight = reqUrl;
    if (forceRefresh) clearApiCache();
    let teamData;
    let fromSnap = null;
    try {
      if (teamFresh.has(reqUrl)) {
        teamData = teamFresh.get(reqUrl);
        teamFresh.delete(reqUrl);
      } else if (!forceRefresh && !useOverrides && (fromSnap = readSnap(reqUrl, 6 * 3600 * 1000))) {
        teamData = fromSnap.data;
      } else {
        showLoading(`กำลังโหลดทีม #${teamId}...`, { pitch: true });
        teamData = await apiGet(reqUrl);
        writeSnap(reqUrl, teamData);
      }
    } finally {
      if (teamLoadInFlight === reqUrl) teamLoadInFlight = null;
    }
    if (seq !== teamLoadSeq) return; // a newer load (other team or settings) took over
    try { localStorage.setItem("fpl_last_team", String(teamId)); } catch (_) {}
    if (fromSnap) {
      // Drawn from this device's saved copy: fetch the current one quietly and redraw only if it changed
      const snapJson = JSON.stringify(fromSnap.data);
      setRefreshing("team", true, fromSnap.at);
      apiGet(reqUrl, { quiet: true })
        .then((fresh) => {
          writeSnap(reqUrl, fresh);
          if (seq !== teamLoadSeq || JSON.stringify(fresh) === snapJson) return;
          teamFresh.set(reqUrl, fresh);
          loadTeam(teamId, false, false);
        })
        .catch(() => {})
        .finally(() => setRefreshing("team", false));
    }
    state.teamData = teamData;
    state.teamMw = teamMw;
    // Saved weights arrived while this request was in flight: load again with them
    if (getModelWeightsParam() !== teamMw) setTimeout(() => loadTeam(teamId, false, false), 0);
    state.transferData = null;
    $("#transfersContent")?.classList.add("hidden");
    $("#transfersEmptyState")?.classList.remove("hidden");
    transfersLoadedForTeam = null;
    state.sandboxOutIds = [];
    state.sandboxSwaps = [];
    state.appliedSim = [];
    state.sandboxSimStatus = null;
    let savedSquad = forceRefresh ? null : getSavedSquad(teamId);
    // No cloud save (or signed out): fall back to the lineup edited on this device for this GW,
    // as long as it is still exactly the real 15 (a transfer since then makes it stale).
    if (!savedSquad && !forceRefresh) {
      const loc = getLocalLineup(teamId, teamData.lineup?.gw);
      const real = new Set([...(teamData.lineup?.starters || []), ...(teamData.lineup?.bench || [])].map((p) => Number(p.id)));
      const ids = loc ? [...loc.starters, ...loc.bench].map((p) => Number(p.id)) : [];
      if (loc && ids.length === real.size && ids.every((i) => real.has(i))) savedSquad = { starters: loc.starters, bench: loc.bench, localOnly: true };
      else if (loc) clearLocalLineup(teamId);
    }
    // A save that still holds a player already sold on FPL is out of date: show the real squad.
    const soldOnFpl = new Set((teamData.manager?.pending_transfers || []).map((t) => Number(t.out)));
    if (savedSquad && [...(savedSquad.starters || []), ...(savedSquad.bench || [])].some((p) => soldOnFpl.has(Number(p.id)))) {
      savedSquad = null;
    }
    if (savedSquad?.starters?.length === 11) {
      // The save keeps who starts / sits / captains, but numbers (xPts, fixtures, status) come from the
      // fresh load, so the saved team never shows stale xPts from an older model or weights.
      const fresh = new Map(
        [...(teamData.lineup.starters || []), ...(teamData.lineup.bench || [])].map((p) => [Number(p.id), p])
      );
      const refresh = (p) => {
        const f = fresh.get(Number(p.id));
        return f ? { ...p, ...f, is_captain: p.is_captain ?? f.is_captain, is_vice_captain: p.is_vice_captain ?? f.is_vice_captain } : p;
      };
      const starters = savedSquad.starters.map(refresh);
      const bench = (savedSquad.bench || teamData.lineup.bench).map(refresh);
      const cap = starters.find((p) => p.is_captain) || null;
      const xi = starters.reduce((sum, p) => sum + Number(p.xpts || 0), 0);
      teamData.lineup = {
        ...teamData.lineup,
        starters,
        bench,
        starting_xpts_with_captain: Math.round((xi + Number(cap?.xpts || 0)) * 100) / 100,
      };
      state.savedSquadTid = Number(teamId);
      state.sandboxSwaps = Array.isArray(savedSquad.sandboxSwaps) ? savedSquad.sandboxSwaps : [];
      state.sandboxOutIds = state.sandboxSwaps.map((x) => x.out_id);
      // Players in the saved squad that are not in the real one are simulated deals: carry them into
      // the transfer plan too, so it starts from the squad shown on the pitch. Older saves have no
      // appliedSim list, so pair the differences by position.
      const realIds = new Set(fresh.keys());
      const savedIds = new Set([...starters, ...bench].map((p) => Number(p.id)));
      const valid = (Array.isArray(savedSquad.appliedSim) ? savedSquad.appliedSim : []).filter(
        (x) => realIds.has(Number(x.out_id)) && savedIds.has(Number(x.in_id))
      );
      if (!valid.length) {
        const outs = [...fresh.values()].filter((p) => !savedIds.has(Number(p.id)));
        const ins = [...starters, ...bench].filter((p) => !realIds.has(Number(p.id)));
        outs.forEach((o) => {
          const i = ins.findIndex((x) => Number(x.pos) === Number(o.pos));
          if (i >= 0) valid.push({ out_id: Number(o.id), in_id: Number(ins.splice(i, 1)[0].id) });
        });
      }
      state.appliedSim = valid.map((x) => ({ out_id: Number(x.out_id), in_id: Number(x.in_id) }));
    }

    // If a cloud-restored FT/bank override was for an older GW (before deadline), clear it and reload real FPL values.
    const curNextGw = Number(teamData.gw_ctx?.next_gw || 0);
    if (useOverrides && !saveCloud && curNextGw && Number(state.cloudProfile?.overrideGw || 0) !== curNextGw) {
      state.cloudProfile = { ...(state.cloudProfile || {}), ftOverride: null, bankOverride: null, overrideGw: null };
      syncProfileToCloud({ ftOverride: null, bankOverride: null, overrideGw: null });
      return loadTeam(teamId, false, false, forceRefresh);
    }

    if (!useOverrides) {
      $("#ftOverrideInput").value = teamData.manager.available_ft;
      $("#bankOverrideInput").value = (teamData.manager.bank / 10).toFixed(1);
    }
    const hasCloudSavedSquad = !!getSavedSquad(state.teamId) || !!savedSquad?.localOnly;
    $("#resetSavedSquadBtn")?.classList.toggle("hidden", !(hasCloudSavedSquad && !forceRefresh));
    // Transfers already made on FPL for the upcoming GW are applied by the server (squad, bank, FT),
    // so an older saved FT/bank override would undo them: skip it and say what was applied.
    const pendingTr = teamData.manager?.pending_transfers || [];
    const rawSavedOv = state.cloudProfile?.savedOverrides?.[teamId];
    if (rawSavedOv && (!rawSavedOv.gw || (curNextGw && Number(rawSavedOv.gw) !== curNextGw))) {
      const savedOverrides = { ...(state.cloudProfile?.savedOverrides || {}) };
      delete savedOverrides[teamId];
      state.cloudProfile = { ...(state.cloudProfile || {}), savedOverrides };
      syncProfileToCloud({ savedOverrides });
    }
    const savedOv = forceRefresh || useOverrides || pendingTr.length ? null : getSavedOverrides(teamId, curNextGw);
    if (pendingTr.length && !useOverrides) {
      showQuickToast(
        `รวมการย้ายตัวที่ทำไปแล้ว ${pendingTr.length} ตัว: ${pendingTr.map((t) => `${t.out_name} ➔ ${t.in_name}`).join(", ")} • เงิน/FT คำนวณจากของจริงแล้ว`
      );
    }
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
        overrideGw: useOverrides ? (curNextGw || null) : null,
        horizon: state.horizon,
      });
    }

    renderHeaderContext(teamData.gw_ctx);
    renderManagerMeta(teamData.manager);
    renderPitchTab(teamData);
    loadSquadInjuryNewsBanner(teamData);
    renderChipPlannerLazy();
    try { window.FPLTabs?.transfers?.renderSandbox(); } catch {}
    if ($("#tab-live")?.classList.contains("active")) {
      loadLivePoints(teamId);
      loadGwReview(teamId);
    }
    if ($("#tab-postreview")?.classList.contains("active")) {
      loadPostGwReview(teamId);
    }
    setTimeout(() => {
      if (state.teamId === teamId && !state.transferData && seq === teamLoadSeq) {
        fetchTransfers(teamId, { forceRefresh }).catch(() => {}); // the button still works if this fails
      }
    }, 1500);
  } catch (err) {
    const eb = $("#errorBanner");
    if (eb) {
      // FPL answers 503 for a while after each deadline while it updates the game
      const fplBusy = /FPL API ไม่ว่าง \(5\d\d\)/.test(err.message || "");
      const msg = fplBusy
        ? "⏳ FPL กำลังอัปเดตเกมหลังปิด Deadline (ปกติ 30–90 นาที) ระหว่างนี้ยังดึงทีมไม่ได้ ลองใหม่อีกครั้งภายหลังครับ"
        : `❌ โหลดทีมไม่สำเร็จ: ${err.message || "เกิดข้อผิดพลาด"}`;
      eb.innerHTML = `<span>${msg}</span> <button type="button" id="retryLoadTeamBtn" class="btn btn-secondary btn-sm" style="margin-left:8px;">🔄 ลองใหม่</button>`;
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
  // #managerBar stays hidden: its stats moved to the live tab and the FT/bank overrides live in the settings popover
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
  // Manager stats moved to the live-points tab; the header keeps only the team name and chips
  // Team name sits in the top bar, beside the Google login button (stays visible while scrolling)
  const topName = $("#topbarTeamName");
  if (topName) {
    topName.innerHTML = `👤 ${mgr.team_name} <span class="ttn-caret" aria-hidden="true">▾</span>`;
    topName.classList.remove("hidden");
  }
  updateViewingBar();
  $("#managerMeta").innerHTML = "";
  // Chips (WC/FH/BB/TC) live on the pitch tab, next to the lineup they affect
  const pitchChips = $("#pitchChips");
  if (pitchChips) pitchChips.innerHTML = `<span style="display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap;">${chipsHtml}</span>`;
  const liveStats = $("#liveManagerStats");
  if (liveStats) liveStats.innerHTML = `
    <div style="${kpiCard}"><span class="muted" style="font-size:11px;">แต้มรวม • อันดับโลก</span><span style="display:inline-flex;align-items:center;gap:5px;font-size:13px;color:var(--text);"><strong>${Number(mgr.overall_points).toLocaleString()}</strong> <span class="muted">(#${currRank.toLocaleString()})</span> ${rankBadge}</span></div>
    <div style="${kpiCard}"><span class="muted" style="font-size:11px;">💎 มูลค่าทีม</span><strong style="font-size:13px;color:var(--emerald-bright);">${fmtCost(mgr.total_market_value || mgr.total_sellable_value)}</strong></div>
    <div style="${kpiCard}"><span class="muted" style="font-size:11px;">💰 ขายจริง</span><strong style="font-size:13px;color:var(--text);">${fmtCost(mgr.total_sellable_value)}</strong></div>
    <div style="${kpiCard}"><span class="muted" style="font-size:11px;">💵 เงินสด</span><strong style="font-size:13px;color:#10b981;">${fmtCost(mgr.bank ?? mgr.entry_bank ?? 0)}</strong></div>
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
    state.savedTeams = list.slice(0, 8);
    persistSavedTeams();
    renderSavedTeamsPills();
  } catch {
    // ignore
  }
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

// Per-starter comparison: projected xPts (lineup, fallback /api/players cache) vs live points x multiplier.
// Diff = Actual - xPts. Totals/MAE only use starters that have an xPts value.
// Thai short date + time of a kickoff ("ส. 13 ธ.ค. 22:00"), local time zone
function kickoffText(iso, withDay = true) {
  if (!iso) return "";
  const d = new Date(iso);
  if (isNaN(d)) return "";
  const t = d.toLocaleTimeString("th-TH", { hour: "2-digit", minute: "2-digit", hour12: false });
  if (!withDay) return t;
  return `${d.toLocaleDateString("th-TH", { weekday: "short", day: "numeric", month: "short" })} ${t}`;
}

// This GW's matches with live scores (refreshed with the live poll: every 60 s while a match is on)
function renderLiveFixtures(res) {
  const card = $("#liveFixturesCard");
  const body = $("#liveFixturesBody");
  const fx = res?.fixtures || [];
  if (!card || !body) return;
  if (!fx.length) {
    card.classList.add("hidden");
    return;
  }
  card.classList.remove("hidden");
  const mine = new Set((res.players || []).map((p) => Number(p.team_id)).filter(Boolean));
  const myTeams = new Set();
  [...(state.teamData?.lineup?.starters || []), ...(state.teamData?.lineup?.bench || [])].forEach((p) => myTeams.add(Number(p.team_id)));
  const owned = myTeams.size ? myTeams : mine;
  const myPids = new Set((res.players || []).map((p) => Number(p.id)));
  const live = fx.filter((f) => f.started && !f.finished).length;
  const sub = $("#liveFixturesSub");
  if (sub) sub.textContent = live ? `🔴 กำลังแข่ง ${live} คู่ · อัปเดตทุก 1 นาที` : `GW${res.gw} · ${fx.filter((f) => f.finished).length}/${fx.length} คู่จบแล้ว`;
  let lastDay = "";
  body.innerHTML = fx
    .map((f) => {
      const d = f.kickoff ? new Date(f.kickoff) : null;
      const day = d ? d.toLocaleDateString("th-TH", { weekday: "long", day: "numeric", month: "short" }) : "ยังไม่กำหนดวัน";
      const head = day !== lastDay ? `<div class="lf-day">${day}</div>` : "";
      lastDay = day;
      const isLive = f.started && !f.finished;
      const mid = f.started
        ? `<span class="lf-score${isLive ? " is-live" : ""}">${f.home_score ?? 0} - ${f.away_score ?? 0}</span>`
        : `<span class="lf-time">${kickoffText(f.kickoff, false) || "–"}</span>`;
      const status = isLive ? `<span class="lf-status is-live">${f.minutes ? f.minutes + "'" : "LIVE"}</span>` : f.finished ? `<span class="lf-status">จบ</span>` : `<span class="lf-status"></span>`;
      const hm = owned.has(Number(f.home_id)) || owned.has(Number(f.away_id));
      // The player's live FPL points this GW
      const ptsTag = (g) => (g.pts === undefined ? "" : `<b class="lf-pts${g.pts < 0 ? " is-neg" : ""}" title="แต้มแฟนตาซี GW นี้">${g.pts}</b>`);
      const scorerHtml = (list) =>
        (list || [])
          .map((g) => {
            const me = myPids.has(Number(g.id));
            const n = g.goals > 1 ? ` ×${g.goals}` : "";
            return `<span class="lf-scorer${me ? " is-mine" : ""}"${me ? ' title="นักเตะในทีมคุณ"' : ""}>⚽ ${g.name}${g.og ? " (OG)" : ""}${n}${ptsTag(g)}</span>`;
          })
          .join("");
      const chip = (g, icon, text, extra = "") => {
        const me = myPids.has(Number(g.id));
        return `<span class="lf-scorer${me ? " is-mine" : ""}${extra}"${me ? ' title="นักเตะในทีมคุณ"' : ""}>${icon} ${text}${ptsTag(g)}</span>`;
      };
      const evHtml = (side) =>
        scorerHtml(f[`${side}_scorers`]) +
        (f[`${side}_assists`] || []).map((g) => chip(g, "🅰️", g.name + (g.n > 1 ? ` ×${g.n}` : ""))).join("") +
        (f[`${side}_cards`] || []).map((g) => chip(g, g.red ? "🟥" : "🟨", g.name)).join("") +
        (f[`${side}_dc`] || [])
          .map((g) => chip(g, g.done ? "🛡️" : "⏳", `${g.name} ${g.dc}/${g.need}`, g.done ? " is-dc-done" : " is-dc-near"))
          .join("");
      const hs = evHtml("home");
      const as = evHtml("away");
      // Bonus summary for the match: official, or provisional from BPS while it is not confirmed
      const bon = [...(f.home_bonus || []), ...(f.away_bonus || [])].sort((a, b) => b.n - a.n);
      const bonusLine = bon.length
        ? `<div class="lf-bonus">⭐ โบนัส${bon.some((b) => b.est) ? " (คาดการณ์จาก BPS)" : ""}: ${bon.map((b) => chip(b, `+${b.n}`, b.name)).join("")}</div>`
        : "";
      const scorers = hs || as ? `<div class="lf-scorers"><div class="lf-sc-home">${hs}</div><div></div><div class="lf-sc-away">${as}</div></div>` : "";
      return `${head}<div class="lf-row${isLive ? " is-live" : ""}${hm ? " is-mine" : ""}">
        <span class="lf-team lf-home">${f.home_short}</span>${mid}<span class="lf-team lf-away">${f.away_short}</span>${status}
        ${scorers}${bonusLine}
      </div>`;
    })
    .join("");
}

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
    if (!matched.length) { card.classList.add("hidden"); return; }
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

function loadPostGwReview(tid, gw) {
  const host = document.getElementById("postGwReviewRoot");
  if (!host) return Promise.resolve();
  if (!tid) {
    host.innerHTML = `<div class="card"><div class="muted">🎯 Post-GW Review (Luck vs Skill Scorecard) — โหลดทีมก่อนเพื่อดูการประเมิน</div></div>`;
    return Promise.resolve();
  }
  host.innerHTML = `<div class="card"><div class="muted">⏳ กำลังวิเคราะห์ Luck vs Skill Scorecard...</div></div>`;
  const qs = `team_id=${encodeURIComponent(tid)}${gw ? `&gw=${encodeURIComponent(gw)}` : ""}`;
  return Promise.all([
    loadLazyExtras(),
    cachedApiGet(`/api/post-gw-review?${qs}`, 5 * 60 * 1000),
    cachedApiGet(`/api/post-gw-trend?team_id=${encodeURIComponent(tid)}`, 5 * 60 * 1000).catch(() => null),
  ])
    .then(([, data, trend]) => {
      if (window.FPLLazyExtras && typeof window.FPLLazyExtras.renderPostGwReview === "function") {
        window.FPLLazyExtras.renderPostGwReview(host, data, (nextGw) => loadPostGwReview(tid, nextGw), trend);
      }
    })
    .catch((err) => {
      console.error("Post-GW review:", err);
      const card = document.createElement("div");
      card.className = "card";
      const msg = document.createElement("div");
      msg.className = "pgr-error";
      msg.textContent = `⚠️ โหลด Post-GW Review ไม่สำเร็จ: ${err.message || String(err)}`;
      card.appendChild(msg);
      host.innerHTML = "";
      host.appendChild(card);
    });
}

// Live points refresh by themselves only while it matters: every 60 s while a GW match is being
// played, once at the next kickoff when it is less than 3 hours away, never while the page or the
// live tab is hidden.
const livePoll = { timer: null, tid: null, res: null };
function scheduleLivePoll(tid, res) {
  clearTimeout(livePoll.timer);
  livePoll.tid = tid;
  livePoll.res = res;
  let wait = null;
  if (Number(res?.matches_live) > 0) wait = 60 * 1000;
  else if (res?.next_kickoff) {
    const ms = Date.parse(res.next_kickoff) - Date.now();
    if (ms > 0 && ms < 3 * 3600 * 1000) wait = ms + 2 * 60 * 1000;
  }
  if (wait === null) return;
  livePoll.timer = setTimeout(livePollTick, wait);
}
function livePollTick() {
  const tid = livePoll.tid;
  if (!tid || tid !== state.teamId) return;
  if (document.visibilityState !== "visible" || !$("#tab-live")?.classList.contains("active")) return; // resumes on return
  clearApiCache(`/api/live/${tid}`);
  loadLivePoints(tid);
}
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible" || !livePoll.res) return;
  // back on the page during a match: refresh now instead of waiting for the timer
  if (Number(livePoll.res.matches_live) > 0 && $("#tab-live")?.classList.contains("active")) livePollTick();
});

async function loadLivePoints(tid, { force = false, preset = null } = {}) {
  if (!tid) return;
  // Draw this device's last copy of the live points at once, then fetch the fresh one
  let shownSnap = false;
  if (!preset && !force && !state.lastLiveData) {
    const snap = readSnap(`/api/live/${tid}`, 12 * 3600 * 1000);
    if (snap) {
      await loadLivePoints(tid, { preset: snap.data });
      shownSnap = true;
      setRefreshing("live", true, snap.at);
    }
  }
  $("#welcomeCard")?.classList.add("hidden");
  $("#livePointsCard")?.classList.remove("hidden");
  const strip = $("#livePointsStrip");
  if (!strip) return;
  const refreshBtn = preset ? null : $("#refreshLiveBtn");
  if (refreshBtn) {
    refreshBtn.disabled = true;
    refreshBtn.innerHTML = `<span class="live-spin"></span> กำลังโหลด`;
  }
  strip.classList.remove("hidden");
  if (!state.lastLiveData || force) strip.innerHTML = `<span class="muted">🔴 กำลังดึงคะแนนสด GW ปัจจุบัน...</span>`;
  try {
    // Live points change every few minutes at most; tab switches reuse the last answer for 60 s
    const liveUrl = `/api/live/${tid}`;
    if (force) clearApiCache(liveUrl);
    const res = preset || (await cachedApiGet(liveUrl, 60 * 1000));
    if (!preset) {
      writeSnap(liveUrl, res);
      if (shownSnap) setRefreshing("live", false);
    }
    state.lastLiveData = res;
    if (!preset) scheduleLivePoll(tid, res);
    renderLiveFixtures(res);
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
    const shownPts = (p) => Number(p.pts || 0) * Math.max(1, Number(p.mult) || 0);
    const benchPts = bench.reduce((s, p) => s + Number(p.pts || 0), 0);
    const played = starters.filter((p) => Number(p.minutes || 0) > 0).length;

    const evIconsOf = (p) => {
      const evIcons = [];
      if (Number(p.goals_scored || 0) > 0) evIcons.push("⚽".repeat(Math.min(3, Number(p.goals_scored))));
      if (Number(p.assists || 0) > 0) evIcons.push("🅰️".repeat(Math.min(3, Number(p.assists))));
      if (Number(p.clean_sheets || 0) > 0 && Number(p.pos) <= 3) evIcons.push("🧤");
      if (Number(p.defensive_contribution || 0) >= 10) evIcons.push("🛡️");
      return evIcons.join("");
    };

    const liveCard = (p) => {
      const badge =
        p.mult >= 2
          ? `<span class="cap-badge badge-c">${p.mult >= 3 ? "TC" : "C"}</span>`
          : p.is_vice
          ? `<span class="cap-badge badge-vc">VC</span>`
          : `<span class="cap-spacer"></span>`;
      const ptsShown = shownPts(p);
      const bonusVal = Number(p.bonus) > 0 ? Number(p.bonus) : Number(p.est_bonus || 0);
      const bonusEst = !(Number(p.bonus) > 0);
      const bonusBadge =
        bonusVal > 0
          ? ` <span class="bonus-pill${bonusEst ? " is-est" : ""}" title="${bonusEst ? "โบนัสคาดการณ์จาก BPS (ยังไม่ยืนยัน)" : "โบนัสยืนยันแล้ว"}">+${bonusVal}B</span>`
          : "";
      const ev = evIconsOf(p);
      // Score pill tiers: >=8 strong green (gold ring for a big captain haul), 4-7 light blue, <=3 grey
      const tier = ptsShown >= 8 ? "hi" : ptsShown >= 4 ? "mid" : "lo";
      const capRing = p.mult >= 2 && tier === "hi" ? " is-cap" : "";
      return `
        <div class="player-node live-node ${Number(p.minutes || 0) > 0 ? "ms-played" : "ms-wait"}" data-pid="${p.id}" style="cursor:pointer;" aria-label="${p.web_name}: ${ptsShown} pts">
          <div class="kit-row">
            <span class="cap-spacer"></span>
            <div class="kit-wrap">${renderKitSvg(p.team_short || "", p.pos)}</div>
            ${badge}
          </div>
          <div class="node-name">${nameCounts[p.web_name] > 1 ? `${p.web_name} (${p.team_short})` : p.web_name}</div>
          <div class="node-footer">
            <span class="live-pts live-pts-${tier}${capRing}">${ptsShown}</span>
          </div>
          <div class="node-xg-row live-meta">${p.minutes}' &bull; BPS ${p.bps}</div>
          <div class="node-ev-row live-ev">${ev || ""}${bonusBadge || ""}</div>
        </div>`;
    };

    // Hero: badge + big total + one sub line
    const hero = $("#liveHero");
    if (hero) {
      const now = new Date();
      const hhmm = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
      hero.innerHTML = `
        <span class="live-badge"><i></i>LIVE • GW${res.gw}</span>
        <div class="live-hero-score"><strong>${res.total_live_pts}</strong><span>แต้ม</span></div>
        <div class="live-hero-sub">ลงสนามแล้ว ${played}/${starters.length || 11} • สำรอง ${benchPts} แต้ม • อัปเดตล่าสุด ${hhmm}</div>`;
    }

    // Insights panel (right column on desktop)
    const xi = state.teamData?.lineup;
    const sameGw = Number(xi?.gw) === Number(res.gw);
    const refXpts = sameGw ? Number(xi?.starting_xpts_with_captain || 0) : 0;
    const liveNum = Number(res.total_live_pts || 0);
    const livePct = refXpts > 0 ? Math.min(100, Math.round((liveNum / refXpts) * 100)) : 0;
    const liveTone = refXpts > 0 && liveNum >= refXpts ? "#16a34a" : "#f97316";
    const top = [...starters].sort((a, b) => shownPts(b) - shownPts(a))[0];
    const posNames = { 1: "GK", 2: "DEF", 3: "MID", 4: "FWD" };
    const posSum = [1, 2, 3, 4].map((pos) => ({ pos, pts: (rows[pos] || []).reduce((s, p) => s + shownPts(p), 0), n: (rows[pos] || []).length }));
    const posMax = Math.max(1, ...posSum.map((x) => x.pts));

    // ---- Story chapters (presentation only; numbers come from the same live payload) ----
    const eoPct = (p) => {
      const ix = (state.playersIndex || []).find((x) => Number(x.id) === Number(p.id));
      return Number(ix?.selected_by_percent ?? p.selected_by_percent ?? 0);
    };
    const xptsById = {};
    if (sameGw) [...(xi?.starters || []), ...(xi?.bench || [])].forEach((q) => (xptsById[q.id] = Number(q.xpts ?? q.ep_next ?? 0)));
    const cap = starters.find((p) => p.mult >= 2);
    const toPlay = starters.filter((p) => !(Number(p.minutes || 0) > 0)).length;
    const diffVs = refXpts > 0 ? liveNum - refXpts : null;
    const kpi = (label, val, sub = "", tone = "") =>
      `<div class="lk"><span class="lk-l">${label}</span><strong class="lk-v num ${tone}">${val}</strong>${sub ? `<span class="lk-s">${sub}</span>` : ""}</div>`;
    strip.innerHTML = `
      <div class="live-kpis">
        ${refXpts > 0 ? kpi("เทียบที่คาด (xPts)", `${diffVs >= 0 ? "+" : ""}${diffVs.toFixed(1)}`, `คาด ${refXpts.toFixed(1)}`, diffVs >= 0 ? "t-pos" : "t-neg") : ""}
        ${cap ? kpi("กัปตัน", shownPts(cap), cap.web_name + (cap.mult >= 3 ? " (TC)" : " (×2)")) : ""}
        ${kpi("ลงสนามแล้ว", `${played}/${starters.length || 11}`, toPlay ? `รออีก ${toPlay} คน` : "ครบแล้ว")}
        ${kpi("ตัวสำรอง", benchPts, (res.auto_subs || []).length ? `Auto-Sub ${res.auto_subs.length}` : "ไม่ได้นับ")}
      </div>
      ${(() => {
        const arm = res.armband_status;
        const subs = res.auto_sub_details || [];
        const pills = [];
        if (arm && arm.captain_name) {
          if (arm.switched_to_vice && arm.vice_name) {
            pills.push(`<span class="cp-pill cp-pill-warn">©️ ${arm.captain_name} (0') ➔ VC <strong>${arm.vice_name}</strong> ได้ ×${arm.multiplier} แทน</span>`);
          } else if (arm.captain_finished && !arm.captain_played) {
            pills.push(`<span class="cp-pill cp-pill-warn">©️ ${arm.captain_name} ไม่ได้ลง (0')</span>`);
          } else if (!arm.captain_played) {
            pills.push(`<span class="cp-pill">©️ ${arm.captain_name} รอลงเตะ</span>`);
          } else {
            pills.push(`<span class="cp-pill">©️ ${arm.captain_name} ลง ${arm.captain_minutes}'</span>`);
          }
        }
        if (subs.length) {
          subs.forEach((s) => {
            pills.push(`<span class="cp-pill cp-pill-warn">🔄 ${s.out_name} ➔ <strong>${s.in_name}</strong> (+${s.pts})</span>`);
          });
        } else if ((res.auto_subs || []).length) {
          pills.push(`<span class="cp-pill cp-pill-warn">🔄 Auto-Sub: ${res.auto_subs.join(" • ")}</span>`);
        }
        return pills.length ? `<div class="live-tracker-strip cp-metrics">${pills.join("")}</div>` : "";
      })()}`;
    const sum1 = [
      `${liveNum} แต้ม`,
      diffVs !== null ? (diffVs >= 0 ? `ดีกว่าที่คาด +${diffVs.toFixed(1)}` : `ต่ำกว่าที่คาด ${diffVs.toFixed(1)}`) : "",
      toPlay ? `ยังเหลือ ${toPlay} คนรอลงเตะ` : "ลงครบทุกคนแล้ว",
    ].filter(Boolean).join(" • ");
    window.setStorySub?.($("#livePointsCard"), sum1);

    // Chapter 2: helpers vs drags.
    // Helper gain = points relative to the field: pts × (multiplier − ownership).
    // Drag = points short of the model's expectation (needs this GW's xPts), else blanks among starters.
    const helpers = starters
      .map((p) => ({ p, v: Number(p.pts || 0) * (Math.max(1, p.mult) - eoPct(p) / 100) }))
      .filter((x) => x.v > 0.5)
      .sort((a, b) => b.v - a.v);
    const drags = starters
      .filter((p) => Number(p.minutes || 0) > 0)
      .map((p) => {
        const xp = xptsById[p.id];
        const m = Math.max(1, p.mult);
        return { p, v: xp ? (Number(p.pts || 0) - xp) * m : Number(p.pts || 0) <= 2 ? -(3 - Number(p.pts || 0)) * m : 0, hasXp: !!xp };
      })
      .filter((x) => x.v <= -1)
      .sort((a, b) => a.v - b.v);
    const row = (x, pos) => `
      <div class="why-row">
        <span class="why-name">${x.p.web_name}${x.p.mult >= 2 ? ' <span class="cap-mini">C</span>' : ""}<small class="muted"> ${x.p.team_short || ""} • ถือ ${eoPct(x.p).toFixed(0)}%</small></span>
        <span class="num why-pts">${shownPts(x.p)}</span>
        <span class="num why-v ${pos ? "t-pos" : "t-neg"}">${pos ? "+" : ""}${x.v.toFixed(1)}</span>
      </div>`;
    const whyCard = $("#liveWhyCard");
    if (whyCard) {
      whyCard.classList.remove("hidden");
      const top = helpers[0], worst = drags[0];
      window.setStorySub?.(
        whyCard,
        top || worst
          ? [top ? `${top.p.web_name} ช่วยมากสุด` : "", worst ? `${worst.p.web_name} ฉุดมากสุด` : ""].filter(Boolean).join(" • ")
          : "ยังไม่มีใครสร้างความต่างชัดเจน"
      );
      const ex = helpers.find((x) => eoPct(x.p) > 0) || top;
      const how = ex
        ? window.howToRead(
            `<b>${ex.p.web_name}</b> ทำ ${ex.p.pts} แต้ม${ex.p.mult >= 2 ? ` (เป็นกัปตัน ×${ex.p.mult})` : ""} คนทั้งเกมถือ ${eoPct(ex.p).toFixed(0)}% ` +
              `แปลว่าคุณได้แต้มนำคนอื่นราว <b>${ex.p.pts} × (${Math.max(1, ex.p.mult)} − ${(eoPct(ex.p) / 100).toFixed(2)}) = +${ex.v.toFixed(1)}</b><br>` +
              `ฝั่งแดงคือคนที่ทำได้ต่ำกว่าที่โมเดลคาด (${sameGw ? "เทียบ xPts สัปดาห์นี้" : "ยังไม่มี xPts สัปดาห์นี้ จึงนับเฉพาะคนที่ได้ ≤ 2 แต้ม"})`
          )
        : "";
      whyCard.querySelector(".why-body").innerHTML = `
        <div class="split why-split">
          <div class="why-col why-good"><div class="why-h t-pos">▲ ตัวช่วย</div>
            <div data-more="3">${helpers.map((x) => row(x, true)).join("") || '<div class="muted why-empty">ยังไม่มี</div>'}</div></div>
          <div class="why-col why-bad"><div class="why-h t-neg">▼ ตัวฉุด</div>
            <div data-more="3">${drags.map((x) => row(x, false)).join("") || '<div class="muted why-empty">ยังไม่มี 🎉</div>'}</div></div>
        </div>${how}`;
    }

    // Chapter 3: squad pitch + star / flop / to-play
    const sq = $("#liveSquadCard");
    if (sq) {
      sq.classList.remove("hidden");
      const playedXi = starters.filter((p) => Number(p.minutes || 0) > 0);
      const star = [...playedXi].sort((a, b) => shownPts(b) - shownPts(a))[0];
      const flop = [...playedXi].sort((a, b) => shownPts(a) - shownPts(b) || eoPct(b) - eoPct(a))[0];
      window.setStorySub?.(sq, star ? `${star.web_name} แบกทีม ${shownPts(star)} แต้ม${flop && flop !== star ? ` • ${flop.web_name} เงียบ` : ""}` : "ยังไม่มีใครลงสนาม");
      const mini = (icon, label, p, extra) =>
        p ? `<div class="sq-mini"><span class="sq-mini-l">${icon} ${label}</span><strong>${p.web_name}</strong><span class="num">${extra}</span></div>` : "";
      sq.querySelector(".sq-body").innerHTML = `
        <div class="ms-legend"><span><i class="ms-dot ms-live"></i>ลงสนามแล้ว</span><span><i class="ms-dot ms-todo"></i>ยังไม่ได้ลง</span>
          <span>⚽ ประตู</span><span>🅰️ แอสซิสต์</span><span>🧤 คลีนชีต</span><span>🛡️ DefCon</span><span>+B โบนัส</span></div>
        <div class="football-pitch live-pitch">
          <div class="pitch-row">${rows[1].map(liveCard).join("")}</div>
          <div class="pitch-row">${rows[2].map(liveCard).join("")}</div>
          <div class="pitch-row">${rows[3].map(liveCard).join("")}</div>
          <div class="pitch-row">${rows[4].map(liveCard).join("")}</div>
        </div>
        <div class="bench-dock">
          <div class="bench-label">ตัวสำรอง • รวม ${benchPts} แต้ม</div>
          <div class="bench-row">${bench.map(liveCard).join("")}</div>
        </div>
        <div class="sq-minis">
          ${mini("⭐", "ตัวแบก", star, star ? `${shownPts(star)} แต้ม` : "")}
          ${flop && flop !== star ? mini("👎", "ตัวเงียบ", flop, `${shownPts(flop)} แต้ม`) : ""}
          ${toPlay ? `<div class="sq-mini"><span class="sq-mini-l">⏳ รอลงเตะ</span><strong>${toPlay} คน</strong><span class="muted">อัปเดตทุกครั้งที่กดรีเฟรช</span></div>` : ""}
        </div>`;
    }
    await renderLiveXptsVsActual(res);
  } catch (err) {
    if (shownSnap) {
      // keep the saved copy on screen; just say the refresh failed
      setRefreshing("live", false);
      showQuickToast?.(`อัปเดตคะแนนสดไม่สำเร็จ · แสดงข้อมูลที่บันทึกไว้ (${err.message})`);
      return;
    }
    $("#liveXptsActualCard")?.classList.add("hidden");
    $("#liveWhyCard")?.classList.add("hidden");
    $("#liveSquadCard")?.classList.add("hidden");
    strip.innerHTML = `<span class="muted">❌ ${err.message}</span>`;
  } finally {
    if (refreshBtn) {
      refreshBtn.disabled = false;
      refreshBtn.innerHTML = "🔄 รีเฟรช";
    }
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

/* ---------- Why each bench player is on the bench (plain-language reasons vs the starter they'd replace) ---------- */

const fxAt = (p, off = 0) => (p?.upcoming_fixtures || [])[off] || null;
const oppOf = (f) => (f?.label || "").replace(/\s*\((H|A)\)/g, "").trim();
const venueOf = (f) => (/\(H\)/.test(f?.label || "") ? "เหย้า" : /\(A\)/.test(f?.label || "") ? "เยือน" : "");
function oppWord(f) {
  if (!f || f.is_blank) return "ไม่มีแข่ง";
  const d = Number(f.fdr || 3);
  return d >= 4 ? "ทีมใหญ่" : d >= 3.4 ? "ทีมแข็ง" : d <= 2.4 ? "ทีมอ่อน" : "ทีมกลางตาราง";
}
const pct = (v) => `${Math.round(Number(v || 0) * 100)}%`;

// Reasons why bench player b ranks below starter w (and what b still has going for them)
function benchReasons(b, w, off, xp) {
  const pos = Number(b.pos);
  const fb = fxAt(b, off), fw = fxAt(w, off);
  const rb = b.rolling || {}, rw = w.rolling || {};
  const minus = [], plus = [];
  // 1) fixture difficulty
  if (fb && fw && !fb.is_blank && !fw.is_blank) {
    const d = Number(fb.fdr) - Number(fw.fdr);
    if (d >= 0.4) minus.push(`เจอ${oppWord(fb)} ${oppOf(fb)} (${venueOf(fb)}) ยากกว่า ${w.web_name} ที่เจอ ${oppOf(fw)}`);
    else if (d <= -0.4) plus.push(`คู่แข่งง่ายกว่า (${oppOf(fb)})`);
    else if (venueOf(fb) === "เยือน" && venueOf(fw) === "เหย้า") minus.push(`เล่นนอกบ้านที่ ${oppOf(fb)} ส่วน ${w.web_name} ได้เล่นในบ้าน`);
  }
  // 2) recent form (points per game, last matches)
  const ppgB = Number(rb.rolling_pts_pg || 0), ppgW = Number(rw.rolling_pts_pg || 0);
  if (ppgW - ppgB >= 0.8) minus.push(`ฟอร์มช่วงหลังแย่กว่า (เฉลี่ย ${ppgB.toFixed(1)} แต้ม/นัด เทียบ ${ppgW.toFixed(1)})`);
  else if (ppgB - ppgW >= 0.8) plus.push(`ฟอร์มช่วงหลังดีกว่า (${ppgB.toFixed(1)} แต้ม/นัด)`);
  // 3) attacking threat (MID/FWD, attacking DEF)
  const giB = Number(rb.rolling_xgi90 || 0), giW = Number(rw.rolling_xgi90 || 0);
  if (pos >= 3 && giW - giB >= 0.12) minus.push(`มีโอกาสยิง/จ่ายน้อยกว่า (xGI ${giB.toFixed(2)} vs ${giW.toFixed(2)} ต่อ 90')`);
  // 4) minutes security
  const mB = Number(b.xmins || 0), mW = Number(w.xmins || 0);
  if (mW - mB >= 12) minus.push(`ลุ้นลงเต็มเกมน้อยกว่า (~${Math.round(mB)}' vs ${Math.round(mW)}')`);
  // 5) defenders: clean sheet + DefCon
  if (pos === 2) {
    const csB = Number(b.cs_prob || 0), csW = Number(w.cs_prob || 0);
    if (Number(w.pos) === 2 && csW - csB >= 0.08) minus.push(`โอกาสคลีนชีตต่ำกว่า (${pct(csB)} vs ${pct(csW)})`);
    const dc = Number(fb?.dc_prob || 0);
    if (dc >= 0.3) plus.push(`ลุ้นแต้ม DC ${pct(dc)}${Number(fb?.opp_press || 0) >= 1.15 ? ` — ${oppOf(fb)} บุกหนัก ต้องตั้งรับเยอะ` : ""}`);
  }
  if (!minus.length) minus.push(`ภาพรวมเสียเปรียบเล็กน้อย (xPts ${xp(b).toFixed(1)} vs ${xp(w).toFixed(1)})`);
  return { minus: minus.slice(0, 3), plus: plus.slice(0, 2) };
}

function renderBenchWhy(lu, getGwXpts, gwOffset = 0) {
  const box = $("#benchWhyBox");
  if (!box) return;
  const bench = lu?.bench || [];
  const starters = lu?.starters || [];
  if (!bench.length || !starters.length) {
    box.innerHTML = "";
    return;
  }
  const off = Number(gwOffset || 0);
  const xp = (p) => Number(getGwXpts(p) || 0);
  const MIN = { 2: 3, 3: 2, 4: 1 }, MAX = { 2: 5, 3: 5, 4: 3 };
  const POS = { 1: "ผู้รักษาประตู", 2: "กองหลัง", 3: "กองกลาง", 4: "กองหน้า" };
  const counts = { 1: 0, 2: 0, 3: 0, 4: 0 };
  starters.forEach((p) => counts[Number(p.pos)]++);
  const gk = starters.find((p) => Number(p.pos) === 1);
  const rows = bench.map((b) => {
    const pos = Number(b.pos);
    const xb = xp(b);
    const fb = fxAt(b, off);
    let head = "";
    let minus = [], plus = [];
    if (b.status && b.status !== "a") minus.push(`⚠️ ${b.news || "ไม่แน่ใจว่าจะได้ลง"}`);
    if (fb?.is_blank) minus.push("ทีมไม่มีแข่งใน GW นี้");
    else if (xb <= 0.05 && !minus.length) minus.push("คาดว่าไม่ได้ลงสนาม");
    if (pos === 1) {
      head = gk ? `โกลลงได้คนเดียว — เลือก ${gk.web_name}` : "โกลลงได้คนเดียว";
      if (gk && !fb?.is_blank && xb > 0.05) minus.push(...benchReasons(b, gk, off, xp).minus);
    } else {
      // weakest outfield starter this player could legally replace (DEF ≥3, MID ≥2, FWD ≥1, max 5/5/3)
      const w = starters
        .filter((s) => {
          const sp = Number(s.pos);
          if (sp === 1) return false;
          if (sp === pos) return true;
          return counts[sp] - 1 >= MIN[sp] && counts[pos] + 1 <= MAX[pos];
        })
        .sort((a, c) => xp(a) - xp(c))[0];
      if (!w) head = "ติดแผนการเล่น (ต้องมีกองหลัง ≥3 • กลาง ≥2 • หน้า ≥1)";
      else {
        const gap = xb - xp(w);
        head = gap > 0.05 ? `💡 น่าสลับกับ ${w.web_name} (+${gap.toFixed(1)} xPts)` : Math.abs(gap) <= 0.05 ? `สูสีกับ ${w.web_name} — สลับกันได้` : `แพ้ ${w.web_name} (ตัวจริงที่อ่อนสุดที่สลับได้)`;
        if (!fb?.is_blank && xb > 0.05) {
          const r = benchReasons(b, w, off, xp);
          minus.push(...r.minus);
          plus.push(...r.plus);
        }
      }
    }
    const li = (arr, cls) => arr.map((t) => `<li class="${cls}">${t}</li>`).join("");
    return `<li><div><strong>${b.web_name}</strong> <span class="muted">${POS[pos] || ""}${fb && !fb.is_blank ? ` • vs ${fb.label}` : ""}</span></div>
      <div class="bench-why-head">${head}</div>
      <ul class="bench-why-pts">${li(minus, "neg")}${li(plus, "pos")}</ul></li>`;
  });
  box.innerHTML = `<div class="bench-why-title">🤔 ทำไมเป็นตัวสำรอง</div><ul>${rows.join("")}</ul>${renderDcOutlook(lu, off)}`;
}

// All squad defenders: model chance of the +2 DefCon bonus in each of the next 3 GWs
function renderDcOutlook(lu, off) {
  const defs = [...(lu.starters || []), ...(lu.bench || [])].filter((p) => Number(p.pos) === 2);
  if (!defs.length || !defs.some((p) => (p.upcoming_fixtures || []).some((f) => f.dc_prob !== undefined))) return "";
  const cell = (f) => {
    if (!f) return "";
    if (f.is_blank) return `<span class="dc-pill dc-0">ว่าง</span>`;
    const v = Number(f.dc_prob || 0);
    const lvl = v >= 0.45 ? 3 : v >= 0.3 ? 2 : v >= 0.15 ? 1 : 0;
    const hot = Number(f.opp_press || 0) >= 1.15 ? " 🔥" : "";
    return `<span class="dc-pill dc-${lvl}" title="${oppOf(f)} บุก ${Number(f.opp_press || 0).toFixed(2)}× ค่าเฉลี่ยลีก">${f.label} ${pct(v)}${hot}</span>`;
  };
  const rows = defs
    .map((p) => ({ p, best: Math.max(0, ...(p.upcoming_fixtures || []).slice(off, off + 3).map((f) => Number(f.dc_prob || 0))) }))
    .sort((a, c) => c.best - a.best)
    .map(({ p, best }) => `<li><strong>${p.web_name}</strong> <span class="muted">DC/90 ${Number(p.rolling?.rolling_defcon90 || 0).toFixed(1)}${best >= 0.3 ? " • มีลุ้น" : best < 0.15 ? " • ลุ้นยาก" : ""}</span>
      <div class="dc-row">${(p.upcoming_fixtures || []).slice(off, off + 3).map(cell).join("")}</div></li>`)
    .join("");
  return `<div class="bench-why-title mt-8">🛡️ กองหลังคนไหนลุ้นแต้ม DC (+2)</div>
    <div class="muted" style="font-size:11px">โอกาสทำ CBIT ≥10 ครั้ง จากสถิติตั้งรับย้อนหลัง เวลาลงเล่น และเหย้า/เยือน • 🔥 = คู่แข่งบุกหนัก (ต้องตั้งรับเยอะ)</div>
    <ul>${rows}</ul>`;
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
    <p class="muted to-tip" style="font-size:11px;margin:4px 0 8px;">คะแนน 0–100 จาก xPts ประมาณการ + Blank/Double ใน 5 GW (B = ตัวที่ Blank, D = ตัวที่ Double)</p>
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
    <div class="eo-head"><h3>🛡️ EO &amp; ความเหมือน Template</h3><span class="verdict-pill ${tone.cls}">${tone.txt}</span></div>
    <div class="eo-score-row">
      <div><div class="muted" style="font-size:11px;">ตรงกับ Template</div><strong>${overlap}/11</strong> <span class="muted" style="font-size:11px;">คน</span></div>
    </div>
    <div class="eo-meter-row"><span>EO เฉลี่ย XI</span><div class="eo-bar"><span style="width:${Math.min(100, squadEo)}%"></span></div><strong>${squadEo.toFixed(1)}%</strong></div>
    <div class="eo-meter-row"><span>Template (11 ยอดนิยม)</span><div class="eo-bar eo-bar-ref"><span style="width:${Math.min(100, templateEo)}%"></span></div><strong>${templateEo.toFixed(1)}%</strong></div>
    <div class="eo-meter-row"><span>Differential Score</span><div class="eo-bar"><span style="width:${diffScore}%"></span></div><strong>${diffScore}</strong></div>
    <div class="muted eo-foot">🛡️ EO≥30%: ${shields} คน • ⚔️ EO&lt;10%: ${diffs} คน</div>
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
  const sel = $("#pitchFormationSelect");
  if (!sel || !baseLu) return;
  const backendKey = formationOf(baseLu);
  const shownKey = formationOf(shownLu);
  sel.innerHTML = PITCH_FORMATIONS.map((def) => {
    const proj = def.key === backendKey ? { total: Number(baseLu.starting_xpts_with_captain || 0) } : projectFormation(baseLu, def);
    const val = proj ? proj.total.toFixed(1) : "-";
    return `<option value="${def.key}" ${proj ? "" : "disabled"} ${def.key === shownKey ? "selected" : ""}>แผน ${def.key} · ${val}</option>`;
  }).join("");
  if (!sel.dataset.bound) {
    sel.dataset.bound = "1";
    sel.addEventListener("change", () => {
      if (!state.teamData?.lineup) return;
      const key = sel.value;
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
  const wasOpen = !!box.querySelector("details[open]");
  box.innerHTML = `
    <details class="bdgw-acc"${wasOpen ? " open" : ""}>
      <summary class="bdgw-head"><strong>📅 Blank / Double GW</strong>
        <span class="muted">• Blank <b class="num">${blankGws}</b> GW • Double <b class="num">${doubleGws}</b> GW</span>
        <span class="bdgw-chev" aria-hidden="true">⌄</span></summary>
      <div class="bdgw-chips">${chips.join("")}</div>
    </details>`;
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
  const xp = (p) => Number(p.next_gw_xpts || 0);
  const captain = best.picked.reduce((a, b) => (xp(b) > xp(a) ? b : a), best.picked[0]);
  const totalWithC = best.total + xp(captain);
  const maxXp = Math.max(0.1, ...best.picked.map(xp));
  const lu = state.teamData?.lineup;
  const owned = new Set([...(lu?.starters || []), ...(lu?.bench || [])].map((p) => Number(p.id)));
  const totalCost = best.picked.reduce((s, p) => s + Number(p.now_cost || 0), 0);
  const doubt = (p) => (p.status === "d" ? ' <span title="Doubtful" style="color:#d97706;">⚠️</span>' : "");
  const fxPill = (p) => (p.next_fx ? `<span class="node-fx ${fdrClass(p.next_fdr, false)}">${p.next_fx}</span>` : `<span class="muted">-</span>`);
  best11Latest = best;

  const b11Card = (p) => `
    <div class="player-node b11-node${owned.has(Number(p.id)) ? " is-owned" : ""}" data-pid="${p.id}" title="${owned.has(Number(p.id)) ? "อยู่ในทีมของคุณ" : ""}">
      ${p.id === captain.id ? `<span class="card-tags card-tags-right"><span class="cap-tag">C</span></span>` : ""}
      <div class="kit-row"><div class="kit-wrap">${renderKitSvg(p.team_short, p.pos)}</div></div>
      <div class="node-name">${p.web_name}</div>
      <div class="node-footer" style="flex-direction:column;align-items:center;gap:3px;">
        ${fxPill(p)}
        <span class="node-xpts">${xp(p).toFixed(1)}</span>
      </div>
    </div>`;
  const pitchRows = [1, 2, 3, 4]
    .map((pos) => `<div class="pitch-row">${best.picked.filter((p) => Number(p.pos) === pos).map(b11Card).join("")}</div>`)
    .join("");
  const rows = best.picked
    .map(
      (p) => `
        <tr${owned.has(Number(p.id)) ? ' class="is-owned"' : ""}>
          <td><span class="pos-pill pos-${p.pos}">${BEST11_POS_NAMES[Number(p.pos)]}</span></td>
          <td><strong>${p.web_name}</strong>${p.id === captain.id ? ' <span class="cap-tag">C</span>' : ""}${owned.has(Number(p.id)) ? ' <span class="owned-badge">ในทีม</span>' : ""}${doubt(p)}<div class="muted b11-team">${p.team_short}</div></td>
          <td>${fxPill(p)}</td>
          <td class="num">${fmtCost(p.now_cost)}</td>
          <td class="num b11-xp"><span class="b11-bar" style="width:${Math.round((xp(p) / maxXp) * 100)}%"></span><strong>${xp(p).toFixed(1)}</strong></td>
        </tr>`
    )
    .join("");

  card.innerHTML = `
    <div class="b11-head">
      <div class="b11-title">
        <h2>⭐ แนะนำ 11 ตัวที่ดีที่สุดในวีคนี้</h2>
        <span class="b11-pill">แผน ${formation}</span>
        <span class="li-info" tabindex="0" title="เลือกจาก xPts GW ถัดไป • ไม่เกิน 3 คน/ทีม • ไม่รวมนักเตะไม่พร้อมลงสนาม">i</span>
      </div>
      <div class="b11-kpis">
        <div class="b11-kpi"><strong>${best.total.toFixed(1)}</strong><span>xPts <small>(+C: ${totalWithC.toFixed(1)})</small></span></div>
        <div class="b11-kpi"><strong>${fmtCost(totalCost)}</strong><span>งบรวม</span></div>
        <button id="best11ToSandboxBtn" class="btn btn-primary btn-sm" type="button" title="จับคู่ 11 ตัวนี้กับทีมของคุณเป็นดีลใน Sandbox (ซื้อคนที่ยังไม่มี, ขายคนตำแหน่งเดียวกันที่ xPts ต่ำสุดนอก 11)">🛠️ โหลดลง Sandbox</button>
      </div>
    </div>
    <div class="b11-switch" role="tablist">
      <button type="button" class="is-active" data-b11-view="pitch">สนาม</button>
      <button type="button" data-b11-view="table">ตาราง</button>
    </div>
    <div class="b11-body" data-view="pitch">
      <div class="b11-pitch"><div class="football-pitch">${pitchRows}</div></div>
      <div class="b11-table">
        <table>
          <thead><tr><th>ตำแหน่ง</th><th>นักเตะ</th><th>คู่แข่ง</th><th class="num">ราคา</th><th class="num">xPts</th></tr></thead>
          <tbody>${rows}</tbody>
          <tfoot><tr><td colspan="3">รวม 11 ตัว</td><td class="num">${fmtCost(totalCost)}</td><td class="num">${best.total.toFixed(1)}</td></tr></tfoot>
        </table>
      </div>
    </div>`;
  card.querySelectorAll("[data-b11-view]").forEach((btn) =>
    btn.addEventListener("click", () => {
      card.querySelector(".b11-body").dataset.view = btn.dataset.b11View;
      card.querySelectorAll("[data-b11-view]").forEach((b) => b.classList.toggle("is-active", b === btn));
    })
  );
  $("#best11ToSandboxBtn")?.addEventListener("click", loadBest11IntoSandbox);
}

// Phase 3 item 16: map Best 11 onto the user's squad as sandbox swaps.
// Buy XI players not yet owned; sell the lowest-xPts squad player of the same position who is outside the XI.
let best11Latest = null;

async function loadBest11IntoSandbox() {
  try {
    await loadTabModule("transfers"); // sandboxSnapshot / renderSandbox live there
  } catch (err) {
    return showError(err.message);
  }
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

// Phase 3 item 15: Position / Team filters for the matrix ("" = all); label mode; active quadrant list tab
const fxmFilter = { pos: "", team: "", labels: "auto", quad: "q-target" };
const FXM_QUADS = [
  { key: "q-target", label: "🎯 ลุยได้", color: "#059669" },
  { key: "q-tough", label: "🟠 ของดีแต่คู่ยาก", color: "#d97706" },
  { key: "q-watch", label: "🔵 คู่ง่ายแต่ฟอร์มต่ำ", color: "#0ea5e9" },
  { key: "q-avoid", label: "🔴 หลีกเลี่ยง", color: "#e11d48" },
];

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
  const lblOpt = (v, t) => `<option value="${v}" ${fxmFilter.labels === v ? "selected" : ""}>${t}</option>`;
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
      <select id="fxmLabelSelect" aria-label="โหมดป้ายชื่อ">
        ${lblOpt("auto", "ป้ายชื่อ: อัตโนมัติ (ไม่ชน)")}
        ${lblOpt("target", "ป้ายชื่อ: เฉพาะลุยได้")}
        ${lblOpt("none", "ป้ายชื่อ: ซ่อนชื่อ")}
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
  $("#fxmLabelSelect")?.addEventListener("change", (e) => {
    fxmFilter.labels = e.target.value;
    renderFormFixtureMatrix();
  });
}

// Pad a [lo, hi] data range by ~12% each side (and never collapse to zero width)
function fxmDomain(values, mustInclude) {
  let lo = Math.min(...values, mustInclude);
  let hi = Math.max(...values, mustInclude);
  const span = Math.max(hi - lo, 0.6);
  lo -= span * 0.12;
  hi += span * 0.12;
  return [lo, hi];
}

// Greedy label placement: try 8 directions at growing distances, keep the first box that hits no other
// label, dot or plot edge. Labels that cannot be placed are dropped (mode "auto") so nothing overlaps.
function fxmPlaceLabels(items, dots, bounds) {
  const placed = [];
  const hit = (a, b) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
  const dotBoxes = dots.map((d) => ({ x: d.x - 5, y: d.y - 5, w: 10, h: 10, id: d.id }));
  const dirs = [
    [1, 0], [-1, 0], [0, -1], [0, 1], [1, -1], [-1, -1], [1, 1], [-1, 1],
  ];
  items.forEach((it) => {
    const w = Math.max(18, it.text.length * 5.4 + 6);
    const h = 12;
    for (const dist of [7, 14, 22, 32]) {
      let done = false;
      for (const [dx, dy] of dirs) {
        const cx = it.x + dx * (dist + (dx ? w / 2 : 0));
        const cy = it.y + dy * (dist + (dy ? h / 2 : 0));
        const box = { x: cx - w / 2, y: cy - h / 2, w, h };
        if (box.x < bounds.l || box.x + w > bounds.r || box.y < bounds.t || box.y + h > bounds.b) continue;
        if (placed.some((p) => hit(box, p.box))) continue;
        if (dotBoxes.some((d) => d.id !== it.id && hit(box, d))) continue;
        placed.push({ ...it, box, lx: cx, ly: cy, leader: dist > 7 });
        done = true;
        break;
      }
      if (done) break;
    }
  });
  return placed;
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
    .map((p) => ({ p, id: Number(p.id), x: ease.get(Number(p.team_id)), y: Number(p.next_gw_xpts || 0) }));

  if (!points.length) {
    card.innerHTML = `<h2 style="margin-top:0;">🧭 Form vs Fixture</h2>${fxmControlsHtml()}<p class="muted">${
      state.fixturesData ? "ไม่มีนักเตะที่ตรงกับตัวกรองนี้" : "กำลังโหลดตารางแข่งเพื่อคำนวณ Fixture Ease..."
    }</p>`;
    bindFxmFilters();
    return;
  }

  const W = 560;
  const H = 400;
  const pad = { l: 44, r: 14, t: 26, b: 40 };
  const plotW = W - pad.l - pad.r;
  const plotH = H - pad.t - pad.b;
  const xMid = 3;
  const ysSorted = points.map((pt) => pt.y).sort((a, b) => a - b);
  const yMid = ysSorted[Math.floor(ysSorted.length / 2)];
  // Dynamic axis zoom: data range + ~12% padding, always containing the quadrant split lines
  const [xMin, xMax] = fxmDomain(points.map((pt) => pt.x), xMid);
  const [yMin, yMax] = fxmDomain(points.map((pt) => pt.y), yMid);
  const sx = (v) => pad.l + ((v - xMin) / (xMax - xMin)) * plotW;
  const sy = (v) => pad.t + (1 - (v - yMin) / (yMax - yMin)) * plotH;
  const quadOf = (pt) => (pt.x >= xMid ? (pt.y >= yMid ? "q-target" : "q-watch") : pt.y >= yMid ? "q-tough" : "q-avoid");
  const colors = Object.fromEntries(FXM_QUADS.map((q) => [q.key, q.color]));
  const counts = { "q-target": 0, "q-watch": 0, "q-tough": 0, "q-avoid": 0 };
  points.forEach((pt) => {
    pt.q = quadOf(pt);
    counts[pt.q]++;
  });

  // Micro-jitter: dots within 4px of an earlier dot are fanned out on a small spiral (deterministic)
  const placedDots = [];
  points.forEach((pt) => {
    let px = sx(pt.x);
    let py = sy(pt.y);
    const near = placedDots.filter((d) => Math.hypot(d.x - px, d.y - py) < 4).length;
    if (near) {
      const a = near * 2.4;
      const r = 4.5 * Math.sqrt(near);
      px += Math.cos(a) * r;
      py += Math.sin(a) * r;
    }
    pt.px = px;
    pt.py = py;
    placedDots.push({ x: px, y: py, id: pt.id });
  });

  const lu = state.teamData?.lineup;
  const owned = new Set([...(lu?.starters || []), ...(lu?.bench || [])].map((p) => Number(p.id)));

  // Labels
  const labelSource =
    fxmFilter.labels === "none" ? [] : points.filter((pt) => fxmFilter.labels === "auto" || pt.q === "q-target");
  const labels = fxmPlaceLabels(
    [...labelSource].sort((a, b) => b.y - a.y).map((pt) => ({ id: pt.id, x: pt.px, y: pt.py, text: pt.p.web_name })),
    placedDots,
    { l: pad.l + 1, r: pad.l + plotW - 1, t: pad.t + 1, b: pad.t + plotH - 1 }
  );
  const labelSvg = labels
    .map(
      (l) =>
        `${l.leader ? `<line x1="${l.x.toFixed(1)}" y1="${l.y.toFixed(1)}" x2="${l.lx.toFixed(1)}" y2="${l.ly.toFixed(1)}" class="fxm-leader"/>` : ""}<text x="${l.lx.toFixed(1)}" y="${(l.ly + 3.5).toFixed(1)}" text-anchor="middle" class="fxm-label" data-i="${l.id}">${l.text}</text>`
    )
    .join("");

  const dotsSvg = points
    .map(
      (pt) => `
      <g class="fxm-dot" data-i="${pt.id}" tabindex="0">
        ${owned.has(pt.id) ? `<circle cx="${pt.px.toFixed(1)}" cy="${pt.py.toFixed(1)}" r="8.5" class="fxm-owned"/>` : ""}
        <circle cx="${pt.px.toFixed(1)}" cy="${pt.py.toFixed(1)}" r="5" fill="${colors[pt.q]}" class="fxm-pt"/>
        <circle cx="${pt.px.toFixed(1)}" cy="${pt.py.toFixed(1)}" r="12" class="fxm-hit"/>
      </g>`
    )
    .join("");

  const xMidPx = sx(xMid);
  const yMidPx = sy(yMid);
  const right = pad.l + plotW;
  const bottom = pad.t + plotH;
  const ticks = (lo, hi, n) => {
    const step = (hi - lo) / n;
    return Array.from({ length: n + 1 }, (_, i) => lo + step * i);
  };
  const xTicks = ticks(xMin, xMax, 4)
    .map((v) => `<text x="${sx(v).toFixed(1)}" y="${bottom + 14}" text-anchor="middle" class="fxm-tick">${v.toFixed(1)}</text>`)
    .join("");
  const yTicks = ticks(yMin, yMax, 4)
    .map((v) => `<text x="${pad.l - 6}" y="${(sy(v) + 3.5).toFixed(1)}" text-anchor="end" class="fxm-tick">${v.toFixed(1)}</text>`)
    .join("");

  const quadPts = points.filter((pt) => pt.q === fxmFilter.quad).sort((a, b) => b.y - a.y);
  const listHtml = quadPts.length
    ? quadPts
        .map(
          (pt, i) => `
        <button type="button" class="fxm-row${owned.has(pt.id) ? " is-owned" : ""}" data-i="${pt.id}">
          <span class="fxm-rank">${i + 1}</span>
          <span class="pos-pill pos-${pt.p.pos}">${BEST11_POS_NAMES[Number(pt.p.pos)] || ""}</span>
          <span class="fxm-name"><strong>${pt.p.web_name}</strong>${owned.has(pt.id) ? ' <span class="owned-badge">ในทีม</span>' : ""} <span class="muted">${pt.p.team_short}</span></span>
          <span class="fxm-num">${fmtCost(pt.p.now_cost)}</span>
          <span class="fxm-num"><strong>${pt.y.toFixed(1)}</strong></span>
          <span class="fxm-num muted">${pt.x.toFixed(2)}</span>
        </button>`
        )
        .join("")
    : `<div class="muted" style="padding:10px;">ไม่มีนักเตะในกลุ่มนี้</div>`;

  card.innerHTML = `
    <div class="section-toolbar">
      <div>
        <h2 style="margin:0;">🧭 Form vs Fixture (4 Quadrant)</h2>
        <p class="muted to-tip" style="font-size:11.5px;margin:2px 0 0;">X = Fixture Ease ${FORM_MATRIX_HORIZON} GW ข้างหน้า (ขวา = ง่าย) • Y = xPts GW ถัดไป (บน = สูง) • Top ${points.length} นักเตะ • แตะจุดเพื่อดูรายละเอียด</p>
      </div>
      ${fxmControlsHtml()}
    </div>
    <div class="fxm-wrap mt-12">
      <svg class="fxm-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="Form vs Fixture matrix">
        <rect x="${pad.l}" y="${pad.t}" width="${xMidPx - pad.l}" height="${yMidPx - pad.t}" class="fxm-q q-tough"/>
        <rect x="${xMidPx}" y="${pad.t}" width="${right - xMidPx}" height="${yMidPx - pad.t}" class="fxm-q q-target"/>
        <rect x="${pad.l}" y="${yMidPx}" width="${xMidPx - pad.l}" height="${bottom - yMidPx}" class="fxm-q q-avoid"/>
        <rect x="${xMidPx}" y="${yMidPx}" width="${right - xMidPx}" height="${bottom - yMidPx}" class="fxm-q q-watch"/>
        <line x1="${xMidPx}" y1="${pad.t}" x2="${xMidPx}" y2="${bottom}" class="fxm-axis"/>
        <line x1="${pad.l}" y1="${yMidPx}" x2="${right}" y2="${yMidPx}" class="fxm-axis"/>
        <text x="${pad.l + 4}" y="${pad.t - 8}" class="fxm-quad-label" fill="#b45309">ของดีแต่คู่ยาก (${counts["q-tough"]})</text>
        <text x="${right - 4}" y="${pad.t - 8}" text-anchor="end" class="fxm-quad-label" fill="#047857">🎯 ลุยได้ (${counts["q-target"]})</text>
        ${yTicks}${xTicks}
        <text x="${pad.l}" y="${H - 4}" class="fxm-tick">← ยาก</text>
        <text x="${right}" y="${H - 4}" text-anchor="end" class="fxm-tick">ง่าย →</text>
        <text x="${pad.l + plotW / 2}" y="${H - 4}" text-anchor="middle" class="fxm-tick">Fixture Ease</text>
        <text transform="translate(11 ${pad.t + plotH / 2}) rotate(-90)" text-anchor="middle" class="fxm-tick">xPts GW ถัดไป ↑</text>
        ${dotsSvg}
        ${labelSvg}
      </svg>
      <div class="fxm-tip hidden" role="tooltip"></div>
    </div>
    <div class="muted fxm-foot to-tip">เส้นแบ่ง: Ease ${xMid} (FDR กลาง) และ xPts มัธยฐาน ${yMid.toFixed(1)} • แกนซูมตามข้อมูลที่กรอง • วงแหวนส้ม = นักเตะในทีมคุณ${
      fxmFilter.labels === "auto" && labels.length < labelSource.length ? ` • ซ่อนป้าย ${labelSource.length - labels.length} ชื่อที่จะชนกัน` : ""
    }</div>
    <div class="fxm-tabs" role="tablist">
      ${FXM_QUADS.map(
        (q) => `<button type="button" class="${q.key === fxmFilter.quad ? "is-active" : ""}" data-fxm-quad="${q.key}" style="--qc:${q.color}">${q.label} <b>${counts[q.key]}</b></button>`
      ).join("")}
    </div>
    <div class="fxm-list">
      <div class="fxm-list-head"><span>#</span><span></span><span>นักเตะ</span><span class="fxm-num">ราคา</span><span class="fxm-num">xPts</span><span class="fxm-num">Ease</span></div>
      ${listHtml}
    </div>`;
  bindFxmFilters();

  // Tooltip + highlight (hover / tap a dot, or tap a row in the quadrant list)
  const wrap = card.querySelector(".fxm-wrap");
  const svg = card.querySelector(".fxm-svg");
  const tip = card.querySelector(".fxm-tip");
  const byId = new Map(points.map((pt) => [pt.id, pt]));
  const showTip = (id) => {
    const pt = byId.get(Number(id));
    if (!pt) return;
    svg.querySelectorAll(".fxm-dot.is-hl").forEach((g) => g.classList.remove("is-hl"));
    const g = svg.querySelector(`.fxm-dot[data-i="${pt.id}"]`);
    g?.classList.add("is-hl");
    if (g) svg.appendChild(g); // draw on top
    const posName = BEST11_POS_NAMES[Number(pt.p.pos)] || "";
    tip.innerHTML = `<strong>${pt.p.web_name}</strong> <span class="muted">${pt.p.team_short} • ${posName}</span>
      <div>ราคา <b>${fmtCost(pt.p.now_cost)}</b> • xPts <b>${pt.y.toFixed(1)}</b> • Ease <b>${pt.x.toFixed(2)}</b></div>
      ${owned.has(pt.id) ? '<div class="fxm-tip-own">✓ อยู่ในทีมของคุณ</div>' : ""}`;
    tip.classList.remove("hidden");
    const sr = svg.getBoundingClientRect();
    const wr = wrap.getBoundingClientRect();
    const scale = sr.width / W;
    const left = sr.left - wr.left + pt.px * scale;
    const top = sr.top - wr.top + pt.py * scale;
    const tw = tip.offsetWidth;
    tip.style.left = `${Math.max(4, Math.min(wr.width - tw - 4, left - tw / 2))}px`;
    tip.style.top = `${top - tip.offsetHeight - 12 < 0 ? top + 14 : top - tip.offsetHeight - 12}px`;
  };
  const hideTip = () => {
    tip.classList.add("hidden");
    svg.querySelectorAll(".fxm-dot.is-hl").forEach((g) => g.classList.remove("is-hl"));
  };
  svg.addEventListener("pointerover", (e) => {
    const g = e.target.closest("[data-i]");
    if (g && e.pointerType === "mouse") showTip(g.dataset.i);
  });
  svg.addEventListener("pointerleave", (e) => {
    if (e.pointerType === "mouse") hideTip();
  });
  svg.addEventListener("click", (e) => {
    const g = e.target.closest("[data-i]");
    if (g) showTip(g.dataset.i);
    else hideTip();
  });
  card.querySelectorAll("[data-fxm-quad]").forEach((b) =>
    b.addEventListener("click", () => {
      fxmFilter.quad = b.dataset.fxmQuad;
      renderFormFixtureMatrix();
    })
  );
  card.querySelectorAll(".fxm-row[data-i]").forEach((row) =>
    row.addEventListener("click", () => {
      card.querySelectorAll(".fxm-row.is-active").forEach((r) => r.classList.remove("is-active"));
      row.classList.add("is-active");
      wrap.scrollIntoView({ behavior: "smooth", block: "center" });
      setTimeout(() => showTip(row.dataset.i), 250);
    })
  );
}

let captainMatrixFixturesRequested = false;

function _pctOf(v) {
  if (v == null || Number.isNaN(Number(v))) return "–";
  const n = Number(v);
  return `${Math.round(n <= 1 ? n * 100 : n)}%`;
}

function renderXiReadinessBar(lu) {
  const bar = $("#xiReadinessBar");
  if (!bar) return;
  const starters = lu?.starters || [];
  if (!starters.length) {
    bar.classList.add("hidden");
    return;
  }
  const activeCount = starters.reduce((sum, p) => {
    if (p.p_none != null) return sum + Math.max(0, 1 - Number(p.p_none));
    return sum + (Number(p.xmins || 0) >= 45 ? 1 : 0);
  }, 0);
  const rotCount = starters.filter((p) => p.p_60 != null && Number(p.p_60) < 0.75).length;
  const haulCount = starters.filter((p) => Number(p.range?.p_ge10 || 0) >= 15).length;

  const pills = [
    `<span class="cp-pill" title="จำนวน 11 ตัวจริงที่คาดว่าจะลงเล่น">พร้อมลง <strong>${activeCount.toFixed(1)}/11</strong></span>`,
  ];
  if (rotCount > 0) {
    pills.push(`<span class="cp-pill cp-pill-warn" title="โอกาสลง 60+ นาที ต่ำกว่า 75%">⚠️ เสี่ยงโรเตชัน ${rotCount} คน</span>`);
  }
  pills.push(`<span class="cp-pill" title="ตัวจริงที่มีโอกาสทำ 10+ แต้ม ≥ 15%">🚀 ลุ้น 10+ แต้ม ${haulCount} คน</span>`);
  const sf = lu?.score_forecast;
  if (sf && sf.p10 != null && sf.p90 != null) {
    pills.push(
      `<span class="cp-pill" title="จำลอง Exact PMF Convolution ของ 11 ตัวจริง + กัปตัน • ค่ากลาง P50 = ${Math.round(Number(sf.p50 || sf.mean))} แต้ม">📊 ช่วงแต้ม <strong>${Math.round(Number(sf.p10))}–${Math.round(Number(sf.p90))}</strong></span>`
    );
    pills.push(
      `<span class="cp-pill" title="โอกาสทำ 80+ แต้ม: ${Number(sf.p_80plus || 0).toFixed(1)}%">🎯 60+ <strong>${Math.round(Number(sf.p_60plus || 0))}%</strong></span>`
    );
  }
  bar.innerHTML = pills.join("");
  bar.classList.remove("hidden");
}

// Feature #2: My Squad Injury News Banner on pitch & transfers tabs
let _squadNewsCache = null;
async function loadSquadInjuryNewsBanner(teamData) {
  const hosts = [$("#pitchSquadNewsBanner"), $("#trSquadNewsBanner")].filter(Boolean);
  if (!hosts.length) return;
  const squad = [...(teamData?.lineup?.starters || []), ...(teamData?.lineup?.bench || [])];
  if (!squad.length) {
    hosts.forEach((h) => h.classList.add("hidden"));
    return;
  }
  try {
    const res = await (typeof cachedApiGet === "function" ? cachedApiGet("/api/live-injury-news", 5 * 60 * 1000) : apiGet("/api/live-injury-news"));
    _squadNewsCache = res;
    const items = Array.isArray(res?.items) ? res.items : [];
    const squadIds = new Set(squad.map((p) => Number(p.id)));
    const squadNames = new Set(squad.map((p) => `${String(p.web_name || "").toLowerCase()}|${String(p.team_short || "").toUpperCase()}`));
    const hits = items.filter((it) => {
      if (it.player_id != null && squadIds.has(Number(it.player_id))) return true;
      const key = `${String(it.web_name || "").toLowerCase()}|${String(it.team_short || "").toUpperCase()}`;
      return squadNames.has(key);
    }).slice(0, 4);

    if (!hits.length) {
      hosts.forEach((h) => h.classList.add("hidden"));
      return;
    }
    const sigLabels = {
      RULED_OUT: { label: "🚫 หมดสิทธิ์ลง", warn: true },
      MAJOR_DOUBT: { label: "🟠 เสี่ยงสูง", warn: true },
      LATE_FITNESS_TEST: { label: "🟡 เช็กฟิต", warn: false },
      INDIVIDUAL_TRAINING: { label: "🔵 ซ้อมแยก", warn: false },
      FULL_TRAINING: { label: "🟢 ซ้อมเต็ม", warn: false },
      CONFIRMED_FIT: { label: "✅ ฟิตพร้อมลง", warn: false },
    };
    const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
    const html = `
      <div class="snb-head">
        <strong>🚨 ข่าวความพร้อมนักเตะในทีมคุณ (${hits.length})</strong>
        <button type="button" class="snb-link" onclick="switchToTab('injuries')">ดูข่าวทั้งหมด ›</button>
      </div>
      <div class="snb-list">
        ${hits.map((it) => {
          const sig = sigLabels[it.signal] || { label: "📰 อัปเดต", warn: false };
          const conflict = it.conflict_with_fpl_api ? ` <span class="cp-pill cp-pill-warn">⚠️ ขัดธง FPL</span>` : "";
          const safeUrl = /^https?:\/\//i.test(String(it.url || "")) ? it.url : "";
          const title = safeUrl
            ? `<a href="${esc(safeUrl)}" target="_blank" rel="noopener noreferrer" class="snb-title">${esc(it.title || "")} ↗</a>`
            : `<span class="snb-title">${esc(it.title || "")}</span>`;
          return `<div class="snb-item">
            <div class="snb-meta">
              <strong>${esc(it.web_name || "")}</strong> <span class="muted">(${esc(it.team_short || "")})</span>
              <span class="cp-pill${sig.warn ? " cp-pill-warn" : ""}">${sig.label}</span>${conflict}
            </div>
            ${title}
          </div>`;
        }).join("")}
      </div>`;
    hosts.forEach((h) => {
      h.innerHTML = html;
      h.classList.remove("hidden");
    });
  } catch {
    hosts.forEach((h) => h.classList.add("hidden"));
  }
}

function renderCaptainCompareStrip(lu) {
  const box = $("#captainCompareStrip");
  if (!box) return;
  const top3 = [...(lu?.starters || [])]
    .sort((a, b) => Number(b.xpts || 0) - Number(a.xpts || 0))
    .slice(0, 3);
  if (top3.length < 2) {
    box.classList.add("hidden");
    return;
  }
  const firstXpts = Number(top3[0].xpts || 0);
  const eligibleExplosive = top3.filter(
    (p) => firstXpts - Number(p.xpts || 0) <= 0.8 && p.range?.p_ge10 != null && Number(p.range.p_ge10) >= 15
  );
  const maxP10 = eligibleExplosive.length ? Math.max(...eligibleExplosive.map((p) => Number(p.range.p_ge10))) : -1;

  const rowsHtml = top3
    .map((p, idx) => {
      const xp = Number(p.xpts || 0);
      const rg = p.range;
      const p60 = p.p_60 != null ? Number(p.p_60) : null;
      const p10 = rg?.p_ge10 != null ? Number(rg.p_ge10) : null;
      const pBlank = rg?.p_blank != null ? Number(rg.p_blank) : null;
      const eo = Number(p.selected_by_percent || 0);
      const badges = [];
      if (idx === 0 && (p60 == null || p60 >= 0.8) && (pBlank == null || pBlank <= 35)) {
        badges.push(`<span class="cp-act cp-act-play">Safe Captain</span>`);
      }
      if (maxP10 >= 0 && firstXpts - xp <= 0.8 && p10 === maxP10) {
        badges.push(`<span class="cp-pill" title="ตัวเลือกลุ้นแต้มระเบิด 10+ สำหรับโหมดไล่แซง (xPts gap ≤ 0.8, P(10+) ≥ 15% — ค่าเฉลี่ยยังต่ำกว่า Safe Captain)">Explosive</span>`);
      }
      if (firstXpts - xp <= 1.0 && eo < 15 && p10 != null && p10 >= 15) {
        badges.push(`<span class="cp-pill" title="TSB% (สัดส่วนถือครองรวม) ${eo.toFixed(1)}% (&lt; 15%) • โอกาส 10+ ≥ 15%">Differential</span>`);
      }
      if (p60 != null && p60 < 0.75) {
        badges.push(`<span class="cp-pill cp-pill-warn">⚠️ เสี่ยงโรเตชัน</span>`);
      }
      const rangeStr = rg ? `${Number(rg.p10).toFixed(1)}–${Number(rg.p90).toFixed(1)}` : "–";
      return `<tr>
        <td><strong>${p.web_name}</strong>${badges.length ? `<div class="cap-cmp-badges">${badges.join("")}</div>` : ""}</td>
        <td class="num"><strong>${xp.toFixed(1)}</strong></td>
        <td class="num">${rangeStr}</td>
        <td class="num">${p10 != null ? _pctOf(p10) : "–"}</td>
        <td class="num">${p60 != null ? _pctOf(p60) : "–"}</td>
      </tr>`;
    })
    .join("");

  const gap = (firstXpts - Number(top3[1].xpts || 0)).toFixed(2);
  box.innerHTML = `
    <div style="overflow-x:auto;">
      <table class="cap-cmp-table">
        <thead><tr><th>ผู้ท้าชิง Top 3</th><th class="num">xPts</th><th class="num">P10–P90</th><th class="num">P(10+)</th><th class="num">60m+</th></tr></thead>
        <tbody>${rowsHtml}</tbody>
      </table>
    </div>
    <div class="cap-cmp-summary">ช่องว่างอันดับ 1 กับ 2: <strong>+${gap} xPts</strong> (${top3[0].web_name} นำ ${top3[1].web_name})</div>`;
  box.classList.remove("hidden");
}

function renderPitchTab(data) {
  syncOverviewWeights();
  $("#pitchEmptyState").classList.add("hidden");
  $("#pitchContent").classList.remove("hidden");
  ensureAvailabilityIndex(); // one-time /api/injuries load; re-renders this tab when ready

  const lu = effectivePitchLineup(data.lineup);
  renderFormationSwitcher(data.lineup, lu);
  $("#pitchSavedTag")?.classList.toggle("hidden", !(state.savedSquadTid && state.savedSquadTid === Number(state.teamId)));
  $("#readinessScore").textContent = `พร้อม ${data.readiness_score}/10`;
  $("#pitchSub").textContent = `ลง ${data.playable_starters}/11 • สำรอง ${lu.bench_xpts.toFixed(1)}`;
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
    gradeBanner.textContent = `เกรด ${grade}`;
    gradeBanner.title = `เกรดทีมสัปดาห์นี้: ${grade} • ${roast}`;
    gradeBanner.classList.remove("hidden");
  }

  renderChipStrategy(data);
  renderChipAdvisor(data);
  renderEoSafety({ ...data, lineup: lu });
  renderSuspensionStrip(data);

  // Bench Boost badge + value is rendered inside renderPitchNodes (follows the GW selector)
  renderXiReadinessBar(lu);
  renderCaptainCompareStrip(lu);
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
            ${xptsRangeHtml(c.range, true)}
          </div>
          <div class="node-xpts" style="font-size:15px">${c.xpts.toFixed(1)}</div>
        </div>`;
    })
    .join("");
  $("#captainCards").insertAdjacentHTML("beforeend", captainRiskChartHtml(lu));

  const cmBox = $("#captainMatrixBox");
  if (cmBox) {
    if (!state.fixturesData && !captainMatrixFixturesRequested) {
      captainMatrixFixturesRequested = true;
      ensureFixturesLoaded().then(() => {
        if (state.teamData?.lineup) renderPitchTab(state.teamData);
      });
    }
    // Per-GW captain ranking from my whole squad: top 3 by that GW's xPts (blank GW = 0, DGW summed by the model)
    const squad = [...(lu.starters || []), ...(lu.bench || [])].filter((p) => !OUT_STATUSES.has(String(p.status)));
    const nextGw = Number(lu.gw || state.overview?.gw_ctx?.next_gw || 1);
    const gwList = [0, 1, 2, 3, 4].map((i) => nextGw + i);
    const fxFor = (p, gw) => {
      const fx = (p.upcoming_fixtures || []).filter((f) => Number(f.gw) === gw);
      if (!fx.length) return { label: "ไม่มีแข่ง", cls: "fdr-blank" };
      return { label: fx.map((f) => f.label).join(" + "), cls: fdrClass(fx[0].fdr, fx[0].is_blank), dbl: fx.length > 1 };
    };
    const ranks = gwList.map((gw) =>
      squad
        .map((p) => ({ p, x: Number(p.gw_xpts?.[gw] ?? p.gw_xpts?.[String(gw)] ?? 0) }))
        .filter((r) => r.x > 0)
        .sort((a, b) => b.x - a.x)
        .slice(0, 3)
    );
    // How many of the 5 GWs each player tops: the "set-and-forget" captain
    const topCount = new Map();
    ranks.forEach((r) => r[0] && topCount.set(r[0].p.id, (topCount.get(r[0].p.id) || 0) + 1));
    const [bestId, bestN] = [...topCount.entries()].sort((a, b) => b[1] - a[1])[0] || [];
    const bestName = squad.find((p) => p.id === bestId)?.web_name;
    const medal = ["🥇", "🥈", "🥉"];
    cmBox.innerHTML = `
      <div class="cmx-head">
        <div class="cmx-title">🎯 Captain Matrix • ใครน่ากัปตันที่สุดแต่ละวีค</div>
        ${bestName ? `<div class="cmx-sub">กัปตันยืนพื้น: <strong>${bestName}</strong> (อันดับ 1 ใน ${bestN}/5 วีค)</div>` : ""}
      </div>
      <div class="cmx-grid">
        ${gwList
          .map((gw, gi) => {
            const r = ranks[gi];
            const lead = r[0] && r[1] ? r[0].x - r[1].x : 0;
            return `
          <div class="cmx-col${gi === 0 ? " is-next" : ""}">
            <div class="cmx-gw">GW${gw}${gi === 0 ? " <span>ถัดไป</span>" : ""}</div>
            ${
              r.length
                ? r
                    .map((c, k) => {
                      const fx = fxFor(c.p, gw);
                      return `
              <div class="cmx-pick${k === 0 ? " is-top" : ""}">
                <div class="cmx-name">${medal[k]} <strong>${c.p.web_name}</strong></div>
                <div class="cmx-meta"><span class="node-fx ${fx.cls}">${fx.label}</span>${fx.dbl ? ' <b class="cmx-dgw">DGW</b>' : ""}</div>
                <div class="cmx-x">${c.x.toFixed(1)} <small>xPts • C ${(c.x * 2).toFixed(1)}</small></div>
              </div>`;
                    })
                    .join("")
                : `<div class="muted" style="font-size:11px;">ไม่มีข้อมูล</div>`
            }
            ${r[1] ? `<div class="cmx-lead">${lead < 0.3 ? "⚖️ สูสี" : `นำ +${lead.toFixed(1)}`}</div>` : ""}
            ${(() => {
              const outs = (lu.captain_outsiders?.[gw] || lu.captain_outsiders?.[String(gw)] || []).slice(0, 2);
              if (!outs.length) return "";
              const myTop = r[0]?.x || 0;
              return `<div class="cmx-out"><div class="cmx-out-h">🔭 นอกทีมคุณ</div>${outs
                .map((o) => {
                  const diff = o.xpts - myTop;
                  return `<div class="cmx-out-row" title="${o.team_short} • ถือ ${o.eo}%"><span><strong>${o.web_name}</strong> <span class="node-fx ${fdrClass(o.fdr, o.fx === "ไม่มีแข่ง")}">${o.fx}</span>${o.dbl ? ' <b class="cmx-dgw">DGW</b>' : ""}</span><span class="cmx-out-x">${o.xpts.toFixed(1)}${
                    myTop && diff > 0.05 ? ` <em class="up">+${diff.toFixed(1)}</em>` : ""
                  }</span></div>`;
                })
                .join("")}</div>`;
            })()}
          </div>`;
          })
          .join("")}
      </div>
      <div class="muted cmx-foot">อันดับจาก 15 คนในทีมคุณ • 🔭 = ตัวเลือกดีสุดที่ไม่มีในทีม (+ = มากกว่ากัปตันอันดับ 1 ของคุณ) • xPts ต่อวีคจากโมเดล • C = แต้มเมื่อเป็นกัปตัน (×2) • "สูสี" = ห่างอันดับ 2 ไม่ถึง 0.3</div>`;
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

  const subsPreview = prefix === "pitch" ? autoSubPreview(lu) : new Map();
  const capMult = Number(lu.starters?.find((p) => p.is_captain)?.multiplier) === 3 ? 3 : 2;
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
    const lowP60 = p.p_60 != null && Number(p.p_60) < 0.75;
    const rotBadge = rot.risky || lowP60
      ? `<span class="rot-badge" title="${lowP60 ? `เสี่ยงโรเตชัน (โอกาสลง 60+ นาที ${Math.round(Number(p.p_60) * 100)}%)` : `xMin ${rot.xm}' • โอกาสลงเล่น ${rot.chance}%`}">⚠️ โรเตชั่น</span>`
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
        ${p.price_alert === "falling" ? `<span class="price-flag fall" title="ราคาอาจลงคืนนี้ (คนขายออกเยอะ) — ถ้าจะขาย ขายก่อนเดดไลน์ราคา">📉 ราคาจะลง</span>` : p.price_alert === "rising" ? `<span class="price-flag rise" title="ราคาอาจขึ้นคืนนี้ (คนซื้อเข้าเยอะ) — มูลค่าขายจะเพิ่ม">📈 ราคาจะขึ้น</span>` : ""}
        ${capBadge || rotBadge ? `<span class="card-tags card-tags-right">${rotBadge}${capBadge}</span>` : ""}
        <div class="kit-row">
          <div class="kit-wrap">${renderKitSvg(p.team_short, p.pos)}</div>
        </div>
        <div class="node-name">${nameCounts[p.web_name] > 1 ? `${p.web_name} (${p.team_short})` : p.web_name}</div>
        ${benchRole ? `<div class="muted" style="font-size:11px;font-weight:700;color:var(--text-2);text-align:center;">${benchRole}</div>` : ""}
        ${subFor ? `<div class="autosub-badge" title="ประมาณการก่อนแมตช์: ${subFor} มีโอกาสไม่ได้ลงเล่น">🔄 Auto-Sub ลงแทน ${subFor}</div>` : ""}
        <div class="node-footer" style="flex-direction:column;align-items:center;gap:3px;">
          <span class="node-fx ${fdrCls}">${venueIcon}${fx.label || "-"}</span>
          ${statMode === "xpts" ? (p.is_captain && !benchRole ? `<span class="node-xpts node-xpts-cap" title="กัปตัน: ${cardXpts.toFixed(1)} × ${capMult}">${(cardXpts * capMult).toFixed(1)} <small>(×${capMult})</small></span>` : `<span class="node-xpts">${cardXpts.toFixed(1)}</span>`) : statMode === "xg" ? `<span class="node-xpts" style="font-size:11px;">${last3Xg}/${last3Xgi}</span>` : statMode === "xmin" ? `<span class="node-xpts ${xmCls}" style="font-size:11px;">${xm}'</span>` : `<span class="wdl-row" style="gap:2px;">${wdlHtml}</span>`}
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
  if (prefix === "pitch") renderBenchWhy(lu, getGwXpts, gwOffset);
}

/* ==================== TAB 2: TRANSFERS / WC / FH (code in /tabs/transfers.js) ==================== */

function horizonMax() {
  const next = Number(state.transferData?.gws?.[0] || state.overview?.gw_ctx?.next_gw || 1);
  return Math.max(1, 39 - next);
}

// Sub-page last used per tab (this browser tab only)
function savedSubTab(tab) {
  try {
    return JSON.parse(sessionStorage.getItem("fpl_nav_sub") || "{}")[tab] || "";
  } catch (_) {
    return "";
  }
}
function activateSubTab(attrName, targetVal, panelPrefix, updateUrl = true) {
  if (attrName === "data-tr-sub") {
    try {
      const all = JSON.parse(sessionStorage.getItem("fpl_nav_sub") || "{}");
      all.transfers = targetVal;
      sessionStorage.setItem("fpl_nav_sub", JSON.stringify(all));
    } catch (_) {}
    // replace, not push: sub-pages should not fill the back-button history
    if (updateUrl && (window.location.hash || "").startsWith("#transfers")) history.replaceState(null, "", `#transfers/${targetVal}`);
  }
  // Transfers: advanced sub-tabs sit behind "ขั้นสูง"; jumping to one opens that group.
  const advBtn = document.querySelector(`#trAdv [${attrName}="${targetVal}"]`);
  if (advBtn) setTrAdvOpen(true);
  $$(`[${attrName}]`).forEach((b) => {
    const val = b.getAttribute(attrName);
    b.classList.toggle("active", val === targetVal);
    const panel = $(`#${panelPrefix}${val}`);
    if (panel) panel.classList.toggle("hidden", val !== targetVal);
  });
}

function setTrAdvOpen(on) {
  const box = $("#trAdv");
  const t = $("#trAdvToggle");
  if (!box || !t) return;
  box.classList.toggle("hidden", !on);
  t.setAttribute("aria-expanded", on ? "true" : "false");
  t.textContent = on ? "⚙️ ขั้นสูง ▴" : "⚙️ ขั้นสูง ▾";
  localStorage.setItem("fpl_tr_adv", on ? "1" : "0");
}
document.addEventListener("click", (e) => {
  if (!e.target.closest?.("#trAdvToggle")) return;
  const open = $("#trAdv")?.classList.contains("hidden");
  setTrAdvOpen(open);
  // Closing while an advanced page is showing goes back to the recommendation
  if (!open && document.querySelector("#trAdv .sub-tab-btn.active")) activateSubTab("data-tr-sub", "rec", "tr-sub-");
});
if (localStorage.getItem("fpl_tr_adv") === "1") setTimeout(() => setTrAdvOpen(true), 0);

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
  const base = comps.find((c) => c.key === "base");
  const baseVal = Number(base?.value) || 0;
  const adj = comps.filter((c) => c.key !== "base").map((c) => ({ ...c, v: Number(c.value) || 0 }));
  const ups = adj.filter((c) => c.v > 0.004).sort((a, b) => b.v - a.v);
  const downs = adj.filter((c) => c.v < -0.004).sort((a, b) => a.v - b.v);
  const flat = adj.filter((c) => Math.abs(c.v) <= 0.004);
  const upSum = ups.reduce((s, c) => s + c.v, 0);
  const downSum = downs.reduce((s, c) => s + c.v, 0);
  const maxAbs = Math.max(0.01, ...adj.map((c) => Math.abs(c.v)));
  // Each row is the effect of YOUR weight vs the default weight for that window, not how well the player played
  const MW_DEFAULT = { prev_max: 25, l5: 15, season: 40, l3: 5, l1: 0, l10: 15, venue: 5 };
  const wTag = (c) => {
    if (c.weight == null) return "";
    const d = MW_DEFAULT[c.key];
    const w = Number(c.weight).toFixed(0);
    return `<span class="xpx-w" title="น้ำหนักที่คุณตั้ง ${w}% • ค่าเริ่มต้น ${d ?? "-"}%">${w}%</span>`;
  };
  // Diverging bar: negatives grow left from the centre line, positives grow right
  const row = (c) => {
    const pct = Math.round((Math.abs(c.v) / maxAbs) * 50);
    const pos = c.v > 0;
    return `<div class="xpx-row">
      <span class="xpx-label">${c.label || c.key}${wTag(c)}</span>
      <span class="xpx-bar"><span class="xpx-fill ${pos ? "up" : "down"}" style="${pos ? "left:50%" : `right:50%`};width:${pct}%;"></span></span>
      <strong class="xpx-val ${pos ? "up" : "down"}">${pos ? "+" : "−"}${Math.abs(c.v).toFixed(2)}</strong>
    </div>`;
  };
  const group = (title, cls, list, sum) =>
    list.length
      ? `<div class="xpx-group"><div class="xpx-gtitle ${cls}"><span>${title}</span><span>${sum >= 0 ? "+" : "−"}${Math.abs(sum).toFixed(2)}</span></div>${list.map(row).join("")}</div>`
      : "";
  const flatHtml = flat.length
    ? `<div class="xpx-flat">ไม่มีผล: ${flat.map((c) => `${c.label || c.key}${c.weight == null ? "" : ` (${Number(c.weight).toFixed(0)}%)`}`).join(" • ")}</div>`
    : "";
  const notes = [
    Math.abs(exTotal - total) > 0.05 ? `ผลรวมองค์ประกอบ ${exTotal.toFixed(2)} ต่างจากค่าบนการ์ด ${total.toFixed(2)} (ค่าการ์ดรวมการปรับ xMin ล่าสุด)` : "",
    ...(ex.flags || []).map((f) => `⚠️ ${f}`),
  ].filter(Boolean).map((t) => `<div class="xpx-note">${t}</div>`).join("");
  return `
    <div class="xpx">
      <div class="xpx-head">
        <span>🧭 ทำไมได้</span>
        <strong>${total.toFixed(1)} <small>xPts</small></strong>
      </div>
      ${ex.headline ? `<div class="xpx-headline">${ex.headline}</div>` : ""}
      <div class="xpx-base">
        <span>พื้นฐานโมเดล (น้ำหนักค่าเริ่มต้น)<small>ฟอร์มทุกช่วง + คู่แข่ง + นาทีลงเล่น คิดรวมไว้ในนี้แล้ว</small></span>
        <strong>${baseVal.toFixed(2)}</strong>
      </div>
      ${group("▲ น้ำหนักที่คุณตั้ง ทำให้แต้มเพิ่ม", "up", ups, upSum)}
      ${group("▼ น้ำหนักที่คุณตั้ง ทำให้แต้มลด", "down", downs, downSum)}
      ${flatHtml}
      <div class="xpx-sum">
        <span>${baseVal.toFixed(2)} ${upSum ? `<em class="up">+ ${upSum.toFixed(2)}</em>` : ""} ${downSum ? `<em class="down">− ${Math.abs(downSum).toFixed(2)}</em>` : ""}</span>
        <strong>= ${exTotal.toFixed(2)} xPts</strong>
      </div>
      ${notes}
      <div class="xpx-foot">ค่าติดลบ ≠ นักเตะฟอร์มแย่ — แปลว่าคุณให้น้ำหนักช่วงนั้นน้อยกว่าค่าเริ่มต้น • ปรับน้ำหนักได้ที่ ตั้งค่า → โมเดล xPts</div>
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
// Feature 7: auto Thai summary card of the last finished GW, drawn on canvas (no html2canvas needed)
function gwSummaryFacts(mgr, lineup) {
  const hist = (mgr?.rank_history || []).filter((h) => h.pts != null);
  if (!hist.length) return null;
  const last = hist[hist.length - 1];
  const prev = hist[hist.length - 2];
  const avg = hist.reduce((s, h) => s + h.pts, 0) / hist.length;
  const best = hist.reduce((b, h) => (h.pts > b.pts ? h : b), hist[0]);
  const rankDelta = prev?.rank && last.rank ? prev.rank - last.rank : null;
  const transfers = (mgr.transfer_history || []).filter((t) => t.gw === last.gw);
  // median, not mean: one huge GW (e.g. a chip week) would make every normal week look bad
  const sorted = hist.map((h) => h.pts).sort((a, b) => a - b);
  const med = sorted.length % 2 ? sorted[(sorted.length - 1) / 2] : (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2;
  const diff = last.pts - med;
  const rankPct = rankDelta && prev?.rank ? (rankDelta / prev.rank) * 100 : 0;
  let headline;
  if (best.gw === last.gw && hist.length > 2) headline = "🔥 สถิติดีที่สุดของฤดูกาล!";
  else if (diff >= 12) headline = "🔥 สัปดาห์ระเบิด!";
  else if (diff >= 4 || rankPct >= 10) headline = "📈 สัปดาห์ที่ดี";
  else if (diff > -6 || rankPct > 0) headline = "😐 สัปดาห์กลางๆ";
  else headline = "🥲 สัปดาห์ที่ต้องลืม";
  const lines = [];
  lines.push(diff === 0 ? `ทำได้ ${last.pts} แต้ม เท่ากับปกติของตัวเอง` : `ทำได้ ${last.pts} แต้ม ${diff > 0 ? "มากกว่า" : "น้อยกว่า"}ปกติของตัวเอง ${Math.abs(diff).toFixed(0)} แต้ม`);
  if (rankDelta) {
    const pct = Math.abs(rankDelta / prev.rank) * 100;
    lines.push(rankDelta > 0 ? `อันดับโลกขึ้น ${rankDelta.toLocaleString()} อันดับ (${pct.toFixed(0)}%) 🟢` : `อันดับโลกลง ${(-rankDelta).toLocaleString()} อันดับ 🔴`);
  }
  if (transfers.length) lines.push(`ย้ายตัว ${transfers.length} คน: ${transfers.slice(0, 2).map((t) => `${t.out_name} → ${t.in_name}`).join(", ")}${transfers.length > 2 ? " …" : ""}`);
  else lines.push("ไม่ได้ย้ายตัว เก็บสิทธิ์ไว้");
  const cap = (lineup?.starters || []).find((p) => p.is_captain);
  const next = cap
    ? { name: cap.web_name, fix: cap.fixture?.label || "", xpts: cap.xpts, p10: cap.range?.p_ge10, gw: lineup.gw }
    : null;
  return { last, hist, avg, best, rankDelta, headline, lines, next, total: mgr.overall_points, team: mgr.team_name || "FPL" };
}

async function shareGwSummaryCard() {
  const mgr = state.teamData?.manager;
  const f = gwSummaryFacts(mgr, state.teamData?.lineup);
  if (!f) return showError("โหลดทีมก่อน แล้วค่อยกดการ์ดสรุป GW ครับ");
  try { await document.fonts?.ready; } catch {}
  const W = 1080, H = 1350;
  const c = document.createElement("canvas");
  c.width = W; c.height = H;
  const x = c.getContext("2d");
  const font = getComputedStyle(document.body).fontFamily || "sans-serif";
  const F = (w, px) => `${w} ${px}px ${font}`;
  const g = x.createLinearGradient(0, 0, W, H);
  g.addColorStop(0, "#0f172a"); g.addColorStop(1, "#1e293b");
  x.fillStyle = g; x.fillRect(0, 0, W, H);
  const P = 72;
  x.textBaseline = "top";
  x.fillStyle = "#94a3b8"; x.font = F(600, 34);
  x.fillText(`สรุป GW${f.last.gw} • ${f.team}`, P, 70);
  x.fillStyle = "#ffffff"; x.font = F(800, 56);
  x.fillText(f.headline, P, 125);
  // big score
  x.fillStyle = "#34d399"; x.font = F(900, 220);
  x.fillText(String(f.last.pts), P - 8, 215);
  const sw = x.measureText(String(f.last.pts)).width;
  x.fillStyle = "#cbd5e1"; x.font = F(700, 48);
  x.fillText("แต้ม", P + sw + 10, 370);
  // stat tiles
  const tiles = [
    ["อันดับโลก", f.last.rank ? f.last.rank.toLocaleString() : "–"],
    ["แต้มรวม", f.total != null ? String(f.total) : "–"],
    ["เฉลี่ย/GW", f.avg.toFixed(1)],
  ];
  const tw = (W - P * 2 - 40) / 3;
  tiles.forEach(([k, v], i) => {
    const tx = P + i * (tw + 20), ty = 480;
    x.fillStyle = "rgba(255,255,255,0.07)";
    x.beginPath(); x.roundRect ? x.roundRect(tx, ty, tw, 130, 22) : x.rect(tx, ty, tw, 130); x.fill();
    x.fillStyle = "#94a3b8"; x.font = F(600, 28); x.fillText(k, tx + 24, ty + 22);
    x.fillStyle = "#ffffff"; x.font = F(800, 46); x.fillText(v, tx + 24, ty + 62);
  });
  // points bars, last 10 GWs
  const bars = f.hist.slice(-10);
  const maxPts = Math.max(...bars.map((h) => h.pts), 1);
  const bx = P, by = 660, bh = 190, bw = (W - P * 2) / bars.length;
  bars.forEach((h, i) => {
    const hgt = Math.max(4, (h.pts / maxPts) * (bh - 40));
    x.fillStyle = h.gw === f.last.gw ? "#34d399" : "rgba(148,163,184,0.45)";
    x.fillRect(bx + i * bw + 8, by + bh - 30 - hgt, bw - 16, hgt);
    x.fillStyle = "#94a3b8"; x.font = F(600, 22);
    x.textAlign = "center"; x.fillText(String(h.gw), bx + i * bw + bw / 2, by + bh - 24); x.textAlign = "left";
  });
  // summary lines
  x.fillStyle = "#e2e8f0"; x.font = F(600, 36);
  let ly = 890;
  f.lines.forEach((l) => { x.fillText(`• ${l}`.slice(0, 60), P, ly); ly += 58; });
  // next GW captain
  if (f.next) {
    const cy = Math.max(ly + 20, 1090);
    x.fillStyle = "rgba(52,211,153,0.12)";
    x.beginPath(); x.roundRect ? x.roundRect(P, cy, W - P * 2, 120, 22) : x.rect(P, cy, W - P * 2, 120); x.fill();
    x.fillStyle = "#34d399"; x.font = F(700, 28); x.fillText(`กัปตัน GW${f.next.gw}`, P + 28, cy + 20);
    x.fillStyle = "#ffffff"; x.font = F(800, 40);
    x.fillText(`${f.next.name} ${f.next.fix} • ${Number(f.next.xpts || 0).toFixed(1)} xPts${f.next.p10 != null ? ` • 10+ ${Math.round(f.next.p10)}%` : ""}`, P + 28, cy + 62);
  }
  x.fillStyle = "#64748b"; x.font = F(600, 28);
  x.fillText("FPL ไร้อคติ (NO BIAS) • fplnba.web.app", P, H - 70);
  const blob = await new Promise((r) => c.toBlob(r, "image/png"));
  if (!blob) return showError("สร้างรูปไม่สำเร็จ กรุณาลองใหม่ครับ");
  return deliverShareImage(blob, `fpl-gw${f.last.gw}-summary.png`);
}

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
  if (!hit) {
    // Source uses a short/known-as name ("Alisson", "Jair", "Bruno Guimarães"): every source token
    // appears in the FPL full/web name, same club, unique
    const toks = new Set([...full.split(" "), ...web.split(" ")]);
    const cands = rows.filter((r) => clubShort(r.team) === p.team_short && normName(r.name).split(" ").every((t) => t && toks.has(t)));
    if (cands.length === 1) hit = cands[0];
  }
  return hit || null;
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

/* ---- Pitch lineup edits: legal swaps, armbands ---- */
const LINEUP_MIN = { 1: 1, 2: 3, 3: 2, 4: 1 };
const LINEUP_MAX = { 1: 1, 2: 5, 3: 5, 4: 3 };

function recalcLineupTotals(lu) {
  const base = lu.starters.reduce((sum, s) => sum + Number(s.xpts || 0), 0);
  const cap = lu.starters.find((s) => s.is_captain);
  lu.starting_xpts_with_captain = base + (cap ? Number(cap.xpts || 0) : 0);
  saveLocalLineup();
}

// Partners the player can legally swap with (keeps 1 GK, DEF 3-5, MID 2-5, FWD 1-3), lowest xPts first
function legalSwapPartners(pid) {
  const lu = state.teamData?.lineup;
  if (!lu?.starters || !lu?.bench) return [];
  const inXI = lu.starters.some((s) => Number(s.id) === pid);
  const me = (inXI ? lu.starters : lu.bench).find((x) => Number(x.id) === pid);
  if (!me) return [];
  const count = {};
  lu.starters.forEach((s) => (count[s.pos] = (count[s.pos] || 0) + 1));
  const ok = (outP, inP) => {
    const c = { ...count };
    c[outP.pos] = (c[outP.pos] || 0) - 1;
    c[inP.pos] = (c[inP.pos] || 0) + 1;
    return [1, 2, 3, 4].every((k) => (c[k] || 0) >= LINEUP_MIN[k] && (c[k] || 0) <= LINEUP_MAX[k]);
  };
  const pool = inXI ? lu.bench : lu.starters;
  return pool
    .filter((o) => (inXI ? ok(me, o) : ok(o, me)))
    .sort((a, b) => Number(a.xpts || 0) - Number(b.xpts || 0));
}

function applyLineupSwap(pid, otherId) {
  const lu = state.teamData?.lineup;
  if (!lu?.starters || !lu?.bench) return;
  let sIdx = lu.starters.findIndex((s) => Number(s.id) === pid);
  let bIdx = lu.bench.findIndex((b) => Number(b.id) === otherId);
  if (sIdx < 0) {
    sIdx = lu.starters.findIndex((s) => Number(s.id) === otherId);
    bIdx = lu.bench.findIndex((b) => Number(b.id) === pid);
  }
  if (sIdx < 0 || bIdx < 0) return;
  const out = lu.starters[sIdx];
  const inn = lu.bench[bIdx];
  // armbands follow the slot: the player coming in takes over C / VC
  inn.is_captain = !!out.is_captain;
  inn.is_vice_captain = !!out.is_vice_captain;
  if (out.is_vice_captain) lu.vice_captain_id = Number(inn.id);
  out.is_captain = false;
  out.is_vice_captain = false;
  lu.starters[sIdx] = inn;
  lu.bench[bIdx] = out;
  recalcLineupTotals(lu);
}

// Best legal XI from the 15 by xPts: best GK, formation minimums, then the top remaining outfielders
// within the maximums (greedy is optimal for these box constraints). C = top xPts, VC = second.
function autoPickLineup() {
  const lu = state.teamData?.lineup;
  if (!lu?.starters || !lu?.bench) return false;
  const all = [...lu.starters, ...lu.bench];
  const xp = (p) => Number(p.xpts || 0);
  const byXp = (a, b) => xp(b) - xp(a);
  const gks = all.filter((p) => Number(p.pos) === 1).sort(byXp);
  if (!gks.length) return false;
  const xi = [gks[0]];
  const count = { 1: 1, 2: 0, 3: 0, 4: 0 };
  const outf = all.filter((p) => Number(p.pos) !== 1).sort(byXp);
  for (const pos of [2, 3, 4]) {
    outf.filter((p) => Number(p.pos) === pos).slice(0, LINEUP_MIN[pos]).forEach((p) => {
      xi.push(p);
      count[pos] += 1;
    });
  }
  for (const p of outf) {
    if (xi.length >= 11) break;
    if (xi.includes(p) || count[p.pos] >= LINEUP_MAX[p.pos]) continue;
    xi.push(p);
    count[p.pos] += 1;
  }
  const bench = all.filter((p) => !xi.includes(p));
  const benchGk = bench.filter((p) => Number(p.pos) === 1);
  const benchOut = bench.filter((p) => Number(p.pos) !== 1).sort(byXp); // bench order = autosub priority
  all.forEach((p) => {
    p.is_captain = false;
    p.is_vice_captain = false;
  });
  const order = [...xi].sort((a, b) => Number(a.pos) - Number(b.pos));
  const ranked = [...xi].sort(byXp);
  if (ranked[0]) ranked[0].is_captain = true;
  if (ranked[1]) {
    ranked[1].is_vice_captain = true;
    lu.vice_captain_id = Number(ranked[1].id);
  }
  lu.starters = order;
  lu.bench = [...benchGk, ...benchOut];
  recalcLineupTotals(lu);
  return true;
}

// Points spread from the model (P10-P90 = 8 in 10 GWs land in this range), next GW only
// Feature 3: captain risk chart - each option's captained (x2) points range P10-P90 on one scale
function captainRiskChartHtml(lu) {
  const opts = (lu?.starters || [])
    .filter((p) => p.range && !OUT_STATUSES.has(String(p.status)))
    .sort((a, b) => b.xpts - a.xpts)
    .slice(0, 5);
  if (opts.length < 2) return "";
  const max = Math.max(...opts.map((p) => p.range.p90 * 2), 10);
  const pct = (v) => Math.min(100, (v / max) * 100).toFixed(1);
  const rows = opts
    .map((p) => {
      const r = p.range;
      const lo = r.p10 * 2, hi = r.p90 * 2, med = r.p50 * 2, mean = p.xpts * 2;
      return `
      <div class="crc-row${p.is_captain ? " is-cap" : ""}">
        <div class="crc-name"><strong>${escapeHtmlAttr(p.web_name)}</strong>${p.is_captain ? " 🎖️" : ""}<span class="muted"> ${escapeHtmlAttr(p.fixture?.label || "")}</span><div class="crc-stats"><span class="gain-pos">10+ ${Math.round(r.p_ge10)}%</span> · <span class="gain-neg">≤2 ${Math.round(r.p_blank)}%</span></div></div>
        <div class="crc-track" title="8 ใน 10 ครั้ง ถ้าเป็นกัปตันจะได้ ${Math.round(lo)}–${Math.round(hi)} แต้ม • ค่ากลาง ${Math.round(med)} • เฉลี่ย ${mean.toFixed(1)}">
          <span class="crc-bar" style="left:${pct(lo)}%;width:${(pct(hi) - pct(lo)).toFixed(1)}%"></span>
          <span class="crc-med" style="left:${pct(med)}%"></span>
          <span class="crc-mean" style="left:${pct(mean)}%"></span>
        </div>
      </div>`;
    })
    .join("");
  return `
    <details class="tr-accordion crc" open>
      <summary>📊 ความเสี่ยงกัปตัน: ช่วงแต้มถ้าใส่ปลอก (×2)</summary>
      <div class="crc-scale muted"><span>0</span><span>${Math.round(max / 2)}</span><span>${Math.round(max)} แต้ม</span></div>
      ${rows}
      <p class="muted crc-note">แถบ = ช่วงที่แต้มจะตก 8 ใน 10 ครั้ง • ขีด = ค่ากลาง • จุด = ค่าเฉลี่ย (xPts×2) • "10+" = โอกาสได้ 10+ แต้มก่อนคูณ, "≤2" = โอกาสแป้ก • แถบยาว = เสี่ยงแต่เพดานสูง, แถบสั้น = เซฟ</p>
    </details>`;
}

function xptsRangeHtml(r, isCap = false) {
  if (!r) return "";
  const mult = isCap ? " (ยังไม่คูณ 2)" : "";
  return `<div class="xpts-range" title="จำลองจากโมเดล: 8 ใน 10 ครั้งแต้มจะอยู่ในช่วงนี้">📊 ช่วงแต้ม <strong>${Math.round(r.p10)}–${Math.round(r.p90)}</strong> · โอกาส 10+ แต้ม <strong>${Math.round(r.p_ge10)}%</strong> · ได้แค่ ≤2 แต้ม ${Math.round(r.p_blank)}%${mult}</div>`;
}

function lineupActionsHtml(pid) {
  const lu = state.teamData?.lineup;
  if (!lu?.starters) return "";
  const me = lu.starters.find((s) => Number(s.id) === pid) || (lu.bench || []).find((b) => Number(b.id) === pid);
  if (!me) return "";
  const inXI = lu.starters.includes(me);
  const partners = legalSwapPartners(pid);
  const opt = (o, i) =>
    `<button type="button" class="swap-opt${i === 0 ? " is-best" : ""}" data-with="${o.id}"><span class="pos-pill pos-${o.pos}">${BEST11_POS_NAMES[o.pos] || ""}</span> <strong>${o.web_name}</strong><span class="swap-xp">${Number(o.xpts || 0).toFixed(1)} xPts</span>${i === 0 ? `<span class="swap-tag">${inXI ? "ดีสุดบนม้านั่ง" : "แต้มน้อยสุด"}</span>` : ""}</button>`;
  const sorted = inXI ? [...partners].sort((a, b) => Number(b.xpts || 0) - Number(a.xpts || 0)) : partners;
  const swapBlock = sorted.length
    ? `<div class="swap-pick"><div class="swap-pick-head">🔄 ${inXI ? "สลับลงสำรอง — เลือกคนที่จะขึ้นแทน" : "สลับขึ้นตัวจริง — เลือกคนที่จะลงสำรอง"}</div>${sorted.map(opt).join("")}</div>`
    : `<div class="muted" style="margin-top:10px;font-size:12px;">สลับไม่ได้: ผิดกติกาแผนการเล่น (GK 1, DEF 3-5, MID 2-5, FWD 1-3)</div>`;
  const armBlock = inXI
    ? `<div style="margin-top:10px;display:flex;gap:8px;"><button type="button" id="setCaptainModalBtn" class="btn btn-primary btn-sm" style="flex:1;"${me.is_captain ? " disabled" : ""}>©️ ${me.is_captain ? "เป็นกัปตันอยู่" : "ตั้งกัปตัน"}</button><button type="button" id="setViceModalBtn" class="btn btn-secondary btn-sm" style="flex:1;"${me.is_vice_captain ? " disabled" : ""}>Ⓥ ${me.is_vice_captain ? "เป็นรองกัปตันอยู่" : "ตั้งรองกัปตัน"}</button></div>`
    : "";
  const sellBlock = `<button type="button" id="sellFindReplBtn" class="btn btn-secondary btn-sm" style="width:100%;margin-top:10px;">💸 ขายตัวนี้ → ดูตัวแทนที่งบพอ</button>`;
  return xptsRangeHtml(me.range) + armBlock + sellBlock + swapBlock;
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

function renderScoutRows() {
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

  // Phase 3 item 13: Max Price / Max EO% filters
  const maxCost = scoutMaxPriceTenths();
  const maxEo = scoutMaxEoPct();
  if (maxCost != null) rows = rows.filter((p) => Number(p.now_cost ?? 0) <= maxCost);
  if (maxEo != null) rows = rows.filter((p) => Number(p.selected_by_percent ?? 0) <= maxEo);

  rows.sort((a, b) =>
    scoutSortDesc ? getVal(b, scoutSortKey) - getVal(a, scoutSortKey) : getVal(a, scoutSortKey) - getVal(b, scoutSortKey)
  );
  if (!rows.length) {
    $("#scoutTable tbody").innerHTML = `<tr><td colspan="21" class="muted" style="text-align:center;padding:18px;">ไม่พบนักเตะในเงื่อนไขนี้ (หากเลือก ⭐ Watchlist ให้กดดาว ☆ หน้าชื่อนักเตะเพื่อเพิ่มก่อนครับ)<div class="mt-sm"><button class="btn btn-secondary btn-sm" type="button" data-reset-filters="scout">🔄 ล้างตัวกรอง</button></div></td></tr>`;
    return;
  }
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
        <td><button class="btn-ghost watch-star-btn" data-id="${p.id}" type="button" style="border:none;background:none;cursor:pointer;padding:0 4px 0 0;font-size:14px;" title="เก็บเข้า Watchlist">${starred ? "⭐" : "☆"}</button><span class="pos-pill pos-${p.pos}">${p.pos_name}</span> <strong class="scout-player-name" data-pid="${p.id}" style="cursor:pointer;" title="ดูรายละเอียดนักเตะ">${p.web_name}</strong> <span class="muted">${p.team_short}</span>${availabilityBadgeHtml(availabilityIndex?.get(Number(p.id)))}${priceIcon}${gxgTag}${calTag} <button class="btn-ghost quick-cmp-btn" data-id="${p.id}" type="button" title="เทียบ 1v1" style="border:1px solid var(--border);background:none;cursor:pointer;padding:0 6px;font-size:11px;border-radius:6px;">⚔️ 1v1</button> <button class="btn-ghost shortlist-add-btn" data-id="${p.id}" data-on="${shortlistHas(p.id) ? 1 : 0}" type="button" title="เพิ่มเข้า Shortlist (สูงสุด 3 คน)" style="border:1px solid var(--border);background:none;cursor:pointer;padding:0 6px;font-size:11px;border-radius:6px;">${shortlistHas(p.id) ? "✅ Shortlist" : "➕ Shortlist"}</button></td>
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
      </tr>`;
  };
  // First screenful now, the rest on the next frame: sorting/filtering stays snappy on phones
  const tbody = $("#scoutTable tbody");
  const FIRST = 40;
  const token = (renderScoutRows._token = (renderScoutRows._token || 0) + 1);
  tbody.innerHTML = rows.slice(0, FIRST).map(rowHtml).join("");
  if (rows.length > FIRST) {
    requestAnimationFrame(() => {
      if (token !== renderScoutRows._token) return; // a newer render replaced this one
      tbody.insertAdjacentHTML("beforeend", rows.slice(FIRST).map(rowHtml).join(""));
    });
  }
  // One delegated listener instead of 3 per row
  if (!tbody.dataset.delegated) {
    tbody.dataset.delegated = "1";
    tbody.addEventListener("click", (e) => {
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
    tbody.innerHTML = `<tr><td colspan="21" class="muted" style="text-align:center;padding:18px;">⏳ กำลังโหลดรายชื่อนักเตะ...</td></tr>`;
  }
  try {
    const hz = Math.max(1, Math.min(7, Number($("#scoutHorizon")?.value || 6)));
    const hOpt = $("#scoutSortHorizon");
    if (hOpt) hOpt.textContent = `เรียง ${hz}-GW xPts`;
    const hTh = $("#scoutHorizonTh");
    if (hTh) hTh.textContent = `รวม ${hz} GW ⇅`;
    const params = new URLSearchParams({
      q: $("#scoutQuery")?.value || "",
      pos: $("#scoutPos")?.value || "",
      sort: $("#scoutSort")?.value || "horizon",
      horizon: String(hz),
      limit: "40",
    });
    const maxCost = scoutMaxPriceTenths();
    if (maxCost != null) params.set("max_cost", String(maxCost));
    params.set("mw", getModelWeightsParam());
    if (forceRefresh) params.set("force_refresh", "1");
    const res = await apiGet(`/api/players?${params.toString()}`);
    scoutPlayersCache = res.players || [];
    try {
      await enrichScoutShooting(scoutPlayersCache);
    } catch {
      // shooting stats are optional
    }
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
  return true;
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
  const teamMw = getModelWeightsParam();
  params.set("mw", teamMw);

  try {
    const teamData = await apiGet(`/api/team/${state.teamId}?${params.toString()}`);
    state.teamData = teamData;
    state.teamMw = teamMw;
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
    noteEl.textContent = state.teamData?.goal_sources_note || "แหล่งข้อมูล: FPL Official 30% • League Prior 70% • สกอร์/CS: Dixon-Coles";
  }
  if (!grid) return;
  if (!matches.length) {
    grid.innerHTML = `<div class="muted">โหลดทีมเพื่อดูตารางทายผล 10 คู่</div>`;
    return;
  }

  // How many of my players sit on each team (both sides stay editable; this only marks them)
  const ownedByTeam = new Map();
  if (state.teamData?.lineup) {
    [...(state.teamData.lineup.starters || []), ...(state.teamData.lineup.bench || [])].forEach((p) =>
      ownedByTeam.set(Number(p.team_id), (ownedByTeam.get(Number(p.team_id)) || 0) + 1)
    );
  }

  const renderSide = (tid, shortName, predGoals, sideCls) => {
    const delta = Number(state.teamBias[tid] || 0);
    const val = Math.max(0.1, Number(predGoals)).toFixed(2);
    const baseVal = Math.max(0.1, Number(predGoals) - delta);
    const owned = ownedByTeam.get(Number(tid)) || 0;
    const kit = CLUB_KIT_COLORS[shortName] || { body: "#334155" };
    const isLight = LIGHT_KIT_TEAMS.has(shortName);
    const fg = isLight ? "#0f172a" : "#ffffff";
    const valCls = delta ? "is-mod" : "";
    return `
      <div class="bias-side ${sideCls} ${owned ? "is-owned" : ""} ${delta ? "is-biased" : ""}" data-hover-tid="${tid}">
        <span class="bias-team-id">
          <span class="bias-team-pill${isLight ? " is-light" : ""}" style="background:${kit.body};color:${fg};">${shortName}</span>
          ${owned ? `<span class="bias-own-badge" title="นักเตะของคุณในทีมนี้">👤${owned}</span>` : ""}
        </span>
        <div class="bias-stepper">
          <button class="bias-step-btn" type="button" data-bias-tid="${tid}" data-delta="-0.25">−</button>
          <input class="bias-num-input ${valCls}"${delta ? ` title="ค่าโมเดล ${baseVal.toFixed(2)} · ปรับ ${delta > 0 ? "+" : ""}${delta.toFixed(2)}"` : ""} type="number" step="0.25" min="0.1" max="5.0" value="${val}" data-bias-input-tid="${tid}" data-base-goal="${baseVal.toFixed(2)}" title="พิมพ์แก้ประตูคาดหวัง (ทีละ 0.25)" />
          <button class="bias-step-btn" type="button" data-bias-tid="${tid}" data-delta="0.25">+</button>
        </div>
      </div>`;
  };

  // "Only my teams" filter (header pill); kept for the session
  const mineBtn = $("#biasMineOnlyBtn");
  if (mineBtn) {
    mineBtn.setAttribute("aria-pressed", state.biasMineOnly ? "true" : "false");
    mineBtn.classList.toggle("is-on", !!state.biasMineOnly);
    mineBtn.onclick = () => {
      state.biasMineOnly = !state.biasMineOnly;
      renderBiasGrid();
    };
  }
  const ownsMatch = (m) => (ownedByTeam.get(Number(m.home_id)) || 0) + (ownedByTeam.get(Number(m.away_id)) || 0) > 0;
  const shown = state.biasMineOnly && ownedByTeam.size ? matches.filter(ownsMatch) : matches;
  // Short kickoff for the centre column: "อา. 20 • 21:00"
  const koShort = (iso) => {
    const d = iso ? new Date(iso) : null;
    if (!d || isNaN(d)) return "";
    const wd = ["อา.", "จ.", "อ.", "พ.", "พฤ.", "ศ.", "ส."][d.getDay()];
    return `${wd} ${d.getDate()} • ${kickoffText(iso, false)}`;
  };
  // Kickoff order (unscheduled matches last)
  const mineFirst = [...shown].sort(
    (a, b) => (Date.parse(a.kickoff) || Infinity) - (Date.parse(b.kickoff) || Infinity) || Number(a.fixture_id) - Number(b.fixture_id)
  );
  grid.innerHTML = (mineFirst.length ? "" : `<div class="muted bias-empty">ไม่มีคู่ที่มีนักเตะของคุณ</div>`) + mineFirst
    .map((m) => {
      const mine = (ownedByTeam.get(Number(m.home_id)) || 0) + (ownedByTeam.get(Number(m.away_id)) || 0);
      const hg = Math.max(0.1, Number(m.pred_home));
      const ag = Math.max(0.1, Number(m.pred_away));
      const homeShare = Math.round((hg / (hg + ag)) * 100);
      const hasMatchBias = Math.abs(Number(state.teamBias[m.home_id] || 0)) > 0 || Math.abs(Number(state.teamBias[m.away_id] || 0)) > 0;
      return `
      <div class="bias-match-row ${mine ? "is-mine" : ""}">
        ${renderSide(m.home_id, m.home_short, m.pred_home, "home")}
        <div class="bias-mid-col">
          ${hasMatchBias ? `<button class="bias-row-reset" type="button" data-reset-h="${m.home_id}" data-reset-a="${m.away_id}" title="รีเซ็ตคู่นี้">↺</button>` : `<span class="bias-vs">vs</span>`}
          ${m.kickoff ? `<span class="bias-ko" title="${kickoffText(m.kickoff)} (เวลาเครื่องคุณ)">${koShort(m.kickoff)}</span>` : ""}
        </div>
        ${renderSide(m.away_id, m.away_short, m.pred_away, "away")}
        <div class="bias-share" title="สัดส่วนประตูคาดหวัง ${homeShare}% : ${100 - homeShare}%"><i style="width:${homeShare}%"></i></div>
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

const VALID_TABS = new Set(["pitch", "live", "transfers", "postreview", "scout", "price", "form", "fixtures", "standings", "setpieces", "league", "nbcc", "injuries", "creators", "model"]);

let standingsData = null;
let standingsLoadedOnce = false;
let standingsMode = "all";
let standingsSortKey = "pts";
let standingsSortDesc = true;

let nbccLoadedOnce = false;
function loadNbccLeague(force = false) {
  nbccLoadedOnce = true;
  return loadTabModule("nbcc").then((m) => m.load(force)).catch((err) => showError(err.message));
}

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
      appliedSim: (state.appliedSim || []).map((x) => ({ out_id: x.out_id, in_id: x.in_id })),
      savedAt: Date.now(),
    };
    const overrides = {
      ft: $("#ftOverrideInput")?.value ?? "",
      bank: $("#bankOverrideInput")?.value ?? "",
      gw: Number(state.teamData?.gw_ctx?.next_gw || lu.gw || 0) || null,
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
    clearLocalLineup(tid);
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
// Share dropdown on the pitch toolbar: close after picking an item or clicking outside
{
  const shareMenu = $("#pitchShareMenu");
  shareMenu?.querySelector(".ptb-share-pop")?.addEventListener("click", () => shareMenu.removeAttribute("open"));
  document.addEventListener("click", (e) => {
    if (shareMenu?.open && !shareMenu.contains(e.target)) shareMenu.removeAttribute("open");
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

async function ensureFixturesLoaded() {
  if (fixturesLoadedOnce && state.fixturesData) return;
  fixturesLoadedOnce = true;
  try {
    const horizon = Math.max(24, Number(state.fdrHorizon || 6));
    state.fixturesData = await apiGet(`/api/fixtures?horizon=${horizon}`);
    populateFdrGwSelects(state.fixturesData);
    renderFdrTable();
    renderBdgwSeasonStrip(state.fixturesData);
    renderTeamStrength();
    renderFormFixtureMatrix();
    renderBiasGrid();
    loadSetPieceMatrix();
  } catch (err) {
    fixturesLoadedOnce = false;
    showError(err.message);
  }
}

// Feature 6: weekly walk-forward backtest (CI) - every GW predicted only from data before it
function walkforwardHtml(wf, goal) {
  if (!wf?.model) return "";
  const m = wf.model;
  const l4 = wf.baseline_last4;
  const ppg = wf.baseline_ppg;
  const cal = wf.calibration || {};
  const win = (a, b) => (a < b ? "🏆 โมเดลเรา" : a > b ? "ค่าเฉลี่ย 4 นัด" : "เท่ากัน");
  const pct = Math.round((1 - m.mae / l4.mae) * 100);
  const gwRows = (wf.by_gw || [])
    .slice()
    .reverse()
    .map((r) => `<tr><td><strong>GW${r.gw}</strong></td><td>${r.n}</td><td><strong>±${r.model.mae.toFixed(2)}</strong></td><td>±${r.last4.mae.toFixed(2)}</td><td>${r.model.top20_avg_pts.toFixed(1)} / ${r.last4.top20_avg_pts.toFixed(1)}</td><td>${win(r.model.mae, r.last4.mae)}</td></tr>`)
    .join("");
  const posRows = (wf.by_position || [])
    .map((r) => `<tr><td><strong>${r.pos}</strong></td><td>${r.n}</td><td><strong>±${r.model.mae.toFixed(2)}</strong></td><td>±${r.last4.mae.toFixed(2)}</td><td>${win(r.model.mae, r.last4.mae)}</td></tr>`)
    .join("");
  const upd = wf.generated_at ? ` • อัปเดต ${new Date(wf.generated_at).toLocaleDateString("th-TH", { day: "numeric", month: "short" })}` : "";
  const goalLine = goal?.matches
    ? `<p class="muted bt-note">⚽ โมเดลประตู/คลีนชีต ทดสอบ ${goal.matches} นัด (GW${goal.gws[0]}–${goal.gws[goal.gws.length - 1]}) • Brier ผลแพ้ชนะ ${goal.live_metrics?.brier_1x2 ?? "–"} (ยิ่งต่ำยิ่งดี, เดาสุ่ม ≈ 0.67)</p>`
    : "";
  return `
    <h4 class="bt-h4">🧪 ทดสอบย้อนหลังทุกสัปดาห์ GW${wf.gws}${upd}</h4>
    <p class="muted bt-note">ทุก GW ให้โมเดลทำนายจากข้อมูล <strong>ก่อน</strong> GW นั้นเท่านั้น แล้วเทียบกับแต้มจริง • ${wf.n} คน-นัด (นักเตะที่ลงเล่น 2 ใน 3 นัดล่าสุด)</p>
    <div class="bt-honest-kpis">
      <span>📏 MAE โมเดลเรา <strong style="color:var(--emerald);">±${m.mae.toFixed(2)}</strong></span>
      <span>📏 ค่าเฉลี่ย 4 นัดล่าสุด ±${l4.mae.toFixed(2)}</span>
      <span>📏 แต้มต่อนัดทั้งฤดู ±${ppg.mae.toFixed(2)}</span>
      <span>🎯 คลาดน้อยกว่าค่าเฉลี่ย 4 นัด <strong>${pct}%</strong></span>
      <span>🔝 20 อันดับแรกที่โมเดลเลือกได้จริงเฉลี่ย <strong>${m.top20_avg_pts.toFixed(1)}</strong> แต้ม (ค่าเฉลี่ย 4 นัดเลือกได้ ${l4.top20_avg_pts.toFixed(1)})</span>
      ${cal["inside_p10_p90_%"] != null ? `<span>📊 แต้มจริงอยู่ในช่วงแต้มที่ทำนาย <strong>${cal["inside_p10_p90_%"]}%</strong> (เป้า 80%)</span>` : ""}
    </div>
    <div class="table-wrap"><table class="data-table compact">
      <thead><tr><th>ตำแหน่ง</th><th>n</th><th>โมเดลเรา</th><th>เฉลี่ย 4 นัด</th><th>แม่นกว่า</th></tr></thead>
      <tbody>${posRows}</tbody></table></div>
    <details class="tr-accordion mt-8"><summary>📅 รายสัปดาห์ (ทดสอบย้อนหลัง)</summary>
      <div class="table-wrap mt-8"><table class="data-table compact">
        <thead><tr><th>GW</th><th>n</th><th>โมเดลเรา</th><th>เฉลี่ย 4 นัด</th><th>ท็อป 20 ได้จริง</th><th>แม่นกว่า</th></tr></thead>
        <tbody>${gwRows}</tbody></table></div></details>
    <p class="muted bt-note">ข้อจำกัด: ย้อนหลังไม่รู้ข่าวเจ็บล่วงหน้า (คนที่ไม่ได้ลงทำให้ตัวเลขแย่กว่าใช้งานจริง) และใช้ลำดับมือยิงจุดโทษปัจจุบัน • ep_next ของ FPL ไม่มีเก็บย้อนหลัง จึงเทียบได้เฉพาะในส่วนด้านล่างที่เก็บก่อน deadline จริง</p>
    ${goalLine}`;
}

async function loadGoalSourceStatus() {
  const badge = $("#goalSourceStatusBadge");
  if (!badge) return;
  try {
    const res = await cachedApiGet("/api/cache-stats", 5 * 60 * 1000);
    if (res?.goal_source_active === "sharp_odds") {
      let timeTxt = "";
      if (res.odds_updated_at) {
        const dt = new Date(res.odds_updated_at);
        if (!Number.isNaN(dt.getTime())) {
          timeTxt = dt.toLocaleTimeString("th-TH", { hour: "2-digit", minute: "2-digit", hour12: false });
        }
      }
      badge.textContent = timeTxt ? `🟢 Sharp Odds • ${timeTxt}` : "🟢 Sharp Odds 65/35";
      const evCount = res?.odds_status?.events_count;
      badge.title = evCount
        ? `ใช้ราคาตลาด Pinnacle/EU Sharp (${evCount} คู่) ผสม FPL 35% / Market 65%`
        : "ใช้ราคาตลาด Pinnacle/EU Sharp ผสม FPL 35% / Market 65%";
    } else {
      badge.textContent = "🟡 Fallback 55/45";
      badge.title = "ยังไม่มีราคาตลาดสด ระบบใช้โหมด FPL 55% + League Prior 45% อัตโนมัติ";
    }
  } catch {
    badge.textContent = "🔒 สัดส่วนคงที่";
  }
}

async function loadModelBacktest() {
  loadGoalSourceStatus();
  const box = $("#backtestBody");
  if (!box) return;
  try {
    const res = await cachedApiGet("/api/backtest", 15 * 60 * 1000);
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
      ${walkforwardHtml(res.walkforward, res.goal_model)}
      <h4 class="bt-h4">🕒 ทำนายจริงก่อน deadline (เทียบ ep_next ของ FPL)</h4>
      ${honest}
      <details class="tr-accordion mt-12"><summary>อ้างอิง: ep_next ของ FPL</summary>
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
    loadModelGwEval();
  } catch (err) {
    box.innerHTML = `<span class="muted">โหลดผล Backtest ไม่สำเร็จ: ${err.message}</span>`;
  }
}

async function loadModelGwEval(gw) {
  const body = $("#modelGwEvalBody");
  if (!body) return;
  try {
    const url = gw ? `/api/model-eval?gw=${encodeURIComponent(gw)}` : "/api/model-eval";
    const res = await cachedApiGet(url, 15 * 60 * 1000);
    const ev = res?.evaluation;
    const avail = Array.isArray(res?.available_gws) ? res.available_gws : [];
    if (!ev) {
      body.innerHTML = `<div class="bt-pending">⏳ ${res?.message || "รอเก็บคู่ไฟล์ pre + actuals (เริ่ม GW16)"}</div>`;
      return;
    }
    const opts = avail.map((g) => `<option value="${g}" ${Number(g) === Number(res.gw) ? "selected" : ""}>GW${g}</option>`).join("");
    const labels = { new_model: "🏆 New (65% Mkt + 35% FPL)", fpl_only: "FPL-only (เดิม)", market_only: "Market-only (100%)" };
    const rows = ["new_model", "fpl_only", "market_only"].map((k) => {
      const v = ev.variants?.[k] || {};
      if (!v.matches) return `<tr><td>${labels[k]}</td><td colspan="5" class="muted">ไม่มีข้อมูล</td></tr>`;
      return `<tr>
        <td><strong>${labels[k]}</strong></td>
        <td class="num">${v.goals_mae.toFixed(3)}</td>
        <td class="num">${v.goals_rmse.toFixed(3)}</td>
        <td class="num">${v.cs_brier.toFixed(4)}</td>
        <td class="num">${v.pred_goals_sum.toFixed(1)}/${v.actual_goals_sum}</td>
        <td class="num">${v.pred_cs_sum.toFixed(1)}/${v.actual_cs_sum}</td>
      </tr>`;
    }).join("");
    const pl = ev.players || {};
    body.innerHTML = `
      <div class="row-between" style="gap:8px;margin-bottom:8px;">
        <span class="muted" style="font-size:12px;">เทียบคำทำนายก่อนเดดไลน์กับสกอร์จริง (${ev.matches?.length || 0} นัด)</span>
        ${opts ? `<select id="modelEvalGwSel" style="max-width:96px;">${opts}</select>` : ""}
      </div>
      <div class="table-wrap">
        <table class="data-table compact">
          <thead><tr><th>โมเดล</th><th class="num">G MAE</th><th class="num">G RMSE</th><th class="num">CS Brier</th><th class="num">ประตู (ทาย/จริง)</th><th class="num">CS (ทาย/จริง)</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
      ${pl.player_count ? `<div class="cp-metrics" style="margin-top:8px;">
        <span class="cp-pill">ผู้เล่นที่ลง ${pl.player_count} คน</span>
        <span class="cp-pill">xPts MAE <strong>±${pl.xpts_mae.toFixed(2)}</strong></span>
        <span class="cp-pill">Bias <strong>${pl.xpts_bias >= 0 ? "+" : ""}${pl.xpts_bias.toFixed(2)}</strong></span>
      </div>` : ""}`;
    body.querySelector("#modelEvalGwSel")?.addEventListener("change", (e) => loadModelGwEval(Number(e.target.value)));
  } catch (err) {
    body.innerHTML = `<span class="muted">โหลด Model Scorecard ไม่สำเร็จ: ${err.message}</span>`;
  }
}

// Mobile bottom nav (CSS shows it under 760px). The "ทั้งหมด" sheet lists every tab by category,
// built from the top dropdown nav so the two can never drift apart.
/* ---- Phase 3 polish: haptics, swipe-to-close sheets, density, offline bar, change flash ---- */
// Tiny vibration on touch devices that support it (Android); iOS Safari ignores navigator.vibrate
function haptic(ms = 8) {
  try {
    if (window.matchMedia("(pointer: coarse)").matches) navigator.vibrate?.(ms);
  } catch (_) {}
}
// Drag a bottom sheet down to close it (only when its content is scrolled to the top)
function enableSwipeClose(backdrop, panel, close) {
  if (!backdrop || !panel || panel.dataset.swipe) return;
  panel.dataset.swipe = "1";
  let y0 = null;
  let dy = 0;
  panel.addEventListener("touchstart", (e) => {
    if (panel.scrollTop > 0 || e.touches.length !== 1) {
      y0 = null;
      return;
    }
    y0 = e.touches[0].clientY;
    dy = 0;
    panel.style.transition = "none";
  }, { passive: true });
  panel.addEventListener("touchmove", (e) => {
    if (y0 === null) return;
    dy = Math.max(0, e.touches[0].clientY - y0);
    if (dy > 0) panel.style.transform = `translateY(${dy}px)`;
  }, { passive: true });
  panel.addEventListener("touchend", () => {
    if (y0 === null) return;
    y0 = null;
    panel.style.transition = "transform .18s ease";
    if (dy > 90) {
      panel.style.transform = "translateY(100%)";
      setTimeout(() => {
        close();
        panel.style.transform = "";
        panel.style.transition = "";
      }, 170);
    } else {
      panel.style.transform = "";
    }
  });
}
function applyDensity(mode) {
  const compact = mode === "compact";
  document.documentElement.classList.toggle("density-compact", compact);
  try {
    localStorage.setItem("fpl_density", compact ? "compact" : "comfy");
  } catch (_) {}
  const b = $("#densityToggleBtn");
  if (b) b.textContent = compact ? "🛋️ แบบสบายตา" : "📏 แบบแน่น";
}
function bindPolish() {
  applyDensity(document.documentElement.classList.contains("density-compact") ? "compact" : "comfy");
  $("#densityToggleBtn")?.addEventListener("click", () =>
    applyDensity(document.documentElement.classList.contains("density-compact") ? "comfy" : "compact")
  );
  const offline = () => $("#offlineBar")?.classList.toggle("hidden", navigator.onLine !== false);
  window.addEventListener("online", () => {
    offline();
    showQuickToast?.("🟢 กลับมาออนไลน์แล้ว");
  });
  window.addEventListener("offline", offline);
  offline();
  enableSwipeClose($("#bnSheet"), $("#bnSheet .bn-sheet-panel"), () => $("#bnSheet").classList.add("hidden"));
  enableSwipeClose($("#teamSheet"), $("#teamSheet .team-sheet-panel"), () => $("#teamSheet").classList.add("hidden"));
  if (window.matchMedia("(max-width: 760px)").matches) {
    enableSwipeClose($("#playerDetailModal"), $("#playerDetailBody"), () => $("#playerDetailModal").classList.add("hidden"));
  }
  // light tap feedback on the main navigation
  document.addEventListener("click", (e) => {
    if (e.target.closest?.(".bn-btn, .gc-chip, .bn-item, .ts-team, .swap-opt")) haptic();
  }, true);
}
// Brief highlight on the pitch cards that just changed (swap, armband)
function flashPlayers(ids) {
  setTimeout(() => {
    ids.forEach((id) => {
      $$(`#pitchContent .player-node[data-pid="${id}"]`).forEach((el) => {
        el.classList.toggle("chg-flash", false);
        void el.offsetWidth;
        el.classList.add("chg-flash");
        setTimeout(() => el.classList.toggle("chg-flash", false), 1000);
      });
    });
  }, 30);
}

// Menu groups by weekly job. The bottom bar shows one button per group; the top nav and the chip row
// below it use the same groups. Order inside a group = order of its chips.
const NAV_GROUPS = [
  { key: "live", icon: "🔴", label: "สด", tabs: ["live"] },
  { key: "team", icon: "⚽", label: "ทีม", tabs: ["pitch"] },
  { key: "transfers", icon: "🔄", label: "ย้ายตัว", tabs: ["transfers"] },
  { key: "explore", icon: "🔍", label: "สำรวจ", tabs: ["scout", "fixtures", "price", "form", "injuries", "setpieces", "standings", "model", "postreview"] },
  { key: "league", icon: "🏅", label: "ลีก", tabs: ["league", "nbcc", "creators"] },
];
// The desktop top nav keeps "my team" as one dropdown, so its chip row lists live/pitch/transfers together
const CHIP_GROUPS = [["live", "pitch", "transfers", "postreview"], NAV_GROUPS[3].tabs, NAV_GROUPS[4].tabs];
function navGroupOf(tab) {
  return NAV_GROUPS.find((g) => g.tabs.includes(tab)) || NAV_GROUPS[0];
}
function tabLabel(tab) {
  return document.querySelector(`.tab-nav .tab-btn[data-tab="${tab}"]`)?.textContent.trim() || tab;
}
// Last page used in each group (this browser tab only), so a group button returns to it
function lastTabOf(group) {
  try {
    const v = JSON.parse(sessionStorage.getItem("fpl_nav_last") || "{}")[group.key];
    return group.tabs.includes(v) ? v : group.tabs[0];
  } catch (_) {
    return group.tabs[0];
  }
}
function rememberTab(tab) {
  try {
    const all = JSON.parse(sessionStorage.getItem("fpl_nav_last") || "{}");
    all[navGroupOf(tab).key] = tab;
    sessionStorage.setItem("fpl_nav_last", JSON.stringify(all));
  } catch (_) {}
}
function renderGroupChips(target) {
  const bar = $("#groupChips");
  if (!bar) return;
  const isPhone = window.matchMedia("(max-width: 760px)").matches;
  // phones: chips for the bottom-bar group; wider screens: chips for the top-nav dropdown group
  const tabs = isPhone ? navGroupOf(target).tabs : CHIP_GROUPS.find((g) => g.includes(target)) || [];
  if (tabs.length < 2) {
    bar.classList.add("hidden");
    bar.innerHTML = "";
    return;
  }
  bar.innerHTML = tabs
    .map((t) => `<button type="button" class="gc-chip${t === target ? " active" : ""}" data-tab="${t}" role="tab" aria-selected="${t === target}">${tabLabel(t)}</button>`)
    .join("");
  bar.classList.remove("hidden");
  bar.querySelector(".gc-chip.active")?.scrollIntoView({ block: "nearest", inline: "center" });
}

function bindBottomNav() {
  const nav = $("#bottomNav");
  const sheet = $("#bnSheet");
  if (!nav || !sheet) return;
  const go = (tab) => {
    switchToTab(tab);
    window.scrollTo({ top: 0, behavior: "smooth" });
  };
  $$(".bn-btn[data-tab]").forEach((b) => b.addEventListener("click", () => go(b.dataset.tab)));
  // Group button: first tap opens the group's last page; tapping it while inside the group lists its pages
  $$(".bn-btn[data-group]").forEach((b) =>
    b.addEventListener("click", () => {
      const group = NAV_GROUPS.find((g) => g.key === b.dataset.group);
      if (!group) return;
      const current = (window.location.hash || "").replace(/^#/, "").split("/")[0];
      if (!group.tabs.includes(current)) return go(lastTabOf(group));
      $("#bnSheetBody").innerHTML = `<div class="bn-group"><div class="bn-group-title">${group.icon} ${group.label}</div><div class="bn-items">${group.tabs
        .map((t) => `<button type="button" class="bn-item${t === current ? " active" : ""}" data-tab="${t}">${tabLabel(t)}</button>`)
        .join("")}</div></div>`;
      sheet.classList.remove("hidden");
    })
  );
  $("#groupChips")?.addEventListener("click", (e) => {
    const chip = e.target.closest(".gc-chip");
    if (chip) switchToTab(chip.dataset.tab);
  });
  window.matchMedia("(max-width: 760px)").addEventListener?.("change", () => {
    renderGroupChips((window.location.hash || "#live").replace(/^#/, "").split("/")[0] || "live");
  });
  sheet.addEventListener("click", (e) => {
    const item = e.target.closest(".bn-item");
    if (item) {
      go(item.dataset.tab);
    } else if (e.target === sheet) {
      sheet.classList.add("hidden");
    }
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      sheet.classList.add("hidden");
      $("#teamSheet")?.classList.add("hidden");
    }
  });
}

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
  name?.addEventListener("click", openTeamSheet);
  name?.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      openTeamSheet();
    }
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
  const TAB_MODULE_V = "c443dc01";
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
      s.src = "/lazy-extras.js?v=4da60519";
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
  Promise.all([loadLazyExtras(), cachedApiGet(`/api/chip-plan/${teamId}?mw=${encodeURIComponent(getModelWeightsParam())}`, 10 * 60 * 1000)])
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

let pendingLeagueLoad = false;
function runPendingLeagueLoad() {
  if (!pendingLeagueLoad) return;
  pendingLeagueLoad = false;
  $("#loadLeagueBtn")?.click();
}

function switchToTab(tabName, updateUrl = true) {
  const target = VALID_TABS.has(tabName) ? tabName : "live";
  if (target === "league") setTimeout(runPendingLeagueLoad, 0);
  $$(".tab-btn").forEach((b) => b.classList.toggle("active", b.dataset.tab === target));
  $$(".tab-cat-btn").forEach((c) => c.classList.remove("active"));
  const activeBtn = document.querySelector(`.tab-btn[data-tab="${target}"]`);
  activeBtn?.closest(".tab-group")?.querySelector(".tab-cat-btn")?.classList.add("active");
  $$(".tab-dropdown").forEach((d) => d.classList.add("hidden"));
  $$(".tab-panel").forEach((p) => p.classList.toggle("active", p.id === `tab-${target}`));
  $$(".bn-btn[data-tab]").forEach((b) => b.classList.toggle("active", b.dataset.tab === target));
  $$(".bn-btn[data-group]").forEach((b) => b.classList.toggle("active", navGroupOf(target).key === b.dataset.group));
  $("#bnSheet")?.classList.add("hidden");
  renderGroupChips(target);
  rememberTab(target);

  const [hashTab] = (window.location.hash || "").replace(/^#/, "").split("/");
  if (updateUrl && hashTab !== target) {
    // sub-page of this tab (e.g. #transfers/plan) comes back with it
    const sub = target === "transfers" ? savedSubTab("transfers") : "";
    history.pushState(null, "", `#${target}${sub ? `/${sub}` : ""}`);
  }
  if (target === "transfers") {
    const sub = (window.location.hash || "").split("/")[1] || savedSubTab("transfers");
    if (sub && document.querySelector(`[data-tr-sub="${sub}"]`)) activateSubTab("data-tr-sub", sub, "tr-sub-", false);
  }
  if (target === "fixtures") {
    ensureFixturesLoaded();
    renderClubXgCard();
  }
  if (target === "transfers") {
    loadTabModule("transfers").catch((err) => showError(err.message));
  }
  if (target === "live") {
    const tid = state.teamId || Number($("#teamIdInput")?.value);
    if (tid) {
      loadLivePoints(tid);
      loadGwReview(tid);
    }
  }
  if (target === "postreview") {
    const tid = state.teamId || Number($("#teamIdInput")?.value);
    loadPostGwReview(tid);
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
    syncOverviewWeights();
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
  if (target === "nbcc" && !nbccLoadedOnce) {
    loadNbccLeague();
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
  bindTeamSwitcher();
  bindPolish();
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

  // #tab or #tab/sub (e.g. #transfers/plan): the phone back button walks through tabs
  window.addEventListener("hashchange", () => {
    const hashTab = (window.location.hash || "").replace(/^#/, "").split("/")[0];
    if (VALID_TABS.has(hashTab)) switchToTab(hashTab, false);
  });

  const initialHash = (window.location.hash || "").replace(/^#/, "").split("/")[0];
  if (VALID_TABS.has(initialHash)) {
    switchToTab(initialHash, false);
  } else {
    renderGroupChips("live");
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
  bindWelcomeCard();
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
  // 1v1: compare automatically once both inputs hold a picked player; ⇄ swaps sides
  ["#cmpSearch1", "#cmpSearch2"].forEach((sel) => $(sel)?.addEventListener("change", runCompare));
  $("#cmpSwapBtn")?.addEventListener("click", () => {
    const a = $("#cmpSearch1"), b = $("#cmpSearch2");
    [a.value, b.value] = [b.value, a.value];
    runCompare();
  });
  $("#scoutSort")?.addEventListener("change", () => {
    const keyByOption = { horizon: "horizon_xpts", next: "next_gw_xpts", xgi: "eff_xgi90", defcon: "eff_defcon90", value: "pts_per_m" };
    scoutSortKey = keyByOption[$("#scoutSort")?.value] || "horizon_xpts";
    scoutSortDesc = true;
    loadScoutTable();
  });
  $("#scoutHorizon")?.addEventListener("change", () => loadScoutTable());
  $("#scoutPos")?.addEventListener("change", loadScoutTable);
  $("#scoutMaxPrice")?.addEventListener("change", loadScoutTable);
  let scoutEoTimer = null;
  $("#scoutMaxEo")?.addEventListener("input", () => {
    clearTimeout(scoutEoTimer);
    scoutEoTimer = setTimeout(renderScoutRows, 150);
  });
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
    const mgrName = mgr.team_name || "FPL NBA";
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
          <span style="color:#059669;">●</span> GW${gwNum} • ${formation}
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
    exportNodeAsPng("#pitchGraphic", `fpl-nba-gw${state.overview?.gw_ctx?.next_gw || "team"}.png`, false, e.currentTarget)
  );
  $("#exportLiveBtn")?.addEventListener("click", (e) =>
    exportNodeAsPng("#tab-live .football-pitch", `fpl-nba-live.png`, true, e.currentTarget)
  );

  $("#shareGwCardBtn")?.addEventListener("click", () => shareGwSummaryCard());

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

  document.addEventListener("click", async (e) => {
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
    if (!p) {
      // Any other player (Best XI, transfer cards, ...): scout cache first, then the full /api/players list
      const sr = scoutPlayersCache.find((x) => Number(x.id) === pid) || (await ensurePlayerListCache()).get(pid);
      if (sr) p = { ...sr, xpts: Number(sr.next_gw_xpts ?? 0), xmins: sr.xmins ?? sr.next_gw_xmins };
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
      ${
        p.range || p.p_60 != null
          ? `<div class="pd-cal-grid">
              <div class="pd-cal-item"><span>P10–P90</span><strong>${p.range ? `${Number(p.range.p10).toFixed(1)}–${Number(p.range.p90).toFixed(1)}` : "–"}</strong></div>
              <div class="pd-cal-item"><span>P(10+)</span><strong>${p.range?.p_ge10 != null ? _pctOf(p.range.p_ge10) : "–"}</strong></div>
              <div class="pd-cal-item"><span>P(blank)</span><strong>${p.range?.p_blank != null ? _pctOf(p.range.p_blank) : "–"}</strong></div>
              <div class="pd-cal-item"><span>60m+</span><strong>${p.p_60 != null ? _pctOf(p.p_60) : "–"}</strong></div>
            </div>`
          : ""
      }
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;font-size:13px;">
        <div>ราคา: <strong>${fmtCost(p.now_cost)}</strong></div>
        <div>ถือครอง (Overall / ~Top10k): <strong>${p.selected_by_percent ?? 0}% / ${Math.min(99, Math.round(Number(p.selected_by_percent ?? 0) * 1.45))}%</strong></div>
        <div>นัดถัดไป: <strong id="pdNextFx">${ex.nextFx}</strong></div>
        <div>xPts GW ถัดไป: <strong style="color:var(--emerald);">${Number(p.xpts || 0).toFixed(1)}</strong></div>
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
      ${lineupActionsHtml(pid)}`;
    // Past 6 matches + next 5 xPts chart (code in /tabs/player.js)
    loadTabModule("player")
      .then((m) => m.renderTrend(pid))
      .catch(() => $("#pdTrend")?.remove());
    // Swap picker: every legal partner, lowest xPts first (the first one is the suggested swap)
    $$("#playerDetailModal .swap-opt").forEach((btn) => {
      btn.addEventListener("click", () => {
        applyLineupSwap(pid, Number(btn.dataset.with));
        modal.classList.add("hidden");
        renderPitchTab(state.teamData);
        flashPlayers([pid, Number(btn.dataset.with)]);
      });
    });
    $("#sellFindReplBtn")?.addEventListener("click", () => openReplacementsFor(pid, modal));
    $("#setViceModalBtn")?.addEventListener("click", () => {
      const lu = state.teamData?.lineup;
      if (!lu?.starters) return;
      const wasCap = lu.starters.find((s) => s.is_captain);
      lu.starters.forEach((s) => {
        s.is_vice_captain = Number(s.id) === pid;
      });
      // vice and captain can't be the same player: hand the armband to the old vice's slot holder
      if (wasCap && Number(wasCap.id) === pid) {
        wasCap.is_captain = false;
        const next = [...lu.starters].filter((s) => Number(s.id) !== pid).sort((a, b) => Number(b.xpts || 0) - Number(a.xpts || 0))[0];
        if (next) next.is_captain = true;
      }
      lu.vice_captain_id = pid;
      recalcLineupTotals(lu);
      modal.classList.add("hidden");
      renderPitchTab(state.teamData);
      flashPlayers([pid]);
      haptic();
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
      const oldCap = lu.starters.find((s) => s.is_captain);
      const target = lu.starters.find((s) => Number(s.id) === pid);
      // new captain was the vice: the old captain becomes vice (FPL-style armband swap)
      if (target?.is_vice_captain && oldCap && oldCap !== target) {
        target.is_vice_captain = false;
        oldCap.is_vice_captain = true;
        lu.vice_captain_id = Number(oldCap.id);
      }
      lu.starters.forEach((s) => {
        s.is_captain = Number(s.id) === pid;
      });
      recalcLineupTotals(lu);
      modal.classList.add("hidden");
      renderPitchTab(state.teamData);
      flashPlayers([pid, Number(oldCap?.id)].filter(Boolean));
      haptic();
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
  $("#autoLineupBtn")?.addEventListener("click", () => {
    if (!state.teamData?.lineup) return showError("กรุณาโหลดทีมก่อนครับ");
    const before = Number(state.teamData.lineup.starting_xpts_with_captain || 0);
    if (!autoPickLineup()) return;
    renderPitchTab(state.teamData);
    const after = Number(state.teamData.lineup.starting_xpts_with_captain || 0);
    const btn = $("#autoLineupBtn");
    if (btn) {
      btn.textContent = after > before + 0.05 ? `✅ +${(after - before).toFixed(1)} xPts` : "✅ ดีที่สุดแล้ว";
      setTimeout(() => (btn.textContent = "✨ จัดตัว Auto"), 2500);
    }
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
      new Notification("FPL NBA", { body: `เปิดแจ้งเตือนแล้ว! Deadline ถัดไป: ${dl}` });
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
    clearApiCache(`/api/post-gw-review?team_id=${tid}`);
    loadGwReview(tid);
  });

  $("#rivalsBtn")?.addEventListener("click", () =>
    loadTabModule("rivals").then((m) => m.load()).catch((err) => showError(err.message))
  );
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
              const isMine = Number(r.entry) === Number(state.teamId);
              return `
          <tr${isMine ? ' class="league-my-row" style="background:rgba(16,185,129,0.14);font-weight:700;"' : ""}>
            <td><strong>#${r.rank}</strong>${isMine ? ' <span title="ทีมของคุณ">⭐</span>' : ""}</td>
            <td><strong class="rival-name-link" data-entry="${r.entry}" data-name="${nameAttr}" title="คลิกเพื่อเทียบ Diff" style="cursor:pointer;">${r.entry_name}</strong> <span class="muted">(${r.player_name})</span></td>
            <td>${r.event_total}</td>
            <td><strong>${r.total}</strong>${gapHtml}</td>
            <td class="league-cap-cell">${r.captain?.name ? `<strong>${r.captain.name}</strong>${r.captain.mult >= 3 ? ' <span class="cap-mini">TC</span>' : ""}${r.captain.vice ? `<div class="muted league-vc">VC ${r.captain.vice}</div>` : ""}` : '<span class="muted">–</span>'}</td>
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
  // Dual-thumb GW slider drives the hidden start/end selects, so renderFdrTable reads the same values.
  // Thumbs span GW1-GW38; values outside the loaded fixture window are clamped to it.
  (function initFdrRangeSlider() {
    const sIn = $("#fdrRangeStart"), eIn = $("#fdrRangeEnd");
    if (!sIn || !eIn) return;
    const apply = (which) => {
      const gws = state.fixturesData?.gws || [];
      const sSel = $("#fdrStartGwSelect"), eSel = $("#fdrEndGwSelect");
      if (!gws.length || !sSel || !eSel) return;
      const lo = gws[0], hi = gws[gws.length - 1];
      let a = Math.min(Math.max(Number(sIn.value), lo), hi);
      let b = Math.min(Math.max(Number(eIn.value), lo), hi);
      if (a > b) {
        if (which === "start") a = b;
        else b = a;
      }
      sIn.value = String(a);
      eIn.value = String(b);
      sSel.value = String(a);
      eSel.value = String(b);
      renderFdrTable(); // 20 rows: cheap enough to redraw on every thumb step
    };
    sIn.addEventListener("input", () => apply("start"));
    eIn.addEventListener("input", () => apply("end"));
  })();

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

  // Standings header sort / drag reorder: wired inside tabs/standings.js (header is rendered there)

  const FORM_PRESETS = {
    balanced: { prev_max: 25, l5: 15, season: 40, l3: 5, l1: 0, l10: 15, venue: 5 },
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
  ["mwPrevMax", "mwVenue", ...MW_FORM_HORIZON_IDS].forEach((id) => {
    $(`#${id}`)?.addEventListener("input", () => {
      updateModelWeightSummary();
      setMwDirty(true);
    });
    $(`#${id}`)?.addEventListener("change", updateModelWeightSummary);
  });
  $$("[data-mw-for]").forEach((r) =>
    r.addEventListener("input", () => {
      const box = $(`#${r.dataset.mwFor}`);
      if (box) box.value = r.value;
      updateModelWeightSummary();
      setMwDirty(true);
    })
  );
  $("#mwNormalizeBtn")?.addEventListener("click", normalizeMwTo100);
  updateModelWeightSummary();

  // Item 27: bypass cache & recalculate team + scout
  $("#modelBypassBtn")?.addEventListener("click", bypassCacheAndRecalculate);

  // Item 28: local model weight presets
  renderMwPresetSelect();
  $("#mwPresetSelect")?.addEventListener("change", loadSelectedMwPreset);
  // Guest-friendly segmented preset picker mirroring #mwPresetSelect
  (() => {
    const sel = $("#mwPresetSelect");
    const seg = $("#mwPresetSeg");
    if (!sel || !seg) return;
    const paint = () => {
      const opts = [...sel.options].filter((o) => o.value);
      seg.innerHTML = opts
        .map((o) => `<button type="button" data-v="${o.value.replace(/"/g, "&quot;")}" aria-pressed="${o.value === sel.value}">${o.textContent.replace(/^[^\p{L}]+/u, "")}</button>`)
        .join("");
      seg.classList.toggle("hidden", !opts.length);
    };
    seg.addEventListener("click", (e) => {
      const b = e.target.closest("button[data-v]");
      if (!b) return;
      sel.value = b.dataset.v;
      sel.dispatchEvent(new Event("change"));
      paint();
    });
    sel.addEventListener("change", paint);
    new MutationObserver(paint).observe(sel, { childList: true });
    paint();
  })();
  $("#mwPresetSaveBtn")?.addEventListener("click", saveCurrentAsMwPreset);
  $("#mwPresetDeleteBtn")?.addEventListener("click", deleteSelectedMwPreset);

  // Model weights admin save/reset
  $("#modelSaveBtn")?.addEventListener("click", async () => {
    const readNum = (sel, def) => {
      const v = $(sel)?.value;
      return v === "" || v === undefined ? def : Number(v);
    };
    const payload = {
      prev_max: readNum("#mwPrevMax", 25),
      l5: readNum("#mwL5", 15),
      season: readNum("#mwSeason", 40),
      l3: readNum("#mwL3", 5),
      l1: readNum("#mwL1", 0),
      l10: readNum("#mwL10", 15),
      venue: readNum("#mwVenue", 5),
    };
    const formSum = payload.prev_max + payload.l5 + payload.season + payload.l3 + payload.l1 + payload.l10;
    if (Math.round(formSum) !== 100) {
      setMwPresetStatus(`⚠️ รวมทั้งหมดต้องเท่ากับ 100 (ตอนนี้ ${formSum}) • กด "ปรับเป็น 100"`);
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
      setMwPresetStatus("✅ บันทึกค่าโมเดลลงคลาวด์แล้ว");
      setMwDirty(false);
      if (state.teamId) loadTeam(state.teamId);
    } else {
      setMwPresetStatus("❌ บันทึกไม่สำเร็จ (กรุณาเช็กสิทธิ์แอดมิน)");
    }
  });
  $("#modelResetBtn")?.addEventListener("click", async () => {
    const defaults = { prev_max: 25, l5: 15, season: 40, l3: 5, l1: 0, l10: 15, venue: 5 };
    $("#mwPrevMax").value = 25;
    $("#mwL5").value = 15;
    $("#mwSeason").value = 40;
    $("#mwL3").value = 5;
    $("#mwL1").value = 0;
    $("#mwL10").value = 15;
    $("#mwVenue").value = 5;
    updateModelWeightSummary();
    await window.FPLCloud?.saveModelWeights?.(defaults);
    setMwPresetStatus("↺ คืนค่าเริ่มต้นแล้ว");
    setMwDirty(false);
  });
}

// Team ID from a plain number or any FPL link containing /entry/<id>/
function parseTeamIdInput(raw) {
  const txt = String(raw || "").trim();
  const m = txt.match(/\/entry\/(\d+)/i) || txt.match(/^\s*(\d{1,10})\s*$/);
  return m ? Number(m[1]) : null;
}

function bindWelcomeCard() {
  const input = $("#wlTeamInput");
  const msg = $("#wlMsg");
  const tidy = () => {
    const id = parseTeamIdInput(input.value);
    if (id && /\D/.test(input.value)) input.value = String(id);
  };
  input?.addEventListener("paste", () => setTimeout(tidy, 0));
  input?.addEventListener("change", tidy);
  $("#wlForm")?.addEventListener("submit", (e) => {
    e.preventDefault();
    const id = parseTeamIdInput(input.value);
    if (!id) {
      if (msg) msg.textContent = "ใส่ตัวเลข Team ID หรือวางลิงก์ที่มี /entry/ตัวเลข/";
      input.focus();
      return;
    }
    if (msg) msg.textContent = "";
    input.value = String(id);
    if ($("#teamIdInput")) $("#teamIdInput").value = id;
    loadTeam(id, false, true, true);
  });
  $("#wlDemoBtn")?.addEventListener("click", () => loadTeam(100, false));
  $$("[data-wl-tab]").forEach((b) =>
    b.addEventListener("click", () => {
      switchToTab(b.dataset.wlTab);
      window.scrollTo({ top: 0, behavior: "smooth" });
    })
  );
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

/* ==================== WEEK SUMMARY ("what to do this GW") ==================== */
// One card that gathers the transfer pick, captain, bench order, chip and XI warnings from the
// pages they normally live on. Transfers and chip plan load on demand (cached).
(function initWeekSummary() {
  const modal = $("#weekModal");
  const body = $("#weekBody");
  if (!modal || !body) return;
  const close = () => modal.classList.add("hidden");
  $("#closeWeekBtn")?.addEventListener("click", close);
  modal.addEventListener("click", (e) => {
    if (e.target === modal) close();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !modal.classList.contains("hidden")) close();
  });
  const esc = (t) => String(t ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  const row = (icon, title, html, id = "") =>
    `<div class="wk-row"${id ? ` id="${id}"` : ""}><div class="wk-ic">${icon}</div><div class="wk-main"><div class="wk-t">${title}</div><div class="wk-v">${html}</div></div>${
      id ? `<label class="wk-tick-wrap" title="ทำข้อนี้แล้ว"><input type="checkbox" class="wk-tick" data-k="${id}" aria-label="ทำแล้ว: ${title}" /></label>` : ""
    }</div>`;
  const pending = `<span class="wk-load"><span class="load-spin"></span>กำลังคำนวณ…</span>`;

  function transferHtml() {
    const w = state.trWinner;
    if (!w) return `<span class="muted">ยังคำนวณไม่ได้</span>`;
    const g = Number(w.gain || 0);
    const gain = `<span class="wk-gain">${g >= 0 ? "+" : ""}${g.toFixed(1)} xPts</span>`;
    if (!w.plan || !w.plan.swaps?.length) return `🛑 <strong>ไม่ต้องย้าย — เก็บ FT</strong> ${gain}<div class="muted">${esc(w.sub)}</div>`;
    const swaps = w.plan.swaps.map((x) => `${esc(x.out.web_name)} ➔ <strong>${esc(x.in.web_name)}</strong>`).join("<br>");
    const hit = w.plan.hit_cost ? ` <span class="wk-hit">-${w.plan.hit_cost}</span>` : "";
    const head = w.plan.hit_cost ? "⚠️ <strong>ควรย้าย (ยอมติดลบ)</strong>" : "✅ <strong>ควรย้าย</strong>";
    return `${head}<br>${swaps}${hit} ${gain}`;
  }
  // Ticks per team + GW, kept on this device
  const tickKey = () => `fpl_wk_ticks_${state.teamId}_${state.teamData?.lineup?.gw}`;
  const getTicks = () => {
    try {
      return JSON.parse(localStorage.getItem(tickKey()) || "{}");
    } catch (_) {
      return {};
    }
  };
  function paintProgress() {
    const boxes = $$("#weekBody .wk-tick");
    const done = boxes.filter((b) => b.checked).length;
    const el = $("#wkProgress");
    if (el) el.innerHTML = done === boxes.length ? "🎉 เช็กครบทุกข้อแล้ว พร้อมเดดไลน์" : `เช็กแล้ว <strong>${done}/${boxes.length}</strong> ข้อ`;
  }
  function chipHtml(plan) {
    const short = { "3xc": "Triple Captain", bboost: "Bench Boost", freehit: "Free Hit", wildcard: "Wildcard" };
    const gw = Number(state.teamData?.lineup?.gw);
    const list = [...(plan?.plan || [])].filter((p) => p?.gw).sort((a, b) => a.gw - b.gw);
    const now = list.find((p) => Number(p.gw) === gw);
    if (now) return `<strong class="wk-chip-now">ใช้ ${short[now.chip] || now.chip} สัปดาห์นี้</strong>`;
    if (list[0]) return `<strong>ไม่ใช้ชิป</strong> <span class="muted">• แผนถัดไป: ${short[list[0].chip] || list[0].chip} GW${list[0].gw}</span>`;
    return `<strong>ไม่ใช้ชิป</strong>`;
  }

  async function open() {
    const td = state.teamData;
    const lu = td?.lineup;
    if (!lu?.starters?.length) return showError("กรุณาโหลดทีมก่อนครับ");
    const cap = lu.starters.find((p) => p.is_captain) || lu.starters.find((p) => Number(p.id) === Number(lu.captain_id));
    const vc = lu.starters.find((p) => p.is_vice_captain) || lu.starters.find((p) => Number(p.id) === Number(lu.vice_captain_id));
    const squad = [...lu.starters, ...(lu.bench || [])];
    const flagged = squad.filter((p) => p.status && p.status !== "a");
    const falling = squad.filter((p) => p.price_alert === "falling");
    const rising = squad.filter((p) => p.price_alert === "rising");
    const best = [...lu.starters].filter((p) => !OUT_STATUSES.has(String(p.status))).sort((a, b) => Number(b.xpts || 0) - Number(a.xpts || 0))[0];
    const capGap = cap && best && best !== cap ? Number(best.xpts || 0) - Number(cap.xpts || 0) : 0;
    const gctx = state.overview?.gw_ctx || {};
    const hrs = Number(gctx.hours_until_deadline);
    const dl = Number.isFinite(hrs) && hrs > 0 ? ` • ⏰ เหลือ ${hrs >= 48 ? `${Math.floor(hrs / 24)} วัน` : `${hrs.toFixed(1)} ชม.`} (${esc((gctx.deadline_thai || "").replace(" (เวลาไทย)", ""))})` : "";
    const bench = (lu.bench || []).map((p, i) => `${i === 0 ? "🧤" : i}. ${esc(p.web_name)} <span class="muted">${Number(p.xpts || 0).toFixed(1)}</span>`).join(" &nbsp; ");
    const sim = (state.appliedSim || []).length;
    // Feature #10: 10-Point Deadline Readiness Score (client-side, zero extra backend load)
    const ftVal = Number($("#ftOverrideInput")?.value ?? td.manager?.available_ft ?? 1);
    const xiInjured = lu.starters.filter((p) => p.status && p.status !== "a").length;
    const capP60 = cap?.p_60 != null ? Number(cap.p_60) : 1;
    const playableBench = (lu.bench || []).filter((p) => Number(p.xmins || 0) >= 45).length;
    const xiIds = new Set(lu.starters.map((p) => Number(p.id)));
    const tier1BadNews = (_squadNewsCache?.items || []).filter(
      (it) => xiIds.has(Number(it.player_id)) && (it.signal === "RULED_OUT" || it.signal === "MAJOR_DOUBT")
    ).length;
    const rChecks = [
      { label: "FT ไม่ล้น", pts: ftVal < 5 ? 2 : 0, ok: ftVal < 5, note: `เหลือ ${ftVal} FT` },
      { label: "XI ไร้ตัวเจ็บ", pts: xiInjured === 0 ? 2 : (xiInjured === 1 ? 1 : 0), ok: xiInjured === 0, note: xiInjured ? `มี ${xiInjured} ตัว` : "ครบ 11" },
      { label: "กัปตันปลอดภัย", pts: capP60 >= 0.75 && capGap < 0.8 ? 2 : (capP60 >= 0.75 ? 1 : 0), ok: capP60 >= 0.75 && capGap < 0.8, note: `p60 ${Math.round(capP60 * 100)}%` },
      { label: "สำรองพร้อมลง", pts: playableBench >= 2 ? 2 : (playableBench === 1 ? 1 : 0), ok: playableBench >= 2, note: `${playableBench}/4 คน` },
      { label: "ข่าวด่วน XI", pts: tier1BadNews === 0 ? 2 : 0, ok: tier1BadNews === 0, note: tier1BadNews ? `⚠️ ${tier1BadNews} ข่าวเสี่ยง` : "ปกติ" },
    ];
    const rTotal = rChecks.reduce((s, c) => s + c.pts, 0);
    const readinessBox = `
      <div class="wk-score-card">
        <div class="wk-score-head">
          <strong>🛡️ คะแนนความพร้อมก่อนเดดไลน์</strong>
          <span class="cp-act ${rTotal >= 8 ? "cp-act-play" : rTotal >= 6 ? "cp-act-consider" : "pgr-verdict-red"}">${rTotal}/10</span>
        </div>
        <div class="cp-metrics">
          ${rChecks.map((c) => `<span class="cp-pill${c.ok ? " pgr-pill-pos" : " cp-pill-warn"}">${c.ok ? "✅" : "⚠️"} ${c.label} (${c.note})</span>`).join("")}
        </div>
      </div>`;
    body.innerHTML = `
      <div class="wk-sub">GW${lu.gw}${dl} • ${esc(td.manager?.team_name || "")} • FT ${esc($("#ftOverrideInput")?.value || td.manager?.available_ft)} • เงิน £${esc($("#bankOverrideInput")?.value || "")}m${sim ? ` • <span class="wk-hit">ทีมจำลอง ${sim} ดีล</span>` : ""}</div>
      ${readinessBox}
      <div id="wkProgress" class="wk-progress"></div>
      ${row(
        flagged.length ? "⚠️" : "✅",
        "1. ตัวเจ็บ / น่าสงสัยในทีม (รวมสำรอง)",
        flagged.length
          ? flagged.map((p) => `<strong>${esc(p.web_name)}</strong>${lu.bench?.includes(p) ? ` <span class="muted">(สำรอง)</span>` : ""} <span class="muted">${esc((p.news ? translateInjuryNews(p.news) : "") || p.news || p.status)}</span>`).join("<br>")
          : `<span class="muted">ไม่มี ทุกคนพร้อมลงเล่น</span>`,
        "wkInj"
      )}
      ${row(
        falling.length ? "📉" : "💰",
        "2. ราคาเสี่ยงลงคืนนี้",
        falling.length
          ? `${falling.map((p) => `<strong>${esc(p.web_name)}</strong>`).join(", ")} <div class="muted">ถ้าคิดจะขายอยู่แล้ว ขายก่อนราคาลงจะได้เงินคืนมากกว่า</div>`
          : `<span class="muted">ไม่มีตัวในทีมที่ใกล้ลงราคา</span>${rising.length ? `<div class="muted">📈 ใกล้ขึ้น: ${rising.map((p) => esc(p.web_name)).join(", ")}</div>` : ""}`,
        "wkPrice"
      )}
      ${row(
        "©️",
        "3. กัปตัน",
        cap
          ? `<strong>${esc(cap.web_name)}</strong> <span class="muted">${Number(cap.xpts || 0).toFixed(1)} xPts</span>${vc ? ` <span class="muted">• รอง: ${esc(vc.web_name)}</span>` : ""}${xptsRangeHtml(cap.range, true)}${
              capGap >= 0.5 ? `<div class="wk-hit">💡 ${esc(best.web_name)} คาดได้มากกว่า ${capGap.toFixed(1)} xPts ลองพิจารณาเปลี่ยนกัปตัน</div>` : ""
            }`
          : "-",
        "wkCap"
      )}
      ${row("🔁", "4. ย้ายตัว", pending, "wkTr")}
      ${row("🎯", "5. ชิป", pending, "wkChip")}
      ${row("🪑", "6. ลำดับตัวสำรอง", bench || "-", "wkBench")}
      <div class="wk-note muted">11 ตัวจริง กัปตัน และสำรอง ใช้ตามสนามที่จัดไว้ตอนนี้ • ย้ายตัวมองล่วงหน้า ${state.horizon} GW</div>
      <div class="wk-actions">
        <button type="button" class="btn btn-secondary btn-sm" data-wk-go="transfers">🔁 ไปหน้าย้ายตัว</button>
        <a class="btn btn-primary btn-sm" href="https://fantasy.premierleague.com/transfers" target="_blank" rel="noopener">ไปทำใน FPL ↗</a>
      </div>`;
    modal.classList.remove("hidden");
    const ticks = getTicks();
    $$("#weekBody .wk-tick").forEach((b) => {
      b.checked = !!ticks[b.dataset.k];
      b.closest(".wk-row")?.classList.toggle("is-done", b.checked);
      b.addEventListener("change", () => {
        const t = getTicks();
        t[b.dataset.k] = b.checked;
        try {
          localStorage.setItem(tickKey(), JSON.stringify(t));
        } catch (_) {}
        b.closest(".wk-row")?.classList.toggle("is-done", b.checked);
        paintProgress();
      });
    });
    paintProgress();
    body.querySelector("[data-wk-go]")?.addEventListener("click", () => {
      close();
      switchToTab("transfers");
    });
    const tid = state.teamId;
    const trSlot = () => $("#wkTr .wk-v");
    const trP = state.transferData && state.trWinner && transfersLoadedForTeam === tid ? Promise.resolve() : fetchTransfers(tid);
    trP
      .then(() => {
        if (trSlot()) trSlot().innerHTML = transferHtml();
      })
      .catch((e) => {
        if (trSlot()) trSlot().innerHTML = `<span class="muted">คำนวณไม่สำเร็จ: ${esc(e.message)}</span>`;
      });
    cachedApiGet(`/api/chip-plan/${tid}?mw=${encodeURIComponent(getModelWeightsParam())}`, 10 * 60 * 1000)
      .then((plan) => {
        const el = $("#wkChip .wk-v");
        if (el) el.innerHTML = chipHtml(plan);
      })
      .catch(() => {
        const el = $("#wkChip .wk-v");
        if (el) el.innerHTML = `<span class="muted">โหลดแผนชิปไม่สำเร็จ</span>`;
      });
  }
  $("#weekSummaryBtn")?.addEventListener("click", open);
})();

/* ==================== SIMULATED-TEAM BADGE ==================== */
// When the pitch shows a saved squad that differs from the real FPL one (sandbox deals), say so
// plainly above the pitch, with a one-tap way back to the real team.
function updateSimBadge() {
  const el = $("#simBadge");
  if (!el) return;
  const saved = !$("#resetSavedSquadBtn")?.classList.contains("hidden");
  const n = (state.appliedSim || []).length;
  if (!saved && !n) {
    el.classList.add("hidden");
    return;
  }
  const names = (id) => {
    const all = [...(state.teamData?.lineup?.starters || []), ...(state.teamData?.lineup?.bench || [])];
    return all.find((p) => Number(p.id) === Number(id))?.web_name || "";
  };
  const deals = (state.appliedSim || []).map((x) => names(x.in_id)).filter(Boolean);
  el.innerHTML = `<span><strong>🧪 ทีมจำลอง</strong>${n ? ` (มี ${n} ดีล${deals.length ? `: ซื้อ ${deals.join(", ")}` : ""})` : " (จัดตัวที่เซฟไว้)"} <span class="muted">— ยังไม่ใช่ทีมจริงใน FPL</span></span>
    <button type="button" class="btn btn-secondary btn-sm" id="simBadgeReset">↩️ กลับไปทีมจริง</button>`;
  el.classList.remove("hidden");
}
document.addEventListener("click", (e) => {
  if (!e.target.closest?.("#simBadgeReset")) return;
  const r = $("#resetSavedSquadBtn");
  if (r && !r.classList.contains("hidden")) return r.click();
  state.appliedSim = [];
  state.sandboxSwaps = [];
  if (state.teamId) loadTeam(state.teamId, false, false, true);
});
(() => {
  const btn = $("#resetSavedSquadBtn");
  if (btn) new MutationObserver(updateSimBadge).observe(btn, { attributes: true, attributeFilter: ["class"] });
})();

/* ==================== TAP-TO-EXPLAIN GLOSSARY ==================== */
// FPL jargon anywhere in the page gets a dotted underline; tapping it shows a short Thai explanation.
const GLOSSARY = {
  xPts: "แต้มที่คาดว่าจะได้ (Expected Points) จากสถิติและความยากของคู่แข่ง",
  FT: "Free Transfer — สิทธิ์ย้ายตัวฟรี สัปดาห์ละ 1 เก็บสะสมได้สูงสุด 5",
  DefCon: "Defensive Contribution — สกัด/บล็อก/แย่งบอลถึงเกณฑ์ ได้ +2 แต้ม",
  FDR: "ความยากของคู่แข่ง 1 (ง่าย) ถึง 5 (ยาก)",
  BPS: "คะแนนวัดผลงานในเกม 3 อันดับแรกของแต่ละนัดได้โบนัส +3/+2/+1",
  xMin: "นาทีที่คาดว่าจะได้ลงเล่น",
  xGI: "โอกาสมีส่วนกับประตู (xG + xA) จากคุณภาพการยิง/จ่ายจริง",
  xG: "โอกาสยิงเป็นประตู (Expected Goals) จากคุณภาพการยิง",
  EO: "สัดส่วนผู้เล่นที่ถือนักเตะคนนี้ — สูง = ตัวหลัก ต่ำ = ตัวต่าง",
  DGW: "Double Gameweek — สัปดาห์ที่ทีมเตะ 2 นัด",
  BGW: "Blank Gameweek — สัปดาห์ที่ทีมไม่มีนัดเตะ",
  Sandbox: "สนามทดลองซื้อขายบนเว็บ ไม่กระทบทีมจริงใน FPL",
  Wildcard: "ชิปจัดทีมใหม่ทั้งหมดโดยไม่เสียแต้ม",
  "Free Hit": "ชิปเปลี่ยนทั้งทีมแค่สัปดาห์เดียว แล้วทีมเดิมกลับมา",
  "Bench Boost": "ชิปนับแต้มตัวสำรองทั้ง 4 คนด้วย",
};
(function initGlossaryTips() {
  const terms = Object.keys(GLOSSARY).sort((a, b) => b.length - a.length);
  const re = new RegExp(`(^|[^A-Za-z])(${terms.map((t) => t.replace(/ /g, "\\s")).join("|")})(?![A-Za-z])`, "g");
  const SKIP = "script,style,textarea,input,select,option,button,a,svg,.gl-term,.gl-tip,[contenteditable],.sub-tab-btn,.tab-btn,summary";
  function wrap(root) {
    if (!root || root.nodeType !== 1 || root.closest?.(SKIP)) return;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => (n.nodeValue.length > 1 && ((re.lastIndex = 0), re.test(n.nodeValue)) && !n.parentElement.closest(SKIP) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT),
    });
    const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    nodes.forEach((n) => {
      re.lastIndex = 0;
      const html = n.nodeValue
        .replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c])
        .replace(re, (m, pre, term) => `${pre}<span class="gl-term" tabindex="0" data-gl="${term.replace(/\s+/g, " ")}">${term}</span>`);
      const span = document.createElement("span");
      span.innerHTML = html;
      n.replaceWith(...span.childNodes);
    });
    re.lastIndex = 0;
  }
  let pending = new Set();
  let timer = null;
  const flush = () => {
    timer = null;
    const list = [...pending];
    pending = new Set();
    list.forEach((el) => el.isConnected && wrap(el));
  };
  new MutationObserver((recs) => {
    recs.forEach((r) => r.addedNodes.forEach((n) => n.nodeType === 1 ? pending.add(n) : n.parentElement && pending.add(n.parentElement)));
    if (pending.size && !timer) timer = setTimeout(flush, 250);
  }).observe(document.body, { childList: true, subtree: true });
  setTimeout(() => wrap(document.body), 500);

  let tip = null;
  const hide = () => {
    tip?.remove();
    tip = null;
  };
  const show = (el) => {
    hide();
    const key = el.dataset.gl;
    tip = document.createElement("div");
    tip.className = "gl-tip";
    tip.setAttribute("role", "tooltip");
    if (el.dataset.tip != null) tip.textContent = el.dataset.tip;
    else tip.innerHTML = `<strong>${key}</strong> ${GLOSSARY[key] || GLOSSARY[Object.keys(GLOSSARY).find((k) => k.toLowerCase() === key.toLowerCase())] || ""}`;
    document.body.appendChild(tip);
    const r = el.getBoundingClientRect();
    const w = tip.offsetWidth;
    const left = Math.max(8, Math.min(window.innerWidth - w - 8, r.left + r.width / 2 - w / 2));
    const below = r.bottom + tip.offsetHeight + 12 < window.innerHeight;
    tip.style.left = `${left + window.scrollX}px`;
    tip.style.top = `${(below ? r.bottom + 6 : r.top - tip.offsetHeight - 6) + window.scrollY}px`;
  };
  document.addEventListener(
    "click",
    (e) => {
      const t = e.target.closest?.(".gl-term, .info-tip[data-tip]");
      if (t) {
        e.stopPropagation();
        e.preventDefault();
        const k = t.dataset.gl || t.dataset.tip;
        return tip && tip.dataset.for === k ? hide() : (show(t), (tip.dataset.for = k));
      }
      hide();
    },
    true
  );
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") hide();
    if (e.key === "Enter" && document.activeElement?.classList?.contains("gl-term")) show(document.activeElement);
  });
  window.addEventListener("scroll", hide, { passive: true });

  // Long helper text marked .to-tip → hidden, replaced by an ⓘ next to the nearest heading
  const headingFor = (el) => {
    for (let n = el.previousElementSibling; n; n = n.previousElementSibling) {
      if (/^H[2-4]$/.test(n.tagName)) return n;
      const h = n.querySelector?.("h2,h3,h4");
      if (h) return h;
    }
    return el.parentElement?.querySelector(":scope > h2, :scope > h3, :scope > h4") || null;
  };
  const convert = () =>
    document.querySelectorAll(".to-tip:not([data-tipped])").forEach((el) => {
      const text = el.textContent.replace(/\s+/g, " ").trim();
      if (!text) return; // dynamic text not filled yet
      el.dataset.tipped = "1";
      const h = headingFor(el);
      if (!h) return;
      el.classList.add("tip-hidden");
      const prev = h.querySelector(":scope > .info-tip[data-tip]");
      if (prev) return void (prev.dataset.tip += "\n\n" + text);
      const b = document.createElement("button");
      b.type = "button";
      b.className = "info-tip";
      b.dataset.tip = text;
      b.setAttribute("aria-label", "คำอธิบาย");
      b.textContent = "i";
      h.appendChild(b);
      el.classList.add("tip-hidden");
    });
  let tt = 0;
  new MutationObserver(() => {
    clearTimeout(tt);
    tt = setTimeout(convert, 200);
  }).observe(document.body, { childList: true, subtree: true });
  convert();
})();

/* ==================== STORY LAYOUT (phase 1 shared components) ====================
 * [data-story="Title"] (+ data-story-sub="one-line summary")  -> numbered section header
 * a panel with >= 3 visible story sections                      -> sticky jump bar (max 5 pills)
 * [data-more="5"] list container                                -> "ดูเพิ่ม (+X)" progressive disclosure
 * window.howToRead(html) / window.setStorySub(el, text) / window.matchStatusLegend()
 */
(function initStoryLayout() {
  const visible = (el) => el && !el.classList.contains("hidden") && el.offsetParent !== null;

  window.setStorySub = function (el, text) {
    if (!el) return;
    el.dataset.storySub = text || "";
    const p = el.querySelector(":scope > .story-head .story-sub");
    if (p) {
      p.textContent = text || "";
      p.hidden = !text;
    }
  };

  window.howToRead = function (html, label = "อ่านยังไง?") {
    return `<details class="how-read"><summary>💡 ${label}</summary><div class="how-read-body">${html}</div></details>`;
  };

  window.matchStatusLegend = function () {
    return `<div class="ms-legend">
      <span><i class="ms-dot ms-done"></i>จบแล้ว</span><span><i class="ms-dot ms-live"></i>กำลังเตะ</span>
      <span><i class="ms-dot ms-todo"></i>รอเตะ</span><span><i class="ms-dot ms-dnp"></i>ไม่ได้ลง</span>
      <span>⭐ ตัวฉีกปัง</span><span>🔥 10+ แต้ม</span><span>👎 ตัวฉีกบอด</span><span>😴 ตัวมหาชน</span>
    </div>`;
  };

  function ensureHeads(panel) {
    const secs = [...panel.querySelectorAll("[data-story]")];
    let n = 0;
    secs.forEach((sec) => {
      let head = sec.querySelector(":scope > .story-head");
      if (!head) {
        head = document.createElement("div");
        head.className = "story-head";
        head.innerHTML = `<span class="story-no"></span><div class="story-text"><h2 class="story-title"></h2><p class="story-sub"></p></div>`;
        sec.prepend(head);
      }
      const title = sec.dataset.story;
      const sub = sec.dataset.storySub || "";
      const t = head.querySelector(".story-title");
      const p = head.querySelector(".story-sub");
      if (t.textContent !== title) t.textContent = title;
      if (p.textContent !== sub) p.textContent = sub;
      p.hidden = !sub;
      if (!sec.id) sec.id = `story-${Math.random().toString(36).slice(2, 8)}`;
      if (!sec.classList.contains("hidden")) n += 1;
      const no = String(n);
      const noEl = head.querySelector(".story-no");
      if (noEl.textContent !== no) noEl.textContent = no;
    });
    return secs;
  }

  function ensureJumpBar(panel, secs) {
    const shown = secs.filter((s) => !s.classList.contains("hidden")).slice(0, 5);
    let bar = panel.querySelector(":scope > .jump-bar");
    if (shown.length < 3) {
      if (bar) bar.hidden = true;
      return;
    }
    if (!bar) {
      bar = document.createElement("nav");
      bar.className = "jump-bar";
      bar.setAttribute("aria-label", "ไปยังส่วน");
      panel.prepend(bar);
      bar.addEventListener("click", (e) => {
        const b = e.target.closest("button[data-jump]");
        if (!b) return;
        document.getElementById(b.dataset.jump)?.scrollIntoView({ behavior: "smooth", block: "start" });
      });
    }
    bar.hidden = false;
    const sig = shown.map((s) => s.id + ":" + (s.dataset.storyShort || s.dataset.story)).join("|");
    if (bar.dataset.sig === sig) return;
    bar.dataset.sig = sig;
    bar.innerHTML = shown
      .map((s, i) => `<button type="button" data-jump="${s.id}">${i + 1}. ${s.dataset.storyShort || s.dataset.story}</button>`)
      .join("");
    watchActive(bar, shown);
  }

  const observers = new WeakMap();
  function watchActive(bar, shown) {
    observers.get(bar)?.disconnect();
    const io = new IntersectionObserver(
      (entries) => {
        const top = entries.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0];
        if (!top) return;
        bar.querySelectorAll("button").forEach((b) => b.classList.toggle("active", b.dataset.jump === top.target.id));
        bar.querySelector("button.active")?.scrollIntoView({ block: "nearest", inline: "nearest" });
      },
      { rootMargin: "-60px 0px -60% 0px" }
    );
    shown.forEach((s) => io.observe(s));
    observers.set(bar, io);
  }

  function ensureMore(list) {
    const limit = Number(list.dataset.more) || 5;
    const items = [...list.children].filter((c) => !c.classList.contains("more-btn"));
    const sig = `${items.length}`;
    if (list.dataset.moreSig === sig) return;
    list.dataset.moreSig = sig;
    list.querySelector(":scope > .more-btn")?.remove();
    const open = list.classList.contains("more-open");
    items.forEach((c, i) => c.classList.toggle("more-hidden", i >= limit && !open));
    const extra = items.length - limit;
    if (extra <= 0) return;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "btn btn-ghost btn-sm more-btn";
    const label = () => (list.classList.contains("more-open") ? "ย่อกลับ ▲" : `ดูเพิ่ม (+${extra}) ▼`);
    btn.textContent = label();
    btn.addEventListener("click", () => {
      list.classList.toggle("more-open");
      const o = list.classList.contains("more-open");
      items.forEach((c, i) => c.classList.toggle("more-hidden", i >= limit && !o));
      btn.textContent = label();
    });
    list.appendChild(btn);
  }

  let tt = null;
  function run() {
    document.querySelectorAll(".tab-panel").forEach((panel) => {
      const secs = ensureHeads(panel);
      if (secs.length) ensureJumpBar(panel, secs);
    });
    document.querySelectorAll("[data-more]").forEach(ensureMore);
  }
  new MutationObserver(() => {
    clearTimeout(tt);
    tt = setTimeout(run, 150);
  }).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["class"] });
  run();
  void visible;
})();

// Header avatar dropdown (name, sync status, logout)
(function initUserMenu() {
  const btn = document.getElementById("userMenuBtn"), menu = document.getElementById("userMenu");
  if (!btn || !menu) return;
  const close = () => { menu.classList.add("hidden"); btn.setAttribute("aria-expanded", "false"); };
  btn.addEventListener("click", (e) => {
    e.stopPropagation();
    const open = menu.classList.toggle("hidden") === false;
    btn.setAttribute("aria-expanded", String(open));
  });
  document.addEventListener("click", (e) => { if (!e.target.closest("#userMenu, #userMenuBtn")) close(); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") close(); });
  document.getElementById("googleLogoutBtn")?.addEventListener("click", close);
})();

// Pitch stat: segmented pills (swipeable row) drive the hidden #pitchStatSelect, so its change handler stays the source of truth
(function initPitchStatSeg() {
  const seg = document.getElementById("pitchStatSeg"), sel = document.getElementById("pitchStatSelect");
  if (!seg || !sel) return;
  const sync = () => seg.querySelectorAll("button").forEach((b) => b.classList.toggle("active", b.dataset.v === sel.value));
  seg.addEventListener("click", (e) => {
    const b = e.target.closest("button[data-v]");
    if (!b || b.dataset.v === sel.value) return;
    sel.value = b.dataset.v;
    sel.dispatchEvent(new Event("change", { bubbles: true }));
    sync();
    b.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "center" });
  });
  sel.addEventListener("change", sync);
  sync();
})();

/* ==================== QUICK SEARCH / COMMAND PALETTE ==================== */
(function initCommandPalette() {
  const modal = document.getElementById("cmdPaletteModal");
  const input = document.getElementById("cmdPaletteInput");
  const resultsEl = document.getElementById("cmdPaletteResults");
  const triggerBtn = document.getElementById("cmdPaletteBtn");
  const closeBtn = document.getElementById("cmdPaletteCloseBtn");
  if (!modal || !input || !resultsEl) return;

  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  const COMMANDS = [
    { icon: "🔴", title: "คะแนนสด (Live Points)", sub: "แต้มสด โบนัส Auto-Sub และ Armband", kw: "live คะแนนสด แต้มสด bonus autosub armband gw สด", run: () => switchToTab("live") },
    { icon: "⚽", title: "จัด 11 ตัวจริง & กัปตัน", sub: "Lineup, Captaincy, Readiness Bar & ช่วงแต้ม", kw: "pitch lineup xi กัปตัน captain vc จัดตัว readiness ทีมของฉัน auto", run: () => switchToTab("pitch") },
    { icon: "🔄", title: "แผนเปลี่ยนตัว / WC / FH", sub: "แนะนำย้ายตัว วางแผนหลาย GW และ Sandbox", kw: "transfers ย้ายตัว transfer wc wildcard fh freehit sandbox จำลอง", run: () => switchToTab("transfers") },
    { icon: "🎯", title: "Chip Planner (แผนใช้ชิป)", sub: "เปรียบเทียบจังหวะใช้ BB / TC / FH / WC", kw: "bb tc fh wc ชิป chip bench boost triple captain free hit wildcard", run: () => { switchToTab("transfers"); setTimeout(() => { if (typeof activateSubTab === "function") activateSubTab("data-tr-sub", "chips", "tr-sub-", false); }, 60); } },
    { icon: "🎲", title: "Post-GW Review (Luck vs Skill)", sub: "คะแนนดวง Bench Regret กัปตัน และกราฟสะสม", kw: "ดวง review post-gw luck skill bench regret คะแนนดวง ย้อนหลัง trend", run: () => switchToTab("postreview") },
    { icon: "🔍", title: "ค้นหานักเตะ (Scout 1–7 GW)", sub: "xPts, p_60, P(10+), DC%, Watchlist & Shortlist", kw: "scout ค้นหา นักเตะ p_60 xpts diff watchlist shortlist 1-7 gw", run: () => switchToTab("scout") },
    { icon: "📅", title: "ตารางแข่ง & FDR / Market Odds Board", sub: "Projected Goals, CS% และ Fixture Swing", kw: "fixtures ตารางแข่ง fdr odds cs clean sheet solio คู่แข่ง", run: () => switchToTab("fixtures") },
    { icon: "⚔️", title: "เปรียบเทียบนักเตะ 1v1 (Compare)", sub: "เทียบ xPts, xGI, p_60, P(10+) และ DC%", kw: "compare เทียบ 1v1 h2h เปรียบเทียบ", run: () => { switchToTab("fixtures"); setTimeout(() => document.querySelector("#cmpSearch1")?.scrollIntoView({ behavior: "smooth", block: "center" }), 120); } },
    { icon: "📈", title: "ราคาขึ้น/ลง (Price Changes)", sub: "จับตาตัวใกล้ขึ้นราคา/ตกคืนนี้", kw: "price ราคา ขึ้น ลง rise fall", run: () => switchToTab("price") },
    { icon: "🎯", title: "Form vs Fixture Matrix", sub: "เทียบฟอร์มล่าสุดกับความยากโปรแกรม", kw: "form ฟอร์ม matrix", run: () => switchToTab("form") },
    { icon: "🏥", title: "ตัวเจ็บ / แบน & ข่าวด่วน", sub: "เช็กความฟิต ใบเหลืองสะสม และข่าวสด Tier-1", kw: "injuries ตัวเจ็บ injury news แบน ใบเหลือง suspended", run: () => switchToTab("injuries") },
    { icon: "🎯", title: "จุดโทษ / ฟรีคิก / เตะมุม", sub: "ลำดับมือยิงลูกนิ่งทุกทีม", kw: "setpieces จุดโทษ ฟรีคิก เตะมุม penalty set piece", run: () => switchToTab("setpieces") },
    { icon: "🏆", title: "ตารางคะแนน PL", sub: "ตารางพรีเมียร์ลีกพร้อมตัวกรองช่วง GW", kw: "standings ตารางคะแนน pl premier league", run: () => switchToTab("standings") },
    { icon: "🧮", title: "โมเดล xPts & Model Scorecard", sub: "น้ำหนักโมเดล Backtest และเทียบ New vs FPL", kw: "model โมเดล backtest scorecard weights xpts", run: () => switchToTab("model") },
    { icon: "🏅", title: "ลีกเพื่อน & Rival Threat Alert", sub: "วิเคราะห์คู่แข่ง EO และผลกระทบคะแนนสด", kw: "league ลีกเพื่อน rivals คู่แข่ง threat", run: () => switchToTab("league") },
    { icon: "💰", title: "ลีก NBCC (เงินรางวัล)", sub: "Leaderboard และประวัติรางวัล 60/40/20", kw: "nbcc เงินรางวัล prize", run: () => switchToTab("nbcc") },
    { icon: "🌟", title: "ส่องทีม FPL คนดัง", sub: "ดูทีม Creators ชั้นนำ", kw: "creators คนดัง creator elite", run: () => switchToTab("creators") },
    { icon: "🛡️", title: "เช็กลิสต์ก่อน Deadline (10 คะแนน)", sub: "ตรวจ FT ตัวเจ็บ กัปตัน สำรอง ข่าวด่วน", kw: "checklist เช็กลิสต์ deadline เดดไลน์ ready", run: () => document.getElementById("weekSummaryBtn")?.click() },
    { icon: "📖", title: "คู่มือการใช้งาน (Help)", sub: "สรุปฟีเจอร์และคำศัพท์ทั้งหมด", kw: "help คู่มือ วิธีใช้ guide ?", run: () => document.getElementById("guideBtn")?.click() },
  ];

  function collectPlayers() {
    const byId = new Map();
    const add = (p) => {
      if (!p || !p.id) return;
      const id = Number(p.id);
      if (byId.has(id)) return;
      byId.set(id, {
        id,
        web_name: p.web_name || p.name || `#${id}`,
        team_short: p.team_short || "",
        pos_name: p.pos_name || "",
        xpts: p.next_gw_xpts ?? p.xpts ?? null,
      });
    };
    if (typeof scoutPlayersCache !== "undefined" && Array.isArray(scoutPlayersCache)) {
      scoutPlayersCache.forEach(add);
    }
    if (typeof state !== "undefined") {
      const lu = state?.teamData?.lineup;
      (lu?.starters || []).forEach(add);
      (lu?.bench || []).forEach(add);
      (state?.overview?.top_players || []).forEach(add);
    }
    return Array.from(byId.values());
  }

  let flatItems = [];
  let activeIdx = 0;

  function render(query) {
    const q = String(query || "").trim().toLowerCase();
    const cmds = q
      ? COMMANDS.filter((c) => `${c.title} ${c.sub} ${c.kw}`.toLowerCase().includes(q))
      : COMMANDS.slice(0, 10);

    const players = q
      ? collectPlayers()
          .filter((p) => `${p.web_name} ${p.team_short} ${p.pos_name}`.toLowerCase().includes(q))
          .slice(0, 8)
      : [];

    flatItems = [];
    let html = "";
    if (cmds.length) {
      html += `<div class="cmd-group">เมนู &amp; ฟังก์ชัน</div>`;
      cmds.forEach((c) => {
        const idx = flatItems.length;
        flatItems.push(c.run);
        html += `<button type="button" class="cmd-item${idx === activeIdx ? " is-active" : ""}" data-cmd-idx="${idx}" role="option">
          <span class="cmd-item-icon">${c.icon}</span>
          <span class="cmd-item-text"><strong>${esc(c.title)}</strong><small>${esc(c.sub)}</small></span>
        </button>`;
      });
    }
    if (players.length) {
      html += `<div class="cmd-group">นักเตะ (จากข้อมูลที่โหลดแล้ว)</div>`;
      players.forEach((p) => {
        const idx = flatItems.length;
        flatItems.push(() => {
          if (typeof openPlayerDetail === "function") {
            openPlayerDetail(p.id);
          } else {
            switchToTab("scout");
            const sq = document.getElementById("scoutQuery");
            if (sq) {
              sq.value = p.web_name;
              if (typeof loadScoutTable === "function") loadScoutTable();
            }
          }
        });
        html += `<button type="button" class="cmd-item${idx === activeIdx ? " is-active" : ""}" data-cmd-idx="${idx}" role="option">
          <span class="cmd-item-icon">👤</span>
          <span class="cmd-item-text"><strong>${esc(p.web_name)} <span class="muted">${esc(p.team_short)}</span></strong><small>${esc(p.pos_name)}${p.xpts != null ? ` • ${Number(p.xpts).toFixed(1)} xPts` : ""}</small></span>
        </button>`;
      });
    }
    if (!flatItems.length) {
      html = `<div class="cmd-empty muted">ไม่พบเมนูหรือนักเตะสำหรับ "${esc(q)}"</div>`;
    }
    resultsEl.innerHTML = html;
    resultsEl.querySelectorAll(".cmd-item").forEach((btn) => {
      btn.addEventListener("click", () => runIdx(Number(btn.dataset.cmdIdx)));
    });
  }

  function setActive(idx) {
    if (!flatItems.length) return;
    activeIdx = (idx + flatItems.length) % flatItems.length;
    resultsEl.querySelectorAll(".cmd-item").forEach((el) => {
      const on = Number(el.dataset.cmdIdx) === activeIdx;
      el.classList.toggle("is-active", on);
      if (on) el.scrollIntoView({ block: "nearest" });
    });
  }

  function runIdx(idx) {
    const fn = flatItems[idx];
    close();
    if (typeof fn === "function") fn();
  }

  function open() {
    modal.classList.remove("hidden");
    input.value = "";
    activeIdx = 0;
    render("");
    setTimeout(() => input.focus(), 20);
  }

  function close() {
    modal.classList.add("hidden");
    input.blur();
  }

  triggerBtn?.addEventListener("click", open);
  closeBtn?.addEventListener("click", close);
  modal.addEventListener("click", (e) => {
    if (e.target === modal) close();
  });
  input.addEventListener("input", () => {
    activeIdx = 0;
    render(input.value);
  });
  input.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive(activeIdx + 1);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive(activeIdx - 1);
    } else if (e.key === "Enter") {
      e.preventDefault();
      runIdx(activeIdx);
    } else if (e.key === "Escape") {
      e.preventDefault();
      close();
    }
  });
  document.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
      e.preventDefault();
      if (modal.classList.contains("hidden")) open();
      else close();
    } else if (e.key === "Escape" && !modal.classList.contains("hidden")) {
      close();
    }
  });
})();
