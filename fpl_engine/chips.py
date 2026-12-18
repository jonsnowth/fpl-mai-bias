"""Chip Planner: value of each chip per GW and the best chip->GW assignment.

Values are expected FPL points gained versus not playing the chip:
- 3xc (Triple Captain): captain's xPts (captain scores 3x instead of 2x).
- bboost (Bench Boost): xPts of the 4 bench players.
- freehit: best 1-GW squad under budget (XI + captain) minus current squad's best XI + captain.
- wildcard: best 5-GW squad under budget minus current squad over the same GWs.
  Windows shorter than WC_WINDOW are scaled to a 5-GW equivalent and flagged as partial.
"""

from __future__ import annotations

from itertools import product
from typing import Any, Callable

import numpy as np

from .model import minutes_scenarios
from .optimizer import optimize_lineup

CHIP_KEYS = ("wildcard", "freehit", "bboost", "3xc")
WC_WINDOW = 5

# solver(gws, mode) -> list of 15 squad ids, or None when no valid squad exists
SquadSolver = Callable[[list[int], str], "list[int] | None"]


def _confidence(offset: int) -> str:
    """Projection reliability by distance from the next GW (offset 0 = next GW)."""
    if offset <= 1:
        return "high"
    if offset <= 3:
        return "mid"
    return "low"


def _xi_with_cap(squad_ids: list[int], players_map: dict[int, dict[str, Any]], gw: int) -> float:
    return float(optimize_lineup(squad_ids, players_map, gw)["starting_xpts_with_captain"])


def _player_min_probs(p: dict[str, Any], gw: int) -> tuple[float, float]:
    """Return (p_60, p_none) from minutes_scenarios for player p at gw."""
    xmins = float((p.get("gw_xmins") or {}).get(gw, 0.0))
    prof = (p.get("rolling") or {}).get("min_profile")
    scen = minutes_scenarios(xmins, prof)
    p_60 = sum(prob for prob, _, app in scen if app == 2)
    p_none = sum(prob for prob, mins, _ in scen if mins <= 0.0)
    return p_60, p_none


def combine_gw_pmf(pmfs: list[dict[int, float]]) -> dict[str, Any]:
    """Convolve per-fixture discrete PMFs (Pure Python + NumPy) into a GW summary."""
    valid = [pmf for pmf in (pmfs or []) if pmf]
    if not valid:
        return {
            "pmf": {0: 1.0},
            "mean": 0.0,
            "gw_p10": 0.0,
            "gw_p50": 0.0,
            "gw_p90": 0.0,
            "gw_p_10plus": 0.0,
            "gw_p_15plus": 0.0,
            "gw_p_blank": 1.0,
        }

    def _to_arr(pmf: dict[int, float]) -> tuple[int, np.ndarray]:
        lo = min(int(k) for k in pmf)
        hi = max(int(k) for k in pmf)
        arr = np.zeros(hi - lo + 1, dtype=float)
        for k, v in pmf.items():
            arr[int(k) - lo] += float(v)
        s = arr.sum()
        if s > 0:
            arr /= s
        else:
            arr[0 - lo] = 1.0
        return lo, arr

    lo_acc, acc = _to_arr(valid[0])
    for nxt in valid[1:]:
        lo_n, arr_n = _to_arr(nxt)
        lo_acc += lo_n
        acc = np.convolve(acc, arr_n)
    s = acc.sum()
    if s > 0:
        acc /= s

    pts = np.arange(lo_acc, lo_acc + len(acc), dtype=float)
    cdf = np.cumsum(acc)

    def _q(q: float) -> float:
        idx = int(np.searchsorted(cdf, q, side="left"))
        idx = min(max(idx, 0), len(pts) - 1)
        return float(pts[idx])

    pmf_out = {int(pts[i]): float(acc[i]) for i in range(len(acc)) if acc[i] > 1e-9}
    return {
        "pmf": pmf_out,
        "mean": round(float(np.dot(pts, acc)), 3),
        "gw_p10": _q(0.10),
        "gw_p50": _q(0.50),
        "gw_p90": _q(0.90),
        "gw_p_10plus": round(float(acc[pts >= 10].sum()), 4),
        "gw_p_15plus": round(float(acc[pts >= 15].sum()), 4),
        "gw_p_blank": round(float(acc[pts <= 2].sum()), 4),
    }


