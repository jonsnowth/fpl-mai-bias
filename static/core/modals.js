/* FPL NBA — Core player/replacement/guide modals & shooting stats (static/core/modals.js) */

// Pitch sheet "sell this player": jump to the transfer tab's replacement finder with that player picked
async function openReplacementsFor(pid, modal) {
  modal?.classList.add("hidden");
  const tid = state.teamId;
  if (!tid) return;
  switchToTab("transfers");
  activateSubTab("data-tr-sub", "rec", "tr-sub-");
  if (!(state.transferData && transfersLoadedForTeam === tid)) await loadTransfersForTeam(tid);
  const sel = $("#replOutSelect");
  if (!sel) return;
  if ([...sel.options].some((o) => Number(o.value) === pid)) {
    sel.value = String(pid);
    sel.dispatchEvent(new Event("change", { bubbles: true }));
  }
  const box = $("#replacementBox");
  // the finder sits in nested accordions: open every one around it
  for (let d = box?.closest("details"); d; d = d.parentElement?.closest("details")) d.open = true;
  // after the tab switch / re-render settles, otherwise the page jumps back to the top
  setTimeout(() => box?.scrollIntoView({ behavior: "smooth", block: "start" }), 350);
}

// Phase 3 item 14: quick 1v1 — 1st pick fills slot 1; 2nd pick fills slot 2 and runs the comparison
function quickComparePick(id) {
  const p = (state.playersIndex || []).find((x) => Number(x.id) === Number(id));
  if (!p) {
    showQuickToast("ยังไม่ได้โหลดรายชื่อนักเตะ กรุณาลองใหม่");
    return;
  }
  const s1 = $("#cmpSearch1");
  const s2 = $("#cmpSearch2");
  if (!s1 || !s2) return;
  const label = `${p.web_name} (${p.team_short}) - ${fmtCost(p.now_cost)} [#${p.id}]`;
  const id1 = parseDatalistPlayerId(s1.value);
  if (!id1 || s2.value) {
    s1.value = label;
    s2.value = "";
    showQuickToast(`1v1: ${p.web_name} เป็นคนที่ 1 แล้ว • กด ⚔️ ที่นักเตะอีกคนเพื่อเทียบ`);
    return;
  }
  if (id1 === Number(p.id)) {
    showQuickToast("กรุณาเลือกนักเตะคนละคนครับ");
    return;
  }
  s2.value = label;
  switchToTab("scout");
  activateSubTab("data-sc-sub", "compare", "sc-sub-", false);
  runCompare();
  $("#fx-sub-compare")?.scrollIntoView({ behavior: "smooth", block: "start" });
}

/* ==================== PLAYER DETAIL: FIELD FALLBACKS ==================== */
// /api/team lineup cards carry rolling/xpts/fixture/cs_prob, but not form or fixtures beyond 5.
// /api/players supplies form + rolling; /api/fixtures (team matrix) supplies 6 GWs + per-fixture CS%.
// Both are fetched once, lazily, and cached.
let playerListCache = null; // Map<player id, row from /api/players>
let playerListPromise = null;
let fixtureMatrixCache = null;
let fixtureMatrixPromise = null;

function ensurePlayerListCache(force = false) {
  const url = `/api/players?sort=horizon&limit=800&slim=1&mw=${encodeURIComponent(getModelWeightsParam())}`;
  if (force) {
    playerListCache = null;
    playerListPromise = null;
    clearApiCache(url);
  }
  if (playerListCache) return Promise.resolve(playerListCache);
  if (!playerListPromise) {
    playerListPromise = cachedApiGet(url, 5 * 60 * 1000)
      .then((res) => {
        playerListCache = new Map((res.players || []).map((r) => [Number(r.id), r]));
        return playerListCache;
      })
      .catch(() => {
        playerListPromise = null;
        return new Map();
      });
  }
  return playerListPromise;
}

function ensureFixtureMatrix() {
  if (state.fixturesData?.teams?.length) return Promise.resolve(state.fixturesData);
  if (fixtureMatrixCache) return Promise.resolve(fixtureMatrixCache);
  if (!fixtureMatrixPromise) {
    fixtureMatrixPromise = apiGet("/api/fixtures?horizon=6")
      .then((res) => {
        fixtureMatrixCache = res;
        return res;
      })
      .catch(() => {
        fixtureMatrixPromise = null;
        return null;
      });
  }
  return fixtureMatrixPromise;
}

