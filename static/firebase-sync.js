/* Firebase Google Sign-In + Cloud Firestore User Profile Sync */
import { initializeApp } from "https://www.gstatic.com/firebasejs/11.0.2/firebase-app.js";
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signInWithRedirect,
  signOut,
} from "https://www.gstatic.com/firebasejs/11.0.2/firebase-auth.js";
import {
  doc,
  getDoc,
  getFirestore,
  serverTimestamp,
  runTransaction,
  FieldPath,
  setDoc,
} from "https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore-lite.js";

const firebaseConfig = {
  apiKey: "AIzaSyBYwA3fDTKbq5IbkMNPtC3-N4kn4JjuQNo",
  authDomain: "pes-nbcc-2026.firebaseapp.com",
  projectId: "pes-nbcc-2026",
  storageBucket: "pes-nbcc-2026.firebasestorage.app",
  messagingSenderId: "398493340510",
  appId: "1:398493340510:web:61ec3db72b9b43f9c2f5cf",
};

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);
const googleProvider = new GoogleAuthProvider();

let currentUser = null;
let saveTimer = null;
let retryTimer = null;
let retryAttempt = 0;
let pendingSave = {}; // partial updates queued within the debounce window (merged, so none is dropped)
const lastSyncedHashByUid = new Map();
const MAX_DOC_WARN_BYTES = 800 * 1024;
const QUEUE_KEY = (uid) => `fpl_cloud_queue_${uid}`;

function readOfflineQueue(uid) {
  if (!uid) return {};
  try {
    const raw = JSON.parse(localStorage.getItem(QUEUE_KEY(uid)) || "null");
    return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  } catch {
    return {};
  }
}

function writeOfflineQueue(uid, data) {
  if (!uid) return;
  try {
    if (!data || !Object.keys(data).length) {
      localStorage.removeItem(QUEUE_KEY(uid));
    } else {
      localStorage.setItem(QUEUE_KEY(uid), JSON.stringify(data));
    }
  } catch {
    // storage unavailable / full
  }
}

function getOfflineQueueCount(uid = currentUser?.uid) {
  return uid ? Object.keys(readOfflineQueue(uid)).length : 0;
}

function safePayloadHash(obj) {
  try {
    return JSON.stringify(obj, Object.keys(obj || {}).sort());
  } catch {
    return "";
  }
}

function setSyncStatus(text, stateClass = "") {
  const el = document.getElementById("cloudSyncStatus");
  if (!el) return;
  el.textContent = text;
  el.className = `sync-status ${stateClass}`.trim();
}

const OFFLINE_STATUS = "⚠️ ออฟไลน์";
const OFFLINE_HINT = "ไม่มีการเชื่อมต่ออินเทอร์เน็ต — การเปลี่ยนแปลงจะซิงก์เมื่อกลับมาออนไลน์";

function isOffline() {
  return typeof navigator !== "undefined" && navigator.onLine === false;
}

// Firestore writes/reads never reject while offline (they wait for the backend), so cap the wait.
function withTimeout(promise, ms) {
  let timer = null;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error("timeout");
      err.code = "timeout";
      reject(err);
    }, ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// Thai message for Firestore/network failures; offline is checked first because the SDK error is generic.
function friendlyCloudError(err) {
  if (isOffline()) return OFFLINE_HINT;
  const code = err?.code || "";
  if (code === "timeout" || code === "unavailable") {
    return "เชื่อมต่อ Firebase ไม่ได้ (เครือข่ายช้าหรือออฟไลน์) — ระบบจะซิงก์อัตโนมัติเมื่อเชื่อมต่อได้";
  }
  if (code === "permission-denied") return "ไม่มีสิทธิ์เข้าถึงข้อมูล (ต้องล็อกอินด้วยสิทธิ์แอดมิน)";
  return err?.message || "เกิดข้อผิดพลาดที่ไม่ทราบสาเหตุ";
}

function friendlyAuthError(err) {
  switch (err?.code) {
    case "auth/network-request-failed":
      return "ไม่มีการเชื่อมต่ออินเทอร์เน็ต หรือเชื่อมต่อ Google ไม่ได้ กรุณาตรวจสอบอินเทอร์เน็ตแล้วลองใหม่";
    case "auth/too-many-requests":
      return "พยายามเข้าสู่ระบบบ่อยเกินไป กรุณารอสักครู่แล้วลองใหม่";
    default:
      return `เข้าสู่ระบบไม่สำเร็จ: ${err?.message || err?.code}`;
  }
}

