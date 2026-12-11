"""Fetch Premier League shooting stats -> static/data/shooting_stats.json.

Primary:   FBref shooting table (shots, shots on target, per 90).
Fallback:  Sofascore season statistics (shots, shots on target, key passes) when FBref is blocked.
Last:      Understat players (shots + key passes, no shots on target).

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
    return re.sub(r"[^a-z0-9 ]+", "", re.sub(r"[-.]", " ", s.lower())).strip()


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


# ---------------------------------------------------------------- Sofascore
SOFA = "https://www.sofascore.com/api/v1"
SOFA_HEADERS = {"Referer": "https://www.sofascore.com/"}
SOFA_IMPERSONATE = "safari17_0"  # the chrome fingerprints get a Cloudflare challenge, Safari passes


def fetch_sofascore() -> dict[str, dict[str, Any]]:
    """Premier League season totals (shots, shots on target, key passes, minutes, penalties) from Sofascore."""
    def get(path: str) -> dict[str, Any]:
        resp = requests.get(f"{SOFA}{path}", impersonate=SOFA_IMPERSONATE, headers=SOFA_HEADERS, timeout=40)
        if resp.status_code != 200:
            raise RuntimeError(f"Sofascore HTTP {resp.status_code} for {path}")
        return resp.json()

    season_id = get("/unique-tournament/17/seasons")["seasons"][0]["id"]  # newest season first
    fields = "totalShots%2CshotsOnTarget%2CkeyPasses%2CminutesPlayed%2CpenaltiesTaken%2CpenaltyGoals"
    out: dict[str, dict[str, Any]] = {}
    page, pages = 0, 1
    while page < pages and page < 15:
        data = get(
            f"/unique-tournament/17/season/{season_id}/statistics?limit=100&offset={page * 100}"
            f"&order=-minutesPlayed&accumulation=total&fields={fields}"
        )
        pages = int(data.get("pages") or 1)
        for r in data.get("results", []):
            name = (r.get("player") or {}).get("name", "")
            if not name:
                continue
            n90 = round((num(r.get("minutesPlayed")) or 0.0) / 90.0, 1)
            shots, sot, kp = num(r.get("totalShots")), num(r.get("shotsOnTarget")), num(r.get("keyPasses"))
            out[norm(name)] = {
                "name": name,
                "team": (r.get("team") or {}).get("name", ""),
                "minutes_90s": n90,
                "shots": shots,
                "sot": sot,
                "shots_per90": per90(shots, n90),
                "sot_per90": per90(sot, n90),
                "key_passes": kp,
                "key_passes_per90": per90(kp, n90),
                # Used by the xPts model to split penalty xG out of a player's xG (fpl_engine/penalties.py)
                "minutes": int(num(r.get("minutesPlayed")) or 0),
                "pens_taken": int(num(r.get("penaltiesTaken")) or 0),
                "pen_goals": int(num(r.get("penaltyGoals")) or 0),
            }
        page += 1
    return out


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
    """FBref first; Sofascore when FBref is blocked; Understat last. Key passes filled from whichever has them."""
    results: dict[str, dict[str, dict[str, Any]]] = {}
    for label, fn in (("fbref", fetch_fbref), ("sofascore", fetch_sofascore), ("understat", fetch_understat)):
        try:
            results[label] = fn()
            print(f"{label}: {len(results[label])} players")
        except Exception as exc:  # noqa: BLE001
            print(f"{label} failed: {exc}")

    primary = next((k for k in ("fbref", "sofascore", "understat") if len(results.get(k, {})) >= MIN_PLAYERS), None)
    players: dict[str, dict[str, Any]] = results.get(primary, {}) if primary else {}
    source = {"fbref": "fbref", "sofascore": "sofascore", "understat": "understat_fallback"}.get(primary or "", "none")
    if primary == "fbref":
        enrich = results.get("sofascore") or results.get("understat") or {}
        if enrich:
            source = "fbref+" + ("sofascore" if results.get("sofascore") else "understat")
        for key, row in players.items():
            e = enrich.get(key)
            if e and (row.get("minutes_90s") or 0) >= 1.0:
                row["key_passes"] = e["key_passes"]
                row["key_passes_per90"] = e["key_passes_per90"]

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