const numOrNull = (v) => (v === undefined || v === null || v === "" || Number.isNaN(Number(v)) ? null : Number(v));
const firstNum = (...vals) => vals.map(numOrNull).find((v) => v !== null) ?? null;

// Pure: resolves every modal stat from the best available source (sync; uses whatever is cached right now)
function playerDetailExtras(p, liveRow) {
  const row = playerListCache?.get(Number(p.id)) || null;
  const matrix = state.fixturesData?.teams?.length ? state.fixturesData : fixtureMatrixCache;
  const teamRow = (matrix?.teams || []).find((t) => Number(t.team_id ?? t.id) === Number(p.team_id));
  const rolling = p.rolling || row?.rolling || {};
  const sampled = Number(rolling.matches_sampled || 0);

  const cellFx = (teamRow?.cells || []).slice(0, 6).map((c) => {
    const csVals = (Array.isArray(c.fixtures) ? c.fixtures : [])
      .map((f) => numOrNull(f.cs_prob))
      .filter((v) => v !== null);
    return {
      label: c.is_blank ? "BLANK" : c.label || "-",
      fdr: c.is_blank ? 5 : numOrNull(Number(p.pos) <= 2 ? c.defensive_fdr : c.attacking_fdr) ?? 3,
      is_blank: !!c.is_blank,
      cs: !c.is_blank && csVals.length ? (csVals.reduce((s, v) => s + v, 0) / csVals.length) * 100 : null,
    };
  });

  // Longest list wins: lineup (5) vs /api/players (5) vs team matrix (6)
  const fixtures = [
    Array.isArray(p.upcoming_fixtures) ? p.upcoming_fixtures : [],
    Array.isArray(row?.upcoming_fixtures) ? row.upcoming_fixtures : [],
    cellFx,
  ].reduce((best, cur) => (cur.length > best.length ? cur : best), []);

  const nextRaw = p.fixture || p.next_fixture;
  const nextFx = (typeof nextRaw === "string" ? nextRaw : nextRaw?.label) || fixtures[0]?.label || "-";

  // Backend cs_prob is 0 when unknown, so only trust it when > 0; otherwise use the team matrix
  const csBackend = firstNum(p.cs_prob, row?.cs_prob);
  const csVal = csBackend !== null && csBackend > 0 ? csBackend : cellFx[0]?.cs ?? null;
  const cs = cellFx[0]?.is_blank ? "ไม่มีนัด" : csVal === null ? "-" : `${Math.round(csVal)}%`;

  const formNum = firstNum(p.form, row?.form);
  const form = formNum === null ? "-" : formNum.toFixed(1);

  const ppg = firstNum(p.points_per_game, row?.points_per_game, rolling.rolling_pts_pg);
  const avgPts = ppg === null ? "-" : `${ppg.toFixed(2)}${sampled ? ` (${sampled} นัดล่าสุด)` : ""}`;

  const totalMins = firstNum(p.minutes, row?.minutes);
  const minParts = [];
  if (totalMins !== null) minParts.push(`รวม ${totalMins}'`);
  else if (sampled > 0) minParts.push(`เฉลี่ย ${Number(rolling.rolling_mins_avg || 0).toFixed(0)}'/นัด (${sampled} นัดล่าสุด)`);
  if (liveRow) minParts.push(`GW นี้ ${Number(liveRow.minutes || 0)}'`);
  const minutes = minParts.join(" • ") || (Number(p.xmins || 0) > 0 ? `xMin ${Math.round(Number(p.xmins))}' (คาดการณ์)` : "-");

  const fixturesHtml =
    fixtures
      .slice(0, 6)
      .map((f) => `<span class="node-fx ${fdrClass(f.fdr, f.is_blank)}" style="font-size:10.5px;">${f.label || "-"}</span>`)
      .join("") || "-";

  return { nextFx, cs, form, avgPts, minutes, fixturesHtml };
}

