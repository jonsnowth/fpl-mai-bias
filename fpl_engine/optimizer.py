"""FPL Optimizer: Lineup/Captaincy, Transfer Planner (-4 Hit Lab), Sandbox, and WC/FH Squad Optimizer."""

from __future__ import annotations

from collections import Counter
from itertools import combinations
from typing import Any

REQUIRED_POS_COUNTS = {1: 2, 2: 5, 3: 5, 4: 3}
VALID_FORMATIONS = [
    (3, 4, 3),
    (3, 5, 2),
    (4, 3, 3),
    (4, 4, 2),
    (4, 5, 1),
    (5, 3, 2),
    (5, 4, 1),
]

HORIZON_DECAY = 0.95
OUT_BAD_XMINS = 45.0
OUT_BAD_HXPTS = 10.0
HIT_MIN_IN_XMINS = 75.0
# Option value (xPts) of banking a free transfer instead of spending it now.
FT_OPTION_VALUE = 1.6


def validate_squad(
    squad_ids: list[int],
    players_map: dict[int, dict[str, Any]],
    budget_limit: int | None = None,
    cost_override_map: dict[int, int] | None = None,
) -> tuple[bool, list[str], dict[str, Any]]:
    """Strictly validate 15-man squad against official FPL constraints."""
    errors: list[str] = []
    if len(squad_ids) != 15:
        errors.append(f"จำนวนนักเตะต้องครบ 15 คน (ปัจจุบันมี {len(squad_ids)} คน)")
    if len(set(squad_ids)) != len(squad_ids):
        errors.append("มีนักเตะซ้ำกันในทีม")

    pos_counts: Counter[int] = Counter()
    club_counts: Counter[int] = Counter()
    total_cost = 0

    for eid in squad_ids:
        p = players_map.get(eid)
        if not p:
            errors.append(f"ไม่พบนักเตะรหัส {eid}")
            continue
        pos_counts[p["pos"]] += 1
        club_counts[p["team_id"]] += 1
        cost = cost_override_map[eid] if (cost_override_map and eid in cost_override_map) else p["now_cost"]
        total_cost += int(cost)

    for pos, req in REQUIRED_POS_COUNTS.items():
        if pos_counts[pos] != req:
            pos_label = {1: "GK", 2: "DEF", 3: "MID", 4: "FWD"}[pos]
            errors.append(f"ตำแหน่ง {pos_label} ต้องมี {req} คน (ปัจจุบันมี {pos_counts[pos]} คน)")

    for tid, cnt in club_counts.items():
        if cnt > 3:
            errors.append(f"มีนักเตะจากสโมสรเดียวเกิน 3 คน (Team ID {tid}: {cnt} คน)")

    if budget_limit is not None and total_cost > budget_limit:
        errors.append(
            f"งบประมาณเกินกำหนด ({total_cost / 10:.1f}m > {budget_limit / 10:.1f}m)"
        )

    return len(errors) == 0, errors, {
        "total_cost": total_cost,
        "pos_counts": dict(pos_counts),
        "club_counts": dict(club_counts),
    }


def _select_starting_xi(
    squad_ids: list[int], players_map: dict[int, dict[str, Any]], target_gw: int
) -> tuple[dict[int, list[dict[str, Any]]], list[dict[str, Any]], tuple[int, int, int], float]:
    by_pos: dict[int, list[dict[str, Any]]] = {1: [], 2: [], 3: [], 4: []}
    for eid in squad_ids:
        p = players_map.get(eid)
        if p:
            by_pos[p["pos"]].append(p)

    for pos in by_pos:
        by_pos[pos].sort(
            key=lambda p: (p["gw_xpts"].get(target_gw, 0.0), p["gw_xmins"].get(target_gw, 0.0)),
            reverse=True,
        )

    best_score = -1.0
    best_formation = (3, 4, 3)
    best_starters: list[dict[str, Any]] = []

    if len(by_pos[1]) >= 1:
        gk_start = by_pos[1][0]
        for d, m, f in VALID_FORMATIONS:
            if len(by_pos[2]) < d or len(by_pos[3]) < m or len(by_pos[4]) < f:
                continue
            starters = [gk_start] + by_pos[2][:d] + by_pos[3][:m] + by_pos[4][:f]
            score = sum(p["gw_xpts"].get(target_gw, 0.0) for p in starters)
            if score > best_score:
                best_score = score
                best_formation = (d, m, f)
                best_starters = starters

    return by_pos, best_starters, best_formation, best_score if best_starters else 0.0


def optimize_lineup(
    squad_ids: list[int],
    players_map: dict[int, dict[str, Any]],
    target_gw: int,
) -> dict[str, Any]:
    """Choose the highest-xPts valid formation, bench order, and captaincy for target_gw."""
    by_pos, best_starters, best_formation, total_xi = _select_starting_xi(squad_ids, players_map, target_gw)

    starter_ids = {p["id"] for p in best_starters}
    gk_bench = [p for p in by_pos[1] if p["id"] not in starter_ids]
    outfield_bench = [
        p
        for pos in (2, 3, 4)
        for p in by_pos[pos]
        if p["id"] not in starter_ids
    ]
    outfield_bench.sort(
        key=lambda p: (p["gw_xpts"].get(target_gw, 0.0), p["gw_xmins"].get(target_gw, 0.0)),
        reverse=True,
    )
    bench = gk_bench + outfield_bench

    # Captaincy ranking
    ranked_starters = sorted(
        best_starters,
        key=lambda p: (p["gw_xpts"].get(target_gw, 0.0), p["rolling"]["eff_xgi90"]),
        reverse=True,
    )
    captain = ranked_starters[0] if ranked_starters else None
    vice = ranked_starters[1] if len(ranked_starters) > 1 else captain

    # Safe = the most-owned option among those within 0.75 xPts of the top pick (the "template" captain),
    # so a 0.02 xPts edge never makes a 48%-owned player "safer" than a 77%-owned one.
    top_x = captain["gw_xpts"].get(target_gw, 0.0) if captain else 0.0
    near_top = [p for p in ranked_starters if p["gw_xpts"].get(target_gw, 0.0) >= top_x - 0.75]
    safe_pick = max(near_top, key=lambda p: p["selected_by_percent"]) if near_top else captain
    upside_pool = sorted(
        best_starters,
        key=lambda p: (
            p["gw_xpts"].get(target_gw, 0.0) + 1.2 * p["rolling"]["eff_xgi90"],
            p["gw_xpts"].get(target_gw, 0.0),
        ),
        reverse=True,
    )
    upside_pick = next(
        (p for p in upside_pool if not safe_pick or p["id"] != safe_pick["id"]),
        upside_pool[0] if upside_pool else captain,
    )
    used_cap_ids = {p["id"] for p in (safe_pick, upside_pick) if p}
    diff_candidates = [p for p in ranked_starters if p["id"] not in used_cap_ids]
    diff_pool = [p for p in diff_candidates if p["selected_by_percent"] < 10.0]
    diff_pick = (
        diff_pool[0]
        if diff_pool
        else (
            sorted(diff_candidates[:5], key=lambda p: p["selected_by_percent"])[0]
            if diff_candidates
            else captain
        )
    )

    cap_xpts = captain["gw_xpts"].get(target_gw, 0.0) if captain else 0.0

    return {
        "gw": target_gw,
        "formation": f"{best_formation[0]}-{best_formation[1]}-{best_formation[2]}",
        "starters": best_starters,
        "bench": bench,
        "captain_id": captain["id"] if captain else None,
        "vice_captain_id": vice["id"] if vice else None,
        "starting_xpts": round(total_xi, 2),
        "starting_xpts_with_captain": round(total_xi + cap_xpts, 2),
        "bench_xpts": round(sum(p["gw_xpts"].get(target_gw, 0.0) for p in bench), 2),
        "captain_picks": {
            "safe": _cap_summary(safe_pick, target_gw, "ปลอดภัย (EO สูง กันอันดับร่วง)"),
            "upside": _cap_summary(upside_pick, target_gw, "ลุ้นเพดานแต้มสูงสุด (xGI + โปรแกรมดี)"),
            "differential": _cap_summary(
                diff_pick,
                target_gw,
                "สายฉีก (Differential ยอดถือครอง <10%)"
                if (diff_pick and diff_pick["selected_by_percent"] < 10.0)
                else "ตัวเลือกถือครองน้อยสุดในกลุ่มท็อป",
            ),
        },
    }


