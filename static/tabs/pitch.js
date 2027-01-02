/* FPL NBA — Pitch tab, lineup edits, widgets & formation planner (static/tabs/pitch.js) */

// Snapshot per-player xPts for a gameweek so the live xPts-vs-actual view can still compare
// after the lineup moves on to the next GW. Stored in memory as state.xptsSnapshots[gw] = { [playerId]: xpts }.
function saveTeamXptsSnapshot(lu) {
  const gw = Number(lu?.gw);
  if (!Number.isFinite(gw)) return;
  const snap = state.xptsSnapshots[gw] || {};
  [...(lu?.starters || []), ...(lu?.bench || [])].forEach((p) => {
    const x = firstNum(p?.xpts, p?.next_gw_xpts);
    if (p?.id !== undefined && p?.id !== null && x !== null) snap[Number(p.id)] = x;
  });
  state.xptsSnapshots[gw] = snap;
}

// Saved squad for a team (lineup + sandbox deals), stored in the signed-in user's cloud profile.
const planOwner = () => window.FPLCloud?.getCurrentUser?.()?.uid || "";
const planKey = (tid, owner = planOwner()) => `fpl_plan_${owner || "guest"}_${tid}`;
let planSyncSeq = 0;
function storedPlan(tid) {
  try {
    const v = JSON.parse(localStorage.getItem(planKey(tid)) || "null");
    if (v?.tid === Number(tid) && v.owner === planOwner() && v.payload?.revision) return v;
  } catch {}
  return null;
}
function newestPlan(tid) {
  const cloud = state.cloudProfile?.savedSquads?.[tid];
  const local = storedPlan(tid);
  if (local && (!cloud || local.payload.savedAt > cloud.savedAt || local.payload.revision === cloud.revision)) return local;
  if (cloud) return { payload: cloud, overrides: state.cloudProfile?.savedOverrides?.[tid] };
  return null;
}
function getSavedSquad(tid) {
  const plan = newestPlan(tid);
  if (!tid || !plan || plan.payload.cleared) return null;
  const gw = state.teamData?.gw_ctx?.next_gw;
  return plan.overrides?.gw && gw && +plan.overrides.gw !== +gw ? null : plan.payload;
}
function planNotice(text, retry = false, conflictPlan = null) {
  const host = $("#planSyncStatus");
  if (!host) return;
  host.classList.toggle("hidden", !text);
  host.textContent = text ? text + " · ยืนยันทีมจริงในเว็บ FPL" : "";
  if (conflictPlan) {
    const loadBtn = document.createElement("button");
    loadBtn.type = "button";
    loadBtn.className = "btn btn-secondary btn-sm";
    loadBtn.textContent = "โหลดเวอร์ชันล่าสุดจากคลาวด์";
    loadBtn.addEventListener("click", () => {
      if (state.teamId) {
        try { localStorage.removeItem(planKey(state.teamId)); } catch {}
        loadTeam(state.teamId, false, false);
      }
    });
    const overBtn = document.createElement("button");
    overBtn.type = "button";
    overBtn.className = "btn btn-primary btn-sm";
    overBtn.textContent = "บันทึกทับด้วยเวอร์ชันนี้";
    overBtn.addEventListener("click", () => {
      sendTeamPlan({ ...conflictPlan, payload: { ...conflictPlan.payload, savedAt: Date.now() } }, true, { force: true });
    });
    host.appendChild(loadBtn);
    host.appendChild(overBtn);
    return;
  }
  if (retry) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "btn btn-secondary btn-sm";
    btn.textContent = "ลองซิงก์อีกครั้ง";
    btn.addEventListener("click", retryTeamPlan);
    host.appendChild(btn);
  }
}
function showStoredPlanStatus() {
  const plan = newestPlan(state.teamId);
  if (plan?.pending && (!plan.overrides?.gw || plan.overrides.gw === state.teamData?.gw_ctx?.next_gw)) {
    planNotice("เก็บในเครื่องแล้ว · ยังไม่ซิงก์", true);
  } else planNotice("");
}
function storePlan(plan) {
  try { localStorage.setItem(planKey(plan.tid, plan.owner), JSON.stringify(plan)); return true; }
  catch { return false; }
}
async function sendTeamPlan(plan, local, opts = {}) {
  const { tid, owner, payload, overrides } = plan;
  if (owner !== planOwner() || state.teamId !== tid || state.pendingTeamId) return;
  const seq = ++planSyncSeq;
  const current = () => seq === planSyncSeq && planOwner() === owner && state.teamId === tid &&
    (!local || storedPlan(tid)?.payload.revision === payload.revision);
  if (!owner) return planNotice(local ? "เก็บในเครื่องแล้ว" : "บันทึกไม่สำเร็จ · ตรวจพื้นที่จัดเก็บ");
  planNotice(local ? "เก็บในเครื่องแล้ว · กำลังซิงก์" : "พื้นที่ในเครื่องไม่พอ · กำลังซิงก์");
  try {
    await window.FPLCloud.saveTeamPlan(owner, tid, payload, overrides, opts);
    if (!current()) return;
    if (local) storePlan({ ...plan, pending: false });
    planNotice("ซิงก์แผนกับบัญชีแล้ว");
  } catch (err) {
    if (!current()) return;
    if (err.message === "newer plan") return planNotice("บัญชีมีแผนใหม่กว่าจากอีกอุปกรณ์", false, plan);
    planNotice(local ? "เก็บในเครื่องแล้ว · ซิงก์ไม่สำเร็จ" : "บันทึกไม่สำเร็จ · ลองบันทึกใหม่", local);
  }
}
function retryTeamPlan() {
  const plan = newestPlan(state.teamId);
  if (plan?.pending && (!plan.overrides?.gw || +plan.overrides.gw === +state.teamData?.gw_ctx?.next_gw)) sendTeamPlan(plan, true);
}
window.addEventListener("online", retryTeamPlan);
window.addEventListener("storage", e => {
  if (state.teamId && e.key === planKey(state.teamId) && e.newValue) {
    const latest = storedPlan(state.teamId);
    if (latest && latest.payload.revision !== state.cloudProfile?.savedSquads?.[state.teamId]?.revision)
      planNotice("มีแผนจากอีกแท็บ · โหลดทีมอีกครั้งเพื่อดู");
  }
});
function persistTeamPlan(tid, payload, overrides, opts = {}) {
  const owner = planOwner();
  const prev = newestPlan(tid)?.payload || null;
  const prevHistory = Array.isArray(prev?.history) ? prev.history : [];
  const nextHistory = prev && !prev.cleared && prev.revision
    ? [
        {
          savedAt: prev.savedAt,
          revision: prev.revision,
          label: prev.planName || prev.name || "แผนเดิม",
          lineup: prev.lineup || null,
          swaps: prev.swaps || [],
          formation: prev.formation || null,
        },
        ...prevHistory.filter((h) => h && h.revision !== prev.revision),
      ].slice(0, 5)
    : prevHistory.slice(0, 5);
  const existingPlans = Array.isArray(prev?.plans) ? prev.plans : [];
  const activePlanId = opts.activePlanId || prev?.activePlanId || "default";
  const planName = opts.planName || prev?.planName || "แผนหลัก";
  const now = Date.now();
  const revision = crypto.randomUUID();
  const planEntry = {
    id: activePlanId,
    name: String(planName).slice(0, 40),
    updatedAt: now,
    revision,
    lineup: payload.lineup || null,
    swaps: payload.swaps || [],
    formation: payload.formation || null,
  };
  const nextPlans = [
    planEntry,
    ...existingPlans.filter((p) => p && p.id !== activePlanId),
  ].slice(0, 5);
  const plan = {
    tid,
    owner,
    pending: !!owner,
    overrides,
    payload: {
      ...payload,
      planName: planEntry.name,
      activePlanId,
      plans: nextPlans,
      history: nextHistory,
      savedAt: now,
      revision,
    },
  };
  const local = storePlan(plan);
  state.cloudProfile = { ...(state.cloudProfile || {}),
    savedSquads: { ...state.cloudProfile?.savedSquads, [tid]: plan.payload },
    savedOverrides: { ...state.cloudProfile?.savedOverrides, [tid]: overrides } };
  return sendTeamPlan(plan, local);
}

// Cloud Sync 2.0 multi-plan helpers (up to 5 named plans + 5-version history per team)
function getTeamPlans(tid = state.teamId) {
  const p = newestPlan(tid)?.payload;
  return Array.isArray(p?.plans) ? p.plans : [];
}
function getTeamPlanHistory(tid = state.teamId) {
  const p = newestPlan(tid)?.payload;
  return Array.isArray(p?.history) ? p.history : [];
}
function duplicateTeamPlan(name, tid = state.teamId) {
  const cur = newestPlan(tid);
  if (!cur?.payload) return null;
  const newId = `plan_${Date.now()}`;
  const label = String(name || `สำเนา ${new Date().toLocaleTimeString("th-TH", { hour: "2-digit", minute: "2-digit" })}`).slice(0, 40);
  return persistTeamPlan(tid, cur.payload, cur.overrides, { activePlanId: newId, planName: label });
}
function renameTeamPlan(newName, tid = state.teamId) {
  const cur = newestPlan(tid);
  if (!cur?.payload || !String(newName || "").trim()) return null;
  return persistTeamPlan(tid, cur.payload, cur.overrides, { activePlanId: cur.payload.activePlanId || "default", planName: String(newName).trim().slice(0, 40) });
}
function restorePlanHistory(revision, tid = state.teamId) {
  const cur = newestPlan(tid);
  const snap = getTeamPlanHistory(tid).find((h) => h && h.revision === revision);
  if (!cur || !snap) return null;
  return persistTeamPlan(tid, { ...cur.payload, lineup: snap.lineup, swaps: snap.swaps, formation: snap.formation }, cur.overrides, { planName: snap.label || "กู้คืน" });
}
// Lineup edits (swaps, C/VC, auto-pick) are also kept on this device per team + GW, so a refresh
// doesn't throw them away even when signed out. Only who starts / sits / wears the armband is stored.
const LOCAL_LINEUP_KEY = (tid) => planOwner() ? `fpl_lineup_${planOwner()}_${tid}` : `fpl_lineup_${tid}`;
function saveLocalLineup() {
  const tid = state.teamId;
  const lu = state.teamData?.lineup;
  if (!tid || !lu?.starters?.length) return;
  const slim = (p) => ({ id: Number(p.id), is_captain: !!p.is_captain, is_vice_captain: !!p.is_vice_captain });
  try {
    localStorage.setItem(LOCAL_LINEUP_KEY(tid), JSON.stringify({ gw: Number(lu.gw), starters: lu.starters.map(slim), bench: (lu.bench || []).map(slim), at: Date.now() }));
  } catch (_) {}
}
function getLocalLineup(tid, gw) {
  try {
    const v = JSON.parse(localStorage.getItem(LOCAL_LINEUP_KEY(tid)) || "null");
    return v && Number(v.gw) === Number(gw) && v.starters?.length === 11 ? v : null;
  } catch (_) {
    return null;
  }
}
function clearLocalLineup(tid) {
  try {
    localStorage.removeItem(LOCAL_LINEUP_KEY(tid));
  } catch (_) {}
}
function getSavedOverrides(tid, nextGw = 0) {
  if (!tid) return null;
  const ov = newestPlan(tid)?.overrides || state.cloudProfile?.savedOverrides?.[tid];
  if (!ov || !ov.gw) return null;
  if (nextGw && Number(ov.gw) !== Number(nextGw)) return null;
  return ov;
}
/* ==================== TAB 1: PITCH & SIDEBAR ==================== */

function renderChipStrategy(data) {
  const el = $("#chipStrategyContent");
  const availChips = data?.manager?.available_chips || [];
  if (!el || !availChips.length) return;
  const nextGw = Number(data.gw_ctx?.next_gw || 1);
  const tips = {
    WC: `แนะนำเก็บไว้ปรับโครงสร้างทีมช่วงโปรแกรมเปลี่ยน (GW${Math.min(38, nextGw + 3)}–GW${Math.min(38, nextGw + 6)})`,
    FH: "แนะนำเก็บไว้ใช้ช่วง Blank GW ที่มีทีมเตะน้อยกว่า 8 คู่",
    BB: "ใช้ช่วง Double GW หรือสัปดาห์ที่ตัวสำรอง 4 คนคาดหวัง ≥ 14 xPts",
    TC: "ใช้กับตัวท็อป (xPts ≥ 8.0) ในเกมเหย้าที่เจอทีมท้ายตารางหรือ Double GW",
  };
  el.innerHTML = availChips
    .map((c) => {
      const tip = tips[c.short] || "";
      return `<div style="margin-top:4px;">${!c.available ? `✅ <s>${c.label} (${c.short})</s> (ใช้แล้ว)` : `🟢 <strong>${c.label} (${c.short})</strong>: ${tip}`}</div>`;
    })
    .join("");
}

// Formation derived from the active starting XI (DEF-MID-FWD), not the backend label
function formationOf(lu) {
  const count = (pos) => (lu?.starters || []).filter((p) => Number(p.pos) === pos).length;
  return `${count(2)}-${count(3)}-${count(4)}`;
}

/* ==================== SHARED PLANNING HELPERS (Chip Advisor / Bench Boost / Transfer Planner) ==================== */

const BB_THRESHOLD_XPTS = 14; // bench xPts needed before a Bench Boost is considered worth it

// Multiplier for one fixture relative to a neutral 1.0 fixture. Blank = 0, double ≈ 1.8x (two games).
function gwFixtureMult(fx) {
  if (!fx) return 1;
  if (fx.is_blank || fx.label === "BLANK") return 0;
  const fdr = Number(fx.fdr ?? fx.overall_fdr ?? 3);
  const fdrMult = Math.max(0.6, 1 + (3 - fdr) * 0.12);
  const isHome = fx.is_home ?? String(fx.label || "").includes("(H)");
  const mult = fdrMult * (isHome ? 1.06 : 0.94);
  return fx.is_double ? mult * 1.8 : mult;
}

// Fixture of a player at GW offset k (0 = next GW). Falls back to the FDR matrix when the player has no fixture list.
function playerFixtureAt(p, k) {
  if (Array.isArray(p.upcoming_fixtures) && p.upcoming_fixtures.length) return p.upcoming_fixtures[k] || null;
  const team = state.fixturesData?.teams?.find((t) => t.short_name === p.team_short);
  const cell = team?.cells?.[k];
  if (!cell) return null;
  return {
    fdr: cell.overall_fdr,
    is_blank: cell.is_blank,
    is_double: cell.is_double,
    is_home: cell.fixtures?.[0]?.is_home,
    label: cell.label,
  };
}

const isBlankAt = (p, k) => {
  const fx = playerFixtureAt(p, k);
  return !!fx && (!!fx.is_blank || fx.label === "BLANK");
};
const isDoubleAt = (p, k) => !!playerFixtureAt(p, k)?.is_double;

// Average xPts per GW across the current horizon (used when the next GW itself is a blank)
function avgGwXpts(p) {
  return Number(p.horizon_xpts || 0) / Math.max(1, Number(state.horizon || 5));
}

// Estimated xPts for a player in GW offset k: normalise the backend next-GW value by its own fixture, then rescale by fixture k
function estGwXpts(p, k) {
  const ptsNext = Number(p.xpts ?? p.next_gw_xpts ?? 0);
  const refMult = gwFixtureMult(playerFixtureAt(p, 0));
  const unit = refMult > 0 ? ptsNext / refMult : avgGwXpts(p);
  return Math.max(0, unit * gwFixtureMult(playerFixtureAt(p, k)));
}

// Average FDR over n GWs starting at offset k (blank counts as 5)
function avgFdrRun(p, k, n) {
  const vals = [];
  for (let j = k; j < k + n; j++) {
    const fx = playerFixtureAt(p, j);
    if (!fx) continue;
    vals.push(fx.is_blank ? 5 : Number(fx.fdr ?? fx.overall_fdr ?? 3));
  }
  return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : 3;
}

// Best XI from [{pos, pts}] under FPL formation limits; captain counted twice
function bestXiPoints(items) {
  const byPos = { 1: [], 2: [], 3: [], 4: [] };
  items.forEach((i) => byPos[i.pos] && byPos[i.pos].push(i.pts));
  Object.values(byPos).forEach((arr) => arr.sort((a, b) => b - a));
  const mins = { 2: 3, 3: 2, 4: 1 };
  const maxs = { 2: 5, 3: 5, 4: 3 };
  const core = [2, 3, 4].flatMap((pos) => byPos[pos].slice(0, mins[pos]));
  const extras = [2, 3, 4].flatMap((pos) => byPos[pos].slice(mins[pos], maxs[pos])).sort((a, b) => b - a);
  const remaining = 10 - core.length;
  const starters = [...byPos[1].slice(0, 1), ...core, ...extras.slice(0, Math.max(0, remaining))];
  if (!starters.length) return 0;
  return starters.reduce((s, v) => s + v, 0) + Math.max(...starters);
}

/* ---------- Bench Boost value (badge + box next to the bench) ---------- */

function renderBenchBoost(lu, getGwXpts, gwOffset) {
  const box = $("#benchBoostScoreBox");
  const badge = $("#bbBadge");
  if (!lu || !box) return;
  const bench = lu.bench || [];
  const benchXpts = bench.reduce((s, p) => s + getGwXpts(p), 0);
  const playing = bench.filter((p) => Number(p.xmins || 0) >= 60).length;
  const doubles = bench.filter((p) => isDoubleAt(p, gwOffset)).length;
  const worth = benchXpts >= BB_THRESHOLD_XPTS && playing >= 3;
  const gwNo = Number(lu.gw || 1) + gwOffset;

  if (badge) {
    badge.className = `verdict-pill ${worth ? "worth" : "avoid"}`;
    badge.textContent = worth ? "✅ คุ้ม BB" : "❌ ไม่คุ้ม BB";
    badge.title = `เกณฑ์: สำรองรวม ≥ ${BB_THRESHOLD_XPTS} xPts และลงเล่น ≥60 นาที อย่างน้อย 3 คน`;
  }
  box.innerHTML = `<strong>🪑 Bench Boost:</strong> สำรองรวม <strong>${benchXpts.toFixed(1)} xPts</strong> (ค่า BB ≈ +${benchXpts.toFixed(1)}) • ลงเล่น ≥60' ${playing}/${bench.length} คน • DGW ในสำรอง ${doubles} คน • <span>${
    worth
      ? `🔥 คุ้มกด BB ใน GW${gwNo}`
      : `⏳ ยังไม่คุ้มใน GW${gwNo} (เกณฑ์ ${BB_THRESHOLD_XPTS}+ xPts)${doubles ? "" : " — รอ Double GW"}`
  }</span>`;
}

/* ---------- Why each bench player is on the bench (plain-language reasons vs the starter they'd replace) ---------- */

const fxAt = (p, off = 0) => (p?.upcoming_fixtures || [])[off] || null;
const oppOf = (f) => (f?.label || "").replace(/\s*\((H|A)\)/g, "").trim();
const venueOf = (f) => (/\(H\)/.test(f?.label || "") ? "เหย้า" : /\(A\)/.test(f?.label || "") ? "เยือน" : "");
function oppWord(f) {
  if (!f || f.is_blank) return "ไม่มีแข่ง";
  const d = Number(f.fdr || 3);
  return d >= 4 ? "ทีมใหญ่" : d >= 3.4 ? "ทีมแข็ง" : d <= 2.4 ? "ทีมอ่อน" : "ทีมกลางตาราง";
}
const pct = (v) => `${Math.round(Number(v || 0) * 100)}%`;

// Reasons why bench player b ranks below starter w (and what b still has going for them)
function benchReasons(b, w, off, xp) {
  const pos = Number(b.pos);
  const fb = fxAt(b, off), fw = fxAt(w, off);
  const rb = b.rolling || {}, rw = w.rolling || {};
  const minus = [], plus = [];
  // 1) fixture difficulty
  if (fb && fw && !fb.is_blank && !fw.is_blank) {
    const d = Number(fb.fdr) - Number(fw.fdr);
    if (d >= 0.4) minus.push(`เจอ${oppWord(fb)} ${oppOf(fb)} (${venueOf(fb)}) ยากกว่า ${w.web_name} ที่เจอ ${oppOf(fw)}`);
    else if (d <= -0.4) plus.push(`คู่แข่งง่ายกว่า (${oppOf(fb)})`);
    else if (venueOf(fb) === "เยือน" && venueOf(fw) === "เหย้า") minus.push(`เล่นนอกบ้านที่ ${oppOf(fb)} ส่วน ${w.web_name} ได้เล่นในบ้าน`);
  }
  // 2) recent form (points per game, last matches)
  const ppgB = Number(rb.rolling_pts_pg || 0), ppgW = Number(rw.rolling_pts_pg || 0);
  if (ppgW - ppgB >= 0.8) minus.push(`ฟอร์มช่วงหลังแย่กว่า (เฉลี่ย ${ppgB.toFixed(1)} แต้ม/นัด เทียบ ${ppgW.toFixed(1)})`);
  else if (ppgB - ppgW >= 0.8) plus.push(`ฟอร์มช่วงหลังดีกว่า (${ppgB.toFixed(1)} แต้ม/นัด)`);
  // 3) attacking threat (MID/FWD, attacking DEF)
  const giB = Number(rb.rolling_xgi90 || 0), giW = Number(rw.rolling_xgi90 || 0);
  if (pos >= 3 && giW - giB >= 0.12) minus.push(`มีโอกาสยิง/จ่ายน้อยกว่า (xGI ${giB.toFixed(2)} vs ${giW.toFixed(2)} ต่อ 90')`);
  // 4) minutes security
  const mB = Number(b.xmins || 0), mW = Number(w.xmins || 0);
  if (mW - mB >= 12) minus.push(`ลุ้นลงเต็มเกมน้อยกว่า (~${Math.round(mB)}' vs ${Math.round(mW)}')`);
  // 5) defenders: clean sheet + DefCon
  if (pos === 2) {
    const csB = Number(b.cs_prob || 0), csW = Number(w.cs_prob || 0);
    if (Number(w.pos) === 2 && csW - csB >= 0.08) minus.push(`โอกาสคลีนชีตต่ำกว่า (${pct(csB)} vs ${pct(csW)})`);
    const dc = Number(fb?.dc_prob || 0);
    if (dc >= 0.3) plus.push(`ลุ้นแต้ม DC ${pct(dc)}${Number(fb?.opp_press || 0) >= 1.15 ? ` — ${oppOf(fb)} บุกหนัก ต้องตั้งรับเยอะ` : ""}`);
  }
  if (!minus.length) minus.push(`ภาพรวมเสียเปรียบเล็กน้อย (xPts ${xp(b).toFixed(1)} vs ${xp(w).toFixed(1)})`);
  return { minus: minus.slice(0, 3), plus: plus.slice(0, 2) };
}

