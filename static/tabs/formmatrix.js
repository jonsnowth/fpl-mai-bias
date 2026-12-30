/* FPL ไร้อคติ — Form vs Fixture 4-Quadrant Matrix (lazy-loaded via loadTabModule("formmatrix")).
 * Exposes window.FPLTabs.formmatrix = { render }.
 */
(function () {
"use strict";
// Phase 3 item 15: Position / Team filters for the matrix ("" = all); label mode; active quadrant list tab
const fxmFilter = { pos: "", team: "", labels: "auto", quad: "q-target", horizon: 1 };
const fxmHorizonCache = new Map();
const fxmHorizonPending = new Set();
const FXM_QUADS = [
  { key: "q-target", label: "🎯 ลุยได้", color: "#059669" },
  { key: "q-tough", label: "🟠 ของดีแต่คู่ยาก", color: "#d97706" },
  { key: "q-watch", label: "🔵 คู่ง่ายแต่ฟอร์มต่ำ", color: "#0ea5e9" },
  { key: "q-avoid", label: "🔴 หลีกเลี่ยง", color: "#e11d48" },
];

function fxmControlsHtml() {
  const teams = new Map();
  (state.playersIndex || []).forEach((p) => {
    if (!teams.has(String(p.team_id))) teams.set(String(p.team_id), p.team_short);
  });
  const teamOpts = [...teams.entries()]
    .sort((a, b) => String(a[1]).localeCompare(String(b[1])))
    .map(([id, short]) => `<option value="${id}" ${id === fxmFilter.team ? "selected" : ""}>${short}</option>`)
    .join("");
  const posOpts = Object.entries(BEST11_POS_NAMES)
    .map(([id, name]) => `<option value="${id}" ${id === fxmFilter.pos ? "selected" : ""}>${name}</option>`)
    .join("");
  const lblOpt = (v, t) => `<option value="${v}" ${fxmFilter.labels === v ? "selected" : ""}>${t}</option>`;
  const gwOpts = [1, 2, 3, 4, 5, 6, 7]
    .map((n) => `<option value="${n}" ${fxmFilter.horizon === n ? "selected" : ""}>รวม ${n} GW${n === 1 ? " ถัดไป" : " ข้างหน้า"}</option>`)
    .join("");
  return `
    <div class="fxm-filters">
      <select id="fxmHorizonSelect" aria-label="จำนวน GW">
        ${gwOpts}
      </select>
      <select id="fxmPosSelect" aria-label="ตำแหน่ง">
        <option value="">ทุกตำแหน่ง</option>
        ${posOpts}
      </select>
      <select id="fxmTeamSelect" aria-label="ทีม">
        <option value="">ทุกทีม</option>
        ${teamOpts}
      </select>
      <select id="fxmLabelSelect" aria-label="โหมดป้ายชื่อ">
        ${lblOpt("auto", "ป้ายชื่อ: อัตโนมัติ (ไม่ชน)")}
        ${lblOpt("target", "ป้ายชื่อ: เฉพาะลุยได้")}
        ${lblOpt("none", "ป้ายชื่อ: ซ่อนชื่อ")}
      </select>
    </div>`;
}

function fxmEnsureHorizonData(h) {
  if (h <= 1 || fxmHorizonCache.has(h) || fxmHorizonPending.has(h)) return;
  fxmHorizonPending.add(h);
  const mw = encodeURIComponent(getModelWeightsParam());
  const url = h === 6
    ? `/api/players?sort=horizon&limit=800&slim=1&mw=${mw}`
    : `/api/players?sort=horizon&limit=800&slim=1&horizon=${encodeURIComponent(h)}&mw=${mw}`;
  cachedApiGet(url, 5 * 60 * 1000)
    .then((data) => {
      const m = new Map();
      (data?.players || []).forEach((pl) => {
        m.set(Number(pl.id), Number(pl.horizon_xpts ?? pl.total_xpts ?? pl.xpts ?? 0));
      });
      fxmHorizonCache.set(h, m);
    })
    .catch((err) => {
      showError(`โหลดข้อมูล xPts ${h} GW ไม่สำเร็จ: ${err.message}`);
      fxmFilter.horizon = 1;
    })
    .finally(() => {
      fxmHorizonPending.delete(h);
      renderFormFixtureMatrix();
    });
}

function bindFxmFilters() {
  $("#fxmHorizonSelect")?.addEventListener("change", (e) => {
    const h = Math.max(1, Math.min(7, Number(e.target.value) || 1));
    fxmFilter.horizon = h;
    if (h > 1) fxmEnsureHorizonData(h);
    renderFormFixtureMatrix();
  });
  $("#fxmPosSelect")?.addEventListener("change", (e) => {
    fxmFilter.pos = e.target.value;
    renderFormFixtureMatrix();
  });
  $("#fxmTeamSelect")?.addEventListener("change", (e) => {
    fxmFilter.team = e.target.value;
    renderFormFixtureMatrix();
  });
  $("#fxmLabelSelect")?.addEventListener("change", (e) => {
    fxmFilter.labels = e.target.value;
    renderFormFixtureMatrix();
  });
}

// Pad a [lo, hi] data range by ~12% each side (and never collapse to zero width)
function fxmDomain(values, mustInclude) {
  let lo = Math.min(...values, mustInclude);
  let hi = Math.max(...values, mustInclude);
  const span = Math.max(hi - lo, 0.6);
  lo -= span * 0.12;
  hi += span * 0.12;
  return [lo, hi];
}

// Greedy label placement: try 8 directions at growing distances, keep the first box that hits no other
// label, dot or plot edge. Labels that cannot be placed are dropped (mode "auto") so nothing overlaps.
function fxmPlaceLabels(items, dots, bounds) {
  const placed = [];
  const hit = (a, b) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
  const dotBoxes = dots.map((d) => ({ x: d.x - 5, y: d.y - 5, w: 10, h: 10, id: d.id }));
  const dirs = [
    [1, 0], [-1, 0], [0, -1], [0, 1], [1, -1], [-1, -1], [1, 1], [-1, 1],
  ];
  items.forEach((it) => {
    const w = Math.max(18, it.text.length * 5.4 + 6);
    const h = 12;
    for (const dist of [7, 14, 22, 32]) {
      let done = false;
      for (const [dx, dy] of dirs) {
        const cx = it.x + dx * (dist + (dx ? w / 2 : 0));
        const cy = it.y + dy * (dist + (dy ? h / 2 : 0));
        const box = { x: cx - w / 2, y: cy - h / 2, w, h };
        if (box.x < bounds.l || box.x + w > bounds.r || box.y < bounds.t || box.y + h > bounds.b) continue;
        if (placed.some((p) => hit(box, p.box))) continue;
        if (dotBoxes.some((d) => d.id !== it.id && hit(box, d))) continue;
        placed.push({ ...it, box, lx: cx, ly: cy, leader: dist > 7 });
        done = true;
        break;
      }
      if (done) break;
    }
  });
  return placed;
}

function renderFormFixtureMatrix() {
  const card = $("#formFixtureCard");
  if (!card) return;
  const h = fxmFilter.horizon || 1;
  const easeHorizon = h === 1 ? FORM_MATRIX_HORIZON : h;
  const ease = fixtureEaseByTeam(state.fixturesData, easeHorizon);
  const hMap = h > 1 ? fxmHorizonCache.get(h) : null;
  if (h > 1 && !hMap) {
    fxmEnsureHorizonData(h);
    card.innerHTML = `<h2 style="margin-top:0;">🧭 Form vs Fixture (4 Quadrant)</h2>${fxmControlsHtml()}<p class="muted">กำลังคำนวณ xPts รวม ${h} GW ข้างหน้า...</p>`;
    bindFxmFilters();
    return;
  }
  const yValOf = (p) => (h > 1 ? Number(hMap.get(Number(p.id)) ?? 0) : Number(p.next_gw_xpts || 0));
  const yLabelShort = h > 1 ? `xPts รวม ${h} GW` : "xPts GW ถัดไป";
  const points = (state.playersIndex || [])
    .filter((p) => !OUT_STATUSES.has(String(p.status)) && ease.has(Number(p.team_id)))
    .filter((p) => !fxmFilter.pos || String(p.pos) === fxmFilter.pos)
    .filter((p) => !fxmFilter.team || String(p.team_id) === fxmFilter.team)
    .sort((a, b) => yValOf(b) - yValOf(a))
    .slice(0, FORM_MATRIX_TOP_N)
    .map((p) => ({ p, id: Number(p.id), x: ease.get(Number(p.team_id)), y: yValOf(p) }));

  if (!points.length) {
    card.innerHTML = `<h2 style="margin-top:0;">🧭 Form vs Fixture</h2>${fxmControlsHtml()}<p class="muted">${
      state.fixturesData ? "ไม่มีนักเตะที่ตรงกับตัวกรองนี้" : "กำลังโหลดตารางแข่งเพื่อคำนวณ Fixture Ease..."
    }</p>`;
    bindFxmFilters();
    return;
  }

  const W = 560;
  const H = 400;
  const pad = { l: 44, r: 14, t: 26, b: 40 };
  const plotW = W - pad.l - pad.r;
  const plotH = H - pad.t - pad.b;
  const xMid = 3;
  const ysSorted = points.map((pt) => pt.y).sort((a, b) => a - b);
  const yMid = ysSorted[Math.floor(ysSorted.length / 2)];
  // Dynamic axis zoom: data range + ~12% padding, always containing the quadrant split lines
  const [xMin, xMax] = fxmDomain(points.map((pt) => pt.x), xMid);
  const [yMin, yMax] = fxmDomain(points.map((pt) => pt.y), yMid);
  const sx = (v) => pad.l + ((v - xMin) / (xMax - xMin)) * plotW;
  const sy = (v) => pad.t + (1 - (v - yMin) / (yMax - yMin)) * plotH;
  const quadOf = (pt) => (pt.x >= xMid ? (pt.y >= yMid ? "q-target" : "q-watch") : pt.y >= yMid ? "q-tough" : "q-avoid");
  const colors = Object.fromEntries(FXM_QUADS.map((q) => [q.key, q.color]));
  const counts = { "q-target": 0, "q-watch": 0, "q-tough": 0, "q-avoid": 0 };
  points.forEach((pt) => {
    pt.q = quadOf(pt);
    counts[pt.q]++;
  });

  // Micro-jitter: dots within 4px of an earlier dot are fanned out on a small spiral (deterministic)
  const placedDots = [];
  points.forEach((pt) => {
    let px = sx(pt.x);
    let py = sy(pt.y);
    const near = placedDots.filter((d) => Math.hypot(d.x - px, d.y - py) < 4).length;
    if (near) {
      const a = near * 2.4;
      const r = 4.5 * Math.sqrt(near);
      px += Math.cos(a) * r;
      py += Math.sin(a) * r;
    }
    pt.px = px;
    pt.py = py;
    placedDots.push({ x: px, y: py, id: pt.id });
  });

  const lu = state.teamData?.lineup;
  const owned = new Set([...(lu?.starters || []), ...(lu?.bench || [])].map((p) => Number(p.id)));

  // Labels
  const labelSource =
    fxmFilter.labels === "none" ? [] : points.filter((pt) => fxmFilter.labels === "auto" || pt.q === "q-target");
  const labels = fxmPlaceLabels(
    [...labelSource].sort((a, b) => b.y - a.y).map((pt) => ({ id: pt.id, x: pt.px, y: pt.py, text: pt.p.web_name })),
    placedDots,
    { l: pad.l + 1, r: pad.l + plotW - 1, t: pad.t + 1, b: pad.t + plotH - 1 }
  );
  const labelSvg = labels
    .map(
      (l) =>
        `${l.leader ? `<line x1="${l.x.toFixed(1)}" y1="${l.y.toFixed(1)}" x2="${l.lx.toFixed(1)}" y2="${l.ly.toFixed(1)}" class="fxm-leader"/>` : ""}<text x="${l.lx.toFixed(1)}" y="${(l.ly + 3.5).toFixed(1)}" text-anchor="middle" class="fxm-label" data-i="${l.id}">${l.text}</text>`
    )
    .join("");

  const dotsSvg = points
    .map(
      (pt) => `
      <g class="fxm-dot" data-i="${pt.id}" tabindex="0">
        ${owned.has(pt.id) ? `<circle cx="${pt.px.toFixed(1)}" cy="${pt.py.toFixed(1)}" r="8.5" class="fxm-owned"/>` : ""}
        <circle cx="${pt.px.toFixed(1)}" cy="${pt.py.toFixed(1)}" r="5" fill="${colors[pt.q]}" class="fxm-pt"/>
        <circle cx="${pt.px.toFixed(1)}" cy="${pt.py.toFixed(1)}" r="12" class="fxm-hit"/>
      </g>`
    )
    .join("");

  const xMidPx = sx(xMid);
  const yMidPx = sy(yMid);
  const right = pad.l + plotW;
  const bottom = pad.t + plotH;
  const ticks = (lo, hi, n) => {
    const step = (hi - lo) / n;
    return Array.from({ length: n + 1 }, (_, i) => lo + step * i);
  };
  const xTicks = ticks(xMin, xMax, 4)
    .map((v) => `<text x="${sx(v).toFixed(1)}" y="${bottom + 14}" text-anchor="middle" class="fxm-tick">${v.toFixed(1)}</text>`)
    .join("");
  const yTicks = ticks(yMin, yMax, 4)
    .map((v) => `<text x="${pad.l - 6}" y="${(sy(v) + 3.5).toFixed(1)}" text-anchor="end" class="fxm-tick">${v.toFixed(1)}</text>`)
    .join("");

  const quadPts = points.filter((pt) => pt.q === fxmFilter.quad).sort((a, b) => b.y - a.y);
  const listHtml = quadPts.length
    ? quadPts
        .map(
          (pt, i) => `
        <button type="button" class="fxm-row${owned.has(pt.id) ? " is-owned" : ""}" data-i="${pt.id}">
          <span class="fxm-rank">${i + 1}</span>
          <span class="pos-pill pos-${pt.p.pos}">${BEST11_POS_NAMES[Number(pt.p.pos)] || ""}</span>
          <span class="fxm-name"><strong>${pt.p.web_name}</strong>${owned.has(pt.id) ? ' <span class="owned-badge">ในทีม</span>' : ""} <span class="muted">${pt.p.team_short}</span></span>
          <span class="fxm-num">${fmtCost(pt.p.now_cost)}</span>
          <span class="fxm-num"><strong>${pt.y.toFixed(1)}</strong></span>
          <span class="fxm-num muted">${pt.x.toFixed(2)}</span>
        </button>`
        )
        .join("")
    : `<div class="muted" style="padding:10px;">ไม่มีนักเตะในกลุ่มนี้</div>`;

  card.innerHTML = `
    <div class="section-toolbar fplr-header-card page-tools">
      <div>
        <h2 style="margin:0;">🧭 Form vs Fixture (4 Quadrant)</h2>
        <p class="muted to-tip" style="font-size:11.5px;margin:2px 0 0;">X = Fixture Ease ${easeHorizon} GW ข้างหน้า (ขวา = ง่าย) • Y = ${yLabelShort} (บน = สูง) • Top ${points.length} นักเตะ • แตะจุดเพื่อดูรายละเอียด</p>
      </div>
      ${fxmControlsHtml()}
    </div>
    <div class="fxm-wrap mt-12">
      <svg class="fxm-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="Form vs Fixture matrix">
        <rect x="${pad.l}" y="${pad.t}" width="${xMidPx - pad.l}" height="${yMidPx - pad.t}" class="fxm-q q-tough"/>
        <rect x="${xMidPx}" y="${pad.t}" width="${right - xMidPx}" height="${yMidPx - pad.t}" class="fxm-q q-target"/>
        <rect x="${pad.l}" y="${yMidPx}" width="${xMidPx - pad.l}" height="${bottom - yMidPx}" class="fxm-q q-avoid"/>
        <rect x="${xMidPx}" y="${yMidPx}" width="${right - xMidPx}" height="${bottom - yMidPx}" class="fxm-q q-watch"/>
        <line x1="${xMidPx}" y1="${pad.t}" x2="${xMidPx}" y2="${bottom}" class="fxm-axis"/>
        <line x1="${pad.l}" y1="${yMidPx}" x2="${right}" y2="${yMidPx}" class="fxm-axis"/>
        <text x="${pad.l + 4}" y="${pad.t - 8}" class="fxm-quad-label" fill="#b45309">ของดีแต่คู่ยาก (${counts["q-tough"]})</text>
        <text x="${right - 4}" y="${pad.t - 8}" text-anchor="end" class="fxm-quad-label" fill="#047857">🎯 ลุยได้ (${counts["q-target"]})</text>
        ${yTicks}${xTicks}
        <text x="${pad.l}" y="${H - 4}" class="fxm-tick">← ยาก</text>
        <text x="${right}" y="${H - 4}" text-anchor="end" class="fxm-tick">ง่าย →</text>
        <text x="${pad.l + plotW / 2}" y="${H - 4}" text-anchor="middle" class="fxm-tick">Fixture Ease</text>
        <text transform="translate(11 ${pad.t + plotH / 2}) rotate(-90)" text-anchor="middle" class="fxm-tick">${yLabelShort} ↑</text>
        ${dotsSvg}
        ${labelSvg}
      </svg>
      <div class="fxm-tip hidden" role="tooltip"></div>
    </div>
    <div class="muted fxm-foot to-tip">เส้นแบ่ง: Ease ${xMid} (FDR กลาง) และ xPts มัธยฐาน ${yMid.toFixed(1)} • แกนซูมตามข้อมูลที่กรอง • วงแหวนส้ม = นักเตะในทีมคุณ${
      fxmFilter.labels === "auto" && labels.length < labelSource.length ? ` • ซ่อนป้าย ${labelSource.length - labels.length} ชื่อที่จะชนกัน` : ""
    }</div>
    <div class="fxm-tabs" role="tablist">
      ${FXM_QUADS.map(
        (q) => `<button type="button" class="${q.key === fxmFilter.quad ? "is-active" : ""}" data-fxm-quad="${q.key}" style="--qc:${q.color}">${q.label} <b>${counts[q.key]}</b></button>`
      ).join("")}
    </div>
    <div class="fxm-list">
      <div class="fxm-list-head"><span>#</span><span></span><span>นักเตะ</span><span class="fxm-num">ราคา</span><span class="fxm-num">xPts</span><span class="fxm-num">Ease</span></div>
      ${listHtml}
    </div>`;
  bindFxmFilters();

  // Tooltip + highlight (hover / tap a dot, or tap a row in the quadrant list)
  const wrap = card.querySelector(".fxm-wrap");
  const svg = card.querySelector(".fxm-svg");
  const tip = card.querySelector(".fxm-tip");
  const byId = new Map(points.map((pt) => [pt.id, pt]));
  const showTip = (id) => {
    const pt = byId.get(Number(id));
    if (!pt) return;
    svg.querySelectorAll(".fxm-dot.is-hl").forEach((g) => g.classList.remove("is-hl"));
    const g = svg.querySelector(`.fxm-dot[data-i="${pt.id}"]`);
    g?.classList.add("is-hl");
    if (g) svg.appendChild(g); // draw on top
    const posName = BEST11_POS_NAMES[Number(pt.p.pos)] || "";
    tip.innerHTML = `<strong>${pt.p.web_name}</strong> <span class="muted">${pt.p.team_short} • ${posName}</span>
      <div>ราคา <b>${fmtCost(pt.p.now_cost)}</b> • xPts <b>${pt.y.toFixed(1)}</b> • Ease <b>${pt.x.toFixed(2)}</b></div>
      ${owned.has(pt.id) ? '<div class="fxm-tip-own">✓ อยู่ในทีมของคุณ</div>' : ""}`;
    tip.classList.remove("hidden");
    const sr = svg.getBoundingClientRect();
    const wr = wrap.getBoundingClientRect();
    const scale = sr.width / W;
    const left = sr.left - wr.left + pt.px * scale;
    const top = sr.top - wr.top + pt.py * scale;
    const tw = tip.offsetWidth;
    tip.style.left = `${Math.max(4, Math.min(wr.width - tw - 4, left - tw / 2))}px`;
    tip.style.top = `${top - tip.offsetHeight - 12 < 0 ? top + 14 : top - tip.offsetHeight - 12}px`;
  };
  const hideTip = () => {
    tip.classList.add("hidden");
    svg.querySelectorAll(".fxm-dot.is-hl").forEach((g) => g.classList.remove("is-hl"));
  };
  svg.addEventListener("pointerover", (e) => {
    const g = e.target.closest("[data-i]");
    if (g && e.pointerType === "mouse") showTip(g.dataset.i);
  });
  svg.addEventListener("pointerleave", (e) => {
    if (e.pointerType === "mouse") hideTip();
  });
  svg.addEventListener("click", (e) => {
    const g = e.target.closest("[data-i]");
    if (g) showTip(g.dataset.i);
    else hideTip();
  });
  card.querySelectorAll("[data-fxm-quad]").forEach((b) =>
    b.addEventListener("click", () => {
      fxmFilter.quad = b.dataset.fxmQuad;
      renderFormFixtureMatrix();
    })
  );
  card.querySelectorAll(".fxm-row[data-i]").forEach((row) =>
    row.addEventListener("click", () => {
      card.querySelectorAll(".fxm-row.is-active").forEach((r) => r.classList.remove("is-active"));
      row.classList.add("is-active");
      wrap.scrollIntoView({ behavior: "smooth", block: "center" });
      setTimeout(() => showTip(row.dataset.i), 250);
    })
  );
}

window.FPLTabs = window.FPLTabs || {};
window.FPLTabs.formmatrix = { render: renderFormFixtureMatrix };
})();
