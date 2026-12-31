# FPL NBA NO BIAS — Audit & Development Roadmap

> เอกสารสรุปการตรวจสอบระบบ (Audit) และแผนพัฒนา 8 ข้อของเว็บแอป **FPL NBA NO BIAS**
> Production: https://fplnba.web.app
> Git HEAD ที่ใช้ตรวจสอบ: `7dba6cd`

---

## 1. บทสรุปการตรวจสอบระบบ (Audit Summary)

### 1.1 Frontend (Static SPA — ไม่มี build step)

| ไฟล์ / กลุ่ม | ขนาด (บรรทัด) | หมายเหตุ |
|---|---|---|
| `static/index.html` | — | entry point เดียว, โหลดโมดูลแบบ ES module |
| `static/app.js` | 1,044 | bootstrap/controller หลัก ประสานงานทุก tab |
| `static/firebase-sync.js` | 460 | sync Firestore ↔ state (owner-only) |
| `static/sw.js` | 77 | service worker, cache-first สำหรับ shell |

**Core modules** (`static/core/`)

- `api-swr.js` — SWR cache layer, stale-while-revalidate ยิง API ผ่าน `/api/*`
- `auth-sync.js` — Firebase Auth + สถานะผู้ใช้
- `modals.js` — modal stack กลาง
- `router.js` — hash-based routing
- `team-loader.js` — โหลด team/picks ของ manager
- `ui-helpers.js` — utility กลาง (format, debounce, toast)

**Tabs / Features** (`static/tabs/`)

| Tab | บรรทัด | Tab | บรรทัด |
|---|---|---|---|
| `pitch.js` | 2,430 | `price.js` | 467 |
| `transfers.js` | 2,037 | `injuries.js` | 428 |
| `nbcc.js` | 1,726 | `formmatrix.js` | 373 |
| `live.js` | 557 | `standings.js` | 347 |
| `sharecard.js` | 557 | `model.js` | 244 |
| `fixtures.js` | 581 | `rivals.js` | 215 |
| `scout.js` | 508 | `cmdpalette.js` | 206 |
| `creators.js` | 470 | `biasmode.js` | 189 |

**Tabs ขนาดเล็ก**: `league.js` (186), `weeksummary.js` (186), `review.js` (116), `player.js` (90), `devmode.js` (68), `setpieces.js` (55)

### 1.2 Backend (Python — `fpl_engine/`)

| ไฟล์ | บรรทัด | บทบาท |
|---|---|---|
| `optimizer.py` | 1,068 | single-GW squad optimizer (LP/ILP) |
| `review.py` | 988 | post-GW review engine |
| `server.py` | 900 | HTTP/REST layer |
| `multi_gw_optimizer.py` | 881 | multi-gameweek planning + horizon |
| `client.py` | 616 | FPL API client + cache |
| `backtest.py` | 585 | backtest framework สำหรับวัดความแม่นโมเดล |
| `chips.py` | 505 | chip logic (WC, FH, BB, TC) |
| `rivals.py` | 280 | mini-league rival analysis |
| `service.py` | — | orchestration layer |
| `services/core.py`, `services/team.py`, `services/transfers.py`, `services/players.py`, `services/league.py` | — | domain services แยกตามขอบเขต |

### 1.3 Firebase / Infra

- `firebase.json` — Hosting site `fplnba` + ตั้งค่า **CSP** (Content-Security-Policy) เข้มงวด
- `firestore.rules`
  - `users/{uid}` — **owner-only** (อ่าน/เขียนได้เฉพาะเจ้าของ uid)
  - `app_config/*` — **admin-only** (อ่านสาธารณะได้เฉพาะบาง key, เขียนเฉพาะ admin)
  - ไม่มี collection ใดเปิดสาธารณะแบบไม่จำกัดสิทธิ์

### 1.4 Baseline Tests (สถานะผ่านครบ ณ commit ปัจจุบัน)

**Python unittests: 260 tests PASS (31.4 วินาที)**

```
python -m unittest discover -s tests -q   → 260 tests, OK
```

**Node / Playwright E2E scripts**

