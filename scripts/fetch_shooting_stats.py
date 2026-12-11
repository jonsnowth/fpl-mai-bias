"""Fetch Premier League shooting stats -> static/data/shooting_stats.json.

Primary:  FBref shooting table (shots, shots on target, per 90).
Enrich /  Understat players (key passes; shots as a fallback when FBref is blocked).
fallback:

Safety:
- per-90 values are null for players with < 1.0 "90s" (under 90 minutes played)
- the JSON file is only overwritten when at least MIN_PLAYERS players parsed,
  so a blocked / failed scrape never wipes the data already published.

Run: python scripts/fetch_shooting_stats.py   (needs curl_cffi + beautifulsoup4)
"""

from __future__ import annotations

import json
import re
import sys
import unicodedata
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from bs4 import BeautifulSoup
from curl_cffi import requests

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "static" / "data" / "shooting_stats.json"
FBREF_URL = "https://fbref.com/en/comps/9/shooting/Premier-League-Stats"
UNDERSTAT_PAGE = "https://understat.com/league/EPL"
MIN_PLAYERS = 50
IMPERSONATE = "chrome124"


TRANSLIT = str.maketrans({"ø": "o", "Ø": "O", "æ": "ae", "Æ": "Ae", "ß": "ss", "ł": "l", "Ł": "L", "đ": "d", "Đ": "D", "ı": "i"})


def norm(name: str) -> str:
    """lowercase, strip accents/diacritics and punctuation (matches the frontend normaliser)."""
    s = str(name or "").translate(TRANSLIT)
    s = unicodedata.normalize("NFKD", s).encode("ascii", "ignore").decode()
    return re.sub(r"[^a-z0-9 ]+", "", s.lower().replace("-", " ")).strip()


def num(v: Any) -> float | None:
    try:
        return float(str(v).replace(",", "").strip())
    except (TypeError, ValueError):
        return None


def per90(total: float | None, n90: float | None) -> float | None:
    if total is None or not n90 or n90 < 1.0:
        return None
    return round(total / n90, 2)


def season_start_year(today: datetime) -> int:
    return today.year if today.month >= 7 else today.year - 1


# ---------------------------------------------------------------- FBref
def fetch_fbref() -> dict[str, dict[str, Any]]:
    resp = requests.get(FBREF_URL, impersonate=IMPERSONATE, timeout=40)
    if resp.status_code != 200 or "Just a moment" in resp.text:
        raise RuntimeError(f"FBref blocked/unavailable (HTTP {resp.status_code})")
    html = resp.text.replace("<!--", "").replace("-->", "")  # FBref hides most tables in comments
    table = BeautifulSoup(html, "html.parser").select_one("table#stats_shooting")
    if table is None:
        raise RuntimeError("FBref: table#stats_shooting not found")
    players: dict[str, dict[str, Any]] = {}
    for tr in table.select("tbody tr"):
        if "thead" in (tr.get("class") or []):
            continue
        cell = lambda stat: tr.find(attrs={"data-stat": stat})  # noqa: E731
        name_el, team_el = cell("player"), cell("team")
        if not name_el or not name_el.get_text(strip=True):
            continue
        n90 = num(cell("minutes_90s").get_text()) if cell("minutes_90s") else None
        shots = num(cell("shots").get_text()) if cell("shots") else None
        sot = num(cell("shots_on_target").get_text()) if cell("shots_on_target") else None
        name = name_el.get_text(strip=True)
        key = norm(name)
        prev = players.get(key)
        if prev and (prev.get("minutes_90s") or 0) >= (n90 or 0):
            continue  # player listed twice (mid-season transfer): keep the larger sample
        players[key] = {
            "name": name,
            "team": team_el.get_text(strip=True) if team_el else "",
            "minutes_90s": n90,
            "shots": shots,
            "sot": sot,
            "shots_per90": per90(shots, n90),
            "sot_per90": per90(sot, n90),
            "key_passes": None,
            "key_passes_per90": None,
        }
    return players


# ---------------------------------------------------------------- Understat
def _understat_rows() -> list[dict[str, Any]]:
    # 1) classic page: playersData = JSON.parse('...')
    resp = requests.get(UNDERSTAT_PAGE, impersonate=IMPERSONATE, timeout=40)
    if resp.status_code == 200:
        m = re.search(r"playersData\s*=\s*JSON\.parse\('([^']+)'\)", resp.text)
        if m:
            return json.loads(m.group(1).encode("utf-8").decode("unicode_escape"))
    # 2) newer site: data loaded by XHR
    year = season_start_year(datetime.now(timezone.utc))
    resp = requests.get(
        f"https://understat.com/getLeagueData/EPL/{year}",
        impersonate=IMPERSONATE,
        timeout=40,
        headers={"X-Requested-With": "XMLHttpRequest", "Referer": UNDERSTAT_PAGE},
    )
    if resp.status_code == 200:
        try:
            data = resp.json()
        except ValueError:
            data = None
        if isinstance(data, dict) and isinstance(data.get("players"), list):
            return data["players"]
    raise RuntimeError(f"Understat unavailable (HTTP {resp.status_code})")


def fetch_understat() -> dict[str, dict[str, Any]]:
    out: dict[str, dict[str, Any]] = {}
    for r in _understat_rows():
        name = str(r.get("player_name", "")).strip()
        if not name:
            continue
        mins = num(r.get("time")) or 0.0
        n90 = round(mins / 90.0, 1)
        shots, kp = num(r.get("shots")), num(r.get("key_passes"))
        out[norm(name)] = {
            "name": name,
            "team": str(r.get("team_title", "")).split(",")[-1].strip(),
            "minutes_90s": n90,
            "shots": shots,
            "sot": None,  # Understat has no shots on target
            "shots_per90": per90(shots, n90),
            "sot_per90": None,
            "key_passes": kp,
            "key_passes_per90": per90(kp, n90),
        }
    return out


# ---------------------------------------------------------------- main
def main() -> int:
    fb: dict[str, dict[str, Any]] = {}
    us: dict[str, dict[str, Any]] = {}
    try:
        fb = fetch_fbref()
        print(f"FBref: {len(fb)} players")
    except Exception as exc:  # noqa: BLE001
        print(f"FBref failed: {exc}")
    try:
        us = fetch_understat()
        print(f"Understat: {len(us)} players")
    except Exception as exc:  # noqa: BLE001
        print(f"Understat failed: {exc}")

    if len(fb) >= MIN_PLAYERS:
        players, source = fb, "fbref+understat" if us else "fbref"
        for key, row in players.items():
            u = us.get(key)
            if u and (row.get("minutes_90s") or 0) >= 1.0:
                row["key_passes"] = u["key_passes"]
                row["key_passes_per90"] = u["key_passes_per90"]
    else:
        players, source = us, "understat_fallback"

    if len(players) < MIN_PLAYERS:
        print(f"Only {len(players)} players parsed (< {MIN_PLAYERS}); keeping existing {OUT.name}")
        return 0

    payload = {
        "updated_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "source": source,
        "count": len(players),
        "players": sorted(players.values(), key=lambda r: r["name"]),
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    old = None
    if OUT.exists():
        try:
            old = json.loads(OUT.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            old = None
    if old and old.get("players") == payload["players"]:
        print("No change in stats; file left as is")
        return 0
    OUT.write_text(json.dumps(payload, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"Wrote {len(players)} players from {source} -> {OUT}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
