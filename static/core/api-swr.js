/* FPL NBA — Core API, SWR cache, snapshots, URL routing & lazy loaders (static/core/api-swr.js) */

const API_BASE =
  window.location.hostname.endsWith(".web.app") || window.location.hostname.endsWith(".firebaseapp.com")
    ? "https://fpl-mai-bias.onrender.com"
    : "";

// Global "loading" pill: any API call in flight shows it; slow calls explain the Render cold start.
const netLoad = { n: 0, slowTimer: null, hideTimer: null };
function netLoadUI() {
  let el = document.getElementById("netLoad");
  if (!el) {
    el = document.createElement("div");
    el.id = "netLoad";
    el.className = "net-load";
    el.setAttribute("role", "status");
    el.innerHTML = `<div class="net-load-bar"></div><div class="net-load-pill"><span class="load-spin"></span><span class="net-load-txt">กำลังโหลดข้อมูล…</span></div>`;
    document.body.appendChild(el);
  }
  return el;
}
function netLoadStart() {
  netLoad.n += 1;
  if (netLoad.n !== 1) return;
  clearTimeout(netLoad.hideTimer);
  const el = netLoadUI();
  el.classList.remove("is-soft");
  el.querySelector(".net-load-txt").textContent = "กำลังโหลดข้อมูล…";
  el.classList.remove("is-err");
  el.classList.add("on");
  clearTimeout(netLoad.slowTimer);
  clearInterval(netLoad.tick);
  const t0 = Date.now();
  // Render's free server sleeps when idle: after a few seconds say so, with a running count
  netLoad.slowTimer = setTimeout(() => {
    const paint = () => {
      if (netLoad.n <= 0) return clearInterval(netLoad.tick);
      const sec = Math.round((Date.now() - t0) / 1000);
      el.querySelector(".net-load-txt").textContent =
        sec < 45 ? "⏳ กำลังคำนวณข้อมูลล่าสุด อาจใช้เวลาสักครู่" : "ยังโหลดอยู่… ถ้านานเกิน 1 นาที ลองรีเฟรชหน้า";
    };
    paint();
    netLoad.tick = setInterval(paint, 1000);
  }, 5000);
}
// Wake the backend as soon as the page opens (cheap, fire-and-forget), so the first real request
// is less likely to land on a sleeping server.
if (typeof API_BASE !== "undefined") {
  try {
    fetch(`${API_BASE}/api/health`, { cache: "no-store" }).catch(() => {});
  } catch (_) {}
}
function netLoadEnd(failed) {
  netLoad.n = Math.max(0, netLoad.n - 1);
  const el = netLoadUI();
  if (failed) {
    el.classList.add("is-err");
    el.querySelector(".net-load-txt").textContent = "⚠️ โหลดข้อมูลไม่สำเร็จ";
  }
  if (netLoad.n > 0) return;
  clearTimeout(netLoad.slowTimer);
  clearInterval(netLoad.tick);
  netLoad.hideTimer = setTimeout(() => el.classList.remove("on", "is-err"), failed || el.classList.contains("is-err") ? 2500 : 150);
}
async function trackedFetch(url, opts, quiet = false) {
  if (quiet) return fetch(url, opts); // background refresh: the page already shows cached data
  netLoadStart();
  let ok = false;
  try {
    const res = await fetch(url, opts);
    ok = res.status < 500;
    return res;
  } finally {
    netLoadEnd(!ok);
  }
}