def _player_gw_pmf(p: dict[str, Any], gw: int) -> dict[str, Any]:
    """Return combine_gw_pmf output for player p at gw (uses gw_pmfs if present, else synthetic fallback)."""
    raw_pmfs = (p.get("gw_pmfs") or {}).get(gw)
    if raw_pmfs:
        return combine_gw_pmf(raw_pmfs)
    xpts = max(0.0, float((p.get("gw_xpts") or {}).get(gw, 0.0)))
    p60, pnone = _player_min_probs(p, gw)
    p_play = max(0.0, 1.0 - pnone)
    if p_play <= 1e-6 or xpts <= 0.0:
        return combine_gw_pmf([{0: 1.0}])
    # Synthetic fallback PMF matching xpts & playing probability when per-fixture PMFs aren't attached
    mean_if_play = xpts / p_play
    lo_pt = max(1, int(np.floor(mean_if_play * 0.55)))
    mid_pt = max(lo_pt + 1, int(round(mean_if_play)))
    hi_pt = max(mid_pt + 2, int(np.ceil(mean_if_play * 1.85)))
    pmf: dict[int, float] = {0: pnone}
    w_lo = 0.35 * p_play * (1.0 - 0.3 * p60)
    w_hi = 0.25 * p_play
    w_mid = max(0.0, p_play - w_lo - w_hi)
    pmf[lo_pt] = pmf.get(lo_pt, 0.0) + w_lo
    pmf[mid_pt] = pmf.get(mid_pt, 0.0) + w_mid
    pmf[hi_pt] = pmf.get(hi_pt, 0.0) + w_hi
    out = combine_gw_pmf([pmf])
    rng = p.get("next_gw_range")
    if isinstance(rng, dict) and abs(float(p.get("next_gw_xpts", xpts)) - xpts) < 0.05:
        if rng.get("p_ge10") is not None:
            out["gw_p_10plus"] = round(float(rng["p_ge10"]) / 100.0 if float(rng["p_ge10"]) > 1.0 else float(rng["p_ge10"]), 4)
        if rng.get("p90") is not None:
            out["gw_p90"] = float(rng["p90"])
    return out


def solver_jobs(gws: list[int], half_end: int) -> list[tuple[list[int], str]]:
    """Exact (gws, mode) solver calls compute_chip_values makes, so they can be pre-computed."""
    jobs: list[tuple[list[int], str]] = []
    for i, gw in enumerate(gws):
        if gw > half_end:
            break
        jobs.append((gws[i:], "freehit"))
        jobs.append((gws[i : i + WC_WINDOW], "wildcard"))
    return jobs


