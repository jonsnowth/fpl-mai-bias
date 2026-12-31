/* Lazy tab module: Model Backtest, Goal Source Status & GW Scorecard (#tab-model) */
(function () {
async function loadGoalSourceStatus() {
  const badge = $("#goalSourceStatusBadge");
  if (!badge) return;
  try {
    const res = await cachedApiGet("/api/cache-stats", 5 * 60 * 1000);
    if (res?.goal_source_active === "sharp_odds") {
      let timeTxt = "";
      if (res.odds_updated_at) {
        const dt = new Date(res.odds_updated_at);
        if (!Number.isNaN(dt.getTime())) {
          timeTxt = dt.toLocaleTimeString("th-TH", { hour: "2-digit", minute: "2-digit", hour12: false });
        }
      }
      badge.textContent = timeTxt ? `🟢 Sharp Odds • ${timeTxt}` : "🟢 Sharp Odds 65/35";
      const evCount = res?.odds_status?.events_count;
      badge.title = evCount
        ? `ใช้ราคาตลาด Pinnacle/EU Sharp (${evCount} คู่) ผสม FPL 35% / Market 65%`
        : "ใช้ราคาตลาด Pinnacle/EU Sharp ผสม FPL 35% / Market 65%";
    } else {
      badge.textContent = "🟡 Fallback 55/45";
      badge.title = "ยังไม่มีราคาตลาดสด ระบบใช้โหมด FPL 55% + League Prior 45% อัตโนมัติ";
    }
  } catch {
    badge.textContent = "🔒 สัดส่วนคงที่";
  }
}

function renderBlendTest(bt) {
  if (!bt?.available) return '<div class="bt-pending">ยังไม่มีคู่ข้อมูลก่อนปิดรอบและผลจริงอย่างน้อยสอง GW สำหรับทดสอบข้ามสัปดาห์</div>';
  const format = v => v == null ? "–" : Number(v).toFixed(2);
  const row = (name, r) => `<tr><th>${escHtml(name)}</th><td>${Number(r.model.n)}</td>
    <td>${r.alpha == null ? "–" : Math.round(100*r.alpha)+"%"}</td>
    ${["model","fpl","blend"].map(k=>`<td>${format(r[k].mae)} / ${format(r[k].bias)}</td>`).join("")}</tr>`;
  return `<section class="bt-calib-card">
    <h3>ทดสอบน้ำหนักกับ GW ถัดไป</h3>
    <p>เลือกสัดส่วนโมเดลจาก GW ก่อนหน้า แล้วเทียบกับผลจริงบนผู้เล่นชุดเดียวกัน คอลัมน์แสดง MAE / Bias เป็นแต้ม ค่า Bias บวกหมายถึงทำนายสูงเกินจริง</p>
    <div class="table-wrap"><table class="data-table compact"><thead><tr><th>กลุ่ม</th><th>ตัวอย่าง</th><th>น้ำหนักโมเดล</th><th>เดิม</th><th>FPL</th><th>ผสม</th></tr></thead>
    <tbody>${row("รวม",bt.overall)}${bt.by_gw.map(r=>row("GW"+r.gw,r)).join("")}
    ${Object.entries(bt.by_position).map(([k,r])=>row(k,r)).join("")}</tbody></table></div>
    <p class="muted">ทดสอบ ${bt.by_gw.length} GW · ข้าม ${bt.skipped.length} GW · ขาด ${bt.missing_pairs} คู่ · ใช้คะแนนรวมประจำ GW รวมรอบเบิ้ล ตัดผู้ที่ไม่ได้ลงและทั้งสองแหล่งคาดต่ำกว่า 2 แต้ม</p>
    <p class="muted">${bt.verified_results_at ? "ตรวจเวลาเก็บผลจริงแล้ว" : "อิงลำดับ GW ที่จบแล้ว ไม่มีเวลาประกาศผลย้อนหลังทุกนัด"} · ผลนี้ใช้ประเมินเท่านั้น</p></section>`;
}

async function loadModelBacktest() {
  loadGoalSourceStatus();
  const box = $("#backtestBody");
  if (!box) return;
  try {
    const res = await cachedApiGet("/api/backtest", 15 * 60 * 1000);
    const bt = res.model_backtest;
    const fmt = (v, suf = "") => (v == null ? "–" : `${v}${suf}`);
    const winner = (m, f) => (m == null || f == null ? "" : m < f ? "🏆 โมเดลเรา" : m > f ? "FPL" : "เท่ากัน");
    const signed = (v) => (v == null ? "–" : `${Number(v) >= 0 ? "+" : ""}${v}`);
    const EVAL_LABELS = { new_model: "🏆 New (65% Mkt + 35% FPL)", fpl_only: "FPL-only (เดิม)", market_only: "Market-only (100%)" };
    let honest;
    if (bt && bt.gws?.length) {
      const o = bt.overall;
      const gwRows = bt.by_gw
        .slice()
        .reverse()
        .map(
          (r) => `<tr><td><strong>GW${r.gw}</strong></td><td>${r.model.n}</td><td><strong>±${fmt(r.model.mae)}</strong></td><td>±${fmt(r.fpl.mae)}</td><td>${fmt(r.model.bias)}</td><td>${winner(r.model.mae, r.fpl.mae)}</td></tr>`
        )
        .join("");
      const posRows = bt.by_position
        .map(
          (r) => `<tr><td><strong>${r.pos}</strong></td><td>${r.model.n}</td><td><strong>±${fmt(r.model.mae)}</strong></td><td>±${fmt(r.fpl.mae)}</td><td>${fmt(r.model.within2_pct, "%")}</td><td>${winner(r.model.mae, r.fpl.mae)}</td></tr>`
        )
        .join("");

      // P0.4: Breakdown ตามราคา / นาทีลงเล่น / สโมสร (MAE, RMSE, Bias, n สำหรับแต่ละกลุ่ม)
      const breakdown = (title, labelKey, items) => {
        const rows = (items || [])
          .filter((g) => g?.model?.n)
          .map(
            (g) => `<tr><td><strong>${escHtml(g[labelKey] ?? "–")}</strong></td><td>${fmt(g.model.mae)}</td><td>${fmt(g.model.rmse)}</td><td>${signed(g.model.bias)}</td><td>${g.model.n}</td></tr>`
          )
          .join("");
        return rows
          ? `<p class="muted ui-sec-subhead">${escHtml(title)}</p>
            <div class="table-wrap"><table class="data-table compact">
              <thead><tr><th>กลุ่ม</th><th>MAE</th><th>RMSE</th><th>Bias</th><th>n</th></tr></thead>
              <tbody>${rows}</tbody></table></div>`
          : "";
      };
      const breakdownParts = [
        breakdown("💰 ตามราคา", "tier", bt.by_price_tier),
        breakdown("⏱️ ตามนาทีลงเล่น", "tier", bt.by_minutes_tier),
        breakdown("🏟️ ตามสโมสร", "team", bt.by_team),
      ]
        .filter(Boolean)
        .join("");
      const breakdownHtml = breakdownParts
        ? `<details class="tr-accordion mt-8"><summary>📊 Breakdown ตามราคา / นาทีลงเล่น / สโมสร</summary><div class="mt-8">${breakdownParts}</div></details>`
        : "";

      // P0.4: ความแม่นการเลือกกัปตัน
      const cap = bt.captain_accuracy;
      let capHtml = "";
      if (cap?.gws_evaluated > 0) {
        const capRows = (cap.rows || [])
          .slice()
          .reverse()
          .map(
            (r) => `<tr><td><strong>GW${r.gw}</strong></td><td>${escHtml(r.model_pick ?? "–")}</td><td>${r.model_points}</td><td>${escHtml(r.fpl_pick ?? "–")}</td><td>${r.fpl_points == null ? "–" : r.fpl_points}</td><td><strong>${escHtml(r.actual_top ?? "–")}</strong> (${r.actual_top_points})</td></tr>`
          )
          .join("");
        capHtml = `<section class="bt-calib-card mt-8">
          <h3>🎖️ ความแม่นการเลือกกัปตัน (Top Pick)</h3>
          <div class="bt-honest-kpis">
            <span>Top1 เฉลี่ย โมเดลเรา <strong>${cap.model_top1_avg ?? "–"}</strong> แต้ม</span>
            <span>Top1 เฉลี่ย FPL <strong>${cap.fpl_top1_avg ?? "–"}</strong> แต้ม</span>
            <span>Top3 เฉลี่ย โมเดลเรา <strong>${cap.model_top3_avg ?? "–"}</strong> แต้ม</span>
            <span>กัปตันโมเดล ≥ 6 แต้ม <strong>${cap.model_return_ge6_pct ?? "–"}%</strong></span>
          </div>
          <div class="table-wrap mt-8"><table class="data-table compact">
            <thead><tr><th>GW</th><th>Model C</th><th>แต้มจริง</th><th>FPL C</th><th>แต้มจริง</th><th>Top จริง</th></tr></thead>
            <tbody>${capRows}</tbody></table></div>
        </section>`;
      }

      // P0.4: ผู้เล่นที่โมเดลทำนายเกิน / ต่ำกว่าจริง
      const pb = bt.player_bias_analysis;
      let playerBiasHtml = "";
      if (pb && (pb.top_overpredicted?.length || pb.top_underpredicted?.length)) {
        const biasRows = (title, list) =>
          list?.length
            ? `<p class="muted ui-sec-subhead">${escHtml(title)}</p>
              <div class="table-wrap"><table class="data-table compact">
                <thead><tr><th>ผู้เล่น</th><th>n</th><th>avg_pred</th><th>avg_actual</th><th>mean_error</th></tr></thead>
                <tbody>${list.map((r) => `<tr><td>${escHtml(r.name ?? "–")}</td><td>${r.n}</td><td>${fmt(r.avg_pred)}</td><td>${fmt(r.avg_actual)}</td><td>${signed(r.mean_error)}</td></tr>`).join("")}</tbody></table></div>`
            : "";
        playerBiasHtml = `<section class="bt-calib-card mt-8">
          <h3>📊 ผู้เล่นที่โมเดลทำนายเกิน / ต่ำกว่าจริง</h3>
          <p class="muted bt-note">เฉพาะผู้เล่นที่ได้ลงอย่างน้อย ${pb.min_gws ?? 1} GW · mean_error = ค่าเฉลี่ย (ทำนาย − จริง) ค่าบวกหมายถึงทำนายสูงเกิน</p>
          ${biasRows("🔴 ทำนายสูงเกินจริง (Top Over-predicted)", pb.top_overpredicted)}
          ${biasRows("🟢 ทำนายต่ำกว่าจริง (Top Under-predicted)", pb.top_underpredicted)}
        </section>`;
      }

      // P0.4: ข้อจำกัดของข้อมูลชุดนี้ (น้ำหนัก production ไม่ถูกปรับอัตโนมัติ)
      const limitations = Array.isArray(bt.data_limitations_th) ? bt.data_limitations_th : [];
      const limitationsHtml = limitations.length
        ? `<div class="muted bt-note" style="margin-top:12px;border:1px dashed var(--border);border-radius:8px;padding:10px 12px;font-size:11.5px;">
            <strong>⚠️ ข้อจำกัดของข้อมูลชุดนี้</strong>
            <ul style="margin:6px 0 0 18px;padding:0;">${limitations.map((l) => `<li>${escHtml(l)}</li>`).join("")}</ul>
            <strong>น้ำหนักโมเดลใน production จะไม่ถูกปรับอัตโนมัติจากผลนี้ หากไม่มีหลักฐาน walk-forward รองรับอย่างชัดเจน</strong>
          </div>`
        : "";

      honest = `
        <div class="bt-honest-kpis">
          <span>📏 MAE โมเดลเรา <strong class="ui-text-pos">±${o.model.mae}</strong> vs FPL ep_next <strong>±${fmt(o.fpl.mae)}</strong></span>
          <span>📏 RMSE โมเดลเรา: <strong>±${fmt(o.model.rmse)}</strong></span>
          <span>🎯 Bias (pred−act): <strong>${signed(o.model.bias)}</strong></span>
          <span>📈 Spearman ρ: <strong>${o.model.rank_corr ?? "–"}</strong></span>
          <span>🎯 ห่างไม่เกิน ±2 แต้ม: <strong>${o.model.within2_pct}%</strong></span>
          <span>👥 ${o.model.n} คน-นัด จาก ${bt.gws.length} GW</span>
        </div>
        <p class="muted" style="font-size:11.5px;margin:4px 0 8px;">ใช้ค่าที่ทั้งสองฝั่งทำนายไว้ <strong>ก่อน deadline</strong> เทียบกับแต้มจริง • นับเฉพาะคนที่ลงเล่นหรือถูกคาดไว้ ≥ 2 แต้ม • Bias + = คาดสูงเกิน • Spearman ρ = สหสัมพันธ์อันดับระหว่างค่าทำนายกับแต้มจริง</p>
        <div class="table-wrap"><table class="data-table compact">
          <thead><tr><th>ตำแหน่ง</th><th>n</th><th>โมเดลเรา</th><th>FPL</th><th>แม่น ±2</th><th>แม่นกว่า</th></tr></thead>
          <tbody>${posRows}</tbody></table></div>
        <details class="tr-accordion mt-8"><summary>📅 รายสัปดาห์</summary>
          <div class="table-wrap mt-8"><table class="data-table compact">
            <thead><tr><th>GW</th><th>n</th><th>โมเดลเรา</th><th>FPL</th><th>Bias</th><th>แม่นกว่า</th></tr></thead>
            <tbody>${gwRows}</tbody></table></div></details>
        ${breakdownHtml}
        ${capHtml}
        ${playerBiasHtml}
        ${limitationsHtml}`;
    } else {
      const pending = (res.snapshots_pending || []).length ? ` (เก็บแล้ว: GW${res.snapshots_pending.join(", GW")} รอจบ GW)` : "";
      honest = `<div class="bt-pending">🕒 กำลังเริ่มเก็บค่าที่โมเดลทำนายไว้ก่อน deadline ทุก GW${pending} ผลความแม่นจริงของโมเดลเราจะขึ้นที่นี่หลังจบ GW แรกที่เก็บไว้</div>`;
    }
    const esc = (s) =>
      String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
    const calib = res.calibration;
    let calibHtml = "";
    if (calib?.available && calib.recommended_weights) {
      const rw = calib.recommended_weights;
      calibHtml = `
        <div class="bt-calib-card">
          <div class="row-between" style="flex-wrap:wrap;gap:8px;">
            <div>
              <strong>ผลปรับน้ำหนักบนชุดฝึกเดิม</strong>
              <div class="muted ui-fs-12">${esc(calib.summary_th || "")}</div>
            </div>
            <button type="button" class="btn btn-primary btn-sm" id="applyCalibWeightsBtn">ดูน้ำหนักจากชุดฝึก</button>
          </div>
          <div class="bt-calib-grid">
            <span>MAE โมเดลเดิม: <strong>±${Number(calib.current_model_mae || 0).toFixed(3)}</strong></span>
            <span>MAE FPL: <strong>±${Number(calib.fpl_mae || 0).toFixed(3)}</strong></span>
            <span>MAE หลังปรับจูน: <strong class="ui-text-pos">±${Number(calib.best_mae || 0).toFixed(3)}</strong></span>
            <span>Bias: <strong>${Number(calib.bias || 0) >= 0 ? "+" : ""}${Number(calib.bias || 0).toFixed(3)}</strong></span>
            <span class="muted">xGI ${rw.xgi}% • Form ${rw.form}% • FDR ${rw.fdr}% • Mins ${rw.mins}%</span>
          </div>
        </div>`;
    } else if (calib?.summary_th) {
      calibHtml = `<div class="bt-pending" style="margin:10px 0;">✨ Auto-Calibration: ${esc(calib.summary_th)}</div>`;
    }

    // P0.4: รวมคลีนชีต & นาทีลงเล่นที่คาดการณ์ จากการจับคู่ pre/actuals ทุก GW
    const gs = res.gw_eval_summary;
    let gwSummaryHtml = "";
    if (gs && (gs.variants || gs.xmins_n)) {
      const csRows = ["new_model", "fpl_only", "market_only"]
        .map((k) => {
          const v = gs.variants?.[k];
          return v?.matches ? `<tr><td><strong>${EVAL_LABELS[k]}</strong></td><td>${v.matches}</td><td>${v.cs_brier}</td><td>${fmt(v.goals_mae)}</td></tr>` : "";
        })
        .join("");
      gwSummaryHtml = `<section class="bt-calib-card mt-8">
        <h3>🥅 คลีนชีต & นาทีลงเล่น (รวมทุก GW ที่มีคู่ pre/actuals)</h3>
        <div class="bt-honest-kpis">
          <span>👥 ผู้เล่น ${gs.player_count} คน-นัด</span>
          ${gs.xmins_n ? `<span>⏱️ xMins MAE <strong>±${fmt(gs.xmins_mae)}</strong></span><span>⏱️ xMins Bias <strong>${signed(gs.xmins_bias)}</strong> (n=${gs.xmins_n})</span>` : ""}
        </div>
        <div class="table-wrap"><table class="data-table compact">
          <thead><tr><th>โมเดล</th><th>นัด</th><th>CS Brier</th><th>G MAE</th></tr></thead>
          <tbody>${csRows}</tbody></table></div>
        <p class="muted bt-note">CS Brier ยิ่งต่ำยิ่งดี (เดาสุ่ม ≈ 0.25) • รวมจาก ${gs.gw_count} GW</p>
      </section>`;
    }

    box.innerHTML = `
      ${renderBlendTest(res.blend_walk_forward)}
      ${calibHtml}
      ${walkforwardHtml(res.walkforward, res.goal_model)}
      <h4 class="bt-h4">🕒 ทำนายจริงก่อน deadline (เทียบ ep_next ของ FPL)</h4>
      ${honest}
      ${gwSummaryHtml}
      <details class="tr-accordion mt-12"><summary>อ้างอิง: ep_next ของ FPL</summary>
        <div class="table-wrap mt-8">
          <table class="data-table compact">
            <thead><tr><th>ตำแหน่ง</th><th>จำนวน</th><th>ep_next เฉลี่ย</th><th>แต้ม/นัด เฉลี่ย</th><th>คลาดเคลื่อน (±)</th></tr></thead>
            <tbody>
              ${(res.by_position || [])
                .map((r) => `<tr><td><strong>${r.pos}</strong></td><td>${r.count}</td><td>${r.pred_avg}</td><td>${r.actual_avg}</td><td>±${r.mae}</td></tr>`)
                .join("")}
            </tbody>
          </table>
        </div>
      </details>`;
    $("#applyCalibWeightsBtn")?.addEventListener("click", () => {
      const rw = calib?.recommended_weights;
      if (!rw) return;
      const msg = `น้ำหนักแนะนำจาก Backtest: โมเดลเรา ${Math.round(rw.model_blend_alpha * 100)}% / FPL ${Math.round((1 - rw.model_blend_alpha) * 100)}% (xGI ${rw.xgi}%, Form ${rw.form}%, FDR ${rw.fdr}%, Mins ${rw.mins}%)`;
      if (typeof showFplToast === "function") showFplToast(msg);
      else alert(msg);
    });
    const host = $("#backtestChartHost");
    if (host) {
      host.innerHTML = renderCalibrationCurveSvg(bt?.calibration_bins, bt?.fpl_metrics, bt?.gws?.length || 0);
    }
    loadModelGwEval();
  } catch (err) {
    box.innerHTML = `<span class="muted">โหลดผล Backtest ไม่สำเร็จ: ${escHtml(err.message)}</span>`;
  }
}

function renderCalibrationCurveSvg(bins, fm, gwCount) {
  if (!Array.isArray(bins) || !bins.length) return "";
  const W = 420, H = 228, PL = 42, PR = 18, PT = 16, PB = 34;
  const pw = W - PL - PR, ph = H - PT - PB;
  const maxV = Math.max(
    8,
    Math.ceil(Math.max(...bins.map((b) => Math.max(Number(b.pred_mean || 0), Number(b.actual_mean || 0)))) / 2) * 2
  );
  const sx = (v) => PL + (Math.max(0, Math.min(maxV, v)) / maxV) * pw;
  const sy = (v) => PT + ph - (Math.max(0, Math.min(maxV, v)) / maxV) * ph;
  const maxN = Math.max(1, ...bins.map((b) => Number(b.n || 1)));
  const ticks = [0, Math.round(maxV / 2), maxV];
  const grid = ticks
    .map((t) => {
      const gx = sx(t).toFixed(1), gy = sy(t).toFixed(1);
      return `<line x1="${PL}" y1="${gy}" x2="${W - PR}" y2="${gy}" class="bt-cal-grid"/>` +
        `<text x="${PL - 6}" y="${Number(gy) + 4}" text-anchor="end" class="bt-cal-axis">${t}</text>` +
        `<text x="${gx}" y="${H - 14}" text-anchor="middle" class="bt-cal-axis">${t}</text>`;
    })
    .join("");
  const poly = bins
    .map((b) => `${sx(Number(b.pred_mean || 0)).toFixed(1)},${sy(Number(b.actual_mean || 0)).toFixed(1)}`)
    .join(" ");
  const dots = bins
    .map((b) => {
      const cx = sx(Number(b.pred_mean || 0)).toFixed(1);
      const cy = sy(Number(b.actual_mean || 0)).toFixed(1);
      const rad = (4 + 6 * Math.sqrt(Number(b.n || 1) / maxN)).toFixed(1);
      const tip = `${b.label} xPts: ทำนาย ${b.pred_mean} vs จริง ${b.actual_mean} (n=${b.n})`;
      return `<g><title>${escHtml(tip)}</title><circle cx="${cx}" cy="${cy}" r="${rad}" class="bt-cal-dot"/><text x="${cx}" y="${Number(cy) - Number(rad) - 3}" text-anchor="middle" class="bt-cal-n">n=${b.n}</text></g>`;
    })
    .join("");
  const kpis = fm
    ? `<div class="ui-kpi-grid bt-cal-kpis">
        <div class="ui-kpi"><span class="ui-kpi-lbl">NDCG@15</span><strong class="ui-kpi-val">${fm.ndcg_at_15 ?? "–"}</strong></div>
        <div class="ui-kpi"><span class="ui-kpi-lbl">Top-15 ρ</span><strong class="ui-kpi-val">${fm.top15_spearman ?? "–"}</strong></div>
        <div class="ui-kpi"><span class="ui-kpi-lbl">Cap Regret</span><strong class="ui-kpi-val">${fm.captain_pick_regret ?? "–"}</strong></div>
        <div class="ui-kpi"><span class="ui-kpi-lbl">Calib Err</span><strong class="ui-kpi-val">${fm.calibration_mae ?? "–"}</strong></div>
      </div>`
    : "";
  return `<section class="bt-calib-card bt-cal-wrap">
    <div class="ui-card-head"><h3 class="ui-m0">📈 Calibration Curve (Predicted xPts vs Actual Pts)</h3><span class="ui-page-sub">n=${fm?.n_pairs ?? "–"} · ${gwCount} GW</span></div>
    ${kpis}
    <svg class="bt-cal-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="Calibration curve comparing predicted xPts against actual points">
      ${grid}
      <line x1="${sx(0).toFixed(1)}" y1="${sy(0).toFixed(1)}" x2="${sx(maxV).toFixed(1)}" y2="${sy(maxV).toFixed(1)}" class="bt-cal-ideal"/>
      <polyline points="${poly}" class="bt-cal-line"/>
      ${dots}
      <text x="${W / 2}" y="${H - 1}" text-anchor="middle" class="bt-cal-title">Predicted xPts</text>
    </svg>
    <p class="muted ui-fs-11 ui-m0">เส้นประ = สมบูรณ์แบบ (y=x) • วงกลมใหญ่ = ตัวอย่างมาก • ไม่มีการสร้างข้อมูลจำลองหรือปรับน้ำหนัก production อัตโนมัติ</p>
  </section>`;
}

async function loadModelGwEval(gw) {
  const body = $("#modelGwEvalBody");
  if (!body) return;
  try {
    const url = gw ? `/api/model-eval?gw=${encodeURIComponent(gw)}` : "/api/model-eval";
    const res = await cachedApiGet(url, 15 * 60 * 1000);
    const ev = res?.evaluation;
    const avail = Array.isArray(res?.available_gws) ? res.available_gws : [];
    if (!ev) {
      body.innerHTML = `<div class="bt-pending">⏳ ${res?.message || "รอเก็บคู่ไฟล์ pre + actuals (เริ่ม GW16)"}</div>`;
      return;
    }
    const opts = avail.map((g) => `<option value="${g}" ${Number(g) === Number(res.gw) ? "selected" : ""}>GW${g}</option>`).join("");
    const labels = { new_model: "🏆 New (65% Mkt + 35% FPL)", fpl_only: "FPL-only (เดิม)", market_only: "Market-only (100%)" };
    const rows = ["new_model", "fpl_only", "market_only"].map((k) => {
      const v = ev.variants?.[k] || {};
      if (!v.matches) return `<tr><td>${labels[k]}</td><td colspan="5" class="muted">ไม่มีข้อมูล</td></tr>`;
      return `<tr>
        <td><strong>${labels[k]}</strong></td>
        <td class="num">${v.goals_mae.toFixed(3)}</td>
        <td class="num">${v.goals_rmse.toFixed(3)}</td>
        <td class="num">${v.cs_brier.toFixed(4)}</td>
        <td class="num">${v.pred_goals_sum.toFixed(1)}/${v.actual_goals_sum}</td>
        <td class="num">${v.pred_cs_sum.toFixed(1)}/${v.actual_cs_sum}</td>
      </tr>`;
    }).join("");
    const pl = ev.players || {};
    body.innerHTML = `
      <div class="row-between" style="gap:8px;margin-bottom:8px;">
        <span class="muted ui-fs-12">เทียบคำทำนายก่อนเดดไลน์กับสกอร์จริง (${ev.matches?.length || 0} นัด)</span>
        ${opts ? `<select id="modelEvalGwSel" style="max-width:96px;">${opts}</select>` : ""}
      </div>
      <div class="table-wrap">
        <table class="data-table compact">
          <thead><tr><th>โมเดล</th><th class="num">G MAE</th><th class="num">G RMSE</th><th class="num">CS Brier</th><th class="num">ประตู (ทาย/จริง)</th><th class="num">CS (ทาย/จริง)</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
      ${pl.player_count ? `<div class="cp-metrics" style="margin-top:8px;">
        <span class="cp-pill">ผู้เล่นที่ลง ${pl.player_count} คน</span>
        <span class="cp-pill">xPts MAE <strong>±${pl.xpts_mae.toFixed(2)}</strong></span>
        <span class="cp-pill">Bias <strong>${pl.xpts_bias >= 0 ? "+" : ""}${pl.xpts_bias.toFixed(2)}</strong></span>
        ${pl.xmins_n > 0 ? `<span class="cp-pill">xMins MAE <strong>±${Number(pl.xmins_mae ?? 0).toFixed(2)}</strong></span>
        <span class="cp-pill">xMins Bias <strong>${Number(pl.xmins_bias ?? 0) >= 0 ? "+" : ""}${Number(pl.xmins_bias ?? 0).toFixed(2)}</strong> (n=${pl.xmins_n})</span>` : ""}
      </div>` : ""}`;
    body.querySelector("#modelEvalGwSel")?.addEventListener("change", (e) => loadModelGwEval(Number(e.target.value)));
  } catch (err) {
    body.innerHTML = `<span class="muted">โหลด Model Scorecard ไม่สำเร็จ: ${escHtml(err.message)}</span>`;
  }
}

// Feature 6: weekly walk-forward backtest (CI) - every GW predicted only from data before it
function walkforwardHtml(wf, goal) {
  if (!wf?.model) return "";
  const m = wf.model;
  const l4 = wf.baseline_last4;
  const ppg = wf.baseline_ppg;
  const cal = wf.calibration || {};
  const win = (a, b) => (a < b ? "🏆 โมเดลเรา" : a > b ? "ค่าเฉลี่ย 4 นัด" : "เท่ากัน");
  const pct = Math.round((1 - m.mae / l4.mae) * 100);
  const gwRows = (wf.by_gw || [])
    .slice()
    .reverse()
    .map((r) => `<tr><td><strong>GW${r.gw}</strong></td><td>${r.n}</td><td><strong>±${r.model.mae.toFixed(2)}</strong></td><td>±${r.last4.mae.toFixed(2)}</td><td>${r.model.top20_avg_pts.toFixed(1)} / ${r.last4.top20_avg_pts.toFixed(1)}</td><td>${win(r.model.mae, r.last4.mae)}</td></tr>`)
    .join("");
  const posRows = (wf.by_position || [])
    .map((r) => `<tr><td><strong>${r.pos}</strong></td><td>${r.n}</td><td><strong>±${r.model.mae.toFixed(2)}</strong></td><td>±${r.last4.mae.toFixed(2)}</td><td>${win(r.model.mae, r.last4.mae)}</td></tr>`)
    .join("");
  const upd = wf.generated_at ? ` • อัปเดต ${new Date(wf.generated_at).toLocaleDateString("th-TH", { day: "numeric", month: "short" })}` : "";
  const goalLine = goal?.matches
    ? `<p class="muted bt-note">⚽ โมเดลประตู/คลีนชีต ทดสอบ ${goal.matches} นัด (GW${goal.gws[0]}–${goal.gws[goal.gws.length - 1]}) • Brier ผลแพ้ชนะ ${goal.live_metrics?.brier_1x2 ?? "–"} (ยิ่งต่ำยิ่งดี, เดาสุ่ม ≈ 0.67)</p>`
    : "";
  return `
    <h4 class="bt-h4">🧪 ทดสอบย้อนหลังทุกสัปดาห์ GW${wf.gws}${upd}</h4>
    <p class="muted bt-note">ทุก GW ให้โมเดลทำนายจากข้อมูล <strong>ก่อน</strong> GW นั้นเท่านั้น แล้วเทียบกับแต้มจริง • ${wf.n} คน-นัด (นักเตะที่ลงเล่น 2 ใน 3 นัดล่าสุด)</p>
    <div class="bt-honest-kpis">
      <span>📏 MAE โมเดลเรา <strong class="ui-text-pos">±${m.mae.toFixed(2)}</strong></span>
      <span>📏 ค่าเฉลี่ย 4 นัดล่าสุด ±${l4.mae.toFixed(2)}</span>
      <span>📏 แต้มต่อนัดทั้งฤดู ±${ppg.mae.toFixed(2)}</span>
      <span>🎯 คลาดน้อยกว่าค่าเฉลี่ย 4 นัด <strong>${pct}%</strong></span>
      <span>🔝 20 อันดับแรกที่โมเดลเลือกได้จริงเฉลี่ย <strong>${m.top20_avg_pts.toFixed(1)}</strong> แต้ม (ค่าเฉลี่ย 4 นัดเลือกได้ ${l4.top20_avg_pts.toFixed(1)})</span>
      ${cal["inside_p10_p90_%"] != null ? `<span>📊 แต้มจริงอยู่ในช่วงแต้มที่ทำนาย <strong>${cal["inside_p10_p90_%"]}%</strong> (เป้า 80%)</span>` : ""}
    </div>
    <div class="table-wrap"><table class="data-table compact">
      <thead><tr><th>ตำแหน่ง</th><th>n</th><th>โมเดลเรา</th><th>เฉลี่ย 4 นัด</th><th>แม่นกว่า</th></tr></thead>
      <tbody>${posRows}</tbody></table></div>
    <details class="tr-accordion mt-8"><summary>📅 รายสัปดาห์ (ทดสอบย้อนหลัง)</summary>
      <div class="table-wrap mt-8"><table class="data-table compact">
        <thead><tr><th>GW</th><th>n</th><th>โมเดลเรา</th><th>เฉลี่ย 4 นัด</th><th>ท็อป 20 ได้จริง</th><th>แม่นกว่า</th></tr></thead>
        <tbody>${gwRows}</tbody></table></div></details>
    <p class="muted bt-note">ข้อจำกัด: ย้อนหลังไม่รู้ข่าวเจ็บล่วงหน้า (คนที่ไม่ได้ลงทำให้ตัวเลขแย่กว่าใช้งานจริง) และใช้ลำดับมือยิงจุดโทษปัจจุบัน • ep_next ของ FPL ไม่มีเก็บย้อนหลัง จึงเทียบได้เฉพาะในส่วนด้านล่างที่เก็บก่อน deadline จริง</p>
    ${goalLine}`;
}

window.FPLTabs = window.FPLTabs || {};
window.FPLTabs.model = { load: loadModelBacktest, loadGoalSourceStatus, loadModelGwEval };
})();
