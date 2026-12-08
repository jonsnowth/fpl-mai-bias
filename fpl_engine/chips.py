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
                "3xc": {"value": round(tc_val, 2), "player": captain["web_name"] if captain else None},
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


def assign_chips(
    rows: list[dict[str, Any]],
    chips: list[str],
    must_use_all: bool,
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

    def val(chip: str, idx: int) -> float | None:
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
        for chip, idx in zip(chips, combo):
            if idx is None:
                continue
            v = val(chip, idx)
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
    for chip, idx in zip(chips, best_combo):
        if idx is None:
            plan.append({"chip": chip, "gw": None, "value": None})
        else:
            plan.append({"chip": chip, "gw": rows[idx]["gw"], "value": rows[idx][chip]["value"]})
    plan.sort(key=lambda p: (p["gw"] is None, p["gw"] or 0))
    return plan, round(best_total, 2)
