/* FPL NBA — Core team loader, transfers fetcher & manager bar (static/core/team-loader.js) */

/* ==================== LOAD TEAM & MANAGER BAR ==================== */

let transfersLoadedForTeam = null;
let transferSeq = 0;
let teamEpoch = 0;
function isTeamContext(tid, epoch) {
  return epoch === teamEpoch && Number(tid) === Number(state.teamId);
}
function resetTeamPanels() {
  state.lastLiveData = null;
  state.trWinner = null;
  state.savedSquadTid = null;
  state.sandboxUndo = null;
  ++chipPlanSeq;
  $("#trChipPill")?.classList.add("hidden");
  $(".sandbox-grid")?.classList.add("hidden");
  for (const selector of ["#trStats","#mgwPlanner","#mgwJointOptimizer","#trHistory","#replacementBox","#rollSimBox","#altPlansTable tbody","#sandboxBanner"]) {
    const node = $(selector);
    if (node) node.textContent = "";
  }
  state.xptsSnapshots = {};
  state.pitchGwOffset = 0;
  state.pitchFormation = null;
  state.trLocked = [];
  state.trBanned = [];
  state.replOutId = null;
  window.FPLTabs?.live?.resetLive?.();
  window.FPLTabs?.transfers?.resetTeam?.();
  for (const id of ["livePointsCard","liveSquadCard","liveWhyCard","liveFixturesCard","liveXptsActualCard","gwReviewCard","playerDetailModal"]) {
    $("#" + id)?.classList.add("hidden");
  }
  for (const id of ["liveHero","livePointsStrip","postGwReviewRoot","planSyncStatus","chipPlannerCard"]) {
    const el = $("#" + id);
    if (el) el.textContent = "";
  }
}
function refreshAgeNotice() {
  const el = $("#dataAgeNotice");
  if (!el) return;
  const data = state.teamData;
  const ctx = knownRound();
  const warnings = [];
  for (const [label, obj] of [["ภาพรวม", state.overview], ["ทีม", data]]) {
    const info = responseInfo.get(obj);
    if (info?.saved) warnings.push(`${label} · ข้อมูลที่บันทึกไว้ GW${obj.gw_ctx?.next_gw || "–"} · โหลดเมื่อ ${thaiDataTime(info.at)} น. ไทย`);
  }
  if (data && ctx?.next_gw && +ctx.next_gw !== +data.gw_ctx?.next_gw) {
    warnings.push(`แผนยังเป็น GW${data.gw_ctx?.next_gw} · บันทึกแผนก่อนโหลดทีมรอบใหม่`);
  }
  el.textContent = warnings.join(" • ");
  el.classList.toggle("hidden", !warnings.length);
}
function lineupSignature() {
  const lu = state.teamData?.lineup;
  const ids = rows => rows?.map(p => [p.id, p.is_captain, p.is_vice_captain]);
  return JSON.stringify([ids(lu?.starters), ids(lu?.bench), state.pitchFormation, state.appliedSim, state.sandboxSwaps,
    $("#ftOverrideInput")?.value, $("#bankOverrideInput")?.value]);
}
function teamPlanEdited() {
  return !!(state.initialLineup && state.initialLineup !== lineupSignature()) || !!state.sandboxUndo;
}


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
  btn.textContent = on ? "กำลังคำนวณแผน…" : btn.dataset.label;
  btn.disabled = !!on;
}

// Background or on-demand: both share one request (cachedApiGet), and the tab is drawn as soon as it lands.
function fetchTransfers(teamId, { forceRefresh = false } = {}) {
  const url = transfersUrl(teamId, forceRefresh);
  const epoch = teamEpoch;
  const seq = ++transferSeq;
  const current = () => seq === transferSeq && isTeamContext(teamId, epoch) && transfersUrl(teamId, forceRefresh) === url;
  setTransfersPending(true);
  return cachedApiGet(url, 5 * 60 * 1000)
    .then((tr) => {
      if (!current() || !tr) return null; // another team was loaded meanwhile
      state.transferData = tr;
      transfersLoadedForTeam = teamId;
      updateSimBadge();
      return loadTabModule("transfers").then((m) => {
        if (!current()) return null;
        m.renderTransfersTab(tr);
        return tr;
      });
    })
    .catch((err) => { if (current()) throw err; return null; })
    .finally(() => { if (seq === transferSeq) setTransfersPending(false); });
}

