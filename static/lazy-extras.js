/* FPL NBA — lazy-loaded extras (Chip Planner + Backtest chart).
 * Loaded on demand by app.js (loadLazyExtras). Does not run on page load.
 * Exposes window.FPLLazyExtras = { renderChipPlanner, renderBacktestChart }.
 */
(function () {
  "use strict";

  const SVG_NS = "http://www.w3.org/2000/svg";
  const CHIP_SHORT = { wildcard: "WC", freehit: "FH", bboost: "BB", "3xc": "TC" };
  const CHIP_ORDER = ["3xc", "bboost", "freehit", "wildcard"];

  const esc = (v) =>
    String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const num = (v) => {
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
  };

  /* ---------------- Chip Planner ---------------- */
  // Renders the response of GET /api/chip-plan/{team_id} (values computed by fpl_engine/chips.py).

  const CHIP_META = {
    "3xc": { title: "Triple Captain", icon: "×3", cls: "c-tc", what: "กัปตันได้แต้ม 3 เท่า" },
    bboost: { title: "Bench Boost", icon: "+4", cls: "c-bb", what: "ตัวสำรอง 4 คนได้แต้มด้วย" },
    freehit: { title: "Free Hit", icon: "⚡", cls: "c-fh", what: "จัดทีมใหม่ได้ 1 สัปดาห์" },
    wildcard: { title: "Wildcard", icon: "↻", cls: "c-wc", what: "รื้อทีมถาวร ไม่เสียแต้ม" },
  };
  const CONF_LABEL = { high: "มั่นใจสูง", mid: "ปานกลาง", low: "ความเชื่อมั่นต่ำ" };
  const CONF_DOTS = { high: 3, mid: 2, low: 1 };

  function fmtDeadline(iso) {
    if (!iso) return "";
    try {
      return new Date(iso).toLocaleString("th-TH", {
        timeZone: "Asia/Bangkok",
        day: "numeric",
        month: "short",
        hour: "2-digit",
        minute: "2-digit",
      });
    } catch {
      return "";
    }
  }

  function confDots(conf) {
    const n = CONF_DOTS[conf] || 0;
    return `<span class="cp-dots" title="${esc(CONF_LABEL[conf] || "")}">${[0, 1, 2]
      .map((i) => `<i class="${i < n ? "on" : ""}"></i>`)
      .join("")}</span>`;
  }

  function cellVal(v) {
    return v == null ? `<span class="muted">–</span>` : fmt(v);
  }

  function pct(v) {
    const n = num(v);
    return `${Math.round(n <= 1.0 ? n * 100 : n)}%`;
  }

  function fhActionBadge(action) {
    if (!action) return "";
    const a = String(action).toUpperCase();
    const cls = a === "PLAY" ? "play" : a === "CONSIDER" ? "consider" : "hold";
    return `<span class="cp-act cp-act-${cls}">${esc(a)}</span>`;
  }

  function tileHtml(key, info, p, byGw, plan, lastGw) {
    const m = CHIP_META[key];
    if (info && info.available === false) {
      return `<div class="cp-tile ${m.cls} is-used">
        <div class="cp-tile-top"><span class="cp-icon">${m.icon}</span><div><div class="cp-name">${m.title}</div><div class="cp-what">${m.what}</div></div></div>
        <div class="cp-used">✓ ใช้ไปแล้ว${info.used_event ? ` GW${esc(info.used_event)}` : ""}</div>
      </div>`;
    }
    let body;
    if (p && p.gw != null) {
      const r = byGw.get(p.gw);
      const cell = r?.[key] || {};
      let sub = "";
      let metrics = "";
      let gainVal = p.value;
      let gainTitle = "";
      let actionHtml = "";

      if (key === "3xc") {
        if (cell.player) sub = `กัปตัน <strong>${esc(cell.player)}</strong>`;
        const pills = [];
        if (cell.tc_reliability != null) pills.push(`<span class="cp-pill" title="โอกาสลง 60+ นาที">60m+ ${pct(cell.tc_reliability)}</span>`);
        if (cell.tc_rotation_guard === true) pills.push(`<span class="cp-pill cp-pill-warn" title="p_60 < 75%">⚠️ เสี่ยงโรเตชัน</span>`);
        const p10 = cell.tc_p10plus != null ? pct(cell.tc_p10plus) : cell.range?.p_ge10 != null ? pct(cell.range.p_ge10) : null;
        if (p10) pills.push(`<span class="cp-pill" title="โอกาสทำ 10+ แต้ม (×3 = 30+)">10+ ${p10}</span>`);
        if (pills.length) metrics = `<div class="cp-metrics">${pills.join("")}</div>`;
      } else if (key === "bboost") {
        if (cell.bb_net_ev != null) gainVal = cell.bb_net_ev;
        if (cell.bb_autosub_overlap != null && num(cell.bb_autosub_overlap) > 0) {
          gainTitle = `Raw ${fmt(cell.bb_raw_ev ?? p.value)} - Auto-Sub Overlap ${fmt(cell.bb_autosub_overlap)}`;
        }
        const pills = [];
        if (cell.bb_active_bench != null) pills.push(`<span class="cp-pill" title="จำนวนสำรองที่คาดว่าจะลงเล่น">พร้อมลง ${fmt(cell.bb_active_bench)}/4</span>`);
        if (cell.bb_p_15plus != null) pills.push(`<span class="cp-pill" title="โอกาสสำรองรวม 15+ แต้ม">15+ ${pct(cell.bb_p_15plus)}</span>`);
        if (cell.bb_autosub_overlap != null && num(cell.bb_autosub_overlap) > 0) {
          pills.push(`<span class="cp-pill cp-pill-warn" title="${esc(gainTitle)}">หัก auto-sub -${fmt(cell.bb_autosub_overlap)}</span>`);
        }
        if (pills.length) metrics = `<div class="cp-metrics">${pills.join("")}</div>`;
      } else if (key === "freehit") {
        if (cell.fh_ev_gain != null) gainVal = cell.fh_ev_gain;
        actionHtml = fhActionBadge(cell.recommend_action);
        const pills = [];
        if (cell.fh_current_active != null) pills.push(`<span class="cp-pill" title="ตัวจริงทีมเดิมที่พร้อมลง">ทีมเดิม ${fmt(cell.fh_current_active)}/11</span>`);
        if (cell.fh_saved_hits != null && num(cell.fh_saved_hits) > 0) pills.push(`<span class="cp-pill" title="ประหยัดแต้ม Hit">ประหยัด +${fmt(cell.fh_saved_hits)}</span>`);
        if (pills.length) metrics = `<div class="cp-metrics">${pills.join("")}</div>`;
      } else if (key === "wildcard" && r?.wildcard?.window) {
        sub = `ผลรวม 5 GW (GW${esc(r.wildcard.window[0])}–${esc(r.wildcard.window[1])})${r.wildcard.partial ? " • ข้อมูลไม่ครบ" : ""}`;
      }
      if (p.after_wildcard) sub = `${sub ? `${sub} • ` : ""}คิดจากทีมหลังใช้ Wildcard`;
      body = `
        <div class="cp-rec-label">ใช้ใน ${actionHtml}</div>
        <div class="cp-rec"><span class="cp-gw">GW${esc(p.gw)}</span><span class="cp-gain" title="${esc(gainTitle)}">+${fmt(gainVal)}<small> xPts</small></span></div>
        ${sub ? `<div class="cp-sub">${sub}</div>` : ""}
        ${metrics}
        <div class="cp-conf">${confDots(r?.confidence)} ${esc(CONF_LABEL[r?.confidence] || "")}</div>`;
    } else if (plan.projected_to_half_end) {
      body = `<div class="cp-sub">ไม่มี GW ว่างพอ ชิปนี้จะหมดอายุ</div>`;
    } else {
      body = `<div class="cp-sub">ยังไม่คุ้มถึง GW${esc(lastGw)} • รอดู GW ถัดไป</div>`;
    }
    return `<div class="cp-tile ${m.cls}">
      <div class="cp-tile-top"><span class="cp-icon">${m.icon}</span><div><div class="cp-name">${m.title}</div><div class="cp-what">${m.what}</div></div></div>
      ${body}
    </div>`;
  }

  // One row per remaining chip: a bar per GW (height relative to that chip's best GW).
  function timelineHtml(rows, remaining, planByChip) {
    if (!remaining.length) return "";
    const head = rows
      .map((r) => `<div class="cp-tl-gw"><strong>GW${esc(r.gw)}</strong>${confDots(r.confidence)}</div>`)
      .join("");
    const lines = CHIP_ORDER.filter((k) => remaining.includes(k))
      .map((key) => {
        const m = CHIP_META[key];
        const vals = rows.map((r) => r[key]?.value);
        const max = Math.max(0.1, ...vals.filter((v) => v != null).map(Number));
        const pick = planByChip.get(key)?.gw;
        const cells = rows
          .map((r, i) => {
            const v = vals[i];
            const h = v == null ? 0 : Math.max(4, Math.round((Number(v) / max) * 100));
            const isPick = r.gw === pick;
            return `<div class="cp-tl-cell ${isPick ? "is-pick" : ""}" title="GW${esc(r.gw)}: ${v == null ? "-" : fmt(v)} xPts">
              <div class="cp-bar-wrap"><div class="cp-bar" style="height:${h}%">${isPick ? `<span class="cp-star">★</span>` : ""}</div></div>
              <div class="cp-val">${v == null ? "–" : fmt(v)}</div>
            </div>`;
          })
          .join("");
        return `<div class="cp-tl-row ${m.cls}">
          <div class="cp-tl-label"><span class="cp-icon sm">${m.icon}</span>${m.title}</div>
          <div class="cp-tl-cells" style="--n:${rows.length}">${cells}</div>
        </div>`;
      })
      .join("");
    return `<div class="cp-tl">
      <div class="cp-tl-title">มูลค่าชิปแต่ละสัปดาห์ <span class="muted">(xPts ที่ได้เพิ่ม • ★ = GW ที่แนะนำ)</span></div>
      <div class="cp-tl-row cp-tl-headrow"><div class="cp-tl-label"></div><div class="cp-tl-cells" style="--n:${rows.length}">${head}</div></div>
      ${lines}
    </div>`;
  }

  // Second set (GW20-38): driven by Double / Blank Gameweeks, fixture-count based estimate.
  function secondHalfHtml(sh) {
    if (!sh) return "";
    const head = `<div class="cp-tl-title">🔮 ชิปชุดสอง (GW20–38) <span class="muted">ใช้ได้ตั้งแต่ GW20 • ประมาณจากจำนวนนัดของแต่ละทีม</span></div>`;
    if (!sh.has_specials) {
      return `<div class="cp-tl cp-h2">${head}<div class="cp-sub">ยังไม่มี Double / Blank Gameweek ในตารางแข่ง (ปกติประกาศช่วง ก.พ.–มี.ค. หลังรอบบอลถ้วย) เมื่อมีประกาศ แผนจะขึ้นที่นี่ให้เอง</div></div>`;
    }
    const pick = new Map((sh.plan || []).filter((p) => p.gw).map((p) => [p.gw, p]));
    const cells = (sh.rows || [])
      .map((r) => {
        const p = pick.get(r.gw);
        const m = p ? CHIP_META[p.chip] : null;
        const tags = [
          r.double?.length ? `<span class="cp-tag dgw" title="${esc(r.double.join(", "))}">DGW ${r.double.length}</span>` : "",
          r.blank?.length ? `<span class="cp-tag bgw" title="${esc(r.blank.join(", "))}">BGW ${r.blank.length}</span>` : "",
        ].join("");
        return `<div class="cp-h2-cell ${p ? `is-pick ${m.cls}` : ""}" title="GW${esc(r.gw)}${r.double?.length ? ` • 2 นัด: ${esc(r.double.join(", "))}` : ""}${r.blank?.length ? ` • ไม่มีนัด: ${esc(r.blank.join(", "))}` : ""}">
          <div class="cp-h2-gw">${esc(r.gw)}</div>
          ${p ? `<span class="cp-icon sm">${m.icon}</span>` : `<span class="cp-h2-dot"></span>`}
          <div class="cp-h2-tags">${tags}</div>
        </div>`;
      })
      .join("");
    const legend = (sh.plan || [])
      .filter((p) => p.gw)
      .map((p) => {
        const m = CHIP_META[p.chip];
        return `<span class="cp-h2-leg ${m.cls}"><span class="cp-icon sm">${m.icon}</span>${m.title} <strong>GW${esc(p.gw)}</strong> +${fmt(p.value)}</span>`;
      })
      .join("");
    return `<div class="cp-tl cp-h2">${head}
      <div class="cp-h2-strip">${cells}</div>
      <div class="cp-h2-legend">${legend}</div>
      <div class="cp-sub" style="margin-top:6px;">คิดจากทีมปัจจุบันและความเชื่อมั่นต่ำ ตัวเลขจะแม่นขึ้นเมื่อ GW นั้นเข้ามาอยู่ในช่วงคาดการณ์ 6 GW • ยังไม่รวม Wildcard</div>
    </div>`;
  }

  function renderChipPlanner(host, plan) {
    if (!host) return;
    const rows = plan?.rows || [];
    if (!rows.length) {
      host.innerHTML = `<h2>🎯 Chip Planner</h2><span class="muted">ไม่มีข้อมูลคาดการณ์ในช่วงที่ใช้ชิปได้</span>`;
      return;
    }
    const byGw = new Map(rows.map((r) => [r.gw, r]));
    const chipInfo = new Map((plan.chips || []).map((c) => [c.name, c]));
    const planByChip = new Map((plan.plan || []).map((p) => [p.chip, p]));
    const lastGw = rows[rows.length - 1].gw;
    const remaining = plan.remaining || [];

    let warn = "";
    if (plan.half_end === 19 && remaining.length) {
      const when = fmtDeadline(plan.half_end_deadline);
      warn = `<div class="cp-warn">
        <div class="cp-warn-count"><strong>${esc(plan.gws_left_in_half)}</strong><span>GW</span></div>
        <div><strong>ชิปชุดแรกเหลือ ${remaining.length} ตัว (${remaining.map((c) => CHIP_SHORT[c] || c).join(", ")})</strong>
        <div>หมดอายุ deadline GW19${when ? ` • ${esc(when)}` : ""} ใช้ไม่ทันจะหายไปเลย</div></div>
      </div>`;
    }

    const tiles = CHIP_ORDER.map((k) => tileHtml(k, chipInfo.get(k), planByChip.get(k), byGw, plan, lastGw)).join("");
    const tableRows = rows
      .map((r) => {
        const td = (chip) => {
          const c = r[chip] || {};
          const v =
            chip === "bboost"
              ? c.bb_net_ev ?? c.value
              : chip === "freehit"
                ? c.fh_ev_gain ?? c.value
                : c.value;
          const extra =
            chip === "3xc" && c.tc_rotation_guard
              ? ` <span title="เสี่ยงโรเตชัน (p_60 < 75%)">⚠️</span>`
              : chip === "freehit" && c.recommend_action && c.recommend_action !== "HOLD"
                ? ` ${fhActionBadge(c.recommend_action)}`
                : "";
          const tip =
            chip === "bboost" && num(c.bb_autosub_overlap) > 0
              ? ` title="Raw ${fmt(c.bb_raw_ev ?? c.value)} - Overlap ${fmt(c.bb_autosub_overlap)}"`
              : "";
          return `<td class="num ${planByChip.get(chip)?.gw === r.gw ? "chip-pick" : ""}"${tip}>${cellVal(v)}${extra}</td>`;
        };
        return `<tr><td><strong>GW${esc(r.gw)}</strong> ${confDots(r.confidence)}</td>${td("3xc")}${td("bboost")}${td("freehit")}${td("wildcard")}</tr>`;
      })
      .join("");
    const horizonNote = plan.projected_to_half_end ? "" : ` • คาดการณ์ได้ถึง GW${esc(lastGw)}`;

    host.innerHTML = `
      <div class="cp-head">
        <div>
          <h2>🎯 Chip Planner</h2>
          <p class="muted cp-subtitle">แต้มที่คาดว่าจะได้เพิ่มถ้าเล่นชิป • 1 GW ใช้ได้ 1 ชิป${horizonNote}</p>
        </div>
        ${plan.total_gain ? `<div class="cp-total"><span>แผนนี้ได้เพิ่ม</span><strong>+${fmt(plan.total_gain)}</strong><small>xPts</small></div>` : ""}
      </div>
      ${warn}
      <div class="cp-grid">${tiles}</div>
      ${timelineHtml(rows, remaining, planByChip)}
      ${secondHalfHtml(plan.second_half)}
      <details class="tr-accordion mt-8">
        <summary>📋 ตารางตัวเลขทุกชิป</summary>
        <div class="table-wrap mt-8">
          <table class="data-table compact">
            <thead><tr><th>GW</th><th>TC</th><th>BB</th><th>FH</th><th>WC (5 GW)</th></tr></thead>
            <tbody>${tableRows}</tbody>
          </table>
        </div>
        <p class="muted" style="font-size:11px;margin:6px 0 0;">FH/WC เทียบทีมที่ดีที่สุดในงบ ${esc((num(plan.budget) / 10).toFixed(1))}m กับทีมปัจจุบัน • ชิปที่ใช้หลัง Wildcard คิดจากทีม Wildcard</p>
      </details>`;
  }

  function fmt(v) {
    return num(v).toFixed(1);
  }

  /* ---------------- Backtest chart ---------------- */

  // Round a positive max up to a 1/2/5 x 10^n step for clean axis ticks.
  function niceCeil(v) {
    if (!(v > 0)) return 1;
    const p = Math.pow(10, Math.floor(Math.log10(v)));
    const n = v / p;
    const step = n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10;
    return step * p;
  }

  function svgEl(tag, attrs, text) {
    const el = document.createElementNS(SVG_NS, tag);
    Object.entries(attrs).forEach(([k, v]) => el.setAttribute(k, String(v)));
    if (text != null) el.textContent = text;
    return el;
  }

  // Grouped bar chart: predicted avg xPts vs actual avg points, per position.
  // Built with DOM APIs (no innerHTML for SVG) and scales via viewBox.
  function renderBacktestChart(host, res) {
    if (!host) return;
    host.innerHTML = "";
    const rows = (res?.by_position || []).filter((r) => num(r.count) > 0);
    if (!rows.length) {
      host.innerHTML = `<span class="muted">ไม่มีข้อมูลเพียงพอสำหรับกราฟ</span>`;
      return;
    }

    const W = 560;
    const H = 260;
    const padL = 40;
    const padR = 12;
    const padT = 16;
    const padB = 36;
    const innerW = W - padL - padR;
    const innerH = H - padT - padB;
    const yMax = niceCeil(Math.max(...rows.flatMap((r) => [num(r.pred_avg), num(r.actual_avg)])));
    const yPos = (v) => padT + innerH - (Math.max(0, num(v)) / yMax) * innerH;
    const groupW = innerW / rows.length;
    const barW = Math.min(34, groupW * 0.3);

    const svg = svgEl("svg", {
      viewBox: `0 0 ${W} ${H}`,
      class: "bt-svg",
      role: "img",
      "aria-label": "กราฟเปรียบเทียบ xPts ที่คาดการณ์กับแต้มจริง แยกตามตำแหน่ง",
      preserveAspectRatio: "xMidYMid meet",
    });

    for (let i = 0; i <= 4; i++) {
      const v = (yMax * i) / 4;
      const y = yPos(v);
      svg.appendChild(svgEl("line", { x1: padL, x2: W - padR, y1: y, y2: y, class: "bt-grid" }));
      svg.appendChild(svgEl("text", { x: padL - 6, y: y + 4, "text-anchor": "end", class: "bt-axis" }, Number.isInteger(v) ? String(v) : v.toFixed(1)));
    }

    rows.forEach((r, i) => {
      const cx = padL + groupW * i + groupW / 2;
      const base = padT + innerH;
      const series = [
        { x: cx - barW - 2, v: r.pred_avg, cls: "bt-pred", label: "คาดการณ์" },
        { x: cx + 2, v: r.actual_avg, cls: "bt-act", label: "จริง" },
      ];
      series.forEach((s) => {
        const y = yPos(s.v);
        const bar = svgEl("rect", { x: s.x, y, width: barW, height: Math.max(0, base - y), rx: 3, class: s.cls });
        bar.appendChild(svgEl("title", {}, `${r.pos} ${s.label}: ${num(s.v).toFixed(2)}`));
        svg.appendChild(bar);
        svg.appendChild(svgEl("text", { x: s.x + barW / 2, y: y - 4, "text-anchor": "middle", class: "bt-val" }, num(s.v).toFixed(1)));
      });
      svg.appendChild(svgEl("text", { x: cx, y: H - padB + 16, "text-anchor": "middle", class: "bt-axis" }, `${r.pos} (n=${r.count})`));
    });

    const legend = `
      <div class="bt-legend">
        <span><i class="bt-swatch bt-pred"></i>คาดการณ์ (avg xPts)</span>
        <span><i class="bt-swatch bt-act"></i>จริง (avg แต้ม/เกม)</span>
        <span class="muted">MAE รวม ±${esc(res?.mae ?? "-")}</span>
      </div>`;
    const note = `<p class="muted" style="font-size:11px;margin:6px 0 0;">เปรียบเทียบเฉลี่ยรายตำแหน่ง (API ไม่มีข้อมูลรายGW)</p>`;

    const wrap = document.createElement("div");
    wrap.className = "bt-chart";
    wrap.appendChild(svg);
    wrap.insertAdjacentHTML("beforeend", legend + note);
    host.appendChild(wrap);
  }

  window.FPLLazyExtras = { renderChipPlanner, renderBacktestChart };
})();