// DOM: writes resolved values into the already-rendered player detail modal
// "Why this pick" — components come from /api/players|/api/optimize-squad `explain`,
// built from the exact model_weights the backend used; they sum to next-GW xPts.
function explainBlockHtml(p) {
  const ex = p?.explain;
  const comps = Array.isArray(ex?.components) ? ex.components : [];
  if (!comps.length) return "";
  const total = Number(p.xpts ?? ex.total ?? 0);
  const exTotal = Number(ex.total ?? total);
  const base = comps.find((c) => c.key === "base");
  const baseVal = Number(base?.value) || 0;
  const adj = comps.filter((c) => c.key !== "base").map((c) => ({ ...c, v: Number(c.value) || 0 }));
  const ups = adj.filter((c) => c.v > 0.004).sort((a, b) => b.v - a.v);
  const downs = adj.filter((c) => c.v < -0.004).sort((a, b) => a.v - b.v);
  const flat = adj.filter((c) => Math.abs(c.v) <= 0.004);
  const upSum = ups.reduce((s, c) => s + c.v, 0);
  const downSum = downs.reduce((s, c) => s + c.v, 0);
  const maxAbs = Math.max(0.01, ...adj.map((c) => Math.abs(c.v)));
  // Each row is the effect of YOUR weight vs the default weight for that window, not how well the player played
  const MW_DEFAULT = { prev_max: 25, l5: 15, season: 40, l3: 5, l1: 0, l10: 15, venue: 5 };
  const wTag = (c) => {
    if (c.weight == null) return "";
    const d = MW_DEFAULT[c.key];
    const w = Number(c.weight).toFixed(0);
    return `<span class="xpx-w" title="น้ำหนักที่คุณตั้ง ${w}% • ค่าเริ่มต้น ${d ?? "-"}%">${w}%</span>`;
  };
  // Diverging bar: negatives grow left from the centre line, positives grow right
  const row = (c) => {
    const pct = Math.round((Math.abs(c.v) / maxAbs) * 50);
    const pos = c.v > 0;
    return `<div class="xpx-row">
      <span class="xpx-label">${c.label || c.key}${wTag(c)}</span>
      <span class="xpx-bar"><span class="xpx-fill ${pos ? "up" : "down"}" style="${pos ? "left:50%" : `right:50%`};width:${pct}%;"></span></span>
      <strong class="xpx-val ${pos ? "up" : "down"}">${pos ? "+" : "−"}${Math.abs(c.v).toFixed(2)}</strong>
    </div>`;
  };
  const group = (title, cls, list, sum) =>
    list.length
      ? `<div class="xpx-group"><div class="xpx-gtitle ${cls}"><span>${title}</span><span>${sum >= 0 ? "+" : "−"}${Math.abs(sum).toFixed(2)}</span></div>${list.map(row).join("")}</div>`
      : "";
  const flatHtml = flat.length
    ? `<div class="xpx-flat">ไม่มีผล: ${flat.map((c) => `${c.label || c.key}${c.weight == null ? "" : ` (${Number(c.weight).toFixed(0)}%)`}`).join(" • ")}</div>`
    : "";
  const notes = [
    Math.abs(exTotal - total) > 0.05 ? `ผลรวมองค์ประกอบ ${exTotal.toFixed(2)} ต่างจากค่าบนการ์ด ${total.toFixed(2)} (ค่าการ์ดรวมการปรับ xMin ล่าสุด)` : "",
    ...(ex.flags || []).map((f) => `⚠️ ${f}`),
  ].filter(Boolean).map((t) => `<div class="xpx-note">${t}</div>`).join("");
  return `
    <div class="xpx">
      <div class="xpx-head">
        <span>🧭 ทำไมได้</span>
        <strong>${total.toFixed(1)} <small>xPts</small></strong>
      </div>
      ${ex.headline ? `<div class="xpx-headline">${ex.headline}</div>` : ""}
      <div class="xpx-base">
        <span>พื้นฐานโมเดล (น้ำหนักค่าเริ่มต้น)<small>ฟอร์มทุกช่วง + คู่แข่ง + นาทีลงเล่น คิดรวมไว้ในนี้แล้ว</small></span>
        <strong>${baseVal.toFixed(2)}</strong>
      </div>
      ${group("▲ น้ำหนักที่คุณตั้ง ทำให้แต้มเพิ่ม", "up", ups, upSum)}
      ${group("▼ น้ำหนักที่คุณตั้ง ทำให้แต้มลด", "down", downs, downSum)}
      ${flatHtml}
      <div class="xpx-sum">
        <span>${baseVal.toFixed(2)} ${upSum ? `<em class="up">+ ${upSum.toFixed(2)}</em>` : ""} ${downSum ? `<em class="down">− ${Math.abs(downSum).toFixed(2)}</em>` : ""}</span>
        <strong>= ${exTotal.toFixed(2)} xPts</strong>
      </div>
      ${notes}
      <div class="xpx-foot">ค่าติดลบ ≠ นักเตะฟอร์มแย่ — แปลว่าคุณให้น้ำหนักช่วงนั้นน้อยกว่าค่าเริ่มต้น • ปรับน้ำหนักได้ที่ ตั้งค่า → โมเดล xPts</div>
    </div>`;
}

