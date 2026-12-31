// Automated runtime unit tests for the modularized FPL frontend (zero npm dependencies).
// Runs in Node via built-in node:test + node:vm, executed by deploy.bat and tests/test_smoke.py.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const staticDir = join(dirname(fileURLToPath(import.meta.url)), "..", "static");

function makeEl() {
  const attrs = new Map();
  const classes = new Set();
  return {
    classList: {
      add: (...c) => c.forEach((x) => classes.add(x)),
      remove: (...c) => c.forEach((x) => classes.delete(x)),
      toggle: (c, force) => {
        if (force === undefined) return classes.has(c) ? (classes.delete(c), false) : (classes.add(c), true);
        if (force) classes.add(c);
        else classes.delete(c);
        return Boolean(force);
      },
      contains: (c) => classes.has(c),
    },
    style: { setProperty() {} },
    dataset: {},
    options: [],
    children: [],
    value: "",
    textContent: "",
    innerHTML: "",
    open: false,
    hidden: false,
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() {},
    appendChild() {},
    prepend() {},
    remove() {},
    removeAttribute: (k) => attrs.delete(k),
    setAttribute: (k, v) => attrs.set(k, String(v)),
    getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
    querySelector: () => makeEl(),
    querySelectorAll: () => [],
    closest: () => null,
    focus() {},
    blur() {},
    click() {},
    scrollIntoView() {},
  };
}

function makeStorage() {
  const m = new Map();
  return {
    get length() { return m.size; },
    key: (i) => [...m.keys()][i] ?? null,
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
  };
}

function bootFrontend({ fetchImpl } = {}) {
  let fetchCalls = 0;
  const ctx = {
    console,
    setTimeout: () => 0,
    clearTimeout: () => {},
    setInterval: () => 0,
    clearInterval: () => {},
    requestAnimationFrame: () => 0,
    requestIdleCallback: () => 0,
    Promise,
    Map,
    Set,
    WeakMap,
    URL,
    URLSearchParams,
    Date,
    Math,
    JSON,
    Number,
    String,
    Boolean,
    Array,
    Object,
    RegExp,
    Error,
    Event: class Event { constructor(t) { this.type = t; } },
    MutationObserver: class { observe() {} disconnect() {} },
    IntersectionObserver: class { observe() {} disconnect() {} },
    navigator: { onLine: true, userAgent: "node-test", serviceWorker: null },
    localStorage: makeStorage(),
    sessionStorage: makeStorage(),
    history: { pushState() {}, replaceState() {} },
    location: { hostname: "fplnba.web.app", origin: "https://fplnba.web.app", pathname: "/", search: "", hash: "", href: "https://fplnba.web.app/" },
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    fetch: async (url, opts) => {
      fetchCalls++;
      if (fetchImpl) return fetchImpl(url, opts, fetchCalls);
      return { ok: true, status: 200, json: async () => ({ call: fetchCalls, url: String(url) }), text: async () => "" };
    },
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() {},
    document: {
      documentElement: makeEl(),
      body: makeEl(),
      head: makeEl(),
      visibilityState: "visible",
      activeElement: null,
      getElementById: () => null,
      querySelector: () => null,
      querySelectorAll: () => [],
      createElement: () => makeEl(),
      addEventListener() {},
      removeEventListener() {},
    },
  };
  ctx.window = ctx;
  ctx.globalThis = ctx;
  vm.createContext(ctx);

  const loadOrder = [
    "core/ui-helpers.js",
    "core/api-swr.js",
    "core/auth-sync.js",
    "core/modals.js",
    "core/team-loader.js",
    "core/router.js",
    "tabs/pitch.js",
    "app.js",
    "tabs/live.js",
    "tabs/league.js",
    "tabs/model.js",
    "tabs/fixtures.js",
  ];
  for (const rel of loadOrder) {
    const code = readFileSync(join(staticDir, rel), "utf8");
    vm.runInContext(code, ctx, { filename: rel });
  }
  return { ctx, getFetchCalls: () => fetchCalls };
}

