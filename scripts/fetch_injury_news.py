"""Automated live injury news, press conference & training-ground aggregator.

Fetches from 4 independent adapters (no new dependencies beyond requests + bs4 + stdlib):
  1. FPL Official API baseline (bootstrap-static)
  2. r/FantasyPL feed (OAuth if configured -> JSON -> automatic RSS fallback on 403/429)
  3. Premier Injuries table (https://www.premierinjuries.com/injury-table.php)
  4. Premier League News RSS feeds (BBC Sport, Guardian PL, Sky Sports, FFS)

Performs context-aware player entity resolution, 6-level signal classification,
source tiering, conflict detection against FPL API, smart polling, content-hash
deduplication, and pre-deadline snapshot archiving.

Usage:
  python scripts/fetch_injury_news.py [--dry-run] [--force] [--out data/live_injury_news.json]
"""

from __future__ import annotations

import argparse
import gzip
import hashlib
import json
import os
import re
import unicodedata
import xml.etree.ElementTree as ET
from datetime import datetime, timedelta, timezone
from email.utils import parsedate_to_datetime
from pathlib import Path
from typing import Any

import requests
from bs4 import BeautifulSoup

FPL_BOOTSTRAP_URL = "https://fantasy.premierleague.com/api/bootstrap-static/"
REDDIT_JSON_URL = "https://www.reddit.com/r/FantasyPL/new.json?limit=50"
REDDIT_RSS_URL = "https://www.reddit.com/r/FantasyPL/new/.rss?limit=50"
REDDIT_OAUTH_URL = "https://oauth.reddit.com/r/FantasyPL/new?limit=50"
REDDIT_TOKEN_URL = "https://www.reddit.com/api/v1/access_token"
PREMIER_INJURIES_URL = "https://www.premierinjuries.com/injury-table.php"

RSS_FEEDS: list[tuple[str, str]] = [
    ("bbc_sport", "https://feeds.bbci.co.uk/sport/football/rss.xml"),
    ("guardian", "https://www.theguardian.com/football/premierleague/rss"),
    ("sky_sports", "https://www.skysports.com/rss/12040"),
    ("ffs", "https://www.fantasyfootballscout.co.uk/feed/"),
]

CUSTOM_USER_AGENT = "FPL-NBA-InjuryNews/1.0 (+https://fplnba.web.app; contact=fplnba)"
BROWSER_USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
)

DEFAULT_OUT_PATH = Path("data/live_injury_news.json")
DEFAULT_SNAPSHOT_DIR = Path(".bt_cache/snapshots")
DEFAULT_TIMEOUT = 15
REDDIT_MAX_AGE_HOURS = 48.0
RSS_MAX_AGE_HOURS = 72.0
REDDIT_MIN_SCORE_TIER2 = 15
PRE_WINDOW_MIN = 10.0
PRE_WINDOW_MAX = 120.0
SMART_POLL_DEADLINE_HOURS = 36.0

INJURY_KEYWORDS_RE = re.compile(
    r"\b("
    r"press conference|presser|training|trained|spotted|injury|injured|injuries|"
    r"ruled out|out for|doubt|doubtful|fitness|late fitness|expected to start|"
    r"back in|assessment|scan|scans|hamstring|knock|illness|sick|virus|"
    r"ankle|knee|groin|calf|thigh|quad|muscle|strain|concussion|surgery|"
    r"rehab|available|unavailable|fit to play|in contention|set to miss|"
    r"team news|update on"
    r")\b",
    re.IGNORECASE,
)

# Ambiguous single/common names that MUST be disambiguated with club or manager context.
AMBIGUOUS_TOKENS: set[str] = {
    "gabriel",
    "pedro",
    "silva",
    "sarr",
    "martinez",
    "james",
    "gomes",
    "martinelli",
    "fernandes",
    "rodriguez",
    "jones",
    "wilson",
    "adama",
    "traore",
    "danny",
    "joao",
    "bruno",
    "luis",
    "alex",
    "thomas",
    "david",
    "ben",
    "dan",
    "jack",
    "joe",
    "sam",
    "tom",
    "adam",
    "luke",
    "mark",
    "paul",
    "carlos",
    "lucas",
    "daniel",
}

PLAYER_ALIASES: dict[str, str] = {
    "kdb": "kevin de bruyne",
    "trent": "trent alexander-arnold",
    "taa": "trent alexander-arnold",
    "vvd": "virgil van dijk",
    "mo salah": "mohamed salah",
    "bruno": "bruno fernandes",
    "esr": "emile smith rowe",
    "jwp": "james ward-prowse",
    "dcl": "dominic calvert-lewin",
    "mgw": "morgan gibbs-white",
    "cho": "callum hudson-odoi",
    "big gabi": "gabriel magalhaes",
    "gabi": "gabriel martinelli",
    "sonny": "heung-min son",
    "macca": "alexis mac allister",
    "dom": "dominik szoboszlai",
    "asm": "allan saint-maximin",
}