- `frontend_check` — ตรวจ static integrity / import graph
- `frontend_runtime` — smoke test การรันใน browser
- `test_ui_e2e_contract` — UI contract test (DOM selector contract)
- `e2e_candidate` — flow ผู้เล่นที่ยังไม่เลือกทีม (candidate onboarding)
- `e2e_actions` — flow การกระทำหลัก (โอน, ตั้งทีม, ดูพรีวิว)

---

## 2. Roadmap 8 ข้อ

| ข้อ/ความสำคัญ | ฐานระบบเดิมที่มีแล้ว | ช่องว่างที่ต้องพัฒนาเพิ่ม | Phase | สถานะ |
|---|---|---|---|---|
| **P0-1. Smart Manager** (ผู้ช่วยจัดการทีมเชิงรุก) | `optimizer.py` (1,068) + `services/team.py` + `pitch.js` (2,430) + `team-loader.js` ทำงานได้ครบ: จัดทีมตามงบ, ตัวจริง 11, กัปตัน, chip state | ยังไม่มี "manager profile" ที่เรียนรู้พฤติกรรมผู้ใช้ (ชอบ differential / premium / rotation), ไม่มีคำแนะนำเชิงกลยุทธ์รายสัปดาห์ที่ปรับตามประวัติการโอนจริง, ไม่มี risk appetite setting | Phase 1 | DONE |
| **P0-2. Multi-GW Planner** (วางแผนหลายสัปดาห์) | `multi_gw_optimizer.py` (881) คำนวณ horizon 3–8 GW, `weeksummary.js` (186) แสดงผล, `transfers.js` (2,037) รองรับ multi-transfer | ขาด UI กากบาท/ตารางแผนระยะยาวแบบ interactive (editable timeline), ไม่มี scenario branching (เช่น "ถ้าได้ chip นี้"), ไม่มี free-hit / wildcard scheduling optimizer ที่จับคู่กับฟอร์มคู่แข่ง | Phase 1 | DONE |
| **P0-3. Transfer Decision Engine** (เครื่องตัดสินใจโอน) | `services/transfers.py` + `transfers.js` (2,037) มีการเทียบผู้เล่น, วิเคราะห์ hits, งบคงเหลือ และ FTC | ยังไม่มี engine ให้คะแนนการโอนแบบ "gain vs cost" รวม hit (-4), price change, fixture swing, minutes risk ในตัวเลขเดียวที่อธิบายได้ (explainable score), ไม่มี decision log ย้อนหลังวัดผล | Phase 1 | DONE |
| **P0-4. Prediction Accuracy & Model Improvement** | `backtest.py` (585), `model.js` (244), `formmatrix.js` (373), `biasmode.js` (189) — มี framework วัดผลและกัน bias | ไม่มีหน้า dashboard สรุป MAE/RMSE/rank-correlation ต่อ position ต่อ GW, ไม่มี automated regression gate ที่บล็อกการปล่อยโมเดลที่แย่ลง, ไม่มี calibration report (expected vs actual points) | Phase 1 | DONE |
| **P1-5. Deadline Assistant** (ผู้ช่วยก่อนเดดไลน์) | `live.js` (557), `injuries.js` (428), `fixtures.js` (581), `client.py` (616) ดึงข่าว/บาดเจ็บ/ราคาได้ | ยังไม่มี notification/reminder ก่อนเดดไลน์ (web push หรือ in-app countdown + checklist), ไม่มี "last-minute check" สรุปสิ่งที่ต้องตัดสินใจภายใน X ชั่วโมง | Phase 2 | DONE |
| **P1-6. Mini League Strategy** (กลยุทธ์มินิลีก) | `rivals.py` (280) + `rivals.js` (215) + `league.js` (186) วิเคราะห์คู่แข่งในลีกและ differential ได้ | ขาด strategy engine ที่แนะนำ "โอนตามคู่แข่ง vs ตามค่าคาดหมาย" ตามอันดับ/ระยะห่าง, ไม่มี simulation ความน่าจะเป็นในการแซง/รักษาอันดับ, ไม่มี per-rival threat board | Phase 2 | DONE |
| **P1-7. Cloud Sync 2.0** (ซิงก์คลาวด์) | `firebase-sync.js` (460) + `auth-sync.js` + `firestore.rules` (owner-only users/{uid}) + `sw.js` (77) ออฟไลน์ cached shell | ยังไม่มี conflict resolution / multi-device merge, ไม่มี offline write queue + replay, ไม่มี versioned schema migration และไม่มี sync status indicator ที่ชัดเจน | Phase 2 | DONE |
| **P2-8. Premium UX/UI 2.0** (ยกระดับประสบการณ์) | `index.html`, `app.js` (1,044), `core/ui-helpers.js`, `core/modals.js`, `cmdpalette.js` (206), `sharecard.js` (557) — UI ใช้งานได้ครบทุก tab | ยังไม่มี design token system, dark/light theme ที่สมบูรณ์, responsive/mobile-first tuning, accessibility (ARIA, keyboard nav, contrast), motion/perf budget, และ component library ที่ reuse ได้ | Phase 3 | DONE |

