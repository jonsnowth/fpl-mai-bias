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

import math
import random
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
    strategy_modes = build_protect_chase_advice(players, xpts, meta)
    template_sorted = sorted(
        (p for p in players.values() if p.get("eo_pct", 0) > 0),
        key=lambda p: (-float(p.get("eo_pct", 0) or 0), -float(p.get("xpts", 0) or 0)),
    )[:11]
    template_team = [
        {
            "id": int(p["id"]),
            "web_name": p["web_name"],
            "team_short": p["team_short"],
            "pos": p["pos"],
            "pos_name": p["pos_name"],
            "eo_pct": p["eo_pct"],
            "owned_pct": p["owned_pct"],
            "xpts": p["xpts"],
            "in_my_team": p["in_my_team"],
            "my_multiplier": p["my_multiplier"],
        }
        for p in template_sorted
    ]
    template_coverage_pct = (
        round(100.0 * sum(1 for p in template_team if p["my_multiplier"] > 0) / len(template_team), 1)
        if template_team
        else 0.0
    )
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
        "strategy_modes": strategy_modes,
        "template_team": template_team,
        "template_coverage_pct": template_coverage_pct,
    }


def build_protect_chase_advice(
    players: dict[int, dict[str, Any]],
    xpts: dict[int, float] | None = None,
    meta: dict[int, dict[str, Any]] | None = None,
    limit: int = 6,
) -> dict[str, list[dict[str, Any]]]:
    """Recommend Protect-Rank (high EO), Chase-Rank (low EO, high xPts), and High-Risk (<12% EO) targets."""
    vals = list((players or {}).values())
    protect = sorted(
        (p for p in vals if float(p.get("eo_pct", 0) or 0) >= 35.0 and float(p.get("xpts", 0) or 0) > 0),
        key=lambda p: -(float(p.get("eo_pct", 0) or 0) * float(p.get("xpts", 0) or 0)),
    )[:limit]
    chase = sorted(
        (p for p in vals if float(p.get("eo_pct", 0) or 0) < 20.0 and float(p.get("xpts", 0) or 0) >= 3.5),
        key=lambda p: -(float(p.get("xpts", 0) or 0) * (1.0 - float(p.get("eo_pct", 0) or 0) / 100.0)),
    )[:limit]
    high_risk = sorted(
        (p for p in vals if float(p.get("eo_pct", 0) or 0) < 12.0 and float(p.get("xpts", 0) or 0) >= 3.0),
        key=lambda p: -(float(p.get("xpts", 0) or 0) * (1.0 - float(p.get("eo_pct", 0) or 0) / 100.0) ** 1.5),
    )[:limit]

    def _slim(p: dict[str, Any]) -> dict[str, Any]:
        return {
            "id": int(p.get("id", 0) or 0),
            "web_name": str(p.get("web_name") or ""),
            "team_short": str(p.get("team_short") or ""),
            "pos": int(p.get("pos", 0) or 0),
            "pos_name": str(p.get("pos_name") or ""),
            "eo_pct": round(float(p.get("eo_pct", 0) or 0), 1),
            "xpts": round(float(p.get("xpts", 0) or 0), 2),
            "i_own": bool(p.get("my_multiplier", 0) > 0),
        }

    return {
        "protect": [_slim(p) for p in protect],
        "chase": [_slim(p) for p in chase],
        "high_risk": [_slim(p) for p in high_risk],
    }


def simulate_rival_duel(
    my_picks: list[dict[str, Any]],
    rival_picks: list[dict[str, Any]],
    my_total: int,
    rival_total: int,
    xpts: dict[int, float],
    swap_out_id: int | None = None,
    swap_in_id: int | None = None,
    new_cap_id: int | None = None,
    horizon_gws: int = 3,
    n_sims: int = 2000,
    seed: int = 42,
) -> dict[str, Any]:
    """Monte Carlo 1v1 duel simulator over horizon_gws comparing my modified team vs a rival."""
    mine = _multipliers(my_picks)
    theirs = _multipliers(rival_picks)
    if swap_out_id is not None and swap_in_id is not None:
        out_m = mine.pop(int(swap_out_id), 1)
        mine[int(swap_in_id)] = max(1, out_m)
    if new_cap_id is not None:
        cid = int(new_cap_id)
        for k, v in list(mine.items()):
            if v >= 2:
                mine[k] = 1
        mine[cid] = max(2, mine.get(cid, 1) * 2 if mine.get(cid, 0) > 0 else 2)

    all_ids = set(mine) | set(theirs)
    gw_diff_mu = sum((mine.get(e, 0) - theirs.get(e, 0)) * float(xpts.get(e, 0.0)) for e in all_ids)
    # Variance comes only from non-shared effective multipliers
    diff_var_gw = sum(((mine.get(e, 0) - theirs.get(e, 0)) * max(1.5, float(xpts.get(e, 0.0)) * 0.7)) ** 2 for e in all_ids)
    h = max(1, int(horizon_gws or 3))
    mu_h = gw_diff_mu * h
    sd_h = max(4.0, math.sqrt(diff_var_gw * h))
    base_gap = int(my_total or 0) - int(rival_total or 0)
    sims = max(1, int(n_sims or 2000))
    rng = random.Random(seed)
    ahead = 0
    for _ in range(sims):
        swing = rng.gauss(mu_h, sd_h)
        if base_gap + swing > 0:
            ahead += 1
        elif base_gap + swing == 0:
            ahead += 0.5
    return {
        "base_gap": base_gap,
        "expected_gw_diff": round(gw_diff_mu, 2),
        "expected_horizon_diff": round(mu_h, 1),
        "overtake_or_stay_ahead_pct": round(100.0 * ahead / sims, 1),
        "simulations": sims,
        "horizon_gws": h,
    }
