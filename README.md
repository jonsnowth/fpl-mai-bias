# FPL NBA — เว็บแดชบอร์ดวิเคราะห์และจัดตัว Fantasy Premier League

ระบบวิเคราะห์ข้อมูล FPL แบบเรียลไทม์จาก Official API พร้อมโมเดลคำนวณแต้มคาดหวัง (**xPts** ด้วย Dixon-Coles + Sharp Market Odds + Discrete PMF), ตารางความยากง่ายแยกเกมรุก-เกมรับ (**Attacking / Defensive FDR**), ตัววางแผนย้ายตัวและชิประยะยาว (**Multi-GW Transfer & Chip Joint Optimizer 6–8 GW**), และชุดวิเคราะห์มินิลีกครบวงจร

[รายงานตรวจโครงการและแผนพัฒนา](FPL_AUDIT_TH.md) · [คู่มือหน้าจอ](DESIGN_SYSTEM.md) · [พรอมต์พร้อมใช้](FPL_PROMPTS_TH.md)

## ฟีเจอร์หลัก

1. **จัดทัพ 11 ตัวจริง & Captaincy Analytics (`My Team & Pitch`)**
   - ดึงข้อมูลทีมจาก `Team ID` (รองรับย้อนดูทีมถาวรอัตโนมัติหากสัปดาห์ล่าสุดใช้ Free Hit)
   - ประเมินความพร้อมทีม (`/10`), แจ้งเตือนนักเตะเจ็บ/แบน/โรเตชั่น/ใบเหลืองสะสม, ราคาขึ้น–ลง และกำไรที่ล็อกไว้ (`Locked Profit`)
   - **Head-to-Head Captaincy Matrix (PMF ×2):** เทียบกัปตันตัวเลือกกับกัปตัน EO สูงสุดในทีมด้วย PMF เต็มรูปแบบ (`P(A > B)`, เสมอ, แพ้, `E[Δ]`, โอกาสฉีก `+10` และความเสี่ยง `-10`)
   - **Team Score Forecast (P10/P50/P90)**, Captain Matrix 5 GW, และคำอธิบายเหตุผลที่ผู้เล่นอยู่บนม้านั่งสำรอง

2. **Multi-GW Transfer & Chip Joint Optimizer (6–8 GW) & Sandbox (`Transfers`)**
   - **Beam Search / DP Joint Optimizer (6–8 GW):** คำนวณเส้นทางย้ายตัวและชิปร่วมกันตามกฎ FPL จริงครบถ้วน — FT (1–5), ราคาขายจริง (`Selling Price`), ค่า Hit (`-4/-8`), Club Limit `<= 3`, ฟอร์เมชันถูกกฎ และ Blank/Double GW
   - เปรียบเทียบ **3 กลยุทธ์อัตโนมัติ:** (A) Optimal Max Net xPts, (B) Conservative Roll-FT (0 Hit), (C) Differential / High-Ceiling (P90) พร้อมกราฟ SVG เทียบแต้มสะสมกับ Hold baseline และปุ่ม **“จำลองลง Sandbox”**
   - **v2 Controls:** ปักหมุดชิปลงสัปดาห์ที่ต้องการ (**Pin Chip to GW**), เชื่อมรายการ **Lock/Ban** จากหน้า Transfers เข้าสู่ solver, และ **Price-Rise Urgency Guard** เตือนดีลที่เสี่ยงงบไม่พอถ้าราคาเปลี่ยนคืนนี้
   - **Hit Lab & Transfer Sandbox:** เช็กจุดคุ้มทุน `-4` และกระดานจำลองซื้อ-ขายที่คิดราคาขายจริงอัตโนมัติ

3. **Chip Planner & Wildcard / Free Hit Optimizer**
   - วิเคราะห์มูลค่าชิป `WC / FH / BB / TC` รายสัปดาห์ พร้อมระบบแก้แผนชิปทั้งครึ่งฤดูกาล
   - จัดทีม 15 คนที่ทำ `xPts` สูงสุดภายใต้งบที่กำหนด พร้อมปุ่ม Lock/Exclude และ Preset (Differential / Template / Easy 5-GW)

4. **Fixtures FDR, Fixture Swing & Pivot Radar & 1v1 Compare (`Fixtures & Scout`)**
   - Heatmap โปรแกรมแยกโหมด `Overall / Attacking / Defensive FDR` พร้อม Win/Draw/Loss และ CS% จาก Dixon-Coles & Sharp Market Odds Board
   - **Fixture Swing & Pivot Radar:** สแกนหา **Buy Window** (แดง ➔ เขียว), **Exit Window** (เขียว ➔ แดง) และแนะนำ **Auto Pivot Pairs** (ตำแหน่งเดียวกัน ราคาใกล้เคียงกัน ในจุดตัด GW พอดี)
   - เปรียบเทียบนักเตะ 1v1 พร้อมสถิติต่อ 90 นาที (`xGI/90`, `xG/90`, `xA/90`, `Shots/SoT/Key Passes`, `DefCon/90`)

5. **Mini-League Intelligence Suite (`League & NBCC`)**
   - Bump Chart อันดับสะสมตลอดฤดูกาล, Skill Metrics & Hall of Shame awards, Monte Carlo Forecast, What-If simulator และแชร์รูปสรุปสำหรับ LINE

## สถาปัตยกรรมโค้ด (Modular)

- **Backend (`fpl_engine/`):**
  - `modeling/` — แยกโมดูลจาก `model.py` (`constants.py`, `dixon_coles.py`, `market_odds.py`, `fixtures.py`, `minutes.py`, `projections.py`) โดยมี `fpl_engine/model.py` เป็น facade re-export ทุก symbol โดยไม่แก้สูตร xPts
  - `multi_gw_optimizer.py` — Beam Search / DP Joint Optimizer (6–8 GW)
  - `fixture_swing.py` — Fixture Swing & Pivot Radar
  - `captaincy_h2h.py` — Head-to-Head Captaincy PMF comparison
  - `services/` — แยกตามโดเมน (`core.py`, `team.py`, `transfers.py`, `players.py`, `league.py`)
  - `server.py` — REST API + bounded LRU cache (`LRUDict`) + validation
- **Frontend (`static/`):**
  - `core/` (`ui-helpers.js`, `api-swr.js`, `auth-sync.js`, `modals.js`) + `app.js` coordinator
  - `tabs/` — โมดูล lazy-load รายแท็บ (`pitch.js`, `transfers.js`, `fixtures.js`, `live.js`, `league.js`, `nbcc.js`, ...)
  - `styles.css` (critical above-the-fold CSS) + `styles-extra.css` (async secondary-tab CSS)

## วิธีเปิดใช้งานและทดสอบ

```powershell
# เปิดใช้งานเซิร์ฟเวอร์ในเครื่อง
.\start_fpl.bat   # หรือ python app.py (http://127.0.0.1:8000)

# ตรวจสอบ Frontend (syntax, lazy modules, element IDs, collisions)
node tests\frontend_check.mjs

# รัน Unit Tests ทั้งหมด
python -m unittest discover -s tests -q

# Deploy ขึ้น Production (Render + Firebase Hosting)
$env:DEPLOY_NOPAUSE=1; .\deploy.bat "commit message"
```

> หมายเหตุ: สามารถดู System Prompt สำหรับใช้งานร่วมกับ OpenBot ได้ที่ [FPL_OpenBot_System_Prompt.md](FPL_OpenBot_System_Prompt.md)