def _cap_summary(p: dict[str, Any] | None, gw: int, tag: str) -> dict[str, Any] | None:
    if not p:
        return None
    fx = next((f for f in p["upcoming_fixtures"] if f["gw"] == gw), None)
    return {
        "id": p["id"],
        "web_name": p["web_name"],
        "team_short": p["team_short"],
        "pos_name": p["pos_name"],
        "xpts": round(p["gw_xpts"].get(gw, 0.0), 2),
        "selected_by_percent": p["selected_by_percent"],
        "fixture": fx["label"] if fx else "-",
        "reason": tag,
        "range": _next_range(p, gw),
    }


def _next_range(p: dict[str, Any], gw: int) -> dict[str, float] | None:
    """Points spread (P10/P50/P90, P(10+)) - only computed for the next GW."""
    gws = [int(g) for g in (p.get("gw_xpts") or {})]
    return p.get("next_gw_range") if gws and int(gw) == min(gws) else None


def _evaluate_horizon_score(
    squad_ids: list[int],
    players_map: dict[int, dict[str, Any]],
    gws: list[int],
    decay: float = HORIZON_DECAY,
) -> tuple[float, float, list[dict[str, Any]]]:
    """Return (horizon_xpts_with_cap, next_gw_xpts_with_cap, per_gw_breakdown)."""
    total = 0.0
    breakdown: list[dict[str, Any]] = []
    for idx, gw in enumerate(gws):
        _, starters, formation, xi_points = _select_starting_xi(squad_ids, players_map, gw)
        captain_points = max((p["gw_xpts"].get(gw, 0.0) for p in starters), default=0.0)
        pts = round(xi_points + captain_points, 2)
        total += pts * (decay ** idx)
        breakdown.append({"gw": gw, "xpts": pts, "formation": "-".join(map(str, formation))})
    next_pts = breakdown[0]["xpts"] if breakdown else 0.0
    return round(total, 2), round(next_pts, 2), breakdown


def _select_candidate_pool(
    squad_ids: list[int],
    players_map: dict[int, dict[str, Any]],
    gws: list[int],
    per_pos: int = 24,
) -> dict[int, list[dict[str, Any]]]:
    """Select top healthy transfer candidates per position."""
    squad_set = set(squad_ids)
    next_gw = gws[0]
    pool: dict[int, list[dict[str, Any]]] = {1: [], 2: [], 3: [], 4: []}

    for pos in (1, 2, 3, 4):
        cands = [
            p
            for p in players_map.values()
            if p["pos"] == pos
            and p["id"] not in squad_set
            and p["status"] == "a"
            and p["gw_xmins"].get(next_gw, 0.0) >= 56.0
        ]
        by_horizon = sorted(
            cands,
            key=lambda p: sum(p["gw_xpts"].get(gw, 0.0) for gw in gws),
            reverse=True,
        )[:per_pos]
        by_next = sorted(
            cands,
            key=lambda p: p["gw_xpts"].get(next_gw, 0.0),
            reverse=True,
        )[:8]
        by_value = sorted(
            cands,
            key=lambda p: sum(p["gw_xpts"].get(gw, 0.0) for gw in gws) / max(3.5, p["now_cost"] / 10.0),
            reverse=True,
        )[:8]

        merged: dict[int, dict[str, Any]] = {}
        for p in by_horizon + by_next + by_value:
            merged[p["id"]] = p

        ordered = sorted(
            merged.values(),
            key=lambda p: sum(p["gw_xpts"].get(gw, 0.0) for gw in gws),
            reverse=True,
        )[:per_pos]
        pool[pos] = ordered

    return pool


def _club_check(
    base_clubs: Counter[int],
    out_players: list[dict[str, Any]],
    in_players: list[dict[str, Any]],
) -> bool:
    counts = base_clubs.copy()
    for p in out_players:
        counts[p["team_id"]] -= 1
    for p in in_players:
        counts[p["team_id"]] += 1
        if counts[p["team_id"]] > 3:
            return False
    return True


