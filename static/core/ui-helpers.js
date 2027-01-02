/* FPL NBA — Core UI helpers, state & shared components (static/core/ui-helpers.js) */

/* FPL NBA — Clean UX/UI Frontend Controller */

// Startup cleanup: drop localStorage keys this app no longer uses. Every key the app writes
// must be listed here (exact or prefix), or it is wiped on the next page load.
(function cleanupLocalStorageOnStartup() {
  try {
    const keep = new Set([
      "fpl_theme", "fpl_theme_revision", "fpl_theme_user_choice", "fpl_font", "fpl_font_scale", "fpl_saved_teams", "fpl_std_cols",
      "fpl_mw_cache", "fpl_mw_presets", "fpl_scout_colset", "fpl_tr_adv", "fpl_shortlist_v1", "fpl_watchlist", "fpl_last_team", "fpl_my_team", "fpl_density",
      "fpl_sidebar_collapsed", "fpl_dl_prefs", "fpl_dl_fired",
    ]);
    const keepPrefix = ["fpl_lineup_", "fpl_wk_ticks_", "fpl_snap_", "fpl_swr_", "fpl_cloud_queue_", "fpl_plan_", "fpl_mgw_plans_"];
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
  watchlist: (() => {
    try {
      const a = JSON.parse(localStorage.getItem("fpl_watchlist") || "[]");
      return new Set(Array.isArray(a) ? a.map(Number).filter((n) => n > 0) : []);
    } catch {
      return new Set();
    }
  })(),
  customCreators: [], // in memory only
  hiddenCreators: [], // in memory only
  mwPresets: (() => {
    try {
      const obj = JSON.parse(localStorage.getItem("fpl_mw_presets") || "{}");
      return obj && typeof obj === "object" && !Array.isArray(obj) ? obj : {};
    } catch {
      return {};
    }
  })(), // model-weight presets, persisted in localStorage
};

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

function fmtCost(tenths) {
  return `£${(Number(tenths || 0) / 10).toFixed(1)}m`;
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
    localStorage.setItem("fpl_theme_user_choice", "1");
    applyTheme(next);
  });

  // Settings popover toggle
  const popBtn = $("#settingsToggleBtn");
  const popMenu = $("#settingsPopover");
  if (popBtn && popMenu) {
    document.body.append(popMenu);
    const positionSettings = () => {
      const rect = popBtn.getBoundingClientRect();
      const viewport = window.visualViewport;
      const width = viewport?.width || window.innerWidth;
      const height = viewport?.height || window.innerHeight;
      const offsetX = viewport?.offsetLeft || 0;
      const offsetY = viewport?.offsetTop || 0;
      const menuWidth = Math.min(340, width - 24);
      const left = offsetX + Math.max(12, Math.min(rect.right - offsetX - menuWidth, width - menuWidth - 12));
      const top = offsetY + Math.max(12, Math.min(rect.bottom - offsetY + 8, height * 0.22));
      Object.assign(popMenu.style, {
        position: "fixed", left: `${left}px`, right: "auto",
        top: `${top}px`, width: `${menuWidth}px`, maxWidth: `${width - 24}px`,
        maxHeight: `${Math.max(44, offsetY + height - top - 84)}px`,
        overflowY: "auto", boxSizing: "border-box", zIndex: "1000"
      });
    };
    window.addEventListener("resize", positionSettings);
    window.visualViewport?.addEventListener("resize", positionSettings);
    window.visualViewport?.addEventListener("scroll", positionSettings);
    const syncPopAria = () => popBtn.setAttribute("aria-expanded", popMenu.classList.contains("hidden") ? "false" : "true");
    syncPopAria();
    popBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      popMenu.classList.toggle("hidden");
      positionSettings();
      syncPopAria();
    });
    popMenu.addEventListener("click", (e) => e.stopPropagation());
    document.addEventListener("click", () => {
      if (!popMenu.classList.contains("hidden")) {
        popMenu.classList.add("hidden");
        syncPopAria();
      }
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && !popMenu.classList.contains("hidden")) {
        popMenu.classList.add("hidden");
        syncPopAria();
        popBtn.focus();
      }
    });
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