function paintPlayerDetailExtras(p, liveRow) {
  const ex = playerDetailExtras(p, liveRow);
  const setText = (id, v) => {
    const el = document.getElementById(id);
    if (el) el.textContent = v;
  };
  setText("pdNextFx", ex.nextFx);
  setText("pdCs", ex.cs);
  setText("pdForm", ex.form);
  setText("pdAvgPts", ex.avgPts);
  setText("pdMinutes", ex.minutes);
  const fxEl = document.getElementById("pdFixtures");
  if (fxEl) fxEl.innerHTML = ex.fixturesHtml;
}

// Read straight from the repo via CDN so new data shows without a Firebase redeploy; local copy as last resort.
const SHOOT_URLS = [
  "https://raw.githubusercontent.com/jonsnowth/fpl-mai-bias/main/static/data/shooting_stats.json",
  "https://cdn.jsdelivr.net/gh/jonsnowth/fpl-mai-bias@main/static/data/shooting_stats.json",
  "/data/shooting_stats.json",
];
let shootingPromise = null;
function loadShootingStats() {
  if (!shootingPromise) {
    shootingPromise = (async () => {
      for (const url of SHOOT_URLS) {
        try {
          const r = await fetch(url, { cache: "no-cache" });
          if (!r.ok) continue;
          const j = await r.json();
          if (Array.isArray(j?.players) && j.players.length) return j;
        } catch {
          // try the next source
        }
      }
      return null;
    })();
  }
  return shootingPromise;
}
const TRANSLIT = { ø: "o", Ø: "O", æ: "ae", Æ: "Ae", ß: "ss", ł: "l", Ł: "L", đ: "d", Đ: "D", ı: "i" };
const normName = (s) =>
  String(s || "")
    .replace(/[øØæÆßłŁđĐı]/g, (c) => TRANSLIT[c])
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[-.]/g, " ")
    .replace(/[^a-z0-9 ]+/g, "")
    .trim();
// FBref / Understat club names -> FPL short codes
const CLUB_SHORT = {
  arsenal: "ARS", "aston villa": "AVL", bournemouth: "BOU", brentford: "BRE", brighton: "BHA", "brighton and hove albion": "BHA", "brighton & hove albion": "BHA", "liverpool fc": "LIV",
  burnley: "BUR", chelsea: "CHE", "crystal palace": "CRY", everton: "EVE", fulham: "FUL", ipswich: "IPS", "ipswich town": "IPS",
  leeds: "LEE", "leeds united": "LEE", leicester: "LEI", "leicester city": "LEI", liverpool: "LIV", "luton town": "LUT",
  "manchester city": "MCI", "man city": "MCI", "manchester united": "MUN", "manchester utd": "MUN", "man utd": "MUN",
  "newcastle united": "NEW", "newcastle utd": "NEW", newcastle: "NEW", "nottingham forest": "NFO", "nottm forest": "NFO", "nott'm forest": "NFO",
  southampton: "SOU", sunderland: "SUN", "tottenham": "TOT", "tottenham hotspur": "TOT", spurs: "TOT", "west ham": "WHU", "west ham united": "WHU",
  wolves: "WOL", "wolverhampton wanderers": "WOL", coventry: "COV", "coventry city": "COV", "hull city": "HUL", hull: "HUL",
  "sheffield utd": "SHU", "sheffield united": "SHU", watford: "WAT", norwich: "NOR", "norwich city": "NOR", middlesbrough: "MID",
};
const clubShort = (t) => CLUB_SHORT[String(t || "").toLowerCase().replace(/^the /, "").trim()] || "";
function matchShooting(data, p) {
  if (!data || !p) return null;
  const rows = data.players;
  const full = normName(p.full_name), web = normName(p.web_name);
  const sameClub = (r) => !clubShort(r.team) || clubShort(r.team) === p.team_short;
  let hit = rows.find((r) => normName(r.name) === full) || rows.find((r) => normName(r.name) === web && sameClub(r));
  if (!hit) {
    // web_name is usually the surname: match a token of the source name, same club only
    const last = web.split(" ").pop();
    const cands = rows.filter((r) => clubShort(r.team) === p.team_short && normName(r.name).split(" ").includes(last));
    if (cands.length === 1) hit = cands[0];
  }
  if (!hit) {
    // Source uses a short/known-as name ("Alisson", "Jair", "Bruno Guimarães"): every source token
    // appears in the FPL full/web name, same club, unique
    const toks = new Set([...full.split(" "), ...web.split(" ")]);
    const cands = rows.filter((r) => clubShort(r.team) === p.team_short && normName(r.name).split(" ").every((t) => t && toks.has(t)));
    if (cands.length === 1) hit = cands[0];
  }
  return hit || null;
}



