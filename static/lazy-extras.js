/* FPL MAI BIAS — lazy-loaded extras (Chip Planner + Backtest chart).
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

  const CHIP_TITLE = { wildcard: "Wildcard", freehit: "Free Hit", bboost: "Bench Boost", "3xc": "Triple Captain" };
  const CONF_LABEL = { high: "มั่นใจสูง", mid: "ปานกลาง", low: "ความเชื่อมั่นต่ำ" };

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

  function confBadge(conf) {
    return conf ? `<span class="conf-badge conf-${esc(conf)}">${esc(CONF_LABEL[conf] || conf)}</span>` : "";
  }

  function cellVal(v) {
    return v == null ? `<span class="muted">–</span>` : fmt(v);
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
      warn = `<div class="chip-warn">⚠️ ชิปชุดแรกที่เหลือ ${remaining.length} ตัว (${remaining
        .map((c) => CHIP_SHORT[c] || c)
        .join(", ")}) หมดอายุ deadline GW19${when ? ` (${esc(when)})` : ""} • เหลืออีก ${esc(plan.gws_left_in_half)} GW รวม GW นี้ ใช้ไม่ทันจะหายไปเลย</div>`;
    }

    const tiles = CHIP_ORDER.map((key) => {
      const info = chipInfo.get(key);
      const short = CHIP_SHORT[key] || key;
      const title = CHIP_TITLE[key] || key;
      if (info && info.available === false) {
        return `<div class="chip-tile is-used"><div class="chip-tile-head"><strong>${short}</strong><span class="muted">${title}</span></div>
          <div class="chip-detail muted">ใช้ไปแล้ว${info.used_event ? ` GW${esc(info.used_event)}` : ""}</div>
          <div class="chip-tile-foot"><span class="chip-status used">ใช้แล้ว</span></div></div>`;
      }
      const p = planByChip.get(key);
      let body;
      if (p && p.gw != null) {
        const r = byGw.get(p.gw);
        let detail = `+${fmt(p.value)} xPts`;
        if (key === "3xc" && r?.["3xc"]?.player) detail = `${esc(r["3xc"].player)} • ${detail}`;
        if (key === "wildcard" && r?.wildcard?.window) {
          detail += ` ใน 5 GW (GW${esc(r.wildcard.window[0])}–${esc(r.wildcard.window[1])}${r.wildcard.partial ? " ประมาณจากข้อมูลไม่ครบ" : ""})`;
        }
        body = `<div class="chip-gw">GW${esc(p.gw)}</div><div class="chip-detail">${detail}</div>${confBadge(r?.confidence)}`;
      } else if (plan.projected_to_half_end) {
        body = `<div class="chip-detail muted">ไม่มี GW ว่างพอ ชิปนี้จะหมดอายุ</div>`;
      } else {
        body = `<div class="chip-detail muted">ยังไม่คุ้มถึง GW${esc(lastGw)} รอดูสัปดาห์ถัดไป</div>`;
      }
      return `<div class="chip-tile"><div class="chip-tile-head"><strong>${short}</strong><span class="muted">${title}</span></div>
        ${body}<div class="chip-tile-foot"><span class="chip-status ok">พร้อมใช้</span></div></div>`;
    }).join("");

    const isPick = (chip, gw) => planByChip.get(chip)?.gw === gw;
    const td = (chip, r) => `<td class="${isPick(chip, r.gw) ? "chip-pick" : ""}">${cellVal(r[chip]?.value)}</td>`;
    const tableRows = rows
      .map(
        (r) => `<tr>
          <td><strong>GW${esc(r.gw)}</strong><br>${confBadge(r.confidence)}</td>
          ${td("3xc", r)}${td("bboost", r)}${td("freehit", r)}${td("wildcard", r)}
        </tr>`
      )
      .join("");

    const horizonNote = plan.projected_to_half_end
      ? ""
      : ` • คาดการณ์ได้ถึง GW${esc(lastGw)} (ครึ่งนี้จบ GW${esc(plan.half_end)})`;

    host.innerHTML = `
      <div class="section-toolbar">
        <div>
          <h2>🎯 Chip Planner</h2>
          <p class="muted" style="font-size:11.5px;margin:2px 0 0;">แต้มที่คาดว่าจะได้เพิ่ม (xPts) ถ้าเล่นชิปใน GW นั้น • 1 GW ใช้ได้ 1 ชิป${horizonNote}</p>
        </div>
      </div>
      ${warn}
      <div class="chip-grid mt-8">${tiles}</div>
      ${plan.total_gain ? `<p class="muted" style="font-size:12px;margin:8px 0 0;">แผนนี้ได้เพิ่มรวมประมาณ <strong>+${fmt(plan.total_gain)} xPts</strong></p>` : ""}
      <details class="tr-accordion mt-8">
        <summary>📋 ค่าของชิปแต่ละตัวรายGW</summary>
        <div class="table-wrap mt-8">
          <table class="data-table compact">
            <thead><tr><th>GW</th><th>TC</th><th>BB</th><th>FH</th><th>WC (5 GW)</th></tr></thead>
            <tbody>${tableRows}</tbody>
          </table>
        </div>
        <p class="muted" style="font-size:11px;margin:6px 0 0;">FH/WC เทียบทีมที่ดีที่สุดในงบ ${esc((num(plan.budget) / 10).toFixed(1))}m กับทีมปัจจุบัน • คิดแต่ละชิปแยกกัน (ยังไม่รวมผลที่ WC เปลี่ยนทีมไปแล้วต่อชิปอื่น) • ช่องที่ไฮไลต์คือ GW ที่แนะนำ</p>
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
