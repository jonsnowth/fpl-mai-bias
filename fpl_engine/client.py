"""FPL Official API client with thread-safe memory + disk TTL caching."""

from __future__ import annotations

import csv
import io
import json
import os
import threading
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import requests

from .lru import LRUDict

BASE_URL = "https://fantasy.premierleague.com/api"
BANGKOK_TZ = timezone(timedelta(hours=7))

# FPL API politeness: at most this many requests in flight across all threads, and retries with
# exponential backoff on 429 / 5xx (the API returns 503 often around deadlines).
FPL_MAX_CONCURRENCY = int(os.environ.get("FPL_MAX_CONCURRENCY", "8"))
FPL_RETRIES = 3
FPL_BACKOFF_S = 0.6
FPL_BACKOFF_CAP_S = 8.0
_RETRY_STATUSES = {429, 500, 502, 503, 504}


class FPLAPIError(Exception):
    """Raised when an FPL API request fails."""

    def __init__(self, message: str, status_code: int = 502) -> None:
        super().__init__(message)
        self.status_code = status_code


class FPLNotFoundError(FPLAPIError):
    """Raised when an FPL Team ID or resource is not found (404)."""

    def __init__(self, message: str = "ไม่พบข้อมูลทีมหรือรหัส Team ID นี้ในระบบ FPL") -> None:
        super().__init__(message, status_code=404)