function ensureTransferPanel() {
  if (!state.teamId || state.pendingTeamId || state.transferData || $("#calcTransfersBtn")?.disabled) return;
  const epoch = teamEpoch;
  fetchTransfers(state.teamId).then(tr => {
    if (tr && epoch === teamEpoch && $("#tab-transfers.active") && !$("#tr-sub-chips.active")) renderChipPlannerLazy();
  }).catch(err => showError(err.message));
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
let retryTeamId = null;
$("#retryTeamLoad")?.addEventListener("click", () => {
  if (retryTeamId) loadTeam(retryTeamId, false, true, true);
});
const teamFresh = new Map(); // url -> fresh answer that replaces a snapshot already on screen

async function loadTeam(teamId, useOverrides = false, saveCloud = true, forceRefresh = false) {
  if (!teamId) {
    showError("กรุณากรอกเลข FPL Team ID ก่อนครับ");
    return;
  }
  showError("");
  teamId = Number(teamId);
  let seq;
  let loading = false;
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
    seq = ++teamLoadSeq;
    retryTeamId = null;
    $("#teamLoadNotice")?.classList.add("hidden");
    state.pendingTeamId = teamId;
    setRefreshing("team", false);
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
        loading = true;
        showLoading(`กำลังโหลดทีม #${teamId}...`, { pitch: true });
        teamData = await apiGet(reqUrl);

      }
    } finally {
      if (seq === teamLoadSeq) teamLoadInFlight = null;
    }
    if (seq !== teamLoadSeq) return; // a newer load (other team or settings) took over
    if (!teamData?.lineup?.starters || !teamData.manager || Number(teamData.manager.team_id) !== teamId) {
      throw new Error("ข้อมูลไม่ตรงกับทีมที่ขอ");
    }
    if (!fromSnap) writeSnap(reqUrl, teamData);
    if (teamId !== state.teamId || teamData.gw_ctx?.current_gw !== state.teamData?.gw_ctx?.current_gw) resetTeamPanels();
    ++teamEpoch;
    ++transferSeq;
    setTransfersPending(false);
    state.teamId = teamId;
    state.pendingTeamId = null;
    $("#teamIdInput").value = String(teamId);
    $$(".demo-trigger-btn").forEach((b) => b.classList.add("hidden"));
    try { localStorage.setItem("fpl_last_team", String(teamId)); } catch (_) {}
    if (fromSnap) {
      // Drawn from this device's saved copy: fetch the current one quietly and redraw only if it changed
      const snapJson = JSON.stringify(fromSnap.data);
      setRefreshing("team", true, fromSnap.at);
      apiGet(reqUrl, { quiet: true })
        .then((fresh) => {
          if (seq !== teamLoadSeq || responseInfo.get(fresh)?.saved || +fresh.manager?.team_id !== teamId) return;
          writeSnap(reqUrl, fresh);
          if (JSON.stringify(fresh) === snapJson) {
            tagResponse(teamData, responseInfo.get(fresh)?.at || Date.now());
            refreshAgeNotice();
            return;
          }
          if (teamPlanEdited()) return;
          teamFresh.set(reqUrl, fresh);
          loadTeam(teamId, false, false);
        })
        .catch(() => {})
        .finally(() => { if (seq === teamLoadSeq) setRefreshing("team", false); });
    }
    state.teamData = teamData;
    refreshAgeNotice();
    state.teamMw = teamMw;
    // Saved weights arrived while this request was in flight: load again with them
    if (getModelWeightsParam() !== teamMw) setTimeout(() => { if (seq === teamLoadSeq && !teamPlanEdited()) loadTeam(teamId, false, false); }, 0);
    state.transferData = null;
    $("#transfersContent")?.classList.add("hidden");
    $("#transfersEmptyState")?.classList.remove("hidden");
    transfersLoadedForTeam = null;
    state.sandboxUndo = null;
    $("#undoSandboxBtn")?.classList.add("hidden");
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
      // Expired overrides are ignored locally. A plan transaction replaces only this team.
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

    state.initialLineup = lineupSignature();
    renderHeaderContext(knownRound());
    renderManagerMeta(teamData.manager);
    showStoredPlanStatus();
    renderPitchTab(teamData);
    if ($("#tab-scout.active #sc-sub-xi.active")) renderBest11FormCard();
    loadSquadInjuryNewsBanner(teamData);
    if ($("#tab-transfers.active #tr-sub-chips.active")) renderChipPlannerLazy();
    try { window.FPLTabs?.transfers?.renderSandbox(); } catch {}
    if ($("#tab-live")?.classList.contains("active")) {
      loadLivePoints(teamId);
      loadGwReview(teamId);
    }
    if ($("#tab-postreview")?.classList.contains("active")) {
      loadPostGwReview(teamId);
    }
    if ($("#tab-transfers.active")) ensureTransferPanel();
  } catch (err) {
    if (seq !== teamLoadSeq) return;
    retryTeamId = teamId;
    $("#teamIdInput").value = String(state.teamId || teamId);
    const note = $("#teamLoadMessage");
    if (note) note.textContent = `โหลดทีม #${teamId} ไม่สำเร็จ${state.teamId ? ` · ยังแสดงทีม #${state.teamId}` : ""}`;
    $("#teamLoadNotice")?.classList.remove("hidden");
    if (!state.teamData) {
      document.documentElement.classList.remove("has-initial-team");
      $$(".demo-trigger-btn").forEach((b) => b.classList.remove("hidden"));
    }
    // FPL answers 503 for a while after each deadline while it updates the game
    const fplBusy = /FPL API ไม่ว่าง \(5\d\d\)/.test(err.message || "");
    showError(
      fplBusy
        ? "⏳ FPL กำลังอัปเดตเกมหลังปิด Deadline (ปกติ 30–90 นาที) ระหว่างนี้ยังดึงทีมไม่ได้ ลองใหม่อีกครั้งภายหลังครับ"
        : `โหลดทีมไม่สำเร็จ: ${err.message || "เกิดข้อผิดพลาด"}`
    );
  } finally {
    if (seq === teamLoadSeq) {
      state.pendingTeamId = null;
      if (loading || state.teamData) hideLoading();
    }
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
      return `<button type="button" class="chip-badge ${c.available ? "avail" : "used"}" data-toast-msg="${escHtml(`${fullName}: ${statusText}`)}" title="${escHtml(`${fullName} — ${statusText}`)}" style="font-size:12px;font-weight:800;padding:4px 10px;border-radius:8px;background:${bg};color:${fg};border:1px solid ${brd};cursor:pointer;text-decoration:none;">${escHtml(c.short)}</button>`;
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

  // Manager stats moved to the live-points tab; the header keeps only the team name and chips
  // Team name sits in the top bar, beside the Google login button (stays visible while scrolling)
  const topName = $("#topbarTeamName");
  if (topName) {
    topName.textContent = `${mgr.team_name || "ทีม #" + mgr.team_id} ▾`;
    topName.setAttribute("aria-label", `สลับทีม · ${mgr.team_name || mgr.team_id}`);
    topName.classList.remove("hidden");
  }
  updateViewingBar();
  $("#managerMeta").innerHTML = "";
  // Chips (WC/FH/BB/TC) live on the pitch tab, next to the lineup they affect
  const pitchChips = $("#pitchChips");
  if (pitchChips) pitchChips.innerHTML = `<span style="display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap;">${chipsHtml}</span>`;
  const liveStats = $("#liveManagerStats");
  if (liveStats) liveStats.innerHTML = `
    <div class="manager-stat"><span class="muted" style="font-size:11px;">แต้มรวม • อันดับโลก</span><span style="display:inline-flex;align-items:center;gap:5px;font-size:13px;color:var(--text);"><strong>${Number(mgr.overall_points).toLocaleString()}</strong> <span class="muted">(#${currRank.toLocaleString()})</span> ${rankBadge}</span></div>
    <div class="manager-stat"><span class="muted" style="font-size:11px;">💎 มูลค่าทีม</span><strong style="font-size:13px;color:var(--emerald-bright);">${fmtCost(mgr.total_market_value || mgr.total_sellable_value)}</strong></div>
    <div class="manager-stat"><span class="muted" style="font-size:11px;">💰 ขายจริง</span><strong style="font-size:13px;color:var(--text);">${fmtCost(mgr.total_sellable_value)}</strong></div>
    <div class="manager-stat"><span class="muted" style="font-size:11px;">💵 เงินสด</span><strong style="font-size:13px;color:#10b981;">${fmtCost(mgr.bank ?? mgr.entry_bank ?? 0)}</strong></div>
  `;

  const wcBudget = $("#wcBudgetInput");
  if (wcBudget && mgr.total_sellable_value) {
    wcBudget.value = (Number(mgr.total_sellable_value) / 10).toFixed(1);
  }

  const lgSel = $("#leagueSelect");
  if (lgSel) {
    const leagues = mgr.classic_leagues || [];
    lgSel.innerHTML = `<option value="">-- เลือกลีกของทีมฉัน (${leagues.length}) --</option>` +
      leagues.map((l) => `<option value="${l.id}">${escHtml(l.name)} (#${l.rank || "-"})</option>`).join("");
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
