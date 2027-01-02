/* FPL ไร้อคติ — Transfers tab: decision hero, plan options, replacement picker, multi-GW planner,
 * Transfer Sandbox and the Wildcard / Free Hit optimizer (lazy-loaded via loadTabModule("transfers")).
 * Data: GET /api/transfers/{team_id}, POST /api/simulate-transfers, POST /api/optimize-squad
 *
 * A classic script on purpose (no IIFE): it shares app.js globals (state, $, apiPost, renderPitchNodes...)
 * and its functions stay global, exactly as when this code lived inside app.js.
 * app.js preloads it when idle, on opening the tab, and before rendering a transfer plan.
 * Exposes window.FPLTabs.transfers = { renderTransfersTab, renderSandbox, syncWcModeUi, renderWcTags }.
 */

/* ==================== TAB 2: TRANSFERS & SANDBOX ==================== */

function renderPlanCardHtml(item, idx, nextGwLabel, horizon) {
  const p = item.plan;
  if (!p) {
    return `<div class="plan-card"><div class="plan-card-head"><h3>${item.title}</h3></div><p class="muted">ไม่มีดีลที่เข้าเงื่อนไข</p></div>`;
  }

  const swapsHtml =
    p.swaps && p.swaps.length
      ? p.swaps
          .map(
            (s) => `
          <div class="swap-line">
            <span>❌ <span class="pos-pill pos-${s.out.pos}">${s.out.pos_name || ""}</span> <strong>${escHtml(s.out.web_name)}</strong> <span class="muted">(${fmtCost(s.out.selling_cost)})</span> ${priceRiskBadge(s.out.id, "out")} ${lockBanBtn(s.out.id, "out")}</span>
            <span>➔</span>
            <span>✅ <span class="pos-pill pos-${s.in.pos}">${s.in.pos_name || ""}</span> <strong>${escHtml(s.in.web_name)}</strong> <span class="muted">(${fmtCost(s.in.now_cost)})</span> ${priceRiskBadge(s.in.id, "in")} ${lockBanBtn(s.in.id, "in")}</span>
          </div>`
          )
          .join("")
      : `<div class="swap-line"><span>ไม่เปลี่ยนตัวสัปดาห์นี้ ➔ GW ถัดไปมี <strong>${p.remaining_ft_next_gw} FT</strong></span></div>`;

  const lockedNote =
    p.locked_value_lost > 0 ? ` • เสียกำไรล็อก ${fmtCost(p.locked_value_lost)}` : "";
  const simBtn =
    p.swaps && p.swaps.length
      ? `<button class="btn btn-secondary btn-sm apply-plan-btn" data-plan-idx="${idx}">ลองดีลนี้</button>`
      : "";
  const hitNote = p.hit_cost > 0 ? ` (หัก -${p.hit_cost})` : "";

  return `
    <div class="plan-card ${item.cls || ""}">
      <div class="plan-card-head">
        <h3>${item.title}</h3>
        <span class="verdict-pill ${item.pillCls}">${item.shortBadge || p.hit_verdict_label}</span>
      </div>
      <div class="swap-list">${swapsHtml}</div>

      <div class="plan-footer">
        <div class="plan-summary" title="${horizon} GW${lockedNote ? lockedNote : ""}">
          ${fmtGain(p.net_horizon_gain)} xPts (${nextGwLabel}: ${fmtGain(p.next_gw_gain)}${hitNote}) •
          ITB <span style="color:var(--cyan)">${fmtCost(p.bank_after)}</span> •
          ${p.remaining_ft_next_gw} FT
        </div>
        ${simBtn}
      </div>
    </div>`;
}

/* ==================== PHASE 2: TRANSFER DECISION TOOLS (items 7-12) ==================== */

let trPriceMap = new Map();
let trPriceFetchTried = false;

function refreshTrPriceMap() {
  const list = window.FPLTabs?.price?.getCache?.() || (typeof priceWatchCache !== "undefined" && Array.isArray(priceWatchCache) ? priceWatchCache : []);
  trPriceMap = new Map(list.map((p) => [Number(p.id), p]));
}

// Item 11: price rise/fall risk badge. side "in" = candidate to buy, "out" = squad player to sell.
// Uses the same net-transfer heuristic as the Price Watch tab (priceRiskLevel). Low risk is not badged.
function priceRiskBadge(id, side) {
  const rec = trPriceMap.get(Number(id));
  if (!rec) return "";
  const net = Number(rec.net_transfers ?? 0);
  const riskFn = window.FPLTabs?.price?.riskLevel;
  if (typeof riskFn !== "function") return "";
  const level = riskFn(net, Number(rec.selected_by_percent || 0));
  if (level === "ต่ำ") return "";
  const rising = net > 0;
  let tip;
  if (side === "in") tip = rising ? "ซื้อก่อนราคาขึ้น" : "ราคาอาจลง — พิจารณารอซื้อ";
  else tip = rising ? "ราคาขึ้น: ถ้ายังไม่ขาย มูลค่าขายจะเพิ่มขึ้น" : "ราคาลง: มูลค่าขายจะลดลง — ขายก่อนราคาลง";
  const netStr = `${net > 0 ? "+" : ""}${net.toLocaleString("en-US")}`;
  return `<span class="price-badge ${rising ? "rise" : "fall"}" title="${tip} • net ${netStr} (ความเสี่ยง${level})">${rising ? "📈 ขึ้น" : "📉 ลง"} ${level}</span>`;
}

// Item 8: lock (OUT side: never propose selling) / ban (IN side: never propose buying) toggle
function lockBanBtn(id, side, long = false) {
  const n = Number(id);
  if (side === "out") {
    const on = state.trLocked.includes(n);
    const txt = on ? "🔒 ล็อกแล้ว" : long ? "🔒 ไม่ขายคนนี้" : "🔒 ล็อก";
    return `<button type="button" class="tr-lb-btn lock${on ? " is-on" : ""}" data-tr-lock="${n}" title="ล็อก: ไม่แนะนำให้ขายนักเตะนี้">${txt}</button>`;
  }
  const on = state.trBanned.includes(n);
  const txt = on ? "🚫 แบนแล้ว" : long ? "🚫 ไม่เอาคนนี้" : "🚫 แบน";
  return `<button type="button" class="tr-lb-btn ban${on ? " is-on" : ""}" data-tr-ban="${n}" title="แบน: ไม่แนะนำให้ซื้อนักเตะนี้">${txt}</button>`;
}

// A player is either locked (sell-blocked) or banned (buy-blocked), never both
function toggleTrLock(id) {
  if (state.trLocked.includes(id)) state.trLocked = state.trLocked.filter((x) => x !== id);
  else {
    state.trLocked = [...state.trLocked, id];
    state.trBanned = state.trBanned.filter((x) => x !== id);
  }
}

function toggleTrBan(id) {
  if (state.trBanned.includes(id)) state.trBanned = state.trBanned.filter((x) => x !== id);
  else {
    state.trBanned = [...state.trBanned, id];
    state.trLocked = state.trLocked.filter((x) => x !== id);
  }
}

function planPassesLocks(plan) {
  return (plan.swaps || []).every((s) => !state.trLocked.includes(Number(s.out.id)) && !state.trBanned.includes(Number(s.in.id)));
}

