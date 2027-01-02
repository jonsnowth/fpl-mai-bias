"""Phase 3: Unified Watchlist Hub — HTML/JS/router wiring and live badge sync."""

from pathlib import Path
import subprocess
import unittest

ROOT = Path(__file__).resolve().parent.parent
STATIC = ROOT / "static"


def read(rel: str) -> str:
    return (STATIC / rel).read_text(encoding="utf-8")


# The Node.js bootstrapping code as a plain Python string.
# Uses {{ for literal braces that appear in the JavaScript output.
_BOOTSTRAP = [
    'import assert from "node:assert";',
    'import fs from "node:fs";',
    'import vm from "node:vm";',
    'const read = (p) => fs.readFileSync("static/" + p, "utf8");',
    'function makeEl() {',
    '  const attrs = new Map(); const classes = new Set();',
    '  return {',
    '    classList: {',
    '      add: (...c) => c.forEach((x) => classes.add(x)), remove: (...c) => c.forEach((x) => classes.delete(x)),',
    '      toggle: (c, f) => { if (f === undefined) return classes.has(c) ? (classes.delete(c), false) : (f ? classes.add(c) : classes.delete(c), Boolean(f)); return Boolean(f); }, contains: (c) => classes.has(c) }',
    '    };',
    '  };',
    '}',
    'function makeStorage() {',
    '  const m = new Map();',
    '  return { get length() { return m.size; }, key: (i) => [...m.keys()][i] ?? null,',
    '    getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }',
    '};',
    'const ctx = {',
    '  console, setTimeout: () => 0, clearTimeout: () => {}, setInterval: () => 0, clearInterval: () => {},',
    '  requestAnimationFrame: () => 0, requestIdleCallback: () => 0, Promise, Map, Set, WeakMap, URL, URLSearchParams,',
    '  Date, Math, Number, String, Boolean, Array, Object, RegExp, Error,',
    '  Event: class Event { constructor(t) { this.type = t; } },',
    '  MutationObserver: class { observe() {} disconnect() {} },',
    '  IntersectionObserver: class { observe() {} disconnect() {} },',
    '  navigator: { onLine: true, userAgent: "node-test", serviceWorker: null },',
    '  localStorage: makeStorage(), sessionStorage: makeStorage(),',
    '  history: { pushState() {}, replaceState() {} },',
    '  location: { hostname: "fplnba.web.app", origin: "https://fplnba.web.app", pathname: "/", search: "", hash: "", href: "https://fplnba.web.app/" },',
    '  matchMedia: () => ({ matches: false, addEventListener() {} }),',
    '  fetch: async () => ({ ok: true, status: 200, json: async () => ({ players: [] }), text: async () => "" }),',
    '  addEventListener() {}, removeEventListener() {}, dispatchEvent() {},',
    '  document: {',
    '    documentElement: makeEl(), body: makeEl(), head: makeEl(), visibilityState: "visible", activeElement: null,',
    '    getElementById: () => null, querySelector: () => null, querySelectorAll: [],',
    '    createElement: () => makeEl(), addEventListener() {}, removeEventListener() {},',
    '  }',
    '};',
    'ctx.window = ctx; ctx.globalThis = ctx; vm.createContext(ctx);',
    'const loadOrder = ["core/ui-helpers.js", "core/api-swr.js", "core/auth-sync.js", "core/modals.js", "core/team-loader.js", "core/router.js", "tabs/pitch.js", "app.js", "tabs/scout.js"];',
    'for (const rel of loadOrder) vm.runInContext(read(rel), ctx, { filename: rel });',
]


def node_boot(extra_js_lines: list) -> str:
    """Build the Node.js boot string and append extra test code."""
    bootstrap = "\n".join(_BOOTSTRAP)
    # Convert {{ ... }} to { ... } in the extra code before appending
    extra_js = "\n".join(extra_js_lines)
    processed = extra_js.replace("{{", "{").replace("}}", "}")
    return bootstrap + "\n" + processed + "\nconsole.log('OK');\nprocess.exit(0);\n"


def run_node(extra_js: str) -> str:
    # Convert {{ ... }} to { ... } BEFORE passing to node_boot.
    # This is critical: the test code uses {{ ... }} syntax for object literals,
    # and we need to convert them to { ... } so the resulting JavaScript has proper syntax.
    # Based on testing, replacing {{ with { and }} with } before inserting into the boot string
    # produces the correct JavaScript output.
    processed = extra_js.replace("{{", "{").replace("}}", "}")
    boot = node_boot(processed.split("\n"))
    # Use node --input-type=module --eval for ESM compatibility with Node.js v24
    res = subprocess.run(["node", "--input-type=module", "--eval", boot], capture_output=True, text=True, cwd=str(ROOT))
    assert res.returncode == 0, res.stderr or res.stdout
    return res.stdout