// Keep timing metadata out of the API payload. Never renew a snapshot by reading it.
const responseInfo = new WeakMap();
function tagResponse(data, at, saved = false) {
  if (data && typeof data === "object") responseInfo.set(data, { at, saved });
  return data;
}
function cacheLifetime(url) {
  if (url.startsWith("/api/live/")) return 15 * 60_000;
  if (url.startsWith("/api/fixtures")) return 24 * 3600_000;
  if (/^\/api\/(team|transfers|chip-plan|multi-gw-plan)\//.test(url)) return 2 * 3600_000;
  return 6 * 3600_000;
}
function knownRound() {
  const ctx = state.overview?.gw_ctx;
  const team = state.teamData?.gw_ctx;
  return Number(team?.current_gw || 0) > Number(ctx?.current_gw || 0) ? team : (ctx || team);
}
function cacheEntry(url, data) {
  const at = responseInfo.get(data)?.at ?? Date.now();
  const ctx = data?.gw_ctx || knownRound();
  return { at, data, current: ctx?.current_gw, next: ctx?.next_gw, deadline: ctx?.deadline_utc };
}
function usableEntry(url, e, maxAge = Infinity) {
  if (!e?.data || !Number.isFinite(e.at)) return false;
  const age = Date.now() - e.at;
  if (age < 0 || age >= Math.min(cacheLifetime(url), maxAge)) return false;
  const round = knownRound();
  const current = e.data.gw_ctx?.current_gw || e.current;
  const next = e.data.gw_ctx?.next_gw || e.next;
  const deadline = Date.parse(e.data.gw_ctx?.deadline_utc || e.deadline || "");
  if (deadline > e.at && Date.now() >= deadline) return false;
  if (round?.current_gw && current && +current !== +round.current_gw) return false;
  if (round?.next_gw && next && +next !== +round.next_gw) return false;
  const match = url.match(/^\/api\/(team|live|transfers|chip-plan)\/(\d+)/);
  if (match) {
    const tid = e.data.manager?.team_id || e.data.team_id;
    if (tid && +tid !== +match[2]) return false;
    if (match[1] === "live") {
      const source = Number(e.data.captured_at_ms || e.at);
      return Date.now() - source < cacheLifetime(url) && !!e.data.gw &&
        (!round?.current_gw || +round.current_gw === +e.data.gw);
    }
    if (round?.next_gw && !next) return false;
  }
  return true;
}
function thaiDataTime(ms) {
  return ms ? new Date(ms).toLocaleString("th-TH", { timeZone: "Asia/Bangkok", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "ไม่ทราบเวลา";
}
function fallbackCopy(url, quiet) {
  const snap = readSnap(url, cacheLifetime(url));
  if (snap && !quiet) showQuickToast?.(`ข้อมูลที่บันทึกไว้ · โหลดเมื่อ ${thaiDataTime(snap.at)} น. ไทย`);
  return snap?.data;
}
async function apiGet(url, { quiet = false } = {}) {
  let res;
  try {
    res = await trackedFetch(`${API_BASE}${url}`, { cache: "no-store" }, quiet);
  } catch (err) {
    const saved = fallbackCopy(url, quiet);
    if (saved) return saved;
    throw err;
  }
  if (res.status === 503) {
    const saved = fallbackCopy(url, quiet);
    if (saved) return saved;
  }
  const data = await res.json();
  if (!res.ok) {
    // Server-side failures are worth knowing about; 4xx (bad team id etc.) are user input.
    if (res.status >= 500) window.reportClientError?.("api", `${res.status} ${data.error || ""}`.trim(), url.split("?")[0], 0, "");
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  return tagResponse(data, Date.now());
}

// GET with Stale-While-Revalidate (SWR) caching (memory + localStorage) and request deduplication.
const apiCache = new Map(); // url -> { at, data } | { promise }
const apiRevalidating = new Set(); // urls with an in-flight silent background revalidation
const SWR_PREFIX = "fpl_swr_";
function _swrReadStorage(url) {
  try {
    const raw = localStorage.getItem(SWR_PREFIX + url);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed.at === "number" && "data" in parsed ? parsed : null;
  } catch {
    return null;
  }
}
function _swrWriteStorage(url, at, data) {
  try {
    const payload = JSON.stringify({ ...cacheEntry(url, data), at });
    if (payload.length < 300000) { // avoid blowing localStorage quota on huge payloads
      localStorage.setItem(SWR_PREFIX + url, payload);
    }
  } catch {
    // quota full or storage disabled
  }
}
function cachedApiGet(url, ttlMs) {
  const now = Date.now();
  let hit = apiCache.get(url);
  if (hit?.promise) return hit.promise;
  if (!hit) {
    const stored = _swrReadStorage(url);
    if (stored) {
      hit = stored;
      apiCache.set(url, stored);
    }
  }
  if (hit && !usableEntry(url, hit)) {
    apiCache.delete(url);
    hit = null;
  }
  const fetchAndStore = (quiet = false) => {
    const p = apiGet(url, { quiet })
      .then((data) => {
        const owner = apiCache.get(url);
        if (quiet ? owner !== hit : owner?.promise !== p) return data;
        if (responseInfo.get(data)?.saved) {
          if (!quiet) apiCache.delete(url);
          return data;
        }
        const entry = cacheEntry(url, data);
        apiCache.set(url, entry);
        _swrWriteStorage(url, entry.at, data);
        return data;
      })
      .catch((err) => {
        if (apiCache.get(url)?.promise === p) apiCache.delete(url);
        throw err;
      });
    return p;
  };
  if (hit && "data" in hit) {
    if (now - hit.at < ttlMs) return Promise.resolve(tagResponse(hit.data, hit.at, url.startsWith("/api/live/") && !responseInfo.has(hit.data)));
    if (/^\/api\/(live|transfers|chip-plan|team|fixtures)\b/.test(url)) {
      // Decision-critical views wait for revalidation instead of silently retaining a stale DOM.
      const promise = fetchAndStore();
      apiCache.set(url, { promise });
      return promise;
    }
    // Stale-While-Revalidate: return cached immediately and revalidate silently in background
    if (!apiRevalidating.has(url)) {
      apiRevalidating.add(url);
      fetchAndStore(true).catch(() => {}).finally(() => apiRevalidating.delete(url));
    }
    return Promise.resolve(hit.data);
  }
  const promise = fetchAndStore();
  apiCache.set(url, { promise });
  return promise;
}
function clearApiCache(prefix = "") {
  [...apiCache.keys()].forEach((k) => {
    if (k.startsWith(prefix)) apiCache.delete(k);
  });
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (k && k.startsWith(SWR_PREFIX + prefix)) localStorage.removeItem(k);
    }
  } catch {}
}
// Saved answers (stale-while-revalidate): the page draws the last answer for the same request at once,
// then refreshes it in the background. Kept on this device, per exact URL, for at most maxAgeMs.
const SNAP_PREFIX = "fpl_snap_";
const SNAP_MAX_TEAMS = 3;
function snapKey(url) {
  return SNAP_PREFIX + url;
}
function readSnap(url, maxAgeMs) {
  try {
    const v = JSON.parse(localStorage.getItem(snapKey(url)) || "null");
    if (!usableEntry(url, v, maxAgeMs)) return null;
    tagResponse(v.data, v.at, true);
    return v;
  } catch (_) {
    return null;
  }
}
function writeSnap(url, data) {
  if (responseInfo.get(data)?.saved) return;
  const entry = cacheEntry(url, data);
  const put = () => localStorage.setItem(snapKey(url), JSON.stringify(entry));
  try {
    // one snapshot per kind of page (overview) and the few most recent teams
    const kind = url.split("?")[0].replace(/\/\d+$/, "/");
    const same = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k?.startsWith(SNAP_PREFIX) && k !== snapKey(url) && k.slice(SNAP_PREFIX.length).split("?")[0].replace(/\/\d+$/, "/") === kind) same.push(k);
    }
    const keep = kind === "/api/team/" ? SNAP_MAX_TEAMS - 1 : 0;
    same
      .map((k) => [k, JSON.parse(localStorage.getItem(k) || "{}").at || 0])
      .sort((a, b) => b[1] - a[1])
      .slice(keep)
      .forEach(([k]) => localStorage.removeItem(k));
    put();
  } catch (_) {
    // quota full: drop every snapshot and try once more
    try {
      Object.keys(localStorage).filter((k) => k.startsWith(SNAP_PREFIX)).forEach((k) => localStorage.removeItem(k));
      put();
    } catch (__) {}
  }
}
function snapAgeText(at) {
  const min = Math.round((Date.now() - at) / 60000);
  if (min < 1) return "เมื่อสักครู่";
  if (min < 60) return `${min} นาทีที่แล้ว`;
  return `${Math.round(min / 60)} ชม.ที่แล้ว`;
}
// Public, team-independent answers copied to a CDN by .github/workflows/cdn-data.yml
const CDN_DATA = "https://raw.githubusercontent.com/jonsnowth/fpl-mai-bias/cdn-data/";
function cdnSnap(name, maxAgeMs) {
  return fetch(CDN_DATA + name, { cache: "no-cache" })
    .then((r) => (r.ok ? r.json() : null))
    .then((v) => {
      const atMs = v ? Date.parse(v.at) : NaN;
      return v && Date.now() - atMs < maxAgeMs ? { ...v, atMs } : null;
    })
    .catch(() => null);
}
// Small "showing saved data, refreshing" pill while a background refresh runs (no blocking overlay)
const refreshing = new Map(); // key -> snapshot time
function setRefreshing(key, on, at) {
  if (on) refreshing.set(key, at || Date.now());
  else refreshing.delete(key);
  const el = netLoadUI();
  if (netLoad.n > 0) return; // a real (blocking) load owns the pill
  if (refreshing.size > 0) {
    const oldest = Math.min(...refreshing.values());
    el.querySelector(".net-load-txt").textContent = `ข้อมูลเมื่อ ${snapAgeText(oldest)} · กำลังอัปเดต…`;
    el.classList.remove("is-err");
    el.classList.add("on", "is-soft");
  } else {
    el.classList.remove("on", "is-soft");
  }
}

