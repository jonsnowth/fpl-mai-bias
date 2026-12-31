"""Multi-GW Transfer & Chip Joint Optimizer (6-8 GW) using Beam Search + DP deduplication.

Enforces official FPL constraints without modifying existing xPts formulas:
- Free Transfer accrual (1-5 FT): Roll +1 capped at 5, free use (ft - k) + 1 capped at 5,
  hit (k > ft) deducts 4 per extra transfer and resets next GW FT to 1, WC/FH preserves FT with 0 hit.
- Exact Selling Price from valuations_by_id for initial squad; newly bought players sell at now_cost.
- Club limit <= 3 players per team_id across every GW.
- Valid 15-man squad (2 GK / 5 DEF / 5 MID / 3 FWD) and valid FPL starting formation.
- Blank / Double GW detection and joint chip timing (WC / FH / BB / TC, max 1 chip/GW, once each).
- Compares 3 strategies automatically: Optimal (Max Net xPts), Conservative (Roll-FT, 0 Hit),
  and Differential (P90 ceiling + low-EO upside).
"""

from __future__ import annotations

from collections import Counter
from dataclasses import dataclass
from itertools import combinations
from typing import Any, Callable

from .optimizer import (
    _club_check,
    optimize_lineup,
    optimize_squad_from_scratch,
    validate_squad,
)
from .valuation import get_price_alert

VALID_CHIPS = ("wildcard", "freehit", "bboost", "3xc")
ChipSolver = Callable[[list[int], str, int], "list[int] | None"]

STRATEGY_CONFIGS = (
    ("optimal", "Optimal (Max Net xPts)", "แต้มสุทธิสูงสุดหลังหักค่า Hit", "#10b981"),
    ("conservative", "Conservative (Roll-FT • 0 Hit)", "ไม่เสียแต้มติดลบ เน้นสะสม FT", "#0ea5e9"),
    ("differential", "Differential (P90 Ceiling)", "ลุ้นเพดานแต้ม P90 และตัวถือครองน้อย", "#f59e0b"),
)


def _player_p90_gw(p: dict[str, Any], gw: int, first_gw: int) -> float:
    """Return P90 upside points for player p in gw (exact next_gw_range.p90 on first_gw)."""
    if gw == first_gw:
        rng = p.get("next_gw_range")
        if isinstance(rng, dict) and rng.get("p90") is not None:
            return float(rng["p90"])
    xpts = float((p.get("gw_xpts") or {}).get(gw, 0.0))
    if xpts <= 0.0:
        return 0.0
    eff_xgi90 = float((p.get("rolling") or {}).get("eff_xgi90", 0.0) or 0.0)
    return round(xpts * (1.45 + 0.45 * min(1.5, max(0.0, eff_xgi90))), 3)


def _player_diff_bonus(p: dict[str, Any], gw: int) -> float:
    """Bounded differential bonus for low-ownership (<15% EO) players with positive xPts."""
    xpts = float((p.get("gw_xpts") or {}).get(gw, 0.0))
    eo = float(p.get("selected_by_percent", 0.0) or 0.0)
    if xpts <= 0.0 or eo >= 15.0:
        return 0.0
    return round(0.35 * ((15.0 - max(0.0, eo)) / 15.0) * (xpts / 5.0), 4)


_STATUS_RISK_REASON = {
    "s": "ติดโทษแบน",
    "i": "เจ็บ (บาดเจ็บ)",
    "u": "ไม่พร้อมลงเล่น",
    "n": "ไม่พร้อมลงเล่น",
    "d": "เช็กฟิต (ลุ้นลง)",
    "m": "อยู่ในกลุ่มเสี่ยง (เช็กฟิต)",
}


def _starter_risk_flags(
    starters: list[dict[str, Any]], gw: int
) -> tuple[list[dict[str, Any]], int]:
    """Flag starters whose status != 'a' or expected minutes (gw_xmins[gw]) < 60.

    Returns (risk_flags capped to 5 sorted by ascending xmins, risk_count uncapped).
    """
    flagged: list[dict[str, Any]] = []
    for p in starters:
        status = str(p.get("status", "a") or "a")
        xmins = float((p.get("gw_xmins") or {}).get(gw, 0.0))
        if status == "a" and xmins >= 60.0:
            continue
        if status != "a":
            reason = _STATUS_RISK_REASON.get(status, "สถานะไม่พร้อมลงเล่น")
            if xmins < 60.0:
                reason = f"{reason} • ~{xmins:.0f} นาที"
        else:
            reason = f"เสี่ยงได้ลงไม่ครบ (~{xmins:.0f} นาที)"
        flagged.append(
            {
                "id": int(p["id"]),
                "web_name": str(p.get("web_name") or ""),
                "status": status,
                "xmins": round(xmins, 2),
                "reason_th": reason,
            }
        )
    flagged.sort(key=lambda x: x["xmins"])
    return flagged[:5], len(flagged)


