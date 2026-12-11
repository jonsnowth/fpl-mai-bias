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

        fh_val: float | None = None
        fh_ids = solver(gws[i:], "freehit")
        if fh_ids:
            # Floor at 0: the manager can always keep the current team for that GW.
            fh_val = max(0.0, _xi_with_cap(fh_ids, players_map, gw) - cur_xi_cap)

        window = gws[i : i + WC_WINDOW]
        wc_val: float | None = None
        wc_ids = solver(window, "wildcard")
        if wc_ids and window:
            gain = sum(_xi_with_cap(wc_ids, players_map, g) - _xi_with_cap(squad_ids, players_map, g) for g in window)
            wc_val = max(0.0, gain / len(window) * WC_WINDOW)

        rows.append(
            {
                "gw": gw,
                "confidence": _confidence(i),
                "current_xi_xpts": round(cur_xi_cap, 2),
                "3xc": {
                    "value": round(tc_val, 2),
                    "player": captain["web_name"] if captain else None,
                    # points spread of the captain (next GW only): P(10+) matters most for a TC
                    "range": captain.get("next_gw_range") if captain and i == 0 else None,
                },
                "bboost": {"value": round(float(lu["bench_xpts"]), 2)},
                "freehit": {"value": None if fh_val is None else round(fh_val, 2)},
                "wildcard": {
                    "value": None if wc_val is None else round(wc_val, 2),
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
        v = rows[idx][chip]["value"]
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
            if v is None:
                ok = False
                break
            if not must_use_all and v <= 0:
                ok = False
                break
            total += v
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
    for chip, idx in zip(chips, best_combo):
        if idx is None:
            plan.append({"chip": chip, "gw": None, "value": None})
        else:
            v = val(chip, idx, wc_idx)
            entry = {"chip": chip, "gw": rows[idx]["gw"], "value": None if v is None else round(v, 2)}
            if wc_idx is not None and idx > wc_idx and chip != "wildcard":
                entry["after_wildcard"] = True  # value judged on the post-Wildcard squad
            plan.append(entry)
    plan.sort(key=lambda p: (p["gw"] is None, p["gw"] or 0))
    return plan, round(best_total, 2)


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
