"""Write public, team-independent API answers to cdn-out/ for the cdn-data branch.

The site draws these first on a device that has no saved copy yet (raw.githubusercontent.com is a
CDN that never sleeps), then replaces them with the live answer from Render. Each file is
{"at": ISO time, "mw": weights string or "", "data": the API answer}.
"""

from __future__ import annotations

import json
import os
import sys
import time
import urllib.parse
import urllib.request
from datetime import datetime, timezone

API = os.environ.get("API_BASE", "https://fpl-mai-bias.onrender.com")
MW_URL = "https://firestore.googleapis.com/v1/projects/pes-nbcc-2026/databases/(default)/documents/app_config/model_weights"
MW_ORDER = ("prev_max", "l5", "season", "l3", "l1", "l10", "venue")
OUT = "cdn-out"


def get_json(url: str, timeout: int = 180):
    req = urllib.request.Request(url, headers={"User-Agent": "fpl-cdn-data"})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.load(resp)


def live_mw() -> str:
    fields = get_json(MW_URL, 20).get("fields", {})
    out = []
    for k in MW_ORDER:
        f = fields[k]
        n = float(f.get("integerValue", f.get("doubleValue")))
        out.append(str(int(n)) if n.is_integer() else str(n))
    return ",".join(out)


def main() -> int:
    os.makedirs(OUT, exist_ok=True)
    mw = live_mw()
    jobs = {
        "overview.json": (f"/api/overview?mw={urllib.parse.quote(mw)}", mw),
        "fixtures.json": ("/api/fixtures?horizon=24", ""),
        "injuries.json": ("/api/injuries?min_eo=0&status=all", ""),
    }
    failed = 0
    for name, (path, used_mw) in jobs.items():
        t0 = time.time()
        try:
            data = get_json(API + path)
        except Exception as exc:  # keep the other files
            print(f"{name}: FAILED {exc}")
            failed += 1
            continue
        doc = {"at": datetime.now(timezone.utc).isoformat(timespec="seconds"), "mw": used_mw, "data": data}
        with open(os.path.join(OUT, name), "w", encoding="utf-8") as f:
            json.dump(doc, f, ensure_ascii=False, separators=(",", ":"))
        print(f"{name}: {os.path.getsize(os.path.join(OUT, name))} bytes in {time.time() - t0:.1f}s")
    return 1 if failed == len(jobs) else 0


if __name__ == "__main__":
    sys.exit(main())
