"""Team ratings, fixture indexing, FDR matrix, and DGW/BGW radar (verbatim)."""

from __future__ import annotations

import math
from collections import defaultdict
from typing import Any

from .constants import (
    ATK_MULT_MAX,
    ATK_MULT_MIN,
    DC_RHO,
    DC_TIME_DECAY_XI,
    GOAL_PRIOR_SHRINK,
    GOAL_SOURCE_WEIGHTS,
    MARKET_ODDS_BLEND,
    VENUE_BLEND,
)
from .dixon_coles import _clamp, dc_conceded_pmf, dixon_coles_summary
from .market_odds import _cs_prob_scale, _norm_club_name, parse_market_odds_map

def compute_team_ratings(
    bootstrap: dict[str, Any], fixtures: list[dict[str, Any]]
) -> dict[int, dict[str, Any]]:
    """Compute Attacking & Defensive ratings (home/away) for all 20 PL teams."""
    teams = bootstrap.get("teams", [])
    elements = bootstrap.get("elements", [])

    # Accumulate actual goals scored/conceded from completed fixtures
    stats: dict[int, dict[str, float]] = {
        int(t["id"]): {
            "h_played": 0.0,
            "a_played": 0.0,
            "h_gf": 0.0,
            "h_ga": 0.0,
            "a_gf": 0.0,
            "a_ga": 0.0,
        }
        for t in teams
    }

    total_h_goals = 0.0
    total_a_goals = 0.0
    total_matches = 0.0
    played_raw: dict[int, int] = defaultdict(int)

    def _ko_day(f: dict[str, Any]) -> float | None:
        from datetime import datetime

        kt = f.get("kickoff_time")
        if not kt:
            return None
        try:
            return datetime.fromisoformat(str(kt).replace("Z", "+00:00")).timestamp() / 86400.0
        except ValueError:
            return None

    done_days = [
        d for d in (_ko_day(f) for f in fixtures
                    if f.get("team_h_score") is not None and (f.get("finished") or f.get("finished_provisional")))
        if d is not None
    ]
    latest_day = max(done_days) if done_days else None

    for fx in fixtures:
        if fx.get("team_h_score") is None or fx.get("team_a_score") is None:
            continue
        if not (fx.get("finished") or fx.get("finished_provisional")):
            continue
        th = int(fx["team_h"])
        ta = int(fx["team_a"])
        day = _ko_day(fx)
        w = math.exp(-DC_TIME_DECAY_XI * max(0.0, latest_day - day)) if (latest_day is not None and day is not None) else 1.0
        gh = float(fx["team_h_score"])
        ga = float(fx["team_a_score"])
        played_raw[th] += 1
        played_raw[ta] += 1
        if th in stats:
            stats[th]["h_played"] += w
            stats[th]["h_gf"] += w * gh
            stats[th]["h_ga"] += w * ga
        if ta in stats:
            stats[ta]["a_played"] += w
            stats[ta]["a_gf"] += w * ga
            stats[ta]["a_ga"] += w * gh
        total_h_goals += w * gh
        total_a_goals += w * ga
        total_matches += w

    league_h_avg = (total_h_goals / total_matches) if total_matches > 0 else 1.48
    league_a_avg = (total_a_goals / total_matches) if total_matches > 0 else 1.22
    league_avg = (league_h_avg + league_a_avg) / 2.0

    # Aggregate team xG and xGC from players
    team_xg: dict[int, float] = defaultdict(float)
    team_xgc_max: dict[int, float] = defaultdict(float)
    for el in elements:
        tid = int(el["team"])
        team_xg[tid] += float(el.get("expected_goals", 0) or 0)
        if int(el.get("minutes", 0) or 0) >= 180:
            xgc = float(el.get("expected_goals_conceded", 0) or 0)
            if xgc > team_xgc_max[tid]:
                team_xgc_max[tid] = xgc

    ratings: dict[int, dict[str, Any]] = {}
    prior_weight = 4.0

    for t in teams:
        tid = int(t["id"])
        st = stats[tid]
        played = st["h_played"] + st["a_played"]

        # Prior from strength_overall_home / away (1-5 scale, center 3.0)
        s_home = float(t.get("strength_overall_home") or 3.0)
        s_away = float(t.get("strength_overall_away") or 3.0)
        prior_atk_h = league_h_avg * (1.0 + 0.14 * (s_home - 3.0))
        prior_atk_a = league_a_avg * (1.0 + 0.14 * (s_away - 3.0))
        prior_def_h = league_a_avg * (1.0 - 0.13 * (s_home - 3.0))
        prior_def_a = league_h_avg * (1.0 - 0.13 * (s_away - 3.0))

        # Blend empirical goals + team xG/xGC per match
        # season-total xG/xGC divide by the raw (unweighted) match count
        n_raw = played_raw.get(tid, 0)
        xg_pg = (team_xg[tid] / n_raw) if n_raw > 0 else league_avg
        xgc_pg = (team_xgc_max[tid] / n_raw) if n_raw > 0 else league_avg

        h_gf_rate = (
            (0.6 * st["h_gf"] + 0.4 * st["h_played"] * (xg_pg * (league_h_avg / league_avg)))
            + prior_weight * prior_atk_h
        ) / (st["h_played"] + prior_weight)
        a_gf_rate = (
            (0.6 * st["a_gf"] + 0.4 * st["a_played"] * (xg_pg * (league_a_avg / league_avg)))
            + prior_weight * prior_atk_a
        ) / (st["a_played"] + prior_weight)
        h_ga_rate = (
            (0.6 * st["h_ga"] + 0.4 * st["h_played"] * (xgc_pg * (league_a_avg / league_avg)))
            + prior_weight * prior_def_h
        ) / (st["h_played"] + prior_weight)
        a_ga_rate = (
            (0.6 * st["a_ga"] + 0.4 * st["a_played"] * (xgc_pg * (league_h_avg / league_avg)))
            + prior_weight * prior_def_a
        ) / (st["a_played"] + prior_weight)

        ratings[tid] = {
            "id": tid,
            "name": t["name"],
            "short_name": t["short_name"],
            "played": int(played),
            "atk_home": _clamp(h_gf_rate, 0.55, 2.85),
            "atk_away": _clamp(a_gf_rate, 0.45, 2.55),
            "def_home": _clamp(h_ga_rate, 0.45, 2.55),
            "def_away": _clamp(a_ga_rate, 0.55, 2.85),
            "league_h_avg": league_h_avg,
            "league_a_avg": league_a_avg,
            "league_avg": league_avg,
        }
    return ratings


