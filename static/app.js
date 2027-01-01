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
    renderHeaderContext(knownRound());
    refreshAgeNotice();
    if (state.lastLiveData && +state.lastLiveData.gw !== +knownRound()?.current_gw) {
      window.FPLTabs?.live?.resetLive?.();
      if ($("#tab-live.active") && state.teamId) loadLivePoints(state.teamId, { force: true });
    }
    renderSpotlight(overview.top_spotlight || []);
    populateDatalist(state.playersIndex);
    if (state.teamData?.lineup && $("#captainMatrixBox")) {
      renderPitchTab(state.teamData);
    }
    // Index-driven cards must redraw when the index is refetched with the user's model weights
    if ($("#tab-scout.active #sc-sub-form.active")) renderFormFixtureMatrix();
    if ($("#tab-scout.active #sc-sub-xi.active")) renderBest11FormCard();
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
    if (urlTeamEarly) loadTeam(urlTeamEarly);
    else if (lastTeam && !state.teamId) loadTeam(lastTeam, false, false);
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
      if (first.src === "cdn") tagResponse(first.d, first.at, true);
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
  } catch (err) {
    showError(err.message);
  } finally {
    hideLoading();
  }
}

// Only refresh the currently displayed resources. An edited squad is never replaced.
window.addEventListener("online", () => {
  const mw = getModelWeightsParam();
  const url = `/api/overview?mw=${encodeURIComponent(mw)}`;
  apiGet(url, { quiet: true }).then(ov => {
    if (mw !== getModelWeightsParam() || responseInfo.get(ov)?.saved) return;
    writeSnap(url, ov);
    overviewApplier?.(ov);
  }).catch(() => {});
  if (!state.teamId || state.pendingTeamId) return;
  if (responseInfo.get(state.teamData)?.saved && !teamPlanEdited()) loadTeam(state.teamId, false, false);
  else if ($("#tab-live.active")) loadLivePoints(state.teamId, { force: true });
});

// Thai explanation of the timing advice (same thresholds as fpl_engine/client.py: 0 / 6 / 24 hours)
function deadlineAdviceTooltip(gwCtx) {
  const hours = gwCtx.hours_until_deadline;
  const lines = [`Deadline ของ GW${gwCtx.next_gw}`];
  if (typeof hours === "number") lines.push(`เวลาที่เหลือ: ${hours.toFixed(1)} ชม.`);
  return lines.join("\n");
}

/* ==================== P1.5 DEADLINE ASSISTANT ==================== */
const DEADLINE_PREFS_KEY = "fpl_dl_prefs";
const DEADLINE_FIRED_KEY = "fpl_dl_fired";
const DEADLINE_DEFAULT_PREFS = { enabled: false, h24: true, h3: true, h1: true, injury: true, captain: true, ftCap: true, price: true };
let deadlineReminderCtx = null;
let deadlineReminderTimer = null;

function getDeadlinePrefs() {
  try {
    const raw = localStorage.getItem(DEADLINE_PREFS_KEY);
    if (raw) return { ...DEADLINE_DEFAULT_PREFS, ...JSON.parse(raw) };
  } catch (_) {}
  return { ...DEADLINE_DEFAULT_PREFS };
}

function saveDeadlinePrefs(p) {
  const prefs = { ...DEADLINE_DEFAULT_PREFS, ...(p || {}) };
  try { localStorage.setItem(DEADLINE_PREFS_KEY, JSON.stringify(prefs)); } catch (_) {}
  return prefs;
}

function formatThaiCountdown(deadlineIso) {
  if (!deadlineIso) return "ปิดตลาดแล้ว";
  const d = new Date(deadlineIso);
  if (isNaN(d.getTime())) return "ปิดตลาดแล้ว";
  const ms = d.getTime() - Date.now();
  if (ms <= 0) return "ปิดตลาดแล้ว";
  const mins = Math.ceil(ms / 60000);
  const hours = Math.floor(mins / 60);
  const days = Math.floor(hours / 24);
  if (days >= 1) return `เหลือ ${days} วัน ${hours % 24} ชม.`;
  if (hours >= 1) return `เหลือ ${hours} ชม. ${mins % 60} นาที`;
  return `เหลือ ${mins} นาที`;
}

