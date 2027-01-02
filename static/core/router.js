/* FPL NBA — Core tab routing, sub-tabs, nav groups & bottom navigation (static/core/router.js) */

const VALID_TABS = new Set(["pitch", "live", "transfers", "postreview", "scout", "compare", "price", "form", "fixtures", "standings", "setpieces", "league", "nbcc", "injuries", "creators", "model"]);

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
// Keep deep links, buttons, keyboard shortcuts and the visible panel in sync.
const SUB_PAGES = {
  transfers: { attr: "data-tr-sub", prefix: "tr-sub-", values: ["rec", "chips", "plan", "mgw", "sandbox"] },
  scout: { attr: "data-sc-sub", prefix: "sc-sub-", values: ["scout", "xi", "price", "form", "watchlist"] },
  injuries: { attr: "data-inj-sub", prefix: "inj-sub-", values: ["injuries", "setpieces"] },
  fixtures: { attr: "data-fx-sub", prefix: "fx-sub-", values: ["fdr", "swing", "rotation", "captain"] },
};

function resolvePage(tab, sub = "") {
  if (tab === "price" || tab === "form") return { tab: "scout", sub: tab };
  if (tab === "setpieces") return { tab: "injuries", sub: tab };
  if (tab === "scout" && sub === "compare") return { tab: "compare", sub: "" };
  if (!VALID_TABS.has(tab)) return { tab: "pitch", sub: "" };
  const pages = SUB_PAGES[tab]?.values;
  return { tab, sub: pages ? (pages.includes(sub) ? sub : pages[0]) : "" };
}

function pageHash(tab, sub) {
  return `#${tab}${sub && sub !== SUB_PAGES[tab]?.values[0] ? `/${sub}` : ""}`;
}

function activateSubTab(attrName, targetVal, panelPrefix, updateUrl = true) {
  const tab = Object.keys(SUB_PAGES).find((key) => SUB_PAGES[key].attr === attrName);
  if (!tab || !SUB_PAGES[tab].values.includes(targetVal)) return;
  if (tab === "transfers") {
    try {
      const all = JSON.parse(sessionStorage.getItem("fpl_nav_sub") || "{}");
      all.transfers = targetVal;
      sessionStorage.setItem("fpl_nav_sub", JSON.stringify(all));
    } catch (_) {}
  }
  if (updateUrl) history.replaceState(null, "", pageHash(tab, targetVal));
  $$(`[${attrName}]`).forEach((b) => {
    const val = b.getAttribute(attrName);
    const selected = val === targetVal;
    b.classList.toggle("active", selected);
    b.setAttribute("aria-pressed", String(selected));
    b.setAttribute("aria-controls", panelPrefix + val);
    const panel = document.getElementById(panelPrefix + val);
    if (panel) {
      panel.classList.toggle("hidden", !selected);
      panel.classList.toggle("active", selected);
    }
  });
  if (tab === "transfers" && state.teamId) {
    ensureTransferPanel();
    if (targetVal === "chips") renderChipPlannerLazy();
    if (targetVal === "plan") window.FPLTabs?.transfers?.openPlan?.();
  }
  if (targetVal === "scout" && !window.FPLTabs?.scout?.hasCache?.()) loadScoutTable();
  if (targetVal === "price") loadPriceWatch();
  if (targetVal === "form") { syncOverviewWeights(); renderFormFixtureMatrix(); ensureFixturesLoaded(); }
  if (targetVal === "setpieces") loadSetPieceMatrix();
  if (targetVal === "xi") renderBest11FormCard();
  if (targetVal === "watchlist") window.FPLTabs?.scout?.renderWatchlistHub?.().catch(() => {});
}

const NAV_GROUPS = [
  { key: "live", label: "สด", tabs: ["live", "postreview"] },
  { key: "team", label: "ทีม", tabs: ["pitch"] },
  { key: "transfers", label: "ย้ายตัว", tabs: ["transfers"] },
  { key: "explore", label: "สำรวจ", tabs: ["scout", "compare", "fixtures", "injuries", "standings", "model"] },
  { key: "league", label: "ลีก", tabs: ["league", "nbcc", "creators"] },
];

