/* Lazy tab module: Dev Mode Inline Text Editor (static/tabs/devmode.js) */
(function () {
/* ==================== DEV MODE (INLINE TEXT EDITOR) ==================== */

let uiTextOverrides = {};

// Editable-text keys used to be "ui_<index>_<tag>" = the Nth heading on the page. Any heading
// added or rendered earlier shifted every index, so saved texts landed on the wrong headings
// (e.g. the fixtures heading showed the model page title). Keys now come from getDevElementKey
// (tab / element id / DOM path), and old positional keys are ignored when applying.
const LEGACY_POSITIONAL_KEY = /^ui_\d+_[a-z0-9]+$/;
function tagEditableElements() {}

function getDevElementKey(el) {
  if (el?.dataset?.devKey) return el.dataset.devKey;
  if (el?.dataset?.tab) return `tab:${el.dataset.tab}`;
  if (el?.id) return `sel:#${CSS.escape(el.id)}`;
  const parts = [];
  let cur = el;
  while (cur && cur !== document.body && cur.nodeType === 1) {
    if (cur.id) {
      parts.unshift(`#${CSS.escape(cur.id)}`);
      break;
    }
    const tag = cur.tagName.toLowerCase();
    const siblings = cur.parentElement
      ? Array.from(cur.parentElement.children).filter((c) => c.tagName === cur.tagName)
      : [];
    const idx = siblings.indexOf(cur) + 1;
    parts.unshift(siblings.length > 1 ? `${tag}:nth-of-type(${idx})` : tag);
    cur = cur.parentElement;
  }
  return `sel:${parts.join(" > ")}`;
}

function applyUiTextOverrides(map) {
  uiTextOverrides = map || {};
  tagEditableElements();
  Object.entries(uiTextOverrides).forEach(([key, val]) => {
    if (LEGACY_POSITIONAL_KEY.test(key)) return;
    if (key.startsWith("sel:") && key.includes("nav") && key.includes("button:nth-of-type")) return;
    const el = key.startsWith("tab:")
      ? document.querySelector(`.tab-btn[data-tab="${key.slice(4)}"]`)
      : key.startsWith("sel:")
      ? document.querySelector(key.slice(4))
      : document.querySelector(`[data-dev-key="${key}"]`);
    if (el && typeof val === "string" && val.trim() !== "") {
      el.textContent = val;
    }
  });
}

async function initDevTextOverrides() {
  tagEditableElements();
  const saved = await window.FPLCloud?.loadUiTexts?.();
  if (saved && Object.keys(saved).length > 0) {
    applyUiTextOverrides(saved);
  }
}

async function saveOverride(key, val) {
  uiTextOverrides[key] = val;
  return await window.FPLCloud?.saveUiTexts?.(uiTextOverrides);
}

window.FPLTabs = window.FPLTabs || {};
window.FPLTabs.devmode = { init: initDevTextOverrides, getDevElementKey, applyUiTextOverrides, saveOverride };
})();