function renderAuthUI(user) {
  const loginBtn = document.getElementById("googleLoginBtn");
  const userBox = document.getElementById("userProfileBox");
  const avatar = document.getElementById("userAvatar");
  const nameEl = document.getElementById("userDisplayName");

  if (!loginBtn || !userBox) return;
  if (user) {
    loginBtn.classList.add("hidden");
    userBox.classList.remove("hidden");
    if (avatar) {
      avatar.src = user.photoURL || "/icon.svg";
      avatar.alt = user.displayName || "User";
    }
    if (nameEl) {
      nameEl.textContent = user.displayName || user.email || "ผู้ใช้ Google";
    }
  } else {
    loginBtn.classList.remove("hidden");
    userBox.classList.add("hidden");
    setSyncStatus("");
  }
}

async function signInWithGoogle() {
  if (isOffline()) {
    setSyncStatus(OFFLINE_STATUS, "error");
    window.showFplToast?.("ไม่มีการเชื่อมต่ออินเทอร์เน็ต — ยังเข้าสู่ระบบ Google ไม่ได้ กรุณาเชื่อมต่อแล้วลองใหม่");
    return;
  }
  try {
    setSyncStatus("กำลังเข้าสู่ระบบ...");
    await signInWithPopup(auth, googleProvider);
  } catch (err) {
    if (err?.code === "auth/popup-blocked") {
      await signInWithRedirect(auth, googleProvider);
      return;
    }
    if (err?.code === "auth/unauthorized-domain") {
      window.showFplToast?.(
        `โดเมน ${window.location.hostname} ยังไม่ได้เพิ่มใน Firebase Authorized Domains (เพิ่มได้ที่ Firebase Console > Authentication > Settings > Authorized domains)`
      );
    } else if (err?.code !== "auth/popup-closed-by-user") {
      window.showFplToast?.(friendlyAuthError(err));
    }
    if (!currentUser) setSyncStatus("");
  }
}

async function signOutUser() {
  try {
    await signOut(auth);
  } catch (err) {
    window.showFplToast?.(`ออกจากระบบไม่สำเร็จ: ${err.message}`);
  }
}

function sanitizeProfile(raw) {
  const clean = {};
  if (raw.teamId !== undefined) {
    clean.teamId = raw.teamId === null ? null : Math.max(1, Math.min(99999999, parseInt(raw.teamId, 10)));
  }
  if (raw.ftOverride !== undefined) {
    clean.ftOverride = raw.ftOverride === null ? null : Math.max(0, Math.min(5, parseInt(raw.ftOverride, 10)));
  }
  if (raw.bankOverride !== undefined) {
    clean.bankOverride =
      raw.bankOverride === null ? null : Math.max(0, Math.min(200, Number(raw.bankOverride)));
  }
  if (raw.horizon !== undefined) {
    clean.horizon = Math.max(1, Math.min(38, parseInt(raw.horizon, 10) || 5));
  }
  if (raw.overrideGw !== undefined) {
    clean.overrideGw = raw.overrideGw === null ? null : Math.max(1, Math.min(38, parseInt(raw.overrideGw, 10) || 1));
  }
  if (raw.theme === "light" || raw.theme === "dark") {
    clean.theme = raw.theme;
  }
  if (raw.wcMode === "wildcard" || raw.wcMode === "freehit") {
    clean.wcMode = raw.wcMode;
  }
  if (raw.wcBudget !== undefined) {
    clean.wcBudget = Math.max(70, Math.min(130, Number(raw.wcBudget)));
  }
  if (Array.isArray(raw.wcLocked)) {
    clean.wcLocked = raw.wcLocked.slice(0, 15).map((x) => ({ id: Number(x.id), label: String(x.label || "") }));
  }
  if (Array.isArray(raw.wcExcluded)) {
    clean.wcExcluded = raw.wcExcluded.slice(0, 30).map((x) => ({ id: Number(x.id), label: String(x.label || "") }));
  }
  if (raw.savedSquads !== undefined) {
    clean.savedSquads = sanitizeSavedMap(raw.savedSquads);
  }
  if (Array.isArray(raw.savedTeams)) {
    clean.savedTeams = raw.savedTeams
      .filter((x) => x && Number(x.id) > 0)
      .slice(0, 8)
      .map((x) => ({ id: Math.min(99999999, parseInt(x.id, 10)), name: String(x.name || "").slice(0, 60) }));
  }
  if (Array.isArray(raw.watchlist)) {
    clean.watchlist = [...new Set(raw.watchlist.map((id) => parseInt(id, 10)).filter((n) => n > 0))].slice(0, 100);
  }
  if (raw.lastLeagueId !== undefined) {
    clean.lastLeagueId = raw.lastLeagueId === null ? null : parseInt(raw.lastLeagueId, 10) || null;
  }
  if (raw.savedOverrides !== undefined) {
    clean.savedOverrides = sanitizeSavedMap(raw.savedOverrides);
  }
  if (Array.isArray(raw.scoutPresets)) {
    const num = (v, lo, hi) => (v === null || v === "" || v === undefined || !Number.isFinite(Number(v)) ? null : Math.max(lo, Math.min(hi, Number(v))));
    clean.scoutPresets = raw.scoutPresets.slice(0, 10).map((p) => ({
      name: String(p?.name || "").slice(0, 40),
      q: String(p?.q || "").slice(0, 40),
      pos: ["", "1", "2", "3", "4"].includes(String(p?.pos ?? "")) ? String(p?.pos ?? "") : "",
      sort: ["horizon", "next", "xgi", "defcon", "value"].includes(p?.sort) ? p.sort : "horizon",
      maxPrice: num(p?.maxPrice, 3.5, 15),
      maxEo: num(p?.maxEo, 0, 100),
      qf: ["all", "diff", "rise", "under", "watch"].includes(p?.qf) ? p.qf : "all",
    }));
  }
  return clean;
}