class FPLClient:
    """Thread-safe HTTP client for the official Fantasy Premier League API."""

    TTL_BOOTSTRAP = 900
    TTL_FIXTURES = 900
    TTL_ENTRY = 300
    TTL_ELEMENT_SUMMARY = 1800

    def __init__(self, cache_dir: str | Path | None = None) -> None:
        root = Path(cache_dir) if cache_dir else Path(__file__).resolve().parent.parent / ".cache"
        self.cache_dir = root
        self.cache_dir.mkdir(parents=True, exist_ok=True)
        self._lock = threading.Lock()
        # Bounded LRU: entry/picks/history per manager + element summaries per player.
        self._mem_cache: LRUDict = LRUDict(max_entries=int(os.environ.get("CLIENT_CACHE_MAX_ENTRIES", "2000")))
        self._local = threading.local()
        self._sem = threading.BoundedSemaphore(FPL_MAX_CONCURRENCY)
        # Single-flight: concurrent misses on the same key wait for one upstream request.
        self._key_locks: dict[str, threading.Lock] = {}
        self._key_locks_guard = threading.Lock()

    def _get_session(self) -> requests.Session:
        session = getattr(self._local, "session", None)
        if session is None:
            session = requests.Session()
            session.headers.update(
                {
                    "User-Agent": (
                        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
                        "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
                    ),
                    "Accept": "application/json",
                }
            )
            self._local.session = session
        return session

    def _cache_path(self, key: str) -> Path:
        safe_key = key.replace("/", "_").replace("?", "_").replace(":", "_")
        return self.cache_dir / f"{safe_key}.json"

    def _fetch_json(self, endpoint: str, cache_key: str, ttl: int, force_refresh: bool = False) -> Any:
        now = time.time()
        if not force_refresh:
            with self._lock:
                if cache_key in self._mem_cache:
                    ts, payload = self._mem_cache[cache_key]
                    if now - ts < ttl:
                        return payload

            disk_path = self._cache_path(cache_key)
            if disk_path.exists():
                try:
                    mtime = disk_path.stat().st_mtime
                    if now - mtime < ttl:
                        payload = json.loads(disk_path.read_text(encoding="utf-8"))
                        with self._lock:
                            self._mem_cache[cache_key] = (mtime, payload)
                        return payload
                except (OSError, json.JSONDecodeError):
                    pass

        with self._key_locks_guard:
            key_lock = self._key_locks.setdefault(cache_key, threading.Lock())
        with key_lock:
            if not force_refresh:
                with self._lock:
                    hit = self._mem_cache.get(cache_key)
                if hit and time.time() - hit[0] < ttl:
                    return hit[1]  # another thread fetched it while we waited
            return self._fetch_upstream(endpoint, cache_key)

    def _stale_disk(self, cache_key: str) -> Any:
        disk_path = self._cache_path(cache_key)
        if disk_path.exists():
            try:
                return json.loads(disk_path.read_text(encoding="utf-8"))
            except (OSError, json.JSONDecodeError):
                return None
        return None

    def _fetch_upstream(self, endpoint: str, cache_key: str) -> Any:
        url = f"{BASE_URL}/{endpoint.lstrip('/')}"
        resp = None
        last_exc: Exception | None = None
        for attempt in range(FPL_RETRIES + 1):
            try:
                with self._sem:
                    resp = self._get_session().get(url, timeout=20)
                last_exc = None
            except requests.RequestException as exc:
                resp, last_exc = None, exc
            if resp is not None and resp.status_code not in _RETRY_STATUSES:
                break
            if attempt < FPL_RETRIES:
                delay = min(FPL_BACKOFF_CAP_S, FPL_BACKOFF_S * (2**attempt))
                if resp is not None and resp.status_code == 429:
                    try:
                        delay = min(FPL_BACKOFF_CAP_S, max(delay, float(resp.headers.get("Retry-After", 0))))
                    except ValueError:
                        pass
                time.sleep(delay)

        if resp is None or resp.status_code in _RETRY_STATUSES:
            # Serve stale disk cache rather than failing during FPL outages / deadline rush
            stale = self._stale_disk(cache_key)
            if stale is not None:
                return stale
            if last_exc is not None:
                raise FPLAPIError(f"ไม่สามารถเชื่อมต่อ FPL API ได้: {last_exc}", status_code=503) from last_exc
            raise FPLAPIError(
                f"FPL API ไม่ว่าง ({resp.status_code}) สำหรับ {endpoint} ลองใหม่อีกครั้งในไม่กี่นาที",
                status_code=503,
            )

        if resp.status_code == 404:
            raise FPLNotFoundError()
        if resp.status_code >= 400:
            raise FPLAPIError(
                f"FPL API ตอบกลับสถานะผิดพลาด ({resp.status_code}) สำหรับ {endpoint}",
                status_code=502,
            )

        try:
            payload = resp.json()
        except ValueError as exc:
            raise FPLAPIError(f"ข้อมูล JSON จาก FPL API ไม่ถูกต้อง ({endpoint})", status_code=502) from exc

        now = time.time()
        with self._lock:
            self._mem_cache[cache_key] = (now, payload)
        try:
            self._cache_path(cache_key).write_text(
                json.dumps(payload, ensure_ascii=False), encoding="utf-8"
            )
        except OSError:
            pass

        return payload

    def get_bootstrap(self, force_refresh: bool = False) -> dict[str, Any]:
        return self._fetch_json("bootstrap-static/", "bootstrap_static", self.TTL_BOOTSTRAP, force_refresh)

    def get_fixtures(self, force_refresh: bool = False) -> list[dict[str, Any]]:
        return self._fetch_json("fixtures/", "fixtures", self.TTL_FIXTURES, force_refresh)

    def get_entry(self, team_id: int, force_refresh: bool = False) -> dict[str, Any]:
        return self._fetch_json(f"entry/{team_id}/", f"entry_{team_id}", self.TTL_ENTRY, force_refresh)

    def get_entry_history(self, team_id: int, force_refresh: bool = False) -> dict[str, Any]:
        return self._fetch_json(
            f"entry/{team_id}/history/", f"entry_{team_id}_history", self.TTL_ENTRY, force_refresh
        )

    def get_entry_transfers(self, team_id: int, force_refresh: bool = False) -> list[dict[str, Any]]:
        return self._fetch_json(
            f"entry/{team_id}/transfers/", f"entry_{team_id}_transfers", self.TTL_ENTRY, force_refresh
        )

    def get_entry_picks(self, team_id: int, gw: int, force_refresh: bool = False) -> dict[str, Any]:
        return self._fetch_json(
            f"entry/{team_id}/event/{gw}/picks/",
            f"entry_{team_id}_picks_{gw}",
            self.TTL_ENTRY,
            force_refresh,
        )

    def get_event_live(self, gw: int, finished: bool = False, force_refresh: bool = False) -> dict[str, Any]:
        """Per-player stats for one GW. Finished GWs never change, so they are cached for a day."""
        ttl = 86400 if finished else 120
        return self._fetch_json(f"event/{gw}/live/", f"event_{gw}_live", ttl, force_refresh)

    def get_element_summary(self, element_id: int, force_refresh: bool = False) -> dict[str, Any]:
        return self._fetch_json(
            f"element-summary/{element_id}/",
            f"element_summary_{element_id}",
            self.TTL_ELEMENT_SUMMARY,
            force_refresh,
        )

    def get_element_summaries_bulk(
        self, element_ids: list[int], max_workers: int = 10
    ) -> dict[int, dict[str, Any]]:
        """Fetch element summaries concurrently for a list of element IDs."""
        unique_ids = list(dict.fromkeys(int(eid) for eid in element_ids if eid))
        results: dict[int, dict[str, Any]] = {}
        if not unique_ids:
            return results

        with ThreadPoolExecutor(max_workers=max_workers) as pool:
            future_map = {pool.submit(self.get_element_summary, eid): eid for eid in unique_ids}
            for fut in as_completed(future_map):
                eid = future_map[fut]
                try:
                    results[eid] = fut.result()
                except FPLAPIError:
                    results[eid] = {"history": [], "fixtures": []}
        return results

    def get_clubelo_ratings(self) -> dict[str, float]:
        """Fetch today's English Premier League Elo ratings from ClubElo (free, no key)."""
        today_str = datetime.now(timezone.utc).strftime("%Y-%m-%d")
        cache_key = f"clubelo_{today_str}"
        ttl = 21600  # 6 hours
        now = time.time()
        with self._lock:
            if cache_key in self._mem_cache:
                ts, payload = self._mem_cache[cache_key]
                if now - ts < ttl:
                    return payload
        disk_path = self._cache_path(cache_key)
        if disk_path.exists() and (now - disk_path.stat().st_mtime < ttl):
            try:
                payload = json.loads(disk_path.read_text(encoding="utf-8"))
                with self._lock:
                    self._mem_cache[cache_key] = (now, payload)
                return payload
            except (OSError, json.JSONDecodeError):
                pass

        elo_map: dict[str, float] = {}
        try:
            resp = self._get_session().get(f"http://api.clubelo.com/{today_str}", timeout=4)
            if resp.status_code == 200 and resp.text:
                reader = csv.DictReader(io.StringIO(resp.text))
                for row in reader:
                    if row.get("Country") == "ENG" and str(row.get("Level")) == "1":
                        club = str(row.get("Club", "")).strip().lower()
                        if club and row.get("Elo"):
                            elo_map[club] = float(row["Elo"])
        except Exception:
            pass

        if elo_map:
            with self._lock:
                self._mem_cache[cache_key] = (now, elo_map)
            try:
                disk_path.write_text(json.dumps(elo_map), encoding="utf-8")
            except OSError:
                pass
        return elo_map

    def get_market_odds_epl(self) -> list[dict[str, Any]]:
        """Fetch live EPL match odds from The Odds API if ODDS_API_KEY env var is configured."""
        api_key = os.environ.get("ODDS_API_KEY", "").strip()
        if not api_key:
            return []

    def get_ffs_team_news(self) -> dict[str, str]:
        """Fetch latest club injury & team news summaries from Fantasy Football Scout (1h cache)."""
        cache_key = "ffs_team_news"
        ttl = 3600
        now = time.time()
        with self._lock:
            if cache_key in self._mem_cache:
                ts, payload = self._mem_cache[cache_key]
                if now - ts < ttl:
                    return payload
        disk_path = self._cache_path(cache_key)
        if disk_path.exists() and (now - disk_path.stat().st_mtime < ttl):
            try:
                payload = json.loads(disk_path.read_text(encoding="utf-8"))
                with self._lock:
                    self._mem_cache[cache_key] = (now, payload)
                return payload
            except (OSError, json.JSONDecodeError):
                pass

        news_by_club: dict[str, str] = {}
        try:
            from bs4 import BeautifulSoup
            resp = self._get_session().get("https://www.fantasyfootballscout.co.uk/team-news", timeout=10)
            if resp.status_code == 200 and resp.text:
                soup = BeautifulSoup(resp.text, "html.parser")
                box = soup.select_one(".ffs-team-news") or soup
                for h2 in box.find_all("h2"):
                    club = h2.get_text(" ", strip=True).lower()
                    if not club:
                        continue
                    card = h2.parent.parent.parent if (h2.parent and h2.parent.parent and h2.parent.parent.parent) else h2.parent
                    txt = card.get_text(" ", strip=True) if card else ""
                    if txt.lower().startswith(club):
                        txt = txt[len(club):].strip(" :-")
                    if txt:
                        news_by_club[club] = txt[:240]
        except Exception:
            pass

        if news_by_club:
            with self._lock:
                self._mem_cache[cache_key] = (now, news_by_club)
            try:
                disk_path.write_text(json.dumps(news_by_club, ensure_ascii=False), encoding="utf-8")
            except OSError:
                pass
        return news_by_club

    def get_understat_epl_players(self) -> dict[str, dict[str, float]]:
        """Fetch EPL player shots & minutes from Understat (6h cache)."""
        cache_key = "understat_epl_players"
        ttl = 21600
        now = time.time()
        with self._lock:
            if cache_key in self._mem_cache:
                ts, payload = self._mem_cache[cache_key]
                if now - ts < ttl:
                    return payload
        disk_path = self._cache_path(cache_key)
        if disk_path.exists() and (now - disk_path.stat().st_mtime < ttl):
            try:
                payload = json.loads(disk_path.read_text(encoding="utf-8"))
                with self._lock:
                    self._mem_cache[cache_key] = (now, payload)
                return payload
            except (OSError, json.JSONDecodeError):
                pass

        result: dict[str, dict[str, float]] = {}
        try:
            import re
            resp = self._get_session().get("https://understat.com/league/EPL", timeout=10)
            if resp.status_code == 200 and resp.text:
                m = re.search(r"playersData\s*=\s*JSON\.parse\('([^']+)'\)", resp.text)
                if m:
                    raw_json = m.group(1).encode("utf-8").decode("unicode_escape")
                    rows = json.loads(raw_json)
                    for r in rows:
                        name = str(r.get("player_name", "")).strip().lower()
                        if not name:
                            continue
                        shots = float(r.get("shots", 0) or 0)
                        games = max(1.0, float(r.get("games", 0) or 0))
                        mins = float(r.get("time", 0) or 0)
                        result[name] = {
                            "shots": shots,
                            "shots_pg": round(shots / games, 2),
                            "shots_p90": round(shots / max(1.0, mins / 90.0), 2) if mins > 0 else 0.0,
                        }
        except Exception:
            pass

        if result:
            with self._lock:
                self._mem_cache[cache_key] = (now, result)
            try:
                disk_path.write_text(json.dumps(result, ensure_ascii=False), encoding="utf-8")
            except OSError:
                pass
        return result

    def get_bbc_injury_news(self) -> list[dict[str, Any]]:
        """Fetch real-time Premier League & injury news from BBC Sport RSS (15m cache)."""
        cache_key = "bbc_injury_news"
        ttl = 900
        now = time.time()
        with self._lock:
            if cache_key in self._mem_cache:
                ts, payload = self._mem_cache[cache_key]
                if now - ts < ttl:
                    return payload

        items: list[dict[str, Any]] = []
        try:
            import re
            import xml.etree.ElementTree as ET
            resp = self._get_session().get("https://feeds.bbci.co.uk/sport/football/premier-league/rss.xml", timeout=10)
            if resp.status_code == 200 and resp.text:
                root = ET.fromstring(resp.text)
                inj_re = re.compile(r"injur|doubt|fit|ruled out|suspend|ban|return|hamstring|knee|ankle|knock|illness|surgery|team news", re.I)
                for item in root.findall("./channel/item")[:25]:
                    title = (item.findtext("title") or "").strip()
                    desc = (item.findtext("description") or "").strip()
                    link = (item.findtext("link") or "").strip()
                    pub = (item.findtext("pubDate") or "").strip()
                    if not title:
                        continue
                    is_inj = bool(inj_re.search(f"{title} {desc}"))
                    items.append({
                        "title": title,
                        "summary": desc[:220],
                        "link": link,
                        "pub_date": pub,
                        "is_injury": is_inj,
                    })
                items.sort(key=lambda x: (0 if x["is_injury"] else 1))
                items = items[:12]
        except Exception:
            pass

        if items:
            with self._lock:
                self._mem_cache[cache_key] = (now, items)
        return items
        cache_key = "the_odds_api_epl"
        ttl = 21600
        now = time.time()
        with self._lock:
            if cache_key in self._mem_cache:
                ts, payload = self._mem_cache[cache_key]
                if now - ts < ttl:
                    return payload
        try:
            url = (
                "https://api.the-odds-api.com/v4/sports/soccer_epl/odds/"
                f"?apiKey={api_key}&regions=uk&markets=h2h,totals&oddsFormat=decimal"
            )
            resp = self._get_session().get(url, timeout=10)
            if resp.status_code == 200:
                data = resp.json()
                with self._lock:
                    self._mem_cache[cache_key] = (now, data)
                return data
        except Exception:
            pass
        return []

    def get_ffs_team_news(self) -> dict[str, str]:
        """Fetch latest club injury & team news summaries from Fantasy Football Scout (1h cache)."""
        cache_key = "ffs_team_news"
        ttl = 3600
        now = time.time()
        with self._lock:
            if cache_key in self._mem_cache:
                ts, payload = self._mem_cache[cache_key]
                if now - ts < ttl:
                    return payload
        disk_path = self._cache_path(cache_key)
        if disk_path.exists() and (now - disk_path.stat().st_mtime < ttl):
            try:
                payload = json.loads(disk_path.read_text(encoding="utf-8"))
                with self._lock:
                    self._mem_cache[cache_key] = (now, payload)
                return payload
            except (OSError, json.JSONDecodeError):
                pass

        news_by_club: dict[str, str] = {}
        try:
            from bs4 import BeautifulSoup
            resp = self._get_session().get("https://www.fantasyfootballscout.co.uk/team-news", timeout=10)
            if resp.status_code == 200 and resp.text:
                soup = BeautifulSoup(resp.text, "html.parser")
                box = soup.select_one(".ffs-team-news") or soup
                for h2 in box.find_all("h2"):
                    club = h2.get_text(" ", strip=True).lower()
                    if not club:
                        continue
                    card = h2.parent.parent.parent if (h2.parent and h2.parent.parent and h2.parent.parent.parent) else h2.parent
                    txt = card.get_text(" ", strip=True) if card else ""
                    if txt.lower().startswith(club):
                        txt = txt[len(club):].strip(" :-")
                    if txt:
                        news_by_club[club] = txt[:240]
        except Exception:
            pass

        if news_by_club:
            with self._lock:
                self._mem_cache[cache_key] = (now, news_by_club)
            try:
                disk_path.write_text(json.dumps(news_by_club, ensure_ascii=False), encoding="utf-8")
            except OSError:
                pass
        return news_by_club

    def get_understat_epl_players(self) -> dict[str, dict[str, float]]:
        """Fetch EPL player shots & minutes from Understat (6h cache)."""
        cache_key = "understat_epl_players"
        ttl = 21600
        now = time.time()
        with self._lock:
            if cache_key in self._mem_cache:
                ts, payload = self._mem_cache[cache_key]
                if now - ts < ttl:
                    return payload
        disk_path = self._cache_path(cache_key)
        if disk_path.exists() and (now - disk_path.stat().st_mtime < ttl):
            try:
                payload = json.loads(disk_path.read_text(encoding="utf-8"))
                with self._lock:
                    self._mem_cache[cache_key] = (now, payload)
                return payload
            except (OSError, json.JSONDecodeError):
                pass

        result: dict[str, dict[str, float]] = {}
        try:
            import re
            resp = self._get_session().get("https://understat.com/league/EPL", timeout=10)
            if resp.status_code == 200 and resp.text:
                m = re.search(r"playersData\s*=\s*JSON\.parse\('([^']+)'\)", resp.text)
                if m:
                    raw_json = m.group(1).encode("utf-8").decode("unicode_escape")
                    rows = json.loads(raw_json)
                    for r in rows:
                        name = str(r.get("player_name", "")).strip().lower()
                        if not name:
                            continue
                        shots = float(r.get("shots", 0) or 0)
                        games = max(1.0, float(r.get("games", 0) or 0))
                        mins = float(r.get("time", 0) or 0)
                        result[name] = {
                            "shots": shots,
                            "shots_pg": round(shots / games, 2),
                            "shots_p90": round(shots / max(1.0, mins / 90.0), 2) if mins > 0 else 0.0,
                        }
        except Exception:
            pass

        if result:
            with self._lock:
                self._mem_cache[cache_key] = (now, result)
            try:
                disk_path.write_text(json.dumps(result, ensure_ascii=False), encoding="utf-8")
            except OSError:
                pass
        return result

    def get_bbc_injury_news(self) -> list[dict[str, Any]]:
        """Fetch real-time Premier League & injury news from BBC Sport RSS (15m cache)."""
        cache_key = "bbc_injury_news"
        ttl = 900
        now = time.time()
        with self._lock:
            if cache_key in self._mem_cache:
                ts, payload = self._mem_cache[cache_key]
                if now - ts < ttl:
                    return payload

        items: list[dict[str, Any]] = []
        try:
            import re
            import xml.etree.ElementTree as ET
            resp = self._get_session().get("https://feeds.bbci.co.uk/sport/football/premier-league/rss.xml", timeout=10)
            if resp.status_code == 200 and resp.text:
                root = ET.fromstring(resp.text)
                inj_re = re.compile(r"injur|doubt|fit|ruled out|suspend|ban|return|hamstring|knee|ankle|knock|illness|surgery|team news", re.I)
                for item in root.findall("./channel/item")[:25]:
                    title = (item.findtext("title") or "").strip()
                    desc = (item.findtext("description") or "").strip()
                    link = (item.findtext("link") or "").strip()
                    pub = (item.findtext("pubDate") or "").strip()
                    if not title:
                        continue
                    is_inj = bool(inj_re.search(f"{title} {desc}"))
                    items.append({
                        "title": title,
                        "summary": desc[:220],
                        "link": link,
                        "pub_date": pub,
                        "is_injury": is_inj,
                    })
                items.sort(key=lambda x: (0 if x["is_injury"] else 1))
                items = items[:12]
        except Exception:
            pass

        if items:
            with self._lock:
                self._mem_cache[cache_key] = (now, items)
        return items

        with ThreadPoolExecutor(max_workers=max_workers) as pool:
            future_map = {pool.submit(self.get_element_summary, eid): eid for eid in unique_ids}
            for fut in as_completed(future_map):
                eid = future_map[fut]
                try:
                    results[eid] = fut.result()
                except FPLAPIError:
                    results[eid] = {"history": [], "fixtures": []}
        return results

    def get_clubelo_ratings(self) -> dict[str, float]:
        """Fetch today's English Premier League Elo ratings from ClubElo (free, no key)."""
        today_str = datetime.now(timezone.utc).strftime("%Y-%m-%d")
        cache_key = f"clubelo_{today_str}"
        ttl = 21600  # 6 hours
        now = time.time()
        with self._lock:
            if cache_key in self._mem_cache:
                ts, payload = self._mem_cache[cache_key]
                if now - ts < ttl:
                    return payload
        disk_path = self._cache_path(cache_key)
        if disk_path.exists() and (now - disk_path.stat().st_mtime < ttl):
            try:
                payload = json.loads(disk_path.read_text(encoding="utf-8"))
                with self._lock:
                    self._mem_cache[cache_key] = (now, payload)
                return payload
            except (OSError, json.JSONDecodeError):
                pass

        elo_map: dict[str, float] = {}
        try:
            resp = self._get_session().get(f"http://api.clubelo.com/{today_str}", timeout=4)
            if resp.status_code == 200 and resp.text:
                reader = csv.DictReader(io.StringIO(resp.text))
                for row in reader:
                    if row.get("Country") == "ENG" and str(row.get("Level")) == "1":
                        club = str(row.get("Club", "")).strip().lower()
                        if club and row.get("Elo"):
                            elo_map[club] = float(row["Elo"])
        except Exception:
            pass

        if elo_map:
            with self._lock:
                self._mem_cache[cache_key] = (now, elo_map)
            try:
                disk_path.write_text(json.dumps(elo_map), encoding="utf-8")
            except OSError:
                pass
        return elo_map

    def get_market_odds_epl(self) -> list[dict[str, Any]]:
        """Fetch live EPL match odds from The Odds API if ODDS_API_KEY env var is configured."""
        api_key = os.environ.get("ODDS_API_KEY", "").strip()
        if not api_key:
            return []

    def get_ffs_team_news(self) -> dict[str, str]:
        """Fetch latest club injury & team news summaries from Fantasy Football Scout (1h cache)."""
        cache_key = "ffs_team_news"
        ttl = 3600
        now = time.time()
        with self._lock:
            if cache_key in self._mem_cache:
                ts, payload = self._mem_cache[cache_key]
                if now - ts < ttl:
                    return payload
        disk_path = self._cache_path(cache_key)
        if disk_path.exists() and (now - disk_path.stat().st_mtime < ttl):
            try:
                payload = json.loads(disk_path.read_text(encoding="utf-8"))
                with self._lock:
                    self._mem_cache[cache_key] = (now, payload)
                return payload
            except (OSError, json.JSONDecodeError):
                pass

        news_by_club: dict[str, str] = {}
        try:
            from bs4 import BeautifulSoup
            resp = self._get_session().get("https://www.fantasyfootballscout.co.uk/team-news", timeout=10)
            if resp.status_code == 200 and resp.text:
                soup = BeautifulSoup(resp.text, "html.parser")
                box = soup.select_one(".ffs-team-news") or soup
                for h2 in box.find_all("h2"):
                    club = h2.get_text(" ", strip=True).lower()
                    if not club:
                        continue
                    card = h2.parent.parent.parent if (h2.parent and h2.parent.parent and h2.parent.parent.parent) else h2.parent
                    txt = card.get_text(" ", strip=True) if card else ""
                    if txt.lower().startswith(club):
                        txt = txt[len(club):].strip(" :-")
                    if txt:
                        news_by_club[club] = txt[:240]
        except Exception:
            pass

        if news_by_club:
            with self._lock:
                self._mem_cache[cache_key] = (now, news_by_club)
            try:
                disk_path.write_text(json.dumps(news_by_club, ensure_ascii=False), encoding="utf-8")
            except OSError:
                pass
        return news_by_club

    def get_understat_epl_players(self) -> dict[str, dict[str, float]]:
        """Fetch EPL player shots & minutes from Understat (6h cache)."""
        cache_key = "understat_epl_players"
        ttl = 21600
        now = time.time()
        with self._lock:
            if cache_key in self._mem_cache:
                ts, payload = self._mem_cache[cache_key]
                if now - ts < ttl:
                    return payload
        disk_path = self._cache_path(cache_key)
        if disk_path.exists() and (now - disk_path.stat().st_mtime < ttl):
            try:
                payload = json.loads(disk_path.read_text(encoding="utf-8"))
                with self._lock:
                    self._mem_cache[cache_key] = (now, payload)
                return payload
            except (OSError, json.JSONDecodeError):
                pass

        result: dict[str, dict[str, float]] = {}
        try:
            import re
            resp = self._get_session().get("https://understat.com/league/EPL", timeout=10)
            if resp.status_code == 200 and resp.text:
                m = re.search(r"playersData\s*=\s*JSON\.parse\('([^']+)'\)", resp.text)
                if m:
                    raw_json = m.group(1).encode("utf-8").decode("unicode_escape")
                    rows = json.loads(raw_json)
                    for r in rows:
                        name = str(r.get("player_name", "")).strip().lower()
                        if not name:
                            continue
                        shots = float(r.get("shots", 0) or 0)
                        games = max(1.0, float(r.get("games", 0) or 0))
                        mins = float(r.get("time", 0) or 0)
                        result[name] = {
                            "shots": shots,
                            "shots_pg": round(shots / games, 2),
                            "shots_p90": round(shots / max(1.0, mins / 90.0), 2) if mins > 0 else 0.0,
                        }
        except Exception:
            pass

        if result:
            with self._lock:
                self._mem_cache[cache_key] = (now, result)
            try:
                disk_path.write_text(json.dumps(result, ensure_ascii=False), encoding="utf-8")
            except OSError:
                pass
        return result

    def get_bbc_injury_news(self) -> list[dict[str, Any]]:
        """Fetch real-time Premier League & injury news from BBC Sport RSS (15m cache)."""
        cache_key = "bbc_injury_news"
        ttl = 900
        now = time.time()
        with self._lock:
            if cache_key in self._mem_cache:
                ts, payload = self._mem_cache[cache_key]
                if now - ts < ttl:
                    return payload

        items: list[dict[str, Any]] = []
        try:
            import re
            import xml.etree.ElementTree as ET
            resp = self._get_session().get("https://feeds.bbci.co.uk/sport/football/premier-league/rss.xml", timeout=10)
            if resp.status_code == 200 and resp.text:
                root = ET.fromstring(resp.text)
                inj_re = re.compile(r"injur|doubt|fit|ruled out|suspend|ban|return|hamstring|knee|ankle|knock|illness|surgery|team news", re.I)
                for item in root.findall("./channel/item")[:25]:
                    title = (item.findtext("title") or "").strip()
                    desc = (item.findtext("description") or "").strip()
                    link = (item.findtext("link") or "").strip()
                    pub = (item.findtext("pubDate") or "").strip()
                    if not title:
                        continue
                    is_inj = bool(inj_re.search(f"{title} {desc}"))
                    items.append({
                        "title": title,
                        "summary": desc[:220],
                        "link": link,
                        "pub_date": pub,
                        "is_injury": is_inj,
                    })
                items.sort(key=lambda x: (0 if x["is_injury"] else 1))
                items = items[:12]
        except Exception:
            pass

        if items:
            with self._lock:
                self._mem_cache[cache_key] = (now, items)
        return items
        cache_key = "the_odds_api_epl"
        ttl = 21600
        now = time.time()
        with self._lock:
            if cache_key in self._mem_cache:
                ts, payload = self._mem_cache[cache_key]
                if now - ts < ttl:
                    return payload
        try:
            url = (
                "https://api.the-odds-api.com/v4/sports/soccer_epl/odds/"
                f"?apiKey={api_key}&regions=uk&markets=h2h,totals&oddsFormat=decimal"
            )
            resp = self._get_session().get(url, timeout=10)
            if resp.status_code == 200:
                data = resp.json()
                with self._lock:
                    self._mem_cache[cache_key] = (now, data)
                return data
        except Exception:
            pass
        return []

    def get_ffs_team_news(self) -> dict[str, str]:
        """Fetch latest club injury & team news summaries from Fantasy Football Scout (1h cache)."""
        cache_key = "ffs_team_news"
        ttl = 3600
        now = time.time()
        with self._lock:
            if cache_key in self._mem_cache:
                ts, payload = self._mem_cache[cache_key]
                if now - ts < ttl:
                    return payload
        disk_path = self._cache_path(cache_key)
        if disk_path.exists() and (now - disk_path.stat().st_mtime < ttl):
            try:
                payload = json.loads(disk_path.read_text(encoding="utf-8"))
                with self._lock:
                    self._mem_cache[cache_key] = (now, payload)
                return payload
            except (OSError, json.JSONDecodeError):
                pass

        news_by_club: dict[str, str] = {}
        try:
            from bs4 import BeautifulSoup
            resp = self._get_session().get("https://www.fantasyfootballscout.co.uk/team-news", timeout=10)
            if resp.status_code == 200 and resp.text:
                soup = BeautifulSoup(resp.text, "html.parser")
                box = soup.select_one(".ffs-team-news") or soup
                for h2 in box.find_all("h2"):
                    club = h2.get_text(" ", strip=True).lower()
                    if not club:
                        continue
                    card = h2.parent.parent.parent if (h2.parent and h2.parent.parent and h2.parent.parent.parent) else h2.parent
                    txt = card.get_text(" ", strip=True) if card else ""
                    if txt.lower().startswith(club):
                        txt = txt[len(club):].strip(" :-")
                    if txt:
                        news_by_club[club] = txt[:240]
        except Exception:
            pass

        if news_by_club:
            with self._lock:
                self._mem_cache[cache_key] = (now, news_by_club)
            try:
                disk_path.write_text(json.dumps(news_by_club, ensure_ascii=False), encoding="utf-8")
            except OSError:
                pass
        return news_by_club

    def get_understat_epl_players(self) -> dict[str, dict[str, float]]:
        """Fetch EPL player shots & minutes from Understat (6h cache)."""
        cache_key = "understat_epl_players"
        ttl = 21600
        now = time.time()
        with self._lock:
            if cache_key in self._mem_cache:
                ts, payload = self._mem_cache[cache_key]
                if now - ts < ttl:
                    return payload
        disk_path = self._cache_path(cache_key)
        if disk_path.exists() and (now - disk_path.stat().st_mtime < ttl):
            try:
                payload = json.loads(disk_path.read_text(encoding="utf-8"))
                with self._lock:
                    self._mem_cache[cache_key] = (now, payload)
                return payload
            except (OSError, json.JSONDecodeError):
                pass

        result: dict[str, dict[str, float]] = {}
        try:
            import re
            resp = self._get_session().get("https://understat.com/league/EPL", timeout=10)
            if resp.status_code == 200 and resp.text:
                m = re.search(r"playersData\s*=\s*JSON\.parse\('([^']+)'\)", resp.text)
                if m:
                    raw_json = m.group(1).encode("utf-8").decode("unicode_escape")
                    rows = json.loads(raw_json)
                    for r in rows:
                        name = str(r.get("player_name", "")).strip().lower()
                        if not name:
                            continue
                        shots = float(r.get("shots", 0) or 0)
                        games = max(1.0, float(r.get("games", 0) or 0))
                        mins = float(r.get("time", 0) or 0)
                        result[name] = {
                            "shots": shots,
                            "shots_pg": round(shots / games, 2),
                            "shots_p90": round(shots / max(1.0, mins / 90.0), 2) if mins > 0 else 0.0,
                        }
        except Exception:
            pass

        if result:
            with self._lock:
                self._mem_cache[cache_key] = (now, result)
            try:
                disk_path.write_text(json.dumps(result, ensure_ascii=False), encoding="utf-8")
            except OSError:
                pass
        return result

    def get_bbc_injury_news(self) -> list[dict[str, Any]]:
        """Fetch real-time Premier League & injury news from BBC Sport RSS (15m cache)."""
        cache_key = "bbc_injury_news"
        ttl = 900
        now = time.time()
        with self._lock:
            if cache_key in self._mem_cache:
                ts, payload = self._mem_cache[cache_key]
                if now - ts < ttl:
                    return payload

        items: list[dict[str, Any]] = []
        try:
            import re
            import xml.etree.ElementTree as ET
            resp = self._get_session().get("https://feeds.bbci.co.uk/sport/football/premier-league/rss.xml", timeout=10)
            if resp.status_code == 200 and resp.text:
                root = ET.fromstring(resp.text)
                inj_re = re.compile(r"injur|doubt|fit|ruled out|suspend|ban|return|hamstring|knee|ankle|knock|illness|surgery|team news", re.I)
                for item in root.findall("./channel/item")[:25]:
                    title = (item.findtext("title") or "").strip()
                    desc = (item.findtext("description") or "").strip()
                    link = (item.findtext("link") or "").strip()
                    pub = (item.findtext("pubDate") or "").strip()
                    if not title:
                        continue
                    is_inj = bool(inj_re.search(f"{title} {desc}"))
                    items.append({
                        "title": title,
                        "summary": desc[:220],
                        "link": link,
                        "pub_date": pub,
                        "is_injury": is_inj,
                    })
                items.sort(key=lambda x: (0 if x["is_injury"] else 1))
                items = items[:12]
        except Exception:
            pass

        if items:
            with self._lock:
                self._mem_cache[cache_key] = (now, items)
        return items


