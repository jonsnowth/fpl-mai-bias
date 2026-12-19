"""Automated leakage-free FPL snapshot capture (Pre-Deadline & Post-GW Actuals).

Captures compressed .json.gz snapshots into .bt_cache/snapshots/ from GW15+ so
walk-forward backtests can evaluate real pre-deadline injury/price/news state
without lookahead leakage.

Modes:
  - Pre-Deadline: captures bootstrap-static + fixtures when 10..120 minutes
    before the next GW's deadline_time (UTC). Updates allowed within that window,
    strictly blocked once deadline_time has passed (leakage guard).
  - Post-GW Actuals: captures event/{gw}/live + fixtures for any GW >= 15 where
    finished == True and data_checked == True if not already saved.

Usage:
  python scripts/capture_snapshot.py [--dry-run] [--force-gw 16] [--out-dir .bt_cache/snapshots]
"""

from __future__ import annotations

import argparse
import gzip
import json
import os
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable

import requests

API = "https://fantasy.premierleague.com/api"
DEFAULT_OUT_DIR = Path(".bt_cache/snapshots")
MIN_GW = 15
PRE_WINDOW_MIN = 10.0
PRE_WINDOW_MAX = 120.0
ODDS_REUSE_TTL_MIN = 60.0
DEFAULT_RETRIES = 3
DEFAULT_TIMEOUT = 20

_SHARP_BOOKMAKER_PREF = (
    "pinnacle",
    "betfair_ex_eu",
    "matchbook",
    "betfair",
    "marathonbet",
    "1xbet",
)


def _summarize_implied_odds(raw_odds: list[dict[str, Any]], captured_at_utc: str) -> list[dict[str, Any]]:
    """Derive compact per-match implied goals & bookmaker metadata from raw Sharp Odds."""
    if not raw_odds:
        return []
    try:
        import sys
        repo_root = str(Path(__file__).resolve().parent.parent)
        if repo_root not in sys.path:
            sys.path.insert(0, repo_root)
        from fpl_engine.model import _norm_club_name, parse_market_odds_map

        parsed = parse_market_odds_map(raw_odds)
        summary: list[dict[str, Any]] = []
        for ev in raw_odds:
            if not isinstance(ev, dict):
                continue
            home = str(ev.get("home_team") or "").strip()
            away = str(ev.get("away_team") or "").strip()
            if not home or not away:
                continue
            pair = parsed.get((_norm_club_name(home), _norm_club_name(away)))
            if not pair:
                continue
            gh, ga = pair
            books = [
                str(b.get("key") or "").strip()
                for b in (ev.get("bookmakers") or [])
                if isinstance(b, dict) and b.get("key")
            ]
            chosen_book = next((k for k in _SHARP_BOOKMAKER_PREF if k in books), books[0] if books else None)
            summary.append(
                {
                    "home_team": home,
                    "away_team": away,
                    "bookmaker": chosen_book,
                    "exp_goals_home": round(float(gh), 4),
                    "exp_goals_away": round(float(ga), 4),
                    "captured_at_utc": captured_at_utc,
                }
            )
        return summary
    except Exception:
        return []


def parse_utc(iso_str: str) -> datetime:
    """Parse an FPL ISO-8601 UTC timestamp into a timezone-aware UTC datetime."""
    s = str(iso_str or "").strip()
    if s.endswith("Z"):
        s = s[:-1] + "+00:00"
    dt = datetime.fromisoformat(s)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def fetch_json(
    sess: requests.Session,
    url: str,
    retries: int = DEFAULT_RETRIES,
    timeout: int = DEFAULT_TIMEOUT,
) -> Any:
    """GET JSON with retry and backoff (pure requests, no extra dependencies)."""
    last_err: Exception | None = None
    for attempt in range(retries):
        try:
            resp = sess.get(url, timeout=timeout)
            resp.raise_for_status()
            return resp.json()
        except requests.RequestException as exc:
            last_err = exc
            if attempt + 1 < retries:
                time.sleep(2 * (attempt + 1))
    assert last_err is not None
    raise last_err


def save_gzip_json(path: Path, payload: dict[str, Any]) -> None:
    """Atomically write a JSON object as compact UTF-8 gzip."""
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    with gzip.open(tmp, "wt", encoding="utf-8", compresslevel=6) as fh:
        json.dump(payload, fh, ensure_ascii=False, separators=(",", ":"))
    tmp.replace(path)