def _gw_fixture_tags(
    players_map: dict[int, dict[str, Any]],
    squad_ids: tuple[int, ...] | list[int],
    gw: int,
) -> dict[str, Any]:
    """Count squad players with Double (>=2) or Blank (0) non-blank fixtures in gw."""
    has_any_fx = any(bool(p.get("upcoming_fixtures")) for p in players_map.values())
    if not has_any_fx:
        return {"dgw_players": 0, "bgw_players": 0, "is_dgw": False, "is_bgw": False}

    dgw_players = 0
    bgw_players = 0
    target_gw = int(gw)
    for eid in squad_ids:
        p = players_map.get(eid)
        if not p:
            continue
        fxs = p.get("upcoming_fixtures") or []
        cnt = sum(
            1
            for fx in fxs
            if int(fx.get("gw", -1)) == target_gw
            and not fx.get("is_blank")
            and not fx.get("blank")
            and fx.get("label") != "-"
        )
        if cnt >= 2:
            dgw_players += 1
        elif cnt == 0:
            bgw_players += 1

    return {
        "dgw_players": dgw_players,
        "bgw_players": bgw_players,
        "is_dgw": dgw_players > 0,
        "is_bgw": bgw_players > 0,
    }


def _next_ft_after(ft: int, num_transfers: int, chip: str | None, max_ft: int = 5) -> tuple[int, int]:
    """Return (hit_cost, next_ft) under current FPL transfer rules."""
    if chip in ("wildcard", "freehit"):
        return 0, max(1, min(max_ft, int(ft)))
    if num_transfers <= 0:
        return 0, min(max_ft, int(ft) + 1)
    if num_transfers <= ft:
        return 0, min(max_ft, (int(ft) - num_transfers) + 1)
    hit_cost = (num_transfers - int(ft)) * 4
    return hit_cost, 1


def _build_candidate_pool(
    players_map: dict[int, dict[str, Any]],
    gws: list[int],
    per_pos: int = 14,
) -> dict[int, list[dict[str, Any]]]:
    """Build compact per-position candidate pool balancing xPts, value, P90/diff, and enablers."""
    pool: dict[int, list[dict[str, Any]]] = {1: [], 2: [], 3: [], 4: []}
    if not gws:
        return pool
    first_gw = gws[0]
    cap_size = max(per_pos, 16)

    for pos in (1, 2, 3, 4):
        elig = [
            p
            for p in players_map.values()
            if p["pos"] == pos
            and p.get("status", "a") == "a"
            and max((float((p.get("gw_xmins") or {}).get(g, 0.0)) for g in gws), default=0.0) >= 35.0
        ]
        if not elig:
            elig = [p for p in players_map.values() if p["pos"] == pos and p.get("status", "a") != "u"]

        def _hz_xpts(p: dict[str, Any]) -> float:
            return sum(float((p.get("gw_xpts") or {}).get(g, 0.0)) for g in gws)

        def _hz_p90_diff(p: dict[str, Any]) -> float:
            return sum(_player_p90_gw(p, g, first_gw) + _player_diff_bonus(p, g) * 2.0 for g in gws)

        top_xpts = sorted(elig, key=_hz_xpts, reverse=True)[:per_pos]
        top_val = sorted(
            elig,
            key=lambda p: _hz_xpts(p) / max(3.5, float(p.get("now_cost", 50)) / 10.0),
            reverse=True,
        )[:8]
        top_diff = sorted(elig, key=_hz_p90_diff, reverse=True)[:8]
        enablers = sorted(elig, key=lambda p: (int(p.get("now_cost", 999)), -_hz_xpts(p)))[:4]

        merged: dict[int, dict[str, Any]] = {}
        # Interleave key buckets so cap_size preserves top xPts, P90/diff upside, and enablers
        for bucket in (top_xpts[:10], top_diff[:6], top_val[:4], enablers[:3], top_xpts, top_val, top_diff, enablers):
            for p in bucket:
                if p["id"] not in merged:
                    if len(merged) >= cap_size:
                        break
                    merged[p["id"]] = p

        pool[pos] = sorted(merged.values(), key=_hz_xpts, reverse=True)

    return pool