// All backend-computed deal plans (best free / -4 / -8 / -12 / top alternatives), de-duplicated and
// filtered by the lock/ban lists, sorted by net horizon gain. Roll FT has no swaps and is handled separately.
function trPlanPool(tr) {
  const raw = [tr.best_free_plan, tr.best_hit_plan, tr.hit_plans?.hit_8, tr.hit_plans?.hit_12, ...(tr.top_alternatives || [])];
  const seen = new Set();
  return raw
    .filter((p) => {
      if (!p?.swaps?.length || !planPassesLocks(p)) return false;
      const key = p.swaps.map((s) => `${s.out.id}>${s.in.id}`).sort().join("|");
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((a, b) => Number(b.net_horizon_gain) - Number(a.net_horizon_gain));
}

// Item 12 estimate: value of rolling the FT, on the same scale as "use the free deal now" so the two can be
// compared directly. Both paths are taken to the same end point one GW later:
//   roll: make the best -4 deal next GW with 2 FT → its gross gain minus this GW's share (the moves are late)
//   use:  make the free deal now, then the rest of that -4 deal next GW with the new FT (also a GW late)
// roll value = roll path − (use path − free deal) — i.e. what rolling is worth in "free deal" units.
// Approximate: next GW's best deals may differ. One extra FT removes only one -4; FPL max is 5 FT.
function rollFtValue(tr, pool) {
  if (Number(tr.available_ft) >= 5) return { value: 0, note: "มี FT เต็ม 5 ใบแล้ว — เก็บเพิ่มไม่ได้" };
  const free = pool.find((p) => p.hit_cost === 0) || null;
  const hit4 = pool.filter((p) => p.hit_cost === 4);
  const g = (p, k) => Number(p?.[k] || 0);
  const late = (p) => g(p, "gross_horizon_gain") - Math.max(0, g(p, "next_gw_gain")); // same deal, one GW later
  let value;
  let note;
  if (hit4.length) {
    const best = hit4.reduce((a, b) => (g(b, "gross_horizon_gain") > g(a, "gross_horizon_gain") ? b : a));
    const restLater = free ? Math.max(0, late(best) - late(free)) : 0; // what next GW's new FT still adds on the "use" path
    value = Math.max(0, late(best) - restLater);
    note = `ถ้าเก็บไว้ GW ถัดไปทำดีล ${best.num_transfers} ตัวได้ฟรี แต่ทุกดีลจะช้าไป 1 นัด`;
  } else if (free) {
    value = Math.max(0, late(free));
    note = "ถ้าเก็บไว้ จะได้ทำดีลเดิมช้าไป 1 นัด";
  } else {
    value = 0;
    note = "ไม่มีดีลที่ผ่านเงื่อนไข";
  }
  return { value, note };
}

// Item 12: Roll FT simulation — use a free transfer now vs save it for next GW
function renderRollSimBox(tr, pool, roll) {
  const box = $("#rollSimBox");
  if (!box) return;
  const free = pool.find((p) => p.hit_cost === 0) || null;
  const useNow = free ? Number(free.net_horizon_gain) : 0;
  const ftLeftNow = free ? free.remaining_ft_next_gw : tr.roll_ft_plan?.remaining_ft_next_gw ?? "-";
  const ftLeftRoll = tr.roll_ft_plan?.remaining_ft_next_gw ?? "-";
  const diff = roll.value - useNow;
  let verdict;
  if (useNow <= 0 && roll.value <= 0) verdict = "⚖️ ไม่มีดีลที่เพิ่มแต้ม — ดอง FT ได้โดยไม่เสียโอกาสสัปดาห์นี้";
  else if (diff > 0) verdict = `🏦 ดอง FT คุ้มกว่า (ประมาณการ +${diff.toFixed(1)} แต้ม)`;
  else verdict = `⚡ ใช้ FT ตอนนี้คุ้มกว่า (+${Math.abs(diff).toFixed(1)} แต้ม)`;
  box.innerHTML = `
    <div class="rs-head">
      <strong>🏦 Roll FT Simulation — เก็บ FT ไว้ GW ถัดไป</strong>
      <span class="muted">${roll.note}</span>
    </div>
    <div class="table-wrap">
      <table class="data-table compact tr-cmp-table">
        <thead><tr><th></th><th>ใช้ FT ตอนนี้${free ? "" : " (ไม่มีดีลฟรี)"}</th><th>ดอง FT ไว้ GW ถัดไป</th></tr></thead>
        <tbody>
          <tr><td>แต้มสุทธิ (GW นี้)</td><td>${fmtGain(useNow)}</td><td>${fmtGain(0)}</td></tr>
          <tr><td>FT คงเหลือหลังจบ GW นี้</td><td>${ftLeftNow} FT</td><td>${ftLeftRoll} FT</td></tr>
          <tr><td>ประมาณการค่า FT (GW ถัดไป)</td><td class="muted">-</td><td>${fmtGain(roll.value)}</td></tr>
          <tr><td><strong>รวมประมาณการ</strong></td><td><strong>${fmtGain(useNow)}</strong></td><td><strong>${fmtGain(roll.value)}</strong></td></tr>
        </tbody>
      </table>
    </div>
    <div class="rs-verdict">${verdict}</div>`;
}

// Item 9: replacement candidates for one chosen squad player, with "Affordable only" budget filter
function renderReplacementPanel(tr) {
  const box = $("#replacementBox");
  if (!box) return;
  const squad = tr.squad_table || [];
  if (!squad.length) {
    box.innerHTML = "";
    return;
  }
  if (!squad.some((p) => p.id === state.replOutId)) {
    state.replOutId = [...squad].sort((a, b) => a.horizon_xpts - b.horizon_xpts)[0].id;
  }
  const out = squad.find((p) => p.id === state.replOutId);
  const budget = Number(tr.bank) + Number(out.selling_cost);
  const squadIds = new Set(squad.map((p) => p.id));
  let cands = Object.values(tr.candidate_pool || {})
    .flat()
    .filter((c) => Number(c.pos) === Number(out.pos) && !squadIds.has(c.id) && !state.trBanned.includes(Number(c.id)));
  if (state.replAffordable) cands = cands.filter((c) => c.now_cost <= budget);
  cands = cands.sort((a, b) => b.horizon_xpts - a.horizon_xpts).slice(0, 8);

  const opts = [...squad]
    .sort((a, b) => a.pos - b.pos || a.web_name.localeCompare(b.web_name))
    .map((p) => `<option value="${p.id}" ${p.id === out.id ? "selected" : ""}>${escHtml(p.pos_name)} • ${escHtml(p.web_name)} (ขาย ${fmtCost(p.selling_cost)})</option>`)
    .join("");
  const rowsHtml = cands.length
    ? cands
        .map((c) => {
          const d = Number(c.horizon_xpts) - Number(out.horizon_xpts);
          const left = budget - c.now_cost;
          return `<tr>
            <td><span class="pos-pill pos-${c.pos}">${escHtml(c.pos_name)}</span> <strong>${escHtml(c.web_name)}</strong> <span class="muted">${escHtml(c.team_short)}</span> ${priceRiskBadge(c.id, "in")}</td>
            <td>${fmtCost(c.now_cost)}</td>
            <td class="${left < 0 ? "gain-neg" : "muted"}">${fmtCost(left)}</td>
            <td><strong>${Number(c.horizon_xpts).toFixed(1)}</strong></td>
            <td>${d >= 0 ? `<span class="gain-pos">+${d.toFixed(1)}</span>` : `<span class="gain-neg">${d.toFixed(1)}</span>`}</td>
            <td class="repl-actions">
              <button type="button" class="btn btn-primary btn-sm" data-repl-out="${out.id}" data-repl-sim-in="${c.id}">ลองดีลนี้</button>
              ${lockBanBtn(c.id, "in")}
            </td>
          </tr>`;
        })
        .join("")
    : `<tr><td colspan="6" class="muted">ไม่มีตัวแทนที่ผ่านเงื่อนไข${state.replAffordable ? " (ลองปิด Affordable only)" : ""}</td></tr>`;

  box.innerHTML = `
    <div class="repl-head">
      <strong>🔁 ตัวแทนแทนนักเตะที่เลือก (Replacement)</strong>
      <span class="muted">งบรวมถ้าขาย ${escHtml(out.web_name)}: ${fmtCost(budget)} (ITB ${fmtCost(tr.bank)} + ราคาขาย ${fmtCost(out.selling_cost)})</span>
    </div>
    <div class="repl-controls">
      <select id="replOutSelect" aria-label="เลือกนักเตะที่จะขาย">${opts}</select>
      <label class="checkbox-inline"><input type="checkbox" id="replAffordable" ${state.replAffordable ? "checked" : ""} /> Affordable only (งบพอซื้อ)</label>
      ${lockBanBtn(out.id, "out")}
      ${priceRiskBadge(out.id, "out")}
    </div>
    <div class="table-wrap">
      <table class="data-table compact">
        <thead><tr><th>ตัวแทน</th><th>ราคา</th><th>เงินเหลือ</th><th>xPts ${tr.horizon} GW</th><th>Δ vs ${escHtml(out.web_name)}</th><th></th></tr></thead>
        <tbody>${rowsHtml}</tbody>
      </table>
    </div>`;
}

// Lock/ban chips: click a chip to remove that entry (same toggle as the buttons)
function renderTrLockBar() {
  const bar = $("#trLockBar");
  if (!bar) return;
  if (!state.trLocked.length && !state.trBanned.length) {
    bar.classList.add("hidden");
    bar.innerHTML = "";
    return;
  }
  const nameOf = (id) => state.playersIndex.find((x) => Number(x.id) === id)?.web_name || `#${id}`;
  const chips = [
    ...state.trLocked.map((id) => `<button type="button" class="tr-lb-btn lock is-on" data-tr-lock="${id}" title="คลิกเพื่อเอาออกจากรายการล็อก">🔒 ${nameOf(id)} ×</button>`),
    ...state.trBanned.map((id) => `<button type="button" class="tr-lb-btn ban is-on" data-tr-ban="${id}" title="คลิกเพื่อเอาออกจากรายการแบน">🚫 ${nameOf(id)} ×</button>`),
  ].join("");
  bar.classList.remove("hidden");
  bar.innerHTML = `<span class="muted">Lock/Ban ที่ใช้กับคำแนะนำ:</span> ${chips} <button type="button" class="btn btn-ghost btn-sm" data-tr-clear="1">ล้างทั้งหมด</button>`;
}

function applyReplacementSim(outId, inId) {
  applyPlanToSandbox({ swaps: [{ out: { id: outId }, in: { id: inId } }] });
}

// Last GW of the season minus the next GW, +1 (how far "มองล่วงหน้า" can go)
// Three ways to play this GW, all scored by net xPts over the horizon (hits already deducted).
// Roll FT is an estimate: the gross gain of the best deal that currently needs a hit.
function trOptionList(tr, pool, roll) {
  const free = pool.find((p) => p.hit_cost === 0) || null;
  const hit = pool.find((p) => p.hit_cost > 0) || null;
  const nextFt = tr.roll_ft_plan?.remaining_ft_next_gw;
  return [
    { key: "free", label: free && free.ft_used > 1 ? `ใช้ ${free.ft_used} FT` : "ใช้ FT ฟรี", gain: free ? Number(free.net_horizon_gain) : null, plan: free, sub: free ? "ไม่เสียแต้ม" : "ไม่มีดีลที่ผ่านเงื่อนไข" },
    { key: "roll", label: "เก็บ FT", gain: Number(roll.value || 0), plan: null, sub: `GW ถัดไปมี ${nextFt ?? "-"} FT • มูลค่าคาดการณ์`, tip: `มูลค่าคาดการณ์ของการเก็บ FT: ${roll.note}` },
    { key: "hit", label: hit ? `ติดลบ -${hit.hit_cost}` : "ติดลบ", gain: hit ? Number(hit.net_horizon_gain) : null, plan: hit, sub: hit ? `สุทธิหลังหัก -${hit.hit_cost}${hit.hit_verdict === "WORTH_HIT" ? " • คุ้ม" : " • ไม่คุ้ม"}` : "ไม่มีดีลที่ผ่านเงื่อนไข" },
  ];
}

// Step 2: OUT card ➔ IN card per swap, with the budget difference on the arrow
function trMatchupHtml(plan) {
  return plan.swaps
    .map((s) => {
      const diff = Number(s.out.selling_cost || 0) - Number(s.in.now_cost || 0);
      const side = (p, cost, kind) => `
        <div class="trm-card trm-${kind}">
          <div class="trm-tag">${kind === "out" ? "ขายออก (OUT)" : "ซื้อเข้า (IN)"}</div>
          <div class="trm-name"><span class="pos-pill pos-${p.pos}">${p.pos_name || ""}</span> <strong>${escHtml(p.web_name)}</strong></div>
          <div class="trm-meta"><span class="trm-cost">${fmtCost(cost)}</span> ${priceRiskBadge(p.id, kind)}</div>
          <div class="trm-act">${lockBanBtn(p.id, kind, true)}</div>
        </div>`;
      return `
      <div class="trm-row">
        ${side(s.out, s.out.selling_cost, "out")}
        <div class="trm-arrow"><span>➔</span><small class="${diff < 0 ? "gain-neg" : "gain-pos"}">${diff < 0 ? "-" : "+"}${fmtCost(Math.abs(diff))}</small></div>
        ${side(s.in, s.in.now_cost, "in")}
      </div>`;
    })
    .join("");
}

function trInCalPills(inP) {
  if (!inP) return "";
  const pills = [];
  if (inP.p_60 != null && !Number.isNaN(Number(inP.p_60))) {
    const pct = Math.round(Number(inP.p_60) <= 1 ? Number(inP.p_60) * 100 : Number(inP.p_60));
    if (Number(inP.p_60) < 0.75) {
      pills.push(`<span class="cp-pill cp-pill-warn" title="เสี่ยงโรเตชัน (โอกาสลง 60+ นาที ${pct}%)">⚠️ 60m+ ${pct}%</span>`);
    } else {
      pills.push(`<span class="cp-pill" title="โอกาสลง 60+ นาที">60m+ ${pct}%</span>`);
    }
  }
  const p10 = inP.p_ge10 ?? inP.range?.p_ge10;
  if (p10 != null && Number(p10) >= 15) {
    pills.push(`<span class="cp-pill" title="โอกาสทำ 10+ แต้มใน GW ถัดไป">10+ ${Math.round(Number(p10))}%</span>`);
  }
  return pills.join(" ");
}

function trSwapLinesHtml(plan) {
  return plan.swaps
    .map(
      (s) => `
      <div class="tr-swap">
        <span class="tr-swap-out"><span class="pos-pill pos-${s.out.pos}">${s.out.pos_name || ""}</span> <strong>${escHtml(s.out.web_name)}</strong> <span class="muted">${fmtCost(s.out.selling_cost)}</span> ${priceRiskBadge(s.out.id, "out")} ${lockBanBtn(s.out.id, "out")}</span>
        <span class="tr-swap-arrow" aria-hidden="true">➔</span>
        <span class="tr-swap-in"><span class="pos-pill pos-${s.in.pos}">${s.in.pos_name || ""}</span> <strong>${escHtml(s.in.web_name)}</strong> <span class="muted">${fmtCost(s.in.now_cost)}</span> ${priceRiskBadge(s.in.id, "in")} ${trInCalPills(s.in)} ${lockBanBtn(s.in.id, "in")}</span>
      </div>`
    )
    .join("");
}

// U7: answer "should I transfer?" in one line; the cards below keep the full comparison
function renderTrVerdict(tr, opts, winner) {
  const el = $("#trVerdict");
  if (!el) return;
  const roll = opts.find((o) => o.key === "roll");
  const hz = `${tr.horizon} GW`;
  const names = (plan) => plan.swaps.map((s) => `${escHtml(s.out.web_name)} ➔ <strong>${escHtml(s.in.web_name)}</strong>`).join(", ");
  const margin = winner.plan && roll ? Number(winner.gain) - Number(roll.gain || 0) : 0;
  let cls = "is-no";
  let html;
  if (!winner.plan) {
    html = `🛑 <strong>ไม่ต้องย้าย GW นี้</strong> — เก็บ FT ไว้ดีกว่า (${winner.sub})`;
  } else if (margin < 1) {
    cls = "is-maybe";
    html = `🤔 <strong>ย้ายหรือเก็บ FT ก็ได้</strong> — ดีลที่ดีสุด ${names(winner.plan)} ได้มากกว่าเก็บ FT แค่ ${margin.toFixed(1)} แต้มใน ${hz}`;
  } else if (winner.key === "hit") {
    cls = "is-hit";
    html = `⚠️ <strong>ควรย้าย แม้ต้องติดลบ -${winner.plan.hit_cost}</strong>: ${names(winner.plan)} • สุทธิ +${Number(winner.gain).toFixed(1)} แต้มใน ${hz}`;
  } else {
    cls = "is-yes";
    html = `✅ <strong>ควรย้าย</strong>: ${names(winner.plan)} • +${Number(winner.gain).toFixed(1)} แต้มใน ${hz} ไม่เสียแต้ม`;
  }
  el.className = `tr-verdict ${cls}`;
  el.innerHTML = `<div>${html}</div><div class="muted tr-verdict-sub">เทียบทุกทางเลือกได้จากการ์ดด้านล่าง</div>`;
}

// Optimizer net_horizon_gain already subtracts hit_cost. Rolling is an estimate, not a second Hit.
function transferComparison(tr, plan, roll) {
  if (!plan || [plan.net_horizon_gain, plan.hit_cost, plan.bank_after, tr.available_ft, plan.ft_used, roll?.value]
    .some(v => v == null || !Number.isFinite(Number(v)))) return null;
  return {
    difference: Math.round((plan.net_horizon_gain - roll.value) * 100) / 100,
    ft: Math.max(0, tr.available_ft - plan.ft_used),
    risks: (plan.swaps || []).filter(s => s.in.p_60 != null && s.in.p_60 < .75)
      .map(s => `${s.in.web_name} ลงถึง 60 นาที ${Math.round(100*s.in.p_60)}%`)
  };
}
function decisionNote(tr, plan, roll) {
  const cmp = transferComparison(tr, plan, roll);
  if (!cmp) return '<p class="muted">ข้อมูลไม่พอสำหรับเทียบกับการเก็บ FT</p>';
  const gws = tr.gws || [];
  const period = gws.length ? `GW${Number(gws[0])}–${Number(gws.at(-1))}` : `${Number(tr.horizon)} GW`;
  return `<div class="decision-note">
    <strong class="${cmp.difference < 0 ? "gain-neg" : "gain-pos"}">${cmp.difference > 0 ? "ย้ายตอนนี้ดีกว่าเก็บ FT" : cmp.difference < 0 ? "เก็บ FT ดีกว่าย้าย" : "ทั้งสองทางใกล้เคียงกัน"} · ${Math.abs(cmp.difference).toFixed(2)} xPts</strong>
    <span>${period} · เหลือ ${cmp.ft} FT หลังย้าย · ${fmtCost(plan.bank_after)}${cmp.risks.length ? " · " + escHtml(cmp.risks.join(" • ")) : ""}</span>
    <details><summary>ดูวิธีคิด</summary><p>เทียบทีมเดิม ${fmtGain(plan.net_horizon_gain)} xPts หลังหัก Hit ${Number(plan.hit_cost)} แต้มแล้ว ลบมูลค่าเก็บ FT โดยประมาณ ${fmtGain(roll.value)} xPts รวมแต้มกัปตัน ×2 ตามแผนปกติ ไม่รวมผลชิป</p><p>${escHtml(roll.note)}</p></details>
  </div>`;
}
// P0.3 Transfer Decision Engine: strategy-profile pills + the full decision matrix table.
// Renders only when the backend supplies decision_matrix (and is non-empty).
function renderDecisionMatrixHtml(tr) {
  if (!Array.isArray(tr.decision_matrix) || !tr.decision_matrix.length) return "";
  const profiles = tr.strategy_profiles || {};
  const profileOrder = ["safe", "balanced", "aggressive"];
  const pills = profileOrder
    .map((k) => {
      const pr = profiles[k];
      if (!pr) return "";
      const hasSwaps = Array.isArray(pr.plan?.swaps) && pr.plan.swaps.length > 0;
      return `
        <div class="tr-dm-profile tr-dm-profile-${k}">
          <div class="tr-dm-profile-top">
            <span class="tr-dm-profile-label">${escHtml(pr.label_th)}</span>
            <span class="tr-dm-profile-gain">${fmtGain(pr.net_gain_vs_roll)}</span>
          </div>
          <div class="tr-dm-profile-reason">${escHtml(pr.reason_th || "")}</div>
          ${hasSwaps ? `<button type="button" class="btn btn-secondary btn-sm tr-dm-profile-sim" data-dm-profile="${k}">🛠️ ลองใน Sandbox</button>` : ""}
        </div>`;
    })
    .join("");

  const horizonCols = [1, 3, 5, 8];
  const rows = tr.decision_matrix
    .map((row) => {
      const plan = row.plan;
      const badge = row.is_recommended ? ` <span class="tr-dm-badge">แนะนำ</span>` : "";
      const hzCells = horizonCols
        .map((k) => {
          const cell = plan?.horizon_xpts_map?.[String(k)];
          if (!cell) return `<td class="muted">–</td>`;
          const ng = Number(cell.net_gain || 0);
          const ngCls = ng > 0 ? "gain-pos" : ng < 0 ? "gain-neg" : "muted";
          const short = Number(cell.gws) < k ? ` <small class="muted">(${cell.gws} GW)</small>` : "";
          return `<td><strong>${Number(cell.xpts).toFixed(1)}</strong> <small class="${ngCls}">${ng > 0 ? "+" : ""}${ng.toFixed(1)}</small>${short}</td>`;
        })
        .join("");

      let netCell = `<td class="muted">–</td>`;
      let ftCell = `<td class="muted">–</td>`;
      let hbCell = `<td class="muted">–</td>`;
      let rotCell = `<td class="muted">–</td>`;
      let budgetCell = `<td class="muted">–</td>`;
      if (plan) {
        const nvr = row.net_gain_vs_roll != null ? Number(row.net_gain_vs_roll) : null;
        netCell = `<td><strong>${fmtGain(plan.net_horizon_gain)}</strong>${nvr != null ? `<small class="compare-hold">${fmtGain(nvr)} vs Roll FT</small>` : ""}</td>`;
        ftCell = `<td><strong>${plan.ft_used} FT</strong>${Number(plan.ft_value_cost) > 0 ? ` <small class="muted">(${Number(plan.ft_value_cost).toFixed(1)})</small>` : ""}</td>`;
        const hb = plan.hit_breakeven_gws;
        hbCell = `<td>${hb === 0 ? "0" : hb == null ? "ไม่คุ้มในระยะ" : `GW${hb}`}</td>`;
        rotCell = `<td>${escHtml(plan.rotation_risk?.label_th || "–")}</td>`;
        budgetCell = `<td>${escHtml(plan.budget_flex?.label_th || "–")}</td>`;
      }
      const reason = row.reason_th || plan?.reason_th || "";
      return `<tr class="${row.is_recommended ? "is-recommended" : ""}">
        <td>${escHtml(row.label_th)}${badge}</td>
        ${hzCells}
        ${netCell}
        ${ftCell}
        ${hbCell}
        ${rotCell}
        ${budgetCell}
        <td>${escHtml(reason)}</td>
      </tr>`;
    })
    .join("");

  return `
    <div class="tr-dm">
      <div class="tr-dm-head">
        <strong>🧭 Transfer Decision Engine</strong>
        <span class="muted">เทียบทุกกลยุทธ์กับมูลค่าการเก็บ FT • แถบเขียว = แนะนำ</span>
      </div>
      <div class="tr-dm-profiles">${pills}</div>
      <div class="table-wrap">
        <table class="data-table compact tr-dm-table">
          <thead>
            <tr>
              <th>แผน</th>
              <th>1 GW</th><th>3 GW</th><th>5 GW</th><th>8 GW</th>
              <th>Net Gain</th>
              <th>มูลค่า FT</th>
              <th>คุ้มทุน Hit</th>
              <th>ความเสี่ยงโรเตชั่น</th>
              <th>งบประมาณเหลือ</th>
              <th>เหตุผล</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    </div>`;
}

// The decision engine lives in its own container injected after the #trHero card (no index.html edit needed).
function trDecisionMatrixBox() {
  let box = $("#trDecisionMatrix");
  if (!box) {
    box = document.createElement("div");
    box.id = "trDecisionMatrix";
    box.className = "card mt-12";
    $("#trHero")?.after(box);
  }
  return box;
}

function renderDecisionMatrix(tr) {
  const box = trDecisionMatrixBox();
  if (!box) return;
  box.innerHTML = renderDecisionMatrixHtml(tr);
  box.classList.toggle("hidden", !box.innerHTML);
  box.querySelectorAll(".tr-dm-profile-sim").forEach((btn) => {
    btn.addEventListener("click", () => {
      const pr = tr.strategy_profiles?.[btn.dataset.dmProfile];
      if (pr?.plan) applyPlanToSandbox(pr.plan);
    });
  });
}

function renderTrDecision(tr, pool, roll, nextGwLabel) {
  const hero = $("#trHero");
  const box = $("#trOptions");
  if (!hero || !box) return;
  const opts = trOptionList(tr, pool, roll);
  const scored = opts.filter((o) => o.gain !== null);
  const best = scored.length ? Math.max(...scored.map((o) => o.gain)) : 0;
  const winner = scored.find((o) => o.gain === best) || opts[1];
  state.trWinner = { key: winner.key, label: winner.label, gain: winner.gain, plan: winner.plan, sub: winner.sub };
  renderTrVerdict(tr, opts, winner);
  let cur = opts.find((o) => o.key === state.trOption && o.gain !== null) || winner;
  state.trHeroPlan = cur.plan;

  const metric = (label, value, cls = "") => `<div class="tr-metric"><span>${label}</span><strong class="${cls}">${value}</strong></div>`;
  const gainCls = (v) => (v > 0 ? "gain-pos" : v < 0 ? "gain-neg" : "");
  let title;
  let body;
  let metrics;
  if (cur.key === "roll") {
    title = "เก็บ FT ไว้ GW ถัดไป";
    body = `<p class="muted tr-hero-note">ไม่เปลี่ยนตัวสัปดาห์นี้ • ${roll.note}</p>`;
    metrics = [
      metric(`มูลค่า FT ที่เก็บ (ประมาณ)`, fmtGain(cur.gain), gainCls(cur.gain)),
      metric(nextGwLabel, fmtGain(0)),
      metric("เงินเหลือ", fmtCost(tr.bank)),
      metric("FT GW ถัดไป", `${tr.roll_ft_plan?.remaining_ft_next_gw ?? "-"}`),
    ];
  } else {
    const p = cur.plan;
    const n = p.swaps.length;
    title = n === 1 ? `${cur.label}: ${escHtml(p.swaps[0].out.web_name)} ➔ ${escHtml(p.swaps[0].in.web_name)}` : `${cur.label}: เปลี่ยน ${n} ตัว`;
    body = `<div class="trm-list">${trMatchupHtml(p)}</div>`;
    metrics = [
      metric(`สุทธิ ${tr.horizon} GW${p.hit_cost ? ` (หัก -${p.hit_cost})` : ""}`, fmtGain(p.net_horizon_gain), gainCls(Number(p.net_horizon_gain))),
      metric(nextGwLabel, fmtGain(p.next_gw_gain), gainCls(Number(p.next_gw_gain))),
      metric("เงินหลังซื้อ", fmtCost(p.bank_after)),
      metric("FT GW ถัดไป", `${p.remaining_ft_next_gw}`),
    ];
  }
  const isWin = cur === winner;

  // Step 3: next-best deals of the same strategy (ranks 2-5)
  const sameKind = cur.key === "free" ? (p) => p.hit_cost === 0 : cur.key === "hit" ? (p) => p.hit_cost > 0 : () => false;
  const alts = pool.filter((p) => sameKind(p) && p !== cur.plan).slice(0, 4);
  state.trAltDeals = alts;
  const altHtml = alts.length
    ? `<div class="tr-alts">
        <div class="tr-alts-head">ดีลทางเลือกอื่น <span class="muted">(อันดับ 2–${alts.length + 1} ของ “${cur.label}”)</span></div>
        ${alts
          .map(
            (p, i) => `<div class="tr-alt-row">
              <span class="tr-alt-rank">#${i + 2}</span>
              <span class="tr-alt-deal">${p.swaps.map((s) => `${escHtml(s.out.web_name)} <span class="muted">➔</span> <strong>${escHtml(s.in.web_name)}</strong>`).join("<br>")}</span>
              <span class="tr-alt-gain ${gainCls(Number(p.net_horizon_gain))}">${fmtGain(p.net_horizon_gain)}</span>
              <button type="button" class="btn btn-ghost btn-sm" data-tr-alt-sim="${i}">ลองใน Sandbox</button>
            </div>`
          )
          .join("")}
      </div>`
    : "";

  hero.innerHTML = `
    <div class="tr-hero-label">${isWin ? "✅ คำแนะนำสัปดาห์นี้" : "👀 ตัวเลือกที่กำลังดู"} <span class="muted">• มองล่วงหน้า ${tr.horizon} GW</span>${isWin ? "" : ` <button type="button" class="btn btn-ghost btn-sm" data-tr-opt="${winner.key}">กลับไปดูตัวที่แนะนำ</button>`}</div>
    <h2 class="tr-hero-title">${title}</h2>
    ${body}
    ${cur.plan ? decisionNote(tr, cur.plan, roll) : (pool.length ? decisionNote(tr, pool[0], roll) : '<p class="muted">ไม่มีดีลที่ผ่านเงื่อนไข ลองปรับตัวล็อก งบ หรือรายชื่อที่ตัดออก</p>')}
    <div class="tr-hero-foot">
      <div class="tr-metrics">${metrics.join("")}</div>
      ${cur.plan ? `<button type="button" class="btn btn-primary tr-hero-cta" data-tr-hero-sim="1">🛠️ ลองดีลนี้ใน Sandbox</button>` : ""}
    </div>
    ${altHtml}`;

  box.innerHTML = opts
    .map((o) => {
      const cls = ["tr-opt", o === winner ? "is-winner" : "", o === cur ? "is-selected" : "", o.gain === null ? "is-empty" : ""].join(" ");
      return `<button type="button" class="${cls}" data-tr-opt="${o.key}" aria-pressed="${o === cur}" ${o.gain === null ? "disabled" : ""}>
        <span class="tr-opt-label">${o.label}${o === winner ? ' <span class="tr-opt-best">ดีที่สุด</span>' : ""}${o.tip ? ` <span class="li-info" title="${o.tip}">i</span>` : ""}</span>
        <strong class="tr-opt-gain ${o.gain === null ? "" : gainCls(o.gain)}">${o.gain === null ? "–" : fmtGain(o.gain)}</strong>
        <span class="tr-opt-sub">${o.sub}</span>
      </button>`;
    })
    .join("");

  renderDecisionMatrix(tr);
}

async function resetAppliedSim() {
  state.appliedSim = [];
  state.sandboxSwaps = [];
  state.sandboxSimStatus = null;
  $("#sandboxSimResult")?.classList.add("hidden");
  showQuickToast("รีเซ็ตทีมจำลองแล้ว • กลับไปใช้ทีมจริง");
  try {
    showLoading("กำลังคำนวณแผนจากทีมจริง...");
    if (state.teamId) await loadTeam(state.teamId, false, false, true);
    if (state.teamId && !state.transferData) await fetchTransfers(state.teamId);
  } catch (e) {
    showError(`รีเซ็ตไม่สำเร็จ: ${e.message}`);
  } finally {
    hideLoading();
  }
}

function sandboxSimKey() {
  return `${state.teamId}|${JSON.stringify(state.sandboxSwaps || [])}`;
}

function refreshTrStatus() {
  const tr = state.transferData;
  if (!tr) return;
  const nextGw = tr.gws?.[0] || state.overview?.gw_ctx?.next_gw || "";
  renderTrStatus(tr, nextGw ? `GW${nextGw}` : "GW ถัดไป");
}

function renderTrStatus(tr, nextGwLabel) {
  const el = $("#trStats");
  if (!el) return;
  // After a sandbox simulation the line shows the post-deal FT/bank/XI (cleared when the deals change)
  const sim = state.sandboxSimStatus && state.sandboxSimStatus.key === sandboxSimKey() ? state.sandboxSimStatus : null;
  const applied = (tr.sim_applied || []).length;
  const simTag = applied
    ? `<i>•</i><span class="tr-sim-tag">🧪 รวมดีลจำลอง ${applied} ดีล${tr.sim_hit ? ` <span class="gain-neg">(-${tr.sim_hit})</span>` : ""}</span> <button id="trSimResetBtn" class="btn btn-secondary btn-sm" type="button" title="ล้างดีลจำลองทั้งหมด กลับไปใช้ทีมจริง">↺ รีเซ็ตจำลอง</button>`
    : "";
  el.innerHTML = (sim
    ? `<span title="หลังคำนวณผลจำลอง (เดิม ${tr.available_ft} FT)"><b>FT</b> ${sim.ft}${sim.hit ? ` <span class="gain-neg">(-${sim.hit})</span>` : ""}</span><i>•</i><span title="เดิม ${fmtCost(tr.bank)}">เงินเหลือ <b>${fmtCost(sim.bank)}</b></span><i>•</i><span>ทีมใหม่ ${nextGwLabel}: <b>${sim.xi.toFixed(1)}</b> <span class="muted">(เดิม ${tr.baseline.next_gw_xpts.toFixed(1)})</span></span><i>•</i><span class="muted">🧪 หลังจำลอง ${sim.n} ดีล</span>`
    : `<span><b>FT</b> ${tr.available_ft}</span><i>•</i><span>เงินเหลือ <b>${fmtCost(tr.bank)}</b></span><i>•</i><span>ฐานทีม ${nextGwLabel}: <b>${tr.baseline.next_gw_xpts.toFixed(1)}</b> / ${tr.horizon} GW: <b>${tr.baseline.horizon_xpts.toFixed(1)}</b></span>`) + simTag;
  $("#trSimResetBtn")?.addEventListener("click", resetAppliedSim);
  const hz = $("#horizonInput");
  if (hz) {
    hz.max = String(horizonMax());
    if (document.activeElement !== hz) hz.value = String(state.horizon);
  }
  $$(".tr-hz-seg [data-hz]").forEach((b) => b.classList.toggle("is-active", Number(b.dataset.hz) === Number(state.horizon)));
}

let trHistoryShowAll = false;

function renderTrHistory() {
  const box = $("#trHistory");
  if (!box) return;
  const list = state.teamData?.manager?.transfer_history || [];
  if (!list.length) {
    if (typeof window.renderEmptyStateHtml === "function") {
      box.innerHTML = window.renderEmptyStateHtml({ icon: '📜', title: 'ยังไม่มีประวัติการเปลี่ยนตัวในฤดูกาลนี้' });
    } else {
      box.innerHTML = `<span class="muted">ยังไม่มีประวัติการเปลี่ยนตัวในฤดูกาลนี้</span>`;
    }
    return;
  }
  const shown = trHistoryShowAll ? list : list.slice(0, 8);
  const toggleBtn =
    list.length > 8
      ? `<button type="button" id="trHistoryToggleBtn" class="btn btn-ghost btn-sm" style="margin-top:8px;">${trHistoryShowAll ? "ย่อเหลือ 8 รายการล่าสุด" : `ดูทั้งหมด (${list.length} รายการ)`}</button>`
      : "";
  box.innerHTML = `<div class="sandbox-header">
      <h3>📜 เปลี่ยนตัวล่าสุด</h3>
      <span class="ui-page-sub">แสดง ${shown.length} / ${list.length} รายการ (ใหม่สุดอยู่บน)</span>
    </div>
    <div class="tr-history">${shown
      .map((t) => `<div class="swap-line"><span class="muted">GW${t.gw}</span><span>${t.out_name} ➔ <strong>${t.in_name}</strong></span></div>`)
      .join("")}</div>
    ${toggleBtn}`;
  $("#trHistoryToggleBtn")?.addEventListener("click", () => {
    trHistoryShowAll = !trHistoryShowAll;
    renderTrHistory();
  });
}

function rerenderTransfers() {
  if (state.transferData) renderTransfersTab(state.transferData);
}

function renderTransfersTab(tr = state.transferData) {
  if (!tr) return;
  $("#transfersEmptyState").classList.add("hidden");
  $("#transfersContent").classList.remove("hidden");

  const nextGw = tr.gws?.[0] || state.overview?.gw_ctx?.next_gw || "";
  const nextGwLabel = nextGw ? `GW${nextGw}` : "GW ถัดไป";
  const altTh = $("#altNextGwTh");
  if (altTh) altTh.textContent = nextGwLabel;

  if (state.trOptionData !== tr) {
    // new calculation → show the recommended option again
    state.trOptionData = tr;
    state.trOption = null;
  }
  renderTrStatus(tr, nextGwLabel);
  renderTrHistory();

  // Phase 2 (item 8): every deal is drawn from the lock/ban-filtered pool
  refreshTrPriceMap();
  const hasPriceCache = (window.FPLTabs?.price?.getCache?.() || []).length > 0;
  if (!hasPriceCache && !trPriceFetchTried && typeof loadPriceWatch === "function") {
    // Net-transfer data for the rise/fall badges comes from the Price Watch feed; fetch once, then re-render
    trPriceFetchTried = true;
    loadPriceWatch().then(() => rerenderTransfers()).catch(() => {});
  }
  const pool = trPlanPool(tr);
  const rollInfo = rollFtValue(tr, pool);
  renderTrLockBar();
  renderTrDecision(tr, pool, rollInfo, nextGwLabel);
  renderRollSimBox(tr, pool, rollInfo);

  // Top alternatives table
  const altBody = $("#altPlansTable tbody");
  const altList = pool.slice(0, 12);
  altBody.innerHTML = altList
    .map((p, idx) => {
      const dealStr = p.swaps
        .map(
          (s) =>
            `<span class="tr-deal-pair"><strong>${escHtml(s.out.web_name)}</strong> ${priceRiskBadge(s.out.id, "out")} ${lockBanBtn(s.out.id, "out")} ➔ <strong>${escHtml(s.in.web_name)}</strong> ${priceRiskBadge(s.in.id, "in")} ${lockBanBtn(s.in.id, "in")}</span>`
        )
        .join("");
      const hitStr = p.hit_cost > 0 ? `<span class="gain-neg">-${p.hit_cost}</span>` : `${p.ft_used} FT`;
      return `
        <tr>
          <td><strong>${dealStr}</strong></td>
          <td>${hitStr}</td>
          <td>${fmtCost(p.bank_after)}</td>
          <td>${fmtGain(p.next_gw_gain)}</td>
          <td><strong>${fmtGain(p.net_horizon_gain)}</strong><small class="compare-hold">${transferComparison(tr,p,rollInfo) ? fmtGain(transferComparison(tr,p,rollInfo).difference) + " เทียบเก็บ FT" : "–"}</small></td>
          <td><button class="btn btn-ghost btn-sm alt-sim-btn" data-alt-idx="${idx}">ลองดีลนี้</button></td>
        </tr>`;
    })
    .join("") || `<tr><td colspan="6" class="muted">ไม่มีดีลที่ผ่านเงื่อนไข Lock/Ban</td></tr>`;

  $$(".alt-sim-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const p = altList[Number(btn.dataset.altIdx)];
      if (p) applyPlanToSandbox(p);
    });
  });

  renderReplacementPanel(tr);
  renderSandbox();
  renderMultiGwJointOptimizer();
  renderMultiGwPlanner();
  if ($("#tr-sub-plan.active") && state.teamId && (!mgwJoint.data || mgwJoint.teamId !== state.teamId) && !mgwJoint.loading) {
    fetchMultiGwJointPlan(state.teamId);
  }

  // P0.1 integration: notify the pitch (smart-manager markers) after transfer data is refreshed.
  if (typeof window.FPLTabs?.pitch?.refreshSmartManager === "function") {
    try { window.FPLTabs.pitch.refreshSmartManager(); } catch {}
  }
  if ($("#tr-sub-mgw")?.classList.contains("active")) renderMgwEvalPanel();
}

