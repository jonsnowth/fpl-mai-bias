/* FPL NBA — Mini-League Intelligence Suite & NBCC League (#165167)
 * Lazy-loaded by app.js via loadTabModule("nbcc").
 * Exposes window.FPLTabs.nbcc = { load, loadIntelForLeague }.
 */
(function () {
  "use strict";

  const NBCC_LEAGUE_ID = 165167;
  const BUMP_COLORS = [
    "#10b981", "#38bdf8", "#f59e0b", "#ec4899", "#a78bfa", "#f97316",
    "#22d3ee", "#84cc16", "#f43f5e", "#60a5fa", "#fbbf24", "#c084fc",
    "#2dd4bf", "#fb7185", "#4ade80", "#818cf8", "#e879f9", "#facc15",
  ];
  const POS_LABEL = { 1: "GKP", 2: "DEF", 3: "MID", 4: "FWD" };
  const CHIP_LABEL = { bboost: "BB", "3xc": "TC", freehit: "FH", wildcard: "WC" };
  const WHATIF_META = {
    goal: { label: "⚽ +1 ประตู", ptsForPos: (pos) => (pos <= 2 ? 6 : pos === 3 ? 5 : 4) },
    assist: { label: "🅰️ +1 แอสซิสต์", ptsForPos: () => 3 },
    cs_lost: { label: "💔 คลีนชีตแตก", ptsForPos: (pos) => (pos <= 2 ? -4 : pos === 3 ? -1 : 0) },
    yellow: { label: "🟨 ใบเหลือง", ptsForPos: () => -1 },
  };

  let nbccCache = null;
  let selectedScoreGw = null;
  let sortMode = "prize"; // "prize" | "pts"
  let gwOrder = "desc"; // "desc" | "asc"
  let gwFilter = "all";
  let memberFilter = "all";
  let expandedGws = new Set();
  let wiredOnce = false;
  let whatIfEvents = []; // [{ uid, pid, name, pos, type, ptsDelta, owners }]
  let whatIfUid = 1;
  let includeProvisionalBonus = true;
  let intelReqSeq = 0;
  const gwDetailsCache = new Map(); // key: "${leagueId}:${gw}" -> { gw, rows: [{entry, captain, starters, played}] }
  let gwDetailsSeq = 0;
  const gwDetailsInflight = new Set(); // cache keys currently being fetched (avoid duplicate requests)

  const esc = (s) =>
    String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");

  const isSafeUrl = (src) => typeof src === "string" && /^https?:\/\//i.test(src);

  function renderBadge(src, name = "") {
    if (isSafeUrl(src)) {
      return `<img class="nbcc-badge" src="${esc(src)}" alt="${esc(name)}" loading="lazy" referrerpolicy="no-referrer" />`;
    }
    return `<span class="nbcc-badge nbcc-badge-empty" aria-hidden="true"></span>`;
  }

  const fmtBaht = (val) => {
    const n = Number(val || 0);
    return `${Number.isInteger(n) ? n.toLocaleString("th-TH") : n.toFixed(2)}฿`;
  };

  function bindTeamLinks(root) {
    if (!root) return;
    root.querySelectorAll(".nbcc-team-link").forEach((btn) => {
      btn.addEventListener("click", () => {
        const eid = Number(btn.dataset.entry);
        if (!eid) return;
        loadTabModule("creators").then((m) => m.openTeamScoutModal(eid)).catch((err) => showError(err.message));
      });
    });
  }

  function wireControls() {
    if (wiredOnce) return;
    wiredOnce = true;

    $("#nbccRefreshBtn")?.addEventListener("click", () => loadNbccLeague(true));

    $("#nbccDeepScanBtn")?.addEventListener("click", () => {
      runDeepScan(NBCC_LEAGUE_ID, $("#nbccDeepScanCard"));
    });

    $("#nbccCopyLineTextBtn")?.addEventListener("click", () => {
      if (!nbccCache) {
        showError("กรุณารอโหลดข้อมูลลีกก่อนคัดลอกครับ");
        return;
      }
      copyLeagueLineText(nbccCache);
    });

    $("#nbccShareLineBtn")?.addEventListener("click", () => {
      if (!nbccCache) {
        showError("กรุณารอโหลดข้อมูลลีกก่อนแชร์รูปครับ");
        return;
      }
      shareLeagueGwPng(nbccCache);
    });

    $("#nbccSortPrizeBtn")?.addEventListener("click", () => {
      sortMode = "prize";
      $("#nbccSortPrizeBtn")?.classList.replace("btn-secondary", "btn-primary");
      $("#nbccSortPtsBtn")?.classList.replace("btn-primary", "btn-secondary");
      renderLeaderboard();
    });

    $("#nbccSortPtsBtn")?.addEventListener("click", () => {
      sortMode = "pts";
      $("#nbccSortPtsBtn")?.classList.replace("btn-secondary", "btn-primary");
      $("#nbccSortPrizeBtn")?.classList.replace("btn-primary", "btn-secondary");
      renderLeaderboard();
    });

    $("#nbccGwFilter")?.addEventListener("change", (e) => {
      gwFilter = e.target.value || "all";
      if (gwFilter !== "all") expandedGws.add(Number(gwFilter));
      renderHistory();
    });

    $("#nbccMemberFilter")?.addEventListener("change", (e) => {
      memberFilter = e.target.value || "all";
      renderHistory();
    });

    $("#nbccOrderToggle")?.addEventListener("click", (e) => {
      gwOrder = gwOrder === "desc" ? "asc" : "desc";
      e.currentTarget.dataset.order = gwOrder;
      e.currentTarget.textContent = gwOrder === "desc" ? "⬇️ ล่าสุดก่อน" : "⬆️ GW1 ก่อน";
      renderHistory();
    });
  }

  function roundMoney(n) {
    return Math.round((Number(n) || 0) * 100) / 100;
  }

  function sortPrizeRows(rows) {
    return [...rows].sort(
      (a, b) =>
        Number(b.total_prize || 0) - Number(a.total_prize || 0) ||
        Number(b.wins_1st || 0) - Number(a.wins_1st || 0) ||
        Number(b.wins_2nd || 0) - Number(a.wins_2nd || 0) ||
        Number(b.wins_3rd || 0) - Number(a.wins_3rd || 0) ||
        Number(b.total || 0) - Number(a.total || 0)
    );
  }

  function sortStandingRows(rows) {
    return [...rows].sort(
      (a, b) =>
        Number(b.total || 0) - Number(a.total || 0) ||
        Number(a.rank || 9999) - Number(b.rank || 9999) ||
        String(a.entry_name || "").toLowerCase().localeCompare(String(b.entry_name || "").toLowerCase())
    );
  }

  function mergeLiveGwRows(rows, liveRows) {
    const liveByEntry = new Map();
    for (const liveRow of liveRows) {
      const eid = Number(liveRow?.entry || 0);
      if (eid) liveByEntry.set(eid, liveRow);
    }
    return (Array.isArray(rows) ? rows : []).map((row) => {
      const liveRow = liveByEntry.get(Number(row.entry));
      if (!liveRow) return { ...row };
      const livePoints = Number(liveRow.live_points || 0);
      const projectedPrize = Number(liveRow.projected_prize || 0);
      const place = Number(liveRow.place || 0);
      const gotPodium = projectedPrize > 0;
      return {
        ...row,
        total: Number(row.total || 0) + livePoints,
        total_prize: roundMoney(Number(row.total_prize || 0) + projectedPrize),
        podiums: Number(row.podiums || 0) + (gotPodium ? 1 : 0),
        wins_1st: Number(row.wins_1st || 0) + (gotPodium && place === 1 ? 1 : 0),
        wins_2nd: Number(row.wins_2nd || 0) + (gotPodium && place === 2 ? 1 : 0),
        wins_3rd: Number(row.wins_3rd || 0) + (gotPodium && place === 3 ? 1 : 0),
      };
    });
  }

  function getEffectiveLeaderboardView(data) {
    const sum = data?.summary || {};
    const history = Array.isArray(data?.gw_history) ? data.gw_history : [];
    const historyGws = history.map((g) => Number(g?.gw)).filter((n) => Number.isFinite(n) && n > 0);
    const live = data?.live_gw;
    const liveGw = Number(live?.gw || 0);
    const pendingOfficial = Boolean(
      live &&
        live.all_fixtures_finished === true &&
        liveGw > 0 &&
        !history.some((g) => Number(g?.gw) === liveGw)
    );
    if (!pendingOfficial) {
      return {
        standings: Array.isArray(data?.standings) ? data.standings : [],
        prize_leaderboard: Array.isArray(data?.prize_leaderboard) ? data.prize_leaderboard : [],
        latestGw: historyGws.length ? Math.max(...historyGws) : Number(sum.total_gws || 0),
        totalGws: Number(sum.total_gws || 0),
        totalPayout: Number(sum.total_payout || 0),
        pendingOfficial: false,
        topEarner: sum.top_earner || null,
        leader: sum.leader || null,
      };
    }

    const liveRows = Array.isArray(live.rows) ? live.rows : [];
    const projectedTotal = liveRows.reduce((acc, r) => acc + Number(r?.projected_prize || 0), 0);
    const prize_leaderboard = sortPrizeRows(mergeLiveGwRows(data?.prize_leaderboard || [], liveRows));
    const standings = sortStandingRows(mergeLiveGwRows(data?.standings || [], liveRows)).map((row, idx) => ({
      ...row,
      rank: idx + 1,
    }));
    return {
      standings,
      prize_leaderboard,
      latestGw: liveGw,
      totalGws: Number(sum.total_gws || 0) + 1,
      totalPayout: roundMoney(Number(sum.total_payout || 0) + projectedTotal),
      pendingOfficial: true,
      topEarner: prize_leaderboard[0] || null,
      leader: standings[0] || null,
    };
  }

  function renderKpis(data) {
    const grid = $("#nbccKpiGrid");
    if (!grid) return;
    const sum = data.summary || {};
    const view = getEffectiveLeaderboardView(data);
    const top = view.pendingOfficial ? view.topEarner : sum.top_earner;
    const leader = view.pendingOfficial ? view.leader : sum.leader;
    const totalGws = view.totalGws;
    const totalPayout = view.totalPayout;
    const inProg = view.pendingOfficial
      ? ` · GW${view.latestGw} รอ FPL ปิดยอดทางการ`
      : sum.in_progress_gw
        ? ` · GW${sum.in_progress_gw} กำลังแข่ง`
        : "";
    const meta = $("#nbccMeta");
    if (meta) {
      meta.textContent = `ลีก #${data.league_id} · สรุปแล้ว ${totalGws} GW${inProg} · คิดจากคะแนนประจำวีค (ไม่หักแต้ม Hit)`;
    }
    const title = $("#nbccTitle");
    if (title && data.league_name) {
      title.textContent = `💰 ${data.league_name}`;
    }

    const kpiGwSub = view.pendingOfficial
      ? esc(`GW${view.latestGw} รอ FPL ปิดยอดทางการ`)
      : sum.in_progress_gw
        ? esc(`GW${sum.in_progress_gw} รอจบวีค`)
        : "อัปเดตล่าสุด";

    grid.innerHTML = `
      <div class="nbcc-kpi-card">
        <span class="nbcc-kpi-label">จำนวน GW ที่สรุปแล้ว</span>
        <strong class="nbcc-kpi-val num">${esc(totalGws)} GW</strong>
        <span class="nbcc-kpi-sub muted">${kpiGwSub}</span>
      </div>
      <div class="nbcc-kpi-card">
        <span class="nbcc-kpi-label">เงินรางวัลรวม (38 GW)</span>
        <strong class="nbcc-kpi-val num nbcc-money">${fmtBaht(120 * 38)}</strong>
        <span class="nbcc-kpi-sub muted">แจกแล้ว ${fmtBaht(totalPayout)} (${esc(totalGws)}/38 GW)</span>
      </div>
      <div class="nbcc-kpi-card">
        <span class="nbcc-kpi-label">แชมป์เงินรางวัลสะสม</span>
        <strong class="nbcc-kpi-val">${top ? esc(top.entry_name) : "–"}</strong>
        <span class="nbcc-kpi-sub muted">${top ? `${fmtBaht(top.total_prize)} (${esc(top.podiums)} โพเดียม)` : "–"}</span>
      </div>
      <div class="nbcc-kpi-card">
        <span class="nbcc-kpi-label">จ่าฝูงคะแนนรวม</span>
        <strong class="nbcc-kpi-val">${leader ? esc(leader.entry_name) : "–"}</strong>
        <span class="nbcc-kpi-sub muted">${leader ? `${Number(leader.total || 0).toLocaleString("th-TH")} คะแนน` : "–"}</span>
      </div>
    `;
  }

  function renderLeaderboard() {
    const tbody = $("#nbccLeaderboardTable tbody");
    if (!tbody || !nbccCache) return;
    const view = getEffectiveLeaderboardView(nbccCache);
    const rows = sortMode === "pts" ? view.standings : view.prize_leaderboard;
    const totalGws = view.totalGws;
    const latestGw = view.latestGw;
    const pendingOfficial = view.pendingOfficial;
    const gwMeta = $("#nbccLeaderboardGwMeta");
    if (gwMeta) {
      gwMeta.textContent =
        latestGw > 0
          ? pendingOfficial
            ? `· อัปเดตล่าสุด GW${latestGw} (FPL ยังไม่ปิดยอดทางการ)`
            : `· อัปเดตล่าสุด GW${latestGw}`
          : "";
    }
    if (!rows.length) {
      tbody.innerHTML = `<tr><td colspan="8" class="muted">ไม่พบข้อมูลสมาชิกในลีก</td></tr>`;
      return;
    }

    const totalPayout = view.totalPayout;
    const totalRowLabel = pendingOfficial
      ? `รวมเงินรางวัลทั้งหมด (ถึง GW${latestGw} · ${totalGws} GW · รอ FPL ปิดยอดทางการ)`
      : `รวมเงินรางวัลทั้งหมด (${latestGw > 0 ? `ถึง GW${latestGw} · ` : ""}${totalGws} GW)`;
    const totalRow = `
      <tr class="nbcc-total-row" style="border-top:2px solid var(--border);background:var(--bg-soft);font-weight:700;">
        <td colspan="7" style="text-align:right;">${esc(totalRowLabel)}</td>
        <td class="num"><strong class="nbcc-money">${fmtBaht(totalPayout)}</strong></td>
      </tr>`;

    tbody.innerHTML =
      rows
        .map((r, idx) => {
          const isMine = Number(r.entry) === Number(state.teamId);
          const displayRank = sortMode === "pts" ? r.rank || idx + 1 : idx + 1;
          const leagueRankHint =
            sortMode === "prize" && r.rank
              ? ` <span class="muted ui-fs-11">(ลีก #${r.rank})</span>`
              : "";
          const orHtml = r.overall_rank
            ? `<div class="muted" style="font-size:11px;font-weight:400;">OR #${Number(r.overall_rank).toLocaleString("th-TH")}</div>`
            : "";
          return `
          <tr${isMine ? ' class="league-my-row"' : ""}>
            <td class="num"><strong>#${displayRank}</strong>${isMine ? ' <span title="ทีมของคุณ">⭐</span>' : ""}</td>
            <td>
              <button type="button" class="nbcc-team-link" data-entry="${Number(r.entry)}" title="คลิกเพื่อส่องทีม">
                <strong>${esc(r.entry_name)}</strong>
              </button>
              <span class="muted">(${esc(r.player_name)})</span>${leagueRankHint}${orHtml}
            </td>
            <td class="num"><strong>${Number(r.total || 0).toLocaleString("th-TH")}</strong></td>
            <td class="num">${r.wins_1st || 0}</td>
            <td class="num">${r.wins_2nd || 0}</td>
            <td class="num">${r.wins_3rd || 0}</td>
            <td class="num">${r.podiums || 0}</td>
            <td class="num"><strong class="nbcc-money">${fmtBaht(r.total_prize || 0)}</strong></td>
          </tr>`;
        })
        .join("") + totalRow;

    bindTeamLinks($("#nbccLeaderboardTable"));
  }

  function renderPodiumSlot(entries, placeTarget) {
    const matched = entries.filter((p) => p.place === placeTarget);
    if (!matched.length) return `<span class="muted">–</span>`;
    return matched
      .map((p) => {
        const isMine = Number(p.entry) === Number(state.teamId);
        const hitTag = p.hit > 0 ? `<span class="nbcc-hit-tag">-${Number(p.hit)}</span>` : "";
        const tieTag = p.tied ? `<span class="nbcc-tie-tag">เสมอ</span>` : "";
        return `
          <div class="nbcc-podium-item${isMine ? " is-mine" : ""}">
            <div class="nbcc-podium-name">
              <strong>${esc(p.entry_name)}</strong>
              <span class="muted">(${esc(p.player_name)})</span>
            </div>
            <div class="nbcc-podium-meta num">
              <strong>${Number(p.net_points || 0)}</strong> คะแนน ${hitTag} ${tieTag}
              <span class="nbcc-money">${fmtBaht(p.prize)}</span>
            </div>
          </div>`;
      })
      .join("");
  }

  function buildProvisionalGwEntry(data) {
    const live = data?.live_gw;
    const rows = Array.isArray(live?.rows) ? live.rows : [];
    const gw = Number(live?.gw || 0);
    if (!gw || !rows.length) return null;
    if ((data.gw_history || []).some((g) => Number(g.gw) === gw)) return null;
    const allScores = rows.map((r) => ({
      entry: r.entry,
      entry_name: r.entry_name,
      player_name: r.player_name,
      club_badge_src: r.club_badge_src || null,
      place: r.place,
      tied: Boolean(r.tied),
      net_points: Number(r.live_points || 0),
      gross_points: Number(r.live_points || 0),
      hit: 0,
      chip: r.chip || null,
      captain: r.captain || null,
      played: r.played ?? null,
      starters: r.starters ?? null,
      prize: Number(r.projected_prize || 0),
    }));
    const podium = allScores.filter((r) => r.prize > 0);
    const totalPayout = podium.reduce((sum, r) => sum + Number(r.prize || 0), 0);
    return {
      gw,
      provisional: !Boolean(live?.all_fixtures_finished),
      total_payout: totalPayout,
      podium,
      all_scores: allScores,
    };
  }

  function renderHistory() {
    const tbody = $("#nbccHistoryTable tbody");
    if (!tbody || !nbccCache) return;
    let list = [...(nbccCache.gw_history || [])];
    const prov = buildProvisionalGwEntry(nbccCache);
    if (prov) list.unshift(prov);
    if (gwOrder === "asc") list.reverse();

    if (gwFilter !== "all") {
      const targetGw = Number(gwFilter);
      list = list.filter((g) => Number(g.gw) === targetGw);
    }

    const filterId = memberFilter !== "all" ? Number(memberFilter) : null;
    if (filterId) {
      list = list.filter((g) => (g.podium || []).some((p) => Number(p.entry) === filterId));
    }

    if (!list.length) {
      tbody.innerHTML = `<tr><td colspan="4" class="muted">ไม่มีประวัติ GW ที่ตรงกับเงื่อนไข</td></tr>`;
      return;
    }

    tbody.innerHTML = list
      .map((g) => {
        const podium = g.podium || [];
        const isOpen = expandedGws.has(g.gw);
        const detailRows = (g.all_scores || [])
          .map((s) => {
            const medal = s.place === 1 ? "🥇" : s.place === 2 ? "🥈" : s.place === 3 ? "🥉" : `#${s.place}`;
            const hitStr = s.hit > 0 ? ` <span class="nbcc-hit-tag">-${Number(s.hit)}</span>` : "";
            const chipStr = s.chip ? ` <span class="cap-mini">${esc(CHIP_LABEL[s.chip] || s.chip)}</span>` : "";
            const prizeStr = s.prize > 0 ? ` · <strong class="nbcc-money">${fmtBaht(s.prize)}</strong>` : "";
            return `<div class="nbcc-all-item"><span>${medal} <strong>${esc(s.entry_name)}</strong>${chipStr}</span><span class="num"><strong>${Number(s.net_points || 0)}</strong>${hitStr}${prizeStr}</span></div>`;
          })
          .join("");

        return `
          <tr class="nbcc-gw-row" data-gw="${Number(g.gw)}" title="คลิกเพื่อดูคะแนนทุกคนใน GW${Number(g.gw)}">
            <td class="num"><strong>GW${Number(g.gw)}</strong>${g.provisional ? ' <span class="cp-pill ui-fs-10">ชั่วคราว</span>' : ""}<div class="nbcc-money" style="font-size:11px;">รวม ${fmtBaht(g.total_payout || 0)}</div><div class="muted ui-fs-11">${isOpen ? "▲ ซ่อน" : "▼ ดูทั้งหมด"}</div></td>
            <td class="nbcc-podium-cell">${renderPodiumSlot(podium, 1)}</td>
            <td class="nbcc-podium-cell">${renderPodiumSlot(podium, 2)}</td>
            <td class="nbcc-podium-cell">${renderPodiumSlot(podium, 3)}</td>
          </tr>
          ${
            isOpen
              ? `<tr class="nbcc-gw-detail-row"><td colspan="4"><div class="nbcc-all-grid">${detailRows}</div></td></tr>`
              : ""
          }`;
      })
      .join("");

    $$("#nbccHistoryTable .nbcc-gw-row").forEach((tr) => {
      tr.addEventListener("click", () => {
        const gw = Number(tr.dataset.gw);
        if (expandedGws.has(gw)) expandedGws.delete(gw);
        else expandedGws.add(gw);
        renderHistory();
      });
    });
  }

  function populateFilters(data) {
    const gwSel = $("#nbccGwFilter");
    if (gwSel) {
      const prevGw = gwSel.value || "all";
      const gws = [...(data.gw_history || [])];
      const prov = buildProvisionalGwEntry(data);
      if (prov) gws.unshift(prov);
      gwSel.innerHTML =
        `<option value="all">📅 ทุก GW (${gws.length})</option>` +
        gws
          .map((g) => `<option value="${Number(g.gw)}">GW${Number(g.gw)}${g.provisional ? " (ชั่วคราว)" : ""}</option>`)
          .join("");
      if ([...gwSel.options].some((o) => o.value === prevGw)) gwSel.value = prevGw;
    }

    const sel = $("#nbccMemberFilter");
    if (!sel) return;
    const prev = sel.value || "all";
    const members = data.standings || [];
    sel.innerHTML =
      `<option value="all">👥 ทุกคน (${members.length} ทีม)</option>` +
      members
        .map((m) => `<option value="${Number(m.entry)}">${esc(m.entry_name)} (${esc(m.player_name)})</option>`)
        .join("");
    if ([...sel.options].some((o) => o.value === prev)) sel.value = prev;
  }

  /* ==================== LIVE WHAT-IF SIMULATOR ==================== */
  function computeWhatIfRows(baseRows, prizes) {
    const deltaByEntry = new Map();
    for (const ev of whatIfEvents) {
      for (const own of ev.owners || []) {
        const eid = Number(own.entry);
        deltaByEntry.set(eid, (deltaByEntry.get(eid) || 0) + ev.ptsDelta * Number(own.mult || 1));
      }
    }
    const simRows = baseRows.map((r) => {
      const delta = deltaByEntry.get(Number(r.entry)) || 0;
      const bps = includeProvisionalBonus ? Number(r.provisional_bonus || 0) : 0;
      return {
        ...r,
        base_place: Number(r.place || 0),
        sim_bps: bps,
        sim_delta: delta,
        sim_points: Number(r.live_points || 0) + bps + delta,
      };
    });
    simRows.sort((a, b) => b.sim_points - a.sim_points || String(a.entry_name || "").toLowerCase().localeCompare(String(b.entry_name || "").toLowerCase()));
    const prizeList = Array.isArray(prizes) && prizes.length ? prizes : [60, 40, 20];
    let idx = 0;
    while (idx < simRows.length) {
      const val = simRows[idx].sim_points;
      let end = idx + 1;
      while (end < simRows.length && simRows[end].sim_points === val) end += 1;
      const k = end - idx;
      let pool = 0;
      for (let p = idx; p < Math.min(idx + k, prizeList.length); p += 1) pool += Number(prizeList[p] || 0);
      const share = pool > 0 ? (pool % k === 0 ? pool / k : Math.round((pool / k) * 100) / 100) : 0;
      const place = idx + 1;
      const tied = k > 1;
      for (let j = idx; j < end; j += 1) {
        simRows[j].sim_place = place;
        simRows[j].sim_tied = tied;
        simRows[j].sim_prize = share;
        simRows[j].rank_delta = simRows[j].base_place ? simRows[j].base_place - place : 0;
      }
      idx = end;
    }
    return simRows;
  }

  function renderLiveGw(data) {
    const card = $("#nbccLiveCard");
    if (!card) return;
    const live = data?.live_gw;
    const baseRows = Array.isArray(live?.rows) ? live.rows : [];
    if (!live || !baseRows.length) {
      card.classList.add("hidden");
      card.innerHTML = "";
      return;
    }
    card.classList.remove("hidden");
    let timeTxt = "";
    if (live.updated_at_utc) {
      const dt = new Date(live.updated_at_utc);
      if (!Number.isNaN(dt.getTime())) {
        timeTxt = ` · อัปเดต ${dt.toLocaleTimeString("th-TH", { hour: "2-digit", minute: "2-digit", hour12: false })}`;
      }
    }
    const dcAlerts = Array.isArray(live.defcon_alerts) ? live.defcon_alerts : [];
    const dcHtml = dcAlerts.length
      ? `<div class="nbcc-defcon-strip"><strong>🛡️ DefCon Live Alert:</strong> ${dcAlerts
          .map(
            (d) =>
              `<span class="nbcc-dc-chip${d.done ? " is-done" : ""}">${d.done ? "✅" : "⏳"} ${esc(d.name)} ${Number(d.dc)}/${Number(d.need)}${d.owners_count ? ` (${Number(d.owners_count)} คนมี)` : ""}</span>`
          )
          .join("")}</div>`
      : "";

    const hasAnyBps = baseRows.some((r) => Number(r.provisional_bonus || 0) > 0);
    const bpsToggleHtml = hasAnyBps
      ? `<label class="nbcc-bps-toggle"><input type="checkbox" data-bps-toggle${includeProvisionalBonus ? " checked" : ""} /> ⭐ รวมโบนัสคาดการณ์จาก BPS (+3/+2/+1)</label>`
      : "";

    card.innerHTML = `
      <div class="section-toolbar ui-wrap-gap">
        <div>
          <h3 class="ui-m0">🔴 คะแนนสด GW${Number(live.gw)}</h3>
          <p class="muted ui-sub-line">คะแนนสดประจำวีค (ยังไม่จบวีค • ไม่หักแต้ม Hit)${esc(timeTxt)}</p>
        </div>
        ${bpsToggleHtml}
      </div>
      ${dcHtml}
      <div class="table-wrap mt-8">
        <table id="nbccLiveTable" class="data-table compact">
          <thead>
            <tr>
              <th class="nbcc-col-rank">#</th>
              <th class="nbcc-col-team">ทีม</th>
              <th class="nbcc-col-desktop">กัปตัน</th>
              <th class="num nbcc-col-desktop">ลงแล้ว</th>
              <th class="num">คะแนนสด</th>
              <th class="num nbcc-col-prize">รางวัลคาดการณ์</th>
            </tr>
          </thead>
          <tbody></tbody>
        </table>
      </div>`;

    const drawLiveRows = () => {
      const tbody = card.querySelector("#nbccLiveTable tbody");
      if (!tbody) return;
      whatIfEvents = [];
      const simRows = computeWhatIfRows(baseRows, data.prizes);
      tbody.innerHTML = simRows
        .map((r) => {
          const isMine = Number(r.entry) === Number(state.teamId);
          const chipTag = r.chip ? ` <span class="cp-pill">${esc(CHIP_LABEL[r.chip] || r.chip)}</span>` : "";
          const prizeTxt =
            r.sim_prize > 0
              ? `<strong class="nbcc-money">${fmtBaht(r.sim_prize)}</strong>${r.sim_tied ? ' <span class="muted ui-fs-11">(เสมอ)</span>' : ""}`
              : `<span class="muted">–</span>`;
          const playedTxt = r.starters ? `${Number(r.played || 0)}/${Number(r.starters)}` : "–";
          const bpsPill =
            includeProvisionalBonus && Number(r.sim_bps || 0) > 0
              ? `<span class="nbcc-bps-pill" title="โบนัสคาดการณ์จาก BPS">+${Number(r.sim_bps)} BPS</span>`
              : "";
          const badgeSrc =
            r.club_badge_src || (data?.standings || []).find((m) => Number(m.entry) === Number(r.entry))?.club_badge_src;
          const mobileCapMeta = r.captain || r.starters
            ? `<div class="nbcc-mobile-meta muted ui-sub-11">${r.captain ? `© ${esc(r.captain)}` : ""}${r.captain && r.starters ? " · " : ""}${r.starters ? playedTxt : ""}</div>`
            : "";
          return `
          <tr${isMine ? ' class="league-my-row"' : ""}>
            <td class="num nbcc-col-rank"><strong>#${r.sim_place}</strong>${isMine ? ' <span title="ทีมของคุณ">⭐</span>' : ""}</td>
            <td class="nbcc-col-team">
              <div class="nbcc-team-wrap">
                ${renderBadge(badgeSrc, r.entry_name)}
                <div class="nbcc-team-text">
                  <div class="nbcc-team-line">
                    <button type="button" class="nbcc-team-link" data-entry="${Number(r.entry)}" title="คลิกเพื่อส่องทีม">
                      <strong>${esc(r.entry_name)}</strong>
                    </button>${chipTag}
                  </div>
                  <div class="nbcc-player-sub muted">${esc(r.player_name)}</div>
                  ${mobileCapMeta}
                </div>
              </div>
            </td>
            <td class="nbcc-cap-cell nbcc-col-desktop">${r.captain ? esc(r.captain) : '<span class="muted">–</span>'}</td>
            <td class="num muted nbcc-played-cell nbcc-col-desktop">${playedTxt}</td>
            <td class="num"><strong>${Number(r.sim_points || 0).toLocaleString("th-TH")}</strong>${bpsPill}</td>
            <td class="num nbcc-col-prize">${prizeTxt}</td>
          </tr>`;
        })
        .join("");

      bindTeamLinks(card.querySelector("#nbccLiveTable"));
    };

    card.querySelector("[data-bps-toggle]")?.addEventListener("change", (e) => {
      includeProvisionalBonus = Boolean(e.target.checked);
      drawLiveRows();
    });

    drawLiveRows();
  }

  function renderGwScoreCard(data) {
    const card = $("#nbccGwScoreCard");
    if (!card) return;
    const finished = [...(data?.gw_history || [])].sort((a, b) => Number(b.gw) - Number(a.gw));
    const prov = buildProvisionalGwEntry(data);
    const allGws = prov ? [prov, ...finished] : finished;
    if (!allGws.length) {
      card.classList.add("hidden");
      card.innerHTML = "";
      return;
    }
    if (!selectedScoreGw || !allGws.some((g) => Number(g.gw) === Number(selectedScoreGw))) {
      selectedScoreGw = Number(allGws[0].gw);
    }
    const sel = allGws.find((g) => Number(g.gw) === Number(selectedScoreGw)) || allGws[0];
    const scores = Array.isArray(sel.all_scores) ? sel.all_scores : [];
    const isLiveGw = Number(sel.gw) === Number(data?.live_gw?.gw);
    const liveByEntry = new Map();
    if (isLiveGw && Array.isArray(data?.live_gw?.rows)) {
      for (const r of data.live_gw.rows) liveByEntry.set(Number(r.entry), r);
    }

    // For past (finished) GWs, fetch captain/starters/played details from API cache
    let detailsByEntry = new Map();
    if (!isLiveGw) {
      const gwNum = Number(sel.gw);
      const cacheKey = `${NBCC_LEAGUE_ID}:${gwNum}`;
      const cached = gwDetailsCache.get(cacheKey);
      if (cached) {
        // Already cached: render instantly with captain/played details
        for (const r of cached.rows) detailsByEntry.set(Number(r.entry), r);
      } else if (!gwDetailsInflight.has(cacheKey)) {
        // Not cached and not already fetching: fire in the background,
        // table renders now with – for captain/played, updates later when data arrives
        gwDetailsInflight.add(cacheKey);
        apiGet(`/api/nbcc-gw-details?league_id=${NBCC_LEAGUE_ID}&gw=${gwNum}`)
          .then((fetched) => {
            if (Array.isArray(fetched?.rows)) {
              gwDetailsCache.set(cacheKey, fetched);
              // Only re-render if the user is still on this GW
              if (Number(selectedScoreGw) === gwNum) renderGwScoreCard(data);
            }
          })
          .catch(() => {
            // Silent fail: row will just show – for captain/played (no infinite retry loop)
          })
          .finally(() => {
            gwDetailsInflight.delete(cacheKey);
          });
      }
    }

    const opts = allGws
      .map(
        (g) =>
          `<option value="${Number(g.gw)}"${Number(g.gw) === Number(sel.gw) ? " selected" : ""}>GW${Number(g.gw)}${g.provisional ? " (ชั่วคราว)" : ""}</option>`
      )
      .join("");
    const rowsHtml = scores
      .map((s) => {
        const isMine = Number(s.entry) === Number(state.teamId);
        const medal = s.place === 1 ? "🥇" : s.place === 2 ? "🥈" : s.place === 3 ? "🥉" : `#${s.place}`;
        const liveRow = liveByEntry.get(Number(s.entry));
        const detailRow = detailsByEntry.get(Number(s.entry));
        const capName = s.captain || detailRow?.captain || liveRow?.captain || "";
        const starters = s.starters ?? detailRow?.starters ?? liveRow?.starters;
        const played = s.played ?? detailRow?.played ?? liveRow?.played;
        const playedTxt = starters ? `${Number(played || 0)}/${Number(starters)}` : "–";
        const chipPill = s.chip ? `<span class="cp-pill">${esc(CHIP_LABEL[s.chip] || s.chip)}</span>` : "";
        const hitPill = s.hit > 0 ? `<span class="nbcc-hit-tag">-${Number(s.hit)}</span>` : "";
        const capCell = capName ? esc(capName) : `<span class="muted">–</span>`;
        const chipTag = chipPill || `<span class="muted">–</span>`;
        const hitTag = hitPill || `<span class="muted">–</span>`;
        const mobileMeta = chipPill || hitPill ? `<span class="nbcc-mobile-meta">${chipPill}${hitPill}</span>` : "";
        const mobileCapPlayed =
          capName || starters
            ? `<div class="nbcc-mobile-meta muted ui-sub-11">${capName ? `© ${esc(capName)}` : ""}${capName && starters ? " · " : ""}${starters ? playedTxt : ""}</div>`
            : "";
        const prizeTag =
          s.prize > 0
            ? `<strong class="nbcc-money">${fmtBaht(s.prize)}</strong>${s.tied ? ' <span class="muted ui-fs-11">(เสมอ)</span>' : ""}`
            : `<span class="muted">–</span>`;
        const badge = renderBadge(
          s.club_badge_src || (data?.standings || []).find((m) => Number(m.entry) === Number(s.entry))?.club_badge_src,
          s.entry_name
        );
        return `
          <tr${isMine ? ' class="league-my-row"' : ""}>
            <td class="num nbcc-col-rank"><strong>${medal}</strong>${isMine ? ' <span title="ทีมของคุณ">⭐</span>' : ""}</td>
            <td class="nbcc-col-team">
              <div class="nbcc-team-wrap">
                ${badge}
                <div class="nbcc-team-text">
                  <div class="nbcc-team-line">
                    <button type="button" class="nbcc-team-link" data-entry="${Number(s.entry)}" title="คลิกเพื่อส่องทีม">
                      <strong>${esc(s.entry_name)}</strong>
                    </button>${mobileMeta}
                  </div>
                  <div class="nbcc-player-sub muted">${esc(s.player_name)}</div>
                  ${mobileCapPlayed}
                </div>
              </div>
            </td>
            <td class="nbcc-cap-cell nbcc-col-desktop">${capCell}</td>
            <td class="num muted nbcc-played-cell nbcc-col-desktop">${playedTxt}</td>
            <td class="num nbcc-col-desktop">${chipTag}</td>
            <td class="num nbcc-col-desktop">${hitTag}</td>
            <td class="num"><strong>${Number(s.net_points ?? 0).toLocaleString("th-TH")}</strong></td>
            <td class="num nbcc-col-prize">${prizeTag}</td>
          </tr>`;
      })
      .join("");

    card.classList.remove("hidden");
    card.innerHTML = `
      <div class="section-toolbar ui-wrap-gap">
        <div>
          <h3 class="ui-m0">📊 ตารางคะแนนเฉพาะ GW${Number(sel.gw)}${sel.provisional ? ' <span class="cp-pill">ชั่วคราว</span>' : ""}</h3>
          <p class="muted ui-sub-line">${sel.provisional ? "คะแนนชั่วคราวระหว่างรอ FPL ปิดยอด" : `สรุปยอดแล้ว • รวมรางวัล ${fmtBaht(sel.total_payout || 0)}`}</p>
        </div>
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <button type="button" id="nbccShareGwBtn" class="btn btn-primary btn-sm">📸 แชร์การ์ดรางวัล GW${Number(sel.gw)}</button>
          <select id="nbccScoreGwSelect" aria-label="เลือก Gameweek">${opts}</select>
        </div>
      </div>
      <div class="table-wrap mt-8">
        <table id="nbccGwScoreTable" class="data-table compact nbcc-gw-score-table">
          <thead>
            <tr>
              <th class="nbcc-col-rank">#</th>
              <th class="nbcc-col-team">ทีม</th>
              <th class="nbcc-col-desktop">กัปตัน</th>
              <th class="num nbcc-col-desktop">ลงแล้ว</th>
              <th class="num nbcc-col-desktop">ชิป</th>
              <th class="num nbcc-col-desktop">Hit</th>
              <th class="num">คะแนน</th>
              <th class="num nbcc-col-prize">รางวัล</th>
            </tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>
      </div>`;
    $("#nbccScoreGwSelect")?.addEventListener("change", (e) => {
      selectedScoreGw = Number(e.target.value);
      renderGwScoreCard(data);
    });
    $("#nbccShareGwBtn")?.addEventListener("click", () => {
      shareGwPrizeCardPng(data, sel, liveByEntry, detailsByEntry);
    });
    bindTeamLinks($("#nbccGwScoreTable"));
  }

  /* ==================== SVG BUMP CHART ==================== */
  function renderBumpChart(container, data) {
    if (!container) return;
    const traj = data?.season_trajectory;
    const gws = Array.isArray(traj?.gws) ? traj.gws : [];
    const series = Array.isArray(traj?.series) ? traj.series : [];
    if (!gws.length || !series.length) {
      container.classList.add("hidden");
      container.innerHTML = "";
      return;
    }

    const nTeams = series.length;
    const W = 820;
    const padL = 44;
    const padR = 26;
    const padT = 20;
    const padB = 34;
    const rowH = Math.max(22, Math.min(34, 340 / Math.max(1, nTeams)));
    const H = Math.max(210, padT + padB + rowH * Math.max(1, nTeams - 1));
    const plotW = W - padL - padR;
    const xOf = (i) => (gws.length === 1 ? padL + plotW / 2 : padL + (i / (gws.length - 1)) * plotW);
    const yOf = (rank) => (nTeams <= 1 ? padT + (H - padT - padB) / 2 : padT + ((rank - 1) / (nTeams - 1)) * (H - padT - padB));

    const myId = Number(state.teamId || 0);
    const gridLines = [];
    for (let r = 1; r <= nTeams; r += 1) {
      const y = yOf(r).toFixed(1);
      gridLines.push(
        `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="rgba(148,163,184,0.18)" stroke-dasharray="3,4" />` +
          `<text x="${padL - 8}" y="${(Number(y) + 4).toFixed(1)}" text-anchor="end" font-size="11" fill="currentColor" opacity="0.65">#${r}</text>`
      );
    }

    const stepX = gws.length > 16 ? Math.ceil(gws.length / 14) : 1;
    const xLabels = gws
      .map((gw, i) => {
        if (i !== 0 && i !== gws.length - 1 && i % stepX !== 0) return "";
        return `<text x="${xOf(i).toFixed(1)}" y="${H - 10}" text-anchor="middle" font-size="11" fill="currentColor" opacity="0.72">GW${Number(gw)}</text>`;
      })
      .join("");

    // Render user's team last so it sits on top
    const ordered = series
      .map((s, idx) => ({ s, color: BUMP_COLORS[idx % BUMP_COLORS.length], isMine: Number(s.entry) === myId }))
      .sort((a, b) => Number(a.isMine) - Number(b.isMine));

    const linesSvg = ordered
      .map(({ s, color, isMine }) => {
        const ranks = s.ranks || [];
        if (!ranks.length) return "";
        const pts = ranks.map((r, i) => `${xOf(i).toFixed(1)},${yOf(r).toFixed(1)}`).join(" ");
        const glow = isMine
          ? `<polyline points="${pts}" fill="none" stroke="rgba(255,255,255,0.65)" stroke-width="6.5" stroke-linecap="round" stroke-linejoin="round" data-entry-line="${Number(s.entry)}" />`
          : "";
        const line = `<polyline class="nbcc-bump-line" data-entry-line="${Number(s.entry)}" points="${pts}" stroke="${color}" stroke-width="${isMine ? 3.6 : 2}" opacity="${isMine ? 1 : 0.78}" />`;
        const dots = ranks
          .map((r, i) => {
            const cx = xOf(i).toFixed(1);
            const cy = yOf(r).toFixed(1);
            const tip = `${s.entry_name} (${s.player_name}) • GW${gws[i]}: #${r} (${(s.points || [])[i] ?? 0} แต้ม)`;
            return `<circle class="nbcc-bump-dot" data-entry="${Number(s.entry)}" data-gw-idx="${i}" cx="${cx}" cy="${cy}" r="${isMine ? 4.6 : 3.2}" fill="${color}" stroke="#0f172a" stroke-width="1"><title>${esc(tip)}</title></circle>`;
          })
          .join("");
        const lastIdx = ranks.length - 1;
        const endMark = isMine
          ? `<text x="${(xOf(lastIdx) + 8).toFixed(1)}" y="${(yOf(ranks[lastIdx]) + 4).toFixed(1)}" font-size="12">⭐</text>`
          : "";
        return `<g data-bump-group="${Number(s.entry)}">${glow}${line}${dots}${endMark}</g>`;
      })
      .join("");

    const legendHtml = ordered
      .slice()
      .sort((a, b) => (a.s.current_rank || 999) - (b.s.current_rank || 999))
      .map(
        ({ s, color, isMine }) =>
          `<button type="button" class="nbcc-bump-pill${isMine ? " is-active" : ""}" data-legend-entry="${Number(s.entry)}">` +
          `<span class="nbcc-bump-swatch" style="background:${color};"></span>` +
          `<span>#${s.current_rank || "-"} ${esc(s.entry_name)}${isMine ? " ⭐" : ""}</span></button>`
      )
      .join("");

    container.classList.remove("hidden");
    container.innerHTML = `
      <div class="section-toolbar">
        <div>
          <h3 class="ui-m0">📈 อันดับราย GW ตลอดฤดูกาล (Bump Chart)</h3>
          <p class="muted ui-sub-line">ชี้หรือคลิกที่จุด/เส้น หรือกดชื่อทีมด้านล่างเพื่อไฮไลต์ทีมเดียว (⭐ = ทีมของคุณ)</p>
        </div>
      </div>
      <div class="nbcc-bump-wrap">
        <svg class="nbcc-bump-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="กราฟอันดับราย GW ตลอดฤดูกาล">
          ${gridLines.join("")}
          ${xLabels}
          ${linesSvg}
        </svg>
      </div>
      <div class="nbcc-bump-tooltip muted">แตะหรือชี้จุดบนกราฟเพื่อดูรายละเอียด GW, อันดับ และแต้มสะสม</div>
      <div class="nbcc-bump-legend">${legendHtml}</div>`;

    let focusedEntry = null;
    const tipEl = container.querySelector(".nbcc-bump-tooltip");
    const byEntry = new Map(series.map((s) => [Number(s.entry), s]));

    const applyFocus = (eid) => {
      container.querySelectorAll("[data-bump-group]").forEach((g) => {
        const ge = Number(g.dataset.bumpGroup);
        g.style.opacity = eid && ge !== eid ? "0.14" : "1";
      });
      container.querySelectorAll(".nbcc-bump-pill").forEach((pill) => {
        const pe = Number(pill.dataset.legendEntry);
        pill.classList.toggle("is-active", eid ? pe === eid : pe === myId);
        pill.classList.toggle("is-dim", Boolean(eid && pe !== eid));
      });
    };

    const showTip = (eid, gwIdx) => {
      const s = byEntry.get(eid);
      if (!s || !tipEl) return;
      const idx = Math.max(0, Math.min(gws.length - 1, gwIdx));
      const rank = (s.ranks || [])[idx];
      const gwPts = (s.gw_points || [])[idx] ?? 0;
      const cumPts = (s.points || [])[idx] ?? 0;
      tipEl.classList.remove("muted");
      tipEl.innerHTML =
        `<strong>${esc(s.entry_name)}</strong> <span class="muted">(${esc(s.player_name)})</span>` +
        `<span>· GW${Number(gws[idx])}</span>` +
        `<span>· อันดับ <strong>#${Number(rank || 0)}</strong></span>` +
        `<span>· วีคนี้ <strong>${Number(gwPts)}</strong> แต้ม</span>` +
        `<span>· สะสม <strong>${Number(cumPts).toLocaleString("th-TH")}</strong> แต้ม</span>` +
        `<span class="muted">(ดีสุด #${s.best_rank || "-"} / แย่สุด #${s.worst_rank || "-"})</span>`;
    };

    container.querySelectorAll(".nbcc-bump-dot").forEach((dot) => {
      const handle = () => {
        const eid = Number(dot.dataset.entry);
        const gi = Number(dot.dataset.gwIdx);
        showTip(eid, gi);
        if (!focusedEntry) applyFocus(eid);
      };
      dot.addEventListener("mouseenter", handle);
      dot.addEventListener("click", () => {
        const eid = Number(dot.dataset.entry);
        focusedEntry = focusedEntry === eid ? null : eid;
        applyFocus(focusedEntry);
        showTip(eid, Number(dot.dataset.gwIdx));
      });
    });

    container.querySelectorAll(".nbcc-bump-line").forEach((line) => {
      line.addEventListener("click", () => {
        const eid = Number(line.dataset.entryLine);
        focusedEntry = focusedEntry === eid ? null : eid;
        applyFocus(focusedEntry);
        showTip(eid, gws.length - 1);
      });
    });

    container.querySelectorAll(".nbcc-bump-pill").forEach((pill) => {
      pill.addEventListener("click", () => {
        const eid = Number(pill.dataset.legendEntry);
        focusedEntry = focusedEntry === eid ? null : eid;
        applyFocus(focusedEntry);
        showTip(eid, gws.length - 1);
      });
    });

    container.querySelector("svg")?.addEventListener("mouseleave", () => {
      if (!focusedEntry) applyFocus(null);
    });
  }

  /* ==================== MONTE CARLO SIMULATOR ==================== */
  function renderMonteCarlo(container, data) {
    if (!container) return;
    const mc = data?.monte_carlo;
    const rows = Array.isArray(mc?.rows) ? mc.rows : [];
    if (!rows.length) {
      container.classList.add("hidden");
      container.innerHTML = "";
      return;
    }
    const sims = Number(mc.simulations || 5000).toLocaleString("th-TH");
    const gwsLeft = Number(mc.gws_left || 0);
    const bodyHtml = rows
      .map((r, idx) => {
        const isMine = Number(r.entry) === Number(state.teamId);
        const winPct = Number(r.season_win_pct || 0);
        const t3Pct = Number(r.next_gw_top3_pct || 0);
        return `
        <tr${isMine ? ' class="league-my-row"' : ""}>
          <td class="num"><strong>#${idx + 1}</strong>${isMine ? ' <span title="ทีมของคุณ">⭐</span>' : ""}</td>
          <td>
            <button type="button" class="nbcc-team-link" data-entry="${Number(r.entry)}" title="คลิกเพื่อส่องทีม">
              <strong>${esc(r.entry_name)}</strong>
            </button>
            <div class="muted ui-fs-11">${esc(r.player_name)} · ลีก #${Number(r.current_rank || "-")}</div>
          </td>
          <td class="num">${Number(r.current_total || 0).toLocaleString("th-TH")}</td>
          <td class="num"><strong>${Number(r.next_gw_xpts || 0).toFixed(1)}</strong><div class="muted ui-fs-11">${Number(r.next_gw_p10 || 0).toFixed(0)}–${Number(r.next_gw_p90 || 0).toFixed(0)}</div></td>
          <td class="num">
            <div class="nbcc-mc-bar-wrap">
              <span class="nbcc-mc-bar nbcc-mc-bar-win"><i style="width:${Math.min(100, winPct)}%"></i></span>
              <strong>${winPct.toFixed(1)}%</strong>
            </div>
          </td>
          <td class="num">
            <div class="nbcc-mc-bar-wrap">
              <span class="nbcc-mc-bar nbcc-mc-bar-top3"><i style="width:${Math.min(100, t3Pct)}%"></i></span>
              <strong>${t3Pct.toFixed(1)}%</strong>
            </div>
          </td>
          <td class="num"><strong>${Number(r.expected_final_pts || 0).toFixed(0)}</strong><div class="muted ui-fs-11">เฉลี่ย #${Number(r.expected_final_rank || 0).toFixed(1)}</div></td>
        </tr>`;
      })
      .join("");

    container.classList.remove("hidden");
    container.innerHTML = `
      <div class="section-toolbar">
        <div>
          <h3 class="ui-m0">🎲 Monte Carlo Season &amp; Weekly Win Simulator</h3>
          <p class="muted ui-sub-line">จำลอง ${sims} รอบจาก xPts + P10/P90 • เหลือ ${gwsLeft} GW</p>
        </div>
      </div>
      <div class="table-wrap mt-8">
        <table class="data-table compact">
          <thead>
            <tr>
              <th>#</th>
              <th>ทีม</th>
              <th class="num">แต้มรวม</th>
              <th class="num">xPts วีคหน้า (P10–P90)</th>
              <th class="num">🏆 โอกาสแชมป์ลีก</th>
              <th class="num">💰 โอกาส Top 3 วีคหน้า</th>
              <th class="num">แต้มคาดการณ์จบซีซั่น</th>
            </tr>
          </thead>
          <tbody>${bodyHtml}</tbody>
        </table>
      </div>`;
    bindTeamLinks(container);
  }

  /* ==================== MANAGER AWARDS & SKILL METRICS ==================== */
  function renderAwardsAndMetrics(container, data) {
    if (!container) return;
    const metrics = Array.isArray(data?.skill_metrics) ? data.skill_metrics : [];
    const awards = data?.awards || {};
    if (!metrics.length) {
      container.classList.add("hidden");
      container.innerHTML = "";
      return;
    }

    const awardSpecs = [
      { key: "best_captain", title: "🎯 กัปตันแม่นสุด", cls: "nbcc-award-best" },
      { key: "bench_warmer", title: "🪑 ดองแต้มสำรองเยอะสุด", cls: "nbcc-award-shame" },
      { key: "hit_maniac", title: "🩸 ติดลบโหดสุด", cls: "nbcc-award-shame" },
      { key: "luckiest", title: "🍀 ดวงดีสุด", cls: "" },
      { key: "most_consistent", title: "📏 สม่ำเสมอสุด", cls: "nbcc-award-best" },
      { key: "best_hit_roi", title: "💹 ย้ายติดลบคุ้มสุด", cls: "" },
    ];
    const awardCards = awardSpecs
      .map((spec) => {
        const a = awards[spec.key];
        if (!a) {
          return `
            <div class="nbcc-award-card ${spec.cls}">
              <span class="nbcc-award-title">${spec.title}</span>
              <span class="nbcc-award-val muted">–</span>
              <span class="nbcc-award-sub">ยังไม่มีข้อมูล</span>
            </div>`;
        }
        return `
          <div class="nbcc-award-card ${spec.cls}">
            <span class="nbcc-award-title">${spec.key === "best_captain" && a.label ? `🎯 ${esc(a.label)}` : spec.title}</span>
            <strong class="nbcc-award-val">${esc(a.entry_name)}</strong>
            <span class="nbcc-award-sub">${esc(a.player_name)} · ${esc(a.detail)}</span>
          </div>`;
      })
      .join("");

    const rowsHtml = metrics
      .map((m, idx) => {
        const isMine = Number(m.entry) === Number(state.teamId);
        const capTag =
          m.captaincy_source === "history_proxy" ? ' <span class="muted" style="font-size:10px;">(ประมาณ)</span>' : "";
        const hitTxt = m.total_hit_cost > 0 ? `-${Number(m.total_hit_cost)} (${Number(m.hit_gws)})` : "0";
        const roiCls =
          m.transfer_hit_verdict === "คุ้ม"
            ? "nbcc-roi-pos"
            : m.transfer_hit_verdict === "ไม่คุ้ม"
            ? "nbcc-roi-neg"
            : "muted";
        const roiTxt =
          m.total_hit_cost > 0
            ? `<span class="${roiCls}">${Number(m.transfer_hit_roi) >= 0 ? "+" : ""}${Number(m.transfer_hit_roi).toFixed(1)} (${esc(m.transfer_hit_verdict)})</span>`
            : `<span class="muted">–</span>`;
        const bestTxt = m.best_gw ? `GW${m.best_gw}: <strong>${m.best_gw_pts}</strong>` : "–";
        const worstTxt = m.worst_gw ? `GW${m.worst_gw}: ${m.worst_gw_pts}` : "–";
        const luckVal = Number(m.luck_index || 0);
        const luckCls = luckVal > 0 ? "nbcc-roi-pos" : luckVal < 0 ? "nbcc-roi-neg" : "muted";
        return `
          <tr${isMine ? ' class="league-my-row"' : ""}>
            <td class="num"><strong>#${m.rank || idx + 1}</strong>${isMine ? ' <span title="ทีมของคุณ">⭐</span>' : ""}</td>
            <td>
              <button type="button" class="nbcc-team-link" data-entry="${Number(m.entry)}" title="คลิกเพื่อส่องทีม">
                <strong>${esc(m.entry_name)}</strong>
              </button>
              <div class="muted ui-fs-11">${esc(m.player_name)}</div>
            </td>
            <td class="num"><strong>${Number(m.captaincy_efficiency_pct || 0).toFixed(1)}%</strong>${capTag}</td>
            <td class="num">${Number(m.bench_points_left || 0)}</td>
            <td class="num">${hitTxt}</td>
            <td class="num">${roiTxt}</td>
            <td class="num">${Number(m.consistency_sd || 0).toFixed(2)}</td>
            <td class="num">${bestTxt}</td>
            <td class="num">${worstTxt}</td>
            <td class="num"><span class="${luckCls}">${luckVal >= 0 ? "+" : ""}${luckVal.toFixed(1)}%</span></td>
          </tr>`;
      })
      .join("");

    container.classList.remove("hidden");
    container.innerHTML = `
      <div class="section-toolbar">
        <div>
          <h3 class="ui-m0">🏅 Manager Awards &amp; Hall of Shame</h3>
          <p class="muted ui-sub-line">สรุปสกิลผู้จัดการทั้งฤดูกาลจากประวัติ GW (ไม่ต้องยิง API เพิ่ม)</p>
        </div>
      </div>
      <div class="nbcc-awards-grid">${awardCards}</div>
      <div class="table-wrap mt-12">
        <table class="data-table compact">
          <thead>
            <tr>
              <th>#</th>
              <th>ทีม</th>
              <th class="num">กัปตัน %</th>
              <th class="num">ดองสำรอง</th>
              <th class="num">Hit (GW)</th>
              <th class="num">Hit ROI</th>
              <th class="num">SD</th>
              <th class="num">Best GW</th>
              <th class="num">Worst GW</th>
              <th class="num">Luck</th>
            </tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>
      </div>`;
    bindTeamLinks(container);
  }

  /* ==================== LINE SHARE PNG GENERATOR ==================== */
  function loadImageSafe(url, timeoutMs = 2000) {
    return new Promise((resolve) => {
      if (!isSafeUrl(url)) return resolve(null);
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.referrerPolicy = "no-referrer";
      let done = false;
      const finish = (res) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(res);
      };
      const timer = setTimeout(() => finish(null), timeoutMs);
      img.onload = () => finish(img);
      img.onerror = () => finish(null);
      img.src = url;
    });
  }

  function drawBadgeOrInitials(ctx, img, cx, cy, radius, name, bgColor) {
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.closePath();
    ctx.clip();
    if (img) {
      try {
        ctx.drawImage(img, cx - radius, cy - radius, radius * 2, radius * 2);
        ctx.restore();
        return;
      } catch {
        // fall through to initials on any draw error
      }
    }
    ctx.fillStyle = bgColor || "#334155";
    ctx.fillRect(cx - radius, cy - radius, radius * 2, radius * 2);
    ctx.restore();
    ctx.fillStyle = "#ffffff";
    ctx.font = `800 ${Math.round(radius * 0.85)}px "Noto Sans Thai", system-ui, sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const initials = String(name || "?").trim().slice(0, 2).toUpperCase();
    ctx.fillText(initials, cx, cy + 2);
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
  }

  function roundRectFill(ctx, x, y, w, h, r, fill, stroke = null) {
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(x, y, w, h, r);
    else ctx.rect(x, y, w, h);
    ctx.fillStyle = fill;
    ctx.fill();
    if (stroke) {
      ctx.strokeStyle = stroke;
      ctx.lineWidth = 2;
      ctx.stroke();
    }
  }

  async function shareLeagueGwPng(data) {
    try {
      await document.fonts?.ready;
    } catch {}
    const finished = [...(data.gw_history || [])].sort((a, b) => Number(b.gw) - Number(a.gw));
    const prov = buildProvisionalGwEntry(data);
    const chosenGw = finished[0] || prov;
    const gwLabel = chosenGw ? `GW${chosenGw.gw}${chosenGw.provisional ? " (ชั่วคราว)" : " (สรุปแล้ว)"}` : `ลีก #${data.league_id}`;
    const podium = (chosenGw?.podium || []).slice(0, 3);
    const standings = (data.standings || []).slice(0, 10);
    const prizeByEntry = new Map((data.prize_leaderboard || []).map((r) => [Number(r.entry), Number(r.total_prize || 0)]));
    const badgeByEntry = new Map((data.standings || []).map((r) => [Number(r.entry), r.club_badge_src || null]));

    const loadedBadges = new Map();
    const entriesToLoad = [...new Set([...podium.map((p) => Number(p.entry)), ...standings.slice(0, 3).map((s) => Number(s.entry))])];
    await Promise.all(
      entriesToLoad.map(async (eid) => {
        const img = await loadImageSafe(badgeByEntry.get(eid), 2000);
        if (img) loadedBadges.set(eid, img);
      })
    );

    const W = 1080;
    const H = 1350;
    const canvas = document.createElement("canvas");
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext("2d");
    const FONT = (w, px) => `${w} ${px}px "Noto Sans Thai", system-ui, -apple-system, sans-serif`;

    const grad = ctx.createLinearGradient(0, 0, W, H);
    grad.addColorStop(0, "#0b1220");
    grad.addColorStop(0.55, "#0f172a");
    grad.addColorStop(1, "#064e3b");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, W, H);

    const P = 64;
    ctx.textBaseline = "top";

    // Header
    ctx.fillStyle = "#34d399";
    ctx.font = FONT(700, 28);
    ctx.fillText(`MINI-LEAGUE SUMMARY • ${gwLabel}`, P, 56);
    ctx.fillStyle = "#ffffff";
    ctx.font = FONT(800, 46);
    ctx.fillText(String(data.league_name || `League #${data.league_id}`).slice(0, 36), P, 98);
    ctx.fillStyle = "#94a3b8";
    ctx.font = FONT(600, 24);
    ctx.fillText("🥇 60฿  ·  🥈 40฿  ·  🥉 20฿  (คะแนนประจำวีค ไม่หัก Hit)", P, 160);

    // Top 3 Podium Cards
    const cardGap = 20;
    const cardW = (W - P * 2 - cardGap * 2) / 3;
    const cardY = 216;
    const cardH = 260;
    const medals = ["🥇 อันดับ 1", "🥈 อันดับ 2", "🥉 อันดับ 3"];
    const borders = ["#facc15", "#cbd5e1", "#f97316"];
    const bgColors = ["#b45309", "#475569", "#9a3412"];

    for (let i = 0; i < 3; i += 1) {
      const x = P + i * (cardW + cardGap);
      roundRectFill(ctx, x, cardY, cardW, cardH, 20, "rgba(15,23,42,0.78)", borders[i]);
      const p = podium[i];
      ctx.fillStyle = borders[i];
      ctx.font = FONT(800, 24);
      ctx.textAlign = "center";
      ctx.fillText(medals[i], x + cardW / 2, cardY + 18);
      if (p) {
        drawBadgeOrInitials(ctx, loadedBadges.get(Number(p.entry)), x + cardW / 2, cardY + 96, 38, p.entry_name, bgColors[i]);
        ctx.textAlign = "center";
        ctx.fillStyle = "#ffffff";
        ctx.font = FONT(800, 24);
        ctx.fillText(String(p.entry_name || "").slice(0, 16), x + cardW / 2, cardY + 148);
        ctx.fillStyle = "#94a3b8";
        ctx.font = FONT(500, 19);
        ctx.fillText(String(p.player_name || "").slice(0, 18), x + cardW / 2, cardY + 180);
        ctx.fillStyle = "#34d399";
        ctx.font = FONT(900, 28);
        ctx.fillText(`${Number(p.net_points || 0)} แต้ม · ${fmtBaht(p.prize)}`, x + cardW / 2, cardY + 212);
      } else {
        ctx.fillStyle = "#64748b";
        ctx.font = FONT(600, 24);
        ctx.fillText("ยังไม่มีข้อมูล", x + cardW / 2, cardY + 120);
      }
      ctx.textAlign = "left";
    }

    // Overall standings table
    const tblY = 516;
    roundRectFill(ctx, P, tblY, W - P * 2, 720, 22, "rgba(15,23,42,0.72)", "rgba(148,163,184,0.28)");
    ctx.fillStyle = "#e2e8f0";
    ctx.font = FONT(800, 28);
    ctx.fillText("🏆 ตารางรวม & เงินรางวัลสะสม (Top 10)", P + 28, tblY + 22);

    const colRank = P + 30;
    const colTeam = P + 100;
    const colGw = W - P - 330;
    const colTot = W - P - 205;
    const colPrize = W - P - 34;

    ctx.fillStyle = "#94a3b8";
    ctx.font = FONT(700, 21);
    ctx.fillText("#", colRank, tblY + 74);
    ctx.fillText("ทีม / ผู้จัดการ", colTeam, tblY + 74);
    ctx.textAlign = "right";
    ctx.fillText("GW", colGw, tblY + 74);
    ctx.fillText("รวม", colTot, tblY + 74);
    ctx.fillText("รางวัลสะสม", colPrize, tblY + 74);
    ctx.textAlign = "left";

    const gwPtsMap = new Map((chosenGw?.all_scores || []).map((r) => [Number(r.entry), Number(r.net_points || 0)]));
    standings.forEach((r, idx) => {
      const ry = tblY + 114 + idx * 58;
      if (idx % 2 === 0) {
        roundRectFill(ctx, P + 16, ry - 6, W - P * 2 - 32, 50, 10, "rgba(255,255,255,0.04)");
      }
      const isMine = Number(r.entry) === Number(state.teamId);
      if (isMine) {
        roundRectFill(ctx, P + 16, ry - 6, W - P * 2 - 32, 50, 10, "rgba(16,185,129,0.18)", "rgba(16,185,129,0.5)");
      }
      ctx.fillStyle = idx < 3 ? "#facc15" : "#e2e8f0";
      ctx.font = FONT(800, 24);
      ctx.fillText(`#${r.rank || idx + 1}`, colRank, ry + 6);
      ctx.fillStyle = "#ffffff";
      ctx.font = FONT(700, 23);
      ctx.fillText(`${String(r.entry_name || "").slice(0, 24)}${isMine ? " ⭐" : ""}`, colTeam, ry + 6);
      ctx.textAlign = "right";
      ctx.fillStyle = "#cbd5e1";
      ctx.font = FONT(600, 23);
      const gvp = gwPtsMap.has(Number(r.entry)) ? gwPtsMap.get(Number(r.entry)) : Number(r.event_total || 0);
      ctx.fillText(String(gvp), colGw, ry + 6);
      ctx.fillStyle = "#ffffff";
      ctx.font = FONT(800, 24);
      ctx.fillText(Number(r.total || 0).toLocaleString("th-TH"), colTot, ry + 6);
      ctx.fillStyle = "#34d399";
      ctx.font = FONT(800, 23);
      ctx.fillText(fmtBaht(prizeByEntry.get(Number(r.entry)) || 0), colPrize, ry + 6);
      ctx.textAlign = "left";
    });

    // Footer
    ctx.fillStyle = "#94a3b8";
    ctx.font = FONT(600, 24);
    ctx.fillText("FPL ไร้อคติ (NO BIAS) • fplnba.web.app", P, H - 68);
    ctx.textAlign = "right";
    ctx.fillStyle = "#64748b";
    ctx.font = FONT(500, 22);
    ctx.fillText(new Date().toLocaleDateString("th-TH"), W - P, H - 68);

    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
    if (!blob) return showError("สร้างรูปสรุปไม่สำเร็จ กรุณาลองใหม่ครับ");
    const filename = `league-${data.league_id}-gw${chosenGw?.gw || "summary"}.png`;
    try {
      const shareMod = await loadTabModule("sharecard");
      if (shareMod && typeof shareMod.deliverShareImage === "function") {
        return await shareMod.deliverShareImage(blob, filename);
      }
    } catch {
      // fallback to direct download
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 3000);
  }

  async function shareGwPrizeCardPng(data, sel, liveByEntry, gwDetailsByEntry, initialThemeArg) {
    if (!data || !sel) return;
    try {
      await document.fonts?.ready;
    } catch {}
    const gwNum = Number(sel.gw || 0);
    const scores = Array.isArray(sel.all_scores) ? sel.all_scores : [];
    const podium = (Array.isArray(sel.podium) && sel.podium.length
      ? sel.podium
      : scores.filter((r) => Number(r.prize || 0) > 0)
    ).slice(0, 3);
    const rows = scores.slice(0, 12);
    const totalPayout = Number(sel.total_payout || podium.reduce((s, p) => s + Number(p.prize || 0), 0));
    const badgeByEntry = new Map((data.standings || []).map((r) => [Number(r.entry), r.club_badge_src || null]));

    const loadedBadges = new Map();
    const entriesToLoad = [...new Set(podium.map((p) => Number(p.entry)))];
    await Promise.all(
      entriesToLoad.map(async (eid) => {
        const img = await loadImageSafe(badgeByEntry.get(eid), 2000);
        if (img) loadedBadges.set(eid, img);
      })
    );

    const renderPrizeBlob = async (themeMode) => {
      const isDark = themeMode === "dark";
      const pal = isDark
        ? { bg0: "#0c0f14", bg1: "#151922", bg2: "#0a2e22", card: "rgba(15,23,42,0.8)", cardBorder: "rgba(148,163,184,0.28)", rowAlt: "rgba(255,255,255,0.04)", mineBg: "rgba(52,211,153,0.18)", mineBorder: "rgba(52,211,153,0.5)", text: "#f1f5f9", sub: "#94a3b8", accent: "#34d399", prize: "#fbbf24" }
        : { bg0: "#f5f7fa", bg1: "#edf2f7", bg2: "#e2f5ee", card: "#ffffff", cardBorder: "#cbd5e1", rowAlt: "#f1f5f9", mineBg: "rgba(5,150,105,0.11)", mineBorder: "rgba(5,150,105,0.45)", text: "#0f172a", sub: "#475569", accent: "#047857", prize: "#c2410c" };

      const W = 1080;
      const rowH = 54;
      const tblHeaderH = 106;
      const tblH = tblHeaderH + Math.max(1, rows.length) * rowH + 22;
      const H = Math.max(1220, 516 + tblH + 100);
      const canvas = document.createElement("canvas");
      canvas.width = W;
      canvas.height = H;
      const ctx = canvas.getContext("2d");
      const FONT = (w, px) => `${w} ${px}px "Noto Sans Thai", system-ui, -apple-system, sans-serif`;

      const grad = ctx.createLinearGradient(0, 0, W, H);
      grad.addColorStop(0, pal.bg0);
      grad.addColorStop(0.55, pal.bg1);
      grad.addColorStop(1, pal.bg2);
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, W, H);
      ctx.fillStyle = isDark ? "#f97316" : "#c2410c";
      ctx.fillRect(0, 0, W, 12);

      const P = 64;
      ctx.textBaseline = "top";

      // Header
      ctx.fillStyle = pal.accent;
      ctx.font = FONT(700, 26);
      ctx.fillText(`GW${gwNum} PRIZE SUMMARY • ${sel.provisional ? "ชั่วคราว" : "สรุปยอดแล้ว"}`, P, 54);
      ctx.fillStyle = pal.text;
      ctx.font = FONT(800, 44);
      ctx.fillText(String(data.league_name || `League #${data.league_id}`).slice(0, 34), P, 94);
      ctx.fillStyle = pal.prize;
      ctx.font = FONT(700, 24);
      ctx.fillText(`รวมรางวัล ${fmtBaht(totalPayout)}  ·  🥇 60฿  ·  🥈 40฿  ·  🥉 20฿`, P, 156);

      // Podium top 3
      const cardGap = 20;
      const cardW = (W - P * 2 - cardGap * 2) / 3;
      const cardY = 212;
      const cardH = 264;
      const medals = ["🥇 อันดับ 1", "🥈 อันดับ 2", "🥉 อันดับ 3"];
      const borders = isDark ? ["#facc15", "#cbd5e1", "#f97316"] : ["#d97706", "#64748b", "#c2410c"];
      const bgColors = ["#b45309", "#475569", "#9a3412"];

      for (let i = 0; i < 3; i += 1) {
        const x = P + i * (cardW + cardGap);
        roundRectFill(ctx, x, cardY, cardW, cardH, 20, pal.card, borders[i]);
        const p = podium[i];
        ctx.fillStyle = borders[i];
        ctx.font = FONT(800, 24);
        ctx.textAlign = "center";
        ctx.fillText(medals[i], x + cardW / 2, cardY + 18);
        if (p) {
          drawBadgeOrInitials(ctx, loadedBadges.get(Number(p.entry)), x + cardW / 2, cardY + 96, 38, p.entry_name, bgColors[i]);
          ctx.textAlign = "center";
          ctx.fillStyle = pal.text;
          ctx.font = FONT(800, 23);
          ctx.fillText(String(p.entry_name || "").slice(0, 16), x + cardW / 2, cardY + 148);
          ctx.fillStyle = pal.sub;
          ctx.font = FONT(500, 18);
          ctx.fillText(String(p.player_name || "").slice(0, 18), x + cardW / 2, cardY + 178);
          ctx.fillStyle = pal.accent;
          ctx.font = FONT(900, 26);
          ctx.fillText(`${Number(p.net_points || 0)} แต้ม · ${fmtBaht(p.prize)}`, x + cardW / 2, cardY + 212);
        } else {
          ctx.fillStyle = pal.sub;
          ctx.font = FONT(600, 22);
          ctx.fillText("ยังไม่มีข้อมูล", x + cardW / 2, cardY + 124);
        }
        ctx.textAlign = "left";
      }

      // GW scores table
      const tblY = 510;
      roundRectFill(ctx, P, tblY, W - P * 2, tblH, 22, pal.card, pal.cardBorder);
      ctx.fillStyle = pal.text;
      ctx.font = FONT(800, 26);
      ctx.fillText(`📊 ตารางคะแนนเฉพาะ GW${gwNum}`, P + 28, tblY + 22);

      const colRank = P + 30;
      const colTeam = P + 96;
      const colCap = W - P - 390;
      const colPlay = W - P - 270;
      const colPts = W - P - 150;
      const colPrize = W - P - 32;

      ctx.fillStyle = pal.sub;
      ctx.font = FONT(700, 20);
      ctx.fillText("#", colRank, tblY + 68);
      ctx.fillText("ทีม / ผู้จัดการ", colTeam, tblY + 68);
      ctx.fillText("กัปตัน", colCap, tblY + 68);
      ctx.textAlign = "right";
      ctx.fillText("ลง", colPlay, tblY + 68);
      ctx.fillText("คะแนน", colPts, tblY + 68);
      ctx.fillText("รางวัล", colPrize, tblY + 68);
      ctx.textAlign = "left";

      rows.forEach((s, idx) => {
        const ry = tblY + tblHeaderH + idx * rowH;
        const isMine = Number(s.entry) === Number(state.teamId);
        if (isMine) {
          roundRectFill(ctx, P + 16, ry - 4, W - P * 2 - 32, 46, 10, pal.mineBg, pal.mineBorder);
        } else if (idx % 2 === 0) {
          roundRectFill(ctx, P + 16, ry - 4, W - P * 2 - 32, 46, 10, pal.rowAlt);
        }
        const gwRow = gwDetailsByEntry?.get(Number(s.entry));
        const liveRow = liveByEntry?.get(Number(s.entry));
        const capName = s.captain || gwRow?.captain || liveRow?.captain || "–";
        const starters = s.starters ?? gwRow?.starters ?? liveRow?.starters;
        const played = s.played ?? gwRow?.played ?? liveRow?.played;
        const playedTxt = starters ? `${Number(played || 0)}/${Number(starters)}` : "–";
        const chipTag = s.chip ? ` [${CHIP_LABEL[s.chip] || s.chip}]` : "";
        const hitTag = s.hit > 0 ? ` (-${Number(s.hit)})` : "";

        ctx.fillStyle = s.place <= 3 ? pal.prize : pal.text;
        ctx.font = FONT(800, 22);
        ctx.fillText(`#${s.place ?? idx + 1}`, colRank, ry + 7);
        ctx.fillStyle = pal.text;
        ctx.font = FONT(700, 21);
        ctx.fillText(`${String(s.entry_name || "").slice(0, 22)}${chipTag}${isMine ? " ⭐" : ""}`, colTeam, ry + 7);
        ctx.fillStyle = pal.sub;
        ctx.font = FONT(600, 19);
        ctx.fillText(String(capName).slice(0, 12), colCap, ry + 8);
        ctx.textAlign = "right";
        ctx.fillStyle = pal.sub;
        ctx.font = FONT(600, 19);
        ctx.fillText(playedTxt, colPlay, ry + 8);
        ctx.fillStyle = pal.text;
        ctx.font = FONT(800, 22);
        ctx.fillText(`${Number(s.net_points ?? 0)}${hitTag}`, colPts, ry + 7);
        ctx.fillStyle = Number(s.prize || 0) > 0 ? pal.prize : pal.sub;
        ctx.font = FONT(800, 21);
        ctx.fillText(Number(s.prize || 0) > 0 ? fmtBaht(s.prize) : "–", colPrize, ry + 7);
        ctx.textAlign = "left";
      });

      // Footer
      ctx.fillStyle = pal.sub;
      ctx.font = FONT(600, 22);
      ctx.fillText("FPL NBA NO BIAS • fplnba.web.app", P, H - 62);
      ctx.textAlign = "right";
      ctx.fillStyle = pal.sub;
      ctx.font = FONT(500, 20);
      ctx.fillText(new Date().toLocaleDateString("th-TH"), W - P, H - 62);

      return new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
    };

    const initialTheme = initialThemeArg === "dark" || initialThemeArg === "light"
      ? initialThemeArg
      : document.documentElement.dataset.theme === "dark" ? "dark" : "light";
    const blob = await renderPrizeBlob(initialTheme);
    if (!blob) return showError("สร้างรูปสรุปรางวัล GW ไม่สำเร็จ กรุณาลองใหม่ครับ");
    const filename = `gw${gwNum}-prize-${data.league_id}.png`;
    try {
      const shareMod = await loadTabModule("sharecard");
      if (shareMod && typeof shareMod.deliverShareImage === "function") {
        return await shareMod.deliverShareImage(blob, filename, {
          initialTheme,
          onRenderTheme: (nextTheme) => renderPrizeBlob(nextTheme),
        });
      }
    } catch {
      // fallback to direct download
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 3000);
  }

  /* ==================== H2H MATRIX & DEEP-SCAN & LINE TEXT ==================== */
  function renderH2hMatrix(container, data) {
    if (!container) return;
    const h2h = data?.h2h_matrix;
    const table = Array.isArray(h2h?.table) ? h2h.table : [];
    if (!table.length) {
      container.classList.add("hidden");
      container.innerHTML = "";
      return;
    }
    const rowsHtml = table
      .map((r, idx) => {
        const isMine = Number(r.entry) === Number(state.teamId);
        return `
          <tr${isMine ? ' class="league-my-row"' : ""}>
            <td class="num"><strong>#${idx + 1}</strong>${isMine ? ' <span title="ทีมของคุณ">⭐</span>' : ""}</td>
            <td>
              <button type="button" class="nbcc-team-link" data-entry="${Number(r.entry)}" title="คลิกเพื่อส่องทีม">
                <strong>${esc(r.entry_name)}</strong>
              </button>
              <div class="muted ui-fs-11">${esc(r.player_name)}</div>
            </td>
            <td class="num gain-pos">${Number(r.wins || 0)}</td>
            <td class="num muted">${Number(r.draws || 0)}</td>
            <td class="num gain-neg">${Number(r.losses || 0)}</td>
            <td class="num">${Number(r.win_pct || 0).toFixed(1)}%</td>
            <td class="num"><strong>${Number(r.h2h_pts || 0).toLocaleString("th-TH")}</strong></td>
          </tr>`;
      })
      .join("");
    container.classList.remove("hidden");
    container.innerHTML = `
      <div class="section-toolbar">
        <div>
          <h3 class="ui-m0">⚔️ ตาราง H2H สมมติ (พบกันหมดทุก GW)</h3>
          <p class="muted ui-sub-line">จำลองแข่งตัวต่อตัวทุกคู่ตลอด ${Number(h2h.gws_count || 0)} GW (ชนะ 3 · เสมอ 1 · แพ้ 0)</p>
        </div>
      </div>
      <div class="table-wrap mt-8">
        <table class="data-table compact">
          <thead>
            <tr>
              <th>#</th>
              <th>ทีม</th>
              <th class="num">ชนะ</th>
              <th class="num">เสมอ</th>
              <th class="num">แพ้</th>
              <th class="num">Win %</th>
              <th class="num">แต้ม H2H</th>
            </tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>
      </div>`;
    bindTeamLinks(container);
  }

  async function runDeepScan(leagueId, container) {
    if (!container) return;
    const lid = Number(leagueId);
    if (!lid) return;
    container.classList.remove("hidden");
    container.innerHTML = `<span class="muted">⏳ กำลังวิเคราะห์กัปตันทั้งซีซั่น (cache 6 ชม.) เพื่อคำนวณกัปตันแม่นจริงและแต้มเสียจากการจัดตัว...</span>`;
    try {
      const res = await apiGet(`/api/league/${lid}/deep-scan`);
      const rows = Array.isArray(res?.rows) ? res.rows : [];
      const gws = Array.isArray(res?.gws_scanned) ? res.gws_scanned : [];
      if (!rows.length) {
        container.innerHTML = `<span class="muted">ยังไม่พบข้อมูล Picks ที่จบ GW แล้วสำหรับสแกน</span>`;
        return;
      }
      const rowsHtml = rows
        .map((r, idx) => {
          const isMine = Number(r.entry) === Number(state.teamId);
          const benchTxt = r.best_bench_gw ? `GW${Number(r.best_bench_gw)} (${Number(r.best_bench_pts)})` : "–";
          return `
            <tr${isMine ? ' class="league-my-row"' : ""}>
              <td class="num"><strong>#${idx + 1}</strong>${isMine ? ' <span title="ทีมของคุณ">⭐</span>' : ""}</td>
              <td>
                <button type="button" class="nbcc-team-link" data-entry="${Number(r.entry)}" title="คลิกเพื่อส่องทีม">
                  <strong>${esc(r.entry_name)}</strong>
                </button>
                <div class="muted ui-fs-11">${esc(r.player_name)}</div>
              </td>
              <td class="num"><strong>${Number(r.exact_captaincy_efficiency_pct || 0).toFixed(1)}%</strong></td>
              <td class="num">${Number(r.cap_pts_total || 0)} / ${Number(r.best_possible_cap_pts || 0)}</td>
              <td class="num gain-neg">-${Number(r.cap_pts_left || 0)}</td>
              <td class="num gain-neg">-${Number(r.lineup_pts_left || 0)}</td>
              <td class="num muted">${benchTxt}</td>
            </tr>`;
        })
        .join("");
      container.innerHTML = `
        <div class="section-toolbar">
          <div>
            <h3 class="ui-m0">🔍 วิเคราะห์กัปตันทั้งซีซั่น</h3>
            <p class="muted ui-sub-line">ดึงทีมจริงย้อนหลัง ${gws.length} GW (${gws.length ? `GW${gws[0]}–GW${gws[gws.length - 1]}` : ""}) • คำนวณแม่น 100% จากทีมจริง</p>
          </div>
        </div>
        <div class="table-wrap mt-8">
          <table class="data-table compact">
            <thead>
              <tr>
                <th>#</th>
                <th>ทีม</th>
                <th class="num">กัปตันแม่นจริง %</th>
                <th class="num">C ได้/สูงสุด</th>
                <th class="num">เสียจาก C</th>
                <th class="num">เสียจัด 11 ตัว</th>
                <th class="num">สำรองดองหนักสุด</th>
              </tr>
            </thead>
            <tbody>${rowsHtml}</tbody>
          </table>
        </div>`;
      bindTeamLinks(container);
    } catch (err) {
      container.innerHTML = `<span class="gain-neg">❌ วิเคราะห์กัปตันทั้งซีซั่นไม่สำเร็จ: ${esc(err.message)}</span>`;
    }
  }

  async function copyLeagueLineText(data) {
    const finished = [...(data.gw_history || [])].sort((a, b) => Number(b.gw) - Number(a.gw));
    const prov = buildProvisionalGwEntry(data);
    const chosen = finished[0] || prov;
    const gwLabel = chosen ? `GW${chosen.gw}${chosen.provisional ? " (ชั่วคราว)" : ""}` : "";
    const podium = (chosen?.podium || []).slice(0, 3);
    const medals = ["🥇", "🥈", "🥉"];
    const topEarnerLines = (data.prize_leaderboard || [])
      .slice(0, 5)
      .map((r, i) => `${i + 1}. ${r.entry_name} (${r.player_name}) — ${fmtBaht(r.total_prize)}`);
    const leader = data.summary?.leader;
    const lines = [
      `🏆 สรุปผล ${data.league_name || `League #${data.league_id}`} ${gwLabel}`,
      "",
      ...(podium.length
        ? ["💰 โพเดียมประจำวีค (60฿/40฿/20฿):", ...podium.map((p, i) => `${medals[i] || `#${p.place}`} ${p.entry_name} — ${p.net_points} แต้ม (${fmtBaht(p.prize)})`)]
        : ["ยังไม่มีผลโพเดียม GW นี้"]),
      "",
      ...(topEarnerLines.length ? ["👑 Top 5 เงินรางวัลสะสม:", ...topEarnerLines] : []),
      ...(leader ? ["", `📊 จ่าฝูงคะแนนรวม: ${leader.entry_name} (${Number(leader.total || 0).toLocaleString("th-TH")} แต้ม)`] : []),
      "",
      "🔗 https://fplnba.web.app",
    ];
    const text = lines.join("\n");
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement("textarea");
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
    }
    if (typeof showFplToast === "function") showFplToast("📋 คัดลอกสรุปผลสำหรับวางใน LINE แล้ว!");
  }

  /* ==================== HALL OF FAME & STREAK TRACKER ==================== */
  function renderHallOfFame(container, data) {
    if (!container) return;
    const hof = data?.hall_of_fame;
    if (!hof || !(hof.form_table_5gw || []).length) {
      container.classList.add("hidden");
      container.innerHTML = "";
      return;
    }
    const rec = hof.records || {};
    const st = hof.longest_podium_streak;
    const dr = hof.longest_drought;
    const card = (title, item, cls, valFn) => {
      if (!item) {
        return `<div class="nbcc-award-card ${cls}"><span class="nbcc-award-title">${title}</span><span class="nbcc-award-val muted">–</span></div>`;
      }
      return `<div class="nbcc-award-card ${cls}">
        <span class="nbcc-award-title">${title}</span>
        <strong class="nbcc-award-val">${esc(item.entry_name)}</strong>
        <span class="nbcc-award-sub">${esc(item.player_name)} · ${esc(valFn(item))}</span>
      </div>`;
    };
    const cardsHtml = [
      card("🔥 สตรีคโพเดียมยาวสุด", st, "nbcc-award-best", (x) => `${Number(x.streak)} GW ติด (GW${(x.gws || []).join(",")})`),
      card("🏜️ ห่างเงินรางวัลนานสุด", dr, "nbcc-award-shame", (x) => `${Number(x.drought)} GW ล่าสุด`),
      card("🚀 แต้มสูงสุดใน 1 GW", rec.highest_single_gw, "nbcc-award-best", (x) => `GW${Number(x.gw)}: ${Number(x.value)} แต้ม`),
      card("💀 แต้มต่ำสุดใน 1 GW", rec.lowest_single_gw, "nbcc-award-shame", (x) => `GW${Number(x.gw)}: ${Number(x.value)} แต้ม`),
      card("🪑 ดองสำรองหนักสุด/วีค", rec.highest_single_bench, "nbcc-award-shame", (x) => `GW${Number(x.gw)}: ${Number(x.value)} แต้ม`),
      card("🩸 ติดลบหนักสุด/วีค", rec.biggest_single_hit, "nbcc-award-shame", (x) => `GW${Number(x.gw)}: -${Number(x.value)} แต้ม`),
    ].join("");

    const formRows = (hof.form_table_5gw || [])
      .slice(0, 12)
      .map((r, idx) => {
        const isMine = Number(r.entry) === Number(state.teamId);
        return `<tr${isMine ? ' class="league-my-row"' : ""}>
          <td class="num"><strong>#${idx + 1}</strong>${isMine ? ' <span title="ทีมของคุณ">⭐</span>' : ""}</td>
          <td><button type="button" class="nbcc-team-link" data-entry="${Number(r.entry)}"><strong>${esc(r.entry_name)}</strong></button> <span class="muted">(${esc(r.player_name)})</span></td>
          <td class="num"><strong>${Number(r.pts_5gw || 0)}</strong></td>
          <td class="num">${Number(r.avg_5gw || 0).toFixed(1)}</td>
          <td class="num">${Number(r.podiums_5gw || 0)}</td>
        </tr>`;
      })
      .join("");

    container.classList.remove("hidden");
    container.innerHTML = `
      <div class="section-toolbar">
        <div>
          <h3 class="ui-m0">🏛️ Hall of Fame, Streaks &amp; 5-GW Form</h3>
          <p class="muted ui-sub-line">สถิติสตรีค ตารางฟอร์ม 5 GW ล่าสุด และ All-Time Records ประจำลีก</p>
        </div>
      </div>
      <div class="hof-grid">${cardsHtml}</div>
      <div class="table-wrap mt-12">
        <table class="data-table compact">
          <thead><tr><th>#</th><th>ทีม (ฟอร์ม 5 GW ล่าสุด)</th><th class="num">รวม 5 GW</th><th class="num">เฉลี่ย/GW</th><th class="num">โพเดียม</th></tr></thead>
          <tbody>${formRows}</tbody>
        </table>
      </div>`;
    bindTeamLinks(container);
  }

  /* ==================== MAIN LOADERS ==================== */
  function renderAllNbccSections(data) {
    renderKpis(data);
    renderLiveGw(data);
    renderGwScoreCard(data);
    renderBumpChart($("#nbccBumpChartCard"), data);
    renderMonteCarlo($("#nbccMonteCarloCard"), data);
    renderAwardsAndMetrics($("#nbccAwardsCard"), data);
    renderH2hMatrix($("#nbccH2hCard"), data);
    renderHallOfFame($("#nbccHallOfFameCard"), data);
    populateFilters(data);
    renderLeaderboard();
    renderHistory();
  }

  async function loadNbccLeague(force = false) {
    wireControls();
    if (force) whatIfEvents = [];
    if (nbccCache && !force) {
      renderAllNbccSections(nbccCache);
      return;
    }
    try {
      const scoreCard = $("#nbccGwScoreCard");
      if (scoreCard && !nbccCache && typeof renderSkeletonHtml === "function") {
        scoreCard.classList.remove("hidden");
        scoreCard.innerHTML = renderSkeletonHtml("rows", 5);
      }
      scoreCard?.setAttribute("aria-busy", "true");
      const qs = force ? "?force_refresh=1" : "";
      const data = await apiGet(`/api/league/${NBCC_LEAGUE_ID}/history${qs}`);
      nbccCache = data;
      renderAllNbccSections(data);
    } catch (err) {
      if (!nbccCache) {
        const card = $("#nbccGwScoreCard");
        if (card) {
          card.innerHTML = '<p>โหลดประวัติลีก NBCC ไม่สำเร็จ</p><button class="btn btn-secondary" type="button">ลองอีกครั้ง</button>';
          card.querySelector("button").addEventListener("click", () => loadNbccLeague(true));
        }
      } else if ($("#tab-nbcc.active")) {
        showError("อัปเดตลีก NBCC ไม่สำเร็จ กำลังแสดงข้อมูลเดิม");
      }
    } finally {
      $("#nbccGwScoreCard")?.setAttribute("aria-busy", "false");
    }
  }

  async function loadIntelForLeague(leagueId, containerEl) {
    if (!containerEl) return;
    const lid = Number(leagueId);
    if (!lid) return;
    const seq = ++intelReqSeq;
    containerEl.classList.remove("hidden");
    containerEl.innerHTML = `<div class="card"><span class="muted">⏳ กำลังวิเคราะห์ข้อมูลเชิงลึกทั้งฤดูกาลและจำลอง Monte Carlo 5,000 รอบ สำหรับลีก #${lid}...</span></div>`;
    try {
      const data = await apiGet(`/api/league/${lid}/history`);
      if (seq !== intelReqSeq) return;
      containerEl.innerHTML = `
        <div class="card">
          <div class="nbcc-intel-header">
            <div>
              <h3 class="ui-m0">🧠 วิเคราะห์ลีกเชิงลึก: ${esc(data.league_name || `League #${lid}`)}</h3>
              <p class="muted ui-sub-line">Bump Chart • Monte Carlo 5,000 รอบ • Manager Awards &amp; Hall of Shame</p>
            </div>
            <div class="filter-row">
              <button type="button" class="btn btn-secondary btn-sm" data-intel-deepscan>🔍 วิเคราะห์กัปตันทั้งซีซั่น</button>
              <button type="button" class="btn btn-secondary btn-sm" data-intel-copy>📋 คัดลอก LINE</button>
              <button type="button" class="btn btn-primary btn-sm" data-intel-share>📸 แชร์สรุปผล GW ลงกลุ่มไลน์</button>
              <button type="button" class="btn btn-ghost btn-sm" data-intel-close>✕ ปิด</button>
            </div>
          </div>
          <div data-intel-bump class="mt-12"></div>
          <div data-intel-mc class="mt-16"></div>
          <div data-intel-awards class="mt-16"></div>
          <div data-intel-deepscan-box class="mt-16 hidden"></div>
          <div data-intel-h2h class="mt-16"></div>
          <div data-intel-hof class="mt-16"></div>
        </div>`;
      containerEl.querySelector("[data-intel-close]")?.addEventListener("click", () => {
        containerEl.classList.add("hidden");
      });
      containerEl.querySelector("[data-intel-deepscan]")?.addEventListener("click", () => {
        runDeepScan(lid, containerEl.querySelector("[data-intel-deepscan-box]"));
      });
      containerEl.querySelector("[data-intel-copy]")?.addEventListener("click", () => {
        copyLeagueLineText(data);
      });
      containerEl.querySelector("[data-intel-share]")?.addEventListener("click", () => {
        shareLeagueGwPng(data);
      });
      renderBumpChart(containerEl.querySelector("[data-intel-bump]"), data);
      renderMonteCarlo(containerEl.querySelector("[data-intel-mc]"), data);
      renderAwardsAndMetrics(containerEl.querySelector("[data-intel-awards]"), data);
      renderH2hMatrix(containerEl.querySelector("[data-intel-h2h]"), data);
      renderHallOfFame(containerEl.querySelector("[data-intel-hof]"), data);
    } catch (err) {
      if (seq !== intelReqSeq) return;
      containerEl.innerHTML = `<div class="card"><span class="gain-neg">❌ วิเคราะห์ลีกเชิงลึกไม่สำเร็จ: ${esc(err.message)}</span></div>`;
    }
  }

  window.FPLTabs = window.FPLTabs || {};
  window.FPLTabs.nbcc = { load: loadNbccLeague, loadIntelForLeague };
})();
