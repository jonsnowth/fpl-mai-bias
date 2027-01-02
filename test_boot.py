import subprocess
import sys
sys.path.insert(0, '.')

def node_boot(extra_js_lines):
    bootstrap = [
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
        '    }',
        '  };',
        '}',
        'function makeStorage() {',
        '  const m = new Map();',
        '  return { get length() { return m.size; }, key: (i) => [...m.keys()][i] ?? null,',
        '    getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }',
        '}',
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
    bootstrap = "\n".join(bootstrap)
    # Convert {{ ... }} to { ... } in the extra code before appending
    extra_js = "\n".join(extra_js_lines)
    processed = extra_js.replace("{{", "{").replace("}}", "}")
    full = bootstrap + "\n" + processed + "\nconsole.log('OK');\nprocess.exit(0);\n"
    return full

# Test with the empty_state extra code
extra = '''ctx.localStorage.removeItem("fpl_watchlist");
ctx.state.watchlist = new Set();
const hub = { classList: { add() {}, remove() {}, contains() { return false; } }, innerHTML: "", querySelector: () => null, querySelectorAll: () => [] };
const els = { watchlistHub: hub, scoutTable: { innerHTML: "", setAttribute() {}, getAttribute() { return null; }, dataset: {} } };
ctx.document.querySelector = (sel) => {
  const m = String(sel).match(/^#([\\w-]+)/);
  return m && els[m[1]] ? els[m[1]] : null;
};
ctx.document.getElementById = (id) => els[id] || null;
vm.runInContext("toggleWatchlist(77)", ctx);
const html = hub.innerHTML;
assert.ok(html.includes("ยังไม่มีนักเตะ在 Watchlist"), "empty title missing");
'''

boot = node_boot(extra.split("\n"))
print("=== BOOTSTRAP ===")
print(boot[:500])
print("=== END BOOTSTRAP ===")
print(f"Total length: {len(boot)}")

# Run node
res = subprocess.run(["node", "-e", boot], capture_output=True, text=True, cwd=r"D:\Drive\00 Project\FPL")
print("=== STDOUT ===")
print(res.stdout)
print("=== STDERR ===")
print(res.stderr)
print(f"Return code: {res.returncode}")