def _build_plan_record(
    swaps: list[tuple[dict[str, Any], dict[str, Any]]],
    new_squad_ids: list[int],
    valuations_by_id: dict[int, dict[str, Any]],
    bank: int,
    available_ft: int,
    max_ft: int,
    players_map: dict[int, dict[str, Any]],
    gws: list[int],
    baseline_horizon: float,
    baseline_next: float,
    baseline_playable: int,
) -> dict[str, Any]:
    num_transfers = len(swaps)
    ft_used = min(available_ft, num_transfers)
    hit_transfers = max(0, num_transfers - available_ft)
    hit_cost = hit_transfers * 4

    total_sell = sum(valuations_by_id[o["id"]]["selling_cost"] for o, _ in swaps)
    total_buy = sum(i["now_cost"] for _, i in swaps)
    bank_after = bank + total_sell - total_buy
    locked_lost = sum(valuations_by_id[o["id"]]["locked_profit"] for o, _ in swaps)

    use_undiscounted = False
    if swaps and HORIZON_DECAY < 1.0 and gws:
        ngw = gws[0]
        for out_p, _ in swaps:
            if out_p["gw_xmins"].get(ngw, 0.0) < OUT_BAD_XMINS or sum(out_p["gw_xpts"].get(g, 0.0) for g in gws) < OUT_BAD_HXPTS:
                use_undiscounted = True
                break

    if use_undiscounted:
        in_to_out = {i["id"]: o["id"] for o, i in swaps}
        old_squad_ids = [in_to_out.get(eid, eid) for eid in new_squad_ids]
        base_h_eval, _, _ = _evaluate_horizon_score(old_squad_ids, players_map, gws, decay=1.0)
        new_horizon, new_next, breakdown = _evaluate_horizon_score(new_squad_ids, players_map, gws, decay=1.0)
    else:
        base_h_eval = baseline_horizon
        new_horizon, new_next, breakdown = _evaluate_horizon_score(new_squad_ids, players_map, gws)
    gross_gain = round(new_horizon - base_h_eval, 2)
    next_gain = round(new_next - baseline_next, 2)
    net_gain = round(gross_gain - hit_cost, 2)

    min_in_xm = min((in_p["gw_xmins"].get(gws[0], 0.0) for _, in_p in swaps), default=90.0) if gws else 90.0
    if hit_cost == 0:
        verdict = "FREE_TRANSFER"
        verdict_label = "ใช้ Free Transfer (ไม่เสียแต้ม)"
    elif baseline_playable >= 11 and min_in_xm < HIT_MIN_IN_XMINS:
        verdict = "AVOID_HIT"
        verdict_label = f"ไม่คุ้ม: ตัวเข้าคาดลง ~{min_in_xm:.0f} นาที (<{int(HIT_MIN_IN_XMINS)}) ไม่แนะนำกด Hit"
    elif (net_gain >= 1.5 and next_gain >= 1.0) or (baseline_playable < 11 and net_gain >= -0.5):
        verdict = "WORTH_HIT"
        verdict_label = f"คุ้มค่า: ค่าปรับ -{hit_cost} • สุทธิหลังหัก {net_gain:+.1f} แต้ม"
    else:
        verdict = "AVOID_HIT"
        verdict_label = f"ไม่คุ้ม: ค่าปรับ -{hit_cost} • สุทธิหลังหัก {net_gain:+.1f} แต้ม (แนะนำรอใช้ FT ฟรี)"

    if num_transfers == 0:
        rem_ft_next = min(max_ft, available_ft + 1)
    elif hit_cost > 0:
        rem_ft_next = 1
    else:
        rem_ft_next = min(max_ft, max(0, available_ft - num_transfers) + 1)

    swap_items = []
    for out_p, in_p in swaps:
        val = valuations_by_id[out_p["id"]]
        swap_items.append(
            {
                "out": {
                    "id": out_p["id"],
                    "web_name": out_p["web_name"],
                    "team_short": out_p["team_short"],
                    "pos_name": out_p["pos_name"],
                    "now_cost": out_p["now_cost"],
                    "selling_cost": val["selling_cost"],
                    "locked_profit": val["locked_profit"],
                    "horizon_xpts": round(sum(out_p["gw_xpts"].get(gw, 0.0) for gw in gws), 2),
                },
                "in": {
                    "id": in_p["id"],
                    "web_name": in_p["web_name"],
                    "team_short": in_p["team_short"],
                    "pos_name": in_p["pos_name"],
                    "now_cost": in_p["now_cost"],
                    "horizon_xpts": round(sum(in_p["gw_xpts"].get(gw, 0.0) for gw in gws), 2),
                    "next_gw_xpts": in_p["next_gw_xpts"],
                    "upcoming_fixtures": in_p["upcoming_fixtures"][:3],
                    "p_60": round(
                        sum(
                            prob
                            for prob, _, app in __import__("fpl_engine.model", fromlist=["minutes_scenarios"]).minutes_scenarios(
                                float((in_p.get("gw_xmins") or {}).get(gws[0], 0.0)) if gws else 0.0,
                                (in_p.get("rolling") or {}).get("min_profile"),
                            )
                            if app == 2
                        ),
                        4,
                    ),
                    "p_ge10": (in_p.get("next_gw_range") or {}).get("p_ge10"),
                    "range": in_p.get("next_gw_range"),
                },
            }
        )

    return {
        "num_transfers": num_transfers,
        "ft_used": ft_used,
        "hit_cost": hit_cost,
        "bank_after": bank_after,
        "locked_value_lost": locked_lost,
        "remaining_ft_next_gw": rem_ft_next,
        "new_horizon_xpts": new_horizon,
        "new_next_gw_xpts": new_next,
        "gross_horizon_gain": gross_gain,
        "next_gw_gain": next_gain,
        "net_horizon_gain": net_gain,
        "hit_verdict": verdict,
        "hit_verdict_label": verdict_label,
        "swaps": swap_items,
        "gw_breakdown": breakdown,
        "new_squad_ids": new_squad_ids,
    }


def _enrich_plan_metrics(
    plan: dict[str, Any],
    players_map: dict[int, dict[str, Any]],
    all_gws: list[int],
    squad_ids: list[int],
    available_ft: int,
    max_ft: int,
    baseline_breakdown: list[dict[str, Any]],
    baseline_horizons: dict[int, float],
) -> None:
    """Enrich a plan dict IN PLACE with P0.3 decision metrics (all existing keys are preserved)."""
    next_gw = all_gws[0] if all_gws else None
    num_transfers = int(plan.get("num_transfers", 0) or 0)
    hit_cost = int(plan.get("hit_cost", 0) or 0)

    # 1) Horizon snapshot: xPts / net gain at 1, 3, 5, 8 GW (clipped to available GWs).
    new_ids = plan.get("new_squad_ids", squad_ids)
    horizon_xpts_map: dict[str, dict[str, Any]] = {}
    for k in (1, 3, 5, 8):
        n = min(k, len(all_gws))
        if n <= 0:
            horizon_xpts_map[str(k)] = {"xpts": 0.0, "net_gain": 0.0, "gws": 0}
            continue
        xpts = _evaluate_horizon_score(new_ids, players_map, all_gws[:n])[0]
        horizon_xpts_map[str(k)] = {
            "xpts": round(xpts, 2),
            "net_gain": round(xpts - baseline_horizons[n], 2),
            "gws": n,
        }
    plan["horizon_xpts_map"] = horizon_xpts_map

    # 2) Option value of the free transfers spent vs rolling them.
    if num_transfers == 0:
        ft_value_cost = 0.0
    else:
        spent_ft = int(plan.get("ft_used", 0) or 0)
        # At the FT cap the first spent FT would be lost on a roll anyway -> no option cost.
        if spent_ft > 0 and available_ft >= max_ft:
            spent_ft -= 1
        ft_value_cost = round(spent_ft * FT_OPTION_VALUE, 2)
    plan["ft_value_cost"] = ft_value_cost

    # 3) Net gain relative to simply rolling the free transfer(s).
    net_gain_vs_roll = (
        0.0 if num_transfers == 0 else round(float(plan.get("net_horizon_gain", 0.0) or 0.0) - ft_value_cost, 2)
    )
    plan["net_gain_vs_roll"] = net_gain_vs_roll

    # 4) Earliest GW where cumulative xPts delta repays the hit cost.
    if hit_cost == 0:
        plan["hit_breakeven_gws"] = 0
    else:
        breakeven: int | None = None
        cum = 0.0
        for idx, row in enumerate(plan.get("gw_breakdown", []) or []):
            base_x = baseline_breakdown[idx]["xpts"] if idx < len(baseline_breakdown) else 0.0
            cum += float(row.get("xpts", 0.0)) - base_x
            if cum >= hit_cost:
                breakeven = idx + 1
                break
        plan["hit_breakeven_gws"] = breakeven

    # 5) Rotation risk from the incoming players.
    swaps = plan.get("swaps", []) or []
    if not swaps:
        plan["rotation_risk"] = {
            "level": "low",
            "min_p60": 1.0,
            "min_xmins": 90.0,
            "label_th": "ไม่มีความเสี่ยงตัวใหม่",
        }
    else:
        p60s: list[float] = []
        xmins: list[float] = []
        for s in swaps:
            in_p = s.get("in") or {}
            if in_p.get("p_60") is not None:
                p60s.append(float(in_p["p_60"]))
            if next_gw is not None and in_p.get("id") in players_map:
                xmins.append(float(players_map[in_p["id"]]["gw_xmins"].get(next_gw, 0.0)))
        min_p60 = min(p60s) if p60s else 1.0
        min_xmins = min(xmins) if xmins else 90.0
        if min_p60 < 0.5 or min_xmins < 60.0:
            level = "high"
            label_th = f"เสี่ยงโรเทชันสูง (60 นาที+ ต่ำสุด {min_p60:.0%}, ลงสนามคาด {min_xmins:.0f} นาที)"
        elif min_p60 < 0.8 or min_xmins < 75.0:
            level = "medium"
            label_th = f"เสี่ยงโรเทชันปานกลาง (60 นาที+ ต่ำสุด {min_p60:.0%}, ลงสนามคาด {min_xmins:.0f} นาที)"
        else:
            level = "low"
            label_th = "เสี่ยงโรเทชันต่ำ (ตัวใหม่น่าลงสนามเต็ม)"
        plan["rotation_risk"] = {
            "level": level,
            "min_p60": round(min_p60, 4),
            "min_xmins": round(min_xmins, 1),
            "label_th": label_th,
        }

    # 6) Budget flexibility.
    bank_after = int(plan.get("bank_after", 0) or 0)
    locked_lost = int(plan.get("locked_value_lost", 0) or 0)
    if bank_after >= 10:
        budget_label = f"คล่องตัวดี (£{bank_after / 10:.1f}m)"
    elif bank_after >= 5:
        budget_label = "พอดีงบ"
    else:
        budget_label = "ตึงงบ"
    plan["budget_flex"] = {"bank_after": bank_after, "locked_value_lost": locked_lost, "label_th": budget_label}

    # 7) Concise Thai rationale comparing vs Roll FT.
    plan["reason_th"] = _plan_reason_th(num_transfers, net_gain_vs_roll, hit_cost)


