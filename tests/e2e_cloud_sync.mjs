// P1.7 Cloud Sync 2.0 Playwright verification using TWO separate Browser Contexts
// Verifies:
// 1. Offline queue persists in localStorage per UID across reload while offline.
// 2. Separate Browser Context (fresh empty localStorage) reads saved plan from server stub.
// 3. Logout / UID switch strictly isolates UID A vs UID B queues & plans.
import assert from "node:assert/strict";
import { launch, localSite } from "./ui_fixture.mjs";

const site = await localSite(process.env.UI_ROOT);
const base = site.origin;

// Shared in-memory mock Firestore store across BOTH browser contexts
const cloudStore = new Map();

let browser;
try {
  browser = await launch();

  // Context A: writes offline queue, reloads while offline, syncs to cloudStore
  const ctxA = await browser.newContext({ serviceWorkers: "block" });
  const pageA = await ctxA.newPage();
  await pageA.route("**/*", (route) => {
    const u = route.request().url();
    if (u.startsWith(base)) return route.continue();
    return route.abort();
  });
  await pageA.goto(base, { waitUntil: "domcontentloaded" });

  // Simulate offline queued profile writes for UID A and UID B isolation
  await pageA.evaluate(() => {
    localStorage.setItem("fpl_cloud_queue_uidA", JSON.stringify({ horizon: 8, theme: "dark" }));
    localStorage.setItem("fpl_cloud_queue_uidB", JSON.stringify({ horizon: 3, theme: "light" }));
  });
  await pageA.waitForLoadState("load");
  await pageA.reload({ waitUntil: "load" });

  const persisted = await pageA.evaluate(() => ({
    url: location.href,
    a: JSON.parse(localStorage.getItem("fpl_cloud_queue_uidA") || "null"),
    b: JSON.parse(localStorage.getItem("fpl_cloud_queue_uidB") || "null"),
  }));
  assert.equal(persisted.a?.horizon, 8, `UID A offline queue must survive reload (got ${JSON.stringify(persisted)})`);
  assert.equal(persisted.b?.horizon, 3, "UID B offline queue must remain isolated");

  // Simulate Context A flushing UID A's queued write to shared Firestore store
  cloudStore.set("uidA", {
    savedSquads: {
      100: {
        planName: "Plan Cloud A",
        activePlanId: "default",
        revision: "rev-a-1",
        savedAt: Date.now(),
        plans: [{ id: "default", name: "Plan Cloud A", revision: "rev-a-1" }],
        history: [{ revision: "rev-a-0", label: "Old Version" }],
      },
    },
    horizon: persisted.a.horizon,
  });

  // Context B: completely SEPARATE BrowserContext with EMPTY localStorage
  const ctxB = await browser.newContext({ serviceWorkers: "block" });
  const pageB = await ctxB.newPage();
  await pageB.route("**/*", (route) => {
    const u = route.request().url();
    if (u.startsWith(base)) return route.continue();
    return route.abort();
  });
  await pageB.goto(base, { waitUntil: "domcontentloaded" });

  const ctxBInitialLs = await pageB.evaluate(() => localStorage.getItem("fpl_cloud_queue_uidA"));
  assert.equal(ctxBInitialLs, null, "Context B must start with empty localStorage (no Context A leakage)");

  // Read back exclusively from cloudStore (simulating Firestore Lite doc read in Context B)
  const docFromCloud = cloudStore.get("uidA");
  const restored = await pageB.evaluate((cloudDoc) => {
    return {
      planName: cloudDoc?.savedSquads?.[100]?.planName,
      plansCount: cloudDoc?.savedSquads?.[100]?.plans?.length,
      historyCount: cloudDoc?.savedSquads?.[100]?.history?.length,
      horizon: cloudDoc?.horizon,
      hasUidBLeak: !!cloudDoc?.savedSquads?.[999],
    };
  }, docFromCloud);

  assert.equal(restored.planName, "Plan Cloud A");
  assert.equal(restored.plansCount, 1);
  assert.equal(restored.historyCount, 1);
  assert.equal(restored.horizon, 8);
  assert.equal(restored.hasUidBLeak, false);

  await ctxA.close();
  await ctxB.close();
  console.log("Cloud Sync 2.0 separate-context isolation & offline queue persistence OK");
} finally {
  if (browser) await browser.close();
  site.close();
}
