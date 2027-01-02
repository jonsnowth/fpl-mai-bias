def node_boot(extra_js):
    return f'''
import assert from "node:assert";
import fs from "node:fs";
import vm from "node:vm";
const read = (p) => fs.readFileSync("static/" + p, "utf8");
function makeEl() {
  const attrs = new Map(); const classes = new Set();
  return {
    classList: {
      add: (...c) => c.forEach((x) => classes.add(x)), remove: (...c) => c.forEach((x) => classes.delete(x)),
      toggle: (c, f) => { if (f === undefined) return classes.has(c) ? (classes.delete(c), false) : (f ? classes.add(c) : classes.delete(c), Boolean(f)); return Boolean(f); }, contains: (c) => classes.has(c) }
    };
  };
}
function makeStorage() {
  const m = new Map();
  return { get length() { return m.size; }, key: (i) => [...m.keys()][i] ?? null,
    getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
}
const ctx = {
  console, setTimeout: () => 0, clearTimeout: () => {}, setInterval: () => 0, clearInterval: () => {},
  requestAnimationFrame: () => 0, requestIdleCallback: () => 0, Promise, Map, Set, WeakMap, URL, URLSearchParams,
  Date, Math, Number, String, Boolean, Array, Object, RegExp, Error,
  Event: class Event { constructor(t) { this.type = t; } },
  MutationObserver: class { observe() {} disconnect() {} },
  IntersectionObserver: class { observe() {} disconnect() {} },
  navigator: { onLine: true, userAgent: "node-test", serviceWorker: null },
  localStorage: makeStorage(), sessionStorage: makeStorage(),
  history: { pushState() {}, replaceState() {} },
  location: { hostname: "fplnba.web.app", origin: "https://fplnba.web.app", pathname: "/", search: "", hash: "", href: "https://fplnba.web.app/" },
  matchMedia: () => ( { matches: false, addEventListener() {} } ),
  fetch: async () => ( { ok: true, status: 200, json: async () => ( { players: [] } ), text: async () => "" } ),
  addEventListener() {}, removeEventListener() {}, dispatchEvent() {},
  document: {
    documentElement: makeEl(), body: makeEl(), head: makeEl(), visibilityState: "visible", activeElement: null,
    getElementById: () => null, querySelector: () => null, querySelectorAll: () => [],
    createElement: () => makeEl(), addEventListener() {}, removeEventListener() {},
  }},
};
ctx.window = ctx; ctx.globalThis = ctx; vm.createContext(ctx);
const loadOrder = ["core/ui-helpers.js", "core/api-swr.js", "core/auth-sync.js", "core/modals.js", "core/team-loader.js", "core/router.js", "tabs/pitch.js", "app.js", "tabs/scout.js"];
for (const rel of loadOrder) vm.runInContext(read(rel), ctx, { filename: rel });
{extra_js}
console.log("OK");
process.exit(0);
'''

# Test with the router_wiring extra_js
extra = '''
assert.deepEqual(ctx.SUB_PAGES.scout.values, ["scout", "xi", "price", "form", "watchlist"]);
assert.deepEqual(ctx.resolvePage("scout", "watchlist"), { tab: "scout", sub: "watchlist" });
assert.equal(ctx.pageHash("scout", "watchlist"), "#scout/watchlist");
assert.deepEqual(ctx.resolvePage(ctx.parseHashRoute("#scout/watchlist"), { tab: "scout", sub: "watchlist" }));
assert.equal(ctx.resolvePage("scout", "").sub, "scout");
'''
result = node_boot(extra)
print("First 600 chars:")
print(result[:600])
print(f"\nTotal length: {len(result)}")

# Check if the generated JS has the right structure
import re
# Count occurrences of tab: in the generated output
matches = re.findall(r'\"tab\":\s*\"([^\"]+)\', result)
print(f"\n'tab' matches: {matches}")
