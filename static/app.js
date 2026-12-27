/* FPL NBA — App Coordinator & Event Wiring (static/app.js) */
/* Core modules loaded before this script: core/ui-helpers.js, core/api-swr.js, core/auth-sync.js, core/modals.js, tabs/pitch.js */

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
      initDevMode();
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

/* ==================== TAB LIVE (lazy-loaded in /tabs/live.js) ==================== */
function loadGwReview(tid, gw) {
  if (!tid) return Promise.resolve();
  return loadTabModule("live").then((m) => m.loadGwReview(tid, gw)).catch(() => {});
}
function loadPostGwReview(tid, gw) {
  return loadTabModule("live").then((m) => m.loadPostGwReview(tid, gw)).catch(() => {});
}
function loadLivePoints(tid, opts) {
  return loadTabModule("live").then((m) => m.loadLivePoints(tid, opts)).catch((err) => showError(err.message));
}

/* ==================== TAB 2: TRANSFERS / WC / FH (code in /tabs/transfers.js) ==================== */

/* ==================== PRICE CHANGE PREDICTOR (code in /tabs/price.js) ==================== */
function loadPriceWatch(force = false) {
  return loadTabModule("price").then((m) => m.load(force)).catch((err) => showError(err.message));
}
function renderPriceWatch() {
  window.FPLTabs?.price?.render?.();
}

