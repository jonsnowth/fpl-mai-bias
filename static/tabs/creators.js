/* FPL ไร้อคติ — Tab: FPL creators (team view, consensus, copy-compare) (lazy-loaded by app.js via loadTabModule("creators")).
 * Shares app.js globals ($, $$, apiGet, state, showError, ...).
 * Exposes window.FPLTabs.creators = { loadAllCreatorsForConsensus, runCopyCreatorCompare, renderCreatorConsensus, loadCreatorTeam }.
 */
(function () {
"use strict";

const CREATOR_CONSENSUS_CONCURRENCY = 4;

let creatorConsensusInFlight = null;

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
    while (next < ids.length) {
      const id = ids[next++];
      try {
        const res = await apiGet(`/api/creator/${id}`);
        creatorCache.set(id, res);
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
      creatorData = await apiGet(`/api/creator/${creatorId}`);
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
          <span class="consensus-name"><span class="pos-pill pos-${p.pos}">${p.pos_name}</span> <strong>${p.web_name}</strong> <span class="muted">${p.team_short}</span>${tag}</span>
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
    <div class="section-toolbar" style="margin-bottom:8px;">
      <div>
        <h3 style="margin:0;">🧭 Creator Consensus / Effective Ownership</h3>
        <p class="muted" style="margin:4px 0 0;font-size:12px;">รวมจาก ${n} ทีมคนดังที่โหลดแล้ว (ไม่รวมที่ซ่อน) • EO = % ถือ + % เป็นกัปตัน</p>
      </div>
      <div class="muted" style="font-size:12px;">ถือครบทุกทีม: <strong>${templateCount}</strong> คน</div>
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
  const tid = Number(res.__teamId || m.id || 0);
  const profileLink = tid
    ? ` • <a href="https://fantasy.premierleague.com/entry/${tid}/history" target="_blank" rel="noopener">🔗 โปรไฟล์ FPL</a>`
    : "";
  $("#creatorTeamSub").innerHTML = `Team ID <strong>${tid || "-"}</strong> • อันดับโลก #${Number(m.overall_rank || 0).toLocaleString()}${chipStr}${profileLink}`;
  $("#creatorGwBadge").textContent = `ข้อมูล GW${res.gw}`;
  $("#creatorPtsBadge").textContent = `${Number(m.overall_points).toLocaleString()} pts`;
  $("#creatorFetchMeta").innerHTML = `🕒 <strong>ดึงข้อมูลล่าสุดเมื่อ: ${res.fetched_at_thai} (เวลาไทย)</strong> • แสดงทีม GW${res.gw}`;
  renderPitchNodes(res.lineup, "creator");
}

async function loadCreatorTeam(teamId) {
  if (!teamId) return null;
  const id = Number(teamId);
  creatorReqSeq += 1; // bump sequence so stale responses never overwrite the latest request
  const reqSeq = creatorReqSeq;
  showError("");
  $$("[data-creator-id]").forEach((b) =>
    b.classList.toggle("active", Number(b.dataset.creatorId) === id)
  );
  if (creatorCache.has(id)) {
    const cached = creatorCache.get(id);
    renderCreatorResult(cached);
    return cached;
  }
  try {
    setCreatorStatus(`⏳ กำลังดึงทีมล่าสุดของ #${id}...`);
    const res = await apiGet(`/api/creator/${id}`);
    if (creatorReqSeq !== reqSeq) {
      // stale response from an older request; ignore it
      return res;
    }
    res.__teamId = id;
    creatorCache.set(id, res);
    renderCreatorResult(res);
    return res;
  } catch (err) {
    showError(err.message);
    return null;
  } finally {
    setCreatorStatus("");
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

  // Build the modal overlay
  const overlay = document.createElement("div");
  overlay.id = "teamScoutModalOverlay";
  overlay.setAttribute("role", "dialog");
  overlay.setAttribute("aria-modal", "true");
  overlay.setAttribute("tabindex", "-1");
  overlay.style.position = "fixed";
  overlay.style.top = "0";
  overlay.style.left = "0";
  overlay.style.width = "100%";
  overlay.style.height = "100%";
  overlay.style.background = "rgba(0,0,0,0.4)";
  overlay.style.display = "flex";
  overlay.style.alignItems = "center";
  overlay.style.justifyContent = "center";
  overlay.style.zIndex = "10000";
  overlay.innerHTML = `
    <div class="scout-modal-overlay" style="
      background: var(--bg-card);
      border-radius: 12px;
      width: 90%;
      max-width: 900px;
      max-height: 90vh;
      overflow-y: auto;
      box-shadow: 0 25px 50px rgba(0,0,0,0.3);
      animation: modalIn 0.3s ease-out;
    ">
      <button class="scout-modal-close" aria-label="ปิด modal" style="
        position: absolute;
        top: 12px;
        right: 12px;
        width: 32px;
        height: 32px;
        border: none;
        background: transparent;
        font-size: 24px;
        color: var(--muted);
        cursor: pointer;
      ">×</button>
      <div class="scout-modal-card" style="
        width: 100%;
        max-width: 800px;
        margin: 24px auto;
        background: var(--bg);
        border-radius: 8px;
        overflow: hidden;
        animation: cardIn 0.3s ease-out;
      ">
        <div class="scout-modal-header" style="
          display: flex;
          align-items: center;
          gap: 16px;
          padding: 16px 20px;
          border-bottom: 1px solid var(--border);
          background: var(--bg-soft);
        ">
          <span class="scout-modal-title" style="font-size:18px;font-weight:600;">ดูทีมเหย้าผู้จัดการ</span>
        </div>
        <div class="scout-modal-body" style="padding: 20px;">
          <div class="scout-modal-loading" style="text-align:center;padding:40px;color:var(--muted);">กำลังดึงข้อมูล...</div>
        </div>
      </div>
    </div>`;

  document.body.appendChild(overlay);

  // Escape helper (order matches the one used in renderCreatorResult)
  const esc = (s) =>
    String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");

  // Fetch creator data
  apiGet(`/api/creator/${id}`).then((res) => {
    if (!res) return showError("ดึงข้อมูลไม่สำเร็จ");

    const m = res.manager;
    const tid = Number(res.__teamId || m.id || 0);

    // Render team header with team ID, overall rank, GW badge, pts, and FPL profile link
    const header = document.createElement("div");
    const profileLink = tid
      ? ` • <a href="https://fantasy.premierleague.com/entry/${tid}/history" target="_blank" rel="noopener">🔗 โปรไฟล์ FPL</a>`
      : "";
    header.innerHTML = `
      <div class="scout-modal-header" style="
        display: flex;
        align-items: center;
        gap: 16px;
        padding: 16px 20px;
        border-bottom: 1px solid var(--border);
        background: var(--bg-soft);
      ">
        <span class="scout-modal-title" style="font-size:18px;font-weight:600;">ดูทีมเหย้าผู้จัดการ</span>
        <div style="font-size:16;font-weight:600;color:var(--text);">${esc(m.team_name || "")}</div>
        <div style="font-size:13;color:var(--muted);">ผู้จัดการ: ${esc(m.player_name || "")}</div>
        <div style="font-size:12;color:var(--muted);">Team ID: <strong>${tid || "-"}</strong></div>
      </div>`;

    // Render pitch using the copy-pitch-field structure (same as copy-compare)
    const body = document.querySelector("#teamScoutModalOverlay .scout-modal-body");
    if (body) {
      body.innerHTML = "";
      const pitchContainer = document.createElement("div");
      pitchContainer.className = "copy-pitch-field";
      pitchContainer.style.width = "100%";
      pitchContainer.style.maxWidth = "720px";
      pitchContainer.style.margin = "20px auto 0";

      const starters = [...(res.lineup.starters || [])];
      const bench = [...(res.lineup.bench || [])];

      // Render pitch cards using the renderPitchCard pattern (copy-pitch-card / copy-pitch-kit / copy-pitch-name / copy-pitch-meta)
      // Group starters into 4 rows: GKP(1), DEF(2), MID(3), FWD(4)
      const rows = [1, 2, 3, 4]
        .map((pos) => starters.filter((p) => Number(p.pos) === pos))
        .filter((arr) => arr.length > 0);

      const pitchRowsHtml = rows
        .map((arr) =>
          `<div class="copy-pitch-row" style="display:flex;align-items:center;justify-content:center;gap:8px;">
             ${arr.map((p) => {
               const kit = typeof renderKitSvg === "function" ? renderKitSvg(p.team_short || "", p.pos) : "";
               // renderKitSvg returns raw HTML (<svg> or <img>), render it directly as inner HTML inside .copy-pitch-kit
               const cap = p.is_captain ? `<span class="copy-pitch-cap" title="กัปตัน">C</span>` : "";
               const vc = p.is_vice_captain ? `<span class="copy-pitch-cap" title="รองกัปตัน">VC</span>` : "";
               return `
                 <div class="copy-pitch-card">
                   <div class="copy-pitch-kit">${kit}${cap}${vc}</div>
                   <div class="copy-pitch-name" title="${esc(p.web_name)}">${esc(p.web_name)}</div>
                   <div class="copy-pitch-meta">
                     <span class="copy-pitch-xpts">${Number(p.xpts || 0).toFixed(1)}</span>
                     <span class="copy-pitch-team">${esc(p.team_short)}</span>
                     <span class="copy-pitch-cost">${fmtCost(p.now_cost)}</span>
                   </div>
                 </div>`;
             }).join("")}
           </div>`
        )
        .join("");

      pitchContainer.innerHTML = pitchRowsHtml;

      // Bench row (compact)
      const benchHtml = bench.length
        ? `<div class="copy-pitch-row" style="display:flex;align-items:center;justify-content:center;gap:8px;padding:6px 0;margin-top:6px;border-top:1px solid var(--border);border-radius:8px;background:var(--bg-soft);">
             <span style="font-size:11color:var(--muted);">เบนช์</span>
             ${bench.map((p) => {
               const kit = typeof renderKitSvg === "function" ? renderKitSvg(p.team_short || "", p.pos) : "";
               const cap = p.is_captain ? `<span class="copy-pitch-cap" title="กัปตัน">C</span>` : "";
               const vc = p.is_vice_captain ? `<span class="copy-pitch-cap" title="รองกัปตัน">VC</span>` : "";
               return `
                 <div class="copy-pitch-card" style="flex:1;">
                   <div class="copy-pitch-kit">${kit}</div>
                   <div class="copy-pitch-name" style="font-size:10px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(p.web_name)}</div>
                   <div class="copy-pitch-meta" style="font-size:9px;">
                     <span>${esc(p.pos_name || p.pos)}</span>
                     <span>${cap}${vc}</span>
                   </div>
                 </div>`;
             }).join("")}
           </div>`
        : "";

      if (benchHtml) {
        pitchContainer.innerHTML += benchHtml;
      }

      // Insert header first, then pitch container
      body.appendChild(header);
      body.appendChild(pitchContainer);
    }

    // Close button handler
    const closeModal = () => {
      if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
    };

    // Esc key to close
    const onEsc = (e) => {
      if (e.key === "Escape") closeModal();
    };
    document.addEventListener("keydown", onEsc);

    // Backdrop click to close
    overlay.addEventListener("click", (e) => {
      if (e.target === overlay || e.target.classList.contains("scout-modal-overlay")) {
        closeModal();
      }
    });

    // Focus trap: return focus to body when closed (basic)
    setTimeout(() => overlay.dispatchEvent(new Event("modal:open")), 100);
  }).catch((err) => {
    showError(err.message);
    if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
  });
}

window.FPLTabs = window.FPLTabs || {};
window.FPLTabs.creators = { loadAllCreatorsForConsensus, runCopyCreatorCompare, renderCreatorConsensus, loadCreatorTeam, openTeamScoutModal };
})();