function deadlineCountdownText(gwCtx) {
  const iso = gwCtx.deadline_time || gwCtx.deadline_utc;
  if (iso) return formatThaiCountdown(iso);
  const hrs = Number(gwCtx.hours_until_deadline);
  if (Number.isFinite(hrs) && hrs > 0) return formatThaiCountdown(new Date(Date.now() + hrs * 3600000).toISOString());
  return "ปิดตลาดแล้ว";
}

function deadlineHoursLeft(gwCtx) {
  const iso = gwCtx?.deadline_time || gwCtx?.deadline_utc;
  if (iso) {
    const ms = new Date(iso).getTime() - Date.now();
    if (Number.isFinite(ms)) return ms / 3600000;
  }
  const h = Number(gwCtx?.hours_until_deadline);
  return Number.isFinite(h) ? h : null;
}

function checkDeadlineReminders(gwCtx) {
  if (!gwCtx) return;
  const hours = deadlineHoursLeft(gwCtx);
  if (hours === null) return;
  const gw = gwCtx.next_gw ?? gwCtx.current_gw ?? "";
  const prefs = getDeadlinePrefs();
  let fired = {};
  try { fired = JSON.parse(localStorage.getItem(DEADLINE_FIRED_KEY) || "{}"); } catch (_) {}
  let changed = false;
  for (const t of [24, 3, 1]) {
    const key = `${gw}:${t}`;
    if (fired[key] || hours > t || !prefs["h" + t]) continue;
    fired[key] = true;
    changed = true;
    const label = t === 24 ? "24 ชั่วโมง" : t === 3 ? "3 ชั่วโมง" : "1 ชั่วโมง";
    const msg = `⏰ เหลือเวลาถึง Deadline GW${escHtml(String(gw))} น้อยกว่า ${label}`;
    if (typeof showQuickToast === "function") showQuickToast(msg);
    else if (typeof showFplToast === "function") showFplToast(msg);
    if (prefs.enabled && typeof Notification !== "undefined" && Notification.permission === "granted") {
      try { new Notification("FPL NBA", { body: `Deadline GW${gw} ใกล้ถึงแล้ว (เหลือ < ${label})` }); } catch (_) {}
    }
  }
  if (changed) {
    try { localStorage.setItem(DEADLINE_FIRED_KEY, JSON.stringify(fired)); } catch (_) {}
  }
}

window.FPLDeadline = {
  getPrefs: getDeadlinePrefs,
  savePrefs: saveDeadlinePrefs,
  formatCountdown: formatThaiCountdown,
  checkReminders: checkDeadlineReminders,
};