function renderBenchWhy(lu, getGwXpts, gwOffset = 0) {
  const box = $("#benchWhyBox");
  if (!box) return;
  const bench = lu?.bench || [];
  const starters = lu?.starters || [];
  if (!bench.length || !starters.length) {
    box.innerHTML = "";
    return;
  }
  const off = Number(gwOffset || 0);
  const xp = (p) => Number(getGwXpts(p) || 0);
  const MIN = { 2: 3, 3: 2, 4: 1 }, MAX = { 2: 5, 3: 5, 4: 3 };
  const POS = { 1: "ผู้รักษาประตู", 2: "กองหลัง", 3: "กองกลาง", 4: "กองหน้า" };
  const counts = { 1: 0, 2: 0, 3: 0, 4: 0 };
  starters.forEach((p) => counts[Number(p.pos)]++);
  const gk = starters.find((p) => Number(p.pos) === 1);
  const rows = bench.map((b) => {
    const pos = Number(b.pos);
    const xb = xp(b);
    const fb = fxAt(b, off);
    let head = "";
    let minus = [], plus = [];
    if (b.status && b.status !== "a") minus.push(`⚠️ ${b.news || "ไม่แน่ใจว่าจะได้ลง"}`);
    if (fb?.is_blank) minus.push("ทีมไม่มีแข่งใน GW นี้");
    else if (xb <= 0.05 && !minus.length) minus.push("คาดว่าไม่ได้ลงสนาม");
    if (pos === 1) {
      head = gk ? `โกลลงได้คนเดียว — เลือก ${gk.web_name}` : "โกลลงได้คนเดียว";
      if (gk && !fb?.is_blank && xb > 0.05) minus.push(...benchReasons(b, gk, off, xp).minus);
    } else {
      // weakest outfield starter this player could legally replace (DEF ≥3, MID ≥2, FWD ≥1, max 5/5/3)
      const w = starters
        .filter((s) => {
          const sp = Number(s.pos);
          if (sp === 1) return false;
          if (sp === pos) return true;
          return counts[sp] - 1 >= MIN[sp] && counts[pos] + 1 <= MAX[pos];
        })
        .sort((a, c) => xp(a) - xp(c))[0];
      if (!w) head = "ติดแผนการเล่น (ต้องมีกองหลัง ≥3 • กลาง ≥2 • หน้า ≥1)";
      else {
        const gap = xb - xp(w);
        head = gap > 0.05 ? `💡 น่าสลับกับ ${escHtml(w.web_name)} (+${gap.toFixed(1)} xPts)` : Math.abs(gap) <= 0.05 ? `สูสีกับ ${escHtml(w.web_name)} — สลับกันได้` : `แพ้ ${escHtml(w.web_name)} (ตัวจริงที่อ่อนสุดที่สลับได้)`;
        if (!fb?.is_blank && xb > 0.05) {
          const r = benchReasons(b, w, off, xp);
          minus.push(...r.minus);
          plus.push(...r.plus);
        }
      }
    }
    const li = (arr, cls) => arr.map((t) => `<li class="${cls}">${t}</li>`).join("");
    return `<li><div><strong>${escHtml(b.web_name)}</strong> <span class="muted">${POS[pos] || ""}${fb && !fb.is_blank ? ` • vs ${fb.label}` : ""}</span></div>
      <div class="bench-why-head">${head}</div>
      <ul class="bench-why-pts">${li(minus, "neg")}${li(plus, "pos")}</ul></li>`;
  });
  box.innerHTML = `<div class="bench-why-title">🤔 ทำไมเป็นตัวสำรอง</div><ul>${rows.join("")}</ul>${renderDcOutlook(lu, off)}`;
}

// All squad defenders: model chance of the +2 DefCon bonus in each of the next 3 GWs
function renderDcOutlook(lu, off) {
  const defs = [...(lu.starters || []), ...(lu.bench || [])].filter((p) => Number(p.pos) === 2);
  if (!defs.length || !defs.some((p) => (p.upcoming_fixtures || []).some((f) => f.dc_prob !== undefined))) return "";
  const cell = (f) => {
    if (!f) return "";
    if (f.is_blank) return `<span class="dc-pill dc-0">ว่าง</span>`;
    const v = Number(f.dc_prob || 0);
    const lvl = v >= 0.45 ? 3 : v >= 0.3 ? 2 : v >= 0.15 ? 1 : 0;
    const hot = Number(f.opp_press || 0) >= 1.15 ? " 🔥" : "";
    return `<span class="dc-pill dc-${lvl}" title="${oppOf(f)} บุก ${Number(f.opp_press || 0).toFixed(2)}× ค่าเฉลี่ยลีก">${f.label} ${pct(v)}${hot}</span>`;
  };
  const rows = defs
    .map((p) => ({ p, best: Math.max(0, ...(p.upcoming_fixtures || []).slice(off, off + 3).map((f) => Number(f.dc_prob || 0))) }))
    .sort((a, c) => c.best - a.best)
    .map(({ p, best }) => `<li><strong>${escHtml(p.web_name)}</strong> <span class="muted">DC/90 ${Number(p.rolling?.rolling_defcon90 || 0).toFixed(1)}${best >= 0.3 ? " • มีลุ้น" : best < 0.15 ? " • ลุ้นยาก" : ""}</span>
      <div class="dc-row">${(p.upcoming_fixtures || []).slice(off, off + 3).map(cell).join("")}</div></li>`)
    .join("");
  return `<div class="bench-why-title mt-8">🛡️ กองหลังคนไหนลุ้นแต้ม DC (+2)</div>
    <div class="muted" style="font-size:11px">โอกาสทำ CBIT ≥10 ครั้ง จากสถิติตั้งรับย้อนหลัง เวลาลงเล่น และเหย้า/เยือน • 🔥 = คู่แข่งบุกหนัก (ต้องตั้งรับเยอะ)</div>
    <ul>${rows}</ul>`;
}

/* ---------- Chip Strategy Advisor (WC / FH / BB / TC over 5 GWs) ---------- */

const CHIP_NAMES = { WC: "Wildcard", FH: "Free Hit", BB: "Bench Boost", TC: "Triple Captain" };
const CHIP_ORDER = ["WC", "FH", "BB", "TC"];

function renderChipAdvisor(data) {
  const box = $("#chipAdvisorCard");
  if (!box) return;
  const lu = data?.lineup;
  const chips = data?.manager?.available_chips || [];
  if (!lu?.starters?.length || !chips.length) {
    box.classList.add("hidden");
    return;
  }
  box.classList.remove("hidden");

  const starters = lu.starters || [];
  const bench = lu.bench || [];
  const squad = [...starters, ...bench];
  const startGw = Number(data.gw_ctx?.next_gw || lu.gw || 1);
  const pct = (v) => Math.max(0, Math.min(100, Math.round(v)));

  const weeks = Array.from({ length: 5 }, (_, k) => {
    const benchXpts = bench.reduce((s, p) => s + estGwXpts(p, k), 0);
    const doubleBench = bench.filter((p) => isDoubleAt(p, k)).length;
    const top = starters
      .map((p) => ({ name: p.web_name, v: estGwXpts(p, k) }))
      .sort((a, b) => b.v - a.v)[0] || { name: "-", v: 0 };
    const blanked = squad.filter((p) => isBlankAt(p, k));
    const fhLost = blanked.reduce((s, p) => s + avgGwXpts(p), 0);
    const poorRun = squad.filter((p) => avgFdrRun(p, k, 3) >= 3.5).length;
    return {
      gw: startGw + k,
      blanks: blanked.length,
      doubles: squad.filter((p) => isDoubleAt(p, k)).length,
      benchXpts,
      doubleBench,
      top,
      fhLost,
      poorRun,
      scores: {
        BB: pct((benchXpts / BB_THRESHOLD_XPTS) * 100),
        TC: pct((top.v / 9) * 100),
        FH: pct((fhLost / 16) * 100),
        WC: pct((poorRun / 10) * 100),
      },
    };
  });

  const reasonOf = (code, w) => {
    if (code === "BB") return `สำรองรวม ${w.benchXpts.toFixed(1)} xPts • DGW ในสำรอง ${w.doubleBench} คน`;
    if (code === "TC") return `ตัวท็อป ${w.top.name} ${w.top.v.toFixed(1)} xPts`;
    if (code === "FH") return `Blank ${w.blanks} คนในทีม • เสียประมาณ ${w.fhLost.toFixed(1)} แต้ม`;
    return `โปรแกรมยาก ${w.poorRun} คน (3 นัดข้างหน้า)`;
  };
  const verdictOf = (s) =>
    s >= 70 ? { cls: "free", txt: "🟢 แนะนำ" } : s >= 45 ? { cls: "worth", txt: "🟡 พอใช้" } : { cls: "roll", txt: "⚪ ยังไม่ควร" };

  const rows = CHIP_ORDER.map((code) => {
    const chip = chips.find((c) => c.short === code);
    if (!chip) return "";
    if (!chip.available) {
      return `<div class="adv-row used"><span class="adv-chip">${code}</span><span class="muted">${CHIP_NAMES[code]} • ใช้แล้ว</span></div>`;
    }
    const best = weeks.reduce((a, b) => (b.scores[code] > a.scores[code] ? b : a));
    const s = best.scores[code];
    const v = verdictOf(s);
    return `
      <div class="adv-row">
        <span class="adv-chip">${code}</span>
        <div class="adv-main">
          <div class="adv-top"><strong>GW${best.gw}</strong> <span class="verdict-pill ${v.cls}">${v.txt}</span> <span class="muted" style="font-size:11px;">${CHIP_NAMES[code]}</span></div>
          <div class="adv-bar"><span style="width:${s}%"></span></div>
          <div class="muted adv-reason">${reasonOf(code, best)}</div>
        </div>
        <span class="adv-score">${s}</span>
      </div>`;
  }).join("");

  const strip = weeks.map((w) => `GW${w.gw} B${w.blanks}/D${w.doubles}`).join(" · ");
  box.innerHTML = `
    <div class="eo-head"><h3>🧠 Chip Strategy Advisor</h3></div>
    <p class="muted to-tip" style="font-size:11px;margin:4px 0 8px;">คะแนน 0–100 จาก xPts ประมาณการ + Blank/Double ใน 5 GW (B = ตัวที่ Blank, D = ตัวที่ Double)</p>
    <div class="adv-list">${rows}</div>
    <div class="muted adv-foot">${strip}</div>`;
}

/* ---------- EO vs Template Safety (sidebar) ---------- */

function renderEoSafety(data) {
  const box = $("#eoSafetyCard");
  if (!box) return;
  const xi = data?.lineup?.starters || [];
  if (!xi.length) {
    box.classList.add("hidden");
    return;
  }
  box.classList.remove("hidden");

  const eoOf = (p) => Number(p.selected_by_percent || 0);
  const squadEo = xi.reduce((s, p) => s + eoOf(p), 0) / xi.length;
  // Safety: each XI slot contributes up to 40% EO → 100 = every starter is a mainstream pick
  const safety = safetyScoreOf(xi);
  const template = [...(state.playersIndex || [])].sort((a, b) => eoOf(b) - eoOf(a)).slice(0, 11);
  const templateIds = new Set(template.map((p) => Number(p.id)));
  const templateEo = template.length ? template.reduce((s, p) => s + eoOf(p), 0) / template.length : 0;
  const overlap = xi.filter((p) => templateIds.has(Number(p.id))).length;
  const diffs = xi.filter((p) => eoOf(p) < 10).length;
  const shields = xi.filter((p) => eoOf(p) >= 30).length;
  // Differential Score (item 4): mean per-player diff of the XI vs the estimated top-10k template
  const diffScore = Math.round(xi.reduce((s, p) => s + diffScoreOf(p), 0) / xi.length);
  const templateDiff = 100 - est10kEo(templateEo);
  const tone =
    safety >= 70
      ? { cls: "free", txt: "🛡️ ตามฝูงใหญ่" }
      : safety >= 45
      ? { cls: "worth", txt: "⚖️ สมดุล" }
      : { cls: "avoid", txt: "⚔️ Differential สูง" };

  box.innerHTML = `
    <div class="eo-head"><h3>🛡️ EO &amp; ความเหมือน Template</h3><span class="verdict-pill ${tone.cls}">${tone.txt}</span></div>
    <div class="eo-score-row">
      <div><div class="muted" style="font-size:11px;">ตรงกับ Template</div><strong>${overlap}/11</strong> <span class="muted" style="font-size:11px;">คน</span></div>
    </div>
    <div class="eo-meter-row"><span>EO เฉลี่ย XI</span><div class="eo-bar"><span style="width:${Math.min(100, squadEo)}%"></span></div><strong>${squadEo.toFixed(1)}%</strong></div>
    <div class="eo-meter-row"><span>Template (11 ยอดนิยม)</span><div class="eo-bar eo-bar-ref"><span style="width:${Math.min(100, templateEo)}%"></span></div><strong>${templateEo.toFixed(1)}%</strong></div>
    <div class="eo-meter-row"><span>Differential Score</span><div class="eo-bar"><span style="width:${diffScore}%"></span></div><strong>${diffScore}</strong></div>
    <div class="muted eo-foot">🛡️ EO≥30%: ${shields} คน • ⚔️ EO&lt;10%: ${diffs} คน</div>
    <div class="muted eo-foot">Differential = 100 − ~Top10k (EO×1.45 โดยประมาณ) • เทียบ Template ${templateDiff} • ไม่มีข้อมูล Top10k จริงในระบบ</div>`;
}

/* ==================== PHASE 1: PITCH & LIVE ENHANCEMENTS ==================== */

// Team Safety (0-100): each XI slot contributes up to 40% EO. Shared by the sidebar card and the live tab.
function safetyScoreOf(xi) {
  if (!xi?.length) return 0;
  return Math.round((xi.reduce((s, p) => s + Math.min(Number(p.selected_by_percent || 0), 40), 0) / (xi.length * 40)) * 100);
}

// Estimated top-10k ownership from overall EO (same heuristic as the player detail modal)
const est10kEo = (eo) => Math.min(99, Math.round(Number(eo || 0) * 1.45));
// Differential Score: 100 = nobody in the estimated top-10k template owns the player
const diffScoreOf = (p) => 100 - est10kEo(p.selected_by_percent);

const PITCH_FORMATIONS = [
  { key: "3-4-3", d: 3, m: 4, f: 3 },
  { key: "3-5-2", d: 3, m: 5, f: 2 },
  { key: "4-4-2", d: 4, m: 4, f: 2 },
  { key: "4-3-3", d: 4, m: 3, f: 3 },
  { key: "4-5-1", d: 4, m: 5, f: 1 },
  { key: "5-3-2", d: 5, m: 3, f: 2 },
  { key: "5-4-1", d: 5, m: 4, f: 1 },
  { key: "5-2-3", d: 5, m: 2, f: 3 },
];

// Projected XI for a fixed formation from the current 15-man squad.
// GK fixed at 1; per-position top-N by xPts is optimal for fixed counts. Unavailable players sort last.
function projectFormation(lu, def) {
  const squad = [...(lu.starters || []), ...(lu.bench || [])];
  const byPos = { 1: [], 2: [], 3: [], 4: [] };
  squad.forEach((p) => byPos[Number(p.pos)]?.push(p));
  const rank = (a, b) =>
    Number(!OUT_STATUSES.has(String(b.status))) - Number(!OUT_STATUSES.has(String(a.status))) ||
    Number(b.xpts || 0) - Number(a.xpts || 0);
  Object.values(byPos).forEach((arr) => arr.sort(rank));
  const need = { 1: 1, 2: def.d, 3: def.m, 4: def.f };
  if (Object.keys(need).some((k) => byPos[k].length < need[k])) return null;

  const starters = [1, 2, 3, 4].flatMap((k) => byPos[k].slice(0, need[k]));
  const starterIds = new Set(starters.map((p) => p.id));
  const captainPool = [...starters].sort(rank);
  const cap = captainPool.find((p) => p.id === lu.captain_id) || captainPool[0];
  const vice = captainPool.find((p) => p !== cap);
  const bench = [
    ...byPos[1].slice(1),
    ...[...byPos[2], ...byPos[3], ...byPos[4]].filter((p) => !starterIds.has(p.id)).sort(rank),
  ];
  const sum = (arr) => arr.reduce((s, p) => s + Number(p.xpts || 0), 0);
  return {
    key: def.key,
    starters: starters.map((p) => ({ ...p, is_captain: p.id === cap.id, is_vice_captain: !!vice && p.id === vice.id })),
    bench: bench.map((p) => ({ ...p, is_captain: false, is_vice_captain: false })),
    total: sum(starters) + Number(cap?.xpts || 0),
    startingXpts: sum(starters),
    benchXpts: sum(bench),
    captainId: cap?.id ?? null,
    viceId: vice?.id ?? null,
  };
}

// Lineup to display on the pitch: backend lineup unless the user picked another formation
function effectivePitchLineup(lu) {
  const pick = state.pitchFormation;
  if (!lu || !pick || pick === formationOf(lu)) return lu;
  const def = PITCH_FORMATIONS.find((f) => f.key === pick);
  const proj = def && projectFormation(lu, def);
  if (!proj) return lu;
  return {
    ...lu,
    formation: proj.key,
    starters: proj.starters,
    bench: proj.bench,
    starting_xpts: proj.startingXpts,
    starting_xpts_with_captain: proj.total,
    bench_xpts: proj.benchXpts,
    captain_id: proj.captainId,
    vice_captain_id: proj.viceId,
  };
}

// #tab-pitch formation switcher: one click re-lays the pitch; projected xPts shown per formation
function renderFormationSwitcher(baseLu, shownLu) {
  const sel = $("#pitchFormationSelect");
  if (!sel || !baseLu) return;
  const backendKey = formationOf(baseLu);
  const shownKey = formationOf(shownLu);
  sel.innerHTML = PITCH_FORMATIONS.map((def) => {
    const proj = def.key === backendKey ? { total: Number(baseLu.starting_xpts_with_captain || 0) } : projectFormation(baseLu, def);
    const val = proj ? proj.total.toFixed(1) : "-";
    return `<option value="${def.key}" ${proj ? "" : "disabled"} ${def.key === shownKey ? "selected" : ""}>แผน ${def.key} · ${val}</option>`;
  }).join("");
  if (!sel.dataset.bound) {
    sel.dataset.bound = "1";
    sel.addEventListener("change", () => {
      if (!state.teamData?.lineup) return;
      const key = sel.value;
      state.pitchFormation = key === formationOf(state.teamData.lineup) ? null : key;
      renderPitchTab(state.teamData);
    });
  }
}

// Auto-Sub Preview (pre-match heuristic): starters likely to miss the game -> first valid bench player who would come on
function autoSubPreview(lu) {
  const chanceOf = (p) => {
    const av = availabilityIndex?.get(Number(p.id));
    if (av) return Number(av.chance_of_playing ?? 100);
    return p.status && p.status !== "a" ? 50 : 100;
  };
  const likelyOut = (p) => chanceOf(p) < 50 || Number(p.xmins || 0) < 30;
  const counts = { 1: 0, 2: 0, 3: 0, 4: 0 };
  (lu.starters || []).forEach((p) => counts[Number(p.pos)]++);
  const subs = new Map(); // bench player id -> name of the starter they replace
  const used = new Set();
  (lu.starters || []).filter(likelyOut).forEach((out) => {
    const pos = Number(out.pos);
    const cand = (lu.bench || []).find((b) => {
      if (used.has(b.id) || chanceOf(b) < 75 || Number(b.xmins || 0) < 45) return false;
      if ((pos === 1) !== (Number(b.pos) === 1)) return false;
      const nc = { ...counts, [pos]: counts[pos] - 1, [Number(b.pos)]: counts[Number(b.pos)] + 1 };
      return nc[2] >= 3 && nc[3] >= 2 && nc[4] >= 1;
    });
    if (!cand) return;
    used.add(cand.id);
    subs.set(cand.id, out.web_name);
    counts[pos]--;
    counts[Number(cand.pos)]++;
  });
  return subs;
}

// Lookup of the cards currently rendered (keyed by prefix:id) for the xPts popover
const nodeCardData = new Map();
let xptsPopEl = null;
let xptsPopNode = null;

function xptsBreakdownHtml(p) {
  const xpts = Number(p.xpts ?? p.next_gw_xpts ?? 0);
  const xm = Math.round(Number(p.xmins || 0));
  // Appearance component uses the same minutes curve as the backend model (p_play + p_60)
  const pPlay = Math.min(1, xm / 35);
  const pSixty = Math.max(0, Math.min(1, (xm - 35) / 40));
  const appPts = Math.min(2, pPlay + pSixty);
  const restPts = Math.max(0, xpts - appPts);
  const appShare = xpts > 0 ? Math.min(100, (appPts / xpts) * 100) : 0;
  const fx = p.fixture || p.next_fixture || {};
  const eo = Number(p.selected_by_percent ?? 0);
  const isCap = !!p.is_captain;
  const rowsHtml = [
    ["ลงเล่น (ตามสูตรโมเดล)", appPts.toFixed(2)],
    ["ผลงาน: ประตู/ช่วยฯ/CS/โบนัส", restPts.toFixed(2)],
  ]
    .map(([k, v]) => `<div class="xpts-pop-row"><span>${k}</span><b>${v}</b></div>`)
    .join("");
  const xg = Number(p.last3_xg ?? p.rolling?.last3_xg ?? 0).toFixed(2);
  const xgi = Number(p.last3_xgi ?? p.rolling?.last3_xgi ?? 0).toFixed(2);
  const cs = Number(p.cs_prob ?? 0);
  return `
    <div class="xpts-pop-head"><strong>${escHtml(p.web_name)}</strong><span class="muted">${p.team_short || ""} • ${p.pos_name || ""}</span></div>
    <div class="xpts-pop-total">${xpts.toFixed(2)} xPts${isCap ? ` <span class="muted">(×2 = ${(xpts * 2).toFixed(1)})</span>` : ""}</div>
    <div class="xpts-pop-stack"><span style="width:${appShare}%"></span></div>
    ${rowsHtml}
    <div class="xpts-pop-grid">
      <span>xMin ${xm}'</span><span>CS ${Math.round(cs)}%</span>
      <span>xG 3 นัด ${xg}</span><span>xGI 3 นัด ${xgi}</span>
    </div>
    <div class="muted xpts-pop-foot">โปรแกรม ${fx.label || "-"}${fx.fdr ? ` • FDR ${fx.fdr}` : ""}</div>
    <div class="muted xpts-pop-foot">EO ${eo}% • ~Top10k ${est10kEo(eo)}% • Diff ${diffScoreOf(p)}/100</div>
    <div class="muted xpts-pop-foot" style="font-size:10px;">แตกย่อยได้เฉพาะส่วนลงเล่น; ส่วนอื่นรวมกันจาก backend</div>`;
}

