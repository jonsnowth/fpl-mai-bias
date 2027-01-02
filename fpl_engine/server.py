"""HTTP layer: REST API routes + static file serving for the dashboard."""

from __future__ import annotations

import gzip
import hashlib
import hmac
import json
import mimetypes
import os
import re
import threading
import time
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlparse

from fpl_engine.client import FPLAPIError
from fpl_engine.error_log import ClientErrorLog
from fpl_engine.service import FPLService

STATIC_DIR = Path(__file__).resolve().parent.parent / "static"
ADMIN_TOKEN = os.environ.get("ADMIN_TOKEN", "")  # enables GET /api/client-errors when set
CLIENT_ERRORS = ClientErrorLog()

ALLOWED_ORIGINS = {
    "https://fplnba.web.app",
    "https://fplnba.firebaseapp.com",
    "http://localhost:8000",
    "http://127.0.0.1:8000",
}
MAX_POST_BYTES = 65536
_RATE_LOCK = threading.Lock()
_RATE_BUCKETS: dict[tuple[str, str], list[float]] = {}
_RATE_MAX_KEYS = 4096


def _check_rate_limit(ip: str, bucket: str, limit: int, window_s: int = 60) -> None:
    if ip in ("127.0.0.1", "::1", "") or os.environ.get("DISABLE_RATE_LIMIT") == "1":
        return
    now = time.time()
    cutoff = now - window_s
    key = (ip, bucket)
    with _RATE_LOCK:
        if len(_RATE_BUCKETS) > _RATE_MAX_KEYS:
            stale_keys = [k for k, ts in _RATE_BUCKETS.items() if not ts or ts[-1] < cutoff]
            for sk in stale_keys:
                _RATE_BUCKETS.pop(sk, None)
            if len(_RATE_BUCKETS) > _RATE_MAX_KEYS:
                _RATE_BUCKETS.clear()
        hits = [t for t in _RATE_BUCKETS.get(key, ()) if t >= cutoff]
        if len(hits) >= limit:
            _RATE_BUCKETS[key] = hits
            raise HTTPError("คำขอมากเกินไป กรุณารอสักครู่", 429)
        hits.append(now)
        _RATE_BUCKETS[key] = hits


def _validate_gw(gw: int | None) -> int | None:
    if gw is not None and not (1 <= gw <= 38):
        raise HTTPError("gw ต้องอยู่ระหว่าง 1–38", 400)
    return gw


SERVICE = FPLService()

NOT_FOUND_MSG = "ไม่พบ API endpoint ที่ร้องขอ"


class Query:
    """Typed access to the query string; bad numbers raise ValueError (-> HTTP 400)."""

    def __init__(self, raw: str) -> None:
        self.raw = raw
        self._qs = parse_qs(raw)

    def get_str(self, name: str, default: str = "") -> str:
        return self._qs.get(name, [default])[0]

    def get_int(self, name: str, default: int | None = None) -> int | None:
        vals = self._qs.get(name)
        if not vals or vals[0] == "":
            return default
        return int(vals[0])

    def horizon(self, default: int = 5) -> int:
        return max(1, min(38, self.get_int("horizon", default) or default))

    @property
    def force_refresh(self) -> bool:
        return self.get_int("force_refresh", 0) == 1

    def bias(self) -> dict[int, float] | None:
        raw = self.get_str("bias").strip()
        if not raw:
            return None
        out: dict[int, float] = {}
        for pair in raw.split(","):
            if ":" not in pair:
                continue
            k, v = pair.split(":", 1)
            val = float(v)
            if abs(val) > 0:
                out[int(k)] = max(-2.0, min(3.0, val))
        return out or None

    def mw(self) -> dict[str, float] | None:
        """Model weights `mw=prev_max,l5,season,l3,l1,l10,venue`; malformed -> None (defaults)."""
        return parse_mw(self.get_str("mw"))


def parse_mw(raw: Any) -> dict[str, float] | None:
    """`prev_max,l5,season,l3,l1,l10,venue` string -> weights dict; empty or malformed -> None (defaults)."""
    raw = str(raw or "").strip()
    if not raw:
        return None
    try:
        parts = [float(x) for x in raw.split(",")]
    except ValueError:
        return None
    if len(parts) < 7:
        return None
    keys = ("prev_max", "l5", "season", "l3", "l1", "l10", "venue")
    return dict(zip(keys, parts))


def _mw_key(mw: dict[str, float] | None) -> str:
    return json.dumps(mw or {}, sort_keys=True)


class HTTPError(Exception):
    def __init__(self, message: str, status: int) -> None:
        super().__init__(message)
        self.status = status


# ---- GET handlers: (handler, path match, query) -> JSON-able data ----

def _client_errors(h: "FPLRequestHandler", m: re.Match, q: Query) -> Any:
    if not ADMIN_TOKEN or not hmac.compare_digest(h.headers.get("X-Admin-Token") or "", ADMIN_TOKEN):
        raise HTTPError(NOT_FOUND_MSG, 404)
    return CLIENT_ERRORS.summary()


