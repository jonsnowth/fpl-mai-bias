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

async function loadModelBacktest() {
  loadGoalSourceStatus();
  const box = $("#backtestBody");
  if (!box) return;
  try {
    const res = await cachedApiGet("/api/backtest", 15 * 60 * 1000);
    const bt = res.model_backtest;
    const fmt = (v, suf = "") => (v == null ? "–" : `${v}${suf}`);
    const winner = (m, f) => (m == null || f == null ? "" : m < f ? "🏆 โมเดลเรา" : m > f ? "FPL" : "เท่ากัน");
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
      honest = `
        <div class="bt-honest-kpis">
          <span>📏 MAE โมเดลเรา: <strong style="color:var(--emerald);">±${o.model.mae}</strong></span>
          <span>📏 MAE ของ FPL (ep_next): <strong>±${fmt(o.fpl.mae)}</strong></span>
          <span>🎯 ห่างไม่เกิน ±2 แต้ม: <strong>${o.model.within2_pct}%</strong></span>
          <span>👥 ${o.model.n} คน-นัด จาก ${bt.gws.length} GW</span>
        </div>
        <p class="muted" style="font-size:11.5px;margin:4px 0 8px;">ใช้ค่าที่ทั้งสองฝั่งทำนายไว้ <strong>ก่อน deadline</strong> เทียบกับแต้มจริง • นับเฉพาะคนที่ลงเล่นหรือถูกคาดไว้ ≥ 2 แต้ม • Bias + = คาดสูงเกิน</p>
        <div class="table-wrap"><table class="data-table compact">
          <thead><tr><th>ตำแหน่ง</th><th>n</th><th>โมเดลเรา</th><th>FPL</th><th>แม่น ±2</th><th>แม่นกว่า</th></tr></thead>
          <tbody>${posRows}</tbody></table></div>
        <details class="tr-accordion mt-8"><summary>📅 รายสัปดาห์</summary>
          <div class="table-wrap mt-8"><table class="data-table compact">
            <thead><tr><th>GW</th><th>n</th><th>โมเดลเรา</th><th>FPL</th><th>Bias</th><th>แม่นกว่า</th></tr></thead>
            <tbody>${gwRows}</tbody></table></div></details>`;
    } else {
      const pending = (res.snapshots_pending || []).length ? ` (เก็บแล้ว: GW${res.snapshots_pending.join(", GW")} รอจบ GW)` : "";
      honest = `<div class="bt-pending">🕒 กำลังเริ่มเก็บค่าที่โมเดลทำนายไว้ก่อน deadline ทุก GW${pending} ผลความแม่นจริงของโมเดลเราจะขึ้นที่นี่หลังจบ GW แรกที่เก็บไว้</div>`;
    }
    box.innerHTML = `
      ${walkforwardHtml(res.walkforward, res.goal_model)}
      <h4 class="bt-h4">🕒 ทำนายจริงก่อน deadline (เทียบ ep_next ของ FPL)</h4>
      ${honest}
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
    // The old bar chart plotted FPL's ep_next as if it were our model, so it is no longer drawn.
    const host = $("#backtestChartHost");
    if (host) host.innerHTML = "";
    loadModelGwEval();
  } catch (err) {
    box.innerHTML = `<span class="muted">โหลดผล Backtest ไม่สำเร็จ: ${err.message}</span>`;
  }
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
        <span class="muted" style="font-size:12px;">เทียบคำทำนายก่อนเดดไลน์กับสกอร์จริง (${ev.matches?.length || 0} นัด)</span>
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
      </div>` : ""}`;
    body.querySelector("#modelEvalGwSel")?.addEventListener("change", (e) => loadModelGwEval(Number(e.target.value)));
  } catch (err) {
    body.innerHTML = `<span class="muted">โหลด Model Scorecard ไม่สำเร็จ: ${err.message}</span>`;
  }
}

window.FPLTabs = window.FPLTabs || {};
window.FPLTabs.model = { load: loadModelBacktest, loadGoalSourceStatus, loadModelGwEval };
})();