**สรุปสถานะ**: P0 ทั้ง 4 ข้อ = `DONE` · P1 ทั้ง 3 ข้อ = `DONE` · P2 ข้อ 8 = `DONE`

---

## 3. ข้อจำกัดสำคัญของโปรเจกต์ (Key Constraints)

โครงการนี้ยึดข้อจำกัดเหล่านี้อย่างเคร่งครัดในการพัฒนา:

1. **ห้ามใช้ข้อมูลปลอม (No fake data)** — ทุกตัวเลขต้องมาจาก FPL API จริง, backtest จริง หรือ cache จริง ห้ามใช้ mock/stub ใน production path
2. **ห้ามทำรายการโอนจริงบน FPL (No live FPL transfers)** — ระบบเป็น read-only ต่อ FPL API ไม่มีการยิง endpoint ที่แก้ไขทีมจริงของผู้ใช้
3. **ห้ามปรับน้ำหนักโมเดลโดยไม่ผ่านการตรวจสอบ (No unverified model weight changes)** — การเปลี่ยน weight ต้องผ่าน `backtest.py` และมีหลักฐานผลลัพธ์ก่อน/หลังยืนยัน
4. **เทสต์ต้องไม่ลดลง (Append-only tests ≥ 260)** — เพิ่มเทสต์ใหม่ต่อท้ายเสมอ ห้ามลบ/เขียนทับเทสต์เดิมจนจำนวน unittest ต่ำกว่า 260
5. **Deploy ผ่าน `deploy.bat` เท่านั้น** — รันแบบ non-blocking: `$env:DEPLOY_NOPAUSE=1; .\deploy.bat "<commit message>"` (commit + push + deploy ขึ้น https://fplnba.web.app)
6. **Gate ก่อน commit/push**: `python -m unittest discover -s tests -q` ต้องผ่านครบ ≥ 260 เทสต์

---

## 4. ลำดับการทำงานถัดไป (Next Steps)

1. **Phase 1 (P0)** — ปิดช่องว่างข้อ 1–4: manager profile, interactive multi-GW timeline, explainable transfer score, accuracy dashboard + regression gate
2. **Phase 2 (P1)** — deadline reminder/checklist, mini-league strategy engine, cloud sync 2.0 (offline queue + merge)
3. **Phase 3 (P2)** — design tokens, theme, a11y, responsive, component library

ทุก Phase ต้องผ่านเกณฑ์: เทสต์ ≥ 260 ผ่านครบ → deploy ด้วย `deploy.bat` → ตรวจบน https://fplnba.web.app

---

## 5. บันทึกการปิดงานเพิ่มเติม (Polish & Resilience QA)

- **Mobile CLS ≤ 0.1**: ย้าย `.loading-overlay` มาอยู่ใน critical CSS (`static/styles.css`), เอา `.btn, .btn-sm` ออกจากกฎ `min-height: 36px` ใน `styles-extra.css` เพื่อไม่ให้ปุ่มหดหลังโหลด async CSS และเพิ่มคลาส `has-initial-team` เพื่อซ่อน `#topbarSearchBox` ล่วงหน้าเมื่อมีทีมที่โหลดอยู่ (และเอาออกเมื่อโหลดทีมไม่สำเร็จ)
- **Strict QA & Resilience E2E**: อัปเดต `tests/e2e_viewports_qa.mjs` ให้บังคับ `CLS <= 0.1` และ `INP proxy <= 200ms` ครบทั้ง 16 combinations พร้อมเพิ่ม `tests/e2e_resilience.mjs` ทดสอบ Guest, Team Reload, Slow API, API Failure/Empty Payload และ Multi-tab
