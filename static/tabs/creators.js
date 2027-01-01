/* FPL ไร้อคติ — Tab: FPL creators (team view, consensus, copy-compare) (lazy-loaded by app.js via loadTabModule("creators")).
 * Shares app.js globals ($, $$, apiGet, state, showError, ...).
 * Exposes window.FPLTabs.creators = { loadAllCreatorsForConsensus, runCopyCreatorCompare, renderCreatorConsensus, loadCreatorTeam }.
 */
(function () {
"use strict";

const CREATOR_CONSENSUS_CONCURRENCY = 4;

let creatorConsensusInFlight = null;
let creatorRanksPromise = null;

function fmtShortRank(rank) {
  const r = Number(rank || 0);
  if (r <= 0) return "";
  if (r < 1000) return `#${r}`;
  if (r < 1000000) return `#${Math.round(r / 1000)}k`;
  return `#${(r / 1000000).toFixed(2)}m`;
}

function sortCreatorPresetContainer(container) {
  if (!container) return;
  const btns = Array.from(container.querySelectorAll("[data-creator-id]"));
  if (btns.length < 2) return;
  btns.sort((a, b) => Number(a.dataset.orRank || 999999999) - Number(b.dataset.orRank || 999999999));
  btns.forEach((b) => container.appendChild(b));
}

function updateCreatorButtonRank(teamId, rank) {
  const r = Number(rank || 0);
  $$(`[data-creator-id="${Number(teamId)}"]`).forEach((btn) => {
    if (!btn.dataset.baseLabel) {
      btn.dataset.baseLabel = btn.textContent.replace(/\s*\(#[^)]+\)\s*$/, "").trim();
    }
    const base = btn.dataset.baseLabel;
    btn.textContent = r > 0 ? `${base} (${fmtShortRank(r)})` : base;
    btn.dataset.orRank = String(r > 0 ? r : 999999999);
  });
}

const pendingCreators = new Map();
function creatorRequest(id) {
  if (!pendingCreators.has(id)) {
    pendingCreators.set(id, apiGet(`/api/creator/${id}`, {quiet:true})
      .finally(() => pendingCreators.delete(id)));
  }
  return pendingCreators.get(id);
}
function refreshCreatorRanks() {
  if (creatorRanksPromise) return creatorRanksPromise;
  const ids = Array.from(new Set($$("[data-creator-id]").map((b) => Number(b.dataset.creatorId)).filter((n) => n > 0)));
  if (!ids.length) return Promise.resolve(null);
  creatorRanksPromise = apiGet(`/api/creators/ranks?ids=${ids.join(",")}`)
    .then((res) => {
      const ranks = res?.ranks || {};
      Object.entries(ranks).forEach(([tid, info]) => {
        updateCreatorButtonRank(tid, info?.overall_rank);
      });
      sortCreatorPresetContainer($("#creatorPresetsThai"));
      sortCreatorPresetContainer($("#creatorPresets"));
      return ranks;
    })
    .catch(() => {
      creatorRanksPromise = null;
      return null;
    });
  return creatorRanksPromise;
}

// Loads every visible (non-hidden) creator not yet cached, using a pool of
// CREATOR_CONSENSUS_CONCURRENCY parallel requests. Re-renders consensus after each
// response. Concurrent calls share the in-flight promise instead of re-fetching.
function loadAllCreatorsForConsensus() {
  if (creatorConsensusInFlight) return creatorConsensusInFlight;

  const hiddenSet = new Set(getHiddenCreators());
  const ids = [...new Set($$("[data-creator-id]").map((el) => Number(el.dataset.creatorId)))].filter(
    (id) => id && !hiddenSet.has(id) && !creatorCache.has(id)
  );
  if (!ids.length) {
    renderCreatorConsensus();
    return Promise.resolve();
  }

  let next = 0;
  const worker = async () => {
    while (next < ids.length && $("#tab-creators.active")) {
      const id = ids[next++];
      try {
        const res = await creatorRequest(id);
        if (res?.lineup && res.manager) creatorCache.set(id, res);
        renderCreatorConsensus();
      } catch {
        // Skip creators that fail to load; consensus uses whatever succeeded
      }
    }
  };

  const workerCount = Math.min(CREATOR_CONSENSUS_CONCURRENCY, ids.length);
  creatorConsensusInFlight = Promise.all(Array.from({ length: workerCount }, worker)).finally(() => {
    creatorConsensusInFlight = null;
    renderCreatorConsensus();
  });
  return creatorConsensusInFlight;
}

$("#creatorConsensusLoad")?.addEventListener("click", async (event) => {
  const button = event.currentTarget;
  const status = $("#creatorConsensusStatus");
  button.disabled = true;
  status.textContent = "กำลังโหลดข้อมูลแต่ละทีม…";
  try {
    await loadAllCreatorsForConsensus();
  } finally {
    status.textContent = "";
    button.disabled = false;
  }
});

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
      setCreatorStatus(`⏳ กำลังดึงทีม #${creatorId} มาเปรียบเทียบ...`);
      const rb = $("#copyCreatorResult");
      if (rb) {
        rb.classList.remove("hidden");
        rb.innerHTML = `<div class="load-inline"><span class="load-spin"></span>กำลังดึงทีมคนดังมาเทียบ… ครั้งแรกอาจใช้ 10–30 วินาที</div>`;
      }
      creatorData = await creatorRequest(creatorId);
      creatorCache.set(creatorId, creatorData);
    } catch (err) {
      const rb = $("#copyCreatorResult");
      if (rb) rb.innerHTML = `<div class="load-inline is-err">⚠️ โหลดไม่สำเร็จ — ลองเลือกใหม่อีกครั้ง</div>`;
      showError(err.message);
      return;
    } finally {
      setCreatorStatus("");
    }
  }

  const my15 = [...(state.teamData.lineup.starters || []), ...(state.teamData.lineup.bench || [])];
  const cr15 = [...(creatorData.lineup.starters || []), ...(creatorData.lineup.bench || [])];
  const myIds = new Set(my15.map((p) => p.id));
  const crIds = new Set(cr15.map((p) => p.id));

  const sameCount = my15.filter((p) => crIds.has(p.id)).length;
  const onlyMine = my15.filter((p) => !crIds.has(p.id)).sort((a, b) => a.pos - b.pos || b.xpts - a.xpts);
  const onlyCreator = cr15.filter((p) => !myIds.has(p.id)).sort((a, b) => a.pos - b.pos || b.xpts - a.xpts);

  const esc = (s) =>
    String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  const renderPitchCard = (p, showCap = false) => {
    const cap = showCap && p.is_captain ? `<span class="copy-pitch-cap" title="กัปตัน">C</span>` : "";
    const kit = typeof renderKitSvg === "function" ? renderKitSvg(p.team_short || "", p.pos) : "";
    return `
      <div class="copy-pitch-card">
        <div class="copy-pitch-kit">${kit}${cap}</div>
        <div class="copy-pitch-name" title="${esc(p.web_name)}">${esc(p.web_name)}</div>
        <div class="copy-pitch-meta">
          <span class="copy-pitch-xpts">${Number(p.xpts || 0).toFixed(1)}</span>
          <span class="copy-pitch-team">${esc(p.team_short)}</span>
          <span class="copy-pitch-cost">${fmtCost(p.now_cost)}</span>
        </div>
      </div>`;
  };

  const renderPitchColumn = (list, showCap = false) => {
    if (!list.length) return `<div class="muted copy-pitch-empty">ไม่มี (ทีมเหมือนกันหมด!)</div>`;
    const rows = [1, 2, 3, 4]
      .map((pos) => list.filter((p) => Number(p.pos) === pos))
      .filter((arr) => arr.length > 0);
    return rows
      .map(
        (arr) =>
          `<div class="copy-pitch-row">${arr.map((p) => renderPitchCard(p, showCap)).join("")}</div>`
      )
      .join("");
  };

  const box = $("#copyCreatorResult");
  box.classList.remove("hidden");
  box.innerHTML = `
    <div class="copy-summary-bar">
      <span>เทียบกับ <strong>${esc(creatorData.manager.team_name)}</strong> (GW${Number(creatorData.gw || 0)})</span>
      <span>เหมือนกัน <strong class="gain-pos">${sameCount}/15 ตัว</strong> • ต่างกัน <strong>${onlyCreator.length} ตำแหน่ง</strong></span>
    </div>
    <div class="copy-diff-grid">
      <div class="copy-diff-col copy-pitch-col is-mine">
        <h4 style="color:var(--red)">❌ ตัวที่เรามี (แต่คนดังไม่มี)</h4>
        <div class="copy-pitch-field">${renderPitchColumn(onlyMine, false)}</div>
      </div>
      <div class="copy-diff-col copy-pitch-col is-creator">
        <h4 style="color:var(--emerald)">✅ ตัวที่คนดังมี (ถ้าจะลอกต้องซื้อเข้า)</h4>
        <div class="copy-pitch-field">${renderPitchColumn(onlyCreator, true)}</div>
      </div>
    </div>
  `;
}

// Item 26: most-owned template players across loaded (non-hidden) creators.
// EO = % of creators owning + % of creators captaining (standard FPL effective ownership).
let creatorReqSeq = 0;

function renderCreatorConsensus() {
  const card = $("#creatorConsensusCard");
  if (!card) return;
  const hiddenSet = new Set(getHiddenCreators());
  const loaded = [...creatorCache.entries()].filter(([id, d]) => !hiddenSet.has(id) && d?.lineup);
  const n = loaded.length;
  if (!n) {
    card.innerHTML = `<h3>🧭 Creator Consensus / Effective Ownership</h3>
      <p class="muted" style="margin:6px 0 0;">ยังไม่มีทีมคนดังที่โหลดไว้ กดเลือกกุนซือด้านบนเพื่อเริ่มรวมข้อมูล</p>`;
    return;
  }

  const agg = new Map();
  for (const [, d] of loaded) {
    for (const p of [...(d.lineup.starters || []), ...(d.lineup.bench || [])]) {
      let row = agg.get(p.id);
      if (!row) {
        row = { p, owners: 0, caps: 0 };
        agg.set(p.id, row);
      }
      row.owners += 1;
      if (p.is_captain) row.caps += 1;
    }
  }

  const ranked = [...agg.values()]
    .map((r) => ({ ...r, eo: ((r.owners + r.caps) / n) * 100 }))
    .sort((a, b) => b.eo - a.eo || b.owners - a.owners || a.p.pos - b.p.pos)
    .slice(0, 25);
  const topEo = ranked[0]?.eo || 1;
  const templateCount = [...agg.values()].filter((r) => r.owners === n).length;

  const rowsHtml = ranked
    .map((r, i) => {
      const p = r.p;
      const barPct = Math.min(100, (r.eo / topEo) * 100);
      const tag = r.owners === n ? ` <span class="cap-tag">TEMPLATE</span>` : "";
      return `
        <div class="consensus-row">
          <span class="consensus-rank">#${i + 1}</span>
          <span class="consensus-name"><span class="pos-pill pos-${p.pos}">${escHtml(p.pos_name)}</span> <strong>${escHtml(p.web_name)}</strong> <span class="muted">${escHtml(p.team_short)}</span>${tag}</span>
          <span class="consensus-meta">${fmtCost(p.now_cost)}</span>
          <span class="consensus-meta">ถือ ${r.owners}/${n} • C ${r.caps}</span>
          <span class="consensus-bar-wrap">
            <span class="consensus-bar-track"><span class="consensus-bar-fill" style="width:${barPct.toFixed(1)}%"></span></span>
            <strong class="consensus-eo">${r.eo.toFixed(0)}%</strong>
          </span>
        </div>`;
    })
    .join("");

  card.innerHTML = `
    <div class="section-toolbar ui-mb-8">
      <div>
        <h3 class="ui-m0">🧭 Creator Consensus / Effective Ownership</h3>
        <p class="muted" style="margin:4px 0 0;font-size:12px;">รวมจาก ${n} ทีมคนดังที่โหลดแล้ว (ไม่รวมที่ซ่อน) • EO = % ถือ + % เป็นกัปตัน</p>
      </div>
      <div class="muted ui-fs-12">ถือครบทุกทีม: <strong>${templateCount}</strong> คน</div>
    </div>
    <div class="consensus-list">${rowsHtml}</div>`;
}

function renderCreatorResult(res) {
  creatorLoadedOnce = true;
  renderCreatorConsensus();
  $("#creatorResultArea")?.classList.remove("hidden");
  const m = res.manager;
  const chipStr = res.active_chip ? ` • ใช้ Chip: ${res.active_chip.toUpperCase()}` : "";
  $("#creatorTeamTitle").textContent = `${m.team_name} (${m.player_name})`;
  const tid = Number(res.__teamId || m.team_id || m.id || 0);
  if (tid && m.overall_rank) {
    updateCreatorButtonRank(tid, m.overall_rank);
    sortCreatorPresetContainer($("#creatorPresetsThai"));
    sortCreatorPresetContainer($("#creatorPresets"));
  }
  const profileLink = tid
    ? ` • <a href="https://fantasy.premierleague.com/entry/${tid}/history" target="_blank" rel="noopener">🔗 โปรไฟล์ FPL</a>`
    : "";
  $("#creatorTeamSub").innerHTML = `Team ID <strong>${tid || "-"}</strong> • อันดับโลก #${Number(m.overall_rank || 0).toLocaleString()}${chipStr}${profileLink}`;
  const liveRes = res.__live || null;
  if (liveRes && liveRes.total_live_pts != null) {
    $("#creatorGwBadge").textContent = `GW${res.gw} • ${liveRes.total_live_pts} แต้ม`;
  } else {
    $("#creatorGwBadge").textContent = `ข้อมูล GW${res.gw}`;
  }
  $("#creatorPtsBadge").textContent = `${Number(m.overall_points).toLocaleString()} pts`;
  $("#creatorFetchMeta").innerHTML = `🕒 <strong>ดึงข้อมูลล่าสุดเมื่อ: ${res.fetched_at_thai} (เวลาไทย)</strong> • แสดงทีม GW${res.gw}`;
  const liveById = new Map((liveRes?.players || []).map((lp) => [Number(lp.id), lp]));
  const withLive = (arr) => (arr || []).map((p) => {
    const lp = liveById.get(Number(p.id));
    return lp ? { ...p, live_pts: Number(lp.pts || 0), live_mult: Number(lp.mult || 0) } : p;
  });
  const lineupForRender = { ...res.lineup, starters: withLive(res.lineup?.starters), bench: withLive(res.lineup?.bench) };
  renderPitchNodes(lineupForRender, "creator");
}

async function loadCreatorTeam(teamId) {
  if (!teamId) return null;
  const id = Number(teamId);
  const reqSeq = ++creatorReqSeq;
  showError("");
  $$("[data-creator-id]").forEach(b => b.classList.toggle("active", Number(b.dataset.creatorId) === id));
  try {
    const cached = creatorCache.get(id);
    if (!cached) setCreatorStatus(`กำลังดึงทีมล่าสุดของ #${id}…`);
    const res = cached || await creatorRequest(id);
    if (reqSeq !== creatorReqSeq) return res;
    if (!res?.manager || !res.lineup) {
      throw new Error("ยังโหลดข้อมูลทีมคนดังไม่ครบ กรุณาลองเลือกทีมอีกครั้ง");
    }
    res.__teamId = id;
    creatorCache.set(id, res);
    renderCreatorResult(res);
    // The lineup is usable before live points, rankings or other squads arrive.
    cachedApiGet(`/api/live/${id}`, 60000).then(live => {
      if (reqSeq !== creatorReqSeq || +live.gw !== +res.gw || responseInfo.get(live)?.saved) return;
      res.__live = live;
      renderCreatorResult(res);
    }).catch(() => {});
    return res;
  } catch (err) {
    if (reqSeq === creatorReqSeq && $("#tab-creators.active")) showError(err.message);
    return null;
  } finally {
    if (reqSeq === creatorReqSeq) {
      setCreatorStatus("");
      if ($("#tab-creators.active")) {
        refreshCreatorRanks();
      }
    }
  }
}

// Inline status instead of the full-screen overlay: a creator fetch can take a while on a cold
// server and should not lock the whole app.
function setCreatorStatus(text) {
  let el = document.getElementById("creatorLoadStatus");
  if (!el) {
    const area = document.getElementById("creatorResultArea");
    if (!area) return;
    el = document.createElement("div");
    el.id = "creatorLoadStatus";
    el.className = "muted mt-12";
    el.style.fontSize = "12.5px";
    area.insertAdjacentElement("beforebegin", el);
  }
  el.textContent = text;
  el.classList.toggle("hidden", !text);
}

// Open an in-place scout modal overlay for a creator team (without switching tabs)
function openTeamScoutModal(teamId) {
  const id = Number(teamId);
  if (!id) return showError("Invalid team ID");

  // Remove any existing overlay first
  const existing = document.getElementById("teamScoutModalOverlay");
  if (existing) existing.parentNode.removeChild(existing);

  Promise.all([creatorRequest(id), apiGet(`/api/live/${id}`).catch(() => null)]).then(([res, liveRes]) => {
    if (!res) return showError("ดึงข้อมูลไม่สำเร็จ");

    const esc = (s) =>
      String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
    const m = res.manager || {};
    const tid = Number(res.__teamId || m.team_id || m.id || id);
    const gw = res.gw || 0;
    const eventPoints = liveRes && liveRes.total_live_pts != null
      ? liveRes.total_live_pts
      : (m.event_points != null ? m.event_points : null);
    const overallPoints = m.overall_points || 0;
    const overallRank = m.overall_rank || 0;
    const liveById = new Map((liveRes?.players || []).map((lp) => [Number(lp.id), lp]));

    const overlay = document.createElement("div");
    overlay.id = "teamScoutModalOverlay";
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    overlay.setAttribute("tabindex", "-1");
    overlay.style.cssText =
      "position:fixed;inset:0;padding:10px;box-sizing:border-box;background:rgba(0,0,0,0.55);display:flex;align-items:center;justify-content:center;z-index:10000;";

    const pillStyle = "font-size:11px;font-weight:700;padding:2px 8px;border-radius:999px;background:var(--bg-card);border:1px solid var(--border);";
    const pointsPill = eventPoints !== null
      ? `<span style="${pillStyle}color:var(--accent);">${esc(eventPoints)} แต้ม GW${gw}</span>`
      : "";
    overlay.innerHTML = `
      <div class="scout-modal-dialog" style="background:var(--bg-card);border-radius:14px;width:100%;max-width:520px;max-height:90vh;overflow-y:auto;box-shadow:0 20px 50px rgba(0,0,0,0.35);">
        <div class="scout-modal-header" style="display:flex;align-items:flex-start;justify-content:space-between;gap:10px;padding:14px 16px;border-bottom:1px solid var(--border);background:var(--bg-soft);position:sticky;top:0;z-index:2;">
          <div style="min-width:0;flex:1;">
            <div style="font-size:16px;font-weight:700;line-height:1.25;overflow-wrap:anywhere;">👁️ ${esc(m.team_name || "")}</div>
            <div style="font-size:12px;color:var(--muted);margin-top:2px;">${esc(m.player_name || "")} · Team ID #${tid} · OR #${Number(overallRank).toLocaleString()}</div>
            <div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:6px;">
              <span style="${pillStyle}">GW${gw}</span>
              ${pointsPill}
              <span style="${pillStyle}">${Number(overallPoints).toLocaleString()} แต้มรวม</span>
            </div>
          </div>
          <button type="button" class="scout-modal-close" aria-label="ปิด" style="flex:0 0 36px;width:36px;height:36px;border-radius:10px;border:1px solid var(--border);background:var(--bg-card);color:var(--text);font-size:18px;line-height:1;cursor:pointer;display:flex;align-items:center;justify-content:center;">✕</button>
        </div>
        <div class="scout-modal-body" style="padding:12px;"></div>
      </div>`;

    const starters = [...(res.lineup?.starters || [])];
    const bench = [...(res.lineup?.bench || [])];

    const renderPlayerCard = (p, compact) => {
      const kit = typeof renderKitSvg === "function" ? renderKitSvg(p.team_short || "", p.pos) : "";
      const cap = p.is_captain ? `<span class="copy-pitch-cap" title="กัปตัน">C</span>` : "";
      const vc = p.is_vice_captain ? `<span class="copy-pitch-cap" title="รองกัปตัน">VC</span>` : "";
      const posLabel = p.pos_name || ({ 1: "GK", 2: "DEF", 3: "MID", 4: "FWD" }[Number(p.pos)] || "");
      const lp = liveById.get(Number(p.id));
      const mult = lp ? Number(lp.mult || 0) : 0;
      const displayPts = lp ? (!compact && mult > 1 ? Number(lp.pts || 0) * mult : Number(lp.pts || 0)) : null;
      let ptsStyle = "background:#ffffff;color:#111827;border:1px solid rgba(0,0,0,0.08);";
      if (displayPts !== null && displayPts >= 10) ptsStyle = "background:#16a34a;color:#fff;border:1px solid rgba(255,255,255,0.85);";
      else if (displayPts !== null && displayPts >= 4) ptsStyle = "background:#dcfce7;color:#14532d;border:1px solid #86efac;";
      const ptsText = displayPts !== null ? esc(displayPts) : "–";
      const ptsBadge = `<div style="font-size:12px;font-weight:800;padding:1px 7px;border-radius:999px;display:inline-block;margin:2px auto;line-height:1.25;${ptsStyle}">${ptsText}</div>`;
      const meta = compact
        ? `<span style="font-weight:700;color:var(--muted);">${esc(posLabel)}</span><span style="opacity:0.45;">·</span><span class="copy-pitch-team" style="padding:1px 4px;border-radius:4px;">${esc(p.team_short || "")}</span>`
        : `<span class="copy-pitch-team" style="padding:1px 4px;border-radius:4px;">${esc(p.team_short || "")}</span><span class="copy-pitch-cost">${fmtCost(p.now_cost)}</span>`;
      return `<div class="copy-pitch-card" style="width:100%;max-width:96px;min-width:0;text-align:center;"><div class="copy-pitch-kit">${kit}${cap}${vc}</div><div class="copy-pitch-name" title="${esc(p.web_name)}" style="font-size:11px;font-weight:700;line-height:1.2;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%;">${esc(p.web_name)}</div>${ptsBadge}<div class="copy-pitch-meta" style="display:flex;align-items:center;justify-content:center;gap:4px;flex-wrap:nowrap;font-size:10px;line-height:1.2;margin-top:2px;">${meta}</div></div>`;
    };

    const starterRowsHtml = [1, 2, 3, 4]
      .map((pos) => starters.filter((p) => Number(p.pos) === pos))
      .filter((arr) => arr.length > 0)
      .map((arr) => `<div class="copy-pitch-row" style="display:grid;grid-template-columns:repeat(${arr.length},minmax(0,1fr));gap:4px;justify-items:center;">${arr.map((p) => renderPlayerCard(p, false)).join("")}</div>`)
      .join("");

    const benchHtml = bench.length > 0
      ? `<div style="margin-top:10px;padding:10px 8px;border-radius:10px;background:var(--bg-soft);border:1px solid var(--border);">
          <div style="font-size:11px;font-weight:700;color:var(--muted);margin-bottom:6px;">ตัวสำรอง (เบนช์)</div>
          <div class="copy-pitch-row" style="display:grid;grid-template-columns:repeat(${bench.length},minmax(0,1fr));gap:4px;justify-items:center;">${bench.map((p) => renderPlayerCard(p, true)).join("")}</div>
        </div>`
      : "";

    const bodyEl = overlay.querySelector(".scout-modal-body");
    bodyEl.innerHTML = `
      <div class="copy-pitch-field" style="padding:12px 6px;gap:10px;">${starterRowsHtml}</div>
      ${benchHtml}`;

    document.body.appendChild(overlay);

    const closeBtnEl = overlay.querySelector(".scout-modal-close");
    const onEsc = (e) => {
      if (e.key === "Escape") closeModal();
    };
    const closeModal = () => {
      document.removeEventListener("keydown", onEsc);
      if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
    };
    if (closeBtnEl) {
      closeBtnEl.addEventListener("click", (e) => {
        e.stopPropagation();
        closeModal();
      });
    }
    overlay.addEventListener("click", (e) => {
      if (e.target === overlay) closeModal();
    });
    document.addEventListener("keydown", onEsc);
  }).catch((err) => {
    showError(err.message);
  });
}

window.FPLTabs = window.FPLTabs || {};
window.FPLTabs.creators = { loadAllCreatorsForConsensus, runCopyCreatorCompare, renderCreatorConsensus, loadCreatorTeam, openTeamScoutModal, refreshCreatorRanks };
})();
