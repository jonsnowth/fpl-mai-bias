"""Post-GW review: what the manager's decisions were worth once the points are in.

All inputs are raw FPL API payloads, so the function is pure and testable offline:
- picks:   /entry/{id}/event/{gw}/picks/   (picks, active_chip, automatic_subs, entry_history)
- live:    {element_id: total_points} from /event/{gw}/live/
- elements: bootstrap elements by id (web_name, element_type, team)
- transfers: /entry/{id}/transfers/ (all of them; filtered to this GW here)
- event:   the bootstrap event for this GW (average_entry_score, highest_score)
"""

from __future__ import annotations

import gzip
import json
import re
from pathlib import Path
from typing import Any

import numpy as np

from .chips import combine_gw_pmf
from .model import build_player_projections
from .optimizer import VALID_FORMATIONS

DEFAULT_SNAPSHOTS_DIR = Path(".bt_cache/snapshots")
DEFAULT_LEGACY_DIR = Path(".bt_cache")

# In-memory projection cache keyed by (resolved_snapshots_dir, gw)
_PROJ_CACHE: dict[tuple[str, int], dict[int, dict[str, Any]]] = {}

_SNAP_PRE_RE = re.compile(r"^gw(\d+)_pre\.json\.gz$")
_SNAP_ACT_RE = re.compile(r"^gw(\d+)_actuals\.json\.gz$")


def _name(elements: dict[int, dict[str, Any]], eid: int) -> str:
    return str((elements.get(eid) or {}).get("web_name", eid))


def _pos(elements: dict[int, dict[str, Any]], eid: int) -> int:
    return int((elements.get(eid) or {}).get("element_type", 0) or 0)


def best_xi_points(squad: list[int], live: dict[int, int], elements: dict[int, dict[str, Any]]) -> tuple[int, list[int]]:
    """Highest-scoring valid XI (1 GK + legal formation) from the 15, using actual points."""
    by_pos: dict[int, list[int]] = {1: [], 2: [], 3: [], 4: []}
    for eid in squad:
        p = _pos(elements, eid)
        if p in by_pos:
            by_pos[p].append(eid)
    for p in by_pos:
        by_pos[p].sort(key=lambda e: live.get(e, 0), reverse=True)
    best: tuple[int, list[int]] = (-1, [])
    if not by_pos[1]:
        return 0, []
    for d, m, f in VALID_FORMATIONS:
        if len(by_pos[2]) < d or len(by_pos[3]) < m or len(by_pos[4]) < f:
            continue
        xi = by_pos[1][:1] + by_pos[2][:d] + by_pos[3][:m] + by_pos[4][:f]
        pts = sum(live.get(e, 0) for e in xi)
        if pts > best[0]:
            best = (pts, xi)
    return best if best[0] >= 0 else (0, [])


def review_gameweek(
    gw: int,
    picks: dict[str, Any],
    live: dict[int, int],
    elements: dict[int, dict[str, Any]],
    transfers: list[dict[str, Any]],
    event: dict[str, Any] | None = None,
    prev_overall_rank: int | None = None,
    minutes: dict[int, int] | None = None,
) -> dict[str, Any]:
    plist = sorted(picks.get("picks", []), key=lambda p: int(p.get("position", 0)))
    chip = picks.get("active_chip")
    eh = picks.get("entry_history", {}) or {}
    squad = [int(p["element"]) for p in plist]

    # Final XI after automatic substitutions (FPL applies them before scoring)
    starters = [int(p["element"]) for p in plist if int(p.get("position", 0)) <= 11]
    bench = [int(p["element"]) for p in plist if int(p.get("position", 0)) > 11]
    for sub in picks.get("automatic_subs", []) or []:
        out_id, in_id = int(sub["element_out"]), int(sub["element_in"])
        if out_id in starters and in_id in bench:
            starters[starters.index(out_id)] = in_id
            bench[bench.index(in_id)] = out_id
    xi_pts = sum(live.get(e, 0) for e in starters)
    bench_pts = sum(live.get(e, 0) for e in bench)

    # Captain (vice takes over automatically if the captain didn't play; FPL already moved the armband)
    cap_pick = next((p for p in plist if p.get("is_captain")), None)
    vice_pick = next((p for p in plist if p.get("is_vice_captain")), None)
    cap_mult = 3 if chip == "3xc" else 2
    cap_id = int(cap_pick["element"]) if cap_pick else None
    cap_absent = cap_id is not None and (
        cap_id not in starters or (minutes is not None and minutes.get(cap_id, 0) == 0)
    )
    if cap_absent and vice_pick and int(vice_pick["element"]) in starters:
        cap_id = int(vice_pick["element"])
    cap_pts = live.get(cap_id, 0) if cap_id else 0
    best_cap_id = max(starters, key=lambda e: live.get(e, 0)) if starters else None
    best_cap_pts = live.get(best_cap_id, 0) if best_cap_id else 0
    captain_missed = max(0, (best_cap_pts - cap_pts) * (cap_mult - 1))

    # Selection: points lost by the XI choice (not applicable with Bench Boost)
    optimal_pts, optimal_xi = best_xi_points(squad, live, elements)
    selection_lost = 0 if chip == "bboost" else max(0, optimal_pts - xi_pts)
    benched_better = (
        []
        if chip == "bboost"
        else [
            {"name": _name(elements, e), "points": live.get(e, 0)}
            for e in optimal_xi
            if e not in starters
        ]
    )

    # Transfers made for this GW (ignored for Free Hit / Wildcard: the whole team changed)
    gw_transfers = [t for t in transfers if int(t.get("event", 0) or 0) == gw]
    hit = int(eh.get("event_transfers_cost", 0) or 0)
    tr_rows = []
    for t in gw_transfers:
        ein, eout = int(t["element_in"]), int(t["element_out"])
        tr_rows.append(
            {
                "in": _name(elements, ein),
                "out": _name(elements, eout),
                "in_points": live.get(ein, 0),
                "out_points": live.get(eout, 0),
                "diff": live.get(ein, 0) - live.get(eout, 0),
            }
        )
    transfers_net = None if chip in ("freehit", "wildcard") else sum(r["diff"] for r in tr_rows) - hit

    points = int(eh.get("points", 0) or 0)
    avg = int((event or {}).get("average_entry_score", 0) or 0) or None
    high = int((event or {}).get("highest_score", 0) or 0) or None
    rank = int(eh.get("overall_rank", 0) or 0) or None

    return {
        "gw": gw,
        "points": points,
        "net_points": points - hit,
        "hit": hit,
        "chip": chip,
        "average": avg,
        "highest": high,
        "vs_average": (points - hit - avg) if avg else None,
        "overall_rank": rank,
        "rank_change": (prev_overall_rank - rank) if (rank and prev_overall_rank) else None,
        "captain": {
            "name": _name(elements, cap_id) if cap_id else None,
            "points": cap_pts,
            "multiplier": cap_mult,
            "best_name": _name(elements, best_cap_id) if best_cap_id else None,
            "best_points": best_cap_pts,
            "missed": captain_missed,
        },
        "bench_points": 0 if chip == "bboost" else bench_pts,
        "selection_lost": selection_lost,
        "benched_better": benched_better,
        "transfers": tr_rows,
        "transfers_net": transfers_net,
    }


