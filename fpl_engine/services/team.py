"""My-team endpoints: analysis, live points, GW review, creator teams."""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
import time
from typing import Any

from fpl_engine.captaincy_h2h import compute_captain_h2h_matrix
from fpl_engine.chips import _player_gw_pmf
from fpl_engine.client import get_gw_context
from fpl_engine.lru import LRUDict
from fpl_engine.review import (
    build_post_gw_review,
    compute_team_score_forecast,
    get_cached_gw_projections,
    list_available_gws,
    load_gw_actuals,
    load_gw_elements,
    review_gameweek,
)
from fpl_engine.model import build_player_projections, minutes_scenarios
from fpl_engine.optimizer import optimize_lineup

_POST_GW_REVIEW_CACHE = LRUDict(max_entries=256)
_POST_GW_REVIEW_TTL_SECONDS = 3600


def clear_post_gw_review_cache() -> None:
    """Clear the in-memory (team_id, gw) LRU/TTL cache for finished GW reviews."""
    for k in _POST_GW_REVIEW_CACHE.keys():
        _POST_GW_REVIEW_CACHE.pop(k, None)


def compute_team_value_guard(
    squad_rows: list[dict[str, Any]],
    bootstrap_elements: list[dict[str, Any]],
) -> dict[str, Any]:
    """Identify squad players at risk of price fall or primed to rise, with selling-price impact."""
    el_by_id = {int(e["id"]): e for e in (bootstrap_elements or []) if e.get("id")}
    fall_risks: list[dict[str, Any]] = []
    rise_watches: list[dict[str, Any]] = []
    for row in (squad_rows or []):
        pid = int(row.get("id", 0) or 0)
        el = el_by_id.get(pid)
        if not el:
            continue
        tin = int(el.get("transfers_in_event", 0) or 0)
        tout = int(el.get("transfers_out_event", 0) or 0)
        net = tin - tout
        if net == 0:
            continue
        try:
            sel_pct = float(el.get("selected_by_percent", 0) or 0)
        except (TypeError, ValueError):
            sel_pct = 0.0
        est_owners = sel_pct * 100000.0  # ~10M active managers baseline
        threshold = max(15000.0, est_owners * 0.08) if est_owners > 0 else 40000.0
        pct = round(min(150.0, abs(net) / threshold * 100.0), 0)
        if pct < 70:
            continue
        now_cost = int(el.get("now_cost", 0) or 0)
        purchase_price = int(row.get("purchase_price", now_cost) or now_cost)
        selling_price = int(row.get("selling_price", now_cost) or now_cost)
        info = {
            "id": pid,
            "web_name": str(row.get("web_name") or el.get("web_name") or ""),
            "team_short": str(row.get("team_short") or ""),
            "now_cost": now_cost,
            "selling_price": selling_price,
            "net_transfers": net,
            "pressure_pct": int(pct),
            "cost_change_event": int(el.get("cost_change_event", 0) or 0),
        }
        if net < 0:
            # If now_cost <= purchase_price or profit is an even number of tenths, a -0.1 drop cuts selling_price
            drop_impacts_sell = now_cost <= purchase_price or (now_cost - purchase_price) % 2 == 0
            info["selling_price_drop_risk"] = drop_impacts_sell
            fall_risks.append(info)
        else:
            rise_watches.append(info)

    fall_risks.sort(key=lambda x: (-x["pressure_pct"], x["net_transfers"]))
    rise_watches.sort(key=lambda x: (-x["pressure_pct"], -x["net_transfers"]))
    return {
        "fall_risks": fall_risks[:6],
        "rise_watches": rise_watches[:6],
        "at_risk_count": len(fall_risks),
        "potential_loss_tenths": sum(1 for r in fall_risks if r["selling_price_drop_risk"]),
    }


def compute_season_wrapped(
    entry: dict[str, Any],
    history: dict[str, Any],
    transfers: list[dict[str, Any]],
    bootstrap: dict[str, Any],
    live_by_gw: dict[int, dict[int, int]],
) -> dict[str, Any]:
    """Compute personal Season Wrapped: OR trajectory, Chip ROI, and 3-GW Transfer Regret."""
    el_name = {int(e["id"]): str(e.get("web_name") or f"#{e['id']}") for e in (bootstrap.get("elements") or []) if e.get("id")}
    chips = {int(c["event"]): str(c.get("name") or "") for c in (history.get("chips") or []) if c.get("event")}
    current_rows = sorted((history.get("current") or []), key=lambda x: int(x.get("event", 0) or 0))

    or_trajectory: list[dict[str, Any]] = []
    pts_list: list[int] = []
    best_or: int | None = None
    best_gw = worst_gw = None
    best_gw_pts = worst_gw_pts = None
    total_hits = 0
    total_bench = 0

    for ev in current_rows:
        gw = int(ev.get("event", 0) or 0)
        if not gw:
            continue
        pts = int(ev.get("points", 0) or 0)
        tot = int(ev.get("total_points", 0) or 0)
        rk = int(ev.get("overall_rank", 0) or 0) or None
        bench = int(ev.get("points_on_bench", 0) or 0)
        hit = int(ev.get("event_transfers_cost", 0) or 0)
        or_trajectory.append({
            "gw": gw,
            "rank": rk,
            "points": pts,
            "total_points": tot,
            "bench_pts": bench,
            "hit": hit,
            "chip": chips.get(gw),
        })
        pts_list.append(pts)
        total_hits += hit
        total_bench += bench
        if rk is not None and (best_or is None or rk < best_or):
            best_or = rk
        if best_gw_pts is None or pts > best_gw_pts:
            best_gw_pts = pts
            best_gw = gw
        if worst_gw_pts is None or pts < worst_gw_pts:
            worst_gw_pts = pts
            worst_gw = gw

    season_avg = (sum(pts_list) / len(pts_list)) if pts_list else 0.0
    gw_pts_map = {r["gw"]: r["points"] for r in or_trajectory}
    chip_roi: list[dict[str, Any]] = []
    for c in (history.get("chips") or []):
        gw = int(c.get("event", 0) or 0)
        if not gw:
            continue
        gp = gw_pts_map.get(gw, 0)
        chip_roi.append({
            "name": str(c.get("name") or ""),
            "gw": gw,
            "gw_points": gp,
            "season_avg": round(season_avg, 1),
            "est_gain": round(gp - season_avg, 1),
        })

    transfer_regret: list[dict[str, Any]] = []
    total_tr_gain = 0
    for tr in (transfers or []):
        gw = int(tr.get("event", 0) or 0)
        ein = int(tr.get("element_in", 0) or 0)
        eout = int(tr.get("element_out", 0) or 0)
        if not gw or gw not in (live_by_gw or {}):
            continue
        window = [g for g in (gw, gw + 1, gw + 2) if g in live_by_gw]
        in_pts = sum(int(live_by_gw[g].get(ein, 0) or 0) for g in window)
        out_pts = sum(int(live_by_gw[g].get(eout, 0) or 0) for g in window)
        net_gain = in_pts - out_pts
        total_tr_gain += net_gain
        verdict = "คุ้ม" if net_gain > 0 else "เจ็บ" if net_gain < 0 else "เสมอ"
        transfer_regret.append({
            "gw": gw,
            "out_id": eout,
            "out_name": el_name.get(eout, f"#{eout}"),
            "in_id": ein,
            "in_name": el_name.get(ein, f"#{ein}"),
            "window_gws": len(window),
            "in_pts_3gw": in_pts,
            "out_pts_3gw": out_pts,
            "net_gain": net_gain,
            "verdict": verdict,
        })

    transfer_regret.sort(key=lambda x: (-x["gw"], -x["net_gain"]))
    best_deal = max(transfer_regret, key=lambda x: x["net_gain"]) if transfer_regret else None
    worst_deal = min(transfer_regret, key=lambda x: x["net_gain"]) if transfer_regret else None

    return {
        "summary": {
            "team_name": str(entry.get("name") or ""),
            "player_name": f"{entry.get('player_first_name', '')} {entry.get('player_last_name', '')}".strip(),
            "gws_played": len(or_trajectory),
            "current_or": int(entry.get("summary_overall_rank") or 0) or None,
            "best_or": best_or,
            "best_gw": best_gw,
            "best_gw_pts": best_gw_pts,
            "worst_gw": worst_gw,
            "worst_gw_pts": worst_gw_pts,
            "season_avg": round(season_avg, 1),
            "total_hits": total_hits,
            "total_bench_pts": total_bench,
            "total_transfer_gain": total_tr_gain,
        },
        "or_trajectory": or_trajectory,
        "chip_roi": chip_roi,
        "transfer_regret": transfer_regret,
        "best_deal": best_deal,
        "worst_deal": worst_deal,
    }