# Club aliases + current/common manager surnames for entity disambiguation.
CLUB_CONTEXT_HINTS: dict[str, list[str]] = {
    "arsenal": ["arsenal", "gunners", "arteta", "ars"],
    "aston villa": ["aston villa", "villa", "emery", "avl"],
    "bournemouth": ["bournemouth", "cherries", "iraola", "bou"],
    "brentford": ["brentford", "bees", "thomas frank", "bre"],
    "brighton": ["brighton", "seagulls", "hurzeler", "bha"],
    "chelsea": ["chelsea", "blues", "maresca", "che"],
    "coventry": ["coventry", "lampard", "cov"],
    "crystal palace": ["crystal palace", "palace", "glasner", "cry"],
    "everton": ["everton", "toffees", "moyes", "dyche", "eve"],
    "fulham": ["fulham", "cottagers", "marco silva", "ful"],
    "hull": ["hull", "hull city", "hul"],
    "ipswich": ["ipswich", "mckenna", "ips"],
    "leeds": ["leeds", "farke", "lee"],
    "leicester": ["leicester", "foxes", "lei"],
    "liverpool": ["liverpool", "reds", "slot", "liv"],
    "man city": ["man city", "manchester city", "city", "guardiola", "pep", "mci"],
    "man utd": ["man utd", "manchester united", "man united", "united", "amorim", "mun"],
    "newcastle": ["newcastle", "magpies", "eddie howe", "howe", "new"],
    "nott m forest": ["nottingham forest", "nott m forest", "forest", "nuno", "nfo"],
    "southampton": ["southampton", "saints", "sou"],
    "spurs": ["tottenham", "spurs", "postecoglou", "ange", "tot"],
    "sunderland": ["sunderland", "sun"],
    "west ham": ["west ham", "hammers", "potter", "lopetegui", "whu"],
    "wolves": ["wolves", "wolverhampton", "pereira", "wol"],
}

TIER1_JOURNALISTS_RE = re.compile(
    r"\b("
    r"david ornstein|ornstein|paul joyce|simon stone|ben dinnery|"
    r"fabrizio romano|sami mokbel|sam lee|alasdair gold|nizaar kinsella|"
    r"simon peach|charles watts|james pearce|chris wheeler|john percy|"
    r"matt law|david hytner|official|press conference|club statement"
    r")\b",
    re.IGNORECASE,
)

# Order matters: check INDIVIDUAL_TRAINING before FULL_TRAINING to never confuse them.
SIGNAL_RULES: list[tuple[str, re.Pattern[str]]] = [
    (
        "RULED_OUT",
        re.compile(
            r"\b(ruled out|out for|will miss|set to miss|sidelined|unavailable|"
            r"undergo surgery|torn|fractured|season over|misses out|confirmed out|"
            r"no chance|definitely out|out of (?:the )?(?:match|game|clash|trip|squad))\b",
            re.IGNORECASE,
        ),
    ),
    (
        "INDIVIDUAL_TRAINING",
        re.compile(
            r"\b(individual training|individual session|light training|light work|"
            r"training alone|trained alone|on the grass|partial training|"
            r"rehab|rehabilitation|separate(?:ly)? from (?:the )?(?:group|squad)|"
            r"away from (?:the )?(?:group|squad)|modified training)\b",
            re.IGNORECASE,
        ),
    ),
    (
        "MAJOR_DOUBT",
        re.compile(
            r"\b(major doubt|big doubt|serious doubt|unlikely to (?:play|feature|start|make)|"
            r"touch and go|50/50|fifty-fifty|doubtful|race against time|"
            r"struggling to be fit|significant doubt)\b",
            re.IGNORECASE,
        ),
    ),
    (
        "LATE_FITNESS_TEST",
        re.compile(
            r"\b(late fitness test|fitness test|assessed|assessment|to be assessed|"
            r"check on|monitored|decision (?:will be )?made (?:late|tomorrow|before)|"
            r"awaiting scan|scan results|minor knock|slight doubt)\b",
            re.IGNORECASE,
        ),
    ),
    (
        "FULL_TRAINING",
        re.compile(
            r"\b(full training|trained with (?:the )?(?:squad|team|group)|"
            r"team training|full session|returned to training|back in training|"
            r"back in full|completed (?:full )?training|resumed training)\b",
            re.IGNORECASE,
        ),
    ),
    (
        "CONFIRMED_FIT",
        re.compile(
            r"\b(confirmed fit|declared fit|available for selection|ready to (?:play|start|return)|"
            r"fit to (?:play|start|feature)|expected to start|in contention|"
            r"no injury concerns|clean bill of health|100% fit|fully fit)\b",
            re.IGNORECASE,
        ),
    ),
]


def _normalize(text: str) -> str:
    s = unicodedata.normalize("NFKD", str(text or ""))
    s = "".join(ch for ch in s if not unicodedata.combining(ch))
    s = s.lower().replace("'", " ").replace("-", " ")
    s = re.sub(r"[^a-z0-9\s]", " ", s)
    return re.sub(r"\s+", " ", s).strip()