def load_gzip_json(path: Path) -> dict[str, Any]:
    """Read a gzip-compressed JSON file."""
    with gzip.open(path, "rt", encoding="utf-8") as fh:
        return json.load(fh)


def _find_event(boot: dict[str, Any], gw: int | None = None) -> dict[str, Any] | None:
    events = boot.get("events", []) or []
    if gw is not None:
        return next((e for e in events if int(e.get("id", 0) or 0) == int(gw)), None)
    return next((e for e in events if e.get("is_next")), None)


def fetch_market_odds(
    sess: requests.Session,
    api_key: str | None = None,
    timeout: int = 12,
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """Fetch live EPL sharp market odds from The Odds API without exposing api_key."""
    key = (api_key if api_key is not None else os.environ.get("ODDS_API_KEY", "")).strip()
    if not key:
        return [], {"source": "none", "reason": "no_api_key", "events_count": 0}
    url = (
        "https://api.the-odds-api.com/v4/sports/soccer_epl/odds/"
        f"?apiKey={key}&regions=eu&markets=h2h,totals&oddsFormat=decimal"
    )
    try:
        resp = sess.get(url, timeout=timeout)
        if resp.status_code == 200:
            data = resp.json()
            if isinstance(data, list):
                return data, {
                    "source": "the_odds_api",
                    "status": 200,
                    "events_count": len(data),
                    "captured_at_utc": datetime.now(timezone.utc).isoformat(),
                }
            return [], {
                "source": "fallback",
                "status": 200,
                "events_count": 0,
                "error": "InvalidPayload",
            }
        return [], {
            "source": "fallback",
            "status": resp.status_code,
            "events_count": 0,
            "error": f"HTTP {resp.status_code}",
        }
    except (requests.RequestException, ValueError) as exc:
        return [], {
            "source": "fallback",
            "status": None,
            "events_count": 0,
            "error": type(exc).__name__,
        }


def capture_pre_deadline(
    boot: dict[str, Any],
    out_dir: Path,
    fetch_fn: Callable[[str], Any],
    now_utc: datetime | None = None,
    force_gw: int | None = None,
    dry_run: bool = False,
    odds_fn: Callable[[], tuple[list[dict[str, Any]], dict[str, Any]]] | None = None,
) -> dict[str, Any]:
    """Capture pre-deadline snapshot if inside [10, 120] min before deadline.

    Hard leakage guard: NEVER writes or overwrites if now_utc >= deadline_time.
    """
    now = (now_utc or datetime.now(timezone.utc)).astimezone(timezone.utc)
    ev = _find_event(boot, gw=force_gw)
    if not ev:
        return {"action": "no_next_gw", "gw": force_gw}

    gw = int(ev["id"])
    if force_gw is None and gw < MIN_GW:
        return {"action": "below_min_gw", "gw": gw}

    deadline_str = ev.get("deadline_time")
    if not deadline_str:
        return {"action": "no_deadline", "gw": gw}

    deadline_dt = parse_utc(deadline_str)
    mins_before = (deadline_dt - now).total_seconds() / 60.0

    # Strict leakage guard: never write or overwrite once deadline has passed.
    if mins_before <= 0:
        return {
            "action": "blocked_past_deadline",
            "gw": gw,
            "minutes_before_deadline": round(mins_before, 2),
            "deadline_time_utc": deadline_dt.isoformat(),
        }

    if force_gw is None and not (PRE_WINDOW_MIN <= mins_before <= PRE_WINDOW_MAX):
        return {
            "action": "outside_window",
            "gw": gw,
            "minutes_before_deadline": round(mins_before, 2),
            "deadline_time_utc": deadline_dt.isoformat(),
        }

    out_path = out_dir / f"gw{gw}_pre.json.gz"
    existed = out_path.exists()
    if dry_run:
        return {
            "action": "dry_run_pre",
            "gw": gw,
            "path": str(out_path),
            "would_overwrite": existed,
            "minutes_before_deadline": round(mins_before, 2),
        }

    fixtures = fetch_fn(f"{API}/fixtures/")
    market_odds: list[dict[str, Any]] = []
    market_odds_implied: list[dict[str, Any]] = []
    odds_meta: dict[str, Any] = {"source": "none", "events_count": 0}
    reused_within_ttl = False
    prev_snapshot: dict[str, Any] | None = None

    if existed:
        try:
            loaded_prev = load_gzip_json(out_path)
            if isinstance(loaded_prev, dict):
                prev_snapshot = loaded_prev
        except Exception:
            prev_snapshot = None

    # Quota guard: reuse frozen market_odds if younger than ODDS_REUSE_TTL_MIN (60 min)
    if prev_snapshot is not None:
        prev_odds = prev_snapshot.get("market_odds")
        if isinstance(prev_odds, list) and prev_odds:
            prev_meta = prev_snapshot.get("metadata") if isinstance(prev_snapshot.get("metadata"), dict) else {}
            prev_odds_meta = prev_meta.get("market_odds_meta") if isinstance(prev_meta.get("market_odds_meta"), dict) else {}
            prev_ts_str = prev_odds_meta.get("captured_at_utc") or prev_meta.get("captured_at_utc")
            if prev_ts_str:
                try:
                    prev_ts = parse_utc(prev_ts_str)
                    age_min = (now - prev_ts).total_seconds() / 60.0
                    if 0.0 <= age_min < ODDS_REUSE_TTL_MIN:
                        market_odds = prev_odds
                        prev_implied = prev_snapshot.get("market_odds_implied")
                        market_odds_implied = (
                            prev_implied
                            if isinstance(prev_implied, list) and prev_implied
                            else _summarize_implied_odds(market_odds, prev_ts.isoformat())
                        )
                        odds_meta = {
                            **prev_odds_meta,
                            "reused_within_ttl": True,
                            "age_minutes": round(age_min, 2),
                            "captured_at_utc": prev_ts.isoformat(),
                            "events_count": len(market_odds),
                        }
                        reused_within_ttl = True
                except ValueError:
                    pass

    if not reused_within_ttl and odds_fn is not None:
        try:
            fetched_odds, fetched_meta = odds_fn()
            if not isinstance(fetched_odds, list):
                fetched_odds = []
                fetched_meta = {"source": "fallback", "events_count": 0, "error": "InvalidPayload"}
            if not isinstance(fetched_meta, dict):
                fetched_meta = {
                    "source": "the_odds_api" if fetched_odds else "fallback",
                    "events_count": len(fetched_odds),
                }
            market_odds = fetched_odds
            odds_meta = fetched_meta
            if market_odds:
                odds_ts = str(odds_meta.get("captured_at_utc") or now.isoformat())
                odds_meta.setdefault("captured_at_utc", odds_ts)
                market_odds_implied = _summarize_implied_odds(market_odds, odds_ts)
        except Exception as exc:
            market_odds = []
            odds_meta = {"source": "fallback", "events_count": 0, "error": type(exc).__name__}

    if not market_odds and prev_snapshot is not None:
        prev_odds = prev_snapshot.get("market_odds")
        if isinstance(prev_odds, list) and prev_odds:
            market_odds = prev_odds
            prev_implied = prev_snapshot.get("market_odds_implied")
            if isinstance(prev_implied, list) and prev_implied:
                market_odds_implied = prev_implied
            odds_meta["preserved_from_previous"] = True
            odds_meta["events_count"] = len(market_odds)

    payload = {
        "metadata": {
            "schema_version": 1,
            "type": "pre_deadline",
            "gw": gw,
            "captured_at_utc": now.isoformat(),
            "deadline_time_utc": deadline_dt.isoformat(),
            "minutes_before_deadline": round(mins_before, 2),
            "leakage_free": True,
            "has_market_odds": bool(market_odds),
            "market_odds_meta": odds_meta,
        },
        "bootstrap": boot,
        "fixtures": fixtures,
        "market_odds": market_odds,
        "market_odds_implied": market_odds_implied,
    }
    save_gzip_json(out_path, payload)
    return {
        "action": "updated_pre" if existed else "captured_pre",
        "gw": gw,
        "path": str(out_path),
        "minutes_before_deadline": round(mins_before, 2),
        "market_odds_events": len(market_odds),
        "market_odds_reused": bool(odds_meta.get("reused_within_ttl")),
    }


def capture_post_gw_actuals(
    boot: dict[str, Any],
    out_dir: Path,
    fetch_fn: Callable[[str], Any],
    now_utc: datetime | None = None,
    force_gw: int | None = None,
    dry_run: bool = False,
) -> list[dict[str, Any]]:
    """Capture actuals (event/{gw}/live + fixtures) for finished & data_checked GWs >= 15."""
    now = (now_utc or datetime.now(timezone.utc)).astimezone(timezone.utc)
    events = boot.get("events", []) or []
    results: list[dict[str, Any]] = []

    for ev in events:
        gw = int(ev.get("id", 0) or 0)
        if not gw:
            continue
        if force_gw is not None:
            if gw != int(force_gw):
                continue
        elif gw < MIN_GW:
            continue

        if not (ev.get("finished") and ev.get("data_checked")):
            continue

        out_path = out_dir / f"gw{gw}_actuals.json.gz"
        if out_path.exists() and force_gw is None:
            continue

        if dry_run:
            results.append({"action": "dry_run_actuals", "gw": gw, "path": str(out_path)})
            continue

        live = fetch_fn(f"{API}/event/{gw}/live/")
        fixtures = fetch_fn(f"{API}/fixtures/?event={gw}")
        payload = {
            "metadata": {
                "schema_version": 1,
                "type": "post_gw_actuals",
                "gw": gw,
                "captured_at_utc": now.isoformat(),
                "finished": True,
                "data_checked": True,
            },
            "live": live,
            "fixtures": fixtures,
        }
        save_gzip_json(out_path, payload)
        results.append({"action": "captured_actuals", "gw": gw, "path": str(out_path)})

    return results


def prebuild_projection_caches(
    out_dir: Path,
    dry_run: bool = False,
) -> list[dict[str, Any]]:
    """Pre-build gw{N}_proj_cache.json.gz for any GW with gw{N}_pre.json.gz so Render never recomputes."""
    results: list[dict[str, Any]] = []
    if not out_dir.exists():
        return results

    import re
    import sys
    repo_root = str(Path(__file__).resolve().parent.parent)
    if repo_root not in sys.path:
        sys.path.insert(0, repo_root)

    from fpl_engine.review import get_cached_gw_projections

    pre_re = re.compile(r"^gw(\d+)_pre\.json\.gz$")
    for fp in sorted(out_dir.iterdir()):
        m = pre_re.match(fp.name)
        if not m:
            continue
        gw = int(m.group(1))
        cache_path = out_dir / f"gw{gw}_proj_cache.json.gz"
        if cache_path.exists():
            continue
        if dry_run:
            results.append({"action": "dry_run_proj_cache", "gw": gw, "path": str(cache_path)})
            continue
        try:
            proj = get_cached_gw_projections(gw, snapshots_dir=out_dir)
            results.append(
                {
                    "action": "built_proj_cache" if proj is not None else "skipped_no_pre",
                    "gw": gw,
                    "path": str(cache_path),
                    "players": len(proj) if proj else 0,
                }
            )
        except Exception as exc:
            results.append({"action": "error_proj_cache", "gw": gw, "error": str(exc)})
    return results


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Capture leakage-free FPL pre-deadline & post-GW snapshots.")
    parser.add_argument("--out-dir", type=Path, default=DEFAULT_OUT_DIR, help="Output directory for .json.gz snapshots")
    parser.add_argument("--dry-run", action="store_true", help="Evaluate conditions without writing files")
    parser.add_argument("--force-gw", type=int, default=None, help="Force target GW (still respects past-deadline guard)")
    parser.add_argument("--mode", choices=["auto", "pre", "actuals"], default="auto", help="Capture mode")
    args = parser.parse_args(argv)

    sess = requests.Session()
    sess.headers["User-Agent"] = "Mozilla/5.0 (FPL-NBA-Snapshot/1.0)"
    fetch_fn = lambda url: fetch_json(sess, url, retries=DEFAULT_RETRIES, timeout=DEFAULT_TIMEOUT)

    boot = fetch_fn(f"{API}/bootstrap-static/")
    now_utc = datetime.now(timezone.utc)

    summary: dict[str, Any] = {"captured_at_utc": now_utc.isoformat()}
    if args.mode in ("auto", "pre"):
        summary["pre"] = capture_pre_deadline(
            boot,
            args.out_dir,
            fetch_fn,
            now_utc=now_utc,
            force_gw=args.force_gw,
            dry_run=args.dry_run,
            odds_fn=lambda: fetch_market_odds(sess),
        )
    if args.mode in ("auto", "actuals"):
        summary["actuals"] = capture_post_gw_actuals(
            boot, args.out_dir, fetch_fn, now_utc=now_utc, force_gw=args.force_gw, dry_run=args.dry_run
        )
        summary["proj_caches"] = prebuild_projection_caches(args.out_dir, dry_run=args.dry_run)

    print(json.dumps(summary, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
