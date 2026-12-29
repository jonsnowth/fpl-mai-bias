/* FPL ไร้อคติ — Quick Search / Command Palette (lazy-loaded via loadTabModule("cmdpalette")).
 * Exposes window.FPLTabs.cmdpalette = { open, close, toggle }.
 */
(function () {
  "use strict";

  const modal = document.getElementById("cmdPaletteModal");
  const input = document.getElementById("cmdPaletteInput");
  const resultsEl = document.getElementById("cmdPaletteResults");
  const closeBtn = document.getElementById("cmdPaletteCloseBtn");
  if (!modal || !input || !resultsEl) {
    window.FPLTabs = window.FPLTabs || {};
    window.FPLTabs.cmdpalette = { open() {}, close() {}, toggle() {} };
    return;
  }

  const esc = (s) =>
    String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  const COMMANDS = [
    { icon: "🔴", title: "คะแนนสด (Live Points)", sub: "แต้มสด โบนัส Auto-Sub และ Armband", kw: "live คะแนนสด แต้มสด bonus autosub armband gw สด", run: () => switchToTab("live") },
    { icon: "⚽", title: "จัด 11 ตัวจริง & กัปตัน", sub: "Lineup, Captaincy, Readiness Bar & ช่วงแต้ม", kw: "pitch lineup xi กัปตัน captain vc จัดตัว readiness ทีมของฉัน auto", run: () => switchToTab("pitch") },
    { icon: "🔄", title: "แผนเปลี่ยนตัว / WC / FH", sub: "แนะนำย้ายตัว วางแผนหลาย GW และ Sandbox", kw: "transfers ย้ายตัว transfer wc wildcard fh freehit sandbox จำลอง", run: () => switchToTab("transfers") },
    { icon: "🎯", title: "Chip Planner (แผนใช้ชิป)", sub: "เปรียบเทียบจังหวะใช้ BB / TC / FH / WC", kw: "bb tc fh wc ชิป chip bench boost triple captain free hit wildcard", run: () => { switchToTab("transfers"); setTimeout(() => { if (typeof activateSubTab === "function") activateSubTab("data-tr-sub", "chips", "tr-sub-", false); }, 60); } },
    { icon: "📅", title: "วางแผนย้ายตัวหลาย GW (Multi-GW Plan)", sub: "วางแผน FT ล่วงหน้าหลายสัปดาห์", kw: "plan multi gw วางแผน หลายสัปดาห์ ft roll", run: () => { switchToTab("transfers"); setTimeout(() => { if (typeof activateSubTab === "function") activateSubTab("data-tr-sub", "plan", "tr-sub-", false); }, 60); } },
    { icon: "🛠️", title: "จำลองย้ายตัวเอง (Transfer Sandbox)", sub: "ทดลองจัดทีม ย้ายตัว และดูงบคงเหลือ", kw: "sandbox จำลอง จัดทีมเอง what if simulate", run: () => { switchToTab("transfers"); setTimeout(() => { if (typeof activateSubTab === "function") activateSubTab("data-tr-sub", "sandbox", "tr-sub-", false); }, 60); } },
    { icon: "🎲", title: "Post-GW Review (Luck vs Skill)", sub: "คะแนนดวง Bench Regret กัปตัน และกราฟสะสม", kw: "ดวง review post-gw luck skill bench regret คะแนนดวง ย้อนหลัง trend", run: () => switchToTab("postreview") },
    { icon: "🔍", title: "ค้นหานักเตะ (Scout 1–7 GW)", sub: "xPts, p_60, P(10+), DC%, Watchlist & Shortlist", kw: "scout ค้นหา นักเตะ p_60 xpts diff watchlist shortlist 1-7 gw", run: () => switchToTab("scout") },
    { icon: "📅", title: "ตารางแข่ง & FDR / Market Odds Board", sub: "Projected Goals, CS% และ Fixture Swing", kw: "fixtures ตารางแข่ง fdr odds cs clean sheet solio คู่แข่ง", run: () => switchToTab("fixtures") },
    { icon: "⚔️", title: "เปรียบเทียบนักเตะ 1v1 (Compare)", sub: "เทียบ xPts, xGI, p_60, P(10+) และ DC%", kw: "compare เทียบ 1v1 h2h เปรียบเทียบ", run: () => { switchToTab("scout"); setTimeout(() => { if (typeof activateSubTab === "function") activateSubTab("data-sc-sub", "compare", "sc-sub-", false); document.querySelector("#cmpSearch1")?.focus(); }, 60); } },
    { icon: "📈", title: "ราคาขึ้น/ลง (Price Changes)", sub: "จับตาตัวใกล้ขึ้นราคา/ตกคืนนี้", kw: "price ราคา ขึ้น ลง rise fall", run: () => switchToTab("price") },
    { icon: "🎯", title: "Form vs Fixture Matrix", sub: "เทียบฟอร์มล่าสุดกับความยากโปรแกรม", kw: "form ฟอร์ม matrix", run: () => switchToTab("form") },
    { icon: "🏥", title: "ตัวเจ็บ / แบน & ข่าวด่วน", sub: "เช็กความฟิต ใบเหลืองสะสม และข่าวสด Tier-1", kw: "injuries ตัวเจ็บ injury news แบน ใบเหลือง suspended", run: () => switchToTab("injuries") },
    { icon: "🎯", title: "จุดโทษ / ฟรีคิก / เตะมุม", sub: "ลำดับมือยิงลูกนิ่งทุกทีม", kw: "setpieces จุดโทษ ฟรีคิก เตะมุม penalty set piece", run: () => switchToTab("setpieces") },
    { icon: "🏆", title: "ตารางคะแนน PL", sub: "ตารางพรีเมียร์ลีกพร้อมตัวกรองช่วง GW", kw: "standings ตารางคะแนน pl premier league", run: () => switchToTab("standings") },
    { icon: "🧮", title: "โมเดล xPts & Model Scorecard", sub: "น้ำหนักโมเดล Backtest และเทียบ New vs FPL", kw: "model โมเดล backtest scorecard weights xpts", run: () => switchToTab("model") },
    { icon: "🏅", title: "ลีกเพื่อน & Rival Threat Alert", sub: "วิเคราะห์คู่แข่ง EO และผลกระทบคะแนนสด", kw: "league ลีกเพื่อน rivals คู่แข่ง threat", run: () => switchToTab("league") },
    { icon: "💰", title: "ลีก NBCC (เงินรางวัล)", sub: "Leaderboard และประวัติรางวัล 60/40/20", kw: "nbcc เงินรางวัล prize", run: () => switchToTab("nbcc") },
    { icon: "🌟", title: "ส่องทีม FPL คนดัง", sub: "ดูทีม Creators ชั้นนำ", kw: "creators คนดัง creator elite", run: () => switchToTab("creators") },
    { icon: "🛡️", title: "เช็กลิสต์ก่อน Deadline (10 คะแนน)", sub: "ตรวจ FT ตัวเจ็บ กัปตัน สำรอง ข่าวด่วน", kw: "checklist เช็กลิสต์ deadline เดดไลน์ ready", run: () => document.getElementById("weekSummaryBtn")?.click() },
    { icon: "📖", title: "คู่มือการใช้งาน (Help)", sub: "สรุปฟีเจอร์และคำศัพท์ทั้งหมด", kw: "help คู่มือ วิธีใช้ guide ?", run: () => document.getElementById("guideBtn")?.click() },
  ];

  function normSearch(s) {
    return String(s ?? "")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[øßæœđðþ]/g, (c) => ({
        'ø': 'o', 'ß': 'ss', 'æ': 'ae', 'œ': 'oe', 'đ': 'd', 'ð': 'd', 'þ': 'th'
      }[c]));
  }

  function collectPlayers() {
    const byId = new Map();
    const add = (p) => {
      if (!p || !p.id) return;
      const id = Number(p.id);
      if (byId.has(id)) return;
      byId.set(id, {
        id,
        web_name: p.web_name || p.name || `#${id}`,
        team_short: p.team_short || "",
        pos_name: p.pos_name || "",
        xpts: p.next_gw_xpts ?? p.xpts ?? null,
      });
    };
    window.FPLTabs?.scout?.cachedPlayers?.()?.forEach(add);
    if (typeof playerListCache !== "undefined" && playerListCache instanceof Map) {
      playerListCache.forEach(add);
    }
    if (typeof state !== "undefined") {
      const lu = state?.teamData?.lineup;
      (lu?.starters || []).forEach(add);
      (lu?.bench || []).forEach(add);
      (state?.playersIndex?.length ? state.playersIndex : (state?.overview?.players_index || [])).forEach(add);
    }
    return Array.from(byId.values());
  }

  let flatItems = [];
  let activeIdx = 0;

  function render(query) {
    const q = normSearch(query || "");
    const cmds = q
      ? COMMANDS.filter((c) => `${c.title} ${c.sub} ${c.kw}`.toLowerCase().includes(q))
      : COMMANDS.slice(0, 10);

    const players = q
      ? collectPlayers()
          .filter((p) => normSearch(p.web_name).includes(q) || normSearch(p.team_short).includes(q) || normSearch(p.pos_name).includes(q))
          .slice(0, 8)
      : [];

    flatItems = [];
    let html = "";
    if (cmds.length) {
      html += `<div class="cmd-group">เมนู &amp; ฟังก์ชัน</div>`;
      cmds.forEach((c) => {
        const idx = flatItems.length;
        flatItems.push(c.run);
        html += `<button type="button" class="cmd-item${idx === activeIdx ? " is-active" : ""}" data-cmd-idx="${idx}" role="option">
          <span class="cmd-item-icon">${c.icon}</span>
          <span class="cmd-item-text"><strong>${esc(c.title)}</strong><small>${esc(c.sub)}</small></span>
        </button>`;
      });
    }
    if (players.length) {
      html += `<div class="cmd-group">นักเตะ (จากข้อมูลที่โหลดแล้ว)</div>`;
      players.forEach((p) => {
        const idx = flatItems.length;
        flatItems.push(() => {
          if (typeof openPlayerDetail === "function") {
            openPlayerDetail(p.id);
          } else {
            switchToTab("scout");
            const sq = document.getElementById("scoutQuery");
            if (sq) {
              sq.value = p.web_name;
              if (typeof loadScoutTable === "function") loadScoutTable();
            }
          }
        });
        html += `<button type="button" class="cmd-item${idx === activeIdx ? " is-active" : ""}" data-cmd-idx="${idx}" role="option">
          <span class="cmd-item-icon">👤</span>
          <span class="cmd-item-text"><strong>${esc(p.web_name)} <span class="muted">${esc(p.team_short)}</span></strong><small>${esc(p.pos_name)}${p.xpts != null ? ` • ${Number(p.xpts).toFixed(1)} xPts` : ""}</small></span>
        </button>`;
      });
    }
    if (!flatItems.length) {
      html = `<div class="cmd-empty muted">ไม่พบเมนูหรือนักเตะสำหรับ "${esc(q)}"</div>`;
    }
    resultsEl.innerHTML = html;
    resultsEl.querySelectorAll(".cmd-item").forEach((btn) => {
      btn.addEventListener("click", () => runIdx(Number(btn.dataset.cmdIdx)));
    });
  }

  function setActive(idx) {
    if (!flatItems.length) return;
    activeIdx = (idx + flatItems.length) % flatItems.length;
    resultsEl.querySelectorAll(".cmd-item").forEach((el) => {
      const on = Number(el.dataset.cmdIdx) === activeIdx;
      el.classList.toggle("is-active", on);
      if (on) el.scrollIntoView({ block: "nearest" });
    });
  }

  function runIdx(idx) {
    const fn = flatItems[idx];
    close();
    if (typeof fn === "function") fn();
  }

  function open() {
    modal.classList.remove("hidden");
    input.value = "";
    activeIdx = 0;
    render("");
    setTimeout(() => input.focus(), 20);
  }

  function close() {
    modal.classList.add("hidden");
    input.blur();
  }

  function toggle() {
    if (modal.classList.contains("hidden")) open();
    else close();
  }

  closeBtn?.addEventListener("click", close);
  modal.addEventListener("click", (e) => {
    if (e.target === modal) close();
  });
  input.addEventListener("input", () => {
    activeIdx = 0;
    render(input.value);
  });
  input.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive(activeIdx + 1);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive(activeIdx - 1);
    } else if (e.key === "Enter") {
      e.preventDefault();
      runIdx(activeIdx);
    } else if (e.key === "Escape") {
      e.preventDefault();
      close();
    }
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !modal.classList.contains("hidden")) {
      close();
    }
  });

  window.FPLTabs = window.FPLTabs || {};
  window.FPLTabs.cmdpalette = { open, close, toggle };
})();