function setupAccessibleDialog(modalEl, { panelSelector = ".card, .team-sheet-panel, .bn-sheet-panel", focusTarget = null, onClose = null } = {}) {
  if (!modalEl || modalEl.dataset.a11yDialog) return null;
  modalEl.dataset.a11yDialog = "1";
  const panel = () => (panelSelector ? modalEl.querySelector(panelSelector) : modalEl) || modalEl;
  let returnFocus = null;
  const isOpen = () => !modalEl.classList.contains("hidden");
  const rememberOpener = () => {
    if (document.activeElement instanceof HTMLElement && !modalEl.contains(document.activeElement)) {
      returnFocus = document.activeElement;
    }
  };
  const close = () => {
    if (!isOpen()) return;
    modalEl.classList.add("hidden");
    onClose?.();
    const back = returnFocus;
    returnFocus = null;
    if (back && document.contains(back)) back.focus();
  };
  const open = () => {
    if (isOpen()) return;
    rememberOpener();
    modalEl.classList.remove("hidden");
    const target = typeof focusTarget === "function" ? focusTarget() : focusTarget ? modalEl.querySelector(focusTarget) : null;
    if (target instanceof HTMLElement) target.focus();
  };
  if (typeof MutationObserver !== "undefined") {
    new MutationObserver(() => {
      if (isOpen()) rememberOpener();
    }).observe(modalEl, { attributes: true, attributeFilter: ["class"] });
  }
  modalEl.addEventListener("click", (e) => {
    if (e.target === modalEl) close();
  });
  document.addEventListener(
    "keydown",
    (e) => {
      if (!isOpen()) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        close();
        return;
      }
      if (e.key === "Tab") {
        const container = panel();
        const focusable = [
          ...container.querySelectorAll('button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'),
        ].filter((el) => el.offsetParent !== null);
        if (!focusable.length) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (e.shiftKey && (document.activeElement === first || !container.contains(document.activeElement))) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && (document.activeElement === last || !container.contains(document.activeElement))) {
          e.preventDefault();
          first.focus();
        }
      }
    },
    true
  );
  return { open, close, isOpen };
}

function bindModalEvents() {
  const guide = setupAccessibleDialog($("#guideModal"), { panelSelector: ".card", focusTarget: "#closeGuideBtn" });
  $("#guideBtn")?.addEventListener("click", () => guide?.open());
  $("#closeGuideBtn")?.addEventListener("click", () => guide?.close());

  setupAccessibleDialog($("#playerDetailModal"), { panelSelector: "#playerDetailBody" });
  setupAccessibleDialog($("#sharePreviewModal"), { panelSelector: ".card" });
  setupAccessibleDialog($("#teamSheet"), { panelSelector: ".team-sheet-panel" });
  setupAccessibleDialog($("#bnSheet"), { panelSelector: ".bn-sheet-panel" });
}
