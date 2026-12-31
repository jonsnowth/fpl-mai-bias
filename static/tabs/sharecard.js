/* FPL ไร้อคติ — Share Card & GW Summary Canvas exporter (lazy-loaded via loadTabModule("sharecard")).
 * Exposes window.FPLTabs.sharecard = { shareGwSummaryCard, exportNodeAsPng, deliverShareImage }.
 */
(function () {
"use strict";

function canvasToPngBlob(canvas) {
  return new Promise((resolve, reject) => {
    if (!canvas || typeof canvas.toBlob !== "function") {
      reject(new Error("เบราว์เซอร์ไม่รองรับการสร้างไฟล์ PNG"));
      return;
    }
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("สร้างไฟล์ PNG ไม่สำเร็จ"))), "image/png");
  });
}

// Opens a preview modal (#sharePreviewModal) showing the generated PNG.
// Actions: download PNG, share (only when the browser can share files), close.
// Closing (button, backdrop, Escape) removes the modal and revokes the object URL.
// Resolves with "previewed" once the modal is closed.
// Feature 7: auto Thai summary card of the last finished GW, drawn on canvas (no html2canvas needed)
function gwSummaryFacts(mgr, lineup) {
  const hist = (mgr?.rank_history || []).filter((h) => h.pts != null);
  if (!hist.length) return null;
  const last = hist[hist.length - 1];
  const prev = hist[hist.length - 2];
  const avg = hist.reduce((s, h) => s + h.pts, 0) / hist.length;
  const best = hist.reduce((b, h) => (h.pts > b.pts ? h : b), hist[0]);
  const rankDelta = prev?.rank && last.rank ? prev.rank - last.rank : null;
  const transfers = (mgr.transfer_history || []).filter((t) => t.gw === last.gw);
  // median, not mean: one huge GW (e.g. a chip week) would make every normal week look bad
  const sorted = hist.map((h) => h.pts).sort((a, b) => a - b);
  const med = sorted.length % 2 ? sorted[(sorted.length - 1) / 2] : (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2;
  const diff = last.pts - med;
  const rankPct = rankDelta && prev?.rank ? (rankDelta / prev.rank) * 100 : 0;
  let headline;
  if (best.gw === last.gw && hist.length > 2) headline = "🔥 สถิติดีที่สุดของฤดูกาล!";
  else if (diff >= 12) headline = "🔥 สัปดาห์ระเบิด!";
  else if (diff >= 4 || rankPct >= 10) headline = "📈 สัปดาห์ที่ดี";
  else if (diff > -6 || rankPct > 0) headline = "😐 สัปดาห์กลางๆ";
  else headline = "🥲 สัปดาห์ที่ต้องลืม";
  const lines = [];
  lines.push(diff === 0 ? `ทำได้ ${last.pts} แต้ม เท่ากับปกติของตัวเอง` : `ทำได้ ${last.pts} แต้ม ${diff > 0 ? "มากกว่า" : "น้อยกว่า"}ปกติของตัวเอง ${Math.abs(diff).toFixed(0)} แต้ม`);
  if (rankDelta) {
    const pct = Math.abs(rankDelta / prev.rank) * 100;
    lines.push(rankDelta > 0 ? `อันดับโลกขึ้น ${rankDelta.toLocaleString()} อันดับ (${pct.toFixed(0)}%) 🟢` : `อันดับโลกลง ${(-rankDelta).toLocaleString()} อันดับ 🔴`);
  }
  if (transfers.length) lines.push(`ย้ายตัว ${transfers.length} คน: ${transfers.slice(0, 2).map((t) => `${t.out_name} → ${t.in_name}`).join(", ")}${transfers.length > 2 ? " …" : ""}`);
  else lines.push("ไม่ได้ย้ายตัว เก็บสิทธิ์ไว้");
  const cap = (lineup?.starters || []).find((p) => p.is_captain);
  const next = cap
    ? { name: cap.web_name, fix: cap.fixture?.label || "", xpts: cap.xpts, p10: cap.range?.p_ge10, gw: lineup.gw }
    : null;
  return { last, hist, avg, best, rankDelta, headline, lines, next, total: mgr.overall_points, team: mgr.team_name || "FPL" };
}

function getShareTheme(t) {
  if (t === "dark" || t === "light") return t;
  return document.documentElement.dataset.theme === "dark" ? "dark" : "light";
}

function sharePalette(t) {
  return getShareTheme(t) === "dark"
    ? {
        bg1: "#0c0f14",
        bg2: "#151922",
        card: "rgba(255,255,255,0.06)",
        border: "rgba(148,163,184,0.22)",
        text: "#f1f5f9",
        sub: "#94a3b8",
        brand: "#f97316",
        brandSoft: "rgba(249,115,22,0.16)",
        pos: "#34d399",
        posSoft: "rgba(52,211,153,0.14)",
        neg: "#fb7185",
        barBg: "rgba(148,163,184,0.32)",
      }
    : {
        bg1: "#f5f7fa",
        bg2: "#e8eef5",
        card: "#ffffff",
        border: "#cbd5e1",
        text: "#0f172a",
        sub: "#475569",
        brand: "#c2410c",
        brandSoft: "rgba(194,65,12,0.10)",
        pos: "#047857",
        posSoft: "rgba(5,150,105,0.10)",
        neg: "#be123c",
        barBg: "#cbd5e1",
      };
}

function drawRoundedRect(x, rx, ry, rw, rh, rad) {
  x.beginPath();
  if (x.roundRect) x.roundRect(rx, ry, rw, rh, rad);
  else x.rect(rx, ry, rw, rh);
}

async function renderGwSummaryCardBlob(f, theme) {
  try { await document.fonts?.ready; } catch {}
  const pal = sharePalette(theme);
  const W = 1080, H = 1350, P = 72;
  const c = document.createElement("canvas");
  c.width = W; c.height = H;
  const x = c.getContext("2d");
  const font = getComputedStyle(document.body).fontFamily || "sans-serif";
  const F = (w, px) => `${w} ${px}px ${font}`;
  const g = x.createLinearGradient(0, 0, W, H);
  g.addColorStop(0, pal.bg1); g.addColorStop(1, pal.bg2);
  x.fillStyle = g; x.fillRect(0, 0, W, H);
  // Top editorial accent bar
  x.fillStyle = pal.brand; x.fillRect(0, 0, W, 12);
  x.textBaseline = "top";
  x.fillStyle = pal.sub; x.font = F(700, 32);
  x.fillText(`สรุป GW${f.last.gw} • ${f.team}`, P, 68);
  x.fillStyle = pal.text; x.font = F(800, 56);
  x.fillText(f.headline, P, 122);
  // big score
  x.fillStyle = pal.pos; x.font = F(900, 212);
  x.fillText(String(f.last.pts), P - 8, 215);
  const sw = x.measureText(String(f.last.pts)).width;
  x.fillStyle = pal.sub; x.font = F(700, 46);
  x.fillText("แต้ม", P + sw + 12, 362);
  // stat tiles
  const tiles = [
    ["อันดับโลก", f.last.rank ? f.last.rank.toLocaleString() : "–"],
    ["แต้มรวม", f.total != null ? String(f.total) : "–"],
    ["เฉลี่ย/GW", f.avg.toFixed(1)],
  ];
  const tw = (W - P * 2 - 40) / 3;
  tiles.forEach(([k, v], i) => {
    const tx = P + i * (tw + 20), ty = 480;
    x.fillStyle = pal.card; x.strokeStyle = pal.border; x.lineWidth = 2;
    drawRoundedRect(x, tx, ty, tw, 130, 22); x.fill(); x.stroke();
    x.fillStyle = pal.sub; x.font = F(600, 26); x.fillText(k, tx + 24, ty + 22);
    x.fillStyle = pal.text; x.font = F(800, 44); x.fillText(v, tx + 24, ty + 62);
  });
  // points bars, last 10 GWs
  const bars = f.hist.slice(-10);
  const maxPts = Math.max(...bars.map((h) => h.pts), 1);
  const bx = P, by = 660, bh = 190, bw = (W - P * 2) / Math.max(1, bars.length);
  bars.forEach((h, i) => {
    const hgt = Math.max(4, (h.pts / maxPts) * (bh - 40));
    x.fillStyle = h.gw === f.last.gw ? pal.pos : pal.barBg;
    x.fillRect(bx + i * bw + 8, by + bh - 30 - hgt, bw - 16, hgt);
    x.fillStyle = pal.sub; x.font = F(600, 22);
    x.textAlign = "center"; x.fillText(String(h.gw), bx + i * bw + bw / 2, by + bh - 24); x.textAlign = "left";
  });
  // summary lines
  x.fillStyle = pal.text; x.font = F(600, 34);
  let ly = 890;
  f.lines.forEach((l) => { x.fillText(`• ${l}`.slice(0, 62), P, ly); ly += 56; });
  // next GW captain
  if (f.next) {
    const cy = Math.max(ly + 20, 1086);
    x.fillStyle = pal.posSoft; x.strokeStyle = pal.pos; x.lineWidth = 2;
    drawRoundedRect(x, P, cy, W - P * 2, 124, 22); x.fill(); x.stroke();
    x.fillStyle = pal.pos; x.font = F(700, 28); x.fillText(`กัปตัน GW${f.next.gw}`, P + 28, cy + 20);
    x.fillStyle = pal.text; x.font = F(800, 38);
    x.fillText(`${f.next.name} ${f.next.fix} • ${Number(f.next.xpts || 0).toFixed(1)} xPts${f.next.p10 != null ? ` • 10+ ${Math.round(f.next.p10)}%` : ""}`, P + 28, cy + 62);
  }
  x.fillStyle = pal.sub; x.font = F(600, 26);
  x.fillText("FPL NBA NO BIAS • fplnba.web.app", P, H - 68);
  return new Promise((r) => c.toBlob(r, "image/png"));
}

async function shareGwSummaryCard(theme) {
  const mgr = state.teamData?.manager;
  const f = gwSummaryFacts(mgr, state.teamData?.lineup);
  if (!f) return showError("โหลดทีมก่อน แล้วค่อยกดการ์ดสรุป GW ครับ");
  const initialTheme = getShareTheme(theme);
  const blob = await renderGwSummaryCardBlob(f, initialTheme);
  if (!blob) return showError("สร้างรูปไม่สำเร็จ กรุณาลองใหม่ครับ");
  return deliverShareImage(blob, `fpl-gw${f.last.gw}-summary.png`, {
    initialTheme,
    onRenderTheme: (nextTheme) => renderGwSummaryCardBlob(f, nextTheme),
  });
}

async function renderPostReviewCardBlob(r, theme) {
  try { await document.fonts?.ready; } catch {}
  const pal = sharePalette(theme);
  const W = 1080, H = 1350, P = 72;
  const c = document.createElement("canvas");
  c.width = W; c.height = H;
  const x = c.getContext("2d");
  const font = getComputedStyle(document.body).fontFamily || "sans-serif";
  const F = (w, px) => `${w} ${px}px ${font}`;
  const g = x.createLinearGradient(0, 0, W, H);
  g.addColorStop(0, pal.bg1); g.addColorStop(1, pal.bg2);
  x.fillStyle = g; x.fillRect(0, 0, W, H);
  x.fillStyle = pal.brand; x.fillRect(0, 0, W, 12);
  x.textBaseline = "top";
  const s = r.summary || {};
  const luck = r.luck || null;
  const cap = r.captaincy || {};
  const br = r.bench_regret || {};
  const tr = r.transfers || {};
  const v = r.verdict || {};
  const isFull = r.mode === "full" && luck != null;
  const teamName = state.teamData?.manager?.team_name || "FPL";
  const signed = (n) => `${n >= 0 ? "+" : ""}${n}`;

  x.fillStyle = pal.sub; x.font = F(700, 30);
  x.fillText(`POST-GW REVIEW • GW${r.gw} • ${teamName}`, P, 68);
  x.fillStyle = pal.text; x.font = F(800, 52);
  x.fillText(String(v.label || "Luck vs Skill Scorecard").slice(0, 34), P, 120);

  x.fillStyle = pal.pos; x.font = F(900, 188);
  x.fillText(String(s.actual_net_pts ?? "-"), P - 6, 206);
  const sw = x.measureText(String(s.actual_net_pts ?? "-")).width;
  x.fillStyle = pal.sub; x.font = F(700, 42);
  x.fillText(`แต้มสุทธิ (Gross ${s.actual_gross_pts ?? "-"})`, P + sw + 18, 326);

  const tiles = [
    ["Luck vs xPts", isFull ? signed(Number(luck.luck_delta).toFixed(1)) : "–", isFull ? Number(luck.luck_delta) >= 0 ? pal.pos : pal.neg : pal.sub],
    ["Luck %ile", isFull ? `P${Math.round(Number(luck.luck_percentile))}` : "Audit", pal.brand],
    ["เสียโอกาส", (Number(cap.cap_pts_lost || 0) + Number(br.bench_regret || 0)) ? `−${Number(cap.cap_pts_lost || 0) + Number(br.bench_regret || 0)}` : "0", (Number(cap.cap_pts_lost || 0) + Number(br.bench_regret || 0)) > 0 ? pal.neg : pal.pos],
  ];
  const tw = (W - P * 2 - 40) / 3;
  tiles.forEach(([k, val, col], i) => {
    const tx = P + i * (tw + 20), ty = 456;
    x.fillStyle = pal.card; x.strokeStyle = pal.border; x.lineWidth = 2;
    drawRoundedRect(x, tx, ty, tw, 138, 22); x.fill(); x.stroke();
    x.fillStyle = pal.sub; x.font = F(600, 26); x.fillText(k, tx + 24, ty + 24);
    x.fillStyle = col; x.font = F(800, 48); x.fillText(val, tx + 24, ty + 66);
  });

  // P10–P90 Range Bar (when pre-deadline snapshot exists)
  let cy = 636;
  if (isFull && luck.team_p10 != null && luck.team_p90 != null) {
    const p10 = Number(luck.team_p10), p90 = Number(luck.team_p90), act = Number(s.actual_gross_pts ?? s.actual_net_pts ?? 0);
    const lo = Math.min(p10, act) - 5, hi = Math.max(p90, act) + 5;
    const span = Math.max(10, hi - lo);
    const bx = P, bw = W - P * 2;
    x.fillStyle = pal.card; x.strokeStyle = pal.border; x.lineWidth = 2;
    drawRoundedRect(x, bx, cy, bw, 138, 22); x.fill(); x.stroke();
    x.fillStyle = pal.sub; x.font = F(700, 26);
    x.fillText(`ช่วงคะแนนคาดหวัง P10–P90 (${Math.round(p10)}–${Math.round(p90)}) vs จริง ${act}`, bx + 28, cy + 24);
    const tx = bx + 28, ty = cy + 82, twBar = bw - 56;
    x.fillStyle = pal.barBg;
    drawRoundedRect(x, tx, ty, twBar, 18, 9); x.fill();
    const x10 = tx + ((p10 - lo) / span) * twBar;
    const x90 = tx + ((p90 - lo) / span) * twBar;
    x.fillStyle = pal.brandSoft;
    drawRoundedRect(x, x10, ty - 4, Math.max(8, x90 - x10), 26, 12); x.fill();
    const xa = tx + ((act - lo) / span) * twBar;
    x.fillStyle = Number(luck.luck_delta) >= 0 ? pal.pos : pal.neg;
    x.beginPath(); x.arc(xa, ty + 9, 14, 0, Math.PI * 2); x.fill();
    cy += 170;
  }

  // 3 decision rows
  const items = [
    ["กัปตัน", `${cap.cap_name || "-"} (${cap.cap_actual_pts ?? 0} แต้ม)`, Number(cap.cap_pts_lost || 0) ? `เสียโอกาส −${cap.cap_pts_lost}` : "เลือกถูก ✓", Number(cap.cap_pts_lost || 0) ? pal.neg : pal.pos],
    ["ตัวจริง / สำรอง", r.active_chip === "bboost" ? "Bench Boost (นับ 15 คน)" : Number(br.bench_regret || 0) > 0 ? `Bench Regret ${br.bench_regret} แต้ม` : "จัด XI เหมาะสม", Number(br.bench_regret || 0) > 0 ? pal.neg : pal.pos],
    ["การย้ายตัว", tr.count ? `${tr.count} ดีล${tr.hit_cost ? ` (hit −${tr.hit_cost})` : ""}` : "เก็บ FT", tr.count ? `${signed(Number(tr.net_pts || 0))} แต้ม` : "0", Number(tr.net_pts || 0) >= 0 ? pal.pos : pal.neg],
  ];
  items.forEach(([label, desc, badge, col]) => {
    x.fillStyle = pal.card; x.strokeStyle = pal.border; x.lineWidth = 2;
    drawRoundedRect(x, P, cy, W - P * 2, 118, 22); x.fill(); x.stroke();
    x.fillStyle = pal.sub; x.font = F(700, 26); x.fillText(label, P + 28, cy + 20);
    x.fillStyle = pal.text; x.font = F(700, 34); x.fillText(String(desc).slice(0, 36), P + 28, cy + 56);
    x.textAlign = "right"; x.fillStyle = col; x.font = F(800, 34); x.fillText(badge, W - P - 28, cy + 44); x.textAlign = "left";
    cy += 138;
  });

  x.fillStyle = pal.sub; x.font = F(600, 26);
  x.fillText("FPL NBA NO BIAS • fplnba.web.app", P, H - 68);
  return new Promise((res) => c.toBlob(res, "image/png"));
}

async function sharePostReviewCard(r, theme) {
  if (!r || !r.gw) return showError("โหลดสรุปหลังจบ GW ก่อนครับ");
  const initialTheme = getShareTheme(theme);
  const blob = await renderPostReviewCardBlob(r, initialTheme);
  if (!blob) return showError("สร้างรูปไม่สำเร็จ กรุณาลองใหม่ครับ");
  return deliverShareImage(blob, `fpl-gw${r.gw}-review.png`, {
    initialTheme,
    onRenderTheme: (nextTheme) => renderPostReviewCardBlob(r, nextTheme),
  });
}

function deliverShareImage(blob, filename, opts = {}) {
  return new Promise((resolve) => {
    document.getElementById("sharePreviewModal")?.classList.add("hidden");
    document.getElementById("sharePreviewOverlay")?.remove();

    let currentBlob = blob;
    let currentUrl = URL.createObjectURL(currentBlob);
    let currentTheme = getShareTheme(opts.initialTheme);
    let closed = false;
    const uiPal = sharePalette(getShareTheme());

    const canShareFile = (() => {
      try {
        return (
          typeof File === "function" &&
          !!navigator.canShare &&
          navigator.canShare({ files: [new File([currentBlob], filename, { type: "image/png" })] })
        );
      } catch {
        return false;
      }
    })();

    const overlay = document.createElement("div");
    overlay.id = "sharePreviewOverlay";
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    overlay.setAttribute("aria-label", "พรีวิวรูปแชร์ทีม");
    overlay.style.cssText =
      "position:fixed;inset:0;z-index:10000;display:flex;align-items:center;justify-content:center;padding:16px;box-sizing:border-box;background:rgba(15,23,42,0.72);";

    const card = document.createElement("div");
    card.style.cssText =
      `position:relative;width:100%;max-width:500px;max-height:100%;overflow:auto;box-sizing:border-box;padding:16px;border-radius:16px;background:${uiPal.bg1 === "#0c0f14" ? "#151922" : "#ffffff"};color:${uiPal.text};border:1px solid ${uiPal.border};display:flex;flex-direction:column;gap:12px;box-shadow:0 20px 50px rgba(0,0,0,0.35);`;

    const header = document.createElement("div");
    header.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:8px;";

    const title = document.createElement("strong");
    title.textContent = "พรีวิวรูปแชร์";
    title.style.cssText = "font-size:16px;";

    const closeX = document.createElement("button");
    closeX.type = "button";
    closeX.setAttribute("aria-label", "ปิด");
    closeX.textContent = "✕";
    closeX.style.cssText =
      `border:1px solid ${uiPal.border};background:transparent;color:${uiPal.text};width:32px;height:32px;border-radius:8px;font-size:16px;cursor:pointer;`;

    header.append(title, closeX);

    const img = document.createElement("img");
    img.src = currentUrl;
    img.alt = filename;
    img.style.cssText =
      "display:block;max-width:100%;max-height:64vh;object-fit:contain;border-radius:10px;margin:0 auto;";

    let themeBar = null;
    if (typeof opts.onRenderTheme === "function") {
      themeBar = document.createElement("div");
      themeBar.setAttribute("role", "group");
      themeBar.setAttribute("aria-label", "เลือกธีมการ์ดแชร์");
      themeBar.style.cssText =
        `display:inline-flex;align-self:center;padding:3px;gap:3px;border-radius:10px;border:1px solid ${uiPal.border};background:${uiPal.bg1 === "#0c0f14" ? "#0c0f14" : "#f1f5f9"};`;
      const mkBtn = (mode, label) => {
        const b = document.createElement("button");
        b.type = "button";
        b.dataset.shareTheme = mode;
        b.textContent = label;
        b.setAttribute("aria-pressed", String(currentTheme === mode));
        b.style.cssText =
          `border:none;padding:5px 12px;border-radius:7px;font-size:12.5px;font-weight:700;cursor:pointer;background:${currentTheme === mode ? (uiPal.bg1 === "#0c0f14" ? "#262f42" : "#ffffff") : "transparent"};color:${uiPal.text};`;
        b.addEventListener("click", async () => {
          if (currentTheme === mode) return;
          currentTheme = mode;
          themeBar.querySelectorAll("button").forEach((el) => {
            const active = el.dataset.shareTheme === mode;
            el.setAttribute("aria-pressed", String(active));
            el.style.background = active ? (uiPal.bg1 === "#0c0f14" ? "#262f42" : "#ffffff") : "transparent";
          });
          try {
            const nextBlob = await opts.onRenderTheme(mode);
            if (!nextBlob || closed) return;
            const prevUrl = currentUrl;
            currentBlob = nextBlob;
            currentUrl = URL.createObjectURL(currentBlob);
            img.src = currentUrl;
            URL.revokeObjectURL(prevUrl);
          } catch (err) {
            console.warn("theme re-render failed:", err);
          }
        });
        return b;
      };
      themeBar.append(mkBtn("light", "☀️ สว่าง"), mkBtn("dark", "🌙 มืด"));
    }

    const actions = document.createElement("div");
    actions.style.cssText = "display:flex;flex-wrap:wrap;justify-content:flex-end;gap:8px;";

    const btnStyle =
      `border:1px solid ${uiPal.border};padding:10px 14px;border-radius:10px;font-size:14px;font-weight:600;cursor:pointer;background:transparent;color:${uiPal.text};`;
    const btnPrimaryStyle =
      "border:none;padding:10px 14px;border-radius:10px;font-size:14px;font-weight:700;cursor:pointer;background:#c2410c;color:#ffffff;";

    const downloadFile = () => {
      const a = document.createElement("a");
      a.href = currentUrl;
      a.download = filename;
      a.rel = "noopener";
      document.body.appendChild(a);
      a.click();
      a.remove();
      showQuickToast?.("บันทึกรูปแล้ว");
    };

    const downloadBtn = document.createElement("button");
    downloadBtn.type = "button";
    downloadBtn.textContent = "💾 ดาวน์โหลด PNG";
    downloadBtn.style.cssText = btnPrimaryStyle;
    downloadBtn.addEventListener("click", downloadFile);
    actions.append(downloadBtn);

    if (canShareFile) {
      const shareBtn = document.createElement("button");
      shareBtn.type = "button";
      shareBtn.textContent = "📤 แชร์";
      shareBtn.style.cssText = btnPrimaryStyle;
      shareBtn.addEventListener("click", async () => {
        try {
          const file = new File([currentBlob], filename, { type: "image/png" });
          await navigator.share({ files: [file], title: filename });
        } catch (err) {
          if (err?.name !== "AbortError") {
            console.warn("share failed, falling back to download:", err);
            downloadFile();
          }
        }
      });
      actions.append(shareBtn);
    }

    const doneBtn = document.createElement("button");
    doneBtn.type = "button";
    doneBtn.textContent = "ปิด";
    doneBtn.style.cssText = btnStyle;
    actions.append(doneBtn);

    card.append(header);
    if (themeBar) card.append(themeBar);
    card.append(img, actions);
    overlay.append(card);

    const onKeyDown = (e) => {
      if (e.key === "Escape") close();
    };

    function close() {
      if (closed) return;
      closed = true;
      document.removeEventListener("keydown", onKeyDown);
      overlay.remove();
      URL.revokeObjectURL(currentUrl);
      resolve("previewed");
    }

    closeX.addEventListener("click", close);
    doneBtn.addEventListener("click", close);
    overlay.addEventListener("click", (e) => {
      if (e.target === overlay) close();
    });
    document.addEventListener("keydown", onKeyDown);

    document.body.appendChild(overlay);
    downloadBtn.focus();
  });
}


  const exportNodeAsPng = async (selector, filename, isLive = false, triggerBtn = null) => {
    if (typeof window.html2canvas !== "function") {
      try {
        await loadHtml2Canvas(); // ~194 KB, only fetched the first time someone shares an image
      } catch {
        return showError("โหลดเครื่องมือแชร์รูปไม่สำเร็จ กรุณาลองใหม่ครับ");
      }
    }
    const mgr = state.teamData?.manager || {};
    const mgrName = mgr.team_name || "FPL NBA";
    const posLabel = { 1: "GKP", 2: "DEF", 3: "MID", 4: "FWD" };

    let starters = [];
    let bench = [];
    let gwNum = "";
    let scoreHeadline = "";
    let unit = "pts";

    if (isLive && state.lastLiveData) {
      const lv = state.lastLiveData;
      const all = lv.players || [];
      starters = all.filter((p) => p.mult > 0).map((p) => ({
        ...p,
        scoreVal: p.pts * Math.max(1, p.mult),
        isCap: p.mult >= 2,
        isVc: Boolean(p.is_vice),
      }));
      bench = all.filter((p) => p.mult === 0);
      gwNum = lv.gw || state.overview?.gw_ctx?.current_gw || "";
      scoreHeadline = `${lv.total_live_pts ?? 0} Points`;
      unit = "pts";
    } else if (state.teamData?.lineup) {
      const lu = typeof effectivePitchLineup === "function" ? effectivePitchLineup(state.teamData.lineup) : state.teamData.lineup;
      starters = (lu.starters || []).map((p) => ({
        ...p,
        scoreVal: Number((Number(p.xpts || 0) * (p.is_captain ? 2 : 1)).toFixed(1)),
        isCap: Boolean(p.is_captain),
        isVc: Boolean(p.is_vice_captain),
      }));
      bench = lu.bench || [];
      const baseGw = Number(state.overview?.gw_ctx?.next_gw || lu.gw || 0);
      gwNum = baseGw ? baseGw + Number(state.pitchGwOffset || 0) : "";
      if (Number(state.pitchGwOffset || 0) > 0 && typeof estGwXpts === "function") {
        starters = starters.map((p) => ({
          ...p,
          scoreVal: Number((estGwXpts(p, Number(state.pitchGwOffset)) * (p.is_captain ? 2 : 1)).toFixed(1)),
        }));
        scoreHeadline = `${starters.reduce((s, p) => s + Number(p.scoreVal || 0), 0).toFixed(1)} xPts`;
      } else {
        scoreHeadline = `${Number(lu.starting_xpts_with_captain || 0).toFixed(1)} xPts`;
      }
      unit = "xPts";
    } else {
      return showError("กรุณาโหลดข้อมูลทีมก่อนสร้างการ์ดแชร์ครับ");
    }

    if (!starters.length) return showError("ไม่พบรายชื่อผู้เล่นตัวจริง");

    const topP = [...starters].sort((a, b) => Number(b.scoreVal) - Number(a.scoreVal))[0];
    const capP = starters.find((p) => p.isCap) || starters[0];
    const vcP = starters.find((p) => p.isVc) || starters[1] || starters[0];
    const totalNum = Math.max(1, starters.reduce((s, p) => s + Number(p.scoreVal || 0), 0));
    const topPct = ((Number(topP.scoreVal || 0) / totalNum) * 100).toFixed(1);
    const rows = { 1: [], 2: [], 3: [], 4: [] };
    starters.forEach((p) => (rows[p.pos] || rows[3]).push(p));
    const formation = `${rows[2].length}-${rows[3].length}-${rows[4].length}`;

    const eventIcons = (p) => {
      const icons = [];
      if (Number(p.goals_scored || 0) > 0) icons.push("⚽".repeat(Math.min(3, Number(p.goals_scored))));
      if (Number(p.assists || 0) > 0) icons.push("🅰️".repeat(Math.min(3, Number(p.assists))));
      if (Number(p.clean_sheets || 0) > 0 && Number(p.pos) <= 3) icons.push("🧤");
      if (Number(p.defensive_contribution || 0) >= 10) icons.push("🛡️");
      return icons.join("");
    };

    const pitchCard = (p, rowLen = 4) => {
      const compact = rowLen <= 3;
      const cardPct = rowLen >= 5 ? "18.8%" : "22.5%";
      const ev = eventIcons(p);
      const isGk = p.pos === 1;
      const badgeStyle =
        "position:absolute;top:-4px;right:-4px;width:28px;height:28px;border-radius:50%;background:#37003c;color:#fff;font-size:15px;font-weight:900;display:flex;align-items:center;justify-content:center;border:1.5px solid #fff;box-sizing:border-box;";
      const badge = p.isCap
        ? `<span style="${badgeStyle}">C</span>`
        : p.isVc
        ? `<span style="${badgeStyle}">V</span>`
        : "";
      const isStar = Number(p.id) === Number(topP.id);
      const pts = Number(p.scoreVal);
      const scoreBg = isStar ? "#00ff87" : pts >= 6 ? "#d1fae5" : pts >= 1 ? "#ffffff" : "#e2e8f0";
      const scoreColor = !isStar && pts >= 6 ? "#065f46" : "#0f172a";
      const nameSize = compact ? "18px" : "16px";
      const nameLs = compact ? "" : "letter-spacing:-0.02em;";
      const scoreSize = compact ? "19px" : "17px";
      const cardWidth = `flex:0 0 ${cardPct};max-width:${cardPct};min-width:0;`;
      const kitShadow = isGk ? "filter:drop-shadow(0 1px 2px rgba(255,255,255,0.45));" : "";
      return `
        <div style="display:flex;flex-direction:column;align-items:center;${cardWidth}">
          <div style="position:relative;width:72px;height:72px;display:flex;align-items:center;justify-content:center;margin-bottom:6px;${kitShadow}">
            <div style="transform:scale(1.5);display:flex;align-items:center;justify-content:center;">${renderKitSvg(p.team_short || "", p.pos)}</div>
            ${badge}
          </div>
          <div style="width:100%;height:32px;box-sizing:border-box;background:#1e1b4b;color:#fff;font-size:${nameSize};font-weight:800;line-height:32px;text-align:center;padding:0 4px;border-radius:6px 6px 0 0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;${nameLs}">${p.web_name}</div>
          <div style="width:100%;height:34px;box-sizing:border-box;background:${scoreBg};color:${scoreColor};font-size:${scoreSize};font-weight:900;line-height:34px;text-align:center;padding:0 4px;border-radius:0 0 6px 6px;white-space:nowrap;overflow:hidden;">${p.scoreVal} ${unit}${ev ? ` ${ev}` : ""}</div>
        </div>`;
    };

    const pitchRow = (row) => {
      if (!row || !row.length) return "";
      const n = row.length;
      const gap = n >= 5 ? 6 : 8;
      return `<div style="display:flex;justify-content:center;align-items:flex-start;gap:${gap}px;position:relative;">${row
        .map((p) => pitchCard(p, n))
        .join("")}</div>`;
    };

    const cardEl = document.createElement("div");
    cardEl.style.cssText =
      "position:absolute;left:-9999px;top:0;width:500px;padding:12px;box-sizing:border-box;border-radius:26px;" +
      "background:linear-gradient(180deg,#ffffff 0%,#f8fafc 50%,#f1f5f9 100%);" +
      "font-family:'Noto Sans Thai',system-ui,-apple-system,sans-serif;color:#0f172a;";

    const benchTotal = bench.slice(0, 4).reduce((s, b) => s + Number(b.pts ?? b.xpts ?? 0), 0);
    const totalNumDisplay = scoreHeadline.split(" ")[0];
    const topEv = eventIcons(topP);

    // QR → deep link to this team, so a shared PNG can be scanned and opened (no typing).
    const shareTeamId = state.teamId || parseTeamIdInput($("#teamIdInput")?.value) || null;
    const qr = await (async () => {
      try {
        await loadQrLib();
        return { url: qrDataUrl(shareTeamId ? `${window.location.origin}/?team=${shareTeamId}` : `${window.location.origin}/`), id: shareTeamId };
      } catch {
        return { url: "", id: shareTeamId };
      }
    })();

    cardEl.innerHTML = `
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:10px;padding:0 2px;white-space:nowrap;">
        <div style="display:inline-flex;align-items:center;gap:6px;color:#0f172a;">
          <span style="background:#37003c;color:#00ff87;padding:2px 7px;border-radius:6px;font-size:15px;font-weight:800;">FPL</span>
          <span style="font-size:19px;font-weight:900;">FPL ไร้อคติ</span>
        </div>
        <div style="background:#fff;border:1px solid #e2e8f0;border-radius:99px;padding:2px 10px;font-size:15px;font-weight:700;color:#0f172a;">
          <span style="color:#059669;">●</span> GW${gwNum} • ${formation}
        </div>
      </div>

      <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;align-items:stretch;margin-bottom:10px;">
        <div style="background:#ffffff;border-radius:16px;padding:12px 14px;display:flex;flex-direction:column;justify-content:space-between;min-width:0;box-shadow:0 4px 12px rgba(15,23,42,0.06);">
          <div style="min-width:0;">
            <div style="font-size:15px;font-weight:700;color:#64748b;letter-spacing:0.6px;">TEAM</div>
            <div style="font-size:43px;font-weight:900;color:#0f172a;line-height:1.1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${mgrName}</div>
          </div>
          <div style="border-top:1px solid #e2e8f0;margin:6px 0;"></div>
          <div style="line-height:1;white-space:nowrap;"><span style="font-size:72px;font-weight:900;color:#37003c;">${totalNumDisplay}</span> <span style="font-size:20px;font-weight:800;color:#059669;">${unit.toUpperCase()}</span></div>
        </div>

        <div style="background:linear-gradient(135deg,#37003c 0%,#240046 50%,#1e1b4b 100%);border-radius:16px;padding:12px;display:flex;flex-direction:column;justify-content:space-between;color:#fff;min-width:0;">
          <div><span style="background:#00ff87;color:#140024;font-size:13px;font-weight:900;padding:2px 8px;border-radius:99px;white-space:nowrap;">🏆 TOP PERFORMER</span></div>
          <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;margin:6px 0;">
            <div style="min-width:0;">
              <div style="line-height:1;white-space:nowrap;"><span style="font-size:55px;font-weight:900;">${topP.scoreVal}</span> <span style="font-size:15px;font-weight:700;opacity:0.85;">${unit.toUpperCase()}</span></div>
              ${topEv ? `<div style="font-size:18px;margin-top:3px;">${topEv}</div>` : ""}
            </div>
            <div style="width:72px;height:72px;flex-shrink:0;display:flex;align-items:center;justify-content:center;">
              <div style="transform:scale(1.5);display:flex;align-items:center;justify-content:center;">${renderKitSvg(topP.team_short || "", topP.pos)}</div>
            </div>
          </div>
          <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;">
            <span style="font-size:19px;font-weight:900;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0;">${topP.web_name}</span>
            <span style="background:rgba(255,255,255,0.16);padding:1px 6px;border-radius:5px;font-size:14px;white-space:nowrap;">${posLabel[topP.pos] || "MID"}</span>
          </div>
        </div>
      </div>

      <div style="background:#059669;background-image:linear-gradient(180deg,#059669 0,#059669 48px,#047857 48px,#047857 96px);background-size:100% 96px;border-radius:16px;padding:14px 8px;display:flex;flex-direction:column;gap:12px;margin-bottom:10px;position:relative;overflow:hidden;">
        <svg style="position:absolute;inset:0;width:100%;height:100%;pointer-events:none;" viewBox="0 0 400 320" preserveAspectRatio="none" fill="none" stroke="#ffffff" stroke-opacity="0.16" stroke-width="1.5">
          <rect x="6" y="6" width="388" height="308" rx="2"/>
          <line x1="6" y1="160" x2="394" y2="160"/>
          <circle cx="200" cy="160" r="44"/>
          <circle cx="200" cy="160" r="2.5" fill="#ffffff" fill-opacity="0.16"/>
          <rect x="110" y="6" width="180" height="46"/>
          <rect x="110" y="268" width="180" height="46"/>
          <rect x="150" y="6" width="100" height="20"/>
          <rect x="150" y="294" width="100" height="20"/>
          <path d="M164 52 A36 36 0 0 0 236 52"/>
          <path d="M164 268 A36 36 0 0 1 236 268"/>
        </svg>
        ${pitchRow(rows[1])}
        ${pitchRow(rows[2])}
        ${pitchRow(rows[3])}
        ${pitchRow(rows[4])}
      </div>

      <div style="background:#fff;border-radius:12px;padding:8px 12px;display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px;white-space:nowrap;">
        <div style="display:flex;align-items:center;gap:6px;">
          <span style="font-size:16px;font-weight:800;color:#475569;">ตัวสำรอง (BENCH)</span>
          <span style="background:#37003c;color:#00ff87;font-size:17.5px;font-weight:900;padding:2px 8px;border-radius:6px;">${benchTotal.toFixed(isLive ? 0 : 1)} ${unit.toUpperCase()}</span>
        </div>
        <div style="display:flex;gap:4px;">
          ${bench.slice(0, 4).map((b) => `<span style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:6px;padding:2px 7px;font-size:17.5px;font-weight:800;color:#0f172a;">${Number(b.pts ?? b.xpts ?? 0).toFixed(isLive ? 0 : 1)}p</span>`).join("")}
        </div>
      </div>

      <div style="display:flex;align-items:center;gap:10px;padding:0 2px;font-weight:700;color:#64748b;">
        <img src="/icon-192.png" alt="" style="width:40px;height:40px;border-radius:10px;object-fit:cover;flex:none;border:1px solid #e2e8f0;" />
        <div style="flex:1;min-width:0;display:flex;flex-direction:column;gap:3px;">
          <div style="font-size:15.5px;">⚽ ยิง • 🅰️ แอสซิสต์ • 🧤 CS • 🛡️ DC</div>
          <div style="display:flex;align-items:center;gap:6px;font-size:16px;color:#0f172a;white-space:nowrap;">
            <span style="font-weight:900;">FPL ไร้อคติ</span>
            <span style="color:#94a3b8;">•</span>
            <span style="font-weight:700;color:#64748b;">fplnba.web.app</span>
          </div>
          <div style="font-size:13px;color:#94a3b8;white-space:nowrap;">${qr.id ? `สแกน QR เพื่อดูทีมนี้ • Team #${qr.id}` : "สแกน QR เพื่อเปิดเว็บ"} • GW${gwNum}</div>
        </div>
        ${qr.url ? `<div style="flex:none;text-align:center;"><img src="${qr.url}" alt="" style="width:84px;height:84px;display:block;background:#fff;padding:4px;border-radius:9px;border:1px solid #e2e8f0;" /><div style="font-size:11px;color:#94a3b8;margin-top:3px;line-height:1.3;">สแกนดูทีม</div></div>` : ""}
      </div>
    `;

    const img = $("#sharePreviewImg");
    const dl = $("#downloadShareImgBtn");
    const modal = $("#sharePreviewModal");
    if (!img || !dl || !modal) {
      return showError("ไม่พบหน้าต่างพรีวิวรูป กรุณารีเฟรชหน้าแล้วลองใหม่ครับ");
    }

    const prevBtnText = triggerBtn ? triggerBtn.textContent : "";
    if (triggerBtn) {
      triggerBtn.disabled = true;
      triggerBtn.textContent = "⏳ กำลังสร้างรูป...";
    }
    // Preload every image in the card (shirt/icon/QR) as Image() objects with a 2500ms cap:
    // html2canvas blocks forever on an <img> whose load event already fired. Cached, it renders instantly.
    const imgSrcs = [...new Set([...cardEl.querySelectorAll("img")].map((el) => el.getAttribute("src") || "").filter(Boolean))];
    await Promise.all(
      imgSrcs.map(
        (src) =>
          new Promise((resolve) => {
            const probe = new Image();
            let settled = false;
            const done = () => {
              if (settled) return;
              settled = true;
              resolve();
            };
            probe.onload = done;
            probe.onerror = done;
            probe.src = src;
            setTimeout(done, 2500);
          })
      )
    );
    document.body.appendChild(cardEl);
    try {
      if (document.fonts?.ready) {
        try {
          await Promise.race([document.fonts.ready, new Promise((r) => setTimeout(r, 1500))]);
        } catch {
          // ignore font readiness errors
        }
      }
      const out = await window.html2canvas(cardEl, { scale: 3, useCORS: true, backgroundColor: null });
      const dataUrl = out.toDataURL("image/png");
      // The preview stays open until the user closes it, so free the button now.
      if (triggerBtn) {
        triggerBtn.disabled = false;
        triggerBtn.textContent = prevBtnText;
      }
      try {
        const blob = await canvasToPngBlob(out);
        await deliverShareImage(blob, filename);
      } catch (err) {
        console.error("exportNodeAsPng delivery error:", err);
        img.src = dataUrl;
        dl.href = dataUrl;
        dl.download = filename;
        modal.classList.remove("hidden");
        showError("ไม่สามารถบันทึกรูปได้: " + (err?.message || "ไม่ทราบสาเหตุ"));
      }
    } catch (err) {
      console.error("exportNodeAsPng error:", err);
      showError("ไม่สามารถสร้างรูปภาพได้: " + err.message);
    } finally {
      cardEl.remove();
      if (triggerBtn) {
        triggerBtn.disabled = false;
        triggerBtn.textContent = prevBtnText;
      }
    }
  };

window.FPLTabs = window.FPLTabs || {};
window.FPLTabs.sharecard = { shareGwSummaryCard, sharePostReviewCard, exportNodeAsPng, deliverShareImage, getShareTheme };
})();
