/* FPL Strategist Pro Frontend Controller */

const state = {
  overview: null,
  playersIndex: [],
  teamId: null,
  teamData: null,
  transferData: null,
  fixturesData: null,
  fdrMode: "overall",
  horizon: 5,
  // Sandbox state: list of { out: playerObj, in: playerObj | null }
  sandboxOutIds: [],
  sandboxSwaps: [], // [{ out_id, in_id }]
  // Wildcard lock/exclude
  wcLocked: [], // [{ id, label }]
  wcExcluded: [], // [{ id, label }]
  // Team Goal BIAS: { [team_id]: delta_goals }
  teamBias: {},
};

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

function fmtCost(tenths) {
  return `£${(Number(tenths || 0) / 10).toFixed(1)}m`;
}

function fmtGain(val) {
  const num = Number(val || 0);
  const sign = num > 0 ? "+" : "";
  const cls = num > 0 ? "gain-pos" : num < 0 ? "gain-neg" : "";
  return `<span class="${cls}">${sign}${num.toFixed(2)}</span>`;
}

function fdrClass(fdr, isBlank) {
  if (isBlank) return "fdr-blank";
  const r = Math.round(Number(fdr || 3));
  return `fdr-${Math.max(1, Math.min(5, r))}`;
}

/* Original club-tone jersey palette (no logos/trademarks) */
const CLUB_KIT_COLORS = {
  ARS: { body: "#dc2626", sleeve: "#f8fafc", collar: "#f8fafc" },
  AVL: { body: "#6c1d45", sleeve: "#7dd3fc", collar: "#7dd3fc" },
  BOU: { body: "#dc2626", sleeve: "#111827", collar: "#111827", stripe: "#111827" },
  BRE: { body: "#dc2626", sleeve: "#dc2626", collar: "#111827", stripe: "#f8fafc" },
  BHA: { body: "#1d4ed8", sleeve: "#1d4ed8", collar: "#f8fafc", stripe: "#f8fafc" },
  BUR: { body: "#6c1d45", sleeve: "#7dd3fc", collar: "#7dd3fc" },
  CHE: { body: "#1d4ed8", sleeve: "#1d4ed8", collar: "#f8fafc" },
  CRY: { body: "#1d4ed8", sleeve: "#dc2626", collar: "#facc15", stripe: "#dc2626" },
  EVE: { body: "#1e40af", sleeve: "#1e40af", collar: "#f8fafc" },
  FUL: { body: "#f8fafc", sleeve: "#f8fafc", collar: "#111827" },
  IPS: { body: "#1d4ed8", sleeve: "#1d4ed8", collar: "#f8fafc" },
  LEE: { body: "#f8fafc", sleeve: "#f8fafc", collar: "#facc15" },
  LEI: { body: "#1d4ed8", sleeve: "#1d4ed8", collar: "#facc15" },
  LIV: { body: "#c8102e", sleeve: "#c8102e", collar: "#f8fafc" },
  MCI: { body: "#6cabdd", sleeve: "#6cabdd", collar: "#f8fafc" },
  MUN: { body: "#da291c", sleeve: "#da291c", collar: "#111827" },
  NEW: { body: "#111827", sleeve: "#111827", collar: "#f8fafc", stripe: "#f8fafc" },
  NFO: { body: "#dc2626", sleeve: "#dc2626", collar: "#f8fafc" },
  SOU: { body: "#dc2626", sleeve: "#dc2626", collar: "#111827", stripe: "#f8fafc" },
  SUN: { body: "#dc2626", sleeve: "#dc2626", collar: "#111827", stripe: "#f8fafc" },
  TOT: { body: "#f8fafc", sleeve: "#f8fafc", collar: "#1e293b" },
  WHU: { body: "#7a263a", sleeve: "#7dd3fc", collar: "#7dd3fc" },
  WOL: { body: "#f59e0b", sleeve: "#f59e0b", collar: "#111827" },
};

function renderKitSvg(teamShort, pos) {
  const isGk = Number(pos) === 1;
  const kit = isGk
    ? { body: "#22c55e", sleeve: "#15803d", collar: "#052e16" }
    : CLUB_KIT_COLORS[teamShort] || { body: "#475569", sleeve: "#334155", collar: "#e2e8f0" };
  const stripes = kit.stripe
    ? `<rect x="24" y="13" width="5" height="39" fill="${kit.stripe}" opacity="0.9"/>
       <rect x="35" y="13" width="5" height="39" fill="${kit.stripe}" opacity="0.9"/>`
    : "";
  return `
    <svg class="kit-svg" viewBox="0 0 64 58" aria-hidden="true">
      <path d="M18 10 L6 20 L13 31 L19 26 L19 53 L45 53 L45 26 L51 31 L58 20 L46 10 L38 8 C36 13 28 13 26 8 Z"
            fill="${kit.body}" stroke="rgba(15,23,42,0.45)" stroke-width="2" stroke-linejoin="round"/>
      <path d="M18 10 L6 20 L13 31 L19 26 L19 15 Z" fill="${kit.sleeve}"/>
      <path d="M46 10 L58 20 L51 31 L45 26 L45 15 Z" fill="${kit.sleeve}"/>
      ${stripes}
      <path d="M26 8 C28 14 36 14 38 8" fill="none" stroke="${kit.collar}" stroke-width="3" stroke-linecap="round"/>
    </svg>`;
}

function showLoading(text = "กำลังดึงข้อมูลล่าสุดจาก FPL API และคำนวณโมเดล xPts...") {
  $("#loadingText").textContent = text;
  $("#loadingOverlay").classList.remove("hidden");
}

function hideLoading() {
  $("#loadingOverlay").classList.add("hidden");
}

function showError(msg) {
  const toast = $("#alertToast");
  if (!msg) {
    toast.classList.add("hidden");
    toast.textContent = "";
    return;
  }
  toast.textContent = `⚠️ ${msg}`;
  toast.classList.remove("hidden");
}

window.showFplToast = showError;

let isApplyingCloudData = false;

function syncProfileToCloud(partial) {
  if (isApplyingCloudData) return;
  window.FPLCloud?.saveUserProfile(partial);
}

window.onFplCloudAuthChange = function (user, saved) {
  if (!user || !saved) return;
  isApplyingCloudData = true;
  try {
    if (saved.theme === "light" || saved.theme === "dark") {
      applyTheme(saved.theme, false);
    }
    if (saved.horizon && saved.horizon >= 3 && saved.horizon <= 6) {
      state.horizon = Number(saved.horizon);
      $("#horizonSelect").value = String(state.horizon);
    }
    if (saved.wcMode === "wildcard" || saved.wcMode === "freehit") {
      $("#wcModeSelect").value = saved.wcMode;
    }
    if (saved.wcBudget) {
      $("#wcBudgetInput").value = Number(saved.wcBudget).toFixed(1);
    }
    if (Array.isArray(saved.wcLocked)) {
      state.wcLocked = saved.wcLocked;
    }
    if (Array.isArray(saved.wcExcluded)) {
      state.wcExcluded = saved.wcExcluded;
    }
    renderWcTags();

    if (saved.teamId) {
      $("#teamIdInput").value = saved.teamId;
      const hasOverride =
        saved.ftOverride !== undefined && saved.ftOverride !== null ||
        saved.bankOverride !== undefined && saved.bankOverride !== null;
      if (saved.ftOverride !== undefined && saved.ftOverride !== null) {
        $("#ftOverrideInput").value = saved.ftOverride;
      }
      if (saved.bankOverride !== undefined && saved.bankOverride !== null) {
        $("#bankOverrideInput").value = Number(saved.bankOverride).toFixed(1);
      }
      loadTeam(saved.teamId, hasOverride, false);
    }
  } finally {
    isApplyingCloudData = false;
  }
};

