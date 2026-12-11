"""Penalties taken per FPL player, from static/data/shooting_stats.json (Sofascore, refreshed by CI).

Feeds build_player_projections(pens_taken=...): the model removes penalty xG a player already has in
his xG/90 and adds his share of his team's expected penalties by the current FPL taker order.
"""

from __future__ import annotations

import json
import threading
import unicodedata
from pathlib import Path
from typing import Any

DATA_PATH = Path(__file__).resolve().parent.parent / "static" / "data" / "shooting_stats.json"

# Source club name -> FPL short name (same table as CLUB_SHORT in static/app.js)
CLUB_SHORT = {
    "arsenal": "ARS", "aston villa": "AVL", "bournemouth": "BOU", "afc bournemouth": "BOU", "brentford": "BRE",
    "brighton": "BHA", "brighton and hove albion": "BHA", "brighton & hove albion": "BHA", "burnley": "BUR",
    "chelsea": "CHE", "crystal palace": "CRY", "everton": "EVE", "fulham": "FUL", "ipswich": "IPS",
    "ipswich town": "IPS", "leeds": "LEE", "leeds united": "LEE", "leicester": "LEI", "leicester city": "LEI",
    "liverpool": "LIV", "liverpool fc": "LIV", "luton town": "LUT", "manchester city": "MCI", "man city": "MCI",
    "manchester united": "MUN", "manchester utd": "MUN", "man utd": "MUN", "newcastle united": "NEW",
    "newcastle utd": "NEW", "newcastle": "NEW", "nottingham forest": "NFO", "nottm forest": "NFO",
    "nott'm forest": "NFO", "southampton": "SOU", "sunderland": "SUN", "tottenham": "TOT",
    "tottenham hotspur": "TOT", "spurs": "TOT", "west ham": "WHU", "west ham united": "WHU", "wolves": "WOL",
    "wolverhampton wanderers": "WOL", "coventry": "COV", "coventry city": "COV", "hull city": "HUL", "hull": "HUL",
    "sheffield utd": "SHU", "sheffield united": "SHU", "watford": "WAT", "norwich": "NOR", "norwich city": "NOR",
    "middlesbrough": "MID",
}
_TRANSLIT = str.maketrans({"ø": "o", "Ø": "O", "æ": "ae", "Æ": "Ae", "ß": "ss", "ł": "l", "Ł": "L", "đ": "d", "Đ": "D", "ı": "i"})


def norm_name(s: str) -> str:
    s = unicodedata.normalize("NFKD", str(s or "").translate(_TRANSLIT))
    s = "".join(c for c in s if not unicodedata.combining(c)).lower()
    s = "".join(c if c.isalnum() else " " for c in s)
    return " ".join(s.split())


def match_rows(bootstrap: dict[str, Any], rows: list[dict[str, Any]]) -> dict[int, dict[str, Any]]:
    """FPL element id -> source row. Same rules as matchShooting() in app.js; ambiguous names are skipped."""
    short_by_team = {int(t["id"]): t.get("short_name", "") for t in bootstrap.get("teams", [])}
    prepared = [(r, norm_name(r.get("name", "")), CLUB_SHORT.get(str(r.get("team", "")).lower().strip(), "")) for r in rows]
    by_full: dict[str, list[Any]] = {}
    for item in prepared:
        by_full.setdefault(item[1], []).append(item)

    out: dict[int, dict[str, Any]] = {}
    for el in bootstrap.get("elements", []):
        club = short_by_team.get(int(el["team"]), "")
        full = norm_name(f"{el.get('first_name', '')} {el.get('second_name', '')}")
        web = norm_name(el.get("web_name", ""))
        hit = None
        cands = by_full.get(full, [])
        if len(cands) == 1:
            hit = cands[0][0]
        if hit is None:
            cands = [it for it in by_full.get(web, []) if not it[2] or it[2] == club]
            if len(cands) == 1:
                hit = cands[0][0]
        if hit is None and web:
            last = web.split(" ")[-1]
            cands = [it for it in prepared if it[2] == club and last in it[1].split(" ")]
            if len(cands) == 1:
                hit = cands[0][0]
        if hit is None:
            toks = set(full.split(" ")) | set(web.split(" "))
            cands = [it for it in prepared if it[2] == club and it[1] and all(t in toks for t in it[1].split(" "))]
            if len(cands) == 1:
                hit = cands[0][0]
        if hit is not None:
            out[int(el["id"])] = hit
    # A source row claimed by two FPL players is ambiguous: drop both (never double count a pen)
    claims: dict[int, int] = {}
    for row in out.values():
        claims[id(row)] = claims.get(id(row), 0) + 1
    return {eid: row for eid, row in out.items() if claims[id(row)] == 1}


_cache: dict[str, Any] = {"mtime": None, "key": None, "value": None}
_lock = threading.Lock()


def load_pens_taken(bootstrap: dict[str, Any], path: Path = DATA_PATH) -> dict[int, dict[str, float]] | None:
    """element id -> {"pens", "mins"}; None when the file has no penalty data (older format / missing)."""
    try:
        mtime = path.stat().st_mtime
    except OSError:
        return None
    key = (mtime, len(bootstrap.get("elements", [])))
    with _lock:
        if _cache["key"] == key:
            return _cache["value"]
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    rows = [r for r in data.get("players", []) if "pens_taken" in r]
    value: dict[int, dict[str, float]] | None = None
    if rows:
        value = {
            eid: {"pens": float(r.get("pens_taken", 0) or 0), "mins": float(r.get("minutes", 0) or 0)}
            for eid, r in match_rows(bootstrap, rows).items()
        }
    with _lock:
        _cache.update(key=key, value=value)
    return value
