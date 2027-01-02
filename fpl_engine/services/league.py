"""Fixtures, Premier League table and mini-league standings."""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
import math
import random
from typing import Any

from fpl_engine.client import FPLAPIError, get_gw_context
from fpl_engine.fixture_swing import (
    compute_captain_matrix,
    compute_fixture_swing_radar,
    compute_rotation_pairs,
)
from fpl_engine.model import build_dgw_bgw_radar, get_fixture_matrix
from fpl_engine.rivals import analyze_rivals
from fpl_engine.valuation import get_available_chips


def compute_season_trajectory(
    members: list[dict[str, Any]],
    gw_scores_by_entry: dict[int, dict[int, dict[str, Any]]],
    finished_gws: list[int],
) -> dict[str, Any]:
    """Compute GW-by-GW cumulative points and mini-league ranks for Bump Chart."""
    gws_sorted = sorted(int(g) for g in (finished_gws or []) if int(g) > 0)
    valid_members = [m for m in (members or []) if int(m.get("entry", 0) or 0)]
    if not valid_members or not gws_sorted:
        return {
            "gws": gws_sorted,
            "series": [
                {
                    "entry": int(m["entry"]),
                    "entry_name": str(m.get("entry_name") or ""),
                    "player_name": str(m.get("player_name") or ""),
                    "club_badge_src": m.get("club_badge_src") or None,
                    "points": [],
                    "gw_points": [],
                    "ranks": [],
                    "current_rank": None,
                    "best_rank": None,
                    "worst_rank": None,
                }
                for m in valid_members
            ],
        }

    running_pts: dict[int, int] = {int(m["entry"]): 0 for m in valid_members}
    series_map: dict[int, dict[str, Any]] = {
        int(m["entry"]): {
            "entry": int(m["entry"]),
            "entry_name": str(m.get("entry_name") or ""),
            "player_name": str(m.get("player_name") or ""),
            "club_badge_src": m.get("club_badge_src") or None,
            "points": [],
            "gw_points": [],
            "ranks": [],
            "current_rank": None,
            "best_rank": None,
            "worst_rank": None,
        }
        for m in valid_members
    }

    for gw in gws_sorted:
        gw_snapshot: list[tuple[int, int, int, str]] = []
        for m in valid_members:
            eid = int(m["entry"])
            sc = (gw_scores_by_entry.get(eid) or {}).get(gw)
            if sc:
                gross = int(sc.get("gross_points", 0) or 0)
                hit = int(sc.get("hit", 0) or 0)
                gw_net = int(sc.get("net_points", gross) or 0)
                total_pts_ev = sc.get("total_points")
                if total_pts_ev is not None and int(total_pts_ev) > 0:
                    running_pts[eid] = int(total_pts_ev)
                else:
                    running_pts[eid] += gross - hit
                gw_display = gw_net
            else:
                gw_display = 0
            s = series_map[eid]
            s["points"].append(running_pts[eid])
            s["gw_points"].append(gw_display)
            gw_snapshot.append((eid, running_pts[eid], gw_display, s["entry_name"].lower()))

        gw_snapshot.sort(key=lambda x: (-x[1], -x[2], x[3]))
        prev_cum: int | None = None
        current_rank = 1
        for idx, (eid, cum_pts, _, _) in enumerate(gw_snapshot):
            if prev_cum is None or cum_pts < prev_cum:
                current_rank = idx + 1
                prev_cum = cum_pts
            series_map[eid]["ranks"].append(current_rank)

    series_out: list[dict[str, Any]] = []
    for s in series_map.values():
        if s["ranks"]:
            s["current_rank"] = s["ranks"][-1]
            s["best_rank"] = min(s["ranks"])
            s["worst_rank"] = max(s["ranks"])
        series_out.append(s)
    series_out.sort(key=lambda s: (s["current_rank"] or 9999, s["entry_name"].lower()))
    return {"gws": gws_sorted, "series": series_out}


def _normal_cdf(z: float) -> float:
    return 0.5 * (1.0 + math.erf(z / math.sqrt(2.0)))


def compute_manager_skill_metrics(
    member_meta: dict[int, dict[str, Any]],
    gw_scores_by_entry: dict[int, dict[int, dict[str, Any]]],
    gw_history: list[dict[str, Any]],
    finished_gws: list[int],
    live_cap_stats: dict[int, dict[str, int]] | None = None,
) -> dict[str, Any]:
    """Compute season skill metrics and Manager Awards / Hall of Shame."""
    if not member_meta:
        return {
            "metrics": [],
            "awards": {
                "best_captain": None,
                "bench_warmer": None,
                "hit_maniac": None,
                "luckiest": None,
                "most_consistent": None,
                "best_hit_roi": None,
            },
        }

    gws_sorted = sorted(int(g) for g in (finished_gws or []) if int(g) > 0)
    league_avg_gw: dict[int, float] = {}
    for gw in gws_sorted:
        vals = [
            int(gw_scores_by_entry[eid][gw]["net_points"])
            for eid in member_meta
            if gw in (gw_scores_by_entry.get(eid) or {})
        ]
        league_avg_gw[gw] = (sum(vals) / len(vals)) if vals else 0.0

    # Podium count from gw_history (fallback to member_meta.podiums if history lacks it)
    podium_count_from_hist: dict[int, int] = {eid: 0 for eid in member_meta}
    if gw_history:
        for gh in gw_history:
            for p in gh.get("podium") or []:
                peid = int(p.get("entry", 0) or 0)
                if peid in podium_count_from_hist:
                    podium_count_from_hist[peid] += 1

    raw_rows: list[dict[str, Any]] = []
    played_avgs: list[float] = []
    for eid, m in member_meta.items():
        ev_map = gw_scores_by_entry.get(eid) or {}
        played_rows = [(gw, ev_map[gw]) for gw in gws_sorted if gw in ev_map]
        gws_played = len(played_rows)
        gw_pts_list = [int(sc.get("net_points", sc.get("gross_points", 0)) or 0) for _, sc in played_rows]
        bench_points_left = sum(int(sc.get("points_on_bench", 0) or 0) for _, sc in played_rows)
        total_transfers = sum(int(sc.get("event_transfers", 0) or 0) for _, sc in played_rows)
        total_hit_cost = sum(int(sc.get("hit", 0) or 0) for _, sc in played_rows)
        hit_gws = sum(1 for _, sc in played_rows if int(sc.get("hit", 0) or 0) > 0)

        avg_gw_pts = round(sum(gw_pts_list) / gws_played, 1) if gws_played else 0.0
        if gws_played > 1:
            mu = sum(gw_pts_list) / gws_played
            var = sum((x - mu) ** 2 for x in gw_pts_list) / gws_played
            consistency_sd = round(math.sqrt(var), 2)
        else:
            consistency_sd = 0.0

        best_gw = worst_gw = None
        best_gw_pts = worst_gw_pts = None
        for gw, sc in played_rows:
            pts = int(sc.get("net_points", sc.get("gross_points", 0)) or 0)
            if best_gw_pts is None or pts > best_gw_pts:
                best_gw_pts = pts
                best_gw = gw
            if worst_gw_pts is None or pts < worst_gw_pts:
                worst_gw_pts = pts
                worst_gw = gw

        hit_roi_sum = 0.0
        for gw, sc in played_rows:
            hit = int(sc.get("hit", 0) or 0)
            if hit > 0:
                net_after_hit = int(sc.get("net_points", sc.get("gross_points", 0)) or 0) - hit
                hit_roi_sum += net_after_hit - league_avg_gw.get(gw, 0.0)
        transfer_hit_roi = round(hit_roi_sum, 1) if total_hit_cost > 0 else 0.0
        if total_hit_cost == 0:
            transfer_hit_verdict = "ไม่เคยติดลบ"
        elif transfer_hit_roi >= 0:
            transfer_hit_verdict = "คุ้ม"
        else:
            transfer_hit_verdict = "ไม่คุ้ม"

        # Captaincy efficiency: exact picks-based ONLY when multi-GW history cap_pairs exist.
        # Do NOT let a single in-progress live GW masquerade as a full-season 100.0% captaincy score.
        cap_pairs = [
            (float(sc["captain_points"]), float(sc["max_starter_points"]))
            for _, sc in played_rows
            if sc.get("captain_points") is not None and sc.get("max_starter_points") is not None
        ]
        lc = (live_cap_stats or {}).get(eid)
        if cap_pairs:
            sum_cap = sum(c for c, _ in cap_pairs)
            sum_best = sum(b for _, b in cap_pairs)
            if lc and lc.get("cap_pts") is not None and lc.get("max_starter_pts") is not None:
                sum_cap += float(lc["cap_pts"])
                sum_best += float(lc["max_starter_pts"])
            captaincy_efficiency_pct = round(max(0.0, min(100.0, 100.0 * sum_cap / max(1.0, sum_best))), 1)
            captaincy_source = "picks"
        else:
            total_gw_pts = sum(gw_pts_list)
            denom = max(1, total_gw_pts + bench_points_left)
            captaincy_efficiency_pct = (
                round(max(0.0, min(100.0, 100.0 * total_gw_pts / denom)), 1) if gws_played else 0.0
            )
            captaincy_source = "history_proxy"

        podiums = int(m.get("podiums", podium_count_from_hist.get(eid, 0)) or 0)
        if gws_played:
            played_avgs.append(avg_gw_pts)

        raw_rows.append(
            {
                "entry": eid,
                "entry_name": str(m.get("entry_name") or ""),
                "player_name": str(m.get("player_name") or ""),
                "club_badge_src": m.get("club_badge_src") or None,
                "rank": int(m.get("rank") or 0),
                "total": int(m.get("total") or 0),
                "gws_played": gws_played,
                "podiums": podiums,
                "avg_gw_pts": avg_gw_pts,
                "captaincy_efficiency_pct": captaincy_efficiency_pct,
                "captaincy_source": captaincy_source,
                "bench_points_left": bench_points_left,
                "total_transfers": total_transfers,
                "total_hit_cost": total_hit_cost,
                "hit_gws": hit_gws,
                "transfer_hit_roi": transfer_hit_roi,
                "transfer_hit_verdict": transfer_hit_verdict,
                "consistency_sd": consistency_sd,
                "best_gw": best_gw,
                "best_gw_pts": best_gw_pts,
                "worst_gw": worst_gw,
                "worst_gw_pts": worst_gw_pts,
                "luck_index": 0.0,
            }
        )

    n_members = len(member_meta)
    podium_share = min(3, n_members) / max(1, n_members)
    if played_avgs:
        league_mean_avg = sum(played_avgs) / len(played_avgs)
        league_sd_avg = math.sqrt(sum((a - league_mean_avg) ** 2 for a in played_avgs) / len(played_avgs))
    else:
        league_mean_avg = 0.0
        league_sd_avg = 0.0

    for row in raw_rows:
        if row["gws_played"] > 0:
            z = (row["avg_gw_pts"] - league_mean_avg) / league_sd_avg if league_sd_avg >= 1e-6 else 0.0
            expected_podium_rate = max(0.0, min(1.0, podium_share * (0.4 + 1.2 * _normal_cdf(z))))
            actual_podium_rate = row["podiums"] / row["gws_played"]
            row["luck_index"] = round((actual_podium_rate - expected_podium_rate) * 100.0, 1)

    raw_rows.sort(key=lambda r: (r["rank"] or 9999, -r["total"]))

    def _award(row: dict[str, Any] | None, value: Any, label: str, detail: str) -> dict[str, Any] | None:
        if not row:
            return None
        return {
            "entry": row["entry"],
            "entry_name": row["entry_name"],
            "player_name": row["player_name"],
            "value": value,
            "label": label,
            "detail": detail,
        }

    best_cap_row = max(raw_rows, key=lambda r: (r["captaincy_efficiency_pct"], r["total"]))
    bench_row = max(raw_rows, key=lambda r: (r["bench_points_left"], -r["total"]))
    hit_candidates = [r for r in raw_rows if r["total_hit_cost"] > 0]
    hit_maniac_row = max(hit_candidates, key=lambda r: (r["total_hit_cost"], r["hit_gws"])) if hit_candidates else None
    best_roi_row = max(hit_candidates, key=lambda r: (r["transfer_hit_roi"], -r["total_hit_cost"])) if hit_candidates else None
    luckiest_row = max(raw_rows, key=lambda r: (r["luck_index"], r["podiums"], r["total"]))
    cons_candidates = [r for r in raw_rows if r["gws_played"] >= 2] or raw_rows
    most_cons_row = min(cons_candidates, key=lambda r: (r["consistency_sd"], -r["avg_gw_pts"]))

    awards = {
        "best_captain": _award(
            best_cap_row,
            best_cap_row["captaincy_efficiency_pct"],
            "กัปตันแม่นสุด" if best_cap_row["captaincy_source"] == "picks" else "จัดตัวคุ้มสุด (ประมาณ)",
            f"{best_cap_row['captaincy_efficiency_pct']:.1f}%"
            + (" · กด \"วิเคราะห์กัปตันทั้งซีซั่น\" เพื่อดู % จริง" if best_cap_row["captaincy_source"] == "history_proxy" else ""),
        ),
        "bench_warmer": _award(
            bench_row,
            bench_row["bench_points_left"],
            "ดองแต้มสำรองเยอะสุด",
            f"{bench_row['bench_points_left']} แต้มบนม้านั่ง",
        ),
        "hit_maniac": _award(
            hit_maniac_row,
            hit_maniac_row["total_hit_cost"],
            "ติดลบโหดสุด",
            f"-{hit_maniac_row['total_hit_cost']} แต้ม ({hit_maniac_row['hit_gws']} GW)",
        ) if hit_maniac_row else None,
        "luckiest": _award(
            luckiest_row,
            luckiest_row["luck_index"],
            "ดวงดีสุด",
            f"{luckiest_row['luck_index']:+.1f}% ({luckiest_row['podiums']} โพเดียม)",
        ),
        "most_consistent": _award(
            most_cons_row,
            most_cons_row["consistency_sd"],
            "สม่ำเสมอสุด",
            f"SD {most_cons_row['consistency_sd']:.2f} (เฉลี่ย {most_cons_row['avg_gw_pts']:.1f})",
        ),
        "best_hit_roi": _award(
            best_roi_row,
            best_roi_row["transfer_hit_roi"],
            "ย้ายติดลบคุ้มสุด",
            f"{best_roi_row['transfer_hit_roi']:+.1f} แต้ม ({best_roi_row['transfer_hit_verdict']})",
        ) if best_roi_row else None,
    }

    return {"metrics": raw_rows, "awards": awards}