function captureSandbox() {
  return JSON.parse(JSON.stringify({
    id: state.teamId, lineup: state.teamData.lineup, formation: state.pitchFormation,
    ft: $("#ftOverrideInput").value, bank: $("#bankOverrideInput").value,
    locked: state.trLocked, banned: state.trBanned, sim: state.appliedSim,
    transfers: state.transferData, selection: state.trOption
  }));
}
function undoSandbox() {
  const old = state.sandboxUndo;
  if (!old || old.id !== state.teamId || state.pendingTeamId) return;
  ++simSeq;
  ++transferSeq;
  setTransfersPending(false);
  state.teamData.lineup = old.lineup;
  state.pitchFormation = old.formation;
  $("#ftOverrideInput").value = old.ft;
  $("#bankOverrideInput").value = old.bank;
  Object.assign(state, {trLocked:old.locked, trBanned:old.banned, appliedSim:old.sim, sandboxUndo:null,
    sandboxSwaps:[], sandboxOutIds:[], sandboxSimStatus:null, transferData:old.transfers,
    trOption:old.selection, trOptionData:old.transfers});
  $("#sandboxSimResult")?.classList.add("hidden");
  $("#undoSandboxBtn")?.classList.add("hidden");
  renderPitchTab(state.teamData);
  if (state.transferData) renderTransfersTab();
  updateSimBadge();
  showQuickToast("คืนแผน งบ และ FT ก่อนจำลองแล้ว");
}
function applyPlanToSandbox(plan) {
  activateSubTab("data-tr-sub", "sandbox", "tr-sub-");
  state.sandboxOutIds = plan.swaps.map((s) => s.out.id);
  state.sandboxSwaps = plan.swaps.map((s) => ({ out_id: s.out.id, in_id: s.in.id }));
  renderSandbox();
  runSandboxSimulation();
  $("#sandboxBanner")?.scrollIntoView({ behavior: "smooth", block: "center" });
}

// Sandbox rule check + one-click repair (budget, 3-per-club, same-position swaps).
// Shared by the banner and by "Load into Sandbox" so a plan can never land in an illegal state.
function sandboxSnapshot(swaps) {
  const tr = state.transferData;
  const empty = { valid: true, bank: 0, overClubIds: [], clubCounts: {}, numTrades: 0, sell: 0, buy: 0 };
  if (!tr?.squad_table) return empty;
  const list = Array.isArray(swaps) ? swaps : [];
  const idxMap = new Map(state.playersIndex.map((p) => [Number(p.id), p]));
  const squadById = new Map(tr.squad_table.map((p) => [Number(p.id), p]));
  const outSet = new Set(list.map((s) => Number(s.out_id)));
  let sell = 0;
  let buy = 0;
  list.forEach((s) => {
    sell += Number(squadById.get(Number(s.out_id))?.selling_cost || 0);
    buy += Number(idxMap.get(Number(s.in_id))?.now_cost || 0);
  });
  const clubCounts = {};
  tr.squad_table.forEach((p) => {
    if (outSet.has(Number(p.id))) return;
    clubCounts[p.team_id] = (clubCounts[p.team_id] || 0) + 1;
  });
  list.forEach((s) => {
    const inP = idxMap.get(Number(s.in_id));
    if (inP) clubCounts[inP.team_id] = (clubCounts[inP.team_id] || 0) + 1;
  });
  const overClubIds = Object.keys(clubCounts)
    .filter((id) => clubCounts[id] > 3)
    .map(Number);
  const bank = Number(tr.bank || 0) + sell - buy;
  return { valid: bank >= 0 && overClubIds.length === 0, bank, overClubIds, clubCounts, numTrades: list.length, sell, buy };
}

// Greedy repair: break the offending club / overspend by swapping the weakest incoming
// player for the best legal + affordable alternative in the same position; drop it if none.
function repairSandboxSwaps(swaps) {
  const tr = state.transferData;
  if (!tr?.squad_table) return { swaps: [], replaced: 0, dropped: 0, valid: false };
  const idxMap = new Map(state.playersIndex.map((p) => [Number(p.id), p]));
  const squadById = new Map(tr.squad_table.map((p) => [Number(p.id), p]));
  const squadIds = new Set(tr.squad_table.map((p) => Number(p.id)));
  let cur = (Array.isArray(swaps) ? swaps : []).map((s) => ({ out_id: Number(s.out_id), in_id: Number(s.in_id) }));
  const gainOf = (s) =>
    Number(idxMap.get(Number(s.in_id))?.horizon_xpts || 0) - Number(squadById.get(Number(s.out_id))?.horizon_xpts || 0);
  let replaced = 0;
  let dropped = 0;

  for (let guard = 0; guard < 40; guard++) {
    const snap = sandboxSnapshot(cur);
    if (snap.valid) break;
    let target = null;
    if (snap.overClubIds.length) {
      const worst = [...snap.overClubIds].sort((a, b) => (snap.clubCounts[b] || 0) - (snap.clubCounts[a] || 0))[0];
      const inWorst = cur.filter((s) => Number(idxMap.get(Number(s.in_id))?.team_id) === worst);
      target = (inWorst.length ? [...inWorst].sort((a, b) => gainOf(a) - gainOf(b))[0] : null);
    }
    if (!target) target = [...cur].sort((a, b) => gainOf(a) - gainOf(b))[0] || null;
    if (!target) break;

    const outP = squadById.get(Number(target.out_id));
    if (!outP) {
      cur = cur.filter((s) => s !== target);
      dropped++;
      continue;
    }
    const rest = cur.filter((s) => s !== target);
    const restSnap = sandboxSnapshot(rest);
    // Removing the target gives back its sale money too.
    const budgetForIn = restSnap.bank + Number(outP.selling_cost || 0);
    const clubsForIn = { ...restSnap.clubCounts };
    clubsForIn[outP.team_id] = (clubsForIn[outP.team_id] || 0) + 1;
    const taken = new Set([...squadIds, ...cur.map((s) => Number(s.in_id))]);

    const candidate = state.playersIndex
      .filter((p) => Number(p.pos) === Number(outP.pos))
      .filter((p) => !taken.has(Number(p.id)))
      .filter((p) => !(state.trBanned || []).includes(Number(p.id)))
      .filter((p) => Number(p.now_cost || 0) <= budgetForIn)
      .filter((p) => (clubsForIn[Number(p.team_id)] || 0) < 3)
      .sort((a, b) => Number(b.horizon_xpts || 0) - Number(a.horizon_xpts || 0))[0];

    if (candidate) {
      cur = cur.map((s) => (s === target ? { out_id: target.out_id, in_id: Number(candidate.id) } : s));
      replaced++;
    } else {
      cur = rest;
      dropped++;
    }
  }

  return { swaps: cur, replaced, dropped, valid: sandboxSnapshot(cur).valid };
}

function fixSandboxRules() {
  if (!state.transferData) return;
  const before = sandboxSnapshot(state.sandboxSwaps);
  if (before.valid) {
    showQuickToast("Sandbox ถูกกติกาอยู่แล้ว ไม่ต้องแก้");
    return;
  }
  const fixed = repairSandboxSwaps(state.sandboxSwaps);
  if (!fixed.swaps.length) {
    showQuickToast("แก้ไม่ได้อัตโนมัติ: ไม่มีตัวแทนที่พอดีงบและโควตาสโมสร ลองเลือกเองครับ");
    return;
  }
  state.sandboxSwaps = fixed.swaps;
  state.sandboxOutIds = fixed.swaps.map((s) => s.out_id);
  renderSandbox();
  const parts = [];
  if (fixed.replaced) parts.push(`เปลี่ยนตัวเข้า ${fixed.replaced} คน`);
  if (fixed.dropped) parts.push(`ตัดดีลที่ทำไม่ได้ ${fixed.dropped} ดีล`);
  showQuickToast(
    fixed.valid
      ? `แก้ให้ถูกกติกาแล้ว: ${parts.join(" • ")}`
      : `ยังไม่ผ่านทั้งชุด (${parts.join(" • ") || "ไม่มีอะไรให้แก้"}) ลองเลือกตัวใหม่ครับ`
  );
}

function renderSandbox() {
  refreshTrStatus(); // deals changed → drop the post-simulation FT/bank view
  const tr = state.transferData;
  if (!tr) return;
  $(".sandbox-grid")?.classList.remove("hidden");

  const squadMap = new Map(tr.squad_table.map((p) => [p.id, p]));
  const idxMap = new Map(state.playersIndex.map((p) => [p.id, p]));
  const outSet = new Set(state.sandboxOutIds);
  // F8: both sides sum the same horizon_xpts field; say so in the headers
  const sbHLabel = `xPts รวม ${tr.horizon ?? state.horizon} GW`;
  document.querySelector("#sandboxSquadTable thead th:nth-child(5)")?.replaceChildren(sbHLabel);
  document.querySelector("#sandboxCandTable thead th:nth-child(3)")?.replaceChildren(sbHLabel);

  $("#sandboxSquadTable tbody").innerHTML = tr.squad_table
    .map((p) => {
      const isOut = outSet.has(p.id);
      const swapObj = state.sandboxSwaps.find((s) => s.out_id === p.id);
      const inName = swapObj ? idxMap.get(swapObj.in_id)?.web_name : null;
      const actionBtn = isOut
        ? `<button class="btn btn-danger-outline btn-sm sb-toggle-out" data-id="${p.id}">ยกเลิก</button>`
        : `<button class="btn btn-secondary btn-sm sb-toggle-out" data-id="${p.id}">ขายออก</button>`;
      const subLine = inName
        ? `<div class="tr-sb-sub t-pos">➔ ${inName}</div>`
        : isOut
        ? `<div class="tr-sb-sub tr-sb-wait">รอเลือกตัวเข้า...</div>`
        : "";

      return `
        <tr class="${isOut ? "tr-row-out" : ""}">
          <td><span class="pos-pill pos-${p.pos}">${escHtml(p.pos_name)}</span></td>
          <td><strong>${escHtml(p.web_name)}</strong> <span class="muted">${escHtml(p.team_short)}</span> ${priceRiskBadge(p.id, "out")}${subLine}</td>
          <td class="muted">${fmtCost(p.purchase_cost)}</td>
          <td><strong>${fmtCost(p.selling_cost)}</strong></td>
          <td>${p.horizon_xpts.toFixed(1)}</td>
          <td>${actionBtn}</td>
        </tr>`;
    })
    .join("");

  $$(".sb-toggle-out").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = Number(btn.dataset.id);
      if (outSet.has(id)) {
        state.sandboxOutIds = state.sandboxOutIds.filter((x) => x !== id);
        state.sandboxSwaps = state.sandboxSwaps.filter((s) => s.out_id !== id);
      } else {
        state.sandboxOutIds.push(id);
      }
      renderSandbox();
    });
  });

  const matchedOutIds = new Set(state.sandboxSwaps.map((s) => s.out_id));
  const pendingOutIds = state.sandboxOutIds.filter((id) => !matchedOutIds.has(id));

  let totalSell = 0;
  state.sandboxOutIds.forEach((id) => {
    const p = squadMap.get(id);
    if (p) totalSell += p.selling_cost;
  });

  let totalBuy = 0;
  state.sandboxSwaps.forEach((s) => {
    const inp = idxMap.get(s.in_id);
    if (inp) totalBuy += inp.now_cost;
  });

  const availBudget = tr.bank + totalSell - totalBuy;
  const numTrades = state.sandboxSwaps.length;
  const hitCost = Math.max(0, numTrades - tr.available_ft) * 4;

  const clubCounts = {};
  tr.squad_table.forEach((p) => {
    if (!outSet.has(p.id)) clubCounts[p.team_id] = (clubCounts[p.team_id] || 0) + 1;
  });
  state.sandboxSwaps.forEach((s) => {
    const inp = idxMap.get(s.in_id);
    if (inp) clubCounts[inp.team_id] = (clubCounts[inp.team_id] || 0) + 1;
  });
  const overClub = Object.values(clubCounts).some((c) => c > 3);
  const rules = sandboxSnapshot(state.sandboxSwaps);
  const rulesBroken = state.sandboxSwaps.length > 0 && !rules.valid;

  $("#sandboxBanner").innerHTML = `
    <div class="sandbox-metrics">
      <span>เงินเหลือจริง: <strong class="${availBudget < 0 ? "gain-neg" : "gain-pos"}">${fmtCost(availBudget)}</strong></span>
      <span>โควตา: <strong>${Math.min(numTrades, tr.available_ft)} FT ${hitCost > 0 ? `(<span class="gain-neg">-${hitCost}</span>)` : "(ฟรี)"}</strong></span>
      <span>สโมสร: <strong class="${overClub ? "gain-neg" : "gain-pos"}">${overClub ? "เกิน 3 คน!" : "ผ่าน"}</strong></span>
    </div>
    <div style="display:flex;gap:8px;flex-wrap:wrap;">
      ${rulesBroken ? `<button id="sandboxFixBtn" class="btn btn-primary btn-sm" type="button" title="ปรับดีลชุดนี้ให้ไม่ติดลบงบ และไม่เกิน 3 คนต่อสโมสร อัตโนมัติ">🛠️ แก้ให้ถูกกติกา</button>` : ""}
      <button id="runSandboxBtn" class="btn btn-primary btn-sm" ${numTrades === 0 ? "disabled" : ""}>คำนวณผลจำลอง</button>
    </div>
  `;

  $("#sandboxFixBtn")?.addEventListener("click", fixSandboxRules);
  $("#runSandboxBtn")?.addEventListener("click", runSandboxSimulation);

  // Filter candidate picker
  const q = ($("#candSearchInput").value || "").trim().toLowerCase();
  let posFilter = $("#candPosSelect").value ? Number($("#candPosSelect").value) : null;
  if (!posFilter && pendingOutIds.length > 0) {
    posFilter = squadMap.get(pendingOutIds[0])?.pos || null;
  }
  const affordableOnly = $("#candAffordableOnly").checked;
  const poolFlat = Object.values(tr.candidate_pool || {}).flat();
  const poolById = new Map(poolFlat.map((c) => [c.id, c]));

  const currentOrIn = new Set(tr.squad_table.map((p) => p.id));
  state.sandboxSwaps.forEach((s) => currentOrIn.add(s.in_id));

  let cands = state.playersIndex
    .filter((p) => !currentOrIn.has(p.id))
    .filter((p) => !state.trBanned.includes(Number(p.id)))
    .filter((p) => !posFilter || p.pos === posFilter)
    .filter((p) => !affordableOnly || p.now_cost <= availBudget)
    .filter(
      (p) =>
        !q ||
        p.web_name.toLowerCase().includes(q) ||
        p.full_name.toLowerCase().includes(q) ||
        p.team_short.toLowerCase().includes(q)
    );

  cands.sort((a, b) => b.horizon_xpts - a.horizon_xpts);
  cands = cands.slice(0, 25);

  $("#sandboxCandTable tbody").innerHTML = cands
    .map((p) => {
      const rich = poolById.get(p.id);
      const canAssign = pendingOutIds.some((oid) => squadMap.get(oid)?.pos === p.pos);
      const fxStr = rich?.upcoming_fixtures ? rich.upcoming_fixtures.map((f) => f.label).join(", ") : "-";
      return `
        <tr>
          <td><span class="pos-pill pos-${p.pos}">${escHtml(p.pos_name)}</span> <strong>${escHtml(p.web_name)}</strong> <span class="muted">${escHtml(p.team_short)}</span> ${priceRiskBadge(p.id, "in")}</td>
          <td>${fmtCost(p.now_cost)}</td>
          <td><strong>${p.horizon_xpts.toFixed(1)}</strong></td>
          <td class="muted">${fxStr}</td>
          <td class="repl-actions">
            <button class="btn btn-primary btn-sm sb-pick-in" data-id="${p.id}" data-pos="${p.pos}" ${!canAssign ? "disabled title='กด [ขายออก] ตำแหน่งเดียวกันทางซ้ายก่อน'" : ""}>เลือกเข้า</button>
            ${lockBanBtn(p.id, "in")}
          </td>
        </tr>`;
    })
    .join("");

  $$(".sb-pick-in").forEach((btn) => {
    btn.addEventListener("click", () => {
      const inId = Number(btn.dataset.id);
      const inPos = Number(btn.dataset.pos);
      const targetOutId = pendingOutIds.find((oid) => squadMap.get(oid)?.pos === inPos);
      if (!targetOutId) return;
      state.sandboxSwaps.push({ out_id: targetOutId, in_id: inId });
      renderSandbox();
    });
  });
}

