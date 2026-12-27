/* FPL ไร้อคติ — BIAS Mode (20 teams live) (lazy-loaded via loadTabModule("biasmode")).
 * Exposes window.FPLTabs.biasmode = { renderBiasGrid, refreshTeamWithBias, scheduleBiasRecalc }.
 */
(function () {
"use strict";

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
    state.transferData = null;
    if (typeof transfersLoadedForTeam !== "undefined") transfersLoadedForTeam = null;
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
    const inputTitle = delta
      ? `ค่าโมเดล ${baseVal.toFixed(2)} · ปรับ ${delta > 0 ? "+" : ""}${delta.toFixed(2)} · พิมพ์แก้ประตูคาดหวัง (ทีละ 0.25)`
      : "พิมพ์แก้ประตูคาดหวัง (ทีละ 0.25)";
    return `
      <div class="bias-side ${sideCls} ${owned ? "is-owned" : ""} ${delta ? "is-biased" : ""}" data-hover-tid="${tid}">
        <span class="bias-team-id">
          <span class="bias-team-pill${isLight ? " is-light" : ""}" style="background:${kit.body};color:${fg};">${shortName}</span>
          ${owned ? `<span class="bias-own-badge" title="นักเตะของคุณในทีมนี้">👤${owned}</span>` : ""}
        </span>
        <div class="bias-stepper">
          <button class="bias-step-btn" type="button" data-bias-tid="${tid}" data-delta="-0.25">−</button>
          <input class="bias-num-input ${valCls}" type="number" step="0.25" min="0.1" max="5.0" value="${val}" data-bias-input-tid="${tid}" data-base-goal="${baseVal.toFixed(2)}" title="${inputTitle}" />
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

window.FPLTabs = window.FPLTabs || {};
window.FPLTabs.biasmode = { renderBiasGrid, refreshTeamWithBias, scheduleBiasRecalc };
})();