def run_monte_carlo_simulation(
    standings: list[dict[str, Any]],
    skill_metrics: list[dict[str, Any]] | None,
    gws_left: int,
    next_gw_proj: dict[int, dict[str, Any]] | None = None,
    n_sims: int = 5000,
    seed: int = 42,
    prizes: tuple[int, int, int] = (60, 40, 20),
) -> dict[str, Any]:
    """Monte Carlo season & next-GW Top 3 win probability simulator."""
    gws_left_i = max(0, int(gws_left or 0))
    n_sims_i = max(1, int(n_sims or 5000))
    if not standings:
        return {"simulations": n_sims_i, "gws_left": gws_left_i, "rows": []}

    skill_by_entry = {int(m["entry"]): m for m in (skill_metrics or []) if m.get("entry") is not None}
    nonzero_avgs = [float(m["avg_gw_pts"]) for m in (skill_metrics or []) if float(m.get("avg_gw_pts") or 0) > 0]
    league_avg = (sum(nonzero_avgs) / len(nonzero_avgs)) if nonzero_avgs else 50.0

    n = len(standings)
    params: list[dict[str, Any]] = []
    for m in standings:
        eid = int(m.get("entry", 0) or 0)
        sk = skill_by_entry.get(eid) or {}
        proj = (next_gw_proj or {}).get(eid)
        if proj and proj.get("xpts") is not None:
            next_mu = float(proj["xpts"])
            if proj.get("p10") is not None and proj.get("p90") is not None:
                spread = max(0.0, float(proj["p90"]) - float(proj["p10"]))
                next_sigma = max(6.0, min(28.0, spread / 2.5631))
                next_p10 = round(float(proj["p10"]), 1)
                next_p90 = round(float(proj["p90"]), 1)
            else:
                next_sigma = max(8.0, min(24.0, float(sk.get("consistency_sd") or 12.0)))
                next_p10 = round(max(0.0, next_mu - 1.28155 * next_sigma), 1)
                next_p90 = round(next_mu + 1.28155 * next_sigma, 1)
        else:
            next_mu = float(sk.get("avg_gw_pts") or league_avg)
            next_sigma = max(8.0, min(24.0, float(sk.get("consistency_sd") or 12.0)))
            next_p10 = round(max(0.0, next_mu - 1.28155 * next_sigma), 1)
            next_p90 = round(next_mu + 1.28155 * next_sigma, 1)

        season_mu = float(sk.get("avg_gw_pts") or next_mu)
        season_sigma = max(8.0, min(24.0, float(sk.get("consistency_sd") or 12.0)))
        params.append(
            {
                "entry": eid,
                "entry_name": str(m.get("entry_name") or ""),
                "player_name": str(m.get("player_name") or ""),
                "club_badge_src": m.get("club_badge_src") or None,
                "current_rank": int(m.get("rank") or 0),
                "current_total": int(m.get("total") or 0),
                "next_mu": next_mu,
                "next_sigma": next_sigma,
                "next_p10": next_p10,
                "next_p90": next_p90,
                "season_mu": season_mu,
                "season_sigma": season_sigma,
            }
        )

    if gws_left_i <= 0:
        order = sorted(range(n), key=lambda i: (-params[i]["current_total"], params[i]["current_rank"] or 9999))
        season_win = [0.0] * n
        season_top3 = [0.0] * n
        avg_rank = [0.0] * n
        idx = 0
        while idx < n:
            val = params[order[idx]]["current_total"]
            end = idx + 1
            while end < n and params[order[end]]["current_total"] == val:
                end += 1
            k = end - idx
            r_avg = (idx + 1 + end) / 2.0
            win_share = (100.0 / k) if idx == 0 else 0.0
            t3_share = (100.0 * min(3 - idx, k) / k) if idx < 3 else 0.0
            for j in range(idx, end):
                mi = order[j]
                season_win[mi] = win_share
                season_top3[mi] = t3_share
                avg_rank[mi] = r_avg
            idx = end
        rows = [
            {
                "entry": p["entry"],
                "entry_name": p["entry_name"],
                "player_name": p["player_name"],
                "club_badge_src": p["club_badge_src"],
                "current_rank": p["current_rank"],
                "current_total": p["current_total"],
                "next_gw_xpts": round(p["next_mu"], 1),
                "next_gw_p10": p["next_p10"],
                "next_gw_p90": p["next_p90"],
                "season_win_pct": round(season_win[i], 1),
                "season_top3_pct": round(season_top3[i], 1),
                "next_gw_win_pct": 0.0,
                "next_gw_top3_pct": 0.0,
                "expected_final_pts": float(p["current_total"]),
                "expected_final_rank": round(avg_rank[i], 2),
            }
            for i, p in enumerate(params)
        ]
        rows.sort(key=lambda r: (-r["season_win_pct"], -r["expected_final_pts"]))
        return {"simulations": n_sims_i, "gws_left": 0, "rows": rows}

    rng = random.Random(seed)
    gauss = rng.gauss
    rest_gws = gws_left_i - 1
    sqrt_rest = math.sqrt(rest_gws) if rest_gws > 0 else 0.0

    cur_totals = [float(p["current_total"]) for p in params]
    next_mus = [p["next_mu"] for p in params]
    next_sigmas = [p["next_sigma"] for p in params]
    rest_means = [rest_gws * p["season_mu"] for p in params]
    rest_sds = [sqrt_rest * p["season_sigma"] for p in params]

    season_win = [0.0] * n
    season_top3 = [0.0] * n
    next_win = [0.0] * n
    next_top3 = [0.0] * n
    final_pts_sum = [0.0] * n
    final_rank_sum = [0.0] * n
    indices = list(range(n))

    for _ in range(n_sims_i):
        week_scores = [0.0] * n
        finals = [0.0] * n
        for i in indices:
            w = gauss(next_mus[i], next_sigmas[i])
            if w < 0.0:
                w = 0.0
            week_scores[i] = w
            if rest_gws > 0:
                rem = gauss(rest_means[i], rest_sds[i])
                if rem < 0.0:
                    rem = 0.0
            else:
                rem = 0.0
            f = cur_totals[i] + w + rem
            finals[i] = f
            final_pts_sum[i] += f

        # Rank next GW
        w_order = sorted(indices, key=week_scores.__getitem__, reverse=True)
        idx = 0
        while idx < 3 and idx < n:
            val = week_scores[w_order[idx]]
            end = idx + 1
            while end < n and week_scores[w_order[end]] == val:
                end += 1
            k = end - idx
            if idx == 0:
                ws = 1.0 / k
                for j in range(idx, end):
                    next_win[w_order[j]] += ws
            ts = min(3 - idx, k) / k
            for j in range(idx, end):
                next_top3[w_order[j]] += ts
            idx = end

        # Rank final season
        f_order = sorted(indices, key=finals.__getitem__, reverse=True)
        idx = 0
        while idx < n:
            val = finals[f_order[idx]]
            end = idx + 1
            while end < n and finals[f_order[end]] == val:
                end += 1
            k = end - idx
            r_avg = (idx + 1 + end) / 2.0
            if idx == 0:
                ws = 1.0 / k
                for j in range(idx, end):
                    season_win[f_order[j]] += ws
            if idx < 3:
                ts = min(3 - idx, k) / k
                for j in range(idx, end):
                    season_top3[f_order[j]] += ts
            for j in range(idx, end):
                final_rank_sum[f_order[j]] += r_avg
            idx = end

    rows = []
    for i, p in enumerate(params):
        rows.append(
            {
                "entry": p["entry"],
                "entry_name": p["entry_name"],
                "player_name": p["player_name"],
                "club_badge_src": p["club_badge_src"],
                "current_rank": p["current_rank"],
                "current_total": p["current_total"],
                "next_gw_xpts": round(p["next_mu"], 1),
                "next_gw_p10": p["next_p10"],
                "next_gw_p90": p["next_p90"],
                "season_win_pct": round(100.0 * season_win[i] / n_sims_i, 1),
                "season_top3_pct": round(100.0 * season_top3[i] / n_sims_i, 1),
                "next_gw_win_pct": round(100.0 * next_win[i] / n_sims_i, 1),
                "next_gw_top3_pct": round(100.0 * next_top3[i] / n_sims_i, 1),
                "expected_final_pts": round(final_pts_sum[i] / n_sims_i, 1),
                "expected_final_rank": round(final_rank_sum[i] / n_sims_i, 2),
            }
        )
    rows.sort(key=lambda r: (-r["season_win_pct"], -r["expected_final_pts"]))
    return {"simulations": n_sims_i, "gws_left": gws_left_i, "rows": rows}