def _parse_datetime_utc(raw: str | float | int | None) -> datetime | None:
    if raw is None or raw == "":
        return None
    if isinstance(raw, (int, float)):
        try:
            return datetime.fromtimestamp(float(raw), tz=timezone.utc)
        except (OSError, OverflowError, ValueError):
            return None
    s = str(raw).strip()
    if not s:
        return None
    if s.endswith("Z"):
        s = s[:-1] + "+00:00"
    try:
        dt = datetime.fromisoformat(s)
        return (dt if dt.tzinfo is not None else dt.replace(tzinfo=timezone.utc)).astimezone(timezone.utc)
    except ValueError:
        pass
    try:
        dt = parsedate_to_datetime(s)
        return (dt if dt.tzinfo is not None else dt.replace(tzinfo=timezone.utc)).astimezone(timezone.utc)
    except (TypeError, ValueError):
        return None


def _strip_html(text: str) -> str:
    if not text:
        return ""
    if "<" in text and ">" in text:
        return BeautifulSoup(text, "html.parser").get_text(" ", strip=True)
    return str(text).strip()


def _local_tag(tag: str) -> str:
    return tag.split("}", 1)[-1] if "}" in tag else tag


def classify_signal(text: str) -> str:
    """Classify news text into one of 6 injury/fitness signal levels (or 'INFO')."""
    if not text:
        return "INFO"
    for label, pattern in SIGNAL_RULES:
        if pattern.search(text):
            return label
    return "INFO"


def classify_tier(source: str, text: str, score: int | None = None, via_rss: bool = False) -> int:
    """Assign Tier 1 (high reliability) or Tier 2 (secondary/community)."""
    if source in ("premier_injuries", "bbc_sport"):
        return 1
    if source == "reddit":
        if TIER1_JOURNALISTS_RE.search(text or ""):
            return 1
        if via_rss:
            return 2
        return 2 if (score is None or score >= REDDIT_MIN_SCORE_TIER2) else 3
    if source in ("guardian", "sky_sports", "ffs"):
        return 1 if TIER1_JOURNALISTS_RE.search(text or "") else 2
    return 2


def compute_conflict_with_fpl(
    signal: str,
    news_time: datetime | None,
    fpl_player: dict[str, Any],
) -> bool:
    """Return True when fresh news contradicts the player's current FPL API flag."""
    if signal not in ("RULED_OUT", "MAJOR_DOUBT", "FULL_TRAINING", "CONFIRMED_FIT"):
        return False

    fpl_added = _parse_datetime_utc(fpl_player.get("news_added"))
    if news_time is not None and fpl_added is not None and news_time <= fpl_added:
        return False

    status = str(fpl_player.get("status") or "a").lower()
    chance = fpl_player.get("chance_of_playing_next_round")
    is_flagged = status in ("i", "d", "s", "u") or (chance is not None and int(chance) < 100)
    is_healthy = status == "a" and (chance is None or int(chance) == 100)

    if is_flagged and signal in ("FULL_TRAINING", "CONFIRMED_FIT"):
        return True
    if is_healthy and signal in ("RULED_OUT", "MAJOR_DOUBT"):
        return True
    return False