async function apiGet(url) {
  const res = await fetch(url);
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  return data;
}

async function apiPost(url, payload) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  return data;
}

/* ==================== THEME & PWA ==================== */

function applyTheme(theme, persistCloud = true) {
  const normalized = theme === "light" ? "light" : "dark";
  document.documentElement.setAttribute("data-theme", normalized);
  localStorage.setItem("fpl_theme", normalized);
  const btn = $("#themeToggleBtn");
  if (btn) {
    btn.textContent = normalized === "light" ? "🌙 โหมดมืด" : "☀️ โหมดสว่าง";
  }
  const meta = $("#themeColorMeta");
  if (meta) {
    meta.setAttribute("content", normalized === "light" ? "#f4f6f9" : "#0b0f17");
  }
  if (persistCloud) {
    syncProfileToCloud({ theme: normalized });
  }
}

function initThemeAndPwa() {
  const current = document.documentElement.getAttribute("data-theme") || "dark";
  applyTheme(current);
  const btn = $("#themeToggleBtn");
  if (btn) {
    btn.addEventListener("click", () => {
      const next =
        document.documentElement.getAttribute("data-theme") === "light" ? "dark" : "light";
      applyTheme(next);
    });
  }
  const fontSel = $("#fontSelect");
  if (fontSel) {
    const savedFont = localStorage.getItem("fpl_font");
    if (savedFont) {
      fontSel.value = savedFont;
      document.documentElement.style.setProperty("--font-family", savedFont);
    }
    fontSel.addEventListener("change", (e) => {
      const val = e.target.value;
      document.documentElement.style.setProperty("--font-family", val);
      localStorage.setItem("fpl_font", val);
    });
  }

  // Font size +/- controls (default 1.12 = +2 sizes)
  let currentScale = parseFloat(localStorage.getItem("fpl_font_scale") || "1.12");
  const applyScale = (val) => {
    currentScale = Math.max(0.88, Math.min(1.36, Math.round(val * 100) / 100));
    document.documentElement.style.setProperty("--ui-scale", String(currentScale));
    localStorage.setItem("fpl_font_scale", String(currentScale));
    const lbl = $("#fontScaleLabel");
    if (lbl) lbl.textContent = `${Math.round(currentScale * 100)}%`;
  };
  applyScale(currentScale);
  $("#fontDecBtn")?.addEventListener("click", () => applyScale(currentScale - 0.06));
  $("#fontIncBtn")?.addEventListener("click", () => applyScale(currentScale + 0.06));
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  }
}

/* ==================== INIT & OVERVIEW ==================== */

async function initApp() {
  initThemeAndPwa();
  bindEvents();
  try {
    showLoading("กำลังโหลดข้อมูลนักเตะและโปรแกรมพรีเมียร์ลีกล่าสุด...");
    const [overview, fixturesData] = await Promise.all([
      apiGet("/api/overview"),
      apiGet("/api/fixtures?horizon=6"),
    ]);
    state.overview = overview;
    state.playersIndex = overview.players_index || [];
    state.fixturesData = fixturesData;

    renderHeaderContext(overview.gw_ctx);
    renderSpotlight(overview.top_spotlight || []);
    populateDatalist(state.playersIndex);
    renderFdrTable();
    renderBiasGrid();
    loadScoutTable();
    loadInjuriesReport();
  } catch (err) {
    showError(err.message);
  } finally {
    hideLoading();
  }
}

function renderHeaderContext(gwCtx) {
  if (!gwCtx) return;
  $("#gwSubtitle").textContent = `GW ปัจจุบัน: GW${gwCtx.current_gw} | วางแผนล่วงหน้า: ${gwCtx.next_gw_name}`;
  $("#deadlinePill").textContent = `Deadline: ${gwCtx.deadline_thai}`;
  $("#timingAdvice").textContent = gwCtx.timing_advice;

  const wcGwSel = $("#wcTargetGwSelect");
  if (wcGwSel && wcGwSel.options.length === 0) {
    const start = Number(gwCtx.next_gw || 1);
    const opts = [];
    for (let gw = start; gw <= 38; gw++) {
      const suffix = gw === start ? " (สัปดาห์หน้า)" : "";
      opts.push(`<option value="${gw}">GW${gw}${suffix}</option>`);
    }
    wcGwSel.innerHTML = opts.join("");
  }
}

function renderSpotlight(list) {
  const grid = $("#spotlightGrid");
  grid.innerHTML = list
    .map(
      (p) => `
    <div class="spot-card">
      <div>
        <span class="pos-pill pos-${p.pos}">${p.pos_name}</span>
        <strong>${p.web_name}</strong>
        <div class="muted">${p.team_short} • ${fmtCost(p.now_cost)}</div>
      </div>
      <div style="text-align:right">
        <div class="node-xpts">${p.next_gw_xpts.toFixed(1)} xPts</div>
        <div class="muted">6GW: ${p.horizon_xpts.toFixed(1)}</div>
      </div>
    </div>`
    )
    .join("");
}

function populateDatalist(players) {
  const dl = $("#playersDatalist");
  dl.innerHTML = players
    .map(
      (p) =>
        `<option value="${p.web_name} (${p.team_short}) - ${fmtCost(p.now_cost)} [#${p.id}]"></option>`
    )
    .join("");
}