def compute_chip_values(
    squad_ids: list[int],
    players_map: dict[int, dict[str, Any]],
    gws: list[int],
    half_end: int,
    solver: SquadSolver,
) -> list[dict[str, Any]]:
    """Per-GW chip values for every projected GW that is still inside the current half."""
    rows: list[dict[str, Any]] = []
    for i, gw in enumerate(gws):
        if gw > half_end:
            break
        lu = optimize_lineup(squad_ids, players_map, gw)
        cur_xi_cap = float(lu["starting_xpts_with_captain"])
        captain = players_map.get(lu["captain_id"]) if lu["captain_id"] else None
        tc_val = float(captain["gw_xpts"].get(gw, 0.0)) if captain else 0.0
        cap_range = captain.get("next_gw_range") if captain and i == 0 else None
        cap_p60, cap_pnone = _player_min_probs(captain, gw) if captain else (0.0, 1.0)
        cap_pmf = _player_gw_pmf(captain, gw) if captain else combine_gw_pmf([])
        tc_rotation_guard = cap_p60 < 0.75
        tc_guard_pen = 2.5 * max(0.0, 0.75 - cap_p60) if tc_rotation_guard else 0.0
        tc_pnone_pen = 1.5 * cap_pnone if cap_pnone >= 0.25 else 0.0
        tc_upside = 0.02 * max(0.0, cap_pmf["gw_p90"] - tc_val) + 0.15 * cap_pmf["gw_p_10plus"]
        tc_score = round(max(0.0, tc_val + tc_upside - tc_guard_pen - tc_pnone_pen), 2)

        bench_players = lu.get("bench") or []
        bench_probs = [_player_min_probs(bp, gw) for bp in bench_players]
        bb_val = float(lu["bench_xpts"])
        bb_expected_playing = round(sum(1.0 - pn for _, pn in bench_probs), 2)
        bb_avg_p60 = round(sum(p6 for p6, _ in bench_probs) / max(1, len(bench_probs)), 3)
        bb_pnone_risk = round(sum(pn for _, pn in bench_probs), 3)

        # Auto-sub overlap: only count starters with real absence risk (p_none >= 0.25)
        starters = lu.get("starters") or []
        gk_starter_pnone = sum(
            pn for sp in starters if int(sp.get("pos", 0)) == 1 for _, pn in [_player_min_probs(sp, gw)] if pn >= 0.25
        )
        out_starter_pnone = sum(
            pn for sp in starters if int(sp.get("pos", 0)) != 1 for _, pn in [_player_min_probs(sp, gw)] if pn >= 0.25
        )
        bench_gk_xpts = sum(float(bp["gw_xpts"].get(gw, 0.0)) for bp in bench_players if int(bp.get("pos", 0)) == 1)
        bench_out = [bp for bp in bench_players if int(bp.get("pos", 0)) != 1]
        autosub_overlap = min(1.0, gk_starter_pnone) * bench_gk_xpts
        rem_out_miss = out_starter_pnone
        for bp in bench_out:
            if rem_out_miss <= 1e-6:
                break
            _, bp_pnone = _player_min_probs(bp, gw)
            sub_prob = min(rem_out_miss, max(0.0, 1.0 - bp_pnone))
            autosub_overlap += sub_prob * float(bp["gw_xpts"].get(gw, 0.0))
            rem_out_miss = max(0.0, rem_out_miss - sub_prob)
        bb_autosub_overlap = round(autosub_overlap, 2)
        bb_net_ev = round(max(0.0, bb_val - bb_autosub_overlap), 2)
        bb_active_bench = bb_expected_playing
        bb_nailed_bench = round(sum(p6 for p6, _ in bench_probs), 2)
        bb_pmf = combine_gw_pmf([_player_gw_pmf(bp, gw)["pmf"] for bp in bench_players])
        bb_score = round(max(0.0, bb_net_ev - 0.15 * max(0.0, bb_pnone_risk - 1.0)), 2)

        fh_val: float | None = None
        fh_score: float | None = None
        fh_current_active = round(sum(1.0 - _player_min_probs(p, gw)[1] for p in starters), 2)
        fh_saved_hits = round(max(0.0, 11.0 - fh_current_active) * 2.0, 2)
        fh_ev_gain: float | None = None
        fh_upside_p10plus: float | None = None
        fh_p60_guard_penalty = 0.0
        fh_recommend_action = "HOLD"
        fh_ids = solver(gws[i:], "freehit")
        if fh_ids:
            # Floor at 0: the manager can always keep the current team for that GW.
            fh_val = max(0.0, _xi_with_cap(fh_ids, players_map, gw) - cur_xi_cap)
            fh_lu = optimize_lineup(fh_ids, players_map, gw)
            fh_ev_gain = round(fh_val + fh_saved_hits, 2)
            fh_p60_guard_penalty = round(
                sum(max(0.0, 0.75 - _player_min_probs(p, gw)[0]) * 1.5 for p in fh_lu["starters"]), 2
            )
            fh_upside_p10plus = round(
                sum(
                    _player_gw_pmf(p, gw)["gw_p_10plus"] * (2.0 if p["id"] == fh_lu["captain_id"] else 1.0)
                    for p in fh_lu["starters"]
                ),
                4,
            )
            fh_p90_gain = 0.0
            if i == 0:
                def _xi_p90(lineup_d: dict[str, Any]) -> float:
                    cap_id = lineup_d.get("captain_id")
                    tot = 0.0
                    for sp in lineup_d["starters"]:
                        rng = sp.get("next_gw_range") or {}
                        p90_v = float(rng.get("p90", sp["gw_xpts"].get(gw, 0.0)))
                        tot += p90_v * (2.0 if sp["id"] == cap_id else 1.0)
                    return tot
                fh_p90_gain = _xi_p90(fh_lu) - _xi_p90(lu)
            fh_score = round(
                max(0.0, fh_ev_gain - fh_p60_guard_penalty + 0.03 * max(0.0, fh_p90_gain)),
                2,
            )
            if fh_ev_gain >= 18.0 or fh_current_active <= 8.5:
                fh_recommend_action = "PLAY"
            elif fh_ev_gain >= 12.0 or fh_current_active <= 9.5:
                fh_recommend_action = "CONSIDER"

        window = gws[i : i + WC_WINDOW]
        wc_val: float | None = None
        wc_score: float | None = None
        wc_ids = solver(window, "wildcard")
        if wc_ids and window:
            gain = sum(_xi_with_cap(wc_ids, players_map, g) - _xi_with_cap(squad_ids, players_map, g) for g in window)
            wc_val = max(0.0, gain / len(window) * WC_WINDOW)
            pnone_red = sum(
                sum(_player_min_probs(p, g)[1] for p in optimize_lineup(squad_ids, players_map, g)["starters"])
                - sum(_player_min_probs(p, g)[1] for p in optimize_lineup(wc_ids, players_map, g)["starters"])
                for g in window
            ) / len(window)
            wc_score = round(max(0.0, wc_val + 0.5 * max(0.0, pnone_red)), 2)

        rows.append(
            {
                "gw": gw,
                "confidence": _confidence(i),
                "current_xi_xpts": round(cur_xi_cap, 2),
                "3xc": {
                    "value": round(tc_val, 2),
                    "score": tc_score,
                    "player": captain["web_name"] if captain else None,
                    "p_ge10": cap_range.get("p_ge10") if cap_range else None,
                    "p90": cap_range.get("p90") if cap_range else None,
                    "p_60": round(cap_p60, 3),
                    "p_none": round(cap_pnone, 3),
                    # points spread of the captain (next GW only): P(10+) matters most for a TC
                    "range": cap_range,
                    "tc_ev": round(tc_val, 2),
                    "tc_reliability": round(cap_p60, 4),
                    "tc_p10plus": cap_pmf["gw_p_10plus"],
                    "tc_p15plus": cap_pmf["gw_p_15plus"],
                    "tc_p90": cap_pmf["gw_p90"],
                    "tc_blank_prob": cap_pmf["gw_p_blank"],
                    "tc_rotation_guard": tc_rotation_guard,
                },
                "bboost": {
                    "value": round(bb_val, 2),
                    "score": bb_score,
                    "expected_playing": bb_expected_playing,
                    "avg_p60": bb_avg_p60,
                    "p_none_risk": bb_pnone_risk,
                    "bb_raw_ev": round(bb_val, 2),
                    "bb_autosub_overlap": bb_autosub_overlap,
                    "bb_net_ev": bb_net_ev,
                    "bb_active_bench": bb_active_bench,
                    "bb_nailed_bench": bb_nailed_bench,
                    "bb_p10": bb_pmf["gw_p10"],
                    "bb_p50": bb_pmf["gw_p50"],
                    "bb_p90": bb_pmf["gw_p90"],
                    "bb_p_15plus": bb_pmf["gw_p_15plus"],
                },
                "freehit": {
                    "value": None if fh_val is None else round(fh_val, 2),
                    "score": fh_score,
                    "recommend_action": fh_recommend_action,
                    "fh_current_active": fh_current_active,
                    "fh_saved_hits": fh_saved_hits,
                    "fh_ev_gain": fh_ev_gain,
                    "fh_p60_guard_penalty": fh_p60_guard_penalty,
                    "fh_upside_p10plus": fh_upside_p10plus,
                },
                "wildcard": {
                    "value": None if wc_val is None else round(wc_val, 2),
                    "score": wc_score,
                    "window": [window[0], window[-1]] if window else None,
                    "partial": len(window) < WC_WINDOW,
                },
            }
        )
    return rows