# ---------------------------------------------------------------------------
# Snapshot Loader, Legacy Fallback & Fast Projection Cache
# ---------------------------------------------------------------------------


def _load_gzip_json(path: Path) -> dict[str, Any]:
    with gzip.open(path, "rt", encoding="utf-8") as fh:
        return json.load(fh)


def _save_gzip_json(path: Path, payload: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    with gzip.open(tmp, "wt", encoding="utf-8", compresslevel=6) as fh:
        json.dump(payload, fh, ensure_ascii=False, separators=(",", ":"))
    tmp.replace(path)


def _scan_legacy_actual_gws(legacy_dir: Path) -> set[int]:
    """Detect which GWs have historical rows in legacy .bt_cache/el_*.json files."""
    if not legacy_dir.exists():
        return set()
    sample_files = sorted(legacy_dir.glob("el_*.json"))[:15]
    if not sample_files:
        return set()
    gws: set[int] = set()
    for fp in sample_files:
        try:
            data = json.loads(fp.read_text(encoding="utf-8"))
        except Exception:
            continue
        for row in data.get("history", []) or []:
            r = int(row.get("round", 0) or 0)
            if r > 0:
                gws.add(r)
    return gws


def list_available_gws(
    snapshots_dir: Path = DEFAULT_SNAPSHOTS_DIR,
    legacy_dir: Path = DEFAULT_LEGACY_DIR,
) -> list[dict[str, Any]]:
    """List GWs with available actuals/pre-deadline snapshots (newest first)."""
    pre_gws: set[int] = set()
    act_gws: set[int] = set()
    if snapshots_dir.exists():
        for fp in snapshots_dir.iterdir():
            m = _SNAP_PRE_RE.match(fp.name)
            if m:
                pre_gws.add(int(m.group(1)))
            m = _SNAP_ACT_RE.match(fp.name)
            if m:
                act_gws.add(int(m.group(1)))

    legacy_gws = _scan_legacy_actual_gws(legacy_dir)
    all_gws = sorted(pre_gws | act_gws | legacy_gws, reverse=True)
    out: list[dict[str, Any]] = []
    for g in all_gws:
        has_snap_act = g in act_gws
        has_pre = g in pre_gws
        has_act = has_snap_act or (g in legacy_gws)
        source = "snapshot" if (has_snap_act or has_pre) else "legacy"
        out.append(
            {
                "gw": g,
                "has_pre_snapshot": has_pre,
                "has_actuals": has_act,
                "source": source,
            }
        )
    return out


def load_gw_actuals(
    gw: int,
    snapshots_dir: Path = DEFAULT_SNAPSHOTS_DIR,
    legacy_dir: Path = DEFAULT_LEGACY_DIR,
) -> dict[int, dict[str, int]] | None:
    """Load actual points & minutes per element_id from snapshot or legacy .bt_cache."""
    snap_path = snapshots_dir / f"gw{gw}_actuals.json.gz"
    if snap_path.exists():
        payload = _load_gzip_json(snap_path)
        live_raw = payload.get("live") or {}
        out: dict[int, dict[str, int]] = {}
        for el in live_raw.get("elements", []) or []:
            eid = int(el.get("id", 0) or 0)
            if not eid:
                continue
            stats = el.get("stats") or {}
            out[eid] = {
                "points": int(stats.get("total_points", 0) or 0),
                "minutes": int(stats.get("minutes", 0) or 0),
            }
        return out

    # Fallback: legacy .bt_cache/el_*.json (GW6-14 style)
    if legacy_dir.exists():
        el_files = sorted(legacy_dir.glob("el_*.json"))
        if el_files:
            out = {}
            for fp in el_files:
                try:
                    eid = int(fp.stem.split("_", 1)[1])
                    data = json.loads(fp.read_text(encoding="utf-8"))
                except Exception:
                    continue
                pts = 0
                mins = 0
                found = False
                for row in data.get("history", []) or []:
                    if int(row.get("round", 0) or 0) == int(gw):
                        found = True
                        pts += int(row.get("total_points", 0) or 0)
                        mins += int(row.get("minutes", 0) or 0)
                if found:
                    out[eid] = {"points": pts, "minutes": mins}
            if out:
                return out
    return None


def load_gw_elements(
    gw: int,
    snapshots_dir: Path = DEFAULT_SNAPSHOTS_DIR,
    legacy_dir: Path = DEFAULT_LEGACY_DIR,
    fallback_elements: dict[int, dict[str, Any]] | None = None,
) -> dict[int, dict[str, Any]]:
    """Load element metadata from pre snapshot -> legacy bootstrap -> fallback."""
    pre_path = snapshots_dir / f"gw{gw}_pre.json.gz"
    if pre_path.exists():
        boot = (_load_gzip_json(pre_path)).get("bootstrap") or {}
        elems = {int(e["id"]): e for e in boot.get("elements", []) or []}
        if elems:
            return elems

    leg_boot = legacy_dir / "bootstrap.json"
    if leg_boot.exists():
        try:
            boot = json.loads(leg_boot.read_text(encoding="utf-8"))
            elems = {int(e["id"]): e for e in boot.get("elements", []) or []}
            if elems:
                return elems
        except Exception:
            pass

    return dict(fallback_elements or {})


def _normalize_pmf(raw_pmf: dict[Any, Any] | None) -> dict[int, float]:
    if not raw_pmf:
        return {0: 1.0}
    out: dict[int, float] = {}
    for k, v in raw_pmf.items():
        try:
            ik = int(k)
            fv = float(v)
        except (TypeError, ValueError):
            continue
        if fv > 0.0:
            out[ik] = out.get(ik, 0.0) + fv
    if not out:
        return {0: 1.0}
    s = sum(out.values())
    if s > 0:
        out = {k: v / s for k, v in out.items()}
    return out


def _build_compact_projections(pre_payload: dict[str, Any], gw: int) -> dict[int, dict[str, Any]]:
    bootstrap = pre_payload.get("bootstrap") or {}
    fixtures = pre_payload.get("fixtures") or []
    market_odds = pre_payload.get("market_odds") or None
    proj_raw = build_player_projections(
        bootstrap=bootstrap,
        fixtures=fixtures,
        summaries={},
        next_gw=int(gw),
        horizon=1,
        market_odds=market_odds,
        include_pmfs=True,
    )
    players = proj_raw.get("players") or {}
    compact: dict[int, dict[str, Any]] = {}
    for eid_raw, p in players.items():
        eid = int(eid_raw)
        gw_xpts = p.get("gw_xpts") or {}
        xpts = float(gw_xpts.get(gw, gw_xpts.get(str(gw), p.get("next_gw_xpts", 0.0))) or 0.0)
        raw_pmfs = p.get("next_gw_pmfs") or []
        if raw_pmfs:
            combined = combine_gw_pmf(raw_pmfs)
            pmf = _normalize_pmf(combined.get("pmf"))
        else:
            pmf = {0: 1.0}
        compact[eid] = {
            "xpts": round(xpts, 4),
            "pmf": pmf,
            "web_name": str(p.get("web_name", eid)),
            "element_type": int(p.get("pos", p.get("element_type", 0)) or 0),
            "team": int(p.get("team_id", p.get("team", 0)) or 0),
        }
    return compact


def clear_projection_cache() -> None:
    """Clear the in-memory projection cache (useful in tests)."""
    _PROJ_CACHE.clear()


def get_cached_gw_projections(
    gw: int,
    snapshots_dir: Path = DEFAULT_SNAPSHOTS_DIR,
    force_rebuild: bool = False,
) -> dict[int, dict[str, Any]] | None:
    """Load/cache per-player xPts & GW PMF for a pre-deadline snapshot (<100ms on hit)."""
    gw_i = int(gw)
    key = (str(snapshots_dir.resolve()), gw_i)
    if not force_rebuild and key in _PROJ_CACHE:
        return _PROJ_CACHE[key]

    disk_cache = snapshots_dir / f"gw{gw_i}_proj_cache.json.gz"
    if not force_rebuild and disk_cache.exists():
        try:
            raw = _load_gzip_json(disk_cache)
            players_raw = raw.get("players") or {}
            parsed: dict[int, dict[str, Any]] = {}
            for eid_s, entry in players_raw.items():
                eid = int(eid_s)
                parsed[eid] = {
                    "xpts": float(entry.get("xpts", 0.0) or 0.0),
                    "pmf": _normalize_pmf(entry.get("pmf")),
                    "web_name": str(entry.get("web_name", eid)),
                    "element_type": int(entry.get("element_type", 0) or 0),
                    "team": int(entry.get("team", 0) or 0),
                }
            _PROJ_CACHE[key] = parsed
            return parsed
        except Exception:
            pass

    pre_path = snapshots_dir / f"gw{gw_i}_pre.json.gz"
    if not pre_path.exists():
        return None

    pre_payload = _load_gzip_json(pre_path)
    compact = _build_compact_projections(pre_payload, gw_i)

    # Persist compact cache to disk atomically
    serializable = {
        "gw": gw_i,
        "players": {
            str(eid): {
                "xpts": v["xpts"],
                "pmf": {str(k): round(float(prob), 8) for k, prob in v["pmf"].items() if prob > 1e-9},
                "web_name": v["web_name"],
                "element_type": v["element_type"],
                "team": v["team"],
            }
            for eid, v in compact.items()
        },
    }
    try:
        _save_gzip_json(disk_cache, serializable)
    except Exception:
        pass

    _PROJ_CACHE[key] = compact
    return compact


# ---------------------------------------------------------------------------
# Exact PMF Convolution & Post-GW Review (Luck vs Skill Scorecard)
# ---------------------------------------------------------------------------


def _scale_pmf(pmf: dict[int, float], multiplier: int) -> dict[int, float]:
    """Scale discrete PMF support by integer multiplier (preserving negative scores)."""
    norm = _normalize_pmf(pmf)
    if multiplier == 1:
        return norm
    out: dict[int, float] = {}
    for k, prob in norm.items():
        sk = int(k) * int(multiplier)
        out[sk] = out.get(sk, 0.0) + prob
    return out


def _convolve_team_pmfs(pmfs: list[dict[int, float]]) -> tuple[int, np.ndarray]:
    """Exact convolution of player PMFs using np.convolve, preserving negative support."""
    if not pmfs:
        return 0, np.array([1.0], dtype=float)

    def _to_arr(pmf: dict[int, float]) -> tuple[int, np.ndarray]:
        norm = _normalize_pmf(pmf)
        lo = min(norm.keys())
        hi = max(norm.keys())
        arr = np.zeros(hi - lo + 1, dtype=float)
        for k, v in norm.items():
            arr[k - lo] += float(v)
        s = arr.sum()
        if s > 0:
            arr /= s
        else:
            arr[0 - lo] = 1.0
        return lo, arr

    lo_acc, acc = _to_arr(pmfs[0])
    for nxt in pmfs[1:]:
        lo_n, arr_n = _to_arr(nxt)
        lo_acc += lo_n
        acc = np.convolve(acc, arr_n)
    s = acc.sum()
    if s > 0:
        acc /= s
    return lo_acc, acc


def _pmf_stats_and_midp(lo_acc: int, acc: np.ndarray, actual_pts: int) -> dict[str, float]:
    """Compute mean, P10/P50/P90, and Mid-p CDF percentile for actual_pts."""
    pts = np.arange(lo_acc, lo_acc + len(acc), dtype=float)
    mean = float(np.dot(pts, acc))
    cdf = np.cumsum(acc)

    def _q(q: float) -> float:
        idx = int(np.searchsorted(cdf, q, side="left"))
        idx = min(max(idx, 0), len(pts) - 1)
        return float(pts[idx])

    p_lt = float(acc[pts < actual_pts].sum())
    p_eq = float(acc[pts == actual_pts].sum())
    mid_p = p_lt + 0.5 * p_eq
    mid_p = min(max(mid_p, 0.0), 1.0)
    return {
        "team_xpts": round(mean, 2),
        "team_p10": _q(0.10),
        "team_p50": _q(0.50),
        "team_p90": _q(0.90),
        "luck_percentile": round(mid_p * 100.0, 1),
    }


def compute_team_score_forecast(
    starters_pmfs: list[tuple[int, dict[int, float]]],
    captain_id: int | None,
    cap_mult: int = 2,
) -> dict[str, float]:
    """Exact Pre-GW team score distribution using np.convolve (zero raw PMF output)."""
    scaled = [
        _scale_pmf(pmf, cap_mult if (captain_id is not None and eid == captain_id) else 1)
        for eid, pmf in starters_pmfs
    ]
    lo_acc, acc = _convolve_team_pmfs(scaled)
    pts = np.arange(lo_acc, lo_acc + len(acc), dtype=float)
    cdf = np.cumsum(acc)

    def _q(q: float) -> float:
        idx = int(np.searchsorted(cdf, q, side="left"))
        idx = min(max(idx, 0), len(pts) - 1)
        return float(pts[idx])

    return {
        "mean": round(float(np.dot(pts, acc)), 1),
        "p10": _q(0.10),
        "p50": _q(0.50),
        "p90": _q(0.90),
        "p_60plus": round(float(acc[pts >= 60].sum()) * 100.0, 1),
        "p_80plus": round(float(acc[pts >= 80].sum()) * 100.0, 1),
    }


def _best_valid_xi(
    squad: list[int],
    scores: dict[int, float],
    elements: dict[int, dict[str, Any]],
) -> tuple[float, list[int]]:
    """Highest-scoring valid FPL XI (1 GK, >=3 DEF, >=2 MID, >=1 FWD) using arbitrary numeric scores."""
    by_pos: dict[int, list[int]] = {1: [], 2: [], 3: [], 4: []}
    for eid in squad:
        p = _pos(elements, eid)
        if p in by_pos:
            by_pos[p].append(eid)
    for p in by_pos:
        by_pos[p].sort(key=lambda e: float(scores.get(e, 0.0)), reverse=True)
    if not by_pos[1]:
        return 0.0, []
    best_score = float("-inf")
    best_xi: list[int] = []
    for d, m, f in VALID_FORMATIONS:
        if len(by_pos[2]) < d or len(by_pos[3]) < m or len(by_pos[4]) < f:
            continue
        xi = by_pos[1][:1] + by_pos[2][:d] + by_pos[3][:m] + by_pos[4][:f]
        sc = sum(float(scores.get(e, 0.0)) for e in xi)
        if sc > best_score:
            best_score = sc
            best_xi = xi
    if best_score == float("-inf"):
        return 0.0, []
    return best_score, best_xi


def _parse_actuals_map(actuals_live: dict[int, Any] | None) -> tuple[dict[int, int], dict[int, int] | None]:
    """Normalize actuals_live into (points_map, minutes_map_or_None)."""
    pts_map: dict[int, int] = {}
    mins_map: dict[int, int] = {}
    has_minutes = False
    for k, v in (actuals_live or {}).items():
        eid = int(k)
        if isinstance(v, dict):
            pts_map[eid] = int(v.get("points", v.get("total_points", 0)) or 0)
            if "minutes" in v:
                has_minutes = True
                mins_map[eid] = int(v.get("minutes", 0) or 0)
        else:
            pts_map[eid] = int(v or 0)
    return pts_map, (mins_map if has_minutes else None)


def _pair_recommended_swaps(
    starters: list[int],
    optimal_xi: list[int],
    pts_map: dict[int, int],
    elements: dict[int, dict[str, Any]],
) -> list[dict[str, Any]]:
    """Pair players who should have come off the bench with starters who missed out."""
    to_in = sorted([e for e in optimal_xi if e not in starters], key=lambda e: pts_map.get(e, 0), reverse=True)
    to_out = sorted([e for e in starters if e not in optimal_xi], key=lambda e: pts_map.get(e, 0))
    swaps: list[dict[str, Any]] = []
    used_out: set[int] = set()
    for ein in to_in:
        pin = _pos(elements, ein)
        # Prefer matching position first for clearer UI explanation
        chosen_out = next((eo for eo in to_out if eo not in used_out and _pos(elements, eo) == pin), None)
        if chosen_out is None:
            chosen_out = next((eo for eo in to_out if eo not in used_out), None)
        if chosen_out is None:
            continue
        used_out.add(chosen_out)
        in_p = int(pts_map.get(ein, 0))
        out_p = int(pts_map.get(chosen_out, 0))
        swaps.append(
            {
                "in_id": ein,
                "in_name": _name(elements, ein),
                "in_pts": in_p,
                "out_id": chosen_out,
                "out_name": _name(elements, chosen_out),
                "out_pts": out_p,
                "gain": in_p - out_p,
            }
        )
    return swaps


def _luck_label(percentile: float) -> str:
    if percentile >= 80:
        return "ดวงดีมาก"
    if percentile >= 60:
        return "ดวงดีกว่าคาด"
    if percentile >= 40:
        return "ใกล้เคียงค่าคาด"
    if percentile >= 20:
        return "ดวงต่ำกว่าคาด"
    return "ดวงซวยมาก"


def _compute_verdict(
    mode: str,
    luck_delta: float | None,
    bench_regret: int,
    process_lineup_regret: float | None,
    cap_pts_lost: int,
    chosen_cap_xpts_rank: int | None,
) -> dict[str, Any]:
    if mode == "full":
        good_process = (
            (process_lineup_regret is None or process_lineup_regret <= 1.5)
            and (chosen_cap_xpts_rank is None or chosen_cap_xpts_rank <= 2)
        )
        good_outcome = (luck_delta or 0.0) >= 0.0
    else:
        good_process = bench_regret <= 2 and cap_pts_lost <= 4
        good_outcome = bench_regret == 0 and cap_pts_lost == 0

    if good_process and good_outcome:
        return {
            "code": "SKILL_AND_LUCK",
            "label": "วางแผนดี + ผลลัพธ์ดี",
            "summary": "วางแผนดีและได้ผลตอบแทนคุ้ม: การจัดตัว/กัปตันตรงเป้า และผลงานในสนามเกินคาด",
            "good_process": True,
            "good_outcome": True,
        }
    if good_process and not good_outcome:
        return {
            "code": "GOOD_PROCESS_UNLUCKY",
            "label": "วางแผนดีแต่ดวงซวย",
            "summary": "แผนดีแต่ดวงซวย: จัดตัวและกัปตันตรงเป้า แต่ตัวหลักทำแต้มหลุด xPts เอง",
            "good_process": True,
            "good_outcome": False,
        }
    if not good_process and good_outcome:
        return {
            "code": "LUCKY_SAVE",
            "label": "แผนเสี่ยงแต่ดวงช่วยแบก",
            "summary": "แผนเสี่ยงแต่ดวงช่วยแบก: มีจุดเสียเปรียบก่อนแข่ง แต่ตัวที่เลือกดันยิงเกินคาด",
            "good_process": False,
            "good_outcome": True,
        }
    return {
        "code": "REVIEW_DECISIONS",
        "label": "ควรทบทวนการจัดตัว/กัปตัน",
        "summary": "ควรทบทวนการตัดสินใจ: เสียแต้มจากการจัดตัวจริงหรือการเลือกกัปตันในสัปดาห์นี้",
        "good_process": False,
        "good_outcome": False,
    }


def build_post_gw_review(
    gw: int,
    picks: dict[str, Any],
    transfers: list[dict[str, Any]],
    actuals_live: dict[int, Any],
    elements: dict[int, dict[str, Any]],
    projections: dict[int, dict[str, Any]] | None = None,
    available_gws: list[dict[str, Any]] | None = None,
    team_id: int | None = None,
    is_finished: bool = True,
) -> dict[str, Any]:
    """Compute Post-GW Review (Luck vs Skill Scorecard) in Full or Partial mode."""
    plist = sorted(picks.get("picks", []) or [], key=lambda p: int(p.get("position", 0)))
    chip = picks.get("active_chip") or None
    eh = picks.get("entry_history") or {}
    squad = [int(p["element"]) for p in plist]
    hit = int(eh.get("event_transfers_cost", 0) or 0)

    pts_map, mins_map = _parse_actuals_map(actuals_live)

    # Initial XI (pre-sub) and final playing XI (post automatic_subs, or all 15 for Bench Boost)
    initial_xi = [int(p["element"]) for p in plist if int(p.get("position", 0)) <= 11]
    starters = list(initial_xi)
    bench = [int(p["element"]) for p in plist if int(p.get("position", 0)) > 11]
    for sub in picks.get("automatic_subs", []) or []:
        out_id, in_id = int(sub["element_out"]), int(sub["element_in"])
        if out_id in starters and in_id in bench:
            starters[starters.index(out_id)] = in_id
            bench[bench.index(in_id)] = out_id

    playing_squad = list(squad) if chip == "bboost" else list(starters)

    # Effective captain (VC fallback when captain played 0 mins or isn't in playing squad)
    cap_pick = next((p for p in plist if p.get("is_captain")), None)
    vice_pick = next((p for p in plist if p.get("is_vice_captain")), None)
    cap_mult = 3 if chip == "3xc" else 2
    orig_cap_id = int(cap_pick["element"]) if cap_pick else None
    vice_id = int(vice_pick["element"]) if vice_pick else None

    cap_absent = orig_cap_id is not None and (
        orig_cap_id not in playing_squad
        or (mins_map is not None and mins_map.get(orig_cap_id, 0) == 0)
    )
    vc_absent = vice_id is None or (
        vice_id not in playing_squad
        or (mins_map is not None and mins_map.get(vice_id, 0) == 0)
    )
    switched_to_vice = False
    both_cap_and_vc_absent = False
    eff_cap_id = orig_cap_id
    if cap_absent:
        if not vc_absent:
            eff_cap_id = vice_id
            switched_to_vice = True
        else:
            # Both C and VC played 0 mins (or absent): nobody gets multiplied
            eff_cap_id = None
            both_cap_and_vc_absent = True
            cap_mult = 1

    cap_actual_pts = int(pts_map.get(eff_cap_id, 0)) if eff_cap_id is not None else 0
    computed_gross = sum(int(pts_map.get(e, 0)) for e in playing_squad) + (cap_mult - 1) * cap_actual_pts
    eh_points = eh.get("points")
    actual_gross_pts = int(eh_points) if (is_finished and eh_points is not None and int(eh_points) != 0) else computed_gross
    actual_net_pts = actual_gross_pts - hit

    has_proj = bool(projections)
    mode = "full" if has_proj else "partial"

    # ------------------------------------------------------------------
    # 1. Luck Percentile (Exact PMF Convolution)
    # ------------------------------------------------------------------
    luck_block: dict[str, Any] | None = None
    if has_proj and projections is not None:
        scaled_pmfs: list[dict[int, float]] = []
        player_deltas: list[dict[str, Any]] = []
        for eid in playing_squad:
            proj = projections.get(eid) or {}
            base_pmf = _normalize_pmf(proj.get("pmf"))
            base_xpts = float(proj.get("xpts", 0.0) or 0.0)
            base_act = int(pts_map.get(eid, 0))
            is_cap = eid == eff_cap_id
            mult = cap_mult if is_cap else 1
            scaled_pmfs.append(_scale_pmf(base_pmf, mult))
            # Compare actual - xPts with effective multiplier included
            act_m = base_act * mult
            xpts_m = base_xpts * mult
            player_deltas.append(
                {
                    "id": eid,
                    "name": _name(elements, eid),
                    "actual": act_m,
                    "base_actual": base_act,
                    "xpts": round(xpts_m, 2),
                    "delta": round(act_m - xpts_m, 2),
                    "is_captain": is_cap,
                    "multiplier": mult,
                }
            )

        lo_acc, conv_arr = _convolve_team_pmfs(scaled_pmfs)
        stats = _pmf_stats_and_midp(lo_acc, conv_arr, actual_gross_pts)
        luck_delta = round(actual_gross_pts - stats["team_xpts"], 2)

        sorted_desc = sorted(player_deltas, key=lambda r: r["delta"], reverse=True)
        top_over = sorted_desc[:2]
        top_under = sorted(player_deltas, key=lambda r: r["delta"])[:2]

        luck_block = {
            "team_xpts": stats["team_xpts"],
            "team_p10": stats["team_p10"],
            "team_p50": stats["team_p50"],
            "team_p90": stats["team_p90"],
            "luck_delta": luck_delta,
            "luck_percentile": stats["luck_percentile"],
            "luck_label": _luck_label(stats["luck_percentile"]),
            "top_over_performers": top_over,
            "top_under_performers": top_under,
        }

    # ------------------------------------------------------------------
    # 2. Bench Regret (Outcome & Process)
    # ------------------------------------------------------------------
    actual_playing_xi_pts = sum(int(pts_map.get(e, 0)) for e in playing_squad)
    if chip == "bboost":
        max_valid_actual_xi = actual_playing_xi_pts
        bench_regret_pts = 0
        recommended_swaps: list[dict[str, Any]] = []
        process_lineup_regret: float | None = 0.0 if has_proj else None
        process_status = "ใช้ Bench Boost — นับคะแนนครบทั้ง 15 คน"
    else:
        max_valid_actual_f, optimal_xi = _best_valid_xi(squad, {e: float(pts_map.get(e, 0)) for e in squad}, elements)
        max_valid_actual_xi = int(round(max_valid_actual_f))
        bench_regret_pts = max(0, max_valid_actual_xi - actual_playing_xi_pts)
        recommended_swaps = _pair_recommended_swaps(starters, optimal_xi, pts_map, elements) if bench_regret_pts > 0 else []

        if has_proj and projections is not None:
            xpts_scores = {e: float((projections.get(e) or {}).get("xpts", 0.0) or 0.0) for e in squad}
            max_valid_xpts, _ = _best_valid_xi(squad, xpts_scores, elements)
            initial_xi_xpts = sum(xpts_scores.get(e, 0.0) for e in initial_xi)
            process_lineup_regret = round(max(0.0, max_valid_xpts - initial_xi_xpts), 2)
            if process_lineup_regret <= 0.1 and bench_regret_pts > 0:
                process_status = "จัดตัวก่อนแข่งถูก 100% — สำรองฟลุ๊กเกินคาด"
            elif process_lineup_regret <= 0.1:
                process_status = "จัดตัวก่อนแข่งตรงตามโมเดล 100%"
            elif bench_regret_pts > 0:
                process_status = f"จัดตัวขัดกับโมเดล (-{process_lineup_regret:.1f} xPts) และเสียแต้มจริงบนม้านั่ง"
            else:
                process_status = f"เลือกเสี่ยงต่างจากโมเดล (-{process_lineup_regret:.1f} xPts) แต่ไม่เสียแต้มจริง"
        else:
            process_lineup_regret = None
            process_status = "โหมด Audit Only — ไม่มี xPts ก่อนเดดไลน์"

    bench_block = {
        "actual_playing_xi": actual_playing_xi_pts,
        "max_valid_actual_xi": max_valid_actual_xi,
        "bench_regret": bench_regret_pts,
        "process_lineup_regret": process_lineup_regret,
        "process_status": process_status,
        "recommended_swaps": recommended_swaps,
    }

    # ------------------------------------------------------------------
    # 3. Captaincy Efficiency (Outcome & Process)
    # ------------------------------------------------------------------
    best_cap_id = max(playing_squad, key=lambda e: int(pts_map.get(e, 0))) if playing_squad else None
    best_xi_cap_pts = int(pts_map.get(best_cap_id, 0)) if best_cap_id is not None else 0
    cap_lost_mult = 2 if chip == "3xc" else 1
    cap_pts_lost = max(0, (best_xi_cap_pts - cap_actual_pts) * cap_lost_mult)

    if best_xi_cap_pts <= 0:
        cap_efficiency_pct = 100.0 if cap_actual_pts >= best_xi_cap_pts else 0.0
    else:
        cap_efficiency_pct = round(max(0.0, min(100.0, (cap_actual_pts / best_xi_cap_pts) * 100.0)), 1)

    chosen_cap_xpts_rank: int | None = None
    chosen_cap_xpts: float | None = None
    best_xpts_cap_name: str | None = None
    best_xpts_cap_xpts: float | None = None
    if has_proj and projections is not None and squad:
        ranked_squad = sorted(
            squad,
            key=lambda e: float((projections.get(e) or {}).get("xpts", 0.0) or 0.0),
            reverse=True,
        )
        rank_target = eff_cap_id if eff_cap_id in ranked_squad else orig_cap_id
        if rank_target in ranked_squad:
            chosen_x = float((projections.get(rank_target) or {}).get("xpts", 0.0) or 0.0)
            chosen_cap_xpts = round(chosen_x, 2)
            chosen_cap_xpts_rank = 1 + sum(
                1 for e in squad if float((projections.get(e) or {}).get("xpts", 0.0) or 0.0) > chosen_x + 1e-9
            )
        top_e = ranked_squad[0]
        best_xpts_cap_name = _name(elements, top_e)
        best_xpts_cap_xpts = round(float((projections.get(top_e) or {}).get("xpts", 0.0) or 0.0), 2)

    captaincy_block = {
        "cap_id": eff_cap_id,
        "cap_name": _name(elements, eff_cap_id) if eff_cap_id is not None else None,
        "cap_actual_pts": cap_actual_pts,
        "cap_multiplier": cap_mult,
        "original_cap_id": orig_cap_id,
        "original_cap_name": _name(elements, orig_cap_id) if orig_cap_id is not None else None,
        "switched_to_vice": switched_to_vice,
        "both_cap_and_vc_absent": both_cap_and_vc_absent,
        "best_xi_cap_id": best_cap_id,
        "best_xi_cap_name": _name(elements, best_cap_id) if best_cap_id is not None else None,
        "best_xi_cap_pts": best_xi_cap_pts,
        "cap_pts_lost": cap_pts_lost,
        "cap_efficiency_pct": cap_efficiency_pct,
        "chosen_cap_xpts_rank": chosen_cap_xpts_rank,
        "chosen_cap_xpts": chosen_cap_xpts,
        "best_xpts_cap_name": best_xpts_cap_name,
        "best_xpts_cap_xpts": best_xpts_cap_xpts,
    }

    # ------------------------------------------------------------------
    # 4. 1-GW Transfer Audit & 2x2 Verdict
    # ------------------------------------------------------------------
    gw_transfers = [t for t in (transfers or []) if int(t.get("event", 0) or 0) == int(gw)]
    tr_rows: list[dict[str, Any]] = []
    for t in gw_transfers:
        ein, eout = int(t["element_in"]), int(t["element_out"])
        in_p = int(pts_map.get(ein, 0))
        out_p = int(pts_map.get(eout, 0))
        in_x: float | None = None
        out_x: float | None = None
        x_diff: float | None = None
        if has_proj and projections is not None:
            in_x = round(float((projections.get(ein) or {}).get("xpts", 0.0) or 0.0), 2)
            out_x = round(float((projections.get(eout) or {}).get("xpts", 0.0) or 0.0), 2)
            x_diff = round(in_x - out_x, 2)
        tr_rows.append(
            {
                "in_id": ein,
                "in_name": _name(elements, ein),
                "out_id": eout,
                "out_name": _name(elements, eout),
                "in_pts": in_p,
                "out_pts": out_p,
                "diff": in_p - out_p,
                "in_xpts": in_x,
                "out_xpts": out_x,
                "xpts_diff": x_diff,
            }
        )

    chip_ignored = chip in ("freehit", "wildcard")
    if chip_ignored:
        skip_reason = (
            "ใช้ Wildcard — เปลี่ยนทั้งทีม จึงไม่คำนวณผลต่าง 1-GW Transfer Audit"
            if chip == "wildcard"
            else "ใช้ Free Hit — จัดทีมชั่วคราว 1 สัปดาห์ จึงไม่คำนวณผลต่าง 1-GW Transfer Audit"
        )
        transfers_block = {
            "rows": [],
            "count": 0,
            "hit_cost": hit,
            "chip_ignored": True,
            "transfer_audit_skipped_reason": skip_reason,
            "net_pts": None,
            "net_xpts": None,
        }
    else:
        transfers_net = sum(r["diff"] for r in tr_rows) - hit
        transfers_xpts_net: float | None = None
        if has_proj:
            transfers_xpts_net = round(sum(float(r["xpts_diff"] or 0.0) for r in tr_rows) - hit, 2)
        transfers_block = {
            "rows": tr_rows,
            "count": len(tr_rows),
            "hit_cost": hit,
            "chip_ignored": False,
            "transfer_audit_skipped_reason": None,
            "net_pts": transfers_net,
            "net_xpts": transfers_xpts_net,
        }

    verdict = _compute_verdict(
        mode=mode,
        luck_delta=luck_block["luck_delta"] if luck_block else None,
        bench_regret=bench_regret_pts,
        process_lineup_regret=process_lineup_regret,
        cap_pts_lost=cap_pts_lost,
        chosen_cap_xpts_rank=chosen_cap_xpts_rank,
    )

    return {
        "team_id": team_id,
        "gw": int(gw),
        "mode": mode,
        "active_chip": chip,
        "summary": {
            "actual_gross_pts": actual_gross_pts,
            "actual_net_pts": actual_net_pts,
            "hit_cost": hit,
            "team_xpts": luck_block["team_xpts"] if luck_block else None,
            "overall_rank": int(eh.get("overall_rank", 0) or 0) or None,
        },
        "luck": luck_block,
        "bench_regret": bench_block,
        "captaincy": captaincy_block,
        "transfers": transfers_block,
        "verdict": verdict,
        "available_gws": available_gws if available_gws is not None else [],
    }
