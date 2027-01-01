/* FPL ไร้อคติ — Tab 5: Injuries (lazy-loaded by app.js via loadTabModule("injuries")).
 * Shares app.js globals ($, apiGet, state, showError, injuriesCache, injuriesLoadedOnce, ...).
 * Exposes window.FPLTabs.injuries = { load, renderRows }.
 */
(function () {
  "use strict";
const _escHtml = (s) =>
  String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

const _LIVE_NEWS_SOURCE_LABEL = {
  bbc_sport: "BBC Sport",
  ffs: "FFS",
  reddit: "r/FantasyPL",
  premier_injuries: "Premier Injuries",
  guardian: "The Guardian",
  sky_sports: "Sky Sports",
};

const _LIVE_NEWS_SIGNAL_STYLE = {
  RULED_OUT: { label: "🚫 หมดสิทธิ์ลง", cls: "cp-pill cp-pill-warn" },
  MAJOR_DOUBT: { label: "🟠 เสี่ยงสูง", cls: "cp-pill cp-pill-warn" },
  LATE_FITNESS_TEST: { label: "🟡 เช็กฟิต", cls: "cp-pill" },
  INDIVIDUAL_TRAINING: { label: "🔵 ซ้อมแยก", cls: "cp-pill" },
  FULL_TRAINING: { label: "🟢 ซ้อมเต็ม", cls: "cp-pill" },
  CONFIRMED_FIT: { label: "✅ ฟิตพร้อมลง", cls: "cp-pill" },
  INFO: { label: "📰 อัปเดต", cls: "cp-pill" },
};

// Shared normSearch from ui-helpers (normalizes Ø/ø->o, ß->ss, etc. for accent-insensitive search)
  // Defined early by static/core/ui-helpers.js on startup; also kept as _normSearch for test compatibility
  const normSearch = window.normSearch;

  const _normSearch = (s) =>
    String(s ?? "")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .trim();

let _liveNewsData = null;

function renderLiveInjuryNews() {
  const sec = $("#liveInjuryNewsSection");
  const list = $("#liveInjuryNewsList");
  const meta = $("#liveInjuryNewsMeta");
  if (!list || !_liveNewsData) return 0;

  const items = Array.isArray(_liveNewsData?.items) ? _liveNewsData.items : [];
  const s = _liveNewsData?.summary || {};
  const q = normSearch($("#injSearchInput")?.value);
  const myOnly = Boolean($("#injMyTeamOnly")?.checked);
  const squad = state.teamData?.squad || [];
  const myIds = new Set(squad.map((p) => Number(p.id)));
  const myNames = new Set(squad.map((p) => normSearch(p.web_name)).filter(Boolean));
  const isFiltering = Boolean(q || myOnly);

  const filtered = isFiltering
    ? items.filter((item) => {
        if (myOnly) {
          const idMatch = item.player_id != null && myIds.has(Number(item.player_id));
          const nameMatch = Boolean(item.web_name) && myNames.has(normSearch(item.web_name));
          if (!idMatch && !nameMatch) return false;
        }
        if (q) {
          const hay = normSearch(
            [item.web_name, item.player_name, item.team_short, item.team, item.title, item.further_detail, item.reason].join(" ")
          );
          if (!hay.includes(q)) return false;
        }
        return true;
      })
    : items;

  if (meta) {
    let timeTxt = "";
    if (_liveNewsData?.generated_at_utc) {
      const dt = new Date(_liveNewsData.generated_at_utc);
      if (!Number.isNaN(dt.getTime())) {
        timeTxt = `• อัปเดต ${dt.toLocaleTimeString("th-TH", { hour: "2-digit", minute: "2-digit", hour12: false })}`;
      }
    }
    const conflictTxt = s.conflicts_count ? ` • ⚠️ ขัดกับธง FPL ${s.conflicts_count}` : "";
    if (!items.length) {
      meta.textContent = "";
    } else if (isFiltering) {
      meta.textContent = `(พบ ${filtered.length} / ${items.length} ข่าว${conflictTxt} ${timeTxt})`;
    } else {
      meta.textContent = `(${items.length} ข่าว${conflictTxt} ${timeTxt})`;
    }
  }

  if (isFiltering && filtered.length === 0) {
    sec?.classList.add("hidden");
    list.innerHTML = "";
    return 0;
  }

  sec?.classList.remove("hidden");
  if (!filtered.length) {
    list.innerHTML = `<div class="muted ui-fs-125">ยังไม่มีข่าวสดในช่วง 72 ชม. ล่าสุด</div>`;
    return 0;
  }

  const ranked = [...filtered].sort((a, b) => {
    const aMine = (a.player_id != null && myIds.has(Number(a.player_id))) || (a.web_name && myNames.has(normSearch(a.web_name)));
    const bMine = (b.player_id != null && myIds.has(Number(b.player_id))) || (b.web_name && myNames.has(normSearch(b.web_name)));
    return Number(bMine) - Number(aMine);
  });
  const top = ranked.slice(0, isFiltering ? 24 : 12);
  list.innerHTML = top
    .map((item) => {
      const sig = _LIVE_NEWS_SIGNAL_STYLE[item.signal] || _LIVE_NEWS_SIGNAL_STYLE.INFO;
      const srcLabel = _LIVE_NEWS_SOURCE_LABEL[item.source] || item.source || "News";
      const tierLabel = item.tier ? `Tier ${item.tier}` : "";
      const conflictBadge = item.conflict_with_fpl_api
        ? `<span class="cp-pill cp-pill-warn">⚠️ ขัดกับธง FPL</span>`
        : "";
      const who = item.web_name
        ? `<strong>${_escHtml(item.web_name)}</strong>${item.team_short ? ` <span class="muted">(${_escHtml(item.team_short)})</span>` : ""}`
        : `<span class="muted">${_escHtml(srcLabel)}</span>`;
      const detail = item.further_detail || item.reason || "";
      const safeUrl = /^https?:\/\//i.test(String(item.url || "")) ? item.url : "";
      const titleHtml = safeUrl
        ? `<a href="${_escHtml(safeUrl)}" target="_blank" rel="noopener noreferrer" style="font-weight:600;color:var(--text);text-decoration:none;font-size:12.5px;line-height:1.4;display:block;margin-top:4px;">${_escHtml(item.title || "")} ↗</a>`
        : `<div style="font-weight:600;font-size:12.5px;line-height:1.4;margin-top:4px;">${_escHtml(item.title || "")}</div>`;
      return `
        <article class="card" style="padding:10px 12px;">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;">
            <span style="font-size:12.5px;">${who}</span>
            <span style="display:flex;gap:4px;flex-wrap:wrap;align-items:center;">
              <span class="${sig.cls}">${sig.label}</span>
              ${conflictBadge}
            </span>
          </div>
          ${titleHtml}
          ${detail ? `<div class="muted" style="font-size:11.5px;line-height:1.4;margin-top:3px;">${_escHtml(detail)}</div>` : ""}
          <div class="muted" style="font-size:11px;margin-top:5px;">${_escHtml(srcLabel)}${tierLabel ? ` • ${tierLabel}` : ""}</div>
        </article>`;
    })
    .join("");
  return top.length;
}

async function loadLiveInjuryNews() {
  const list = $("#liveInjuryNewsList");
  if (!list) return;
  try {
    const res = await apiGet("/api/live-injury-news");
    _liveNewsData = res || { items: [], summary: {} };
    renderLiveInjuryNews();
  } catch {
    if (list) list.innerHTML = `<div class="muted ui-fs-125">โหลดข่าวสดไม่สำเร็จ</div>`;
  }
}

async function loadInjuriesReport() {
  injuriesLoadedOnce = true;
  const injTbody = $("#injuriesTable tbody");
  if (injTbody && !injuriesCache.length && typeof renderSkeletonHtml === "function") {
    injTbody.innerHTML = `<tr><td colspan="6" style="padding:10px;">${renderSkeletonHtml("rows", 5)}</td></tr>`;
  }
  loadLiveInjuryNews();
  try {
    const minEo = $("#injMinEoSelect")?.value ?? "5";
    const status = $("#injStatusSelect")?.value ?? "all";
    const res = await apiGet(`/api/injuries?min_eo=${encodeURIComponent(minEo)}&status=${encodeURIComponent(status)}`);
    injuriesCache = res.players || [];

    const s = res.summary || {};
    const kpi = $("#injKpiGrid");
    if (kpi) {
      kpi.innerHTML = `
        <span>🔥 ตัวหลัก EO>=5%: <strong>${s.high_eo_count ?? 0}</strong></span>
        <span>🔴 เจ็บ/แบน 0%: <strong>${s.out_count ?? 0}</strong></span>
        <span>🟡 เช็กฟิต: <strong>${s.doubt_count ?? 0}</strong></span>
      `;
    }

    const srcBar = $("#injSourcesBar");
    if (srcBar) {
      const links = (res.trusted_sources || [])
        .map((src) => `<a class="source-link" href="${src.url}" target="_blank" rel="noopener noreferrer">${src.name} ↗</a>`)
        .join(" • ");
      srcBar.innerHTML = `<span class="muted">ซิงก์ ${res.fetched_at_thai || "-"} |</span> ${links}`;
    }

    renderInjuriesRows();
    renderBbcInjuryNews(res.bbc_news || [], res.ffs_team_news || {});
  } catch (err) {
    showError(err.message);
  }
}

function renderBbcInjuryNews(bbcNews, ffsTeamNews) {
  const grid = $("#ffsTeamNewsGrid");
  if (!grid) return;
  const bbcList = Array.isArray(bbcNews) ? bbcNews : [];
  if (bbcList.length) {
    grid.innerHTML = bbcList
      .map((n) => {
        const safeLink = /^https?:\/\//i.test(String(n.link || "")) ? n.link : "";
        const titleHtml = safeLink
          ? `<a href="${_escHtml(safeLink)}" target="_blank" rel="noopener noreferrer" style="font-weight:700;color:var(--text);text-decoration:none;display:block;margin-bottom:4px;">${_escHtml(n.title || "")} ↗</a>`
          : `<div style="font-weight:700;color:var(--text);margin-bottom:4px;">${_escHtml(n.title || "")}</div>`;
        return `
      <div class="card" style="padding:12px 14px;">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:4px;">
          <span style="font-size:11px;font-weight:800;color:${n.is_injury ? "#dc2626" : "var(--emerald)"};">${n.is_injury ? "🏥 ข่าวเจ็บ / ทีม" : "⚽ พรีเมียร์ลีก"}</span>
          <span class="muted" style="font-size:10.5px;">${_escHtml((n.pub_date || "").replace("+0000", "GMT"))}</span>
        </div>
        ${titleHtml}
        <div class="muted" style="font-size:12px;line-height:1.45;">${_escHtml(n.summary || "")}</div>
      </div>`;
      })
      .join("");
    return;
  }
  const entries = Object.entries(ffsTeamNews || {}).filter(([, v]) => v && String(v).trim());
  if (!entries.length) {
    grid.innerHTML = `<div class="muted">ยังไม่มีข้อมูลข่าวรายทีมในขณะนี้</div>`;
    return;
  }
  grid.innerHTML = entries
    .map(
      ([team, text]) => `
      <div class="card" style="padding:12px 14px;">
        <div style="font-weight:700;color:var(--emerald);margin-bottom:4px;">${_escHtml(team)}</div>
        <div class="muted" style="font-size:12.5px;line-height:1.5;color:var(--text);">${_escHtml(String(text))}</div>
      </div>`
    )
    .join("");
}

// Server status codes: "s" = suspended, "yc" = yellow-card suspension risk.
const SUSPENSION_STATUS_CODES = new Set(["s", "yc"]);
const isSuspensionInjuryRow = (p) => SUSPENSION_STATUS_CODES.has(p.status);

function renderInjuriesRows() {
  const injTbody = $("#injuriesTable tbody");
  const suspTbody = $("#suspensionsTable tbody");
  if (!injTbody && !suspTbody) return;
  const liveShown = renderLiveInjuryNews();
  const q = normSearch($("#injSearchInput")?.value);
  const myOnly = $("#injMyTeamOnly")?.checked;
  const isFiltering = Boolean(q || myOnly);
  const myIds = new Set((state.teamData?.squad || []).map((p) => Number(p.id)));
  const rows = injuriesCache.filter(
    (p) =>
      (!myOnly || myIds.has(Number(p.id))) &&
      (!q ||
        normSearch(p.web_name).includes(q) ||
        normSearch(p.full_name).includes(q) ||
        normSearch(p.team_short).includes(q) ||
        normSearch(p.news).includes(q))
  );

  const sortBy = $("#injSortSelect")?.value || "latest";
  rows.sort((a, b) => {
    const mine = Number(myIds.has(Number(b.id))) - Number(myIds.has(Number(a.id)));
    if (mine) return mine;
    if (sortBy === "latest") {
      return String(b.news_added || "").localeCompare(String(a.news_added || ""));
    }
    return Number(b.selected_by_percent || 0) - Number(a.selected_by_percent || 0);
  });

  const kpi = $("#injKpiGrid");
  if (kpi) {
    const outCnt = rows.filter((x) => x.chance_of_playing === 0).length;
    const doubtCnt = rows.filter((x) => x.chance_of_playing > 0 && x.chance_of_playing < 100).length;
    const highEoCnt = rows.filter((x) => x.selected_by_percent >= 5.0).length;
    const myHitCnt = myIds.size ? rows.filter((x) => myIds.has(Number(x.id))).length : 0;
    const myAlertHtml = myHitCnt > 0 ? `<span class="cp-pill cp-pill-warn">🚨 ในทีมคุณ: <strong>${myHitCnt}</strong> คน</span>` : "";
    kpi.innerHTML = `
      ${myAlertHtml}
      <span>📋 แสดง: <strong>${rows.length}</strong> คน</span>
      <span>🔥 ตัวหลัก EO≥5%: <strong>${highEoCnt}</strong></span>
      <span>🔴 เจ็บ/แบน 0%: <strong>${outCnt}</strong></span>
      <span>🟡 เช็กฟิต: <strong>${doubtCnt}</strong></span>`;
  }
  const injuryRows = rows.filter((p) => !isSuspensionInjuryRow(p));
  const suspensionRows = rows.filter(isSuspensionInjuryRow);
  const emptyRow = (msg, resetScope = "") =>
    `<tr><td colspan="6" class="muted" style="text-align:center;padding:18px;">${msg}${
      resetScope ? `<div class="mt-sm"><button class="btn btn-secondary btn-sm" type="button" data-reset-filters="${resetScope}">🔄 ล้างตัวกรอง</button></div>` : ""
    }</td></tr>`;
  const watchSet = typeof getWatchlistSet === "function" ? getWatchlistSet() : new Set();

  if (injTbody) {
    injTbody.innerHTML = injuryRows.length
      ? injuryRows.map((p) => renderInjuryRow(p, myIds, watchSet)).join("")
      : emptyRow("ไม่พบนักเตะบาดเจ็บในเงื่อนไขที่เลือก", "injuries");
  }
  if (suspTbody) {
    suspTbody.innerHTML = suspensionRows.length
      ? suspensionRows.map((p) => renderInjuryRow(p, myIds, watchSet)).join("")
      : emptyRow("ไม่พบนักเตะติดโทษแบน / เสี่ยงใบเหลืองในเงื่อนไขที่เลือก");
  }
  const injCountEl = $("#injInjuriesCount");
  if (injCountEl) injCountEl.textContent = `${injuryRows.length} คน`;
  const suspCountEl = $("#injSuspensionsCount");
  if (suspCountEl) suspCountEl.textContent = `${suspensionRows.length} คน`;

  // When searching by text, also show matching FIT players (not injured / not suspended) from playersIndex
  const fitSec = $("#fitPlayersSection");
  const fitTbody = $("#fitPlayersTable tbody");
  const fitCountEl = $("#injFitCount");
  let fitRows = [];
  if (q && Array.isArray(state.playersIndex)) {
    const shownIds = new Set(rows.map((p) => Number(p.id)));
    fitRows = state.playersIndex
      .filter((p) => {
        if (shownIds.has(Number(p.id))) return false;
        if (myOnly && !myIds.has(Number(p.id))) return false;
        return (
          normSearch(p.web_name).includes(q) ||
          normSearch(p.full_name).includes(q) ||
          normSearch(p.team_short).includes(q)
        );
      })
      .sort((a, b) => Number(b.selected_by_percent || 0) - Number(a.selected_by_percent || 0))
      .slice(0, 15);
  }
  if (fitTbody && fitSec) {
    if (fitRows.length > 0) {
      fitSec.classList.remove("hidden");
      if (fitCountEl) fitCountEl.textContent = `${fitRows.length} คน`;
      fitTbody.innerHTML = fitRows
        .map((p) => {
          const isMine = myIds.has(Number(p.id));
          const isWatch = watchSet.has(Number(p.id));
          const yc = Number(p.yellow_cards || 0);
          const ycTxt = yc > 0 ? ` • เหลือง ${yc} ใบ` : " • ไม่มีใบเหลือง";
          const tags = `${isMine ? ' <span class="inj-mine-tag">ในทีม</span>' : ""}${isWatch ? ' <span title="อยู่ใน Watchlist">⭐</span>' : ""}`;
          return `
            <tr class="${isMine ? "inj-my-row" : ""}">
              <td>${Number(p.selected_by_percent || 0).toFixed(1)}%</td>
              <td><span class="pos-pill pos-${Number(p.pos || 0)}">${_escHtml(p.pos_name || "")}</span> <strong class="inj-player-link" data-pid="${Number(p.id)}" role="button" tabindex="0" title="ดูรายละเอียดนักเตะ">${_escHtml(p.web_name || "")}</strong> <span class="muted">${_escHtml(p.team_short || "")}</span>${tags}</td>
              <td>${fmtCost(p.now_cost)}</td>
              <td><span class="cp-pill" style="color:#059669;border-color:rgba(16,185,129,0.45);background:rgba(16,185,129,0.08);">✅ ฟิต 100%</span></td>
              <td class="inj-news-cell"><div>ไม่เจ็บ${ycTxt}</div><div class="muted ui-fs-11">พร้อมลงสนาม (FPL Official)</div></td>
              <td class="muted">${_escHtml(p.next_fx || "-")}</td>
            </tr>`;
        })
        .join("");
      $$("#fitPlayersTable .inj-player-link").forEach((el) => {
        el.addEventListener("click", () => {
          const pid = Number(el.dataset.pid);
          if (pid && typeof openPlayerDetail === "function") openPlayerDetail(pid);
        });
      });
    } else {
      fitSec.classList.add("hidden");
      fitTbody.innerHTML = "";
    }
  }

  const injSec = $("#injuriesSection");
  const suspSec = $("#suspensionsSection");
  if (!isFiltering) {
    injSec?.classList.remove("hidden");
    suspSec?.classList.remove("hidden");
  } else if (injuryRows.length > 0 && suspensionRows.length > 0) {
    injSec?.classList.remove("hidden");
    suspSec?.classList.remove("hidden");
  } else if (injuryRows.length === 0 && suspensionRows.length > 0) {
    injSec?.classList.add("hidden");
    suspSec?.classList.remove("hidden");
  } else if (suspensionRows.length === 0 && injuryRows.length > 0) {
    injSec?.classList.remove("hidden");
    suspSec?.classList.add("hidden");
  } else if (liveShown > 0 || fitRows.length > 0) {
    injSec?.classList.add("hidden");
    suspSec?.classList.add("hidden");
  } else {
    injSec?.classList.remove("hidden");
    suspSec?.classList.add("hidden");
  }
  $$("#injuriesTable .inj-player-link, #suspensionsTable .inj-player-link").forEach((el) => {
    el.addEventListener("click", () => {
      const pid = Number(el.dataset.pid);
      if (pid && typeof openPlayerDetail === "function") openPlayerDetail(pid);
    });
  });
}

function renderInjuryRow(p, myIds = new Set(), watchSet = new Set()) {
  const isMine = myIds.has(Number(p.id));
  const isWatch = watchSet.has(Number(p.id));
  const eoHtml = p.is_high_eo
    ? `<span class="eo-hot">${Number(p.selected_by_percent || 0).toFixed(1)}%</span>`
    : `${Number(p.selected_by_percent || 0).toFixed(1)}%`;
  const chCls =
    p.status === "yc" ? "chance-yc" : p.chance_of_playing === 0 ? "chance-0" : "chance-mid";
  const chText =
    p.status === "yc"
      ? `${_escHtml(p.yellow_cards)} เหลือง`
      : `${_escHtml(p.chance_of_playing)}% • ${p.chance_of_playing === 0 ? "ไม่พร้อม" : "เช็กฟิต"}`;
  // Item 21: shared badge first; legacy chance chip only when the shared helper has nothing to show
  const chHtml = availabilityBadgeHtml(p) || `<span class="${chCls}">${chText}</span>`;
  const isStale = p.news_added && Date.now() - Date.parse(p.news_added) > 7 * 86400 * 1000;
  const staleTag = isStale ? ` • <span style="color:#d97706;font-weight:700;">⚠️ ข่าวเก่า (&gt;7 วัน)</span>` : "";
  const timeInfo =
    p.news_updated_thai && p.news_updated_thai !== "-"
      ? `อัปเดต ${_escHtml(p.news_updated_thai)}${p.news_age_th ? ` (${_escHtml(p.news_age_th)})` : ""}${staleTag}`
      : `ข้อมูลจาก FPL Official${staleTag}`;
  const safeSourceUrl = /^https?:\/\//i.test(String(p.source_url || "")) ? p.source_url : "";
  const sourceHtml = safeSourceUrl
    ? ` • <a class="source-link" href="${_escHtml(safeSourceUrl)}" target="_blank" rel="noopener noreferrer">${_escHtml(p.source_name || "เช็กข่าว")} ↗</a>`
    : "";
  const tags = `${isMine ? ' <span class="inj-mine-tag">ในทีม</span>' : ""}${isWatch ? ' <span title="อยู่ใน Watchlist">⭐</span>' : ""}`;

  return `
    <tr class="${isMine ? "inj-my-row" : ""}">
      <td>${eoHtml}</td>
      <td><span class="pos-pill pos-${Number(p.pos || 0)}">${_escHtml(p.pos_name || "")}</span> <strong class="inj-player-link" data-pid="${Number(p.id)}" role="button" tabindex="0" title="ดูรายละเอียดนักเตะ">${_escHtml(p.web_name || "")}</strong> <span class="muted">${_escHtml(p.team_short || "")}</span>${tags}</td>
      <td>${fmtCost(p.now_cost)}</td>
      <td>${chHtml}</td>
      <td class="inj-news-cell">
        <div>${_escHtml(translateInjuryNews(p.news))}</div>
        <div class="muted ui-fs-11">${timeInfo}${sourceHtml}</div>
      </td>
      <td class="muted">${_escHtml(p.next_fixture || "")}</td>
    </tr>`;
}

  window.FPLTabs = window.FPLTabs || {};
  window.FPLTabs.injuries = { load: loadInjuriesReport, renderRows: renderInjuriesRows };
})();
