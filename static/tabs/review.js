/* FPL ไร้อคติ — Post-GW review card in the live tab (lazy-loaded via loadTabModule("review")).
 * Data: GET /api/gw-review/{team_id}?gw=N  (fpl_engine/review.py)
 * Exposes window.FPLTabs.review = { load }.
 */
(function () {
"use strict";

const CHIP_TH = { wildcard: "Wildcard", freehit: "Free Hit", bboost: "Bench Boost", "3xc": "Triple Captain" };
let reqSeq = 0;

const esc = (v) =>
  String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const signed = (n) => (n > 0 ? `+${n}` : `${n}`);

function verdict(lost, good) {
  if (lost === 0) return `<span class="rv-ok">✓ ${good}</span>`;
  return `<span class="rv-bad">−${lost} แต้ม</span>`;
}

function render(card, r, tid) {
  const gws = (r.available_gws || []).slice().reverse();
  const opts = gws.map((g) => `<option value="${g}" ${g === r.gw ? "selected" : ""}>GW${g}</option>`).join("");
  const vsAvg = r.vs_average;
  const rank = r.rank_change;
  const cap = r.captain || {};
  const lostTotal = (cap.missed || 0) + (r.selection_lost || 0);

  const capBody =
    cap.missed > 0
      ? `ใส่ <strong>${esc(cap.name)}</strong> ได้ ${cap.points} แต้ม แต่ <strong>${esc(cap.best_name)}</strong> ทำ ${cap.best_points}`
      : `<strong>${esc(cap.name || "-")}</strong> ทำ ${cap.points} แต้ม สูงสุดในทีมแล้ว`;

  const selBody =
    r.chip === "bboost"
      ? "ใช้ Bench Boost ตัวสำรองได้แต้มทุกคน"
      : r.selection_lost > 0
        ? `ตัวสำรองที่ควรได้ลง: ${(r.benched_better || []).map((b) => `<strong>${esc(b.name)}</strong> (${b.points})`).join(", ")}`
        : `ตัวสำรองทำได้รวม ${r.bench_points} แต้ม ไม่มีใครดีกว่าตัวจริง`;

  let trBody;
  let trVerdict;
  if (r.transfers_net === null || r.transfers_net === undefined) {
    trBody = `ใช้ ${esc(CHIP_TH[r.chip] || r.chip)} เปลี่ยนทั้งทีม ไม่นับรายการย้าย`;
    trVerdict = `<span class="muted">–</span>`;
  } else if (!(r.transfers || []).length) {
    trBody = r.hit ? `เสียค่า hit −${r.hit}` : "ไม่ได้ย้ายตัวใน GW นี้";
    trVerdict = r.hit ? `<span class="rv-bad">−${r.hit} แต้ม</span>` : `<span class="muted">เก็บ FT</span>`;
  } else {
    trBody = (r.transfers || [])
      .map((t) => `${esc(t.out)} (${t.out_points}) → <strong>${esc(t.in)}</strong> (${t.in_points})`)
      .join("<br>") + (r.hit ? `<br><span class="muted">hit −${r.hit}</span>` : "");
    trVerdict = `<span class="${r.transfers_net >= 0 ? "rv-ok" : "rv-bad"}">${signed(r.transfers_net)} แต้ม</span>`;
  }

  card.innerHTML = `
    <div class="section-toolbar">
      <div>
        <h2>📋 สรุปการตัดสินใจ GW${esc(r.gw)}</h2>
        <p class="muted" style="font-size:11.5px;margin:2px 0 0;">${r.is_final ? "ผลยืนยันแล้ว" : "⏳ GW ยังไม่จบ ตัวเลขยังเปลี่ยนได้"}${r.chip ? ` • ใช้ชิป ${esc(CHIP_TH[r.chip] || r.chip)}` : ""}</p>
      </div>
      ${opts ? `<select id="gwReviewSelect" aria-label="เลือก GW" style="max-width:110px;">${opts}</select>` : ""}
    </div>
    <div class="rv-kpis">
      <div class="rv-kpi"><span>แต้มสุทธิ</span><strong>${esc(r.net_points)}</strong>${
        vsAvg != null ? `<small class="${vsAvg >= 0 ? "rv-ok" : "rv-bad"}">${signed(vsAvg)} จากค่าเฉลี่ย ${esc(r.average)}</small>` : ""
      }</div>
      <div class="rv-kpi"><span>อันดับโลก</span><strong>${r.overall_rank ? Number(r.overall_rank).toLocaleString("en-US") : "–"}</strong>${
        rank != null ? `<small class="${rank >= 0 ? "rv-ok" : "rv-bad"}">${rank >= 0 ? "▲" : "▼"} ${Math.abs(rank).toLocaleString("en-US")}</small>` : ""
      }</div>
      <div class="rv-kpi"><span>แต้มที่หลุดมือ</span><strong class="${lostTotal ? "rv-bad" : "rv-ok"}">${lostTotal ? `−${lostTotal}` : "0"}</strong><small class="muted">กัปตัน + การจัดตัวจริง</small></div>
    </div>
    <div class="rv-grid">
      <div class="rv-item"><div class="rv-head"><span>©️ กัปตัน${cap.multiplier === 3 ? " (TC)" : ""}</span>${verdict(cap.missed || 0, "เลือกถูก")}</div><div class="rv-body">${capBody}</div></div>
      <div class="rv-item"><div class="rv-head"><span>🧩 ตัวจริง / ตัวสำรอง</span>${r.chip === "bboost" ? `<span class="muted">–</span>` : verdict(r.selection_lost || 0, "จัดถูก")}</div><div class="rv-body">${selBody}</div></div>
      <div class="rv-item"><div class="rv-head"><span>🔁 การย้ายตัว</span>${trVerdict}</div><div class="rv-body">${trBody}</div></div>
    </div>`;
  card.classList.remove("hidden");
  card.querySelector("#gwReviewSelect")?.addEventListener("change", (e) => load(tid, Number(e.target.value)));
}

async function load(tid, gw) {
  const card = document.getElementById("gwReviewCard");
  if (!card || !tid) return;
  const seq = ++reqSeq;
  try {
    const url = `/api/gw-review/${tid}${gw ? `?gw=${gw}` : ""}`;
    // A finished GW's review never changes; reuse it for 10 min across tab switches (shared helper in app.js)
    const r = await (typeof cachedApiGet === "function" ? cachedApiGet(url, 10 * 60 * 1000) : apiGet(url));
    if (seq !== reqSeq) return; // a newer request (other GW / other team) took over
    render(card, r, tid);
  } catch (err) {
    if (seq !== reqSeq) return;
    card.classList.remove("hidden");
    card.innerHTML = `<h2>📋 สรุปการตัดสินใจ</h2><span class="muted">โหลดไม่สำเร็จ: ${esc(err.message)}</span>`;
  }
}

window.FPLTabs = window.FPLTabs || {};
window.FPLTabs.review = { load };
})();
