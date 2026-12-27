// Static checks for the frontend, run by deploy.bat (and tests/test_smoke.py) before every deploy.
// No dependencies: plain Node. Catches the mistakes that a refactor or a lazy-loaded module
// split typically introduces, which a syntax check alone does not see.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "static");
const read = (p) => readFileSync(join(root, p), "utf8");
const problems = [];
const fail = (msg) => problems.push(msg);

// 1. Syntax of every script we serve
const coreScripts = existsSync(join(root, "core"))
  ? readdirSync(join(root, "core")).filter((f) => f.endsWith(".js")).sort().map((f) => `core/${f}`)
  : [];
const tabScripts = readdirSync(join(root, "tabs")).filter((f) => f.endsWith(".js")).sort().map((f) => `tabs/${f}`);
const scripts = [
  ...readdirSync(root).filter((f) => f.endsWith(".js")).sort(),
  ...coreScripts,
  ...tabScripts,
];
for (const f of scripts) {
  try {
    execFileSync(process.execPath, ["--check", join(root, f)], { stdio: "pipe" });
  } catch (e) {
    fail(`syntax error in ${f}: ${String(e.stderr || e.message).split("\n").slice(0, 4).join(" ")}`);
  }
}

// 2. Lazy tab modules: every loadTabModule("x") has static/tabs/x.js exporting what callers call
const callerFiles = ["app.js", ...coreScripts, ...(existsSync(join(root, "tabs", "pitch.js")) ? ["tabs/pitch.js"] : [])];
const callerSrc = callerFiles.map((f) => read(f)).join("\n");
const exportsOf = (name) => {
  const src = read(`tabs/${name}.js`);
  // The real assignment is a code line; header comments often describe the exports too.
  const all = [...src.matchAll(new RegExp(`^\\s*window\\.FPLTabs\\.${name}\\s*=\\s*\\{([^}]*)\\}`, "gm"))];
  const m = all[all.length - 1];
  if (!m) return null;
  return new Set(m[1].split(",").map((s) => s.split(":")[0].trim()).filter(Boolean));
};
const modules = new Set([...callerSrc.matchAll(/loadTabModule\("([a-z0-9_-]+)"\)/g)].map((m) => m[1]));
for (const name of modules) {
  if (!existsSync(join(root, "tabs", `${name}.js`))) {
    fail(`loadTabModule("${name}") but static/tabs/${name}.js does not exist`);
    continue;
  }
  const ex = exportsOf(name);
  if (!ex) {
    fail(`tabs/${name}.js never sets window.FPLTabs.${name}`);
    continue;
  }
  const calls = [...callerSrc.matchAll(new RegExp(`loadTabModule\\("${name}"\\)[\\s\\S]{0,80}?\\(m\\)\\s*=>\\s*m\\.([A-Za-z0-9_]+)`, "g"))].map((m) => m[1]);
  const direct = [...callerSrc.matchAll(new RegExp(`FPLTabs\\?\\.${name}\\?\\.([A-Za-z0-9_]+)`, "g"))].map((m) => m[1]);
  for (const fn of new Set([...calls, ...direct])) {
    if (!ex.has(fn)) fail(`caller invokes tabs/${name}.js "${fn}" but the module only exports: ${[...ex].join(", ")}`);
  }
}

// 3. Local files referenced by index.html exist
const html = read("index.html");
for (const m of html.matchAll(/(?:src|href)="\/([^"?#]+)[^"]*"/g)) {
  if (!existsSync(join(root, m[1]))) fail(`index.html references /${m[1]} which does not exist`);
}

// 4. Element ids used by lazy modules and core modules exist in index.html (or are created in JS)
const htmlIds = new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]));
const allJs = scripts.map((f) => read(f)).join("\n");
const createdIds = new Set([
  ...[...allJs.matchAll(/\.id\s*=\s*"([^"]+)"/g)].map((m) => m[1]),
  ...[...allJs.matchAll(/\sid="([A-Za-z][\w-]*)"/g)].map((m) => m[1]),
]);
for (const f of ["lazy-extras.js", ...coreScripts, ...tabScripts]) {
  const src = read(f);
  const used = [
    ...[...src.matchAll(/\$\("#([A-Za-z][\w-]*)"\)/g)].map((m) => m[1]),
    ...[...src.matchAll(/getElementById\("([A-Za-z][\w-]*)"\)/g)].map((m) => m[1]),
  ];
  for (const id of new Set(used)) {
    if (!htmlIds.has(id) && !createdIds.has(id)) fail(`${f} uses #${id}, which is not in index.html or created in JS`);
  }
}

// 5. Duplicate ids in index.html (the second one is unreachable by $("#id"))
const seen = new Map();
for (const m of html.matchAll(/\sid="([^"]+)"/g)) seen.set(m[1], (seen.get(m[1]) || 0) + 1);
for (const [id, n] of seen) if (n > 1) fail(`index.html has id="${id}" ${n} times`);

// 6. Core module load order, global-scope const/let collision check, and single beforeinstallprompt listener
const appTagIdx = html.indexOf('src="/app.js');
for (const cf of coreScripts) {
  const idx = html.indexOf(`src="/${cf}`);
  if (idx === -1) fail(`index.html does not load /${cf}`);
  else if (appTagIdx !== -1 && idx > appTagIdx) fail(`/${cf} must be loaded before /app.js in index.html`);
}
const deferOrder = [...html.matchAll(/<script\s+src="\/([^"?#]+)(?:\?[^"]*)?"\s+defer><\/script>/g)].map((m) => m[1]);
if (deferOrder.length) {
  const tmpBundle = join(tmpdir(), `fpl_eager_bundle_${process.pid}.js`);
  try {
    writeFileSync(tmpBundle, deferOrder.map((p) => read(p)).join("\n;\n"), "utf8");
    execFileSync(process.execPath, ["--check", tmpBundle], { stdio: "pipe" });
  } catch (e) {
    fail(`global-scope collision across defer scripts (${deferOrder.join(", ")}): ${String(e.stderr || e.message).split("\n").slice(0, 4).join(" ")}`);
  } finally {
    try { unlinkSync(tmpBundle); } catch {}
  }
}
const bipMatches = [...["app.js", ...coreScripts].map((f) => read(f)).join("\n").matchAll(/addEventListener\("beforeinstallprompt"/g)];
if (bipMatches.length > 1) fail(`expected at most 1 beforeinstallprompt listener across core/app.js, found ${bipMatches.length}`);

// 7. Zero inline onclick= handlers across HTML, app.js, core/*.js, and tabs/*.js
const onclickFiles = ["index.html", "app.js", ...coreScripts, ...tabScripts];
for (const f of onclickFiles) {
  const hits = [...read(f).matchAll(/\bonclick\s*=\s*["']/gi)];
  if (hits.length) fail(`${f} contains ${hits.length} inline onclick="..." handler(s); use data-close-el / data-switch-tab / addEventListener`);
}

if (problems.length) {
  console.error(`frontend check: ${problems.length} problem(s)`);
  for (const p of problems) console.error(" - " + p);
  process.exit(1);
}
console.log(`frontend check OK: ${scripts.length} scripts (${coreScripts.length} core), ${modules.size} lazy modules, ${deferOrder.length} eager defer, ${htmlIds.size} ids`);