def compute_league_streaks_and_records(
    member_meta: dict[int, dict[str, Any]],
    gw_history: list[dict[str, Any]],
    gw_scores_by_entry: dict[int, dict[int, dict[str, Any]]],
    finished_gws: list[int],
) -> dict[str, Any]:
    """Compute podium streaks, droughts, 5-GW manager form table, and all-time league records."""
    gws_sorted = sorted(int(g) for g in (finished_gws or []) if int(g) > 0)
    if not member_meta or not gws_sorted:
        return {
            "longest_podium_streak": None,
            "longest_drought": None,
            "form_table_5gw": [],
            "records": {
                "highest_single_gw": None,
                "lowest_single_gw": None,
                "highest_single_bench": None,
                "biggest_single_hit": None,
            },
        }

    podium_by_gw: dict[int, set[int]] = {}
    for gh in (gw_history or []):
        gw = int(gh.get("gw", 0) or 0)
        if not gw:
            continue
        podium_by_gw[gw] = {int(p["entry"]) for p in (gh.get("podium") or []) if p.get("entry") is not None}

    best_streak: dict[str, Any] | None = None
    worst_drought: dict[str, Any] | None = None
    rec_hi: dict[str, Any] | None = None
    rec_lo: dict[str, Any] | None = None
    rec_bench: dict[str, Any] | None = None
    rec_hit: dict[str, Any] | None = None

    last5 = gws_sorted[-min(5, len(gws_sorted)):]
    form_rows: list[dict[str, Any]] = []

    for eid, m in member_meta.items():
        ename = str(m.get("entry_name") or "")
        pname = str(m.get("player_name") or "")
        cur_streak = 0
        max_streak = 0
        max_streak_gws: list[int] = []
        cur_gws: list[int] = []
        ev_map = gw_scores_by_entry.get(eid) or {}

        for gw in gws_sorted:
            if eid in podium_by_gw.get(gw, set()):
                cur_streak += 1
                cur_gws.append(gw)
                if cur_streak > max_streak:
                    max_streak = cur_streak
                    max_streak_gws = list(cur_gws)
            else:
                cur_streak = 0
                cur_gws = []

            sc = ev_map.get(gw)
            if not sc:
                continue
            pts = int(sc.get("net_points", sc.get("gross_points", 0)) or 0)
            bench = int(sc.get("points_on_bench", 0) or 0)
            hit = int(sc.get("hit", 0) or 0)
            if rec_hi is None or pts > rec_hi["value"]:
                rec_hi = {"entry": eid, "entry_name": ename, "player_name": pname, "gw": gw, "value": pts}
            if rec_lo is None or pts < rec_lo["value"]:
                rec_lo = {"entry": eid, "entry_name": ename, "player_name": pname, "gw": gw, "value": pts}
            if bench > 0 and (rec_bench is None or bench > rec_bench["value"]):
                rec_bench = {"entry": eid, "entry_name": ename, "player_name": pname, "gw": gw, "value": bench}
            if hit > 0 and (rec_hit is None or hit > rec_hit["value"]):
                rec_hit = {"entry": eid, "entry_name": ename, "player_name": pname, "gw": gw, "value": hit}

        if max_streak > 0 and (best_streak is None or max_streak > best_streak["streak"]):
            best_streak = {
                "entry": eid,
                "entry_name": ename,
                "player_name": pname,
                "streak": max_streak,
                "gws": max_streak_gws,
            }

        # Current drought counting backwards from latest finished GW
        cur_drought = 0
        for gw in reversed(gws_sorted):
            if eid in podium_by_gw.get(gw, set()):
                break
            cur_drought += 1
        if cur_drought > 0 and (worst_drought is None or cur_drought > worst_drought["drought"]):
            worst_drought = {
                "entry": eid,
                "entry_name": ename,
                "player_name": pname,
                "drought": cur_drought,
            }

        pts_5 = [int(ev_map[gw].get("net_points", 0) or 0) for gw in last5 if gw in ev_map]
        pod_5 = sum(1 for gw in last5 if eid in podium_by_gw.get(gw, set()))
        form_rows.append({
            "entry": eid,
            "entry_name": ename,
            "player_name": pname,
            "gws_played_5": len(pts_5),
            "pts_5gw": sum(pts_5),
            "avg_5gw": round(sum(pts_5) / len(pts_5), 1) if pts_5 else 0.0,
            "podiums_5gw": pod_5,
        })

    form_rows.sort(key=lambda r: (-r["pts_5gw"], -r["podiums_5gw"], r["entry_name"].lower()))
    return {
        "gws_window": last5,
        "longest_podium_streak": best_streak,
        "longest_drought": worst_drought,
        "form_table_5gw": form_rows,
        "records": {
            "highest_single_gw": rec_hi,
            "lowest_single_gw": rec_lo,
            "highest_single_bench": rec_bench,
            "biggest_single_hit": rec_hit,
        },
    }


def compute_h2h_matrix(
    members: list[dict[str, Any]],
    gw_scores_by_entry: dict[int, dict[int, dict[str, Any]]],
    finished_gws: list[int],
) -> dict[str, Any]:
    """All-play-all GW head-to-head standings computed from already-fetched histories."""
    gws_sorted = sorted(int(g) for g in (finished_gws or []) if int(g) > 0)
    valid = [m for m in (members or []) if int(m.get("entry", 0) or 0)]
    if not valid or not gws_sorted:
        return {"gws_count": len(gws_sorted), "table": []}

    eids = [int(m["entry"]) for m in valid]
    meta = {int(m["entry"]): m for m in valid}
    stats = {
        eid: {
            "wins": 0,
            "draws": 0,
            "losses": 0,
            "vs": {str(o): {"w": 0, "d": 0, "l": 0} for o in eids if o != eid},
        }
        for eid in eids
    }

    for gw in gws_sorted:
        present = [
            (eid, int(gw_scores_by_entry[eid][gw]["net_points"]))
            for eid in eids
            if gw in (gw_scores_by_entry.get(eid) or {})
        ]
        n_p = len(present)
        for i in range(n_p):
            ei, pi = present[i]
            si = stats[ei]
            for j in range(i + 1, n_p):
                ej, pj = present[j]
                sj = stats[ej]
                if pi > pj:
                    si["wins"] += 1
                    sj["losses"] += 1
                    si["vs"][str(ej)]["w"] += 1
                    sj["vs"][str(ei)]["l"] += 1
                elif pi < pj:
                    si["losses"] += 1
                    sj["wins"] += 1
                    si["vs"][str(ej)]["l"] += 1
                    sj["vs"][str(ei)]["w"] += 1
                else:
                    si["draws"] += 1
                    sj["draws"] += 1
                    si["vs"][str(ej)]["d"] += 1
                    sj["vs"][str(ei)]["d"] += 1

    table = []
    for eid in eids:
        s = stats[eid]
        total_games = s["wins"] + s["draws"] + s["losses"]
        h2h_pts = s["wins"] * 3 + s["draws"]
        win_pct = round(100.0 * s["wins"] / max(1, total_games), 1) if total_games else 0.0
        m = meta[eid]
        table.append({
            "entry": eid,
            "entry_name": str(m.get("entry_name") or ""),
            "player_name": str(m.get("player_name") or ""),
            "wins": s["wins"],
            "draws": s["draws"],
            "losses": s["losses"],
            "h2h_pts": h2h_pts,
            "win_pct": win_pct,
            "vs": s["vs"],
        })
    table.sort(key=lambda r: (-r["h2h_pts"], -r["wins"], r["entry_name"].lower()))
    return {"gws_count": len(gws_sorted), "table": table}


def compute_provisional_bonus_map(
    fixtures: list[dict[str, Any]],
    live_elements: list[dict[str, Any]],
    elements_by_id: dict[int, dict[str, Any]],
    current_gw: int,
) -> dict[int, int]:
    """Compute provisional 3/2/1 bonus per started fixture from BPS when official bonus is 0."""
    live_map: dict[int, dict[str, Any]] = {}
    for el in (live_elements or []):
        eid = int(el.get("id", 0) or 0)
        if eid:
            live_map[eid] = el.get("stats") or {}

    est_bonus_map: dict[int, int] = {}
    for fx in (fixtures or []):
        if fx.get("event") != current_gw or not fx.get("started"):
            continue
        fx_teams = {int(fx.get("team_h", 0) or 0), int(fx.get("team_a", 0) or 0)}
        fx_bps = []
        for eid, st in live_map.items():
            el_info = elements_by_id.get(eid)
            if el_info and int(el_info.get("team", 0) or 0) in fx_teams and int(st.get("minutes", 0) or 0) > 0:
                fx_bps.append((int(st.get("bps", 0) or 0), eid, int(st.get("bonus", 0) or 0)))
        if not fx_bps or any(b > 0 for _, _, b in fx_bps):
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
    return est_bonus_map