// One set of line icons across the sidebar, page title and mobile navigation.
const NAV_ICONS = {
  pitch: "M3 4h18v16H3zM12 4v16M3 9h3v6H3m18-6h-3v6h3M15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0",
  live: "M2 12h5l3-8 4 16 3-8h5",
  transfers: "M3 7h17l-4-4m5 14H4l4 4",
  postreview: "M3 11a9 9 0 1 1 2 7M3 5v6h6m3-4v5l3 2",
  compare: "M12 3v17M8 21h8M3 6h18M6 6l-4 9h8L6 6m12 0-4 9h8l-4-9",
  scout: "M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0m-2 5 6 6",
  fixtures: "M3 5h18v16H3zM3 10h18M8 3v4m8-4v4M8 14h1m5 0h1m-7 3h1",
  injuries: "M9 3h6v6h6v6h-6v6H9v-6H3V9h6z",
  standings: "M6 3h12v5a6 6 0 0 1-12 0zM6 5H2q0 7 6 7m10-7h4q0 7-6 7m-4 2v6m-5 1h10",
  model: "M3 3v18h18M7 16v-4m5 4V8m5 8V5",
  league: "M13 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0M2 21v-2a7 5 0 0 1 14 0v2m0-18a4 4 0 0 1 0 8m2 3q4 1 4 7",
  nbcc: "M18 9a6 6 0 1 1-12 0 6 6 0 1 1 12 0M8 14 6 22l6-3 6 3-2-8",
  creators: "M12 2l3 7 7 .5-5 5 1 7-6-3.5-6 3.5 1-7-5-5L9 9z",
  settings: "M3 6h3m4 0h11M3 12h11m4 0h3M3 18h3m4 0h11M6 4h4v4H6zm8 6h4v4h-4zm-8 6h4v4H6z",
  collapse: "M3 4h18v16H3zM9 4v16m7-11-3 3 3 3",
};
function navIcon(key) {
  return `<svg class="nav-icon" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${NAV_ICONS[key]}"/></svg>`;
}
function navGroupOf(tab) {
  return NAV_GROUPS.find((g) => g.tabs.includes(tab)) || NAV_GROUPS[0];
}
function tabLabel(tab) {
  const item = document.querySelector(`.sidebar-item[data-tab="${tab}"]`);
  const full = item?.querySelector(".sb-lbl")?.textContent.trim() || tab;
  if (window.matchMedia("(max-width: 430px)").matches && item?.dataset.short) return item.dataset.short;
  return full;
}
function updateTopbarPageMeta(tab) {
  const label = tabLabel(tab);
  const icon = $("#topbarPageIcon");
  const title = $("#topbarPageTitle");
  if (icon) {
    icon.innerHTML = navIcon(tab);
  }
  if (title) title.textContent = label;
  document.title = `${label} · FPL NBA ไร้อคติ`;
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
  const tabs = isPhone ? navGroupOf(target).tabs : [];
  if (tabs.length < 2) {
    bar.classList.add("hidden");
    bar.innerHTML = "";
    return;
  }
  bar.innerHTML = tabs
    .map((t) => `<button type="button" class="gc-chip${t === target ? " active" : ""}" data-tab="${t}" aria-current="${t === target ? "page" : "false"}">${escHtml(tabLabel(t))}</button>`)
    .join("");
  bar.classList.remove("hidden");
  const selected = bar.querySelector(".gc-chip.active");
  if (selected) bar.scrollLeft = selected.offsetLeft - (bar.clientWidth - selected.offsetWidth) / 2;
}