_live_news_cache: dict[str, Any] = {"mtime": None, "data": None}


def _live_injury_news(h: "FPLRequestHandler", m: re.Match, q: Query) -> Any:
    path = Path(__file__).resolve().parent.parent / "data" / "live_injury_news.json"
    data: dict[str, Any] | None = None
    if path.exists():
        try:
            mtime = path.stat().st_mtime
            if _live_news_cache["mtime"] == mtime and isinstance(_live_news_cache["data"], dict):
                data = _live_news_cache["data"]
            else:
                loaded = json.loads(path.read_text(encoding="utf-8"))
                if isinstance(loaded, dict) and isinstance(loaded.get("items"), list):
                    _live_news_cache["mtime"] = mtime
                    _live_news_cache["data"] = loaded
                    data = loaded
        except (OSError, json.JSONDecodeError):
            pass
    if data is None:
        return {
            "schema_version": 1,
            "generated_at_utc": None,
            "summary": {"total_items": 0, "conflicts_count": 0, "tier1_count": 0, "tier2_count": 0},
            "items": [],
        }
    limit = q.get_int("limit") if q is not None else None
    if limit is not None and limit > 0:
        return {**data, "items": data["items"][:limit]}
    return data


def _cache_stats(h: "FPLRequestHandler", m: re.Match, q: Query) -> Any:
    is_admin = bool(ADMIN_TOKEN and hmac.compare_digest(h.headers.get("X-Admin-Token") or "", ADMIN_TOKEN))
    include_internal = is_admin or not ADMIN_TOKEN
    odds_q = getattr(SERVICE.client, "odds_quota", None)
    has_live_odds = (
        isinstance(odds_q, dict)
        and bool(odds_q.get("key_set"))
        and int(odds_q.get("events_count") or 0) > 0
    )
    out: dict[str, Any] = {
        "goal_source_active": "sharp_odds" if has_live_odds else "fallback",
        "odds_updated_at": odds_q.get("updated_at") if isinstance(odds_q, dict) else None,
    }
    if include_internal:
        rss_mb = None
        try:
            with open("/proc/self/status", encoding="utf-8") as fh:
                rss_mb = next(int(l.split()[1]) // 1024 for l in fh if l.startswith("VmRSS:"))
        except (OSError, StopIteration, ValueError):
            pass
        rc, mc = SERVICE._resp_cache, SERVICE.client._mem_cache
        out["rss_mb"] = rss_mb
        out["odds_status"] = odds_q if isinstance(odds_q, dict) else None
        out["resp_cache"] = {"entries": len(rc), "max": rc.max_entries, "evictions": rc.evictions}
        out["client_cache"] = {"entries": len(mc), "max": mc.max_entries, "evictions": mc.evictions}
    return out


def _team(h: "FPLRequestHandler", m: re.Match, q: Query) -> Any:
    team_id = int(m.group(1))
    ft_ov, bank_ov, horizon = q.get_int("ft"), q.get_int("bank"), q.horizon()
    bias, mw = q.bias(), q.mw()
    if q.force_refresh:
        SERVICE._invalidate_prefix("base_proj:")
    if ft_ov is None and bank_ov is None and not bias and not q.force_refresh:
        return SERVICE._cached(
            f"team_analysis:{team_id}:{horizon}:{_mw_key(mw)}",
            60,
            lambda: SERVICE.get_team_analysis(team_id=team_id, horizon=horizon, model_weights=mw),
        )
    return SERVICE.get_team_analysis(
        team_id=team_id,
        ft_override=ft_ov,
        bank_override=bank_ov,
        horizon=horizon,
        team_goal_bias=bias,
        model_weights=mw,
    )


def _transfers(h: "FPLRequestHandler", m: re.Match, q: Query) -> Any:
    options = {
        "team_id": int(m.group(1)),
        "ft_override": q.get_int("ft"),
        "bank_override": q.get_int("bank"),
        "horizon": q.horizon(),
        "team_goal_bias": q.bias(),
        "model_weights": q.mw(),
        "sim_swaps": parse_swaps(q.get_str("sim", "")),
    }
    key = "transfers:" + json.dumps(options, sort_keys=True, separators=(",", ":"))

    def compute() -> Any:
        return SERVICE.get_transfer_recommendations(**options)

    if q.force_refresh:
        # Re-run the recommendation search with the current inputs. Shared projections
        # have their own data fingerprint and lifetime and serve other managers too.
        SERVICE._resp_cache.pop(key, None)
    return SERVICE._cached(key, 45, compute, max_stale=45)


def parse_swaps(raw: str) -> list[tuple[int, int]] | None:
    """`out:in,out:in` -> [(out, in), ...]; malformed pairs are skipped (max 15)."""
    out: list[tuple[int, int]] = []
    for part in (raw or "").split(",")[:15]:
        a, _, b = part.partition(":")
        if a.strip().isdigit() and b.strip().isdigit():
            out.append((int(a), int(b)))
    return out or None


_VALID_MULTI_GW_CHIPS = {"wildcard", "freehit", "bboost", "3xc"}


def _chip_plan(h: "FPLRequestHandler", m: re.Match, q: Query) -> Any:
    team_id, mw = int(m.group(1)), q.mw()
    return SERVICE._cached(f"chip_plan:{team_id}:{_mw_key(mw)}", 600, lambda: SERVICE.get_chip_plan(team_id, model_weights=mw))


def _multi_gw_plan(h: "FPLRequestHandler", m: re.Match, q: Query) -> Any:
    team_id = int(m.group(1))
    if team_id <= 0:
        raise HTTPError("team_id ต้องเป็นจำนวนเต็มบวก", 400)

    horizon_raw = q.get_str("horizon", "").strip()
    if horizon_raw == "":
        horizon = 6
    else:
        try:
            horizon = int(horizon_raw)
        except ValueError as exc:
            raise HTTPError("horizon ต้องอยู่ระหว่าง 2–8 GW", 400) from exc
        if not (2 <= horizon <= 8):
            raise HTTPError("horizon ต้องอยู่ระหว่าง 2–8 GW", 400)

    chips_raw = q.get_str("chips", "").strip().lower()
    if chips_raw in ("", "auto"):
        chips_list: list[str] | None = None
        chips_key = "auto"
    elif chips_raw == "none":
        chips_list = []
        chips_key = "none"
    else:
        tokens = [tok.strip() for tok in chips_raw.split(",") if tok.strip()]
        invalid = [tok for tok in tokens if tok not in _VALID_MULTI_GW_CHIPS]
        if invalid:
            raise HTTPError(
                "ชื่อชิปไม่ถูกต้อง (รองรับ wildcard, freehit, bboost, 3xc)",
                400,
            )
        chips_list = list(dict.fromkeys(tokens))
        chips_key = ",".join(sorted(chips_list))

    ft_ov = q.get_int("ft")
    if ft_ov is not None and not (0 <= ft_ov <= 5):
        raise HTTPError("ft ต้องอยู่ระหว่าง 0–5", 400)

    bank_ov = q.get_int("bank")
    if bank_ov is not None and bank_ov < 0:
        raise HTTPError("bank ต้องไม่ติดลบ", 400)

    def _parse_id_list(param_name: str, max_items: int) -> list[int]:
        raw = q.get_str(param_name, "").strip()
        if not raw:
            return []
        out_ids: list[int] = []
        for tok in raw.split(","):
            tok = tok.strip()
            if not tok:
                continue
            try:
                val = int(tok)
            except ValueError as exc:
                raise HTTPError(f"{param_name} ต้องเป็นรหัสนักเตะจำนวนเต็มบวก", 400) from exc
            if val <= 0:
                raise HTTPError(f"{param_name} ต้องเป็นรหัสนักเตะจำนวนเต็มบวก", 400)
            out_ids.append(val)
        return list(dict.fromkeys(out_ids))[:max_items]

    locked_ids = _parse_id_list("locked", 15)
    banned_ids = _parse_id_list("banned", 50)

    pin_raw = q.get_str("pin", "").strip().lower()
    pinned_chips: dict[str, int] = {}
    if pin_raw:
        used_gws: set[int] = set()
        for pair in pin_raw.split(","):
            pair = pair.strip()
            if not pair:
                continue
            if ":" not in pair:
                raise HTTPError("pin ต้องอยู่ในรูปแบบ chip:gw เช่น wildcard:24", 400)
            chip_tok, gw_tok = pair.split(":", 1)
            chip_tok = chip_tok.strip()
            if chip_tok not in _VALID_MULTI_GW_CHIPS:
                raise HTTPError("ชื่อชิปใน pin ไม่ถูกต้อง (รองรับ wildcard, freehit, bboost, 3xc)", 400)
            try:
                gw_num = int(gw_tok.strip())
            except ValueError as exc:
                raise HTTPError("gw ใน pin ต้องอยู่ระหว่าง 1–38", 400) from exc
            if not (1 <= gw_num <= 38):
                raise HTTPError("gw ใน pin ต้องอยู่ระหว่าง 1–38", 400)
            if gw_num in used_gws:
                raise HTTPError("ห้ามปักหมุดหลายชิปใน GW เดียวกัน", 400)
            pinned_chips[chip_tok] = gw_num
            used_gws.add(gw_num)

    locked_key = ",".join(str(x) for x in sorted(locked_ids))
    banned_key = ",".join(str(x) for x in sorted(banned_ids))
    pin_key = ",".join(f"{k}:{v}" for k, v in sorted(pinned_chips.items()))

    mw = q.mw()
    if q.force_refresh:
        SERVICE._invalidate_prefix("base_proj:")
        return SERVICE.get_multi_gw_plan(
            team_id=team_id,
            horizon=horizon,
            chips=chips_list,
            ft_override=ft_ov,
            bank_override=bank_ov,
            model_weights=mw,
            locked_ids=locked_ids or None,
            banned_ids=banned_ids or None,
            pinned_chips=pinned_chips or None,
        )

    cache_key = (
        f"multi_gw_plan:{team_id}:{horizon}:{chips_key}:{ft_ov}:{bank_ov}:"
        f"{locked_key}:{banned_key}:{pin_key}:{_mw_key(mw)}"
    )
    return SERVICE._cached(
        cache_key,
        600,
        lambda: SERVICE.get_multi_gw_plan(
            team_id=team_id,
            horizon=horizon,
            chips=chips_list,
            ft_override=ft_ov,
            bank_override=bank_ov,
            model_weights=mw,
            locked_ids=locked_ids or None,
            banned_ids=banned_ids or None,
            pinned_chips=pinned_chips or None,
        ),
    )


def _creator(h: "FPLRequestHandler", m: re.Match, q: Query) -> Any:
    cid = int(m.group(1))
    # Each call rebuilds league-wide projections; the creators tab asks for ~17 at once.
    return SERVICE._cached(f"creator:{cid}", 600, lambda: SERVICE.get_creator_team(cid))


def _creators_ranks(h: "FPLRequestHandler", m: re.Match, q: Query) -> Any:
    raw = q.get_str("ids")
    ids = sorted({int(x) for x in raw.split(",") if x.strip().isdigit() and int(x) > 0})[:40]
    if not ids:
        return {"ranks": {}}
    key = f"creators_ranks:{','.join(str(x) for x in ids)}"
    return SERVICE._cached(key, 1800, lambda: SERVICE.get_creator_ranks(ids))


def _fixtures(h: "FPLRequestHandler", m: re.Match, q: Query) -> Any:
    horizon = q.get_int("horizon", 6) or 6
    return SERVICE._cached(f"fixtures:{horizon}", 300, lambda: SERVICE.get_fixtures_data(horizon=horizon))


def _fixture_swing(h: "FPLRequestHandler", m: re.Match, q: Query) -> Any:
    hz_raw = q.get_str("horizon", "").strip()
    horizon = 10 if hz_raw == "" else int(hz_raw)
    if not (4 <= horizon <= 15):
        raise HTTPError("horizon ต้องอยู่ระหว่าง 4–15 GW", 400)
    win_raw = q.get_str("window", "").strip()
    window = 4 if win_raw == "" else int(win_raw)
    if not (2 <= window <= 6):
        raise HTTPError("window ต้องอยู่ระหว่าง 2–6 GW", 400)
    return SERVICE._cached(
        f"fixture_swing:{horizon}:{window}",
        300,
        lambda: SERVICE.get_fixture_swing_data(horizon=horizon, window=window),
    )


def _rotation_pairs(h: "FPLRequestHandler", m: re.Match, q: Query) -> Any:
    horizon = max(4, min(8, q.get_int("horizon", 6) or 6))  # clamped 4..8
    pos = (q.get_str("pos", "DEF") or "DEF").upper()
    if pos not in ("GK", "DEF", "MID"):
        raise HTTPError("pos ต้องเป็น GK / DEF / MID", 400)
    # Single-layer cache: only wrapped here, not again inside the service method.
    return SERVICE._cached(
        f"rotation_pairs:{horizon}:{pos}",
        300,
        lambda: SERVICE.get_rotation_pairs(horizon=horizon, pos=pos),
    )


def _player_history(h: "FPLRequestHandler", m: re.Match, q: Query) -> Any:
    eid = int(m.group(1))
    mw = q.mw()
    return SERVICE._cached(f"player_history:{eid}:{_mw_key(mw)}", 900, lambda: SERVICE.get_player_history(eid, model_weights=mw))


def _gw_review(h: "FPLRequestHandler", m: re.Match, q: Query) -> Any:
    team_id, gw = int(m.group(1)), _validate_gw(q.get_int("gw"))
    return SERVICE._cached(f"gw_review:{team_id}:{gw}", 300, lambda: SERVICE.get_gw_review(team_id, gw))


def _post_gw_review(h: "FPLRequestHandler", m: re.Match, q: Query) -> Any:
    team_id = q.get_int("team_id")
    if not team_id or team_id <= 0:
        raise HTTPError("กรุณาระบุ team_id ที่ถูกต้อง", 400)
    gw = _validate_gw(q.get_int("gw"))
    return SERVICE._cached(f"post_gw_review:{team_id}:{gw}", 300, lambda: SERVICE.get_post_gw_review(team_id, gw))


def _post_gw_trend(h: "FPLRequestHandler", m: re.Match, q: Query) -> Any:
    team_id = q.get_int("team_id")
    if not team_id or team_id <= 0:
        raise HTTPError("กรุณาระบุ team_id ที่ถูกต้อง", 400)
    return SERVICE._cached(f"post_gw_trend:{team_id}", 600, lambda: SERVICE.get_post_gw_trend(team_id))


def _season_wrapped(h: "FPLRequestHandler", m: re.Match, q: Query) -> Any:
    team_id = q.get_int("team_id")
    if not team_id or team_id <= 0:
        raise HTTPError("กรุณาระบุ team_id ที่ถูกต้อง", 400)
    # Cache lives in the service layer only (FPLService.get_season_wrapped): no _cached() here.
    return SERVICE.get_season_wrapped(team_id)


def _model_eval(h: "FPLRequestHandler", m: re.Match, q: Query) -> Any:
    gw = _validate_gw(q.get_int("gw"))
    return SERVICE._cached(f"model_eval:{gw}", 1800, lambda: SERVICE.get_model_gw_eval(gw))


def _live(h: "FPLRequestHandler", m: re.Match, q: Query) -> Any:
    lid = int(m.group(1))
    if q.force_refresh:
        val = SERVICE.get_live_team_points(lid, force_refresh=True)
        SERVICE._resp_cache[f"live:{lid}"] = (time.time(), val)
        return val
    return SERVICE._cached(f"live:{lid}", 30, lambda: SERVICE.get_live_team_points(lid), max_stale=90)


def _rivals(h: "FPLRequestHandler", m: re.Match, q: Query) -> Any:
    league_id, team_id = int(m.group(1)), q.get_int("team")
    if not team_id:
        raise HTTPError("กรุณาระบุ team (Team ID ของคุณ)", 400)
    scope = q.get_str("scope", "near")
    if scope not in ("near", "top", "all", "above"):
        raise HTTPError("scope ต้องเป็น near / top / all / above", 400)
    mw = q.mw()
    return SERVICE._cached(
        f"rivals:{league_id}:{team_id}:{scope}:{_mw_key(mw)}",
        300,
        lambda: SERVICE.get_league_rivals(league_id, team_id, scope, model_weights=mw),
    )


def _players(h: "FPLRequestHandler", m: re.Match, q: Query) -> Any:
    pos = q.get_int("pos")
    team_id = q.get_int("team")
    max_cost = q.get_int("max_cost")
    query = q.get_str("q")
    sort_by = q.get_str("sort", "horizon")
    limit = max(1, min(500, q.get_int("limit", 60) or 60))
    horizon = max(1, min(38, q.get_int("horizon", 6) or 6))
    mw = q.mw()

    slim = q.get_str("slim", "") in ("1", "true")

    def build() -> dict[str, Any]:
        return SERVICE.get_players_list(
            pos=pos,
            team_id=team_id,
            max_cost=max_cost,
            query=query,
            sort_by=sort_by,
            limit=limit,
            horizon=horizon,
            model_weights=mw,
            slim=slim,
        )

    if q.force_refresh:
        SERVICE._invalidate_prefix("base_proj:")
        return build()
    cache_key = f"players:{pos}:{team_id}:{max_cost}:{query}:{sort_by}:{limit}:{horizon}:{int(slim)}:{_mw_key(mw)}"
    return SERVICE._cached(cache_key, 120, build)


def _compare(h: "FPLRequestHandler", m: re.Match, q: Query) -> Any:
    id1, id2 = q.get_int("id1"), q.get_int("id2")
    if not id1 or not id2 or id1 <= 0 or id2 <= 0:
        raise HTTPError("กรุณาระบุ id1 และ id2", 400)
    hz = q.get_int("horizon", 6)
    return SERVICE.compare_players(id1, id2, horizon=hz if hz is not None else 6, model_weights=q.mw())


def _injuries(h: "FPLRequestHandler", m: re.Match, q: Query) -> Any:
    min_eo_str = q.get_str("min_eo", "0")
    return SERVICE.get_injuries_report(
        min_eo=float(min_eo_str) if min_eo_str != "" else 0.0,
        status_filter=q.get_str("status", "all"),
    )


_health_warm_lock = threading.Lock()

# The site sends the admin's live model weights (Firestore app_config/model_weights) with every
# xPts request, and caches are keyed by them. Warming with default weights filled keys no visitor
# ever asked for, so after each restart the first visitor paid the whole compute (~2 min seen).
_LIVE_MW_URL = (
    "https://firestore.googleapis.com/v1/projects/pes-nbcc-2026/databases/(default)/documents/app_config/model_weights"
)
_MW_ORDER = ("prev_max", "l5", "season", "l3", "l1", "l10", "venue")
_live_mw_cache: dict[str, Any] = {"at": 0.0, "value": ""}


def live_mw_param() -> str:
    """`mw` query value the frontend sends (e.g. "5,30,20,20,10,15,50"); "" if unavailable."""
    if time.time() - _live_mw_cache["at"] < 600:
        return _live_mw_cache["value"]
    value = ""
    try:
        import urllib.request

        with urllib.request.urlopen(_LIVE_MW_URL, timeout=8) as resp:
            fields = json.load(resp).get("fields", {})
        nums = []
        for k in _MW_ORDER:
            f = fields.get(k) or {}
            v = f.get("integerValue", f.get("doubleValue"))
            if v is None:
                raise ValueError(f"missing {k}")
            n = float(v)
            nums.append(str(int(n)) if n.is_integer() else str(n))
        value = ",".join(nums)
    except Exception as exc:  # warm-up must never fail because of this
        print(f"[warm] live model weights unavailable: {exc}", flush=True)
        value = _live_mw_cache["value"]
    _live_mw_cache.update(at=time.time(), value=value)
    return value


def warm_routes(h: Any = None) -> None:
    """Run the heavy GET routes with exactly the query strings the site sends, so caches hit."""
    mw = live_mw_param()
    mwq = f"mw={mw}" if mw else ""
    jobs = [
        ("/api/overview", mwq),
        ("/api/team/100", f"horizon=5&{mwq}"),
        ("/api/chip-plan/100", mwq),
        ("/api/injuries", "min_eo=0&status=all"),
        ("/api/fixtures", "horizon=24"),
        ("/api/standings", ""),
    ]
    for path, qs in jobs:
        hit = match_get_route(path)
        if not hit:
            continue
        try:
            hit[0](h, hit[1], Query(qs.strip("&")))
        except Exception as exc:
            print(f"[warm] {path} failed: {exc}", flush=True)


def _health(h: "FPLRequestHandler", m: re.Match, q: Query) -> Any:
    """Cheap liveness answer for uptime pingers; also re-warms the heavy caches in the background
    (stale-while-revalidate keeps them fresh), so real visitors never pay the compute."""

    def _warm() -> None:
        if not _health_warm_lock.acquire(blocking=False):
            return
        try:
            warm_routes(h)
        finally:
            _health_warm_lock.release()

    threading.Thread(target=_warm, daemon=True).start()
    return {"ok": True}


GET_ROUTES: list[tuple[re.Pattern[str], Any]] = [
    (re.compile(p), fn)
    for p, fn in [
        (r"/api/health", _health),
        (r"/api/client-errors", _client_errors),
        (r"/api/cache-stats", _cache_stats),
        (r"/api/live-injury-news", _live_injury_news),
        (r"/api/overview", lambda h, m, q: SERVICE._cached(f"overview:{_mw_key(q.mw())}", 300, lambda: SERVICE.get_overview(model_weights=q.mw()))),
        (r"/api/season-wrapped", _season_wrapped),
        (r"/api/team/(\d+)", _team),
        (r"/api/transfers/(\d+)", _transfers),
        (r"/api/chip-plan/(\d+)", _chip_plan),
        (r"/api/multi-gw-plan/(\d+)", _multi_gw_plan),
        (r"/api/creator/(\d+)", _creator),
        (r"/api/creators/ranks", _creators_ranks),
        (r"/api/fixtures", _fixtures),
        (r"/api/fixture-swing", _fixture_swing),
        (r"/api/rotation-pairs", _rotation_pairs),
        (
            r"/api/standings",
            lambda h, m, q: SERVICE._cached(
                f"standings:{q.get_int('from_gw') or 0}:{q.get_int('to_gw') or 0}:{q.get_int('last_matches') or 0}",
                300,
                lambda: SERVICE.get_standings_data(
                    from_gw=q.get_int("from_gw"),
                    to_gw=q.get_int("to_gw"),
                    last_matches=q.get_int("last_matches"),
                ),
            ),
        ),
        (r"/api/league/(\d+)/rivals", _rivals),
        (
            r"/api/league/(\d+)/history",
            lambda h, m, q: (
                SERVICE.get_league_prize_history(int(m.group(1)))
                if q.force_refresh
                else SERVICE._cached(
                    f"league_history:{int(m.group(1))}",
                    60,
                    lambda: SERVICE.get_league_prize_history(int(m.group(1))),
                )
            ),
        ),
        (
            r"/api/league/(\d+)/deep-scan",
            lambda h, m, q: SERVICE._cached(
                f"league_deep_scan:{int(m.group(1))}",
                21600,
                lambda: SERVICE.get_league_deep_scan(int(m.group(1))),
            ),
        ),
        (r"/api/league/(\d+)", lambda h, m, q: SERVICE.get_league_standings(int(m.group(1)))),
        (r"/api/player-history/(\d+)", _player_history),
        (r"/api/gw-review/(\d+)", _gw_review),
        (r"/api/post-gw-review", _post_gw_review),
        (r"/api/post-gw-trend", _post_gw_trend),
        (r"/api/model-eval", _model_eval),
        (r"/api/live/(\d+)", _live),
        (r"/api/players", _players),
        (r"/api/compare", _compare),
        (r"/api/injuries", _injuries),
        (r"/api/set-pieces", lambda h, m, q: SERVICE._cached("set_pieces", 1800, SERVICE.get_set_piece_matrix)),
        (r"/api/backtest", lambda h, m, q: SERVICE._cached("backtest", 1800, SERVICE.get_model_backtest)),
        (
            r"/api/nbcc-gw-details",
            lambda h, m, q: SERVICE.get_nbcc_gw_details(q.get_int("league_id") or 0, q.get_int("gw") or 0),
        ),
    ]
]

POST_ROUTES: dict[str, Any] = {
    "/api/simulate-transfers": lambda payload: SERVICE.simulate_transfers(payload, model_weights=parse_mw(payload.get("mw"))),
    "/api/optimize-squad": lambda payload: SERVICE.optimize_squad(payload),
    "/api/multi-gw-plan": lambda payload: SERVICE.evaluate_multi_gw_plan(payload),
}


def match_get_route(path: str) -> tuple[Any, re.Match] | None:
    for pattern, fn in GET_ROUTES:
        m = pattern.fullmatch(path)
        if m:
            return fn, m
    return None


class FPLRequestHandler(BaseHTTPRequestHandler):
    """HTTP Request Handler serving both REST API and static frontend files."""

    server_version = "FPLStrategistPro/1.0"

    def log_message(self, format: str, *args: Any) -> None:
        # Keep console output concise
        pass

    def _client_ip(self) -> str:
        return (self.headers.get("X-Forwarded-For") or self.client_address[0] or "").split(",")[0].strip()

    def _send_cors_headers(self) -> None:
        origin = (self.headers.get("Origin") or "").strip()
        if origin in ALLOWED_ORIGINS:
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Vary", "Origin")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, X-Admin-Token, If-None-Match")
        self.send_header("Access-Control-Expose-Headers", "ETag")

    def do_OPTIONS(self) -> None:
        self.send_response(HTTPStatus.NO_CONTENT)
        self._send_cors_headers()
        self.end_headers()

    def _send_json(self, data: Any, status: int = 200, cache_control: str | None = None) -> None:
        raw_body = json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        if cache_control is None:
            path = (self.path or "").split("?", 1)[0]
            if status == 200 and path in ("/api/backtest", "/api/set-pieces", "/api/model-eval"):
                cache_control = "public, max-age=900, stale-while-revalidate=1800"
            elif status == 200 and path == "/api/fixtures":
                cache_control = "public, max-age=180, stale-while-revalidate=300"
            elif status == 200 and path.startswith(("/api/post-gw-review", "/api/post-gw-trend", "/api/gw-review")):
                cache_control = "private, max-age=300, stale-while-revalidate=600"
            else:
                cache_control = "no-store"

        etag: str | None = None
        if status == 200 and self.command in ("GET", "HEAD"):
            etag = f'W/"{hashlib.sha1(raw_body).hexdigest()[:16]}"'
            inm = (self.headers.get("If-None-Match") or "").strip()
            if inm and any(tok.strip() in (etag, "*") for tok in inm.split(",")):
                self.send_response(HTTPStatus.NOT_MODIFIED)
                self._send_cors_headers()
                self.send_header("ETag", etag)
                self.send_header("Cache-Control", cache_control)
                self.send_header("Vary", "Accept-Encoding")
                self.end_headers()
                return

        use_gzip = len(raw_body) > 1024 and "gzip" in (self.headers.get("Accept-Encoding") or "").lower()
        body = gzip.compress(raw_body, compresslevel=6) if use_gzip else raw_body
        self.send_response(status)
        self._send_cors_headers()
        self.send_header("Content-Type", "application/json; charset=utf-8")
        if etag:
            self.send_header("ETag", etag)
        if use_gzip:
            self.send_header("Content-Encoding", "gzip")
        self.send_header("Vary", "Accept-Encoding")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", cache_control)
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def _send_error_json(self, message: str, status: int = 400) -> None:
        self._send_json({"error": message}, status=status)

    def _read_json_body(self) -> dict[str, Any]:
        length = int(self.headers.get("Content-Length", "0") or 0)
        if length <= 0:
            return {}
        if length > MAX_POST_BYTES:
            raise HTTPError("ขนาดข้อมูลคำขอเกินกำหนด", 413)
        raw = self.rfile.read(length)
        return json.loads(raw.decode("utf-8"))

    def do_GET(self) -> None:
        parsed = urlparse(self.path)
        path = parsed.path
        if not path.startswith("/api/"):
            return self._serve_static(path)
        try:
            q = Query(parsed.query)
            if path != "/api/health":
                ip = self._client_ip()
                _check_rate_limit(ip, "get", 120, 60)
                if q.force_refresh:
                    _check_rate_limit(ip, "refresh", 10, 60)
            hit = match_get_route(path)
            if not hit:
                return self._send_error_json(NOT_FOUND_MSG, status=404)
            fn, m = hit
            return self._send_json(fn(self, m, q))
        except HTTPError as exc:
            return self._send_error_json(str(exc), status=exc.status)
        except FPLAPIError as exc:
            return self._send_error_json(str(exc), status=exc.status_code)
        except ValueError as exc:
            return self._send_error_json(f"พารามิเตอร์ไม่ถูกต้อง: {exc}", status=400)
        except Exception as exc:
            print(f"[500] {path}: {exc!r}", flush=True)
            return self._send_error_json("เกิดข้อผิดพลาดภายในเซิร์ฟเวอร์ กรุณาลองใหม่อีกครั้ง", status=500)

    def do_HEAD(self) -> None:
        # Uptime monitors often probe with HEAD; answer API paths like GET minus the body.
        if urlparse(self.path).path.startswith("/api/"):
            return self.do_GET()
        self.send_response(HTTPStatus.OK)
        self._send_cors_headers()
        self.end_headers()

    def do_POST(self) -> None:
        parsed = urlparse(self.path)
        path = parsed.path
        ip = self._client_ip()
        if path == "/api/client-error":
            # Sent as text/plain JSON (no CORS preflight); never fails loudly toward the browser.
            try:
                _check_rate_limit(ip, "err", 30, 60)
                data = self._read_json_body()
            except (HTTPError, ValueError, UnicodeDecodeError):
                data = {}
            CLIENT_ERRORS.add(data if isinstance(data, dict) else {}, ip)
            return self._send_json({"ok": True})
        try:
            _check_rate_limit(ip, "post", 10, 60)
            payload = self._read_json_body()
            fn = POST_ROUTES.get(path)
            if not fn:
                return self._send_error_json(NOT_FOUND_MSG, status=404)
            return self._send_json(fn(payload))
        except HTTPError as exc:
            return self._send_error_json(str(exc), status=exc.status)
        except FPLAPIError as exc:
            return self._send_error_json(str(exc), status=exc.status_code)
        except (ValueError, KeyError, json.JSONDecodeError) as exc:
            return self._send_error_json(f"ข้อมูลคำขอไม่ถูกต้อง: {exc}", status=400)
        except Exception as exc:
            print(f"[500] {path}: {exc!r}", flush=True)
            return self._send_error_json("เกิดข้อผิดพลาดภายในเซิร์ฟเวอร์ กรุณาลองใหม่อีกครั้ง", status=500)

    def _serve_static(self, req_path: str) -> None:
        rel = "index.html" if req_path in ("", "/") else req_path.lstrip("/")
        target = (STATIC_DIR / rel).resolve()
        if not str(target).startswith(str(STATIC_DIR.resolve())) or not target.is_file():
            self.send_error(HTTPStatus.NOT_FOUND, "File not found")
            return

        ctype, _ = mimetypes.guess_type(str(target))
        if target.suffix == ".js":
            ctype = "application/javascript; charset=utf-8"
        elif target.suffix == ".css":
            ctype = "text/css; charset=utf-8"
        elif target.suffix == ".html":
            ctype = "text/html; charset=utf-8"
        elif target.suffix == ".json":
            ctype = "application/manifest+json; charset=utf-8" if target.name == "manifest.json" else "application/json; charset=utf-8"
        elif target.suffix == ".svg":
            ctype = "image/svg+xml"
        elif not ctype:
            ctype = "application/octet-stream"

        data = target.read_bytes()
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