class LeagueMixin:
    def get_fixtures_data(self, horizon: int = 6) -> dict[str, Any]:
        bootstrap = self.client.get_bootstrap()
        fixtures = self.client.get_fixtures()
        ffs_news = self.client.get_ffs_team_news()
        gw_ctx = get_gw_context(bootstrap)
        market_odds = self.client.get_market_odds_epl()
        matrix = get_fixture_matrix(bootstrap, fixtures, gw_ctx["next_gw"], horizon=horizon, market_odds=market_odds)
        matrix["gw_ctx"] = gw_ctx
        matrix["dgw_bgw_radar"] = build_dgw_bgw_radar(
            bootstrap, fixtures, gw_ctx["next_gw"], horizon=max(12, int(horizon or 6))
        )
        elements_map = {int(e["id"]): e for e in bootstrap.get("elements", [])}
        matrix["swing_radar"] = compute_fixture_swing_radar(matrix, players_map=elements_map, window=4)
        return matrix

    def get_fixture_swing_data(self, horizon: int = 10, window: int = 4) -> dict[str, Any]:
        bootstrap = self.client.get_bootstrap()
        fixtures = self.client.get_fixtures()
        gw_ctx = get_gw_context(bootstrap)
        market_odds = self.client.get_market_odds_epl()
        matrix = get_fixture_matrix(bootstrap, fixtures, gw_ctx["next_gw"], horizon=horizon, market_odds=market_odds)
        elements_map = {int(e["id"]): e for e in bootstrap.get("elements", [])}
        radar = compute_fixture_swing_radar(matrix, players_map=elements_map, window=window)
        radar["gw_ctx"] = gw_ctx
        return radar

    def get_rotation_pairs(self, horizon: int = 6, pos: str = "DEF") -> dict[str, Any]:
        """Swing radar + rotation pairs + 6-GW captain matrix for /api/rotation-pairs.

        Single response so the frontend fetches once for all three sub-views.
        Caching (single layer) is owned by the HTTP handler; this method is pure compute.
        """
        pos = pos if pos in ("GK", "DEF", "MID") else "DEF"
        hz = max(4, min(8, int(horizon)))
        bootstrap = self.client.get_bootstrap()
        fixtures = self.client.get_fixtures()
        gw_ctx = get_gw_context(bootstrap)
        market_odds = self.client.get_market_odds_epl()
        matrix = get_fixture_matrix(bootstrap, fixtures, gw_ctx["next_gw"], horizon=hz, market_odds=market_odds)
        elements_map = {int(e["id"]): e for e in bootstrap.get("elements", [])}
        radar = compute_fixture_swing_radar(matrix, players_map=elements_map, window=4)
        pairs = compute_rotation_pairs(matrix, players_map=elements_map, horizon=hz, pos=pos)
        captains = compute_captain_matrix(matrix, players_map=elements_map, horizon=6)
        return {
            "gws": matrix.get("gws", []),
            "horizon": hz,
            "pos": pos,
            "next_gw": gw_ctx["next_gw"],
            "swing_radar": {
                "gws": radar.get("gws", []),
                "window": radar.get("window", 4),
                "buy_windows": radar.get("buy_windows", []),
                "sell_windows": radar.get("sell_windows", []),
                "pivot_pairs": radar.get("pivot_pairs", []),
            },
            "rotation_pairs": pairs,
            "captain_matrix": captains,
        }

    def get_standings_data(
        self,
        from_gw: int | None = None,
        to_gw: int | None = None,
        last_matches: int | None = None,
    ) -> dict[str, Any]:
        bootstrap = self.client.get_bootstrap()
        fixtures = self.client.get_fixtures()
        gw_ctx = get_gw_context(bootstrap)
        teams_by_id = {int(t["id"]): t for t in bootstrap.get("teams", [])}

        def _fx_done(fx: dict[str, Any]) -> bool:
            return bool(fx.get("finished") or fx.get("finished_provisional"))

        finished_gws = [int(fx.get("event") or 0) for fx in fixtures if _fx_done(fx) and fx.get("event")]
        max_gw = max(finished_gws) if finished_gws else max(1, int(gw_ctx.get("current_gw") or 1))
        last_matches = max(1, min(38, int(last_matches))) if last_matches is not None else None
        is_filtered = from_gw is not None or to_gw is not None
        if is_filtered:
            g_from = max(1, min(38, int(from_gw if from_gw is not None else 1)))
            g_to = max(1, min(38, int(to_gw if to_gw is not None else max_gw)))
            if g_from > g_to:
                g_from, g_to = g_to, g_from
        else:
            g_from, g_to = 1, max_gw

        # Aggregate team xG and xGA from bootstrap elements
        team_xg: dict[int, float] = {tid: 0.0 for tid in teams_by_id}
        team_xga_samples: dict[int, list[float]] = {tid: [] for tid in teams_by_id}
        for el in bootstrap.get("elements", []):
            tid = int(el.get("team", 0))
            if tid in team_xg:
                team_xg[tid] += float(el.get("expected_goals", 0) or 0)
                mins = int(el.get("minutes", 0) or 0)
                if mins >= 270:
                    xga = float(el.get("expected_goals_conceded", 0) or 0)
                    team_xga_samples[tid].append(xga * (90.0 * max(1, mins / 90.0) / mins))

        # A goalkeeper who played the whole match has the team's FPL xGA for
        # that fixture; the same value is the opposition's match xG. Missing
        # or partial goalkeeper histories are reported as unavailable.
        fixture_xga: dict[tuple[int, int], float] = {}
        if last_matches is not None or is_filtered:
            fixture_map = {int(fx['id']): fx for fx in fixtures if fx.get('id')}
            keeper_ids = [int(el['id']) for el in bootstrap.get('elements', []) if el.get('element_type') == 1 and el.get('id')]
            histories = self.client.get_element_summaries_bulk(keeper_ids) if keeper_ids else {}
            for summary in histories.values():
                for h in summary.get('history', []):
                    fixture_id = int(h.get('fixture') or 0)
                    fx = fixture_map.get(fixture_id)
                    if not fx or int(h.get('minutes') or 0) < 90 or h.get('expected_goals_conceded') is None:
                        continue
                    if not isinstance(h.get('was_home'), bool):
                        continue
                    team_id = int(fx['team_h'] if h['was_home'] else fx['team_a'])
                    fixture_xga[(fixture_id, team_id)] = float(h['expected_goals_conceded'])

            # If a keeper did not play 90 minutes, use the opponents' actual
            # player xG for that fixture. Event-live identifies everyone who
            # played, including players who have since changed club.
            candidates = [fx for fx in fixtures if _fx_done(fx) and fx.get('id') and fx.get('event')
                          and (not is_filtered or g_from <= int(fx['event']) <= g_to)]
            candidates.sort(key=lambda fx: (str(fx.get('kickoff_time') or ''), int(fx['id'])))
            needed_ids: set[int] = set()
            for tid in teams_by_id:
                for mode in ('all', 'home', 'away'):
                    matches = [fx for fx in candidates if (mode in ('all', 'home') and int(fx['team_h']) == tid)
                               or (mode in ('all', 'away') and int(fx['team_a']) == tid)]
                    needed_ids.update(int(fx['id']) for fx in (matches[-last_matches:] if last_matches else matches))
            missing = [fx for fx in candidates if int(fx['id']) in needed_ids
                       and any((int(fx['id']), int(fx[k])) not in fixture_xga for k in ('team_h', 'team_a'))]
            events: dict[int, Any] = {}
            for fx in missing:
                gw = int(fx['event'])
                if gw not in events:
                    try:
                        events[gw] = self.client.get_event_live(gw, finished=True)
                    except FPLAPIError:
                        events[gw] = {}
                live = events[gw]
                if not isinstance(live, dict):
                    continue
                fid = int(fx['id'])
                played = [int(p['id']) for p in live.get('elements', []) if p.get('id') and any(
                    e.get('fixture') == fid and any(st.get('identifier') == 'minutes' and (st.get('value') or 0) > 0
                                                    for st in e.get('stats', [])) for e in p.get('explain', []))]
                if not played:
                    continue
                details = self.client.get_element_summaries_bulk(played)
                entries = [next((h for h in details.get(pid, {}).get('history', []) if h.get('fixture') == fid), None)
                           for pid in played]
                if any(h is None or not isinstance(h.get('was_home'), bool) or h.get('expected_goals') in (None, '') for h in entries):
                    continue
                for defender_key, attacker_home in (('team_h', False), ('team_a', True)):
                    key = (fid, int(fx[defender_key]))
                    if key not in fixture_xga:
                        fixture_xga[key] = round(sum(float(h['expected_goals']) for h in entries if h['was_home'] == attacker_home), 2)

        def build_table(mode: str) -> list[dict[str, Any]]:
            eligible = [fx for fx in fixtures if _fx_done(fx) and fx.get('team_h_score') is not None and fx.get('team_a_score') is not None
                        and (not is_filtered or g_from <= int(fx.get('event') or 0) <= g_to)]
            eligible.sort(key=lambda fx: (str(fx.get('kickoff_time') or ''), int(fx.get('id') or 0)))
            selected: dict[int, set[int]] = {}
            if last_matches is not None or is_filtered:
                for tid in teams_by_id:
                    matches = [i for i, fx in enumerate(eligible) if (mode in ('all', 'home') and int(fx['team_h']) == tid) or (mode in ('all', 'away') and int(fx['team_a']) == tid)]
                    selected[tid] = set(matches[-last_matches:] if last_matches is not None else matches)
            stats: dict[int, dict[str, Any]] = {}
            for tid, t in teams_by_id.items():
                stats[tid] = {
                    "team_id": tid,
                    "team_short": t.get("short_name", ""),
                    "team_name": t.get("name", ""),
                    "p": 0, "w": 0, "d": 0, "l": 0,
                    "gf": 0, "ga": 0, "gd": 0, "pts": 0,
                    "cs": 0, "wdl5": [],
                }
            for match_index, fx in enumerate(eligible):
                if not _fx_done(fx):
                    continue
                th, ta = int(fx["team_h"]), int(fx["team_a"])
                sh, sa = fx.get("team_h_score"), fx.get("team_a_score")
                if sh is None or sa is None:
                    continue
                sh, sa = int(sh), int(sa)
                if mode in ("all", "home") and th in stats and (last_matches is None or match_index in selected[th]):
                    s = stats[th]
                    s["p"] += 1; s["gf"] += sh; s["ga"] += sa
                    if sa == 0: s["cs"] += 1
                    if sh > sa: s["w"] += 1; s["pts"] += 3; s["wdl5"].append("W")
                    elif sh == sa: s["d"] += 1; s["pts"] += 1; s["wdl5"].append("D")
                    else: s["l"] += 1; s["wdl5"].append("L")
                if mode in ("all", "away") and ta in stats and (last_matches is None or match_index in selected[ta]):
                    s = stats[ta]
                    s["p"] += 1; s["gf"] += sa; s["ga"] += sh
                    if sh == 0: s["cs"] += 1
                    if sa > sh: s["w"] += 1; s["pts"] += 3; s["wdl5"].append("W")
                    elif sa == sh: s["d"] += 1; s["pts"] += 1; s["wdl5"].append("D")
                    else: s["l"] += 1; s["wdl5"].append("L")

            total_p_all: dict[int, int] = {}
            for fx in fixtures:
                if fx.get("finished"):
                    total_p_all[int(fx["team_h"])] = total_p_all.get(int(fx["team_h"]), 0) + 1
                    total_p_all[int(fx["team_a"])] = total_p_all.get(int(fx["team_a"]), 0) + 1

            rows = []
            for tid, s in stats.items():
                s["gd"] = s["gf"] - s["ga"]
                all_p = max(1, total_p_all.get(tid, s["p"] or 1))
                ratio = (s["p"] / all_p) if (mode != "all" or is_filtered or last_matches is not None) else 1.0
                xg_val = round(team_xg.get(tid, 0.0) * ratio, 2)
                xga_list = team_xga_samples.get(tid, [])
                xga_base = max(xga_list) if xga_list else 0.0
                xga_val = round(xga_base * ratio, 2)
                if last_matches is not None or is_filtered:
                    chosen = [eligible[i] for i in sorted(selected[tid])]
                    for_team = []
                    against_team = []
                    for fx in chosen:
                        fid = int(fx.get('id') or 0)
                        opponent = int(fx['team_a'] if int(fx['team_h']) == tid else fx['team_h'])
                        for_team.append(fixture_xga.get((fid, opponent)))
                        against_team.append(fixture_xga.get((fid, tid)))
                    xg_val = round(sum(for_team), 2) if chosen and all(x is not None for x in for_team) else None
                    xga_val = round(sum(against_team), 2) if chosen and all(x is not None for x in against_team) else None
                s["xg"] = xg_val
                s["xga"] = xga_val
                s["xgd"] = round(xg_val - xga_val, 2) if xg_val is not None and xga_val is not None else None
                s["wdl5"] = s["wdl5"][-5:]
                rows.append(s)

            rows.sort(key=lambda r: (-r["pts"], -r["gd"], -r["gf"], r["team_name"]))
            for idx, r in enumerate(rows, 1):
                r["rank"] = idx
            return rows

        return {
            "gw_ctx": gw_ctx,
            "max_gw": max_gw,
            "from_gw": g_from,
            "to_gw": g_to,
            "is_filtered": is_filtered,
            "last_matches": last_matches,
            "all": build_table("all"),
            "home": build_table("home"),
            "away": build_table("away"),
        }

    def _fetch_league_page(self, league_id: int) -> tuple[dict[str, Any], list[dict[str, Any]]]:
        """(league info, first page of standings, max 25 rows)."""
        resp = self.client._get_session().get(
            f"https://fantasy.premierleague.com/api/leagues-classic/{league_id}/standings/",
            timeout=10,
        )
        if resp.status_code != 200:
            raise FPLAPIError(f"ไม่พบข้อมูลลีก #{league_id}", status_code=404)
        raw = resp.json()
        return raw.get("league", {}), raw.get("standings", {}).get("results", [])[:25]

    def get_league_standings(self, league_id: int) -> dict[str, Any]:
        league, results = self._fetch_league_page(league_id)

        def fetch_hist_info(entry_id: int) -> tuple[list[dict[str, Any]], int | None]:
            try:
                hist = self.client.get_entry_history(entry_id)
            except Exception:
                return [], None
            chips = [
                {"name": c.get("name", ""), "event": int(c.get("event", 0) or 0)}
                for c in (hist or {}).get("chips", []) or []
            ]
            current_rows = (hist or {}).get("current", []) or []
            or_val = None
            for ev in reversed(current_rows):
                if ev.get("overall_rank"):
                    or_val = int(ev["overall_rank"])
                    break
            return chips, or_val

        # Captain for the current GW (one picks call per entry, run alongside the chip history calls)
        try:
            bootstrap = self.client.get_bootstrap()
            current_gw = int(get_gw_context(bootstrap)["current_gw"])
            names = {int(e["id"]): e.get("web_name", "") for e in bootstrap.get("elements", [])}
        except Exception:
            bootstrap, current_gw, names = None, 0, {}

        def fetch_captain(entry_id: int) -> dict[str, Any] | None:
            if not current_gw:
                return None
            try:
                data = self.client.get_entry_picks(entry_id, current_gw) or {}
            except Exception:
                return None
            picks = data.get("picks", []) or []
            cap = next((p for p in picks if p.get("is_captain")), None)
            vice = next((p for p in picks if p.get("is_vice_captain")), None)
            if not cap:
                return None
            return {
                "id": int(cap.get("element", 0) or 0),
                "name": names.get(int(cap.get("element", 0) or 0), ""),
                "mult": int(cap.get("multiplier", 2) or 2),
                "vice": names.get(int((vice or {}).get("element", 0) or 0), ""),
                "active_chip": data.get("active_chip"),
                "gw": current_gw,
            }

        entry_ids = [int(r.get("entry", 0) or 0) for r in results]
        with ThreadPoolExecutor(max_workers=8) as pool:
            hist_futures = {entry: pool.submit(fetch_hist_info, entry) for entry in entry_ids}
            captain_futures = {entry: pool.submit(fetch_captain, entry) for entry in entry_ids}
            hist_info_by_entry = {entry: future.result() for entry, future in hist_futures.items()}
            captain_by_entry = {entry: future.result() for entry, future in captain_futures.items()}

        return {
            "league_id": league_id,
            "league_name": league.get("name", f"League #{league_id}"),
            "standings": [
                {
                    "rank": r.get("rank"),
                    "last_rank": r.get("last_rank"),
                    "entry": r.get("entry"),
                    "entry_name": r.get("entry_name", ""),
                    "player_name": r.get("player_name", ""),
                    "club_badge_src": r.get("club_badge_src") or None,
                    "overall_rank": hist_info_by_entry.get(int(r.get("entry", 0) or 0), ([], None))[1],
                    "event_total": r.get("event_total", 0),
                    "total": r.get("total", 0),
                    "chips_history": hist_info_by_entry.get(int(r.get("entry", 0) or 0), ([], None))[0],
                    "captain": captain_by_entry.get(int(r.get("entry", 0) or 0)),
                }
                for r in results
            ],
        }

    def get_league_rivals(
        self, league_id: int, team_id: int, scope: str = "near", model_weights: dict[str, float] | None = None
    ) -> dict[str, Any]:
        """EO inside a mini-league and what it means for my next GW (see fpl_engine/rivals.py).

        scope: "near" = up to 5 places above and below me (top 10 if I'm not on the first page),
               "top"  = the top 10, "all" = the whole first page (max 25),
               "above" = everyone ranked above me on the first page (top 10 if I'm first or not on it).
        """
        league, results = self._fetch_league_page(league_id)
        bootstrap, _fixtures, gw_ctx, proj = self._load_projections(model_weights=model_weights)
        current_gw, next_gw = gw_ctx["current_gw"], gw_ctx["next_gw"]

        rows = [r for r in results if int(r.get("entry", 0) or 0)]
        my_idx = next((i for i, r in enumerate(rows) if int(r["entry"]) == team_id), None)
        if scope == "all":
            chosen = rows
        elif scope == "near" and my_idx is not None:
            chosen = rows[max(0, my_idx - 5): my_idx + 6]
        elif scope == "above" and my_idx:
            chosen = rows[:my_idx]
        else:
            scope = "top"
            chosen = rows[:10]
        chosen = [r for r in chosen if int(r["entry"]) != team_id]

        def picks_of(entry_id: int) -> dict[str, Any] | None:
            try:
                return self.client.get_entry_picks(entry_id, current_gw)
            except Exception:
                return None  # new or private team: skip it rather than fail the whole league

        my_data = self.client.get_entry_picks(team_id, current_gw)
        def chips_info(entry_id: int) -> dict[str, list[str]] | None:
            try:  # chips are extra info: any failure just hides them for that rival
                hist = self.client.get_entry_history(entry_id)
                hist_chips = hist.get("chips", []) or []
                chips = get_available_chips(bootstrap.get("chips", []), hist_chips, next_gw)
                short_map = {
                    "wildcard": "WC",
                    "freehit": "FH",
                    "bboost": "BB",
                    "3xc": "TC",
                }
                used = [
                    f"{short_map.get(str(hc.get('name', '')).lower(), str(hc.get('name', '')))} (GW{hc.get('event', '?')})"
                    for hc in hist_chips
                    if hc.get("name")
                ]
                return {
                    "left": [str(c.get("short") or c["name"]) for c in chips if c.get("available")],
                    "used": used,
                }
            except Exception:
                return None

        with ThreadPoolExecutor(max_workers=8) as pool:
            rival_data = list(pool.map(picks_of, [int(r["entry"]) for r in chosen]))
            rival_chips = list(pool.map(chips_info, [int(r["entry"]) for r in chosen]))

        rivals = [
            {
                "entry": int(r["entry"]),
                "entry_name": r.get("entry_name", ""),
                "player_name": r.get("player_name", ""),
                "club_badge_src": r.get("club_badge_src") or None,
                "rank": r.get("rank"),
                "total": r.get("total", 0),
                "picks": (d or {}).get("picks", []),
                "active_chip": (d or {}).get("active_chip"),
            }
            for r, d in zip(chosen, rival_data)
        ]
        players = proj["players"]
        xpts = {eid: float(p["gw_xpts"].get(next_gw, 0.0)) for eid, p in players.items()}
        meta = {
            eid: {"web_name": p["web_name"], "team_short": p["team_short"], "pos": p["pos"], "pos_name": p["pos_name"]}
            for eid, p in players.items()
        }
        my_row = rows[my_idx] if my_idx is not None else None
        live_points_map: dict[int, int] | None = None
        try:
            live_raw = self.client.get_event_live(current_gw, finished=False)
            if isinstance(live_raw, dict) and live_raw.get("elements"):
                live_points_map = {
                    int(el["id"]): int((el.get("stats") or {}).get("total_points", 0) or 0)
                    for el in live_raw["elements"]
                }
        except Exception:
            live_points_map = None
        analysis = analyze_rivals(my_data.get("picks", []), rivals, xpts, meta, live_points=live_points_map)
        chips_by_entry = {int(r["entry"]): c for r, c in zip(chosen, rival_chips)}
        my_total = int(my_row.get("total") or 0) if my_row else None
        gws_left = max(0, 38 - current_gw)
        gws_remaining = max(1, gws_left)
        for h in analysis["head_to_head"]:
            ci = chips_by_entry.get(int(h["entry"]))
            if isinstance(ci, dict):
                h["chips_left"] = ci.get("left")
                h["chips_used"] = ci.get("used")
            else:
                h["chips_left"] = None
                h["chips_used"] = None
            # positive = I'm ahead; per_gw = points per remaining GW needed to close it
            if my_total is not None:
                gap = my_total - int(h.get("total") or 0)
                h["gap"] = gap
                h["gap_per_gw"] = round(abs(gap) / gws_left, 1) if gws_left else None
        return {
            "league_id": league_id,
            "league_name": league.get("name", f"League #{league_id}"),
            "team_id": team_id,
            "scope": scope,
            "in_league_page": my_idx is not None,
            "my_rank": my_row.get("rank") if my_row else None,
            "my_total": my_row.get("total") if my_row else None,
            "picks_gw": current_gw,
            "next_gw": next_gw,
            "my_active_chip": my_data.get("active_chip"),
            "skipped": sum(1 for r in rivals if not r["picks"]),
            "gws_left": gws_left,
            "gws_remaining": gws_remaining,
            **analysis,
        }

    def get_league_prize_history(
        self, league_id: int, prizes: tuple[int, int, int] = (60, 40, 20)
    ) -> dict[str, Any]:
        """GW-by-GW Top 1-3 prize history & cumulative leaderboard for a mini-league."""
        league, results = self._fetch_league_page(league_id)
        bootstrap = self.client.get_bootstrap()
        events = bootstrap.get("events", []) or []
        finished_gws = sorted(
            int(e["id"])
            for e in events
            if e.get("id") and (e.get("finished") or e.get("data_checked"))
        )
        current_gw = next(
            (int(e["id"]) for e in events if e.get("is_current")),
            finished_gws[-1] if finished_gws else 0,
        )
        in_progress_gw = current_gw if (current_gw and current_gw not in finished_gws) else None

        members = [r for r in results if int(r.get("entry", 0) or 0)]
        entry_ids = [int(r["entry"]) for r in members]

        def fetch_hist(entry_id: int) -> dict[str, Any]:
            try:
                return self.client.get_entry_history(entry_id) or {}
            except Exception:
                return {}

        with ThreadPoolExecutor(max_workers=8) as pool:
            histories = dict(zip(entry_ids, pool.map(fetch_hist, entry_ids)))

        member_meta: dict[int, dict[str, Any]] = {}
        gw_scores_by_entry: dict[int, dict[int, dict[str, Any]]] = {}
        for r in members:
            eid = int(r["entry"])
            hist = histories.get(eid, {})
            chip_map = {
                int(c["event"]): str(c.get("name") or "")
                for c in (hist.get("chips", []) or [])
                if c.get("event")
            }
            ev_map: dict[int, dict[str, Any]] = {}
            for ev in hist.get("current", []) or []:
                gw = int(ev.get("event", 0) or 0)
                if not gw:
                    continue
                gross = int(ev.get("points", 0) or 0)
                hit = int(ev.get("event_transfers_cost", 0) or 0)
                ev_map[gw] = {
                    "gw": gw,
                    "gross_points": gross,
                    "hit": hit,
                    "net_points": gross,
                    "chip": chip_map.get(gw),
                    "total_points": int(ev.get("total_points", 0) or 0) if ev.get("total_points") is not None else None,
                    "points_on_bench": int(ev.get("points_on_bench", 0) or 0),
                    "event_transfers": int(ev.get("event_transfers", 0) or 0),
                    "captain_points": ev.get("captain_points"),
                    "max_starter_points": ev.get("max_starter_points"),
                }
            gw_scores_by_entry[eid] = ev_map
            current_rows = hist.get("current", []) or []
            or_val = None
            for ev in reversed(current_rows):
                if ev.get("overall_rank"):
                    or_val = int(ev["overall_rank"])
                    break
            member_meta[eid] = {
                "entry": eid,
                "entry_name": r.get("entry_name", ""),
                "player_name": r.get("player_name", ""),
                "club_badge_src": r.get("club_badge_src") or None,
                "overall_rank": or_val,
                "rank": int(r.get("rank") or 0),
                "last_rank": int(r.get("last_rank") or 0),
                "event_total": int(r.get("event_total") or 0),
                "total": int(r.get("total") or 0),
                "total_prize": 0,
                "wins_1st": 0,
                "wins_2nd": 0,
                "wins_3rd": 0,
                "podiums": 0,
                "best_gw_pts": None,
                "best_gw": None,
                "gws_played": 0,
                "total_net_sum": 0,
            }

        gw_history: list[dict[str, Any]] = []
        total_payout_all = 0

        for gw in finished_gws:
            rows_gw: list[dict[str, Any]] = []
            for eid in entry_ids:
                sc = gw_scores_by_entry.get(eid, {}).get(gw)
                if not sc:
                    continue
                m = member_meta[eid]
                net_pts = sc["net_points"]
                m["gws_played"] += 1
                m["total_net_sum"] += net_pts
                if m["best_gw_pts"] is None or net_pts > m["best_gw_pts"]:
                    m["best_gw_pts"] = net_pts
                    m["best_gw"] = gw
                rows_gw.append({
                    "entry": eid,
                    "entry_name": m["entry_name"],
                    "player_name": m["player_name"],
                    "net_points": net_pts,
                    "gross_points": sc["gross_points"],
                    "hit": sc["hit"],
                    "chip": sc["chip"],
                })

            if not rows_gw:
                continue

            rows_gw.sort(key=lambda x: (-x["net_points"], -x["gross_points"], x["entry_name"].lower()))

            podium: list[dict[str, Any]] = []
            gw_payout = 0
            idx = 0
            n_rows = len(rows_gw)
            while idx < n_rows:
                net_val = rows_gw[idx]["net_points"]
                end = idx + 1
                while end < n_rows and rows_gw[end]["net_points"] == net_val:
                    end += 1
                k = end - idx
                pool = sum(prizes[p] for p in range(idx, min(idx + k, len(prizes))))
                share: int | float = 0
                if pool > 0:
                    share = pool // k if pool % k == 0 else round(pool / k, 2)
                place = idx + 1
                tied = k > 1
                for j in range(idx, end):
                    row = rows_gw[j]
                    row["place"] = place
                    row["tied"] = tied
                    row["prize"] = share
                    if share > 0:
                        m = member_meta[row["entry"]]
                        m["total_prize"] = round(m["total_prize"] + share, 2)
                        if isinstance(m["total_prize"], float) and m["total_prize"].is_integer():
                            m["total_prize"] = int(m["total_prize"])
                        m["podiums"] += 1
                        if place == 1:
                            m["wins_1st"] += 1
                        elif place == 2:
                            m["wins_2nd"] += 1
                        elif place == 3:
                            m["wins_3rd"] += 1
                        gw_payout += share
                        podium.append(dict(row))
                idx = end

            if isinstance(gw_payout, float) and gw_payout.is_integer():
                gw_payout = int(gw_payout)
            else:
                gw_payout = round(gw_payout, 2)
            total_payout_all += gw_payout

            gw_history.append({
                "gw": gw,
                "total_payout": gw_payout,
                "podium": podium,
                "all_scores": rows_gw,
            })

        gw_history.sort(key=lambda x: -x["gw"])

        standings = sorted(member_meta.values(), key=lambda m: (m["rank"] or 9999, -m["total"]))
        prize_leaderboard = sorted(
            member_meta.values(),
            key=lambda m: (-m["total_prize"], -m["wins_1st"], -m["wins_2nd"], -m["wins_3rd"], -m["total"]),
        )

        if isinstance(total_payout_all, float) and total_payout_all.is_integer():
            total_payout_all = int(total_payout_all)
        else:
            total_payout_all = round(total_payout_all, 2)

        top_earner = prize_leaderboard[0] if prize_leaderboard else None
        leader = standings[0] if standings else None

        live_gw: dict[str, Any] | None = None
        picks_by_entry: dict[int, dict[str, Any]] = {}
        live_cap_stats: dict[int, dict[str, int]] = {}
        what_if_map: dict[int, list[dict[str, int]]] = {}
        if in_progress_gw:
            live_pts: dict[int, int] = {}
            live_mins: dict[int, int] = {}
            live_dc_map: dict[int, int] = {}
            live_official_bonus: dict[int, int] = {}
            live_elements_list: list[dict[str, Any]] = []
            try:
                ev_live = self.client.get_event_live(in_progress_gw) or {}
                live_elements_list = ev_live.get("elements", []) or []
                for el in live_elements_list:
                    eid_el = int(el.get("id", 0) or 0)
                    st = el.get("stats") or {}
                    live_pts[eid_el] = int(st.get("total_points", 0) or 0)
                    live_mins[eid_el] = int(st.get("minutes", 0) or 0)
                    live_dc_map[eid_el] = int(st.get("defensive_contribution", 0) or 0)
                    live_official_bonus[eid_el] = int(st.get("bonus", 0) or 0)
            except Exception:
                pass

            elements_by_id = {int(el["id"]): el for el in (bootstrap.get("elements") or []) if el.get("id")}
            el_name = {eid: str(el.get("web_name") or "") for eid, el in elements_by_id.items()}
            el_pos = {eid: int(el.get("element_type") or 0) for eid, el in elements_by_id.items()}
            el_team = {eid: int(el.get("team") or 0) for eid, el in elements_by_id.items()}
            fixtures_list: list[dict[str, Any]] = []
            unfinished_teams: set[int] = set()
            gw_fixtures_count = 0
            try:
                fixtures_list = self.client.get_fixtures() or []
                for fx in fixtures_list:
                    if fx.get("event") == in_progress_gw:
                        gw_fixtures_count += 1
                        if not (fx.get("finished") or fx.get("finished_provisional")):
                            if fx.get("team_h"):
                                unfinished_teams.add(int(fx["team_h"]))
                            if fx.get("team_a"):
                                unfinished_teams.add(int(fx["team_a"]))
            except Exception:
                pass
            all_fixtures_finished = bool(gw_fixtures_count > 0 and len(unfinished_teams) == 0)
            est_bonus_map = compute_provisional_bonus_map(fixtures_list, live_elements_list, elements_by_id, in_progress_gw)

            def fetch_picks(entry_id: int) -> dict[str, Any]:
                try:
                    return self.client.get_entry_picks(entry_id, in_progress_gw) or {}
                except Exception:
                    return {}

            with ThreadPoolExecutor(max_workers=8) as pool:
                picks_by_entry = dict(zip(entry_ids, pool.map(fetch_picks, entry_ids)))

            live_rows: list[dict[str, Any]] = []
            for eid in entry_ids:
                m = member_meta[eid]
                pdata = picks_by_entry.get(eid) or {}
                picks = sorted(pdata.get("picks") or [], key=lambda x: int(x.get("position", 0) or 0))
                active_chip = pdata.get("active_chip")
                if picks and live_pts:
                    pts_sum = 0
                    played = 0
                    starters = 0
                    cap_name = ""
                    cap_pick = None
                    vc_pick = None
                    starters_list: list[dict[str, Any]] = []
                    bench_list: list[dict[str, Any]] = []
                    pos_counts = {1: 0, 2: 0, 3: 0, 4: 0}
                    effective_mult: dict[int, int] = {}
                    for p in picks:
                        pid = int(p.get("element", 0) or 0)
                        mult = int(p.get("multiplier", 0) or 0)
                        pos = el_pos.get(pid, 0)
                        if mult > 0:
                            starters += 1
                            pts_sum += live_pts.get(pid, 0) * mult
                            if live_mins.get(pid, 0) > 0:
                                played += 1
                            pos_counts[pos] = pos_counts.get(pos, 0) + 1
                            starters_list.append(p)
                            effective_mult[pid] = effective_mult.get(pid, 0) + mult
                        else:
                            bench_list.append(p)
                        if p.get("is_captain"):
                            cap_name = el_name.get(pid, "")
                            cap_pick = p
                        if p.get("is_vice_captain"):
                            vc_pick = p

                    # FPL-compliant live auto-sub (skipped on Bench Boost)
                    auto_subs: list[dict[str, Any]] = []
                    if active_chip != "bboost" and starters_list and bench_list:
                        used_bench: set[int] = set()
                        for st_p in starters_list:
                            st_id = int(st_p.get("element", 0) or 0)
                            st_pos = el_pos.get(st_id, 0)
                            st_team = el_team.get(st_id, 0)
                            if live_mins.get(st_id, 0) == 0 and st_team and st_team not in unfinished_teams:
                                for b_p in bench_list:
                                    b_id = int(b_p.get("element", 0) or 0)
                                    b_pos = el_pos.get(b_id, 0)
                                    if b_id in used_bench or live_mins.get(b_id, 0) <= 0:
                                        continue
                                    if (st_pos == 1) != (b_pos == 1):
                                        continue
                                    nc = dict(pos_counts)
                                    nc[st_pos] = nc.get(st_pos, 0) - 1
                                    nc[b_pos] = nc.get(b_pos, 0) + 1
                                    if nc.get(1, 0) == 1 and nc.get(2, 0) >= 3 and nc.get(3, 0) >= 2 and nc.get(4, 0) >= 1:
                                        pos_counts = nc
                                        used_bench.add(b_id)
                                        b_pts = live_pts.get(b_id, 0)
                                        pts_sum += b_pts
                                        played += 1
                                        effective_mult.pop(st_id, None)
                                        effective_mult[b_id] = effective_mult.get(b_id, 0) + 1
                                        auto_subs.append({
                                            "out_id": st_id,
                                            "out_name": el_name.get(st_id, ""),
                                            "in_id": b_id,
                                            "in_name": el_name.get(b_id, ""),
                                            "pts": b_pts,
                                        })
                                        break

                    # Captain -> Vice-Captain switch if captain DNP after team's fixture finishes
                    active_cap_id = int(cap_pick.get("element", 0) or 0) if cap_pick else 0
                    if cap_pick and vc_pick:
                        c_id = int(cap_pick.get("element", 0) or 0)
                        c_team = el_team.get(c_id, 0)
                        c_mult = int(cap_pick.get("multiplier", 0) or 0)
                        v_id = int(vc_pick.get("element", 0) or 0)
                        if c_mult >= 2 and live_mins.get(c_id, 0) == 0 and c_team and c_team not in unfinished_teams and live_mins.get(v_id, 0) > 0:
                            pts_sum += live_pts.get(v_id, 0) * (c_mult - 1)
                            cap_name = el_name.get(v_id, cap_name)
                            active_cap_id = v_id
                            if c_id in effective_mult:
                                effective_mult[c_id] = 1
                            effective_mult[v_id] = effective_mult.get(v_id, 1) + (c_mult - 1)

                    for pid_eff, mult_eff in effective_mult.items():
                        if mult_eff > 0:
                            what_if_map.setdefault(pid_eff, []).append({"entry": eid, "mult": mult_eff})

                    if active_cap_id and effective_mult:
                        live_cap_stats[eid] = {
                            "cap_pts": live_pts.get(active_cap_id, 0),
                            "max_starter_pts": max((live_pts.get(pid_eff, 0) for pid_eff in effective_mult), default=0),
                        }

                    provisional_bonus = sum(
                        (est_bonus_map.get(pid_eff, 0) if live_official_bonus.get(pid_eff, 0) == 0 else 0) * mult_eff
                        for pid_eff, mult_eff in effective_mult.items()
                        if mult_eff > 0
                    )
                    live_rows.append({
                        "entry": eid,
                        "entry_name": m["entry_name"],
                        "player_name": m["player_name"],
                        "club_badge_src": m.get("club_badge_src"),
                        "live_points": pts_sum,
                        "provisional_bonus": provisional_bonus,
                        "live_points_with_bonus": pts_sum + provisional_bonus,
                        "played": played,
                        "starters": starters,
                        "captain": cap_name,
                        "chip": active_chip,
                        "auto_subs": auto_subs,
                    })
                else:
                    live_rows.append({
                        "entry": eid,
                        "entry_name": m["entry_name"],
                        "player_name": m["player_name"],
                        "live_points": int(m.get("event_total") or 0),
                        "played": 0,
                        "starters": 11,
                        "captain": "",
                        "chip": None,
                    })

            live_rows.sort(key=lambda x: (-x["live_points"], x["entry_name"].lower()))
            idx = 0
            n_live = len(live_rows)
            while idx < n_live:
                val = live_rows[idx]["live_points"]
                end = idx + 1
                while end < n_live and live_rows[end]["live_points"] == val:
                    end += 1
                k = end - idx
                pool_val = sum(prizes[p] for p in range(idx, min(idx + k, len(prizes))))
                share: int | float = 0
                if pool_val > 0:
                    share = pool_val // k if pool_val % k == 0 else round(pool_val / k, 2)
                place = idx + 1
                tied = k > 1
                for j in range(idx, end):
                    live_rows[j]["place"] = place
                    live_rows[j]["tied"] = tied
                    live_rows[j]["projected_prize"] = share
                idx = end

            what_if_players = sorted(
                (
                    {
                        "id": pid_w,
                        "name": el_name.get(pid_w, ""),
                        "pos": el_pos.get(pid_w, 0),
                        "team_id": el_team.get(pid_w, 0),
                        "live_pts": live_pts.get(pid_w, 0),
                        "owners": owners,
                    }
                    for pid_w, owners in what_if_map.items()
                ),
                key=lambda x: (-len(x["owners"]), -sum(o["mult"] for o in x["owners"]), x["name"].lower()),
            )[:30]

            defcon_alerts: list[dict[str, Any]] = []
            for pid_w, owners in what_if_map.items():
                pos_w = el_pos.get(pid_w, 0)
                if pos_w not in (2, 3, 4):
                    continue
                need = 10 if pos_w == 2 else 12
                dc = live_dc_map.get(pid_w, 0)
                if dc >= need - 3:
                    defcon_alerts.append({
                        "id": pid_w,
                        "name": el_name.get(pid_w, ""),
                        "pos": pos_w,
                        "dc": dc,
                        "need": need,
                        "done": dc >= need,
                        "owners_count": len(owners),
                    })
            defcon_alerts.sort(key=lambda x: (not x["done"], x["need"] - x["dc"], -x["owners_count"]))

            live_gw = {
                "gw": in_progress_gw,
                "updated_at_utc": datetime.now(timezone.utc).isoformat(),
                "all_fixtures_finished": all_fixtures_finished,
                "rows": live_rows,
                "what_if_players": what_if_players,
                "defcon_alerts": defcon_alerts[:12],
            }

        season_trajectory = compute_season_trajectory(members, gw_scores_by_entry, finished_gws)
        skill_res = compute_manager_skill_metrics(
            member_meta,
            gw_scores_by_entry,
            gw_history,
            finished_gws,
            live_cap_stats=live_cap_stats or None,
        )

        # Optional projection-based next GW xPts + P10/P90 for Monte Carlo (no extra picks calls)
        next_gw_proj: dict[int, dict[str, Any]] | None = None
        if picks_by_entry and hasattr(self, "_load_projections") and current_gw < 38:
            try:
                _bs_p, _fx_p, gw_ctx_p, proj = self._load_projections()
                target_gw = int(gw_ctx_p.get("next_gw") or (current_gw + 1))
                proj_players = proj.get("players") or {}
                computed_proj: dict[int, dict[str, Any]] = {}
                for eid in entry_ids:
                    picks = (picks_by_entry.get(eid) or {}).get("picks") or []
                    xpts_sum = 0.0
                    var_sum = 0.0
                    has_any = False
                    for p in picks:
                        mult = int(p.get("multiplier", 0) or 0)
                        if mult <= 0:
                            continue
                        pid = int(p.get("element", 0) or 0)
                        pl = proj_players.get(pid)
                        if not pl:
                            continue
                        has_any = True
                        xpts_sum += float((pl.get("gw_xpts") or {}).get(target_gw, 0.0)) * mult
                        rng = pl.get("next_gw_range")
                        if isinstance(rng, dict) and rng.get("p10") is not None and rng.get("p90") is not None:
                            sd_p = max(0.5, (float(rng["p90"]) - float(rng["p10"])) / 2.5631)
                            var_sum += (sd_p * mult) ** 2
                    if has_any:
                        sigma_e = max(6.0, min(28.0, math.sqrt(var_sum))) if var_sum > 0 else None
                        computed_proj[eid] = {
                            "xpts": round(xpts_sum, 1),
                            "p10": round(max(0.0, xpts_sum - 1.28155 * sigma_e), 1) if sigma_e is not None else None,
                            "p90": round(xpts_sum + 1.28155 * sigma_e, 1) if sigma_e is not None else None,
                        }
                if computed_proj:
                    next_gw_proj = computed_proj
            except Exception:
                next_gw_proj = None

        gws_left = max(0, 38 - (finished_gws[-1] if finished_gws else 0))
        mc_seed = (int(league_id) * 100 + int(current_gw or 0)) & 0xFFFFFFFF
        monte_carlo = run_monte_carlo_simulation(
            standings,
            skill_res["metrics"],
            gws_left=gws_left,
            next_gw_proj=next_gw_proj,
            n_sims=5000,
            seed=mc_seed,
            prizes=prizes,
        )

        h2h_matrix = compute_h2h_matrix(members, gw_scores_by_entry, finished_gws)
        hall_of_fame = compute_league_streaks_and_records(member_meta, gw_history, gw_scores_by_entry, finished_gws)

        return {
            "league_id": league_id,
            "league_name": league.get("name", f"League #{league_id}"),
            "current_gw": current_gw,
            "in_progress_gw": in_progress_gw,
            "prizes": list(prizes),
            "summary": {
                "total_gws": len(gw_history),
                "total_payout": total_payout_all,
                "prizes": list(prizes),
                "top_earner": top_earner,
                "leader": leader,
                "in_progress_gw": in_progress_gw,
            },
            "standings": standings,
            "prize_leaderboard": prize_leaderboard,
            "gw_history": gw_history,
            "live_gw": live_gw,
            "season_trajectory": season_trajectory,
            "skill_metrics": skill_res["metrics"],
            "awards": skill_res["awards"],
            "monte_carlo": monte_carlo,
            "h2h_matrix": h2h_matrix,
            "hall_of_fame": hall_of_fame,
        }

    def get_nbcc_gw_details(self, league_id: int, gw: int) -> dict[str, Any]:
        """Fetch captain, starters, and played counts for a finished GW's league members.

        Results are cached long-term via ``self._cached`` since finished GWs never change.
        Mirrors the live_gw captain/starters/played build from get_league_prize_history.
        """
        key = f"nbcc_gw_details:{league_id}:{gw}"
        return self._cached(key, 86400, lambda: self._get_nbcc_gw_details_uncached(league_id, gw))

    def _get_nbcc_gw_details_uncached(self, league_id: int, gw: int) -> dict[str, Any]:
        league, results = self._fetch_league_page(league_id)
        entry_ids = [int(r.get("entry", 0) or 0) for r in results if int(r.get("entry", 0) or 0)]
        if not entry_ids:
            return {"gw": gw, "rows": []}

        # Bootstrap for element names
        bootstrap = self.client.get_bootstrap()
        elements_by_id = {int(el["id"]): el for el in (bootstrap.get("elements") or []) if el.get("id")}
        el_name = {eid: str(el.get("web_name") or "") for eid, el in elements_by_id.items()}

        # Live data for finished GW (minutes played), cached 24h by client
        live_mins: dict[int, int] = {}
        try:
            ev_live = self.client.get_event_live(gw, finished=True) or {}
            for el in ev_live.get("elements", []) or []:
                eid_el = int(el.get("id", 0) or 0)
                st = el.get("stats") or {}
                live_mins[eid_el] = int(st.get("minutes", 0) or 0)
        except Exception:
            pass

        def fetch_picks(entry_id: int) -> dict[str, Any]:
            try:
                return self.client.get_entry_picks(entry_id, gw) or {}
            except Exception:
                return {}

        with ThreadPoolExecutor(max_workers=8) as pool:
            picks_by_entry = dict(zip(entry_ids, pool.map(fetch_picks, entry_ids)))

        rows: list[dict[str, Any]] = []
        for eid in entry_ids:
            pdata = picks_by_entry.get(eid) or {}
            picks = sorted(pdata.get("picks") or [], key=lambda x: int(x.get("position", 0) or 0))
            cap_name = ""
            starters = 0
            played = 0
            for p in picks:
                pid = int(p.get("element", 0) or 0)
                mult = int(p.get("multiplier", 0) or 0)
                if mult > 0:
                    starters += 1
                    if live_mins.get(pid, 0) > 0:
                        played += 1
                if p.get("is_captain"):
                    cap_name = el_name.get(pid, "")
            rows.append({
                "entry": eid,
                "captain": cap_name,
                "starters": starters,
                "played": played,
            })

        return {"gw": gw, "rows": rows}

    def get_league_deep_scan(self, league_id: int, max_gws: int = 12) -> dict[str, Any]:
        """Exact historical picks scan (last max_gws finished GWs) for true captaincy & lineup efficiency."""
        league, results = self._fetch_league_page(league_id)
        bootstrap = self.client.get_bootstrap()
        events = bootstrap.get("events", []) or []
        finished_gws = sorted(
            int(e["id"]) for e in events if e.get("id") and (e.get("finished") or e.get("data_checked"))
        )
        target_gws = finished_gws[-max(1, int(max_gws or 12)):] if finished_gws else []
        members = [r for r in results if int(r.get("entry", 0) or 0)]
        el_pos = {int(el["id"]): int(el.get("element_type") or 0) for el in (bootstrap.get("elements") or []) if el.get("id")}

        if not members or not target_gws:
            return {
                "league_id": league_id,
                "league_name": league.get("name", f"League #{league_id}"),
                "gws_scanned": [],
                "rows": [],
            }

        def fetch_live_gw(gw: int) -> dict[int, int]:
            try:
                raw = self.client.get_event_live(gw, finished=True) or {}
                return {
                    int(el["id"]): int((el.get("stats") or {}).get("total_points", 0) or 0)
                    for el in (raw.get("elements") or [])
                    if el.get("id")
                }
            except Exception:
                return {}

        with ThreadPoolExecutor(max_workers=8) as pool:
            live_by_gw = dict(zip(target_gws, pool.map(fetch_live_gw, target_gws)))

        tasks = [(int(m["entry"]), gw) for m in members for gw in target_gws]

        def fetch_pick_pair(pair: tuple[int, int]) -> tuple[tuple[int, int], dict[str, Any]]:
            eid, gw = pair
            try:
                return pair, self.client.get_entry_picks(eid, gw) or {}
            except Exception:
                return pair, {}

        with ThreadPoolExecutor(max_workers=8) as pool:
            picks_map = dict(pool.map(fetch_pick_pair, tasks))

        rows: list[dict[str, Any]] = []
        for m in members:
            eid = int(m["entry"])
            cap_base_sum = 0
            best_starter_sum = 0
            lineup_pts_left = 0
            best_bench_gw: int | None = None
            best_bench_pts = 0
            gws_ok = 0

            for gw in target_gws:
                pdata = picks_map.get((eid, gw)) or {}
                picks = pdata.get("picks") or []
                pts_map = live_by_gw.get(gw) or {}
                if not picks or not pts_map:
                    continue
                gws_ok += 1
                chip = pdata.get("active_chip")
                starters = [p for p in picks if int(p.get("multiplier", 0) or 0) > 0]
                bench = [p for p in picks if int(p.get("multiplier", 0) or 0) == 0]

                cap = next((p for p in starters if p.get("is_captain")), None)
                if starters:
                    best_st = max(pts_map.get(int(p.get("element", 0) or 0), 0) for p in starters)
                    best_starter_sum += max(0, best_st)
                    cap_id = int(cap.get("element", 0) or 0) if cap else 0
                    cap_base_sum += max(0, pts_map.get(cap_id, 0)) if cap_id else 0

                if chip != "bboost" and bench:
                    b_sum = sum(pts_map.get(int(p.get("element", 0) or 0), 0) for p in bench)
                    if b_sum > best_bench_pts:
                        best_bench_pts = b_sum
                        best_bench_gw = gw
                    min_starter_by_pos: dict[int, int] = {}
                    for sp in starters:
                        sid = int(sp.get("element", 0) or 0)
                        spos = el_pos.get(sid, 0)
                        spts = pts_map.get(sid, 0)
                        if spos and (spos not in min_starter_by_pos or spts < min_starter_by_pos[spos]):
                            min_starter_by_pos[spos] = spts
                    for bp in bench:
                        bid = int(bp.get("element", 0) or 0)
                        bpos = el_pos.get(bid, 0)
                        bpts = pts_map.get(bid, 0)
                        if bpos in min_starter_by_pos and bpts > min_starter_by_pos[bpos]:
                            lineup_pts_left += bpts - min_starter_by_pos[bpos]

            eff = round(max(0.0, min(100.0, 100.0 * cap_base_sum / max(1, best_starter_sum))), 1) if best_starter_sum > 0 else 0.0
            rows.append({
                "entry": eid,
                "entry_name": str(m.get("entry_name") or ""),
                "player_name": str(m.get("player_name") or ""),
                "rank": int(m.get("rank") or 0),
                "gws_scanned": gws_ok,
                "exact_captaincy_efficiency_pct": eff,
                "cap_pts_total": cap_base_sum,
                "best_possible_cap_pts": best_starter_sum,
                "cap_pts_left": max(0, best_starter_sum - cap_base_sum),
                "lineup_pts_left": lineup_pts_left,
                "best_bench_gw": best_bench_gw,
                "best_bench_pts": best_bench_pts,
            })

        rows.sort(key=lambda r: (-r["exact_captaincy_efficiency_pct"], r["cap_pts_left"], r["entry_name"].lower()))
        return {
            "league_id": league_id,
            "league_name": league.get("name", f"League #{league_id}"),
            "gws_scanned": target_gws,
            "rows": rows,
        }