class PlayerResolver:
    """Context-aware player entity resolver preventing ambiguous-name misattribution."""

    def __init__(self, elements: list[dict[str, Any]], teams: list[dict[str, Any]]) -> None:
        self.players_by_id: dict[int, dict[str, Any]] = {}
        self.teams_by_id: dict[int, dict[str, Any]] = {int(t["id"]): t for t in teams if "id" in t}
        self._exact_index: dict[str, list[int]] = {}
        self._last_name_index: dict[str, list[int]] = {}
        self._multi_word_keys: list[str] = []

        for el in elements:
            pid = int(el["id"])
            self.players_by_id[pid] = el
            first = _normalize(el.get("first_name", ""))
            second = _normalize(el.get("second_name", ""))
            web = _normalize(el.get("web_name", ""))
            full = f"{first} {second}".strip()

            for key in {full, web}:
                if len(key) >= 3:
                    self._exact_index.setdefault(key, []).append(pid)
            if second and len(second) >= 4:
                self._last_name_index.setdefault(second, []).append(pid)

        self._multi_word_keys = sorted(
            [k for k in self._exact_index if " " in k],
            key=len,
            reverse=True,
        )

    def _detect_clubs(self, text_norm: str, club_hint: str = "") -> set[int]:
        combined = f"{_normalize(club_hint)} {text_norm}".strip()
        matched_tids: set[int] = set()
        for tid, team in self.teams_by_id.items():
            t_name = _normalize(team.get("name", ""))
            t_short = _normalize(team.get("short_name", ""))
            hints = set(CLUB_CONTEXT_HINTS.get(t_name, []))
            hints.add(t_name)
            if t_short:
                hints.add(t_short)
            for h in hints:
                hn = _normalize(h)
                if not hn:
                    continue
                if len(hn) <= 3:
                    if _normalize(club_hint) == hn:
                        matched_tids.add(tid)
                elif re.search(rf"\b{re.escape(hn)}\b", combined):
                    matched_tids.add(tid)
        return matched_tids

    def resolve_name(self, name: str, context_text: str = "", club_hint: str = "") -> dict[str, Any] | None:
        """Resolve an explicit player name (e.g. from Premier Injuries) with club/manager guard."""
        n = _normalize(name)
        if not n:
            return None
        n_alias = _normalize(PLAYER_ALIASES.get(n, n))

        candidates = list(dict.fromkeys(self._exact_index.get(n_alias, []) or self._exact_index.get(n, [])))
        if " " not in n_alias:
            for pid in self._last_name_index.get(n_alias, []):
                if pid not in candidates:
                    candidates.append(pid)
        if not candidates:
            # Try matching last token if full name has extra middle name
            parts = n_alias.split()
            if len(parts) >= 2:
                pair = f"{parts[0]} {parts[-1]}"
                candidates = list(dict.fromkeys(self._exact_index.get(pair, [])))
                if not candidates and len(parts[-1]) >= 4:
                    candidates = list(dict.fromkeys(self._last_name_index.get(parts[-1], [])))

        if not candidates:
            return None

        is_ambiguous = len(candidates) > 1 or n_alias in AMBIGUOUS_TOKENS or (
            " " not in n_alias and any(tok in AMBIGUOUS_TOKENS for tok in n_alias.split())
        )
        if not is_ambiguous:
            return self.players_by_id[candidates[0]]

        matched_tids = self._detect_clubs(_normalize(context_text), club_hint=club_hint)
        if not matched_tids:
            return None
        filtered = [pid for pid in candidates if int(self.players_by_id[pid].get("team", 0)) in matched_tids]
        if len(filtered) == 1:
            return self.players_by_id[filtered[0]]
        return None

    def find_mentions(
        self,
        text: str,
        club_hint: str = "",
        strict_club_match: bool = False,
    ) -> list[dict[str, Any]]:
        """Find unambiguous FPL player mentions inside free-form news/headline text."""
        norm_text = _normalize(text)
        if not norm_text:
            return []
        matched_tids = self._detect_clubs(norm_text, club_hint=club_hint)
        found_ids: list[int] = []
        seen: set[int] = set()

        def _try_add(candidate_ids: list[int], token: str, single_word: bool = False) -> None:
            unique = list(dict.fromkeys(candidate_ids))
            if not unique:
                return
            ambig = len(unique) > 1 or token in AMBIGUOUS_TOKENS
            if ambig:
                if not matched_tids:
                    return
                unique = [pid for pid in unique if int(self.players_by_id[pid].get("team", 0)) in matched_tids]
                if len(unique) != 1:
                    return
            elif single_word and (matched_tids or strict_club_match):
                # Guard against single-word false positives when the article mentions a different club
                # (e.g. N.Williams [NFO] matched to a Spurs-only headline).
                if not matched_tids:
                    return
                unique = [pid for pid in unique if int(self.players_by_id[pid].get("team", 0)) in matched_tids]
                if len(unique) != 1:
                    return
            pid = unique[0]
            if pid not in seen:
                seen.add(pid)
                found_ids.append(pid)

        # 1. Nicknames / aliases
        for alias, target in PLAYER_ALIASES.items():
            if re.search(rf"\b{re.escape(alias)}\b", norm_text):
                _try_add(self._exact_index.get(_normalize(target), []), alias, single_word=(" " not in alias))

        # 2. Multi-word exact names
        for key in self._multi_word_keys:
            if re.search(rf"\b{re.escape(key)}\b", norm_text):
                _try_add(self._exact_index[key], key, single_word=False)

        # 3. Single-word web_name / last name tokens (min length 4)
        tokens = set(norm_text.split())
        for tok in sorted(tokens):
            if len(tok) < 4:
                continue
            if tok in self._exact_index:
                _try_add(self._exact_index[tok], tok, single_word=True)
            elif tok in self._last_name_index:
                _try_add(self._last_name_index[tok], tok, single_word=True)

        return [self.players_by_id[pid] for pid in found_ids]


def fetch_fpl_baseline(sess: requests.Session, timeout: int = DEFAULT_TIMEOUT) -> tuple[dict[str, Any], dict[str, Any]]:
    """Adapter 1: Fetch FPL bootstrap-static baseline."""
    try:
        resp = sess.get(FPL_BOOTSTRAP_URL, headers={"User-Agent": BROWSER_USER_AGENT}, timeout=timeout)
        resp.raise_for_status()
        boot = resp.json()
        elements = [
            {
                "id": int(el["id"]),
                "web_name": el.get("web_name", ""),
                "first_name": el.get("first_name", ""),
                "second_name": el.get("second_name", ""),
                "team": int(el.get("team", 0) or 0),
                "status": el.get("status", "a"),
                "chance_of_playing_next_round": el.get("chance_of_playing_next_round"),
                "news": el.get("news", ""),
                "news_added": el.get("news_added"),
            }
            for el in (boot.get("elements") or [])
        ]
        baseline = {
            "events": boot.get("events") or [],
            "teams": boot.get("teams") or [],
            "elements": elements,
        }
        return baseline, {"ok": True, "players": len(elements)}
    except Exception as exc:
        return {"events": [], "teams": [], "elements": []}, {"ok": False, "error": type(exc).__name__}


