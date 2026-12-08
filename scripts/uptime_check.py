"""Health check for the uptime monitor workflow (.github/workflows/uptime-monitor.yml).

Fails (exit 1) when the site or API is down, too slow, or the backend is close to Render's
512 MB memory limit. A failed scheduled run makes GitHub email the repo owner.
Optional: with ADMIN_TOKEN set, also prints the browser errors collected since the last restart.
"""

from __future__ import annotations

import json
import os
import sys
import time
import urllib.error
import urllib.request

API = os.environ.get("FPL_API_BASE", "https://fpl-mai-bias.onrender.com")
SITE = os.environ.get("SITE_URL", "https://fplnba.web.app/")
SLOW_S = float(os.environ.get("SLOW_SECONDS", "45"))
RSS_LIMIT_MB = int(os.environ.get("RSS_LIMIT_MB", "420"))


def fetch(url: str, timeout: float = 90, headers: dict[str, str] | None = None) -> tuple[int, float, bytes]:
    t0 = time.time()
    req = urllib.request.Request(url, headers={"User-Agent": "fplnba-uptime/1.0", **(headers or {})})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return r.status, time.time() - t0, r.read()
    except urllib.error.HTTPError as e:
        return e.code, time.time() - t0, b""
    except Exception as e:  # timeouts, DNS, connection refused
        print(f"  {url}: {e}")
        return 0, time.time() - t0, b""


def main() -> int:
    problems: list[str] = []

    code, dt, _ = fetch(SITE, timeout=30)
    print(f"site      {code} {dt:5.1f}s")
    if code != 200:
        problems.append(f"เว็บ {SITE} ตอบ {code or 'ไม่ได้'}")

    code, dt, _ = fetch(f"{API}/api/overview")
    print(f"overview  {code} {dt:5.1f}s")
    if code != 200:
        problems.append(f"API /api/overview ตอบ {code or 'ไม่ได้'} ({dt:.0f}s)")
    elif dt > SLOW_S:
        problems.append(f"API ช้า: /api/overview ใช้ {dt:.0f}s (เกณฑ์ {SLOW_S:.0f}s)")

    code, dt, body = fetch(f"{API}/api/cache-stats", timeout=30)
    if code == 200:
        stats = json.loads(body or b"{}")
        rss = stats.get("rss_mb")
        print(f"memory    {rss} MB • resp cache {stats.get('resp_cache')} • client cache {stats.get('client_cache')}")
        if rss and rss > RSS_LIMIT_MB:
            problems.append(f"RAM ของ backend ใช้ {rss} MB ใกล้เพดาน 512 MB ของ Render")

    token = os.environ.get("ADMIN_TOKEN")
    if token:
        code, _, body = fetch(f"{API}/api/client-errors", timeout=30, headers={"X-Admin-Token": token})
        if code == 200:
            d = json.loads(body or b"{}")
            print(f"client errors since restart: {d.get('total', 0)}")
            for g in d.get("groups", [])[:5]:
                print(f"  x{g['count']} {g['kind']}: {g['message']} @ {g['where']}")

    if problems:
        print("\nPROBLEMS:")
        for p in problems:
            print(" - " + p)
        if os.environ.get("GITHUB_STEP_SUMMARY"):
            with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as fh:
                fh.write("## ❌ FPL ไร้อคติ มีปัญหา\n" + "\n".join(f"- {p}" for p in problems) + "\n")
        return 1
    print("\nOK")
    return 0


if __name__ == "__main__":
    sys.exit(main())