def run_server(host: str | None = None, port: int | None = None) -> None:
    bind_port = port or int(os.environ.get("PORT", "8000"))
    bind_host = host or ("0.0.0.0" if os.environ.get("PORT") else "127.0.0.1")
    server = ThreadingHTTPServer((bind_host, bind_port), FPLRequestHandler)
    print(f"FPL NBA running at http://{bind_host}:{bind_port}", flush=True)

    def _warm_up() -> None:
        t0 = time.time()
        try:
            # Transfer recommendations use projections through eight GWs even with a shorter view.
            SERVICE._load_projections(horizon=8, model_weights=parse_mw(live_mw_param()))
        except Exception as exc:
            print(f"[warmup] transfer projections failed: {exc}", flush=True)
        warm_routes()  # what the first visitor will actually request
        print(f"[warmup] site routes (live weights) {time.time() - t0:.0f}s", flush=True)
        for name, fn in [
            (f"overview:{_mw_key(None)}", SERVICE.get_overview),
            ("fixtures:6", lambda: SERVICE.get_fixtures_data(horizon=6)),
            ("players:40", lambda: SERVICE.get_players_list(limit=40)),
            ("standings", SERVICE.get_standings_data),
            ("set_pieces", SERVICE.get_set_piece_matrix),
        ]:
            try:
                SERVICE._cached(name, 600, fn)
            except Exception as exc:
                print(f"[warmup] {name} failed: {exc}", flush=True)
        # Heaviest last: shared WC/FH squads for the Chip Planner
        try:
            t0 = time.time()
            n = SERVICE.warm_chip_squads()
            print(f"[warmup] chip squads: {n} solves in {time.time() - t0:.0f}s", flush=True)
        except Exception as exc:
            print(f"[warmup] chip squads failed: {exc}", flush=True)

    threading.Thread(target=_warm_up, daemon=True).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