/* ==================== SHARE IMAGE: DELIVERY ==================== */
// Share Card & GW Summary Canvas exporter (lazy-loaded from static/tabs/sharecard.js)
function shareGwSummaryCard() {
  return loadTabModule("sharecard").then((m) => m.shareGwSummaryCard()).catch((err) => showError("โหลดเครื่องมือแชร์รูปไม่สำเร็จ: " + err.message));
}
function deliverShareImage(blob, filename) {
  return loadTabModule("sharecard").then((m) => m.deliverShareImage(blob, filename));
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
/* ==================== SCOUT TABLE (code in /tabs/scout.js) ==================== */

function getWatchlistSet() {
  return state.watchlist;
}

// Thin wrapper: loads /tabs/scout.js on first use, then delegates
function loadScoutTable(options) {
  return loadTabModule("scout").then((m) => m.load(options)).catch((err) => showError(err.message));
}

// Re-render only when the scout module already holds data (availability-badge refresh)
function renderScoutRowsIfLoaded() {
  if (window.FPLTabs?.scout?.hasCache?.()) window.FPLTabs.scout.renderRows();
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

let creatorLoadedOnce = false;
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


/* ==================== BIAS MODE (lazy-loaded) ==================== */
function renderBiasGrid() {
  if (!$("#biasGrid")) return;
  loadTabModule("biasmode").then((m) => m.renderBiasGrid()).catch(() => {});
}
function refreshTeamWithBias() {
  return loadTabModule("biasmode").then((m) => m.refreshTeamWithBias()).catch(() => {});
}
function scheduleBiasRecalc() {
  loadTabModule("biasmode").then((m) => m.scheduleBiasRecalc()).catch(() => {});
}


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


$("#injMyTeamOnly")?.addEventListener("change", renderInjuriesRows);
$("#exportStandingsCsvBtn")?.addEventListener("click", () => exportTableToCsv("standingsTable", "fpl-standings.csv"));
$(".brand")?.addEventListener("click", () => switchToTab("pitch"));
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

function renderTeamStrength() {
  return loadTabModule("fixtures").then((m) => m.renderTeamStrength()).catch(() => {});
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


// Model Backtest / Goal Source / GW Scorecard live in static/tabs/model.js (lazy-loaded on first use)
function loadModelBacktest() {
  return loadTabModule("model").then((m) => m.load()).catch((err) => showError(err.message));
}

// Mobile bottom nav (CSS shows it under 760px). The "ทั้งหมด" sheet lists every tab by category,
// built from the top dropdown nav so the two can never drift apart.
/* ---- Phase 3 polish: haptics, swipe-to-close sheets, density, offline bar, change flash ---- */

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
  $$("[data-sc-sub]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const sub = btn.dataset.scSub;
      activateSubTab("data-sc-sub", sub, "sc-sub-", false);
      if (sub === "price") { loadPriceWatch(); ensureAvailabilityIndex(); }
      if (sub === "form") { syncOverviewWeights(); renderFormFixtureMatrix(); ensureFixturesLoaded(); }
    });
  });
  $$("[data-inj-sub]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const sub = btn.dataset.injSub;
      activateSubTab("data-inj-sub", sub, "inj-sub-", false);
      if (sub === "setpieces") loadSetPieceMatrix();
    });
  });

  // #tab or #tab/sub (e.g. #transfers/plan): the phone back button walks through tabs
  window.addEventListener("hashchange", () => {
    const { tab: hashTab } = parseHashRoute();
    if (VALID_TABS.has(hashTab)) switchToTab(hashTab, false);
  });

  const { tab: initialHash } = parseHashRoute();
  const initialParam = urlTabParam();
  const initialTab = VALID_TABS.has(initialHash)
    ? initialHash
    : (VALID_TABS.has(initialParam) ? initialParam : "");
  if (initialTab) {
    switchToTab(initialTab, false);
  } else {
    switchToTab("pitch", false);
  }
  stripUtmParams(initialTab);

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
  $("#priceSquadOnlyBtn")?.addEventListener("click", () => {
    priceSquadOnly = !priceSquadOnly;
    renderPriceWatch();
  });
  $$(".standings-mode-btn").forEach((btn) => {
    btn.addEventListener("click", () => renderStandingsTable(btn.dataset.mode));
  });
  const exportNodeAsPng = (selector, filename, isLive = false, triggerBtn = null) =>
    loadTabModule("sharecard").then((m) => m.exportNodeAsPng(selector, filename, isLive, triggerBtn)).catch((err) => showError("โหลดเครื่องมือแชร์รูปไม่สำเร็จ: " + err.message));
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
  document.addEventListener("click", (e) => {
    const resetBtn = e.target.closest("[data-reset-filters]");
    if (resetBtn) {
      const scope = resetBtn.dataset.resetFilters;
      if (scope === "scout") window.FPLTabs?.scout?.resetFilters?.();
      else if (scope === "price") resetPriceFilters();
      else if (scope === "injuries") resetInjuryFilters();
      return;
    }
  });

  document.addEventListener("click", async (e) => {
    const node = e.target.closest(".player-node[data-pid], .scout-player-name[data-pid]");
    if (!node || devModeActive) return;
    if (node.classList.contains("fplr-node")) {
      $$(".player-node.fplr-node.is-selected").forEach((n) => n.classList.remove("is-selected"));
      node.classList.add("is-selected");
    }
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
      const sr = window.FPLTabs?.scout?.cachedPlayers?.().find((x) => Number(x.id) === pid);
      if (sr) p = { ...sr, xpts: Number(sr.next_gw_xpts ?? 0) };
    }
    if (!p) {
      // Any other player (Best XI, transfer cards, ...): scout cache first, then the full /api/players list
      const sr = window.FPLTabs?.scout?.cachedPlayers?.().find((x) => Number(x.id) === pid) || (await ensurePlayerListCache()).get(pid);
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
        <button type="button" class="btn btn-secondary btn-sm" data-close-el="playerDetailModal">✕ ปิด</button>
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
  bindModalEvents();


  $("#liveLeagueBtn")?.addEventListener("click", () => loadTabModule("league").then((m) => m.runLiveLeague()).catch((err) => showError(err.message)));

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
  $("#leagueIntelBtn")?.addEventListener("click", () => {
    const lid = Number($("#leagueIdInput")?.value);
    if (!lid) return showError("กรุณากรอกเลข Classic League ID ก่อนครับ");
    const box = $("#leagueIntelBox");
    if (!box) return;
    box.classList.remove("hidden");
    loadTabModule("nbcc")
      .then((m) => m.loadIntelForLeague(lid, box))
      .catch((err) => showError(err.message));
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

  $("#loadLeagueBtn")?.addEventListener("click", () => loadTabModule("league").then((m) => m.loadLeague()).catch((err) => showError(err.message)));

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


document.addEventListener("DOMContentLoaded", initApp);

/* ==================== WEEK SUMMARY (lazy-loaded) ==================== */
$("#weekSummaryBtn")?.addEventListener("click", () => {
  loadTabModule("weeksummary").then((m) => m.open()).catch((err) => showError("โหลดเช็กลิสต์ไม่สำเร็จ: " + err.message));
});

/* ==================== QUICK SEARCH / COMMAND PALETTE (lazy-loaded) ==================== */
(function initCommandPaletteLazy() {
  const triggerBtn = document.getElementById("cmdPaletteBtn");
  const openLazy = () => loadTabModule("cmdpalette").then((m) => m.open()).catch(() => {});
  const toggleLazy = () => loadTabModule("cmdpalette").then((m) => m.toggle()).catch(() => {});
  triggerBtn?.addEventListener("click", openLazy);
  document.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
      e.preventDefault();
      toggleLazy();
    }
  });
})();