def get_gw_context(bootstrap: dict[str, Any]) -> dict[str, Any]:
    """Extract current GW, next GW, deadline in UTC+7 (Bangkok), and timing advice."""
    events = bootstrap.get("events", [])
    current_ev = next((e for e in events if e.get("is_current")), None)
    next_ev = next((e for e in events if e.get("is_next")), None)

    if current_ev is None:
        finished = [e for e in events if e.get("finished")]
        current_ev = finished[-1] if finished else (events[0] if events else None)

    if next_ev is None:
        if current_ev and not current_ev.get("finished"):
            next_ev = current_ev
        else:
            upcoming = [e for e in events if not e.get("finished")]
            next_ev = upcoming[0] if upcoming else current_ev

    current_gw = int(current_ev["id"]) if current_ev else 1
    next_gw = int(next_ev["id"]) if next_ev else current_gw

    deadline_utc_str = next_ev.get("deadline_time") if next_ev else None
    deadline_thai_str = "-"
    hours_until_deadline: float | None = None
    timing_advice = "ตรวจสอบข่าวแถลงการณ์ผู้จัดการทีมก่อน Deadline เสมอ"
    timing_level = "normal"

    if deadline_utc_str:
        dt_utc = datetime.fromisoformat(deadline_utc_str.replace("Z", "+00:00"))
        dt_bkk = dt_utc.astimezone(BANGKOK_TZ)
        deadline_thai_str = dt_bkk.strftime("%d/%m/%Y %H:%M น. (เวลาไทย)")
        now_utc = datetime.now(timezone.utc)
        hours_until_deadline = round((dt_utc - now_utc).total_seconds() / 3600.0, 1)

        if hours_until_deadline <= 0:
            timing_advice = "เลย Deadline แล้ว • รออัปเดต GW ถัดไป"
            timing_level = "urgent"
        elif hours_until_deadline <= 6:
            timing_advice = f"เหลือ {hours_until_deadline:.1f} ชม."
            timing_level = "go"
        elif hours_until_deadline <= 24:
            timing_advice = f"เหลือ {hours_until_deadline:.1f} ชม."
            timing_level = "wait"
        else:
            timing_advice = f"เหลือ {hours_until_deadline:.1f} ชม."
            timing_level = "wait"

    return {
        "current_gw": current_gw,
        "next_gw": next_gw,
        "next_gw_name": next_ev.get("name") if next_ev else f"Gameweek {next_gw}",
        "deadline_utc": deadline_utc_str,
        "deadline_thai": deadline_thai_str,
        "hours_until_deadline": hours_until_deadline,
        "timing_advice": timing_advice,
        "timing_level": timing_level,
        "fetched_at_thai": datetime.now(BANGKOK_TZ).strftime("%d/%m %H:%M น."),
        "max_ft": 1 + int(bootstrap.get("game_settings", {}).get("max_extra_free_transfers", 4)),
    }