function makeSquad15() {
  const mk = (id, pos, xpts, extra = {}) => ({
    id,
    pos,
    pos_name: ["", "GK", "DEF", "MID", "FWD"][pos],
    web_name: `P${id}`,
    team_short: "ARS",
    xpts,
    is_captain: false,
    is_vice_captain: false,
    ...extra,
  });
  return {
    starters: [
      mk(1, 1, 4.5),
      mk(3, 2, 5.0),
      mk(4, 2, 4.2),
      mk(5, 2, 3.8),
      mk(6, 2, 3.5),
      mk(8, 3, 7.2),
      mk(9, 3, 6.1),
      mk(10, 3, 5.4),
      mk(11, 3, 4.9),
      mk(13, 4, 8.5, { is_captain: true }),
      mk(14, 4, 5.9, { is_vice_captain: true }),
    ],
    bench: [
      mk(2, 1, 2.1),
      mk(7, 2, 2.4),
      mk(12, 3, 6.8), // higher than starter #6 (DEF 3.5) -> should be swapped in by autoPickLineup
      mk(15, 4, 3.1),
    ],
  };
}

test("all core, eager tab, and split lazy modules load and expose expected APIs", () => {
  const { ctx } = bootFrontend();
  for (const fn of ["escHtml", "escapeHtmlAttr", "fmtCost", "fmtGain", "fdrClass", "parseTeamIdInput", "renderSkeletonHtml"]) {
    assert.equal(vm.runInContext(`typeof ${fn}`, ctx), "function", `missing ${fn}`);
  }
  for (const fn of ["apiGet", "cachedApiGet", "clearApiCache", "parseHashRoute", "loadTabModule", "loadLazyExtras"]) {
    assert.equal(vm.runInContext(`typeof ${fn}`, ctx), "function", `missing ${fn}`);
  }
  for (const fn of ["loadTeam", "renderManagerMeta", "fetchTransfers", "switchToTab", "activateSubTab", "setupAccessibleDialog", "bindModalEvents"]) {
    assert.equal(vm.runInContext(`typeof ${fn}`, ctx), "function", `missing ${fn}`);
  }
  for (const ns of ["live", "league", "model", "fixtures"]) {
    assert.equal(vm.runInContext(`typeof FPLTabs.${ns}`, ctx), "object", `missing FPLTabs.${ns}`);
  }
  assert.equal(vm.runInContext("typeof FPLTabs.fixtures.renderTeamStrength", ctx), "function");
  assert.equal(vm.runInContext("typeof FPLTabs.league.loadLeague", ctx), "function");
  assert.equal(vm.runInContext("typeof FPLTabs.live.loadLivePoints", ctx), "function");
});

test("parseHashRoute strips query strings and parses sub-tabs", () => {
  const { ctx } = bootFrontend();
  const cases = [
    ["#postreview", { tab: "postreview", sub: "" }],
    ["#postreview?utm_source=openbot", { tab: "postreview", sub: "" }],
    ["#transfers/plan?utm_source=openbot&x=1", { tab: "transfers", sub: "plan" }],
    ["", { tab: "", sub: "" }],
  ];
  for (const [input, expected] of cases) {
    const got = JSON.parse(vm.runInContext(`JSON.stringify(parseHashRoute(${JSON.stringify(input)}))`, ctx));
    assert.deepEqual(got, expected, `input=${input}`);
  }
});

