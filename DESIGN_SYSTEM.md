# FPL ไร้อคติ (NO BIAS) — Design System

คู่มือมาตรฐานการออกแบบ UI/UX สำหรับโปรเจกต์ **FPL ไร้อคติ (NO BIAS)**

---

## 1. Color Palette (Semantic Tokens)

| Token | Light Mode | Dark Mode | Usage |
| :--- | :--- | :--- | :--- |
| `--bg-page` | `#f8fafc` | `#0f172a` | พื้นหลังหลักของหน้าเว็บ |
| `--bg-card` | `#ffffff` | `#171a23` | พื้นหลังการ์ด / Modal |
| `--bg-soft` | `#f1f5f9` | `#1e293b` | พื้นหลังส่วนย่อย / กล่องสรุป |
| `--text` | `#0f172a` | `#f8fafc` | ข้อความหลัก / หัวข้อ |
| `--muted` | `#64748b` | `#94a3b8` | ข้อความรอง / คำอธิบาย |
| `--brand` | `#f97316` | `#fb923c` | สีหลัก (ส้ม) สำหรับ Primary CTA |
| `--cyan` | `#0284c7` | `#38bdf8` | สีรอง (ฟ้า) สำหรับ Link / Highlight |
| `--border` | `#e2e8f0` | `#334155` | เส้นขอบการ์ด / ตาราง / Input |
| `--green` | `#16a34a` | `#22c55e` | Success / แนวโน้มดี / DGW |
| `--amber` | `#d97706` | `#fbbf24` | Warning / เช็กฟิต / ความเสี่ยงกลาง |
| `--red` | `#dc2626` | `#f87171` | Danger / เจ็บ / BGW / ความเสี่ยงสูง |

---

## 2. Typography Scale

- **Font Family**: `'IBM Plex Sans Thai', 'Inter', system-ui, sans-serif`
- **Numbers / Metrics**: ใช้ `font-variant-numeric: tabular-nums;` เสมอ

| Role | Size | Weight | Line Height | Usage |
| :--- | :--- | :--- | :--- | :--- |
| Page Title | `20px` | `800` | `1.3` | ชื่อหน้า / หัวข้อหลักใน Header |
| Section Heading | `16px` | `700` | `1.35` | หัวข้อการ์ด (`h2`, `h3`) |
| Card Title | `14px` | `700` | `1.4` | หัวข้อย่อยในการ์ด |
| Body | `13.5px` | `400–600` | `1.5` | เนื้อหาทั่วไป / ตาราง |
| Caption / Label | `11.5px` | `600` | `1.4` | คำอธิบายใต้ช่องกรอก / Meta |
| Numeric / Metric | `16px–22px` | `800–900` | `1.2` | ตัวเลข xPts, คะแนนสด |

---

## 3. Spacing, Radius & Elevation (4px / 8px Grid)

- **Spacing**: `--sp-1: 4px`, `--sp-2: 8px`, `--sp-3: 12px`, `--sp-4: 16px`, `--sp-6: 24px`
- **Border Radius**:
  - `--rad-sm: 6px` (Badges, Pills, Table inputs)
  - `--rad-md: 10px` (Buttons, Form Inputs, Sub-cards)
  - `--rad-lg: 14px` (Main Cards, Modals)
  - `--rad-full: 9999px` (Status Pills, Progress Bars)
- **Elevation**: ใช้เส้นขอบ `1px solid var(--border)` เป็นหลัก และ `box-shadow` เฉพาะ Modal / Dropdown / Floating Banner

---

## 4. Core Component Rules

- **Buttons**:
  - `.btn-primary`: พื้น `--brand`, ตัวอักษรขาว, `min-height: 38px` (มือถือ `40px`)
  - `.btn-secondary`: พื้น `--bg-soft`, ขอบ `--border`, ตัวอักษร `--text`
  - `.btn-ghost`: พื้นใส, Hover เป็น `--bg-soft`
- **Cards (`.card`)**: พื้น `--bg-card`, ขอบ `1px solid var(--border)`, `border-radius: var(--rad-lg)`, `padding: var(--sp-4)`
- **Badges / Pills**: `padding: 2px 8px`, `border-radius: var(--rad-sm)`, `font-size: 11px`, `font-weight: 700`