let simSeq = 0;
async function runSandboxSimulation() {
  const tid = state.teamId, epoch = teamEpoch;
  const seq = ++simSeq;
  const current = () => seq === simSeq && isTeamContext(tid, epoch);
  if (!state.teamId || state.pendingTeamId || state.sandboxSwaps.length === 0) return;
  const prior = state.sandboxUndo || captureSandbox();
  const draft = JSON.stringify(state.sandboxSwaps);
  showError("");
  try {
    showLoading("กำลังคำนวณผลจำลอง...");
    const ftVal = $("#ftOverrideInput").value;
    const bankVal = $("#bankOverrideInput").value;
    const res = await apiPost("/api/simulate-transfers", {
      team_id: state.teamId,
      swaps: [...(state.appliedSim || []), ...state.sandboxSwaps],
      ft: ftVal !== "" ? parseInt(ftVal, 10) : null,
      bank: bankVal !== "" ? Math.round(parseFloat(bankVal) * 10) : null,
      horizon: state.horizon,
      mw: getModelWeightsParam(),
    });
    if (!current() || JSON.stringify(state.sandboxSwaps) !== draft) return;
    const box = $("#sandboxSimResult");
    box.classList.remove("hidden");
    if (!res.valid) {
      box.innerHTML = `<strong class="gain-neg">ดีลไม่ผ่านกฎ FPL:</strong> ${escHtml((res.errors || []).join(" • "))}`;
      return;
    }
    const p = res.plan;
    const lu = res.new_lineup;
    if (state.teamData && lu) {
      state.sandboxUndo = prior;
      $("#undoSandboxBtn")?.classList.remove("hidden");
      state.pitchFormation = null;
      state.teamData.lineup = lu;
      renderPitchTab(state.teamData);
    }
    // Recommendations/FT/bank now start from the simulated squad
    state.appliedSim = [...(state.appliedSim || []), ...state.sandboxSwaps];
    state.sandboxSwaps = [];
    state.sandboxOutIds = [];
    state.sandboxSimStatus = null;
    updateSimBadge();
    fetchTransfers(state.teamId).catch((e) => showError(`คำนวณแผนใหม่ไม่สำเร็จ: ${e.message}`));
    box.innerHTML = `
      <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;">
        <div>
          <strong>${p.hit_verdict_label}</strong>
          <div class="muted">GW${lu.gw}: ${fmtGain(p.next_gw_gain)} แต้ม • สุทธิ ${state.horizon} GW: ${fmtGain(p.net_horizon_gain)} แต้ม • เงินเหลือ ${fmtCost(p.bank_after)}</div>
        </div>
        <div>
          <strong>11 ตัวจริงใหม่ (${lu.formation}): ${lu.starting_xpts_with_captain.toFixed(1)} แต้ม</strong>
          <div class="muted">กัปตัน: ${lu.starters.find((x) => x.is_captain)?.web_name || "-"}</div>
        </div>
      </div>`;
    box.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
  } catch (err) {
    if (current()) showError(`จำลองการเปลี่ยนตัวไม่สำเร็จ: ${err.message}`);
  } finally {
    if (current()) hideLoading();
  }
}

/* ==================== MULTI-GW TRANSFER & CHIP JOINT OPTIMIZER (6-8 GW) ==================== */

const MGW_JOINT_CHIPS = [
  { key: "wildcard", short: "WC", icon: "🃏", label: "Wildcard" },
  { key: "freehit", short: "FH", icon: "🎯", label: "Free Hit" },
  { key: "bboost", short: "BB", icon: "🪑", label: "Bench Boost" },
  { key: "3xc", short: "TC", icon: "👑", label: "Triple Cap" },
];
const MGW_PATH_LETTERS = { optimal: "A", conservative: "B", differential: "C" };

const mgwJoint = {
  teamId: null,
  horizon: 5,
  chips: null, // null = auto from team's remaining chips
  pins: {}, // { chipKey: gwNumber }
  useLocks: true,
  selected: "optimal",
  loading: false,
  error: "",
  data: null,
  lastKey: "",
};

function mgwJointPinsParam() {
  const entries = Object.entries(mgwJoint.pins || {}).filter(([, g]) => Number(g) >= 1 && Number(g) <= 38);
  return entries.sort((a, b) => a[0].localeCompare(b[0])).map(([c, g]) => `${c}:${g}`).join(",");
}

function mgwJointLocksParams() {
  if (!mgwJoint.useLocks) return { locked: "", banned: "" };
  const locked = (state.trLocked || []).slice(0, 15).join(",");
  const banned = (state.trBanned || []).slice(0, 50).join(",");
  return { locked, banned };
}

function mgwJointChipsParam() {
  if (mgwJoint.chips === null) return "auto";
  if (!mgwJoint.chips.length) return "none";
  return mgwJoint.chips.join(",");
}

function mgwJointChipBadge(chip) {
  const found = MGW_JOINT_CHIPS.find((c) => c.key === chip);
  return found ? `${found.icon} ${found.short}` : chip;
}

function mgwJointQueryKey(teamId) {
  const ftVal = $("#ftOverrideInput")?.value ?? "";
  const bankVal = $("#bankOverrideInput")?.value ?? "";
  const mw = typeof getModelWeightsParam === "function" ? getModelWeightsParam() : "";
  const { locked, banned } = mgwJointLocksParams();
  return `${teamId}|${mgwJoint.horizon}|${mgwJointChipsParam()}|${mgwJointPinsParam()}|${locked}|${banned}|${ftVal}|${bankVal}|${mw}`;
}

async function fetchMultiGwJointPlan(teamId = state.teamId, { forceRefresh = false } = {}) {
  const epoch = teamEpoch;
  if (!teamId) return null;
  const ftVal = $("#ftOverrideInput")?.value ?? "";
  const bankVal = $("#bankOverrideInput")?.value ?? "";
  const params = new URLSearchParams();
  params.set("horizon", String(mgwJoint.horizon));
  params.set("chips", mgwJointChipsParam());
  const pinStr = mgwJointPinsParam();
  if (pinStr) params.set("pin", pinStr);
  const { locked, banned } = mgwJointLocksParams();
  if (locked) params.set("locked", locked);
  if (banned) params.set("banned", banned);
  if (ftVal !== "") params.set("ft", String(parseInt(ftVal, 10)));
  if (bankVal !== "") params.set("bank", String(Math.round(parseFloat(bankVal) * 10)));
  const mw = typeof getModelWeightsParam === "function" ? getModelWeightsParam() : "";
  if (mw) params.set("mw", mw);
  if (forceRefresh) params.set("force_refresh", "1");

  const key = mgwJointQueryKey(teamId);
  if (!forceRefresh && mgwJoint.data && mgwJoint.lastKey === key) {
    renderMultiGwJointOptimizer();
    return mgwJoint.data;
  }

  mgwJoint.teamId = teamId;
  mgwJoint.loading = true;
  mgwJoint.error = "";
  renderMultiGwJointOptimizer();

  const url = `/api/multi-gw-plan/${teamId}?${params.toString()}`;
  try {
    const res = forceRefresh ? await apiGet(url, { quiet: true }) : await cachedApiGet(url, 5 * 60 * 1000);
    if (!isTeamContext(teamId, epoch)) return null;
    if (!res || res.valid === false) {
      mgwJoint.error = (res?.errors || ["ไม่สามารถคำนวณแผน Multi-GW ได้"]).join(" • ");
      mgwJoint.data = null;
    } else {
      mgwJoint.data = res;
      mgwJoint.lastKey = key;
      if (mgwJoint.chips === null && Array.isArray(res.allowed_chips)) {
        mgwJoint.chips = [...res.allowed_chips];
      }
      if (!res.paths?.some((p) => p.key === mgwJoint.selected)) {
        mgwJoint.selected = res.paths?.[0]?.key || "optimal";
      }
    }
    return res;
  } catch (err) {
    if (isTeamContext(teamId, epoch)) {
      mgwJoint.error = err?.message || "เกิดข้อผิดพลาดระหว่างคำนวณ Multi-GW";
    }
    return null;
  } finally {
    if (isTeamContext(teamId, epoch)) {
      mgwJoint.loading = false;
      renderMultiGwJointOptimizer();
    }
  }
}

function renderMgwSvgChart(data, activeKey) {
  const gws = data?.gws || [];
  const paths = data?.paths || [];
  const baseGw = data?.baseline?.per_gw || [];
  if (!gws.length || !paths.length) return "";

  const W = 640;
  const H = 230;
  const padL = 44;
  const padR = 20;
  const padT = 22;
  const padB = 30;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const allVals = [
    ...baseGw.map((b) => Number(b.cum_xpts || 0)),
    ...paths.flatMap((p) => (p.steps || []).map((s) => Number(s.cum_net_xpts || 0))),
  ];
  const rawMin = Math.min(...allVals);
  const rawMax = Math.max(...allVals);
  const span = Math.max(20, rawMax - rawMin);
  const yMin = Math.floor((rawMin - span * 0.08) / 10) * 10;
  const yMax = Math.ceil((rawMax + span * 0.12) / 10) * 10;
  const ySpan = Math.max(10, yMax - yMin);

  const xOf = (i) => (gws.length <= 1 ? padL + plotW / 2 : padL + (i / (gws.length - 1)) * plotW);
  const yOf = (v) => padT + plotH - ((Number(v) - yMin) / ySpan) * plotH;

  const gridLines = [];
  for (let i = 0; i <= 4; i++) {
    const val = yMin + (ySpan * i) / 4;
    const y = yOf(val).toFixed(1);
    gridLines.push(
      `<line class="mgw-svg-grid" x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" />` +
        `<text class="mgw-svg-axis" x="${padL - 8}" y="${(Number(y) + 4).toFixed(1)}" text-anchor="end">${Math.round(val)}</text>`
    );
  }

  const xLabels = gws
    .map(
      (gw, i) =>
        `<text class="mgw-svg-axis" x="${xOf(i).toFixed(1)}" y="${H - 8}" text-anchor="middle">GW${gw}</text>`
    )
    .join("");

  const basePoints = baseGw.map((b, i) => `${xOf(i).toFixed(1)},${yOf(b.cum_xpts).toFixed(1)}`).join(" ");
  const baseLine = basePoints
    ? `<polyline fill="none" stroke="var(--muted)" stroke-width="1.8" stroke-dasharray="5 4" opacity="0.7" points="${basePoints}" />`
    : "";

  const orderedPaths = [...paths].sort((a, b) => (a.key === activeKey ? 1 : b.key === activeKey ? -1 : 0));
  const pathSvg = orderedPaths
    .map((p) => {
      const active = p.key === activeKey;
      const color = p.accent || "#10b981";
      const pts = (p.steps || [])
        .map((s, i) => `${xOf(i).toFixed(1)},${yOf(s.cum_net_xpts).toFixed(1)}`)
        .join(" ");
      const nodes = (p.steps || [])
        .map((s, i) => {
          const cx = xOf(i).toFixed(1);
          const cy = yOf(s.cum_net_xpts).toFixed(1);
          const chipLabel =
            active && s.chip
              ? `<text class="mgw-svg-chip-tag" x="${cx}" y="${(Number(cy) - 10).toFixed(1)}" text-anchor="middle">${(MGW_JOINT_CHIPS.find((c) => c.key === s.chip)?.short || s.chip).toUpperCase()}</text>`
              : "";
          return (
            (active
              ? `<circle cx="${cx}" cy="${cy}" r="6.5" fill="${color}" opacity="0.22" />`
              : "") +
            `<circle cx="${cx}" cy="${cy}" r="${active ? 3.8 : 2.5}" fill="${color}" stroke="var(--bg-card)" stroke-width="1.4"><title>${p.label} • GW${s.gw}: ${Number(s.cum_net_xpts).toFixed(1)} xPts${s.chip ? ` (${s.chip})` : ""}</title></circle>` +
            chipLabel
          );
        })
        .join("");
      return `<g opacity="${active ? 1 : 0.62}">
        <polyline fill="none" stroke="${color}" stroke-width="${active ? 3.2 : 2}" stroke-linejoin="round" stroke-linecap="round" points="${pts}" />
        ${nodes}
      </g>`;
    })
    .join("");

  const legend =
    paths
      .map(
        (p) =>
          `<span class="mgw-legend-item" style="color:${p.key === activeKey ? "var(--text)" : "var(--muted)"}"><i class="mgw-legend-swatch" style="background:${p.accent}"></i>${MGW_PATH_LETTERS[p.key] || ""}: ${p.label.split(" ")[0]} (${Number(p.total_net_xpts).toFixed(1)})</span>`
      )
      .join("") +
    `<span class="mgw-legend-item"><i class="mgw-legend-swatch is-dashed"></i>Hold (${Number(data.baseline?.total_xpts || 0).toFixed(1)})</span>`;

  return `
    <div class="mgw-chart-box">
      <div class="mgw-chart-head">
        <strong>📈 กราฟเปรียบเทียบแต้มสะสมสุทธิ (Net Cumulative xPts)</strong>
        <span class="muted ui-fs-11">หักค่าปรับ Hit แล้ว • เส้นประ = ไม่ย้าย/ไม่ใช้ชิป</span>
      </div>
      <svg viewBox="0 0 ${W} ${H}" class="mgw-svg-chart" role="img" aria-label="กราฟเปรียบเทียบแต้มคาดหวังสะสมของทั้ง 3 แผน">
        ${gridLines.join("")}
        ${xLabels}
        ${baseLine}
        ${pathSvg}
      </svg>
      <div class="mgw-chart-legend">${legend}</div>
    </div>`;
}

function mgwJointRiskHtml(s) {
  const flags = Array.isArray(s.risk_flags) ? s.risk_flags : [];
  const count = Number(s.risk_count ?? flags.length ?? 0);
  if (!count) return "";
  const listText = flags
    .map((f) => `${escHtml(f.web_name)} · ${escHtml(f.reason_th || `~${Math.round(Number(f.xmins || 0))}′`)}`)
    .join("; ");
  const more = count > flags.length ? ` · +${count - flags.length} คน` : "";
  const tag = `<span class="mgw-tag mgw-tag-risk" title="⚠️ เสี่ยง ${count} คน${listText ? `: ${listText}` : ""}${more}">⚠️ เสี่ยง ${count} คน</span>`;
  const items = flags
    .map((f) => `<span class="mgw-risk-item" title="${escHtml(f.reason_th || "")}">${escHtml(f.web_name)} (${Math.round(Number(f.xmins || 0))}′)</span>`)
    .join("");
  const extra = count > flags.length ? `<span class="mgw-risk-item muted">+${count - flags.length} คน</span>` : "";
  const block = `<div class="mgw-risk-list">${items}${extra}</div>`;
  return { tag, block };
}