// ———————————————————————————————————————————————————————
// Lightweight stale-cache fallback / freshness helper
// Shows the last-updated age in Thai and a friendly retry banner
// when a fetch fails but cached data is already on screen.
// Usage: showStaleCacheInfo({url, ageMs, onRetry})
// ———————————————————————————————————————————————————————
function formatThaiAgeMs(ms) {
  const min = Math.round(ms / 60000);
  if (min < 1) return "เมื่อสักครู่";
  if (min < 60) return `${min} นาทีที่แล้ว`;
  return `${Math.round(min / 60)} ชม.ที่แล้ว`;
}

function showStaleCacheInfo({ url, ageMs, onRetry, fallbackData }) {
  const ageText = formatThaiAgeMs(ageMs);
  // Create or update a small inline banner below the netLoad pill
  let banner = document.getElementById("_staleCacheBanner");
  if (!banner) {
    banner = document.createElement("div");
    banner.id = "_staleCacheBanner";
    banner.className = "stale-cache-banner";
    banner.setAttribute("role", "status");
    banner.setAttribute("aria-live", "polite");
    const pill = document.getElementById("netLoad");
    if (pill) pill.parentNode.insertBefore(banner, pill.nextSibling);
    else document.body.appendChild(banner);
  }
  banner.innerHTML = `
    <div class="stale-cache-content">
      <span title="อัปเดตเมื่อ ${ageText}">💾 ข้อมูลเก่า ${ageText}</span>
      ${onRetry ? `<button class="btn btn-link btn-xs stale-retry-btn" title="ลองโหลดใหม่">↻</button>` : ""}
    </div>`;
  // Attach retry if requested
  if (onRetry) {
    banner.querySelector(".stale-retry-btn").addEventListener("click", (e) => {
      e.stopPropagation();
      onRetry();
    });
  }
  // Click outside the banner fades it
  banner.addEventListener("click", (e) => {
    if (e.target === banner) banner.classList.add("hidden");
  });
  return banner;
}

