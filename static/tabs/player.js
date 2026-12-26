/* FPL ไร้อคติ — player detail trend: last 6 matches (points + xGI) and next 5 fixtures (model xPts).
 * Lazy-loaded via loadTabModule("player"). Data: GET /api/player-history/{id}.
 * Exposes window.FPLTabs.player = { renderTrend }.
 */
(function () {
"use strict";

const cache = new Map();
const esc = (v) =>
  String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const FDR_CLS = { 1: "f1", 2: "f2", 3: "f3", 4: "f4", 5: "f5" };

function col(value, max, label, sub, cls, title) {
  const h = value == null ? 0 : Math.max(value > 0 ? 6 : 2, Math.round((Math.max(0, value) / max) * 100));
  return `<div class="pdt-col ${cls}" title="${esc(title)}">
    <div class="pdt-val">${value == null ? "–" : esc(value)}</div>
    <div class="pdt-bar-wrap"><div class="pdt-bar" style="height:${h}%"></div></div>
    <div class="pdt-lbl">${label}</div>
    <div class="pdt-sub">${sub}</div>
  </div>`;
}

function html(d) {
  const past = d.past || [];
  const next = d.upcoming || [];
  const max = Math.max(10, ...past.map((m) => m.points), ...next.map((u) => Number(u.xpts || 0)));
  const pastCols = past
    .map((m) =>
      col(
        m.points,
        max,
        `${m.gw}`,
        m.minutes ? Number(m.xgi).toFixed(2) : "DNP",
        m.minutes ? "past" : "past dnp",
        `${m.opponent} (${m.home ? "H" : "A"}) • ${m.minutes}' • ${m.points} แต้ม • xG ${m.xg} xA ${m.xa} • BPS ${m.bps}`
      )
    )
    .join("");
  const nextCols = next
    .map((u) =>
      col(
        u.xpts == null ? null : Number(u.xpts.toFixed(1)),
        max,
        `<span class="pdt-fdr ${FDR_CLS[u.difficulty] || "f3"}">${esc(u.opponent)}</span>`,
        u.gw ? `${u.gw}${u.home ? "H" : "A"}` : "TBC",
        "next",
        `${u.gw ? `GW${u.gw} ` : ""}${u.opponent} (${u.home ? "H" : "A"}) • ความยาก ${u.difficulty}/5${u.xpts != null ? ` • xPts ${u.xpts}` : ""}`
      )
    )
    .join("");
  const pts = past.reduce((s, m) => s + m.points, 0);
  const xgi = past.reduce((s, m) => s + Number(m.xgi || 0), 0);
  return `
    <div class="pdt-head"><strong>📊 ฟอร์ม 6 นัดหลัง → 5 นัดหน้า</strong>
      <span class="muted">${past.length} นัด: ${pts} แต้ม • xGI รวม ${xgi.toFixed(2)}</span></div>
    <div class="pdt-chart">
      <div class="pdt-group">${pastCols || `<span class="muted">ยังไม่มีข้อมูล</span>`}</div>
      <div class="pdt-divider" aria-hidden="true"></div>
      <div class="pdt-group">${nextCols || `<span class="muted">ไม่มีโปรแกรม</span>`}</div>
    </div>
    <div class="pdt-legend"><span><i class="lg past"></i>แต้มจริง</span><span><i class="lg next"></i>xPts ที่โมเดลคาด</span><span class="muted">ใต้แท่ง: GW + xGI (นัดที่ผ่านมา) • สีชื่อคู่แข่ง = ความยาก</span></div>`;
}

async function renderTrend(pid) {
  const box = document.getElementById("pdTrend");
  if (!box) return;
  try {
    // Same model weights as the team view, so the forecast bars match the card's xPts
    const mw = getModelWeightsParam();
    const key = `${pid}|${mw}`;
    let d = cache.get(key);
    if (!d) {
      d = await apiGet(`/api/player-history/${pid}?mw=${encodeURIComponent(mw)}`);
      cache.set(key, d);
    }
    const now = document.getElementById("pdTrend"); // modal may have been reopened for another player
    if (!now || document.getElementById("playerDetailModal")?.dataset.pid !== String(pid)) return;
    now.innerHTML = html(d);
    if (d?.explain && typeof explainBlockHtml === "function") {
      const exEl = document.getElementById("pdExplain");
      if (exEl) exEl.innerHTML = explainBlockHtml({ ...d, explain: d.explain });
    }
  } catch (err) {
    box.innerHTML = `<span class="muted" style="font-size:12px;">โหลดฟอร์มย้อนหลังไม่สำเร็จ</span>`;
  }
}

window.FPLTabs = window.FPLTabs || {};
window.FPLTabs.player = { renderTrend };
})();