function populateDatalist(players) {
  const dl = $("#playersDatalist");
  if (!dl) return;
  dl.innerHTML = players
    .map((p) => `<option value="${escHtml(p.web_name)} (${escHtml(p.team_short)}) - ${fmtCost(p.now_cost)} [#${p.id}]"></option>`)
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

function resolveCompareInputId(el) {
  const raw = el?.dataset?.playerId;
  if (raw != null && /^\d+$/.test(String(raw)) && Number(raw) > 0) return Number(raw);
  return parseDatalistPlayerId(el?.value);
}

function toggleWatchlist(id) {
  const numId = Number(id);
  if (!numId) return;
  const set = state.watchlist;
  if (set.has(numId)) set.delete(numId);
  else set.add(numId);
  try {
    localStorage.setItem("fpl_watchlist", JSON.stringify([...set]));
  } catch {}
  if (typeof syncProfileToCloud === "function") syncProfileToCloud({ watchlist: [...set] });
  window.FPLTabs?.scout?.renderRows?.();
  window.FPLTabs?.scout?.renderWatchlistAlerts?.();
  window.FPLTabs?.price?.render?.();
  // Live badge sync: the topbar Watchlist shortcut and the Watchlist Hub panel reflect
  // the new count immediately, wherever toggleWatchlist was triggered from.
  updateWatchlistBadge();
  const hub = $("#sc-sub-watchlist");
  if (hub && !hub.classList.contains("hidden")) {
    window.FPLTabs?.scout?.renderWatchlistHub?.().catch(() => {});
  }
}

function updateWatchlistBadge() {
  const size = state.watchlist ? state.watchlist.size : 0;
  const badge = $("#watchlistBadgeCount");
  if (badge) {
    badge.textContent = String(size);
    badge.hidden = size <= 0;
    badge.setAttribute("aria-label", `นักเตะที่เล็งไว้ ${size} คน`);
  }
  const hubCount = $("#watchlistHubCount");
  if (hubCount) hubCount.textContent = String(size);
}

function priceRiskLevel(net, eoPct) {
  const threshold = Math.max(25000, Math.min(180000, 18000 + Math.max(0.5, Number(eoPct) || 0.5) * 4200));
  const pct = (Math.abs(Number(net) || 0) / threshold) * 100;
  return pct >= 100 ? "สูง" : pct >= 70 ? "กลาง" : "ต่ำ";
}

// Custom autocomplete dropdown for 1v1 compare inputs (replaces native <datalist>, which renders broken pills on Android keyboards)
function wirePlayerAutocomplete(inputId, listId) {
  const input = document.getElementById(inputId);
  const list = document.getElementById(listId);
  if (!input || !list || input.dataset.acWired) return;
  input.dataset.acWired = "1";

  let active = -1;
  input.setAttribute("role", "combobox");
  input.setAttribute("aria-controls", listId);
  input.setAttribute("aria-autocomplete", "list");
  const hide = () => {
    active = -1;
    input.removeAttribute("aria-activedescendant");
    input.setAttribute("aria-expanded","false");
    list.classList.add("hidden");
  };
  hide();
  input.addEventListener("keydown", e => {
    if (e.key === "Escape") { hide(); return; }
    if (!["ArrowDown","ArrowUp","Enter"].includes(e.key)) return;
    if (list.classList.contains("hidden")) {
      if (e.key === "Enter") return;
      render();
    }
    const items = [...list.querySelectorAll(".cmp-ac-item")];
    if (!items.length) return;
    e.preventDefault();
    if (e.key === "Enter") { items[Math.max(0,active)].click(); return; }
    active = (active < 0 && e.key === "ArrowUp") ? items.length-1 :
      (active + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
    items.forEach((item,i)=>item.setAttribute("aria-selected",String(i===active)));
    input.setAttribute("aria-activedescendant",items[active].id);
    items[active].scrollIntoView({block:"nearest"});
  });
  const escAc = (v) =>
    String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const render = () => {
    active = -1;
    input.setAttribute("aria-expanded","true");
    input.removeAttribute("aria-activedescendant");
    const raw = (input.value || "").trim();
    const q = raw.includes("[#") ? "" : normSearch(raw);
    const pool = Array.isArray(state.playersIndex) ? state.playersIndex : [];
    if (!pool.length) {
      list.innerHTML = `<div class="cmp-ac-empty muted">กำลังโหลดรายชื่อนักเตะ…</div>`;
      list.classList.remove("hidden");
      return;
    }
    const matches = (q
      ? pool
          .filter(
            (p) =>
              normSearch(p.web_name || "").includes(q) ||
              normSearch(p.full_name || "").includes(q) ||
              normSearch(p.team_short || "").includes(q)
          )
          .sort((a, b) => {
            const aw = (a.web_name || "").toLowerCase();
            const bw = (b.web_name || "").toLowerCase();
            const rank = (w) => (w === q ? 0 : w.startsWith(q) ? 1 : w.includes(q) ? 2 : 3);
            return rank(aw) - rank(bw);
          })
      : pool
    ).slice(0, 20);
    if (!matches.length) {
      list.innerHTML = `<div class="cmp-ac-empty muted">ไม่พบนักเตะ</div>`;
      list.classList.remove("hidden");
      return;
    }
    list.innerHTML = matches
      .map(
        (p,i) =>
          `<button type="button" class="cmp-ac-item" role="option" id="${listId}-${i}" tabindex="-1" data-id="${p.id}" data-name="${escAc(p.web_name)}" data-val="${escAc(
            `${p.web_name} (${p.team_short}) - ${fmtCost(p.now_cost)} [#${p.id}]`
          )}"><span><strong>${escAc(p.web_name)}</strong> <span class="muted">${escAc(p.team_short)}</span></span><span class="muted">${fmtCost(p.now_cost)}</span></button>`
      )
      .join("");
    list.classList.remove("hidden");
  };

  input.addEventListener("input", () => {
    delete input.dataset.playerId;
    render();
  });
  input.addEventListener("focus", () => {
    try { input.select(); } catch (_) {}
    render();
  });
  let hideTimer = null;
  const cancelHide = () => {
    if (hideTimer) {
      clearTimeout(hideTimer);
      hideTimer = null;
    }
  };
  input.addEventListener("blur", () => {
    cancelHide();
    hideTimer = setTimeout(hide, 220);
  });
  list.addEventListener("pointerdown", cancelHide);
  list.addEventListener("touchstart", cancelHide, { passive: true });
  list.addEventListener("click", (e) => {
    const btn = e.target.closest(".cmp-ac-item");
    if (!btn) return;
    cancelHide();
    input.dataset.playerId = btn.dataset.id || "";
    input.value = btn.dataset.name || btn.dataset.val || "";
    hide();
    input.dispatchEvent(new Event("change", { bubbles: true }));
    input.focus();
    hide();
  });
}

document.addEventListener("DOMContentLoaded", () => {
  wirePlayerAutocomplete("cmpSearch1", "cmpAc1");
  wirePlayerAutocomplete("cmpSearch2", "cmpAc2");
  initPwaInstallButton();
});

// Global lightweight shimmer skeleton helper (non-blocking perceived speed)
function renderSkeletonHtml(kind = "rows", count = 5) {
  const n = Math.max(1, Math.min(12, Number(count) || 5));
  if (kind === "pitch") return `<div class="sk-shimmer sk-pitch" aria-hidden="true"></div>`;
  const cls = kind === "cards" ? "sk-card" : "sk-row";
  return Array.from({ length: n }, () => `<div class="sk-shimmer ${cls}" aria-hidden="true"></div>`).join("");
}
window.renderSkeletonHtml = renderSkeletonHtml;

// Unified Empty State & Error State HTML helpers (FotMob-clean Design System)
function renderEmptyStateHtml(opts = {}) {
  const icon = escHtml(opts.icon || "📭");
  const title = escHtml(opts.title || "ยังไม่มีข้อมูล");
  const desc = opts.desc ? `<p class="ui-state-desc">${escHtml(opts.desc)}</p>` : "";
  const ctaText = opts.ctaText ? escHtml(opts.ctaText) : "";
  const ctaId = opts.ctaId ? ` id="${escapeHtmlAttr(opts.ctaId)}"` : "";
  const ctaAttr = opts.ctaAttr ? ` ${opts.ctaAttr}` : "";
  const ctaBtn = ctaText
    ? `<button type="button"${ctaId} class="btn btn-primary btn-sm ui-state-cta"${ctaAttr}>${ctaText}</button>`
    : "";
  return `<div class="ui-empty-state" role="status"><span class="ui-state-icon" aria-hidden="true">${icon}</span><p class="ui-state-title">${title}</p>${desc}${ctaBtn}</div>`;
}
window.renderEmptyStateHtml = renderEmptyStateHtml;

function renderErrorStateHtml(opts = {}) {
  const title = escHtml(opts.title || "โหลดข้อมูลไม่สำเร็จ");
  const desc = opts.desc ? `<p class="ui-state-desc">${escHtml(opts.desc)}</p>` : "";
  const retryText = escHtml(opts.retryText || "ลองใหม่");
  const retryId = opts.retryId ? ` id="${escapeHtmlAttr(opts.retryId)}"` : "";
  const retryAttr = opts.retryAttr ? ` ${opts.retryAttr}` : "";
  const retryBtn = opts.hideRetry
    ? ""
    : `<button type="button"${retryId} class="btn btn-secondary btn-sm ui-state-cta"${retryAttr}>${retryText}</button>`;
  return `<div class="ui-error-state" role="alert"><span class="ui-state-icon" aria-hidden="true">⚠️</span><p class="ui-state-title">${title}</p>${desc}${retryBtn}</div>`;
}
window.renderErrorStateHtml = renderErrorStateHtml;

// PWA Install App button inside #settingsPopover (Android/Desktop beforeinstallprompt + iOS Safari tip)
function initPwaInstallButton() {
  const row = document.getElementById("pwaInstallRow");
  const btn = document.getElementById("pwaInstallBtn");
  if (!row || !btn) return;
  const isStandalone = window.matchMedia?.("(display-mode: standalone)").matches || window.navigator.standalone === true;
  if (isStandalone) return;
  const isIos = /iphone|ipad|ipod/i.test(navigator.userAgent || "");
  let deferredPrompt = null;
  if (isIos) {
    row.classList.remove("hidden");
  }
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferredPrompt = e;
    row.classList.remove("hidden");
  });
  window.addEventListener("appinstalled", () => {
    deferredPrompt = null;
    row.classList.add("hidden");
  });
  btn.addEventListener("click", async () => {
    if (deferredPrompt) {
      try {
        deferredPrompt.prompt();
        const choice = await deferredPrompt.userChoice;
        if (choice?.outcome === "accepted") row.classList.add("hidden");
      } catch (_) {}
      deferredPrompt = null;
      return;
    }
    if (isIos && typeof showQuickToast === "function") {
      showQuickToast("บน iOS: กดปุ่มแชร์ (Share) แล้วเลือก 'เพิ่มไปยังหน้าจอโฮม'");
    }
  });
}

