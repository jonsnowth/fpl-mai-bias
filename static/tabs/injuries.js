/* FPL ไร้อคติ — Tab 5: Injuries (lazy-loaded by app.js via loadTabModule("injuries")).
 * Shares app.js globals ($, apiGet, state, showError, injuriesCache, injuriesLoadedOnce, ...).
 * Exposes window.FPLTabs.injuries = { load, renderRows }.
 */
(function () {
  "use strict";
  async function loadInjuriesReport() {
    injuriesLoadedOnce = true;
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
        .map(
          (n) => `
        <div class="card" style="padding:12px 14px;">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:4px;">
            <span style="font-size:11px;font-weight:800;color:${n.is_injury ? "#dc2626" : "var(--emerald)"};">${n.is_injury ? "🏥 ข่าวเจ็บ / ทีม" : "⚽ พรีเมียร์ลีก"}</span>
            <span class="muted" style="font-size:10.5px;">${(n.pub_date || "").replace("+0000", "GMT")}</span>
          </div>
          <a href="${n.link}" target="_blank" rel="noopener noreferrer" style="font-weight:700;color:var(--text);text-decoration:none;display:block;margin-bottom:4px;">${n.title} ↗</a>
          <div class="muted" style="font-size:12px;line-height:1.45;">${n.summary || ""}</div>
        </div>`
        )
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
          <div style="font-weight:700;color:var(--emerald);margin-bottom:4px;">${team}</div>
          <div class="muted" style="font-size:12.5px;line-height:1.5;color:var(--text);">${String(text).replace(/</g, "&lt;")}</div>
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
    const q = ($("#injSearchInput")?.value || "").trim().toLowerCase();
    const myOnly = $("#injMyTeamOnly")?.checked;
    const myIds = new Set((state.teamData?.squad || []).map((p) => Number(p.id)));
    const rows = injuriesCache.filter(
      (p) =>
        (!myOnly || myIds.has(Number(p.id))) &&
        (!q ||
          p.web_name.toLowerCase().includes(q) ||
          p.full_name.toLowerCase().includes(q) ||
          p.team_short.toLowerCase().includes(q) ||
          (p.news || "").toLowerCase().includes(q))
    );

    const sortBy = $("#injSortSelect")?.value || "latest";
    rows.sort((a, b) => {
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
      kpi.innerHTML = `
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

    if (injTbody) {
      injTbody.innerHTML = injuryRows.length
        ? injuryRows.map(renderInjuryRow).join("")
        : emptyRow("ไม่พบนักเตะบาดเจ็บในเงื่อนไขที่เลือก", "injuries");
    }
    if (suspTbody) {
      suspTbody.innerHTML = suspensionRows.length
        ? suspensionRows.map(renderInjuryRow).join("")
        : emptyRow("ไม่พบนักเตะติดโทษแบน / เสี่ยงใบเหลืองในเงื่อนไขที่เลือก");
    }
    const injCountEl = $("#injInjuriesCount");
    if (injCountEl) injCountEl.textContent = `${injuryRows.length} คน`;
    const suspCountEl = $("#injSuspensionsCount");
    if (suspCountEl) suspCountEl.textContent = `${suspensionRows.length} คน`;
  }

  function renderInjuryRow(p) {
    const eoHtml = p.is_high_eo
      ? `<span class="eo-hot">${p.selected_by_percent.toFixed(1)}%</span>`
      : `${p.selected_by_percent.toFixed(1)}%`;
    const chCls =
      p.status === "yc" ? "chance-yc" : p.chance_of_playing === 0 ? "chance-0" : "chance-mid";
    const chText =
      p.status === "yc"
        ? `${p.yellow_cards} เหลือง`
        : `${p.chance_of_playing}% • ${p.chance_of_playing === 0 ? "ไม่พร้อม" : "เช็กฟิต"}`;
    // Item 21: shared badge first; legacy chance chip only when the shared helper has nothing to show
    const chHtml = availabilityBadgeHtml(p) || `<span class="${chCls}">${chText}</span>`;
    const isStale = p.news_added && Date.now() - Date.parse(p.news_added) > 7 * 86400 * 1000;
    const staleTag = isStale ? ` • <span style="color:#d97706;font-weight:700;">⚠️ ข่าวเก่า (&gt;7 วัน)</span>` : "";
    const timeInfo =
      p.news_updated_thai && p.news_updated_thai !== "-"
        ? `อัปเดต ${p.news_updated_thai}${p.news_age_th ? ` (${p.news_age_th})` : ""}${staleTag}`
        : `ข้อมูลจาก FPL Official${staleTag}`;

    return `
      <tr>
        <td>${eoHtml}</td>
        <td><span class="pos-pill pos-${p.pos}">${p.pos_name}</span> <strong>${p.web_name}</strong> <span class="muted">${p.team_short}</span></td>
        <td>${fmtCost(p.now_cost)}</td>
        <td>${chHtml}</td>
        <td class="inj-news-cell">
          <div>${translateInjuryNews(p.news)}</div>
          <div class="muted" style="font-size:11px;">${timeInfo} • <a class="source-link" href="${p.source_url}" target="_blank" rel="noopener noreferrer">${p.source_name || "เช็กข่าว"} ↗</a></div>
        </td>
        <td class="muted">${p.next_fixture}</td>
      </tr>`;
  }

  window.FPLTabs = window.FPLTabs || {};
  window.FPLTabs.injuries = { load: loadInjuriesReport, renderRows: renderInjuriesRows };
})();