// Map of teamId -> plain JSON object (saved squads / overrides). Strips undefined, caps size.
function sanitizeSavedMap(raw) {
  const out = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  Object.keys(raw)
    .filter((k) => /^\d+$/.test(k) || /^mgw_\d+$/.test(k))
    .slice(0, 50)
    .forEach((k) => {
      if (raw[k] && typeof raw[k] === "object") {
        out[k] = JSON.parse(JSON.stringify(raw[k]));
      }
    });
  return out;
}

// Write only the selected team. Transactions re-check revision on competing tabs.
async function saveTeamPlan(uid, teamId, payload, overrides, opts = {}) {
  const key = String(teamId);
  if (!uid || currentUser?.uid !== uid || !/^[1-9]\d*$/.test(key) || isOffline()) throw new Error("offline or account changed");
  const ref = doc(db, "users", uid);
  const plan = JSON.parse(JSON.stringify(payload));
  const serializedSize = new Blob([JSON.stringify(plan)]).size;
  if (serializedSize > MAX_DOC_WARN_BYTES) {
    console.warn(`Firestore plan payload large (${Math.round(serializedSize / 1024)} KB)`);
    window.showFplToast?.("คำเตือน: ขนาดแผนใกล้ขีดจำกัด Firestore (1 MB)");
  }
  await withTimeout(runTransaction(db, async tx => {
    const prev = (await tx.get(ref)).data()?.savedSquads?.[key];
    if (currentUser?.uid !== uid) throw new Error("account changed");
    if (!opts.force && prev?.savedAt >= plan.savedAt) {
      if (prev.revision === plan.revision) return;
      throw new Error("newer plan");
    }
    tx.set(ref, {
      savedSquads: { [key]: plan }, savedOverrides: { [key]: overrides }, updatedAt: serverTimestamp()
    }, { mergeFields: [new FieldPath("savedSquads", key), new FieldPath("savedOverrides", key), "updatedAt"] });
  }), 15000);
}

async function flushOfflineQueue(uid = currentUser?.uid) {
  if (!uid || uid !== currentUser?.uid || isOffline()) return false;
  const queued = readOfflineQueue(uid);
  const merged = { ...queued, ...pendingSave };
  const keys = Object.keys(merged);
  if (!keys.length) return true;
  pendingSave = {};
  writeOfflineQueue(uid, merged);
  const hash = safePayloadHash(merged);
  if (hash && lastSyncedHashByUid.get(uid) === hash) {
    writeOfflineQueue(uid, {});
    setSyncStatus("☁️ บันทึกอัตโนมัติแล้ว", "saved");
    return true;
  }
  try {
    const bytes = new Blob([JSON.stringify(merged)]).size;
    if (bytes > MAX_DOC_WARN_BYTES) {
      window.showFplToast?.(`คำเตือน: ข้อมูลโปรไฟล์มีขนาด ${Math.round(bytes / 1024)} KB ใกล้ขีดจำกัดคลาวด์`);
    }
  } catch {}
  setSyncStatus("⏳ กำลังบันทึก...", "saving");
  try {
    await withTimeout(
      setDoc(doc(db, "users", uid), { ...merged, updatedAt: serverTimestamp() }, { merge: true }),
      15000
    );
    if (uid !== currentUser?.uid) return false;
    lastSyncedHashByUid.set(uid, hash);
    writeOfflineQueue(uid, {});
    retryAttempt = 0;
    clearTimeout(retryTimer);
    setSyncStatus("☁️ บันทึกอัตโนมัติแล้ว", "saved");
    return true;
  } catch (err) {
    if (uid !== currentUser?.uid) return false;
    const combined = { ...merged, ...pendingSave };
    pendingSave = combined;
    writeOfflineQueue(uid, combined);
    const qCount = Object.keys(combined).length;
    setSyncStatus(
      err?.code === "timeout" || isOffline() ? `📴 คิวออฟไลน์ (${qCount})` : "⚠️ ซิงก์ไม่สำเร็จ",
      "error"
    );
    if (!isOffline() && retryAttempt < 3) {
      const delayMs = Math.min(30000, 2000 * Math.pow(2, retryAttempt));
      retryAttempt += 1;
      clearTimeout(retryTimer);
      retryTimer = setTimeout(() => {
        if (currentUser?.uid === uid && !isOffline()) flushOfflineQueue(uid);
      }, delayMs);
    } else {
      window.showFplToast?.(`บันทึกการตั้งค่าขึ้นคลาวด์ไม่สำเร็จ: ${friendlyCloudError(err)}`);
    }
    console.error("Firestore save error:", err);
    return false;
  }
}

