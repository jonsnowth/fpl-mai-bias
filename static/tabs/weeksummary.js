/* FPL ไร้อคติ — Week Summary / Deadline Readiness Checklist (lazy-loaded via loadTabModule("weeksummary")).
 * Exposes window.FPLTabs.weeksummary = { open }.
 */
/* ==================== WEEK SUMMARY ("what to do this GW") ==================== */
// One card that gathers the transfer pick, captain, bench order, chip and XI warnings from the
// pages they normally live on. Transfers and chip plan load on demand (cached).
(function initWeekSummary() {
  const modal = $("#weekModal");
  const body = $("#weekBody");
  if (!modal || !body) return;
  let weekDlTimer = null;
  const close = () => {
    if (weekDlTimer) { clearInterval(weekDlTimer); weekDlTimer = null; }
    modal.classList.add("hidden");
  };
  $("#closeWeekBtn")?.addEventListener("click", close);
  modal.addEventListener("click", (e) => {
    if (e.target === modal) close();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !modal.classList.contains("hidden")) close();
  });
  const esc = (t) => String(t ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  const srcBadge = (kind) =>
    kind === "confirmed"
      ? `<span class="wk-src wk-src-confirmed">ยืนยันแล้ว</span>`
      : kind === "forecast"
        ? `<span class="wk-src wk-src-forecast">คาดการณ์</span>`
        : "";
  const fixBtn = (label, key) =>
    `<button type="button" class="btn btn-secondary btn-sm wk-fix-btn" data-wk-action="${esc(key)}">${label}</button>`;
  const row = (icon, title, html, id = "", src = "", action = "") =>
    `<div class="wk-row"${id ? ` id="${id}"` : ""}><div class="wk-ic">${icon}</div><div class="wk-main"><div class="wk-t">${title}${srcBadge(src)}</div><div class="wk-v">${html}</div>${
      action ? `<div class="wk-fix">${action}</div>` : ""
    }</div>${
      id ? `<label class="wk-tick-wrap" title="ทำข้อนี้แล้ว"><input type="checkbox" class="wk-tick" data-k="${id}" aria-label="ทำแล้ว: ${title}" /></label>` : ""
    }</div>`;
  const pending = `<span class="wk-load"><span class="load-spin"></span>กำลังคำนวณ…</span>`;

  // P1.5: live Thai countdown banner + deadline notification preferences
  const deadlineIso = () => state.overview?.gw_ctx?.deadline_time || state.overview?.gw_ctx?.deadline_utc || "";
  const renderDlBanner = () => {
    const el = $("#wkDlCount");
    if (!el) return;
    el.textContent = window.FPLDeadline?.formatCountdown ? window.FPLDeadline.formatCountdown(deadlineIso()) : "";
  };
  const prefsHtml = () => {
    const p = window.FPLDeadline?.getPrefs ? window.FPLDeadline.getPrefs() : {};
    const chk = (key, label) =>
      `<label class="wk-pref-item"><input type="checkbox" data-pref="${key}"${p[key] ? " checked" : ""} /> <span>${label}</span></label>`;
    const perm = typeof Notification !== "undefined" ? Notification.permission : "unsupported";
    const permTxt = perm === "granted" ? "เปิดอยู่แล้ว" : perm === "denied" ? "ถูกปิดกั้นในเบราว์เซอร์" : "ยังไม่ได้เปิด";
    return `
      <details class="wk-prefs">
        <summary>⚙️ ตั้งค่าการแจ้งเตือนก่อน Deadline</summary>
        <div class="wk-prefs-body">
          <div class="wk-pref-grid">
            ${chk("h24", "แจ้งก่อน 24 ชม.")}
            ${chk("h3", "แจ้งก่อน 3 ชม.")}
            ${chk("h1", "แจ้งก่อน 1 ชม.")}
            ${chk("injury", "ตัวเจ็บ / แบน")}
            ${chk("captain", "กัปตัน")}
            ${chk("ftCap", "FT เต็ม 5")}
            ${chk("price", "ราคาเปลี่ยน")}
          </div>
          <div class="wk-pref-notify">
            <button type="button" class="btn btn-secondary btn-sm" data-wk-notify>🔔 เปิดการแจ้งเตือนเบราว์เซอร์</button>
            <span class="muted">${esc(permTxt)}</span>
          </div>
        </div>
      </details>`;
  };

  modal.addEventListener("click", (e) => {
    const act = e.target.closest?.("[data-wk-action]");
    if (act) {
      const key = act.dataset.wkAction;
      close();
      if (key === "pitch" || key === "captain") switchToTab("pitch");
      else if (key === "bench") { switchToTab("pitch"); $("#autoBenchBtn")?.click(); }
      else if (key === "transfers") switchToTab("transfers");
      return;
    }
    const notify = e.target.closest?.("[data-wk-notify]");
    if (notify) {
      if (typeof Notification === "undefined") return showError("เบราว์เซอร์นี้ไม่รองรับการแจ้งเตือน");
      Notification.requestPermission().then((perm) => {
        if (perm === "granted") {
          const p = window.FPLDeadline?.getPrefs ? window.FPLDeadline.getPrefs() : {};
          p.enabled = true;
          window.FPLDeadline?.savePrefs?.(p);
          notify.textContent = "✅ เปิดการแจ้งเตือนแล้ว";
          showQuickToast("เปิดการแจ้งเตือนก่อน Deadline แล้ว");
        } else {
          showError("กรุณาอนุญาตการแจ้งเตือนในเบราว์เซอร์");
        }
      });
      return;
    }
    if (e.target === modal) close();
  });
  body.addEventListener("change", (e) => {
    const cb = e.target.closest?.("[data-pref]");
    if (!cb) return;
    const p = window.FPLDeadline?.getPrefs ? window.FPLDeadline.getPrefs() : {};
    $$("#weekBody [data-pref]").forEach((x) => { p[x.dataset.pref] = x.checked; });
    window.FPLDeadline?.savePrefs?.(p);
  });

  function transferHtml() {
    const w = state.trWinner;
    if (!w) return `<span class="muted">ยังคำนวณไม่ได้</span>`;
    const g = Number(w.gain || 0);
    const gain = `<span class="wk-gain">${g >= 0 ? "+" : ""}${g.toFixed(1)} xPts</span>`;
    if (!w.plan || !w.plan.swaps?.length) return `🛑 <strong>ไม่ต้องย้าย — เก็บ FT</strong> ${gain}<div class="muted">${esc(w.sub)}</div>`;
    const swaps = w.plan.swaps.map((x) => `${esc(x.out.web_name)} ➔ <strong>${esc(x.in.web_name)}</strong>`).join("<br>");
    const hit = w.plan.hit_cost ? ` <span class="wk-hit">-${w.plan.hit_cost}</span>` : "";
    const head = w.plan.hit_cost ? "⚠️ <strong>ควรย้าย (ยอมติดลบ)</strong>" : "✅ <strong>ควรย้าย</strong>";
    return `${head}<br>${swaps}${hit} ${gain}`;
  }
  // Ticks per team + GW, kept on this device
  const tickKey = () => `fpl_wk_ticks_${state.teamId}_${state.teamData?.lineup?.gw}`;
  const getTicks = () => {
    try {
      return JSON.parse(localStorage.getItem(tickKey()) || "{}");
    } catch (_) {
      return {};
    }
  };
  function paintProgress() {
    const boxes = $$("#weekBody .wk-tick");
    const done = boxes.filter((b) => b.checked).length;
    const el = $("#wkProgress");
    if (el) el.innerHTML = done === boxes.length ? "🎉 เช็กครบทุกข้อแล้ว พร้อมเดดไลน์" : `เช็กแล้ว <strong>${done}/${boxes.length}</strong> ข้อ`;
  }
  function chipHtml(plan) {
    const short = { "3xc": "Triple Captain", bboost: "Bench Boost", freehit: "Free Hit", wildcard: "Wildcard" };
    const gw = Number(state.teamData?.lineup?.gw);
    const list = [...(plan?.plan || [])].filter((p) => p?.gw).sort((a, b) => a.gw - b.gw);
    const now = list.find((p) => Number(p.gw) === gw);
    if (now) return `<strong class="wk-chip-now">ใช้ ${short[now.chip] || now.chip} สัปดาห์นี้</strong>`;
    if (list[0]) return `<strong>ไม่ใช้ชิป</strong> <span class="muted">• แผนถัดไป: ${short[list[0].chip] || list[0].chip} GW${list[0].gw}</span>`;
    return `<strong>ไม่ใช้ชิป</strong>`;
  }

  async function open() {
    const td = state.teamData;
    const lu = td?.lineup;
    if (!lu?.starters?.length) return showError("กรุณาโหลดทีมก่อนครับ");
    const cap = lu.starters.find((p) => p.is_captain) || lu.starters.find((p) => Number(p.id) === Number(lu.captain_id));
    const vc = lu.starters.find((p) => p.is_vice_captain) || lu.starters.find((p) => Number(p.id) === Number(lu.vice_captain_id));
    const squad = [...lu.starters, ...(lu.bench || [])];
    const flagged = squad.filter((p) => p.status && p.status !== "a");
    const falling = squad.filter((p) => p.price_alert === "falling");
    const rising = squad.filter((p) => p.price_alert === "rising");
    const best = [...lu.starters].filter((p) => !OUT_STATUSES.has(String(p.status))).sort((a, b) => Number(b.xpts || 0) - Number(a.xpts || 0))[0];
    const capGap = cap && best && best !== cap ? Number(best.xpts || 0) - Number(cap.xpts || 0) : 0;
    const gctx = state.overview?.gw_ctx || {};
    const hrs = Number(gctx.hours_until_deadline);
    const dl = Number.isFinite(hrs) && hrs > 0 ? ` • ⏰ เหลือ ${hrs >= 48 ? `${Math.floor(hrs / 24)} วัน` : `${hrs.toFixed(1)} ชม.`} (${esc((gctx.deadline_thai || "").replace(" (เวลาไทย)", ""))})` : "";
    const bench = (lu.bench || []).map((p, i) => `${i === 0 ? "🧤" : i}. ${esc(p.web_name)} <span class="muted">${Number(p.xpts || 0).toFixed(1)}</span>`).join(" &nbsp; ");
    const sim = (state.appliedSim || []).length;
    // Feature #10: 10-Point Deadline Readiness Score (client-side, zero extra backend load)
    const ftVal = Number($("#ftOverrideInput")?.value ?? td.manager?.available_ft ?? 1);
    const xiInjured = lu.starters.filter((p) => p.status && p.status !== "a").length;
    const capP60 = cap?.p_60 != null ? Number(cap.p_60) : 1;
    const playableBench = (lu.bench || []).filter((p) => Number(p.xmins || 0) >= 45).length;
    const xiIds = new Set(lu.starters.map((p) => Number(p.id)));
    const tier1BadNews = (_squadNewsCache?.items || []).filter(
      (it) => xiIds.has(Number(it.player_id)) && (it.signal === "RULED_OUT" || it.signal === "MAJOR_DOUBT")
    ).length;
    const rChecks = [
      { label: "FT ไม่ล้น", pts: ftVal < 5 ? 2 : 0, ok: ftVal < 5, note: `เหลือ ${ftVal} FT` },
      { label: "XI ไร้ตัวเจ็บ", pts: xiInjured === 0 ? 2 : (xiInjured === 1 ? 1 : 0), ok: xiInjured === 0, note: xiInjured ? `มี ${xiInjured} ตัว` : "ครบ 11" },
      { label: "กัปตันปลอดภัย", pts: capP60 >= 0.75 && capGap < 0.8 ? 2 : (capP60 >= 0.75 ? 1 : 0), ok: capP60 >= 0.75 && capGap < 0.8, note: `p60 ${Math.round(capP60 * 100)}%` },
      { label: "สำรองพร้อมลง", pts: playableBench >= 2 ? 2 : (playableBench === 1 ? 1 : 0), ok: playableBench >= 2, note: `${playableBench}/4 คน` },
      { label: "ข่าวด่วน XI", pts: tier1BadNews === 0 ? 2 : 0, ok: tier1BadNews === 0, note: tier1BadNews ? `⚠️ ${tier1BadNews} ข่าวเสี่ยง` : "ปกติ" },
    ];
    const rTotal = rChecks.reduce((s, c) => s + c.pts, 0);
    const readinessBox = `
      <div class="wk-score-card">
        <div class="wk-score-head">
          <strong>🛡️ คะแนนความพร้อมก่อนเดดไลน์</strong>
          <span class="cp-act ${rTotal >= 8 ? "cp-act-play" : rTotal >= 6 ? "cp-act-consider" : "pgr-verdict-red"}">${rTotal}/10</span>
        </div>
        <div class="cp-metrics">
          ${rChecks.map((c) => `<span class="cp-pill${c.ok ? " pgr-pill-pos" : " cp-pill-warn"}">${c.ok ? "✅" : "⚠️"} ${c.label} (${c.note})</span>`).join("")}
        </div>
      </div>`;
    body.innerHTML = `
      <div class="wk-dl-banner" role="status">
        <span>⏰ Deadline GW${esc(lu.gw)} (${esc((gctx.deadline_thai || "-").replace(" (เวลาไทย)", ""))} น.)</span>
        <strong id="wkDlCount"></strong>
      </div>
      <div class="wk-sub">${esc(td.manager?.team_name || "")} • FT ${esc($("#ftOverrideInput")?.value || td.manager?.available_ft)} • เงิน £${esc($("#bankOverrideInput")?.value || "")}m${sim ? ` • <span class="wk-hit">ทีมจำลอง ${sim} ดีล</span>` : ""}</div>
      ${readinessBox}
      <div id="wkProgress" class="wk-progress"></div>
      ${row(
        flagged.length ? "⚠️" : "✅",
        "1. ตัวเจ็บ / น่าสงสัยในทีม (รวมสำรอง)",
        flagged.length
          ? flagged.map((p) => `<strong>${esc(p.web_name)}</strong>${lu.bench?.includes(p) ? ` <span class="muted">(สำรอง)</span>` : ""} <span class="muted">${esc((p.news ? translateInjuryNews(p.news) : "") || p.news || p.status)}</span>`).join("<br>")
          : `<span class="muted">ไม่มี ทุกคนพร้อมลงเล่น</span>`,
        "wkInj",
        "confirmed",
        fixBtn("ไปแก้ 11 ตัวจริง", "pitch")
      )}
      ${row(
        falling.length ? "📉" : "💰",
        "2. ราคาเสี่ยงลงคืนนี้",
        falling.length
          ? `${falling.map((p) => `<strong>${esc(p.web_name)}</strong>`).join(", ")} <div class="muted">ถ้าคิดจะขายอยู่แล้ว ขายก่อนราคาลงจะได้เงินคืนมากกว่า</div>`
          : `<span class="muted">ไม่มีตัวในทีมที่ใกล้ลงราคา</span>${rising.length ? `<div class="muted">📈 ใกล้ขึ้น: ${rising.map((p) => esc(p.web_name)).join(", ")}</div>` : ""}`,
        "wkPrice",
        "forecast",
        fixBtn("เช็กราคา", "transfers")
      )}
      ${row(
        "©️",
        "3. กัปตัน",
        cap
          ? `<strong>${esc(cap.web_name)}</strong> <span class="muted">${Number(cap.xpts || 0).toFixed(1)} xPts</span>${vc ? ` <span class="muted">• รอง: ${esc(vc.web_name)}</span>` : ""}${xptsRangeHtml(cap.range, true)}${
              capGap >= 0.5 ? `<div class="wk-hit">💡 ${esc(best.web_name)} คาดได้มากกว่า ${capGap.toFixed(1)} xPts ลองพิจารณาเปลี่ยนกัปตัน</div>` : ""
            }`
          : "-",
        "wkCap",
        "confirmed",
        fixBtn("ตั้งกัปตัน", "captain")
      )}
      ${row("🔁", "4. ย้ายตัว", pending, "wkTr", "forecast", fixBtn("ไปหน้าย้ายตัว", "transfers"))}
      ${row("🎯", "5. ชิป", pending, "wkChip", "forecast")}
      ${row("🪑", "6. ลำดับตัวสำรอง", bench || "-", "wkBench", "confirmed", fixBtn("จัดสำรองอัตโนมัติ", "bench"))}
      ${prefsHtml()}
      <div class="wk-note muted">11 ตัวจริง กัปตัน และสำรอง ใช้ตามสนามที่จัดไว้ตอนนี้ • ย้ายตัวมองล่วงหน้า ${state.horizon} GW • ป้าย <span class="wk-src wk-src-confirmed">ยืนยันแล้ว</span> = ข้อมูลจริงจาก FPL, <span class="wk-src wk-src-forecast">คาดการณ์</span> = ค่าประมาณจากโมเดล</div>
      <div class="wk-actions">
        <button type="button" class="btn btn-secondary btn-sm" data-wk-go="transfers">🔁 ไปหน้าย้ายตัว</button>
        <a class="btn btn-primary btn-sm" href="https://fantasy.premierleague.com/transfers" target="_blank" rel="noopener">ไปทำใน FPL ↗</a>
      </div>`;
    modal.classList.remove("hidden");
    renderDlBanner();
    if (weekDlTimer) clearInterval(weekDlTimer);
    weekDlTimer = setInterval(renderDlBanner, 60000);
    const ticks = getTicks();
    $$("#weekBody .wk-tick").forEach((b) => {
      b.checked = !!ticks[b.dataset.k];
      b.closest(".wk-row")?.classList.toggle("is-done", b.checked);
      b.addEventListener("change", () => {
        const t = getTicks();
        t[b.dataset.k] = b.checked;
        try {
          localStorage.setItem(tickKey(), JSON.stringify(t));
        } catch (_) {}
        b.closest(".wk-row")?.classList.toggle("is-done", b.checked);
        paintProgress();
      });
    });
    paintProgress();
    body.querySelector("[data-wk-go]")?.addEventListener("click", () => {
      close();
      switchToTab("transfers");
    });
    const tid = state.teamId;
    const trSlot = () => $("#wkTr .wk-v");
    const trP = state.transferData && state.trWinner && transfersLoadedForTeam === tid ? Promise.resolve() : fetchTransfers(tid);
    trP
      .then(() => {
        if (trSlot()) trSlot().innerHTML = transferHtml();
      })
      .catch((e) => {
        if (trSlot()) trSlot().innerHTML = `<span class="muted">คำนวณไม่สำเร็จ: ${esc(e.message)}</span>`;
      });
    cachedApiGet(`/api/chip-plan/${tid}?mw=${encodeURIComponent(getModelWeightsParam())}`, 10 * 60 * 1000)
      .then((plan) => {
        const el = $("#wkChip .wk-v");
        if (el) el.innerHTML = chipHtml(plan);
      })
      .catch(() => {
        const el = $("#wkChip .wk-v");
        if (el) el.innerHTML = `<span class="muted">โหลดแผนชิปไม่สำเร็จ</span>`;
      });
  }
  window.FPLTabs = window.FPLTabs || {};
  window.FPLTabs.weeksummary = { open };
})();