function renderMultiGwJointOptimizer() {
  const box = $("#mgwJointOptimizer");
  if (!box) return;
  if (!state.teamId) {
    box.innerHTML = `<span class="muted">🧠 โหลดทีมก่อนเพื่อคำนวณแผนย้ายตัว &amp; ชิปล่วงหน้า 3–8 GW</span>`;
    return;
  }

  const activeChipsSet = new Set(mgwJoint.chips ?? (mgwJoint.data?.allowed_chips || []));
  const availGws = Array.isArray(mgwJoint.data?.gws) && mgwJoint.data.gws.length
    ? mgwJoint.data.gws
    : Array.from({ length: mgwJoint.horizon }, (_, i) => Number(state.overview?.gw_ctx?.next_gw || 1) + i);
  const hzButtons = [3, 5, 8]
    .map(
      (h) =>
        `<button type="button" class="mgw-pill-btn${mgwJoint.horizon === h ? " is-active" : ""}" data-mgw-hz="${h}">${h} GW</button>`
    )
    .join("");
  const chipButtons = MGW_JOINT_CHIPS.map(
    (c) =>
      `<button type="button" class="mgw-pill-btn mgw-chip-toggle${activeChipsSet.has(c.key) ? " is-active" : ""}" data-mgw-chip="${c.key}" title="เปิด/ปิด ${c.label}">${c.icon} ${c.short}</button>`
  ).join("");
  const pinSelects = MGW_JOINT_CHIPS.filter((c) => activeChipsSet.has(c.key))
    .map((c) => {
      const curPin = mgwJoint.pins?.[c.key] ? Number(mgwJoint.pins[c.key]) : 0;
      const opts = [
        `<option value="">อัตโนมัติ</option>`,
        ...availGws.map((g) => `<option value="${g}"${curPin === Number(g) ? " selected" : ""}>GW${g}</option>`),
      ].join("");
      return `<label class="mgw-pin-item"><span>${c.icon} ${c.short}:</span><select class="mgw-pin-select" data-mgw-pin-chip="${c.key}" aria-label="ปักหมุด ${c.label}">${opts}</select></label>`;
    })
    .join("");
  const lockCount = (state.trLocked || []).length + (state.trBanned || []).length;

  const headerHtml = `
    <div class="mgw-joint-head">
      <div>
        <h3 class="mgw-joint-title">🧠 Multi-GW Transfer &amp; Chip Joint Optimizer (${mgwJoint.horizon} GW)</h3>
        <p class="mgw-joint-sub">จำลอง FT (1–5) • ราคาขายจริง • ค่า Hit (-4/-8) • Club ≤ 3 • Pin ชิป • Lock/Ban • เตือนราคาเปลี่ยน</p>
      </div>
    </div>
    <div class="mgw-joint-controls">
      <div class="mgw-joint-ctrl-group">
        <span class="mgw-joint-ctrl-label">ระยะ:</span>
        ${hzButtons}
      </div>
      <div class="mgw-joint-ctrl-group">
        <span class="mgw-joint-ctrl-label">ชิป:</span>
        ${chipButtons}
      </div>
      <label class="mgw-lock-check" title="บังคับไม่ขายผู้เล่นที่กดล็อก และไม่ซื้อผู้เล่นที่กดแบนในหน้า Transfers">
        <input type="checkbox" id="mgwUseLocksCheck" ${mgwJoint.useLocks ? "checked" : ""} />
        <span>🔒 ใช้ Lock/Ban${lockCount ? ` (${lockCount})` : ""}</span>
      </label>
      <button type="button" id="mgwJointRunBtn" class="btn btn-primary btn-sm mgw-joint-run" ${mgwJoint.loading ? "disabled" : ""}>${mgwJoint.loading ? "กำลังคำนวณ..." : "⚡ คำนวณแผน"}</button>
      ${pinSelects ? `<div class="mgw-pin-row"><span class="mgw-joint-ctrl-label">📌 ปักหมุดชิป:</span>${pinSelects}</div>` : ""}
    </div>`;

  if (mgwJoint.loading) {
    box.innerHTML = `${headerHtml}<div class="mgw-joint-loading">⏳ กำลังค้นหาเส้นทาง Beam Search / DP ทั้ง 3 กลยุทธ์...</div>`;
    return;
  }
  if (mgwJoint.error) {
    box.innerHTML = `${headerHtml}<div class="mgw-joint-error">⚠️ ${mgwJoint.error}</div>`;
    return;
  }
  const data = mgwJoint.data;
  if (!data || !Array.isArray(data.paths) || !data.paths.length) {
    box.innerHTML = `${headerHtml}<div class="mgw-joint-loading">กด <strong>“⚡ คำนวณแผน”</strong> เพื่อสร้างแผนย้ายตัวและชิปล่วงหน้า 3–8 GW</div>`;
    return;
  }

  const activePath = data.paths.find((p) => p.key === mgwJoint.selected) || data.paths[0];

  const cardsHtml = data.paths
    .map((p) => {
      const active = p.key === activePath.key;
      const letter = MGW_PATH_LETTERS[p.key] || "";
      const delta = Number(p.gain_vs_hold || 0);
      const chipsHtml = (p.chips_used || [])
        .map((c) => `<span class="mgw-meta-chip is-chip">${mgwJointChipBadge(c.chip)} GW${c.gw}</span>`)
        .join("");
      const hitHtml =
        p.total_hits > 0
          ? `<span class="mgw-meta-chip is-hit">-${p.total_hits} Hit</span>`
          : `<span class="mgw-meta-chip">0 Hit</span>`;
      const p90Html = `<span class="mgw-meta-chip" title="คะแนนเพดาน P90 สะสม">P90 ${Number(p.total_p90_score || 0).toFixed(0)}</span>`;
      return `
        <div class="mgw-path-card${active ? " is-active" : ""}" style="--mgw-accent:${p.accent || "#10b981"}" data-mgw-select-path="${p.key}" role="button" tabindex="0" aria-pressed="${active}">
          <div class="mgw-path-top">
            <div class="mgw-path-name-wrap">
              <span class="mgw-path-badge">${letter}</span>
              <div>
                <div class="mgw-path-name">${p.label}</div>
                <div class="mgw-path-sub">${p.subtitle || ""}</div>
              </div>
            </div>
          </div>
          <div class="mgw-path-kpi">
            <div class="mgw-path-total">${Number(p.total_net_xpts).toFixed(1)} <small>xPts</small></div>
            <div class="mgw-path-delta ${delta >= 0 ? "gain-pos" : "gain-neg"}">${delta >= 0 ? "+" : ""}${delta.toFixed(1)} vs Hold</div>
          </div>
          <div class="mgw-path-meta">${hitHtml}${p90Html}${chipsHtml}</div>
          <button type="button" class="btn btn-secondary btn-sm mgw-sim-btn" data-mgw-sim-path="${p.key}">🛠️ จำลองลง Sandbox</button>
        </div>`;
    })
    .join("");

  const timelineCards = (activePath.steps || [])
    .map((s) => {
      const tags = [];
      if (s.dgw_count > 0) tags.push(`<span class="mgw-tag mgw-tag-dgw">DGW ${s.dgw_count}</span>`);
      if (s.bgw_count > 0) tags.push(`<span class="mgw-tag mgw-tag-bgw">BGW ${s.bgw_count}</span>`);
      if (s.chip) tags.push(`<span class="mgw-tag mgw-tag-chip">${mgwJointChipBadge(s.chip)}</span>`);
      if (s.hit_cost > 0) tags.push(`<span class="mgw-tag mgw-tag-hit">-${s.hit_cost}</span>`);
      else tags.push(`<span class="mgw-tag mgw-tag-free">ฟรี</span>`);
      const risk = mgwJointRiskHtml(s);
      if (risk.tag) tags.push(risk.tag);

      let bodyHtml = "";
      if (s.chip === "freehit") {
        bodyHtml = `<div class="mgw-tl-note">🎯 จัดทีม Free Hit เฉพาะ GW${s.gw} • กลับทีมเดิมและคง ${s.ft_after} FT ใน GW ถัดไป</div>`;
      } else if (s.swaps && s.swaps.length) {
        const wcPrefix = s.chip === "wildcard" ? `<div class="mgw-tl-note">🃏 Wildcard: ปรับทีม ${s.swaps.length} ตำแหน่ง (คง ${s.ft_after} FT)</div>` : "";
        const urgHtml = (s.price_warnings || [])
          .slice(0, 3)
          .map(
            (w) =>
              `<div class="mgw-price-warn${w.urgent ? " is-urgent" : ""}">${escHtml(w.message)}</div>`
          )
          .join("");
        bodyHtml =
          wcPrefix +
          s.swaps
            .slice(0, s.chip === "wildcard" ? 6 : s.swaps.length)
            .map(
              (sw) =>
                `<div class="mgw-tl-swap"><span>❌ <strong>${escHtml(sw.out.web_name)}</strong> <span class="muted">(${fmtCost(sw.out.selling_cost)})</span> ${priceRiskBadge(sw.out.id, "out")}</span><span class="mgw-tl-swap-arrow">➔</span><span>✅ <strong>${escHtml(sw.in.web_name)}</strong> <span class="muted">(${fmtCost(sw.in.now_cost)})</span> ${priceRiskBadge(sw.in.id, "in")}</span></div>`
            )
            .join("") +
          urgHtml +
          (s.chip === "wildcard" && s.swaps.length > 6
            ? `<div class="muted ui-fs-11">+ อีก ${s.swaps.length - 6} ดีลใน Wildcard</div>`
            : "");
      } else {
        bodyHtml = `<div class="mgw-tl-note">🏦 เก็บ FT (Roll) • GW ถัดไปมี <strong>${s.ft_after} FT</strong></div>`;
      }

      return `
        <div class="mgw-tl-card${s.chip ? " has-chip" : ""}">
          <div class="mgw-tl-card-top">
            <span class="mgw-gw-badge">GW${s.gw}</span>
            <div class="mgw-tl-tags">${tags.join("")}</div>
          </div>
          <div class="mgw-tl-body">${risk.block}${bodyHtml}</div>
          <div class="mgw-tl-foot">
            <span>ITB <strong>${fmtCost(s.bank_after)}</strong></span>
            <span>FT คงเหลือ <strong>${s.ft_after}</strong></span>
            <span>GW <strong>${Number(s.gw_net_xpts).toFixed(1)}</strong></span>
            <span>สะสม <strong>${Number(s.cum_net_xpts).toFixed(1)}</strong></span>
            <span class="mgw-tl-cap">© ${s.captain_name || "-"} • แผน ${s.formation || "-"}</span>
          </div>
        </div>`;
    })
    .join("");

  box.innerHTML = `
    ${headerHtml}
    <div class="mgw-paths-grid">${cardsHtml}</div>
    ${renderMgwSvgChart(data, activePath.key)}
    <div class="mgw-tl-section">
      <div class="mgw-tl-head">
        <strong>🗓️ Timeline รายสัปดาห์: ${activePath.label}</strong>
        <span class="muted ui-fs-115">เริ่มต้น ${data.starting_ft} FT • ITB ${fmtCost(data.starting_bank)} • GW${data.gws[0]}–GW${data.gws[data.gws.length - 1]}</span>
      </div>
      <div class="mgw-tl-grid">${timelineCards}</div>
    </div>`;
}

/* ==================== MULTI-GW TRANSFER PLANNER (interactive 3/5/8 GW) ==================== */

const MGW_HORIZONS = [3, 5, 8];
const MGW_SLOTS = ["A", "B", "C"];
const MGW_SLOT_COLORS = { A: "#10b981", B: "#0ea5e9", C: "#f59e0b" };
const MGW_POS_LABEL = { 1: "GK", 2: "DEF", 3: "MID", 4: "FWD" };
const MGW_CHIP_OPTIONS = [
  { key: "", label: "ไม่มีชิป" },
  { key: "wildcard", label: "🃏 WC" },
  { key: "freehit", label: "🎯 FH" },
  { key: "bboost", label: "🪑 BB" },
  { key: "3xc", label: "👑 TC" },
];
const MGW_CHIP_LABEL = { wildcard: "🃏 WC", freehit: "🎯 FH", bboost: "🪑 BB", "3xc": "👑 TC" };
const MGW_STATUS_TH = { i: "เจ็บ (บาดเจ็บ)", u: "ไม่พร้อมลงเล่น", s: "ติดโทษแบน", n: "ไม่พร้อมลงเล่น", d: "เช็กฟิต (ลุ้นลง)", m: "กลุ่มเสี่ยง" };

function mgwEmptySlot() { return { deals: {}, chips: {}, draft: {} }; }
const mgwPlan = {
  teamId: null,
  horizon: 3,
  activeSlot: "A",
  slots: { A: mgwEmptySlot(), B: mgwEmptySlot(), C: mgwEmptySlot() },
};

function mgwSlot() { return mgwPlan.slots[mgwPlan.activeSlot]; }
function mgwDraft(g) {
  const slot = mgwSlot();
  if (!slot.draft[g]) slot.draft[g] = {};
  return slot.draft[g];
}
function mgwStartGw() {
  const lu = state.teamData?.lineup;
  return Number(lu?.gw || state.teamData?.gw_ctx?.next_gw || state.overview?.gw_ctx?.next_gw || 1);
}
function mgwLocalKey(teamId) { return `fpl_mgw_plans_${teamId}`; }

function mgwPlanSnapshot() {
  const slots = {};
  MGW_SLOTS.forEach((k) => {
    slots[k] = { deals: mgwPlan.slots[k].deals || {}, chips: mgwPlan.slots[k].chips || {} };
  });
  return { v: 1, horizon: mgwPlan.horizon, activeSlot: mgwPlan.activeSlot, slots };
}

function mgwRestoreSnapshot(snap) {
  if (!snap || snap.v !== 1) return false;
  mgwPlan.horizon = MGW_HORIZONS.includes(Number(snap.horizon)) ? Number(snap.horizon) : 3;
  mgwPlan.activeSlot = MGW_SLOTS.includes(snap.activeSlot) ? snap.activeSlot : "A";
  MGW_SLOTS.forEach((k) => {
    const o = snap.slots?.[k] || {};
    mgwPlan.slots[k] = {
      deals: o.deals && typeof o.deals === "object" && !Array.isArray(o.deals) ? o.deals : {},
      chips: o.chips && typeof o.chips === "object" && !Array.isArray(o.chips) ? o.chips : {},
      draft: {},
    };
  });
  return true;
}

function mgwLoadLocal(teamId) {
  try {
    const raw = localStorage.getItem(mgwLocalKey(teamId));
    if (!raw) return false;
    return mgwRestoreSnapshot(JSON.parse(raw));
  } catch { return false; }
}
function mgwSaveLocal() {
  try { localStorage.setItem(mgwLocalKey(state.teamId), JSON.stringify(mgwPlanSnapshot())); return true; } catch { return false; }
}
function mgwResetPlan() {
  mgwPlan.horizon = 3;
  mgwPlan.activeSlot = "A";
  MGW_SLOTS.forEach((k) => { mgwPlan.slots[k] = mgwEmptySlot(); });
}

function mgwCloudSave() {
  const user = window.FPLCloud?.getCurrentUser?.();
  if (!user) { showQuickToast("ล็อกอินด้วย Google ก่อนเพื่อบันทึกแผนขึ้นคลาวด์"); return; }
  const tid = String(state.teamId);
  const payload = {
    ...mgwPlanSnapshot(),
    savedAt: Date.now(),
    revision: typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : String(Date.now()),
  };
  state.cloudProfile = {
    ...(state.cloudProfile || {}),
    savedSquads: { ...(state.cloudProfile?.savedSquads || {}), ["mgw_" + tid]: payload },
  };
  if (typeof syncProfileToCloud === "function") syncProfileToCloud({ savedSquads: state.cloudProfile.savedSquads });
  mgwSaveLocal();
  showQuickToast("☁️ บันทึกแผน Multi-GW ขึ้นคลาวด์แล้ว");
}
function mgwCloudRestore() {
  const tid = String(state.teamId);
  const raw = state.cloudProfile?.savedSquads?.["mgw_" + tid];
  if (raw && mgwRestoreSnapshot(raw)) {
    mgwSaveLocal();
    renderMultiGwPlanner();
    showQuickToast("☁️ โหลดแผน Multi-GW จากคลาวด์แล้ว");
    return;
  }
  showQuickToast("ยังไม่มีแผน Multi-GW บนคลาวด์ — กดบันทึกไว้ก่อน");
}

function mgwStartingFt() {
  const v = $("#ftOverrideInput")?.value;
  const raw = v !== undefined && v !== "" ? parseInt(v, 10) : Number(state.teamData?.manager?.available_ft ?? 1);
  return Math.max(0, Math.min(5, Number.isFinite(raw) ? raw : 1));
}

function mgwStartingBank() {
  const v = $("#bankOverrideInput")?.value;
  if (v !== undefined && v !== "") return Math.round(parseFloat(v) * 10);
  return Number(state.teamData?.manager?.bank ?? 0);
}

function mgwSources() {
  const idx = new Map((state.playersIndex || []).map((p) => [Number(p.id), p]));
  const pool = new Map(Object.values(state.transferData?.candidate_pool || {}).flat().map((c) => [Number(c.id), c]));
  return { idx, pool };
}

function mgwCandidate(id, src) {
  const meta = src.idx.get(id);
  if (!meta) return null;
  return {
    id,
    pos: Number(meta.pos),
    team_id: Number(meta.team_id),
    team_short: meta.team_short,
    web_name: meta.web_name,
    now_cost: Number(meta.now_cost || 0),
    status: String(meta.status || "a"),
    xmins: Number(meta.xmins || 0),
    ref: src.pool.get(id) || meta,
  };
}

function mgwBaseSquad() {
  const lu = state.teamData?.lineup;
  return [...(lu?.starters || []), ...(lu?.bench || [])].map((p) => ({
    id: Number(p.id),
    pos: Number(p.pos),
    team_id: Number(p.team_id),
    team_short: p.team_short,
    web_name: p.web_name,
    now_cost: Number(p.now_cost || 0),
    sell: Number(p.selling_cost ?? p.now_cost ?? 0),
    status: String(p.status || "a"),
    xmins: Number(p.xmins || 0),
    ref: p,
  }));
}

function mgwPlayerRisk(status, xmins) {
  const st = String(status || "a");
  const xm = Number(xmins || 0);
  if (st !== "a") {
    const reason = MGW_STATUS_TH[st] || "ไม่พร้อมลงเล่น";
    return { flag: true, reason: xm > 0 && xm < 60 ? `${reason} • ~${Math.round(xm)}′` : reason };
  }
  if (xm > 0 && xm < 60) return { flag: true, reason: `เสี่ยงได้ลงไม่ครบ (~${Math.round(xm)}′)` };
  return { flag: false, reason: "" };
}

// Best XI + captain (x2) + bench points, mirroring pitch.bestXiPoints but exposing bench & captain.
function mgwXiDetails(squad, g) {
  const byPos = { 1: [], 2: [], 3: [], 4: [] };
  squad.forEach((s) => {
    if (!byPos[s.pos]) return;
    byPos[s.pos].push({ s, pts: Number(estGwXpts(s.ref, g) || 0) });
  });
  Object.values(byPos).forEach((arr) => arr.sort((a, b) => b.pts - a.pts));
  const mins = { 2: 3, 3: 2, 4: 1 };
  const maxs = { 2: 5, 3: 5, 4: 3 };
  const core = [2, 3, 4].flatMap((pos) => byPos[pos].slice(0, mins[pos]));
  const extras = [2, 3, 4].flatMap((pos) => byPos[pos].slice(mins[pos], maxs[pos])).sort((a, b) => b.pts - a.pts);
  const remaining = 10 - core.length;
  const starters = [byPos[1].slice(0, 1)[0], ...core, ...extras.slice(0, Math.max(0, remaining))].filter(Boolean);
  const ids = new Set(starters.map((x) => x.s.id));
  const cap = starters.reduce((a, b) => (b.pts > a.pts ? b : a), starters[0]);
  const bench = [...byPos[1].slice(1), ...[...byPos[2], ...byPos[3], ...byPos[4]].filter((x) => !ids.has(x.s.id))].sort((a, b) => b.pts - a.pts);
  const sum = starters.reduce((a, x) => a + x.pts, 0);
  return {
    xi: sum + (cap ? cap.pts : 0),
    capPts: cap ? cap.pts : 0,
    benchPts: bench.reduce((a, x) => a + x.pts, 0),
    starters: starters.map((x) => x.s),
    bench: bench.map((x) => x.s),
  };
}

// Simulate deals + chips week by week: FT accrual (max 5), -4 per extra transfer,
// bank/club/position rules, WC/FH free + FT preserved, FH squad revert, BB bench pts, TC extra captain.
function simulateMgw(deals, chips, src) {
  const horizon = mgwPlan.horizon;
  let squad = mgwBaseSquad();
  let ft = mgwStartingFt();
  let bank = mgwStartingBank();
  const steps = [];
  for (let g = 0; g < horizon; g++) {
    const chip = chips[g] || "";
    const isChipFH = chip === "freehit";
    const isChipWC = chip === "wildcard";
    const squadBefore = squad.map((s) => ({ ...s }));
    const bankStart = bank;
    const ftStart = ft;
    const errors = [];
    const nextSquad = squad.map((s) => ({ ...s }));
    let sells = 0;
    let buys = 0;
    let dealt = 0;

    (deals[g] || []).forEach((d) => {
      const idx = nextSquad.findIndex((s) => s.id === d.outId);
      const inP = mgwCandidate(d.inId, src);
      if (idx < 0 || !inP) {
        errors.push("นักเตะที่เลือกไม่อยู่ในทีมแล้ว (ลบดีลก่อนหน้า?)");
        return;
      }
      const out = nextSquad[idx];
      if (out.pos !== inP.pos) {
        errors.push(`ตำแหน่งไม่ตรงกัน (${out.web_name} ➔ ${inP.web_name})`);
        return;
      }
      sells += out.sell;
      buys += inP.now_cost;
      nextSquad[idx] = { ...inP, sell: inP.now_cost };
      dealt++;
    });

    const bankEnd = bankStart + sells - buys;
    const transfers = dealt;
    let hits;
    let ftEnd;
    if (isChipFH || isChipWC) {
      hits = 0;
      ftEnd = ftStart; // WC/FH: 0 hit and FT preserved
    } else {
      hits = Math.max(0, transfers - ftStart) * 4;
      ftEnd = ftStart - Math.min(transfers, ftStart);
    }

    const ids = nextSquad.map((s) => s.id);
    if (new Set(ids).size !== ids.length) errors.push("มีนักเตะซ้ำในทีม");
    const clubs = {};
    nextSquad.forEach((s) => (clubs[s.team_id] = (clubs[s.team_id] || 0) + 1));
    if (Object.values(clubs).some((c) => c > 3)) errors.push("มีนักเตะจากสโมสรเดียวกันเกิน 3 คน");
    if (bankEnd < 0) errors.push(`งบไม่พอ (ขาด ${fmtCost(-bankEnd)})`);

    const det = mgwXiDetails(nextSquad, g);
    let xi = det.xi;
    if (chip === "3xc") xi += det.capPts;
    if (chip === "bboost") xi += det.benchPts;
    const net = xi - hits;
    const risk = det.starters
      .map((s) => ({ id: Number(s.id), web_name: s.web_name, xmins: Number(s.xmins || 0), ...mgwPlayerRisk(s.status, s.xmins) }))
      .filter((r) => r.flag);

    steps.push({
      g, gw: mgwStartGw() + g, squadBefore, squadAfter: nextSquad,
      bankStart, bankEnd, ftStart, ftEnd, transfers, hits, chip,
      xi, net, capPts: det.capPts, benchPts: det.benchPts, errors, risk,
    });

    if (isChipFH) { squad = squadBefore; bank = bankStart; }
    else { squad = nextSquad; bank = bankEnd; }
    ft = (isChipFH || isChipWC) ? ftEnd : Math.min(5, ftEnd + 1);
  }
  return steps;
}

function simulateMgwSlot(slotKey, src) {
  const slot = mgwPlan.slots[slotKey];
  return simulateMgw(slot.deals || {}, slot.chips || {}, src);
}

function mgwPlanChart(slotsSummary, holdSteps, startGw) {
  const horizon = mgwPlan.horizon;
  const cum = (vals) => { let c = 0; return vals.map((v) => (c += Number(v || 0))); };
  const gws = Array.from({ length: horizon }, (_, i) => startGw + i);
  const series = [
    { key: "Hold", label: "Hold", color: "var(--muted)", dashed: true, values: cum(holdSteps.map((x) => x.net)) },
    ...slotsSummary.map((sm) => ({ key: sm.key, label: `แผน ${sm.key}`, color: MGW_SLOT_COLORS[sm.key], dashed: false, values: cum(sm.steps.map((x) => x.net)) })),
  ];

  const W = 640, H = 180, padL = 40, padR = 16, padT = 16, padB = 28;
  const plotW = W - padL - padR, plotH = H - padT - padB;
  const all = series.flatMap((s) => s.values).concat([0]);
  const min = Math.min(...all), max = Math.max(...all, 1);
  const span = Math.max(20, max - min);
  const yMin = Math.floor((min - span * 0.08) / 10) * 10;
  const yMax = Math.ceil((max + span * 0.12) / 10) * 10;
  const ySpan = Math.max(10, yMax - yMin);
  const xOf = (i) => (horizon <= 1 ? padL + plotW / 2 : padL + (i / (horizon - 1)) * plotW);
  const yOf = (v) => padT + plotH - ((Number(v) - yMin) / ySpan) * plotH;

  const grid = [];
  for (let i = 0; i <= 4; i++) {
    const val = yMin + (ySpan * i) / 4;
    const y = yOf(val).toFixed(1);
    grid.push(`<line class="mgw-svg-grid" x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" /><text class="mgw-svg-axis" x="${padL - 6}" y="${(Number(y) + 3).toFixed(1)}" text-anchor="end">${Math.round(val)}</text>`);
  }
  const xLabels = gws.map((gw, i) => `<text class="mgw-svg-axis" x="${xOf(i).toFixed(1)}" y="${H - 8}" text-anchor="middle">GW${gw}</text>`).join("");

  const lineOf = (s) => {
    const pts = s.values.map((v, i) => `${xOf(i).toFixed(1)},${yOf(v).toFixed(1)}`).join(" ");
    return `<polyline fill="none" stroke="${s.color}" stroke-width="${s.key === mgwPlan.activeSlot || s.dashed ? 2.6 : 1.8}" ${s.dashed ? 'stroke-dasharray="5 4" opacity="0.75"' : ""} stroke-linejoin="round" stroke-linecap="round" points="${pts}" />`;
  };
  const dotsOf = (s) => s.values.map((v, i) => {
    const cx = xOf(i).toFixed(1), cy = yOf(v).toFixed(1);
    return `<circle cx="${cx}" cy="${cy}" r="${s.dashed ? 2.4 : 3.2}" fill="${s.color}" stroke="var(--bg-card)" stroke-width="1.2"><title>${s.label} • GW${gws[i]}: ${Number(v).toFixed(1)} xPts</title></circle>`;
  }).join("");

  const legend = series.map((s) =>
    `<span class="mgw-legend-item"><i class="mgw-legend-swatch${s.dashed ? " is-dashed" : ""}" ${s.dashed ? "" : `style="background:${s.color}"`}></i>${s.label}</span>`
  ).join("");

  return `<div class="mgw-chart-box mgw-plan-chart">
    <div class="mgw-chart-head"><strong>📈 Cumulative Net xPts (แผน A/B/C vs Hold)</strong><span class="muted ui-fs-11">หัก Hit แล้ว • เส้นประ = ไม่ย้าย/ไม่ใช้ชิป</span></div>
    <svg viewBox="0 0 ${W} ${H}" class="mgw-svg-chart" role="img" aria-label="กราฟแต้มสะสมแผน A B C เทียบ Hold">
      ${grid.join("")}${xLabels}${series.map(lineOf).join("")}${series.map(dotsOf).join("")}
    </svg>
    <div class="mgw-chart-legend">${legend}</div>
  </div>`;
}

