/* Lazy tab module: Price Change Predictor — LiveFPL-style UI (static/tabs/price.js) */
(function () {
  /* ==================== PRICE CHANGE PREDICTOR (Scout tab) ==================== */

  let priceWatchCache = [];
  let priceWatchLoadedAt = 0;
  let priceWatchInFlight = false;
  const PRICE_WATCH_TTL_MS = 10 * 60 * 1000;

  let priceSquadOnly = false;
  let priceWatchActionsBound = false;
  let priceMode = "pred";       // "pred" | "gw" | "actual"
  let priceScope = "all";       // "all" | "watch" | "mine"
  let priceView = "summary";    // "summary" | "list"
  let priceMobileSide = "up";   // "up" | "down" (used in List view on narrow screens)
  let priceQuery = "";
  let pricePos = "";
  let priceClub = "";
  const lowExpanded = { riseMain: false, fallMain: false, riseMaybe: false, fallMaybe: false };
  let countdownTimer = null;

  const esc = (s) =>
    String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  // Estimated progress % toward tonight's FPL price change threshold.
  // Scales heuristically with ownership (EO%) so high-EO stars need larger net transfers.
  function estimateProgressPct(net, eoPct) {
    const abs = Math.abs(net);
    const eo = Math.max(0.5, Number(eoPct) || 0.5);
    const threshold = Math.max(25000, Math.min(180000, 18000 + eo * 4200));
    return (abs / threshold) * 100;
  }

  function startCountdown() {
    if (countdownTimer) return;
    const tick = () => {
      const el = document.getElementById("priceCountdownClock");
      if (!el) return;
      const now = new Date();
      // Next 01:30 UTC (08:30 Thai time)
      const target = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 1, 30, 0));
      if (target <= now) target.setUTCDate(target.getUTCDate() + 1);
      const sec = Math.max(0, Math.floor((target - now) / 1000));
      const h = String(Math.floor(sec / 3600)).padStart(2, "0");
      const m = String(Math.floor((sec % 3600) / 60)).padStart(2, "0");
      const s = String(sec % 60).padStart(2, "0");
      el.textContent = `${h}:${m}:${s}`;
    };
    tick();
    countdownTimer = setInterval(tick, 1000);
  }

  async function loadPriceWatch(force = false) {
    startCountdown();
    const body = $("#priceWatchBody");
    if (!body || priceWatchInFlight) return;
    if (!force && priceWatchCache.length && Date.now() - priceWatchLoadedAt < PRICE_WATCH_TTL_MS) {
      populateClubOptions();
      renderPriceWatch();
      return;
    }
    priceWatchInFlight = true;
    body.innerHTML = `<span class="muted">⏳ กำลังดึงยอดย้ายเข้า-ออกของนักเตะทั้งหมด...</span>`;
    try {
      const map = await ensurePlayerListCache(force);
      priceWatchCache = Array.from(map.values());
      priceWatchLoadedAt = Date.now();
      populateClubOptions();
      renderPriceWatch();
    } catch (err) {
      body.innerHTML = `<span class="muted">❌ โหลดไม่สำเร็จ: ${esc(err.message)}</span>`;
    } finally {
      priceWatchInFlight = false;
    }
  }

  function populateClubOptions() {
    const sel = $("#priceClubSelect");
    if (!sel) return;
    const teams = Array.from(new Set(priceWatchCache.map((p) => p.team_short).filter(Boolean))).sort();
    const prev = priceClub;
    sel.innerHTML =
      `<option value="">ทุกทีม</option>` +
      teams.map((t) => `<option value="${esc(t)}"${t === prev ? " selected" : ""}>${esc(t)}</option>`).join("");
  }

  function mySquadIdSet() {
    const lu = state.teamData?.lineup;
    const ids = [...(lu?.starters || []), ...(lu?.bench || [])].map((p) => Number(p.id));
    (state.transferData?.squad_table || []).forEach((p) => ids.push(Number(p.id)));
    return new Set(ids);
  }

  function syncPriceControls(hasSquad, mineCount) {
    // Sync legacy #priceSquadOnlyBtn with scope
    const btn = $("#priceSquadOnlyBtn");
    if (btn) {
      const on = priceScope === "mine";
      btn.classList.toggle("is-on", on);
      btn.setAttribute("aria-pressed", String(on));
      const n = $("#priceSquadCount");
      if (n) n.textContent = hasSquad && mineCount != null ? `(${mineCount})` : "";
    }
    document.querySelectorAll("[data-pw-mode]").forEach((b) => {
      const on = b.dataset.pwMode === priceMode;
      b.classList.toggle("is-on", on);
      b.setAttribute("aria-selected", String(on));
    });
    document.querySelectorAll("[data-pw-scope]").forEach((b) => {
      const on = b.dataset.pwScope === priceScope;
      b.classList.toggle("is-on", on);
      b.setAttribute("aria-selected", String(on));
    });
    document.querySelectorAll("[data-pw-view]").forEach((b) => {
      b.classList.toggle("is-on", b.dataset.pwView === priceView);
    });
  }

  function renderPriceSeasonSummary(list) {
    const el = $("#priceSeasonSummary");
    if (!el) return;
    const withData = list.filter((p) => p.cost_change_start != null && Number.isFinite(Number(p.cost_change_start)));
    if (!withData.length) {
      el.innerHTML = "";
      return;
    }
    const changed = withData.filter((p) => Number(p.cost_change_start) !== 0);
    const up = changed.filter((p) => Number(p.cost_change_start) > 0).length;
    const down = changed.length - up;
    const netTenths = changed.reduce((s, p) => s + Number(p.cost_change_start), 0);
    const gwUp = list.filter((p) => Number(p.cost_change_event || 0) > 0).length;
    const gwDown = list.filter((p) => Number(p.cost_change_event || 0) < 0).length;
    el.innerHTML = `<span>Official รอบนี้: <span class="pw-up-txt">↑${gwUp}</span> / <span class="pw-down-txt">↓${gwDown}</span> • ทั้งฤดูกาล <strong>${changed.length}</strong> คน (<span class="pw-up-txt">↑${up}</span> / <span class="pw-down-txt">↓${down}</span>, สุทธิ <strong class="${netTenths >= 0 ? "pw-up-txt" : "pw-down-txt"}">${netTenths > 0 ? "+" : ""}${(netTenths / 10).toFixed(1)}m</strong>)</span>`;
  }

  function bindPriceWatchActions() {
    if (priceWatchActionsBound) return;
    const card = $("#priceWatchCard");
    if (!card) return;
    priceWatchActionsBound = true;

    card.addEventListener("click", (e) => {
      const modeBtn = e.target.closest("[data-pw-mode]");
      if (modeBtn) {
        priceMode = modeBtn.dataset.pwMode;
        renderPriceWatch();
        return;
      }
      const scopeBtn = e.target.closest("[data-pw-scope]");
      if (scopeBtn) {
        priceScope = scopeBtn.dataset.pwScope;
        priceSquadOnly = priceScope === "mine";
        renderPriceWatch();
        return;
      }
      const viewBtn = e.target.closest("[data-pw-view]");
      if (viewBtn) {
        priceView = viewBtn.dataset.pwView;
        renderPriceWatch();
        return;
      }
      const lowBtn = e.target.closest("[data-pw-low]");
      if (lowBtn) {
        const k = lowBtn.dataset.pwLow;
        lowExpanded[k] = !lowExpanded[k];
        renderPriceWatch();
        return;
      }
      const actBtn = e.target.closest("[data-act]");
      if (actBtn) {
        const id = Number(actBtn.dataset.id);
        if (actBtn.dataset.act === "watch") toggleWatchlist(id);
        else if (actBtn.dataset.act === "cmp") quickComparePick(id);
        else if (actBtn.dataset.act === "detail" && typeof openPlayerDetail === "function") openPlayerDetail(id);
        return;
      }
      const sumRow = e.target.closest(".pw-sum-row[data-id]");
      if (sumRow && typeof openPlayerDetail === "function") {
        openPlayerDetail(Number(sumRow.dataset.id));
      }
    });

    $("#priceTeamAlert")?.addEventListener("click", () => {
      if (!mySquadIdSet().size) return;
      priceScope = priceScope === "mine" ? "all" : "mine";
      priceSquadOnly = priceScope === "mine";
      renderPriceWatch();
    });

    document.querySelectorAll("[data-pw-side]").forEach((t) =>
      t.addEventListener("click", () => {
        priceMobileSide = t.dataset.pwSide;
        renderPriceWatch();
      })
    );

    $("#priceSearchInput")?.addEventListener("input", (e) => {
      priceQuery = e.target.value.trim().toLowerCase();
      renderPriceWatch();
    });
    $("#pricePosSelect")?.addEventListener("change", (e) => {
      pricePos = e.target.value;
      renderPriceWatch();
    });
    $("#priceClubSelect")?.addEventListener("change", (e) => {
      priceClub = e.target.value;
      renderPriceWatch();
    });
  }

  function toRow(p) {
    const net = Number(p.net_transfers ?? 0);
    const eo = Number(p.selected_by_percent || 0);
    const chg = Number(p.cost_change_start || 0);
    const chgEvent = Number(p.cost_change_event || 0);
    return {
      id: Number(p.id),
      web_name: p.web_name,
      team_short: p.team_short,
      pos: Number(p.pos),
      pos_name: p.pos_name,
      now_cost: Number(p.now_cost || 0),
      eo,
      net,
      chg,
      chgEvent,
      status: String(p.status || "a"),
      pct: estimateProgressPct(net, eo),
    };
  }

  function renderPriceWatch() {
    const body = $("#priceWatchBody");
    if (!body) return;
    startCountdown();
    bindPriceWatchActions();

    // Keep global priceSquadOnly toggle in sync when clicked from app.js
    if (priceSquadOnly && priceScope !== "mine") priceScope = "mine";

    const squadIds = mySquadIdSet();
    const watchSet = getWatchlistSet();
    const hasSquad = squadIds.size > 0;
    const allRows = priceWatchCache.map(toRow);

    const minePred = allRows.filter((r) => squadIds.has(r.id) && r.pct >= 80);
    const mineUp = minePred.filter((r) => r.net > 0).length;
    const mineDown = minePred.filter((r) => r.net < 0).length;
    syncPriceControls(hasSquad, minePred.length);

    const alertEl = $("#priceTeamAlert");
    if (alertEl) {
      alertEl.classList.toggle("is-on", priceScope === "mine");
      alertEl.disabled = !hasSquad;
      alertEl.innerHTML = hasSquad
        ? `🔔 ทีมคุณ: <span class="pw-up-txt">🟢 จ่อขึ้น ${mineUp} คน</span> • <span class="pw-down-txt">🔴 จ่อลง ${mineDown} คน</span>`
        : `<span class="muted">🔔 โหลดทีมเพื่อกรองนักเตะในทีมคุณ</span>`;
    }

    if (!priceWatchCache.length) return;

    if (priceScope === "mine" && !hasSquad) {
      renderPriceSeasonSummary([]);
      body.innerHTML = `<div class="pw-empty-box muted">โหลดทีมของคุณก่อน (กรอก Team ID ในแท็บทีมของฉัน) เพื่อดูเฉพาะนักเตะในทีม</div>`;
      return;
    }

    // Apply scope + search/pos/club filters
    const filtered = allRows.filter((r) => {
      if (priceScope === "mine" && !squadIds.has(r.id)) return false;
      if (priceScope === "watch" && !watchSet.has(r.id)) return false;
      if (pricePos && String(r.pos) !== pricePos) return false;
      if (priceClub && r.team_short !== priceClub) return false;
      if (priceQuery && !`${r.web_name} ${r.team_short}`.toLowerCase().includes(priceQuery)) return false;
      return true;
    });

    renderPriceSeasonSummary(priceWatchCache.filter((p) => (priceScope !== "mine" || squadIds.has(Number(p.id)))));

    // Hide mobile single-side tabs when using side-by-side Summary view
    const tabsEl = document.querySelector("#priceWatchCard .pw-tabs");
    if (tabsEl) tabsEl.style.display = priceView === "list" ? "" : "none";

    const HIGH_EO = 2.0; // players with EO >= 2% are shown by default (just like LiveFPL)

    const splitByEo = (arr) => ({
      high: arr.filter((r) => r.eo >= HIGH_EO),
      low: arr.filter((r) => r.eo < HIGH_EO),
    });

    const summaryRowHtml = (r, dir) => {
      const own = squadIds.has(r.id);
      const flag = r.status !== "a" ? `<span class="pw-flag" title="มีสถานะเจ็บ/สงสัย">!</span>` : "";
      const rightVal =
        priceMode === "gw"
          ? `${r.chgEvent > 0 ? "+" : ""}${(r.chgEvent / 10).toFixed(1)}m`
          : priceMode === "actual"
          ? `${r.chg > 0 ? "+" : ""}${(r.chg / 10).toFixed(1)}m`
          : `${fmtCost(r.now_cost)}`;
      const dotCls = dir === "up" ? "pw-dot-up" : "pw-dot-down";
      return `
        <div class="pw-sum-row${own ? " is-mine" : ""}" data-id="${r.id}" role="button" tabindex="0">
          <div class="pw-sum-left">
            ${
              typeof SHIRT_IMG_TEAMS !== "undefined" && SHIRT_IMG_TEAMS.has(r.team_short)
                ? `<img class="pw-shirt" src="/shirts/${esc(r.team_short)}.png?v=2" alt="" width="20" height="24" loading="lazy" decoding="async" />`
                : `<span class="pw-shirt-svg">${renderKitSvg(r.team_short, r.pos)}</span>`
            }
            <span class="pw-sum-name">${esc(r.web_name)}${own ? ` <span class="pw-own-dot" title="อยู่ในทีมคุณ">●</span>` : ""}</span>
          </div>
          <div class="pw-sum-right">
            ${flag}<span class="pw-sum-price">${rightVal}</span><span class="pw-dot ${dotCls}" aria-hidden="true"></span>
          </div>
        </div>`;
    };

    const renderSummaryBucket = (items, dir, lowKey, emptyText) => {
      const { high, low } = splitByEo(items);
      const expanded = !!lowExpanded[lowKey];
      const shown = expanded ? [...high, ...low] : high;
      const bodyHtml = shown.length
        ? shown.map((r) => summaryRowHtml(r, dir)).join("")
        : `<div class="pw-sum-empty muted">${emptyText}</div>`;
      const toggleHtml = low.length
        ? `<button type="button" class="pw-low-btn" data-pw-low="${lowKey}">${expanded ? `ซ่อนตัวถือครองน้อย (${low.length})` : `แสดงตัวถือครองน้อย (${low.length})`}</button>`
        : "";
      return bodyHtml + toggleHtml;
    };

    const listRowHtml = (r, dir) => {
      const starred = watchSet.has(r.id);
      const own = squadIds.has(r.id);
      const deltaVal = priceMode === "gw" ? r.chgEvent : r.chg;
      const isOfficial = priceMode === "gw" || priceMode === "actual";
      const meterW = Math.min(100, Math.round(isOfficial ? Math.min(100, Math.abs(deltaVal) * (priceMode === "gw" ? 50 : 20)) : r.pct));
      const rightTxt = isOfficial
        ? `${deltaVal > 0 ? "+" : ""}${(deltaVal / 10).toFixed(1)}m`
        : `${r.net > 0 ? "+" : ""}${(r.net / 1000).toFixed(1)}k`;
      const subRight = isOfficial ? fmtCost(r.now_cost) : `${Math.min(199, Math.round(r.pct))}%`;
      return `
        <li class="pw-row${own ? " is-mine" : ""}">
          <div class="pw-main">
            <div class="pw-name">
              <button class="pw-star" data-act="watch" data-id="${r.id}" type="button" title="เก็บเข้า Watchlist">${starred ? "⭐" : "☆"}</button>
              <span class="pos-pill pos-${r.pos}">${r.pos_name}</span>
              <strong data-act="detail" data-id="${r.id}" style="cursor:pointer;">${esc(r.web_name)}</strong>
              ${own ? `<span class="pw-mine-pill">ในทีม</span>` : ""}
              ${availabilityBadgeHtml(availabilityIndex?.get(r.id))}
            </div>
            <div class="pw-meta muted">${esc(r.team_short)} • ${fmtCost(r.now_cost)} • EO ${r.eo.toFixed(1)}% • ${subRight}</div>
            <div class="pw-bar ${dir}"><span style="width:${meterW}%"></span></div>
          </div>
          <div class="pw-side">
            <strong class="pw-${dir}-txt">${rightTxt}</strong>
            <button class="pw-cmp" data-act="cmp" data-id="${r.id}" type="button" title="เทียบ 1v1" aria-label="เทียบ 1v1">⚔️</button>
          </div>
        </li>`;
    };

    if (priceMode === "gw" || priceMode === "actual") {
      const key = priceMode === "gw" ? "chgEvent" : "chg";
      const rises = filtered.filter((r) => r[key] > 0).sort((a, b) => b[key] - a[key] || b.eo - a.eo);
      const falls = filtered.filter((r) => r[key] < 0).sort((a, b) => a[key] - b[key] || b.eo - a.eo);
      const upTitle = priceMode === "gw" ? "ขึ้นแล้วรอบนี้ (Official)" : "ขึ้นราคาแล้วทั้งฤดูกาล";
      const downTitle = priceMode === "gw" ? "ลงแล้วรอบนี้ (Official)" : "ลงราคาแล้วทั้งฤดูกาล";
      const emptyUp = priceMode === "gw" ? "ยังไม่มีนักเตะขึ้นราคารอบนี้" : "ไม่มีนักเตะขึ้นราคา";
      const emptyDown = priceMode === "gw" ? "ยังไม่มีนักเตะลงราคารอบนี้" : "ไม่มีนักเตะลงราคา";
      document.querySelectorAll("[data-pw-n]").forEach((n) => (n.textContent = `(${n.dataset.pwN === "up" ? rises.length : falls.length})`));

      if (priceView === "summary") {
        body.className = "pw-body pw-summary-grid";
        body.innerHTML = `
          <section class="pw-sum-col up">
            <div class="pw-sum-head">${upTitle} (${rises.length})</div>
            ${renderSummaryBucket(rises.slice(0, 40), "up", "riseMain", emptyUp)}
          </section>
          <section class="pw-sum-col down">
            <div class="pw-sum-head">${downTitle} (${falls.length})</div>
            ${renderSummaryBucket(falls.slice(0, 40), "down", "fallMain", emptyDown)}
          </section>`;
      } else {
        body.className = `pw-body pw-grid ${priceMobileSide === "up" ? "pw-show-up" : "pw-show-down"}`;
        body.innerHTML = `
          <section class="pw-col up">
            <div class="pw-col-head">📈 ${upTitle} (${rises.length})</div>
            <ul class="pw-list">${rises.slice(0, 30).map((r) => listRowHtml(r, "up")).join("") || `<li class="pw-empty muted">${emptyUp}</li>`}</ul>
          </section>
          <section class="pw-col down">
            <div class="pw-col-head">📉 ${downTitle} (${falls.length})</div>
            <ul class="pw-list">${falls.slice(0, 30).map((r) => listRowHtml(r, "down")).join("") || `<li class="pw-empty muted">${emptyDown}</li>`}</ul>
          </section>`;
      }
      return;
    }

    // Prediction mode (tonight's window)
    const riseMain = filtered.filter((r) => r.net > 0 && r.pct >= 100).sort((a, b) => b.pct - a.pct);
    const riseMaybe = filtered.filter((r) => r.net > 0 && r.pct >= 70 && r.pct < 100).sort((a, b) => b.pct - a.pct);
    const fallMain = filtered.filter((r) => r.net < 0 && r.pct >= 100).sort((a, b) => b.pct - a.pct);
    const fallMaybe = filtered.filter((r) => r.net < 0 && r.pct >= 70 && r.pct < 100).sort((a, b) => b.pct - a.pct);
    const totalUp = riseMain.length + riseMaybe.length;
    const totalDown = fallMain.length + fallMaybe.length;
    document.querySelectorAll("[data-pw-n]").forEach((n) => (n.textContent = `(${n.dataset.pwN === "up" ? totalUp : totalDown})`));

    if (priceView === "summary") {
      body.className = "pw-body pw-summary-grid";
      body.innerHTML = `
        <section class="pw-sum-col up">
          <div class="pw-sum-head">จ่อขึ้นคืนนี้ (${riseMain.length})</div>
          ${renderSummaryBucket(riseMain, "up", "riseMain", "ยังไม่มีตัวถือครองสูง")}
          <div class="pw-sum-subhead">ลุ้นขึ้น / Maybe (${riseMaybe.length})</div>
          ${renderSummaryBucket(riseMaybe, "up", "riseMaybe", "ยังไม่มีตัวถือครองสูง")}
        </section>
        <section class="pw-sum-col down">
          <div class="pw-sum-head">จ่อลงคืนนี้ (${fallMain.length})</div>
          ${renderSummaryBucket(fallMain, "down", "fallMain", "ยังไม่มีตัวถือครองสูง")}
          <div class="pw-sum-subhead">ลุ้นลง / Maybe (${fallMaybe.length})</div>
          ${renderSummaryBucket(fallMaybe, "down", "fallMaybe", "ยังไม่มีตัวถือครองสูง")}
        </section>`;
    } else {
      const upList = [...riseMain, ...riseMaybe].slice(0, 20);
      const downList = [...fallMain, ...fallMaybe].slice(0, 20);
      body.className = `pw-body pw-grid ${priceMobileSide === "up" ? "pw-show-up" : "pw-show-down"}`;
      body.innerHTML = `
        <section class="pw-col up">
          <div class="pw-col-head">📈 ใกล้ขึ้นราคา (${upList.length})</div>
          <ul class="pw-list">${upList.map((r) => listRowHtml(r, "up")).join("") || `<li class="pw-empty muted">ไม่มียอดย้ายเข้าที่สูงพอ</li>`}</ul>
        </section>
        <section class="pw-col down">
          <div class="pw-col-head">📉 ใกล้ลงราคา (${downList.length})</div>
          <ul class="pw-list">${downList.map((r) => listRowHtml(r, "down")).join("") || `<li class="pw-empty muted">ไม่มียอดย้ายออกที่สูงพอ</li>`}</ul>
        </section>`;
    }
  }

  function toggleSquadOnly() {
    priceScope = priceScope === "mine" ? "all" : "mine";
    priceSquadOnly = priceScope === "mine";
    renderPriceWatch();
  }

  function resetFilters() {
    priceScope = "all";
    priceSquadOnly = false;
    priceQuery = "";
    pricePos = "";
    priceClub = "";
    const search = $("#priceSearchInput");
    if (search) search.value = "";
    const pos = $("#pricePosSelect");
    if (pos) pos.value = "";
    const club = $("#priceClubSelect");
    if (club) club.value = "";
    renderPriceWatch();
  }

  window.FPLTabs = window.FPLTabs || {};
  window.FPLTabs.price = {
    load: loadPriceWatch,
    render: renderPriceWatch,
    hasCache: () => priceWatchCache.length > 0,
    getCache: () => priceWatchCache,
    riskLevel: priceRiskLevel,
    toggleSquadOnly,
    resetFilters,
  };
})();