# Manager archetypes for Season Wrapped (classified from real season stats)
SEASON_WRAPPED_ARCHETYPES: dict[str, dict[str, str]] = {
    "roll_ft": {
        "code": "roll_ft",
        "title": "สายอดทน Roll FT",
        "emoji": "🛡️",
        "description": "ย้ายตัวน้อย เก็บฟรีทราน्सเฟอร์ไว้ใช้ยามคับขัน แรงค์นิ่ง ๆ ค่อย ๆ ไต่ไปเรื่อย ๆ ไม่มีแรงค์ตกฮวบ",
    },
    "hit_heavy": {
        "code": "hit_heavy",
        "title": "สาย Hit ใจถึง",
        "emoji": "🔥",
        "description": "กล้าแลก กล้าจ่าย Hit (−4) บ่อยเพื่อแลกแต้มรายสัปดาห์ที่สูงขึ้น รับความผันผวนได้ดี",
    },
    "bench_heavy": {
        "code": "bench_heavy",
        "title": "เจ้าพ่อม้านั่งสำรอง",
        "emoji": "🪑",
        "description": "ตัวสำรองทำแต้มได้มากผิดปกติ — ลองสลับหมุนเวียนกับตัวจริงให้คุ้มค่าขึ้นทุกสัปดาห์",
    },
    "climber": {
        "code": "climber",
        "title": "เครื่องจักรไต่แรงค์",
        "emoji": "🚀",
        "description": "อันดับโลกดีขึ้นแทบทุกสัปดาห์ บริหารทีมสม่ำเสมอจนไต่แรงค์ต่อเนื่องตลอดฤดูกาล",
    },
    "balanced": {
        "code": "balanced",
        "title": "กุนซือสมดุล",
        "emoji": "⚖️",
        "description": "บริหารทีมสมดุลทั้งการย้ายตัว ชิป และแรงค์ ไม่มีจุดอ่อนชัดเจนตลอดทั้งฤดูกาล",
    },
}

_CHIP_LABEL = {
    "wildcard": "Wildcard",
    "freehit": "Free Hit",
    "bboost": "Bench Boost",
    "3xc": "Triple Captain",
}