def _plan_reason_th(num_transfers: int, net_gain_vs_roll: float, hit_cost: int) -> str:
    if num_transfers == 0:
        return "ไม่เปลี่ยนตัว เก็บ FT ไว้รอจังหวะที่คุ้มกว่า"
    if net_gain_vs_roll > 0:
        tail = f" แม้ติดลบ -{hit_cost}" if hit_cost > 0 else " โดยไม่เสีย Hit"
        return f"คุ้มกว่าเก็บ FT +{net_gain_vs_roll:.1f} แต้ม{tail}"
    if net_gain_vs_roll < 0:
        return f"เก็บ FT ดีกว่า (ดีลนี้ยังขาด {-net_gain_vs_roll:.1f} แต้ม)"
    return "พอ ๆ กับการเก็บ FT (คุ้มเท่ากัน)"


def recommend_transfers(
    squad_ids: list[int],
    valuations_by_id: dict[int, dict[str, Any]],
    bank: int,
    available_ft: int,
    players_map: dict[int, dict[str, Any]],
    gws: list[int],
    horizon: int = 5,
    max_ft: int = 5,
    available_chips: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Search 1, 2, and 3-transfer plans and evaluate Free vs Roll FT vs -4 Hit economics."""
    use_gws = gws[:horizon]
    if not use_gws:
        return {
            "horizon": horizon,
            "gws": [],
            "available_ft": available_ft,
            "bank": bank,
            "baseline": {"horizon_xpts": 0.0, "next_gw_xpts": 0.0, "gw_breakdown": []},
            "best_free_plan": None,
            "best_hit_plan": None,
            "hit_plans": {"hit_4": None, "hit_8": None, "hit_12": None},
            "roll_ft_plan": None,
            "top_alternatives": [],
        }
    next_gw = use_gws[0]
    base_lineup = optimize_lineup(squad_ids, players_map, next_gw)
    baseline_playable = sum(
        1 for p in base_lineup["starters"] if p["gw_xmins"].get(next_gw, 0.0) >= 45.0
    )
    baseline_horizon, baseline_next, baseline_breakdown = _evaluate_horizon_score(
        squad_ids, players_map, use_gws
    )

    squad_players = [players_map[eid] for eid in squad_ids if eid in players_map]
    has_playable_gk = any(p["pos"] == 1 and p["gw_xmins"].get(next_gw, 0.0) >= 45.0 for p in squad_players)
    outgoing_pool = [p for p in squad_players if not (has_playable_gk and p["pos"] == 1)]
    base_clubs = Counter(p["team_id"] for p in squad_players)
    cand_pool = _select_candidate_pool(squad_ids, players_map, use_gws, per_pos=22)

    all_plans: list[dict[str, Any]] = []

    # 1-Transfer Search
    for out_p in outgoing_pool:
        sell_val = valuations_by_id[out_p["id"]]["selling_cost"]
        max_afford = sell_val + bank
        for in_p in cand_pool[out_p["pos"]]:
            if in_p["now_cost"] > max_afford:
                continue
            if not _club_check(base_clubs, [out_p], [in_p]):
                continue
            new_ids = [in_p["id"] if eid == out_p["id"] else eid for eid in squad_ids]
            rec = _build_plan_record(
                [(out_p, in_p)],
                new_ids,
                valuations_by_id,
                bank,
                available_ft,
                max_ft,
                players_map,
                use_gws,
                baseline_horizon,
                baseline_next,
                baseline_playable,
            )
            all_plans.append(rec)

    # 2-Transfer Search (pruned fast search over all 105 outgoing pairs)
    player_h_xpts = {
        eid: sum(players_map[eid]["gw_xpts"].get(gw, 0.0) for gw in use_gws)
        for eid in squad_ids
    }
    cand_h_xpts = {
        p["id"]: sum(p["gw_xpts"].get(gw, 0.0) for gw in use_gws)
        for pos_list in cand_pool.values()
        for p in pos_list
    }

    two_swap_candidates: list[tuple[float, dict[str, Any], dict[str, Any], dict[str, Any], dict[str, Any]]] = []
    for o1, o2 in combinations(outgoing_pool, 2):
        total_budget = valuations_by_id[o1["id"]]["selling_cost"] + valuations_by_id[o2["id"]]["selling_cost"] + bank
        out_raw = player_h_xpts[o1["id"]] + player_h_xpts[o2["id"]]
        for i1 in cand_pool[o1["pos"]][:14]:
            if i1["now_cost"] > total_budget - 38:
                continue
            for i2 in cand_pool[o2["pos"]][:14]:
                if i2["id"] == i1["id"]:
                    continue
                if i1["now_cost"] + i2["now_cost"] > total_budget:
                    continue
                if cand_h_xpts[i1["id"]] + cand_h_xpts[i2["id"]] - out_raw < -0.5:
                    continue
                if not _club_check(base_clubs, [o1, o2], [i1, i2]):
                    continue
                raw_gain = cand_h_xpts[i1["id"]] + cand_h_xpts[i2["id"]] - out_raw
                two_swap_candidates.append((raw_gain, o1, o2, i1, i2))

    two_swap_candidates.sort(key=lambda x: x[0], reverse=True)
    seen_2_sets: set[frozenset[int]] = set()
    evaluated_2 = 0
    top_2_plans: list[dict[str, Any]] = []

    for _, o1, o2, i1, i2 in two_swap_candidates:
        if evaluated_2 >= 90:
            break
        new_ids = [
            i1["id"] if eid == o1["id"] else (i2["id"] if eid == o2["id"] else eid)
            for eid in squad_ids
        ]
        fs = frozenset(new_ids)
        if fs in seen_2_sets:
            continue
        seen_2_sets.add(fs)
        evaluated_2 += 1
        rec = _build_plan_record(
            [(o1, i1), (o2, i2)],
            new_ids,
            valuations_by_id,
            bank,
            available_ft,
            max_ft,
            players_map,
            use_gws,
            baseline_horizon,
            baseline_next,
            baseline_playable,
        )
        all_plans.append(rec)
        top_2_plans.append(rec)

    # Beam-search 3..N transfers so we always evaluate -4, -8, and -12 hit tiers
    max_search_transfers = min(6, available_ft + 3)
    prev_level_plans = sorted(top_2_plans, key=lambda r: r["net_horizon_gain"], reverse=True)
    for depth in range(3, max_search_transfers + 1):
        if not prev_level_plans:
            break
        seen_depth_sets: set[frozenset[int]] = set()
        next_level_plans: list[dict[str, Any]] = []
        for base_plan in prev_level_plans[:8]:
            swapped_out_ids = {s["out"]["id"] for s in base_plan["swaps"]}
            swapped_in_ids = {s["in"]["id"] for s in base_plan["swaps"]}
            rem_bank = base_plan["bank_after"]
            curr_ids = base_plan["new_squad_ids"]
            curr_clubs = Counter(players_map[eid]["team_id"] for eid in curr_ids)
            rem_out = [p for p in outgoing_pool if p["id"] not in swapped_out_ids]

            best_next = []
            for o_next in rem_out:
                max_afford = valuations_by_id[o_next["id"]]["selling_cost"] + rem_bank
                for i_next in cand_pool[o_next["pos"]][:10]:
                    if i_next["id"] in swapped_in_ids or i_next["now_cost"] > max_afford:
                        continue
                    if not _club_check(curr_clubs, [o_next], [i_next]):
                        continue
                    diff_next = cand_h_xpts[i_next["id"]] - player_h_xpts[o_next["id"]]
                    best_next.append((diff_next, o_next, i_next))

            best_next.sort(key=lambda x: x[0], reverse=True)
            for _, o_next, i_next in best_next[:4]:
                new_ids = [i_next["id"] if eid == o_next["id"] else eid for eid in curr_ids]
                fs = frozenset(new_ids)
                if fs in seen_depth_sets:
                    continue
                seen_depth_sets.add(fs)
                swaps_d = [
                    (players_map[s["out"]["id"]], players_map[s["in"]["id"]]) for s in base_plan["swaps"]
                ] + [(o_next, i_next)]
                rec_d = _build_plan_record(
                    swaps_d,
                    new_ids,
                    valuations_by_id,
                    bank,
                    available_ft,
                    max_ft,
                    players_map,
                    use_gws,
                    baseline_horizon,
                    baseline_next,
                    baseline_playable,
                )
                all_plans.append(rec_d)
                next_level_plans.append(rec_d)

        prev_level_plans = sorted(next_level_plans, key=lambda r: r["net_horizon_gain"], reverse=True)

    # Deduplicate by final squad set, keeping highest net_horizon_gain (and fewer transfers on ties)
    dedup: dict[frozenset[int], dict[str, Any]] = {}
    for p in all_plans:
        fs = frozenset(p["new_squad_ids"])
        if fs not in dedup or (p["net_horizon_gain"], -p["num_transfers"]) > (
            dedup[fs]["net_horizon_gain"],
            -dedup[fs]["num_transfers"],
        ):
            dedup[fs] = p

    unique_plans = sorted(
        dedup.values(),
        key=lambda p: (p["net_horizon_gain"], -p["hit_cost"], -p["num_transfers"]),
        reverse=True,
    )

    free_plans = [p for p in unique_plans if p["hit_cost"] == 0]
    hit_4_plans = [p for p in unique_plans if p["hit_cost"] == 4]
    hit_8_plans = [p for p in unique_plans if p["hit_cost"] == 8]
    hit_12_plans = [p for p in unique_plans if p["hit_cost"] == 12]

    best_free = free_plans[0] if free_plans else None
    best_hit = hit_4_plans[0] if hit_4_plans else None
    best_hit_8 = hit_8_plans[0] if hit_8_plans else None
    best_hit_12 = hit_12_plans[0] if hit_12_plans else None

    roll_plan = {
        "num_transfers": 0,
        "ft_used": 0,
        "hit_cost": 0,
        "bank_after": bank,
        "locked_value_lost": 0,
        "remaining_ft_next_gw": min(max_ft, available_ft + 1),
        "new_horizon_xpts": baseline_horizon,
        "new_next_gw_xpts": baseline_next,
        "gross_horizon_gain": 0.0,
        "next_gw_gain": 0.0,
        "net_horizon_gain": 0.0,
        "hit_verdict": "ROLL_FT",
        "hit_verdict_label": f"ดอง FT ไว้ใช้สัปดาห์หน้า (จะได้เพิ่มเป็น {min(max_ft, available_ft + 1)} FT)",
        "swaps": [],
        "gw_breakdown": baseline_breakdown,
    }

    # Build top alternatives (clean serialized without raw huge lists)
    top_alternatives = unique_plans[:6]

    # Canonical decision rows: roll, t1 (best 1 FT), t2_3 (best 2-3 FT), hit_4, hit_8, chip.
    t1_plan = max(
        (p for p in free_plans if p["num_transfers"] == 1),
        key=lambda p: p["net_horizon_gain"],
        default=None,
    )
    t2_3_plan = max(
        (p for p in free_plans if 2 <= p["num_transfers"] <= 3),
        key=lambda p: p["net_horizon_gain"],
        default=None,
    )

    # P0.3 decision engine: enrich every surfaced plan with comparison metrics in place.
    baseline_horizons = {
        k: _evaluate_horizon_score(squad_ids, players_map, gws[:min(k, len(gws))])[0]
        for k in (1, 3, 5, 8)
    }
    _enriched: set[int] = set()
    for p in [best_free, best_hit, best_hit_8, best_hit_12, roll_plan, t1_plan, t2_3_plan] + top_alternatives:
        if p is not None and id(p) not in _enriched:
            _enriched.add(id(p))
            _enrich_plan_metrics(
                p, players_map, gws, squad_ids, available_ft, max_ft, baseline_breakdown, baseline_horizons
            )

    chip_avail = {str(c.get("name")): bool(c.get("available")) for c in (available_chips or [])}
    chip_trigger = (
        baseline_playable <= 8
        or (best_free is None and best_hit is not None and best_hit["net_horizon_gain"] > 0)
        or (best_hit_8 is not None and best_hit_8["net_horizon_gain"] >= 4.0)
    )
    include_chip = chip_trigger and (chip_avail.get("wildcard") or chip_avail.get("freehit"))

    def _row(key: str, label_th: str, plan: dict[str, Any] | None) -> dict[str, Any]:
        return {
            "key": key,
            "label_th": label_th,
            "plan": plan,
            "is_recommended": False,
            "net_gain_vs_roll": plan.get("net_gain_vs_roll") if plan is not None else None,
            "reason_th": plan.get("reason_th") if plan is not None else "",
        }

    rows: list[dict[str, Any]] = [_row("roll", "เก็บ FT ไว้", roll_plan)]
    if t1_plan is not None:
        rows.append(_row("t1", "ใช้ 1 FT ฟรี", t1_plan))
    if t2_3_plan is not None:
        rows.append(_row("t2_3", "ใช้ 2-3 FT ฟรี", t2_3_plan))
    if best_hit is not None:
        rows.append(_row("hit_4", "ติดลบ -4 (Hit)", best_hit))
    if best_hit_8 is not None:
        rows.append(_row("hit_8", "ติดลบ -8 (Hit)", best_hit_8))
    if include_chip:
        rows.append(
            {
                "key": "chip",
                "label_th": "ใช้ชิป (Wildcard/Free Hit)",
                "plan": None,
                "is_recommended": False,
                "net_gain_vs_roll": None,
                "reason_th": "มี Wildcard/Free Hit พร้อมใช้ — รีเซ็ตทีมได้เมื่อแผนย้ายตัวไม่คุ้ม",
            }
        )

    # Exactly one row wins: highest net_gain_vs_roll; ties favor Roll FT / lower hit_cost.
    def _row_rank(row: dict[str, Any]) -> tuple[float, bool, int]:
        plan = row.get("plan")
        if plan is None:
            return (float("-inf"), False, 0)
        nvr = row.get("net_gain_vs_roll")
        return (float(nvr) if nvr is not None else float("-inf"), row["key"] == "roll", -(int(plan.get("hit_cost") or 0)))

    winner = max(rows, key=_row_rank)
    winner["is_recommended"] = True

    # Strategy profiles: safe / balanced / aggressive.
    def _profile(key: str, label_th: str, plan_key: str, plan: dict[str, Any] | None) -> dict[str, Any]:
        return {
            "key": key,
            "label_th": label_th,
            "plan_key": plan_key,
            "net_gain_vs_roll": plan["net_gain_vs_roll"] if plan is not None else 0.0,
            "reason_th": plan["reason_th"] if plan is not None else "ไม่มีดีลที่คุ้ม",
            "plan": plan,
        }

    free_best = max(
        (p for p in (t1_plan, t2_3_plan) if p is not None and p["net_gain_vs_roll"] > 0),
        key=lambda p: p["net_gain_vs_roll"],
        default=None,
    )
    balanced = (
        _profile("balanced", "สมดุล", "t1" if free_best is t1_plan else "t2_3", free_best)
        if free_best is not None
        else _profile("balanced", "สมดุล", "roll", roll_plan)
    )

    hit_best = max(
        (p for p in (best_hit, best_hit_8) if p is not None and p["net_gain_vs_roll"] > 0),
        key=lambda p: p["net_gain_vs_roll"],
        default=None,
    )
    if hit_best is not None:
        aggressive = _profile("aggressive", "เกมรุก", "hit_4" if hit_best is best_hit else "hit_8", hit_best)
    elif balanced["plan"] is not None and balanced["plan"] is not roll_plan:
        aggressive = _profile("aggressive", "เกมรุก", balanced["plan_key"], balanced["plan"])
    else:
        aggressive = _profile("aggressive", "เกมรุก", "roll", roll_plan)

    strategy_profiles = {
        "safe": _profile("safe", "ปลอดภัย", "roll", roll_plan),
        "balanced": balanced,
        "aggressive": aggressive,
    }

    return {
        "horizon": len(use_gws),
        "gws": use_gws,
        "available_ft": available_ft,
        "bank": bank,
        "baseline": {
            "horizon_xpts": baseline_horizon,
            "next_gw_xpts": baseline_next,
            "playable_starters": baseline_playable,
            "gw_breakdown": baseline_breakdown,
        },
        "best_free_plan": best_free,
        "roll_ft_plan": roll_plan,
        "best_hit_plan": best_hit,
        "hit_plans": {
            "hit_4": best_hit,
            "hit_8": best_hit_8,
            "hit_12": best_hit_12,
        },
        "top_alternatives": top_alternatives,
        "decision_matrix": rows,
        "strategy_profiles": strategy_profiles,
        "candidate_pool": {
            str(pos): [
                {
                    "id": c["id"],
                    "web_name": c["web_name"],
                    "team_id": c["team_id"],
                    "team_short": c["team_short"],
                    "pos": c["pos"],
                    "pos_name": c["pos_name"],
                    "now_cost": c["now_cost"],
                    "next_gw_xpts": c["next_gw_xpts"],
                    "horizon_xpts": round(sum(c["gw_xpts"].get(gw, 0.0) for gw in use_gws), 2),
                    "rolling_xgi90": c["rolling"]["rolling_xgi90"],
                    "rolling_defcon90": c["rolling"]["rolling_defcon90"],
                    "selected_by_percent": c["selected_by_percent"],
                    "upcoming_fixtures": c["upcoming_fixtures"][:3],
                }
                for c in plist
            ]
            for pos, plist in cand_pool.items()
        },
    }


def simulate_custom_transfers(
    squad_ids: list[int],
    valuations_by_id: dict[int, dict[str, Any]],
    swaps_req: list[dict[str, int]],
    bank: int,
    available_ft: int,
    players_map: dict[int, dict[str, Any]],
    gws: list[int],
    max_ft: int = 5,
) -> dict[str, Any]:
    """Validate and simulate user-selected swaps in the Transfer Sandbox."""
    errors: list[str] = []
    squad_set = set(squad_ids)
    working_valuations = dict(valuations_by_id)
    swaps: list[tuple[dict[str, Any], dict[str, Any]]] = []
    new_squad_ids = list(squad_ids)

    for item in swaps_req:
        out_id = int(item.get("out_id", 0))
        in_id = int(item.get("in_id", 0))
        if out_id not in squad_set:
            errors.append(f"นักเตะขาออกรหัส {out_id} ไม่ได้อยู่ในทีมปัจจุบัน")
            continue
        if in_id in squad_set:
            errors.append(f"นักเตะขาเข้ารหัส {in_id} อยู่ในทีมหรือถูกเลือกซ้ำแล้ว")
            continue
        out_p = players_map.get(out_id)
        in_p = players_map.get(in_id)
        if not out_p or not in_p:
            errors.append("ไม่พบข้อมูลนักเตะที่เลือก")
            continue
        if out_p["pos"] != in_p["pos"]:
            errors.append(
                f"ตำแหน่งไม่ตรงกัน: {out_p['web_name']} ({out_p['pos_name']}) -> {in_p['web_name']} ({in_p['pos_name']})"
            )
            continue
        swaps.append((out_p, in_p))
        squad_set.remove(out_id)
        squad_set.add(in_id)
        working_valuations.setdefault(
            in_id,
            {
                "purchase_cost": in_p["now_cost"],
                "selling_cost": in_p["now_cost"],
                "locked_profit": 0,
            },
        )
        idx = new_squad_ids.index(out_id)
        new_squad_ids[idx] = in_id

    total_sell = sum(working_valuations[o["id"]]["selling_cost"] for o, _ in swaps)
    total_buy = sum(i["now_cost"] for _, i in swaps)
    bank_after = bank + total_sell - total_buy
    if bank_after < 0:
        errors.append(f"งบประมาณไม่พอ (ขาดอีก {abs(bank_after) / 10:.1f}m)")

    is_valid, squad_errors, _ = validate_squad(new_squad_ids, players_map)
    if not is_valid:
        errors.extend(squad_errors)

    use_gws = gws
    if not use_gws:
        return {
            "valid": False,
            "errors": errors or ["ไม่มี Gameweek ที่เหลือสำหรับจำลอง"],
            "bank_after": bank_after,
            "baseline_breakdown": [],
        }
    next_gw = use_gws[0]
    base_lineup = optimize_lineup(squad_ids, players_map, next_gw)
    baseline_playable = sum(
        1 for p in base_lineup["starters"] if p["gw_xmins"].get(next_gw, 0.0) >= 45.0
    )
    baseline_horizon, baseline_next, baseline_breakdown = _evaluate_horizon_score(
        squad_ids, players_map, use_gws
    )

    if errors:
        return {
            "valid": False,
            "errors": errors,
            "bank_after": bank_after,
            "baseline_breakdown": baseline_breakdown,
        }

    plan = _build_plan_record(
        swaps,
        new_squad_ids,
        working_valuations,
        bank,
        available_ft,
        max_ft,
        players_map,
        use_gws,
        baseline_horizon,
        baseline_next,
        baseline_playable,
    )
    new_lineup = optimize_lineup(new_squad_ids, players_map, next_gw)

    return {
        "valid": True,
        "errors": [],
        "plan": plan,
        "baseline": {
            "horizon_xpts": baseline_horizon,
            "next_gw_xpts": baseline_next,
            "gw_breakdown": baseline_breakdown,
        },
        "new_lineup": _serialize_lineup(new_lineup),
    }


def _serialize_lineup(lineup: dict[str, Any]) -> dict[str, Any]:
    """Serialize lineup players compactly for JSON responses."""
    gw = lineup["gw"]

    def _p_card(p: dict[str, Any]) -> dict[str, Any]:
        fx = next((f for f in p["upcoming_fixtures"] if f["gw"] == gw), None)
        return {
            "id": p["id"],
            "web_name": p["web_name"],
            "team_id": p["team_id"],
            "team_short": p["team_short"],
            "team_form_tier": p.get("team_form_tier", "mid"),
            "team_form_wdl": p.get("team_form_wdl", ""),
            "selected_by_percent": p.get("selected_by_percent", 0.0),
            "penalties_order": p.get("penalties_order"),
            "direct_freekicks_order": p.get("direct_freekicks_order"),
            "cs_prob": p.get("cs_prob", 0.0),
            "pos": p["pos"],
            "pos_name": p["pos_name"],
            "now_cost": p["now_cost"],
            "xpts": round(p["gw_xpts"].get(gw, 0.0), 2),
            "horizon_xpts": p["horizon_xpts"],
            "xmins": p["gw_xmins"].get(gw, 0.0),
            "last3_xg": p["rolling"].get("last3_xg", 0.0),
            "last3_xgi": p["rolling"].get("last3_xgi", 0.0),
            "status": p["status"],
            "warnings": p["warnings"],
            "fixture": fx,
            "is_captain": p["id"] == lineup["captain_id"],
            "is_vice_captain": p["id"] == lineup["vice_captain_id"],
            "range": _next_range(p, gw),
        }

    return {
        "gw": gw,
        "formation": lineup["formation"],
        "starting_xpts": lineup["starting_xpts"],
        "starting_xpts_with_captain": lineup["starting_xpts_with_captain"],
        "bench_xpts": lineup["bench_xpts"],
        "captain_id": lineup["captain_id"],
        "vice_captain_id": lineup["vice_captain_id"],
        "captain_picks": lineup["captain_picks"],
        "starters": [_p_card(p) for p in lineup["starters"]],
        "bench": [_p_card(p) for p in lineup["bench"]],
    }


def optimize_squad_from_scratch(
    players_map: dict[int, dict[str, Any]],
    gws: list[int],
    mode: str = "wildcard",
    budget: int = 1000,
    locked_ids: list[int] | None = None,
    excluded_ids: list[int] | None = None,
) -> dict[str, Any]:
    """Optimize a full 15-man Wildcard or Free Hit squad under exact FPL rules."""
    locked = list(dict.fromkeys(int(x) for x in (locked_ids or [])))
    excluded = set(int(x) for x in (excluded_ids or []))
    use_gws = gws[:5] if mode == "wildcard" else gws[:1]
    next_gw = gws[0]

    # Validate locked players
    if len(locked) > 15:
        return {"valid": False, "errors": ["ล็อกนักเตะได้สูงสุด 15 คนเท่านั้น"]}
    locked_pos = Counter(players_map[e]["pos"] for e in locked if e in players_map)
    for pos, req in REQUIRED_POS_COUNTS.items():
        if locked_pos[pos] > req:
            return {"valid": False, "errors": ["จำนวนนักเตะที่ล็อกในตำแหน่งเดียวกันเกินโควตา"]}
    locked_clubs = Counter(players_map[e]["team_id"] for e in locked if e in players_map)
    if any(c > 3 for c in locked_clubs.values()):
        return {"valid": False, "errors": ["นักเตะที่ล็อกมีทีมเดียวกันเกิน 3 คน"]}

    def player_score(p: dict[str, Any]) -> float:
        if mode == "freehit":
            return p["gw_xpts"].get(next_gw, 0.0)
        return sum(p["gw_xpts"].get(gw, 0.0) * (0.96 ** i) for i, gw in enumerate(use_gws))

    def squad_objective(ids: list[int]) -> float:
        if mode == "freehit":
            res = optimize_lineup(ids, players_map, next_gw)
            return res["starting_xpts_with_captain"] + 0.03 * res["bench_xpts"]
        total_xi = 0.0
        total_bench = 0.0
        for idx, gw in enumerate(use_gws):
            res = optimize_lineup(ids, players_map, gw)
            w = 0.96 ** idx
            total_xi += res["starting_xpts_with_captain"] * w
            total_bench += res["bench_xpts"] * w
        return 0.90 * total_xi + 0.10 * total_bench

    # Build candidate pool per position: top scorers + cheapest reliable enablers
    pool_by_pos: dict[int, list[dict[str, Any]]] = {1: [], 2: [], 3: [], 4: []}
    for pos in (1, 2, 3, 4):
        elig = [
            p
            for p in players_map.values()
            if p["pos"] == pos
            and p["id"] not in excluded
            and p["status"] == "a"
            and p["gw_xmins"].get(next_gw, 0.0) >= 35.0
        ]
        top_score = sorted(elig, key=player_score, reverse=True)[:18]
        top_val = sorted(elig, key=lambda p: player_score(p) / max(3.5, p["now_cost"] / 10.0), reverse=True)[:10]
        cheapest_active = sorted(
            [p for p in elig if p["gw_xmins"].get(next_gw, 0.0) >= 50.0],
            key=lambda p: (p["now_cost"], -player_score(p)),
        )[:6]
        cheapest_any = sorted(
            [
                p
                for p in players_map.values()
                if p["pos"] == pos and p["id"] not in excluded and p["status"] != "u"
            ],
            key=lambda p: (p["now_cost"], -player_score(p)),
        )[:4]

        merged = {p["id"]: p for p in top_score + top_val + cheapest_active + cheapest_any}
        for eid in locked:
            if eid in players_map and players_map[eid]["pos"] == pos:
                merged[eid] = players_map[eid]
        pool_by_pos[pos] = sorted(merged.values(), key=player_score, reverse=True)

    # Start with locked players + cheapest feasible fillers
    squad: list[int] = list(locked)
    clubs = Counter(players_map[e]["team_id"] for e in squad)
    pos_counts = Counter(players_map[e]["pos"] for e in squad)

    for pos in (1, 2, 3, 4):
        need = REQUIRED_POS_COUNTS[pos] - pos_counts[pos]
        if need <= 0:
            continue
        cheap_cands = sorted(
            [p for p in pool_by_pos[pos] if p["id"] not in squad],
            key=lambda p: (p["now_cost"], -player_score(p)),
        )
        for c in cheap_cands:
            if need == 0:
                break
            if clubs[c["team_id"]] < 3:
                squad.append(c["id"])
                clubs[c["team_id"]] += 1
                need -= 1

    if len(squad) != 15:
        return {"valid": False, "errors": ["ไม่สามารถสร้างทีมที่ครบ 15 คนตามเงื่อนไขที่กำหนดได้"]}

    curr_cost = sum(players_map[e]["now_cost"] for e in squad)
    if curr_cost > budget:
        return {
            "valid": False,
            "errors": [
                f"งบประมาณไม่พอสำหรับนักเตะที่ล็อกไว้ (ต้องการอย่างน้อย {curr_cost / 10:.1f}m แต่งบคือ {budget / 10:.1f}m)"
            ],
        }

    locked_set = set(locked)
    curr_obj = squad_objective(squad)

    # Phase 1: Iterative greedy best-improvement 1-for-1 upgrades
    for _ in range(45):
        best_gain = 1e-4
        best_move: tuple[int, int] | None = None
        squad_set = set(squad)
        rem_budget = budget - curr_cost
        clubs = Counter(players_map[e]["team_id"] for e in squad)

        for idx, out_id in enumerate(squad):
            if out_id in locked_set:
                continue
            out_p = players_map[out_id]
            max_cost = out_p["now_cost"] + rem_budget
            for in_p in pool_by_pos[out_p["pos"]]:
                in_id = in_p["id"]
                if in_id in squad_set or in_p["now_cost"] > max_cost:
                    continue
                if in_p["team_id"] != out_p["team_id"] and clubs[in_p["team_id"]] >= 3:
                    continue
                # Quick lower-bound filter: don't swap into strictly worse & costlier player
                if player_score(in_p) <= player_score(out_p) * 0.85 and in_p["now_cost"] >= out_p["now_cost"]:
                    continue
                cand_squad = list(squad)
                cand_squad[idx] = in_id
                obj = squad_objective(cand_squad)
                if obj - curr_obj > best_gain:
                    best_gain = obj - curr_obj
                    best_move = (idx, in_id)

        if best_move is None:
            break
        idx, in_id = best_move
        curr_cost += players_map[in_id]["now_cost"] - players_map[squad[idx]]["now_cost"]
        squad[idx] = in_id
        curr_obj += best_gain

    # Phase 2: Cross-position 2-for-2 swaps (e.g. downgrade one slot to upgrade another)
    for _ in range(8):
        best_gain = 0.05
        best_pair: tuple[int, int, int, int] | None = None
        squad_set = set(squad)
        rem_budget = budget - curr_cost
        clubs = Counter(players_map[e]["team_id"] for e in squad)

        mutable_indices = [i for i, eid in enumerate(squad) if eid not in locked_set]
        for i, j in combinations(mutable_indices, 2):
            o1 = players_map[squad[i]]
            o2 = players_map[squad[j]]
            pair_budget = o1["now_cost"] + o2["now_cost"] + rem_budget
            # Try upgrading one and adjusting the other
            for c1 in pool_by_pos[o1["pos"]][:10]:
                if c1["id"] in squad_set:
                    continue
                for c2 in pool_by_pos[o2["pos"]][:10]:
                    if c2["id"] in squad_set or c2["id"] == c1["id"]:
                        continue
                    if c1["now_cost"] + c2["now_cost"] > pair_budget:
                        continue
                    if not _club_check(clubs, [o1, o2], [c1, c2]):
                        continue
                    # Quick heuristic filter before full lineup eval
                    if (player_score(c1) + player_score(c2)) <= (player_score(o1) + player_score(o2)) - 0.5:
                        continue
                    cand_squad = list(squad)
                    cand_squad[i] = c1["id"]
                    cand_squad[j] = c2["id"]
                    obj = squad_objective(cand_squad)
                    if obj - curr_obj > best_gain:
                        best_gain = obj - curr_obj
                        best_pair = (i, j, c1["id"], c2["id"])

        if best_pair is None:
            break
        i, j, id1, id2 = best_pair
        curr_cost += (
            players_map[id1]["now_cost"]
            + players_map[id2]["now_cost"]
            - players_map[squad[i]]["now_cost"]
            - players_map[squad[j]]["now_cost"]
        )
        squad[i] = id1
        squad[j] = id2
        curr_obj += best_gain

    ok, errs, summary = validate_squad(squad, players_map, budget_limit=budget)
    if not ok:
        return {"valid": False, "errors": errs}

    lineup = optimize_lineup(squad, players_map, next_gw)
    horizon_total, next_total, breakdown = _evaluate_horizon_score(squad, players_map, gws[:5])

    return {
        "valid": True,
        "mode": mode,
        "budget": budget,
        "total_cost": summary["total_cost"],
        "bank_left": budget - summary["total_cost"],
        "horizon_xpts": horizon_total,
        "next_gw_xpts": next_total,
        "gw_breakdown": breakdown,
        "lineup": _serialize_lineup(lineup),
        "squad_ids": squad,
    }