function ensureXptsPop() {
  if (!xptsPopEl) {
    xptsPopEl = document.createElement("div");
    xptsPopEl.id = "xptsPop";
    xptsPopEl.className = "xpts-pop hidden";
    xptsPopEl.setAttribute("role", "tooltip");
    document.body.appendChild(xptsPopEl);
  }
  return xptsPopEl;
}

function hideXptsPop() {
  xptsPopNode = null;
  if (xptsPopEl) xptsPopEl.classList.add("hidden");
}

function showXptsPop(node) {
  const p = nodeCardData.get(`${node.dataset.prefix}:${node.dataset.pid}`);
  if (!p) return;
  const pop = ensureXptsPop();
  pop.innerHTML = xptsBreakdownHtml(p);
  pop.classList.remove("hidden");
  const r = node.getBoundingClientRect();
  const w = pop.offsetWidth;
  const h = pop.offsetHeight;
  const left = Math.max(8, Math.min(window.innerWidth - w - 8, r.left + r.width / 2 - w / 2));
  const top = r.top - h - 10 >= 8 ? r.top - h - 10 : Math.min(window.innerHeight - h - 8, r.bottom + 10);
  pop.style.left = `${left}px`;
  pop.style.top = `${top}px`;
  xptsPopNode = node;
}

document.addEventListener("mouseover", (e) => {
  const node = e.target.closest?.(".player-node[data-pid][data-prefix]");
  if (node && node !== xptsPopNode) showXptsPop(node);
});
document.addEventListener("mouseout", (e) => {
  if (!xptsPopNode) return;
  const to = e.relatedTarget;
  if (!to || !xptsPopNode.contains(to)) hideXptsPop();
});
document.addEventListener("click", hideXptsPop, true);
window.addEventListener("scroll", hideXptsPop, { passive: true });

/* ==================== WIDGETS: ROTATION / SUSPENSION / CAPTAINCY / CLUB xG / BDGW / FORM-FIXTURE ==================== */

const ROTATION_XMIN_THRESHOLD = 75; // xMin below this flags a rotation risk
const OUT_STATUSES = new Set(["i", "s", "u", "n"]);
const FORM_MATRIX_HORIZON = 5; // GWs used to compute fixture ease
const FORM_MATRIX_TOP_N = 30; // players plotted on the 4-quadrant matrix

// Per-player availability (chance_of_playing, yellow_cards) from /api/injuries, loaded once
let availabilityIndex = null; // Map<player id, row>
let availabilityLoading = false;

async function ensureAvailabilityIndex() {
  if (availabilityIndex || availabilityLoading) return;
  availabilityLoading = true;
  try {
    const res = await apiGet("/api/injuries?min_eo=0&status=all");
    availabilityIndex = new Map((res.players || []).map((p) => [Number(p.id), p]));
  } catch {
    availabilityIndex = new Map(); // fall back to xMin-only signals; avoids retry loops
  } finally {
    availabilityLoading = false;
  }
  if (state.teamData?.lineup) renderPitchTab(state.teamData);
  refreshAvailabilityViews();
}

function rotationRiskOf(p) {
  const xm = Number(p.xmins || 0);
  const avail = availabilityIndex?.get(Number(p.id));
  const chance = avail ? Number(avail.chance_of_playing ?? 100) : 100;
  return { risky: xm < ROTATION_XMIN_THRESHOLD || chance < 100, xm, chance };
}

// Item 21: one badge vocabulary for every tab. Input is a row from /api/injuries (or undefined).
// Priority: suspended > out > yellow-card risk (4 or 9 cards) > doubtful. Returns "" when nothing to flag.
function availabilityBadgeHtml(p) {
  if (!p) return "";
  const status = String(p.status || "a");
  const chance = Number(p.chance_of_playing ?? 100);
  const yc = Number(p.yellow_cards || 0);
  if (status === "s") return `<span class="avail-badge avail-susp" title="ถูกแบน">🚫 แบน</span>`;
  if (status === "i" || status === "u" || status === "n" || chance === 0) {
    return `<span class="avail-badge avail-out" title="ไม่พร้อมลงเล่น">🔴 ไม่พร้อม</span>`;
  }
  if (yc === 4 || yc === 9) {
    return `<span class="avail-badge avail-yc" title="อีก 1 ใบเหลืองจะโดนแบน">🟨 ${yc} ใบ • ระวังแบน</span>`;
  }
  if (chance > 0 && chance < 100) {
    return `<span class="avail-badge avail-doubt" title="โอกาสลงเล่น ${chance}%">🟡 ${chance}%</span>`;
  }
  if (status === "d") {
    return `<span class="avail-badge avail-doubt" title="สถานะ: เช็กฟิต">🟡 เช็กฟิต</span>`;
  }
  return "";
}

// Re-render every tab that shows availability badges once the index is loaded
function refreshAvailabilityViews() {
  if (setPieceCache) renderSetPieceMatrix();
  renderScoutRowsIfLoaded();
  if (window.FPLTabs?.price?.hasCache?.()) renderPriceWatch();
  if (injuriesCache.length) renderInjuriesRows();
  if (state.teamData) renderSuspensionStrip(state.teamData);
}

// #12 Suspension & yellow-card tracker: squad players on 4 or 9 yellows (one card from a ban)
function renderPreDeadlineBriefing(data) {
  const card = $("#preDeadlineBriefCard");
  if (!card) return;
  const lu = data?.lineup;
  const starters = Array.isArray(lu?.starters) ? lu.starters : [];
  if (!starters.length) {
    card.classList.add("hidden");
    return;
  }
  const esc = (s) =>
    String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const gw = Number(data?.gw_ctx?.next_gw || lu.gw || 0);
  const flagged = starters.filter((p) => p.chance_of_playing_next_round != null && Number(p.chance_of_playing_next_round) < 100);
  const ycRisk = starters.filter((p) => {
    const yc = Number(p.yellow_cards || 0);
    return yc === 4 || yc === 9;
  });
  const cap = starters.find((p) => p.is_captain) || starters.slice().sort((a, b) => Number(b.xpts || 0) - Number(a.xpts || 0))[0];
  const ft = Number(data?.manager?.free_transfers ?? 1);
  const bank = (Number(data?.manager?.bank ?? 0) / 10).toFixed(1);
  const xptsTotal = Number(lu.starting_xpts_with_captain || 0).toFixed(1);

  const briefLines = [
    `📋 ใบตรวจเช็กก่อน Deadline GW${gw} (${data?.manager?.team_name || "ทีมฉัน"})`,
    `• กัปตัน: ${cap?.web_name || "-"} (${Number(cap?.xpts || 0).toFixed(1)} xPts${cap?.range?.p_ge10 != null ? `, 10+ ${Math.round(cap.range.p_ge10)}%` : ""})`,
    `• คะแนนคาดหวังตัวจริง: ${xptsTotal} xPts`,
    `• ตัวเสี่ยง/เจ็บใน 11 ตัวจริง: ${flagged.length ? flagged.map((p) => `${p.web_name} (${p.chance_of_playing_next_round}%)`).join(", ") : "ไม่มี — ฟิตครบ!"}`,
    `• เสี่ยงแบนใบเหลือง: ${ycRisk.length ? ycRisk.map((p) => `${p.web_name} (${p.yellow_cards}🟨)`).join(", ") : "ไม่มี"}`,
    `• สิทธิ์ย้าย: ${ft} FT · งบในมือ £${bank}m`,
    `https://fplnba.web.app`,
  ];

  card.classList.remove("hidden");
  card.innerHTML = `
    <div class="row-between" style="flex-wrap:wrap;gap:8px;">
      <div>
        <strong style="font-size:14px;">📝 Pre-Deadline Briefing · GW${gw}</strong>
        <span class="muted" style="font-size:11.5px;margin-left:6px;">เช็กลิสต์พร้อมส่งกลุ่มไลน์ก่อนปิดเดดไลน์</span>
      </div>
      <button type="button" class="btn btn-secondary btn-sm" id="copyPreDeadlineBtn">📋 คัดลอกสรุปส่ง LINE</button>
      <button type="button" class="btn btn-primary btn-sm" id="openSeasonWrappedBtn">🎁 Season Wrapped</button>
    </div>
    <div class="pd-brief-grid">
      <div class="pd-brief-item is-good">
        <div class="pd-brief-lbl">🎖️ กัปตันแนะนำ</div>
        <div class="pd-brief-val">${esc(cap?.web_name || "–")} (${Number(cap?.xpts || 0).toFixed(1)} xPts)</div>
      </div>
      <div class="pd-brief-item${flagged.length ? " is-warn" : " is-good"}">
        <div class="pd-brief-lbl">🏥 ตัวจริงเจ็บ/เช็กฟิต</div>
        <div class="pd-brief-val">${flagged.length ? flagged.map((p) => `${esc(p.web_name)} ${Number(p.chance_of_playing_next_round)}%`).join(", ") : "ฟิตครบ 11 ตัว"}</div>
      </div>
      <div class="pd-brief-item${ycRisk.length ? " is-warn" : ""}">
        <div class="pd-brief-lbl">🟨 เสี่ยงแบนใบเหลือง</div>
        <div class="pd-brief-val">${ycRisk.length ? ycRisk.map((p) => `${esc(p.web_name)} (${Number(p.yellow_cards)}🟨)`).join(", ") : "ไม่มี"}</div>
      </div>
      <div class="pd-brief-item">
        <div class="pd-brief-lbl">💼 FT &amp; งบในมือ</div>
        <div class="pd-brief-val">${ft} FT · £${bank}m · ${xptsTotal} xPts</div>
      </div>
    </div>
    ${renderValueGuardStrip(data?.value_guard, esc)}`;
  card.querySelector("#openSeasonWrappedBtn")?.addEventListener("click", () => {
    const tid = Number(data?.manager?.team_id || state.teamId || 0);
    if (tid) loadSeasonWrapped(tid);
  });
  card.querySelector("#copyPreDeadlineBtn")?.addEventListener("click", async () => {
    const text = briefLines.join("\n");
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement("textarea");
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
    }
    if (typeof showFplToast === "function") showFplToast("📋 คัดลอก Pre-Deadline Briefing แล้ว!");
  });
}

function renderValueGuardStrip(vg, esc) {
  if (!vg) return "";
  const falls = Array.isArray(vg.fall_risks) ? vg.fall_risks : [];
  const rises = Array.isArray(vg.rise_watches) ? vg.rise_watches : [];
  if (!falls.length && !rises.length) return "";
  const fallChips = falls
    .map(
      (p) =>
        `<span class="vg-chip is-fall">📉 ${esc(p.web_name)} (${Number(p.pressure_pct)}%)${p.selling_price_drop_risk ? " −£0.1m" : ""}</span>`
    )
    .join("");
  const riseChips = rises
    .map((p) => `<span class="vg-chip is-rise">📈 ${esc(p.web_name)} (${Number(p.pressure_pct)}%)</span>`)
    .join("");
  return `<div class="vg-strip"><strong>🛡️ Team Value Guard:</strong> ${fallChips}${riseChips}${vg.potential_loss_tenths > 0 ? ` <span class="muted">· เสี่ยงเสีย £${(vg.potential_loss_tenths * 0.1).toFixed(1)}m</span>` : ""}</div>`;
}

async function loadSeasonWrapped(teamId) {
  const card = $("#seasonWrappedCard");
  if (!card) return;
  const esc = (s) =>
    String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  card.classList.remove("hidden");
  card.innerHTML = `<span class="muted">⏳ กำลังวิเคราะห์ Season Wrapped &amp; Transfer Regret 3-GW...</span>`;
  try {
    const res = await apiGet(`/api/team/${Number(teamId)}/wrapped`);
    const sum = res.summary || {};
    const traj = Array.isArray(res.or_trajectory) ? res.or_trajectory : [];
    const chips = Array.isArray(res.chip_roi) ? res.chip_roi : [];
    const regret = Array.isArray(res.transfer_regret) ? res.transfer_regret : [];

    // Inline SVG OR Trajectory (inverted Y: lower rank = higher on chart)
    let chartSvg = "";
    const rkPts = traj.filter((r) => r.rank);
    if (rkPts.length >= 2) {
      const W = 720, H = 180, padL = 56, padR = 20, padT = 16, padB = 26;
      const minR = Math.min(...rkPts.map((p) => p.rank));
      const maxR = Math.max(...rkPts.map((p) => p.rank));
      const xOf = (i) => padL + (i / (rkPts.length - 1)) * (W - padL - padR);
      const yOf = (r) => padT + ((r - minR) / Math.max(1, maxR - minR)) * (H - padT - padB);
      const linePts = rkPts.map((p, i) => `${xOf(i).toFixed(1)},${yOf(p.rank).toFixed(1)}`).join(" ");
      const dots = rkPts
        .map((p, i) => {
          const cx = xOf(i).toFixed(1), cy = yOf(p.rank).toFixed(1);
          const chipLbl = p.chip ? `<text x="${cx}" y="${Math.max(12, Number(cy) - 8)}" text-anchor="middle" font-size="9" fill="#facc15">${esc(p.chip.toUpperCase())}</text>` : "";
          return `<circle cx="${cx}" cy="${cy}" r="${p.chip ? 4.5 : 2.8}" fill="${p.chip ? "#facc15" : "#10b981"}"><title>GW${Number(p.gw)}: OR #${Number(p.rank).toLocaleString("th-TH")} (${Number(p.points)} pts)</title></circle>${chipLbl}`;
        })
        .join("");
      chartSvg = `<svg class="sw-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="กราฟอันดับโลก">
        <line x1="${padL}" y1="${padT}" x2="${W - padR}" y2="${padT}" stroke="rgba(148,163,184,0.2)" stroke-dasharray="3,3" />
        <line x1="${padL}" y1="${H - padB}" x2="${W - padR}" y2="${H - padB}" stroke="rgba(148,163,184,0.2)" stroke-dasharray="3,3" />
        <text x="${padL - 6}" y="${padT + 4}" text-anchor="end" font-size="10" fill="currentColor" opacity="0.7">#${minR.toLocaleString("th-TH")}</text>
        <text x="${padL - 6}" y="${H - padB + 4}" text-anchor="end" font-size="10" fill="currentColor" opacity="0.7">#${maxR.toLocaleString("th-TH")}</text>
        <text x="${padL}" y="${H - 6}" font-size="10" fill="currentColor" opacity="0.65">GW${Number(rkPts[0].gw)}</text>
        <text x="${W - padR}" y="${H - 6}" text-anchor="end" font-size="10" fill="currentColor" opacity="0.65">GW${Number(rkPts[rkPts.length - 1].gw)}</text>
        <polyline points="${linePts}" fill="none" stroke="#10b981" stroke-width="2.5" stroke-linejoin="round" />
        ${dots}
      </svg>`;
    }

    const chipHtml = chips.length
      ? `<div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:8px;">${chips
          .map(
            (c) =>
              `<span class="cp-pill">${esc(c.name.toUpperCase())} GW${Number(c.gw)}: ${Number(c.gw_points)} pts (<strong style="color:${c.est_gain >= 0 ? "var(--brand)" : "var(--red)"};">${c.est_gain >= 0 ? "+" : ""}${Number(c.est_gain).toFixed(1)}</strong> vs เฉลี่ย)</span>`
          )
          .join("")}</div>`
      : "";

    const regretRows = regret
      .slice(0, 15)
      .map(
        (t) => `<tr>
          <td class="num"><strong>GW${Number(t.gw)}</strong></td>
          <td>${esc(t.out_name)} → <strong>${esc(t.in_name)}</strong></td>
          <td class="num">${Number(t.out_pts_3gw)} → <strong>${Number(t.in_pts_3gw)}</strong></td>
          <td class="num"><strong style="color:${t.net_gain > 0 ? "var(--brand)" : t.net_gain < 0 ? "var(--red)" : "inherit"};">${t.net_gain > 0 ? "+" : ""}${Number(t.net_gain)}</strong></td>
          <td>${esc(t.verdict)}</td>
        </tr>`
      )
      .join("");

    const tg = Number(sum.total_transfer_gain || 0);
    card.innerHTML = `
      <div class="row-between" style="flex-wrap:wrap;gap:8px;">
        <div>
          <h3 style="margin:0;">🎁 My Season Wrapped · ${esc(sum.team_name || "")}</h3>
          <p class="muted" style="font-size:12px;margin:2px 0 0;">สรุปผลงานทั้งฤดูกาล (${Number(sum.gws_played || 0)} GW) • Transfer Regret 3-GW</p>
        </div>
        <div class="filter-row">
          <button type="button" class="btn btn-primary btn-sm" id="shareWrappedBtn">📸 แชร์การ์ด Wrapped</button>
          <button type="button" class="btn btn-ghost btn-sm" id="closeWrappedBtn">✕ ปิด</button>
        </div>
      </div>
      <div class="sw-kpi-grid">
        <div class="nbcc-kpi-card"><span class="nbcc-kpi-label">อันดับโลกดีสุด</span><strong class="nbcc-kpi-val num">${sum.best_or ? `#${Number(sum.best_or).toLocaleString("th-TH")}` : "–"}</strong><span class="nbcc-kpi-sub muted">ปัจจุบัน ${sum.current_or ? `#${Number(sum.current_or).toLocaleString("th-TH")}` : "–"}</span></div>
        <div class="nbcc-kpi-card"><span class="nbcc-kpi-label">Best / Worst GW</span><strong class="nbcc-kpi-val num">${sum.best_gw ? `GW${sum.best_gw}: ${sum.best_gw_pts}` : "–"}</strong><span class="nbcc-kpi-sub muted">${sum.worst_gw ? `แย่สุด GW${sum.worst_gw}: ${sum.worst_gw_pts}` : "–"}</span></div>
        <div class="nbcc-kpi-card"><span class="nbcc-kpi-label">กำไร/ขาดทุนย้ายตัว (3-GW)</span><strong class="nbcc-kpi-val num" style="color:${tg >= 0 ? "var(--brand)" : "var(--red)"};">${tg >= 0 ? "+" : ""}${tg} แต้ม</strong><span class="nbcc-kpi-sub muted">Hit รวม -${Number(sum.total_hits || 0)}</span></div>
        <div class="nbcc-kpi-card"><span class="nbcc-kpi-label">แต้มดองม้านั่งสะสม</span><strong class="nbcc-kpi-val num">${Number(sum.total_bench_pts || 0)} แต้ม</strong><span class="nbcc-kpi-sub muted">เฉลี่ย ${Number(sum.season_avg || 0).toFixed(1)}/GW</span></div>
      </div>
      ${chartSvg}
      ${chipHtml}
      ${
        regretRows
          ? `<div class="table-wrap mt-12">
              <table class="data-table compact">
                <thead><tr><th class="num">GW</th><th>ดีล (ออก → เข้า)</th><th class="num">แต้ม 3 GW</th><th class="num">กำไร/ขาดทุน</th><th>สรุป</th></tr></thead>
                <tbody>${regretRows}</tbody>
              </table>
            </div>`
          : `<p class="muted" style="font-size:12px;margin-top:8px;">ยังไม่มีประวัติย้ายตัวที่จบ GW แล้ว</p>`
      }`;
    card.querySelector("#closeWrappedBtn")?.addEventListener("click", () => card.classList.add("hidden"));
    card.querySelector("#shareWrappedBtn")?.addEventListener("click", async () => {
      const c = document.createElement("canvas");
      c.width = 1080;
      c.height = 1350;
      const ctx = c.getContext("2d");
      const g = ctx.createLinearGradient(0, 0, 1080, 1350);
      g.addColorStop(0, "#0b1220");
      g.addColorStop(1, "#064e3b");
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, 1080, 1350);
      ctx.textBaseline = "top";
      ctx.fillStyle = "#34d399";
      ctx.font = '700 32px "Noto Sans Thai", system-ui, sans-serif';
      ctx.fillText("MY FPL SEASON WRAPPED", 72, 72);
      ctx.fillStyle = "#ffffff";
      ctx.font = '800 54px "Noto Sans Thai", system-ui, sans-serif';
      ctx.fillText(String(sum.team_name || "My Team").slice(0, 28), 72, 126);
      ctx.fillStyle = "#94a3b8";
      ctx.font = '600 30px "Noto Sans Thai", system-ui, sans-serif';
      ctx.fillText(`${sum.player_name || ""} • ${sum.gws_played || 0} GW`, 72, 200);
      const tiles = [
        ["อันดับโลกดีสุด", sum.best_or ? `#${Number(sum.best_or).toLocaleString("th-TH")}` : "–"],
        ["กำไรย้ายตัว 3-GW", `${tg >= 0 ? "+" : ""}${tg} แต้ม`],
        ["Best GW", sum.best_gw ? `GW${sum.best_gw} (${sum.best_gw_pts})` : "–"],
        ["แต้มดองม้านั่ง", `${Number(sum.total_bench_pts || 0)} แต้ม`],
      ];
      tiles.forEach(([k, v], i) => {
        const tx = 72 + (i % 2) * 484;
        const ty = 300 + Math.floor(i / 2) * 200;
        ctx.fillStyle = "rgba(255,255,255,0.08)";
        if (ctx.roundRect) { ctx.beginPath(); ctx.roundRect(tx, ty, 452, 168, 22); ctx.fill(); }
        else ctx.fillRect(tx, ty, 452, 168);
        ctx.fillStyle = "#94a3b8";
        ctx.font = '600 28px "Noto Sans Thai", system-ui, sans-serif';
        ctx.fillText(k, tx + 28, ty + 28);
        ctx.fillStyle = "#34d399";
        ctx.font = '800 46px "Noto Sans Thai", system-ui, sans-serif';
        ctx.fillText(v, tx + 28, ty + 78);
      });
      if (res.best_deal) {
        ctx.fillStyle = "#e2e8f0";
        ctx.font = '700 34px "Noto Sans Thai", system-ui, sans-serif';
        ctx.fillText(`🔥 ดีลคุ้มสุด: ${res.best_deal.out_name} → ${res.best_deal.in_name} (+${res.best_deal.net_gain})`, 72, 760);
      }
      if (res.worst_deal) {
        ctx.fillStyle = "#fca5a5";
        ctx.font = '700 34px "Noto Sans Thai", system-ui, sans-serif';
        ctx.fillText(`💔 ดีลเจ็บสุด: ${res.worst_deal.out_name} → ${res.worst_deal.in_name} (${res.worst_deal.net_gain})`, 72, 830);
      }
      ctx.fillStyle = "#94a3b8";
      ctx.font = '600 28px "Noto Sans Thai", system-ui, sans-serif';
      ctx.fillText("FPL ไร้อคติ (NO BIAS) • fplnba.web.app", 72, 1260);
      const blob = await new Promise((r) => c.toBlob(r, "image/png"));
      if (!blob) return;
      try {
        const sc = await loadTabModule("sharecard");
        if (sc?.deliverShareImage) return await sc.deliverShareImage(blob, `fpl-wrapped-${teamId}.png`);
      } catch {}
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `fpl-wrapped-${teamId}.png`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 3000);
    });
  } catch (err) {
    card.innerHTML = `<span class="gain-neg">❌ โหลด Season Wrapped ไม่สำเร็จ: ${esc(err.message)}</span>`;
  }
}

