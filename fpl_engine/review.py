"""Post-GW review: what the manager's decisions were worth once the points are in.

All inputs are raw FPL API payloads, so the function is pure and testable offline:
- picks:   /entry/{id}/event/{gw}/picks/   (picks, active_chip, automatic_subs, entry_history)
- live:    {element_id: total_points} from /event/{gw}/live/
- elements: bootstrap elements by id (web_name, element_type, team)
- transfers: /entry/{id}/transfers/ (all of them; filtered to this GW here)
- event:   the bootstrap event for this GW (average_entry_score, highest_score)
"""

from __future__ import annotations

from typing import Any

from .optimizer import VALID_FORMATIONS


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