def _parse_reddit_rss(xml_text: str, now_utc: datetime) -> list[dict[str, Any]]:
    items: list[dict[str, Any]] = []
    root = ET.fromstring(xml_text)
    cutoff = now_utc - timedelta(hours=REDDIT_MAX_AGE_HOURS)
    for entry in root.iter():
        if _local_tag(entry.tag) != "entry":
            continue
        title = ""
        content = ""
        link = ""
        updated_str = ""
        for child in entry:
            tag = _local_tag(child.tag)
            if tag == "title":
                title = child.text or ""
            elif tag in ("content", "summary"):
                content = _strip_html(child.text or "")
            elif tag == "link":
                link = child.attrib.get("href", "") or link
            elif tag in ("updated", "published"):
                updated_str = child.text or updated_str
        dt = _parse_datetime_utc(updated_str)
        if dt is not None and dt < cutoff:
            continue
        combined = f"{title} {content}".strip()
        if not INJURY_KEYWORDS_RE.search(combined):
            continue
        items.append(
            {
                "source": "reddit",
                "via_rss": True,
                "title": title.strip(),
                "text": combined[:800],
                "url": link,
                "published_at_utc": dt.isoformat() if dt else now_utc.isoformat(),
                "score": None,
            }
        )
    return items


def _parse_reddit_json(payload: dict[str, Any], now_utc: datetime) -> list[dict[str, Any]]:
    items: list[dict[str, Any]] = []
    cutoff = now_utc - timedelta(hours=REDDIT_MAX_AGE_HOURS)
    children = (payload.get("data") or {}).get("children") or []
    for ch in children:
        data = ch.get("data") if isinstance(ch, dict) else None
        if not isinstance(data, dict):
            continue
        created = _parse_datetime_utc(data.get("created_utc"))
        if created is not None and created < cutoff:
            continue
        title = str(data.get("title") or "").strip()
        selftext = str(data.get("selftext") or "").strip()
        combined = f"{title} {selftext}".strip()
        if not INJURY_KEYWORDS_RE.search(combined):
            continue
        permalink = str(data.get("permalink") or "")
        url = f"https://www.reddit.com{permalink}" if permalink.startswith("/") else str(data.get("url") or "")
        items.append(
            {
                "source": "reddit",
                "via_rss": False,
                "title": title,
                "text": combined[:800],
                "url": url,
                "published_at_utc": created.isoformat() if created else now_utc.isoformat(),
                "score": int(data.get("score") or 0),
            }
        )
    return items


def _get_reddit_oauth_token(sess: requests.Session, client_id: str, client_secret: str, timeout: int) -> str | None:
    try:
        resp = sess.post(
            REDDIT_TOKEN_URL,
            auth=(client_id, client_secret),
            data={"grant_type": "client_credentials"},
            headers={"User-Agent": CUSTOM_USER_AGENT},
            timeout=timeout,
        )
        if resp.status_code == 200:
            return str(resp.json().get("access_token") or "") or None
    except Exception:
        return None
    return None


