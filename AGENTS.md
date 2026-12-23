# Project Rules

- เมื่อแก้ไขไฟล์ใน `tests/` ให้เพิ่มเทสต์ใหม่ต่อท้ายเสมอ ห้ามลบหรือเขียนทับเทสต์เดิมจนจำนวน unittest รวมลดลงโดยไม่ได้รับอนุญาต
- ก่อน commit / push ทุกครั้ง ต้องรัน `python -m unittest discover -s tests -q` และผ่านครบ **>= 138 เทสต์**
- เมื่อแก้ไขโค้ด FPL เสร็จและเทสต์ผ่านครบแล้ว ให้รัน `deploy.bat` แบบไม่รอ `pause` ด้วยคำสั่ง `$env:DEPLOY_NOPAUSE=1; .\deploy.bat "<commit message>"` (commit + push + deploy ขึ้น `https://fplnba.web.app`) ต่อได้ทันทีโดยไม่ต้องถามยืนยันก่อน
- เนื่องจากตั้ง `DEPLOY_NOPAUSE=1` แล้ว `deploy.bat` จะปิดตัวเองทันทีที่จบ `DONE - https://fplnba.web.app` หรือ `FAILED -` (ไม่ต้องรอ `pause` และไม่ต้องใช้ timer ยาว)