function renderSuspensionStrip(data) {
  const box = $("#suspensionStrip");
  if (!box) return;
  const squadArr = Array.isArray(data?.squad) && data.squad.length ? data.squad : [...(data?.lineup?.starters || []), ...(data?.lineup?.bench || [])];
  const squadIds = new Set(squadArr.map((s) => Number(s.id)));
  const rows = [...(availabilityIndex?.values() || [])]
    .filter((p) => squadIds.has(Number(p.id)) && [4, 9].includes(Number(p.yellow_cards)))
    .sort((a, b) => Number(b.yellow_cards) - Number(a.yellow_cards) || String(a.web_name).localeCompare(String(b.web_name)));
  if (!rows.length) {
    box.classList.add("hidden");
    box.innerHTML = "";
    return;
  }
  box.classList.remove("hidden");
  box.innerHTML =
    `<span class="susp-title">🟨 Suspension Watch</span>` +
    rows
      .map((p) => `<span class="susp-chip"><strong>${escHtml(p.web_name)}</strong> <span class="muted">${escHtml(p.team_short)}</span> • ${p.yellow_cards} เหลือง • อีก 1 ใบโดนแบน</span>`)
      .join("");
}

// #16 Captaincy poll: community favourite (highest EO) vs model pick (highest xPts)
function renderCaptaincyPoll() {
  const box = $("#captaincyPollBox");
  if (!box) return;
  const pool = (state.playersIndex || []).filter((p) => !OUT_STATUSES.has(String(p.status)));
  if (!pool.length) {
    box.classList.add("hidden");
    return;
  }
  const eoOf = (p) => Number(p.selected_by_percent || 0);
  const xpOf = (p) => Number(p.next_gw_xpts || 0);
  const favourite = pool.reduce((best, p) => (eoOf(p) > eoOf(best) ? p : best));
  const modelPick = pool.reduce((best, p) => (xpOf(p) > xpOf(best) ? p : best));
  const maxX = Math.max(xpOf(favourite), xpOf(modelPick), 0.1);
  const barRow = (label, p, cls) => `
      <div class="cap-poll-row">
        <span class="cap-poll-label">${label}</span>
        <div class="cap-poll-main">
          <div><strong>${escHtml(p.web_name)}</strong> <span class="muted">${escHtml(p.team_short)} • EO ${eoOf(p).toFixed(1)}% • ${xpOf(p).toFixed(1)} xPts</span></div>
          <div class="cap-poll-bar"><span class="${cls}" style="width:${((xpOf(p) / maxX) * 100).toFixed(1)}%"></span></div>
        </div>
      </div>`;

  box.classList.remove("hidden");
  box.innerHTML = `
    <div class="cap-poll-head"><strong>🗳️ Captaincy Poll: ชุมชน vs โมเดล</strong><span class="muted">GW ถัดไป</span></div>
    ${
      favourite.id === modelPick.id
        ? `<div class="cap-poll-same">✅ ชุมชนและโมเดลเลือกตรงกัน: <strong>${escHtml(modelPick.web_name)}</strong> (EO ${eoOf(modelPick).toFixed(1)}% • ${xpOf(modelPick).toFixed(1)} xPts)</div>`
        : barRow("👥 ชุมชน", favourite, "is-community") + barRow("🧠 โมเดล", modelPick, "is-model")
    }
    <div class="muted cap-poll-foot">แถบ = xPts GW ถัดไป (สเกลเดียวกัน) • ชุมชน = EO สูงสุด • โมเดล = xPts สูงสุด</div>`;
}

// #10 Club xG / xGA summary (team totals from /api/standings)
async function renderClubXgCard() {
  const box = $("#clubXgCard");
  if (!box) return;
  if (!standingsData) {
    try {
      standingsData = await apiGet("/api/standings");
    } catch {
      box.classList.remove("hidden");
      box.innerHTML = `<p class="muted">โหลด xG / xGA รายสโมสรไม่สำเร็จ</p>`;
      return;
    }
  }
  const rows = [...(standingsData.all || [])].sort((a, b) => Number(b.xg || 0) - Number(a.xg || 0));
  if (!rows.length) {
    box.classList.add("hidden");
    return;
  }
  const maxXg = Math.max(...rows.map((r) => Number(r.xg || 0)), 0.01);
  const maxXga = Math.max(...rows.map((r) => Number(r.xga || 0)), 0.01);
  box.classList.remove("hidden");
  box.innerHTML = `
    <div class="section-toolbar">
      <h3 style="margin:0;">📊 xG / xGA รายสโมสร</h3>
      <span class="muted" style="font-size:11px;">xG = เกมรุกสะสม (สูง = ดี) • xGA = เกมรับสะสม (ต่ำ = ดี)</span>
    </div>
    <div class="xg-club-grid mt-12">
      ${rows
        .map(
          (r) => `
        <div class="xg-club-row">
          <strong class="xg-club-name">${escHtml(r.team_short)}</strong>
          <div class="xg-club-bars">
            <div class="xg-bar-line"><span class="xg-bar is-att" style="width:${((Number(r.xg || 0) / maxXg) * 100).toFixed(1)}%"></span><em>xG ${Number(r.xg || 0).toFixed(1)}</em></div>
            <div class="xg-bar-line"><span class="xg-bar is-def" style="width:${((Number(r.xga || 0) / maxXga) * 100).toFixed(1)}%"></span><em>xGA ${Number(r.xga || 0).toFixed(1)}</em></div>
          </div>
        </div>`
        )
        .join("")}
    </div>`;
}

// #14 Blank / Double GW strip across every GW in the loaded fixture window
function renderBdgwSeasonStrip(data) {
  const box = $("#bdgwSeasonStrip");
  if (!box || !data?.gws?.length) return;
  const teams = data.teams || [];
  let blankGws = 0;
  let doubleGws = 0;
  const chips = data.gws.map((gw, idx) => {
    const blanks = teams.filter((t) => t.cells?.[idx]?.is_blank).length;
    const doubles = teams.filter((t) => t.cells?.[idx]?.is_double).length;
    if (blanks) blankGws++;
    if (doubles) doubleGws++;
    const kind = blanks && doubles ? "mixed" : blanks ? "blank" : doubles ? "double" : "normal";
    return `<div class="bdgw-chip is-${kind}" title="GW${gw}: Blank ${blanks} ทีม • Double ${doubles} ทีม">
      <span>GW${gw}</span><b>${blanks ? `B${blanks}` : "–"}</b><b>${doubles ? `D${doubles}` : "–"}</b></div>`;
  });
  box.classList.remove("hidden");
  const wasOpen = !!box.querySelector("details[open]");
  box.innerHTML = `
    <details class="bdgw-acc"${wasOpen ? " open" : ""}>
      <summary class="bdgw-head"><strong>📅 Blank / Double GW</strong>
        <span class="muted">• Blank <b class="num">${blankGws}</b> GW • Double <b class="num">${doubleGws}</b> GW</span>
        <span class="bdgw-chev" aria-hidden="true">⌄</span></summary>
      <div class="bdgw-chips">${chips.join("")}</div>
    </details>`;
}

// ⭐ Best 11 (this GW): exact max-xPts XI under FPL rules via min-cost flow.
// Graph: source -> position (need = k) -> player (cap 1, cost -xPts) -> club (cap 1) -> sink (cap 3 per club).
const BEST11_POS_NAMES = { 1: "GK", 2: "DEF", 3: "MID", 4: "FWD" };
const BEST11_FORMATIONS = [];
for (let d = 3; d <= 5; d++)
  for (let m = 2; m <= 5; m++)
    for (let f = 1; f <= 3; f++)
      if (d + m + f === 10) BEST11_FORMATIONS.push({ 1: 1, 2: d, 3: m, 4: f });

function solveBest11ForFormation(players, need) {
  const n = players.length;
  const clubIds = [...new Set(players.map((p) => Number(p.team_id)))];
  const clubNode = new Map(clubIds.map((c, i) => [c, 6 + n + i]));
  const N = 6 + n + clubIds.length;
  const S = 0;
  const T = 1;
  const g = Array.from({ length: N }, () => []);
  const addEdge = (u, v, cap, cost) => {
    g[u].push({ to: v, cap, cost, rev: g[v].length });
    g[v].push({ to: u, cap: 0, cost: -cost, rev: g[u].length - 1 });
  };
  const needTotal = Object.values(need).reduce((s, v) => s + v, 0);
  for (let k = 1; k <= 4; k++) addEdge(S, 1 + k, need[k], 0);
  players.forEach((p, i) => {
    const k = Number(p.pos);
    addEdge(1 + k, 6 + i, 1, -Number(p.next_gw_xpts || 0));
    addEdge(6 + i, clubNode.get(Number(p.team_id)), 1, 0);
  });
  clubIds.forEach((c) => addEdge(clubNode.get(c), T, 3, 0));

  // Successive shortest paths (SPFA handles negative costs; residual graph has no negative cycles)
  let flow = 0;
  while (flow < needTotal) {
    const dist = new Array(N).fill(Infinity);
    const prevNode = new Array(N).fill(-1);
    const prevEdge = new Array(N).fill(-1);
    const inQ = new Array(N).fill(false);
    const queue = [S];
    dist[S] = 0;
    inQ[S] = true;
    for (let qi = 0; qi < queue.length; qi++) {
      const u = queue[qi];
      inQ[u] = false;
      g[u].forEach((e, ei) => {
        if (e.cap > 0 && dist[u] + e.cost < dist[e.to]) {
          dist[e.to] = dist[u] + e.cost;
          prevNode[e.to] = u;
          prevEdge[e.to] = ei;
          if (!inQ[e.to]) {
            inQ[e.to] = true;
            queue.push(e.to);
          }
        }
      });
    }
    if (dist[T] === Infinity) break;
    let f = needTotal - flow;
    for (let v = T; v !== S; v = prevNode[v]) f = Math.min(f, g[prevNode[v]][prevEdge[v]].cap);
    for (let v = T; v !== S; v = prevNode[v]) {
      const e = g[prevNode[v]][prevEdge[v]];
      e.cap -= f;
      g[v][e.rev].cap += f;
    }
    flow += f;
  }
  if (flow < needTotal) return null;

  // A player is selected when its player->club edge is saturated
  const picked = players.filter((p, i) => g[6 + i].some((e) => e.to >= 6 + n && e.cap === 0));
  if (picked.length !== needTotal) return null;
  const total = picked.reduce((s, p) => s + Number(p.next_gw_xpts || 0), 0);
  return { picked, total, need };
}

function computeBest11Lineup(allPlayers) {
  const pool = (allPlayers || []).filter(
    (p) => !OUT_STATUSES.has(String(p.status)) && BEST11_POS_NAMES[Number(p.pos)] && Number.isFinite(Number(p.next_gw_xpts))
  );
  let best = null;
  BEST11_FORMATIONS.forEach((need) => {
    const res = solveBest11ForFormation(pool, need);
    if (res && (!best || res.total > best.total)) best = res;
  });
  if (!best) return null;
  const order = { 1: 0, 2: 1, 3: 2, 4: 3 };
  best.picked.sort((a, b) => order[Number(a.pos)] - order[Number(b.pos)] || Number(b.next_gw_xpts) - Number(a.next_gw_xpts));
  return best;
}

function renderBest11FormCard() {
  const card = $("#best11FormCard");
  if (!card) return;
  if (!state.playersIndex?.length) {
    card.innerHTML = `<h2 style="margin-top:0;">11 ตัวแนะนำสำหรับ GW ถัดไป</h2><p class="muted">กำลังโหลดข้อมูลนักเตะ...</p>`;
    return;
  }
  const best = computeBest11Lineup(state.playersIndex);
  if (!best) {
    card.innerHTML = `<h2 style="margin-top:0;">11 ตัวแนะนำสำหรับ GW ถัดไป</h2><p class="muted">ไม่สามารถจัดทีมที่ถูกกฎได้จากนักเตะที่มีอยู่</p>`;
    return;
  }
  const formation = `${best.need[2]}-${best.need[3]}-${best.need[4]}`;
  const xp = (p) => Number(p.next_gw_xpts || 0);
  const captain = best.picked.reduce((a, b) => (xp(b) > xp(a) ? b : a), best.picked[0]);
  const totalWithC = best.total + xp(captain);
  const maxXp = Math.max(0.1, ...best.picked.map(xp));
  const lu = state.teamData?.lineup;
  const owned = new Set([...(lu?.starters || []), ...(lu?.bench || [])].map((p) => Number(p.id)));
  const totalCost = best.picked.reduce((s, p) => s + Number(p.now_cost || 0), 0);
  const doubt = (p) => (p.status === "d" ? ' <span title="Doubtful" style="color:#d97706;">⚠️</span>' : "");
  const fxPill = (p) => (p.next_fx ? `<span class="node-fx ${fdrClass(p.next_fdr, false)}">${p.next_fx}</span>` : `<span class="muted">-</span>`);
  best11Latest = best;

  const b11Card = (p) => `
    <div role="button" tabindex="0" class="player-node fplr-node b11-node${owned.has(Number(p.id)) ? " is-owned" : ""}" data-pid="${p.id}" title="${owned.has(Number(p.id)) ? "อยู่ในทีมของคุณ" : ""}">
      <div class="fplr-kit-stage">
        <div class="kit-wrap">${renderKitSvg(p.team_short, p.pos)}</div>
        ${p.id === captain.id ? '<span class="fplr-cap-dot is-c" title="กัปตัน">C</span>' : ""}
      </div>
      <div class="fplr-plate">
        <div class="fplr-name">${escHtml(p.web_name)}</div>
        <div class="b11-match">${fxPill(p)}<span class="fplr-stat">${xp(p).toFixed(1)}</span></div>
      </div>
    </div>`;
  const pitchRows = [1, 2, 3, 4]
    .map((pos) => `<div class="pitch-row">${best.picked.filter((p) => Number(p.pos) === pos).map(b11Card).join("")}</div>`)
    .join("");
  const rows = best.picked
    .map(
      (p) => `
        <tr${owned.has(Number(p.id)) ? ' class="is-owned"' : ""}>
          <td><span class="pos-pill pos-${p.pos}">${BEST11_POS_NAMES[Number(p.pos)]}</span></td>
          <td><strong>${escHtml(p.web_name)}</strong>${p.id === captain.id ? ' <span class="cap-tag">C</span>' : ""}${owned.has(Number(p.id)) ? ' <span class="owned-badge">ในทีม</span>' : ""}${doubt(p)}<div class="muted b11-team">${escHtml(p.team_short)}</div></td>
          <td>${fxPill(p)}</td>
          <td class="num">${fmtCost(p.now_cost)}</td>
          <td class="num b11-xp"><span class="b11-bar" style="width:${Math.round((xp(p) / maxXp) * 100)}%"></span><strong>${xp(p).toFixed(1)}</strong></td>
        </tr>`
    )
    .join("");

  card.innerHTML = `
    <div class="b11-head fplr-header-card page-tools">
      <div class="b11-title">
        <h2>11 ตัวแนะนำสำหรับ GW ถัดไป</h2>
        <span class="b11-pill">แผน ${formation}</span>
        <span class="li-info" tabindex="0" title="เลือกจาก xPts GW ถัดไป • ไม่เกิน 3 คน/ทีม • ไม่รวมนักเตะไม่พร้อมลงสนาม">i</span>
      </div>
      <div class="b11-kpis">
        <div class="b11-kpi"><strong>${best.total.toFixed(1)}</strong><span>xPts <small>(+C: ${totalWithC.toFixed(1)})</small></span></div>
        <div class="b11-kpi"><strong>${fmtCost(totalCost)}</strong><span>งบรวม</span></div>
        <button id="best11ToSandboxBtn" class="btn btn-primary btn-sm" type="button" title="จับคู่ 11 ตัวนี้กับทีมของคุณเป็นดีลใน Sandbox (ซื้อคนที่ยังไม่มี, ขายคนตำแหน่งเดียวกันที่ xPts ต่ำสุดนอก 11)">🛠️ โหลดลง Sandbox</button>
      </div>
    </div>
    <div class="b11-switch" role="group" aria-label="มุมมองทีมแนะนำ">
      <button type="button" class="is-active" data-b11-view="pitch" aria-pressed="true">สนาม</button>
      <button type="button" data-b11-view="table" aria-pressed="false">ตาราง</button>
    </div>
    <div class="b11-body" data-view="pitch">
      <div class="b11-pitch pitch-fplr"><div class="football-pitch">${pitchRows}</div></div>
      <div class="b11-table">
        <table>
          <thead><tr><th>ตำแหน่ง</th><th>นักเตะ</th><th>คู่แข่ง</th><th class="num">ราคา</th><th class="num">xPts</th></tr></thead>
          <tbody>${rows}</tbody>
          <tfoot><tr><td colspan="3">รวม 11 ตัว</td><td class="num">${fmtCost(totalCost)}</td><td class="num">${best.total.toFixed(1)}</td></tr></tfoot>
        </table>
      </div>
    </div>`;
  card.querySelectorAll("[data-b11-view]").forEach((btn) =>
    btn.addEventListener("click", () => {
      card.querySelector(".b11-body").dataset.view = btn.dataset.b11View;
      card.querySelectorAll("[data-b11-view]").forEach((b) => {
        b.classList.toggle("is-active", b === btn);
        b.setAttribute("aria-pressed", String(b === btn));
      });
    })
  );
  $("#best11ToSandboxBtn")?.addEventListener("click", loadBest11IntoSandbox);
}

// Phase 3 item 16: map Best 11 onto the user's squad as sandbox swaps.
// Buy XI players not yet owned; sell the lowest-xPts squad player of the same position who is outside the XI.
let best11Latest = null;

async function loadBest11IntoSandbox() {
  try {
    await loadTabModule("transfers"); // sandboxSnapshot / renderSandbox live there
  } catch (err) {
    return showError(err.message);
  }
  const tr = state.transferData;
  if (!best11Latest || !state.teamId || !tr?.squad_table?.length) {
    showError("กรุณาโหลดทีมของคุณก่อน (กรอก Team ID แล้วกดโหลด) จากนั้นค่อยกด Load into Sandbox ครับ");
    return;
  }
  showError("");
  const squad = tr.squad_table;
  const squadIds = new Set(squad.map((p) => Number(p.id)));
  const xiIds = new Set(best11Latest.picked.map((p) => Number(p.id)));
  const incoming = best11Latest.picked
    .filter((p) => !squadIds.has(Number(p.id)))
    .sort((a, b) => Number(b.next_gw_xpts || 0) - Number(a.next_gw_xpts || 0));
  if (!incoming.length) {
    showQuickToast("ทีมของคุณมีนักเตะใน Best 11 ครบแล้ว ไม่มีดีลให้โหลด");
    return;
  }
  const outPool = squad.filter((p) => !xiIds.has(Number(p.id)));
  const usedOut = new Set();
  const swaps = [];
  let skipped = 0;
  incoming.forEach((inp) => {
    const out = outPool
      .filter((p) => Number(p.pos) === Number(inp.pos) && !usedOut.has(Number(p.id)))
      .sort((a, b) => Number(a.horizon_xpts || 0) - Number(b.horizon_xpts || 0))[0];
    if (!out) {
      skipped++;
      return;
    }
    usedOut.add(Number(out.id));
    swaps.push({ out_id: Number(out.id), in_id: Number(inp.id) });
  });
  if (!swaps.length) {
    showQuickToast("ไม่มีนักเตะในตำแหน่งเดียวกันให้ขายออกได้");
    return;
  }
  // Never hand the sandbox an illegal plan: repair budget / 3-per-club before rendering.
  let finalSwaps = swaps;
  let autoNote = "";
  if (!sandboxSnapshot(swaps).valid) {
    const fixed = repairSandboxSwaps(swaps);
    if (fixed.swaps.length) {
      finalSwaps = fixed.swaps;
      const n = fixed.replaced + fixed.dropped;
      autoNote = ` • ปรับให้ถูกกติกาอัตโนมัติ ${n} จุด${fixed.valid ? "" : " (ยังต้องเลือกเองบางจุด)"}`;
    }
  }
  state.sandboxOutIds = finalSwaps.map((s) => s.out_id);
  state.sandboxSwaps = finalSwaps;
  activateSubTab("data-tr-sub", "sandbox", "tr-sub-");
  switchToTab("transfers");
  renderSandbox();
  $("#sandboxBanner")?.scrollIntoView({ behavior: "smooth", block: "center" });
  showQuickToast(`โหลด ${finalSwaps.length} ดีลเข้า Sandbox แล้ว${skipped ? ` (ข้าม ${skipped} คนที่ไม่มีตำแหน่งให้ขาย)` : ""}${autoNote}`);
}

// #13 Form vs Fixture: 4-quadrant SVG. X = fixture ease (5 = easiest), Y = xPts (GW ถัดไป)
function fixtureEaseByTeam(fixturesData, horizon) {
  const ease = new Map();
  (fixturesData?.teams || []).forEach((t) => {
    const cells = (t.cells || []).slice(0, horizon);
    if (!cells.length) return;
    const avgFdr = cells.reduce((s, c) => s + (c.is_blank ? 5 : Number(c.overall_fdr ?? 3)), 0) / cells.length;
    ease.set(Number(t.team_id ?? t.id), 6 - avgFdr);
  });
  return ease;
}

// Form vs Fixture 4-Quadrant Matrix (lazy-loaded from static/tabs/formmatrix.js)
function renderFormFixtureMatrix() {
  if (!$("#formFixtureCard")) return;
  loadTabModule("formmatrix").then((m) => m.render()).catch(() => {});
}

let captainMatrixFixturesRequested = false;

function _pctOf(v) {
  if (v == null || Number.isNaN(Number(v))) return "–";
  const n = Number(v);
  return `${Math.round(n <= 1 ? n * 100 : n)}%`;
}