def fetch_reddit_fantasypl(
    sess: requests.Session,
    now_utc: datetime,
    timeout: int = DEFAULT_TIMEOUT,
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """Adapter 2: r/FantasyPL OAuth/JSON with automatic RSS fallback on 403/429."""
    client_id = os.environ.get("REDDIT_CLIENT_ID", "").strip()
    client_secret = os.environ.get("REDDIT_CLIENT_SECRET", "").strip()

    # 1. Try OAuth if secrets are provided
    if client_id and client_secret:
        token = _get_reddit_oauth_token(sess, client_id, client_secret, timeout=timeout)
        if token:
            try:
                resp = sess.get(
                    REDDIT_OAUTH_URL,
                    headers={"Authorization": f"bearer {token}", "User-Agent": CUSTOM_USER_AGENT},
                    timeout=timeout,
                )
                if resp.status_code == 200:
                    items = _parse_reddit_json(resp.json(), now_utc)
                    return items, {"ok": True, "mode": "oauth", "status": 200, "count": len(items)}
            except Exception:
                pass

    # 2. Try public JSON feed with custom User-Agent
    json_status: int | None = None
    try:
        resp = sess.get(
            REDDIT_JSON_URL,
            headers={"User-Agent": CUSTOM_USER_AGENT, "Accept": "application/json"},
            timeout=timeout,
        )
        json_status = resp.status_code
        if resp.status_code == 200:
            items = _parse_reddit_json(resp.json(), now_utc)
            return items, {"ok": True, "mode": "json", "status": 200, "count": len(items)}
        if resp.status_code not in (403, 429):
            # Non-block error still attempts RSS fallback below
            pass
    except Exception:
        json_status = None

    # 3. Fallback automatically to Atom RSS feed (handles HTTP 403/429 on cloud IPs)
    try:
        rss_resp = sess.get(
            REDDIT_RSS_URL,
            headers={"User-Agent": CUSTOM_USER_AGENT, "Accept": "application/atom+xml,application/xml,text/xml"},
            timeout=timeout,
        )
        if rss_resp.status_code == 200:
            items = _parse_reddit_rss(rss_resp.text, now_utc)
            return items, {
                "ok": True,
                "mode": "rss_fallback",
                "json_status": json_status,
                "status": 200,
                "count": len(items),
            }
        return [], {
            "ok": False,
            "mode": "rss_fallback_failed",
            "json_status": json_status,
            "status": rss_resp.status_code,
            "error": f"HTTP {rss_resp.status_code}",
        }
    except Exception as exc:
        return [], {
            "ok": False,
            "mode": "rss_fallback_failed",
            "json_status": json_status,
            "error": type(exc).__name__,
        }


def fetch_premier_injuries(
    sess: requests.Session,
    now_utc: datetime,
    timeout: int = DEFAULT_TIMEOUT,
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """Adapter 3: Scrape Premier Injuries table with BeautifulSoup."""
    try:
        resp = sess.get(
            PREMIER_INJURIES_URL,
            headers={"User-Agent": BROWSER_USER_AGENT, "Accept": "text/html"},
            timeout=timeout,
        )
        if resp.status_code != 200:
            return [], {"ok": False, "status": resp.status_code, "error": f"HTTP {resp.status_code}"}

        soup = BeautifulSoup(resp.text, "html.parser")
        items: list[dict[str, Any]] = []
        current_club = ""

        for row in soup.find_all("tr"):
            classes = " ".join(row.get("class") or []).lower()
            # Club header row
            if "heading" in classes or (row.find("th") and len(row.find_all("td")) == 0):
                hdr = row.get_text(" ", strip=True)
                hdr = re.sub(r"\s*(?:\(\s*\d+\s*\)|\d+)\s*$", "", hdr).strip()
                if hdr and "player" not in hdr.lower():
                    current_club = hdr
                continue

            cells = row.find_all("td")
            if len(cells) < 4:
                continue

            def _cell_text(idx: int) -> str:
                if idx >= len(cells):
                    return ""
                txt = cells[idx].get_text(" ", strip=True)
                return re.sub(r"\s+", " ", txt).strip()

            player_name = re.sub(r"^Player\s+", "", _cell_text(0), flags=re.IGNORECASE).strip()
            reason = _cell_text(1)
            further_detail = _cell_text(2)
            potential_return = _cell_text(3)
            condition = _cell_text(4) if len(cells) > 4 else ""
            status_cell = _cell_text(5) if len(cells) > 5 else ""

            if not player_name or player_name.lower() in ("player", "no current injuries"):
                continue

            combined = " ".join(p for p in (reason, further_detail, condition, status_cell) if p)
            items.append(
                {
                    "source": "premier_injuries",
                    "club": current_club,
                    "player_name": player_name,
                    "reason": reason,
                    "further_detail": further_detail,
                    "condition": condition or status_cell,
                    "potential_return": potential_return,
                    "text": combined[:800],
                    "url": PREMIER_INJURIES_URL,
                    "published_at_utc": now_utc.isoformat(),
                    "score": None,
                }
            )
        return items, {"ok": True, "status": 200, "count": len(items)}
    except Exception as exc:
        return [], {"ok": False, "error": type(exc).__name__}


def _parse_rss_items(source: str, xml_text: str, now_utc: datetime) -> list[dict[str, Any]]:
    items: list[dict[str, Any]] = []
    root = ET.fromstring(xml_text)
    cutoff = now_utc - timedelta(hours=RSS_MAX_AGE_HOURS)
    for node in root.iter():
        tag = _local_tag(node.tag)
        if tag not in ("item", "entry"):
            continue
        title = ""
        desc = ""
        link = ""
        pub_str = ""
        for child in node:
            ctag = _local_tag(child.tag)
            if ctag == "title":
                title = child.text or ""
            elif ctag in ("description", "summary", "content"):
                desc = _strip_html(child.text or "")
            elif ctag == "link":
                link = child.attrib.get("href") or (child.text or "") or link
            elif ctag in ("pubDate", "updated", "published"):
                pub_str = child.text or pub_str
        dt = _parse_datetime_utc(pub_str)
        if dt is not None and dt < cutoff:
            continue
        combined = f"{title} {desc}".strip()
        if not INJURY_KEYWORDS_RE.search(combined):
            continue
        items.append(
            {
                "source": source,
                "via_rss": True,
                "title": title.strip(),
                "text": combined[:800],
                "url": link.strip(),
                "published_at_utc": dt.isoformat() if dt else now_utc.isoformat(),
                "score": None,
            }
        )
    return items


def fetch_pl_rss_feeds(
    sess: requests.Session,
    now_utc: datetime,
    timeout: int = DEFAULT_TIMEOUT,
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """Adapter 4: Premier League news RSS feeds (BBC, Guardian, Sky, FFS)."""
    all_items: list[dict[str, Any]] = []
    feed_status: dict[str, Any] = {}
    any_ok = False
    for source_name, url in RSS_FEEDS:
        try:
            resp = sess.get(
                url,
                headers={"User-Agent": BROWSER_USER_AGENT, "Accept": "application/rss+xml,application/xml,text/xml"},
                timeout=timeout,
            )
            if resp.status_code == 200:
                parsed = _parse_rss_items(source_name, resp.text, now_utc)
                all_items.extend(parsed)
                feed_status[source_name] = {"ok": True, "count": len(parsed)}
                any_ok = True
            else:
                feed_status[source_name] = {"ok": False, "status": resp.status_code}
        except Exception as exc:
            feed_status[source_name] = {"ok": False, "error": type(exc).__name__}
    return all_items, {"ok": any_ok, "count": len(all_items), "feeds": feed_status}


def build_news_payload(
    baseline: dict[str, Any],
    raw_items: list[dict[str, Any]],
    adapter_status: dict[str, Any],
    now_utc: datetime,
) -> dict[str, Any]:
    """Resolve entities, classify signals/tiers, detect FPL API conflicts, and hash content."""
    resolver = PlayerResolver(baseline.get("elements") or [], baseline.get("teams") or [])
    teams_by_id = {int(t["id"]): t.get("short_name", "") for t in (baseline.get("teams") or []) if "id" in t}
    resolved_items: list[dict[str, Any]] = []

    for raw in raw_items:
        source = raw.get("source", "")
        text = raw.get("text", "")
        club_hint = raw.get("club", "")
        pub_dt = _parse_datetime_utc(raw.get("published_at_utc"))
        signal = classify_signal(text)
        tier = classify_tier(source, text, score=raw.get("score"), via_rss=bool(raw.get("via_rss")))

        if source == "premier_injuries":
            p = resolver.resolve_name(raw.get("player_name", ""), context_text=text, club_hint=club_hint)
            matched_players = [p] if p else []
        else:
            matched_players = resolver.find_mentions(
                text,
                club_hint=club_hint,
                strict_club_match=(source == "bbc_sport"),
            )

        if matched_players:
            for p in matched_players:
                conflict = compute_conflict_with_fpl(signal, pub_dt, p)
                resolved_items.append(
                    {
                        "source": source,
                        "tier": tier,
                        "signal": signal,
                        "element_id": int(p["id"]),
                        "web_name": p.get("web_name", ""),
                        "team_short": teams_by_id.get(int(p.get("team", 0)), ""),
                        "fpl_status": p.get("status", "a"),
                        "fpl_chance": p.get("chance_of_playing_next_round"),
                        "fpl_news": p.get("news", ""),
                        "conflict_with_fpl_api": conflict,
                        "title": raw.get("title") or raw.get("player_name", ""),
                        "reason": raw.get("reason", ""),
                        "further_detail": raw.get("further_detail", ""),
                        "condition": raw.get("condition", ""),
                        "potential_return": raw.get("potential_return", ""),
                        "url": raw.get("url", ""),
                        "published_at_utc": raw.get("published_at_utc"),
                        "score": raw.get("score"),
                    }
                )
        elif source == "premier_injuries":
            resolved_items.append(
                {
                    "source": source,
                    "tier": tier,
                    "signal": signal,
                    "element_id": None,
                    "web_name": raw.get("player_name", ""),
                    "team_short": club_hint,
                    "conflict_with_fpl_api": False,
                    "title": raw.get("player_name", ""),
                    "reason": raw.get("reason", ""),
                    "further_detail": raw.get("further_detail", ""),
                    "condition": raw.get("condition", ""),
                    "potential_return": raw.get("potential_return", ""),
                    "url": raw.get("url", ""),
                    "published_at_utc": raw.get("published_at_utc"),
                    "score": raw.get("score"),
                }
            )

    # Sort deterministically for stable hashing: conflicts first, then Tier, then newest
    resolved_items.sort(
        key=lambda x: (
            not x.get("conflict_with_fpl_api", False),
            int(x.get("tier", 3)),
            str(x.get("source", "")),
            str(x.get("element_id") or 0),
            str(x.get("title", "")),
        )
    )

    conflicts_count = sum(1 for x in resolved_items if x.get("conflict_with_fpl_api"))
    hash_basis = {
        "items": [
            {
                "source": x["source"],
                "tier": x["tier"],
                "signal": x["signal"],
                "element_id": x["element_id"],
                "conflict_with_fpl_api": x["conflict_with_fpl_api"],
                "title": x["title"],
                "reason": x["reason"],
                "condition": x["condition"],
                "potential_return": x["potential_return"],
            }
            for x in resolved_items
        ]
    }
    content_hash = hashlib.sha256(
        json.dumps(hash_basis, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    ).hexdigest()

    return {
        "schema_version": 1,
        "generated_at_utc": now_utc.isoformat(),
        "content_hash": content_hash,
        "summary": {
            "total_items": len(resolved_items),
            "conflicts_count": conflicts_count,
            "tier1_count": sum(1 for x in resolved_items if x.get("tier") == 1),
            "tier2_count": sum(1 for x in resolved_items if x.get("tier") == 2),
        },
        "adapters": adapter_status,
        "sources_status": adapter_status,
        "items": resolved_items,
    }


def _find_next_gw_info(events: list[dict[str, Any]], now_utc: datetime) -> tuple[int | None, float | None]:
    ev = next((e for e in events if e.get("is_next")), None)
    if not ev or not ev.get("deadline_time"):
        return None, None
    deadline = _parse_datetime_utc(ev.get("deadline_time"))
    if deadline is None:
        return int(ev.get("id") or 0) or None, None
    mins = (deadline - now_utc).total_seconds() / 60.0
    return int(ev.get("id") or 0) or None, mins


def should_run_smart_poll(events: list[dict[str, Any]], now_utc: datetime) -> tuple[bool, str]:
    """Poll fully within 36h of next GW deadline, or every 6h on normal days."""
    gw, mins = _find_next_gw_info(events, now_utc)
    if mins is not None and 0.0 <= mins <= SMART_POLL_DEADLINE_HOURS * 60.0:
        return True, f"within_36h_of_gw{gw}_deadline"
    if now_utc.hour % 6 == 0 and now_utc.minute < 30:
        return True, "scheduled_6h_poll"
    return False, "outside_poll_window"


def _save_json_atomic(path: Path, payload: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.replace(path)


def _save_gzip_json_atomic(path: Path, payload: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    with gzip.open(tmp, "wt", encoding="utf-8", compresslevel=6) as fh:
        json.dump(payload, fh, ensure_ascii=False, separators=(",", ":"))
    tmp.replace(path)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Fetch live FPL injury news from 4 independent adapters.")
    parser.add_argument("--out", type=Path, default=DEFAULT_OUT_PATH, help="Output JSON file path")
    parser.add_argument("--snapshot-dir", type=Path, default=DEFAULT_SNAPSHOT_DIR, help="Pre-deadline snapshot dir")
    parser.add_argument("--dry-run", action="store_true", help="Fetch and print summary without writing files")
    parser.add_argument("--force", action="store_true", help="Bypass smart polling window")
    args = parser.parse_args(argv)

    now_utc = datetime.now(timezone.utc)
    sess = requests.Session()

    baseline, fpl_status = fetch_fpl_baseline(sess)
    events = baseline.get("events") or []

    if not args.force and not args.dry_run:
        should_run, reason = should_run_smart_poll(events, now_utc)
        if not should_run:
            print(json.dumps({"action": "skipped", "reason": reason, "now_utc": now_utc.isoformat()}))
            return 0

    reddit_items, reddit_status = fetch_reddit_fantasypl(sess, now_utc)
    pi_items, pi_status = fetch_premier_injuries(sess, now_utc)
    rss_items, rss_status = fetch_pl_rss_feeds(sess, now_utc)

    raw_items = reddit_items + pi_items + rss_items
    adapter_status = {
        "fpl_api": fpl_status,
        "reddit": reddit_status,
        "premier_injuries": pi_status,
        "rss": rss_status,
    }
    payload = build_news_payload(baseline, raw_items, adapter_status, now_utc)

    summary_out = {
        "action": "dry_run" if args.dry_run else "evaluated",
        "content_hash": payload["content_hash"][:12],
        "summary": payload["summary"],
        "adapters": adapter_status,
    }

    if args.dry_run:
        print(json.dumps(summary_out, ensure_ascii=False))
        return 0

    # Content hash deduplication: write only if content actually changed
    prev_hash = None
    if args.out.exists():
        try:
            prev_hash = json.loads(args.out.read_text(encoding="utf-8")).get("content_hash")
        except (OSError, json.JSONDecodeError):
            prev_hash = None

    if prev_hash == payload["content_hash"]:
        summary_out["action"] = "unchanged"
    else:
        _save_json_atomic(args.out, payload)
        summary_out["action"] = "updated"

    # Pre-deadline snapshot copy (strictly before deadline: 10..120m)
    gw, mins_before = _find_next_gw_info(events, now_utc)
    if gw is not None and mins_before is not None and PRE_WINDOW_MIN <= mins_before <= PRE_WINDOW_MAX:
        snap_path = args.snapshot_dir / f"gw{gw}_news_pre.json.gz"
        snap_payload = {
            "metadata": {
                "schema_version": 1,
                "type": "pre_deadline_news",
                "gw": gw,
                "captured_at_utc": now_utc.isoformat(),
                "minutes_before_deadline": round(mins_before, 2),
                "leakage_free": True,
                "content_hash": payload["content_hash"],
            },
            "data": payload,
        }
        _save_gzip_json_atomic(snap_path, snap_payload)
        summary_out["news_snapshot"] = str(snap_path)

    print(json.dumps(summary_out, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