def compute_team_recent_form(fixtures: list[dict[str, Any]]) -> dict[int, tuple[str, int]]:
    """Compute each team's last-5-match points and form tier ('hot', 'mid', 'cold')."""
    team_results: dict[int, list[tuple[int, int]]] = defaultdict(list)
    for fx in fixtures:
        if fx.get("team_h_score") is None or fx.get("team_a_score") is None:
            continue
        if not (fx.get("finished") or fx.get("finished_provisional")):
            continue
        ev = int(fx.get("event") or 0)
        th, ta = int(fx["team_h"]), int(fx["team_a"])
        gh, ga = int(fx["team_h_score"]), int(fx["team_a_score"])
        if gh > ga:
            team_results[th].append((ev, 3))
            team_results[ta].append((ev, 0))
        elif gh < ga:
            team_results[th].append((ev, 0))
            team_results[ta].append((ev, 3))
        else:
            team_results[th].append((ev, 1))
            team_results[ta].append((ev, 1))

    form_map: dict[int, tuple[str, int]] = {}
    for tid, res_list in team_results.items():
        res_list.sort(key=lambda x: x[0])
        last5 = [pts for _, pts in res_list[-5:]]
        wdl3 = "".join("W" if p == 3 else "D" if p == 1 else "L" for _, p in res_list[-3:])
        total_pts = sum(last5)
        if total_pts >= 10:
            tier = "hot"
        elif total_pts >= 6:
            tier = "mid"
        else:
            tier = "cold"
        form_map[tid] = (tier, total_pts, wdl3)
    return form_map