class TestWatchlistHubWiring(unittest.TestCase):
    def test_watchlist_hub_html_wiring(self):
        html = read("index.html")
        for token in [
            'data-sc-sub="watchlist"',
            'id="sc-sub-watchlist"',
            'id="watchlistHub"',
            'id="watchlistHubCount"',
            'id="watchlistTopbarBtn"',
            'id="watchlistBadgeCount"',
            'wl-badge',
        ]:
            self.assertIn(token, html, f"missing {token} in static/index.html")
        # The hub panel is a plain sub-panel, never wrapped in <details>.
        self.assertIn('<div id="sc-sub-watchlist" class="sub-panel hidden">', html)
        self.assertNotIn('<details id="sc-sub-watchlist"', html)

    def test_watchlist_hub_router_wiring(self):
        out = run_node('''
        assert.deepEqual(ctx.SUB_PAGES.scout.values, ["scout", "xi", "price", "form", "watchlist"]);
        assert.deepEqual(ctx.resolvePage("scout", "watchlist"), { tab: "scout", sub: "watchlist" });
        assert.equal(ctx.pageHash("scout", "watchlist"), "#scout/watchlist");
        assert.deepEqual(ctx.resolvePage(ctx.parseHashRoute("#scout/watchlist"), { tab: "scout", sub: "watchlist" }));
        // Default (empty) sub for scout stays on the search table, not the hub.
        assert.equal(ctx.resolvePage("scout", "").sub, "scout");
        ''')
        self.assertIn("OK", out)

    def test_watchlist_hub_scout_js_export(self):
        src = read("tabs/scout.js")
        self.assertIn("async function renderWatchlistHub()", src)
        self.assertIn("renderWatchlistHub: renderWatchlistHub,", src)
        out = run_node('''
        assert.equal(typeof ctx.renderWatchlistHub, "function");
        assert.equal(typeof ctx.FPLTabs.scout.renderWatchlistHub, "function");
        ''')
        self.assertIn("OK", out)

    def test_watchlist_hub_ui_helpers_sync(self):
        src = read("core/ui-helpers.js")
        self.assertIn("function updateWatchlistBadge()", src)
        self.assertIn("updateWatchlistBadge();", src)
        out = run_node('''
        ctx.localStorage.removeItem("fpl_watchlist");
        ctx.state.watchlist = new Set();
        const els = {
          watchlistBadgeCount: { textContent: "", hidden: true, setAttribute() {}, classList: { add() {}, remove() {}, contains() { return false; } } },
          watchlistHubCount: { textContent: "", hidden: true, setAttribute() {}, classList: { add() {}, remove() {}, contains() { return false; } } },
          scoutTable: { innerHTML: "", setAttribute() {}, getAttribute() { return null; }, dataset: {} },
        };
        ctx.document.querySelector = (sel) => {
          const m = String(sel).match(/^#([\\w-]+)/);
          return m && els[m[1]] ? els[m[1]] : null;
        };
        ctx.document.getElementById = (id) => els[id] || null;
        vm.runInContext("toggleWatchlist(77)", ctx);
        assert.equal(ctx.state.watchlist.has(77), true);
        assert.deepEqual(JSON.parse(ctx.localStorage.getItem("fpl_watchlist")), [77]);
        vm.runInContext("updateWatchlistBadge()", ctx);
        assert.equal(els.watchlistBadgeCount.textContent, "1");
        assert.equal(els.watchlistBadgeCount.hidden, false);
        vm.runInContext("toggleWatchlist(77)", ctx);
        assert.equal(ctx.state.watchlist.has(77), false);
        assert.deepEqual(JSON.parse(ctx.localStorage.getItem("fpl_watchlist")), []);
        vm.runInContext("updateWatchlistBadge()", ctx);
        assert.equal(els.watchlistBadgeCount.textContent, "0");
        assert.equal(els.watchlistBadgeCount.hidden, true);
        ''')
        self.assertIn("OK", out)

    def test_watchlist_hub_render_table(self):
        out = run_node('''
        ctx.localStorage.removeItem("fpl_watchlist");
        ctx.state.watchlist = new Set([101]);
        ctx.state.playersIndex = [];
        ctx.availabilityIndex = new Map();
        const hub = { classList: { add() {}, remove() {}, contains() { return false; } }, innerHTML: "", querySelector: () => null, querySelectorAll: () => [] };
        const hubCount = { textContent: "", hidden: true, setAttribute() {}, classList: { add() {}, remove() {}, contains() { return false; } } };
        const cmpSearch1 = { value: "", dataset: {} };
        const els = { watchlistHub: hub, watchlistHubCount: hubCount, cmpSearch1: cmpSearch1, scoutTable: { innerHTML: "", setAttribute() {}, getAttribute() { return null; }, dataset: {} } };
        ctx.document.querySelector = (sel) => {
          const m = String(sel).match(/^#([\\w-]+)/);
          return m && els[m[1]] ? els[m[1]] : null;
        };
        ctx.document.getElementById = (id) => els[id] || null;
        const p101 = {
          id: 101, web_name: "Saka", full_name: "Bukayo Saka", team_short: "ARS", pos: 3, pos_name: "MID",
          now_cost: 85, next_gw_xpts: 6.5, xpts_4gw: 24.25, xpts_3gw: 18.5, net_transfers: 30000,
          status: "a", news: null,
          upcoming_fixtures: [
            { gw: 18, label: "ARS (H)", fdr: 2.0, is_blank: false },
            { gw: 19, label: "CHE (A)", fdr: 3.5, is_blank: false },
            { gw: 20, label: "LIV (H)", fdr: 4.0, is_blank: false },
            { gw: 21, label: "BLANK", fdr: 5, is_blank: true },
          ],
        };
        ctx.ensurePlayerListCache = async () => new Map([[101, p101]]);
        await vm.runInContext("renderWatchlistHub()", ctx);
        const html = hub.innerHTML;
        assert.ok(html.includes("Saka"), "player name missing: " + html);
        assert.ok(html.includes("£8.5m"), "price missing: " + html);
        assert.ok(html.includes("6.5"), "next GW xPts missing: " + html);
        assert.ok(html.includes("24.25"), "4 GW xPts missing: " + html);
        assert.ok(html.includes("ARS (H)"), "FDR fixture missing: " + html);
        assert.ok(html.includes("2.0"), "FDR value missing: " + html);
        assert.ok(html.includes("BLANK"), "blank fixture missing: " + html);
        assert.ok(html.includes("เทียบ 1v1"), "compare action missing: " + html);
        assert.ok(html.includes("เอาเข้า Multi-GW Planner"), "planner action missing: " + html);
        assert.ok(html.includes("ลบออกจากลิสต์"), "remove action missing: " + html);
        assert.equal(hubCount.textContent, "(1)");
        assert.equal(hubCount.hidden, false);
        ''')
        self.assertIn("OK", out)

    def test_watchlist_hub_empty_state(self):
        out = run_node('''
        ctx.localStorage.removeItem("fpl_watchlist");
        ctx.state.watchlist = new Set();
        const hub = { classList: { add() {}, remove() {}, contains() { return false; } }, innerHTML: "", querySelector: () => null, querySelectorAll: () => [] };
        const els = { watchlistHub: hub, scoutTable: { innerHTML: "", setAttribute() {}, getAttribute() { return null; }, dataset: {} } };
        ctx.document.querySelector = (sel) => {
          const m = String(sel).match(/^#([\\w-]+)/);
          return m && els[m[1]] ? els[m[1]] : null;
        };
        ctx.document.getElementById = (id) => els[id] || null;
        vm.runInContext("renderWatchlistHub()", ctx);
        const html = hub.innerHTML;
        assert.ok(html.includes("ยังไม่มีนักเตะใน Watchlist"), "empty title missing: " + html);
        assert.ok(html.includes("กลับไปค้นหานักเตะ"), "back-to-scout CTA missing: " + html);
        assert.ok(html.includes("data-go-scout-search"), "back-to-scout action missing: " + html);
        assert.ok(!html.includes("เทียบ 1v1"), "no actions in empty state: " + html);
        ''')
        self.assertIn("OK", out)

    def test_watchlist_hub_theme_and_guardrails(self):
        css = read("compact-ui.css")
        self.assertIn("--navy: #ffffff;", css, "light-theme --navy must stay #ffffff")
        self.assertIn("[data-theme=\"light\"]", css)
        extra = read("styles-extra.css")
        start = extra.index("/* ==================== Watchlist Hub (Phase 3")
        block = extra[start:]
        # Use a line-by-line check to avoid false positives from "border-radius" and "border"
        # where "order" is a substring of "border". Only flag standalone "order:" property.
        self.assertFalse(
            any(line.strip().startswith("order:") for line in block.splitlines()),
            "Watchlist Hub CSS must not use CSS order:"
        )
        html = read("index.html")
        panelStart = html.index('id="sc-sub-watchlist"')
        panelEnd = html.index("</div>", panelStart) + 6
        self.assertNotIn("<details", html[panelStart:panelEnd])


class TestWatchlistHubScoutSearch(unittest.TestCase):
    def test_scout_js_has_no_syntax_error(self):
        res = subprocess.run(["node", "--check", str(STATIC / "tabs" / "scout.js")], capture_output=True, text=True)
        self.assertEqual(res.returncode, 0, res.stderr)


if __name__ == "__main__":
    unittest.main()