def compute_season_wrapped_detail(
    team_id: int,
    entry: dict[str, Any],
    history: dict[str, Any],
    transfers: list[dict[str, Any]],
    bootstrap: dict[str, Any],
) -> dict[str, Any]:
    """Personal Season Wrapped: team profile, KPIs, OR trajectory, chips, and manager archetype.

    Built only from entry / entry-history / transfers / bootstrap. Ranks that are missing (e.g. GW1
    or mid-season starters) are treated as "no rank" rather than 0.
    """
    events = {int(e["id"]): e for e in (bootstrap.get("events") or []) if e.get("id")}
    total_players = int(bootstrap.get("total_players") or 0)
    chips_used = {int(c["event"]): str(c.get("name") or "") for c in (history.get("chips") or []) if c.get("event")}
    transfers_by_gw: dict[int, int] = {}
    for tr in (transfers or []):
        gw = int(tr.get("event", 0) or 0)
        if gw:
            transfers_by_gw[gw] = transfers_by_gw.get(gw, 0) + 1

    current_rows = sorted((history.get("current") or []), key=lambda x: int(x.get("event", 0) or 0))
    traj: list[dict[str, Any]] = []
    beat_avg_flags: list[bool] = []
    for ev in current_rows:
        gw = int(ev.get("event", 0) or 0)
        if not gw:
            continue
        pts = int(ev.get("points", 0) or 0)
        hit = int(ev.get("event_transfers_cost", 0) or 0)
        tot = int(ev.get("total_points", 0) or 0)
        rk_raw = ev.get("overall_rank")
        rk = int(rk_raw) if rk_raw not in (None, "") else None
        bench = int(ev.get("points_on_bench", 0) or 0)
        event = events.get(gw) or {}
        avg_entry = event.get("average_entry_score")
        has_avg = avg_entry not in (None, "")
        traj.append({
            "gw": gw,
            "points": pts,
            "hit": hit,
            "net_points": pts - hit,
            "total_points": tot,
            "overall_rank": rk,
            "transfers": transfers_by_gw.get(gw, 0),
            "bench_points": bench,
            "chip": chips_used.get(gw) or None,
        })
        beat_avg_flags.append(has_avg and pts > float(avg_entry))

    running = 0
    prev_rank: int | None = None
    for i, t in enumerate(traj):
        running += int(t["points"])
        t["avg_points"] = round(running / (i + 1), 1)
        if prev_rank is not None and t["overall_rank"] is not None:
            # Positive delta = rank improved (lower number is better)
            t["rank_delta"] = int(prev_rank) - int(t["overall_rank"])
        else:
            t["rank_delta"] = None
        if t["overall_rank"] is not None:
            prev_rank = int(t["overall_rank"])

    gws_played = len(traj)
    points_sum = sum(int(t["points"]) for t in traj)
    avg_points = round(points_sum / gws_played, 1) if gws_played else 0.0
    ranks = [int(t["overall_rank"]) for t in traj if t["overall_rank"] is not None]
    best_rank = min(ranks) if ranks else None
    worst_rank = max(ranks) if ranks else None
    ranked = [t for t in traj if t["overall_rank"] is not None]
    if best_rank is not None:
        best_rank_gw = next((t["gw"] for t in ranked if int(t["overall_rank"]) == best_rank), None)
        worst_rank_gw = next((t["gw"] for t in ranked if int(t["overall_rank"]) == worst_rank), None)
    else:
        best_rank_gw = worst_rank_gw = None

    green_arrows = red_arrows = 0
    for t in traj:
        delta = t["rank_delta"]
        if delta is None:
            continue
        if delta > 0:
            green_arrows += 1
        elif delta < 0:
            red_arrows += 1
    arrow_total = green_arrows + red_arrows
    green_arrow_pct = round(green_arrows / arrow_total * 100) if arrow_total else 0

    beat_avg_count = sum(1 for f in beat_avg_flags if f)
    beat_avg_pct = round(beat_avg_count / gws_played * 100) if gws_played else 0

    total_transfers = sum(int(t["transfers"]) for t in traj)
    total_hits = sum(int(t["hit"]) for t in traj)
    hit_gws = [t["gw"] for t in traj if t["hit"] > 0]
    total_bench_points = sum(int(t["bench_points"]) for t in traj)

    best_gw_row = max(traj, key=lambda t: (int(t["net_points"]), int(t["points"]))) if traj else None
    worst_gw_row = min(traj, key=lambda t: (int(t["net_points"]), -int(t["points"]))) if traj else None
    max_bench_row = max(traj, key=lambda t: (int(t["bench_points"]), -int(t["gw"]))) if traj else None

    gws = max(1, gws_played)
    hit_gw_count = len(hit_gws)
    hits_per_gw = hit_gw_count / gws
    avg_bench = total_bench_points / gws
    if avg_bench >= 4.0:
        archetype = SEASON_WRAPPED_ARCHETYPES["bench_heavy"]
    elif hits_per_gw >= 0.5 or total_hits >= 12:
        archetype = SEASON_WRAPPED_ARCHETYPES["hit_heavy"]
    elif gws_played >= 3 and green_arrow_pct >= 60:
        archetype = SEASON_WRAPPED_ARCHETYPES["climber"]
    elif gws_played >= 1 and total_hits <= 4 and red_arrows <= max(1, round(gws_played * 0.3)):
        archetype = SEASON_WRAPPED_ARCHETYPES["roll_ft"]
    else:
        archetype = SEASON_WRAPPED_ARCHETYPES["balanced"]

    chip_rows: list[dict[str, Any]] = []
    for c in (history.get("chips") or []):
        gw = int(c.get("event", 0) or 0)
        if not gw:
            continue
        name = str(c.get("name") or "")
        row = next((t for t in traj if t["gw"] == gw), None)
        chip_rows.append({
            "name": name,
            "label": _CHIP_LABEL.get(name, name),
            "gw": gw,
            "points": int(row["points"]) if row else 0,
            "net_points": int(row["net_points"]) if row else 0,
        })

    return {
        "team": {
            "id": int(team_id),
            "name": str(entry.get("name") or f"Team #{team_id}"),
            "player_name": f"{entry.get('player_first_name', '')} {entry.get('player_last_name', '')}".strip(),
            "overall_points": int(entry.get("summary_overall_points") or 0),
            "overall_rank": int(entry.get("summary_overall_rank") or 0) or None,
            "total_players": total_players,
        },
        "overview": {
            "gws_played": gws_played,
            "avg_points": avg_points,
            "best_rank": best_rank,
            "best_rank_gw": best_rank_gw,
            "worst_rank": worst_rank,
            "worst_rank_gw": worst_rank_gw,
            "green_arrows": green_arrows,
            "red_arrows": red_arrows,
            "green_arrow_pct": green_arrow_pct,
            "beat_avg_count": beat_avg_count,
            "beat_avg_pct": beat_avg_pct,
        },
        "trajectory": traj,
        "audit": {
            "total_transfers": total_transfers,
            "total_hits": total_hits,
            "hit_gws": hit_gws,
            "best_gw": {
                "gw": best_gw_row["gw"] if best_gw_row else None,
                "points": int(best_gw_row["points"]) if best_gw_row else None,
                "net_points": int(best_gw_row["net_points"]) if best_gw_row else None,
            },
            "worst_gw": {
                "gw": worst_gw_row["gw"] if worst_gw_row else None,
                "points": int(worst_gw_row["points"]) if worst_gw_row else None,
                "net_points": int(worst_gw_row["net_points"]) if worst_gw_row else None,
            },
            "total_bench_points": total_bench_points,
            "max_bench_gw": {
                "gw": max_bench_row["gw"] if max_bench_row else None,
                "bench_points": int(max_bench_row["bench_points"]) if max_bench_row else None,
            },
        },
        "chips": chip_rows,
        "archetype": archetype,
    }


