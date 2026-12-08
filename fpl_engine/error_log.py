"""In-memory collector for JavaScript errors reported by visitors' browsers.

Kept deliberately small: a ring buffer of recent reports (also printed to the server log,
which Render keeps), grouped by message for a quick "what is breaking" view, plus a crude
per-IP rate limit so a buggy loop in one browser cannot flood the server.
"""

from __future__ import annotations

import threading
import time
from collections import deque
from typing import Any

MAX_REPORTS = 300
MAX_PER_IP_PER_MIN = 20
FIELD_LIMITS = {"message": 300, "source": 200, "stack": 1500, "url": 200, "ua": 160, "kind": 20, "build": 20}


class ClientErrorLog:
    def __init__(self, max_reports: int = MAX_REPORTS) -> None:
        self._reports: deque[dict[str, Any]] = deque(maxlen=max_reports)
        self._hits: dict[str, deque[float]] = {}
        self._lock = threading.Lock()

    def add(self, payload: dict[str, Any], ip: str) -> bool:
        """Store one report. Returns False when rate-limited or empty."""
        now = time.time()
        with self._lock:
            hits = self._hits.setdefault(ip, deque())
            while hits and now - hits[0] > 60:
                hits.popleft()
            if len(hits) >= MAX_PER_IP_PER_MIN:
                return False
            hits.append(now)
            if len(self._hits) > 2000:  # forget idle IPs
                for k in [k for k, v in self._hits.items() if not v or now - v[-1] > 60]:
                    self._hits.pop(k, None)
            rep = {k: str(payload.get(k) or "")[:limit] for k, limit in FIELD_LIMITS.items()}
            if not rep["message"]:
                return False
            try:
                rep["line"] = int(payload.get("line") or 0)
            except (TypeError, ValueError):
                rep["line"] = 0
            rep["at"] = int(now)
            self._reports.append(rep)
        print(f"[client-error] {rep['kind']} {rep['message']} @ {rep['source']}:{rep['line']} ({rep['url']})", flush=True)
        return True

    def summary(self) -> dict[str, Any]:
        with self._lock:
            reports = list(self._reports)
        groups: dict[str, dict[str, Any]] = {}
        for r in reports:
            key = f"{r['kind']}|{r['message']}|{r['source']}:{r['line']}"
            g = groups.setdefault(key, {"kind": r["kind"], "message": r["message"], "where": f"{r['source']}:{r['line']}", "count": 0, "last_at": 0, "example": r})
            g["count"] += 1
            if r["at"] >= g["last_at"]:
                g["last_at"], g["example"] = r["at"], r
        top = sorted(groups.values(), key=lambda g: (-g["count"], -g["last_at"]))
        return {"total": len(reports), "groups": top[:50]}