function parseDatalistPlayerId(inputVal) {
  if (!inputVal) return null;
  const m = inputVal.match(/\[#(\d+)\]/);
  if (m) return Number(m[1]);
  const q = inputVal.trim().toLowerCase();
  const hit = state.playersIndex.find(
    (p) => p.web_name.toLowerCase() === q || p.full_name.toLowerCase() === q
  );
  return hit ? hit.id : null;
}

/* ==================== LOAD TEAM & TRANSFERS ==================== */

async function loadTeam(teamId, useOverrides = false, saveCloud = true) {
  if (!teamId) {
    showError("กรุณากรอกเลข FPL Team ID ก่อนครับ");
    return;
  }
  showError("");
  state.teamId = Number(teamId);
  $("#teamIdInput").value = state.teamId;

  const params = new URLSearchParams({ horizon: String(state.horizon) });
  if (useOverrides) {
    const ftVal = $("#ftOverrideInput").value;
    const bankVal = $("#bankOverrideInput").value;
    if (ftVal !== "") params.set("ft", String(parseInt(ftVal, 10)));
    if (bankVal !== "") params.set("bank", String(Math.round(parseFloat(bankVal) * 10)));
  }
  const biasPairs = Object.entries(state.teamBias || {})
    .filter(([, v]) => Math.abs(Number(v)) > 0)
    .map(([k, v]) => `${k}:${Number(v).toFixed(2)}`);
  if (biasPairs.length > 0) {
    params.set("bias", biasPairs.join(","));
  }

  try {
    showLoading(`กำลังดึงข้อมูล Team #${teamId} พร้อมคำนวณราคาขายจริงและแผนเปลี่ยนตัว...`);
    const [teamData, transferData] = await Promise.all([
      apiGet(`/api/team/${teamId}?${params.toString()}`),
      apiGet(`/api/transfers/${teamId}?${params.toString()}`),
    ]);
    state.teamData = teamData;
    state.transferData = transferData;
    state.sandboxOutIds = [];
    state.sandboxSwaps = [];
    $("#demoTeamBtn")?.classList.add("hidden");

    if (!useOverrides) {
      $("#ftOverrideInput").value = teamData.manager.available_ft;
      $("#bankOverrideInput").value = (teamData.manager.bank / 10).toFixed(1);
    }
    // Auto-fill Wildcard budget with user's total sellable value
    $("#wcBudgetInput").value = (teamData.manager.total_sellable_value / 10).toFixed(1);

    if (saveCloud) {
      syncProfileToCloud({
        teamId: state.teamId,
        ftOverride: useOverrides && $("#ftOverrideInput").value !== "" ? parseInt($("#ftOverrideInput").value, 10) : null,
        bankOverride: useOverrides && $("#bankOverrideInput").value !== "" ? parseFloat($("#bankOverrideInput").value) : null,
        horizon: state.horizon,
      });
    }

    renderHeaderContext(teamData.gw_ctx);
    renderManagerMeta(teamData.manager);
    renderPitchTab(teamData);
    renderTransfersTab(transferData);
  } catch (err) {
    showError(err.message);
  } finally {
    hideLoading();
  }
}

function renderManagerMeta(mgr) {
  const chipsHtml = (mgr.available_chips || [])
    .map(
      (c) =>
        `<span class="chip-badge ${c.available ? "avail" : "used"}" title="${c.label}">${c.short}${c.used_event ? ` (GW${c.used_event})` : ""}</span>`
    )
    .join("");

  $("#managerMeta").innerHTML = `
    <span class="meta-pill">👤 ${mgr.team_name} (${mgr.player_name || "#" + mgr.team_id})</span>
    <span class="meta-pill">🏆 ${Number(mgr.overall_points).toLocaleString()} pts (#${Number(mgr.overall_rank || 0).toLocaleString()})</span>
    <span class="meta-pill">🔁 ${mgr.available_ft} FT • 💰 ITB ${fmtCost(mgr.bank)} • มูลค่าขายจริง ${fmtCost(mgr.total_sellable_value)}</span>
    ${chipsHtml}
  `;
}

/* ==================== TAB 1: PITCH & TEAM ANALYSIS ==================== */

function renderPitchTab(data) {
  $("#pitchEmptyState").classList.add("hidden");
  $("#pitchContent").classList.remove("hidden");

  const lu = data.lineup;
  $("#pitchTitle").textContent = `แผนการเล่นแนะนำ ${lu.formation} (GW${lu.gw})`;
  $("#pitchSub").textContent = `11 ตัวจริง ${lu.starting_xpts.toFixed(1)} xPts + กัปตัน • สำรองรวม ${lu.bench_xpts.toFixed(1)} xPts`;
  $("#totalXiXpts").textContent = lu.starting_xpts_with_captain.toFixed(1);

  renderPitchNodes(lu, "pitch");

  // Readiness
  $("#readinessScore").textContent = `${data.readiness_score} / 10`;
  $("#readinessDesc").textContent = `ตัวจริงที่คาดว่าจะได้ลงเล่น (>=45 นาที): ${data.playable_starters}/11 คน`;

  // Captain Picks
  const cp = lu.captain_picks || {};
  const styles = [
    { key: "safe", title: "🛡️ Safe Pick (สายเซฟ)" },
    { key: "upside", title: "🚀 High Upside (ลุ้นแต้มระเบิด)" },
    { key: "differential", title: "🎯 Differential (สายฉีก <10%)" },
  ];
  $("#captainCards").innerHTML = styles
    .filter((s) => cp[s.key])
    .map((s) => {
      const c = cp[s.key];
      return `
        <div class="cap-card">
          <div>
            <div class="cap-style">${s.title}</div>
            <strong>${c.web_name}</strong> <span class="muted">(${c.team_short} • ${c.fixture})</span>
            <div class="muted">${c.reason} • ยอดถือ ${c.selected_by_percent}%</div>
          </div>
          <div class="node-xpts" style="font-size:15px">${c.xpts.toFixed(1)}</div>
        </div>`;
    })
    .join("");

  // Alerts
  const alertsEl = $("#teamAlertsList");
  if (!data.alerts || data.alerts.length === 0) {
    alertsEl.innerHTML = `<div class="alert-item"><strong>ทีมสมบูรณ์พร้อมลุย</strong>ไม่มีธงเจ็บ/แบน หรือความเสี่ยงเร่งด่วนในทีม</div>`;
  } else {
    alertsEl.innerHTML = data.alerts
      .map(
        (a) => `
      <div class="alert-item ${a.type || "info"}">
        <strong>${a.title}</strong>
        <span>${a.detail}</span>
      </div>`
      )
      .join("");
  }
}

function renderPitchNodes(lu, prefix) {
  const rows = { 1: [], 2: [], 3: [], 4: [] };
  (lu.starters || []).forEach((p) => rows[p.pos].push(p));

  const cardHtml = (p, showPrices = true) => {
    const fx = p.fixture || {};
    const fdrCls = fdrClass(fx.fdr, fx.is_blank);
    const capBadge = p.is_captain
      ? `<span class="cap-tag">C</span>`
      : p.is_vice_captain
      ? `<span class="cap-tag vc">VC</span>`
      : "";
    const flag =
      p.status && p.status !== "a"
        ? `<div class="node-flag">⚠ ${p.news || "เช็กฟิต"}</div>`
        : p.xmins < 45
        ? `<div class="node-flag">⏱ ~${Math.round(p.xmins)} น.</div>`
        : "";
    const priceLine =
      showPrices && p.selling_cost !== undefined
        ? `<div class="node-prices" title="ซื้อ/ตลาด/ขายจริง">ขาย ${fmtCost(p.selling_cost)}</div>`
        : `<div class="node-prices">${fmtCost(p.now_cost)}</div>`;

    return `
      <div class="player-node">
        <div class="node-top">
          <span class="club-tag">${p.team_short}</span>
          ${capBadge}
        </div>
        <div class="kit-wrap">${renderKitSvg(p.team_short, p.pos)}</div>
        <div class="node-name" title="${p.full_name || p.web_name}">${p.web_name}</div>
        <div class="node-fx ${fdrCls}">${fx.label || "-"}</div>
        <div class="node-xpts">${Number(p.xpts).toFixed(1)} xPts</div>
        ${priceLine}
        ${flag}
      </div>`;
  };

  $(`#${prefix}RowGK`).innerHTML = rows[1].map((p) => cardHtml(p)).join("");
  $(`#${prefix}RowDEF`).innerHTML = rows[2].map((p) => cardHtml(p)).join("");
  $(`#${prefix}RowMID`).innerHTML = rows[3].map((p) => cardHtml(p)).join("");
  $(`#${prefix}RowFWD`).innerHTML = rows[4].map((p) => cardHtml(p)).join("");
  $(`#${prefix}Bench`).innerHTML = (lu.bench || []).map((p) => cardHtml(p)).join("");
}

/* ==================== TAB 2: TRANSFER PLANNER & SANDBOX ==================== */

function renderTransfersTab(tr) {
  $("#transfersEmptyState").classList.add("hidden");
  $("#transfersContent").classList.remove("hidden");

  const nextGw = tr.gws?.[0] || state.overview?.gw_ctx?.next_gw || "";
  const nextGwLabel = nextGw ? `GW${nextGw}` : "GW ถัดไป";
  const altTh = $("#altNextGwTh");
  if (altTh) altTh.textContent = `${nextGwLabel} (+/-)`;

  $("#transferBaselineSummary").textContent =
    `ทีมปัจจุบัน (${tr.available_ft} FT • ITB ${fmtCost(tr.bank)}): คาดหวัง ${nextGwLabel} ${tr.baseline.next_gw_xpts.toFixed(1)} xPts | รวม ${tr.horizon} GW: ${tr.baseline.horizon_xpts.toFixed(1)} xPts`;

  const hitPlans = tr.hit_plans || {};
  const cards = [
    {
      title: "แผน A: แนะนำสูงสุด (ใช้ FT ฟรี)",
      plan: tr.best_free_plan,
      cls: "optimal",
      pillCls: "free",
    },
    {
      title: "แผน B: ดอง FT (Roll Transfer)",
      plan: tr.roll_ft_plan,
      cls: "",
      pillCls: "roll",
    },
    {
      title: "วิเคราะห์ติดลบ -4 แต้ม",
      plan: hitPlans.hit_4 || tr.best_hit_plan,
      cls: "",
      pillCls: (hitPlans.hit_4 || tr.best_hit_plan)?.hit_verdict === "WORTH_HIT" ? "worth" : "avoid",
    },
    {
      title: "วิเคราะห์ติดลบ -8 แต้ม",
      plan: hitPlans.hit_8,
      cls: "",
      pillCls: hitPlans.hit_8?.hit_verdict === "WORTH_HIT" ? "worth" : "avoid",
    },
    {
      title: "วิเคราะห์ติดลบ -12 แต้ม",
      plan: hitPlans.hit_12,
      cls: "",
      pillCls: hitPlans.hit_12?.hit_verdict === "WORTH_HIT" ? "worth" : "avoid",
    },
  ];

  $("#strategyGrid").innerHTML = cards
    .map((item, idx) => {
      const p = item.plan;
      if (!p) {
        return `<div class="strategy-card"><h3>${item.title}</h3><p class="muted">ไม่พบแผนเปลี่ยนตัวที่เข้าเงื่อนไข</p></div>`;
      }
      const swapsHtml =
        p.swaps && p.swaps.length
          ? p.swaps
              .map(
                (s) => `
              <div class="swap-line">
                <span>❌ <strong>${s.out.web_name}</strong> (${fmtCost(s.out.selling_cost)})</span>
                <span>➔</span>
                <span>✅ <strong>${s.in.web_name}</strong> (${fmtCost(s.in.now_cost)})</span>
              </div>`
              )
              .join("")
          : `<div class="swap-line"><span>ไม่เปลี่ยนตัวสัปดาห์นี้ — เก็บโควตา FT เพิ่มเป็น ${p.remaining_ft_next_gw} FT</span></div>`;

      const simBtn =
        p.swaps && p.swaps.length
          ? `<button class="btn btn-secondary btn-sm apply-plan-btn" data-plan-idx="${idx}">นำไปลองในกระดานจำลอง</button>`
          : "";

      return `
        <div class="strategy-card ${item.cls}">
          <div>
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:8px;">
              <h3 style="margin:0;font-size:15px;">${item.title}</h3>
            </div>
            <span class="verdict-pill ${item.pillCls}">${p.hit_verdict_label}</span>
            <div style="display:flex;flex-direction:column;gap:6px;margin-top:10px;">${swapsHtml}</div>
          </div>
          <div>
            <div class="metric-block points-block">
              <div class="metric-block-title">📊 สรุปแต้มคาดหวัง (xPts)</div>
              <div class="math-grid">
                <div><span>${nextGwLabel}</span><strong>${fmtGain(p.next_gw_gain)} <small>xPts</small></strong></div>
                <div><span>รวม ${tr.horizon} GW (ก่อนหัก)</span><strong>${fmtGain(p.gross_horizon_gain)} <small>xPts</small></strong></div>
                <div><span>สุทธิ (หลังหัก${p.hit_cost > 0 ? ` -${p.hit_cost}` : ""})</span><strong>${fmtGain(p.net_horizon_gain)} <small>xPts</small></strong></div>
              </div>
            </div>
            <div class="metric-block money-block">
              <div class="metric-block-title">💰 สรุปการเงิน &amp; โควตา (เงิน / FT)</div>
              <div class="math-grid">
                <div><span>เงินเหลือ (ITB)</span><strong class="money-val">${fmtCost(p.bank_after)}</strong></div>
                <div><span>กำไรที่ล็อกเสีย</span><strong class="money-sub">${fmtCost(p.locked_value_lost)}</strong></div>
                <div><span>FT สัปดาห์หน้า</span><strong>${p.remaining_ft_next_gw} FT</strong></div>
              </div>
            </div>
            ${simBtn ? `<div style="margin-top:10px;display:flex;justify-content:flex-end;">${simBtn}</div>` : ""}
          </div>
        </div>`;
    })
    .join("");

  $$(".apply-plan-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const idx = Number(btn.dataset.planIdx);
      const chosen = cards[idx]?.plan;
      if (chosen) applyPlanToSandbox(chosen);
    });
  });

  // Alternatives table
  const altBody = $("#altPlansTable tbody");
  altBody.innerHTML = (tr.top_alternatives || [])
    .map((p, idx) => {
      const dealStr = p.swaps
        .map((s) => `${s.out.web_name} ➔ ${s.in.web_name}`)
        .join(" | ");
      const hitStr = p.hit_cost > 0 ? `${p.num_transfers} ตัว (-${p.hit_cost})` : `${p.ft_used} FT (ฟรี)`;
      return `
        <tr>
          <td>${dealStr}</td>
          <td>${hitStr}</td>
          <td>${fmtCost(p.bank_after)}</td>
          <td>${fmtCost(p.locked_value_lost)}</td>
          <td>${fmtGain(p.next_gw_gain)}</td>
          <td>${fmtGain(p.net_horizon_gain)}</td>
          <td><button class="btn btn-ghost btn-sm alt-sim-btn" data-alt-idx="${idx}">จำลอง</button></td>
        </tr>`;
    })
    .join("");

  $$(".alt-sim-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const p = tr.top_alternatives[Number(btn.dataset.altIdx)];
      if (p) applyPlanToSandbox(p);
    });
  });

  renderSandbox();
}

