/* FPL ไร้อคติ — Rival analysis card in the mini-league tab (lazy-loaded via loadTabModule("rivals")).
 * Data: GET /api/league/{league_id}/rivals?team={team_id}&scope=near|top|all|above  (fpl_engine/rivals.py)
 * Exposes window.FPLTabs.rivals = { load }.
 */
(function () {
"use strict";

let reqSeq = 0;
const SCOPE_TH = { near: "อันดับใกล้คุณ ±5", top: "Top 10", all: "ทั้งหน้าแรก (≤25)", above: "อันดับสูงกว่าคุณ" };

const esc = (v) =>
  String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const signed = (n, d = 1) => {
  const v = Number(n || 0);
  return `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(v).toFixed(d)}`;
};
const cls = (n) => (n > 0.05 ? "gain-pos" : n < -0.05 ? "gain-neg" : "muted");
const pill = (p) => `<span class="pos-pill pos-${p.pos}">${esc(p.pos_name)}</span>`;
const nameOf = (p) => `${pill(p)} <strong>${esc(p.web_name)}</strong> <span class="muted">${esc(p.team_short)}</span>`;

function playerList(items, valueHtml, empty) {
  if (!items.length) return `<div class="muted">${empty}</div>`;
  return items
    .map((p) => `<div class="copy-diff-item"><span>${nameOf(p)}</span><span>${valueHtml(p)}</span></div>`)
    .join("");
}

function render(box, r) {
  const scopeTh = SCOPE_TH[r.scope] || r.scope;
  const vsAvg = r.expected_vs_average;
  const myRank = r.my_rank ? `อันดับคุณ #${r.my_rank}` : "คุณไม่อยู่ในหน้าแรกของลีก (เทียบกับ Top 10 แทน)";
  const skipped = r.skipped ? ` • ข้าม ${r.skipped} ทีมที่ดึงไม่ได้` : "";
  const chipNote = r.my_active_chip
    ? `<div class="rv-note">⚠️ GW${r.picks_gw} คุณใช้ชิป ${esc(r.my_active_chip)} ทีมที่ใช้เทียบอาจไม่ใช่ทีมถาวร</div>`
    : "";

  const capRows = (r.captain_options || [])
    .map(
      (c) => `
      <tr${c.is_my_captain ? ' class="rv-mine"' : ""}>
        <td>${nameOf(c)}${c.is_my_captain ? ' <span title="กัปตันปัจจุบันของคุณ">🎖️</span>' : ""}</td>
        <td class="num"><strong>${c.xpts.toFixed(1)}</strong></td>
        <td class="num">${c.captain_pct.toFixed(0)}%</td>
        <td class="num gain-pos">${signed(c.edge_if_captain)}</td>
        <td class="num ${c.exposure_if_not > 0.05 ? "gain-neg" : "muted"}">${c.exposure_if_not > 0.05 ? signed(-c.exposure_if_not) : "0.0"}</td>
      </tr>`
    )
    .join("");
  const rivalCaps =
    (r.rival_captains || []).map((c) => `<span class="rv-cap">${esc(c.web_name)} <strong>${c.pct.toFixed(0)}%</strong></span>`).join("") ||
    '<span class="muted">-</span>';

  const h2hList = r.head_to_head || [];
  const defaultChecked = new Set(
    [...h2hList]
      .sort((a, b) => Math.abs(Number(a.gap ?? 999)) - Math.abs(Number(b.gap ?? 999)))
      .slice(0, 3)
      .map((h) => Number(h.entry))
  );
  const h2hRows = h2hList
    .map((h) => {
      const theirs = (h.only_theirs || []).map((p) => esc(p.web_name)).join(", ") || "-";
      const mine = (h.only_mine || []).map((p) => esc(p.web_name)).join(", ") || "-";
      const cap = h.captain ? `${esc(h.captain.web_name)}${h.same_captain ? " ✓" : ""}` : "-";
      const chip = h.active_chip ? ` <span class="chip-badge" title="ชิปที่ใช้ GW${r.picks_gw}">${esc(h.active_chip)}</span>` : "";
      const usedTxt = Array.isArray(h.chips_used) && h.chips_used.length ? ` • ใช้แล้ว: ${h.chips_used.map(esc).join(", ")}` : "";
      const checked = defaultChecked.has(Number(h.entry)) ? " checked" : "";
      return `
      <tr>
        <td class="rv-chk-cell"><input type="checkbox" class="rv-multi-chk" data-rv-entry="${Number(h.entry)}" aria-label="เลือกเทียบ ${esc(h.entry_name)}"${checked} /></td>
        <td><strong>#${esc(h.rank)} ${esc(h.entry_name)}</strong>${chip}<div class="muted rv-sub">${esc(h.player_name)} • ${esc(h.total)} แต้ม</div>${h.chips_left ? `<div class="rv-sub" title="ชิปที่คู่แข่งยังเหลือ/ใช้ไป">${h.chips_left.length ? `🃏 เหลือ ${h.chips_left.map(esc).join(" ")}` : '<span class="muted">ใช้ชิปหมดแล้ว</span>'}${usedTxt}</div>` : ""}</td>
        <td class="num ${cls(h.gap ?? 0)}">${h.gap == null ? "-" : `<strong>${h.gap > 0 ? "+" : ""}${h.gap}</strong>${h.gap < 0 && h.gap_per_gw != null ? `<div class="muted rv-sub">${h.gap_per_gw}/GW</div>` : ""}`}</td>
        <td class="num ${cls(h.expected_diff)}"><strong>${signed(h.expected_diff)}</strong></td>
        <td class="num">${h.shared}/15</td>
        <td>${cap}</td>
        <td class="rv-sub"><span class="gain-pos">เรา:</span> ${mine}<br><span class="gain-neg">เขา:</span> ${theirs}</td>
      </tr>`;
    })
    .join("");

  const gwsLeft = Number(r.gws_left ?? r.gws_remaining ?? 0);
  const gwsChip = gwsLeft > 0 ? ` • เหลืออีก <strong>${gwsLeft} GW</strong>` : "";
  const tplTeam = r.template_team || [];
  const tplCov = r.template_coverage_pct ?? 0;
  const tplHtml = tplTeam.length
    ? `<details class="tr-accordion mt-12 rv-tpl-card">
        <summary>🧩 ทีม Template ของกลุ่มนี้ (EO สูงสุด 11 คน) • คุณมีตรง <strong>${Number(tplCov).toFixed(0)}%</strong></summary>
        <div class="mt-8 rv-tpl-grid">
          ${tplTeam.map((p) => `<div class="copy-diff-item"><span>${nameOf(p)}${p.my_multiplier > 0 ? " ✅" : p.in_my_team ? " (สำรอง)" : ""}</span><span class="num">EO <strong>${Number(p.eo_pct || 0).toFixed(0)}%</strong> • ${Number(p.xpts || 0).toFixed(1)}</span></div>`).join("")}
        </div>
      </details>`
    : "";

  const chipSummaryCounts = { WC: 0, FH: 0, BB: 0, TC: 0 };
  let chipsTracked = 0;
  h2hList.forEach((h) => {
    if (!Array.isArray(h.chips_left)) return;
    chipsTracked++;
    h.chips_left.forEach((c) => {
      const k = String(c).toUpperCase();
      if (k in chipSummaryCounts) chipSummaryCounts[k]++;
    });
  });
  const chipsTrackerHtml = chipsTracked
    ? `<div class="rv-chips-bar mt-8">
        <span class="muted rv-sub">🃏 คู่แข่งที่ยังเหลือชิป (${chipsTracked} ทีม):</span>
        ${Object.entries(chipSummaryCounts).map(([k, v]) => `<span class="rv-cap">${k} <strong>${v}</strong></span>`).join("")}
      </div>`
    : "";

  box.innerHTML = `
    <div class="row-between" style="gap:8px;align-items:flex-start;">
      <div>
        <h3 style="margin:0;">🎯 วิเคราะห์คู่แข่ง: ${esc(r.league_name)}</h3>
        <div class="muted rv-sub">เทียบกับ ${r.rival_count} ทีม (${scopeTh}) • ${myRank}${gwsChip}${skipped}</div>
      </div>
      <button type="button" class="btn btn-ghost btn-sm" data-rv-close>✕ ปิด</button>
    </div>
    <div class="rv-hero">
      <div>
        <div class="muted rv-sub">GW${r.next_gw} คาดว่าคุณจะทำแต้ม เทียบค่าเฉลี่ยคู่แข่งกลุ่มนี้</div>
        <div class="rv-big ${cls(vsAvg)}">${signed(vsAvg)} แต้ม</div>
      </div>
      <div class="muted rv-sub rv-explain">
        ใช้ทีมล่าสุดของทุกคน (GW${r.picks_gw}) กับ xPts ของ GW${r.next_gw} • นักเตะที่คู่แข่งมีเหมือนเรา ทำแต้มเท่าไรก็ไม่ขยับอันดับ
        ส่วนที่ขยับคือ (ตัวคูณของเรา − EO ในลีก) × xPts
      </div>
    </div>
    ${chipsTrackerHtml}
    ${chipNote}
    ${(r.live_threats || []).length ? `
      <div class="rv-live-box">
        <div class="rv-live-head"><strong>🔥 Rival Threat Alert (ผลกระทบคะแนนสด GW${esc(r.picks_gw)})</strong><span class="muted rv-sub">ตัวคูณเรา − EO คู่แข่ง × แต้มสด</span></div>
        <div class="rv-live-list">
          ${(r.live_threats || []).slice(0, 4).map((t) => {
            const sw = Number(t.live_swing || 0);
            return `<div class="rv-live-item">
              <span>${nameOf(t)} <span class="muted">EO ${Number(t.eo_pct || 0).toFixed(0)}% • ${esc(t.live_pts)} แต้ม</span></span>
              <strong class="num ${cls(sw)}">${signed(sw)}</strong>
            </div>`;
          }).join("")}
        </div>
      </div>` : ""}

    <h4 class="rv-h">🎖️ กัปตัน: คู่แข่งเลือกใคร</h4>
    <div class="rv-caps">${rivalCaps}</div>
    <div class="table-wrap mt-8">
      <table class="data-table compact">
        <thead><tr>
          <th>ตัวเลือกในทีมคุณ</th><th class="num">xPts</th><th class="num" title="สัดส่วนคู่แข่งที่ใช้เป็นกัปตัน">คู่แข่ง C</th>
          <th class="num" title="แต้มที่ได้เปรียบคู่แข่งที่ไม่ได้ใช้เขาเป็นกัปตัน">ได้เปรียบถ้าเลือก</th>
          <th class="num" title="แต้มที่เสียให้คู่แข่งที่ใช้เขาเป็นกัปตัน ถ้าคุณไม่เลือก">เสี่ยงถ้าไม่เลือก</th>
        </tr></thead>
        <tbody>${capRows || '<tr><td colspan="5" class="muted">ไม่มีข้อมูล</td></tr>'}</tbody>
      </table>
    </div>
    <div class="muted rv-sub mt-8">เรียงตาม xPts: ค่าคาดหวังสูงสุดคือตัวที่ควรเลือก ส่วน % คู่แข่งบอกแค่ว่าเสี่ยงหรือมีลุ้นแซงมากแค่ไหน</div>

    <div class="copy-diff-grid mt-12">
      <div class="copy-diff-col">
        <h4 style="color:var(--red)">⚠️ ตัวอันตราย: คู่แข่งมี แต่คุณไม่ได้ส่งลง</h4>
        ${playerList(r.threats || [], (p) => `EO ${p.eo_pct.toFixed(0)}% • <span class="gain-neg">${signed(p.swing)}</span>`, "ไม่มี — คุณมีตัวหลักครบ")}
      </div>
      <div class="copy-diff-col">
        <h4 style="color:var(--emerald)">🚀 ตัวทำแต้มแซง: คุณได้เปรียบตรงนี้</h4>
        ${playerList(r.differentials || [], (p) => `EO ${p.eo_pct.toFixed(0)}% • <span class="gain-pos">${signed(p.swing)}</span>`, "ไม่มี")}
      </div>
    </div>
    ${
      (r.shields || []).length
        ? `<div class="muted rv-sub mt-8">🛡️ มีเหมือนทุกคน (ไม่ขยับอันดับ): ${r.shields.map((p) => esc(p.web_name)).join(", ")}</div>`
        : ""
    }
    ${tplHtml}

    <h4 class="rv-h mt-12">⚔️ ตัวต่อตัว: GW${r.next_gw} คาดว่าจะได้/เสียกี่แต้ม</h4>
    <div class="table-wrap">
      <table class="data-table compact">
        <thead><tr><th>เทียบ</th><th>ทีม</th><th class="num" title="แต้มรวมที่คุณนำ (+) หรือตามหลัง (−) ทีมนี้ และต้องทำเพิ่มกี่แต้มต่อ GW ถึงไล่ทันภายในจบฤดูกาล">ห่าง</th><th class="num" title="แต้มที่คาดว่าคุณจะได้มากกว่า (+) หรือน้อยกว่า (−) ทีมนี้ใน GW ถัดไป">คาดการณ์</th><th class="num">เหมือน</th><th>กัปตัน</th><th>ตัวที่ต่างกัน</th></tr></thead>
        <tbody>${h2hRows || '<tr><td colspan="7" class="muted">ไม่มีคู่แข่งให้เทียบ</td></tr>'}</tbody>
      </table>
    </div>
    ${
      r.strategy_modes
        ? `<div class="rv-mode-switcher mt-12" role="tablist" aria-label="โหมดกลยุทธ์มินิลีก">
            <button type="button" class="rv-mode-btn is-active" data-rv-mode="protect">🛡️ รักษาอันดับ</button>
            <button type="button" class="rv-mode-btn" data-rv-mode="chase">🚀 ไล่แซง</button>
            <button type="button" class="rv-mode-btn" data-rv-mode="high_risk">🔥 เสี่ยงสูง</button>
          </div>
          <div id="rvModePanel" class="rv-mode-card mt-8"></div>`
        : ""
    }
    ${
      h2hList.length
        ? `<div class="rv-duel-box">
            <strong>⚔️ จำลองผลกระทบต่ออันดับ (เทียบหลายทีมพร้อมกัน • 3 GW ข้างหน้า)</strong>
            <div class="filter-row mt-8" style="flex-wrap:wrap;">
              <label style="font-size:12px;">เพิ่มความต่าง/GW (xPts จากกัปตัน/ย้ายตัว): <input id="rvDuelBoost" type="number" step="0.5" value="0" style="width:70px;" /></label>
              <button type="button" class="btn btn-primary btn-sm" id="rvDuelRunBtn">จำลองเทียบทีมที่เลือก</button>
            </div>
            <div id="rvDuelResult" class="muted rv-sub mt-8">ติ๊กเลือกคู่แข่งในตารางด้านบน (ค่าเริ่มต้น 3 ทีมที่ใกล้ที่สุด) แล้วกดจำลอง</div>
          </div>`
        : ""
    }`;

  const renderMode = (modeKey) => {
    const panel = box.querySelector("#rvModePanel");
    if (!panel || !r.strategy_modes) return;
    const meta = {
      protect: { title: "🛡️ โหมดรักษาอันดับ (EO สูง กันโดนแซง)", color: "var(--brand)", empty: "ไม่มีตัว EO สูงเข้าเกณฑ์" },
      chase: { title: "🚀 โหมดไล่แซง (EO ต่ำ <20% • xPts สูง)", color: "var(--cyan)", empty: "ไม่มีตัวฉีกเข้าเกณฑ์" },
      high_risk: { title: "🔥 โหมดเสี่ยงสูง (EO ต่ำ <12% • ลุ้นก้าวกระโดด)", color: "var(--amber, #f59e0b)", empty: "ไม่มีตัวเสี่ยงสูงเข้าเกณฑ์" },
    }[modeKey];
    const items = r.strategy_modes[modeKey] || [];
    panel.innerHTML = `<strong style="color:${meta.color};">${meta.title}</strong>
      <div class="mt-8">${playerList(items, (p) => `EO ${Number(p.eo_pct || 0).toFixed(0)}% • ${Number(p.xpts || 0).toFixed(1)} xPts${p.i_own ? " ✅" : ""}`, meta.empty)}</div>`;
    box.querySelectorAll("[data-rv-mode]").forEach((btn) => btn.classList.toggle("is-active", btn.dataset.rvMode === modeKey));
  };
  if (r.strategy_modes) {
    renderMode("protect");
    box.querySelectorAll("[data-rv-mode]").forEach((btn) => {
      btn.addEventListener("click", () => renderMode(btn.dataset.rvMode));
    });
  }

  box.querySelector("[data-rv-close]")?.addEventListener("click", () => box.classList.add("hidden"));
  box.querySelector("#rvDuelRunBtn")?.addEventListener("click", () => {
    const selectedIds = [...box.querySelectorAll(".rv-multi-chk:checked")].map((cb) => Number(cb.dataset.rvEntry));
    const targets = h2hList.filter((x) => selectedIds.includes(Number(x.entry)));
    const boost = Number(box.querySelector("#rvDuelBoost")?.value || 0);
    const out = box.querySelector("#rvDuelResult");
    if (!out) return;
    if (!targets.length) {
      out.innerHTML = "กรุณาติ๊กเลือกคู่แข่งอย่างน้อย 1 ทีมในตารางด้านบนครับ";
      return;
    }
    const sd3 = 18.0;
    const rowsHtml = targets
      .map((h) => {
        const gap = Number(h.gap || 0);
        const diffGw = Number(h.expected_diff || 0) + boost;
        const mu3 = diffGw * 3;
        const z = (gap + mu3) / sd3;
        const t = 1 / (1 + 0.2316419 * Math.abs(z));
        const d = 0.3989423 * Math.exp((-z * z) / 2);
        const pRaw = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
        const prob = (z >= 0 ? 1 - pRaw : pRaw) * 100;
        return `<div class="rv-duel-row">
          <span><strong>#${esc(h.rank)} ${esc(h.entry_name)}</strong> <span class="muted">(ห่าง ${gap >= 0 ? "+" : ""}${gap})</span></span>
          <span>3 GW: <strong class="${cls(mu3)}">${signed(mu3)}</strong> → <strong style="color:${prob >= 50 ? "var(--emerald)" : "var(--red)"};">${prob.toFixed(1)}%</strong></span>
        </div>`;
      })
      .join("");
    out.classList.remove("muted");
    out.innerHTML = rowsHtml;
  });
}

async function load() {
  const box = document.getElementById("rivalsBox");
  if (!box) return;
  const leagueId = Number(document.getElementById("leagueIdInput")?.value);
  const teamId = Number(state.teamId || 0); // `state` and `apiGet` are app.js globals
  if (!leagueId) return window.showFplToast?.("กรุณาเลือกลีกหรือกรอก League ID ก่อนครับ");
  if (!teamId) return window.showFplToast?.("กรุณาโหลดทีมของคุณก่อน (กรอก Team ID แล้วกดโหลด)");
  const scope = document.getElementById("rivalsScope")?.value || "near";
  const seq = ++reqSeq;
  box.classList.remove("hidden");
  box.innerHTML = `<span class="muted">⏳ กำลังดึงทีมคู่แข่งและคำนวณ EO... (ครั้งแรกอาจใช้เวลา 10–30 วินาที)</span>`;
  try {
    const url = `/api/league/${leagueId}/rivals?team=${teamId}&scope=${scope}&mw=${encodeURIComponent(getModelWeightsParam())}`;
    const r = typeof cachedApiGet === "function" ? await cachedApiGet(url, 5 * 60 * 1000) : await apiGet(url);
    if (seq !== reqSeq) return;
    render(box, r);
  } catch (err) {
    if (seq !== reqSeq) return;
    box.innerHTML = `<span class="gain-neg">❌ วิเคราะห์คู่แข่งไม่สำเร็จ: ${esc(err.message)}</span>`;
  }
}

window.FPLTabs = window.FPLTabs || {};
window.FPLTabs.rivals = { load };
})();
