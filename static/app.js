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

/* ==================== LOAD TEAM & MANAGER BAR ==================== */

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

let teamLoadSeq = 0;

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

// Per-starter comparison: projected xPts (lineup, fallback /api/players cache) vs live points x multiplier.
// Diff = Actual - xPts. Totals/MAE only use starters that have an xPts value.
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


$("#injMyTeamOnly")?.addEventListener("change", renderInjuriesRows);
$("#exportStandingsCsvBtn")?.addEventListener("click", () => exportTableToCsv("standingsTable", "fpl-standings.csv"));
$(".brand")?.addEventListener("click", () => switchToTab("pitch"));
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

// FPL Review: segmented sidebar tabs (persisted per browser tab)
// FPL Review: clear the selected-node highlight whenever the player modal closes
{
  const playerModal = $("#playerDetailModal");
  if (playerModal && typeof MutationObserver !== "undefined") {
    new MutationObserver(() => {
      if (playerModal.classList.contains("hidden")) {
        $$(".player-node.fplr-node.is-selected").forEach((n) => n.classList.remove("is-selected"));
      }
    }).observe(playerModal, { attributes: true, attributeFilter: ["class"] });
  }
}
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

// Model Backtest / Goal Source / GW Scorecard live in static/tabs/model.js (lazy-loaded on first use)
function loadModelBacktest() {
  return loadTabModule("model").then((m) => m.load()).catch((err) => showError(err.message));
}

// Mobile bottom nav (CSS shows it under 760px). The "ทั้งหมด" sheet lists every tab by category,
// built from the top dropdown nav so the two can never drift apart.
/* ---- Phase 3 polish: haptics, swipe-to-close sheets, density, offline bar, change flash ---- */

// Menu groups by weekly job. The bottom bar shows one button per group; the top nav and the chip row
// below it use the same groups. Order inside a group = order of its chips.
const NAV_GROUPS = [
  { key: "live", icon: "🔴", label: "สด", tabs: ["live", "postreview"] },
  { key: "team", icon: "⚽", label: "ทีม", tabs: ["pitch"] },
  { key: "transfers", icon: "🔄", label: "ย้ายตัว", tabs: ["transfers"] },
  { key: "explore", icon: "🔍", label: "สำรวจ", tabs: ["scout", "fixtures", "injuries", "standings", "model"] },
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
  if (target === "scout" && !window.FPLTabs?.scout?.hasCache?.()) loadScoutTable();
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

// ==================== MIDDLE-CLICK (SCROLL WHEEL) OPEN MENU IN NEW TAB ====================
(function initMiddleClickNewTab() {
  const SELECTOR = "[data-tab], .sub-tab-btn[data-sc-sub], .sub-tab-btn[data-tr-sub], .sub-tab-btn[data-lv-sub], .sub-tab-btn[data-fx-sub]";
  function buildMenuUrl(el) {
    const base = `${window.location.origin}${window.location.pathname}`;
    if (el.dataset.tab) return `${base}#${el.dataset.tab}`;
    if (el.dataset.scSub) return `${base}#scout/${el.dataset.scSub}`;
    if (el.dataset.trSub) return `${base}#transfers/${el.dataset.trSub}`;
    if (el.dataset.lvSub) return `${base}#live/${el.dataset.lvSub}`;
    if (el.dataset.fxSub) return `${base}#fixtures/${el.dataset.fxSub}`;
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
