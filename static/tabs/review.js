/* FPL ไร้อคติ — Unified Post-GW review summary card in the live tab (lazy-loaded via loadTabModule("review")).
 * Reuses GET /api/post-gw-review?team_id=<id>&gw=<N> (single source of truth with #tab-postreview).
 * Exposes window.FPLTabs.review = { load }.
 */
(function () {
"use strict";

const CHIP_TH = { wildcard: "Wildcard", freehit: "Free Hit", bboost: "Bench Boost", "3xc": "Triple Captain" };
let reqSeq = 0;

const esc = (v) =>
  String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const signed = (n) => (n > 0 ? `+${n}` : `${n}`);

function verdictBadge(lost, good) {
  if (!lost) return `<span class="rv-ok">✓ ${good}</span>`;
  return `<span class="rv-bad">−${lost} แต้ม</span>`;
}

function render(card, r, tid) {
  const avail = Array.isArray(r.available_gws) ? r.available_gws : [];
  const opts = avail.map((row) => {
    const g = Number(row.gw);
    const tag = row.has_pre_snapshot ? "Full" : "Audit";
    return `<option value="${g}" ${g === Number(r.gw) ? "selected" : ""}>GW${g} · ${tag}</option>`;
  }).join("");

  const isFull = r.mode === "full" && r.luck != null;
  const s = r.summary || {};
  const luck = r.luck || null;
  const br = r.bench_regret || {};
  const cap = r.captaincy || {};
  const tr = r.transfers || {};
  const v = r.verdict || {};
  const lostTotal = Number(cap.cap_pts_lost || 0) + Number(br.bench_regret || 0);

  const capBody =
    Number(cap.cap_pts_lost || 0) > 0
      ? `ใส่ <strong>${esc(cap.cap_name)}</strong> ได้ ${esc(cap.cap_actual_pts)} แต้ม • ดีสุด <strong>${esc(cap.best_xi_cap_name)}</strong> (${esc(cap.best_xi_cap_pts)})`
      : `<strong>${esc(cap.cap_name || "-")}</strong> (${esc(cap.cap_actual_pts ?? 0)}) สูงสุดใน XI`;

  const selBody =
    r.active_chip === "bboost"
      ? "ใช้ Bench Boost นับคะแนนครบ 15 คน"
      : Number(br.bench_regret || 0) > 0
        ? `ควรสลับ: ${(br.recommended_swaps || []).map((sw) => `<strong>${esc(sw.in_name)}</strong> (${sw.in_pts}) → ${esc(sw.out_name)}`).join(", ")}`
        : esc(br.process_status || "ไม่มีตัวสำรองที่ควรสลับลง");

  let trBody;
  let trVerdict;
  if (tr.transfer_audit_skipped_reason) {
    trBody = esc(tr.transfer_audit_skipped_reason);
    trVerdict = `<span class="muted">–</span>`;
  } else if (!Number(tr.count || 0)) {
    trBody = tr.hit_cost ? `เสียค่า hit −${esc(tr.hit_cost)}` : "ไม่ได้ย้ายตัวใน GW นี้";
    trVerdict = tr.hit_cost ? `<span class="rv-bad">−${esc(tr.hit_cost)} แต้ม</span>` : `<span class="muted">เก็บ FT</span>`;
  } else {
    trBody = (tr.rows || [])
      .map((t) => `${esc(t.out_name)} (${t.out_pts}) → <strong>${esc(t.in_name)}</strong> (${t.in_pts})`)
      .join("<br>") + (tr.hit_cost ? `<br><span class="muted">hit −${esc(tr.hit_cost)}</span>` : "");
    trVerdict = `<span class="${Number(tr.net_pts || 0) >= 0 ? "rv-ok" : "rv-bad"}">${signed(Number(tr.net_pts || 0))} แต้ม</span>`;
  }

  const luckChip = isFull
    ? `<span class="cp-pill ui-badge ${Number(luck.luck_delta) >= 0 ? "ui-badge--positive pgr-pill-pos" : "ui-badge--negative pgr-pill-neg"}">P${Math.round(Number(luck.luck_percentile))} • ${esc(luck.luck_label || "")}</span>`
    : `<span class="cp-pill ui-badge ui-badge--neutral">Audit Only</span>`;

  card.innerHTML = `
    <div class="ui-card-head">
      <div>
        <h2>📋 สรุปการตัดสินใจ GW${esc(r.gw)} ${luckChip}</h2>
        <p class="ui-page-sub">${esc(v.label || "")}${r.active_chip ? ` • ชิป ${esc(CHIP_TH[r.active_chip] || r.active_chip)}` : ""}</p>
      </div>
      <div class="ui-page-actions">
        ${opts ? `<select id="gwReviewSelect" aria-label="เลือก GW" class="rv-gw-select">${opts}</select>` : ""}
        <button type="button" id="gwReviewShareBtn" class="btn btn-secondary btn-sm">📸 แชร์การ์ดสรุปผล</button>
        <button type="button" id="gwReviewOpenFullBtn" class="btn btn-secondary btn-sm">Scorecard เต็ม →</button>
      </div>
    </div>
    <div class="rv-kpis">
      <div class="rv-kpi"><span>แต้มสุทธิ / Gross</span><strong>${esc(s.actual_net_pts ?? "-")}</strong><small class="muted">Gross ${esc(s.actual_gross_pts ?? "-")}${isFull ? ` • xPts ${Number(luck.team_xpts).toFixed(1)}` : ""}</small></div>
      <div class="rv-kpi"><span>Luck vs xPts</span><strong class="${!isFull ? "muted" : Number(luck.luck_delta) >= 0 ? "rv-ok" : "rv-bad"}">${isFull ? signed(Number(luck.luck_delta).toFixed(1)) : "–"}</strong><small class="muted">${isFull ? `ช่วง P10–P90: ${Math.round(luck.team_p10)}–${Math.round(luck.team_p90)}` : "รอ Snapshot ก่อนแข่ง"}</small></div>
      <div class="rv-kpi"><span>แต้มที่หลุดมือ</span><strong class="${lostTotal ? "rv-bad" : "rv-ok"}">${lostTotal ? `−${lostTotal}` : "0"}</strong><small class="muted">กัปตัน (${esc(cap.cap_efficiency_pct ?? 0)}%) + ม้านั่ง</small></div>
    </div>
    <div class="rv-grid">
      <div class="rv-item"><div class="rv-head"><span>©️ กัปตัน${cap.cap_multiplier === 3 ? " (TC)" : ""}</span>${verdictBadge(cap.cap_pts_lost || 0, "เลือกถูก")}</div><div class="rv-body">${capBody}</div></div>
      <div class="rv-item"><div class="rv-head"><span>🧩 ตัวจริง / ตัวสำรอง</span>${r.active_chip === "bboost" ? `<span class="muted">–</span>` : verdictBadge(br.bench_regret || 0, "จัดถูก")}</div><div class="rv-body">${selBody}</div></div>
      <div class="rv-item"><div class="rv-head"><span>🔁 การย้ายตัว</span>${trVerdict}</div><div class="rv-body">${trBody}</div></div>
    </div>`;
  card.classList.remove("hidden");
  card.querySelector("#gwReviewSelect")?.addEventListener("change", (e) => load(tid, Number(e.target.value)));
  card.querySelector("#gwReviewShareBtn")?.addEventListener("click", () => {
    loadTabModule("sharecard")
      .then((m) => m.sharePostReviewCard?.(r))
      .catch((err) => showError?.(`สร้างการ์ดแชร์ไม่สำเร็จ: ${err?.message || err}`));
  });
  card.querySelector("#gwReviewOpenFullBtn")?.addEventListener("click", () => {
    if (typeof switchToTab === "function") switchToTab("postreview");
  });
}

async function load(tid, gw) {
  const card = document.getElementById("gwReviewCard");
  if (!card || !tid) return;
  const seq = ++reqSeq;
  const epoch = teamEpoch;
  try {
    const qs = `team_id=${encodeURIComponent(tid)}${gw ? `&gw=${encodeURIComponent(gw)}` : ""}`;
    const url = `/api/post-gw-review?${qs}`;
    const r = await (typeof cachedApiGet === "function" ? cachedApiGet(url, 10 * 60 * 1000) : apiGet(url));
    if (seq !== reqSeq || !isTeamContext(tid, epoch)) return;
    render(card, r, tid);
  } catch (err) {
    if (seq !== reqSeq || !isTeamContext(tid, epoch)) return;
    card.classList.remove("hidden");
    if (typeof window.renderErrorStateHtml === "function") {
      card.innerHTML = window.renderErrorStateHtml({
        title: "โหลดสรุปการตัดสินใจไม่สำเร็จ",
        desc: err.message,
        hideRetry: true,
      });
    } else {
      card.innerHTML = `<h2>📋 สรุปการตัดสินใจ</h2><span class="muted">โหลดไม่สำเร็จ: ${esc(err.message)}</span>`;
    }
  }
}

window.FPLTabs = window.FPLTabs || {};
window.FPLTabs.review = { load };
})();