function applyPlanToSandbox(plan) {
  state.sandboxOutIds = plan.swaps.map((s) => s.out.id);
  state.sandboxSwaps = plan.swaps.map((s) => ({ out_id: s.out.id, in_id: s.in.id }));
  renderSandbox();
  runSandboxSimulation();
  $("#sandboxBanner").scrollIntoView({ behavior: "smooth", block: "center" });
}

function renderSandbox() {
  const tr = state.transferData;
  if (!tr) return;

  const squadMap = new Map(tr.squad_table.map((p) => [p.id, p]));
  const outSet = new Set(state.sandboxOutIds);

  // Squad table
  const squadBody = $("#sandboxSquadTable tbody");
  squadBody.innerHTML = tr.squad_table
    .map((p) => {
      const isOut = outSet.has(p.id);
      const swapObj = state.sandboxSwaps.find((s) => s.out_id === p.id);
      const actionBtn = isOut
        ? `<button class="btn btn-danger-outline btn-sm sb-toggle-out" data-id="${p.id}">ยกเลิก</button>`
        : `<button class="btn btn-secondary btn-sm sb-toggle-out" data-id="${p.id}">ขายออก</button>`;
      const extraIn = swapObj
        ? `<div class="muted" style="color:var(--emerald)">➔ รอ/เลือก: #${swapObj.in_id}</div>`
        : isOut
        ? `<div class="muted" style="color:var(--amber)">รอเลือกตัวแทน...</div>`
        : "";

      return `
        <tr style="${isOut ? "background:rgba(251,113,133,0.08)" : ""}">
          <td><span class="pos-pill pos-${p.pos}">${p.pos_name}</span></td>
          <td><strong>${p.web_name}</strong> <span class="muted">(${p.team_short})</span>${extraIn}</td>
          <td>${fmtCost(p.purchase_cost)}</td>
          <td>${fmtCost(p.now_cost)}</td>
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

  // Compute remaining sandbox budget & needed positions
  const matchedOutIds = new Set(state.sandboxSwaps.map((s) => s.out_id));
  const pendingOutIds = state.sandboxOutIds.filter((id) => !matchedOutIds.has(id));

  let totalSell = 0;
  state.sandboxOutIds.forEach((id) => {
    const p = squadMap.get(id);
    if (p) totalSell += p.selling_cost;
  });

  const idxMap = new Map(state.playersIndex.map((p) => [p.id, p]));
  let totalBuy = 0;
  state.sandboxSwaps.forEach((s) => {
    const inp = idxMap.get(s.in_id);
    if (inp) totalBuy += inp.now_cost;
  });

  const availBudget = tr.bank + totalSell - totalBuy;
  const numTrades = state.sandboxSwaps.length;
  const hitCost = Math.max(0, numTrades - tr.available_ft) * 4;

  // Club count check on resulting squad
  const clubCounts = {};
  tr.squad_table.forEach((p) => {
    if (!outSet.has(p.id)) {
      clubCounts[p.team_id] = (clubCounts[p.team_id] || 0) + 1;
    }
  });
  state.sandboxSwaps.forEach((s) => {
    const inp = idxMap.get(s.in_id);
    if (inp) clubCounts[inp.team_id] = (clubCounts[inp.team_id] || 0) + 1;
  });
  const overClub = Object.values(clubCounts).some((c) => c > 3);

  const swapsText = state.sandboxSwaps
    .map((s) => {
      const o = squadMap.get(s.out_id);
      const i = idxMap.get(s.in_id);
      return `<span class="tag-chip lock">${o?.web_name} ➔ ${i?.web_name}</span>`;
    })
    .join(" ");

  $("#sandboxBanner").innerHTML = `
    <div class="sandbox-metrics">
      <div><span class="muted">งบคงเหลือจริง (ITB): </span><strong class="${availBudget < 0 ? "gain-neg" : "gain-pos"}">${fmtCost(availBudget)}</strong></div>
      <div><span class="muted">ใช้ FT / ติดลบ: </span><strong>${Math.min(numTrades, tr.available_ft)} FT ${hitCost > 0 ? `(<span class="gain-neg">-${hitCost}</span>)` : "(ฟรี)"}</strong></div>
      <div><span class="muted">โควตาสโมสร: </span><strong class="${overClub ? "gain-neg" : "gain-pos"}">${overClub ? "เกิน 3 คน!" : "ผ่าน (<=3 คน)"}</strong></div>
    </div>
    <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
      ${swapsText}
      <button id="runSandboxBtn" class="btn btn-primary btn-sm" ${numTrades === 0 ? "disabled" : ""}>คำนวณผล &amp; ดู 11 ตัวจริงใหม่</button>
    </div>
  `;

  if ($("#runSandboxBtn")) {
    $("#runSandboxBtn").addEventListener("click", runSandboxSimulation);
  }

  // Filter candidate picker
  const q = ($("#candSearchInput").value || "").trim().toLowerCase();
  let posFilter = $("#candPosSelect").value ? Number($("#candPosSelect").value) : null;
  if (!posFilter && pendingOutIds.length > 0) {
    posFilter = squadMap.get(pendingOutIds[0])?.pos || null;
  }
  const affordableOnly = $("#candAffordableOnly").checked;

  // Merge candidate pool + players index
  const poolFlat = Object.values(tr.candidate_pool || {}).flat();
  const poolById = new Map(poolFlat.map((c) => [c.id, c]));

  const currentOrIn = new Set(tr.squad_table.map((p) => p.id));
  state.sandboxSwaps.forEach((s) => currentOrIn.add(s.in_id));

  let cands = state.playersIndex
    .filter((p) => !currentOrIn.has(p.id))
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
  cands = cands.slice(0, 30);

  const candBody = $("#sandboxCandTable tbody");
  candBody.innerHTML = cands
    .map((p) => {
      const rich = poolById.get(p.id);
      const canAssign = pendingOutIds.some((oid) => squadMap.get(oid)?.pos === p.pos);
      const fxStr = rich?.upcoming_fixtures
        ? rich.upcoming_fixtures.map((f) => f.label).join(", ")
        : "-";
      return `
        <tr>
          <td><span class="pos-pill pos-${p.pos}">${p.pos_name}</span> <strong>${p.web_name}</strong> <span class="muted">(${p.team_short})</span></td>
          <td>${fmtCost(p.now_cost)}</td>
          <td><strong>${p.horizon_xpts.toFixed(1)}</strong></td>
          <td>${rich ? rich.rolling_xgi90.toFixed(2) : "-"}</td>
          <td class="muted">${fxStr}</td>
          <td>
            <button class="btn btn-primary btn-sm sb-pick-in" data-id="${p.id}" data-pos="${p.pos}" ${!canAssign ? "disabled title='กรุณากด [ขายออก] ตำแหน่งเดียวกันทางซ้ายก่อน'" : ""}>
              เลือกเข้า
            </button>
          </td>
        </tr>`;
    })
    .join("");

  $$(".sb-pick-in").forEach((btn) => {
    btn.addEventListener("click", () => {
      const inId = Number(btn.dataset.id);
      const inPos = Number(btn.dataset.pos);
      const targetOutId = pendingOutIds.find((oid) => squadMap.get(oid)?.pos === inPos);
      if (!targetOutId) {
        showError("กรุณากด [ขายออก] นักเตะตำแหน่งเดียวกันในตารางด้านซ้ายก่อนครับ");
        return;
      }
      state.sandboxSwaps.push({ out_id: targetOutId, in_id: inId });
      renderSandbox();
    });
  });
}

async function runSandboxSimulation() {
  if (!state.teamId || state.sandboxSwaps.length === 0) return;
  showError("");
  try {
    showLoading("กำลังจำลองผลการเปลี่ยนตัวและจัด 11 ตัวจริงใหม่...");
    const ftVal = $("#ftOverrideInput").value;
    const bankVal = $("#bankOverrideInput").value;
    const res = await apiPost("/api/simulate-transfers", {
      team_id: state.teamId,
      swaps: state.sandboxSwaps,
      ft: ftVal !== "" ? parseInt(ftVal, 10) : null,
      bank: bankVal !== "" ? Math.round(parseFloat(bankVal) * 10) : null,
      horizon: state.horizon,
    });
    const box = $("#sandboxSimResult");
    box.classList.remove("hidden");
    if (!res.valid) {
      box.innerHTML = `<strong class="gain-neg">ไม่สามารถจำลองดีลนี้ได้:</strong><ul>${res.errors.map((e) => `<li>${e}</li>`).join("")}</ul>`;
      return;
    }
    const p = res.plan;
    const lu = res.new_lineup;
    box.innerHTML = `
      <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:10px;">
        <div>
          <strong>ผลการจำลอง (${p.hit_verdict_label})</strong>
          <div class="muted">GW${lu.gw}: ${fmtGain(p.next_gw_gain)} xPts | รวม ${state.horizon} GW (หักแต้มลบแล้ว): ${fmtGain(p.net_horizon_gain)} xPts | งบคงเหลือ: ${fmtCost(p.bank_after)}</div>
        </div>
        <div>
          <strong>11 ตัวจริงใหม่ (${lu.formation}): ${lu.starting_xpts_with_captain.toFixed(1)} xPts</strong>
          <div class="muted">กัปตัน (C): ${lu.starters.find((x) => x.is_captain)?.web_name || "-"}</div>
        </div>
      </div>
    `;
  } catch (err) {
    showError(err.message);
  } finally {
    hideLoading();
  }
}

/* ==================== TAB 3: WILDCARD / FREE HIT ==================== */

function renderWcTags() {
  $("#wcLockedTags").innerHTML = state.wcLocked
    .map(
      (x) =>
        `<span class="tag-chip lock">🔒 ${x.label} <button data-rm-lock="${x.id}">×</button></span>`
    )
    .join("");
  $("#wcExcludedTags").innerHTML = state.wcExcluded
    .map(
      (x) =>
        `<span class="tag-chip excl">🚫 ${x.label} <button data-rm-excl="${x.id}">×</button></span>`
    )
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

async function runWildcardOptimizer() {
  showError("");
  const mode = $("#wcModeSelect").value;
  const budget = Math.round(parseFloat($("#wcBudgetInput").value || "100.0") * 10);
  const targetGw = $("#wcTargetGwSelect")?.value ? Number($("#wcTargetGwSelect").value) : null;
  try {
    showLoading(
      `กำลังคำนวณทีม 15 คนที่ดีที่สุดสำหรับ ${targetGw ? "GW" + targetGw : "สัปดาห์หน้า"} (ไม่เกิน 3 คน/สโมสร & คุมงบเป๊ะ)...`
    );
    const res = await apiPost("/api/optimize-squad", {
      mode,
      budget,
      target_gw: targetGw,
      locked_ids: state.wcLocked.map((x) => x.id),
      excluded_ids: state.wcExcluded.map((x) => x.id),
    });
    if (!res.valid) {
      showError((res.errors || ["จัดทีมไม่สำเร็จ"]).join(" | "));
      return;
    }

    $("#wcResultArea").classList.remove("hidden");
    const lu = res.lineup;
    $("#wcResultTitle").textContent = `${mode === "freehit" ? "Free Hit" : "Wildcard"} แผน ${lu.formation} (GW${lu.gw})`;
    $("#wcResultSub").textContent = `ใช้เงิน ${fmtCost(res.total_cost)} / งบ ${fmtCost(res.budget)} (เหลือ ITB ${fmtCost(res.bank_left)})`;
    $("#wcNextXpts").textContent = res.next_gw_xpts.toFixed(1);

    renderPitchNodes(lu, "wc");

    $("#wcBreakdown").innerHTML = `
      <div>รวม 5 GW คาดหวัง: <strong>${res.horizon_xpts.toFixed(1)} xPts</strong></div>
      <div class="mt-12">${(res.gw_breakdown || [])
        .map((g) => `<div class="swap-line"><span>GW${g.gw} (${g.formation})</span><strong>${g.xpts.toFixed(1)} xPts</strong></div>`)
        .join("")}</div>
    `;

    const all15 = [...lu.starters, ...lu.bench];
    $("#wcFullList").innerHTML = all15
      .map(
        (p) => `
      <div class="swap-line" style="margin-bottom:6px;">
        <span><span class="pos-pill pos-${p.pos}">${p.pos_name}</span> <strong>${p.web_name}</strong> (${p.team_short})</span>
        <span>${fmtCost(p.now_cost)} • <strong>${p.xpts.toFixed(1)}</strong></span>
      </div>`
      )
      .join("");
  } catch (err) {
    showError(err.message);
  } finally {
    hideLoading();
  }
}

/* ==================== TAB 4: FIXTURES, COMPARE & SCOUT ==================== */

function renderFdrTable() {
  const data = state.fixturesData;
  if (!data) return;

  const mode = state.fdrMode;
  const thead = $("#fdrTable thead");
  thead.innerHTML = `
    <tr>
      <th>ทีม</th>
      <th>ค่าเฉลี่ย FDR</th>
      ${data.gws.map((gw) => `<th>GW${gw}</th>`).join("")}
    </tr>`;

  const sortedTeams = [...data.teams].sort((a, b) => {
    const k = mode === "attacking" ? "avg_attacking_fdr" : mode === "defensive" ? "avg_defensive_fdr" : "avg_overall_fdr";
    return a[k] - b[k];
  });

  const tbody = $("#fdrTable tbody");
  tbody.innerHTML = sortedTeams
    .map((t) => {
      const avgVal =
        mode === "attacking" ? t.avg_attacking_fdr : mode === "defensive" ? t.avg_defensive_fdr : t.avg_overall_fdr;
      const cellsHtml = t.cells
        .map((c) => {
          const val =
            mode === "attacking" ? c.attacking_fdr : mode === "defensive" ? c.defensive_fdr : c.overall_fdr;
          const cls = fdrClass(val, c.is_blank);
          const badge = c.is_double ? " ★" : "";
          return `<td class="fdr-cell ${cls}" title="FDR: ${val}">${c.label}${badge}</td>`;
        })
        .join("");

      return `
        <tr>
          <td><strong>${t.short_name}</strong> <span class="muted">${t.name}</span></td>
          <td><strong>${avgVal.toFixed(2)}</strong></td>
          ${cellsHtml}
        </tr>`;
    })
    .join("");
}

async function runCompare() {
  const id1 = parseDatalistPlayerId($("#cmpSearch1").value);
  const id2 = parseDatalistPlayerId($("#cmpSearch2").value);
  if (!id1 || !id2) {
    showError("กรุณาเลือกนักเตะทั้ง 2 คนจากรายการค้นหาก่อนกดเปรียบเทียบครับ");
    return;
  }
  showError("");
  try {
    showLoading("กำลังดึงสถิติฟอร์ม 5 นัดล่าสุดมาเปรียบเทียบ...");
    const res = await apiGet(`/api/compare?id1=${id1}&id2=${id2}`);
    const p1 = res.player1;
    const p2 = res.player2;
    const box = $("#compareResult");
    box.classList.remove("hidden");
    box.innerHTML = `
      <div class="verdict-box">🏆 บทสรุป: ${res.verdict}</div>
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>ตัวชี้วัด (Metrics)</th>
              <th>${p1.web_name} (${p1.team_short} • ${fmtCost(p1.now_cost)})</th>
              <th>${p2.web_name} (${p2.team_short} • ${fmtCost(p2.now_cost)})</th>
            </tr>
          </thead>
          <tbody>
            <tr><td>xPts สัปดาห์หน้า</td><td><strong>${p1.next_gw_xpts.toFixed(2)}</strong></td><td><strong>${p2.next_gw_xpts.toFixed(2)}</strong></td></tr>
            <tr><td>xPts รวม 6 สัปดาห์หน้า</td><td><strong>${p1.horizon_xpts.toFixed(2)}</strong></td><td><strong>${p2.horizon_xpts.toFixed(2)}</strong></td></tr>
            <tr><td>Rolling xGI/90 (5 นัดล่าสุด)</td><td>${p1.rolling.rolling_xgi90.toFixed(3)}</td><td>${p2.rolling.rolling_xgi90.toFixed(3)}</td></tr>
            <tr><td>Rolling xG/90 vs xA/90</td><td>${p1.rolling.rolling_xg90.toFixed(2)} / ${p1.rolling.rolling_xa90.toFixed(2)}</td><td>${p2.rolling.rolling_xg90.toFixed(2)} / ${p2.rolling.rolling_xa90.toFixed(2)}</td></tr>
            <tr><td>Rolling DefCon/90</td><td>${p1.rolling.rolling_defcon90.toFixed(1)}</td><td>${p2.rolling.rolling_defcon90.toFixed(1)}</td></tr>
            <tr><td>เวลาลงสนามคาดหวัง (xMins)</td><td>${Math.round(p1.next_gw_xmins)} นาที</td><td>${Math.round(p2.next_gw_xmins)} นาที</td></tr>
            <tr><td>ยอดถือครอง / ฟอร์ม</td><td>${p1.selected_by_percent}% / ${p1.form}</td><td>${p2.selected_by_percent}% / ${p2.form}</td></tr>
            <tr><td>โปรแกรม 5 นัดหน้า</td><td>${p1.upcoming_fixtures.slice(0, 5).map((f) => f.label).join(", ")}</td><td>${p2.upcoming_fixtures.slice(0, 5).map((f) => f.label).join(", ")}</td></tr>
          </tbody>
        </table>
      </div>
    `;
  } catch (err) {
    showError(err.message);
  } finally {
    hideLoading();
  }
}

async function loadScoutTable() {
  try {
    const params = new URLSearchParams({
      q: $("#scoutQuery").value || "",
      pos: $("#scoutPos").value || "",
      sort: $("#scoutSort").value || "horizon",
      limit: "40",
    });
    const res = await apiGet(`/api/players?${params.toString()}`);
    const tbody = $("#scoutTable tbody");
    tbody.innerHTML = (res.players || [])
      .map(
        (p) => `
      <tr>
        <td><strong>${p.web_name}</strong></td>
        <td>${p.team_short}</td>
        <td><span class="pos-pill pos-${p.pos}">${p.pos_name}</span></td>
        <td>${fmtCost(p.now_cost)}</td>
        <td><strong>${p.next_gw_xpts.toFixed(1)}</strong></td>
        <td><strong>${p.horizon_xpts.toFixed(1)}</strong></td>
        <td>${p.rolling.eff_xgi90.toFixed(2)}</td>
        <td>${p.rolling.eff_defcon90.toFixed(1)}</td>
        <td>${p.selected_by_percent}%</td>
        <td class="muted">${p.upcoming_fixtures.slice(0, 3).map((f) => f.label).join(", ")}</td>
      </tr>`
      )
      .join("");
  } catch (err) {
    showError(err.message);
  }
}

/* ==================== TAB 5: INJURIES (HIGH EO%) ==================== */

let injuriesCache = [];

async function loadInjuriesReport() {
  try {
    const minEo = $("#injMinEoSelect")?.value ?? "5";
    const status = $("#injStatusSelect")?.value ?? "all";
    const res = await apiGet(`/api/injuries?min_eo=${encodeURIComponent(minEo)}&status=${encodeURIComponent(status)}`);
    injuriesCache = res.players || [];

    const srcBar = $("#injSourcesBar");
    if (srcBar) {
      const links = (res.trusted_sources || [])
        .map(
          (src) =>
            `<a class="source-link" href="${src.url}" target="_blank" rel="noopener noreferrer">🔗 ${src.name}</a>`
        )
        .join("");
      srcBar.innerHTML = `
        <span class="muted">🕒 ซิงก์ข้อมูลล่าสุด: <strong>${res.fetched_at_thai || "-"}</strong> (เวลาไทย)</span>
        <div class="source-links-wrap"><span class="muted">แหล่งข่าวอ้างอิง:</span> ${links}</div>
      `;
    }

    const s = res.summary || {};
    const kpi = $("#injKpiGrid");
    if (kpi) {
      kpi.innerHTML = `
        <div class="inj-kpi"><span>ตัวหลัก EO% >= 5% ที่มีปัญหา</span><strong style="color:var(--amber)">${s.high_eo_count ?? 0} คน</strong></div>
        <div class="inj-kpi"><span>เจ็บ / แบน (โอกาสลง 0%)</span><strong style="color:var(--red)">${s.out_count ?? 0} คน</strong></div>
        <div class="inj-kpi"><span>เช็กความฟิต (25–75%)</span><strong style="color:var(--cyan)">${s.doubt_count ?? 0} คน</strong></div>
        <div class="inj-kpi"><span>รวมที่ตรงเงื่อนไข</span><strong>${s.total ?? 0} คน</strong></div>
      `;
    }
    renderInjuriesRows();
  } catch (err) {
    showError(err.message);
  }
}

function renderInjuriesRows() {
  const tbody = $("#injuriesTable tbody");
  if (!tbody) return;
  const q = ($("#injSearchInput")?.value || "").trim().toLowerCase();
  const rows = injuriesCache.filter(
    (p) =>
      !q ||
      p.web_name.toLowerCase().includes(q) ||
      p.full_name.toLowerCase().includes(q) ||
      p.team_short.toLowerCase().includes(q) ||
      (p.news || "").toLowerCase().includes(q)
  );

  if (!rows.length) {
    tbody.innerHTML = `<tr><td colspan="9" class="muted" style="text-align:center;padding:18px;">ไม่พบนักเตะบาดเจ็บหรือติดโทษแบนตามเงื่อนไขที่เลือก</td></tr>`;
    return;
  }

  tbody.innerHTML = rows
    .map((p) => {
      const eoHtml = p.is_high_eo
        ? `<span class="eo-hot">${p.selected_by_percent.toFixed(1)}%</span>`
        : `${p.selected_by_percent.toFixed(1)}%`;
      const chCls =
        p.status === "yc" ? "chance-yc" : p.chance_of_playing === 0 ? "chance-0" : "chance-mid";
      const chText = p.status === "yc" ? `${p.yellow_cards} ใบเหลือง` : `${p.chance_of_playing}%`;
      const updatedLine = p.news_updated_thai && p.news_updated_thai !== "-"
        ? `<div class="muted">${p.news_updated_thai}${p.news_age_th ? ` (${p.news_age_th})` : ""}</div>`
        : `<div class="muted">ตามข้อมูลล่าสุด</div>`;
      return `
        <tr>
          <td>${eoHtml}</td>
          <td><span class="pos-pill pos-${p.pos}">${p.pos_name}</span> <strong>${p.web_name}</strong></td>
          <td>${p.team_short}</td>
          <td>${fmtCost(p.now_cost)}</td>
          <td><span class="${chCls}">${chText}</span></td>
          <td>${p.status_label}</td>
          <td class="inj-news-cell">${p.news}</td>
          <td>
            <a class="source-badge" href="${p.source_url}" target="_blank" rel="noopener noreferrer">${p.source_name || "FPL Official"} ↗</a>
            ${updatedLine}
          </td>
          <td class="muted">${p.next_fixture}</td>
        </tr>`;
    })
    .join("");
}

/* ==================== BIAS MODE (20 TEAMS LIVE) ==================== */

let biasDebounceTimer = null;

async function refreshTeamWithBias() {
  if (!state.teamId) return;
  const statusEl = $("#biasLiveStatus");
  if (statusEl) statusEl.textContent = "กำลังคำนวณ xPts ใหม่...";

  const params = new URLSearchParams({ horizon: String(state.horizon) });
  const ftVal = $("#ftOverrideInput").value;
  const bankVal = $("#bankOverrideInput").value;
  if (ftVal !== "") params.set("ft", String(parseInt(ftVal, 10)));
  if (bankVal !== "") params.set("bank", String(Math.round(parseFloat(bankVal) * 10)));
  const biasPairs = Object.entries(state.teamBias || {})
    .filter(([, v]) => Math.abs(Number(v)) > 0)
    .map(([k, v]) => `${k}:${Number(v).toFixed(2)}`);
  if (biasPairs.length > 0) {
    params.set("bias", biasPairs.join(","));
  }

  try {
    const teamData = await apiGet(`/api/team/${state.teamId}?${params.toString()}`);
    state.teamData = teamData;
    renderPitchTab(teamData);
    if (statusEl) {
      statusEl.textContent =
        biasPairs.length > 0
          ? `คำนวณตาม BIAS แล้ว (${biasPairs.length} ทีม)`
          : "กด +/− เพื่อคำนวณ xPts ใหม่ทันที";
    }
  } catch (err) {
    showError(err.message);
    if (statusEl) statusEl.textContent = "คำนวณไม่สำเร็จ";
  }
}

function scheduleBiasRecalc() {
  clearTimeout(biasDebounceTimer);
  biasDebounceTimer = setTimeout(refreshTeamWithBias, 220);
}

const LIGHT_KIT_TEAMS = new Set(["TOT", "FUL", "LEE", "MCI", "WOL"]);

function renderBiasGrid() {
  const grid = $("#biasTeamsGrid");
  const teams = state.overview?.teams || [];
  if (!grid || !teams.length) return;

  grid.innerHTML = teams
    .map((t) => {
      const val = Number(state.teamBias[t.id] || 0);
      const cls = val > 0 ? "pos" : val < 0 ? "neg" : "";
      const isLight = LIGHT_KIT_TEAMS.has(t.short_name);
      const bg = CLUB_KIT_COLORS[t.short_name]?.body || "#334155";
      const fg = isLight ? "#0f172a" : "#ffffff";
      const valStr = val > 0 ? `+${val}` : `${val}`;
      return `
        <div class="bias-team-card ${cls} ${isLight ? "light-bg" : ""}" style="background:${bg};color:${fg};">
          <div class="bias-team-top">${t.short_name}</div>
          <div class="bias-stepper">
            <button class="bias-step-btn" type="button" data-bias-tid="${t.id}" data-delta="-0.25">−</button>
            <span class="bias-val">${valStr}</span>
            <button class="bias-step-btn" type="button" data-bias-tid="${t.id}" data-delta="0.25">+</button>
          </div>
        </div>`;
    })
    .join("");

  $$(".bias-step-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const tid = Number(btn.dataset.biasTid);
      const delta = Number(btn.dataset.delta);
      const curr = Number(state.teamBias[tid] || 0);
      const next = Math.max(-1.5, Math.min(2.0, Math.round((curr + delta) * 100) / 100));
      if (Math.abs(next) < 0.01) {
        delete state.teamBias[tid];
      } else {
        state.teamBias[tid] = next;
      }
      renderBiasGrid();
      scheduleBiasRecalc();
    });
  });
}

/* ==================== EVENTS ==================== */

function bindEvents() {
  // Tabs
  $$(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      $$(".tab-btn").forEach((b) => b.classList.remove("active"));
      $$(".tab-panel").forEach((p) => p.classList.remove("active"));
      btn.classList.add("active");
      $(`#tab-${btn.dataset.tab}`).classList.add("active");
    });
  });

  $("#loadTeamBtn").addEventListener("click", () => loadTeam($("#teamIdInput").value, false));
  $("#demoTeamBtn").addEventListener("click", () => loadTeam(100, false));
  $("#applyOverridesBtn").addEventListener("click", () => {
    if (state.teamId) loadTeam(state.teamId, true);
  });
  $("#teamIdInput").addEventListener("keydown", (e) => {
    if (e.key === "Enter") loadTeam($("#teamIdInput").value, false);
  });

  $("#horizonSelect").addEventListener("change", (e) => {
    state.horizon = Number(e.target.value);
    if (state.teamId) loadTeam(state.teamId, true);
  });

  // Sandbox filters
  $("#candSearchInput").addEventListener("input", renderSandbox);
  $("#candPosSelect").addEventListener("change", renderSandbox);
  $("#candAffordableOnly").addEventListener("change", renderSandbox);
  $("#sandboxResetBtn").addEventListener("click", () => {
    state.sandboxOutIds = [];
    state.sandboxSwaps = [];
    $("#sandboxSimResult").classList.add("hidden");
    renderSandbox();
  });

  // Wildcard lock/exclude
  $("#wcLockBtn").addEventListener("click", () => {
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

  $("#wcExcludeBtn").addEventListener("click", () => {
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

  $("#wcModeSelect").addEventListener("change", (e) => syncProfileToCloud({ wcMode: e.target.value }));
  $("#wcBudgetInput").addEventListener("change", (e) =>
    syncProfileToCloud({ wcBudget: parseFloat(e.target.value || "100") })
  );

  $("#runWcBtn").addEventListener("click", runWildcardOptimizer);

  // Injuries tab events
  $("#injMinEoSelect")?.addEventListener("change", loadInjuriesReport);
  $("#injStatusSelect")?.addEventListener("change", loadInjuriesReport);
  $("#injRefreshBtn")?.addEventListener("click", loadInjuriesReport);
  $("#injSearchInput")?.addEventListener("input", renderInjuriesRows);

  // BIAS mode events
  $("#biasResetBtn")?.addEventListener("click", () => {
    state.teamBias = {};
    renderBiasGrid();
    refreshTeamWithBias();
  });

  // FDR mode pills
  $$("#fdrModePills .pill-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      $$("#fdrModePills .pill-btn").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      state.fdrMode = btn.dataset.fdr;
      renderFdrTable();
    });
  });

  $("#runCompareBtn").addEventListener("click", runCompare);
  $("#scoutRefreshBtn").addEventListener("click", loadScoutTable);
  $("#scoutSort").addEventListener("change", loadScoutTable);
  $("#scoutPos").addEventListener("change", loadScoutTable);
}

document.addEventListener("DOMContentLoaded", initApp);