function renderXiReadinessBar(lu) {
  const bar = $("#xiReadinessBar");
  if (!bar) return;
  const starters = lu?.starters || [];
  if (!starters.length) {
    bar.classList.add("hidden");
    return;
  }
  const activeCount = starters.reduce((sum, p) => {
    if (p.p_none != null) return sum + Math.max(0, 1 - Number(p.p_none));
    return sum + (Number(p.xmins || 0) >= 45 ? 1 : 0);
  }, 0);
  const rotCount = starters.filter((p) => p.p_60 != null && Number(p.p_60) < 0.75).length;
  const haulCount = starters.filter((p) => Number(p.range?.p_ge10 || 0) >= 15).length;

  const pills = [
    `<span class="cp-pill" title="จำนวน 11 ตัวจริงที่คาดว่าจะลงเล่น">พร้อมลง <strong>${activeCount.toFixed(1)}/11</strong></span>`,
  ];
  if (rotCount > 0) {
    pills.push(`<span class="cp-pill cp-pill-warn" title="โอกาสลง 60+ นาที ต่ำกว่า 75%">⚠️ เสี่ยงโรเตชัน ${rotCount} คน</span>`);
  }
  pills.push(`<span class="cp-pill" title="ตัวจริงที่มีโอกาสทำ 10+ แต้ม ≥ 15%">🚀 ลุ้น 10+ แต้ม ${haulCount} คน</span>`);
  const sf = lu?.score_forecast;
  if (sf && sf.p10 != null && sf.p90 != null) {
    pills.push(
      `<span class="cp-pill" title="จำลอง Exact PMF Convolution ของ 11 ตัวจริง + กัปตัน • ค่ากลาง P50 = ${Math.round(Number(sf.p50 || sf.mean))} แต้ม">📊 ช่วงแต้ม <strong>${Math.round(Number(sf.p10))}–${Math.round(Number(sf.p90))}</strong></span>`
    );
    pills.push(
      `<span class="cp-pill" title="โอกาสทำ 80+ แต้ม: ${Number(sf.p_80plus || 0).toFixed(1)}%">🎯 60+ <strong>${Math.round(Number(sf.p_60plus || 0))}%</strong></span>`
    );
  }
  bar.innerHTML = pills.join("");
  bar.classList.remove("hidden");
}

// Feature #2: My Squad Injury News Banner on pitch & transfers tabs
let _squadNewsCache = null;
async function loadSquadInjuryNewsBanner(teamData) {
  const hosts = [$("#pitchSquadNewsBanner"), $("#trSquadNewsBanner")].filter(Boolean);
  if (!hosts.length) return;
  const squad = [...(teamData?.lineup?.starters || []), ...(teamData?.lineup?.bench || [])];
  if (!squad.length) {
    hosts.forEach((h) => h.classList.add("hidden"));
    return;
  }
  try {
    const res = await (typeof cachedApiGet === "function" ? cachedApiGet("/api/live-injury-news", 5 * 60 * 1000) : apiGet("/api/live-injury-news"));
    if (state.teamData !== teamData) return;
    _squadNewsCache = res;
    const items = Array.isArray(res?.items) ? res.items : [];
    const squadIds = new Set(squad.map((p) => Number(p.id)));
    const squadNames = new Set(squad.map((p) => `${String(p.web_name || "").toLowerCase()}|${String(p.team_short || "").toUpperCase()}`));
    const hits = items.filter((it) => {
      if (it.player_id != null && squadIds.has(Number(it.player_id))) return true;
      const key = `${String(it.web_name || "").toLowerCase()}|${String(it.team_short || "").toUpperCase()}`;
      return squadNames.has(key);
    }).slice(0, 4);

    if (!hits.length) {
      hosts.forEach((h) => h.classList.add("hidden"));
      return;
    }
    const sigLabels = {
      RULED_OUT: { label: "🚫 หมดสิทธิ์ลง", warn: true },
      MAJOR_DOUBT: { label: "🟠 เสี่ยงสูง", warn: true },
      LATE_FITNESS_TEST: { label: "🟡 เช็กฟิต", warn: false },
      INDIVIDUAL_TRAINING: { label: "🔵 ซ้อมแยก", warn: false },
      FULL_TRAINING: { label: "🟢 ซ้อมเต็ม", warn: false },
      CONFIRMED_FIT: { label: "✅ ฟิตพร้อมลง", warn: false },
    };
    const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
    const html = `
      <div class="snb-head">
        <strong>🚨 ข่าวความพร้อมนักเตะในทีมคุณ (${hits.length})</strong>
        <button type="button" class="snb-link" data-switch-tab="injuries">ดูข่าวทั้งหมด ›</button>
      </div>
      <div class="snb-list">
        ${hits.map((it) => {
          const sig = sigLabels[it.signal] || { label: "📰 อัปเดต", warn: false };
          const conflict = it.conflict_with_fpl_api ? ` <span class="cp-pill cp-pill-warn">⚠️ ขัดธง FPL</span>` : "";
          const safeUrl = /^https?:\/\//i.test(String(it.url || "")) ? it.url : "";
          const title = safeUrl
            ? `<a href="${esc(safeUrl)}" target="_blank" rel="noopener noreferrer" class="snb-title">${esc(it.title || "")} ↗</a>`
            : `<span class="snb-title">${esc(it.title || "")}</span>`;
          return `<div class="snb-item">
            <div class="snb-meta">
              <strong>${esc(it.web_name || "")}</strong> <span class="muted">(${esc(it.team_short || "")})</span>
              <span class="cp-pill${sig.warn ? " cp-pill-warn" : ""}">${sig.label}</span>${conflict}
            </div>
            ${title}
          </div>`;
        }).join("")}
      </div>`;
    hosts.forEach((h) => {
      h.innerHTML = html;
      h.classList.remove("hidden");
    });
  } catch {
    hosts.forEach((h) => h.classList.add("hidden"));
  }
}

function renderCaptainCompareStrip(lu) {
  const box = $("#captainCompareStrip");
  if (!box) return;
  const top3 = [...(lu?.starters || [])]
    .sort((a, b) => Number(b.xpts || 0) - Number(a.xpts || 0))
    .slice(0, 3);
  if (top3.length < 2) {
    box.classList.add("hidden");
    return;
  }
  const firstXpts = Number(top3[0].xpts || 0);
  const eligibleExplosive = top3.filter(
    (p) => firstXpts - Number(p.xpts || 0) <= 0.8 && p.range?.p_ge10 != null && Number(p.range.p_ge10) >= 15
  );
  const maxP10 = eligibleExplosive.length ? Math.max(...eligibleExplosive.map((p) => Number(p.range.p_ge10))) : -1;

  const rowsHtml = top3
    .map((p, idx) => {
      const xp = Number(p.xpts || 0);
      const rg = p.range;
      const p60 = p.p_60 != null ? Number(p.p_60) : null;
      const p10 = rg?.p_ge10 != null ? Number(rg.p_ge10) : null;
      const pBlank = rg?.p_blank != null ? Number(rg.p_blank) : null;
      const eo = Number(p.selected_by_percent || 0);
      const badges = [];
      if (idx === 0 && (p60 == null || p60 >= 0.8) && (pBlank == null || pBlank <= 35)) {
        badges.push(`<span class="cp-act cp-act-play">Safe Captain</span>`);
      }
      if (maxP10 >= 0 && firstXpts - xp <= 0.8 && p10 === maxP10) {
        badges.push(`<span class="cp-pill" title="ตัวเลือกลุ้นแต้มระเบิด 10+ สำหรับโหมดไล่แซง (xPts gap ≤ 0.8, P(10+) ≥ 15% — ค่าเฉลี่ยยังต่ำกว่า Safe Captain)">Explosive</span>`);
      }
      if (firstXpts - xp <= 1.0 && eo < 15 && p10 != null && p10 >= 15) {
        badges.push(`<span class="cp-pill" title="TSB% (สัดส่วนถือครองรวม) ${eo.toFixed(1)}% (&lt; 15%) • โอกาส 10+ ≥ 15%">Differential</span>`);
      }
      if (p60 != null && p60 < 0.75) {
        badges.push(`<span class="cp-pill cp-pill-warn">⚠️ เสี่ยงโรเตชัน</span>`);
      }
      const rangeStr = rg ? `${Number(rg.p10).toFixed(1)}–${Number(rg.p90).toFixed(1)}` : "–";
      return `<tr>
        <td><strong>${escHtml(p.web_name)}</strong>${badges.length ? `<div class="cap-cmp-badges">${badges.join("")}</div>` : ""}</td>
        <td class="num"><strong>${xp.toFixed(1)}</strong></td>
        <td class="num">${rangeStr}</td>
        <td class="num">${p10 != null ? _pctOf(p10) : "–"}</td>
        <td class="num">${p60 != null ? _pctOf(p60) : "–"}</td>
      </tr>`;
    })
    .join("");

  const gap = (firstXpts - Number(top3[1].xpts || 0)).toFixed(2);
  box.innerHTML = `
    <div style="overflow-x:auto;">
      <table class="cap-cmp-table">
        <thead><tr><th>ผู้ท้าชิง Top 3</th><th class="num">xPts</th><th class="num">P10–P90</th><th class="num">P(10+)</th><th class="num">60m+</th></tr></thead>
        <tbody>${rowsHtml}</tbody>
      </table>
    </div>
    <div class="cap-cmp-summary">ช่องว่างอันดับ 1 กับ 2: <strong>+${gap} xPts</strong> (${escHtml(top3[0].web_name)} นำ ${escHtml(top3[1].web_name)})</div>`;
  box.classList.remove("hidden");
}

// FPL Review: opponent short name (uppercase home, lowercase away)
function fplrOppShort(fx) {
  if (!fx || fx.is_blank || fx.label === "BLANK") return "—";
  const opp = fx.opponent_short || String(fx.label || "").replace(/\s*\((H|A)\)\s*/g, "").trim();
  if (!opp) return "—";
  const isHome = fx.is_home ?? String(fx.label || "").includes("(H)");
  return isHome ? opp.toUpperCase() : opp.toLowerCase();
}

// FPL Review: compact availability icon for the card badge cluster
function fplrAvailIcon(p) {
  const av = availabilityIndex?.get(Number(p.id));
  const status = String(av?.status ?? p.status ?? "a");
  const chance = Number(av?.chance_of_playing ?? 100);
  const yc = Number(av?.yellow_cards ?? 0);
  if (status === "s") return `<span class="fplr-badge fplr-inj" title="ถูกแบน">🚫</span>`;
  if (status === "i" || status === "u" || status === "n" || chance === 0) return `<span class="fplr-badge fplr-inj" title="ไม่พร้อมลงเล่น">🔴</span>`;
  if (yc === 4 || yc === 9) return `<span class="fplr-badge fplr-yc" title="อีก 1 ใบเหลืองจะโดนแบน">🟨</span>`;
  if (chance > 0 && chance < 100) return `<span class="fplr-badge fplr-doubt" title="โอกาสลงเล่น ${chance}%">🟡</span>`;
  return "";
}

// FPL Review: total XI xPts across the next 4 GWs (captain multiplied each GW)
function fplrFourGwXpts(lu) {
  const starters = lu?.starters || [];
  if (!starters.length) return 0;
  const capMult = Number(starters.find((p) => p.is_captain)?.multiplier) === 3 ? 3 : 2;
  const gwX = (p, k) => (k === 0 ? Number(p.xpts || 0) : estGwXpts(p, k));
  let total = 0;
  for (let k = 0; k <= 3; k++) {
    total += starters.reduce((s, p) => s + gwX(p, k) * (p.is_captain ? capMult : 1), 0);
  }
  return total;
}

function renderPitchTab(data) {
  syncOverviewWeights();
  $("#pitchEmptyState").classList.add("hidden");
  $("#pitchContent").classList.remove("hidden");
  ensureAvailabilityIndex(); // one-time /api/injuries load; re-renders this tab when ready

  const lu = effectivePitchLineup(data.lineup);
  renderFormationSwitcher(data.lineup, lu);
  $("#pitchSavedTag")?.classList.toggle("hidden", !(state.savedSquadTid && state.savedSquadTid === Number(state.teamId)));
  $("#readinessScore").textContent = `พร้อม ${data.readiness_score}/10`;
  $("#pitchSub").textContent = `ลง ${data.playable_starters}/11 • สำรอง ${lu.bench_xpts.toFixed(1)}`;
  $("#totalXiXpts").textContent = lu.starting_xpts_with_captain.toFixed(1);

  // FPL Review KPIs: money in the bank, free transfers, and 4-GW projected total
  const mgr = data.manager || {};
  const itbEl = $("#fplrItb");
  if (itbEl) itbEl.textContent = fmtCost(mgr.bank ?? mgr.entry_bank ?? 0);
  const ftEl = $("#fplrFt");
  if (ftEl) {
    const ftVal = Number(mgr.free_transfers ?? mgr.available_ft ?? mgr.inferred_ft ?? 1);
    ftEl.textContent = `${ftVal}/5`;
    ftEl.classList.toggle("is-multi", ftVal >= 2);
  }
  const totalXEl = $("#fplrTotalXpts");
  if (totalXEl) totalXEl.textContent = fplrFourGwXpts(lu).toFixed(1);

  const gradeBanner = $("#teamGradeBanner");
  if (gradeBanner) {
    const xpts = Number(lu.starting_xpts_with_captain || 0);
    const rd = Number(data.readiness?.score ?? 8);
    const grade = xpts >= 65 && rd >= 9 ? "A+" : xpts >= 58 ? "A" : xpts >= 50 ? "B+" : xpts >= 43 ? "B" : "C";
    const roast =
      grade === "A+"
        ? "🔥 ทีมโหดระดับท็อป 10k! พร้อมลุยเต็มสูบ"
        : grade === "A"
        ? "💪 ทีมสมดุลดีมาก มีลุ้นแต้มพุ่งสัปดาห์นี้"
        : grade === "B+"
        ? "👍 ทีมโอเคเลย แต่ลองเช็กกัปตันหรือตัวสำรองอีกนิด"
        : "⚠️ ระวังตัวเจ็บ/โรเตชัน ลองเช็กแผนเปลี่ยนตัวด่วน!";
    gradeBanner.textContent = `เกรด ${grade}`;
    gradeBanner.title = `เกรดทีมสัปดาห์นี้: ${grade} • ${roast}`;
    gradeBanner.classList.remove("hidden");
  }

  renderChipStrategy(data);
  renderChipAdvisor(data);
  renderEoSafety({ ...data, lineup: lu });
  renderSuspensionStrip(data);
  renderPreDeadlineBriefing(data);

  // Bench Boost badge + value is rendered inside renderPitchNodes (follows the GW selector)
  renderXiReadinessBar(lu);
  renderCaptainCompareStrip(lu);
  renderPitchNodes(lu, "pitch");
  renderBiasGrid();
  renderPriceWatch();

  // Captain Picks (clean & concise)
  const cp = lu.captain_picks || {};
  const styles = [
    { key: "safe", badge: "🛡️ เซฟอันดับ" },
    { key: "upside", badge: "🚀 เพดานแต้มสูง" },
    { key: "differential", badge: "🎯 ตัวฉีก" },
  ];
  $("#captainCards").innerHTML = styles
    .filter((s) => cp[s.key])
    .map((s) => {
      const c = cp[s.key];
      const eo = Number(c.selected_by_percent || 0);
      const risk = eo >= 30 ? "🛡️ ความเสี่ยงต่ำ" : eo >= 12 ? "⚖️ สมดุล" : "🔥 เสี่ยงสูง/ตัวฉีก";
      return `
        <div class="cap-card">
          <div>
            <span class="cap-tag-label">${s.badge} • <span class="muted" style="font-weight:600;">${risk}</span></span>
            <div><strong>${escHtml(c.web_name)}</strong> <span class="muted">${escHtml(c.team_short)} • ${c.fixture} • ถือ ${c.selected_by_percent}%</span></div>
            ${xptsRangeHtml(c.range, true)}
          </div>
          <div class="node-xpts" style="font-size:15px">${c.xpts.toFixed(1)}</div>
        </div>`;
    })
    .join("");
  $("#captainCards").insertAdjacentHTML("beforeend", captainRiskChartHtml(lu));
  renderCaptainH2hMatrix(lu);

  const cmBox = $("#captainMatrixBox");
  if (cmBox) {
    if (!state.fixturesData && !captainMatrixFixturesRequested) {
      captainMatrixFixturesRequested = true;
      ensureFixturesLoaded().then(() => {
        if (state.teamData?.lineup) renderPitchTab(state.teamData);
      });
    }
    // Per-GW captain ranking from my whole squad: top 3 by that GW's xPts (blank GW = 0, DGW summed by the model)
    const squad = [...(lu.starters || []), ...(lu.bench || [])].filter((p) => !OUT_STATUSES.has(String(p.status)));
    const nextGw = Number(lu.gw || state.overview?.gw_ctx?.next_gw || 1);
    const gwList = [0, 1, 2, 3, 4].map((i) => nextGw + i);
    const fxFor = (p, gw) => {
      const fx = (p.upcoming_fixtures || []).filter((f) => Number(f.gw) === gw);
      if (!fx.length) return { label: "ไม่มีแข่ง", cls: "fdr-blank" };
      return { label: fx.map((f) => f.label).join(" + "), cls: fdrClass(fx[0].fdr, fx[0].is_blank), dbl: fx.some((f) => f.is_double) || fx.length > 1 };
    };
    const ranks = gwList.map((gw) =>
      squad
        .map((p) => ({ p, x: Number(p.gw_xpts?.[gw] ?? p.gw_xpts?.[String(gw)] ?? 0) }))
        .filter((r) => r.x > 0)
        .sort((a, b) => b.x - a.x)
        .slice(0, 3)
    );
    // How many of the 5 GWs each player tops: the "set-and-forget" captain
    const topCount = new Map();
    ranks.forEach((r) => r[0] && topCount.set(r[0].p.id, (topCount.get(r[0].p.id) || 0) + 1));
    const [bestId, bestN] = [...topCount.entries()].sort((a, b) => b[1] - a[1])[0] || [];
    const bestName = squad.find((p) => p.id === bestId)?.web_name;
    const medal = ["🥇", "🥈", "🥉"];
    cmBox.innerHTML = `
      <div class="cmx-head">
        <div class="cmx-title">🎯 Captain Matrix • ใครน่ากัปตันที่สุดแต่ละวีค</div>
        ${bestName ? `<div class="cmx-sub">กัปตันยืนพื้น: <strong>${bestName}</strong> (อันดับ 1 ใน ${bestN}/5 วีค)</div>` : ""}
      </div>
      <div class="cmx-grid">
        ${gwList
          .map((gw, gi) => {
            const r = ranks[gi];
            const lead = r[0] && r[1] ? r[0].x - r[1].x : 0;
            return `
          <div class="cmx-col${gi === 0 ? " is-next" : ""}">
            <div class="cmx-gw">GW${gw}${gi === 0 ? " <span>ถัดไป</span>" : ""}</div>
            ${
              r.length
                ? r
                    .map((c, k) => {
                      const fx = fxFor(c.p, gw);
                      return `
              <div class="cmx-pick${k === 0 ? " is-top" : ""}">
                <div class="cmx-name">${medal[k]} <strong>${escHtml(c.p.web_name)}</strong></div>
                <div class="cmx-meta"><span class="node-fx ${fx.cls}">${fx.label}</span>${fx.dbl ? ' <b class="cmx-dgw">DGW</b>' : ""}</div>
                <div class="cmx-x">${c.x.toFixed(1)} <small>xPts • C ${(c.x * 2).toFixed(1)}</small></div>
              </div>`;
                    })
                    .join("")
                : `<div class="muted" style="font-size:11px;">ไม่มีข้อมูล</div>`
            }
            ${r[1] ? `<div class="cmx-lead">${lead < 0.3 ? "⚖️ สูสี" : `นำ +${lead.toFixed(1)}`}</div>` : ""}
            ${(() => {
              const outs = (lu.captain_outsiders?.[gw] || lu.captain_outsiders?.[String(gw)] || []).slice(0, 2);
              if (!outs.length) return "";
              const myTop = r[0]?.x || 0;
              return `<div class="cmx-out"><div class="cmx-out-h">🔭 นอกทีมคุณ</div>${outs
                .map((o) => {
                  const diff = o.xpts - myTop;
                  return `<div class="cmx-out-row" title="${escHtml(o.team_short)} • ถือ ${o.eo}%"><span><strong>${escHtml(o.web_name)}</strong> <span class="node-fx ${fdrClass(o.fdr, o.fx === "ไม่มีแข่ง")}">${o.fx}</span>${o.dbl ? ' <b class="cmx-dgw">DGW</b>' : ""}</span><span class="cmx-out-x">${o.xpts.toFixed(1)}${
                    myTop && diff > 0.05 ? ` <em class="up">+${diff.toFixed(1)}</em>` : ""
                  }</span></div>`;
                })
                .join("")}</div>`;
            })()}
          </div>`;
          })
          .join("")}
      </div>
      <div class="muted cmx-foot">อันดับจาก 15 คนในทีมคุณ • 🔭 = ตัวเลือกดีสุดที่ไม่มีในทีม (+ = มากกว่ากัปตันอันดับ 1 ของคุณ) • xPts ต่อวีคจากโมเดล • C = แต้มเมื่อเป็นกัปตัน (×2) • "สูสี" = ห่างอันดับ 2 ไม่ถึง 0.3</div>`;
  }
  renderCaptaincyPoll();

  const tgList = $("#templateGapList");
  if (tgList && (state.playersIndex?.length || state.overview?.players_index)) {
    const pool = (state.playersIndex && state.playersIndex.length ? state.playersIndex : state.overview?.players_index) || [];
    const squadArr = Array.isArray(data.squad) && data.squad.length ? data.squad : [...(data.lineup?.starters || []), ...(data.lineup?.bench || [])];
    const myIds = new Set(squadArr.map((s) => Number(s.id)));
    const gaps = pool
      .filter((p) => Number(p.selected_by_percent || 0) >= 30 && !myIds.has(Number(p.id)))
      .slice(0, 4);
    tgList.innerHTML = gaps.length
      ? gaps.map((p) => `<span style="display:inline-block;margin:2px 6px 2px 0;padding:2px 8px;border-radius:99px;background:#fff;border:1px solid var(--border);">⚠️ <strong>${escHtml(p.web_name)}</strong> (${p.selected_by_percent}%)</span>`).join("")
      : `<span style="color:#059669;font-weight:700;">✅ ทีมคุณมีตัว Template หลักครบแล้ว</span>`;
  }

  // Actionable Alerts (filter out minor info noise)
  const importantAlerts = (data.alerts || []).filter(
    (a) => a.type !== "info" || !a.title.includes("กำไรที่ล็อก")
  );
  const alertsEl = $("#teamAlertsList");
  if (importantAlerts.length === 0) {
    alertsEl.innerHTML = `<div class="alert-item"><strong>✅ 11 ตัวจริงพร้อมสมบูรณ์</strong>ไม่มีนักเตะเจ็บหรือติดโทษแบนในชุดหลัก</div>`;
  } else {
    alertsEl.innerHTML = importantAlerts
      .map((a) => `<div class="alert-item ${a.type || "info"}"><strong>${a.title}</strong><span>${a.detail}</span></div>`)
      .join("");
  }

  // P0.1 Smart Manager summary card (compact, never blocks the pitch render).
  renderSmartManagerCard();

  // P1. Weekly Decision Card — top of My Team tab
  renderWeeklyDecisionCard(data);
}