class TeamMixin:
    def get_team_analysis(
        self,
        team_id: int,
        ft_override: int | None = None,
        bank_override: int | None = None,
        horizon: int = 5,
        team_goal_bias: dict[int, float] | None = None,
        include_candidates: bool = False,
        model_weights: dict[str, float] | None = None,
    ) -> dict[str, Any]:
        ctx = self._load_team_context(
            team_id,
            ft_override,
            bank_override,
            horizon=horizon,
            team_goal_bias=team_goal_bias,
            include_candidates=include_candidates,
            model_weights=model_weights,
        )
        gw_ctx = ctx["gw_ctx"]
        next_gw = gw_ctx["next_gw"]
        players_map = ctx["players_map"]
        valuations_by_id = ctx["valuations_by_id"]

        lineup = optimize_lineup(ctx["squad_ids"], players_map, next_gw)

        def enrich_card(p: dict[str, Any]) -> dict[str, Any]:
            val = valuations_by_id.get(p["id"], {})
            fx = next((f for f in p["upcoming_fixtures"] if f["gw"] == next_gw), None)
            xmins_next = float(p["gw_xmins"].get(next_gw, 0.0))
            scen = minutes_scenarios(xmins_next, (p.get("rolling") or {}).get("min_profile"))
            p_60 = sum(prob for prob, _, app in scen if app == 2)
            p_none = sum(prob for prob, mins, _ in scen if mins <= 0.0)
            return {
                "id": p["id"],
                "web_name": p["web_name"],
                "full_name": p["full_name"],
                "team_id": p["team_id"],
                "team_short": p["team_short"],
                "team_form_tier": p.get("team_form_tier", "mid"),
                "team_form_wdl": p.get("team_form_wdl", ""),
                "form": round(float(p.get("form", 0.0) or 0.0), 1),
                "selected_by_percent": p.get("selected_by_percent", 0.0),
                "penalties_order": p.get("penalties_order"),
                "direct_freekicks_order": p.get("direct_freekicks_order"),
                "cs_prob": p.get("cs_prob", 0.0),
                "pos": p["pos"],
                "pos_name": p["pos_name"],
                "now_cost": p["now_cost"],
                "purchase_cost": val.get("purchase_cost", p["now_cost"]),
                "selling_cost": val.get("selling_cost", p["now_cost"]),
                "locked_profit": val.get("locked_profit", 0),
                "price_alert": val.get("price_alert", "stable"),
                "xpts": round(p["gw_xpts"].get(next_gw, 0.0), 2),
                "horizon_xpts": round(
                    sum(p["gw_xpts"].get(gw, 0.0) for gw in ctx["proj"]["gws"][:horizon]), 2
                ),
                # Per-GW xPts across the projection horizon (used by the frontend Chip Planner)
                "gw_xpts": {str(gw): round(p["gw_xpts"].get(gw, 0.0), 2) for gw in ctx["proj"]["gws"]},
                "xmins": p["gw_xmins"].get(next_gw, 0.0),
                "last3_xg": p["rolling"].get("last3_xg", 0.0),
                "last3_xgi": p["rolling"].get("last3_xgi", 0.0),
                "status": p["status"],
                "news": p["news"],
                "warnings": p["warnings"],
                "selected_by_percent": p["selected_by_percent"],
                "rolling": p["rolling"],
                "fixture": fx,
                "upcoming_fixtures": p["upcoming_fixtures"][:5],
                "is_captain": p["id"] == lineup["captain_id"],
                "is_vice_captain": p["id"] == lineup["vice_captain_id"],
                # Next-GW points spread (P10/P50/P90, P(10+), P(<=2))
                "range": p.get("next_gw_range") if next_gw == min(p["gw_xpts"] or [next_gw]) else None,
                "p_60": round(p_60, 4),
                "p_none": round(p_none, 4),
            }

        starters_enriched = [enrich_card(p) for p in lineup["starters"]]
        bench_enriched = [enrich_card(p) for p in lineup["bench"]]

        # Pre-GW exact team score forecast (P10-P50-P90, P(60+), P(80+)) via np.convolve
        starter_pmfs = [
            (int(p["id"]), _player_gw_pmf(p, next_gw)["pmf"])
            for p in lineup["starters"]
        ]
        score_forecast = compute_team_score_forecast(starter_pmfs, lineup["captain_id"], cap_mult=2)
        pmfs_by_id = {pid: pmf for pid, pmf in starter_pmfs}
        captain_h2h = compute_captain_h2h_matrix(starters_enriched, pmfs_by_id, cap_mult=2)

        # Compute readiness score (/10) and actionable Thai alerts
        alerts: list[dict[str, str]] = []
        if ctx["freehit_rollback"]:
            alerts.append(
                {
                    "type": "info",
                    "title": "ตรวจพบการใช้ Free Hit ในสัปดาห์ล่าสุด",
                    "detail": f"ระบบดึงรายชื่อทีมถาวรจาก GW{gw_ctx['current_gw'] - 1} มาใช้วางแผนสำหรับ GW{next_gw} ให้อัตโนมัติ",
                }
            )

        playable_starters = sum(1 for p in starters_enriched if p["xmins"] >= 45)
        injured_or_doubt = [p for p in starters_enriched + bench_enriched if p["status"] != "a" or p["xmins"] < 45]
        for p in injured_or_doubt:
            if p["status"] != "a":
                alerts.append(
                    {
                        "type": "danger" if p["xmins"] == 0 else "warning",
                        "title": f"{p['web_name']} ({p['team_short']}) มีปัญหาความพร้อม",
                        "detail": p["news"] or "เช็กความฟิตก่อน Deadline",
                    }
                )
            elif p["xmins"] < 45 and p["id"] in {s["id"] for s in lineup["starters"]}:
                alerts.append(
                    {
                        "type": "warning",
                        "title": f"{p['web_name']} ({p['team_short']}) เสี่ยงไม่ได้ลงตัวจริง",
                        "detail": f"คาดการณ์เวลาลงสนามเพียง ~{int(p['xmins'])} นาที",
                    }
                )

        for p in starters_enriched + bench_enriched:
            if p["price_alert"] == "falling":
                alerts.append(
                    {
                        "type": "warning",
                        "title": f"เตือนราคาตก: {p['web_name']}",
                        "detail": "มียอดขายสุทธิสูงในสัปดาห์นี้ อาจราคาตกคืนนี้",
                    }
                )
            if p["locked_profit"] >= 3:
                alerts.append(
                    {
                        "type": "info",
                        "title": f"กำไรที่ล็อกไว้สูง: {p['web_name']} (+£{p['locked_profit']/10:.1f}m)",
                        "detail": f"ซื้อมา £{p['purchase_cost']/10:.1f}m / ราคาตลาด £{p['now_cost']/10:.1f}m / ขายได้จริง £{p['selling_cost']/10:.1f}m (ขายออกแล้วซื้อคืนจะแพงขึ้น)",
                    }
                )

        # Readiness score calculation (0 - 10)
        xpts_score = min(5.0, (lineup["starting_xpts_with_captain"] / 66.0) * 5.0)
        starter_score = (playable_starters / 11.0) * 3.5
        depth_score = min(1.5, (sum(1 for p in bench_enriched if p["xmins"] >= 45) / 3.0) * 1.5)
        readiness = round(min(10.0, max(1.0, xpts_score + starter_score + depth_score)), 1)

        # Build 10-match pre-match goal predictions for next_gw (for BIAS Score Predictor)
        by_team_gw = ctx["proj"]["by_team_gw"]
        seen_fx: set[int] = set()
        next_gw_matches: list[dict[str, Any]] = []
        for fx in ctx["fixtures"]:
            if fx.get("event") != next_gw:
                continue
            fid = int(fx["id"])
            if fid in seen_fx:
                continue
            seen_fx.add(fid)
            th = int(fx["team_h"])
            ta = int(fx["team_a"])
            h_fx = next((f for f in by_team_gw[th].get(next_gw, []) if f["fixture_id"] == fid), None)
            if h_fx:
                next_gw_matches.append(
                    {
                        "fixture_id": fid,
                        "home_id": th,
                        "home_short": ctx["proj"]["ratings"][th]["short_name"],
                        "away_id": ta,
                        "away_short": h_fx["opponent_short"],
                        "pred_home": h_fx["exp_goals_for"],
                        "pred_away": h_fx["exp_goals_against"],
                        "kickoff": fx.get("kickoff_time"),
                    }
                )

        entry = ctx["entry"]
        value_guard = compute_team_value_guard(
            starters_enriched + bench_enriched,
            (ctx.get("bootstrap") or {}).get("elements") or [],
        )
        return {
            "gw_ctx": gw_ctx,
            "goal_sources_note": ctx["proj"].get("goal_sources_note", ""),
            "next_gw_matches": next_gw_matches,
            "value_guard": value_guard,
            "manager": {
                "team_id": team_id,
                "team_name": entry.get("name", f"Team #{team_id}"),
                "player_name": f"{entry.get('player_first_name', '')} {entry.get('player_last_name', '')}".strip(),
                "overall_points": entry.get("summary_overall_points", 0),
                "overall_rank": entry.get("summary_overall_rank", 0),
                "prev_overall_rank": int(ctx.get("prev_overall_rank", 0) or 0),
                "rank_history": ctx.get("rank_history", []),
                "transfer_history": [
                    {
                        "gw": int(t.get("event", 0)),
                        "out_name": players_map.get(int(t.get("element_out", 0)), {}).get("web_name", "?"),
                        "in_name": players_map.get(int(t.get("element_in", 0)), {}).get("web_name", "?"),
                        "out_cost": int(t.get("element_out_cost", 0) or 0),
                        "in_cost": int(t.get("element_in_cost", 0) or 0),
                    }
                    for t in sorted(
                        ctx.get("transfers", []),
                        key=lambda x: (int(x.get("event", 0) or 0), str(x.get("time", "") or "")),
                        reverse=True,
                    )[:50]
                ],
                "inferred_ft": ctx["inferred_ft"],
                "pending_transfers": ctx.get("pending_transfers", []),
                "available_ft": ctx["available_ft"],
                "entry_bank": ctx["entry_bank"],
                "bank": ctx["bank"],
                "total_sellable_value": ctx["total_sellable_value"],
                "total_market_value": ctx["total_market_value"],
                "available_chips": ctx["available_chips"],
                "classic_leagues": [
                    {"id": int(l["id"]), "name": l.get("name", ""), "rank": l.get("entry_rank")}
                    for l in entry.get("leagues", {}).get("classic", [])
                    if l.get("id")
                ],
            },
            "readiness_score": readiness,
            "playable_starters": playable_starters,
            "alerts": alerts,
            "lineup": {
                "gw": lineup["gw"],
                "formation": lineup["formation"],
                "starting_xpts": lineup["starting_xpts"],
                "starting_xpts_with_captain": lineup["starting_xpts_with_captain"],
                "bench_xpts": lineup["bench_xpts"],
                "captain_id": lineup["captain_id"],
                "vice_captain_id": lineup["vice_captain_id"],
                "captain_picks": lineup["captain_picks"],
                "captain_outsiders": self._captain_outsiders(players_map, ctx["squad_ids"], next_gw),
                "captain_h2h": captain_h2h,
                "score_forecast": score_forecast,
                "starters": starters_enriched,
                "bench": bench_enriched,
            },
        }

    def get_season_wrapped(self, team_id: int) -> dict[str, Any]:
        """Personal Season Wrapped & Manager Analytics.

        Response is cached in the service layer only (single-flight, 600 TTL). server.py must NOT
        wrap this endpoint again with the same key — that causes a single-flight deadlock.
        """
        return self._cached(
            f"season_wrapped:{team_id}",
            600,
            lambda: self._get_season_wrapped_uncached(team_id),
        )

    def _get_season_wrapped_uncached(self, team_id: int) -> dict[str, Any]:
        bootstrap = self.client.get_bootstrap()
        entry = self.client.get_entry(team_id) or {}
        history = self.client.get_entry_history(team_id) or {}
        transfers = self.client.get_entry_transfers(team_id) or []
        return compute_season_wrapped_detail(team_id, entry, history, transfers, bootstrap)

    @staticmethod
    def _captain_outsiders(players_map: dict, squad_ids: list, next_gw: int, n_gws: int = 5, top: int = 3) -> dict:
        """Best captain options NOT in the squad, per GW (top `top` by that GW's xPts)."""
        mine = {int(i) for i in squad_ids}
        pool = [
            p for pid, p in players_map.items()
            if int(pid) not in mine and str(p.get("status", "a")) not in ("i", "s", "u", "n")
        ]
        out: dict[int, list] = {}
        for gw in range(next_gw, next_gw + n_gws):
            ranked = sorted(pool, key=lambda p: float(p.get("gw_xpts", {}).get(gw, 0.0)), reverse=True)[:top]
            out[gw] = [
                {
                    "id": int(p["id"]),
                    "web_name": p.get("web_name", "?"),
                    "team_short": p.get("team_short", ""),
                    "xpts": round(float(p["gw_xpts"].get(gw, 0.0)), 2),
                    "fx": " + ".join(f["label"] for f in p.get("upcoming_fixtures", []) if f["gw"] == gw) or "ไม่มีแข่ง",
                    "fdr": next((f["fdr"] for f in p.get("upcoming_fixtures", []) if f["gw"] == gw), 5),
                    "dbl": sum(1 for f in p.get("upcoming_fixtures", []) if f["gw"] == gw) > 1,
                    "eo": p.get("selected_by_percent", 0),
                }
                for p in ranked
                if float(p.get("gw_xpts", {}).get(gw, 0.0)) > 0
            ]
        return out

    def get_gw_review(self, team_id: int, gw: int | None = None) -> dict[str, Any]:
        """How a manager's GW decisions (captain, XI, bench, transfers) actually played out."""
        bootstrap = self.client.get_bootstrap()
        events = {int(e["id"]): e for e in bootstrap.get("events", [])}
        finished = sorted(g for g, e in events.items() if e.get("finished") or e.get("data_checked"))
        current = next((g for g, e in events.items() if e.get("is_current")), None)
        if gw is None:
            gw = finished[-1] if finished else (current or 1)
        if gw not in events:
            raise ValueError(f"ไม่มี GW{gw}")
        ev = events[gw]
        is_final = bool(ev.get("finished"))

        with ThreadPoolExecutor(max_workers=4) as pool:
            f_picks = pool.submit(self.client.get_entry_picks, team_id, gw)
            f_hist = pool.submit(self.client.get_entry_history, team_id)
            f_tr = pool.submit(self.client.get_entry_transfers, team_id)
            f_live = pool.submit(self.client.get_event_live, gw, is_final)
            picks, history, transfers, live_raw = f_picks.result(), f_hist.result(), f_tr.result(), f_live.result()

        live = {int(el["id"]): int(el.get("stats", {}).get("total_points", 0) or 0) for el in live_raw.get("elements", [])}
        minutes = {int(el["id"]): int(el.get("stats", {}).get("minutes", 0) or 0) for el in live_raw.get("elements", [])}
        elements = {int(e["id"]): e for e in bootstrap.get("elements", [])}
        hist_rows = {int(h["event"]): h for h in history.get("current", [])}
        prev_rank = int((hist_rows.get(gw - 1) or {}).get("overall_rank") or 0) or None

        res = review_gameweek(gw, picks, live, elements, transfers, ev, prev_rank, minutes=minutes)
        res["team_id"] = team_id
        res["is_final"] = is_final
        res["available_gws"] = finished + ([current] if current and current not in finished else [])
        return res

    def get_post_gw_review(self, team_id: int, gw: int | None = None) -> dict[str, Any]:
        """Post-GW Review (Luck vs Skill Scorecard) for all finished GWs from GW1 onward.

        - GWs with a pre-deadline snapshot (e.g. GW16+) run in Full mode (Luck + Process).
        - Earlier finished GWs (GW1–15) run in Audit Only mode using snapshot/legacy/FPL API live data.
        """
        bootstrap = self.client.get_bootstrap()
        events = {int(e["id"]): e for e in (bootstrap.get("events") or [])}
        finished_api_gws = sorted(
            (g for g, e in events.items() if e.get("finished") or e.get("data_checked")),
            reverse=True,
        )

        # Merge snapshot/legacy GWs with all finished GWs + current live GW from FPL API
        by_gw: dict[int, dict[str, Any]] = {int(r["gw"]): dict(r) for r in list_available_gws()}
        for g in finished_api_gws:
            if g not in by_gw:
                by_gw[g] = {
                    "gw": g,
                    "has_pre_snapshot": False,
                    "has_actuals": True,
                    "source": "api",
                }
            elif not by_gw[g].get("has_actuals"):
                by_gw[g]["has_actuals"] = True

        current_gw = next((g for g, e in events.items() if e.get("is_current")), None)
        if current_gw is not None and current_gw not in by_gw:
            by_gw[current_gw] = {
                "gw": current_gw,
                "has_pre_snapshot": False,
                "has_actuals": False,
                "source": "api",
            }

        available = [by_gw[g] for g in sorted(by_gw.keys(), reverse=True)]
        if gw is None:
            gw = int(available[0]["gw"]) if available else (finished_api_gws[0] if finished_api_gws else 1)
        gw = int(gw)

        is_finished_gw = any(int(r.get("gw", 0)) == gw and r.get("has_actuals") for r in available)
        cache_key = (int(team_id), gw)
        if is_finished_gw:
            hit = _POST_GW_REVIEW_CACHE.get(cache_key)
            if hit is not None:
                cached_at, cached_payload = hit
                if (time.monotonic() - cached_at) < _POST_GW_REVIEW_TTL_SECONDS:
                    return cached_payload

        actuals_live = load_gw_actuals(gw)
        with ThreadPoolExecutor(max_workers=3 if actuals_live is None else 2) as pool:
            f_picks = pool.submit(self.client.get_entry_picks, team_id, gw)
            f_tr = pool.submit(self.client.get_entry_transfers, team_id)
            f_live = (
                pool.submit(self.client.get_event_live, gw, finished=is_finished_gw)
                if actuals_live is None else None
            )
            picks, transfers = f_picks.result(), f_tr.result()
            live_raw = f_live.result() if f_live is not None else None

        fallback_elements: dict[int, dict[str, Any]] = {
            int(e["id"]): e for e in (bootstrap.get("elements") or [])
        }
        if live_raw is not None:
            actuals_live = {
                int(el["id"]): {
                    "points": int((el.get("stats") or {}).get("total_points", 0) or 0),
                    "minutes": int((el.get("stats") or {}).get("minutes", 0) or 0),
                }
                for el in (live_raw.get("elements") or [])
            }

        elements = load_gw_elements(gw, fallback_elements=fallback_elements) or fallback_elements
        projections = get_cached_gw_projections(gw)
        result = build_post_gw_review(
            gw=gw,
            picks=picks,
            transfers=transfers,
            actuals_live=actuals_live,
            elements=elements,
            projections=projections,
            available_gws=available,
            team_id=team_id,
            is_finished=is_finished_gw,
        )
        if is_finished_gw:
            _POST_GW_REVIEW_CACHE[cache_key] = (time.monotonic(), result)
        return result

    def get_post_gw_trend(self, team_id: int) -> dict[str, Any]:
        """Feature #6: Season cumulative Luck vs Skill trend across all Full GWs (pre + actuals)."""
        available = list_available_gws()
        full_gws = sorted(
            int(r["gw"]) for r in available if r.get("has_pre_snapshot") and r.get("has_actuals")
        )
        points: list[dict[str, Any]] = []
        cum_luck = 0.0
        for g in full_gws:
            try:
                rev = self.get_post_gw_review(team_id, gw=g)
            except Exception:
                continue
            if rev.get("mode") != "full" or not rev.get("luck"):
                continue
            lk = rev["luck"]
            ld = float(lk.get("luck_delta", 0.0) or 0.0)
            cum_luck = round(cum_luck + ld, 2)
            points.append(
                {
                    "gw": g,
                    "actual_gross": int((rev.get("summary") or {}).get("actual_gross_pts", 0) or 0),
                    "team_xpts": float(lk.get("team_xpts", 0.0) or 0.0),
                    "luck_delta": round(ld, 2),
                    "cum_luck_delta": cum_luck,
                    "bench_regret": int((rev.get("bench_regret") or {}).get("bench_regret", 0) or 0),
                    "cap_pts_lost": int((rev.get("captaincy") or {}).get("cap_pts_lost", 0) or 0),
                    "verdict_code": (rev.get("verdict") or {}).get("code"),
                }
            )
        return {
            "team_id": int(team_id),
            "gws": [p["gw"] for p in points],
            "points": points,
            "total_luck_delta": round(cum_luck, 2),
        }

    def get_live_team_points(self, team_id: int, force_refresh: bool = False) -> dict[str, Any]:
        bootstrap = self.client.get_bootstrap(force_refresh=force_refresh)
        fixtures = self.client.get_fixtures(force_refresh=force_refresh)
        gw_ctx = get_gw_context(bootstrap)
        current_gw = gw_ctx["current_gw"]
        unfinished_teams = set()
        for fx in fixtures:
            if fx.get("event") == current_gw and not (fx.get("finished") or fx.get("finished_provisional")):
                unfinished_teams.add(int(fx["team_h"]))
                unfinished_teams.add(int(fx["team_a"]))
        picks_data = self.client.get_entry_picks(team_id, current_gw)
        picks = picks_data.get("picks", [])
        elements_by_id = {int(e["id"]): e for e in bootstrap.get("elements", [])}
        teams_by_id = {int(t["id"]): t for t in bootstrap.get("teams", [])}

        live_map_data = self.client.get_event_live(current_gw, force_refresh=force_refresh)
        live_map: dict[int, dict[str, Any]] = {}
        if live_map_data.get("elements"):
            for el in live_map_data.get("elements", []):
                live_map[int(el["id"])] = el.get("stats", {})

        # Compute provisional bonus (3/2/1) per team/fixture from BPS when official bonus is 0
        est_bonus_map: dict[int, int] = {}
        for fx in fixtures:
            if fx.get("event") != current_gw or not fx.get("started"):
                continue
            fx_teams = {int(fx["team_h"]), int(fx["team_a"])}
            fx_bps = []
            for eid, st in live_map.items():
                el_info = elements_by_id.get(eid)
                if el_info and int(el_info.get("team", 0) or 0) in fx_teams and int(st.get("minutes", 0) or 0) > 0:
                    fx_bps.append((int(st.get("bps", 0) or 0), eid, int(st.get("bonus", 0) or 0)))
            if not fx_bps:
                continue
            if any(b > 0 for _, _, b in fx_bps):
                continue
            fx_bps.sort(key=lambda x: x[0], reverse=True)
            bonus_pts = [3, 2, 1]
            idx = 0
            rank_idx = 0
            while idx < len(fx_bps) and rank_idx < 3:
                top_score = fx_bps[idx][0]
                if top_score <= 0:
                    break
                tied = []
                while idx < len(fx_bps) and fx_bps[idx][0] == top_score:
                    tied.append(fx_bps[idx][1])
                    idx += 1
                b_val = bonus_pts[rank_idx]
                for eid in tied:
                    est_bonus_map[eid] = b_val
                rank_idx += len(tied)

        players = []
        total_live = 0
        for p in sorted(picks, key=lambda x: int(x.get("position", 0))):
            eid = int(p["element"])
            mult = int(p.get("multiplier", 0))
            st = live_map.get(eid, {})
            pts = int(st.get("total_points", 0) or 0)
            est_bonus = est_bonus_map.get(eid, 0) if int(st.get("bonus", 0) or 0) == 0 else 0
            if mult > 0:
                total_live += pts * mult
            el_info = elements_by_id.get(eid, {})
            players.append({
                "id": eid,
                "web_name": el_info.get("web_name", f"#{eid}"),
                "team_id": int(el_info.get("team", 0) or 0),
                "team_short": teams_by_id.get(int(el_info.get("team", 0) or 0), {}).get("short_name", ""),
                "pos": int(el_info.get("element_type", 3)),
                "pts": pts,
                "bps": int(st.get("bps", 0) or 0),
                "est_bonus": est_bonus,
                "bonus": int(st.get("bonus", 0) or 0),
                "goals_scored": int(st.get("goals_scored", 0) or 0),
                "assists": int(st.get("assists", 0) or 0),
                "clean_sheets": int(st.get("clean_sheets", 0) or 0),
                "defensive_contribution": int(st.get("defensive_contribution", 0) or 0),
                "minutes": int(st.get("minutes", 0) or 0),
                "mult": mult,
                "is_vice": bool(p.get("is_vice_captain")),
            })
        # Live Auto-Sub (#1) + Feature #8 Structured Auto-Sub & Armband Tracker
        auto_subs = []
        auto_sub_details = []
        starters_lv = [p for p in players if p["mult"] > 0]
        bench_lv = [p for p in players if p["mult"] == 0]
        pos_counts = {1: 0, 2: 0, 3: 0, 4: 0}
        for st_p in starters_lv:
            pos_counts[st_p["pos"]] = pos_counts.get(st_p["pos"], 0) + 1
        for st_p in starters_lv:
            if st_p["minutes"] == 0 and st_p["team_id"] not in unfinished_teams:
                for b_p in bench_lv:
                    if b_p["minutes"] > 0 and not b_p.get("_subbed") and ((st_p["pos"] == 1) == (b_p["pos"] == 1)):
                        nc = dict(pos_counts)
                        nc[st_p["pos"]] -= 1
                        nc[b_p["pos"]] = nc.get(b_p["pos"], 0) + 1
                        if nc[1] == 1 and nc[2] >= 3 and nc[3] >= 2 and nc[4] >= 1:
                            pos_counts = nc
                            b_p["_subbed"] = True
                            total_live += b_p["pts"]
                            auto_subs.append(f"{st_p['web_name']} ➔ {b_p['web_name']} (+{b_p['pts']})")
                            auto_sub_details.append({
                                "out_id": st_p["id"],
                                "out_name": st_p["web_name"],
                                "in_id": b_p["id"],
                                "in_name": b_p["web_name"],
                                "pts": b_p["pts"],
                            })
                            break

        cap_player = next((p for p in players if p["mult"] >= 2), None)
        vc_player = next((p for p in players if p.get("is_vice")), None)
        cap_finished = bool(cap_player and cap_player["team_id"] not in unfinished_teams)
        cap_played = bool(cap_player and cap_player["minutes"] > 0)
        switched_to_vc = False
        if cap_player and cap_finished and not cap_played and vc_player and vc_player["minutes"] > 0:
            switched_to_vc = True
            total_live += vc_player["pts"] * (cap_player["mult"] - 1)
        armband_status = {
            "captain_id": cap_player["id"] if cap_player else None,
            "captain_name": cap_player["web_name"] if cap_player else None,
            "captain_minutes": cap_player["minutes"] if cap_player else 0,
            "captain_played": cap_played,
            "captain_finished": cap_finished,
            "vice_id": vc_player["id"] if vc_player else None,
            "vice_name": vc_player["web_name"] if vc_player else None,
            "vice_minutes": vc_player["minutes"] if vc_player else 0,
            "switched_to_vice": switched_to_vc,
            "multiplier": cap_player["mult"] if cap_player else 2,
        }
        # How many GW matches are being played now, and the next kickoff: the page polls only while it matters
        gw_fx = [fx for fx in fixtures if fx.get("event") == current_gw]

        def _pts(eid: int) -> int:
            """The player's live FPL points this GW (bonus counted once confirmed)."""
            return int((live_map.get(eid) or {}).get("total_points", 0) or 0)

        def _scorers(fx: dict[str, Any], side: str) -> list[dict[str, Any]]:
            """Goal scorers of one side (own goals count for the other side), from the fixture's stats."""
            out: list[dict[str, Any]] = []
            for st in fx.get("stats") or []:
                ident = st.get("identifier")
                if ident not in ("goals_scored", "own_goals"):
                    continue
                own = ident == "own_goals"
                for row in st.get("a" if (side == "h") == own else "h") or []:
                    el = elements_by_id.get(int(row.get("element", 0)), {})
                    out.append({"id": int(row.get("element", 0)), "name": el.get("web_name", "?"), "goals": int(row.get("value", 1) or 1), "og": own, "pts": _pts(int(row.get("element", 0)))})
            return out

        def _events(fx: dict[str, Any], side: str, ident: str) -> list[dict[str, Any]]:
            """Players of one side with an FPL stat (assists, yellow_cards, red_cards) in this fixture."""
            out: list[dict[str, Any]] = []
            for st in fx.get("stats") or []:
                if st.get("identifier") != ident:
                    continue
                for row in st.get(side) or []:
                    el = elements_by_id.get(int(row.get("element", 0)), {})
                    out.append({"id": int(row.get("element", 0)), "name": el.get("web_name", "?"), "n": int(row.get("value", 1) or 1), "pts": _pts(int(row.get("element", 0)))})
            return out

        def _bonus(fx: dict[str, Any], side: str, team_id: int) -> list[dict[str, Any]]:
            """Bonus points of one side: official once FPL adds them, else the provisional 3/2/1 from BPS."""
            official = _events(fx, side, "bonus")
            if official:
                return [dict(b, est=False) for b in sorted(official, key=lambda b: -b["n"])]
            if not fx.get("started"):
                return []
            out = []
            for eid, b in est_bonus_map.items():
                el = elements_by_id.get(eid)
                if b > 0 and el and int(el.get("team", 0) or 0) == team_id:
                    out.append({"id": eid, "name": el.get("web_name", "?"), "n": int(b), "pts": _pts(eid) + int(b), "est": True})
            return sorted(out, key=lambda b: -b["n"])

        def _dc(fx: dict[str, Any], team_id: int) -> list[dict[str, Any]]:
            """Defensive contribution race: DEF need 10 (CBIT), MID/FWD 12 (CBIRT) for +2. Shows done + within 4."""
            if not fx.get("started"):
                return []
            out: list[dict[str, Any]] = []
            for eid, st in live_map.items():
                el = elements_by_id.get(eid)
                if not el or int(el.get("team", 0) or 0) != team_id or int(st.get("minutes", 0) or 0) <= 0:
                    continue
                pos = int(el.get("element_type", 0) or 0)
                if pos == 1:
                    continue
                need = 10 if pos == 2 else 12
                val = int(st.get("defensive_contribution", 0) or 0)
                if val >= need - 4:
                    out.append({"id": eid, "name": el.get("web_name", "?"), "dc": val, "need": need, "done": val >= need, "pts": _pts(eid)})
            out.sort(key=lambda r: (not r["done"], r["need"] - r["dc"]))
            return out
        matches_live = sum(1 for fx in gw_fx if fx.get("started") and not (fx.get("finished") or fx.get("finished_provisional")))
        upcoming = sorted(fx["kickoff_time"] for fx in gw_fx if not fx.get("started") and fx.get("kickoff_time"))

        return {
            "gw": current_gw,
            "team_id": team_id,
            "captured_at_ms": self.client.event_capture_ms(current_gw, live_map_data) if hasattr(type(self.client), "event_capture_ms") else None,
            "total_live_pts": total_live,
            "auto_subs": auto_subs,
            "auto_sub_details": auto_sub_details,
            "armband_status": armband_status,
            "players": players,
            "matches_live": matches_live,
            "next_kickoff": upcoming[0] if upcoming else None,
            "fixtures": [
                {
                    "id": int(fx["id"]),
                    "kickoff": fx.get("kickoff_time"),
                    "home_id": int(fx["team_h"]),
                    "away_id": int(fx["team_a"]),
                    "home_short": teams_by_id.get(int(fx["team_h"]), {}).get("short_name", ""),
                    "away_short": teams_by_id.get(int(fx["team_a"]), {}).get("short_name", ""),
                    "home_score": fx.get("team_h_score"),
                    "away_score": fx.get("team_a_score"),
                    "started": bool(fx.get("started")),
                    "finished": bool(fx.get("finished") or fx.get("finished_provisional")),
                    "minutes": int(fx.get("minutes") or 0),
                    "home_scorers": _scorers(fx, "h"),
                    "away_scorers": _scorers(fx, "a"),
                    "home_assists": _events(fx, "h", "assists"),
                    "away_assists": _events(fx, "a", "assists"),
                    "home_cards": [dict(c, red=False) for c in _events(fx, "h", "yellow_cards")] + [dict(c, red=True) for c in _events(fx, "h", "red_cards")],
                    "away_cards": [dict(c, red=False) for c in _events(fx, "a", "yellow_cards")] + [dict(c, red=True) for c in _events(fx, "a", "red_cards")],
                    "home_bonus": _bonus(fx, "h", int(fx["team_h"])),
                    "away_bonus": _bonus(fx, "a", int(fx["team_a"])),
                    "home_dc": _dc(fx, int(fx["team_h"])),
                    "away_dc": _dc(fx, int(fx["team_a"])),
                }
                for fx in sorted(gw_fx, key=lambda f: (f.get("kickoff_time") or "", f["id"]))
            ],
        }

    def get_creator_ranks(self, team_ids: list[int]) -> dict[str, Any]:
        """Fetch overall rank & points for a list of creator team IDs (live-updated & auto-sorted)."""
        clean_ids: list[int] = []
        seen: set[int] = set()
        for raw in team_ids or []:
            try:
                tid = int(raw)
            except (TypeError, ValueError):
                continue
            if tid > 0 and tid not in seen:
                seen.add(tid)
                clean_ids.append(tid)
            if len(clean_ids) >= 40:
                break

        results: dict[str, Any] = {}
        if clean_ids:
            def _fetch_one(tid: int) -> tuple[int, dict[str, Any] | None]:
                try:
                    return tid, self.client.get_entry(tid) or {}
                except Exception:
                    return tid, None

            with ThreadPoolExecutor(max_workers=6) as pool:
                fetched = list(pool.map(_fetch_one, clean_ids))

            results = {
                str(tid): {
                    "overall_rank": int(entry.get("summary_overall_rank") or 0),
                    "overall_points": int(entry.get("summary_overall_points") or 0),
                    "event_points": entry.get("summary_event_points"),
                }
                for tid, entry in fetched
                if entry is not None
            }

        return {"ranks": results}

    def get_creator_team(self, team_id: int) -> dict[str, Any]:
        """Fetch the latest public 15-man squad of a famous/creator FPL manager."""
        bootstrap = self.client.get_bootstrap()
        fixtures = self.client.get_fixtures()
        gw_ctx = get_gw_context(bootstrap)
        current_gw = gw_ctx["current_gw"]

        entry = self.client.get_entry(team_id)
        picks_data = self.client.get_entry_picks(team_id, current_gw)
        picks = picks_data.get("picks", [])
        squad_ids = [int(p["element"]) for p in picks]

        summaries = self.client.get_element_summaries_bulk(squad_ids)
        proj = build_player_projections(bootstrap, fixtures, summaries, current_gw, horizon=2)
        players_map = proj["players"]

        starters = []
        bench = []
        for pick in sorted(picks, key=lambda x: int(x.get("position", 0))):
            eid = int(pick["element"])
            p = players_map.get(eid)
            if not p:
                continue
            fx = next((f for f in p["upcoming_fixtures"] if f["gw"] == current_gw), None)
            card = {
                "id": p["id"],
                "web_name": p["web_name"],
                "full_name": p["full_name"],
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
                "xpts": round(p["gw_xpts"].get(current_gw, 0.0), 2),
                "xmins": p["gw_xmins"].get(current_gw, 0.0),
                "last3_xg": p["rolling"].get("last3_xg", 0.0),
                "last3_xgi": p["rolling"].get("last3_xgi", 0.0),
                "status": p["status"],
                "fixture": fx,
                "is_captain": bool(pick.get("is_captain")),
                "is_vice_captain": bool(pick.get("is_vice_captain")),
            }
            if int(pick.get("position", 0)) <= 11:
                starters.append(card)
            else:
                bench.append(card)

        fetched_at_thai = datetime.now(timezone(timedelta(hours=7))).strftime("%d/%m/%Y %H:%M น.")
        return {
            "gw": current_gw,
            "fetched_at_thai": fetched_at_thai,
            "active_chip": picks_data.get("active_chip"),
            "manager": {
                "team_id": team_id,
                "team_name": entry.get("name", f"Team #{team_id}"),
                "player_name": f"{entry.get('player_first_name', '')} {entry.get('player_last_name', '')}".strip(),
                "overall_points": entry.get("summary_overall_points", 0),
                "overall_rank": entry.get("summary_overall_rank", 0),
            },
            "lineup": {
                "gw": current_gw,
                "starters": starters,
                "bench": bench,
            },
        }