function renderMultiGwPlanner() {
  const box = $("#mgwPlanner");
  if (!box) return;
  const lu = state.teamData?.lineup;
  if (!lu?.starters?.length) {
    box.classList.add("hidden");
    box.innerHTML = "";
    return;
  }
  box.classList.remove("hidden");

  if (mgwPlan.teamId !== state.teamId) {
    mgwPlan.teamId = state.teamId;
    if (!mgwLoadLocal(state.teamId)) mgwResetPlan();
  }

  const src = mgwSources();
  const holdSteps = simulateMgw({}, {}, src);
  const holdTotal = holdSteps.reduce((s, x) => s + x.net, 0);
  const startGw = mgwStartGw();

  const slotsSummary = MGW_SLOTS.map((k) => {
    const st = simulateMgwSlot(k, src);
    const totalNet = st.reduce((s, x) => s + x.net, 0);
    const totalHits = st.reduce((s, x) => s + x.hits, 0);
    const chipsUsed = st.filter((x) => x.chip).map((x) => ({ chip: x.chip, gw: x.gw }));
    return { key: k, steps: st, totalNet, totalHits, chipsUsed, delta: totalNet - holdTotal };
  });

  const active = slotsSummary.find((s) => s.key === mgwPlan.activeSlot) || slotsSummary[0];
  const slot = mgwPlan.slots[mgwPlan.activeSlot];
  if (!active) return;

  const hzBtns = MGW_HORIZONS.map((h) => `<button type="button" class="mgw-pill-btn${mgwPlan.horizon === h ? " is-active" : ""}" data-mgw-plan-hz="${h}">${h} GW</button>`).join("");
  const slotBtns = MGW_SLOTS.map((k) => `<button type="button" class="mgw-pill-btn mgw-slot-btn${mgwPlan.activeSlot === k ? " is-active" : ""}" data-mgw-slot="${k}">แผน ${k}</button>`).join("");
  const cmpStrip = slotsSummary.map((sm) => {
    const chips = sm.chipsUsed.length
      ? sm.chipsUsed.map((c) => `<span class="mgw-cmp-chip">${MGW_CHIP_LABEL[c.chip] || c.chip} GW${c.gw}</span>`).join("")
      : `<span class="muted">ไม่มีชิป</span>`;
    const d = sm.delta;
    return `<div class="mgw-cmp-item${sm.key === mgwPlan.activeSlot ? " is-active" : ""}" data-mgw-slot="${sm.key}">
      <span class="mgw-cmp-name">แผน ${sm.key}</span>
      <span class="mgw-cmp-net">${sm.totalNet.toFixed(1)} xPts</span>
      <span class="mgw-cmp-hits">${sm.totalHits > 0 ? `-${sm.totalHits} Hit` : "0 Hit"}</span>
      <span class="mgw-cmp-delta ${d >= 0 ? "gain-pos" : "gain-neg"}">${d >= 0 ? "+" : ""}${d.toFixed(1)} vs Hold</span>
      <span class="mgw-cmp-chips">${chips}</span>
    </div>`;
  }).join("");

  const hasDeals = MGW_SLOTS.some((k) => Object.keys(mgwPlan.slots[k].deals || {}).length > 0) ||
    MGW_SLOTS.some((k) => Object.values(mgwPlan.slots[k].chips || {}).filter(Boolean).length > 0);

  const cols = active.steps.map((st, g) => {
    const gw = startGw + g;
    const draft = mgwDraft(g);
    if (draft.outId && !st.squadBefore.some((s) => s.id === draft.outId)) draft.outId = undefined;
    const outSel = st.squadBefore.find((s) => s.id === draft.outId);
    const chipFree = st.chip === "wildcard" || st.chip === "freehit";
    const budgetCap = outSel
      ? (chipFree ? st.bankStart + st.squadBefore.reduce((s, x) => s + (x.sell || 0), 0) : st.bankStart + outSel.sell)
      : 0;
    const inList = outSel
      ? (state.playersIndex || [])
          .filter(
            (p) =>
              Number(p.pos) === outSel.pos &&
              p.status !== "u" &&
              !st.squadBefore.some((x) => x.id === Number(p.id)) &&
              Number(p.now_cost || 0) <= budgetCap
          )
          .sort((a, b) => Number(b.horizon_xpts || 0) - Number(a.horizon_xpts || 0))
          .slice(0, 30)
      : [];
    if (draft.inId && !inList.some((p) => Number(p.id) === draft.inId)) draft.inId = undefined;

    const outOpts = st.squadBefore
      .map((s) => `<option value="${s.id}" ${draft.outId === s.id ? "selected" : ""}>${MGW_POS_LABEL[s.pos]} ${escHtml(s.web_name)} (${escHtml(s.team_short)}) ${fmtCost(s.sell)}</option>`)
      .join("");
    const inOpts = inList
      .map((p) => `<option value="${p.id}" ${draft.inId === Number(p.id) ? "selected" : ""}>${escHtml(p.web_name)} (${escHtml(p.team_short)}) ${fmtCost(p.now_cost)} • ${Number(p.horizon_xpts || 0).toFixed(1)}</option>`)
      .join("");

    const usedElsewhere = new Set(Object.entries(slot.chips || {}).filter(([g2, c]) => c && Number(g2) !== g).map(([, c]) => c));
    const curChip = slot.chips?.[g] || "";
    const chipOpts = MGW_CHIP_OPTIONS.map((c) => {
      const dis = c.key && usedElsewhere.has(c.key) && c.key !== curChip;
      return `<option value="${c.key}"${curChip === c.key ? " selected" : ""}${dis ? " disabled" : ""}>${c.label}</option>`;
    }).join("");

    const dealsHtml = (slot.deals?.[g] || [])
      .map((d, i) => {
        const o = st.squadBefore.find((s) => s.id === d.outId);
        const inM = src.idx.get(d.inId);
        return `<div class="mgw-deal"><span>❌ ${escHtml(o?.web_name || "?")} ➔ ✅ <strong>${escHtml(inM?.web_name || "?")}</strong> <span class="muted">${fmtCost(o?.sell ?? 0)} → ${fmtCost(inM?.now_cost ?? 0)}</span></span><button type="button" class="mgw-rm" data-g="${g}" data-i="${i}" title="ลบดีลนี้">×</button></div>`;
      })
      .join("") || `<div class="muted ui-fs-115">ยังไม่มีดีล</div>`;

    const riskHtml = st.risk.length
      ? `<div class="mgw-risk-list">${st.risk.slice(0, 4).map((r) => `<span class="mgw-risk-item" title="${escHtml(r.reason)}">⚠️ ${escHtml(r.web_name)}${r.xmins > 0 ? ` (${Math.round(r.xmins)}′)` : ""}</span>`).join("")}${st.risk.length > 4 ? `<span class="mgw-risk-item muted">+${st.risk.length - 4}</span>` : ""}</div>`
      : "";
    const errHtml = st.errors.map((e) => `<div class="gain-neg" style="font-size:11px;">⚠️ ${escHtml(e)}</div>`).join("");
    const chipNote = st.chip === "freehit"
      ? `<div class="mgw-tl-note">🎯 Free Hit: ใช้ทีมเฉพาะ GW${gw} แล้วคืนทีมเดิม (คง FT)</div>`
      : st.chip === "wildcard"
        ? `<div class="mgw-tl-note">🃏 Wildcard: ปรับทีมฟรีไม่เสีย Hit (คง FT)</div>`
        : "";

    return `<div class="mgw-col${st.chip ? " has-chip" : ""}">
      <div class="mgw-col-head"><strong>GW${gw}</strong><span class="muted">FT ${st.ftStart} • ITB ${fmtCost(st.bankStart)}</span></div>
      <label class="mgw-chip-row"><span class="muted">ชิป:</span><select class="mgw-chip-select" data-g="${g}" aria-label="เลือกชิป GW${gw}">${chipOpts}</select></label>
      ${chipNote}
      ${riskHtml}
      ${errHtml}
      <div class="mgw-deals">${dealsHtml}</div>
      <div class="mgw-add">
        <select class="mgw-out" data-g="${g}"><option value="">— ขายออก —</option>${outOpts}</select>
        <select class="mgw-in" data-g="${g}" ${outSel ? "" : "disabled"}><option value="">— ซื้อเข้า —</option>${inOpts}</select>
        <button type="button" class="btn btn-secondary btn-sm mgw-add-btn" data-g="${g}" ${draft.outId && draft.inId ? "" : "disabled"}>+ เพิ่ม</button>
      </div>
      <div class="mgw-result">
        <div>XI ≈ <strong>${st.xi.toFixed(1)}</strong> ${st.chip === "bboost" ? `<span class="muted">(+BB ${st.benchPts.toFixed(1)})</span>` : st.chip === "3xc" ? `<span class="muted">(+TC ×3)</span>` : ""} ${st.hits ? `<span class="gain-neg">-${st.hits}</span>` : `<span class="muted">ฟรี</span>`}</div>
        <div>สุทธิ <strong class="ui-text-pos">${st.net.toFixed(1)}</strong></div>
        <div class="muted ui-fs-11">FT เหลือ ${st.ftEnd} • ITB เหลือ ${fmtCost(st.bankEnd)}</div>
      </div>
    </div>`;
  }).join("");

  box.innerHTML = `
    <div class="section-toolbar ui-mb-8">
      <div>
        <h3 class="ui-m0">🗓️ Multi-GW Transfer Planner (${mgwPlan.horizon} GW)</h3>
        <p class="muted" style="font-size:11.5px;margin:2px 0 0;">GW${startGw}–GW${startGw + mgwPlan.horizon - 1} • ชิปใช้ได้ครั้งเดียว/แผน • WC/FH ฟรีไม่เสีย Hit • FH กลับทีมเดิม • BB บวกสำรอง • TC ×3 กัปตัน</p>
      </div>
      <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
        <button type="button" id="mgwCloudSaveBtn" class="btn btn-ghost btn-sm" title="บันทึกแผนขึ้นคลาวด์ Google">☁️ บันทึก</button>
        <button type="button" id="mgwCloudRestoreBtn" class="btn btn-ghost btn-sm" title="โหลดแผนจากคลาวด์ Google">☁️ โหลด</button>
        <button type="button" id="mgwResetBtn" class="btn btn-ghost btn-sm" ${hasDeals ? "" : "disabled"}>ล้างแผน</button>
      </div>
    </div>
    <div class="mgw-plan-topline">
      <div class="mgw-joint-ctrl-group"><span class="mgw-joint-ctrl-label">ระยะ:</span>${hzBtns}</div>
      <div class="mgw-joint-ctrl-group"><span class="mgw-joint-ctrl-label">แผน:</span>${slotBtns}</div>
    </div>
    <div class="mgw-compare-strip">${cmpStrip}</div>
    ${mgwPlanChart(slotsSummary, holdSteps, startGw)}
    <div class="mgw-grid">${cols}</div>`;

  box.querySelectorAll(".mgw-out").forEach((sel) =>
    sel.addEventListener("change", (e) => {
      const g = Number(e.target.dataset.g);
      mgwDraft(g).outId = e.target.value ? Number(e.target.value) : undefined;
      renderMultiGwPlanner();
    })
  );
  box.querySelectorAll(".mgw-in").forEach((sel) =>
    sel.addEventListener("change", (e) => {
      const g = Number(e.target.dataset.g);
      mgwDraft(g).inId = e.target.value ? Number(e.target.value) : undefined;
      renderMultiGwPlanner();
    })
  );
  box.querySelectorAll(".mgw-add-btn").forEach((btn) =>
    btn.addEventListener("click", () => {
      const g = Number(btn.dataset.g);
      const d = mgwDraft(g);
      if (!d?.outId || !d?.inId) return;
      const s = mgwSlot();
      if (!s.deals[g]) s.deals[g] = [];
      s.deals[g].push({ outId: d.outId, inId: d.inId });
      s.draft[g] = {};
      mgwSaveLocal();
      renderMultiGwPlanner();
    })
  );
  box.querySelectorAll(".mgw-rm").forEach((btn) =>
    btn.addEventListener("click", () => {
      const s = mgwSlot();
      const g = Number(btn.dataset.g);
      (s.deals[g] || []).splice(Number(btn.dataset.i), 1);
      mgwSaveLocal();
      renderMultiGwPlanner();
    })
  );
  box.querySelectorAll(".mgw-chip-select").forEach((sel) =>
    sel.addEventListener("change", (e) => {
      const s = mgwSlot();
      const g = Number(e.target.dataset.g);
      if (e.target.value) s.chips[g] = e.target.value;
      else delete s.chips[g];
      mgwSaveLocal();
      renderMultiGwPlanner();
    })
  );
  box.querySelectorAll(".mgw-slot-btn").forEach((b) =>
    b.addEventListener("click", () => {
      mgwPlan.activeSlot = b.dataset.mgwSlot;
      renderMultiGwPlanner();
    })
  );
  box.querySelectorAll(".mgw-cmp-item").forEach((b) =>
    b.addEventListener("click", () => {
      mgwPlan.activeSlot = b.dataset.mgwSlot;
      renderMultiGwPlanner();
    })
  );
  box.querySelectorAll("[data-mgw-plan-hz]").forEach((b) =>
    b.addEventListener("click", () => {
      mgwPlan.horizon = Number(b.dataset.mgwPlanHz);
      renderMultiGwPlanner();
    })
  );
  $("#mgwResetBtn")?.addEventListener("click", () => { mgwResetPlan(); renderMultiGwPlanner(); });
  $("#mgwCloudSaveBtn")?.addEventListener("click", mgwCloudSave);
  $("#mgwCloudRestoreBtn")?.addEventListener("click", mgwCloudRestore);
}

/* ==================== TAB 3: WILDCARD / FREE HIT ==================== */

function renderWcTags() {
  $("#wcLockedTags").innerHTML = state.wcLocked
    .map((x) => `<span class="tag-chip lock">🔒 ${escHtml(x.label)} <button data-rm-lock="${x.id}">×</button></span>`)
    .join("");
  $("#wcExcludedTags").innerHTML = state.wcExcluded
    .map((x) => `<span class="tag-chip excl">🚫 ${escHtml(x.label)} <button data-rm-excl="${x.id}">×</button></span>`)
    .join("");

  $$("[data-rm-lock]").forEach((b) =>
    b.addEventListener("click", () => {
      state.wcLocked = state.wcLocked.filter((x) => x.id !== Number(b.dataset.rmLock));
      renderWcTags();
      syncProfileToCloud({ wcLocked: state.wcLocked });
    })
  );
  $$("[data-rm-excl]").forEach((b) =>
    b.addEventListener("click", () => {
      state.wcExcluded = state.wcExcluded.filter((x) => x.id !== Number(b.dataset.rmExcl));
      renderWcTags();
      syncProfileToCloud({ wcExcluded: state.wcExcluded });
    })
  );
}

/* Item 10: Wildcard / Free Hit presets. They only add to the optimizer's excluded_ids for the request;
   the user's own Lock/Exclude lists are not modified. */
const WC_PRESETS = {
  differential: { label: "Differential", hint: "ตัด EO ≥ 15% (เน้นนักเตะที่คนถือน้อย)" },
  template: { label: "Template", hint: "ตัด EO < 15% (เน้นนักเตะยอดนิยม)" },
  easy5: { label: "Easy 5-GW", hint: "ตัดทีมที่ FDR เฉลี่ย 5 นัดแรก > 2.5" },
};

function wcPresetExcludedIds() {
  const key = state.wcPreset;
  if (!key) return [];
  const lockedSet = new Set(state.wcLocked.map((x) => Number(x.id)));
  let test;
  if (key === "differential") test = (p) => Number(p.selected_by_percent || 0) >= 15;
  else if (key === "template") test = (p) => Number(p.selected_by_percent || 0) < 15;
  else if (key === "easy5") {
    const ease = fixtureEaseByTeam(state.fixturesData, 5); // ease = 6 - avg FDR → avgFDR > 2.5 ⇔ ease < 3.5
    if (!ease.size) return [];
    test = (p) => {
      const e = ease.get(Number(p.team_id));
      return e !== undefined && e < 3.5;
    };
  } else return [];
  return (state.playersIndex || [])
    .filter((p) => test(p) && !lockedSet.has(Number(p.id)))
    .map((p) => Number(p.id));
}

function renderWcPresetUi() {
  $$("[data-wc-preset]").forEach((b) => b.classList.toggle("is-active", b.dataset.wcPreset === state.wcPreset));
  const status = $("#wcPresetStatus");
  if (!status) return;
  if (!state.wcPreset) {
    status.textContent = "ไม่มีธีม — ใช้เฉพาะ Lock/ตัดออกที่ตั้งเอง";
    return;
  }
  const cfg = WC_PRESETS[state.wcPreset];
  const n = wcPresetExcludedIds().length;
  const noFixtures = state.wcPreset === "easy5" && !state.fixturesData;
  status.textContent = noFixtures
    ? `${cfg.label}: ยังไม่มีข้อมูลโปรแกรม (โหลดทีมก่อน)`
    : `${cfg.label}: ${cfg.hint} • ตัดออก ${n} คนในคำขอนี้`;
}

async function runWildcardOptimizer() {
  showError("");
  const mode = $("#wcModeSelect").value;
  const budget = Math.round(parseFloat($("#wcBudgetInput").value || "100.0") * 10);
  const targetGw = $("#wcTargetGwSelect")?.value ? Number($("#wcTargetGwSelect").value) : null;
  try {
    showLoading(`กำลังจัดทีม 15 คนสำหรับ ${targetGw ? "GW" + targetGw : "GW ถัดไป"}...`);
    const mwParts = getModelWeightsParam().split(",").map(Number);
    const modelWeights = {
      prev_max: mwParts[0] ?? 10,
      l5: mwParts[1] ?? 35,
      season: mwParts[2] ?? 25,
      l3: mwParts[3] ?? 15,
      l1: mwParts[4] ?? 10,
      l10: mwParts[5] ?? 5,
      venue: mwParts[6] ?? 30,
    };
    const res = await apiPost("/api/optimize-squad", {
      mode,
      budget,
      target_gw: targetGw,
      locked_ids: state.wcLocked.map((x) => x.id),
      excluded_ids: [...new Set([...state.wcExcluded.map((x) => x.id), ...wcPresetExcludedIds()])],
      model_weights: modelWeights,
    });
    if (!res.valid) {
      showError((res.errors || ["จัดทีมไม่สำเร็จ"]).join(" | "));
      return;
    }

    $("#wcResultArea").classList.remove("hidden");
    const lu = res.lineup;
    $("#wcResultTitle").textContent = `${mode === "freehit" ? "Free Hit" : "Wildcard"} • แผน ${lu.formation} (GW${lu.gw})`;
    $("#wcResultSub").textContent = `ใช้งบ ${fmtCost(res.total_cost)} / ${fmtCost(res.budget)} (เหลือ ${fmtCost(res.bank_left)})`;
    $("#wcNextXpts").textContent = res.next_gw_xpts.toFixed(1);

    renderPitchNodes(lu, "wc");

    $("#wcBreakdown").innerHTML = `
      <div class="muted" style="margin-bottom:8px;">รวม ${(res.gw_breakdown || []).length || 5} สัปดาห์: <strong style="color:var(--text)">${res.horizon_xpts.toFixed(1)} แต้ม</strong></div>
      ${(res.gw_breakdown || [])
        .map((g) => `<div class="swap-line" style="margin-bottom:5px;"><span>GW${g.gw} (${g.formation})</span><strong>${g.xpts.toFixed(1)}</strong></div>`)
        .join("")}
    `;

    $("#wcFullList").innerHTML = [...lu.starters, ...lu.bench]
      .map(
        (p) => `
      <div class="swap-line" style="margin-bottom:5px;">
        <span><span class="pos-pill pos-${p.pos}">${escHtml(p.pos_name)}</span> <strong>${escHtml(p.web_name)}</strong> <span class="muted">${escHtml(p.team_short)}</span></span>
        <span>${fmtCost(p.now_cost)} • <strong>${p.xpts.toFixed(1)}</strong></span>
      </div>`
      )
      .join("");
  } catch (err) {
    showError(`จัดทีมไม่สำเร็จ: ${err.message || "เกิดข้อผิดพลาด"}`);
  } finally {
    hideLoading();
  }
}