function renderPitchNodes(lu, prefix) {
  hideXptsPop(); // hovered node is about to be replaced; no mouseout will fire for it
  const rows = { 1: [], 2: [], 3: [], 4: [] };
  (lu.starters || []).forEach((p) => rows[p.pos]?.push(p));
  const nameCounts = {};
  [...(lu.starters || []), ...(lu.bench || [])].forEach((p) => {
    const nm = p.web_name || "";
    nameCounts[nm] = (nameCounts[nm] || 0) + 1;
  });

  const gwOffset = prefix === "pitch" ? Number(state.pitchGwOffset || 0) : 0;
  const nextGw = Number(state.overview?.gw_ctx?.next_gw || state.teamData?.gw_ctx?.next_gw || 1);
  const gwSel = $("#pitchGwSelect");
  if (prefix === "pitch" && gwSel && nextGw) {
    if (!gwSel.options.length || Number(gwSel.dataset.baseGw || 0) !== nextGw) {
      gwSel.dataset.baseGw = String(nextGw);
      gwSel.innerHTML = Array.from({ length: Math.max(1, 38 - nextGw + 1) }, (_, i) => `<option value="${i}">GW${nextGw + i}</option>`).join("");
    }
    gwSel.value = String(gwOffset);
  }

  // FPL Review: horizontal GW pills + 4-GW projected total (pitch tab only)
  if (prefix === "pitch") {
    const tabs = $("#fplrGwTabs");
    if (tabs) {
      const maxTabs = Math.min(3, Math.max(0, 38 - nextGw));
      tabs.innerHTML = Array.from({ length: maxTabs + 1 }, (_, i) =>
        `<button type="button" class="fplr-gw-pill${i === gwOffset ? " is-active" : ""}" data-gw-offset="${i}" role="tab" aria-selected="${i === gwOffset}">GW${nextGw + i}</button>`
      ).join("");
      if (!tabs.dataset.bound) {
        tabs.dataset.bound = "1";
        tabs.addEventListener("click", (e) => {
          const btn = e.target.closest("[data-gw-offset]");
          if (!btn) return;
          state.pitchGwOffset = Number(btn.dataset.gwOffset || 0);
          if (state.teamData?.lineup) renderPitchNodes(effectivePitchLineup(state.teamData.lineup), "pitch");
        });
      }
    }
    const totalXEl = $("#fplrTotalXpts");
    if (totalXEl) totalXEl.textContent = fplrFourGwXpts(lu).toFixed(1);
  }

  const statMode = $("#pitchStatSelect")?.value || "xpts";
  const formById = new Map(((state.playersIndex && state.playersIndex.length ? state.playersIndex : state.overview?.players_index) || []).map((x) => [Number(x.id), Number(x.form ?? 0)]));
  const getGwXpts = (p) => (gwOffset === 0 ? Number(p.xpts || 0) : estGwXpts(p, gwOffset));
  if (prefix === "pitch" && $("#totalXiXpts") && gwOffset > 0) {
    const xiSum = (lu.starters || []).reduce((s, p) => s + getGwXpts(p) * (p.is_captain ? 2 : 1), 0);
    $("#totalXiXpts").textContent = xiSum.toFixed(1);
  } else if (prefix === "pitch" && $("#totalXiXpts") && lu.starting_xpts_with_captain !== undefined) {
    $("#totalXiXpts").textContent = Number(lu.starting_xpts_with_captain).toFixed(1);
  }

  const subsPreview = prefix === "pitch" ? autoSubPreview(lu) : new Map();
  const capMult = Number(lu.starters?.find((p) => p.is_captain)?.multiplier) === 3 ? 3 : 2;
  if (gwOffset >= 5 && !state.fixturesData && typeof ensureFixturesLoaded === "function") {
    ensureFixturesLoaded().then(() => {
      if (state.fixturesData && state.teamData?.lineup && Number(state.pitchGwOffset || 0) >= 5) {
        renderPitchNodes(effectivePitchLineup(state.teamData.lineup), prefix);
      }
    });
  }
  const cardHtml = (p, benchRole = "", subFor = "") => {
    nodeCardData.set(`${prefix}:${p.id}`, p);
    const fx = gwOffset === 0 ? (p.fixture || {}) : (playerFixtureAt(p, gwOffset) || { label: "—", fdr: 3, is_blank: false });
    const cardXpts = getGwXpts(p);
    const fdrCls = fdrClass(fx.fdr, fx.is_blank);
    const capBadge = p.is_captain
      ? `<span class="cap-tag">C</span>`
      : p.is_vice_captain
      ? `<span class="cap-tag vc">VC</span>`
      : "";
    const xm = Math.round(Number(p.xmins || 0));
    const xmCls =
      p.status && p.status !== "a"
        ? "xmin-low"
        : xm >= 70
        ? "xmin-high"
        : xm >= 45
        ? "xmin-mid"
        : "xmin-low";
    const statusSuffix = p.status && p.status !== "a" ? (xm === 0 ? " • เจ็บ/แบน" : " • เช็กฟิต") : "";
    const rot = rotationRiskOf(p);
    const lowP60 = p.p_60 != null && Number(p.p_60) < 0.75;
    const rotBadge = rot.risky || lowP60
      ? `<span class="rot-badge" title="${lowP60 ? `เสี่ยงโรเตชัน (โอกาสลง 60+ นาที ${Math.round(Number(p.p_60) * 100)}%)` : `xMin ${rot.xm}' • โอกาสลงเล่น ${rot.chance}%`}">⚠️ โรเตชั่น</span>`
      : "";
    const last3Xg = Number(p.last3_xg ?? p.rolling?.last3_xg ?? 0).toFixed(2);
    const last3Xgi = Number(p.last3_xgi ?? p.rolling?.last3_xgi ?? 0).toFixed(2);
    const formVal = Number(p.form ?? formById.get(Number(p.id)) ?? 0);

    const formTier = p.team_form_tier || "mid";
    const isHome = fx.is_home ?? String(fx.label || "").includes("(H)");
    const venueCls = fx.label && fx.label !== "BLANK" ? (isHome ? "is-home-card" : "is-away-card") : "";
    const venueIcon = fx.label && fx.label !== "BLANK" ? (isHome ? "🏠 " : "✈️ ") : "";
    const wdlStr = p.team_form_wdl || (formTier === "good" ? "WWD" : formTier === "bad" ? "LLD" : "WDL");
    const wdlHtml = wdlStr
      .split("")
      .slice(-3)
      .map((ch) => `<span class="wdl-pill wdl-${ch.toLowerCase()}">${ch}</span>`)
      .join("");
    const eoVal = Number(p.selected_by_percent ?? 0);
    const eoTag = eoVal >= 30 ? `<span title="Shield (EO ${eoVal}%)">🛡️</span>` : eoVal > 0 && eoVal < 10 ? `<span title="Differential (EO ${eoVal}%)">⚔️</span>` : "";
    const spTag = `${p.penalties_order === 1 ? '<span title="Penalty Taker #1">🎯</span>' : ""}${p.direct_freekicks_order === 1 ? '<span title="Free Kick Taker #1">⚡</span>' : ""}`;
    const csVal = Number(p.cs_prob ?? 0);
    const csBadge = p.pos <= 2 && csVal > 0 ? `<span class="muted" style="font-size:9px;font-weight:700;color:#059669;" title="โอกาสคลีนชีต">CS ${Math.round(csVal)}%</span>` : "";
    if (prefix === "pitch") {
      const statHtml =
        statMode === "xg"
          ? `<span class="fplr-stat xg">${last3Xg}/${last3Xgi}</span>`
          : statMode === "form"
          ? `<span class="fplr-stat form ${formVal >= 6 ? "xp-high" : formVal >= 4 ? "xp-mid" : "xp-low"}" title="ฟอร์มจาก FPL API: ${formVal.toFixed(1)}">${formVal.toFixed(1)}</span>`
          : `<span class="fplr-stat ${cardXpts >= 7 ? "xp-high" : cardXpts >= 5 ? "xp-mid" : "xp-low"}">${(p.is_captain && !benchRole ? cardXpts * capMult : cardXpts).toFixed(1)}${p.is_captain && !benchRole ? `<small>×${capMult}</small>` : ""}</span>`;
      const priceBadge =
        p.price_alert === "falling"
          ? '<span class="fplr-badge fplr-price" title="ราคาอาจลงคืนนี้">📉</span>'
          : p.price_alert === "rising"
          ? '<span class="fplr-badge fplr-price" title="ราคาอาจขึ้นคืนนี้">📈</span>'
          : "";
      const rotIcon = rot.risky || lowP60
        ? `<span class="fplr-badge fplr-rot" title="${lowP60 ? `เสี่ยงโรเตชัน (โอกาสลง 60+ นาที ${Math.round(Number(p.p_60) * 100)}%)` : `xMin ${rot.xm}' • โอกาสลงเล่น ${rot.chance}%`}">⚠️</span>`
        : "";
      return `
      <div role="button" tabindex="0" class="player-node fplr-node ${venueCls}${subFor ? " autosub-in" : ""}" data-team-id="${p.team_id}" data-pid="${p.id}" data-prefix="${prefix}" style="cursor:pointer;">
        <div class="fplr-kit-stage">
          <span class="fplr-badges-left">${eoTag}${spTag}${priceBadge}${rotIcon}${fplrAvailIcon(p)}</span>
          <div class="kit-wrap">${renderKitSvg(p.team_short, p.pos)}</div>
          ${p.is_captain ? '<span class="fplr-cap-dot is-c" title="กัปตัน">C</span>' : p.is_vice_captain ? '<span class="fplr-cap-dot is-v" title="รองกัปตัน">V</span>' : ""}
        </div>
        <div class="fplr-plate">
          <div class="fplr-name">${escHtml(nameCounts[p.web_name] > 1 ? `${escHtml(p.web_name)} (${escHtml(p.team_short)})` : p.web_name)}</div>
          ${benchRole ? `<div class="fplr-bench-role">${benchRole}</div>` : ""}
          ${subFor ? `<div class="autosub-badge" title="ประมาณการก่อนแมตช์: ${escHtml(subFor)} มีโอกาสไม่ได้ลงเล่น">🔄 Auto-Sub ลงแทน ${escHtml(subFor)}</div>` : ""}
          <div class="fplr-meta-bar">
            ${statHtml}
            <span class="fplr-opp ${fdrCls}">${fplrOppShort(fx)}</span>
            <span class="fplr-min">${xm}'</span>
          </div>
        </div>
      </div>`;
    }
    return `
      <div role="button" tabindex="0" class="player-node ${venueCls}${subFor ? " autosub-in" : ""}" data-team-id="${p.team_id}" data-pid="${p.id}" data-prefix="${prefix}" style="cursor:pointer;">
        <span class="card-tags card-tags-left">${eoTag}${spTag}</span>
        ${p.price_alert === "falling" ? `<span class="price-flag fall" title="ราคาอาจลงคืนนี้ (คนขายออกเยอะ) — ถ้าจะขาย ขายก่อนเดดไลน์ราคา">📉 ราคาจะลง</span>` : p.price_alert === "rising" ? `<span class="price-flag rise" title="ราคาอาจขึ้นคืนนี้ (คนซื้อเข้าเยอะ) — มูลค่าขายจะเพิ่ม">📈 ราคาจะขึ้น</span>` : ""}
        ${capBadge || rotBadge ? `<span class="card-tags card-tags-right">${rotBadge}${capBadge}</span>` : ""}
        <div class="kit-row">
          <div class="kit-wrap">${renderKitSvg(p.team_short, p.pos)}</div>
        </div>
        <div class="fplr-plate">
          <div class="node-name">${escHtml(nameCounts[p.web_name] > 1 ? `${escHtml(p.web_name)} (${escHtml(p.team_short)})` : p.web_name)}</div>
          ${benchRole ? `<div class="muted" style="font-size:11px;font-weight:700;color:var(--text-2);text-align:center;">${benchRole}</div>` : ""}
          ${subFor ? `<div class="autosub-badge" title="ประมาณการก่อนแมตช์: ${escHtml(subFor)} มีโอกาสไม่ได้ลงเล่น">🔄 Auto-Sub ลงแทน ${escHtml(subFor)}</div>` : ""}
          <div class="node-footer" style="flex-direction:column;align-items:center;gap:3px;">
            <span class="node-fx ${fdrCls}">${venueIcon}${fx.label || "-"}</span>
            ${prefix === "creator" && p.live_pts != null
              ? (() => {
                  const lPts = Number(p.live_pts);
                  const lMult = !benchRole && Number(p.live_mult || 0) > 1 ? Number(p.live_mult) : 1;
                  const shownPts = lPts * lMult;
                  return lMult > 1
                    ? `<span class="node-xpts node-xpts-cap" title="แต้ม GW ล่าสุด: ${lPts} × ${lMult}">${shownPts} แต้ม <small>(×${lMult})</small></span>`
                    : `<span class="node-xpts" title="แต้ม GW ล่าสุด">${shownPts} แต้ม</span>`;
                })()
              : (statMode === "xg" ? `<span class="node-xpts" style="font-size:11px;">${last3Xg}/${last3Xgi}</span>` : statMode === "form" ? `<span class="node-xpts" title="ฟอร์มจาก FPL API">${formVal.toFixed(1)}</span>` : (p.is_captain && !benchRole ? `<span class="node-xpts node-xpts-cap" title="กัปตัน: ${cardXpts.toFixed(1)} × ${capMult}">${(cardXpts * capMult).toFixed(1)} <small>(×${capMult})</small></span>` : `<span class="node-xpts">${cardXpts.toFixed(1)}</span>`))}
          </div>
        </div>
      </div>`;
  };

  $(`#${prefix}RowGK`).innerHTML = rows[1].map((p) => cardHtml(p)).join("");
  $(`#${prefix}RowDEF`).innerHTML = rows[2].map((p) => cardHtml(p)).join("");
  $(`#${prefix}RowMID`).innerHTML = rows[3].map((p) => cardHtml(p)).join("");
  $(`#${prefix}RowFWD`).innerHTML = rows[4].map((p) => cardHtml(p)).join("");
  let outIdx = 0;
  $(`#${prefix}Bench`).innerHTML = (lu.bench || [])
    .map((p) => {
      const role = p.pos === 1 ? "GK สำรอง" : `สำรอง #${++outIdx}`;
      return cardHtml(p, role, subsPreview.get(p.id) || "");
    })
    .join("");

  if (prefix === "pitch") renderBenchBoost(lu, getGwXpts, gwOffset);
  if (prefix === "pitch") renderBenchWhy(lu, getGwXpts, gwOffset);
}

/* ---- Pitch lineup edits: legal swaps, armbands ---- */
const LINEUP_MIN = { 1: 1, 2: 3, 3: 2, 4: 1 };
const LINEUP_MAX = { 1: 1, 2: 5, 3: 5, 4: 3 };

function recalcLineupTotals(lu) {
  const base = lu.starters.reduce((sum, s) => sum + Number(s.xpts || 0), 0);
  const cap = lu.starters.find((s) => s.is_captain);
  lu.starting_xpts_with_captain = base + (cap ? Number(cap.xpts || 0) : 0);
  saveLocalLineup();
}

// Partners the player can legally swap with (keeps 1 GK, DEF 3-5, MID 2-5, FWD 1-3), lowest xPts first
function legalSwapPartners(pid) {
  const lu = state.teamData?.lineup;
  if (!lu?.starters || !lu?.bench) return [];
  const inXI = lu.starters.some((s) => Number(s.id) === pid);
  const me = (inXI ? lu.starters : lu.bench).find((x) => Number(x.id) === pid);
  if (!me) return [];
  const count = {};
  lu.starters.forEach((s) => (count[s.pos] = (count[s.pos] || 0) + 1));
  const ok = (outP, inP) => {
    const c = { ...count };
    c[outP.pos] = (c[outP.pos] || 0) - 1;
    c[inP.pos] = (c[inP.pos] || 0) + 1;
    return [1, 2, 3, 4].every((k) => (c[k] || 0) >= LINEUP_MIN[k] && (c[k] || 0) <= LINEUP_MAX[k]);
  };
  const pool = inXI ? lu.bench : lu.starters;
  return pool
    .filter((o) => (inXI ? ok(me, o) : ok(o, me)))
    .sort((a, b) => Number(a.xpts || 0) - Number(b.xpts || 0));
}

function applyLineupSwap(pid, otherId) {
  const lu = state.teamData?.lineup;
  if (!lu?.starters || !lu?.bench) return;
  let sIdx = lu.starters.findIndex((s) => Number(s.id) === pid);
  let bIdx = lu.bench.findIndex((b) => Number(b.id) === otherId);
  if (sIdx < 0) {
    sIdx = lu.starters.findIndex((s) => Number(s.id) === otherId);
    bIdx = lu.bench.findIndex((b) => Number(b.id) === pid);
  }
  if (sIdx < 0 || bIdx < 0) return;
  const out = lu.starters[sIdx];
  const inn = lu.bench[bIdx];
  // armbands follow the slot: the player coming in takes over C / VC
  inn.is_captain = !!out.is_captain;
  inn.is_vice_captain = !!out.is_vice_captain;
  if (out.is_vice_captain) lu.vice_captain_id = Number(inn.id);
  out.is_captain = false;
  out.is_vice_captain = false;
  lu.starters[sIdx] = inn;
  lu.bench[bIdx] = out;
  recalcLineupTotals(lu);
}

// Best legal XI from the 15 by xPts: best GK, formation minimums, then the top remaining outfielders
// within the maximums (greedy is optimal for these box constraints). C = top xPts, VC = second.
function autoPickLineup() {
  const lu = state.teamData?.lineup;
  if (!lu?.starters || !lu?.bench) return false;
  const all = [...lu.starters, ...lu.bench];
  const xp = (p) => Number(p.xpts || 0);
  const byXp = (a, b) => xp(b) - xp(a);
  const gks = all.filter((p) => Number(p.pos) === 1).sort(byXp);
  if (!gks.length) return false;
  const xi = [gks[0]];
  const count = { 1: 1, 2: 0, 3: 0, 4: 0 };
  const outf = all.filter((p) => Number(p.pos) !== 1).sort(byXp);
  for (const pos of [2, 3, 4]) {
    outf.filter((p) => Number(p.pos) === pos).slice(0, LINEUP_MIN[pos]).forEach((p) => {
      xi.push(p);
      count[pos] += 1;
    });
  }
  for (const p of outf) {
    if (xi.length >= 11) break;
    if (xi.includes(p) || count[p.pos] >= LINEUP_MAX[p.pos]) continue;
    xi.push(p);
    count[p.pos] += 1;
  }
  const bench = all.filter((p) => !xi.includes(p));
  const benchGk = bench.filter((p) => Number(p.pos) === 1);
  const benchOut = bench.filter((p) => Number(p.pos) !== 1).sort(byXp); // bench order = autosub priority
  all.forEach((p) => {
    p.is_captain = false;
    p.is_vice_captain = false;
  });
  const order = [...xi].sort((a, b) => Number(a.pos) - Number(b.pos));
  const ranked = [...xi].sort(byXp);
  if (ranked[0]) ranked[0].is_captain = true;
  if (ranked[1]) {
    ranked[1].is_vice_captain = true;
    lu.vice_captain_id = Number(ranked[1].id);
  }
  lu.starters = order;
  lu.bench = [...benchGk, ...benchOut];
  recalcLineupTotals(lu);
  return true;
}

// Points spread from the model (P10-P90 = 8 in 10 GWs land in this range), next GW only
// Feature 3: captain risk chart - each option's captained (x2) points range P10-P90 on one scale
function renderCaptainH2hMatrix(lu) {
  const box = $("#captainH2hBox");
  if (!box) return;
  const h2h = lu?.captain_h2h;
  const cands = Array.isArray(h2h?.candidates) ? h2h.candidates : [];
  const matrix = Array.isArray(h2h?.matrix) ? h2h.matrix : [];
  if (cands.length < 2 || !matrix.length) {
    box.classList.add("hidden");
    box.innerHTML = "";
    return;
  }
  const primaryId = Number(h2h.template_id || cands[0].id);
  const rows = cands
    .filter((c) => c.id !== primaryId)
    .map((c) => {
      const m = matrix.find((x) => x.a_id === c.id && x.b_id === primaryId);
      if (!m) return "";
      const evSign = m.ev_diff >= 0 ? "+" : "";
      const evCls = m.ev_diff >= 0 ? "gain-pos" : "gain-neg";
      return `
        <div class="cap-h2h-row">
          <div class="cap-h2h-head">
            <span><strong>${escHtml(c.web_name)}</strong> <span class="muted">vs ${m.b_name} (EO ${m.b_eo}%)</span></span>
            <span class="cap-h2h-ev ${evCls}">${evSign}${Number(m.ev_diff).toFixed(2)} pts</span>
          </div>
          <div class="cap-h2h-bar" role="img" aria-label="โอกาสชนะ ${m.p_win}% เสมอ ${m.p_draw}% แพ้ ${m.p_loss}%">
            <span class="seg-win" style="width:${m.p_win}%"></span>
            <span class="seg-draw" style="width:${m.p_draw}%"></span>
            <span class="seg-loss" style="width:${m.p_loss}%"></span>
          </div>
          <div class="cap-h2h-meta">
            <span class="gain-pos">ชนะ ${m.p_win}%</span>
            <span class="muted">เสมอ ${m.p_draw}%</span>
            <span class="gain-neg">แพ้ ${m.p_loss}%</span>
            <span class="muted">• ฉีก +10: ${m.p_big_win}%</span>
            <span class="gain-neg">• เสี่ยง -10: ${m.p_big_loss}%</span>
          </div>
          <div class="cap-h2h-note">${m.eo_risk_note || ""}</div>
        </div>`;
    })
    .filter(Boolean)
    .join("");
  if (!rows) {
    box.classList.add("hidden");
    return;
  }
  const tpl = cands.find((c) => c.id === primaryId) || cands[0];
  box.classList.remove("hidden");
  box.innerHTML = `
    <div class="cap-h2h-title">
      <strong>⚔️ Head-to-Head Captaincy (PMF ×2)</strong>
      <span class="muted">เทียบกัปตัน EO สูงสุดในทีม: ${escHtml(tpl.web_name)} (${tpl.selected_by_percent}%)</span>
    </div>
    <div class="cap-h2h-list">${rows}</div>`;
}