// Helper: hide the stale-cache banner
function hideStaleCacheInfo() {
  const banner = document.getElementById("_staleCacheBanner");
  if (banner) banner.classList.add("hidden");
}

// ?team=<id> in the address (shared links) — it wins over the team saved in the cloud profile
function urlTeamId() {
  const v = new URLSearchParams(window.location.search).get("team");
  return v && /^\d+$/.test(v) ? Number(v) : null;
}

// Parse #tab or #tab/sub, stripping any trailing ?query (e.g. #postreview?utm_source=openbot)
function parseHashRoute(hashStr = window.location.hash) {
  const clean = String(hashStr || "").replace(/^#/, "").split("?")[0];
  const [tab = "", sub = ""] = clean.split("/");
  return { tab: tab.trim(), sub: sub.trim() };
}

// ?tab=<name> fallback for external links/bots that drop or mangle #fragment
function urlTabParam() {
  const v = new URLSearchParams(window.location.search).get("tab");
  return v ? v.trim().split("?")[0].split("/")[0] : "";
}

// Remove utm_* tracking params and ?tab= from the address bar while keeping other params & hash
function stripUtmParams(fallbackHash = "") {
  try {
    const url = new URL(window.location.href);
    let changed = false;
    for (const key of [...url.searchParams.keys()]) {
      if (/^utm_/i.test(key) || key.toLowerCase() === "tab") {
        url.searchParams.delete(key);
        changed = true;
      }
    }
    if (fallbackHash && !url.hash) {
      url.hash = `#${fallbackHash}`;
      changed = true;
    }
    if (changed) {
      history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
    }
  } catch (_) {}
}

async function apiPost(url, payload) {
  const res = await trackedFetch(`${API_BASE}${url}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

function whenCloudReady() {
  if (window.FPLCloud) return Promise.resolve(window.FPLCloud);
  window.loadFplCloud?.(); // make sure it is on its way
  return new Promise((resolve) => window.addEventListener("fplcloud:ready", () => resolve(window.FPLCloud), { once: true }));
}

function loadHtml2Canvas() {
  if (typeof window.html2canvas === "function") return Promise.resolve();
  loadHtml2Canvas.p ||= new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = "https://cdn.jsdelivr.net/npm/html2canvas@1.4.1/dist/html2canvas.min.js";
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => {
      loadHtml2Canvas.p = null;
      s.remove();
      reject(new Error("html2canvas load failed"));
    };
    document.head.appendChild(s);
  });
  return loadHtml2Canvas.p;
}

// Share cards carry a QR to the team deep link (/ ?team=ID). ~57 KB, only fetched on first share.
function loadQrLib() {
  if (typeof window.qrcode === "function") return Promise.resolve(window.qrcode);
  loadQrLib.p ||= new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = "/vendor/qrcode-generator.js?v=1";
    s.async = true;
    s.onload = () => (typeof window.qrcode === "function" ? resolve(window.qrcode) : reject(new Error("qr lib missing")));
    s.onerror = () => {
      loadQrLib.p = null;
      s.remove();
      reject(new Error("qr lib load failed"));
    };
    document.head.appendChild(s);
  });
  return loadQrLib.p;
}

// Returns a PNG data URL for `text`, or "" when the lib/encoding fails (the card still exports without it).
function qrDataUrl(text, cellSize = 6) {
  try {
    const qr = window.qrcode(0, "M"); // type 0 = auto-size, error correction M
    qr.addData(text);
    qr.make();
    return qr.createDataURL(cellSize, 0);
  } catch {
    return "";
  }
}

// Per-tab modules in static/tabs/<name>.js, fetched once on first use. Bump TAB_MODULE_V when a module changes.
function loadTabModule(name) {
  const TAB_MODULE_V = "f9c2aaf2";
  const tabModulePromises = (loadTabModule.promises ||= {}); // works even if called during early init
  const ready = window.FPLTabs?.[name];
  if (ready) return Promise.resolve(ready);
  if (!tabModulePromises[name]) {
    tabModulePromises[name] = new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = `/tabs/${name}.js?v=${TAB_MODULE_V}`;
      s.async = true;
      s.onload = () => {
        const m = window.FPLTabs?.[name];
        if (m) resolve(m);
        else reject(new Error(`tabs/${name}.js ไม่ได้ตั้งค่า API`));
      };
      s.onerror = () => {
        delete tabModulePromises[name]; // allow retry
        s.remove();
        reject(new Error(`โหลดโมดูล ${name} ไม่สำเร็จ`));
      };
      document.head.appendChild(s);
    });
  }
  return tabModulePromises[name];
}

// Lazy-extras loader: static/lazy-extras.js is fetched once, on first use only.
let lazyExtrasPromise = null;
function loadLazyExtras() {
  if (window.FPLLazyExtras) return Promise.resolve(window.FPLLazyExtras);
  if (!lazyExtrasPromise) {
    lazyExtrasPromise = new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = "/lazy-extras.js?v=4332fdac";
      s.async = true;
      s.onload = () => {
        if (window.FPLLazyExtras) resolve(window.FPLLazyExtras);
        else reject(new Error("lazy-extras.js ไม่ได้ตั้งค่า API"));
      };
      s.onerror = () => {
        lazyExtrasPromise = null; // allow retry on next use
        s.remove();
        reject(new Error("โหลด lazy-extras.js ไม่สำเร็จ"));
      };
      document.head.appendChild(s);
    });
  }
  return lazyExtrasPromise;
}

