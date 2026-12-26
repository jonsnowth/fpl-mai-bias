/* FPL NBA — C&I FPL NBCC LEAGUE 26/27 (#165167) Prize History & Leaderboard
 * Lazy-loaded by app.js via loadTabModule("nbcc").
 * Exposes window.FPLTabs.nbcc = { load }.
 */
(function () {
  "use strict";

  const NBCC_LEAGUE_ID = 165167;
  let nbccCache = null;
  let selectedScoreGw = null;
  let sortMode = "prize"; // "prize" | "pts"
  let gwOrder = "desc"; // "desc" | "asc"
  let gwFilter = "all";
  let memberFilter = "all";
  let expandedGws = new Set();
  let wiredOnce = false;

  const esc = (s) =>
    String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");

  function renderBadge(src, name = "") {
    if (src && /^https?:\/\//i.test(src)) {
      return `<img class="nbcc-badge" src="${esc(src)}" alt="${esc(name)}" loading="lazy" referrerpolicy="no-referrer" />`;
    }
    return `<span class="nbcc-badge nbcc-badge-empty" aria-hidden="true"></span>`;
  }

  const fmtBaht = (val) => {
    const n = Number(val || 0);
    return `${Number.isInteger(n) ? n.toLocaleString("th-TH") : n.toFixed(2)}฿`;
  };

  function wireControls() {
    if (wiredOnce) return;
    wiredOnce = true;

    $("#nbccRefreshBtn")?.addEventListener("click", () => loadNbccLeague(true));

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

  function renderKpis(data) {
    const grid = $("#nbccKpiGrid");
    if (!grid) return;
    const sum = data.summary || {};
    const top = sum.top_earner;
    const leader = sum.leader;
    const inProg = sum.in_progress_gw ? ` · GW${sum.in_progress_gw} กำลังแข่ง` : "";
    const meta = $("#nbccMeta");
    if (meta) {
      meta.textContent = `ลีก #${data.league_id} · สรุปแล้ว ${sum.total_gws || 0} GW${inProg} · คิดจากคะแนนประจำวีค (ไม่หักแต้ม Hit)`;
    }
    const title = $("#nbccTitle");
    if (title && data.league_name) {
      title.textContent = `💰 ${data.league_name}`;
    }

    grid.innerHTML = `
      <div class="nbcc-kpi-card">
        <span class="nbcc-kpi-label">จำนวน GW ที่สรุปแล้ว</span>
        <strong class="nbcc-kpi-val num">${sum.total_gws || 0} GW</strong>
        <span class="nbcc-kpi-sub muted">${sum.in_progress_gw ? `GW${sum.in_progress_gw} รอจบวีค` : "อัปเดตล่าสุด"}</span>
      </div>
      <div class="nbcc-kpi-card">
        <span class="nbcc-kpi-label">เงินรางวัลรวม (38 GW)</span>
        <strong class="nbcc-kpi-val num nbcc-money">${fmtBaht(120 * 38)}</strong>
        <span class="nbcc-kpi-sub muted">แจกแล้ว ${fmtBaht(sum.total_payout || 0)} (${sum.total_gws || 0}/38 GW)</span>
      </div>
      <div class="nbcc-kpi-card">
        <span class="nbcc-kpi-label">แชมป์เงินรางวัลสะสม</span>
        <strong class="nbcc-kpi-val">${top ? esc(top.entry_name) : "–"}</strong>
        <span class="nbcc-kpi-sub muted">${top ? `${fmtBaht(top.total_prize)} (${top.podiums} โพเดียม)` : "–"}</span>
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
    const rows = sortMode === "pts" ? nbccCache.standings || [] : nbccCache.prize_leaderboard || [];
    if (!rows.length) {
      tbody.innerHTML = `<tr><td colspan="8" class="muted">ไม่พบข้อมูลสมาชิกในลีก</td></tr>`;
      return;
    }

    const totalPayout = Number(nbccCache.summary?.total_payout || 0);
    const totalRow = `
      <tr class="nbcc-total-row" style="border-top:2px solid var(--border);background:var(--bg-soft);font-weight:700;">
        <td colspan="7" style="text-align:right;">รวมเงินรางวัลทั้งหมด (${nbccCache.summary?.total_gws || 0} GW)</td>
        <td class="num"><strong class="nbcc-money">${fmtBaht(totalPayout)}</strong></td>
      </tr>`;

    tbody.innerHTML = rows
      .map((r, idx) => {
        const isMine = Number(r.entry) === Number(state.teamId);
        const displayRank = sortMode === "pts" ? r.rank || idx + 1 : idx + 1;
        const leagueRankHint =
          sortMode === "prize" && r.rank ? ` <span class="muted" style="font-size:11px;">(ลีก #${r.rank})</span>` : "";
        const orHtml = r.overall_rank
          ? `<div class="muted" style="font-size:11px;font-weight:400;">OR #${Number(r.overall_rank).toLocaleString("th-TH")}</div>`
          : "";
        return `
          <tr${isMine ? ' class="league-my-row"' : ""}>
            <td class="num"><strong>#${displayRank}</strong>${isMine ? ' <span title="ทีมของคุณ">⭐</span>' : ""}</td>
            <td>
              <button type="button" class="nbcc-team-link" data-entry="${r.entry}" title="คลิกเพื่อส่องทีม">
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

    $$("#nbccLeaderboardTable .nbcc-team-link").forEach((btn) => {
      btn.addEventListener("click", () => {
        const eid = Number(btn.dataset.entry);
        if (!eid) return;
        switchToTab("creators", true);
        loadCreatorTeam(eid);
      });
    });
  }

  function renderPodiumSlot(entries, placeTarget) {
    const matched = entries.filter((p) => p.place === placeTarget);
    if (!matched.length) return `<span class="muted">–</span>`;
    return matched
      .map((p) => {
        const isMine = Number(p.entry) === Number(state.teamId);
        const hitTag = p.hit > 0 ? `<span class="nbcc-hit-tag">-${p.hit}</span>` : "";
        const tieTag = p.tied ? `<span class="nbcc-tie-tag">เสมอ</span>` : "";
        return `
          <div class="nbcc-podium-item${isMine ? " is-mine" : ""}">
            <div class="nbcc-podium-name">
              <strong>${esc(p.entry_name)}</strong>
              <span class="muted">(${esc(p.player_name)})</span>
            </div>
            <div class="nbcc-podium-meta num">
              <strong>${p.net_points}</strong> คะแนน ${hitTag} ${tieTag}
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
      place: r.place,
      tied: Boolean(r.tied),
      net_points: Number(r.live_points || 0),
      gross_points: Number(r.live_points || 0),
      hit: 0,
      chip: r.chip || null,
      prize: Number(r.projected_prize || 0),
    }));
    const podium = allScores.filter((r) => r.prize > 0);
    const totalPayout = podium.reduce((sum, r) => sum + Number(r.prize || 0), 0);
    return { gw, provisional: true, total_payout: totalPayout, podium, all_scores: allScores };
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
            const hitStr = s.hit > 0 ? ` <span class="nbcc-hit-tag">-${s.hit}</span>` : "";
            const chipStr = s.chip ? ` <span class="cap-mini">${esc(s.chip)}</span>` : "";
            const prizeStr = s.prize > 0 ? ` · <strong class="nbcc-money">${fmtBaht(s.prize)}</strong>` : "";
            return `<div class="nbcc-all-item"><span>${medal} <strong>${esc(s.entry_name)}</strong>${chipStr}</span><span class="num"><strong>${s.net_points}</strong>${hitStr}${prizeStr}</span></div>`;
          })
          .join("");

        return `
          <tr class="nbcc-gw-row" data-gw="${g.gw}" title="คลิกเพื่อดูคะแนนทุกคนใน GW${g.gw}">
            <td class="num"><strong>GW${g.gw}</strong>${g.provisional ? ' <span class="cp-pill" style="font-size:10px;">ชั่วคราว</span>' : ""}<div class="nbcc-money" style="font-size:11px;">รวม ${fmtBaht(g.total_payout || 0)}</div><div class="muted" style="font-size:11px;">${isOpen ? "▲ ซ่อน" : "▼ ดูทั้งหมด"}</div></td>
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
        gws.map((g) => `<option value="${g.gw}">GW${g.gw}${g.provisional ? " (ชั่วคราว)" : ""}</option>`).join("");
      if ([...gwSel.options].some((o) => o.value === prevGw)) gwSel.value = prevGw;
    }

    const sel = $("#nbccMemberFilter");
    if (!sel) return;
    const prev = sel.value || "all";
    const members = data.standings || [];
    sel.innerHTML =
      `<option value="all">👥 ทุกคน (${members.length} ทีม)</option>` +
      members.map((m) => `<option value="${m.entry}">${esc(m.entry_name)} (${esc(m.player_name)})</option>`).join("");
    if ([...sel.options].some((o) => o.value === prev)) sel.value = prev;
  }

  function renderLiveGw(data) {
    const card = $("#nbccLiveCard");
    if (!card) return;
    const live = data?.live_gw;
    const rows = Array.isArray(live?.rows) ? live.rows : [];
    if (!live || !rows.length) {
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
    const chipLabel = { bboost: "BB", "3xc": "TC", freehit: "FH", wildcard: "WC" };
    const bodyRows = rows
      .map((r) => {
        const isMine = Number(r.entry) === Number(state.teamId);
        const chipTag = r.chip ? ` <span class="cp-pill">${esc(chipLabel[r.chip] || r.chip)}</span>` : "";
        const prizeTxt = r.projected_prize > 0 ? `<strong class="nbcc-money">${fmtBaht(r.projected_prize)}</strong>${r.tied ? ' <span class="muted" style="font-size:11px;">(เสมอ)</span>' : ""}` : `<span class="muted">–</span>`;
        const playedTxt = r.starters ? `${r.played}/${r.starters}` : "–";
        return `
          <tr${isMine ? ' class="league-my-row"' : ""}>
            <td class="num"><strong>#${r.place}</strong>${isMine ? ' <span title="ทีมของคุณ">⭐</span>' : ""}</td>
            <td>
              <div class="nbcc-team-wrap">
                ${renderBadge(r.club_badge_src || (data?.standings || []).find((m) => Number(m.entry) === Number(r.entry))?.club_badge_src, r.entry_name)}
                <div>
                  <button type="button" class="nbcc-team-link" data-entry="${r.entry}" title="คลิกเพื่อส่องทีม">
                    <strong>${esc(r.entry_name)}</strong>
                  </button>
                  <span class="muted">(${esc(r.player_name)})</span>${chipTag}
                </div>
              </div>
            </td>
            <td>${r.captain ? esc(r.captain) : '<span class="muted">–</span>'}</td>
            <td class="num muted">${playedTxt}</td>
            <td class="num"><strong>${Number(r.live_points || 0).toLocaleString("th-TH")}</strong></td>
            <td class="num">${prizeTxt}</td>
          </tr>`;
      })
      .join("");
    card.innerHTML = `
      <div class="section-toolbar">
        <div>
          <h3 style="margin:0;">🔴 คะแนนสด GW${live.gw}</h3>
          <p class="muted" style="font-size:12px;margin:2px 0 0;">คะแนนสดประจำวีค (ยังไม่จบวีค • ไม่หักแต้ม Hit)${timeTxt}</p>
        </div>
      </div>
      <div class="table-wrap mt-8">
        <table id="nbccLiveTable" class="data-table compact">
          <thead>
            <tr>
              <th>#</th>
              <th>ทีม</th>
              <th>กัปตัน</th>
              <th class="num">ลงแล้ว</th>
              <th class="num">คะแนนสด</th>
              <th class="num">รางวัลคาดการณ์</th>
            </tr>
          </thead>
          <tbody>${bodyRows}</tbody>
        </table>
      </div>`;
    $$("#nbccLiveTable .nbcc-team-link").forEach((btn) => {
      btn.addEventListener("click", () => {
        const eid = Number(btn.dataset.entry);
        if (!eid) return;
        switchToTab("creators", true);
        loadCreatorTeam(eid);
      });
    });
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
      selectedScoreGw = finished.length ? Number(finished[0].gw) : Number(allGws[0].gw);
    }
    const sel = allGws.find((g) => Number(g.gw) === Number(selectedScoreGw)) || allGws[0];
    const scores = Array.isArray(sel.all_scores) ? sel.all_scores : [];
    const chipLabel = { bboost: "BB", "3xc": "TC", freehit: "FH", wildcard: "WC" };
    const opts = allGws
      .map((g) => `<option value="${g.gw}"${Number(g.gw) === Number(sel.gw) ? " selected" : ""}>GW${g.gw}${g.provisional ? " (ชั่วคราว)" : ""}</option>`)
      .join("");
    const rowsHtml = scores
      .map((s) => {
        const isMine = Number(s.entry) === Number(state.teamId);
        const medal = s.place === 1 ? "🥇" : s.place === 2 ? "🥈" : s.place === 3 ? "🥉" : `#${s.place}`;
        const chipPill = s.chip ? `<span class="cp-pill">${esc(chipLabel[s.chip] || s.chip)}</span>` : "";
        const hitPill = s.hit > 0 ? `<span class="nbcc-hit-tag">-${s.hit}</span>` : "";
        const chipTag = chipPill || `<span class="muted">–</span>`;
        const hitTag = hitPill || `<span class="muted">–</span>`;
        const mobileMeta = (chipPill || hitPill) ? `<span class="nbcc-mobile-meta">${chipPill}${hitPill}</span>` : "";
        const prizeTag = s.prize > 0 ? `<strong class="nbcc-money">${fmtBaht(s.prize)}</strong>${s.tied ? ' <span class="muted" style="font-size:11px;">(เสมอ)</span>' : ""}` : `<span class="muted">–</span>`;
        const badge = renderBadge(s.club_badge_src || (data?.standings || []).find((m) => Number(m.entry) === Number(s.entry))?.club_badge_src, s.entry_name);
        return `
          <tr${isMine ? ' class="league-my-row"' : ""}>
            <td class="num nbcc-col-rank"><strong>${medal}</strong>${isMine ? ' <span title="ทีมของคุณ">⭐</span>' : ""}</td>
            <td class="nbcc-col-team">
              <div class="nbcc-team-wrap">
                ${badge}
                <div class="nbcc-team-text">
                  <div class="nbcc-team-line">
                    <button type="button" class="nbcc-team-link" data-entry="${s.entry}" title="คลิกเพื่อส่องทีม">
                      <strong>${esc(s.entry_name)}</strong>
                    </button>${mobileMeta}
                  </div>
                  <div class="nbcc-player-sub muted">${esc(s.player_name)}</div>
                </div>
              </div>
            </td>
            <td class="num nbcc-col-desktop">${chipTag}</td>
            <td class="num nbcc-col-desktop">${hitTag}</td>
            <td class="num"><strong>${Number(s.net_points ?? 0).toLocaleString("th-TH")}</strong></td>
            <td class="num nbcc-col-prize">${prizeTag}</td>
          </tr>`;
      })
      .join("");

    card.classList.remove("hidden");
    card.innerHTML = `
      <div class="section-toolbar" style="flex-wrap:wrap;gap:8px;">
        <div>
          <h3 style="margin:0;">📊 ตารางคะแนนเฉพาะ GW${sel.gw}${sel.provisional ? ' <span class="cp-pill">ชั่วคราว</span>' : ""}</h3>
          <p class="muted" style="font-size:12px;margin:2px 0 0;">${sel.provisional ? "คะแนนชั่วคราวระหว่างรอ FPL ปิดยอด" : `สรุปยอดแล้ว • รวมรางวัล ${fmtBaht(sel.total_payout || 0)}`}</p>
        </div>
        <select id="nbccScoreGwSelect" aria-label="เลือก Gameweek">${opts}</select>
      </div>
      <div class="table-wrap mt-8">
        <table id="nbccGwScoreTable" class="data-table compact nbcc-gw-score-table">
          <thead>
            <tr>
              <th class="nbcc-col-rank">#</th>
              <th>ทีม</th>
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
    $$("#nbccGwScoreTable .nbcc-team-link").forEach((btn) => {
      btn.addEventListener("click", () => {
        const eid = Number(btn.dataset.entry);
        if (!eid) return;
        switchToTab("creators", true);
        loadCreatorTeam(eid);
      });
    });
  }

  async function loadNbccLeague(force = false) {
    wireControls();
    if (nbccCache && !force) {
      renderKpis(nbccCache);
      renderLiveGw(nbccCache);
      renderGwScoreCard(nbccCache);
      populateFilters(nbccCache);
      renderLeaderboard();
      renderHistory();
      return;
    }
    try {
      const scoreCard = $("#nbccGwScoreCard");
      if (scoreCard && !nbccCache && typeof renderSkeletonHtml === "function") {
        scoreCard.classList.remove("hidden");
        scoreCard.innerHTML = renderSkeletonHtml("rows", 5);
      }
      showLoading(`กำลังโหลดประวัติลีก #${NBCC_LEAGUE_ID}...`);
      const qs = force ? "?force_refresh=1" : "";
      const data = await apiGet(`/api/league/${NBCC_LEAGUE_ID}/history${qs}`);
      nbccCache = data;
      renderKpis(data);
      renderLiveGw(data);
      renderGwScoreCard(data);
      populateFilters(data);
      renderLeaderboard();
      renderHistory();
    } catch (err) {
      showError(err.message || "โหลดข้อมูลลีก NBCC ไม่สำเร็จ");
    } finally {
      hideLoading();
    }
  }

  window.FPLTabs = window.FPLTabs || {};
  window.FPLTabs.nbcc = { load: loadNbccLeague };
})();
