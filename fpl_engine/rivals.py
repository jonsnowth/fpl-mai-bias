"""Mini-league rival analysis: effective ownership (EO) inside a group of rivals and what it means
for next GW.

Core idea: a player's points only move you against your rivals by the part they don't also own.
For one player with next-GW xPts x:
    relative gain vs the group  = (my_multiplier - group_EO) * x
where multiplier is 0 (bench), 1, 2 (captain) or 3 (triple captain) and group_EO is the average
multiplier across rivals (1.35 = 135% EO). Summed over all players this is the expected number of
points you gain (or lose) against the average rival next GW.
"""

from __future__ import annotations

from typing import Any


def _multipliers(picks: list[dict[str, Any]]) -> dict[int, int]:
    """element id -> multiplier, from an FPL picks list (bench players are 0)."""
    out: dict[int, int] = {}
    for p in picks or []:
        out[int(p["element"])] = int(p.get("multiplier", 0) or 0)
    return out


def _captain(picks: list[dict[str, Any]]) -> int | None:
    for p in picks or []:
        if p.get("is_captain"):
            return int(p["element"])
    return None


def analyze_rivals(
    my_picks: list[dict[str, Any]],
    rivals: list[dict[str, Any]],
    xpts: dict[int, float],
    meta: dict[int, dict[str, Any]],
    top: int = 8,
    live_points: dict[int, int] | None = None,
) -> dict[str, Any]:
    """
    my_picks: FPL picks for my team.
    rivals:   [{entry, entry_name, player_name, rank, total, picks, active_chip}]
    xpts:     element id -> next-GW xPts
    meta:     element id -> {web_name, team_short, pos, pos_name}
    """
    rivals = [r for r in rivals if r.get("picks")]
    n = len(rivals)
    mine = _multipliers(my_picks)
    rival_mults = [_multipliers(r["picks"]) for r in rivals]

    ids = set(mine)
    for m in rival_mults:
        ids |= set(m)

    def card(eid: int) -> dict[str, Any]:
        m = meta.get(eid, {})
        return {
            "id": eid,
            "web_name": m.get("web_name", f"#{eid}"),
            "team_short": m.get("team_short", ""),
            "pos": m.get("pos", 0),
            "pos_name": m.get("pos_name", ""),
            "xpts": round(float(xpts.get(eid, 0.0)), 2),
        }

    players: dict[int, dict[str, Any]] = {}
    for eid in ids:
        owners = sum(1 for m in rival_mults if eid in m)
        starters = sum(1 for m in rival_mults if m.get(eid, 0) > 0)
        captains = sum(1 for m in rival_mults if m.get(eid, 0) >= 2)
        eo = (sum(m.get(eid, 0) for m in rival_mults) / n) if n else 0.0
        my_mult = mine.get(eid, 0)
        x = float(xpts.get(eid, 0.0))
        live_p = int(live_points.get(eid, 0)) if live_points is not None else None
        live_swing = round((my_mult - eo) * live_p, 2) if live_p is not None else None
        players[eid] = {
            **card(eid),
            "owned_pct": round(100 * owners / n, 1) if n else 0.0,
            "started_pct": round(100 * starters / n, 1) if n else 0.0,
            "captain_pct": round(100 * captains / n, 1) if n else 0.0,
            "eo_pct": round(100 * eo, 1),
            "my_multiplier": my_mult,
            "in_my_team": eid in mine,
            "swing": round((my_mult - eo) * x, 2),
            "live_pts": live_p,
            "live_swing": live_swing,
        }

    # Players rivals rely on that I don't start: their points push me down.
    threats = sorted(
        (p for p in players.values() if p["my_multiplier"] == 0 and p["eo_pct"] > 0),
        key=lambda p: p["swing"],
    )[:top]
    # My starters that few rivals have: where my rank is actually won.
    differentials = sorted(
        (p for p in players.values() if p["my_multiplier"] > 0 and p["swing"] > 0),
        key=lambda p: -p["swing"],
    )[:top]
    # Starters everyone has: neutral, no rank movement either way.
    shields = sorted(
        (p for p in players.values() if p["my_multiplier"] > 0 and p["eo_pct"] >= 75),
        key=lambda p: -p["eo_pct"],
    )[:top]

    # Captaincy: who rivals captain, and what each of my starters would be worth as captain.
    cap_counts: dict[int, int] = {}
    for r in rivals:
        c = _captain(r["picks"])
        if c:
            cap_counts[c] = cap_counts.get(c, 0) + 1
    rival_captains = [
        {**card(eid), "count": cnt, "pct": round(100 * cnt / n, 1)}
        for eid, cnt in sorted(cap_counts.items(), key=lambda kv: -kv[1])
    ]
    my_cap = _captain(my_picks)
    base_mult = {eid: (1 if m >= 1 else 0) for eid, m in mine.items()}  # my XI with no captain
    cap_options = []
    for eid, m in base_mult.items():
        if m == 0:
            continue
        p = players[eid]
        share = p["captain_pct"] / 100
        x = p["xpts"]
        # Captaining adds +x for me whatever rivals do, so expected value alone picks the captain
        # (sorted by xPts). EO only changes the risk: against rivals who also captain him the extra
        # points cancel out; against the rest they are a gain. Skipping him costs share * x.
        cap_options.append(
            {
                **card(eid),
                "eo_pct": p["eo_pct"],
                "captain_pct": p["captain_pct"],
                "edge_if_captain": round((1 - share) * x, 2),
                "exposure_if_not": round(share * x, 2),
                "is_my_captain": eid == my_cap,
            }
        )
    cap_options.sort(key=lambda c: -c["xpts"])
    cap_options = cap_options[:5]

    # Head-to-head vs each rival: expected next-GW points difference.
    h2h = []
    for r, m in zip(rivals, rival_mults):
        shared_ids = set(mine) & set(m)
        diff = sum((mine.get(eid, 0) - m.get(eid, 0)) * float(xpts.get(eid, 0.0)) for eid in set(mine) | set(m))
        only_mine = sorted(
            (card(e) for e in set(mine) - set(m) if mine[e] > 0), key=lambda c: -c["xpts"]
        )
        only_theirs = sorted(
            (card(e) for e in set(m) - set(mine) if m[e] > 0), key=lambda c: -c["xpts"]
        )
        rc = _captain(r["picks"])
        h2h.append(
            {
                "entry": r["entry"],
                "entry_name": r.get("entry_name", ""),
                "player_name": r.get("player_name", ""),
                "rank": r.get("rank"),
                "total": r.get("total", 0),
                "active_chip": r.get("active_chip"),
                "shared": len(shared_ids),
                "captain": card(rc) if rc else None,
                "same_captain": rc is not None and rc == my_cap,
                "expected_diff": round(diff, 1),
                "only_mine": only_mine[:4],
                "only_theirs": only_theirs[:4],
            }
        )

    expected_vs_avg = sum(p["swing"] for p in players.values())
    live_threats: list[dict[str, Any]] = []
    if live_points is not None:
        live_threats = sorted(
            (p for p in players.values() if p.get("live_swing") is not None and abs(float(p["live_swing"])) >= 0.5),
            key=lambda p: abs(float(p["live_swing"])),
            reverse=True,
        )[:6]
    return {
        "rival_count": n,
        "expected_vs_average": round(expected_vs_avg, 1),
        "threats": threats,
        "differentials": differentials,
        "shields": shields,
        "live_threats": live_threats,
        "rival_captains": rival_captains[:6],
        "my_captain": card(my_cap) if my_cap else None,
        "captain_options": cap_options,
        "head_to_head": h2h,
    }