def index_fixtures_by_team_gw(
    fixtures: list[dict[str, Any]],
    ratings: dict[int, dict[str, Any]],
    team_goal_bias: dict[int, float] | None = None,
    clubelo_map: dict[str, float] | None = None,
    market_odds: list[dict[str, Any]] | None = None,
    source_weights: tuple[float, float, float] | None = None,
    prior_shrink: float | None = None,
    rho: float | None = None,
) -> dict[int, dict[int, list[dict[str, Any]]]]:
    """Map team_id -> gw -> list of enriched fixture dicts (FPL 30%, League Prior 70%; CS & W/D/L from Dixon-Coles)."""
    by_team_gw: dict[int, dict[int, list[dict[str, Any]]]] = defaultdict(lambda: defaultdict(list))
    bias_map = team_goal_bias or {}
    elo_data = clubelo_map or {}
    w_fpl, w_elo, w_mkt = source_weights or GOAL_SOURCE_WEIGHTS
    shrink = GOAL_PRIOR_SHRINK if prior_shrink is None else prior_shrink
    dc_rho = DC_RHO if rho is None else rho
    fallback_totals: dict[tuple[str, str], float] = {}
    if market_odds:
        for _fx in fixtures:
            if _fx.get("event") is None:
                continue
            _rh = ratings.get(int(_fx["team_h"]))
            _ra = ratings.get(int(_fx["team_a"]))
            if not _rh or not _ra:
                continue
            _fpl_gh = _clamp((_rh["atk_home"] * _ra["def_away"]) / max(0.8, _rh["league_h_avg"]), 0.40, 3.20)
            _fpl_ga = _clamp((_ra["atk_away"] * _rh["def_home"]) / max(0.8, _rh["league_a_avg"]), 0.35, 2.90)
            fallback_totals[(_norm_club_name(_rh["name"]), _norm_club_name(_ra["name"]))] = _fpl_gh + _fpl_ga
    odds_map = parse_market_odds_map(market_odds, rho=dc_rho, fallback_totals=fallback_totals)

    def _match_elo(team_name: str, short_name: str) -> float | None:
        if not elo_data:
            return None
        tn = team_name.lower().replace("'", "")
        if tn in elo_data:
            return elo_data[tn]
        aliases = {
            "man utd": "man united",
            "nottm forest": "forest",
            "spurs": "tottenham",
            "wolves": "wolverhampton",
        }
        if tn in aliases and aliases[tn] in elo_data:
            return elo_data[aliases[tn]]
        for k, v in elo_data.items():
            if tn in k or k in tn or short_name.lower() == k[:3]:
                return v
        return None

    for fx in fixtures:
        ev = fx.get("event")
        if ev is None:
            continue
        gw = int(ev)
        th = int(fx["team_h"])
        ta = int(fx["team_a"])
        rh = ratings.get(th)
        ra = ratings.get(ta)
        if not rh or not ra:
            continue

        l_avg = rh["league_avg"]
        # Source 1 (40%): FPL Official empirical goals + xG/xGC model
        fpl_gh = _clamp((rh["atk_home"] * ra["def_away"]) / max(0.8, rh["league_h_avg"]), 0.40, 3.20)
        fpl_ga = _clamp((ra["atk_away"] * rh["def_home"]) / max(0.8, rh["league_a_avg"]), 0.35, 2.90)

        # Source 2 (30%): ClubElo rating implied goals (fallback to FPL if unavailable)
        elo_h = _match_elo(rh["name"], rh["short_name"])
        elo_a = _match_elo(ra["name"], ra["short_name"])
        if elo_h is not None and elo_a is not None:
            elo_diff = (elo_h + 65.0 - elo_a) / 400.0  # +65 home advantage
            elo_gh = _clamp(rh["league_h_avg"] * (10 ** (elo_diff * 0.45)), 0.45, 3.10)
            elo_ga = _clamp(rh["league_a_avg"] * (10 ** (-elo_diff * 0.45)), 0.35, 2.80)
        else:
            elo_gh, elo_ga = fpl_gh, fpl_ga

        # Source 3: Market Odds (if ODDS_API_KEY active and fixture matched) or League Poisson Prior
        mkt_pair = odds_map.get((_norm_club_name(rh["name"]), _norm_club_name(ra["name"])))
        if mkt_pair is not None:
            mkt_gh, mkt_ga = mkt_pair
            base_gh = (1.0 - MARKET_ODDS_BLEND) * fpl_gh + MARKET_ODDS_BLEND * mkt_gh
            base_ga = (1.0 - MARKET_ODDS_BLEND) * fpl_ga + MARKET_ODDS_BLEND * mkt_ga
            odds_source = "market"
        else:
            mkt_gh = 0.5 * fpl_gh + 0.5 * rh["league_h_avg"]
            mkt_ga = 0.5 * fpl_ga + 0.5 * rh["league_a_avg"]
            base_gh = w_fpl * fpl_gh + w_elo * elo_gh + w_mkt * mkt_gh
            base_ga = w_fpl * fpl_ga + w_elo * elo_ga + w_mkt * mkt_ga
            odds_source = "fpl"
        base_gh = (1.0 - shrink) * base_gh + shrink * rh["league_h_avg"]
        base_ga = (1.0 - shrink) * base_ga + shrink * rh["league_a_avg"]
        exp_gh = _clamp(base_gh + float(bias_map.get(th, 0.0)), 0.20, 4.80)
        exp_ga = _clamp(base_ga + float(bias_map.get(ta, 0.0)), 0.20, 4.80)

        # Attacking FDR (1-5, lower = easier for our attackers to score)
        atk_fdr_h = round(_clamp(3.0 - (exp_gh - l_avg) * 2.1, 1.0, 5.0), 2)
        atk_fdr_a = round(_clamp(3.0 - (exp_ga - l_avg) * 2.1, 1.0, 5.0), 2)

        # Defensive FDR (1-5, lower = easier for our defenders to keep clean sheet)
        def_fdr_h = round(_clamp(3.0 + (exp_ga - l_avg) * 2.2, 1.0, 5.0), 2)
        def_fdr_a = round(_clamp(3.0 + (exp_gh - l_avg) * 2.2, 1.0, 5.0), 2)

        ovr_fdr_h = int(fx.get("team_h_difficulty") or round((atk_fdr_h + def_fdr_h) / 2))
        ovr_fdr_a = int(fx.get("team_a_difficulty") or round((atk_fdr_a + def_fdr_a) / 2))

        dc = dixon_coles_summary(exp_gh, exp_ga, dc_rho)
        by_team_gw[th][gw].append(
            {
                "fixture_id": fx["id"],
                "gw": gw,
                "opponent_id": ta,
                "opponent_short": ra["short_name"],
                "opponent_name": ra["name"],
                "is_home": True,
                "label": f"{ra['short_name']} (H)",
                "exp_goals_for": round(exp_gh, 2),
                "exp_goals_against": round(exp_ga, 2),
                "cs_prob": round(dc["home_cs"], 3),
                "win_prob": round(dc["home_win"], 3),
                "draw_prob": round(dc["draw"], 3),
                "loss_prob": round(dc["away_win"], 3),
                "attacking_fdr": atk_fdr_h,
                "defensive_fdr": def_fdr_h,
                "official_fdr": ovr_fdr_h,
                "overall_fdr": round((atk_fdr_h + def_fdr_h) / 2, 2),
                "odds_source": odds_source,
            }
        )
        by_team_gw[ta][gw].append(
            {
                "fixture_id": fx["id"],
                "gw": gw,
                "opponent_id": th,
                "opponent_short": rh["short_name"],
                "opponent_name": rh["name"],
                "is_home": False,
                "label": f"{rh['short_name']} (A)",
                "exp_goals_for": round(exp_ga, 2),
                "exp_goals_against": round(exp_gh, 2),
                "cs_prob": round(dc["away_cs"], 3),
                "win_prob": round(dc["away_win"], 3),
                "draw_prob": round(dc["draw"], 3),
                "loss_prob": round(dc["home_win"], 3),
                "attacking_fdr": atk_fdr_a,
                "defensive_fdr": def_fdr_a,
                "official_fdr": ovr_fdr_a,
                "overall_fdr": round((atk_fdr_a + def_fdr_a) / 2, 2),
                "odds_source": odds_source,
            }
        )

    return by_team_gw