def wildcard_followup_values(
    rows: list[dict[str, Any]],
    players_map: dict[int, dict[str, Any]],
    gws: list[int],
    solver: SquadSolver,
) -> dict[tuple[int, int, str], float]:
    """Values of TC/BB/FH in GW g if the Wildcard was played in an earlier GW w.

    After a Wildcard the manager owns the WC squad, so later chips must be judged on it:
    a stronger bench makes Bench Boost worth more, a stronger XI makes Free Hit worth less.
    Returns {(w, g, chip): value}.
    """
    out: dict[tuple[int, int, str], float] = {}
    row_gws = [r["gw"] for r in rows]
    for i, w in enumerate(row_gws):
        wc_ids = solver(gws[gws.index(w) : gws.index(w) + WC_WINDOW], "wildcard")
        if not wc_ids:
            continue
        for g in row_gws[i + 1 :]:
            lu = optimize_lineup(wc_ids, players_map, g)
            cap = players_map.get(lu["captain_id"]) if lu["captain_id"] else None
            out[(w, g, "3xc")] = round(float(cap["gw_xpts"].get(g, 0.0)) if cap else 0.0, 2)
            out[(w, g, "bboost")] = round(float(lu["bench_xpts"]), 2)
            fh_ids = solver(gws[gws.index(g) :], "freehit")
            if fh_ids:
                fh = _xi_with_cap(fh_ids, players_map, g) - float(lu["starting_xpts_with_captain"])
                out[(w, g, "freehit")] = round(max(0.0, fh), 2)
    return out


