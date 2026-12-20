# Project Rules

- เมื่อแก้ไขไฟล์ใน `tests/` ให้เพิ่มเทสต์ใหม่ต่อท้ายเสมอ ห้ามลบหรือเขียนทับเทสต์เดิมจนจำนวน unittest รวมลดลงโดยไม่ได้รับอนุญาต
- ก่อน commit / push ทุกครั้ง ต้องรัน `python -m unittest discover -s tests -q` และผ่านครบ **>= 138 เทสต์**
- เมื่อแก้ไขโค้ด FPL เสร็จและเทสต์ผ่านครบแล้ว ให้รัน `deploy.bat` (commit + push + deploy ขึ้น `https://fplnba.web.app`) ต่อได้ทันทีโดยไม่ต้องถามยืนยันก่อน