def get_fixture_matrix(
    bootstrap: dict[str, Any],
    fixtures: list[dict[str, Any]],
    next_gw: int,
    horizon: int = 6,
    market_odds: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Build 20-team fixture matrix across [next_gw .. next_gw + horizon - 1]."""
    ratings = compute_team_ratings(bootstrap, fixtures)
    by_team_gw = index_fixtures_by_team_gw(fixtures, ratings, market_odds=market_odds)
    gw_list = [gw for gw in range(next_gw, min(39, next_gw + horizon))]

    rows = []
    for t in bootstrap.get("teams", []):
        tid = int(t["id"])
        cells = []
        atk_scores = []
        def_scores = []
        ovr_scores = []
        dgw_count = 0
        bgw_count = 0

        for gw in gw_list:
            fxs = by_team_gw[tid].get(gw, [])
            if not fxs:
                bgw_count += 1
                cells.append(
                    {
                        "gw": gw,
                        "is_blank": True,
                        "is_double": False,
                        "fixtures": [],
                        "label": "BLANK",
                        "attacking_fdr": 5.0,
                        "defensive_fdr": 5.0,
                        "overall_fdr": 5.0,
                    }
                )
                atk_scores.append(5.0)
                def_scores.append(5.0)
                ovr_scores.append(5.0)
            else:
                if len(fxs) > 1:
                    dgw_count += 1
                # In DGW, effective difficulty per GW is easier for attacking/overall ceiling
                atk_avg = sum(f["attacking_fdr"] for f in fxs) / len(fxs)
                def_avg = sum(f["defensive_fdr"] for f in fxs) / len(fxs)
                ovr_avg = sum(f["overall_fdr"] for f in fxs) / len(fxs)
                if len(fxs) > 1:
                    atk_avg = max(1.0, atk_avg - 0.8)
                    def_avg = max(1.0, def_avg - 0.6)
                    ovr_avg = max(1.0, ovr_avg - 0.7)

                cells.append(
                    {
                        "gw": gw,
                        "is_blank": False,
                        "is_double": len(fxs) > 1,
                        "fixtures": fxs,
                        "label": " + ".join(f["label"] for f in fxs),
                        "attacking_fdr": round(atk_avg, 2),
                        "defensive_fdr": round(def_avg, 2),
                        "overall_fdr": round(ovr_avg, 2),
                    }
                )
                atk_scores.append(atk_avg)
                def_scores.append(def_avg)
                ovr_scores.append(ovr_avg)

        rows.append(
            {
                "team_id": tid,
                "name": t["name"],
                "short_name": t["short_name"],
                "cells": cells,
                "avg_attacking_fdr": round(sum(atk_scores) / max(1, len(atk_scores)), 2),
                "avg_defensive_fdr": round(sum(def_scores) / max(1, len(def_scores)), 2),
                "avg_overall_fdr": round(sum(ovr_scores) / max(1, len(ovr_scores)), 2),
                "dgw_count": dgw_count,
                "bgw_count": bgw_count,
                "atk_rating": round((ratings[tid]["atk_home"] + ratings[tid]["atk_away"]) / 2, 2),
                "def_rating": round((ratings[tid]["def_home"] + ratings[tid]["def_away"]) / 2, 2),
            }
        )

    rows.sort(key=lambda r: r["avg_overall_fdr"])

    # Solio-style next-GW Market Odds & CS% Board (zero extra computation)
    teams_by_id = {int(t["id"]): t for t in bootstrap.get("teams", [])}
    seen_board: set[int] = set()
    next_gw_board: list[dict[str, Any]] = []
    for tid in sorted(by_team_gw.keys()):
        for f in by_team_gw[tid].get(next_gw, []):
            fid = int(f.get("fixture_id", 0) or 0)
            if not f.get("is_home") or (fid and fid in seen_board):
                continue
            if fid:
                seen_board.add(fid)
            opp_id = int(f.get("opponent_id", 0) or 0)
            th_info = teams_by_id.get(tid, {})
            ta_info = teams_by_id.get(opp_id, {})
            gf = float(f.get("exp_goals_for", 0.0) or 0.0)
            ga = float(f.get("exp_goals_against", 0.0) or 0.0)
            scale = _cs_prob_scale(f)
            cs_h = dc_conceded_pmf(gf, ga, DC_RHO)[0] * scale * 100.0
            cs_a = dc_conceded_pmf(ga, gf, DC_RHO)[0] * scale * 100.0
            next_gw_board.append(
                {
                    "gw": next_gw,
                    "fixture_id": fid,
                    "home_short": th_info.get("short_name", str(tid)),
                    "home_name": th_info.get("name", ""),
                    "away_short": ta_info.get("short_name", f.get("opponent_short", str(opp_id))),
                    "away_name": ta_info.get("name", f.get("opponent_name", "")),
                    "home_goals": round(gf, 2),
                    "away_goals": round(ga, 2),
                    "home_cs_pct": round(cs_h, 0),
                    "away_cs_pct": round(cs_a, 0),
                    "odds_source": f.get("odds_source", "fpl"),
                }
            )
    next_gw_board.sort(key=lambda r: (r["odds_source"] != "market", -(r["home_goals"] - r["away_goals"])))

    return {
        "gws": gw_list,
        "teams": rows,
        "next_gw_board": next_gw_board,
    }


def build_dgw_bgw_radar(
    bootstrap: dict[str, Any],
    fixtures: list[dict[str, Any]],
    start_gw: int,
    horizon: int = 12,
) -> dict[str, Any]:
    """Detect upcoming Double GWs, Blank GWs, postponed TBD matches, and chip windows."""
    start = max(1, min(38, int(start_gw or 1)))
    end = min(39, start + max(1, int(horizon or 12)))
    teams_by_id = {
        int(t["id"]): {
            "id": int(t["id"]),
            "short": str(t.get("short_name") or ""),
            "name": str(t.get("name") or ""),
        }
        for t in (bootstrap.get("teams") or [])
        if t.get("id")
    }
    team_ids = sorted(teams_by_id.keys())

    gw_team_counts: dict[int, dict[int, int]] = {gw: {tid: 0 for tid in team_ids} for gw in range(start, end)}
    unscheduled: list[dict[str, Any]] = []
    tbd_counts: dict[int, int] = {}

    for fx in (fixtures or []):
        ev = fx.get("event")
        th = int(fx.get("team_h", 0) or 0)
        ta = int(fx.get("team_a", 0) or 0)
        if ev is None:
            if not fx.get("finished"):
                unscheduled.append({
                    "home_id": th,
                    "away_id": ta,
                    "home_short": (teams_by_id.get(th) or {}).get("short", str(th)),
                    "away_short": (teams_by_id.get(ta) or {}).get("short", str(ta)),
                })
                if th:
                    tbd_counts[th] = tbd_counts.get(th, 0) + 1
                if ta:
                    tbd_counts[ta] = tbd_counts.get(ta, 0) + 1
            continue
        gw_i = int(ev)
        if gw_i in gw_team_counts:
            if th in gw_team_counts[gw_i]:
                gw_team_counts[gw_i][th] += 1
            if ta in gw_team_counts[gw_i]:
                gw_team_counts[gw_i][ta] += 1

    gw_cards: list[dict[str, Any]] = []
    chip_map: dict[int, list[str]] = {gw: [] for gw in range(start, end)}
    for gw in range(start, end):
        counts = gw_team_counts[gw]
        double_teams = [
            {**teams_by_id[tid], "count": c}
            for tid, c in sorted(counts.items(), key=lambda x: (-x[1], teams_by_id[x[0]]["short"]))
            if c >= 2
        ]
        blank_teams = [
            dict(teams_by_id[tid])
            for tid, c in sorted(counts.items(), key=lambda x: teams_by_id[x[0]]["short"])
            if c == 0
        ]
        if len(double_teams) >= 2:
            for ch in ("BB", "TC"):
                if ch not in chip_map[gw]:
                    chip_map[gw].append(ch)
            if gw - 1 >= start and "WC" not in chip_map[gw - 1]:
                chip_map[gw - 1].append("WC")
        if len(blank_teams) >= 4 and "FH" not in chip_map[gw]:
            chip_map[gw].append("FH")
        gw_cards.append({
            "gw": gw,
            "double_teams": double_teams,
            "blank_teams": blank_teams,
            "double_count": len(double_teams),
            "blank_count": len(blank_teams),
            "recommended_chips": chip_map[gw],
        })

    return {
        "start_gw": start,
        "horizon": end - start,
        "gws": gw_cards,
        "unscheduled_count": len(unscheduled),
        "unscheduled_fixtures": unscheduled[:15],
        "tbd_team_counts": {str(k): v for k, v in tbd_counts.items()},
    }