// Thai short date + time of a kickoff ("ส. 13 ธ.ค. 22:00"), local time zone
function kickoffText(iso, withDay = true) {
  if (!iso) return "";
  const d = new Date(iso);
  if (isNaN(d)) return "";
  const t = d.toLocaleTimeString("th-TH", { hour: "2-digit", minute: "2-digit", hour12: false });
  if (!withDay) return t;
  return `${d.toLocaleDateString("th-TH", { weekday: "short", day: "numeric", month: "short" })} ${t}`;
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

function exportTableToCsv(tableId, filename) {
  const table = document.getElementById(tableId);
  if (!table) return;
  const rows = Array.from(table.querySelectorAll("tr"));
  const csv = rows
    .map((tr) =>
      Array.from(tr.querySelectorAll("th,td"))
        .map((cell) => {
          const raw = (cell.dataset.csv ?? cell.innerText) || "";
          const text = (cell.tagName === "TH" ? raw.replace(/[▼▲]/g, "") : raw)
            .replace(/\s+/g, " ")
            .trim()
            .replace(/"/g, '""');
          return `"${text}"`;
        })
        .join(",")
    )
    .join("\n");
  const blob = new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8;" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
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
    showError(null); // clear any offline error toast
    showQuickToast?.("🌐 กลับมาออนไลน์แล้ว");
  });
  window.addEventListener("offline", offline);
  offline();
  bindPitchLegend();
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

// Pitch legend "(i)" button: popover on desktop, bottom sheet on mobile, explaining every pitch icon.
function bindPitchLegend() {
  const btn = document.getElementById("pitchLegendBtn");
  if (!btn) return;
  let sheet = document.getElementById("pitchLegendSheet");
  if (!sheet) {
    sheet = document.createElement("div");
    sheet.id = "pitchLegendSheet";
    sheet.className = "pitch-legend-sheet hidden";
    sheet.setAttribute("role", "dialog");
    sheet.setAttribute("aria-label", "คำอธิบายไอคอนบนสนาม");
    sheet.innerHTML = `
      <div class="plg-head"><strong>คำอธิบายไอคอนบนสนาม</strong><button type="button" class="plg-close" data-close-el="pitchLegendSheet" aria-label="ปิด">✕</button></div>
      <ul class="plg-list">
        <li><span class="plg-ic"><b>C</b>/<b>V</b></span><span>กัปตัน / รองกัปตัน</span></li>
        <li><span class="plg-ic">🎯</span><span>จุดโทษ (Penalty)</span></li>
        <li><span class="plg-ic">⚡</span><span>ฟรีคิก (Free Kick)</span></li>
        <li><span class="plg-ic">🛡️</span><span>ตัวหลัก (EO ≥ 30%)</span></li>
        <li><span class="plg-ic">⚔️</span><span>ตัวต่าง (EO &lt; 10%)</span></li>
        <li><span class="plg-ic">📈/📉</span><span>แนวโน้มราคาขึ้น / ลง</span></li>
        <li><span class="plg-ic">⚠️</span><span>เสี่ยงโรเตชั่น / ลงไม่ครบนัด</span></li>
        <li><span class="plg-ic">🔴</span><span>ไม่พร้อมลงสนาม</span></li>
        <li><span class="plg-ic">🟡</span><span>เช็กฟิต (โอกาสลงไม่เต็ม 100%)</span></li>
        <li><span class="plg-ic">🟨</span><span>เสี่ยงแบนใบเหลือง (4 / 9 ใบ)</span></li>
        <li><span class="plg-ic">🚫</span><span>ติดโทษแบน</span></li>
        <li><span class="plg-ic plg-fdr"><i class="plg-dot fdr-1"></i><i class="plg-dot fdr-2"></i><i class="plg-dot fdr-3"></i><i class="plg-dot fdr-4"></i><i class="plg-dot fdr-5"></i></span><span>ความยากคู่แข่ง FDR 1 (ง่าย) → 5 (ยาก)</span></li>
      </ul>`;
    document.body.appendChild(sheet);
  }
  const open = () => {
    sheet.classList.remove("hidden");
    btn.setAttribute("aria-expanded", "true");
  };
  const close = () => {
    sheet.classList.add("hidden");
    btn.setAttribute("aria-expanded", "false");
  };
  sheet.querySelector(".plg-close")?.addEventListener("click", close);
  btn.addEventListener("click", (e) => {
    e.stopPropagation();
    if (sheet.classList.contains("hidden")) open();
    else close();
  });
  document.addEventListener("click", (e) => {
    if (sheet.classList.contains("hidden")) return;
    if (!sheet.contains(e.target) && !btn.contains(e.target)) close();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !sheet.classList.contains("hidden")) close();
  });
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
function escapeHtmlAttr(v) {
  return String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

// Shared HTML escaper alias (use escHtml / escapeHtmlAttr in templates)
function escHtml(v) {
  return escapeHtmlAttr(v);
}

// Delegated handlers for declarative close/switch/toast actions (replaces inline click attributes)
document.addEventListener("click", (e) => {
  const closeEl = e.target.closest?.("[data-close-el]");
  if (closeEl) {
    document.getElementById(closeEl.dataset.closeEl)?.classList.add("hidden");
    return;
  }
  const switchEl = e.target.closest?.("[data-switch-tab]");
  if (switchEl && typeof switchToTab === "function") {
    switchToTab(switchEl.dataset.switchTab);
    return;
  }
  const toastEl = e.target.closest?.("[data-toast-msg]");
  if (toastEl && typeof window.showFplToast === "function") {
    window.showFplToast(toastEl.dataset.toastMsg);
  }
});

// Team ID from a plain number or any FPL link containing /entry/<id>/
function parseTeamIdInput(raw) {
  const txt = String(raw || "").trim();
  const m = txt.match(/\/entry\/(\d+)/i) || txt.match(/^\s*(\d{1,10})\s*$/);
  return m ? Number(m[1]) : null;
}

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