/* ==================== WILDCARD / FREE HIT MODE SWITCH ==================== */

// Squad sell value + bank in tenths (the budget a WC/FH can actually spend); null without a team
function teamBudgetTenths() {
  const mgr = state.teamData?.manager;
  if (!mgr) return null;
  const v = Number(mgr.total_sellable_value || 0);
  return v > 0 ? v : null;
}

function syncWcModeUi() {
  const mode = $("#wcModeSelect")?.value || "wildcard";
  $$("[data-wcx-mode]").forEach((b) => {
    const on = b.dataset.wcxMode === mode;
    b.classList.toggle("is-active", on);
    b.setAttribute("aria-pressed", String(on));
  });
  const run = $("#runWcBtn");
  if (run) run.textContent = mode === "freehit" ? "⚡ จัดทีม Free Hit" : "⚡ จัดทีม Wildcard";
  updateWcSummary();
}

function updateWcSummary() {
  const el = $("#wcxSummary");
  if (!el) return;
  const mode = $("#wcModeSelect")?.value === "freehit" ? "Free Hit • คิดแต้มนัดเดียว" : "Wildcard • คิดแต้ม 5 นัด";
  const gw = $("#wcTargetGwSelect")?.value;
  const budget = parseFloat($("#wcBudgetInput")?.value || "0");
  el.textContent = `${mode}${gw ? ` • เริ่ม GW${gw}` : ""} • งบ £${Number.isFinite(budget) ? budget.toFixed(1) : "-"}m`;
}

function setWcMode(mode) {
  const sel = $("#wcModeSelect");
  if (!sel || sel.value === mode) return syncWcModeUi();
  sel.value = mode;
  if (mode === "freehit") {
    // Free Hit is played on the next GW with the money you actually have
    const b = teamBudgetTenths();
    if (b) $("#wcBudgetInput").value = (b / 10).toFixed(1);
    const gwSel = $("#wcTargetGwSelect");
    if (gwSel?.options.length) gwSel.value = gwSel.options[0].value;
  }
  sel.dispatchEvent(new Event("change"));
  syncWcModeUi();
}


/* ==================== MULTI-GW TRANSFER & CHIP PLANNER (วางแผนล่วงหน้า 4–6 GW) ====================
 * Interactive planner that POSTs user-defined steps to /api/multi-gw-plan and renders per-GW results:
 * FT accrual (max 5), -4 per extra transfer, WC/FH free with FT preserved, BB bench points,
 * TC captain x3, FH squad revert, budget / 3-per-club / 15-man warnings, Roll-FT baseline comparison.
 * Persists steps to localStorage keyed fpl_mgw_plan_<teamId>.
 */

const MGW_EVAL_CHIP_LABEL = { "": "ไม่มีชิป", wildcard: "🃏 WC", freehit: "🎯 FH", bboost: "🪑 BB", "3xc": "👑 TC" };

const mgwEval = {
  teamId: null,
  startGw: null,
  horizon: 4,
  steps: {}, // gw -> {transfers:[{outId,inId}], chip:"", captain_id:null|null}
  loading: false,
  data: null,
  activeGw: null,
  sellMark: null, // out id marked for sale in the active GW (UI draft, not yet a confirmed transfer)
  search: "", // replacement search text for the active GW
  timer: null,
  seq: 0,
  lastPayload: "",
};

function mgwEvalLocalKey() { return `fpl_mgw_plan_${mgwEval.teamId || state.teamId}`; }
function mgwNextGw() { return Number(state.overview?.gw_ctx?.next_gw || state.transferData?.gws?.[0] || 1); }
function mgwEvalStep(gw) {
  const s = mgwEval.steps[gw];
  return s && s.transfers ? s : { transfers: [], chip: "", captain_id: null };
}
function mgwEvalPayload() {
  const gws = (mgwEval.data && mgwEval.data.gws) || [];
  return {
    team_id: state.teamId,
    start_gw: mgwEval.startGw || mgwNextGw(),
    horizon: mgwEval.horizon,
    steps: gws.map((gw) => {
      const s = mgwEvalStep(gw);
      return {
        gw: Number(gw),
        transfers_out: (s.transfers || []).map((t) => Number(t.outId)),
        transfers_in: (s.transfers || []).map((t) => Number(t.inId)),
        chip: s.chip || null,
        captain_id: s.captain_id ? Number(s.captain_id) : null,
      };
    }),
  };
}

function mgwEvalLoadLocal() {
  try {
    const raw = localStorage.getItem(mgwEvalLocalKey());
    if (!raw) return false;
    const v = JSON.parse(raw);
    if (!v || v.v !== 1) return false;
    mgwEval.horizon = [4, 5, 6].includes(Number(v.horizon)) ? Number(v.horizon) : 4;
    mgwEval.startGw = Number(v.startGw) || null;
    mgwEval.steps = v.steps && typeof v.steps === "object" && !Array.isArray(v.steps) ? v.steps : {};
    return true;
  } catch { return false; }
}
function mgwEvalSaveLocal() {
  try {
    localStorage.setItem(mgwEvalLocalKey(), JSON.stringify({
      v: 1, horizon: mgwEval.horizon, startGw: mgwEval.startGw, steps: mgwEval.steps, savedAt: Date.now(),
    }));
  } catch {}
}
function mgwEvalReset() {
  mgwEval.steps = {};
  mgwEval.sellMark = null;
  mgwEval.data = null;
  mgwEval.lastPayload = "";
  mgwEval.startGw = null;
  mgwEval.horizon = 4;
  try { localStorage.removeItem(mgwEvalLocalKey()); } catch {}
  showQuickToast("รีเซ็ตแผนวางแผนล่วงหน้าแล้ว");
  mgwEvalDebounce();
}

function mgwEvalFetch() {
  if (!state.teamId) return;
  const epoch = teamEpoch;
  const seq = ++mgwEval.seq;
  const payload = mgwEvalPayload();
  const key = JSON.stringify(payload);
  if (key === mgwEval.lastPayload && mgwEval.data) return;
  mgwEval.loading = true;
  mgwEval.lastPayload = key;
  renderMgwEvalPanel();
  apiPost("/api/multi-gw-plan", payload)
    .then((res) => {
      if (!isTeamContext(state.teamId, epoch) || seq !== mgwEval.seq) return;
      mgwEval.data = res;
      if (!mgwEval.activeGw || !Array.isArray(res.gws) || !res.gws.includes(mgwEval.activeGw)) {
        mgwEval.activeGw = res.gws?.[0] || null;
      }
      mgwEvalSaveLocal();
    })
    .catch((err) => {
      if (isTeamContext(state.teamId, epoch)) {
        showError("คำนวณแผนวางแผนล่วงหน้าไม่สำเร็จ: " + (err.message || ""));
      }
    })
    .finally(() => {
      if (isTeamContext(state.teamId, epoch)) {
        mgwEval.loading = false;
        renderMgwEvalPanel();
      }
    });
}
function mgwEvalDebounce() {
  if (mgwEval.timer) clearTimeout(mgwEval.timer);
  mgwEval.timer = setTimeout(mgwEvalFetch, 400);
}

function mgwEvalSetChip(gw, chip) {
  const usedElsewhere = Object.entries(mgwEval.steps).some(([g2, s]) => String(g2) !== String(gw) && s.chip === chip);
  if (chip && usedElsewhere) {
    showError(`ใช้ชิป ${MGW_EVAL_CHIP_LABEL[chip]} ไปแล้วในอีกสัปดาห์หนึ่ง`);
    renderMgwEvalPanel();
    return;
  }
  const s = mgwEvalStep(gw);
  s.chip = chip || "";
  mgwEval.steps[gw] = s;
  mgwEval.lastPayload = "";
  mgwEvalSaveLocal();
  mgwEvalDebounce();
}
function mgwEvalSetCaptain(gw, captainId) {
  const s = mgwEvalStep(gw);
  s.captain_id = captainId ? Number(captainId) : null;
  mgwEval.steps[gw] = s;
  mgwEval.lastPayload = "";
  mgwEvalSaveLocal();
  mgwEvalDebounce();
}
function mgwEvalAddTransfer(gw, outId, inId) {
  const s = mgwEvalStep(gw);
  if (s.transfers.some((t) => t.outId === outId || t.inId === inId)) return;
  s.transfers.push({ outId: Number(outId), inId: Number(inId) });
  mgwEval.steps[gw] = s;
  mgwEval.sellMark = null;
  mgwEval.lastPayload = "";
  mgwEvalSaveLocal();
  mgwEvalDebounce();
}
function mgwEvalRemoveTransfer(gw, index) {
  const s = mgwEvalStep(gw);
  s.transfers.splice(index, 1);
  mgwEval.steps[gw] = s;
  mgwEval.lastPayload = "";
  mgwEvalSaveLocal();
  mgwEvalDebounce();
}

function mgwEvalFdrClass(fdr) {
  const f = Math.round(Number(fdr || 3));
  return `pdt-fdr f${Math.max(1, Math.min(5, f))}`;
}

function renderMgwEvalPanel() {
  const box = $("#tr-sub-mgw");
  if (!box) return;
  if (!state.teamId) {
    box.innerHTML = `<p class="mgw-empty">โหลดทีมก่อนถึงจะวางแผนย้ายตัวล่วงหน้าได้</p>`;
    return;
  }
  if (!state.transferData) {
    box.innerHTML = `<p class="mgw-empty">กำลังโหลดข้อมูลทีม …</p>`;
    return;
  }
  if (mgwEval.teamId !== state.teamId) {
    mgwEval.teamId = state.teamId;
    mgwEval.startGw = null;
    mgwEval.horizon = 4;
    mgwEval.steps = {};
    mgwEval.activeGw = null;
    mgwEval.sellMark = null;
    mgwEval.data = null;
    mgwEval.lastPayload = "";
    if (!mgwEvalLoadLocal()) mgwEval.startGw = mgwNextGw();
  }
  if (!mgwEval.startGw) mgwEval.startGw = mgwNextGw();
  if (!mgwEval.data) mgwEvalDebounce();

  const data = mgwEval.data;
  const gws = Array.isArray(data?.gws) ? data.gws : [];
  const stepsByGw = new Map(Array.isArray(data?.steps) ? data.steps.map((s) => [s.gw, s]) : []);
  const activeGw = mgwEval.activeGw || (gws[0] || null);
  mgwEval.activeGw = activeGw;
  const step = activeGw ? stepsByGw.get(activeGw) : null;
  const netGain = data ? Number(data.net_gain || 0) : 0;

  const hzPills = [4, 5, 6].map(
    (h) => `<button type="button" class="mgw-pill${mgwEval.horizon === h ? " is-active" : ""}" data-mgw-eval-hz="${h}">${h} GW</button>`
  ).join("");

  const warnHtml = data && data.warnings && data.warnings.length
    ? `<div class="mgw-warn"><span class="mgw-warn-mark">⚠️</span><div>${data.warnings.map((w) => escHtml(w)).join(" • ")}</div></div>`
    : "";

  const kpis = `
    <div class="mgw-kpis">
      <div class="mgw-kpi"><span>แต้มสุทธิรวม (แผนที่วาง)</span><strong>${data ? data.plan_total_net_xpts.toFixed(1) : "–"}</strong></div>
      <div class="mgw-kpi"><span>แต้มรวมไม่ย้ายตัว (Roll FT)</span><strong>${data ? data.baseline_total_xpts.toFixed(1) : "–"}</strong></div>
      <div class="mgw-kpi"><span class="muted">ได้เปรียบสุทธิ</span><strong class="${netGain >= 0 ? "gain-pos" : "gain-neg"}">${netGain >= 0 ? "+" : ""}${netGain.toFixed(1)} xPts</strong></div>
      <div class="mgw-kpi"><span>Hit ทั้งหมด</span><strong class="gain-neg">${data ? -Number(data.total_hits || 0) : 0}</strong></div>
    </div>`;

  const timeline = gws.map((gw) => {
    const s = stepsByGw.get(gw) || {};
    const active = gw === activeGw;
    const tags = [];
    if (s.chip) tags.push(`<span class="mgw-chip-badge is-chip">${MGW_EVAL_CHIP_LABEL[s.chip] || s.chip}</span>`);
    if (s.hit_cost > 0) tags.push(`<span class="mgw-hit">-${s.hit_cost}</span>`);
    else tags.push(`<span class="mgw-free">ฟรี</span>`);
    return `
      <div class="mgw-gw-card${active ? " is-active" : ""}" data-mgw-eval-gw="${gw}" role="button" tabindex="0">
        <div class="mgw-gw-name">GW${gw}</div>
        <div class="mgw-gw-meta">${tags.join(" ")}<span class="mgw-gw-meta-r">FT <strong>${s.ft_after ?? "–"}</strong> • ITB ${fmtCost(s.bank_after ?? 0)}</span></div>
        <div class="mgw-gw-val">${Number(s.gw_net_xpts ?? 0).toFixed(1)}</div>
        <div class="muted ui-fs-11">${Number(s.gw_net_xpts ?? 0).toFixed(1)} สุทธิ ${s.hit_cost ? `(หัก ${s.hit_cost})` : "ฟรี"} • ไม่ย้ายตัว ${Number(s.baseline_xpts ?? 0).toFixed(1)}</div>
      </div>`;
  }).join("");

  const chartHtml = data
    ? `<div class="mgw-chart-box">
      <div class="mgw-chart-head"><strong>📊 แต้มต่อสัปดาห์: แผนที่วาง (สุทธิ) vs ไม่ย้ายตัว (Roll FT)</strong><span class="muted ui-fs-11">หักค่า Hit แล้ว</span></div>
      <svg viewBox="0 0 700 250" class="mgw-bar-chart" role="img" aria-label="เปรียบเทียบแต้มสุทธิของแผนกับการไม่ย้ายตัวแยกตาม GW">
        ${mgwEvalChartBars(data)}
      </svg>
      <div class="mgw-legend">
        <span class="mgw-legend-item"><i class="mgw-legend-swatch" style="background:var(--brand)"></i>แผนที่วาง (สุทธิ)</span>
        <span class="mgw-legend-item"><i class="mgw-legend-swatch" style="background:var(--muted);opacity:0.55;border-style:dashed"></i>ไม่ย้ายตัว (Roll FT)</span>
      </div>
    </div>`
    : `<div class="mgw-empty">กำลังคำนวณแผนจากเซิร์ฟเวอร์ …</div>`;

  const activeHtml = step ? renderMgwEvalActiveGw(step, data) : `<div class="mgw-empty">เลือกสัปดาห์จากแถบด้านบนเพื่อเริ่มวางแผน</div>`;

  box.innerHTML = `
    <div class="mgw-root">
      <div class="mgw-toolbar">
        <div>
          <h3 class="ui-m0">🗓️ วางแผนย้ายตัวล่วงหน้า (Multi-GW)</h3>
          <p class="muted ui-fs-11" style="margin:2px 0 0;">เริ่ม GW${mgwEval.startGw} • มองล่วงหน้า <span id="mgwEvalHzLabel">${mgwEval.horizon}</span> GW • บันทึกอัตโนมัติในเครื่อง</p>
        </div>
        <div style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;">
          <span class="muted">ระยะ:</span>${hzPills}
          <span class="muted">เริ่ม:</span><input type="number" id="mgwEvalStartGw" min="1" max="38" value="${mgwEval.startGw}" />
          <button type="button" class="btn btn-secondary btn-sm" data-mgw-eval="save">💾 บันทึกแผน</button>
          <button type="button" class="btn btn-secondary btn-sm" data-mgw-eval="reset"${!stepHasDeals(data) ? " disabled" : ""}>ล้างแผน</button>
        </div>
      </div>
      ${warnHtml}
      ${kpis}
      <div class="mgw-timeline">${timeline}</div>
      ${chartHtml}
      <div class="mgw-builder">${activeHtml}</div>
    </div>`;

  // ---- wiring (delegated-safe: re-bound on every render) ----
  $$("[data-mgw-eval-hz]").forEach((b) => {
    b.addEventListener("click", () => {
      mgwEval.horizon = Number(b.dataset.mgwEvalHz);
      mgwEval.data = null;
      mgwEvalDebounce();
    });
  });
  const startInp = $("#mgwEvalStartGw");
  if (startInp) {
    startInp.addEventListener("change", (e) => {
      const v = Math.max(1, Math.min(38, Number(e.target.value) || 1));
      if (v !== mgwEval.startGw) {
        mgwEval.startGw = v;
        mgwEval.data = null;
        mgwEvalDebounce();
      }
    });
  }
  const searchInp = box.querySelector("#mgwEvalSearch");
  if (searchInp) {
    searchInp.value = mgwEval.search || "";
    searchInp.addEventListener("input", (e) => {
      mgwEval.search = e.target.value || "";
      renderMgwEvalPanel();
    });
  }
  $$("[data-mgw-eval]").forEach((b) => {
    b.addEventListener("click", () => {
      if (b.dataset.mgwEval === "save") { mgwEvalSaveLocal(); showQuickToast("บันทึกแผนวางแผนล่วงหน้าแล้ว (ในเครื่อง)"); }
      else if (b.dataset.mgwEval === "reset") { mgwEvalReset(); }
    });
  });
  $$("[data-mgw-eval-gw]").forEach((b) => {
    b.addEventListener("click", () => { mgwEval.activeGw = Number(b.dataset.mgwEvalGw); renderMgwEvalPanel(); });
  });
  box.querySelectorAll("[data-mgw-eval-sell]").forEach((b) => {
    b.addEventListener("click", () => {
      const id = Number(b.dataset.mgwEvalSell);
      mgwEval.sellMark = mgwEval.sellMark === id ? null : id;
      renderMgwEvalPanel();
    });
  });
  box.querySelectorAll("[data-mgw-eval-add]").forEach((b) => {
    b.addEventListener("click", () => {
      mgwEvalAddTransfer(activeGw, mgwEval.sellMark, Number(b.dataset.mgwEvalAdd));
    });
  });
  box.querySelectorAll("[data-mgw-eval-rm]").forEach((b) => {
    b.addEventListener("click", () => {
      mgwEvalRemoveTransfer(activeGw, Number(b.dataset.mgwEvalRm));
    });
  });
  box.querySelectorAll("[data-mgw-eval-chip]").forEach((sel) => {
    sel.addEventListener("change", (e) => mgwEvalSetChip(sel.dataset.g, sel.value));
  });
  box.querySelectorAll("[data-mgw-eval-captain]").forEach((sel) => {
    sel.addEventListener("change", (e) => mgwEvalSetCaptain(sel.dataset.g, sel.value));
  });
}

function stepHasDeals(data) {
  return Array.isArray(data?.steps) && data.steps.some((s) => (s.transfers || []).length > 0 || s.chip);
}

