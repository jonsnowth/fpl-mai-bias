// Phase 1 Automated Visual & A11y Audit
// Visits all 13 tabs + sub-tabs on Mobile (375x812) and Desktop (1440x900) in Light & Dark Mode.
// Checks: horizontal overflow, header/toolbar button overlap, WCAG AA contrast on headings/primary CTAs, 0 pageerrors.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { launch, localSite, isolatedPage } from "./ui_fixture.mjs";

const VIEWPORTS = [
  [375, 812],
  [1440, 900],
];
const THEMES = ["light", "dark"];
const TABS = [
  "live", "pitch", "transfers", "postreview", "compare",
  "scout", "fixtures", "injuries", "standings", "model",
  "league", "nbcc", "creators",
];
const SUBTABS = {
  transfers: { attr: "data-tr-sub", values: ["rec", "chips", "plan", "sandbox"] },
  scout: { attr: "data-sc-sub", values: ["scout", "xi", "price", "form"] },
  injuries: { attr: "data-inj-sub", values: ["injuries", "setpieces"] },
};
const SHOT_TABS = new Set(["pitch", "live", "transfers", "scout", "league", "nbcc", "model"]);

const saveShots = process.argv.includes("--screenshots");
const shotDir = path.resolve(".visual-audit");
if (saveShots) fs.mkdirSync(shotDir, { recursive: true });

async function auditRoute(page, tab, routeKey, theme, label) {
  const res = await page.evaluate(({ tabId, currentTheme }) => {
    const overflow = Math.max(0, document.documentElement.scrollWidth - window.innerWidth);
    const panel = document.getElementById(`tab-${tabId}`);
    if (!panel) return { overflow, overlaps: [], contrastIssues: [] };

    // 1. Pairwise button/summary overlap inside top headers/toolbars
    const toolbarBtns = Array.from(
      panel.querySelectorAll(".ui-page-head button, .ui-page-head summary, .section-toolbar button, .section-toolbar summary, .pitch-toolbar button, .pitch-toolbar summary")
    ).filter((el) => {
      if (el.closest("details:not([open])") && el.tagName.toLowerCase() !== "summary") return false;
      const st = getComputedStyle(el);
      if (st.display === "none" || st.visibility === "hidden" || Number(st.opacity) === 0) return false;
      const r = el.getBoundingClientRect();
      return r.width > 1 && r.height > 1;
    });
    const rects = toolbarBtns.map((el) => ({
      el,
      txt: (el.innerText || el.getAttribute("aria-label") || el.id || "").trim().slice(0, 24),
      r: el.getBoundingClientRect(),
    }));
    const overlaps = [];
    for (let i = 0; i < rects.length; i++) {
      for (let j = i + 1; j < rects.length; j++) {
        const a = rects[i];
        const b = rects[j];
        if (a.el.contains(b.el) || b.el.contains(a.el)) continue;
        const ox = Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left);
        const oy = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top);
        if (ox > 2 && oy > 2) {
          overlaps.push(`${a.txt} <-> ${b.txt} (${Math.round(ox)}x${Math.round(oy)}px)`);
        }
      }
    }

    // 2. WCAG AA contrast check on visible headings & primary CTAs
    const parseRgb = (str) => {
      const m = String(str || "").match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+))?\s*\)/);
      if (!m) return null;
      return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
    };
    const lum = ([r, g, b]) => {
      const f = (v) => {
        const c = v / 255;
        return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
      };
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
    };
    const contrast = (fg, bg) => {
      const l1 = lum(fg);
      const l2 = lum(bg);
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    };
    const fallbackBg = currentTheme === "dark" ? [12, 15, 20] : [245, 247, 250];
    const effectiveBg = (el) => {
      let cur = el;
      while (cur && cur.nodeType === 1) {
        const st = getComputedStyle(cur);
        if (st.backgroundImage && st.backgroundImage.includes("gradient")) return null;
        const parsed = parseRgb(st.backgroundColor);
        if (parsed && parsed[3] >= 0.9) return parsed.slice(0, 3);
        cur = cur.parentElement;
      }
      return fallbackBg;
    };

    const contrastIssues = [];
    const targets = panel.querySelectorAll("h1, h2, h3, .btn-primary");
    for (const el of targets) {
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) continue;
      const st = getComputedStyle(el);
      if (st.display === "none" || st.visibility === "hidden" || Number(st.opacity) < 0.5) continue;
      const fg = parseRgb(st.color);
      const bg = effectiveBg(el);
      if (!fg || !bg) continue;
      const ratio = contrast(fg.slice(0, 3), bg);
      const fsPx = parseFloat(st.fontSize) || 14;
      const fw = parseInt(st.fontWeight, 10) || 400;
      const minRatio = fsPx >= 18 || (fsPx >= 14 && fw >= 700) ? 3.0 : 4.5;
      if (ratio < minRatio) {
        contrastIssues.push({
          text: (el.innerText || "").trim().slice(0, 30),
          ratio: Number(ratio.toFixed(2)),
          minRatio,
          fg: st.color,
          bg: `rgb(${bg.join(",")})`,
        });
      }
    }

    return { overflow, overlaps, contrastIssues };
  }, { tabId: tab, currentTheme: theme });

  if (res.overflow > 0 && res.overflow <= 4) {
    console.warn(`WARN ${label} ${routeKey}: minor overflow ${res.overflow}px`);
  }
  assert.ok(res.overflow <= 4, `${label} ${routeKey}: horizontal overflow ${res.overflow}px > 4px`);
  assert.deepEqual(res.overlaps, [], `${label} ${routeKey}: overlapping toolbar buttons: ${res.overlaps.join("; ")}`);

  if (saveShots && SHOT_TABS.has(tab)) {
    await page.screenshot({ path: path.join(shotDir, `${label}-${routeKey.replace("/", "_")}.png`) });
  }
  return res;
}