function captainRiskChartHtml(lu) {
  const opts = (lu?.starters || [])
    .filter((p) => p.range && !OUT_STATUSES.has(String(p.status)))
    .sort((a, b) => b.xpts - a.xpts)
    .slice(0, 5);
  if (opts.length < 2) return "";
  const max = Math.max(...opts.map((p) => p.range.p90 * 2), 10);
  const pct = (v) => Math.min(100, (v / max) * 100).toFixed(1);
  const rows = opts
    .map((p) => {
      const r = p.range;
      const lo = r.p10 * 2, hi = r.p90 * 2, med = r.p50 * 2, mean = p.xpts * 2;
      return `
      <div class="crc-row${p.is_captain ? " is-cap" : ""}">
        <div class="crc-name"><strong>${escapeHtmlAttr(p.web_name)}</strong>${p.is_captain ? " 🎖️" : ""}<span class="muted"> ${escapeHtmlAttr(p.fixture?.label || "")}</span><div class="crc-stats"><span class="gain-pos">10+ ${Math.round(r.p_ge10)}%</span> · <span class="gain-neg">≤2 ${Math.round(r.p_blank)}%</span></div></div>
        <div class="crc-track" title="8 ใน 10 ครั้ง ถ้าเป็นกัปตันจะได้ ${Math.round(lo)}–${Math.round(hi)} แต้ม • ค่ากลาง ${Math.round(med)} • เฉลี่ย ${mean.toFixed(1)}">
          <span class="crc-bar" style="left:${pct(lo)}%;width:${(pct(hi) - pct(lo)).toFixed(1)}%"></span>
          <span class="crc-med" style="left:${pct(med)}%"></span>
          <span class="crc-mean" style="left:${pct(mean)}%"></span>
        </div>
      </div>`;
    })
    .join("");
  return `
    <details class="tr-accordion crc" open>
      <summary>📊 ความเสี่ยงกัปตัน: ช่วงแต้มถ้าใส่ปลอก (×2)</summary>
      <div class="crc-scale muted"><span>0</span><span>${Math.round(max / 2)}</span><span>${Math.round(max)} แต้ม</span></div>
      ${rows}
      <p class="muted crc-note">แถบ = ช่วงที่แต้มจะตก 8 ใน 10 ครั้ง • ขีด = ค่ากลาง • จุด = ค่าเฉลี่ย (xPts×2) • "10+" = โอกาสได้ 10+ แต้มก่อนคูณ, "≤2" = โอกาสแป้ก • แถบยาว = เสี่ยงแต่เพดานสูง, แถบสั้น = เซฟ</p>
    </details>`;
}

function xptsRangeHtml(r, isCap = false) {
  if (!r) return "";
  const mult = isCap ? " (ยังไม่คูณ 2)" : "";
  return `<div class="xpts-range" title="จำลองจากโมเดล: 8 ใน 10 ครั้งแต้มจะอยู่ในช่วงนี้">📊 ช่วงแต้ม <strong>${Math.round(r.p10)}–${Math.round(r.p90)}</strong> · โอกาส 10+ แต้ม <strong>${Math.round(r.p_ge10)}%</strong> · ได้แค่ ≤2 แต้ม ${Math.round(r.p_blank)}%${mult}</div>`;
}

function lineupActionsHtml(pid) {
  const lu = state.teamData?.lineup;
  if (!lu?.starters) return "";
  const me = lu.starters.find((s) => Number(s.id) === pid) || (lu.bench || []).find((b) => Number(b.id) === pid);
  if (!me) return "";
  const inXI = lu.starters.includes(me);
  const partners = legalSwapPartners(pid);
  const opt = (o, i) =>
    `<button type="button" class="swap-opt${i === 0 ? " is-best" : ""}" data-with="${o.id}"><span class="pos-pill pos-${o.pos}">${BEST11_POS_NAMES[o.pos] || ""}</span> <strong>${escHtml(o.web_name)}</strong><span class="swap-xp">${Number(o.xpts || 0).toFixed(1)} xPts</span>${i === 0 ? `<span class="swap-tag">${inXI ? "ดีสุดบนม้านั่ง" : "แต้มน้อยสุด"}</span>` : ""}</button>`;
  const sorted = inXI ? [...partners].sort((a, b) => Number(b.xpts || 0) - Number(a.xpts || 0)) : partners;
  const swapBlock = sorted.length
    ? `<div class="swap-pick"><div class="swap-pick-head">🔄 ${inXI ? "สลับลงสำรอง — เลือกคนที่จะขึ้นแทน" : "สลับขึ้นตัวจริง — เลือกคนที่จะลงสำรอง"}</div>${sorted.map(opt).join("")}</div>`
    : `<div class="muted" style="margin-top:10px;font-size:12px;">สลับไม่ได้: ผิดกติกาแผนการเล่น (GK 1, DEF 3-5, MID 2-5, FWD 1-3)</div>`;
  const armBlock = inXI
    ? `<div style="margin-top:10px;display:flex;gap:8px;"><button type="button" id="setCaptainModalBtn" class="btn btn-primary btn-sm" style="flex:1;"${me.is_captain ? " disabled" : ""}>©️ ${me.is_captain ? "เป็นกัปตันอยู่" : "ตั้งกัปตัน"}</button><button type="button" id="setViceModalBtn" class="btn btn-secondary btn-sm" style="flex:1;"${me.is_vice_captain ? " disabled" : ""}>Ⓥ ${me.is_vice_captain ? "เป็นรองกัปตันอยู่" : "ตั้งรองกัปตัน"}</button></div>`
    : "";
  const sellBlock = `<button type="button" id="sellFindReplBtn" class="btn btn-secondary btn-sm" style="width:100%;margin-top:10px;">💸 ขายตัวนี้ → ดูตัวแทนที่งบพอ</button>`;
  return xptsRangeHtml(me.range) + armBlock + sellBlock + swapBlock;
}

const FPLR_SIDE_KEY = "fpl_fplr_side";
function setFplrSide(side) {
  const valid = ["bias", "cap", "risk", "copy"];
  if (!valid.includes(side)) side = "bias";
  $$(".fplr-side-tab[data-fplr-side]").forEach((btn) => {
    const on = btn.dataset.fplrSide === side;
    btn.classList.toggle("is-active", on);
    btn.setAttribute("aria-selected", on ? "true" : "false");
  });
  $$(".fplr-side-panel[data-fplr-panel]").forEach((panel) => {
    panel.classList.toggle("hidden", panel.dataset.fplrPanel !== side);
  });
  try { sessionStorage.setItem(FPLR_SIDE_KEY, side); } catch {}
}
$$(".fplr-side-tab[data-fplr-side]").forEach((btn) => {
  btn.addEventListener("click", () => setFplrSide(btn.dataset.fplrSide));
});
try { setFplrSide(sessionStorage.getItem(FPLR_SIDE_KEY) || "cap"); } catch { setFplrSide("cap"); }

/* ==================== SIMULATED-TEAM BADGE ==================== */
// When the pitch shows a saved squad that differs from the real FPL one (sandbox deals), say so
// plainly above the pitch, with a one-tap way back to the real team.
function updateSimBadge() {
  const el = $("#simBadge");
  if (!el) return;
  const saved = !$("#resetSavedSquadBtn")?.classList.contains("hidden");
  const n = (state.appliedSim || []).length;
  if (!saved && !n) {
    el.classList.add("hidden");
    return;
  }
  const names = (id) => {
    const all = [...(state.teamData?.lineup?.starters || []), ...(state.teamData?.lineup?.bench || [])];
    return all.find((p) => Number(p.id) === Number(id))?.web_name || "";
  };
  const deals = (state.appliedSim || []).map((x) => names(x.in_id)).filter(Boolean);
  el.innerHTML = `<span><strong>🧪 ทีมจำลอง</strong>${n ? ` (มี ${n} ดีล${deals.length ? `: ซื้อ ${escHtml(deals.join(", "))}` : ""})` : " (จัดตัวที่เซฟไว้)"} <span class="muted">— ยังไม่ใช่ทีมจริงใน FPL</span></span>
    <button type="button" class="btn btn-secondary btn-sm" id="simBadgeReset">↩️ กลับไปทีมจริง</button>`;
  el.classList.remove("hidden");
}
document.addEventListener("click", (e) => {
  if (!e.target.closest?.("#simBadgeReset")) return;
  if (state.sandboxUndo) return window.FPLTabs?.transfers?.undoSandbox?.();
  const r = $("#resetSavedSquadBtn");
  if (r && !r.classList.contains("hidden")) return r.click();
  state.appliedSim = [];
  state.sandboxSwaps = [];
  if (state.teamId) loadTeam(state.teamId, false, false, true);
});
(() => {
  const btn = $("#resetSavedSquadBtn");
  if (btn) new MutationObserver(updateSimBadge).observe(btn, { attributes: true, attributeFilter: ["class"] });
})();

// Pitch stat: segmented pills (swipeable row) drive the hidden #pitchStatSelect, so its change handler stays the source of truth
(function initPitchStatSeg() {
  const seg = document.getElementById("pitchStatSeg"), sel = document.getElementById("pitchStatSelect");
  if (!seg || !sel) return;
  const sync = () => seg.querySelectorAll("button").forEach((b) => b.classList.toggle("active", b.dataset.v === sel.value));
  seg.addEventListener("click", (e) => {
    const b = e.target.closest("button[data-v]");
    if (!b || b.dataset.v === sel.value) return;
    sel.value = b.dataset.v;
    sel.dispatchEvent(new Event("change", { bubbles: true }));
    sync();
    b.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "center" });
  });
  sel.addEventListener("change", sync);
  sync();
})();


/* ---- Pitch toolbar & squad persistence listeners ---- */
$("#prevGwPitchBtn")?.addEventListener("click", () => {
  state.pitchGwOffset = Math.max(0, Number(state.pitchGwOffset || 0) - 1);
  if (state.teamData?.lineup) renderPitchNodes(effectivePitchLineup(state.teamData.lineup), "pitch");
});
$("#nextGwPitchBtn")?.addEventListener("click", () => {
  const nextGw = Number(state.overview?.gw_ctx?.next_gw || state.teamData?.gw_ctx?.next_gw || 1);
  const maxOff = Math.max(0, 38 - nextGw);
  state.pitchGwOffset = Math.min(maxOff, Number(state.pitchGwOffset || 0) + 1);
  if (state.teamData?.lineup) renderPitchNodes(effectivePitchLineup(state.teamData.lineup), "pitch");
});
$("#pitchGwSelect")?.addEventListener("change", (e) => {
  state.pitchGwOffset = Math.max(0, Number(e.target.value || 0));
  if (state.teamData?.lineup) renderPitchNodes(effectivePitchLineup(state.teamData.lineup), "pitch");
});

// FPL Review: segmented sidebar tabs (persisted per browser tab)
// FPL Review: clear the selected-node highlight whenever the player modal closes
{
  const playerModal = $("#playerDetailModal");
  if (playerModal && typeof MutationObserver !== "undefined") {
    new MutationObserver(() => {
      if (playerModal.classList.contains("hidden")) {
        $$(".player-node.fplr-node.is-selected").forEach((n) => n.classList.remove("is-selected"));
      }
    }).observe(playerModal, { attributes: true, attributeFilter: ["class"] });
  }
}
$("#autoBenchBtn")?.addEventListener("click", () => {
  const current = state.teamData?.lineup;
  if (!current?.bench) return;
  const eff = effectivePitchLineup(current);
  if (eff !== current) {
    state.teamData.lineup = eff;
    state.pitchFormation = null;
  }
  const lu = state.teamData.lineup;
  const gks = lu.bench.filter((p) => Number(p.pos) === 1);
  const out = lu.bench.filter((p) => Number(p.pos) !== 1).sort((a, b) => Number(b.xpts || 0) - Number(a.xpts || 0));
  lu.bench = [...gks, ...out];
  recalcLineupTotals(lu);
  renderPitchTab(state.teamData);
});
$("#saveSquadBtn")?.addEventListener("click", () => {
  if (state.pendingTeamId || !state.teamId || +state.teamData?.manager?.team_id !== +state.teamId)
    return showError("รอให้โหลดทีมที่เลือกเสร็จก่อนบันทึกแผน");
  const tid = state.teamId || parseTeamIdInput($("#teamIdInput")?.value);
  const eff = effectivePitchLineup(state.teamData?.lineup);
  if (!tid || !eff?.starters?.length) return showError("กรุณาโหลดทีมก่อนเซฟครับ");
  if (state.pitchFormation) {
    state.teamData.lineup = eff;
    state.pitchFormation = null;
  }
  const lu = state.teamData.lineup;
  saveLocalLineup();
  try {
    const payload = {
      starters: lu.starters,
      bench: lu.bench,
      starting_xpts_with_captain: lu.starting_xpts_with_captain,
      sandboxSwaps: (state.sandboxSwaps || []).map((x) => ({ out_id: x.out_id, in_id: x.in_id })),
      appliedSim: (state.appliedSim || []).map((x) => ({ out_id: x.out_id, in_id: x.in_id })),
      savedAt: Date.now(),
    };
    const overrides = {
      ft: $("#ftOverrideInput")?.value ?? "",
      bank: $("#bankOverrideInput")?.value ?? "",
      gw: Number(state.teamData?.gw_ctx?.next_gw || lu.gw || 0) || null,
    };
    state.savedSquadTid = Number(tid);
    persistTeamPlan(tid, payload, overrides);
    $("#resetSavedSquadBtn")?.classList.remove("hidden");
  } catch (err) {
    showError("เซฟทีมไม่สำเร็จ: " + err.message);
  }
});
$("#resetSavedSquadBtn")?.addEventListener("click", () => {
  if (state.pendingTeamId) return;
  const tid = state.teamId || parseTeamIdInput($("#teamIdInput")?.value);
  if (tid) {
    clearLocalLineup(tid);
    if (state.savedSquadTid === Number(tid)) state.savedSquadTid = null;
    persistTeamPlan(tid, { cleared: true }, {});
  }
  $("#resetSavedSquadBtn")?.classList.add("hidden");
  if (tid) loadTeam(tid, false, false, true);
});
const updateHitCalc = () => {
  const nw = Number($("#hitNewXpts")?.value || 0);
  const od = Number($("#hitOldXpts")?.value || 0);
  const out = $("#hitBreakEvenOut");
  if (!out) return;
  const diff = nw - od;
  out.textContent = diff > 0 ? `คุ้มทุนใน ${Math.ceil(4 / diff)} นัด` : "ไม่คุ้มทุน (-4)";
};
$("#hitNewXpts")?.addEventListener("input", updateHitCalc);
$("#hitOldXpts")?.addEventListener("input", updateHitCalc);
updateHitCalc(); // populate result from default input values
// Share dropdown on the pitch toolbar: close after picking an item or clicking outside
{
  const shareMenu = $("#pitchShareMenu");
  shareMenu?.querySelector(".ptb-share-pop")?.addEventListener("click", () => shareMenu.removeAttribute("open"));
  document.addEventListener("click", (e) => {
    if (shareMenu?.open && !shareMenu.contains(e.target)) shareMenu.removeAttribute("open");
  });
}

$("#pitchStatSelect")?.addEventListener("change", () => {
  if (state.teamData?.lineup) renderPitchNodes(effectivePitchLineup(state.teamData.lineup), "pitch");
});

/* ==================== P0.1 SMART MANAGER SUMMARY CARD ==================== */
// One compact, always-real-data summary of the key pre-deadline decisions, rendered above the
// sidebar tabs. Every number is derived from live team / transfer / chip data — never invented.
const SM_CHIP_NAMES = { "3xc": "Triple Captain", bboost: "Bench Boost", freehit: "Free Hit", wildcard: "Wildcard" };

let smartChipPlanData = null;
let smartChipPlanTeamId = null;
let smartChipPlanLoading = false;
let smartLineupSnapshot = null;

const smClamp = (v, lo, hi) => Math.max(lo, Math.min(hi, Number(v) || 0));

// The plan the Smart Manager acts on: recommended decision row first, then best free plan,
// then the balanced strategy profile. Returns { plan, row, netVsRoll }.
function smartRecommendedRow() {
  const tr = state.transferData;
  if (!tr) return { plan: null, row: null, netVsRoll: null };
  const dm = Array.isArray(tr.decision_matrix) ? tr.decision_matrix : [];
  const rec = dm.find((r) => r.is_recommended) || null;
  if (rec?.plan) return { plan: rec.plan, row: rec, netVsRoll: rec.net_gain_vs_roll ?? null };
  if (tr.best_free_plan) return { plan: tr.best_free_plan, row: null, netVsRoll: tr.best_free_plan.net_gain_vs_roll ?? null };
  const bal = tr.strategy_profiles?.balanced;
  if (bal?.plan) return { plan: bal.plan, row: null, netVsRoll: bal.net_gain_vs_roll ?? null };
  return { plan: tr.best_hit_plan || null, row: null, netVsRoll: null };
}

