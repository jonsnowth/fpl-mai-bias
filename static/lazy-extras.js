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
  const xp = (card, gw) => num(card?.gw_xpts?.[gw]);
  const sumTop = (arr, n) => arr.slice(0, n).reduce((s, v) => s + v, 0);

  /* ---------------- Chip Planner ---------------- */

  function gwsFromCards(cards) {
    const set = new Set();
    cards.forEach((c) => Object.keys(c?.gw_xpts || {}).forEach((k) => set.add(Number(k))));
    return [...set].filter(Number.isFinite).sort((a, b) => a - b);
  }

  // Best possible XI from the 15-man squad for one GW under FPL formation rules
  // (1 GK, 3-5 DEF, 2-5 MID, 1-3 FWD, 11 total).
  function bestXiXpts(squad, gw) {
    const byPos = { 1: [], 2: [], 3: [], 4: [] };
    squad.forEach((c) => {
      if (byPos[c.pos]) byPos[c.pos].push(xp(c, gw));
    });
    Object.values(byPos).forEach((arr) => arr.sort((a, b) => b - a));
    if (!byPos[1].length) return 0;
    let best = -Infinity;
    for (let d = 3; d <= 5; d++) {
      for (let m = 2; m <= 5; m++) {
        const f = 10 - d - m;
        if (f < 1 || f > 3) continue;
        if (byPos[2].length < d || byPos[3].length < m || byPos[4].length < f) continue;
        const s = byPos[1][0] + sumTop(byPos[2], d) + sumTop(byPos[3], m) + sumTop(byPos[4], f);
        if (s > best) best = s;
      }
    }
    return best === -Infinity ? 0 : best;
  }

  // "GW12-GW19" -> [12, 19]
  function parseWindow(w) {
    const m = /GW(\d+)\D+GW(\d+)/.exec(String(w || ""));
    return m ? [Number(m[1]), Number(m[2])] : null;
  }

  function buildPerGw(lineup, gws) {
    const starters = lineup?.starters || [];
    const bench = lineup?.bench || [];
    const squad = starters.concat(bench);
    return gws.map((gw) => {
      let top = null;
      squad.forEach((c) => {
        if (!top || xp(c, gw) > xp(top, gw)) top = c;
      });
      const xiXp = starters.reduce((s, c) => s + xp(c, gw), 0);
      return {
        gw,
        tcXp: top ? xp(top, gw) : 0,
        tcName: top?.web_name || "-",
        bbXp: bench.reduce((s, c) => s + xp(c, gw), 0),
        xiXp,
        blanks: starters.filter((c) => xp(c, gw) < 0.5).length,
        bestXi: bestXiXpts(squad, gw),
      };
    });
  }

  // Pick the row with max (dir=1) or min (dir=-1) of `key`, restricted to allowed GWs.
  function pickBest(rows, key, dir, allowed) {
    let best = null;
    rows.forEach((r) => {
      if (!allowed(r.gw)) return;
      if (!best || dir * (r[key] - best[key]) > 0) best = r;
    });
    return best;
  }

  function chipAllowedFn(chip) {
    const win = parseWindow(chip?.window);
    return (gw) => !win || (gw >= win[0] && gw <= win[1]);
  }

  function statusHtml(chip) {
    if (!chip) return `<span class="chip-status ok">ยังไม่ทราบสถานะ</span>`;
    if (chip.available === false) {
      const at = chip.used_event ? ` GW${esc(chip.used_event)}` : "";
      return `<span class="chip-status used">ใช้แล้ว${at}</span>`;
    }
    return `<span class="chip-status ok">พร้อมใช้</span>`;
  }

  function tileHtml(key, chip, title, rec, detail, note) {
    const short = CHIP_SHORT[key] || key;
    const body = rec
      ? `<div class="chip-gw">GW${esc(rec.gw)}</div><div class="chip-detail">${detail}</div>`
      : `<div class="chip-detail muted">${esc(note || "ไม่มีข้อมูลในช่วงที่ใช้ได้")}</div>`;
    return `
      <div class="chip-tile ${chip && chip.available === false ? "is-used" : ""}">
        <div class="chip-tile-head"><strong>${short}</strong><span class="muted">${esc(title)}</span></div>
        ${body}
        <div class="chip-tile-foot">${statusHtml(chip)}</div>
      </div>`;
  }

  function renderChipPlanner(host, teamData) {
    if (!host) return;
    const lineup = teamData?.lineup;
    const cards = [...(lineup?.starters || []), ...(lineup?.bench || [])];
    const gws = gwsFromCards(cards);
    if (!cards.length || !gws.length) {
      host.innerHTML = `<h2>🎯 Chip Planner</h2><span class="muted">ไม่มี xPts รายGW ของทีม — โหลดทีมก่อน</span>`;
      return;
    }

    const rows = buildPerGw(lineup, gws);
    const chips = new Map((teamData?.manager?.available_chips || []).map((c) => [c.name, c]));
    const chipFor = (key) => chips.get(key);

    // TC: GW with the highest single-player xPts
    const tcChip = chipFor("3xc");
    const tcRec = pickBest(rows, "tcXp", 1, chipAllowedFn(tcChip));
    // BB: GW with the highest bench sum
    const bbChip = chipFor("bboost");
    const bbRec = pickBest(rows, "bbXp", 1, chipAllowedFn(bbChip));
    // FH: GW with the lowest XI xPts (most blanks / weakest XI)
    const fhChip = chipFor("freehit");
    const fhRec = pickBest(rows, "xiXp", -1, chipAllowedFn(fhChip));
    // WC: 5-GW window with the largest swing (re-optimised XI minus current XI)
    const wcChip = chipFor("wildcard");
    const wcAllowed = chipAllowedFn(wcChip);
    let wcRec = null;
    for (let i = 0; i + 5 <= rows.length; i++) {
      const win = rows.slice(i, i + 5);
      if (!win.every((r) => wcAllowed(r.gw))) continue;
      const swing = win.reduce((s, r) => s + (r.bestXi - r.xiXp), 0);
      if (!wcRec || swing > wcRec.swing) wcRec = { gw: win[0].gw, endGw: win[4].gw, swing };
    }
    const wcNote = rows.length < 5 ? "ต้องมีอย่างน้อย 5 GW ในช่วงคาดการณ์" : "ไม่มีช่วง 5 GW ที่ใช้ได้";

    const tiles = {
      "3xc": tileHtml(
        "3xc",
        tcChip,
        "Triple Captain",
        tcRec,
        tcRec ? `${esc(tcRec.tcName)} • ${fmt(tcRec.tcXp)} xPts • TC เพิ่ม +${fmt(tcRec.tcXp)} แต้ม` : "",
      ),
      bboost: tileHtml(
        "bboost",
        bbChip,
        "Bench Boost",
        bbRec,
        bbRec ? `ตัวสำรอง 4 คน ${fmt(bbRec.bbXp)} xPts` : "",
      ),
      freehit: tileHtml(
        "freehit",
        fhChip,
        "Free Hit",
        fhRec,
        fhRec ? `XI ปัจจุบัน ${fmt(fhRec.xiXp)} xPts • ใกล้ว่าง ${fhRec.blanks} คน` : "",
      ),
      wildcard: tileHtml(
        "wildcard",
        wcChip,
        "Wildcard (5 GW)",
        wcRec ? { gw: wcRec.gw } : null,
        wcRec ? `GW${esc(wcRec.gw)}–${esc(wcRec.endGw)} • swing +${fmt(wcRec.swing)} xPts` : "",
        wcNote,
      ),
    };

    const tableRows = rows
      .map(
        (r) => `<tr>
          <td><strong>GW${esc(r.gw)}</strong></td>
          <td>${esc(r.tcName)} <span class="muted">${fmt(r.tcXp)}</span></td>
          <td>${fmt(r.bbXp)}</td>
          <td>${fmt(r.xiXp)}</td>
          <td>${fmt(r.bestXi)}</td>
        </tr>`
      )
      .join("");

    host.innerHTML = `
      <div class="section-toolbar">
        <div>
          <h2>🎯 Chip Planner</h2>
          <p class="muted" style="font-size:11.5px;margin:2px 0 0;">แนะนำจาก xPts รายGW ของทีม (${rows.length} GW) • ประมาณการเท่านั้น</p>
        </div>
      </div>
      <div class="chip-grid mt-8">
        ${CHIP_ORDER.map((k) => tiles[k]).join("")}
      </div>
      <details class="tr-accordion mt-8">
        <summary>📋 ตัวเลขรายGW</summary>
        <div class="table-wrap mt-8">
          <table class="data-table compact">
            <thead><tr><th>GW</th><th>TC: ตัวสูงสุด</th><th>BB: สำรอง</th><th>FH: XI ปัจจุบัน</th><th>WC: XI ที่ดีที่สุด</th></tr></thead>
            <tbody>${tableRows}</tbody>
          </table>
        </div>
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