def assign_chips(
    rows: list[dict[str, Any]],
    chips: list[str],
    must_use_all: bool,
    after_wildcard: dict[tuple[int, int, str], float] | None = None,
) -> tuple[list[dict[str, Any]], float]:
    """Assign each chip to a distinct GW (max one chip per GW) maximising total value.

    must_use_all: the half ends inside the projected rows, so an unplayed chip is lost and
    is only left unassigned when there are fewer GWs than chips. Otherwise a chip may be
    held ("wait") when no projected GW gives a positive value.
    """
    chips = [c for c in chips if c in CHIP_KEYS]
    if not chips:
        return [], 0.0
    n = len(rows)
    options = list(range(n)) + [None]

    def val(chip: str, idx: int, wc_idx: int | None) -> float | None:
        if after_wildcard and wc_idx is not None and idx > wc_idx and chip != "wildcard":
            key = (rows[wc_idx]["gw"], rows[idx]["gw"], chip)
            if key in after_wildcard:
                return after_wildcard[key]
        v = rows[idx][chip].get("value")
        return None if v is None else float(v)

    def score_val(chip: str, idx: int, wc_idx: int | None) -> float | None:
        if after_wildcard and wc_idx is not None and idx > wc_idx and chip != "wildcard":
            key = (rows[wc_idx]["gw"], rows[idx]["gw"], chip)
            if key in after_wildcard:
                return after_wildcard[key]
        cell = rows[idx][chip]
        s = cell.get("score")
        if s is not None:
            return float(s)
        v = cell.get("value")
        return None if v is None else float(v)

    best_key: tuple[int, float] = (-1, float("-inf"))
    best_total = 0.0
    best_combo: tuple[int | None, ...] | None = None
    for combo in product(options, repeat=len(chips)):
        used = [c for c in combo if c is not None]
        if len(used) != len(set(used)):
            continue
        total = 0.0
        ok = True
        wc_idx = combo[chips.index("wildcard")] if "wildcard" in chips else None
        for chip, idx in zip(chips, combo):
            if idx is None:
                continue
            v = val(chip, idx, wc_idx)
            sv = score_val(chip, idx, wc_idx)
            if v is None or sv is None:
                ok = False
                break
            if not must_use_all and v <= 0:
                ok = False
                break
            total += sv
        if not ok:
            continue
        # When unplayed chips expire, playing more chips beats holding any of them.
        key = (len(used) if must_use_all else 0, round(total, 6))
        if key > best_key:
            best_key, best_total, best_combo = key, total, combo

    if best_combo is None:
        best_combo = tuple(None for _ in chips)

    plan = []
    wc_idx = best_combo[chips.index("wildcard")] if "wildcard" in chips else None
    best_value_total = 0.0
    for chip, idx in zip(chips, best_combo):
        if idx is None:
            plan.append({"chip": chip, "gw": None, "value": None})
        else:
            v = val(chip, idx, wc_idx)
            if v is not None:
                best_value_total += v
            entry = {"chip": chip, "gw": rows[idx]["gw"], "value": None if v is None else round(v, 2)}
            if wc_idx is not None and idx > wc_idx and chip != "wildcard":
                entry["after_wildcard"] = True  # value judged on the post-Wildcard squad
            plan.append(entry)
    plan.sort(key=lambda p: (p["gw"] is None, p["gw"] or 0))
    return plan, round(best_value_total, 2)