function saveUserProfile(partialData) {
  if (!currentUser) return;
  const uid = currentUser.uid;
  const clean = sanitizeProfile(partialData);
  if (Object.keys(clean).length === 0) return;
  pendingSave = { ...readOfflineQueue(uid), ...pendingSave, ...clean };
  writeOfflineQueue(uid, pendingSave);

  if (isOffline()) {
    setSyncStatus(`📴 คิวออฟไลน์ (${Object.keys(pendingSave).length})`, "error");
    return;
  }

  setSyncStatus("⏳ กำลังบันทึก...", "saving");
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    if (uid !== currentUser?.uid) return;
    flushOfflineQueue(uid);
  }, 500);
}

onAuthStateChanged(auth, async (user) => {
  clearTimeout(saveTimer);
  clearTimeout(retryTimer);
  retryAttempt = 0;
  pendingSave = {};
  currentUser = user;
  renderAuthUI(user);

  if (!user) {
    window.onFplCloudAuthChange?.(null, null);
    return;
  }

  try {
    setSyncStatus(isOffline() ? `${OFFLINE_STATUS} — กำลังรอการเชื่อมต่อ` : "กำลังโหลดข้อมูลของคุณ...", "saving");
    const snap = await withTimeout(getDoc(doc(db, "users", user.uid)), 15000);
    if (currentUser?.uid !== user.uid) return;
    const saved = snap.exists() ? snap.data() : null;
    const queuedCount = getOfflineQueueCount(user.uid);
    if (queuedCount > 0 && !isOffline()) {
      setSyncStatus(`⏳ กำลังส่งคิวออฟไลน์ (${queuedCount})...`, "saving");
      await flushOfflineQueue(user.uid);
    } else {
      setSyncStatus(queuedCount > 0 ? `📴 คิวออฟไลน์ (${queuedCount})` : saved ? "☁️ ซิงก์แล้ว" : "☁️ พร้อมบันทึก", queuedCount > 0 ? "error" : "saved");
    }
    window.onFplCloudAuthChange?.(user, saved);
  } catch (err) {
    if (currentUser?.uid !== user?.uid) return;
    const offline = err?.code === "timeout" || isOffline();
    const queuedCount = getOfflineQueueCount(user.uid);
    setSyncStatus(
      queuedCount > 0 ? `📴 คิวออฟไลน์ (${queuedCount})` : offline ? `${OFFLINE_STATUS} — โหลดข้อมูลคลาวด์ไม่ได้` : "⚠️ โหลดข้อมูลคลาวด์ไม่ได้",
      "error"
    );
    if (offline) {
      window.showFplToast?.("ออฟไลน์ — โหลดข้อมูลคลาวด์ไม่ได้ ระบบจะใช้ข้อมูลที่บันทึกในเครื่องแทน");
    }
    console.error("Firestore load error:", err);
    window.onFplCloudAuthChange?.(user, null);
  }
});

// Firestore's SDK only logs "Could not reach Cloud Firestore backend ... offline mode" to the console;
// surface the same state in the UI.
window.addEventListener("offline", () => {
  if (!currentUser) return;
  const qCount = getOfflineQueueCount(currentUser.uid);
  setSyncStatus(qCount > 0 ? `📴 คิวออฟไลน์ (${qCount})` : `${OFFLINE_STATUS} — ${OFFLINE_HINT}`, "error");
});
window.addEventListener("online", () => {
  if (!currentUser) return;
  const qCount = getOfflineQueueCount(currentUser.uid) + Object.keys(pendingSave).length;
  if (qCount > 0) {
    retryAttempt = 0;
    flushOfflineQueue(currentUser.uid);
  } else {
    setSyncStatus("กลับมาออนไลน์แล้ว", "");
  }
});

