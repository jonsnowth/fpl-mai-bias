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


// Menu groups by weekly job. The bottom bar shows one button per group; the top nav and the chip row
// below it use the same groups. Order inside a group = order of its chips.
const NAV_GROUPS = [
  { key: "live", icon: "🔴", label: "สด", tabs: ["live", "postreview"] },
  { key: "team", icon: "⚽", label: "ทีม", tabs: ["pitch"] },
  { key: "transfers", icon: "🔄", label: "ย้ายตัว", tabs: ["transfers"] },
  { key: "explore", icon: "🔍", label: "สำรวจ", tabs: ["scout", "compare", "fixtures", "injuries", "standings", "model"] },
  { key: "league", icon: "🏅", label: "ลีก", tabs: ["league", "nbcc", "creators"] },
];
// The desktop top nav keeps "my team" as one dropdown, so its chip row lists live/pitch/transfers together
const CHIP_GROUPS = [["live", "pitch", "transfers", "postreview"], ["scout", "fixtures", "injuries", "standings", "model"], NAV_GROUPS[4].tabs];
function navGroupOf(tab) {
  return NAV_GROUPS.find((g) => g.tabs.includes(tab)) || NAV_GROUPS[0];
}
function tabLabel(tab) {
  return document.querySelector(`.tab-nav .tab-btn[data-tab="${tab}"]`)?.textContent.trim() || tab;
}
function updateTopbarPageMeta(tab) {
  const iconEl = $("#topbarPageIcon");
  const titleEl = $("#topbarPageTitle");
  if (!iconEl && !titleEl) return;
  const item = document.querySelector(`.app-sidebar .sidebar-item[data-tab="${tab}"]`);
  let icon = item?.querySelector(".sb-ic")?.textContent.trim() || "";
  let label = item?.querySelector(".sb-lbl")?.textContent.trim() || "";
  if (!icon || !label) {
    const raw = tabLabel(tab);
    const match = raw.match(/^(\S+)\s+(.*)$/);
    if (!icon) icon = match ? match[1] : "📄";
    if (!label) label = match ? match[2] : raw;
  }
  if (iconEl) iconEl.textContent = icon;
  if (titleEl) titleEl.textContent = label;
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
      const { tab: current } = parseHashRoute();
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
    renderGroupChips(parseHashRoute(window.location.hash || "#pitch").tab || "pitch");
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

function switchToTab(tabName, updateUrl = true) {
  if (tabName === "price") {
    switchToTab("scout", updateUrl);
    activateSubTab("data-sc-sub", "price", "sc-sub-", false);
    loadPriceWatch();
    ensureAvailabilityIndex();
    return;
  }
  if (tabName === "form") {
    switchToTab("scout", updateUrl);
    activateSubTab("data-sc-sub", "form", "sc-sub-", false);
    syncOverviewWeights();
    renderFormFixtureMatrix();
    ensureFixturesLoaded();
    return;
  }
  if (tabName === "setpieces") {
    switchToTab("injuries", updateUrl);
    activateSubTab("data-inj-sub", "setpieces", "inj-sub-", false);
    loadSetPieceMatrix();
    return;
  }
  const target = VALID_TABS.has(tabName) ? tabName : "pitch";
  if (target === "scout") {
    const { sub: hashSub } = parseHashRoute();
    if (hashSub === "compare") {
      switchToTab("compare", updateUrl);
      return;
    }
  }
  if (target === "league") setTimeout(runPendingLeagueLoad, 0);
  $$(".tab-btn").forEach((b) => b.classList.toggle("active", b.dataset.tab === target));
  $$(".tab-cat-btn:not(.tab-btn)").forEach((c) => c.classList.remove("active"));
  const activeBtn = document.querySelector(`.tab-btn[data-tab="${target}"]`);
  activeBtn?.closest(".tab-group")?.querySelector(".tab-cat-btn")?.classList.add("active");
  $$(".tab-dropdown").forEach((d) => d.classList.add("hidden"));
  $$(".tab-panel").forEach((p) => p.classList.toggle("active", p.id === `tab-${target}`));
  $$(".bn-btn[data-tab]").forEach((b) =>
    b.classList.toggle("active", b.dataset.tab === target || (target === "postreview" && b.dataset.tab === "live"))
  );
  $$(".bn-btn[data-group]").forEach((b) => b.classList.toggle("active", navGroupOf(target).key === b.dataset.group));
  $("#bnSheet")?.classList.add("hidden");
  renderGroupChips(target);
  rememberTab(target);
  updateTopbarPageMeta(target);

  const { tab: hashTab, sub: hashSub } = parseHashRoute();
  if (updateUrl && hashTab !== target) {
    // sub-page of this tab (e.g. #transfers/plan) comes back with it
    const sub = target === "transfers" ? savedSubTab("transfers") : "";
    history.pushState(null, "", `#${target}${sub ? `/${sub}` : ""}`);
  }
  if (target === "transfers") {
    const sub = hashSub || savedSubTab("transfers");
    if (sub && document.querySelector(`[data-tr-sub="${sub}"]`)) activateSubTab("data-tr-sub", sub, "tr-sub-", false);
  }
  if (target === "fixtures") {
    ensureFixturesLoaded();
    renderClubXgCard();
  }
  if (target === "compare" && !window.FPLTabs?.fixtures) {
    loadTabModule("fixtures").catch(() => {});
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
    if (["scout", "price", "form"].includes(hashSub) && document.querySelector(`[data-sc-sub="${hashSub}"]`)) {
      activateSubTab("data-sc-sub", hashSub, "sc-sub-", false);
      if (hashSub === "price") { loadPriceWatch(); ensureAvailabilityIndex(); }
      if (hashSub === "form") { syncOverviewWeights(); renderFormFixtureMatrix(); ensureFixturesLoaded(); }
    }
  }
  if (target === "scout" && !window.FPLTabs?.scout?.hasCache?.()) loadScoutTable();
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
    loadAllCreatorsForConsensus(); // auto-compute consensus across all visible creators
  }
  if (target === "creators" && !creatorLoadedOnce) {
    loadCreatorTeam(41);
  }
  if (target === "injuries" && !injuriesLoadedOnce) {
    loadInjuriesReport();
  }
  if (target === "injuries" && ["injuries", "setpieces"].includes(hashSub) && document.querySelector(`[data-inj-sub="${hashSub}"]`)) {
    activateSubTab("data-inj-sub", hashSub, "inj-sub-", false);
    if (hashSub === "setpieces") loadSetPieceMatrix();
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
  const SELECTOR = "[data-tab], .sub-tab-btn[data-sc-sub], .sub-tab-btn[data-tr-sub], .sub-tab-btn[data-lv-sub], .sub-tab-btn[data-fx-sub], .sub-tab-btn[data-inj-sub]";
  function buildMenuUrl(el) {
    const base = `${window.location.origin}${window.location.pathname}`;
    if (el.dataset.tab) return `${base}#${el.dataset.tab}`;
    if (el.dataset.scSub) return `${base}#scout/${el.dataset.scSub}`;
    if (el.dataset.trSub) return `${base}#transfers/${el.dataset.trSub}`;
    if (el.dataset.lvSub) return `${base}#live/${el.dataset.lvSub}`;
    if (el.dataset.fxSub) return `${base}#fixtures/${el.dataset.fxSub}`;
    if (el.dataset.injSub) return `${base}#injuries/${el.dataset.injSub}`;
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
