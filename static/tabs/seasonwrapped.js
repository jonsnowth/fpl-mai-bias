/* FPL ไร้อคติ — Season Wrapped & Manager Analytics (สรุปฟอร์มทั้งฤดูกาล + การ์ดแชร์)
 * Lazy-loaded via loadTabModule("seasonwrapped"). Exposes window.FPLTabs.seasonwrapped = { load }.
 * Data: GET /api/season-wrapped?team_id=<id> (cached 600s in the service layer only — no _cached() here).
 */
(function () {
  "use strict";

  const CHIP_LABEL = {
    wildcard: "Wildcard",
    freehit: "Free Hit",
    bboost: "Bench Boost",
    "3xc": "Triple Captain",
  };
  const SVG_NS = "http://www.w3.org/2000/svg";
  let seasonwrappedSeq = 0;

  function esc(v) {
    return String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }
  function signed(n) {
    const num = Number(n || 0);
    return num > 0 ? `+${num}` : `${num}`;
  }
  function thaiNum(n) {
    return String(Math.round(Number(n || 0))).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  }

  /* ==================== archetype classification (from real stats) ==================== */
  const ARCHETYPES = {
    roll_ft: {
      code: "roll_ft",
      title: "สายอดทน Roll FT",
      emoji: "🛡️",
      description: "ย้ายตัวน้อย เก็บ FT ไว้ใช้ยามคับขัน แรงค์นิ่ง ๆ ค่อย ๆ ไต่ ไม่มีแรงค์ตกฮวบ",
    },
    hit_heavy: {
      code: "hit_heavy",
      title: "สาย Hit ใจถึง",
      emoji: "🔥",
      description: "กล้าแลก กล้าจ่าย Hit (−4) บ่อยเพื่อแลกแต้มรายสัปดาห์ที่สูงขึ้น รับความผันผวนได้ดี",
    },
    bench_heavy: {
      code: "bench_heavy",
      title: "เจ้าพ่อม้านั่งสำรอง",
      emoji: "🪑",
      description: "ตัวสำรองทำแต้มมากผิดปกติ — ลองสลับหมุนเวียนกับตัวจริงให้คุ้มค่าขึ้นทุกสัปดาห์",
    },
    climber: {
      code: "climber",
      title: "เครื่องจักรไต่แรงค์",
      emoji: "🚀",
      description: "อันดับโลกดีขึ้นแทบทุกสัปดาห์ บริหารทีมสม่ำเสมอจนไต่แรงค์ต่อเนื่องตลอดฤดูกาล",
    },
    balanced: {
      code: "balanced",
      title: "กุนซือสมดุล",
      emoji: "⚖️",
      description: "บริหารทีมสมดุลทั้งย้ายตัว ชิป และแรงค์ ไม่มีจุดอ่อนชัดเจนตลอดฤดูกาล",
    },
  };

  function classifyArchetype(ov, audit) {
    const gws = Math.max(1, ov.gws_played || 0);
    const hitsPerGw = (audit.total_hits || 0) / gws;
    const avgBench = (audit.total_bench_points || 0) / gws;
    if (avgBench >= 4.0) return ARCHETYPES.bench_heavy;
    if (hitsPerGw >= 0.6 || (audit.total_hits || 0) >= 8) return ARCHETYPES.hit_heavy;
    if (gws >= 3 && (ov.green_arrow_pct || 0) >= 60) return ARCHETYPES.climber;
    if ((audit.total_hits || 0) <= 3 && (ov.red_arrows || 0) <= Math.max(1, Math.round(gws * 0.3))) return ARCHETYPES.roll_ft;
    return ARCHETYPES.balanced;
  }

  /* ==================== SVG charts ==================== */
  function el(name) {
    return document.createElementNS(SVG_NS, name);
  }
  function svgAttr(o, attrs) {
    for (const [k, v] of Object.entries(attrs)) o.setAttribute(k, String(v));
    return o;
  }

  function drawOrChart(host, traj) {
    // OR trajectory: inverted Y axis (lower/better rank = higher up), chip markers, hover tooltips
    host.textContent = "";
    const ranks = traj.map((t) => t.overall_rank).filter((r) => r != null);
    if (!ranks.length) {
      host.textContent = "ยังไม่มีข้อมูลอันดับโลกในฤดูกาลนี้";
      return;
    }
    const w = Math.max(host.clientWidth, 360);
    const h = Math.max(210, Math.min(330, w * 0.45));
    const minR = Math.min(...ranks);
    const maxR = Math.max(...ranks);
    const span = Math.max(1, maxR - minR);
    const pad = { l: 56, r: 22, t: 22, b: 34 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;
    const firstGw = traj[0].gw;
    const lastGw = traj[traj.length - 1].gw;
    const gwSpan = Math.max(1, lastGw - firstGw);

    const svg = el("svg");
    svgAttr(svg, { viewBox: `0 0 ${w} ${h}`, class: "sw-or", role: "img", "aria-label": "กราฟอันดับโลกตามเกมวีก (ยิ่งอยู่บนยิ่งอันดับดี)" });

    // Inverted rank axis: top = best (min rank). Gridlines + labels on the left.
    const ticks = 5;
    for (let i = 0; i <= ticks; i++) {
      const rank = minR + (span * i) / ticks;
      const y = pad.b + ph - ((rank - minR) / span) * ph;
      const g = el("g");
      svgAttr(g, { class: "sw-axis" });
      const line = el("line");
      svgAttr(line, { x1: pad.l, y1: y, x2: w - pad.r, y2: y, class: "sw-grid" });
      const text = el("text");
      svgAttr(text, { x: pad.l - 8, y: y + 4, class: "sw-axis-label", "text-anchor": "end" });
      text.textContent = i === 0 ? `ดีสุด #${thaiNum(rank)}` : i === ticks ? `แรงค์ #${thaiNum(rank)}` : `#${thaiNum(rank)}`;
      g.append(line, text);
      svg.appendChild(g);
    }

    // Polyline segments (break across missing ranks), drawn bottom-to-top so dots sit above
    const segs = [];
    let cur = [];
    for (const t of traj) {
      if (t.overall_rank == null) {
        if (cur.length) segs.push(cur), (cur = []);
        continue;
      }
      cur.push(t);
    }
    if (cur.length) segs.push(cur);
    for (const seg of segs) {
      const poly = el("polyline");
      const pts = seg.map((t) => {
        const x = pad.l + ((t.gw - firstGw) / gwSpan) * pw;
        const y = pad.b + ph - ((t.overall_rank - minR) / span) * ph;
        return `${x},${y}`;
      }).join(" ");
      svgAttr(poly, { points: pts, class: "sw-or-path" });
      svg.appendChild(poly);
    }

    // Dots + chip markers + hover <title> tooltips
    for (const t of traj) {
      if (t.overall_rank == null) continue;
      const x = pad.l + ((t.gw - firstGw) / gwSpan) * pw;
      const y = pad.b + ph - ((t.overall_rank - minR) / span) * ph;
      const dot = el("circle");
      svgAttr(dot, { cx: x, cy: y, r: 3.6, class: "sw-or-dot" });
      svg.appendChild(dot);
      if (t.chip) {
        const mark = el("circle");
        svgAttr(mark, { cx: x, cy: y, r: 5.5, class: "sw-or-chip" });
        svg.appendChild(mark);
      }
      const title = el("title");
      title.textContent = `GW${t.gw} · อันดับ #${thaiNum(t.overall_rank)} · ${t.points} แต้ม${t.chip ? ` • ${CHIP_LABEL[t.chip] || t.chip}` : ""}${t.hit ? ` (hit −${t.hit})` : ""}`;
      dot.appendChild(title);
    }

    // GW labels along the bottom
    const step = Math.max(1, Math.floor(traj.length / 8));
    for (let i = 0; i < traj.length; i += step) {
      const t = traj[i];
      const x = pad.l + ((t.gw - firstGw) / gwSpan) * pw;
      const text = el("text");
      svgAttr(text, { x, y: h - 6, class: "sw-axis-label", "text-anchor": "middle" });
      text.textContent = `GW${t.gw}`;
      svg.appendChild(text);
    }
    host.appendChild(svg);
  }

  function drawPtsChart(host, traj) {
    // GW points vs FPL global average per GW (our net points vs average_entry_score)
    host.textContent = "";
    const w = Math.max(host.clientWidth, 360);
    const h = Math.max(210, Math.min(330, w * 0.45));
    const pad = { l: 52, r: 22, t: 22, b: 46 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;
    const firstGw = traj[0].gw;
    const lastGw = traj[traj.length - 1].gw;
    const gwSpan = Math.max(1, lastGw - firstGw);

    let maxY = 0;
    for (const t of traj) {
      maxY = Math.max(maxY, t.net_points);
      if (t.avg_entry_score != null) maxY = Math.max(maxY, t.avg_entry_score);
    }
    maxY = Math.max(10, maxY);
    const hasAvg = traj.some((t) => t.avg_entry_score != null);

    const svg = el("svg");
    svgAttr(svg, { viewBox: `0 0 ${w} ${h}`, class: "sw-pts", role: "img", "aria-label": "กราฟแต้มสุทธิต่อเกมวีกเทียบค่าเฉลี่ยลีก" });

    const base = h - pad.b;
    for (let i = 0; i <= 4; i++) {
      const y = base - (ph * i) / 4;
      const line = el("line");
      svgAttr(line, { x1: pad.l, y1: y, x2: w - pad.r, y2: y, class: "sw-grid" });
      const text = el("text");
      svgAttr(text, { x: pad.l - 8, y: y + 4, class: "sw-axis-label", "text-anchor": "end" });
      text.textContent = String(Math.round(maxY * (1 - i / 4)));
      svg.appendChild(line, text);
    }

    const barW = (pw / traj.length) * 0.62;
    const gap = (pw / traj.length - barW) / 2;
    for (const t of traj) {
      const cx = pad.l + ((t.gw - firstGw) / gwSpan) * pw - pw / (2 * traj.length);
      const ourH = Math.max(1, (t.net_points / maxY) * ph);
      const ourBar = el("rect");
      svgAttr(ourBar, { x: cx - gap - barW, y: base - ourH, width: barW, height: ourH, class: "sw-bar-ours" });
      const ourTitle = el("title");
      ourTitle.textContent = `GW${t.gw} · คุณ ${t.net_points} แต้มสุทธิ${t.hit ? ` (หัก hit −${t.hit})` : ""}`;
      ourBar.appendChild(ourTitle);
      svg.appendChild(ourBar);
      if (hasAvg && t.avg_entry_score != null) {
        const avgH = Math.max(1, (t.avg_entry_score / maxY) * ph);
        const avgBar = el("rect");
        svgAttr(avgBar, { x: cx + gap, y: base - avgH, width: barW, height: avgH, class: "sw-bar-avg" });
        const avgTitle = el("title");
        avgTitle.textContent = `GW${t.gw} · ค่าเฉลี่ยลีก ${t.avg_entry_score.toFixed(1)} แต้ม`;
        avgBar.appendChild(avgTitle);
        svg.appendChild(avgBar);
      }
    }
    const step = Math.max(1, Math.floor(traj.length / 8));
    for (let i = 0; i < traj.length; i += step) {
      const t = traj[i];
      const cx = pad.l + ((t.gw - firstGw) / gwSpan) * pw - pw / (2 * traj.length);
      const text = el("text");
      svgAttr(text, { x: cx, y: h - 6, class: "sw-axis-label", "text-anchor": "middle" });
      text.textContent = `GW${t.gw}`;
      svg.appendChild(text);
    }
    // Legend
    const leg = el("g");
    svgAttr(leg, { transform: `translate(${pad.l}, ${pad.t})` });
    const kw = el("rect");
    svgAttr(kw, { x: 0, y: -14, width: 14, height: 14, class: "sw-bar-ours" });
    const kt = el("text");
    svgAttr(kt, { x: 20, y: -4, class: "sw-legend-label" });
    kt.textContent = "แต้มสุทธิของคุณ";
    leg.append(kw, kt);
    if (hasAvg) {
      const ka = el("rect");
      svgAttr(ka, { x: 150, y: -14, width: 14, height: 14, class: "sw-bar-avg" });
      const at = el("text");
      svgAttr(at, { x: 170, y: -4, class: "sw-legend-label" });
      at.textContent = "ค่าเฉลี่ยลีก (FPL)";
      leg.append(ka, at);
    }
    svg.appendChild(leg);
    host.appendChild(svg);
  }

  /* ==================== share card (1080x1350 PNG canvas) ==================== */
  function sharePalette(theme) {
    return theme === "dark"
      ? {
          bg1: "#0c0f14", bg2: "#111827", card: "rgba(255,255,255,0.06)", border: "rgba(148,163,184,0.22)",
          text: "#f1f5f9", sub: "#94a3b8", brand: "#f97316", brandSoft: "rgba(249,115,22,0.16)",
          pos: "#34d399", neg: "#fb7185",
        }
      : {
          bg1: "#f5f7fa", bg2: "#eef2f7", card: "#ffffff", border: "#cbd5e1",
          text: "#0f172a", sub: "#475569", brand: "#c2410c", brandSoft: "rgba(194,65,12,0.10)",
          pos: "#047857", neg: "#be123c",
        };
  }

  function drawRoundRect(ctx, x, y, w, h, r) {
    if (ctx.roundRect) { ctx.roundRect(x, y, w, h, r); return; }
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
  }

  async function renderSeasonWrappedBlob(d, theme) {
    try { await document.fonts.ready; } catch {}
    const pal = sharePalette(theme);
    const team = d.team || {};
    const ov = d.overview || {};
    const audit = d.audit || {};
    const chips = d.chips || [];
    const arch = d.archetype || ARCHETYPES.balanced;
    const W = 1080, H = 1350, P = 64;
    const c = document.createElement("canvas");
    c.width = W; c.height = H;
    const x = c.getContext("2d");
    const font = getComputedStyle(document.body).fontFamily || "sans-serif";
    const F = (weight, size) => `${weight} ${size}px ${font}`;

    const g = x.createLinearGradient(0, 0, W, H);
    g.addColorStop(0, pal.bg1); g.addColorStop(1, pal.bg2);
    x.fillStyle = g; x.fillRect(0, 0, W, H);
    x.fillStyle = pal.brand; x.fillRect(0, 0, W, 14);

    x.textBaseline = "top";
    x.fillStyle = pal.sub; x.font = F(700, 30);
    x.fillText("สรุปฟอร์มทั้งฤดูกาล · Season Wrapped", P, 56);
    x.fillStyle = pal.text; x.font = F(800, 48);
    x.fillText(esc(team.name || `ทีม #${team.id}`).slice(0, 40), P, 102);
    x.fillStyle = pal.sub; x.font = F(600, 26);
    x.fillText(
      `${esc(team.player_name || "-")}  •  อันดับโลก #${thaiNum(team.overall_rank || 0)}  •  ${thaiNum(team.overall_points || 0)} แต้ม จาก ${thaiNum(team.total_players || 0)} ทีม`,
      P, 152,
    );

    // Archetype badge
    const aw = x.measureText(arch.title).width;
    const ax = P, ay = 186, ah = 44;
    x.fillStyle = pal.brandSoft; x.strokeStyle = pal.brand; x.lineWidth = 2;
    drawRoundRect(x, ax, ay, Math.max(220, aw + 46), ah, 14); x.fill(); x.stroke();
    x.fillStyle = pal.brand; x.font = F(800, 30);
    x.fillText(`${arch.emoji} ${arch.title}`, ax + 24, ay + 10);

    // KPI tiles: 2 rows x 3
    const tiles = [
      ["แกร่งที่สุด", `GW${ov.best_rank_gw ?? "–"} #${thaiNum(ov.best_rank || "–")}`, "อันดับดีที่สุด"],
      ["อ่อนที่สุด", `GW${ov.worst_rank_gw ?? "–"} #${thaiNum(ov.worst_rank || "–")}`, "อันดับหดที่สุด"],
      ["ลูกศรเขียว", `${ov.green_arrow_pct}%`, `อันดับดีขึ้น ${ov.green_arrows}/${ov.green_arrows + ov.red_arrows} GW`],
      ["ฮิตทั้งหมด", thaiNum(audit.total_hits || 0), `ลบ −${thaiNum(audit.total_hits || 0) * 4} แต้ม`],
      ["บนม้านั่ง", thaiNum(audit.total_bench_points || 0), `แต้มจากตัวสำรองทั้งหมด`],
      ["เฉลี่ย/GW", ov.avg_points.toFixed(1), `รวม ${thaiNum(Math.round(ov.avg_points || 0) * (ov.gws_played || 0))} แต้ม`],
    ];
    const ty = 262;
    const tw = (W - P * 2 - 40) / 3;
    const thh = 104;
    tiles.forEach(([k, v, sub], i) => {
      const tx = P + i % 3 * (tw + 20);
      const tty = ty + Math.floor(i / 3) * (thh + 14);
      x.fillStyle = pal.card; x.strokeStyle = pal.border; x.lineWidth = 2;
      drawRoundRect(x, tx, tty, tw, thh, 18); x.fill(); x.stroke();
      x.fillStyle = pal.sub; x.font = F(600, 22);
      x.fillText(k, tx + 22, tty + 22);
      x.fillStyle = pal.text; x.font = F(800, 32);
      x.fillText(v, tx + 22, tty + 54);
      x.fillStyle = pal.sub; x.font = F(500, 19);
      x.fillText(sub.slice(0, 22), tx + 22, tty + 84);
    });

    // Mini OR sparkline (inverted)
    const traj = d.trajectory || [];
    const sy = ty + thh + 40;
    const ranks = traj.map((t) => t.overall_rank).filter((r) => r != null);
    if (ranks.length) {
      const minR = Math.min(...ranks), maxR = Math.max(...ranks);
      const span = Math.max(1, maxR - minR);
      const bx = P, bw = W - P * 2, by = sy, bh = 110;
      x.fillStyle = pal.card; x.strokeStyle = pal.border; x.lineWidth = 2;
      drawRoundRect(x, bx, by, bw, bh, 16); x.fill(); x.stroke();
      x.fillStyle = pal.sub; x.font = F(600, 22);
      x.fillText("อันดับโลกตามเกมวีก (ยิ่งอยู่บนยิ่งดี)", bx + 24, by + 24);
      const pts = traj.filter((t) => t.overall_rank != null);
      if (pts.length > 1) {
        x.beginPath();
        pts.forEach((t, i) => {
          const px = bx + (i / (pts.length - 1)) * bw;
          const py = by + bh - 26 - ((t.overall_rank - minR) / span) * (bh - 60);
          i === 0 ? x.moveTo(px, py) : x.lineTo(px, py);
        });
        x.strokeStyle = pal.brand; x.lineWidth = 2.5; x.lineCap = "round"; x.lineJoin = "round";
        x.stroke();
      }
      pts.forEach((t, i) => {
        const px = bx + (i / (pts.length - 1)) * bw;
        const py = by + bh - 26 - ((t.overall_rank - minR) / span) * (bh - 60);
        x.fillStyle = t.chip ? pal.neg : pal.brand;
        x.beginPath(); x.arc(px, py, 3.2, 0, Math.PI * 2); x.fill();
      });
      x.fillStyle = pal.sub; x.font = F(500, 18);
      x.fillText("ดีสุด #" + thaiNum(minR), bx + 24, by + bh - 20);
      x.fillText("ล่าสุด #" + thaiNum(traj[traj.length - 1].overall_rank || "-"), bx + 200, by + bh - 20);
    }

    // Used chips strip
    const cy = sy + (ranks.length ? 160 : 60);
    if (chips.length) {
      x.fillStyle = pal.text; x.font = F(700, 24);
      x.fillText("ชิปที่ใช้ไปแล้ว", P, cy);
      chips.forEach((c, i) => {
        const tx = P + i * 250;
        x.fillStyle = pal.card; x.strokeStyle = pal.border; x.lineWidth = 2;
        drawRoundRect(x, tx, cy + 8, 230, 72, 14); x.fill(); x.stroke();
        x.fillStyle = pal.brand; x.font = F(800, 24);
        x.fillText(CHIP_LABEL[c.name] || c.name, tx + 22, cy + 28);
        x.fillStyle = pal.sub; x.font = F(600, 20);
        x.fillText(`GW${c.gw}  •  ${c.points} แต้ม${c.net_points !== c.points ? ` (สุทธิ ${signed(c.net_points)})` : ""}`, tx + 22, cy + 52);
      });
    }

    x.fillStyle = pal.sub; x.font = F(600, 24);
    x.fillText("FPL NBA NO BIAS • fplnba.web.app", P, H - 56);
    return new Promise((res) => c.toBlob(res, "image/png"));
  }

  async function loadSharecard() {
    return loadTabModule("sharecard").then((m) => ({
      deliverShareImage: m.deliverShareImage,
      getShareTheme: m.getShareTheme,
    }));
  }

  async function shareSeasonWrappedCard(d) {
    const { deliverShareImage, getShareTheme } = await loadSharecard();
    const initialTheme = getShareTheme(document.documentElement.dataset.theme || "light");
    const blob = await renderSeasonWrappedBlob(d, initialTheme);
    if (!blob) return showError("สร้างรูปไม่สำเร็จ กรุณาลองใหม่ครับ");
    return deliverShareImage(blob, `fpl-season-wrapped-${d.team?.id || "team"}.png`, {
      initialTheme,
      onRenderTheme: (nextTheme) => renderSeasonWrappedBlob(d, nextTheme),
    });
  }

  /* ==================== main render ==================== */
  function render(root, d) {
    const team = d.team || {};
    const ov = d.overview || {};
    const traj = d.trajectory || [];
    const audit = d.audit || {};
    const chips = d.chips || [];
    const arch = classifyArchetype(ov, audit);

    root.innerHTML = `
      <section class="sw-section" data-story="ภาพรวมผู้จัดการทีม" data-story-sub="สรุปฟอร์มทั้งฤดูกาลของคุณในหน้าเดียว">
        <div class="sw-hero card">
          <div class="sw-hero-head">
            <div>
              <div class="sw-hero-mgr">${esc(team.player_name || "-")}</div>
              <h2 class="sw-hero-title">${esc(team.name || `ทีม #${team.id}`)}</h2>
            </div>
            <div class="sw-arch-badge">${arch.emoji} ${arch.title}</div>
          </div>
          <div class="sw-hero-stats">
            <div class="sw-stat"><span class="sw-stat-lbl">แต้มรวม</span><strong class="sw-stat-val">${thaiNum(team.overall_points || 0)}</strong></div>
            <div class="sw-stat"><span class="sw-stat-lbl">อันดับโลก</span><strong class="sw-stat-val">#${thaiNum(team.overall_rank || 0)}</strong></div>
            <div class="sw-stat"><span class="sw-stat-lbl">เล่นแล้ว</span><strong class="sw-stat-val">${ov.gws_played || 0} GW</strong></div>
            <div class="sw-stat"><span class="sw-stat-lbl">ผู้จัดการทั้งหมด</span><strong class="sw-stat-val">${thaiNum(team.total_players || 0)}</strong></div>
          </div>
          <p class="sw-arch-desc">${esc(arch.description)}</p>
        </div>
        <div class="sw-kpis" aria-label="KPI ประจำฤดูกาล">
          <div class="sw-kpi"><span class="sw-kpi-lbl">แกร่งที่สุด</span><strong class="sw-kpi-val">GW${ov.best_rank_gw ?? "–"}</strong><span class="sw-kpi-sub">#${thaiNum(ov.best_rank || "–")}</span></div>
          <div class="sw-kpi"><span class="sw-kpi-lbl">อ่อนที่สุด</span><strong class="sw-kpi-val">GW${ov.worst_rank_gw ?? "–"}</strong><span class="sw-kpi-sub">#${thaiNum(ov.worst_rank || "–")}</span></div>
          <div class="sw-kpi"><span class="sw-kpi-lbl">ลูกศรเขียว</span><strong class="sw-kpi-val sw-kpi--positive">${ov.green_arrow_pct}%</strong><span class="sw-kpi-sub">${ov.green_arrows}/${ov.green_arrows + ov.red_arrows} GW</span></div>
          <div class="sw-kpi"><span class="sw-kpi-lbl">ฮิตทั้งหมด</span><strong class="sw-kpi-val sw-kpi--negative">${thaiNum(audit.total_hits || 0)}</strong><span class="sw-kpi-sub">ลบ −${thaiNum((audit.total_hits || 0) * 4)} แต้ม</span></div>
          <div class="sw-kpi"><span class="sw-kpi-lbl">แต้มบนม้านั่ง</span><strong class="sw-kpi-val">${thaiNum(audit.total_bench_points || 0)}</strong><span class="sw-kpi-sub">${audit.max_bench_gw?.gw ? `มากสุด GW${audit.max_bench_gw.gw}` : "–"}</span></div>
          <div class="sw-kpi"><span class="sw-kpi-lbl">เฉลี่ยต่อ GW</span><strong class="sw-kpi-val">${ov.avg_points.toFixed(1)}</strong><span class="sw-kpi-sub">รวม ${thaiNum(Math.round((ov.avg_points || 0) * (ov.gws_played || 0)))} แต้ม</span></div>
        </div>
      </section>

      <section class="sw-section" data-story="อันดับโลกตามเกมวีก" data-story-sub="อันดับที่ดีขึ้น = ขึ้นด้านบน · จุดสีส้ม = เกมวีกที่ใช้ชิป">
        <div class="sw-chart-wrap card">
          <h3 class="sw-chart-title">📊 OR Trajectory — อันดับโลกของคุณตลอดฤดูกาล</h3>
          <div class="sw-chart-host" id="swOrChart"></div>
        </div>
      </section>

      <section class="sw-section" data-story="แต้มต่อสัปดาห์ vs ค่าเฉลี่ยลีก" data-story-sub="แท่งสีโบก์อัฟฟ์ = แต้มสุทธิของคุณ · แท่งจาง = ค่าเฉลี่ยของทุกทีมใน FPL">
        <div class="sw-chart-wrap card">
          <h3 class="sw-chart-title">⚽ แต้มสุทธิประจำ GW vs ค่าเฉลี่ยลีก</h3>
          <div class="sw-chart-host" id="swPtsChart"></div>
        </div>
      </section>

      ${chips.length ? `
      <section class="sw-section" data-story="ชิปที่ใช้ไปแล้วในฤดูกาล" data-story-sub="ผลตอบแทนของแต่ละชิปในเกมวีกที่ใช้">
        <div class="sw-chips" role="list" aria-label="ชิปที่ใช้แล้ว">
          ${chips.map((c) => `
            <div class="sw-chip-card card">
              <div class="sw-chip-name">${esc(CHIP_LABEL[c.name] || c.name)}</div>
              <div class="sw-chip-meta">เกมวีกที่ใช้ <strong>GW${c.gw}</strong> · ได้ <strong>${c.points}</strong> แต้ม${c.net_points !== c.points ? ` (สุทธิ <span class="${c.net_points >= c.points ? "sw-chip-pos" : "sw-chip-neg"}">${signed(c.net_points)}</span>)` : ""}</div>
            </div>
          `).join("")}
        </div>
      </section>
      ` : ""}

      <div class="sw-actions">
        <button type="button" id="swShareBtn" class="btn btn-primary">📸 แชร์การ์ดสรุปฤดูกาล</button>
        <span id="swShareMsg" class="sw-share-msg muted"></span>
      </div>
    `;

    const hostOr = root.querySelector("#swOrChart");
    const hostPts = root.querySelector("#swPtsChart");
    if (hostOr) drawOrChart(hostOr, traj);
    if (hostPts) drawPtsChart(hostPts, traj);

    const btn = root.querySelector("#swShareBtn");
    const msg = root.querySelector("#swShareMsg");
    btn?.addEventListener("click", async () => {
      btn.disabled = true;
      const prev = btn.textContent;
      btn.textContent = "⏳ กำลังสร้างการ์ด...";
      try {
        await shareSeasonWrappedCard(d);
        msg.textContent = "พร้อมแชร์แล้ว";
        setTimeout(() => { msg.textContent = ""; }, 2000);
      } catch (err) {
        showError?.(`สร้างการ์ดสรุปฤดูกาลไม่สำเร็จ: ${err?.message || err}`);
      } finally {
        btn.disabled = false;
        btn.textContent = prev;
      }
    });
  }

  async function load(tid) {
    const root = document.getElementById("seasonWrappedRoot");
    if (!root || !tid) return;
    const seq = ++seasonwrappedSeq;
    try {
      const url = `/api/season-wrapped?team_id=${encodeURIComponent(tid)}`;
      const d = await (typeof cachedApiGet === "function" ? cachedApiGet(url, 10 * 60 * 1000) : apiGet(url));
      if (seq !== seasonwrappedSeq) return;
      render(root, d);
    } catch (err) {
      if (seq !== seasonwrappedSeq) return;
      root.classList.remove("hidden");
      root.innerHTML = window.renderErrorStateHtml?.({ title: "โหลดสรุปฤดูกาลไม่สำเร็จ", desc: err.message, hideRetry: true }) || `<div class="muted">${esc(err.message)}</div>`;
    }
  }

  /* Sub-tab controller inside #tab-postreview */
  (function bindSubTabs() {
    const buttons = document.querySelectorAll('[data-pr-sub="gw"], [data-pr-sub="wrapped"]');
    const panels = { gw: document.getElementById("pr-sub-gw"), wrapped: document.getElementById("pr-sub-wrapped") };
    function activate(val) {
      buttons.forEach((b) => {
        const active = b.dataset.prSub === val;
        b.classList.toggle("active", active);
        b.setAttribute("aria-pressed", String(active));
      });
      panels.gw?.classList.toggle("hidden", val !== "gw");
      panels.wrapped?.classList.toggle("hidden", val !== "wrapped");
    }
    buttons.forEach((btn) => {
      btn.addEventListener("click", () => {
        const val = btn.dataset.prSub;
        activate(val);
        if (val === "wrapped") {
          const tid = state?.teamId || 0;
          if (tid) {
            loadTabModule("seasonwrapped").then((m) => m.load(tid)).catch((err) => showError?.(`โหลดสรุปฤดูกาลไม่สำเร็จ: ${err?.message || err}`));
          }
        }
      });
    });
    // Load wrapped data right away when a team is loaded and the wrapped panel is already visible.
    if (!panels.wrapped.classList.contains("hidden") && state?.teamId) load(state.teamId);
  })();

  window.FPLTabs = window.FPLTabs || {};
  window.FPLTabs.seasonwrapped = { load, render, classifyArchetype, ARCHETYPES };
})();