function bindBottomNav() {
  const nav = $("#bottomNav");
  const sheet = $("#bnSheet");
  if (!nav || !sheet) return;
  $$(".sidebar-item").forEach((b) => {
    const tab = b.dataset.tab;
    b.title = tabLabel(tab);
    b.setAttribute("aria-label", b.title);
    b.querySelector(".sb-ic").innerHTML = navIcon(tab);
  });
  $$(".bn-btn").forEach((b) => {
    b.querySelector("span").innerHTML = navIcon(b.dataset.tab || (b.dataset.group === "explore" ? "scout" : "league"));
  });
  for (const [id, key] of [["cmdPaletteBtn", "scout"], ["settingsToggleBtn", "settings"], ["sidebarCollapseBtn", "collapse"]]) {
    const el = document.getElementById(id);
    if (el) el.innerHTML = navIcon(key);
  }
  const go = (tab) => {
    switchToTab(tab);
    window.scrollTo(0, 0);
  };
  $$(".bn-btn[data-tab]").forEach((b) => b.addEventListener("click", () => go(b.dataset.tab)));
  // Group button: first tap opens the group's last page; tapping it while inside the group lists its pages
  $$(".bn-btn[data-group]").forEach((b) =>
    b.addEventListener("click", () => {
      const group = NAV_GROUPS.find((g) => g.key === b.dataset.group);
      if (!group) return;
      const route = parseHashRoute();
      const { tab: current } = resolvePage(route.tab, route.sub);
      if (!group.tabs.includes(current)) return go(lastTabOf(group));
      $("#bnSheetBody").innerHTML = `<div class="bn-group"><div class="bn-group-title">${group.label}</div><div class="bn-items">${group.tabs
        .map((t) => `<button type="button" class="bn-item${t === current ? " active" : ""}" data-tab="${t}">${escHtml(tabLabel(t))}</button>`)
        .join("")}</div></div>`;
      sheet.classList.remove("hidden");
    })
  );
  $("#groupChips")?.addEventListener("click", (e) => {
    const chip = e.target.closest(".gc-chip");
    if (chip) switchToTab(chip.dataset.tab);
  });
  window.matchMedia("(max-width: 760px)").addEventListener?.("change", () => {
    const route = parseHashRoute();
    renderGroupChips(resolvePage(route.tab, route.sub).tab);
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


function runPendingLeagueLoad() {
  if (!pendingLeagueLoad) return;
  pendingLeagueLoad = false;
  $("#loadLeagueBtn")?.click();
}

const tabScrollPos = new Map();

function switchToTab(tabName, updateUrl = true, requestedSub = "") {
  const hash = parseHashRoute();
  // A sub-page belongs only to its own parent. Explicit links override saved preferences.
  const sub = requestedSub || (hash.tab === tabName ? hash.sub :
    (updateUrl && tabName === "transfers" ? savedSubTab("transfers") : ""));
  const { tab: target, sub: activeSub } = resolvePage(tabName, sub);
  const previous = document.querySelector(".tab-panel.active");
  const prevTab = previous?.id?.startsWith("tab-") ? previous.id.slice(4) : "";
  if (prevTab && prevTab !== target) {
    tabScrollPos.set(prevTab, window.scrollY || 0);
  }
  if (previous && previous.id !== `tab-${target}`) showError("");
  if (target === "league") setTimeout(runPendingLeagueLoad, 0);
  $$(".tab-panel").forEach((p) => {
    p.classList.toggle("active", p.id === `tab-${target}`);
  });
  $$(".sidebar-item, .bn-btn").forEach((b) => {
    const active = b.dataset.group ? navGroupOf(target).key === b.dataset.group :
      b.dataset.tab === target || (target === "postreview" && b.matches(".bn-btn[data-tab=live]"));
    b.classList.toggle("active", active);
    b.setAttribute("aria-current", active ? "page" : "false");
  });
  $("#bnSheet")?.classList.add("hidden");
  renderGroupChips(target);
  rememberTab(target);
  updateTopbarPageMeta(target);

  const nextHash = pageHash(target, activeSub);
  if (updateUrl && window.location.hash !== nextHash) {
    history.pushState(null, "", nextHash);
  }
  if (updateUrl && previous && previous.id !== `tab-${target}`) {
    const restoreY = tabScrollPos.get(target) || 0;
    requestAnimationFrame(() => window.scrollTo(0, restoreY));
  }
  const group = SUB_PAGES[target];
  if (group) activateSubTab(group.attr, activeSub, group.prefix, false);
  if (target === "fixtures") {
    ensureFixturesLoaded(activeSub);
    renderClubXgCard();
    window.FPLTabs?.fixtures?.activateFxSub?.(activeSub);
  }
  if (target === "compare" && !window.FPLTabs?.fixtures) {
    loadTabModule("fixtures").catch(() => {});
  }
  if (target === "transfers") {
    loadTabModule("transfers").catch((err) => showError(err.message));
  }
  if (target === "live") {
    const tid = state.teamId || parseTeamIdInput($("#teamIdInput")?.value);
    if (tid) {
      loadLivePoints(tid);
      loadGwReview(tid);
    }
  }
  if (target === "postreview") {
    const tid = state.teamId || parseTeamIdInput($("#teamIdInput")?.value);
    loadPostGwReview(tid);
    // Season Wrapped sub-tab module (lazy; data is fetched when the user opens the sub-tab)
    loadTabModule("seasonwrapped").catch(() => {});
  }
  if (target === "scout") ensureAvailabilityIndex();
  if (target === "standings" && !standingsLoadedOnce) {
    loadStandings();
  }
  if (target === "model") {
    loadModelBacktest();
  }
  if (target === "nbcc" && !nbccLoadedOnce) {
    loadNbccLeague();
  }
  if (target === "creators") {
    if (!creatorLoadedOnce) loadCreatorTeam(41);
  }
  if (target === "injuries" && !injuriesLoadedOnce) {
    loadInjuriesReport();
  }
}

// ==================== LEFT SIDEBAR COLLAPSE (persisted) ====================
(function initSidebarShell() {
  const shell = document.querySelector(".app-shell");
  if (!shell) return;
  let saved = false;
  try {
    saved = localStorage.getItem("fpl_sidebar_collapsed") === "1";
  } catch (_) {}
  shell.classList.toggle("sidebar-collapsed", saved);
  const btn = $("#sidebarCollapseBtn");
  if (!btn) return;
  btn.setAttribute("aria-expanded", saved ? "false" : "true");
  btn.addEventListener("click", () => {
    const collapsed = shell.classList.toggle("sidebar-collapsed");
    btn.setAttribute("aria-expanded", collapsed ? "false" : "true");
    try {
      localStorage.setItem("fpl_sidebar_collapsed", collapsed ? "1" : "0");
    } catch (_) {}
  });
})();

// ==================== MIDDLE-CLICK (SCROLL WHEEL) OPEN MENU IN NEW TAB ====================
(function initMiddleClickNewTab() {
  const SELECTOR = "[data-tab], .sub-tab-btn";
  function buildMenuUrl(el) {
    const base = `${window.location.origin}${window.location.pathname}`;
    if (el.dataset.tab) return `${base}#${el.dataset.tab}`;
    for (const [tab, group] of Object.entries(SUB_PAGES)) {
      const sub = el.getAttribute(group.attr);
      if (sub) return base + pageHash(tab, sub);
    }
    return null;
  }
  document.addEventListener("mousedown", (e) => {
    if (e.button !== 1) return;
    const el = e.target.closest?.(SELECTOR);
    if (el) e.preventDefault(); // prevent browser auto-scroll icon
  });
  document.addEventListener("auxclick", (e) => {
    if (e.button !== 1) return;
    const el = e.target.closest?.(SELECTOR);
    if (!el) return;
    const url = buildMenuUrl(el);
    if (!url) return;
    e.preventDefault();
    window.open(url, "_blank", "noopener");
  });
})();

// Arrow Left/Right keyboard navigation across segmented sub-tab bars and side tab lists
(function initTablistArrowNav() {
  document.addEventListener("keydown", (e) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    const bar = e.target.closest?.(".sub-tabs-bar, .fplr-side-tabs");
    if (!bar) return;
    const tabs = [...bar.querySelectorAll("button:not([disabled])")].filter((el) => el.offsetParent !== null);
    const idx = tabs.indexOf(e.target);
    if (idx === -1 || tabs.length < 2) return;
    e.preventDefault();
    const next = tabs[(idx + (e.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length];
    next.focus();
    next.click();
  });
})();
