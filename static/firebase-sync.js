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
  setDoc,
} from "https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js";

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

function setSyncStatus(text, stateClass = "") {
  const el = document.getElementById("cloudSyncStatus");
  if (!el) return;
  el.textContent = text;
  el.className = `sync-status ${stateClass}`.trim();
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
      return;
    }
    if (err?.code !== "auth/popup-closed-by-user") {
      window.showFplToast?.(`เข้าสู่ระบบไม่สำเร็จ: ${err.message || err.code}`);
    }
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
    clean.horizon = Math.max(3, Math.min(6, parseInt(raw.horizon, 10)));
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
  if (raw.savedOverrides !== undefined) {
    clean.savedOverrides = sanitizeSavedMap(raw.savedOverrides);
  }
  return clean;
}

// Map of teamId -> plain JSON object (saved squads / overrides). Strips undefined, caps size.
function sanitizeSavedMap(raw) {
  const out = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  Object.keys(raw)
    .filter((k) => /^\d+$/.test(k))
    .slice(0, 50)
    .forEach((k) => {
      if (raw[k] && typeof raw[k] === "object") {
        out[k] = JSON.parse(JSON.stringify(raw[k]));
      }
    });
  return out;
}

function saveUserProfile(partialData) {
  if (!currentUser) return;
  const uid = currentUser.uid;
  const clean = sanitizeProfile(partialData);
  if (Object.keys(clean).length === 0) return;

  setSyncStatus("กำลังบันทึก...", "saving");
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    try {
      await setDoc(
        doc(db, "users", uid),
        { ...clean, updatedAt: serverTimestamp() },
        { merge: true }
      );
      setSyncStatus("☁️ บันทึกแล้ว", "saved");
    } catch (err) {
      setSyncStatus("⚠️ บันทึกไม่สำเร็จ", "error");
      console.error("Firestore save error:", err);
    }
  }, 500);
}

onAuthStateChanged(auth, async (user) => {
  currentUser = user;
  renderAuthUI(user);

  if (!user) {
    window.onFplCloudAuthChange?.(null, null);
    return;
  }

  try {
    setSyncStatus("กำลังโหลดข้อมูลของคุณ...", "saving");
    const snap = await getDoc(doc(db, "users", user.uid));
    const saved = snap.exists() ? snap.data() : null;
    setSyncStatus(saved ? "☁️ ซิงก์แล้ว" : "☁️ พร้อมบันทึก", "saved");
    window.onFplCloudAuthChange?.(user, saved);
  } catch (err) {
    setSyncStatus("⚠️ โหลดข้อมูลคลาวด์ไม่ได้", "error");
    console.error("Firestore load error:", err);
    window.onFplCloudAuthChange?.(user, null);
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
    await setDoc(
      doc(db, "app_config", "creators"),
      {
        custom: Array.isArray(custom) ? custom : [],
        hidden: Array.isArray(hidden) ? hidden : [],
        updatedAt: serverTimestamp(),
      },
      { merge: true }
    );
    return true;
  } catch (err) {
    window.showFplToast?.("บันทึกข้อมูลคนดังขึ้นคลาวด์ไม่สำเร็จ (ต้องล็อกอินสิทธิ์แอดมิน)");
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
    await setDoc(
      doc(db, "app_config", "ui_texts"),
      { texts: textsMap, updatedAt: serverTimestamp() },
      { merge: true }
    );
    return true;
  } catch (err) {
    window.showFplToast?.("บันทึกข้อความไม่สำเร็จ (ต้องล็อกอินสิทธิ์แอดมิน)");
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
    await setDoc(
      doc(db, "app_config", "model_weights"),
      { ...weights, updatedAt: serverTimestamp() },
      { merge: true }
    );
    return true;
  } catch (err) {
    window.showFplToast?.("บันทึกค่าโมเดลไม่สำเร็จ (ต้องล็อกอินสิทธิ์แอดมิน)");
    console.error("Failed to save model weights:", err);
    return false;
  }
}

window.FPLCloud = {
  signInWithGoogle,
  signOutUser,
  saveUserProfile,
  loadSharedCreators,
  saveSharedCreators,
  loadUiTexts,
  saveUiTexts,
  loadModelWeights,
  saveModelWeights,
  getCurrentUser: () => currentUser,
};

document.addEventListener("DOMContentLoaded", () => {
  const loginBtn = document.getElementById("googleLoginBtn");
  const logoutBtn = document.getElementById("googleLogoutBtn");
  if (loginBtn) loginBtn.addEventListener("click", signInWithGoogle);
  if (logoutBtn) logoutBtn.addEventListener("click", signOutUser);
});