const browser = await launch();
const site = await localSite(process.env.UI_ROOT);
let totalContrastWarnings = 0;

try {
  for (const [width, height] of VIEWPORTS) {
    for (const theme of THEMES) {
      const label = `${width}x${height}-${theme}`;
      const context = await browser.newContext({
        viewport: { width, height },
        serviceWorkers: "block",
      });
      const { page } = await isolatedPage(context);
      const pageErrors = [];
      page.on("pageerror", (e) => pageErrors.push(e.message));

      await page.addInitScript((t) => {
        try { localStorage.setItem("fpl_theme", t); } catch {}
      }, theme);

      await page.goto(`${site.origin}/?team=100#pitch`, { waitUntil: "domcontentloaded" });
      await page.waitForSelector("#tab-pitch.active", { timeout: 10000 });
      await page.waitForTimeout(150);

      let routes = 0;
      let maxOverflow = 0;
      let warnCount = 0;

      for (const tab of TABS) {
        await page.evaluate((t) => switchToTab(t), tab);
        await page.waitForSelector(`#tab-${tab}.active`, { timeout: 10000 });
        await page.waitForTimeout(90);

        const r = await auditRoute(page, tab, tab, theme, label);
        routes++;
        maxOverflow = Math.max(maxOverflow, r.overflow);
        warnCount += r.contrastIssues.length;
        for (const ci of r.contrastIssues) {
          console.warn(`WARN contrast ${label} ${tab}: "${ci.text}" ratio=${ci.ratio} < ${ci.minRatio} (${ci.fg} on ${ci.bg})`);
        }

        const subCfg = SUBTABS[tab];
        if (subCfg) {
          for (const sub of subCfg.values) {
            const clicked = await page.evaluate(({ tabId, attr, val }) => {
              const btn = document.querySelector(`#tab-${tabId} [${attr}="${val}"]`);
              if (!btn || btn.offsetParent === null) return false;
              btn.click();
              return true;
            }, { tabId: tab, attr: subCfg.attr, val: sub });
            if (!clicked) continue;
            await page.waitForTimeout(70);
            const sr = await auditRoute(page, tab, `${tab}/${sub}`, theme, label);
            routes++;
            maxOverflow = Math.max(maxOverflow, sr.overflow);
            warnCount += sr.contrastIssues.length;
            for (const ci of sr.contrastIssues) {
              console.warn(`WARN contrast ${label} ${tab}/${sub}: "${ci.text}" ratio=${ci.ratio} < ${ci.minRatio} (${ci.fg} on ${ci.bg})`);
            }
          }
        }
      }

      assert.deepEqual(pageErrors, [], `${label} pageerrors: ${pageErrors.join("; ")}`);
      totalContrastWarnings += warnCount;
      console.log(`OK ${label} | routes=${routes} | maxOverflow=${maxOverflow}px | overlaps=0 | contrastWarnings=${warnCount}`);
      await context.close();
    }
  }
  console.log(`\nVisual & A11y Audit PASSED (total contrastWarnings=${totalContrastWarnings})`);
} finally {
  await browser.close();
  site.close();
}