def _evaluate_lineup_metrics(
    squad_ids: tuple[int, ...] | list[int],
    players_map: dict[int, dict[str, Any]],
    gw: int,
    first_gw: int,
    chip: str | None = None,
    memo: dict[tuple[tuple[int, ...], int, str | None], dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Evaluate valid lineup formation, xPts, P90 ceiling, bench xPts, and differential bonus."""
    sq_key = tuple(sorted(squad_ids))
    chip_key = chip if chip in ("3xc", "bboost") else None
    cache_key = (sq_key, int(gw), chip_key)
    if memo is not None and cache_key in memo:
        return memo[cache_key]

    lu = optimize_lineup(list(sq_key), players_map, gw)
    cap_id = lu.get("captain_id")
    cap = players_map.get(cap_id) if cap_id else None
    cap_xpts = float((cap.get("gw_xpts") or {}).get(gw, 0.0)) if cap else 0.0
    cap_p90 = _player_p90_gw(cap, gw, first_gw) if cap else 0.0

    starters = lu.get("starters") or []
    bench = lu.get("bench") or []
    risk_flags, risk_count = _starter_risk_flags(starters, gw)
    base_xpts = float(lu["starting_xpts_with_captain"])
    bench_xpts = float(lu["bench_xpts"])
    base_p90 = sum(_player_p90_gw(p, gw, first_gw) for p in starters) + cap_p90
    bench_p90 = sum(_player_p90_gw(p, gw, first_gw) for p in bench)
    diff_bonus = sum(_player_diff_bonus(p, gw) * (2.0 if p["id"] == cap_id else 1.0) for p in starters)

    if chip_key == "3xc":
        gw_xpts = base_xpts + cap_xpts
        gw_p90 = base_p90 + cap_p90
        diff_bonus += _player_diff_bonus(cap, gw) if cap else 0.0
    elif chip_key == "bboost":
        gw_xpts = base_xpts + bench_xpts
        gw_p90 = base_p90 + bench_p90
        diff_bonus += sum(_player_diff_bonus(p, gw) for p in bench)
    else:
        gw_xpts = base_xpts
        gw_p90 = base_p90

    res = {
        "gw_xpts": round(gw_xpts, 2),
        "gw_p90": round(gw_p90, 2),
        "bench_xpts": round(bench_xpts, 2),
        "diff_bonus": round(diff_bonus, 3),
        "formation": lu["formation"],
        "captain_id": cap_id,
        "captain_name": cap.get("web_name") if cap else None,
        "starters_count": len(starters),
        "risk_flags": risk_flags,
        "risk_count": risk_count,
    }
    if memo is not None:
        memo[cache_key] = res
    return res


def _player_price_alert(p: dict[str, Any]) -> str:
    """Resolve price alert from precomputed field or net event transfer pressure."""
    alert = str(p.get("price_alert") or "").strip().lower()
    if alert in ("rising", "falling", "stable"):
        return alert
    if "transfers_in_event" in p or "transfers_out_event" in p:
        return get_price_alert(p)
    if "net_transfers_event" in p:
        return get_price_alert(
            {
                "transfers_in_event": p.get("net_transfers_event", 0),
                "transfers_out_event": 0,
                "selected_by_percent": p.get("selected_by_percent", 0),
            }
        )
    return "stable"


def _swap_price_urgency(out_p: dict[str, Any], in_p: dict[str, Any], bank_after: int) -> list[dict[str, Any]]:
    """Flag price-rise/fall urgency warnings for a transfer swap."""
    warnings: list[dict[str, Any]] = []
    in_alert = _player_price_alert(in_p)
    out_alert = _player_price_alert(out_p)
    tight_budget = int(bank_after) <= 0
    if in_alert == "rising":
        warnings.append(
            {
                "kind": "buy_soon",
                "player_id": int(in_p["id"]),
                "web_name": str(in_p["web_name"]),
                "urgent": tight_budget,
                "message": (
                    f"🔥 เสี่ยงงบไม่พอถ้าราคา {in_p['web_name']} ขึ้นคืนนี้ (ITB เหลือ 0.0m)"
                    if tight_budget
                    else f"📈 {in_p['web_name']} เสี่ยงราคาขึ้น — พิจารณาซื้อเร็วขึ้น"
                ),
            }
        )
    if out_alert == "falling":
        warnings.append(
            {
                "kind": "sell_soon",
                "player_id": int(out_p["id"]),
                "web_name": str(out_p["web_name"]),
                "urgent": tight_budget,
                "message": (
                    f"🔥 เสี่ยงงบไม่พอถ้าราคาขาย {out_p['web_name']} ลงคืนนี้ (ITB เหลือ 0.0m)"
                    if tight_budget
                    else f"📉 {out_p['web_name']} เสี่ยงราคาลง — พิจารณาขายก่อนราคาตก"
                ),
            }
        )
    return warnings


def _serialize_swap(out_p: dict[str, Any], in_p: dict[str, Any], sell_cost: int) -> dict[str, Any]:
    """Compact swap payload for API and frontend Timeline / Sandbox."""
    return {
        "out": {
            "id": out_p["id"],
            "web_name": out_p["web_name"],
            "team_short": out_p["team_short"],
            "pos": out_p["pos"],
            "pos_name": out_p["pos_name"],
            "selling_cost": int(sell_cost),
            "now_cost": int(out_p["now_cost"]),
            "price_alert": _player_price_alert(out_p),
        },
        "in": {
            "id": in_p["id"],
            "web_name": in_p["web_name"],
            "team_short": in_p["team_short"],
            "pos": in_p["pos"],
            "pos_name": in_p["pos_name"],
            "now_cost": int(in_p["now_cost"]),
            "price_alert": _player_price_alert(in_p),
        },
    }


def _player_rem_score(
    p: dict[str, Any],
    rem_gws: list[int],
    first_gw: int,
    mode: str,
) -> float:
    """Quick player quality score over remaining GWs for candidate ranking."""
    total = 0.0
    for idx, g in enumerate(rem_gws):
        w = 0.96 ** idx
        x = float((p.get("gw_xpts") or {}).get(g, 0.0))
        if mode == "differential":
            p90 = _player_p90_gw(p, g, first_gw)
            db = _player_diff_bonus(p, g)
            total += (0.55 * x + 0.45 * p90 + db) * w
        else:
            total += x * w
    return total


def _step_objective(metrics: dict[str, Any], hit_cost: int, mode: str, num_transfers: int, ft: int, max_ft: int) -> float:
    """Objective contribution of one GW step under the active strategy."""
    if mode == "conservative":
        roll_bonus = 0.25 if num_transfers == 0 and ft < max_ft else 0.0
        return float(metrics["gw_xpts"]) + roll_bonus
    if mode == "differential":
        return 0.55 * float(metrics["gw_xpts"]) + 0.45 * float(metrics["gw_p90"]) + float(metrics["diff_bonus"]) - hit_cost
    return float(metrics["gw_xpts"]) - hit_cost


def _pair_wildcard_swaps(
    old_squad: tuple[int, ...],
    new_squad: tuple[int, ...],
    players_map: dict[int, dict[str, Any]],
    old_sell_prices: dict[int, int],
) -> list[dict[str, Any]]:
    """Pair removed and added players by position to display WC overhaul swaps cleanly."""
    old_set = set(old_squad)
    new_set = set(new_squad)
    removed = sorted(
        [players_map[eid] for eid in old_set - new_set if eid in players_map],
        key=lambda p: (p["pos"], -int(old_sell_prices.get(p["id"], p["now_cost"]))),
    )
    added = sorted(
        [players_map[eid] for eid in new_set - old_set if eid in players_map],
        key=lambda p: (p["pos"], -int(p["now_cost"])),
    )
    swaps: list[dict[str, Any]] = []
    for o_p, i_p in zip(removed, added):
        sell_cost = int(old_sell_prices.get(o_p["id"], o_p["now_cost"]))
        swaps.append(_serialize_swap(o_p, i_p, sell_cost))
    return swaps


@dataclass
class _BeamState:
    squad: tuple[int, ...]
    sell_prices: dict[int, int]
    bank: int
    ft: int
    used_chips: frozenset[str]
    cum_score: float
    cum_net_xpts: float
    cum_raw_xpts: float
    cum_p90: float
    total_hits: int
    steps: list[dict[str, Any]]


def _get_cached_chip_squad(
    chip_mode: str,
    sub_gws: list[int],
    sellable_value: int,
    players_map: dict[int, dict[str, Any]],
    chip_solver: ChipSolver,
    cache: dict[tuple[int, int], tuple[tuple[int, ...] | None, int]],
) -> tuple[tuple[int, ...] | None, int]:
    """Fetch & validate a cached WC/FH squad that fits within sellable_value."""
    gw = int(sub_gws[0])
    budget_bucket = int(sellable_value) - (int(sellable_value) % 5)
    key = (gw, budget_bucket)
    if key in cache:
        sq, cost = cache[key]
        if sq is None or cost <= sellable_value:
            return sq, cost

    raw = chip_solver(sub_gws, chip_mode, sellable_value)
    if raw:
        ok, _, summary = validate_squad(list(raw), players_map, budget_limit=sellable_value)
        if ok:
            sq_tuple = tuple(sorted(int(x) for x in raw))
            cost = int(summary["total_cost"])
            cache[key] = (sq_tuple, cost)
            return sq_tuple, cost

    cache[key] = (None, 0)
    return None, 0


def _build_step_record(
    gw: int,
    chip: str | None,
    swaps: list[dict[str, Any]],
    num_transfers: int,
    ft_before: int,
    ft_after: int,
    hit_cost: int,
    bank_before: int,
    bank_after: int,
    metrics: dict[str, Any],
    prev_cum_net: float,
    prev_cum_p90: float,
    fx_tags: dict[str, Any],
    price_warnings: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    gw_xpts = round(float(metrics["gw_xpts"]), 2)
    gw_net_xpts = round(gw_xpts - hit_cost, 2)
    gw_p90 = round(float(metrics["gw_p90"]), 2)
    return {
        "gw": int(gw),
        "chip": chip,
        "swaps": swaps,
        "num_transfers": int(num_transfers),
        "ft_before": int(ft_before),
        "ft_after": int(ft_after),
        "hit_cost": int(hit_cost),
        "bank_before": int(bank_before),
        "bank_after": int(bank_after),
        "formation": metrics["formation"],
        "captain_id": metrics["captain_id"],
        "captain_name": metrics["captain_name"],
        "gw_xpts": gw_xpts,
        "gw_net_xpts": gw_net_xpts,
        "cum_net_xpts": round(prev_cum_net + gw_net_xpts, 2),
        "gw_p90": gw_p90,
        "cum_p90": round(prev_cum_p90 + gw_p90, 2),
        "bench_xpts": round(float(metrics["bench_xpts"]), 2),
        "dgw_count": int(fx_tags["dgw_players"]),
        "bgw_count": int(fx_tags["bgw_players"]),
        "price_warnings": list(price_warnings or []),
        "risk_flags": list(metrics.get("risk_flags") or []),
        "risk_count": int(metrics.get("risk_count") or 0),
    }


def _run_beam_search(
    squad_ids: list[int],
    valuations_by_id: dict[int, dict[str, Any]],
    bank: int,
    available_ft: int,
    players_map: dict[int, dict[str, Any]],
    gws: list[int],
    allowed_chips: list[str],
    mode: str,
    chip_solver: ChipSolver,
    pool: dict[int, list[dict[str, Any]]],
    fh_cache: dict[tuple[int, int], tuple[tuple[int, ...] | None, int]],
    wc_cache: dict[tuple[int, int], tuple[tuple[int, ...] | None, int]],
    metrics_memo: dict[tuple[tuple[int, ...], int, str | None], dict[str, Any]],
    max_ft: int = 5,
    beam_width: int = 10,
    locked_set: frozenset[int] = frozenset(),
    banned_set: frozenset[int] = frozenset(),
    pinned_chips: dict[str, int] | None = None,
) -> _BeamState:
    first_gw = gws[0]
    start_ft = max(1, min(max_ft, int(available_ft)))
    init_squad = tuple(sorted(int(x) for x in squad_ids))
    init_sell = {
        eid: int((valuations_by_id.get(eid) or {}).get("selling_cost", players_map[eid]["now_cost"]))
        for eid in init_squad
    }
    pins = dict(pinned_chips or {})
    beam = [
        _BeamState(
            squad=init_squad,
            sell_prices=init_sell,
            bank=int(bank),
            ft=start_ft,
            used_chips=frozenset(),
            cum_score=0.0,
            cum_net_xpts=0.0,
            cum_raw_xpts=0.0,
            cum_p90=0.0,
            total_hits=0,
            steps=[],
        )
    ]

    for idx, gw in enumerate(gws):
        rem_gws = gws[idx:]
        next_map: dict[tuple[tuple[int, ...], int, frozenset[str]], _BeamState] = {}
        forced_chip = next((c for c, pgw in pins.items() if int(pgw) == int(gw)), None)

        def _offer(cand: _BeamState) -> None:
            dp_key = (cand.squad, cand.ft, cand.used_chips)
            prev = next_map.get(dp_key)
            if prev is None or (cand.cum_score, cand.bank, cand.cum_net_xpts) > (
                prev.cum_score,
                prev.bank,
                prev.cum_net_xpts,
            ):
                next_map[dp_key] = cand

        def _make_transition(
            st: _BeamState,
            eval_squad: tuple[int, ...],
            next_squad: tuple[int, ...],
            next_sell: dict[int, int],
            next_bank: int,
            swaps: list[dict[str, Any]],
            num_transfers: int,
            chip: str | None,
        ) -> _BeamState:
            hit_cost, next_ft = _next_ft_after(st.ft, num_transfers, chip, max_ft=max_ft)
            metrics = _evaluate_lineup_metrics(eval_squad, players_map, gw, first_gw, chip=chip, memo=metrics_memo)
            step_obj = _step_objective(metrics, hit_cost, mode, num_transfers, st.ft, max_ft)
            fx_tags = _gw_fixture_tags(players_map, eval_squad, gw)
            price_warnings: list[dict[str, Any]] = []
            if swaps and chip != "wildcard":
                for sw in swaps:
                    op = players_map.get(int(sw["out"]["id"]))
                    ip = players_map.get(int(sw["in"]["id"]))
                    if op and ip:
                        price_warnings.extend(_swap_price_urgency(op, ip, next_bank))
            step_rec = _build_step_record(
                gw=gw,
                chip=chip,
                swaps=swaps,
                num_transfers=num_transfers,
                ft_before=st.ft,
                ft_after=next_ft,
                hit_cost=hit_cost,
                bank_before=st.bank,
                bank_after=next_bank,
                metrics=metrics,
                prev_cum_net=st.cum_net_xpts,
                prev_cum_p90=st.cum_p90,
                fx_tags=fx_tags,
                price_warnings=price_warnings,
            )
            return _BeamState(
                squad=next_squad,
                sell_prices=next_sell,
                bank=int(next_bank),
                ft=next_ft,
                used_chips=st.used_chips | ({chip} if chip else frozenset()),
                cum_score=st.cum_score + step_obj,
                cum_net_xpts=round(st.cum_net_xpts + float(metrics["gw_xpts"]) - hit_cost, 2),
                cum_raw_xpts=round(st.cum_raw_xpts + float(metrics["gw_xpts"]), 2),
                cum_p90=round(st.cum_p90 + float(metrics["gw_p90"]), 2),
                total_hits=st.total_hits + hit_cost,
                steps=st.steps + [step_rec],
            )

        for st in beam:
            sq_set = set(st.squad)
            clubs = Counter(players_map[eid]["team_id"] for eid in st.squad)
            rem_scores = {
                eid: _player_rem_score(players_map[eid], rem_gws, first_gw, mode)
                for eid in st.squad
            }
            # Prioritize weak / blanking / injured players, excluding locked_set from OUT candidates
            out_ranked = sorted(
                [eid for eid in st.squad if eid not in locked_set],
                key=lambda eid: (
                    float((players_map[eid].get("gw_xpts") or {}).get(gw, 0.0)),
                    rem_scores[eid],
                    -st.sell_prices.get(eid, players_map[eid]["now_cost"]),
                ),
            )
            pos_weakest: list[int] = []
            for pos in (1, 2, 3, 4):
                first_pos = next((eid for eid in out_ranked if players_map[eid]["pos"] == pos), None)
                if first_pos is not None:
                    pos_weakest.append(first_pos)
            out_single_ids = list(dict.fromkeys(out_ranked[:4] + pos_weakest + out_ranked[:8]))[:8]
            out_double_ids = list(dict.fromkeys(out_ranked[:2] + pos_weakest))[:5]

            must_play_chip = forced_chip if (forced_chip and forced_chip not in st.used_chips) else None

            # Action 0: Roll (0 transfers) — skipped if a chip is forced on this GW (unless chip fallback below)
            if not must_play_chip:
                _offer(_make_transition(st, st.squad, st.squad, st.sell_prices, st.bank, [], 0, None))

            # Action 1: 1-for-1 transfers
            single_moves: list[tuple[float, tuple[int, ...], dict[int, int], int, list[dict[str, Any]]]] = []
            can_single = (mode != "conservative") or (st.ft >= 1)
            if can_single:
                for out_id in out_single_ids:
                    out_p = players_map[out_id]
                    sell_cost = int(st.sell_prices.get(out_id, out_p["now_cost"]))
                    max_buy = st.bank + sell_cost
                    out_rem = rem_scores[out_id]
                    for in_p in pool.get(out_p["pos"], ()):
                        in_id = in_p["id"]
                        if in_id in sq_set or in_id in banned_set or int(in_p["now_cost"]) > max_buy:
                            continue
                        if not _club_check(clubs, [out_p], [in_p]):
                            continue
                        in_rem = _player_rem_score(in_p, rem_gws, first_gw, mode)
                        marginal = in_rem - out_rem
                        if marginal <= 0.05:
                            continue
                        new_sq = tuple(sorted((sq_set - {out_id}) | {in_id}))
                        new_sell = dict(st.sell_prices)
                        new_sell.pop(out_id, None)
                        new_sell[in_id] = int(in_p["now_cost"])
                        new_bank = st.bank + sell_cost - int(in_p["now_cost"])
                        swaps = [_serialize_swap(out_p, in_p, sell_cost)]
                        single_moves.append((marginal, new_sq, new_sell, new_bank, swaps))

                single_moves.sort(key=lambda x: x[0], reverse=True)
                single_moves = single_moves[:6]
                if not must_play_chip:
                    for _, new_sq, new_sell, new_bank, swaps in single_moves:
                        _offer(_make_transition(st, new_sq, new_sq, new_sell, new_bank, swaps, 1, None))

            # Action 2: 2-for-2 transfers (max hit per GW is -8; conservative forbids any hit)
            hit2 = max(0, 2 - st.ft) * 4
            can_double = (not must_play_chip) and ((mode != "conservative" and (2 - st.ft) <= 2) or (st.ft >= 2))
            if can_double and len(out_double_ids) >= 2:
                double_moves: list[tuple[float, tuple[int, ...], dict[int, int], int, list[dict[str, Any]]]] = []
                top_in_by_pos: dict[int, list[tuple[float, dict[str, Any]]]] = {}
                for pos in (1, 2, 3, 4):
                    cands_p = [
                        (_player_rem_score(p, rem_gws, first_gw, mode), p)
                        for p in pool.get(pos, ())
                        if p["id"] not in sq_set and p["id"] not in banned_set
                    ]
                    cands_p.sort(key=lambda x: x[0], reverse=True)
                    top_in_by_pos[pos] = cands_p[:6]

                for o1_id, o2_id in combinations(out_double_ids, 2):
                    o1 = players_map[o1_id]
                    o2 = players_map[o2_id]
                    s1 = int(st.sell_prices.get(o1_id, o1["now_cost"]))
                    s2 = int(st.sell_prices.get(o2_id, o2["now_cost"]))
                    pair_budget = st.bank + s1 + s2
                    out_rem = rem_scores[o1_id] + rem_scores[o2_id]

                    for r1, i1 in top_in_by_pos[o1["pos"]]:
                        c1 = int(i1["now_cost"])
                        if c1 > pair_budget:
                            continue
                        for r2, i2 in top_in_by_pos[o2["pos"]]:
                            if i2["id"] == i1["id"]:
                                continue
                            c2 = int(i2["now_cost"])
                            if c1 + c2 > pair_budget:
                                continue
                            marginal = (r1 + r2) - out_rem
                            if marginal <= hit2 * 0.5 + 0.1:
                                continue
                            if not _club_check(clubs, [o1, o2], [i1, i2]):
                                continue
                            new_sq = tuple(sorted((sq_set - {o1_id, o2_id}) | {i1["id"], i2["id"]}))
                            new_sell = dict(st.sell_prices)
                            new_sell.pop(o1_id, None)
                            new_sell.pop(o2_id, None)
                            new_sell[i1["id"]] = c1
                            new_sell[i2["id"]] = c2
                            new_bank = pair_budget - (c1 + c2)
                            swaps = [_serialize_swap(o1, i1, s1), _serialize_swap(o2, i2, s2)]
                            double_moves.append((marginal, new_sq, new_sell, new_bank, swaps))

                double_moves.sort(key=lambda x: x[0], reverse=True)
                for _, new_sq, new_sell, new_bank, swaps in double_moves[:4]:
                    _offer(_make_transition(st, new_sq, new_sq, new_sell, new_bank, swaps, 2, None))

            # Chip actions (max 1 chip per GW, each chip used at most once, honoring pinned_chips)
            if must_play_chip:
                rem_chips = [must_play_chip]
            else:
                rem_chips = [
                    c
                    for c in allowed_chips
                    if c not in st.used_chips and c not in pins
                ]
            if rem_chips:
                sellable_value = int(st.bank) + sum(int(st.sell_prices.get(eid, players_map[eid]["now_cost"])) for eid in st.squad)
                top_single = single_moves[0] if single_moves else None
                produced_forced = False
                for chip in rem_chips:
                    if chip in ("3xc", "bboost"):
                        _offer(_make_transition(st, st.squad, st.squad, st.sell_prices, st.bank, [], 0, chip))
                        if top_single is not None:
                            _, new_sq, new_sell, new_bank, swaps = top_single
                            _offer(_make_transition(st, new_sq, new_sq, new_sell, new_bank, swaps, 1, chip))
                        if chip == must_play_chip:
                            produced_forced = True
                    elif chip == "freehit":
                        fh_sq, _ = _get_cached_chip_squad("freehit", [gw], sellable_value, players_map, chip_solver, fh_cache)
                        if fh_sq and not (banned_set & set(fh_sq)):
                            _offer(_make_transition(st, fh_sq, st.squad, st.sell_prices, st.bank, [], 0, "freehit"))
                            if chip == must_play_chip:
                                produced_forced = True
                    elif chip == "wildcard":
                        wc_sq, wc_cost = _get_cached_chip_squad(
                            "wildcard", rem_gws[:5], sellable_value, players_map, chip_solver, wc_cache
                        )
                        if wc_sq and (locked_set <= set(wc_sq)) and not (banned_set & set(wc_sq)):
                            new_bank = sellable_value - wc_cost
                            new_sell = {
                                eid: int(st.sell_prices[eid]) if eid in st.sell_prices else int(players_map[eid]["now_cost"])
                                for eid in wc_sq
                            }
                            swaps = _pair_wildcard_swaps(st.squad, wc_sq, players_map, st.sell_prices)
                            _offer(_make_transition(st, wc_sq, wc_sq, new_sell, new_bank, swaps, 0, "wildcard"))
                            if chip == must_play_chip:
                                produced_forced = True
                # Safe fallback if a pinned WC/FH squad could not be built under lock/ban/budget
                if must_play_chip and not produced_forced:
                    _offer(_make_transition(st, st.squad, st.squad, st.sell_prices, st.bank, [], 0, None))

        if not next_map:
            break

        if idx < len(gws) - 1:
            beam = sorted(
                next_map.values(),
                key=lambda s: (s.cum_score + 0.35 * s.ft, s.cum_net_xpts, s.bank),
                reverse=True,
            )[:beam_width]
        else:
            beam = sorted(
                next_map.values(),
                key=lambda s: (s.cum_score, s.cum_net_xpts, s.bank),
                reverse=True,
            )[:1]

    return beam[0]


def optimize_multi_gw_joint(
    squad_ids: list[int],
    valuations_by_id: dict[int, dict[str, Any]],
    bank: int,
    available_ft: int,
    players_map: dict[int, dict[str, Any]],
    gws: list[int],
    allowed_chips: list[str] | None = None,
    chip_solver: ChipSolver | None = None,
    max_ft: int = 5,
    beam_width: int = 10,
    locked_ids: list[int] | None = None,
    banned_ids: list[int] | None = None,
    pinned_chips: dict[str, int] | None = None,
) -> dict[str, Any]:
    """Optimize transfers and chips jointly over gws (6-8 GW) comparing 3 strategies."""
    ok, errors, _ = validate_squad(squad_ids, players_map)
    if not ok:
        return {"valid": False, "errors": errors}
    if not gws:
        return {"valid": False, "errors": ["ไม่พบ Gameweek สำหรับคำนวณ"]}

    use_gws = [int(g) for g in gws]
    gw_set = set(use_gws)
    first_gw = use_gws[0]
    start_ft = max(1, min(max_ft, int(available_ft)))

    locked_clean = list(dict.fromkeys(int(x) for x in (locked_ids or [])))
    banned_clean = list(dict.fromkeys(int(x) for x in (banned_ids or [])))
    locked_set = frozenset(locked_clean)
    banned_set = frozenset(banned_clean)

    pins_clean: dict[str, int] = {}
    used_pin_gws: set[int] = set()
    for c_raw, gw_raw in (pinned_chips or {}).items():
        ck = str(c_raw).strip().lower()
        pgw = int(gw_raw)
        if ck in VALID_CHIPS and pgw in gw_set and pgw not in used_pin_gws:
            pins_clean[ck] = pgw
            used_pin_gws.add(pgw)

    chips_clean = list(
        dict.fromkeys(
            [c for c in (allowed_chips or []) if c in VALID_CHIPS]
            + list(pins_clean.keys())
        )
    )

    if chip_solver is None:
        def _default_solver(sub_gws: list[int], chip_mode: str, budget: int) -> list[int] | None:
            l_ids = locked_clean if chip_mode == "wildcard" else None
            res = optimize_squad_from_scratch(
                players_map,
                sub_gws,
                mode=chip_mode,
                budget=budget,
                locked_ids=l_ids,
                excluded_ids=banned_clean or None,
            )
            return res.get("squad_ids") if res.get("valid") else None

        solver: ChipSolver = _default_solver
    else:
        solver = chip_solver

    metrics_memo: dict[tuple[tuple[int, ...], int, str | None], dict[str, Any]] = {}
    pool = _build_candidate_pool(players_map, use_gws, per_pos=14)
    fh_cache: dict[tuple[int, int], tuple[tuple[int, ...] | None, int]] = {}
    wc_cache: dict[tuple[int, int], tuple[tuple[int, ...] | None, int]] = {}

    # Hold baseline (0 transfers, 0 chips)
    base_sq = tuple(sorted(int(x) for x in squad_ids))
    base_per_gw: list[dict[str, Any]] = []
    base_cum = 0.0
    for gw in use_gws:
        m = _evaluate_lineup_metrics(base_sq, players_map, gw, first_gw, chip=None, memo=metrics_memo)
        base_cum = round(base_cum + float(m["gw_xpts"]), 2)
        base_per_gw.append(
            {
                "gw": gw,
                "gw_xpts": m["gw_xpts"],
                "cum_xpts": base_cum,
                "formation": m["formation"],
                "captain_name": m["captain_name"],
            }
        )
    baseline = {"total_xpts": round(base_cum, 2), "per_gw": base_per_gw}

    paths: list[dict[str, Any]] = []
    for key, label, subtitle, accent in STRATEGY_CONFIGS:
        best = _run_beam_search(
            squad_ids=squad_ids,
            valuations_by_id=valuations_by_id,
            bank=bank,
            available_ft=start_ft,
            players_map=players_map,
            gws=use_gws,
            allowed_chips=chips_clean,
            mode=key,
            chip_solver=solver,
            pool=pool,
            fh_cache=fh_cache,
            wc_cache=wc_cache,
            metrics_memo=metrics_memo,
            max_ft=max_ft,
            beam_width=beam_width,
            locked_set=locked_set,
            banned_set=banned_set,
            pinned_chips=pins_clean,
        )
        chips_used = [
            {"chip": s["chip"], "gw": s["gw"]}
            for s in best.steps
            if s.get("chip")
        ]
        first_actionable = next(
            (s for s in best.steps if s.get("chip") != "freehit" and s.get("swaps")),
            None,
        )
        paths.append(
            {
                "key": key,
                "label": label,
                "subtitle": subtitle,
                "accent": accent,
                "total_net_xpts": round(best.cum_net_xpts, 2),
                "total_raw_xpts": round(best.cum_raw_xpts, 2),
                "total_hits": int(best.total_hits),
                "gain_vs_hold": round(best.cum_net_xpts - baseline["total_xpts"], 2),
                "total_p90_score": round(best.cum_p90, 2),
                "chips_used": chips_used,
                "first_actionable_gw": first_actionable["gw"] if first_actionable else None,
                "first_actionable_swaps": first_actionable["swaps"] if first_actionable else [],
                "steps": best.steps,
            }
        )

    return {
        "valid": True,
        "gws": use_gws,
        "horizon": len(use_gws),
        "starting_ft": start_ft,
        "starting_bank": int(bank),
        "allowed_chips": chips_clean,
        "locked_ids": locked_clean,
        "banned_ids": banned_clean,
        "pinned_chips": pins_clean,
        "baseline": baseline,
        "paths": paths,
    }