function renderMgwEvalActiveGw(step, data) {
  const g = step.gw;
  const s = mgwEvalStep(g);
  const chipUsedElsewhere = Object.entries(mgwEval.steps).some(([g2, s2]) => String(g2) !== String(g) && s2.chip === s.chip);
  const marked = mgwEval.sellMark ? step.squad.find((p) => p.id === mgwEval.sellMark) : null;
  const squadIds = new Set(step.squad.map((p) => p.id));
  const inIds = new Set((s.transfers || []).map((t) => t.inId));
  const sellPrice = marked ? marked.sell_price : 0;
  const budgetCap = (step.bank_before ?? 0) + sellPrice;
  const outPos = marked ? marked.pos : null;

  const chipOpts = ["", "wildcard", "freehit", "bboost", "3xc"].map((k) => {
    const used = chipUsedElsewhere && k !== s.chip;
    return `<option value="${k}"${s.chip === k ? " selected" : ""}${used ? " disabled" : ""}>${MGW_EVAL_CHIP_LABEL[k]}${used ? " (ใช้แล้วในอีก GW)" : ""}</option>`;
  }).join("");

  const capOpts = [`<option value="">อัตโนมัติ (แนะนำ)</option>`]
    .concat(step.squad.map((p) => `<option value="${p.id}"${step.captain_id === p.id ? " selected" : ""}>${escHtml(p.web_name)} (${p.pos_name})${step.captain_id === p.id ? " • กัปตัน" : ""}</option>`))
    .join("");

  const dealRows = (s.transfers || []).map((t, i) => {
    const out = step.squad.find((p) => p.id === t.outId);
    const inP = (state.playersIndex || []).find((p) => Number(p.id) === Number(t.inId));
    const delta = Number(inP?.now_cost ?? 0) - Number(out?.sell_price ?? 0);
    return `
      <div class="mgw-deal">
        <span class="mgw-deal-out">${escHtml(out?.web_name || "?")}</span>
        <span class="mgw-deal-arrow">➔</span>
        <span class="mgw-deal-in">${escHtml(inP?.web_name || "?")}</span>
        <span class="mgw-deal-cost">${delta >= 0 ? "+" : ""}${fmtCost(delta)}</span>
        <button type="button" class="mgw-deal-rm" data-mgw-eval-rm="${i}" title="ลบดีลนี้">×</button>
      </div>`;
  }).join("") || `<div class="muted ui-fs-11">ยังไม่มีดีลสำหรับ GW${g}</div>`;

  // replacement candidates for the marked-out player
  let replaceHtml = "";
  if (marked && outPos) {
    const q = (mgwEval.search || "").toLowerCase();
    const cands = (state.playersIndex || [])
      .filter((p) => Number(p.pos) === outPos)
      .filter((p) => !squadIds.has(Number(p.id)))
      .filter((p) => !inIds.has(Number(p.id)))
      .filter((p) => p.status !== "u")
      .filter((p) => Number(p.now_cost || 0) <= budgetCap)
      .filter(
        (p) =>
          !q ||
          p.web_name.toLowerCase().includes(q) ||
          (p.full_name || "").toLowerCase().includes(q) ||
          (p.team_short || "").toLowerCase().includes(q)
      )
      .sort((a, b) => Number(b.horizon_xpts || 0) - Number(a.horizon_xpts || 0))
      .slice(0, 20);
    replaceHtml = `
      <div class="mgw-replace">
        <div style="display:flex;gap:6px;align-items:center;margin-bottom:4px;">
          <strong class="mgw-cap">ขายออก: ${escHtml(marked.web_name)} (${fmtCost(marked.now_cost)}) → งบซื้อสูงสุด ${fmtCost(budgetCap)}</strong>
        </div>
        <div class="mgw-search-row">
          <input type="text" id="mgwEvalSearch" placeholder="ค้นหาตัวแทนตำแหน่ง ${MGW_POS_LABEL[outPos] || ""} ..." />
        </div>
        <div class="mgw-cand-list">
          ${cands.map((p) => {
            const fdr = p.next_fdr != null ? Number(p.next_fdr) : null;
            return `
              <div class="mgw-cand-row" data-mgw-eval-add="${p.id}">
                <div class="mgw-cand-info">
                  <div class="mgw-cand-name">${escHtml(p.web_name)}</div>
                  <div class="mgw-cand-meta">
                    <span class="mgw-pos">${p.pos_name}</span>
                    <span>${escHtml(p.team_short || "")}</span>
                    ${fdr ? `<span class="mgw-fdr ${mgwEvalFdrClass(fdr)}">${fdr}</span>` : ""}
                  </div>
                </div>
                <div class="mgw-cand-meta">${fmtCost(p.now_cost)} • ${Number(p.horizon_xpts || 0).toFixed(1)} xPts</div>
                <button type="button" class="mgw-cand-add">+ เพิ่ม</button>
              </div>`;
          }).join("") || `<div class="muted ui-fs-11">ไม่มีตัวเลือกที่พอดีงบและตำแหน่ง</div>`}
        </div>
      </div>`;
  }

  const squadCards = step.squad.map((p) => {
    const isSell = mgwEval.sellMark === p.id;
    const isCap = step.captain_id === p.id;
    return `
      <div class="mgw-squad-card${isSell ? " is-sell" : ""}${isCap ? " is-selected" : ""}" data-mgw-eval-sell="${p.id}" title="${isCap ? "กัปตันสัปดาห์นี้" : ""}">
        <span class="mgw-pos">${p.pos_name}</span>
        <div class="mgw-name">${escHtml(p.web_name)}${isCap ? " <span style='font-size:10px;'>©</span>" : ""}</div>
        <div class="mgw-team">${escHtml(p.team)}</div>
        <div class="mgw-line"><span class="mgw-price">${fmtCost(p.now_cost)}</span><span class="mgw-xpts">${p.xpts.toFixed(1)} xPts</span></div>
        ${isSell ? '<span class="mgw-mark">🗑️</span>' : ""}
      </div>`;
  }).join("");

  return `
    <div class="mgw-control">
      <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-bottom:6px;">
        <strong>GW${g}</strong>
        <span class="muted mgw-meta">FT ${step.ft_before} → ${step.ft_after} ${step.hit_cost ? `<span class="gain-neg">(-${step.hit_cost})</span>` : "<span class='muted'>ฟรี</span>"} • ITB ${fmtCost(step.bank_before)} → ${fmtCost(step.bank_after)}</span>
        <span class="mgw-chip-badge${s.chip ? " is-chip" : ""}">${s.chip ? MGW_EVAL_CHIP_LABEL[s.chip] : "–"}</span>
      </div>
      <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;">
        <label class="mgw-field"><span class="muted ui-fs-11">ชิป</span><select class="mgw-chip-select" data-g="${g}" aria-label="เลือกชิป GW${g}">${chipOpts}</select></label>
        <label class="mgw-field"><span class="muted ui-fs-11">กัปตัน</span><select class="mgw-captain-select" data-g="${g}" aria-label="เลือกกัปตัน GW${g}">${capOpts}</select></label>
        ${chipUsedElsewhere && s.chip ? `<span class="mgw-warn" style="padding:0;margin:0;font-size:11.5px;">⚠️ ชิปนี้ใช้ไปแล้วในอีก GW</span>` : ""}
      </div>
      ${step.warnings && step.warnings.length ? `<div class="mgw-warn"><span class="mgw-warn-mark">⚠️</span><div>${step.warnings.map((w) => escHtml(w)).join(" • ")}</div></div>` : ""}
    </div>
    <div>
      <div style="display:flex;gap:8px;align-items:center;margin-bottom:6px;">
        <strong style="font-size:13px;">ทีม 15 คน — แตะคนที่จะขายออก</strong>
        <span class="muted ui-fs-11">${marked ? `งบซื้อสูงสุด ${fmtCost(budgetCap)}` : ""}</span>
      </div>
      <div class="mgw-card-grid">${squadCards}</div>
      ${replaceHtml}
      <div class="mgw-deals"><strong style="font-size:12px;">ดีลที่เพิ่มไว้ GW${g}</strong>${dealRows}</div>
      <div class="mgw-result">
        <div class="mgw-res-line"><span class="mgw-res-label">XI คาดหวัง</span><span class="mgw-res-val">${Number(step.gw_xpts).toFixed(1)}</span></div>
        <div class="mgw-res-line"><span class="mgw-res-label">สุทธิหลังหัก Hit</span><span class="mgw-res-val ${step.hit_cost ? "gain-neg" : ""}">${step.gw_net_xpts.toFixed(1)}</span></div>
        <div class="mgw-res-line"><span class="mgw-res-label">ไม่ย้ายตัว (Roll FT)</span><span class="mgw-res-val muted">${step.baseline_xpts.toFixed(1)}</span></div>
        <div class="mgw-res-line"><span class="mgw-res-label">แผน</span><span class="mgw-res-val">${step.formation}</span></div>
        <div class="mgw-res-line"><span class="mgw-res-label">กัปตัน</span><span class="mgw-res-val">${escHtml(step.captain_name || "-")}</span></div>
      </div>
    </div>`;
}

function mgwEvalChartBars(data) {
  const gws = data.gws || [];
  const stepsByGw = new Map(data.steps.map((s) => [s.gw, s]));
  if (!gws.length) return "";
  const W = 700, H = 250, padL = 60, padR = 26, padT = 34, padB = 42;
  const plotW = W - padL - padR, plotH = H - padT - padB;
  const vals = gws.flatMap((gw) => [stepsByGw.get(gw)?.gw_net_xpts ?? 0, stepsByGw.get(gw)?.baseline_xpts ?? 0]);
  const maxV = Math.max(8, ...vals);
  const gridY = [0, maxV / 2, maxV];
  const xOf = (i) => padL + (i / Math.max(1, gws.length - 1)) * plotW;
  const grid = gridY.map((v) => {
    const y = (padT + plotH - (v / maxV) * plotH).toFixed(1);
    return `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="var(--border-subtle)" stroke-width="1" opacity="0.6" /><text x="${padL - 6}" y="${(Number(y) + 3).toFixed(1)}" text-anchor="end" class="mgw-svg-axis">${Math.round(v)}</text>`;
  }).join("");
  const labels = gws.map((gw, i) => `<text x="${xOf(i).toFixed(1)}" y="${H - 7}" text-anchor="middle" class="mgw-svg-axis">GW${gw}</text>`).join("");
  const bars = gws.map((gw, i) => {
    const s = stepsByGw.get(gw) || {};
    const net = Number(s.gw_net_xpts || 0);
    const base = Number(s.baseline_xpts || 0);
    const bw = (plotW / gws.length) * 0.34;
    const cx = xOf(i);
    const x1 = (cx - bw - 5).toFixed(1);
    const x2 = (cx + 5).toFixed(1);
    const yNet = (padT + plotH - (net / maxV) * plotH).toFixed(1);
    const yBase = (padT + plotH - (base / maxV) * plotH).toFixed(1);
    const hNet = (plotH - (net / maxV) * plotH).toFixed(1);
    const hBase = (plotH - (base / maxV) * plotH).toFixed(1);
    return `
      <rect x="${x1}" y="${yNet}" width="${bw.toFixed(1)}" height="${hNet}" fill="var(--brand)" /><title>GW${gw} แผน: ${net.toFixed(1)}</title>
      <rect x="${x2}" y="${yBase}" width="${bw.toFixed(1)}" height="${hBase}" fill="var(--muted)" opacity="0.55" /><title>GW${gw} Roll FT: ${base.toFixed(1)}</title>
      <text x="${(cx - bw / 2).toFixed(1)}" y="${(Number(yNet) - 5).toFixed(1)}" text-anchor="middle" class="mgw-svg-val">${net.toFixed(1)}</text>
      <text x="${(cx + bw / 2).toFixed(1)}" y="${(Number(yBase) - 5).toFixed(1)}" text-anchor="middle" class="mgw-svg-val muted">${base.toFixed(1)}</text>`;
  }).join("");
  return `<line x1="${padL}" y1="${padT + plotH}" x2="${W - padR}" y2="${padT + plotH}" stroke="var(--border-subtle)" stroke-width="1" />${grid}${labels}${bars}`;
}

/* ==================== EVENTS (bound once, when this module loads) ==================== */

function bindTransfersEvents() {
  // Sandbox filters
  $("#candSearchInput")?.addEventListener("input", renderSandbox);
  $("#candPosSelect")?.addEventListener("change", renderSandbox);
  $("#candAffordableOnly")?.addEventListener("change", renderSandbox);

  // Phase 2 (item 8/9): delegated handlers for lock/ban toggles, replacement picker, and sim buttons
  $("#tab-transfers")?.addEventListener("click", (e) => {
    const mgwSubBtn = e.target.closest('[data-tr-sub="mgw"]');
    if (mgwSubBtn) {
      if (state.teamId) renderMgwEvalPanel();
      else showError("โหลดทีมก่อนถึงจะวางแผนล่วงหน้าได้");
      return;
    }
    const mgwHz = e.target.closest("[data-mgw-hz]");
    if (mgwHz) {
      mgwJoint.horizon = Number(mgwHz.dataset.mgwHz);
      fetchMultiGwJointPlan(state.teamId);
      return;
    }
    const mgwChip = e.target.closest("[data-mgw-chip]");
    if (mgwChip) {
      const ck = mgwChip.dataset.mgwChip;
      const cur = new Set(mgwJoint.chips ?? (mgwJoint.data?.allowed_chips || []));
      if (cur.has(ck)) cur.delete(ck);
      else cur.add(ck);
      mgwJoint.chips = [...cur];
      renderMultiGwJointOptimizer();
      return;
    }
    if (e.target.closest("#mgwJointRunBtn")) {
      fetchMultiGwJointPlan(state.teamId, { forceRefresh: true });
      return;
    }
    const mgwSimBtn = e.target.closest("[data-mgw-sim-path]");
    if (mgwSimBtn) {
      e.stopPropagation();
      const key = mgwSimBtn.dataset.mgwSimPath;
      const path = mgwJoint.data?.paths?.find((p) => p.key === key);
      if (!path) return;
      const firstStepSwaps = path.steps?.[0]?.chip !== "freehit" && path.steps?.[0]?.swaps?.length ? path.steps[0].swaps : null;
      const targetSwaps = firstStepSwaps || (path.first_actionable_swaps?.length ? path.first_actionable_swaps : null);
      if (!targetSwaps) {
        showQuickToast("แผนนี้แนะนำ Roll FT ตลอดช่วง (ไม่มีดีลให้จำลอง)");
        return;
      }
      if (!firstStepSwaps && path.first_actionable_gw) {
        showQuickToast(`GW${path.steps?.[0]?.gw} เป็น Roll FT — โหลดดีลแรกของ GW${path.first_actionable_gw} ลง Sandbox`);
      } else {
        showQuickToast(`โหลดดีลจากแผน ${path.label} ลง Sandbox แล้ว`);
      }
      applyPlanToSandbox({ swaps: targetSwaps });
      return;
    }
    const mgwPathCard = e.target.closest("[data-mgw-select-path]");
    if (mgwPathCard) {
      mgwJoint.selected = mgwPathCard.dataset.mgwSelectPath;
      renderMultiGwJointOptimizer();
      return;
    }
    const planSubBtn = e.target.closest('[data-tr-sub="plan"]');
    if (planSubBtn && state.teamId && !mgwJoint.loading && (!mgwJoint.data || mgwJoint.teamId !== state.teamId)) {
      fetchMultiGwJointPlan(state.teamId);
    }
    const optBtn = e.target.closest("[data-tr-opt]");
    if (optBtn) {
      state.trOption = optBtn.dataset.trOpt;
      rerenderTransfers();
      return;
    }
    if (e.target.closest("[data-tr-hero-sim]")) {
      if (state.trHeroPlan) applyPlanToSandbox(state.trHeroPlan);
      return;
    }
    const altSim = e.target.closest("[data-tr-alt-sim]");
    if (altSim) {
      const p = state.trAltDeals?.[Number(altSim.dataset.trAltSim)];
      if (p) applyPlanToSandbox(p);
      return;
    }
    const hzBtn = e.target.closest(".tr-hz-seg [data-hz]");
    if (hzBtn) {
      const hz = $("#horizonInput");
      if (hz) {
        hz.value = hzBtn.dataset.hz;
        hz.dispatchEvent(new Event("change"));
      }
      return;
    }
    const gotoBtn = e.target.closest("[data-tr-goto]");
    if (gotoBtn) {
      activateSubTab("data-tr-sub", gotoBtn.dataset.trGoto, "tr-sub-");
      $(".tr-subtabs")?.scrollIntoView({ behavior: "smooth", block: "start" });
      return;
    }
    const simBtn = e.target.closest("[data-repl-sim-in]");
    if (simBtn) {
      applyReplacementSim(Number(simBtn.dataset.replOut), Number(simBtn.dataset.replSimIn));
      return;
    }
    const lockBtn = e.target.closest("[data-tr-lock]");
    const banBtn = e.target.closest("[data-tr-ban]");
    const clearBtn = e.target.closest("[data-tr-clear]");
    if (lockBtn) toggleTrLock(Number(lockBtn.dataset.trLock));
    else if (banBtn) toggleTrBan(Number(banBtn.dataset.trBan));
    else if (clearBtn) {
      state.trLocked = [];
      state.trBanned = [];
    } else return;
    rerenderTransfers();
  });
  $("#tab-transfers")?.addEventListener("change", (e) => {
    if (e.target.id === "mgwUseLocksCheck") {
      mgwJoint.useLocks = e.target.checked;
      return;
    }
    const pinChip = e.target.dataset?.mgwPinChip;
    if (pinChip) {
      const val = e.target.value ? Number(e.target.value) : 0;
      if (!val) {
        delete mgwJoint.pins[pinChip];
      } else {
        // Avoid pinning two chips to the same GW
        Object.keys(mgwJoint.pins).forEach((k) => {
          if (k !== pinChip && Number(mgwJoint.pins[k]) === val) delete mgwJoint.pins[k];
        });
        mgwJoint.pins[pinChip] = val;
      }
      renderMultiGwJointOptimizer();
      return;
    }
    if (e.target.id === "replOutSelect") state.replOutId = Number(e.target.value);
    else if (e.target.id === "replAffordable") state.replAffordable = e.target.checked;
    else return;
    if (state.transferData) renderReplacementPanel(state.transferData);
  });

  // Phase 2 (item 10): Wildcard / Free Hit preset toggles
  $$("[data-wc-preset]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const key = btn.dataset.wcPreset;
      state.wcPreset = state.wcPreset === key ? null : key;
      renderWcPresetUi();
    });
  });
  renderWcPresetUi();

  $("#undoSandboxBtn")?.addEventListener("click", undoSandbox);
  $("#sandboxResetBtn")?.addEventListener("click", () => {
    state.sandboxOutIds = [];
    state.sandboxSwaps = [];
    $("#sandboxSimResult")?.classList.add("hidden");
    renderSandbox();
  });

  // Wildcard lock/exclude
  $("#wcLockBtn")?.addEventListener("click", () => {
    const id = parseDatalistPlayerId($("#wcPlayerSearch").value);
    if (!id) return showError("กรุณาเลือกนักเตะจากรายการก่อนกดล็อก");
    const p = state.playersIndex.find((x) => x.id === id);
    if (p && !state.wcLocked.some((x) => x.id === id)) {
      state.wcExcluded = state.wcExcluded.filter((x) => x.id !== id);
      state.wcLocked.push({ id, label: `${p.web_name} (${p.team_short})` });
      $("#wcPlayerSearch").value = "";
      renderWcTags();
      syncProfileToCloud({ wcLocked: state.wcLocked, wcExcluded: state.wcExcluded });
    }
  });

  $("#wcExcludeBtn")?.addEventListener("click", () => {
    const id = parseDatalistPlayerId($("#wcPlayerSearch").value);
    if (!id) return showError("กรุณาเลือกนักเตะจากรายการก่อนกดตัดออก");
    const p = state.playersIndex.find((x) => x.id === id);
    if (p && !state.wcExcluded.some((x) => x.id === id)) {
      state.wcLocked = state.wcLocked.filter((x) => x.id !== id);
      state.wcExcluded.push({ id, label: `${p.web_name} (${p.team_short})` });
      $("#wcPlayerSearch").value = "";
      renderWcTags();
      syncProfileToCloud({ wcLocked: state.wcLocked, wcExcluded: state.wcExcluded });
    }
  });

  $("#wcModeSelect")?.addEventListener("change", (e) => syncProfileToCloud({ wcMode: e.target.value }));
  $("#wcBudgetInput")?.addEventListener("change", (e) =>
    syncProfileToCloud({ wcBudget: parseFloat(e.target.value || "100") })
  );
  $("#runWcBtn")?.addEventListener("click", runWildcardOptimizer);
  $$("[data-wcx-mode]").forEach((b) => b.addEventListener("click", () => setWcMode(b.dataset.wcxMode)));
  $("#wcUseTeamBudget")?.addEventListener("click", () => {
    const b = teamBudgetTenths();
    if (!b) return showQuickToast("โหลดทีมก่อนเพื่อใช้งบทีมของคุณ");
    const inp = $("#wcBudgetInput");
    inp.value = (b / 10).toFixed(1);
    inp.dispatchEvent(new Event("change"));
    updateWcSummary();
  });
  $("#wcBudgetInput")?.addEventListener("input", updateWcSummary);
  $("#wcTargetGwSelect")?.addEventListener("change", updateWcSummary);
  syncWcModeUi();
}

bindTransfersEvents();
renderWcTags();
try { renderSandbox(); } catch {}
if ($("#tr-sub-mgw")?.classList.contains("active")) renderMgwEvalPanel();

window.FPLTabs = window.FPLTabs || {};
function resetTeam() {
  Object.assign(mgwJoint, { data: null, teamId: null, chips: null, pins: {}, loading: false, error: null });
  mgwPlan.teamId = null;
  $("#undoSandboxBtn")?.classList.add("hidden");
  $("#sandboxSimResult")?.classList.add("hidden");
}
function openPlan() { if (!mgwJoint.loading && !mgwJoint.data) fetchMultiGwJointPlan(); }
window.FPLTabs.transfers = { openPlan, transferComparison, undoSandbox, resetTeam, renderTransfersTab, renderSandbox, syncWcModeUi, renderWcTags };
