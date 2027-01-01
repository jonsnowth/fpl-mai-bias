/* Lazy tab module: Live points, fixtures, xPts vs actual & polling (static/tabs/live.js) */
(function () {
  "use strict";

// This GW's matches with live scores (refreshed with the live poll: every 60 s while a match is on)
function renderLiveFixtures(res) {
  const card = $("#liveFixturesCard");
  const body = $("#liveFixturesBody");
  const fx = res?.fixtures || [];
  if (!card || !body) return;
  if (!fx.length) {
    card.classList.add("hidden");
    return;
  }
  card.classList.remove("hidden");
  const mine = new Set((res.players || []).map((p) => Number(p.team_id)).filter(Boolean));
  const myTeams = new Set();
  [...(state.teamData?.lineup?.starters || []), ...(state.teamData?.lineup?.bench || [])].forEach((p) => myTeams.add(Number(p.team_id)));
  const owned = myTeams.size ? myTeams : mine;
  const myPids = new Set((res.players || []).map((p) => Number(p.id)));
  const live = fx.filter((f) => f.started && !f.finished).length;
  const sub = $("#liveFixturesSub");
  if (sub) sub.textContent = live ? `🔴 กำลังแข่ง ${live} คู่ · อัปเดตทุก 1 นาที` : `GW${res.gw} · ${fx.filter((f) => f.finished).length}/${fx.length} คู่จบแล้ว`;
  let lastDay = "";
  body.innerHTML = fx
    .map((f) => {
      const d = f.kickoff ? new Date(f.kickoff) : null;
      const day = d ? d.toLocaleDateString("th-TH", { weekday: "long", day: "numeric", month: "short" }) : "ยังไม่กำหนดวัน";
      const head = day !== lastDay ? `<div class="lf-day">${day}</div>` : "";
      lastDay = day;
      const isLive = f.started && !f.finished;
      const mid = f.started
        ? `<span class="lf-score${isLive ? " is-live" : ""}">${f.home_score ?? 0} - ${f.away_score ?? 0}</span>`
        : `<span class="lf-time">${kickoffText(f.kickoff, false) || "–"}</span>`;
      const status = isLive ? `<span class="lf-status is-live">${f.minutes ? f.minutes + "'" : "LIVE"}</span>` : f.finished ? `<span class="lf-status">จบ</span>` : `<span class="lf-status"></span>`;
      const hm = owned.has(Number(f.home_id)) || owned.has(Number(f.away_id));
      // The player's live FPL points this GW
      const ptsTag = (g) => (g.pts === undefined ? "" : `<b class="lf-pts${g.pts < 0 ? " is-neg" : ""}" title="แต้มแฟนตาซี GW นี้">${g.pts}</b>`);
      const scorerHtml = (list) =>
        (list || [])
          .map((g) => {
            const me = myPids.has(Number(g.id));
            const n = g.goals > 1 ? ` ×${g.goals}` : "";
            return `<span class="lf-scorer${me ? " is-mine" : ""}"${me ? ' title="นักเตะในทีมคุณ"' : ""}>⚽ ${g.name}${g.og ? " (OG)" : ""}${n}${ptsTag(g)}</span>`;
          })
          .join("");
      const chip = (g, icon, text, extra = "") => {
        const me = myPids.has(Number(g.id));
        return `<span class="lf-scorer${me ? " is-mine" : ""}${extra}"${me ? ' title="นักเตะในทีมคุณ"' : ""}>${icon} ${text}${ptsTag(g)}</span>`;
      };
      const evHtml = (side) =>
        scorerHtml(f[`${side}_scorers`]) +
        (f[`${side}_assists`] || []).map((g) => chip(g, "🅰️", g.name + (g.n > 1 ? ` ×${g.n}` : ""))).join("") +
        (f[`${side}_cards`] || []).map((g) => chip(g, g.red ? "🟥" : "🟨", g.name)).join("") +
        (f[`${side}_dc`] || [])
          .map((g) => chip(g, g.done ? "🛡️" : "⏳", `${g.name} ${g.dc}/${g.need}`, g.done ? " is-dc-done" : " is-dc-near"))
          .join("");
      const hs = evHtml("home");
      const as = evHtml("away");
      // Bonus summary for the match: official, or provisional from BPS while it is not confirmed
      const bon = [...(f.home_bonus || []), ...(f.away_bonus || [])].sort((a, b) => b.n - a.n);
      const bonusLine = bon.length
        ? `<div class="lf-bonus">⭐ โบนัส${bon.some((b) => b.est) ? " (คาดการณ์จาก BPS)" : ""}: ${bon.map((b) => chip(b, `+${b.n}`, b.name)).join("")}</div>`
        : "";
      const scorers = hs || as ? `<div class="lf-scorers"><div class="lf-sc-home">${hs}</div><div></div><div class="lf-sc-away">${as}</div></div>` : "";
      return `${head}<div class="lf-row${isLive ? " is-live" : ""}${hm ? " is-mine" : ""}">
        <span class="lf-team lf-home">${f.home_short}</span>${mid}<span class="lf-team lf-away">${f.away_short}</span>${status}
        ${scorers}${bonusLine}
      </div>`;
    })
    .join("");
}

async function renderLiveXptsVsActual(res) {
  const card = $("#liveXptsActualCard");
  const body = $("#liveXptsActualBody");
  if (!card || !body) return;
  try {
    const starters = (res.players || []).filter((p) => Number(p.mult) > 0);
    if (!starters.length) {
      card.classList.add("hidden");
      return;
    }
    const lu = state.teamData?.lineup;
    const luMap = new Map([...(lu?.starters || []), ...(lu?.bench || [])].map((p) => [Number(p.id), p]));
    const missing = starters.some((p) => numOrNull(luMap.get(Number(p.id))?.xpts) === null);
    if (missing) await ensurePlayerListCache();
    if (state.lastLiveData !== res) return;

    // xPts must match the SAME gameweek as the live data (res.gw).
    // Per-GW projections first; the generic lineup/cache xpts is only used when the lineup is for res.gw.
    const resGw = Number(res.gw);
    const lineupGw = Number(lu?.gw);
    const lineupIsSameGw = Number.isFinite(resGw) && lineupGw === resGw;
    // Last resort: xPts snapshot saved by saveTeamXptsSnapshot() while the lineup was still on resGw.
    const snap = Number.isFinite(resGw) ? state.xptsSnapshots[resGw] || null : null;
    const rows = starters.map((p) => {
      const lp = luMap.get(Number(p.id));
      const cached = playerListCache?.get(Number(p.id));
      const xp = firstNum(
        lp?.gw_xpts?.[resGw],
        cached?.gw_xpts?.[resGw],
        lineupIsSameGw ? firstNum(lp?.xpts, cached?.xpts, cached?.next_gw_xpts) : null,
        snap?.[Number(p.id)]
      );
      const mult = Math.max(1, Number(p.mult) || 1);
      const actual = Number(p.pts || 0) * mult;
      const xpts = xp === null ? null : xp * mult;
      const diff = xpts === null ? null : actual - xpts;
      const capTag = mult >= 3 ? " (TC)" : mult === 2 ? " (C)" : "";
      return { name: `${p.web_name || "-"}${capTag}`, pos: Number(p.pos) || 0, actual, xpts, diff };
    });

    const matched = rows.filter((r) => r.xpts !== null);
    const noXp = rows.length - matched.length;
    if (!matched.length) { card.classList.add("hidden"); return; }
    const hasXp = matched.length > 0;
    const totalActual = matched.reduce((s, r) => s + r.actual, 0);
    const totalXp = matched.reduce((s, r) => s + r.xpts, 0);
    const totalDiff = totalActual - totalXp;
    const mae = hasXp ? matched.reduce((s, r) => s + Math.abs(r.diff), 0) / matched.length : null;
    const notice = hasXp
      ? ""
      : `<div class="ui-notice-soft">
          ⚠️ ไม่มี xPts สำหรับ GW${resGw} (การคาดการณ์เริ่มตั้งแต่ GW${lu?.gw ?? "-"}) จึงแสดง "-" ในคอลัมน์ xPts และ Diff
        </div>`;

    const signed = (v) => (v == null ? "–" : `${Number(v) >= 0 ? "+" : ""}${Number(v).toFixed(1)}`);
    const bodyRows = rows
      .map((r) => {
        const diffClass = r.diff >= 0 ? "t-pos" : "t-neg";
        const diffHtml =
          r.diff === null
            ? `<span class="muted">-</span>`
            : `<strong class="${diffClass}">${signed(r.diff)}</strong>`;
        return `<tr>
          <td>${escHtml(r.name)}</td>
          <td class="num">${r.actual}</td>
          <td class="num">${r.xpts === null ? "-" : r.xpts.toFixed(1)}</td>
          <td class="num">${diffHtml}</td>
        </tr>`;
      })
      .join("");

    const summaryHtml = hasXp
      ? `รวม Actual <strong class="num">${totalActual}</strong> vs xPts
        <strong class="num">${totalXp.toFixed(1)}</strong>
        (Diff <strong class="${totalDiff >= 0 ? "t-pos" : "t-neg"}">${signed(totalDiff)}</strong>)
        • MAE <strong class="num">${mae === null ? "-" : mae.toFixed(2)}</strong>
        ${noXp ? `• ไม่มี xPts ${noXp} คน` : ""}`
      : `รวม Actual <strong class="num">${totalActual}</strong> vs xPts <strong>-</strong> (Diff <strong>-</strong>)`;

    body.innerHTML = `
      ${notice}
      <div class="ui-page-sub mb-8">
        ${summaryHtml}
      </div>
      <div class="table-wrap">
        <table class="data-table compact ui-table">
          <thead>
            <tr>
              <th>ผู้เล่น (ตัวจริง)</th>
              <th class="num">Actual</th>
              <th class="num">xPts</th>
              <th class="num">Diff</th>
            </tr>
          </thead>
          <tbody>${bodyRows}</tbody>
          <tfoot>
            <tr class="lv-xpts-total">
              <td>รวม</td>
              <td class="num">${totalActual}</td>
              <td class="num">${hasXp ? totalXp.toFixed(1) : "-"}</td>
              <td class="num${hasXp ? ` ${totalDiff >= 0 ? "t-pos" : "t-neg"}` : ""}">${hasXp ? signed(totalDiff) : "-"}</td>
            </tr>
          </tfoot>
        </table>
      </div>
      <div class="ui-page-sub mt-8">xPts = ค่าคาดการณ์นัดถัดไป (โดยประมาณ) เทียบกับแต้มสด GW ปัจจุบัน • Actual รวมตัวคูณกัปตัน • ไม่รวมตัวสำรองที่ขึ้นแทนอัตโนมัติ</div>`;
    card.classList.remove("hidden");
  } catch (err) {
    card.classList.add("hidden");
    console.warn("renderLiveXptsVsActual failed", err);
  }
}

// Post-GW review card (code in /tabs/review.js, loaded the first time the live tab shows a team).
function loadGwReview(tid, gw) {
  if (!tid) return Promise.resolve();
  const epoch = teamEpoch;
  return loadTabModule("review")
    .then((m) => isTeamContext(tid, epoch) && m.load(tid, gw))
    .catch((err) => console.error("GW review:", err));
}

let postSeq = 0;
function loadPostGwReview(tid, gw) {
  const epoch = teamEpoch, seq = ++postSeq;
  const host = document.getElementById("postGwReviewRoot");
  if (!host) return Promise.resolve();
  if (!tid) {
    host.innerHTML = `<div class="hero-empty fplr-header-card"><h2>สรุปผลงานหลังจบ GW</h2>
      <p>โหลดทีมเพื่อเทียบคะแนนจริงกับ xPts และดูผลจากการเลือกกัปตัน ตัวสำรอง และการย้ายตัว</p>
      <button type="button" class="btn btn-primary" data-switch-tab="pitch">ไปหน้าจัดทีม</button></div>`;
    return Promise.resolve();
  }
  host.innerHTML = `<div class="card"><div class="muted">⏳ กำลังวิเคราะห์ Luck vs Skill Scorecard...</div></div>`;
  const qs = `team_id=${encodeURIComponent(tid)}${gw ? `&gw=${encodeURIComponent(gw)}` : ""}`;
  return Promise.all([loadLazyExtras(), cachedApiGet(`/api/post-gw-review?${qs}`, 5 * 60 * 1000)])
    .then(([, data]) => {
      if (seq !== postSeq || !isTeamContext(tid, epoch)) return;
      const render = (value) => window.FPLLazyExtras?.renderPostGwReview(host, data, (nextGw) => loadPostGwReview(tid, nextGw), value);
      render(null);
      const placeholder = host.querySelector('.pgr-trend-card');
      if (!placeholder) return;
      const button = document.createElement("button");
      button.type = "button";
      button.className = "btn btn-secondary";
      button.textContent = "ดูกราฟย้อนหลัง";
      placeholder.replaceChildren(button);
      button.addEventListener("click", async () => {
        button.disabled = true;
        button.textContent = "กำลังโหลดกราฟย้อนหลัง…";
        try {
          const value = await cachedApiGet(`/api/post-gw-trend?team_id=${encodeURIComponent(tid)}`, 5 * 60 * 1000);
          if (seq !== postSeq || !isTeamContext(tid, epoch)) return;
          const temporary = document.createElement("div");
          window.FPLLazyExtras.renderPostGwReview(temporary, data, (nextGw) => loadPostGwReview(tid, nextGw), value);
          const graph = temporary.querySelector(".pgr-trend-card");
          if (graph) placeholder.replaceWith(graph);
          else placeholder.textContent = "ยังไม่มีข้อมูลกราฟย้อนหลัง";
        } catch {
          button.disabled = false;
          button.textContent = "โหลดกราฟไม่สำเร็จ · ลองอีกครั้ง";
        }
      });
    })
    .catch((err) => {
      if (seq !== postSeq || !isTeamContext(tid, epoch)) return;
      const card = document.createElement("div");
      card.className = "card";
      const msg = document.createElement("div");
      msg.className = "pgr-error";
      msg.textContent = `⚠️ โหลด Post-GW Review ไม่สำเร็จ: ${err.message || String(err)}`;
      card.appendChild(msg);
      host.innerHTML = "";
      host.appendChild(card);
    });
}

// Live points refresh by themselves only while it matters: every 60 s while a GW match is being
// played, once at the next kickoff when it is less than 3 hours away, never while the page or the
// live tab is hidden.
const livePoll = { timer: null, tid: null, res: null };
let liveSeq = 0;
function resetLive() {
  liveSeq++;
  clearTimeout(livePoll.timer);
  livePoll.tid = livePoll.res = state.lastLiveData = null;
  setRefreshing("live", false);
  for (const id of ["livePointsCard","liveSquadCard","liveWhyCard","liveFixturesCard","liveXptsActualCard","gwReviewCard"]) {
    $("#" + id)?.classList.add("hidden");
  }
  const hero = $("#liveHero");
  if (hero) hero.textContent = "";
}
function liveStamp(res) {
  const meta = responseInfo.get(res);
  const source = Number(res.captured_at_ms) || null;
  const saved = meta?.saved || (source && Date.now() - source >= 180_000);
  const when = source ? "ดึงจาก FPL " + thaiDataTime(source) : "ไม่ทราบเวลาต้นทาง · โหลด " + thaiDataTime(meta?.at);
  return { saved, when: when + " น. ไทย" };
}
function scheduleLivePoll(tid, res) {
  clearTimeout(livePoll.timer);
  livePoll.tid = tid;
  livePoll.res = res;
  let wait = null;
  if (responseInfo.get(res)?.saved || Number(res?.matches_live) > 0) wait = 60 * 1000;
  else if (res?.next_kickoff) {
    const ms = Date.parse(res.next_kickoff) - Date.now();
    if (ms > 0 && ms < 3 * 3600 * 1000) wait = ms + 2 * 60 * 1000;
  }
  if (wait === null) return;
  livePoll.timer = setTimeout(livePollTick, wait);
}
function livePollTick() {
  const tid = livePoll.tid;
  if (!tid || tid !== state.teamId) return;
  if (document.visibilityState !== "visible" || !$("#tab-live")?.classList.contains("active")) return; // resumes on return
  clearApiCache(`/api/live/${tid}`);
  loadLivePoints(tid);
}
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible" || !livePoll.res) return;
  // back on the page during a match: refresh now instead of waiting for the timer
  if (Number(livePoll.res.matches_live) > 0 && $("#tab-live")?.classList.contains("active")) livePollTick();
});