# ---------------- Long range (beyond the 6-GW projection) ----------------
# Detailed xPts only exist for the projection window. Further out, the planner uses each
# player's average xPts per fixture inside that window x the number of fixtures his team
# has in the GW. Good enough to spot Double/Blank Gameweeks, too rough for anything finer.


def fixture_counts(fixtures: list[dict[str, Any]]) -> dict[int, dict[int, int]]:
    """team_id -> gw -> number of scheduled league fixtures (fixtures without an event are ignored)."""
    counts: dict[int, dict[int, int]] = {}
    for fx in fixtures:
        ev = fx.get("event")
        if not ev:
            continue
        for tid in (fx.get("team_h"), fx.get("team_a")):
            if tid is None:
                continue
            per = counts.setdefault(int(tid), {})
            per[int(ev)] = per.get(int(ev), 0) + 1
    return counts


def special_gameweeks(counts: dict[int, dict[int, int]], gws: list[int], n_teams: int = 20) -> dict[int, dict[str, list[int]]]:
    """gw -> {"double": [team ids with 2+ fixtures], "blank": [team ids with 0]} for the given GWs."""
    teams = list(counts.keys()) or list(range(1, n_teams + 1))
    out: dict[int, dict[str, list[int]]] = {}
    for gw in gws:
        dbl = [t for t in teams if counts.get(t, {}).get(gw, 0) >= 2]
        blk = [t for t in teams if counts.get(t, {}).get(gw, 0) == 0]
        out[gw] = {"double": sorted(dbl), "blank": sorted(blk)}
    return out


def extend_players_long_range(
    players_map: dict[int, dict[str, Any]],
    proj_gws: list[int],
    target_gws: list[int],
    counts: dict[int, dict[int, int]],
) -> dict[int, dict[str, Any]]:
    """Copy of players_map whose gw_xpts/gw_xmins also cover target_gws (rate per fixture x fixture count)."""
    out: dict[int, dict[str, Any]] = {}
    for pid, p in players_map.items():
        team_counts = counts.get(int(p["team_id"]), {})
        n_proj = sum(team_counts.get(g, 0) for g in proj_gws)
        total = sum(float(p["gw_xpts"].get(g, 0.0)) for g in proj_gws)
        rate = total / n_proj if n_proj else 0.0
        mins = [float(p["gw_xmins"].get(g, 0.0)) for g in proj_gws if team_counts.get(g, 0)]
        avg_min = sum(mins) / len(mins) if mins else 0.0
        gx = dict(p["gw_xpts"])
        gm = dict(p["gw_xmins"])
        for g in target_gws:
            if g in gx:
                continue
            n = team_counts.get(g, 0)
            gx[g] = round(rate * n, 2)
            gm[g] = avg_min if n else 0.0
        q = dict(p)
        q["gw_xpts"] = gx
        q["gw_xmins"] = gm
        out[pid] = q
    return out