test("escHtml and escapeHtmlAttr neutralize HTML/attribute XSS payloads", () => {
  const { ctx } = bootFrontend();
  assert.equal(vm.runInContext(`escHtml('<img src=x onerror="alert(1)">')`, ctx), "&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
  assert.equal(vm.runInContext(`escapeHtmlAttr("O'Brien & Co")`, ctx), "O&#39;Brien &amp; Co");
  assert.equal(vm.runInContext(`escHtml(null)`, ctx), "");
  assert.equal(vm.runInContext(`escHtml(42)`, ctx), "42");
});

test("formatting and parseTeamIdInput helpers handle valid and invalid inputs", () => {
  const { ctx } = bootFrontend();
  assert.equal(vm.runInContext("fmtCost(105)", ctx), "£10.5m");
  assert.equal(vm.runInContext("fmtCost(0)", ctx), "£0.0m");
  assert.match(vm.runInContext("fmtGain(2.34)", ctx), /gain-pos.*\+2\.3/);
  assert.match(vm.runInContext("fmtGain(-1.2)", ctx), /gain-neg.*-1\.2/);
  assert.equal(vm.runInContext("fdrClass(2, false)", ctx), "fdr-2 fdr-s20");
  assert.equal(vm.runInContext("fdrClass(5, true)", ctx), "fdr-blank");
  assert.equal(vm.runInContext('parseTeamIdInput("123456")', ctx), 123456);
  assert.equal(vm.runInContext('parseTeamIdInput("https://fantasy.premierleague.com/entry/987654/event/15")', ctx), 987654);
  assert.equal(vm.runInContext('parseTeamIdInput("not-a-team")', ctx), null);
});

test("autoPickLineup, legalSwapPartners, applyLineupSwap, and formationOf obey FPL constraints", () => {
  const { ctx } = bootFrontend();
  ctx.__squad = makeSquad15();
  vm.runInContext("state.teamData = { lineup: __squad };", ctx);

  const ok = vm.runInContext("autoPickLineup()", ctx);
  assert.equal(ok, true);
  assert.equal(vm.runInContext("state.teamData.lineup.starters.length", ctx), 11);
  assert.equal(vm.runInContext("state.teamData.lineup.bench.length", ctx), 4);
  assert.equal(vm.runInContext("state.teamData.lineup.starters.some((p) => p.id === 12)", ctx), true, "bench MID with 6.8 xPts should start");
  assert.equal(vm.runInContext("state.teamData.lineup.bench[0].pos", ctx), 1, "bench slot 0 must be GK");
  assert.equal(vm.runInContext("state.teamData.lineup.starters.find((p) => p.is_captain).id", ctx), 13, "top xPts player should be captain");
  assert.equal(vm.runInContext("state.teamData.lineup.starters.find((p) => p.is_vice_captain).id", ctx), 8, "2nd xPts player should be vice");
  assert.equal(vm.runInContext("formationOf(state.teamData.lineup)", ctx), "3-5-2");

  // Legal swaps for captain #13 (FWD): swapping with bench #6 (DEF 3.5) yields valid 4-5-1 and transfers armband
  const partners = JSON.parse(vm.runInContext("JSON.stringify(legalSwapPartners(13).map((p) => p.id))", ctx));
  assert.ok(partners.includes(6), "DEF on bench should be legal swap partner for FWD in 3-5-2");
  vm.runInContext("applyLineupSwap(13, 6);", ctx);
  assert.equal(vm.runInContext("formationOf(state.teamData.lineup)", ctx), "4-5-1");
  assert.equal(vm.runInContext("state.teamData.lineup.starters.find((p) => p.is_captain).id", ctx), 6, "armband should follow the slot");
});

test("cachedApiGet hits cache within TTL and clearApiCache invalidates matching prefix", async () => {
  const { ctx, getFetchCalls } = bootFrontend();
  const before = getFetchCalls();
  const r1 = await vm.runInContext('cachedApiGet("/api/test-item?a=1", 60000)', ctx);
  const r2 = await vm.runInContext('cachedApiGet("/api/test-item?a=1", 60000)', ctx);
  assert.equal(r1.call, before + 1);
  assert.equal(r2.call, r1.call);
  assert.equal(getFetchCalls(), before + 1);

  vm.runInContext('clearApiCache("/api/test-item");', ctx);
  const r3 = await vm.runInContext('cachedApiGet("/api/test-item?a=1", 60000)', ctx);
  assert.equal(r3.call, before + 2);
  assert.equal(getFetchCalls(), before + 2);
});

test("FPLTabs.league.renderRivalChips respects half-season windows and unknown state", () => {
  const { ctx } = bootFrontend();
  const unknown = vm.runInContext("FPLTabs.league.renderRivalChips(null, 10)", ctx);
  assert.equal((unknown.match(/rival-chip unknown/g) || []).length, 4);

  const hist = JSON.stringify([{ name: "wildcard", event: 5 }, { name: "bboost", event: 24 }]);
  const h1 = vm.runInContext(`FPLTabs.league.renderRivalChips(${hist}, 12)`, ctx);
  assert.match(h1, /WC GW5/);
  assert.match(h1, /BB ✓/);

  const h2 = vm.runInContext(`FPLTabs.league.renderRivalChips(${hist}, 25)`, ctx);
  assert.match(h2, /WC ✓/);
  assert.match(h2, /BB GW24/);
});

test("renderSkeletonHtml handles pitch, cards, rows, and clamping", () => {
  const { ctx } = bootFrontend();
  assert.match(vm.runInContext('renderSkeletonHtml("pitch")', ctx), /sk-pitch/);
  assert.equal((vm.runInContext('renderSkeletonHtml("cards", 3)', ctx).match(/sk-card/g) || []).length, 3);
  assert.equal((vm.runInContext('renderSkeletonHtml("rows", 99)', ctx).match(/sk-row/g) || []).length, 12);
});

test("resolveCompareInputId prefers dataset.playerId over ambiguous web_name", () => {
  const { ctx } = bootFrontend();
  vm.runInContext(
    `state.playersIndex = [
      { id: 111, web_name: "Smith", full_name: "Alex Smith" },
      { id: 222, web_name: "Smith", full_name: "Ben Smith" },
    ];
    globalThis.__cmpEl = { dataset: { playerId: "222" }, value: "Smith" };`,
    ctx
  );
  assert.equal(vm.runInContext("resolveCompareInputId(__cmpEl)", ctx), 222);
  vm.runInContext('__cmpEl = { dataset: {}, value: "Smith" };', ctx);
  assert.equal(vm.runInContext("resolveCompareInputId(__cmpEl)", ctx), 111);
});

test("priceRiskLevel matches threshold tiers", () => {
  const { ctx } = bootFrontend();
  // eoPct = 10 => threshold = 18000 + 10 * 4200 = 60000
  assert.equal(vm.runInContext("priceRiskLevel(60000, 10)", ctx), "สูง");
  assert.equal(vm.runInContext("priceRiskLevel(42000, 10)", ctx), "กลาง");
  assert.equal(vm.runInContext("priceRiskLevel(41999, 10)", ctx), "ต่ำ");
  assert.equal(vm.runInContext("priceRiskLevel(-60000, 10)", ctx), "สูง");
});

test("toggleWatchlist updates state.watchlist and persists fpl_watchlist without ReferenceError", () => {
  const { ctx } = bootFrontend();
  vm.runInContext("toggleWatchlist(77)", ctx);
  assert.equal(vm.runInContext("state.watchlist.has(77)", ctx), true);
  assert.deepEqual(JSON.parse(vm.runInContext('localStorage.getItem("fpl_watchlist")', ctx)), [77]);

  vm.runInContext("toggleWatchlist(77)", ctx);
  assert.equal(vm.runInContext("state.watchlist.has(77)", ctx), false);
  assert.deepEqual(JSON.parse(vm.runInContext('localStorage.getItem("fpl_watchlist")', ctx)), []);
});

test("openPlayerDetail is defined globally and price/devmode exports exist", () => {
  const { ctx } = bootFrontend();
  assert.equal(vm.runInContext("typeof openPlayerDetail", ctx), "function");
  assert.equal(vm.runInContext("typeof window.openPlayerDetail", ctx), "function");

  for (const rel of ["tabs/price.js", "tabs/devmode.js"]) {
    const code = readFileSync(join(staticDir, rel), "utf8");
    vm.runInContext(code, ctx, { filename: rel });
  }
  for (const fn of ["load", "render", "hasCache", "getCache", "toggleSquadOnly", "resetFilters"]) {
    assert.equal(vm.runInContext(`typeof window.FPLTabs.price.${fn}`, ctx), "function", `missing price.${fn}`);
  }
  for (const fn of ["init", "getDevElementKey", "applyUiTextOverrides", "saveOverride"]) {
    assert.equal(vm.runInContext(`typeof window.FPLTabs.devmode.${fn}`, ctx), "function", `missing devmode.${fn}`);
  }
});

test("teamBudgetTenths returns total_sellable_value without double-counting bank", () => {
  const src = readFileSync(join(staticDir, "tabs/transfers.js"), "utf8");
  const match = src.match(/function teamBudgetTenths\(\) \{[\s\S]*?\n\}/);
  assert.ok(match, "teamBudgetTenths not found in static/tabs/transfers.js");
  const { ctx } = bootFrontend();
  vm.runInContext(match[0], ctx, { filename: "tabs/transfers.js#teamBudgetTenths" });
  assert.equal(
    vm.runInContext("state.teamData = { manager: { total_sellable_value: 1025, bank: 20 } }; teamBudgetTenths()", ctx),
    1025
  );
  assert.equal(vm.runInContext("state.teamData = null; teamBudgetTenths()", ctx), null);
});

test("cachedApiGet stale revalidation runs quietly and deduplicates", async () => {
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const urls = [];
  const { ctx } = bootFrontend({
    fetchImpl: (url) => {
      urls.push(String(url));
      if (String(url).includes("/api/stale-test")) {
        return gate.then(() => ({ ok: true, status: 200, json: async () => ({ fresh: true }), text: async () => "" }));
      }
      return { ok: true, status: 200, json: async () => ({}), text: async () => "" };
    },
  });
  vm.runInContext(
    `(() => {
      globalThis.__netLoadStarts = 0;
      const orig = netLoadStart;
      netLoadStart = function () { globalThis.__netLoadStarts++; return orig(); };
    })();`,
    ctx
  );
  const url = "/api/stale-test?x=1";
  ctx.localStorage.setItem(
    `fpl_swr_${url}`,
    JSON.stringify({ at: Date.now() - 10 * 60 * 1000, data: { stale: true, marker: 123 } })
  );
  const staleFetches = () => urls.filter((u) => u.includes("/api/stale-test")).length;

  const r1 = await vm.runInContext(`cachedApiGet(${JSON.stringify(url)}, 1000)`, ctx);
  const r2 = await vm.runInContext(`cachedApiGet(${JSON.stringify(url)}, 1000)`, ctx);
  assert.equal(r1.stale, true);
  assert.equal(r1.marker, 123);
  assert.equal(r2.stale, true);
  assert.equal(r2.marker, 123);
  assert.equal(staleFetches(), 1, "only one background revalidation should fire while in flight");
  assert.equal(vm.runInContext("__netLoadStarts", ctx), 0, "stale revalidation must be quiet");

  release();
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(staleFetches(), 1, "second cachedApiGet must deduplicate the background fetch");
});

test("each main page has a sidebar button, mobile group, title icon and panel", () => {
  const { ctx } = bootFrontend();
  const html = readFileSync(join(staticDir, "index.html"), "utf8");
  const panels = Array.from(html.matchAll(/<main id="tab-([\w-]+)"/g), m => m[1]).sort();
  const buttons = Array.from(html.matchAll(/class="sidebar-item [^"]+" data-tab="([\w-]+)"/g), m => m[1]).sort();
  assert.equal(panels.length, 13);
  assert.deepEqual(buttons, panels);
  const mobile = vm.runInContext("NAV_GROUPS.flatMap(group => group.tabs)", ctx);
  assert.deepEqual(Array.from(mobile).sort(), panels);
  for (const tab of panels) {
    assert.doesNotMatch(ctx.navIcon(tab), /undefined/);
    assert.equal(ctx.resolvePage(tab).tab, tab);
  }
});

test("deep links round-trip, preserve legacy aliases and fall back within the correct group", () => {
  const { ctx } = bootFrontend();
  const html = readFileSync(join(staticDir, "index.html"), "utf8");
  const groups = vm.runInContext("SUB_PAGES", ctx);
  for (const [tab, { attr, prefix, values }] of Object.entries(groups)) {
    for (const sub of values) {
      assert.ok(html.includes(`${attr}="${sub}"`));
      assert.ok(html.includes(`id="${prefix}${sub}"`));
      const route = ctx.parseHashRoute(ctx.pageHash(tab, sub));
      assert.equal(ctx.resolvePage(route.tab, route.sub).sub, sub);
    }
    assert.equal(ctx.resolvePage(tab, "unknown").sub, values[0]);
  }
  for (const [name, sub, url] of [
    ["price", "", "#scout/price"], ["form", "", "#scout/form"],
    ["setpieces", "", "#injuries/setpieces"], ["scout", "compare", "#compare"],
    ["pitch", "plan", "#pitch"], ["unknown", "", "#pitch"],
  ]) {
    const target = ctx.resolvePage(name, sub);
    assert.equal(ctx.pageHash(target.tab, target.sub), url);
  }
});

test("sub-navigation updates visible content, history and accessibility together", () => {
  const { ctx } = bootFrontend();
  const buttons = [makeEl(), makeEl()];
  const panels = { "inj-sub-injuries": makeEl(), "inj-sub-setpieces": makeEl() };
  buttons[0].setAttribute("data-inj-sub", "injuries");
  buttons[1].setAttribute("data-inj-sub", "setpieces");
  ctx.document.querySelectorAll = selector => selector === "[data-inj-sub]" ? buttons : [];
  ctx.document.getElementById = id => panels[id];
  const replaced = [];
  ctx.history.replaceState = (_, __, hash) => replaced.push(hash);
  let loads = 0;
  ctx.loadSetPieceMatrix = () => loads++;
  ctx.activateSubTab("data-inj-sub", "setpieces", "inj-sub-");
  assert.equal(buttons[1].getAttribute("aria-pressed"), "true");
  assert.equal(buttons[1].getAttribute("aria-controls"), "inj-sub-setpieces");
  assert.ok(panels["inj-sub-injuries"].classList.contains("hidden"));
  assert.ok(panels["inj-sub-setpieces"].classList.contains("active"));
  ctx.activateSubTab("data-inj-sub", "invalid", "inj-sub-");
  ctx.activateSubTab("data-inj-sub", "injuries", "inj-sub-");
  assert.equal(loads, 1);
  assert.deepEqual(replaced, ["#injuries/setpieces", "#injuries"]);
  assert.equal(buttons[1].getAttribute("aria-pressed"), "false");
  assert.ok(panels["inj-sub-setpieces"].classList.contains("hidden"));
});

test("a creator or wildcard preview cannot overwrite the user's selected GW and XI score", () => {
  const { ctx } = bootFrontend();
  const nodes = new Map();
  ctx.document.querySelector = (sel) => {
    if (!nodes.has(sel)) nodes.set(sel, makeEl());
    return nodes.get(sel);
  };
  vm.runInContext("state.pitchGwOffset = 2", ctx);
  const score = ctx.document.querySelector("#totalXiXpts");
  score.textContent = "57.3";
  const gw = ctx.document.querySelector("#pitchGwSelect");
  gw.value = "2";
  for (const prefix of ["creator", "wc"]) {
    ctx.renderPitchNodes({ ...makeSquad15(), starting_xpts_with_captain: 72 }, prefix);
    assert.equal(score.textContent, "57.3");
    assert.equal(gw.value, "2");
    assert.match(nodes.get(`#${prefix}RowGK`).innerHTML, /class="fplr-plate"/);
  }
});

test("the last scout search wins and a failure replaces the loading state with a retry hint", async () => {
  const { ctx } = bootFrontend();
  const table = makeEl(), tbody = makeEl(), query = makeEl(), feedback = makeEl();
  const nodes = { "#scoutTable": table, "#scoutTable tbody": tbody, "#scoutQuery": query, "#scoutFeedback": feedback };
  ctx.document.querySelector = sel => nodes[sel] || null;
  const requests = [];
  ctx.cachedApiGet = () => new Promise((resolve, reject) => requests.push({ resolve, reject }));
  ctx.getModelWeightsParam = () => "";
  ctx.enrichScoutShooting = async () => {};
  vm.runInContext(readFileSync(join(staticDir, "tabs/scout.js"), "utf8"), ctx);
  const scout = ctx.FPLTabs.scout;
  query.value = "first";
  const first = scout.load();
  query.value = "second";
  const second = scout.load();
  assert.equal(table.getAttribute("aria-busy"), "true");
  requests[1].resolve({ players: [] });
  await second;
  requests[0].resolve({ players: [{ id: 19 }] });
  await first;
  assert.equal(scout.cachedPlayers().length, 0);
  assert.equal(table.getAttribute("aria-busy"), "false");
  assert.match(tbody.innerHTML, /ไม่พบนักเตะ/);
  const failed = scout.load();
  requests[2].reject(new Error("offline"));
  await failed;
  assert.equal(tbody.innerHTML, "");
  assert.equal(feedback.classList.contains("hidden"), false);
  assert.match(feedback.textContent, /ลองอีกครั้ง/);
  assert.equal(table.getAttribute("aria-busy"), "false");
});

test("503 and offline reads keep the original capture time and reject another GW, manager, or expired live copy", async () => {
  let offline = false;
  const { ctx } = bootFrontend({fetchImpl: async () => {
    if (offline) throw new Error("offline");
    return {status:503, ok:false, json:async()=>({error:"busy"})};
  }});
  const run = s => vm.runInContext(s, ctx);
  run("state.overview={gw_ctx:{current_gw:17,next_gw:18}}");
  const url="/api/live/42";
  const now=Date.now();
  const put = (gw, team_id, at) => ctx.localStorage.setItem("fpl_snap_"+url, JSON.stringify({at,data:{team_id,gw,captured_at_ms:at}}));
  put(17,42,now-75000);
  for (offline of [false,true]) {
    const result=await run(`cachedApiGet("${url}",60000)`);
    assert.equal(ctx.FPLTabs.live.liveStamp(result).saved,true);
    ctx.writeSnap(url,result);
    assert.equal(ctx.readSnap(url,1e6).at,now-75000);
    assert.equal(ctx.localStorage.getItem("fpl_swr_"+url),null);
  }
  for (const [gw,tid,age] of [[16,42,1],[17,43,1],[17,42,901000]]) {
    put(gw,tid,now-age);
    await assert.rejects(ctx.apiGet(url), /offline/);
  }
  assert.equal(ctx.usableEntry("/api/team/42",{at:now-5000, data:{gw_ctx:{current_gw:17,deadline_utc:new Date(now-500).toISOString()}}}),false);
});

function teamHarness() {
  const {ctx}=bootFrontend();
  const nodes=new Map(), pending=[];
  ctx.document.querySelector=sel=>{
    if (sel.includes(".active")) return null;
    if(!nodes.has(sel)) nodes.set(sel,makeEl());
    return nodes.get(sel);
  };
  const run=s=>vm.runInContext(s,ctx);
  for (const fn of ["renderHeaderContext","renderManagerMeta","renderPitchTab","renderChipPlannerLazy","loadSquadInjuryNewsBanner","showLoading","hideLoading","syncProfileToCloud"]) ctx[fn]=()=>{};
  ctx.apiGet=url=>new Promise((resolve,reject)=>pending.push({url,resolve,reject}));
  const data=id=>({manager:{team_id:id,bank:id,available_ft:1},gw_ctx:{current_gw:17,next_gw:18},lineup:{gw:18,...makeSquad15()}});
  return {ctx,run,pending,nodes,data};
}
test("team switch commits only the latest success, retains the old team on error and ignores stale responses",async()=>{
  const {ctx,run,pending,data,nodes}=teamHarness();
  const a=ctx.loadTeam(11),b=ctx.loadTeam(22);
  pending[1].resolve(data(22));await b;
  pending[0].reject(new Error("late"));await a;
  assert.equal(run("state.teamId"),22);
  assert.equal(nodes.get("#teamLoadNotice").classList.contains("hidden"),true);
  const bad=ctx.loadTeam(33);
  assert.equal(run("state.teamId"),22);
  assert.equal(run("state.pendingTeamId"),33);
  pending[2].reject(new Error("fail"));await bad;
  assert.equal(run("state.teamData.manager.team_id"),22);
  assert.match(nodes.get("#teamLoadMessage").textContent,/#22/);
  const first=ctx.loadTeam(11,false,false,true),second=ctx.loadTeam(22,false,false,true),third=ctx.loadTeam(11,false,false,true);
  pending[5].resolve(data(11));await third;
  pending[4].resolve(data(22));pending[3].resolve({...data(11),manager:{team_id:11,bank:999}});
  await Promise.all([first,second]);
  assert.equal(run("state.teamData.manager.bank"),11);
  assert.equal(run("state.pendingTeamId"),null);
});
test("old live and transfer requests cannot redraw after A to B to A",async()=>{
  const {ctx,run,pending}=teamHarness();
  run("state.teamId=3");
  const live=ctx.FPLTabs.live.loadLivePoints(3),tr=ctx.fetchTransfers(3);
  run("teamEpoch+=2");
  pending[0].resolve({gw:17,team_id:3,players:[]});
  pending[1].resolve({id:3});
  await Promise.all([live,tr]);
  assert.ok(!run("state.lastLiveData || state.transferData"));
});