async function loadSharedCreators() {
  try {
    const snap = await getDoc(doc(db, "app_config", "creators"));
    if (snap.exists()) {
      return snap.data();
    }
  } catch (err) {
    console.error("Failed to load shared creators:", err);
  }
  return null;
}

async function saveSharedCreators(custom, hidden) {
  if (!currentUser) return false;
  try {
    await withTimeout(
      setDoc(
        doc(db, "app_config", "creators"),
        {
          custom: Array.isArray(custom) ? custom : [],
          hidden: Array.isArray(hidden) ? hidden : [],
          updatedAt: serverTimestamp(),
        },
        { merge: true }
      ),
      15000
    );
    return true;
  } catch (err) {
    window.showFplToast?.(`บันทึกข้อมูลคนดังขึ้นคลาวด์ไม่สำเร็จ: ${friendlyCloudError(err)}`);
    console.error("Failed to save shared creators:", err);
    return false;
  }
}

async function loadUiTexts() {
  try {
    const snap = await getDoc(doc(db, "app_config", "ui_texts"));
    if (snap.exists()) return snap.data()?.texts || {};
  } catch (err) {
    console.error("Failed to load UI texts:", err);
  }
  return {};
}

async function saveUiTexts(textsMap) {
  if (!currentUser) return false;
  try {
    await withTimeout(
      setDoc(
        doc(db, "app_config", "ui_texts"),
        { texts: textsMap, updatedAt: serverTimestamp() },
        { merge: true }
      ),
      15000
    );
    return true;
  } catch (err) {
    window.showFplToast?.(`บันทึกข้อความไม่สำเร็จ: ${friendlyCloudError(err)}`);
    console.error("Failed to save UI texts:", err);
    return false;
  }
}

async function loadModelWeights() {
  try {
    const snap = await getDoc(doc(db, "app_config", "model_weights"));
    if (snap.exists()) return snap.data();
  } catch (err) {
    console.error("Failed to load model weights:", err);
  }
  return null;
}

async function saveModelWeights(weights) {
  if (!currentUser) return false;
  try {
    await withTimeout(
      setDoc(
        doc(db, "app_config", "model_weights"),
        { ...weights, updatedAt: serverTimestamp() },
        { merge: true }
      ),
      15000
    );
    return true;
  } catch (err) {
    window.showFplToast?.(`บันทึกค่าโมเดลไม่สำเร็จ: ${friendlyCloudError(err)}`);
    console.error("Failed to save model weights:", err);
    return false;
  }
}

// Admin probe: rules only allow reading app_config/admin_check for admins.
// Read success => admin; permission-denied => not admin. Cached per uid.
const adminCache = new Map();

async function checkAdmin(user = currentUser) {
  if (!user) return false;
  const uid = user.uid;
  if (adminCache.has(uid)) return adminCache.get(uid);
  try {
    await withTimeout(getDoc(doc(db, "app_config", "admin_check")), 15000);
    adminCache.set(uid, true);
    return true;
  } catch (err) {
    if (err?.code === "permission-denied") {
      adminCache.set(uid, false);
      return false;
    }
    // Transient failure (offline/timeout): treat as non-admin for now, don't cache so it retries.
    console.error("Admin check failed:", err);
    return false;
  }
}

window.FPLCloud = {
  checkAdmin,
  signInWithGoogle,
  signOutUser,
  saveUserProfile,
  saveTeamPlan,
  getOfflineQueueCount,
  flushOfflineQueue,
  loadSharedCreators,
  saveSharedCreators,
  loadUiTexts,
  saveUiTexts,
  loadModelWeights,
  saveModelWeights,
  getCurrentUser: () => currentUser,
};

function bindAuthButtons() {
  const loginBtn = document.getElementById("googleLoginBtn");
  const logoutBtn = document.getElementById("googleLogoutBtn");
  if (loginBtn) loginBtn.addEventListener("click", signInWithGoogle);
  if (logoutBtn) logoutBtn.addEventListener("click", signOutUser);
}
// This module is loaded lazily (see index.html), usually after DOMContentLoaded has fired.
if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", bindAuthButtons);
else bindAuthButtons();
window.dispatchEvent(new Event("fplcloud:ready"));