function computeSmartManagerReport(teamData, transferData, chipPlan) {
  const lu = teamData?.lineup;
  const starters = Array.isArray(lu?.starters) ? lu.starters : [];
  const bench = Array.isArray(lu?.bench) ? lu.bench : [];
  const mgr = teamData?.manager || {};
  const nextGw = Number(lu?.gw || teamData?.gw_ctx?.next_gw || 1);
  const ft = Number(mgr.available_ft ?? mgr.free_transfers ?? mgr.inferred_ft ?? 1);
  const xp = (p) => Number(p.xpts || 0);

  // --- Pillar 1: fitness & minutes (0-30) ---
  const fitStarters = starters.filter((p) => String(p.status) === "a" && Number(p.xmins || 0) >= 60);
  const playableBench = bench.filter((p) => String(p.status) === "a" && Number(p.xmins || 0) >= 45).length;
  const p1 = smClamp(Math.round((fitStarters.length / Math.max(1, starters.length)) * 30), 0, 30);

  // --- Pillar 2: expected XI+Captain power (0-30) — 60 xPts => 27/30 ---
  const xiC = Number(lu.starting_xpts_with_captain || 0);
  const p2 = smClamp(Math.round((xiC / 60) * 27), 0, 30);

  // --- Pillar 3: form & fixtures over 3 GWs (0-20) ---
  let threeGwTotal = 0;
  starters.forEach((p) => { threeGwTotal += estGwXpts(p, 0) + estGwXpts(p, 1) + estGwXpts(p, 2); });
  const avgPerGw = starters.length ? threeGwTotal / 3 : 0;
  const p3 = smClamp(Math.round((avgPerGw / 55) * 20), 0, 20);

  // --- Captain / vice analysis (feeds pillar 4, confidence and expected gain) ---
  const activePool = starters.filter((p) => !OUT_STATUSES.has(String(p.status)));
  const byXp = [...activePool].sort((a, b) => xp(b) - xp(a));
  const optCap = byXp[0] || null;
  const optVice = byXp[1] || null;
  const curCap = starters.find((p) => p.is_captain) || null;
  const suboptimalCap = !!(optCap && curCap && Number(optCap.id) !== Number(curCap.id));
  const capDelta = suboptimalCap ? xp(optCap) - xp(curCap) : 0;

  const falling = starters.filter((p) => p.price_alert === "falling");
  const ftAtCap = ft >= 5;

  // --- Pillar 4: FT discipline / captain / price (0-20) ---
  const p4 = (ft < 5 ? 7 : 0) + (optCap && !suboptimalCap ? 8 : 0) + (falling.length === 0 ? 5 : 0);

  const pillars = [
    { label: "ความฟิต & โอกาสลงเล่น", score: p1, max: 30,
      reason: `${fitStarters.length}/${starters.length} ตัวจริงฟิต+ลง 60' • สำรองลงได้ ${playableBench}/${bench.length} คน` },
    { label: "พลังแต้มคาดหวัง XI+C", score: p2, max: 30,
      reason: `${xiC.toFixed(1)} xPts (baseline 60 → 27/30)` },
    { label: "ฟอร์ม & โปรแกรม 3 GW", score: p3, max: 20,
      reason: `เฉลี่ย ${avgPerGw.toFixed(1)} xPts/GW ใน 3 นัด (baseline 55 → 20/20)` },
    { label: "วินัย FT / กัปตัน / ราคา", score: p4, max: 20,
      reason: `${ft < 5 ? `เหลือ ${ft} FT (ยังไม่เต็ม)` : "FT เต็ม 5 — ควรใช้"} • ${optCap && !suboptimalCap ? "กัปตันเหมาะสมแล้ว" : "กัปตันยังไม่ใช่ตัวที่ดีสุด"} • ${falling.length ? `ราคาจะลง: ${falling.map((p) => p.web_name).join(", ")}` : "ไม่มีตัวจริงราคาจะลง"}` },
  ];

  const total = smClamp(p1 + p2 + p3 + p4, 0, 100);

  // --- Urgent issues ---
  const issues = [];
  const push = (s) => { if (s) issues.push(s); };
  for (const p of starters) {
    const av = availabilityIndex?.get(Number(p.id));
    const status = String(av?.status ?? p.status ?? "a");
    const yc = Number(av?.yellow_cards ?? p.yellow_cards ?? 0);
    if (status === "s") push(`${p.web_name} 🚫 ติดโทษแบน`);
    else if (status === "i" || status === "u" || status === "n") push(`${p.web_name} 🔴 ไม่พร้อมลง`);
    else if (status === "d") push(`${p.web_name} 🟡 เช็กฟิต (${av?.news || p.news || "ไม่แน่ใจได้ลง"})`);
    if (yc === 4 || yc === 9) push(`${p.web_name} 🟨 ${yc} ใบเหลือง เสี่ยงแบน`);
    if (status === "a" && Number(p.xmins || 0) < 45) push(`${p.web_name} ⏳ แค่ ~${Math.round(Number(p.xmins || 0))}'`);
    if (p.price_alert === "falling") push(`${p.web_name} 📉 ราคากำลังจะลง`);
  }
  if (ftAtCap) push(`💼 มี ${ft} FT เต็ม — ควรใช้ก่อนเสียสิทธิ์ (สูงสุด 5)`);

  // --- sell / buy / keep ---
  let sellBuyKeep;
  if (!transferData) {
    sellBuyKeep = { state: "pending", sell: [], buy: [], keep: [], note: "กำลังคำนวณแผนย้าย..." };
  } else {
    const rec = smartRecommendedRow();
    const plan = rec.plan;
    const swaps = Array.isArray(plan?.swaps) ? plan.swaps : [];
    if (swaps.length) {
      const sellIds = new Set(swaps.map((s) => Number(s.out?.id)));
      sellBuyKeep = {
        state: "ready",
        sell: swaps.map((s) => s.out?.web_name || "").filter(Boolean),
        buy: swaps.map((s) => s.in?.web_name || "").filter(Boolean),
        keep: starters.filter((p) => !sellIds.has(Number(p.id))).sort((a, b) => xp(b) - xp(a)).slice(0, 3).map((p) => p.web_name),
        note: "",
      };
    } else {
      sellBuyKeep = {
        state: "ready", sell: [], buy: [],
        keep: starters.slice().sort((a, b) => xp(b) - xp(a)).slice(0, 3).map((p) => p.web_name),
        note: "ไม่ต้องย้าย — เก็บ FT ไว้",
      };
    }
  }

  // --- Captain advice ---
  const captainAdvice = optCap
    ? {
        optimal: optCap.web_name, optimalXpts: xp(optCap),
        optimalP60: optCap.p_60 != null ? Math.round(Number(optCap.p_60) * 100) : null,
        vice: optVice?.web_name || "", viceXpts: optVice ? xp(optVice) : null,
        current: curCap?.web_name || "", currentXpts: curCap ? xp(curCap) : null,
        suboptimal: suboptimalCap, delta: capDelta,
      }
    : null;

  // --- Bench order ---
  const benchOut = bench.filter((p) => Number(p.pos) !== 1);
  const sortedBench = [...benchOut].sort((a, b) => xp(b) - xp(a));
  const benchSuboptimal = benchOut.length > 0 && benchOut.some((p, i) => Number(p.id) !== Number(sortedBench[i]?.id));
  const benchAdvice = {
    suboptimal: benchSuboptimal,
    topSub: sortedBench[0]?.web_name || "",
    topSubXpts: sortedBench[0] ? xp(sortedBench[0]) : null,
    currentFirst: benchOut[0]?.web_name || "",
  };

  // --- FT advice ---
  let ftAdvice;
  if (!transferData) {
    ftAdvice = { state: "pending", text: "กำลังคำนวณแผนย้าย...", reason: "" };
  } else {
    const rec = smartRecommendedRow();
    const plan = rec.plan;
    const swaps = Array.isArray(plan?.swaps) ? plan.swaps : [];
    if (!plan || !swaps.length) {
      ftAdvice = { state: "ready", text: "📥 เก็บ FT (Roll)", reason: "ยังไม่มีดีลที่คุ้มกว่ามูลค่าเก็บ FT" };
    } else {
      const hit = Number(plan.hit_cost || 0) > 0 ? ` (หัก −${Number(plan.hit_cost)})` : "";
      ftAdvice = { state: "ready", text: `🔁 ใช้ ${Number(plan.ft_used ?? 0)} FT ย้าย${hit}`, reason: rec.row?.reason_th || plan.reason_th || "" };
    }
  }

  // --- Chip advice ---
  let chipAdvice;
  if (!chipPlan) {
    chipAdvice = { state: "pending", text: "⏳ กำลังโหลดแผนใช้ชิป..." };
  } else {
    const planArr = Array.isArray(chipPlan.plan) ? chipPlan.plan.filter((p) => p?.gw != null) : [];
    if (planArr.length) {
      const entry = planArr.find((p) => Number(p.gw) === nextGw) || planArr.slice().sort((a, b) => Number(a.gw) - Number(b.gw))[0];
      chipAdvice = { state: "ready", text: `🎯 ${SM_CHIP_NAMES[entry.chip] || entry.chip} ใน GW${Number(entry.gw)} (+${Number(entry.value || 0).toFixed(1)} xPts)` };
    } else {
      chipAdvice = { state: "ready", text: "🎯 ยังไม่ต้องใช้ชิป (รอดูจังหวะ DGW/BGW)" };
    }
  }

  // --- Expected gain (exact numeric delta) ---
  let expectedGain = null;
  if (transferData) {
    const rec = smartRecommendedRow();
    const plan = rec.plan;
    if (plan) {
      const raw = rec.netVsRoll ?? plan.net_gain_vs_roll ?? plan.net_horizon_gain;
      const n = Number(raw);
      if (Number.isFinite(n)) expectedGain = n + (suboptimalCap ? capDelta : 0);
    }
  }

  // --- Confidence ---
  const injured = starters.filter((p) => { const av = availabilityIndex?.get(Number(p.id)); return String(av?.status ?? p.status ?? "a") !== "a"; }).length;
  const lowP60 = starters.filter((p) => p.p_60 != null && Number(p.p_60) < 0.75).length;
  const complete = !!transferData && !!chipPlan;
  let level = "ต่ำ";
  if (complete && injured === 0 && lowP60 <= 1) level = "สูง";
  else if (complete && injured <= 1 && lowP60 <= 3) level = "ปานกลาง";
  const confBits = [];
  if (injured) confBits.push(`ตัวจริงมีปัญหา ${injured} คน`);
  if (lowP60) confBits.push(`เสี่ยงโรเตชัน ${lowP60} คน`);
  if (!transferData) confBits.push("ยังไม่มีแผนย้าย");
  if (!chipPlan) confBits.push("ยังไม่มีแผนชิป");
  const confReason = confBits.length ? confBits.join(" • ") : "ข้อมูลครบ มั่นใจได้";

  return {
    score: total, pillars, urgentIssues: issues, sellBuyKeep, captainAdvice, benchAdvice,
    ftAdvice, chipAdvice, expectedGain, confidence: { level, reason_th: confReason },
    ft, nextGw,
  };
}

function smartManagerHtml(rep) {
  const esc = (v) => escHtml(v);
  const gainCls = rep.expectedGain == null ? "muted" : rep.expectedGain > 0 ? "gain-pos" : rep.expectedGain < 0 ? "gain-neg" : "muted";
  const gainTxt = rep.expectedGain == null ? "—" : `${rep.expectedGain > 0 ? "+" : ""}${rep.expectedGain.toFixed(1)}`;
  const scoreCls = rep.score >= 70 ? "is-hi" : rep.score >= 45 ? "is-mid" : "is-lo";
  const confCls = rep.confidence.level === "สูง" ? "is-hi" : rep.confidence.level === "ปานกลาง" ? "is-mid" : "is-lo";

  const cap = rep.captainAdvice;
  const capLine = cap
    ? `<div class="sm-row">
        <span class="sm-ic">©️</span>
        <div class="sm-grow">
          <div><strong>${esc(cap.optimal)}</strong> <span class="muted">${cap.optimalXpts.toFixed(1)} xPts${cap.optimalP60 != null ? ` • 60m+ ${cap.optimalP60}%` : ""}</span></div>
          ${cap.vice ? `<div class="muted">รอง: ${esc(cap.vice)} (${cap.viceXpts.toFixed(1)})</div>` : ""}
          ${cap.suboptimal ? `<div class="sm-warn">ต่างจากกัปตันปัจจุบัน ${esc(cap.current)} — เปลี่ยนได้ +${cap.delta.toFixed(1)} xPts</div>` : `<div class="sm-okline">กัปตันปัจจุบันเหมาะสมแล้ว</div>`}
        </div>
      </div>`
    : "";

  const chipLine = `<div class="sm-row"><span class="sm-ic">🎯</span><span class="sm-grow">${esc(rep.chipAdvice.text)}</span></div>`;

  const ftLine = `<div class="sm-row"><span class="sm-ic">💼</span><div class="sm-grow"><strong>${esc(rep.ftAdvice.text)}</strong>${rep.ftAdvice.reason ? `<div class="muted sm-block">${esc(rep.ftAdvice.reason)}</div>` : ""}</div></div>`;

  const sbk = rep.sellBuyKeep;
  let sbkLine;
  if (sbk.state === "pending") {
    sbkLine = `<div class="sm-row"><span class="sm-ic">🔁</span><span class="muted sm-grow">${esc(sbk.note)}</span></div>`;
  } else if (sbk.sell.length) {
    sbkLine = `<div class="sm-row"><span class="sm-ic">🔁</span><div class="sm-grow">
      <div><span class="sm-out">ขาย</span> ${sbk.sell.map(esc).join(" • ")}</div>
      <div><span class="sm-in">ซื้อ</span> ${sbk.buy.map(esc).join(" • ")}</div>
      <div class="muted sm-block">เก็บ: ${sbk.keep.map(esc).join(" • ")}</div>
    </div></div>`;
  } else {
    sbkLine = `<div class="sm-row"><span class="sm-ic">🔁</span><span class="sm-grow">ไม่ต้องย้าย — เก็บ FT ไว้</span></div>`;
  }

  const bench = rep.benchAdvice;
  const benchLine = bench.suboptimal
    ? `<div class="sm-row"><span class="sm-ic">🪑</span><div class="sm-grow"><span class="sm-warn">ลำดับสำรองยังไม่ดีสุด</span> <span class="muted">ควรเรียง <strong>${esc(bench.topSub)}</strong> (${bench.topSubXpts.toFixed(1)} xPts) เป็นสำรอง #1</span></div></div>`
    : "";

  const pillars = rep.pillars
    .map((p) => `
      <li class="sm-pillar">
        <div class="sm-pillar-top"><span>${esc(p.label)}</span><strong>${p.score}<i>/${p.max}</i></strong></div>
        <div class="sm-bar"><span style="width:${((p.score / p.max) * 100).toFixed(1)}%"></span></div>
        <div class="sm-reason">${esc(p.reason)}</div>
      </li>`)
    .join("");

  const issues = rep.urgentIssues.length
    ? `<ul class="sm-issues">${rep.urgentIssues.map((t) => `<li>${esc(t)}</li>`).join("")}</ul>`
    : `<div class="sm-okline">✅ 11 ตัวจริงไม่มีปัญหาเร่งด่วน</div>`;

  return `
    <div class="sm-head">
      <div class="sm-title"><strong>🧠 Smart Manager</strong> <span class="muted">GW${rep.nextGw}</span></div>
      <div class="sm-score ${scoreCls}" title="คะแนนทีม 0–100 จาก 4 เสาหลัก"><b>${rep.score}</b><i>/100</i></div>
    </div>
    <div class="sm-verdict">
      <span class="sm-conf ${confCls}" title="${esc(rep.confidence.reason_th)}">ความเชื่อมั่น ${esc(rep.confidence.level)}</span>
      <span class="${gainCls}" title="คะแนนสุทธิคาดหวังจากแผนย้าย + การปรับกัปตัน">กำไรคาดหวัง ${gainTxt} xPts</span>
    </div>
    <div class="sm-list">${capLine}${benchLine}${chipLine}${ftLine}${sbkLine}</div>
    ${issues}
    <details class="sm-pillars">
      <summary>📊 คะแนน 4 เสาหลัก <span class="muted">(${rep.score}/100)</span></summary>
      <ul>${pillars}</ul>
    </details>
    <div class="sm-actions">
      <button type="button" id="smTrySandboxBtn" class="btn btn-primary btn-sm">🧪 ทดลองใน Sandbox</button>
      <button type="button" id="smUndoBtn" class="btn btn-secondary btn-sm">↩️ Undo</button>
      <button type="button" id="smResetBtn" class="btn btn-ghost btn-sm">🔄 Reset</button>
    </div>`;
}

function renderSmartManagerCard() {
  const card = $("#smartManagerCard");
  if (!card) return;
  const data = state.teamData;
  if (!data?.lineup?.starters?.length) {
    card.classList.add("hidden");
    return;
  }
  const rep = computeSmartManagerReport(data, state.transferData, smartChipPlanData);
  card.innerHTML = smartManagerHtml(rep);
  card.classList.remove("hidden");
  $("#smTrySandboxBtn")?.addEventListener("click", smTrySandbox);
  $("#smUndoBtn")?.addEventListener("click", smUndo);
  $("#smResetBtn")?.addEventListener("click", smReset);
}

// Lazy /api/chip-plan read: cached per team, never blocks the initial pitch render.
function ensureSmartChipPlan() {
  const teamId = Number(state.teamId);
  if (!teamId) return;
  if (smartChipPlanTeamId === teamId && smartChipPlanData) return;
  if (smartChipPlanTeamId !== teamId) {
    smartChipPlanData = null;
    smartChipPlanTeamId = teamId;
  }
  if (smartChipPlanLoading) return;
  smartChipPlanLoading = true;
  const url = `/api/chip-plan/${teamId}?mw=${encodeURIComponent(getModelWeightsParam())}`;
  cachedApiGet(url, 10 * 60 * 1000)
    .then((plan) => {
      smartChipPlanData = plan;
      if (Number(state.teamId) === teamId) {
        try { renderSmartManagerCard(); } catch {}
      }
    })
    .catch(() => {
      if (Number(state.teamId) === teamId) {
        try { renderSmartManagerCard(); } catch {}
      }
    })
    .finally(() => { smartChipPlanLoading = false; });
}

async function smTrySandbox() {
  const rec = smartRecommendedRow();
  const plan = rec.plan;
  const hasSwaps = Array.isArray(plan?.swaps) && plan.swaps.length > 0;
  if (!hasSwaps) {
    // No recommended transfer yet: apply the optimal XI + captain directly on the pitch instead.
    const lu = state.teamData?.lineup;
    if (!lu?.starters || !lu?.bench) return;
    smartLineupSnapshot = { teamId: Number(state.teamId), formation: state.pitchFormation, data: JSON.parse(JSON.stringify(lu)) };
    if (typeof autoPickLineup === "function" && autoPickLineup()) {
      state.pitchFormation = null;
      renderPitchTab(state.teamData);
      showQuickToast("จัด 11 ตัวจริง + ตั้งกัปตัน/รองอัตโนมัติแล้ว (แผนย้ายยังไม่พร้อม)");
    }
    return;
  }
  try {
    await loadTabModule("transfers");
  } catch (err) {
    return showError(err.message);
  }
  switchToTab("transfers");
  if (typeof applyPlanToSandbox === "function") {
    applyPlanToSandbox(plan);
  } else {
    state.sandboxOutIds = plan.swaps.map((s) => s.out.id);
    state.sandboxSwaps = plan.swaps.map((s) => ({ out_id: s.out.id, in_id: s.in.id }));
    activateSubTab("data-tr-sub", "sandbox", "tr-sub-");
    if (typeof renderSandbox === "function") renderSandbox();
  }
}

function smUndo() {
  if (state.sandboxUndo && window.FPLTabs?.transfers?.undoSandbox) {
    return window.FPLTabs.transfers.undoSandbox();
  }
  if (smartLineupSnapshot && smartLineupSnapshot.teamId === Number(state.teamId) && state.teamData) {
    state.teamData.lineup = smartLineupSnapshot.data;
    state.pitchFormation = smartLineupSnapshot.formation ?? null;
    smartLineupSnapshot = null;
    renderPitchTab(state.teamData);
    showQuickToast("คืน 11 ตัวจริง + กัปตันก่อน Smart Manager แล้ว");
    return;
  }
  showQuickToast("ยังไม่มีการแก้ไขที่ต้องย้อน");
}

function smReset() {
  smartLineupSnapshot = null;
  if (state.sandboxUndo) {
    return window.FPLTabs?.transfers?.undoSandbox?.();
  }
  const r = $("#resetSavedSquadBtn");
  if (r && !r.classList.contains("hidden")) {
    r.click();
    return;
  }
  state.appliedSim = [];
  state.sandboxSwaps = [];
  state.sandboxOutIds = [];
  state.sandboxSimStatus = null;
  if (state.teamId) loadTeam(state.teamId, false, false, true);
  else if (state.teamData) renderPitchTab(state.teamData);
}

window.FPLTabs = window.FPLTabs || {};
window.FPLTabs.pitch = {
  ...(window.FPLTabs.pitch || {}),
  refreshSmartManager: renderSmartManagerCard,
  getTeamPlans,
  getTeamPlanHistory,
  duplicateTeamPlan,
  renameTeamPlan,
  restorePlanHistory,
};

// P1. Weekly Decision Card — top of My Team tab
function renderWeeklyDecisionCard(data) {
  const lu = data?.lineup || {};
  const mgr = data?.manager || {};
  const gwCtx = data?.gw_ctx || {};
  const alerts = Array.isArray(data?.alerts) ? data.alerts : [];
  const nextGw = Number(gwCtx?.next_gw || lu.gw || 1);
  const freeTransfers = Number(mgr?.free_transfers ?? 0);
  const captain = startersFindCap(lu);
  const capXp = captain ? Number(captain.xpts || 0) : 0;

  // (a) Best transfer / action CTA
  let transferCTA = "";
  if (freeTransfers > 0 && state.transferData?.squad_table?.length) {
    const squad = state.transferData.squad_table;
    const xiIds = new Set([...(lu.starters || []), ...(lu.bench || [])].map((p) => Number(p.id)));
    const available = squad.filter((p) => !xiIds.has(Number(p.id)));
    const bestAvailable = available.sort((a, b) => Number(b.next_gw_xpts || b.xpts || 0) - Number(a.next_gw_xpts || a.xpts || 0)).reverse()[0];
    if (bestAvailable) {
      const posName = POS_NAMES[Number(bestAvailable.pos)] || "";
      transferCTA = `<div class="decision-transfer">
        <strong>🔄 ย้ายตัวแนะนำ</strong> <span title="${bestAvailable.web_name} ${posName} xPts ${Number(bestAvailable.next_gw_xpts || bestAvailable.xpts || 0).toFixed(1)}">เปลี่ยน ${bestAvailable.web_name}</span>
        <button class="btn btn-secondary btn-xs dec-cta-btn" title="ไปที่หน้าย้ายตัว">ดีล</button>
      </div>`;
    }
  }
  if (!transferCTA) transferCTA = `<div class="decision-transfer" title="ไม่มีดีลขั้นต่ำ">ไม่มีดีลขั้นต่ำ</div>`;

  // (b) Recommended captain with plain-language reason
  let capReason = "";
  if (captain) {
    const eo = Number(captain.selected_by_percent || 0);
    const reasonSuffix = (() => {
      if (eo >= 30) return " • เป็นที่เลือกของผู้เล่นส่วนใหญ่ (EO สูง)";
      if (eo >= 12) return " • ฟอร์มดี มีโอกาสทำแต้ม";
      if (captain.range?.p_ge10 != null && Number(captain.range.p_ge10) >= 15) return " • โอกาส 10+ แต้ม ≥ 15%";
      return " • คเลือกตาม xPts";
    })();
    capReason = `<div class="decision-captain">
      <strong>⚽ กัปตันแนะนำ</strong> <span title="${captain.web_name}">${captain.web_name}</span>
      <span class="muted" title="EO ${eo}%">${eo >= 30 ? "เมนเทร" : eo >= 12 ? "รองรับได้" : "เสี่ยง"} ${reasonSuffix}</span>
    </div>`;
  } else {
    capReason = `<div class="decision-captain" title="ยังไม่มีกัปตัน">ยังไม่มีกัปตัน</div>`;
  }

  // (c) Urgent alerts (injury/ban/price risk/deadline)
  const urgentAlerts = alerts.filter(
    (a) => a.type && /(บาดเจ็บ|แบน|ราคา|deadline|โดนแบน)/i.test(a.title || a.type)
  );
  let alertHTML = "";
  if (urgentAlerts.length > 0) {
    const alertLines = urgentAlerts
      .slice(0, 2)
      .map((a) => `<div class="decision-alert" title="${a.title || ""}">${a.title || "แจ้งเตือน"} • ${a.detail || ""}</div>`)
      .join("");
    alertHTML = `<div class="decision-alerts">
      <strong>⚠️ เตือนด่วน</strong>${alertLines}
    </div>`;
  }

  const card = `
    <div id="decisionCard" class="decision-card" role="region" aria-label="ข่าวตัดสินใจสัปดาห์นี้">
      <div class="decision-header">
        <strong>📋 สรุปสัปดาห์ GW${nextGw}</strong>
        <span class="decision-gw muted">เกมถัดไป</span>
      </div>
      <div class="decision-body">
        ${transferCTA}
        ${capReason}
        ${alertHTML}
      </div>
      <div class="decision-footer">
        <button class="btn btn-link btn-xs dec-more-btn" title="ดูเพิ่มเติม">ดูเพิ่ม ›</button>
      </div>
    </div>`;
  // Insert at the top of pitchContent, before formation switcher
  const cardEl = document.createElement("div");
  cardEl.innerHTML = card;
  const pitchContent = $("#pitchContent");
  if (pitchContent.firstChild) {
    pitchContent.insertBefore(cardEl.firstChild, pitchContent.firstChild.nextSibling);
  } else {
    pitchContent.appendChild(cardEl);
  }

  // Attach CTA button listeners
  cardEl.querySelectorAll(".dec-cta-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      activateSubTab("data-tr-sub", "transfers", "tr-sub-");
      switchToTab("transfers");
    });
  });
  cardEl.querySelectorAll(".dec-more-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const detailCard = document.createElement("div");
      detailCard.className = "decision-detail-card hidden";
      detailCard.innerHTML = `
        <div class="decision-detail-header">
          <strong>รายละเอียด GW${nextGw}</strong>
          <button class="btn btn-link btn-xs dec-close-btn" title="ปิด">✕</button>
        </div>
        <p>แสดงรายละเอียดเพิ่มเติมสำหรับเกมนี้...</p>
        <button class="btn btn-primary btn-sm" title="ไปที่ Sandbox">เปิด Sandbox</button>
      `;
      detailCard.querySelector(".dec-close-btn").addEventListener("click", () => detailCard.remove());
      detailCard.querySelector(".btn-primary").addEventListener("click", () => {
        activateSubTab("data-tr-sub", "sandbox", "tr-sub-");
        switchToTab("transfers");
      });
      pitchContent.appendChild(detailCard);
      detailCard.classList.remove("hidden");
    });
  });
  // Close on outside click
  cardEl.addEventListener("click", (e) => {
    if (e.target === cardEl) cardEl.querySelector(".decision-detail-card")?.remove();
  });
}

function startersFindCap(lu) {
  const starters = Array.isArray(lu?.starters) ? lu.starters : [];
  return starters.find((p) => p.is_captain);
}

function POS_NAMES() {
  return { 1: "GK", 2: "DEF", 3: "MID", 4: "FWD" };
}