function renderHeaderContext(gwCtx) {
  if (!gwCtx) return;
  const adviceTip = deadlineAdviceTooltip(gwCtx);
  $("#deadlinePill").textContent = `GW${gwCtx.next_gw}`;
  $("#deadlinePill").title = adviceTip;
  const dt = $("#deadlineText");
  deadlineReminderCtx = gwCtx;
  if (dt) { dt.textContent = `⏰ ${deadlineCountdownText(gwCtx)}`; dt.title = gwCtx.timing_advice || adviceTip; }
  $("#gwSubtitle").textContent = gwCtx.fetched_at_thai ? `อัปเดต ${gwCtx.fetched_at_thai}` : "";
  $("#gwSubtitle").title = adviceTip;
  checkDeadlineReminders(gwCtx);
  if (!deadlineReminderTimer) {
    deadlineReminderTimer = setInterval(() => {
      const ctx = deadlineReminderCtx;
      if (!ctx) return;
      const d = $("#deadlineText");
      if (d) { d.textContent = `⏰ ${deadlineCountdownText(ctx)}`; d.title = ctx.timing_advice || deadlineAdviceTooltip(ctx); }
      checkDeadlineReminders(ctx);
    }, 60000);
  }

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
    <button type="button" class="spot-card scout-player-name" data-pid="${Number(p.id)}">
      ${renderKitSvg(p.team_short, p.pos)}
      <span class="spot-info">
        <strong>${escHtml(p.web_name)}</strong>
        <span class="muted">${escHtml(p.pos_name)} · ${escHtml(p.team_short)} · ${fmtCost(p.now_cost)}</span>
      </span>
      <span class="spot-score">
        <strong>${p.next_gw_xpts.toFixed(1)} xPts</strong>
        <span class="muted">6 GW · ${p.horizon_xpts.toFixed(1)}</span>
      </span>
    </button>`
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
  if (!$("#biasTeamsGrid")) return;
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
function loadStandings() {
  return loadTabModule("standings").then((m) => m.loadStandings()).catch((err) => showError(err.message));
}



let fixturesLoadedOnce = false;


$("#injMyTeamOnly")?.addEventListener("change", renderInjuriesRows);
$("#exportStandingsCsvBtn")?.addEventListener("click", () => exportTableToCsv("standingsTable", "fpl-standings.csv"));
$(".brand")?.addEventListener("click", () => switchToTab("pitch"));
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
    if ($("#tab-scout.active #sc-sub-form.active")) renderFormFixtureMatrix();
    renderBiasGrid();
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
      host.innerHTML = `<span class="muted">โหลดกราฟไม่สำเร็จ: ${escHtml(err.message)}</span>`;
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
      host.innerHTML = `<h2>แผนใช้ชิป</h2><p class="muted" role="status">โหลดแผนใช้ชิปไม่สำเร็จ · ${escHtml(err.message)}</p>
        <button type="button" class="btn btn-secondary">ลองอีกครั้ง</button>`;
      host.querySelector("button").addEventListener("click", renderChipPlannerLazy);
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
  window.FPLTabs?.price?.resetFilters?.();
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
  $$(".sidebar-item").forEach((btn) => {
    btn.addEventListener("click", () => switchToTab(btn.dataset.tab));
  });
  for (const { attr, prefix } of Object.values(SUB_PAGES)) {
    $$(`[${attr}]`).forEach((btn) => {
      btn.addEventListener("click", () => activateSubTab(attr, btn.getAttribute(attr), prefix));
    });
  }

  // #tab or #tab/sub (e.g. #transfers/plan): the phone back button walks through tabs
  window.addEventListener("hashchange", () => {
    const { tab: hashTab } = parseHashRoute();
    switchToTab(hashTab || "pitch", false);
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

  const teamInput = $("#teamIdInput");
  const submitTeam = () => {
    const id = parseTeamIdInput(teamInput.value);
    if (!id) {
      showError("ใส่เลข Team ID หรือวางลิงก์ที่มี /entry/ ตามด้วยเลขทีม");
      teamInput.focus();
      return;
    }
    loadTeam(id, false, true, true);
  };
  $("#loadTeamBtn")?.addEventListener("click", submitTeam);
  $$(".demo-trigger-btn").forEach((btn) => btn.addEventListener("click", () => loadTeam(100, false)));
  bindWelcomeCard();
  $("#applyOverridesBtn")?.addEventListener("click", () => {
    if (state.teamId) loadTeam(state.teamId, true);
  });
  $("#teamIdInput")?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") submitTeam();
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
    if (!a || !b) return;
    const idA = a.dataset.playerId || "";
    const idB = b.dataset.playerId || "";
    [a.value, b.value] = [b.value, a.value];
    if (idB) a.dataset.playerId = idB;
    else delete a.dataset.playerId;
    if (idA) b.dataset.playerId = idA;
    else delete b.dataset.playerId;
    runCompare();
  });
  $("#priceSquadOnlyBtn")?.addEventListener("click", () => {
    loadTabModule("price").then((m) => m.toggleSquadOnly?.()).catch((err) => showError(err.message));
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
    const tid = state.teamId || parseTeamIdInput($("#teamIdInput")?.value);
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

  $("#clearCacheBtn")?.addEventListener("click", async () => {
    try {
      clearApiCache("");
      const dropPrefix = (prefix) => {
        for (let i = localStorage.length - 1; i >= 0; i--) {
          const k = localStorage.key(i);
          if (k && k.startsWith(prefix)) localStorage.removeItem(k);
        }
      };
      dropPrefix("fpl_snap_");
      dropPrefix("fpl_swr_");
      if ("caches" in window) {
        const keys = await caches.keys();
        await Promise.all(keys.map((k) => caches.delete(k)));
      }
    } catch (err) {
      // ignore: reload regardless so the app starts fresh
    }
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

  document.addEventListener("keydown", (e) => {
    if ((e.key === "Enter" || e.key === " ") && e.target.matches?.(".player-node[role=button]")) {
      e.preventDefault();
      e.target.click();
    }
  });
  document.addEventListener("click", async (e) => {
    const node = e.target.closest(".player-node[data-pid], .scout-player-name[data-pid]");
    if (!node || devModeActive) return;
    if (node.classList.contains("fplr-node")) {
      $$(".player-node.fplr-node.is-selected").forEach((n) => n.classList.remove("is-selected"));
      node.classList.add("is-selected");
    }
    openPlayerDetail(Number(node.dataset.pid), node);
  });
  $("#autoLineupBtn")?.addEventListener("click", () => {
    if (!state.teamData?.lineup) return showError("กรุณาโหลดทีมก่อนครับ");
    const before = Number(state.teamData.lineup.starting_xpts_with_captain || 0);
    if (!autoPickLineup()) return;
    state.pitchFormation = null;
    renderPitchTab(state.teamData);
    const after = Number(state.teamData.lineup.starting_xpts_with_captain || 0);
    const btn = $("#autoLineupBtn");
    if (btn) {
      btn.textContent = after > before + 0.05 ? `✅ +${(after - before).toFixed(1)} xPts` : "✅ ดีที่สุดแล้ว";
      setTimeout(() => (btn.textContent = "จัดอัตโนมัติ"), 2500);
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
    const tid = state.teamId || parseTeamIdInput($("#teamIdInput")?.value);
    if (!tid) return showError("กรุณากรอกเลข FPL Team ID และโหลดทีมก่อนครับ");
    loadLivePoints(tid, { force: true });
    clearApiCache(`/api/post-gw-review?team_id=${tid}`);
    loadGwReview(tid);
  });

  $("#rivalsBtn")?.addEventListener("click", () => {
    document.querySelector("#tab-league .league-extra")?.setAttribute("open", "");
    loadTabModule("rivals").then((m) => m.load()).catch((err) => showError(err.message));
  });
  $("#leagueIntelBtn")?.addEventListener("click", () => {
    const lid = Number($("#leagueIdInput")?.value);
    if (!lid) return showError("กรุณากรอกเลข Classic League ID ก่อนครับ");
    const box = $("#leagueIntelBox");
    if (!box) return;
    document.querySelector("#tab-league .league-extra")?.setAttribute("open", "");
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
    const tid = state.teamId || parseTeamIdInput($("#teamIdInput")?.value);
    if (!state.teamData?.lineup) return submitTeam();
    if (tid) {
      loadTransfersForTeam(tid);
    } else {
      showError("กรุณากรอกเลข FPL Team ID ก่อนครับ");
    }
  });

  $("#recalcTransfersBtn")?.addEventListener("click", () => {
    if (state.teamId && !state.pendingTeamId) loadTransfersForTeam(state.teamId, { forceRefresh: true });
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
      try { localStorage.setItem(MW_CACHE_KEY, JSON.stringify(payload)); } catch {}
      clearApiCache("/api/");
      syncOverviewWeights();
      if (state.teamId) loadTeam(state.teamId);
    } else {
      setMwPresetStatus("❌ บันทึกไม่สำเร็จ (กรุณาเช็กสิทธิ์แอดมิน)");
    }
  });
  $("#modelResetBtn")?.addEventListener("click", async () => {
    const defaults = { prev_max: 25, l5: 15, season: 40, l3: 5, l1: 0, l10: 15, venue: 5 };
    const ok = await window.FPLCloud?.saveModelWeights?.(defaults);
    if (!ok) {
      setMwPresetStatus("❌ คืนค่าเริ่มต้นไม่สำเร็จ (กรุณาเช็กสิทธิ์แอดมิน)");
      return;
    }
    $("#mwPrevMax").value = 25;
    $("#mwL5").value = 15;
    $("#mwSeason").value = 40;
    $("#mwL3").value = 5;
    $("#mwL1").value = 0;
    $("#mwL10").value = 15;
    $("#mwVenue").value = 5;
    updateModelWeightSummary();
    try { localStorage.setItem(MW_CACHE_KEY, JSON.stringify(defaults)); } catch {}
    clearApiCache("/api/");
    syncOverviewWeights();
    setMwPresetStatus("↺ คืนค่าเริ่มต้นแล้ว");
    setMwDirty(false);
    if (state.teamId) loadTeam(state.teamId);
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