async function loadLivePoints(tid, { force = false, preset = null } = {}) {
  if (!tid) return;
  if (Number(tid) !== Number(state.teamId)) return;
  const epoch = teamEpoch;
  const seq = ++liveSeq;
  const current = () => seq === liveSeq && isTeamContext(tid, epoch);
  const liveUrl = `/api/live/${tid}`;
  $("#welcomeCard")?.classList.add("hidden");
  $("#livePointsCard")?.classList.remove("hidden");
  const strip = $("#livePointsStrip");
  if (!strip) return;
  const refreshBtn = preset ? null : $("#refreshLiveBtn");
  if (refreshBtn) {
    refreshBtn.disabled = true;
    refreshBtn.innerHTML = `<span class="live-spin"></span> กำลังโหลด`;
  }
  strip.classList.remove("hidden");
  if (!state.lastLiveData || force) strip.innerHTML = `<span class="muted">🔴 กำลังดึงคะแนนสด GW ปัจจุบัน...</span>`;
  try {
    if (force) clearApiCache(liveUrl);
    const res = preset || (await cachedApiGet(liveUrl, 60 * 1000));
    if (!current()) return;
    const expected = knownRound()?.current_gw;
    if (!res.gw || (res.team_id && +res.team_id !== +tid) || (expected && +expected !== +res.gw) ||
        (res.captured_at_ms && Date.now() - Number(res.captured_at_ms) > cacheLifetime(liveUrl))) {
      clearApiCache(liveUrl);
      throw new Error("ข้อมูลไม่ตรงกับทีม รอบแข่งขัน หรือเก่าเกิน 15 นาที");
    }
    if (!preset) writeSnap(liveUrl, res);
    const stamp = liveStamp(res);
    state.lastLiveData = res;
    if (!preset) scheduleLivePoll(tid, res);
    renderLiveFixtures(stamp.saved ? { ...res, fixtures: [] } : res);
    const all = res.players || [];
    const nameCounts = {};
    all.forEach((p) => {
      const nm = p.web_name || "";
      nameCounts[nm] = (nameCounts[nm] || 0) + 1;
    });
    const starters = all.filter((p) => p.mult > 0);
    const bench = all.filter((p) => p.mult === 0);
    const rows = { 1: [], 2: [], 3: [], 4: [] };
    starters.forEach((p) => (rows[p.pos] || rows[3]).push(p));
    const shownPts = (p) => Number(p.pts || 0) * Math.max(1, Number(p.mult) || 0);
    const benchPts = bench.reduce((s, p) => s + Number(p.pts || 0), 0);
    const played = starters.filter((p) => Number(p.minutes || 0) > 0).length;

    const evIconsOf = (p) => {
      const evIcons = [];
      if (Number(p.goals_scored || 0) > 0) evIcons.push("⚽".repeat(Math.min(3, Number(p.goals_scored))));
      if (Number(p.assists || 0) > 0) evIcons.push("🅰️".repeat(Math.min(3, Number(p.assists))));
      if (Number(p.clean_sheets || 0) > 0 && Number(p.pos) <= 3) evIcons.push("🧤");
      if (Number(p.defensive_contribution || 0) >= 10) evIcons.push("🛡️");
      return evIcons.join("");
    };

    const liveCard = (p) => {
      const badge =
        p.mult >= 2
          ? `<span class="cap-badge badge-c">${p.mult >= 3 ? "TC" : "C"}</span>`
          : p.is_vice
          ? `<span class="cap-badge badge-vc">VC</span>`
          : `<span class="cap-spacer"></span>`;
      const ptsShown = shownPts(p);
      const bonusVal = Number(p.bonus) > 0 ? Number(p.bonus) : Number(p.est_bonus || 0);
      const bonusEst = !(Number(p.bonus) > 0);
      const bonusBadge =
        bonusVal > 0
          ? ` <span class="bonus-pill${bonusEst ? " is-est" : ""}" title="${bonusEst ? "โบนัสคาดการณ์จาก BPS (ยังไม่ยืนยัน)" : "โบนัสยืนยันแล้ว"}">+${bonusVal}B</span>`
          : "";
      const ev = evIconsOf(p);
      // Score pill tiers: >=8 strong green (gold ring for a big captain haul), 4-7 light blue, <=3 grey
      const tier = ptsShown >= 8 ? "hi" : ptsShown >= 4 ? "mid" : "lo";
      const capRing = p.mult >= 2 && tier === "hi" ? " is-cap" : "";
      return `
        <div role="button" tabindex="0" class="player-node live-node ${Number(p.minutes || 0) > 0 ? "ms-played" : "ms-wait"}" data-pid="${p.id}">
          <div class="kit-row">
            <span class="cap-spacer"></span>
            <div class="kit-wrap">${renderKitSvg(p.team_short || "", p.pos)}</div>
            ${badge}
          </div>
          <div class="fplr-plate">
            <div class="node-name">${escHtml(nameCounts[p.web_name] > 1 ? `${escHtml(p.web_name)} (${escHtml(p.team_short)})` : p.web_name)}</div>
            <div class="node-footer">
              <span class="live-pts live-pts-${tier}${capRing}">${ptsShown}</span>
            </div>
            <div class="node-xg-row live-meta">${p.minutes}' <span>BPS ${p.bps}</span></div>
            <div class="node-ev-row live-ev">${ev || ""}${bonusBadge || ""}</div>
          </div>
        </div>`;
    };

    // Hero: badge + big total + one sub line
    const hero = $("#liveHero");
    if (hero) {
      hero.innerHTML = `
        <span class="live-badge">${stamp.saved ? "ข้อมูลที่บันทึกไว้" : (res.matches_live ? "<i></i>LIVE" : "คะแนน")} • GW${res.gw}</span>
        <div class="live-hero-score"><strong>${res.total_live_pts}</strong><span>แต้ม</span></div>
        <div class="live-hero-sub">ลงสนามแล้ว ${played}/${starters.length || 11} • สำรอง ${benchPts} แต้ม • ${escHtml(stamp.when)}</div>
        ${Number(state.teamData?.manager?.overall_rank) ? `<div class="live-hero-rank">อันดับรวม ${Number(state.teamData.manager.overall_rank).toLocaleString("th-TH")}</div>` : ""}`;
    }

    // Insights panel (right column on desktop)
    const xi = state.teamData?.lineup;
    const sameGw = Number(xi?.gw) === Number(res.gw);
    const refXpts = sameGw ? Number(xi?.starting_xpts_with_captain || 0) : 0;
    const liveNum = Number(res.total_live_pts || 0);
    const livePct = refXpts > 0 ? Math.min(100, Math.round((liveNum / refXpts) * 100)) : 0;
    const liveTone = refXpts > 0 && liveNum >= refXpts ? "#16a34a" : "#f97316";
    const top = [...starters].sort((a, b) => shownPts(b) - shownPts(a))[0];
    const posNames = { 1: "GK", 2: "DEF", 3: "MID", 4: "FWD" };
    const posSum = [1, 2, 3, 4].map((pos) => ({ pos, pts: (rows[pos] || []).reduce((s, p) => s + shownPts(p), 0), n: (rows[pos] || []).length }));
    const posMax = Math.max(1, ...posSum.map((x) => x.pts));

    // ---- Story chapters (presentation only; numbers come from the same live payload) ----
    const eoPct = (p) => {
      const ix = (state.playersIndex || []).find((x) => Number(x.id) === Number(p.id));
      return Number(ix?.selected_by_percent ?? p.selected_by_percent ?? 0);
    };
    const xptsById = {};
    if (sameGw) [...(xi?.starters || []), ...(xi?.bench || [])].forEach((q) => (xptsById[q.id] = Number(q.xpts ?? q.ep_next ?? 0)));
    const cap = starters.find((p) => p.mult >= 2);
    const toPlay = starters.filter((p) => !(Number(p.minutes || 0) > 0)).length;
    const diffVs = refXpts > 0 ? liveNum - refXpts : null;
    const gwAvg = Number(
      res.average_entry_score ??
      state.overview?.average_entry_score ??
      state.overview?.events?.find?.((e) => Number(e.id) === Number(res.gw))?.average_entry_score ??
      0
    ) || null;
    const diffAvg = gwAvg ? liveNum - gwAvg : null;
    const mgr = state.teamData?.manager;
    const currOr = Number(mgr?.overall_rank || 0) || null;
    const prevOr = Number(mgr?.prev_overall_rank || 0) || null;
    const orDelta = currOr && prevOr ? prevOr - currOr : null;
    const orSub = orDelta === null
      ? ""
      : orDelta > 0
      ? `▲ ${orDelta.toLocaleString("th-TH")}`
      : orDelta < 0
      ? `▼ ${Math.abs(orDelta).toLocaleString("th-TH")}`
      : "— คงที่";
    const kpi = (label, val, sub = "", tone = "") =>
      `<div class="lk"><span class="lk-l">${label}</span><strong class="lk-v num ${tone}">${val}</strong>${sub ? `<span class="lk-s">${sub}</span>` : ""}</div>`;

    // Live Bonus & DefCon Watchlist (My Squad — strictly real API fields)
    const fxList = res.fixtures || [];
    const teamFinished = (tid) =>
      fxList.length > 0 && !fxList.some((f) => !f.finished && (Number(f.home_id) === Number(tid) || Number(f.away_id) === Number(tid)));
    const wlDone = [];
    const wlNear = [];
    const wlWait = [];
    (res.players || []).forEach((p) => {
      const pos = Number(p.pos || 0);
      const mins = Number(p.minutes || 0);
      const bonus = Number(p.bonus || 0);
      const estB = Number(p.est_bonus || 0);
      const dc = Number(p.defensive_contribution || 0);
      const need = pos === 2 ? 10 : pos === 1 ? 99 : 12;
      const dcDone = pos !== 1 && dc >= need;
      const dcNear = pos !== 1 && !dcDone && mins > 0 && dc >= need - 4;
      const name = escHtml(p.web_name || "-");
      if (bonus > 0 || dcDone) {
        const tags = [];
        if (bonus > 0) tags.push(`+${bonus}B`);
        if (dcDone) tags.push(`DC ${dc}/${need}`);
        wlDone.push(`<span class="ui-badge ui-badge--positive">${name} · ${tags.join(" ")}</span>`);
      } else if (estB > 0 || dcNear) {
        const tags = [];
        if (estB > 0) tags.push(`คาด +${estB}B`);
        if (dcNear) tags.push(`DC ${dc}/${need}`);
        wlNear.push(`<span class="ui-badge ui-badge--warning">${name} · ${tags.join(" ")}</span>`);
      } else if (mins === 0 && !teamFinished(p.team_id)) {
        wlWait.push(`<span class="ui-badge ui-badge--neutral">${name}</span>`);
      }
    });
    const watchGroups = [
      wlDone.length ? `<div class="live-watch-group"><div class="live-watch-title t-pos">✅ ได้แต้มโบนัส/DefCon แล้ว (${wlDone.length})</div><div class="live-watch-pills">${wlDone.join("")}</div></div>` : "",
      wlNear.length ? `<div class="live-watch-group"><div class="live-watch-title live-watch-warn">⏳ ใกล้ถึงเกณฑ์ (${wlNear.length})</div><div class="live-watch-pills">${wlNear.join("")}</div></div>` : "",
      wlWait.length ? `<div class="live-watch-group"><div class="live-watch-title muted">🕒 รอลงแข่ง (${wlWait.length})</div><div class="live-watch-pills">${wlWait.join("")}</div></div>` : "",
    ].filter(Boolean).join("");
    const watchHtml = watchGroups ? `<div class="live-watch-grid">${watchGroups}</div>` : "";

    // Live Auto-Sub & Captain Armband Simulator Strip
    const simItems = [];
    const arm = res.armband_status;
    if (arm && arm.captain_name) {
      const mult = Number(arm.multiplier || 2);
      if (arm.switched_to_vice && arm.vice_name) {
        const vcRow = (res.players || []).find((p) => Number(p.id) === Number(arm.vice_id));
        const vcGain = vcRow ? Number(vcRow.pts || 0) * (mult - 1) : null;
        simItems.push(`<div class="live-sim-item is-warn"><span>©️ ปลอกแขนสลับอัตโนมัติ: <strong>${escHtml(arm.captain_name)}</strong> (0') ➔ VC <strong>${escHtml(arm.vice_name)}</strong> (×${mult})</span>${vcGain !== null ? `<span class="ui-badge ui-badge--warning">+${vcGain} แต้ม</span>` : ""}</div>`);
      } else if (arm.captain_finished && !arm.captain_played) {
        simItems.push(`<div class="live-sim-item is-warn"><span>©️ กัปตัน <strong>${escHtml(arm.captain_name)}</strong> ไม่ได้ลงสนาม (0')</span><span class="ui-badge ui-badge--negative">0 แต้ม</span></div>`);
      } else if (!arm.captain_played) {
        simItems.push(`<div class="live-sim-item"><span>©️ กัปตัน <strong>${escHtml(arm.captain_name)}</strong> รอลงเตะ${arm.vice_name ? ` • VC ${escHtml(arm.vice_name)}` : ""}</span><span class="ui-badge ui-badge--neutral">×${mult}</span></div>`);
      } else {
        simItems.push(`<div class="live-sim-item"><span>©️ กัปตัน <strong>${escHtml(arm.captain_name)}</strong> ลงเล่น ${Number(arm.captain_minutes || 0)}'</span><span class="ui-badge ui-badge--info">×${mult}</span></div>`);
      }
    }
    const subDetails = res.auto_sub_details || [];
    if (subDetails.length) {
      subDetails.forEach((s) => {
        simItems.push(`<div class="live-sim-item is-sub"><span>🔄 Auto-Sub: ${escHtml(s.out_name)} ➔ <strong>${escHtml(s.in_name)}</strong></span><span class="ui-badge ui-badge--positive">+${Number(s.pts || 0)} แต้ม</span></div>`);
      });
    } else if ((res.auto_subs || []).length) {
      simItems.push(`<div class="live-sim-item is-sub"><span>🔄 Auto-Sub: ${escHtml(res.auto_subs.join(" • "))}</span></div>`);
    }
    const simHtml = simItems.length ? `<div class="live-sim-strip">${simItems.join("")}</div>` : "";

    strip.innerHTML = `
      <div class="live-kpis">
        ${refXpts > 0 ? kpi("เทียบที่คาด (xPts)", `${diffVs >= 0 ? "+" : ""}${diffVs.toFixed(1)}`, `คาด ${refXpts.toFixed(1)}`, diffVs >= 0 ? "t-pos" : "t-neg") : ""}
        ${gwAvg ? kpi("เทียบค่าเฉลี่ย GW", `${diffAvg >= 0 ? "+" : ""}${diffAvg}`, `เฉลี่ย ${gwAvg}`, diffAvg >= 0 ? "t-pos" : "t-neg") : ""}
        ${cap ? kpi("กัปตัน", shownPts(cap), cap.web_name + (cap.mult >= 3 ? " (TC)" : " (×2)")) : ""}
        ${kpi("ลงสนามแล้ว", `${played}/${starters.length || 11}`, toPlay ? `รออีก ${toPlay} คน` : "ครบแล้ว")}
        ${kpi("ตัวสำรอง", benchPts, (res.auto_subs || []).length ? `Auto-Sub ${res.auto_subs.length}` : "ไม่ได้นับ")}
        ${currOr ? kpi("อันดับโลก (OR)", `#${currOr.toLocaleString("th-TH")}`, orSub, orDelta > 0 ? "t-pos" : orDelta < 0 ? "t-neg" : "") : ""}
      </div>
      ${simHtml}
      ${watchHtml}`;
    const sum1 = [
      `${liveNum} แต้ม`,
      diffVs !== null ? (diffVs >= 0 ? `ดีกว่าที่คาด +${diffVs.toFixed(1)}` : `ต่ำกว่าที่คาด ${diffVs.toFixed(1)}`) : "",
      toPlay ? `ยังเหลือ ${toPlay} คนรอลงเตะ` : "ลงครบทุกคนแล้ว",
    ].filter(Boolean).join(" • ");
    window.setStorySub?.($("#livePointsCard"), sum1);

    // Chapter 2: helpers vs drags.
    // Helper gain = points relative to the field: pts × (multiplier − ownership).
    // Drag = points short of the model's expectation (needs this GW's xPts), else blanks among starters.
    const helpers = starters
      .map((p) => ({ p, v: Number(p.pts || 0) * (Math.max(1, p.mult) - eoPct(p) / 100) }))
      .filter((x) => x.v > 0.5)
      .sort((a, b) => b.v - a.v);
    const drags = starters
      .filter((p) => Number(p.minutes || 0) > 0)
      .map((p) => {
        const xp = xptsById[p.id];
        const m = Math.max(1, p.mult);
        return { p, v: xp ? (Number(p.pts || 0) - xp) * m : Number(p.pts || 0) <= 2 ? -(3 - Number(p.pts || 0)) * m : 0, hasXp: !!xp };
      })
      .filter((x) => x.v <= -1)
      .sort((a, b) => a.v - b.v);
    const row = (x, pos) => `
      <div class="why-row">
        <span class="why-name">${escHtml(x.p.web_name)}${x.p.mult >= 2 ? ' <span class="cap-mini">C</span>' : ""}<small class="muted"> ${x.p.team_short || ""} • ถือ ${eoPct(x.p).toFixed(0)}%</small></span>
        <span class="num why-pts">${shownPts(x.p)}</span>
        <span class="num why-v ${pos ? "t-pos" : "t-neg"}">${pos ? "+" : ""}${x.v.toFixed(1)}</span>
      </div>`;
    const whyCard = $("#liveWhyCard");
    if (whyCard) {
      whyCard.classList.remove("hidden");
      const top = helpers[0], worst = drags[0];
      window.setStorySub?.(
        whyCard,
        top || worst
          ? [top ? `${top.p.web_name} ช่วยมากสุด` : "", worst ? `${worst.p.web_name} ฉุดมากสุด` : ""].filter(Boolean).join(" • ")
          : "ยังไม่มีใครสร้างความต่างชัดเจน"
      );
      const ex = helpers.find((x) => eoPct(x.p) > 0) || top;
      const how = ex
        ? window.howToRead(
            `<b>${escHtml(ex.p.web_name)}</b> ทำ ${ex.p.pts} แต้ม${ex.p.mult >= 2 ? ` (เป็นกัปตัน ×${ex.p.mult})` : ""} คนทั้งเกมถือ ${eoPct(ex.p).toFixed(0)}% ` +
              `แปลว่าคุณได้แต้มนำคนอื่นราว <b>${ex.p.pts} × (${Math.max(1, ex.p.mult)} − ${(eoPct(ex.p) / 100).toFixed(2)}) = +${ex.v.toFixed(1)}</b><br>` +
              `ฝั่งแดงคือคนที่ทำได้ต่ำกว่าที่โมเดลคาด (${sameGw ? "เทียบ xPts สัปดาห์นี้" : "ยังไม่มี xPts สัปดาห์นี้ จึงนับเฉพาะคนที่ได้ ≤ 2 แต้ม"})`
          )
        : "";
      whyCard.querySelector(".why-body").innerHTML = `
        <div class="split why-split">
          <div class="why-col why-good"><div class="why-h t-pos">▲ ตัวช่วย</div>
            <div data-more="3">${helpers.map((x) => row(x, true)).join("") || '<div class="muted why-empty">ยังไม่มี</div>'}</div></div>
          <div class="why-col why-bad"><div class="why-h t-neg">▼ ตัวฉุด</div>
            <div data-more="3">${drags.map((x) => row(x, false)).join("") || '<div class="muted why-empty">ยังไม่มี 🎉</div>'}</div></div>
        </div>${how}`;
    }

    // Chapter 3: squad pitch + star / flop / to-play
    const sq = $("#liveSquadCard");
    if (sq) {
      sq.classList.remove("hidden");
      const playedXi = starters.filter((p) => Number(p.minutes || 0) > 0);
      const star = [...playedXi].sort((a, b) => shownPts(b) - shownPts(a))[0];
      const flop = [...playedXi].sort((a, b) => shownPts(a) - shownPts(b) || eoPct(b) - eoPct(a))[0];
      window.setStorySub?.(sq, star ? `${star.web_name} แบกทีม ${shownPts(star)} แต้ม${flop && flop !== star ? ` • ${flop.web_name} เงียบ` : ""}` : "ยังไม่มีใครลงสนาม");
      const mini = (icon, label, p, extra) =>
        p ? `<div class="sq-mini"><span class="sq-mini-l">${icon} ${label}</span><strong>${escHtml(p.web_name)}</strong><span class="num">${extra}</span></div>` : "";
      sq.querySelector(".sq-body").innerHTML = `
        <div class="ms-legend"><span><i class="ms-dot ms-live"></i>ลงสนามแล้ว</span><span><i class="ms-dot ms-todo"></i>ยังไม่ได้ลง</span>
          <span>⚽ ประตู</span><span>🅰️ แอสซิสต์</span><span>🧤 คลีนชีต</span><span>🛡️ DefCon</span><span>+B โบนัส</span></div>
        <div class="football-pitch live-pitch">
          <div class="pitch-row">${rows[1].map(liveCard).join("")}</div>
          <div class="pitch-row">${rows[2].map(liveCard).join("")}</div>
          <div class="pitch-row">${rows[3].map(liveCard).join("")}</div>
          <div class="pitch-row">${rows[4].map(liveCard).join("")}</div>
        </div>
        <div class="bench-dock">
          <div class="bench-label">ตัวสำรอง • รวม ${benchPts} แต้ม</div>
          <div class="bench-row">${bench.map(liveCard).join("")}</div>
        </div>
        <div class="sq-minis">
          ${mini("⭐", "ตัวแบก", star, star ? `${shownPts(star)} แต้ม` : "")}
          ${flop && flop !== star ? mini("👎", "ตัวเงียบ", flop, `${shownPts(flop)} แต้ม`) : ""}
          ${toPlay ? `<div class="sq-mini"><span class="sq-mini-l">⏳ รอลงเตะ</span><strong>${toPlay} คน</strong><span class="muted">อัปเดตทุกครั้งที่กดรีเฟรช</span></div>` : ""}
        </div>`;
    }
    await renderLiveXptsVsActual(res);
  } catch (err) {
    if (!current()) return;
    state.lastLiveData = null;
    const hero = $("#liveHero");
    if (hero) hero.textContent = "";
    $("#liveFixturesCard")?.classList.add("hidden");
    scheduleLivePoll(tid, { matches_live: 1 });
    $("#liveXptsActualCard")?.classList.add("hidden");
    $("#liveWhyCard")?.classList.add("hidden");
    $("#liveSquadCard")?.classList.add("hidden");
    strip.textContent = `โหลดคะแนนสดไม่ได้ · ${err.message} กดรีเฟรชเพื่อลองอีกครั้ง`;
  } finally {
    if (current() && refreshBtn) {
      refreshBtn.disabled = false;
      refreshBtn.textContent = "รีเฟรช";
    }
  }
}


  window.FPLTabs = window.FPLTabs || {};
  window.FPLTabs.live = { resetLive, liveStamp, loadLivePoints, loadGwReview, loadPostGwReview, scheduleLivePoll };
})();
