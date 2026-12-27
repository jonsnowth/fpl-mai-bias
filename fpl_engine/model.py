"""Analytical engine: Team Attack/Defence FDR ratings, Rolling 5-GW stats, and Multi-GW xPts model."""

from __future__ import annotations

import math
from collections import defaultdict
from typing import Any

GOAL_PTS = {1: 6.0, 2: 6.0, 3: 5.0, 4: 4.0}
CS_PTS = {1: 4.0, 2: 4.0, 3: 1.0, 4: 0.0}
POS_XG_PRIOR = {1: 0.0, 2: 0.05, 3: 0.16, 4: 0.38}
POS_XA_PRIOR = {1: 0.0, 2: 0.06, 3: 0.13, 4: 0.10}
POS_YC_RATE = {1: 0.04, 2: 0.17, 3: 0.15, 4: 0.09}
XG_SHRINK_MINS = 270.0
PREV_MINS_CREDIT = 0.50
POS_NAMES = {1: "GK", 2: "DEF", 3: "MID", 4: "FWD"}


def _poisson_pmf(lam: float, k: int) -> float:
    if lam <= 0:
        return 1.0 if k == 0 else 0.0
    return math.exp(-lam) * (lam ** k) / math.factorial(k)


# Dixon-Coles low-score correlation (rho < 0 lifts 0-0 / 1-1, trims 1-0 / 0-1)
DC_RHO = -0.06
DC_MAX_GOALS = 8
# Exponential time decay for team strength from results: w = exp(-xi * days_ago)
DC_TIME_DECAY_XI = 0.006
# Pre-match goal sources (FPL, ClubElo, league prior) and shrink toward league average.
# Tuned by scripts/backtest_goal_model.py (walk-forward, GW4-14 2026-27): ClubElo dropped (API unreliable).
GOAL_SOURCE_WEIGHTS = (0.55, 0.0, 0.45)
MARKET_ODDS_BLEND = 0.65  # Blend sharp market implied goals (65% Market + 35% FPL) when odds are available

_CLUB_ALIAS_MAP: dict[str, str] = {
    "arsenal": "arsenal",
    "astonvilla": "astonvilla",
    "afcbournemouth": "bournemouth",
    "bournemouth": "bournemouth",
    "brentford": "brentford",
    "brighton": "brighton",
    "brightonandhovealbion": "brighton",
    "brightonhovealbion": "brighton",
    "burnley": "burnley",
    "chelsea": "chelsea",
    "coventry": "coventry",
    "coventrycity": "coventry",
    "crystalpalace": "crystalpalace",
    "everton": "everton",
    "fulham": "fulham",
    "hull": "hull",
    "hullcity": "hull",
    "ipswich": "ipswich",
    "ipswichtown": "ipswich",
    "leeds": "leeds",
    "leedsunited": "leeds",
    "leicester": "leicester",
    "leicestercity": "leicester",
    "liverpool": "liverpool",
    "mancity": "mancity",
    "manchestercity": "mancity",
    "manutd": "manutd",
    "manchesterunited": "manutd",
    "newcastle": "newcastle",
    "newcastleunited": "newcastle",
    "nottmforest": "nottmforest",
    "nottinghamforest": "nottmforest",
    "southampton": "southampton",
    "spurs": "spurs",
    "tottenham": "spurs",
    "tottenhamhotspur": "spurs",
    "sunderland": "sunderland",
    "westham": "westham",
    "westhamunited": "westham",
    "wolves": "wolves",
    "wolverhampton": "wolves",
    "wolverhamptonwanderers": "wolves",
}

_SHARP_BOOKMAKER_ORDER = ("pinnacle", "betfair_ex_eu", "marathonbet", "matchbook")


def _norm_club_name(name: str) -> str:
    key = "".join(ch for ch in str(name or "").lower() if ch.isalnum())
    return _CLUB_ALIAS_MAP.get(key, key)


def _poisson_over_prob(lam_tot: float, line: float) -> float:
    """P(Poisson(lam_tot) > line)."""
    if lam_tot <= 0:
        return 0.0
    k_max = int(math.floor(line))
    cdf = 0.0
    term = math.exp(-lam_tot)
    for k in range(k_max + 1):
        if k > 0:
            term *= lam_tot / k
        cdf += term
    return max(0.0, min(1.0, 1.0 - cdf))


def _invert_odds_to_goals(
    p_h: float,
    p_d: float,
    p_a: float,
    p_over: float | None = None,
    line: float = 2.5,
    rho: float = -0.06,
    fallback_tot: float = 2.75,
) -> tuple[float, float]:
    """Invert devigged 1X2 (+ optional Totals) probabilities into implied (home_goals, away_goals)."""
    if p_over is not None and 0.02 < p_over < 0.98:
        lo_t, hi_t = 0.6, 6.5
        for _ in range(28):
            mid = 0.5 * (lo_t + hi_t)
            if _poisson_over_prob(mid, line) < p_over:
                lo_t = mid
            else:
                hi_t = mid
        lam_tot = 0.5 * (lo_t + hi_t)
    else:
        lam_tot = fallback_tot

    # 1D golden/grid refinement on home share s = gh / lam_tot
    best_s = 0.5
    best_err = float("inf")
    for i in range(77):  # 0.12 .. 0.88 step 0.01
        s = 0.12 + i * 0.01
        dc = dixon_coles_summary(lam_tot * s, lam_tot * (1.0 - s), rho)
        err = (dc["home_win"] - p_h) ** 2 + (dc["away_win"] - p_a) ** 2 + 0.5 * (dc["draw"] - p_d) ** 2
        if err < best_err:
            best_err = err
            best_s = s
    # Fine refinement around best_s
    lo_s, hi_s = max(0.08, best_s - 0.015), min(0.92, best_s + 0.015)
    for i in range(31):
        s = lo_s + (hi_s - lo_s) * (i / 30.0)
        dc = dixon_coles_summary(lam_tot * s, lam_tot * (1.0 - s), rho)
        err = (dc["home_win"] - p_h) ** 2 + (dc["away_win"] - p_a) ** 2 + 0.5 * (dc["draw"] - p_d) ** 2
        if err < best_err:
            best_err = err
            best_s = s

    gh = _clamp(lam_tot * best_s, 0.35, 4.20)
    ga = _clamp(lam_tot * (1.0 - best_s), 0.35, 4.20)
    return round(gh, 3), round(ga, 3)


def _devig_power(prices: list[float]) -> list[float]:
    """Remove bookmaker overround using the Power method: solve sum((1/O_i)^k) = 1.

    Reduces favourite-longshot bias compared to proportional normalization.
    Falls back to proportional normalization if the book has no overround (sum <= 1).
    """
    raw = [1.0 / float(p) for p in prices if float(p) > 1.0]
    if not raw:
        return []
    tot = sum(raw)
    if tot <= 1.0 + 1e-9:
        return [r / tot for r in raw] if tot > 0 else []
    lo, hi = 1.0, 5.0
    for _ in range(32):
        mid = 0.5 * (lo + hi)
        if sum(r ** mid for r in raw) > 1.0:
            lo = mid
        else:
            hi = mid
    k = 0.5 * (lo + hi)
    adj = [r ** k for r in raw]
    s = sum(adj)
    return [a / s for a in adj] if s > 0 else [r / tot for r in raw]


def _cs_prob_scale(fx: dict[str, Any] | None) -> float:
    """Apply less CS discounting when sharp market odds are blended into goal expectations."""
    if fx and fx.get("odds_source") == "market":
        return CS_PROB_SCALE_MARKET
    return CS_PROB_SCALE


def parse_market_odds_map(
    market_odds: list[dict[str, Any]] | None,
    rho: float | None = None,
    fallback_totals: dict[tuple[str, str], float] | None = None,
) -> dict[tuple[str, str], tuple[float, float]]:
    """Parse The Odds API EPL response into {(norm_home, norm_away): (exp_gh, exp_ga)}."""
    if not market_odds:
        return {}
    dc_rho = DC_RHO if rho is None else rho
    out: dict[tuple[str, str], tuple[float, float]] = {}

    for ev in market_odds:
        if not isinstance(ev, dict):
            continue
        home_raw = ev.get("home_team")
        away_raw = ev.get("away_team")
        if not home_raw or not away_raw:
            continue
        bookmakers = ev.get("bookmakers") or []
        if not bookmakers:
            continue

        # Prefer sharp bookmaker (Pinnacle -> Betfair Exchange -> Marathonbet -> Matchbook), else average
        by_key = {str(b.get("key") or "").lower(): b for b in bookmakers if isinstance(b, dict)}
        chosen_books = []
        for sk in _SHARP_BOOKMAKER_ORDER:
            if sk in by_key:
                chosen_books = [by_key[sk]]
                break
        if not chosen_books:
            chosen_books = [b for b in bookmakers if isinstance(b, dict)]

        h2h_probs: list[tuple[float, float, float]] = []
        over_probs: list[tuple[float, float]] = []

        for bk in chosen_books:
            mkts = {str(m.get("key") or "").lower(): m for m in (bk.get("markets") or []) if isinstance(m, dict)}
            h2h = mkts.get("h2h")
            if h2h:
                oc = {str(o.get("name") or ""): float(o.get("price") or 0) for o in (h2h.get("outcomes") or []) if float(o.get("price") or 0) > 1.0}
                oh = oc.get(str(home_raw))
                oa = oc.get(str(away_raw))
                od = oc.get("Draw")
                if oh and oa and od:
                    probs = _devig_power([oh, od, oa])
                    if len(probs) == 3:
                        h2h_probs.append((probs[0], probs[1], probs[2]))

            totals = mkts.get("totals")
            if totals:
                by_pt: dict[float, dict[str, float]] = {}
                for o in totals.get("outcomes") or []:
                    pt = o.get("point")
                    price = float(o.get("price") or 0)
                    nm = str(o.get("name") or "").lower()
                    if pt is None or price <= 1.0 or nm not in ("over", "under"):
                        continue
                    by_pt.setdefault(float(pt), {})[nm] = price
                if by_pt:
                    best_pt = min(by_pt.keys(), key=lambda x: abs(x - 2.5))
                    pair = by_pt[best_pt]
                    if "over" in pair and "under" in pair:
                        probs_ou = _devig_power([pair["over"], pair["under"]])
                        if len(probs_ou) == 2:
                            over_probs.append((best_pt, probs_ou[0]))

        if not h2h_probs:
            continue
        p_h = sum(x[0] for x in h2h_probs) / len(h2h_probs)
        p_d = sum(x[1] for x in h2h_probs) / len(h2h_probs)
        p_a = sum(x[2] for x in h2h_probs) / len(h2h_probs)
        if over_probs:
            line = over_probs[0][0]
            same_line = [x[1] for x in over_probs if abs(x[0] - line) < 1e-6]
            p_over = sum(same_line) / len(same_line)
        else:
            line, p_over = 2.5, None

        pair_key = (_norm_club_name(home_raw), _norm_club_name(away_raw))
        fb_tot = float((fallback_totals or {}).get(pair_key, 2.75))
        out[pair_key] = _invert_odds_to_goals(
            p_h, p_d, p_a, p_over=p_over, line=line, rho=dc_rho, fallback_tot=fb_tot
        )
    return out
# Opponent attack multiplier bounds (expected goals for / league average) and the share of
# home/away-specific form blended into overall form. Tuned by scripts/backtest_players.py.
ATK_MULT_MIN = 0.75
ATK_MULT_MAX = 1.35
VENUE_BLEND = 0.05
GOAL_PRIOR_SHRINK = 0.0


def _dc_tau(x: int, y: int, lam: float, mu: float, rho: float) -> float:
    if x == 0 and y == 0:
        return 1.0 - lam * mu * rho
    if x == 0 and y == 1:
        return 1.0 + lam * rho
    if x == 1 and y == 0:
        return 1.0 + mu * rho
    if x == 1 and y == 1:
        return 1.0 - rho
    return 1.0


def dixon_coles_matrix(lam: float, mu: float, rho: float = DC_RHO, max_goals: int = DC_MAX_GOALS) -> list[list[float]]:
    """P(home=x, away=y) for x,y in 0..max_goals, Dixon-Coles adjusted and renormalised to sum to 1."""
    lam, mu = max(0.0, lam), max(0.0, mu)
    rho = _clamp(rho, -0.15, 0.0)
    ph = [_poisson_pmf(lam, k) for k in range(max_goals + 1)]
    pa = [_poisson_pmf(mu, k) for k in range(max_goals + 1)]
    m = [[max(0.0, ph[x] * pa[y] * _dc_tau(x, y, lam, mu, rho)) for y in range(max_goals + 1)] for x in range(max_goals + 1)]
    total = sum(map(sum, m)) or 1.0
    return [[v / total for v in row] for row in m]


def dixon_coles_summary(lam: float, mu: float, rho: float = DC_RHO) -> dict[str, float]:
    """Home/away clean sheet, W/D/L and expected goals (with conceded pmf) from the DC matrix."""
    m = dixon_coles_matrix(lam, mu, rho)
    n = len(m)
    return {
        "home_cs": sum(m[x][0] for x in range(n)),
        "away_cs": sum(m[0][y] for y in range(n)),
        "home_win": sum(m[x][y] for x in range(n) for y in range(n) if x > y),
        "draw": sum(m[k][k] for k in range(n)),
        "away_win": sum(m[x][y] for x in range(n) for y in range(n) if x < y),
        "home_xg": sum(x * m[x][y] for x in range(n) for y in range(n)),
        "away_xg": sum(y * m[x][y] for x in range(n) for y in range(n)),
    }


def dc_conceded_pmf(exp_gf: float, exp_ga: float, rho: float = DC_RHO) -> list[float]:
    """Distribution of goals conceded by the team expecting exp_gf for / exp_ga against (DC adjusted)."""
    m = dixon_coles_matrix(exp_gf, exp_ga, rho)
    return [sum(m[x][y] for x in range(len(m))) for y in range(len(m))]


def _clamp(val: float, lo: float, hi: float) -> float:
    return max(lo, min(hi, val))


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


def _form_window_index(
    el: dict[str, Any],
    completed: list[dict[str, Any]],
    l5: list[dict[str, Any]],
    l1: list[dict[str, Any]],
    l3: list[dict[str, Any]],
    l10: list[dict[str, Any]],
    prev: dict[str, Any] | None,
) -> dict[str, float]:
    """Each form window's real output relative to the player's season average (1.0 = same).

    Signal = 60% xGI/90 + 40% FPL points/90 (DEF 25/75, GK points only), each as a ratio to the season rate. The ratio
    is shrunk toward 1.0 by sample size (minutes / (minutes + 90)) so one match can't swing
    it wildly, and clamped to 0.4-2.0. These drive the model-weight form adjustment: giving
    more weight to a window where the player did badly now lowers his xPts.
    """
    season_mins = float(el.get("minutes", 0) or 0)
    if season_mins < 90:
        return {}
    season_xgi90 = max(0.08, float(el.get("expected_goal_involvements_per_90", 0) or 0))
    season_pts90 = max(1.0, float(el.get("total_points", 0) or 0) * 90.0 / season_mins)
    # Defenders/keepers barely register xGI, so their signal leans on points
    w_xgi = {1: 0.0, 2: 0.25}.get(int(el.get("element_type", 3) or 3), 0.6)

    def ratio(mins: float, xgi: float, pts: float) -> float:
        if mins < 45:
            return 1.0
        raw = w_xgi * ((xgi * 90.0 / mins) / season_xgi90) + (1.0 - w_xgi) * ((pts * 90.0 / mins) / season_pts90)
        raw = _clamp(raw, 0.4, 2.0)
        shrink = mins / (mins + 90.0)
        return round(1.0 + (raw - 1.0) * shrink, 3)

    def from_matches(ms: list[dict[str, Any]]) -> float:
        return ratio(
            sum(float(h.get("minutes", 0) or 0) for h in ms),
            sum(float(h.get("expected_goal_involvements", 0) or 0) for h in ms),
            sum(float(h.get("total_points", 0) or 0) for h in ms),
        )

    home = [h for h in completed if h.get("was_home")][-5:]
    away = [h for h in completed if not h.get("was_home")][-5:]
    out = {
        "home": from_matches(home),
        "away": from_matches(away),
        "l1": from_matches(l1),
        "l3": from_matches(l3),
        "l5": from_matches(l5),
        "l10": from_matches(l10),
        "season": 1.0,
    }
    if prev:
        p_mins = float(prev.get("minutes", 0) or 0)
        p_xgi = float(prev.get("expected_goals", 0) or 0) + float(prev.get("expected_assists", 0) or 0)
        out["prev_max"] = ratio(p_mins, p_xgi, float(prev.get("total_points", 0) or 0))
    else:
        out["prev_max"] = 1.0
    return out


def _is_completed_history_row(
    h: dict[str, Any], fixtures_by_id: dict[int, dict[str, Any]] | None = None
) -> bool:
    """Return False for unplayed/in-progress fixture rows that FPL API pre-populates during a live GW."""
    if not h.get("kickoff_time"):
        return False
    if "team_h_score" in h and (h.get("team_h_score") is None or h.get("team_a_score") is None):
        return False
    if fixtures_by_id:
        fx = fixtures_by_id.get(int(h.get("fixture", 0) or 0))
        if fx is not None and not (fx.get("finished") or fx.get("finished_provisional")):
            return False
    return True


def compute_rolling_stats(
    el: dict[str, Any], summary: dict[str, Any] | None = None
) -> dict[str, Any]:
    """Compute last-5-match rolling per-90 stats blended with season baseline."""
    season_mins = float(el.get("minutes", 0) or 0)
    season_xg90 = float(el.get("expected_goals_per_90", 0) or 0)
    season_xa90 = float(el.get("expected_assists_per_90", 0) or 0)
    season_xgi90 = float(el.get("expected_goal_involvements_per_90", 0) or (season_xg90 + season_xa90))
    season_defcon90 = float(el.get("defensive_contribution_per_90", 0) or 0)
    season_saves90 = float(el.get("saves_per_90", 0) or 0)
    season_starts = float(el.get("starts", 0) or 0)
    season_bps90 = (float(el.get("bps", 0) or 0) * 90.0 / season_mins) if season_mins >= 90 else 10.0

    # Estimate season appearances played by player's team
    history = (summary or {}).get("history", [])
    history_past = (summary or {}).get("history_past", [])
    prev_mins = float(history_past[-1].get("minutes", 0) or 0) if history_past else 0.0
    completed_hist = [h for h in history if _is_completed_history_row(h)]
    hist_yc = sum(float(h.get("yellow_cards", 0) or 0) for h in completed_hist)
    hist_mins_yc = sum(float(h.get("minutes", 0) or 0) for h in completed_hist)
    prev_yc = float(history_past[-1].get("yellow_cards", 0) or 0) if history_past else 0.0
    recent = completed_hist[-5:]
    last1 = completed_hist[-1:]
    last3 = completed_hist[-3:]
    last10 = completed_hist[-10:]
    last3_xg = round(sum(float(h.get("expected_goals", 0) or 0) for h in last3), 2)
    last3_xgi = round(sum(float(h.get("expected_goal_involvements", 0) or 0) for h in last3), 2)

    def _window_rates(matches: list[dict[str, Any]]) -> tuple[float, float, float, float, float, float]:
        if not matches:
            return 0.0, season_xg90, season_xa90, season_defcon90, season_saves90, season_bps90
        w_mins = sum(float(h.get("minutes", 0) or 0) for h in matches)
        if w_mins < 45:
            return w_mins, season_xg90, season_xa90, season_defcon90, season_saves90, season_bps90
        return (
            w_mins,
            (sum(float(h.get("expected_goals", 0) or 0) for h in matches) * 90.0) / w_mins,
            (sum(float(h.get("expected_assists", 0) or 0) for h in matches) * 90.0) / w_mins,
            (sum(float(h.get("defensive_contribution", 0) or 0) for h in matches) * 90.0) / w_mins,
            (sum(float(h.get("saves", 0) or 0) for h in matches) * 90.0) / w_mins,
            (sum(float(h.get("bps", 0) or 0) for h in matches) * 90.0) / w_mins,
        )

    # Previous season per-90 baseline (25% max weight, decays linearly to 0% by 2,500 mins)
    has_prev = False
    prev_xg90 = season_xg90
    prev_xa90 = season_xa90
    prev_defcon90 = season_defcon90
    prev_saves90 = season_saves90
    prev_bps90 = season_bps90
    if history_past:
        prev = history_past[-1]
        p_mins = float(prev.get("minutes", 0) or 0)
        if p_mins >= 270:
            has_prev = True
            prev_xg90 = (float(prev.get("expected_goals", 0) or 0) * 90.0) / p_mins
            prev_xa90 = (float(prev.get("expected_assists", 0) or 0) * 90.0) / p_mins
            prev_defcon90 = (float(prev.get("defensive_contribution", 0) or 0) * 90.0) / p_mins
            prev_saves90 = (float(prev.get("saves", 0) or 0) * 90.0) / p_mins
            prev_bps90 = (float(prev.get("bps", 0) or 0) * 90.0) / p_mins

    if recent:
        r_mins = sum(float(h.get("minutes", 0) or 0) for h in recent)
        r_starts = sum(int(h.get("starts", 0) or 0) for h in recent)
        r_xg = sum(float(h.get("expected_goals", 0) or 0) for h in recent)
        r_xa = sum(float(h.get("expected_assists", 0) or 0) for h in recent)
        r_defcon = sum(float(h.get("defensive_contribution", 0) or 0) for h in recent)
        r_saves = sum(float(h.get("saves", 0) or 0) for h in recent)
        r_bps = sum(float(h.get("bps", 0) or 0) for h in recent)
        r_pts = sum(float(h.get("total_points", 0) or 0) for h in recent)

        n_matches = len(recent)
        mins_list = [float(h.get("minutes", 0) or 0) for h in recent]
        raw_w = [1.0, 1.0, 1.0, 2.0, 3.0][-n_matches:]
        w_avg = sum(w * m for w, m in zip(raw_w, mins_list)) / sum(raw_w)
        active_mins = [m for m in mins_list if m > 0]
        status_val = str(el.get("status", "a"))
        if status_val == "d" and len(active_mins) >= 3 and mins_list[-1] == 0:
            w_avg = 0.50 * w_avg + 0.50 * (sum(active_mins) / len(active_mins))
        avg_mins_recent = w_avg

        if r_mins >= 90:
            r_xg90 = (r_xg * 90.0) / r_mins
            r_xa90 = (r_xa * 90.0) / r_mins
            r_defcon90 = (r_defcon * 90.0) / r_mins
            r_saves90 = (r_saves * 90.0) / r_mins
            r_bps90 = (r_bps * 90.0) / r_mins
        else:
            r_xg90 = season_xg90
            r_xa90 = season_xa90
            r_defcon90 = season_defcon90
            r_saves90 = season_saves90
            r_bps90 = season_bps90

        # Multi-window blend: prev season (25% -> 0% by 2500 mins) + current (40% season, 15% L10, 15% L5, 5% L3, 0% L1)
        _, l1_xg90, l1_xa90, l1_dc90, l1_sv90, l1_bps90 = _window_rates(last1)
        _, l3_xg90, l3_xa90, l3_dc90, l3_sv90, l3_bps90 = _window_rates(last3)
        _, l10_xg90, l10_xa90, l10_dc90, l10_sv90, l10_bps90 = _window_rates(last10)

        w_prev = max(0.0, 0.25 * (1.0 - season_mins / 2500.0)) if has_prev else 0.0
        w_curr = 1.0 - w_prev
        ws = w_curr * (40.0 / 75.0)
        w10 = w_curr * (15.0 / 75.0)
        w5 = w_curr * (15.0 / 75.0)
        w3 = w_curr * (5.0 / 75.0)
        w1 = 0.0

        eff_xg90 = w5 * r_xg90 + ws * season_xg90 + w3 * l3_xg90 + w1 * l1_xg90 + w10 * l10_xg90 + w_prev * prev_xg90
        eff_xa90 = w5 * r_xa90 + ws * season_xa90 + w3 * l3_xa90 + w1 * l1_xa90 + w10 * l10_xa90 + w_prev * prev_xa90
        eff_defcon90 = w5 * r_defcon90 + ws * season_defcon90 + w3 * l3_dc90 + w1 * l1_dc90 + w10 * l10_dc90 + w_prev * prev_defcon90
        eff_saves90 = w5 * r_saves90 + ws * season_saves90 + w3 * l3_sv90 + w1 * l1_sv90 + w10 * l10_sv90 + w_prev * prev_saves90
        eff_bps90 = w5 * r_bps90 + ws * season_bps90 + w3 * l3_bps90 + w1 * l1_bps90 + w10 * l10_bps90 + w_prev * prev_bps90

        # Home vs Away player-level form split (last 5 home / last 5 away matches)
        h_mins, h_xg90, h_xa90, h_dc90, h_sv90, h_bps90 = _window_rates(
            [h for h in completed_hist if h.get("was_home")][-5:]
        )
        a_mins, a_xg90, a_xa90, a_dc90, a_sv90, a_bps90 = _window_rates(
            [h for h in completed_hist if not h.get("was_home")][-5:]
        )

        window_index = _form_window_index(
            el, completed_hist, recent, last1, last3, last10, history_past[-1] if has_prev else None
        )

        return {
            "has_rolling": True,
            "window_index": window_index,
            "matches_sampled": n_matches,
            "prev_mins": prev_mins,
            "hist_yc": hist_yc,
            "hist_mins_yc": hist_mins_yc,
            "prev_yc": prev_yc,
            "last3_xg": last3_xg,
            "last3_xgi": last3_xgi,
            "rolling_mins_avg": round(avg_mins_recent, 1),
            "rolling_starts": r_starts,
            "rolling_xg90": round(r_xg90, 3),
            "rolling_xa90": round(r_xa90, 3),
            "rolling_xgi90": round(r_xg90 + r_xa90, 3),
            "rolling_defcon90": round(r_defcon90, 2),
            "rolling_pts_pg": round(r_pts / n_matches, 2),
            "eff_xg90": eff_xg90,
            "eff_xa90": eff_xa90,
            "eff_xgi90": eff_xg90 + eff_xa90,
            "eff_defcon90": eff_defcon90,
            "eff_saves90": eff_saves90,
            "eff_bps90": eff_bps90,
            "has_home_rates": h_mins >= 90,
            "home_rates": (h_xg90, h_xa90, h_dc90, h_sv90, h_bps90),
            "has_away_rates": a_mins >= 90,
            "away_rates": (a_xg90, a_xa90, a_dc90, a_sv90, a_bps90),
        }

    # Fallback using season data + FPL form
    form_val = float(el.get("form", 0) or 0)
    est_avg_mins = _clamp(season_mins / max(1.0, season_starts + 1.5), 0.0, 90.0)
    if season_mins >= 450 and season_starts >= 5:
        est_avg_mins = max(est_avg_mins, _clamp(season_mins / max(1.0, season_starts), 55.0, 90.0))

    return {
        "has_rolling": False,
        "matches_sampled": 0,
        "prev_mins": prev_mins,
        "hist_yc": 0.0,
        "hist_mins_yc": 0.0,
        "prev_yc": prev_yc,
        "last3_xg": 0.0,
        "last3_xgi": 0.0,
        "rolling_mins_avg": round(est_avg_mins, 1),
        "rolling_starts": int(season_starts),
        "rolling_xg90": round(season_xg90, 3),
        "rolling_xa90": round(season_xa90, 3),
        "rolling_xgi90": round(season_xgi90, 3),
        "rolling_defcon90": round(season_defcon90, 2),
        "rolling_pts_pg": round(form_val, 2),
        "eff_xg90": season_xg90,
        "eff_xa90": season_xa90,
        "eff_xgi90": season_xgi90,
        "eff_defcon90": season_defcon90,
        "eff_saves90": season_saves90,
        "eff_bps90": season_bps90,
    }


def compute_expected_minutes(
    el: dict[str, Any],
    rolling: dict[str, Any],
    team_played: int,
    gw_offset: int = 0,
) -> tuple[float, list[str]]:
    """Estimate expected minutes for a fixture at gw_offset (0 = next GW) and return risk warnings."""
    warnings: list[str] = []
    status = str(el.get("status", "a"))
    chance = el.get("chance_of_playing_next_round")
    season_mins = float(el.get("minutes", 0) or 0)
    starts = float(el.get("starts", 0) or 0)

    if rolling["has_rolling"]:
        base_mins = rolling["rolling_mins_avg"]
        if season_mins > 0 and team_played > 0:
            season_share = _clamp(season_mins / max(1.0, team_played * 90.0), 0.0, 1.0)
            season_anchor = 90.0 * season_share
            base_mins = 0.75 * base_mins + 0.25 * season_anchor
    else:
        if team_played > 0:
            share = _clamp(season_mins / (team_played * 90.0), 0.0, 1.0)
            base_mins = 90.0 * share
            if starts > 0 and share < 0.75:
                base_mins = max(base_mins, min(82.0, season_mins / max(1.0, starts)) * min(1.0, starts / max(1, team_played) * 1.1))
        else:
            base_mins = 75.0 if float(el.get("now_cost", 45)) >= 55 else 40.0

    base_mins = _clamp(base_mins, 0.0, 90.0)

    if status in ("i", "s", "u", "n"):
        if chance is None or int(chance) == 0:
            if gw_offset == 0:
                warnings.append(el.get("news") or "เจ็บ/แบน/ไม่พร้อมลงสนาม")
                return 0.0, warnings
            # Assume gradual recovery risk for distant weeks unless permanently unavailable ('u')
            if status == "u":
                return 0.0, ["ย้ายทีม/ไม่อยู่ในทีมชุดใหญ่"]
            return round(base_mins * (0.25 if gw_offset == 1 else 0.55), 1), warnings
        prob = int(chance) / 100.0
        if gw_offset == 0 and el.get("news"):
            warnings.append(str(el["news"]))
        return round(base_mins * (prob if gw_offset == 0 else min(1.0, prob + 0.25 * gw_offset)), 1), warnings

    if status == "d":
        prob = (int(chance) / 100.0) if chance is not None else 0.5
        if gw_offset == 0:
            warnings.append(el.get("news") or f"เช็กความฟิต ({int(prob * 100)}%)")
            return round(base_mins * prob, 1), warnings
        return round(base_mins * min(1.0, prob + 0.2 * gw_offset), 1), warnings

    if 0 < base_mins < 58 and season_mins >= 90:
        warnings.append(f"ความเสี่ยงโรเตชั่น/ลงสำรอง (เฉลี่ย ~{int(round(base_mins))} นาที)")

    return round(base_mins, 1), warnings


def defcon_pressure(exp_ga: float, l_avg: float) -> float:
    """Opponent pressure multiplier for defensive actions.

    A side expected to concede more (stronger opponent attack) spends longer defending, so it makes more
    clearances/blocks/interceptions/tackles. 1.0 = league-average opponent; clamped to 0.85-1.20.
    """
    ratio = float(exp_ga) / max(0.7, float(l_avg))
    return _clamp(ratio ** 0.6, 0.85, 1.20)


def defcon_prob(pos: int, defcon90: float, min_ratio: float, pressure: float = 1.0) -> float:
    """Probability of the +2 defensive-contribution bonus (>=10 CBIT for DEF, >=12 CBIRT for MID/FWD).

    pressure (see defcon_pressure) scales the expected defensive actions for this opponent.
    """
    if defcon90 <= 0:
        return 0.0
    dc = defcon90 * min_ratio * pressure
    if pos == 2:
        return _clamp((dc - 4.0) / 8.5, 0.0, 0.72)
    if pos in (3, 4):
        return _clamp((dc - 5.5) / 9.5, 0.0, 0.60)
    return 0.0


def fixture_defcon_info(el: dict[str, Any], fx: dict[str, Any], rolling: dict[str, Any], xmins: float, ratings: dict[int, dict[str, Any]]) -> tuple[float, float]:
    """(model DefCon probability for this fixture, opponent pressure = opponent expected goals / league avg).

    Uses the same venue blend as player_single_fixture_xpts, so the probability matches the xPts model.
    """
    pos = int(el["element_type"])
    l_avg = ratings.get(int(el["team"]), {}).get("league_avg", 1.35)
    dc90 = rolling["eff_defcon90"]
    if fx.get("is_home") and rolling.get("has_home_rates"):
        dc90 = (1.0 - VENUE_BLEND) * dc90 + VENUE_BLEND * rolling["home_rates"][2]
    elif (not fx.get("is_home")) and rolling.get("has_away_rates"):
        dc90 = (1.0 - VENUE_BLEND) * dc90 + VENUE_BLEND * rolling["away_rates"][2]
    prob = defcon_prob(pos, dc90, xmins / 90.0, defcon_pressure(fx["exp_goals_against"], l_avg)) if xmins > 1.0 else 0.0
    return prob, float(fx["exp_goals_against"]) / max(0.7, l_avg)


# ---------------------------------------------------------------- minutes profile (M1)
# Typical minutes a sub plays, a starter who goes off before 60, and defaults when a player has
# no match history to learn from.
SUB_MINS = 20.0
EARLY_OFF_MINS = 45.0
DEFAULT_START_MINS = 82.0
DEFAULT_Q60 = 0.88  # share of starts that reach 60 minutes
DEFAULT_SUB_FREQ = 0.10


def minutes_profile(el: dict[str, Any], summary: dict[str, Any] | None) -> dict[str, float]:
    """How a player's minutes are distributed, learned from the last 10 matches.

    start_mins: average minutes when starting. q60: share of starts reaching 60'.
    sub_freq: share of matches as a sub. Shrunk toward league-typical values on small samples.
    """
    hist = [h for h in (summary or {}).get("history", []) if _is_completed_history_row(h)][-10:]
    starts = [h for h in hist if int(h.get("starts", 0) or 0) == 1]
    subs = [h for h in hist if int(h.get("starts", 0) or 0) == 0 and float(h.get("minutes", 0) or 0) > 0]
    if starts:
        k = 3.0  # pseudo-matches of prior
        n = len(starts)
        avg = sum(float(h.get("minutes", 0) or 0) for h in starts) / n
        reached = sum(1 for h in starts if float(h.get("minutes", 0) or 0) >= 60)
        start_mins = (avg * n + DEFAULT_START_MINS * k) / (n + k)
        q60 = (reached + DEFAULT_Q60 * k) / (n + k)
    else:
        season_starts = float(el.get("starts", 0) or 0)
        season_mins = float(el.get("minutes", 0) or 0)
        start_mins = _clamp(season_mins / season_starts, 60.0, 90.0) if season_starts >= 1 else DEFAULT_START_MINS
        q60 = DEFAULT_Q60
    sub_freq = (len(subs) + DEFAULT_SUB_FREQ * 3.0) / (len(hist) + 3.0) if hist else DEFAULT_SUB_FREQ
    return {
        "start_mins": round(_clamp(start_mins, 55.0, 90.0), 1),
        "q60": round(_clamp(q60, 0.4, 0.99), 3),
        "sub_freq": round(_clamp(sub_freq, 0.0, 0.8), 3),
    }


def minutes_scenarios(xmins: float, profile: dict[str, float] | None) -> list[tuple[float, float, int]]:
    """Split expected minutes into (probability, minutes, appearance points) scenarios.

    Scenarios: start and reach 60' (2 pts), start but off early (1 pt), sub (1 pt), no appearance.
    The mix keeps E[minutes] == xmins, so attacking xPts are unchanged; only appearance, clean-sheet
    and bonus points (which need 60') follow the shape. "90' 70% of the time, else benched" now
    scores differently from "63' every week".
    """
    if xmins <= 1.0:
        return [(1.0, 0.0, 0)]
    prof = profile or {"start_mins": DEFAULT_START_MINS, "q60": DEFAULT_Q60, "sub_freq": DEFAULT_SUB_FREQ}
    q60 = prof["q60"]
    start_mins = prof["start_mins"]
    # Sub share can't exceed what the expected minutes leave room for; a high-minutes player can't
    # also be a frequent sub, so shrink the sub share until 60'+ starts fit inside 90 minutes.
    b0 = min(prof["sub_freq"], max(0.0, xmins / SUB_MINS), 1.0)
    for step in range(21):
        b = b0 * (1.0 - step / 20.0)
        s = _clamp((xmins - b * SUB_MINS) / start_mins, 0.0, 1.0)
        if s + b > 1.0:
            b = 1.0 - s
        p60, plo = s * q60, s * (1.0 - q60)
        rest = xmins - plo * EARLY_OFF_MINS - b * SUB_MINS
        if p60 <= 0 or rest / p60 <= 90.0:
            break
    if p60 > 0 and rest / p60 > 90.0 and s > 0:
        # Even with no sub share the early-off rate is too high for these minutes: fewer early exits
        q60 = _clamp(((xmins - b * SUB_MINS) / s - EARLY_OFF_MINS) / (90.0 - EARLY_OFF_MINS), q60, 1.0)
        p60, plo = s * q60, s * (1.0 - q60)
        rest = xmins - plo * EARLY_OFF_MINS - b * SUB_MINS
    # Minutes in the 60+ scenario chosen so E[minutes] matches xmins exactly
    m60 = _clamp(rest / p60, 60.0, 90.0) if p60 > 0 else 0.0
    out = [(p60, m60, 2), (plo, EARLY_OFF_MINS, 1), (b, SUB_MINS, 1)]
    out = [o for o in out if o[0] > 1e-9]
    p_none = max(0.0, 1.0 - sum(o[0] for o in out))
    if p_none > 1e-9:
        out.append((p_none, 0.0, 0))
    return out


# ---------------------------------------------------------------- penalties (M2)
PEN_XG = 0.78  # Opta/FPL xG of a penalty
LEAGUE_PENS_PER_TEAM_MATCH = 0.10
PEN_SHARE_BY_ORDER = {1: 0.88, 2: 0.08, 3: 0.04}


def build_penalty_info(
    bootstrap: dict[str, Any],
    pens_taken: dict[int, dict[str, float]] | None,
    team_played: dict[int, int],
    xmins_next: dict[int, float] | None = None,
) -> dict[int, dict[str, float]]:
    """Per player: penalty xG already inside his xG/90 (to remove) and his expected share of his team's pens.

    pens_taken: element id -> {"pens": penalties taken this season, "mins": minutes}. Players without an
    entry are left untouched (no removal, no pen term) so unmatched names never double count.
    Team penalty rate = (pens taken by its players + league prior * 10) / (matches + 10).
    """
    if not pens_taken:
        return {}
    els = bootstrap.get("elements", [])
    team_pens: dict[int, float] = defaultdict(float)
    for el in els:
        row = pens_taken.get(int(el["id"]))
        if row:
            team_pens[int(el["team"])] += float(row.get("pens", 0) or 0)
    team_rate = {
        tid: (team_pens.get(tid, 0.0) + LEAGUE_PENS_PER_TEAM_MATCH * 10.0) / (max(0, played) + 10.0)
        for tid, played in team_played.items()
    }
    # Taker shares: if the first-choice taker is likely out, the next in line inherits most of his share
    def _avail(e: dict[str, Any]) -> float:
        if xmins_next and int(e["id"]) in xmins_next:
            return _clamp(xmins_next[int(e["id"])] / 90.0, 0.0, 1.0)
        chance = e.get("chance_of_playing_next_round")
        if str(e.get("status", "a")) == "a":
            return 0.9
        return (int(chance) / 100.0) * 0.9 if chance is not None else 0.0

    on_pitch = {int(e["id"]): _avail(e) for e in els}
    by_team: dict[int, list[tuple[int, int]]] = defaultdict(list)
    for el in els:
        order = el.get("penalties_order")
        if order:
            by_team[int(el["team"])].append((int(order), int(el["id"])))
    share: dict[int, float] = {}
    for tid, lst in by_team.items():
        lst.sort()
        carry = 0.0
        for order, eid in lst:
            base = PEN_SHARE_BY_ORDER.get(order, 0.0) + carry
            share[eid] = _clamp(base, 0.0, 0.95)
            carry = base * (1.0 - on_pitch.get(eid, 1.0)) if order == 1 else 0.0

    out: dict[int, dict[str, float]] = {}
    for el in els:
        eid = int(el["id"])
        row = pens_taken.get(eid)
        if not row:
            continue
        mins = float(row.get("mins", 0) or 0)
        hist_xg90 = (float(row.get("pens", 0) or 0) * PEN_XG * 90.0 / mins) if mins >= 90 else 0.0
        out[eid] = {
            "hist_xg90": round(hist_xg90, 4),
            "share": round(share.get(eid, 0.0), 3),
            "team_rate": round(team_rate.get(int(el["team"]), LEAGUE_PENS_PER_TEAM_MATCH), 4),
        }
    return out


# ---------------------------------------------------------------- per-fixture model
def _fixture_parts(
    el: dict[str, Any],
    fx: dict[str, Any],
    rolling: dict[str, Any],
    xmins: float,
    ratings: dict[int, dict[str, Any]],
) -> dict[str, Any] | None:
    """All pieces of one fixture's xPts. Expected values plus what the points distribution needs."""
    if xmins <= 1.0:
        return None

    pos = int(el["element_type"])
    team_id = int(el["team"])
    team_rating = ratings.get(team_id, {})
    l_avg = team_rating.get("league_avg", 1.35)
    min_ratio = xmins / 90.0

    scen = minutes_scenarios(xmins, rolling.get("min_profile"))
    p_60 = sum(p for p, _, app in scen if app == 2)
    app_pts = sum(p * app for p, _, app in scen)

    # Opponent-adjusted attacking & defensive multipliers
    exp_gf = fx["exp_goals_for"]
    exp_ga = fx["exp_goals_against"]
    own_avg_gf = 0.5 * (team_rating.get("atk_home", l_avg) + team_rating.get("atk_away", l_avg))
    atk_mult = _clamp(exp_gf / max(0.7, own_avg_gf), ATK_MULT_MIN, ATK_MULT_MAX)

    # Blend overall form (70%) with venue-specific Home/Away form (30%) when available
    base_xg90 = rolling["eff_xg90"]
    base_xa90 = rolling["eff_xa90"]
    base_dc90 = rolling["eff_defcon90"]
    base_sv90 = rolling["eff_saves90"]
    base_bps90 = rolling["eff_bps90"]
    if fx.get("is_home") and rolling.get("has_home_rates"):
        hx, ha, hdc, hsv, hbps = rolling["home_rates"]
        base_xg90 = (1.0 - VENUE_BLEND) * base_xg90 + VENUE_BLEND * hx
        base_xa90 = (1.0 - VENUE_BLEND) * base_xa90 + VENUE_BLEND * ha
        base_dc90 = (1.0 - VENUE_BLEND) * base_dc90 + VENUE_BLEND * hdc
        base_sv90 = (1.0 - VENUE_BLEND) * base_sv90 + VENUE_BLEND * hsv
        base_bps90 = (1.0 - VENUE_BLEND) * base_bps90 + VENUE_BLEND * hbps
    elif (not fx.get("is_home")) and rolling.get("has_away_rates"):
        ax, aa, adc, asv, abps = rolling["away_rates"]
        base_xg90 = (1.0 - VENUE_BLEND) * base_xg90 + VENUE_BLEND * ax
        base_xa90 = (1.0 - VENUE_BLEND) * base_xa90 + VENUE_BLEND * aa
        base_dc90 = (1.0 - VENUE_BLEND) * base_dc90 + VENUE_BLEND * adc
        base_sv90 = (1.0 - VENUE_BLEND) * base_sv90 + VENUE_BLEND * asv
        base_bps90 = (1.0 - VENUE_BLEND) * base_bps90 + VENUE_BLEND * abps

    # Empirical Bayes shrinkage of per-90 xG/xA toward position priors for small samples
    eff_sample_mins = float(el.get("minutes", 0) or 0) + PREV_MINS_CREDIT * float(rolling.get("prev_mins", 0.0))
    w_obs = eff_sample_mins / (eff_sample_mins + XG_SHRINK_MINS)
    base_xg90 = w_obs * base_xg90 + (1.0 - w_obs) * POS_XG_PRIOR[pos]
    base_xa90 = w_obs * base_xa90 + (1.0 - w_obs) * POS_XA_PRIOR[pos]

    # Penalties: take out the pens a player already took (in his xG), add back his share of his
    # team's expected pens for this fixture. Follows the current taker order, not last season's.
    pen = rolling.get("pen")
    pen_xg90 = 0.0
    if pen:
        base_xg90 = max(base_xg90 * 0.25, base_xg90 - pen["hist_xg90"])
        pen_xg90 = pen["team_rate"] * pen["share"] * PEN_XG

    # Cap per-90 xG/xA slightly to avoid extreme low-minute outliers
    xg90 = _clamp(base_xg90, 0.0, 1.45)
    xa90 = _clamp(base_xa90, 0.0, 0.95)
    goal90 = (xg90 + pen_xg90) * atk_mult
    assist90 = xa90 * atk_mult
    # Pens come more often when a side attacks more, so they follow the same opponent multiplier
    goal_pts = goal90 * min_ratio * GOAL_PTS[pos]
    assist_pts = assist90 * min_ratio * 3.0

    # Clean Sheet & Goals Conceded
    conceded = dc_conceded_pmf(exp_gf, exp_ga)
    cs_prob = conceded[0] * _cs_prob_scale(fx)
    cs_pts = cs_prob * p_60 * CS_PTS[pos]

    gc_pen = 0.0
    if pos in (1, 2):
        # Expected -1 pt per 2 goals conceded while on pitch (Dixon-Coles conceded distribution per scenario)
        for prob, m_s, _ in scen:
            if m_s <= 1.0:
                continue
            mr_s = m_s / 90.0
            pmf_c = conceded if mr_s >= 0.999 else dc_conceded_pmf(exp_gf * mr_s, exp_ga * mr_s)
            gc_pen += prob * sum((k // 2) * pk for k, pk in enumerate(pmf_c) if k >= 2)

    save_pts = 0.0
    if pos == 1:
        saves90 = max(1.8, base_sv90)
        own_avg_ga = 0.5 * (team_rating.get("def_home", l_avg) + team_rating.get("def_away", l_avg))
        sv_mult = _clamp(exp_ga / max(0.7, own_avg_ga), 0.7, 1.45)
        lam_sv = saves90 * min_ratio * sv_mult
        save_pts = sum((k // 3) * _poisson_pmf(lam_sv, k) for k in range(15))

    # Defensive contribution points (+2 for >=10 DEF or >=12 MID/FWD), dampened
    defcon_pts = defcon_prob(pos, base_dc90, min_ratio, defcon_pressure(exp_ga, l_avg)) * 2.0 * DEFCON_XPTS_SCALE

    # Expected Bonus Points
    bps_norm = _clamp((base_bps90 - 10.0) / 26.0, 0.0, 1.0)
    raw_attack_share = (goal90 * 0.45) + (assist90 * 0.35)
    fwd_goal_bonus = min(0.85, goal90 * min_ratio * 0.65) if pos == 4 else 0.0
    cs_bonus = (0.40 if pos == 1 else (0.12 if pos == 2 else 0.0)) * cs_prob
    bonus_pts = (0.40 * bps_norm + 0.50 * min(1.0, raw_attack_share) + cs_bonus + fwd_goal_bonus) * p_60

    yc_pen = POS_YC_RATE.get(pos, 0.10) * min_ratio

    total = app_pts + goal_pts + assist_pts + cs_pts - gc_pen + save_pts + defcon_pts + bonus_pts - yc_pen
    return {
        "total": max(0.0, total),
        "pos": pos,
        "scenarios": scen,
        "goal90": goal90,
        "assist90": assist90,
        "cs_prob": cs_prob,
        "p_60": p_60,
        "bonus": bonus_pts,
        "defcon": defcon_pts,
        "saves": save_pts,
        "gc": gc_pen,
        "yc": yc_pen,
    }


def player_single_fixture_xpts(
    el: dict[str, Any],
    fx: dict[str, Any],
    rolling: dict[str, Any],
    xmins: float,
    ratings: dict[int, dict[str, Any]],
) -> float:
    """Calculate expected FPL points for a single fixture given expected minutes."""
    parts = _fixture_parts(el, fx, rolling, xmins, ratings)
    return parts["total"] if parts else 0.0


# ---------------------------------------------------------------- points distribution (M8)
Pmf = dict[int, float]


def _poisson_trunc(lam: float, kmax: int = 6) -> list[float]:
    p = [math.exp(-lam) * lam**k / math.factorial(k) for k in range(kmax)]
    p.append(max(0.0, 1.0 - sum(p)))
    return p


def _conv(a: Pmf, b: Pmf) -> Pmf:
    out: Pmf = defaultdict(float)
    for i, pa in a.items():
        if pa < 1e-12:
            continue
        for j, pb in b.items():
            out[i + j] += pa * pb
    return dict(out)


def _count_pmf(lam: float, step: int) -> Pmf:
    return {k * step: p for k, p in enumerate(_poisson_trunc(max(0.0, lam)))}


def _coin(p: float, pts: int) -> Pmf:
    p = _clamp(p, 0.0, 1.0)
    return {0: 1.0 - p, pts: p} if pts else {0: 1.0}


def fixture_points_pmf(parts: dict[str, Any] | None) -> Pmf:
    """Distribution of whole FPL points for one fixture.

    Per minutes scenario: goals, assists, clean sheet, and conditional bonus are jointly
    evaluated so right-tail outcomes (P90, P(10+)) reflect goal/assist/CS -> bonus correlation;
    save points, DefCon, goals conceded, and yellow cards are convolved per scenario.
    """
    if not parts:
        return {0: 1.0}
    pos = parts["pos"]
    p60 = parts["p_60"]
    avg_mr = max(0.05, sum(sc[0] * sc[1] for sc in parts["scenarios"]) / 90.0)
    mix: Pmf = defaultdict(float)
    for prob, mins, app in parts["scenarios"]:
        if mins <= 0:
            mix[0] += prob
            continue
        r = mins / 90.0
        if app == 2 and p60 > 0:
            g_pmf = _poisson_trunc(max(0.0, parts["goal90"] * r), kmax=5)
            a_pmf = _poisson_trunc(max(0.0, parts["assist90"] * r), kmax=4)
            cs_p = _clamp(parts["cs_prob"], 0.0, 1.0) if CS_PTS[pos] > 0 else 0.0
            cs_opts = ((1, cs_p), (0, 1.0 - cs_p)) if cs_p > 0 else ((0, 1.0),)
            base_pmf: Pmf = defaultdict(float)
            for kg, pg in enumerate(g_pmf):
                if pg < 1e-9:
                    continue
                for ka, pa in enumerate(a_pmf):
                    if pa < 1e-9:
                        continue
                    for has_cs, pcs in cs_opts:
                        if pcs < 1e-9:
                            continue
                        p_joint = pg * pa * pcs
                        pts_core = app + kg * int(GOAL_PTS[pos]) + ka * 3 + has_cs * int(CS_PTS[pos])
                        if kg >= 2 or (kg == 1 and ka >= 1):
                            base_pmf[pts_core + 3] += p_joint
                        elif kg == 1 or ka >= 2 or (ka == 1 and has_cs and pos in (1, 2)):
                            base_pmf[pts_core + 2] += p_joint
                        elif ka == 1:
                            base_pmf[pts_core + 1] += p_joint
                        elif has_cs and pos in (1, 2):
                            b_p = _clamp(parts["bonus"] / p60 / 1.5, 0.0, 0.45)
                            base_pmf[pts_core + 2] += p_joint * (b_p * 0.5)
                            base_pmf[pts_core + 1] += p_joint * (b_p * 0.5)
                            base_pmf[pts_core] += p_joint * (1.0 - b_p)
                        else:
                            base_pmf[pts_core] += p_joint
            pmf: Pmf = dict(base_pmf)
        else:
            pmf = {app: 1.0}
            pmf = _conv(pmf, _count_pmf(parts["goal90"] * r, int(GOAL_PTS[pos])))
            pmf = _conv(pmf, _count_pmf(parts["assist90"] * r, 3))
        if parts["saves"] > 0:
            pmf = _conv(pmf, _count_pmf(parts["saves"] * r / avg_mr, 1))
        if app == 2 and p60 > 0:
            pmf = _conv(pmf, _coin(parts["defcon"] / p60 / 2.0, 2))
            pmf = _conv(pmf, _coin(parts["gc"] / p60, -1))
        pmf = _conv(pmf, _coin(parts["yc"] * 90.0 / max(mins, 1.0) * r, -1))
        for k, p in pmf.items():
            mix[k] += prob * p
    return dict(mix)


def points_range(pmfs: list[Pmf], mean_xpts: float) -> dict[str, float]:
    """P10 / P50 / P90, chance of 10+ and of <=2 points for a GW (DGW: fixtures convolved).

    The distribution is shifted so its mean equals the model's xPts exactly.
    """
    total: Pmf = {0: 1.0}
    for pmf in pmfs:
        total = _conv(total, pmf)
    mean = sum(k * p for k, p in total.items())
    shift = mean_xpts - mean
    keys = sorted(total)

    def q(level: float) -> float:
        acc = 0.0
        for k in keys:
            acc += total[k]
            if acc >= level - 1e-12:
                return round(max(0.0, k + shift), 1)
        return round(max(0.0, keys[-1] + shift), 1)

    return {
        "p10": q(0.10),
        "p50": q(0.50),
        "p90": q(0.90),
        "p_ge10": round(100.0 * sum(p for k, p in total.items() if k + shift >= 9.5), 1),
        "p_blank": round(100.0 * sum(p for k, p in total.items() if k <= 2), 1),
    }


# Default model weights (mirrors the "balanced" preset in static/app.js).
# Form weights (prev_max, l5, season, l3, l1, l10) sum to 100; venue is a 0-100 blend strength.
MODEL_WEIGHT_DEFAULTS: dict[str, float] = {
    "prev_max": 25.0,
    "l5": 15.0,
    "season": 40.0,
    "l3": 5.0,
    "l1": 0.0,
    "l10": 15.0,
    "venue": VENUE_BLEND * 100.0,
}
# Recency index per form window: more recent windows carry a higher expected signal.
_FORM_RECENCY: dict[str, float] = {
    "l1": 1.30,
    "l3": 1.18,
    "l5": 1.05,
    "l10": 0.95,
    "season": 0.82,
    "prev_max": 0.70,
}
# Share of a player's xPts that moves with attacking form (appearance/CS points don't)
FORM_SHARE_BY_POS: dict[int, float] = {1: 0.2, 2: 0.4, 3: 0.65, 4: 0.75}


def _form_mult(weights: dict[str, float], window_index: dict[str, float], form_share: float) -> float:
    """1 + form_share * (user-weighted window index / default-weighted index - 1)."""
    total_w = sum(float(weights.get(k, 0.0)) for k in _FORM_RECENCY)
    default_w = sum(MODEL_WEIGHT_DEFAULTS[k] for k in _FORM_RECENCY)
    if total_w <= 0 or default_w <= 0:
        return 1.0
    cur = sum(float(weights.get(k, 0.0)) * float(window_index.get(k, 1.0)) for k in _FORM_RECENCY) / total_w
    dflt = sum(MODEL_WEIGHT_DEFAULTS[k] * float(window_index.get(k, 1.0)) for k in _FORM_RECENCY) / default_w
    if dflt <= 0:
        return 1.0
    return 1.0 + form_share * (cur / dflt - 1.0)


MW_MULT_MIN = 0.75
MW_MULT_MAX = 1.25
# Scale applied to expected DefCon points (defenders' DefCon bonus was inflating DEF xPts)
DEFCON_XPTS_SCALE = 0.60
# Scale applied to the Dixon-Coles clean-sheet probability
CS_PROB_SCALE = 0.88
CS_PROB_SCALE_MARKET = round(1.0 - (1.0 - CS_PROB_SCALE) * (1.0 - MARKET_ODDS_BLEND), 4)


def _resolve_model_weights(raw: dict[str, Any]) -> dict[str, float]:
    """Fill missing/invalid model weights with defaults and clamp to non-negative values."""
    out = dict(MODEL_WEIGHT_DEFAULTS)
    for key in out:
        try:
            if raw.get(key) is not None:
                out[key] = max(0.0, float(raw[key]))
        except (TypeError, ValueError):
            pass
    return out


def _form_recency_score(weights: dict[str, float]) -> float | None:
    """Weighted average recency index over the six form windows (None if no weight)."""
    total = sum(weights.get(k, 0.0) for k in _FORM_RECENCY)
    if total <= 0:
        return None
    return sum(weights.get(k, 0.0) * f for k, f in _FORM_RECENCY.items()) / total


_FORM_LABELS: dict[str, str] = {
    "l5": "ฟอร์ม 5 นัด",
    "season": "ผลงานทั้งฤดูกาล",
    "l3": "ฟอร์ม 3 นัด",
    "l1": "นัดล่าสุด",
    "l10": "ฟอร์ม 10 นัด",
    "prev_max": "ผลงานสูงสุดฤดูกาลก่อน",
    "venue": "เหย้า / เยือน",
}


def _weight_breakdown(
    base_next: float,
    final_next: float,
    weights: dict[str, float],
    form_mult: float,
    venue_mult: float,
    window_index: dict[str, float] | None = None,
    form_share: float = 1.0,
) -> list[dict[str, Any]]:
    """Split next-GW xPts into exactly one contribution per model weight.

    Each form window contributes ``base * form_share * (user_share_k - default_share_k)
    * (index_k - default_index) / default_index`` (shares sum to the same total, so this
    equals the overall shift) where ``index_k`` is that window's real output vs. the
    season average (see _form_window_index). So weighting a window the player did badly
    in pulls xPts down, and the form rows add up to ``base * (form_mult - 1)``. Venue
    contributes ``base * form_mult * (venue_mult - 1)``. When the multiplier is clamped
    the parts are scaled to keep the sum.
    """
    base = float(base_next or 0.0)
    if base <= 0:
        return []
    idx = window_index or {}
    total_w = sum(float(weights.get(k, 0.0)) for k in _FORM_RECENCY)
    default_w = sum(float(MODEL_WEIGHT_DEFAULTS.get(k, 0.0)) for k in _FORM_RECENCY)
    if total_w <= 0 or default_w <= 0:
        return []
    default_idx = sum(MODEL_WEIGHT_DEFAULTS[k] * float(idx.get(k, 1.0)) for k in _FORM_RECENCY) / default_w
    if default_idx <= 0:
        return []

    parts: dict[str, float] = {}
    for key in _FORM_RECENCY:
        cur_share = float(weights.get(key, 0.0)) / total_w
        def_share = MODEL_WEIGHT_DEFAULTS[key] / default_w
        parts[key] = base * form_share * (cur_share - def_share) * (float(idx.get(key, 1.0)) - default_idx) / default_idx
    parts["venue"] = base * form_mult * (float(venue_mult) - 1.0)

    raw_total = base + sum(parts.values())
    final = float(final_next or 0.0)
    scale = (final / raw_total) if raw_total > 0 else 0.0

    rounded = {key: round(val * scale, 2) for key, val in parts.items()}
    base_rounded = round(base * scale, 2)
    # Absorb 2-decimal rounding drift into the base row so the card always adds up exactly.
    drift = round(final - base_rounded - sum(rounded.values()), 2)
    base_rounded = round(base_rounded + drift, 2)

    out: list[dict[str, Any]] = [
        {
            "key": "base",
            "label": "พื้นฐาน (นาที × อัตราการทำแต้ม)",
            "weight": None,
            "value": base_rounded,
        }
    ]
    # Heaviest weights first, so the card reads like a breakdown of influence.
    for key in sorted(parts, key=lambda k: -float(weights.get(k, 0.0))):
        out.append(
            {
                "key": key,
                "label": _FORM_LABELS.get(key, key),
                "weight": round(float(weights.get(key, 0.0)), 1),
                "value": rounded[key],
            }
        )
    return out


def _venue_ratio(rates: tuple[float, ...] | None, has_rates: bool, base_xgi90: float) -> float | None:
    """Venue-specific xGI/90 relative to the player's blended xGI/90, clamped to +/-60%."""
    if not has_rates or not rates:
        return None
    venue_xgi = float(rates[0]) + float(rates[1])
    base = max(0.10, base_xgi90)
    return _clamp(venue_xgi / base - 1.0, -0.6, 0.6)


def summary_for_current_team(
    summary: dict[str, Any] | None, team_id: int, fixtures_by_id: dict[int, dict[str, Any]]
) -> tuple[dict[str, Any] | None, int]:
    """Drop history rows played for a previous club (mid-season transfer within the league).

    Returns (summary, rows_dropped). Rows whose fixture is unknown are kept. If fewer than 3
    matches remain for the new club, the full history is kept (too little data to judge).
    """
    if not summary:
        return summary, 0
    history = summary.get("history") or []
    kept: list[dict[str, Any]] = []
    dropped = 0
    for h in history:
        fx = fixtures_by_id.get(int(h.get("fixture", 0) or 0))
        if fx is not None and not (fx.get("finished") or fx.get("finished_provisional")):
            continue
        if fx is None:
            kept.append(h)
            continue
        own = int(fx["team_h"]) if h.get("was_home") else int(fx["team_a"])
        if own == team_id:
            kept.append(h)
        else:
            dropped += 1
    if not dropped and len(kept) == len(history):
        return summary, 0
    if not dropped:
        return {**summary, "history": kept}, 0
    played_new = sum(1 for h in kept if float(h.get("minutes", 0) or 0) > 0)
    if played_new < 3:
        return summary, 0
    return {**summary, "history": kept}, dropped


def build_player_projections(
    bootstrap: dict[str, Any],
    fixtures: list[dict[str, Any]],
    summaries: dict[int, dict[str, Any]],
    next_gw: int,
    horizon: int = 6,
    team_goal_bias: dict[int, float] | None = None,
    clubelo_map: dict[str, float] | None = None,
    market_odds: list[dict[str, Any]] | None = None,
    model_weights: dict[str, float] | None = None,
    only_ids: set[int] | None = None,
    precomputed: dict[str, Any] | None = None,
    pens_taken: dict[int, dict[str, float]] | None = None,
    include_pmfs: bool = False,
) -> dict[str, Any]:
    """Compute rolling stats, expected minutes, and GW-by-GW xPts for all players.

    ``only_ids`` limits the player loop to those ids; ``precomputed`` reuses the team-level
    ``ratings`` / ``by_team_gw`` / ``team_form_map`` of an earlier call with the same inputs.
    """
    if precomputed:
        ratings = precomputed["ratings"]
        by_team_gw = precomputed["by_team_gw"]
        team_form_map = precomputed.get("team_form_map") or compute_team_recent_form(fixtures)
    else:
        ratings = compute_team_ratings(bootstrap, fixtures)
        team_form_map = compute_team_recent_form(fixtures)
        by_team_gw = index_fixtures_by_team_gw(
            fixtures,
            ratings,
            team_goal_bias=team_goal_bias,
            clubelo_map=clubelo_map,
            market_odds=market_odds,
        )
    teams_by_id = {int(t["id"]): t for t in bootstrap.get("teams", [])}
    fixtures_by_id = {int(f["id"]): f for f in fixtures if f.get("id") is not None}
    pen_info = build_penalty_info(
        bootstrap, pens_taken, {tid: int(r.get("played", 0) or 0) for tid, r in ratings.items()}
    )
    gw_list = [gw for gw in range(next_gw, min(39, next_gw + horizon))]

    players: dict[int, dict[str, Any]] = {}
    for el in bootstrap.get("elements", []):
        eid = int(el["id"])
        if only_ids is not None and eid not in only_ids:
            continue
        tid = int(el["team"])
        pos = int(el["element_type"])
        team_info = teams_by_id.get(tid, {})
        team_played = ratings.get(tid, {}).get("played", 0)
        summary, moved_rows = summary_for_current_team(summaries.get(eid), tid, fixtures_by_id)
        rolling = compute_rolling_stats(el, summary)
        rolling["min_profile"] = minutes_profile(el, summary)
        if eid in pen_info:
            rolling["pen"] = pen_info[eid]
        next_pmfs: list[Pmf] = []

        gw_xpts: dict[int, float] = {}
        gw_xmins: dict[int, float] = {}
        warnings: list[str] = []
        upcoming_fixtures: list[dict[str, Any]] = []

        # Yellow card suspension check
        yc = int(el.get("yellow_cards", 0) or 0)
        if yc == 4 and next_gw <= 19:
            warnings.append("สะสมใบเหลือง 4 ใบ (อีก 1 ใบโดนแบน 1 นัด)")
        elif yc == 9 and next_gw <= 32:
            warnings.append("สะสมใบเหลือง 9 ใบ (อีก 1 ใบโดนแบน 2 นัด)")
        if moved_rows:
            warnings.append(f"ย้ายทีมกลางฤดู: ฟอร์มล่าสุดนับเฉพาะนัดกับทีมใหม่ (ตัด {moved_rows} นัดของทีมเก่า)")

        for idx, gw in enumerate(gw_list):
            xmins, w_list = compute_expected_minutes(el, rolling, team_played, gw_offset=idx)
            if idx == 0:
                for w in w_list:
                    if w not in warnings:
                        warnings.append(w)

            fxs = by_team_gw[tid].get(gw, [])
            if not fxs:
                pts = 0.0
                upcoming_fixtures.append({"gw": gw, "label": "BLANK", "fdr": 5.0, "is_blank": True, "is_double": False})
            else:
                dgw_mins = xmins * 0.93 if (len(fxs) > 1 and pos != 1) else xmins
                parts_list = [_fixture_parts(el, fx, rolling, dgw_mins, ratings) for fx in fxs]
                pts = sum(pt["total"] for pt in parts_list if pt)
                if idx == 0:
                    next_pmfs = [fixture_points_pmf(pt) for pt in parts_list]
                if pos in (1, 2):
                    fdr_show = round(sum(f["defensive_fdr"] for f in fxs) / len(fxs), 1)
                else:
                    fdr_show = round(sum(f["attacking_fdr"] for f in fxs) / len(fxs), 1)
                dc_infos = [fixture_defcon_info(el, fx, rolling, dgw_mins, ratings) for fx in fxs]
                dc_none = 1.0
                for prob, _ in dc_infos:
                    dc_none *= 1.0 - prob
                upcoming_fixtures.append(
                    {
                        "gw": gw,
                        "label": " + ".join(f["label"] for f in fxs),
                        "fdr": fdr_show,
                        "is_blank": False,
                        "is_double": len(fxs) > 1,
                        # chance of at least one DefCon bonus in this GW, and opponent attacking pressure (1.0 = league avg)
                        "dc_prob": round(1.0 - dc_none, 3),
                        "opp_press": round(sum(x[1] for x in dc_infos) / len(dc_infos), 2),
                    }
                )
            gw_xpts[gw] = round(pts, 2)
            gw_xmins[gw] = xmins

        # Model-weight adjustment (skipped entirely for None / default weights)
        weight_breakdown: list[dict[str, Any]] = []
        if model_weights:
            mw = _resolve_model_weights(model_weights)
            if mw != MODEL_WEIGHT_DEFAULTS:
                # Form: re-weight each window's REAL output (vs. season average) with the
                # user's weights instead of the default blend. Only the attacking/bonus part of
                # xPts follows form, so the shift is scaled by a per-position share.
                window_index = rolling.get("window_index") or {}
                form_share = FORM_SHARE_BY_POS.get(pos, 0.6)
                form_mult = _form_mult(mw, window_index, form_share)

                # Venue: the built-in 30% venue blend is the default (venue=30). Changing the
                # venue weight adds/removes weight on venue-specific xGI/90 for that fixture.
                venue_extra = mw["venue"] / 100.0 - MODEL_WEIGHT_DEFAULTS["venue"] / 100.0
                # Venue signal = home/away real output (xGI + points vs. season, sample-shrunk),
                # applied only to the form-driven share of xPts. Raw xGI alone made defenders
                # with ~0.05 xGI/90 swing +/-60% on noise.
                home_ratio = (float(window_index["home"]) - 1.0) * form_share if "home" in window_index else None
                away_ratio = (float(window_index["away"]) - 1.0) * form_share if "away" in window_index else None

                base_next = gw_xpts[gw_list[0]] if gw_list else 0.0
                venue_mult_next = 1.0
                for gw in gw_list:
                    fxs_gw = by_team_gw[tid].get(gw, [])
                    venue_mult = 1.0
                    if fxs_gw and venue_extra != 0.0:
                        deltas = []
                        for fx in fxs_gw:
                            ratio = home_ratio if fx.get("is_home") else away_ratio
                            deltas.append(venue_extra * ratio if ratio is not None else 0.0)
                        venue_mult = 1.0 + sum(deltas) / len(deltas)
                    if gw == gw_list[0]:
                        venue_mult_next = venue_mult
                    gw_mult = _clamp(form_mult * venue_mult, MW_MULT_MIN, MW_MULT_MAX)
                    gw_xpts[gw] = round(gw_xpts[gw] * gw_mult, 2)

                weight_breakdown = _weight_breakdown(
                    base_next=base_next,
                    final_next=gw_xpts[gw_list[0]] if gw_list else 0.0,
                    weights=mw,
                    form_mult=form_mult,
                    venue_mult=venue_mult_next,
                    window_index=window_index,
                    form_share=form_share,
                )

        # Weighted horizon sum (slight 4% decay per future GW to respect uncertainty)
        weighted_horizon = sum(gw_xpts[gw] * (0.96 ** idx) for idx, gw in enumerate(gw_list))
        raw_horizon = sum(gw_xpts[gw] for gw in gw_list)
        next_xpts = gw_xpts[gw_list[0]] if gw_list else 0.0

        next_fxs = by_team_gw[tid].get(gw_list[0], []) if gw_list else []
        probs = [dc_conceded_pmf(float(f["exp_goals_for"]), float(f["exp_goals_against"]))[0] * _cs_prob_scale(f) for f in next_fxs]
        cs_prob = round((1.0 - math.prod(1.0 - p for p in probs)) * 100.0, 1) if probs else 0.0

        players[eid] = {
            "id": eid,
            "web_name": el["web_name"],
            "full_name": f"{el.get('first_name', '')} {el.get('second_name', '')}".strip(),
            "team_id": tid,
            "team_short": team_info.get("short_name", ""),
            "team_name": team_info.get("name", ""),
            "team_form_tier": team_form_map.get(tid, ("mid", 7, "WDL"))[0],
            "team_form_pts": team_form_map.get(tid, ("mid", 7, "WDL"))[1],
            "team_form_wdl": team_form_map.get(tid, ("mid", 7, "WDL"))[2],
            "penalties_order": el.get("penalties_order"),
            "direct_freekicks_order": el.get("direct_freekicks_order"),
            "cs_prob": cs_prob,
            "pos": pos,
            "pos_name": POS_NAMES[pos],
            "now_cost": int(el["now_cost"]),
            "cost_change_start": int(el.get("cost_change_start", 0) or 0),
            "cost_change_event": int(el.get("cost_change_event", 0) or 0),
            "status": el.get("status", "a"),
            "chance_of_playing": el.get("chance_of_playing_next_round"),
            "news": el.get("news", ""),
            "selected_by_percent": float(el.get("selected_by_percent", 0) or 0),
            "form": float(el.get("form", 0) or 0),
            "total_points": int(el.get("total_points", 0) or 0),
            "minutes": int(el.get("minutes", 0) or 0),
            "goals_scored": int(el.get("goals_scored", 0) or 0),
            "assists": int(el.get("assists", 0) or 0),
            "bps": int(el.get("bps", 0) or 0),
            "threat": float(el.get("threat", 0) or 0),
            "expected_goals": float(el.get("expected_goals", 0) or 0),
            "transfers_in_event": int(el.get("transfers_in_event", 0) or 0),
            "transfers_out_event": int(el.get("transfers_out_event", 0) or 0),
            "yellow_cards": yc,
            "rolling": rolling,
            "gw_xpts": gw_xpts,
            "gw_xmins": gw_xmins,
            "next_gw_xpts": round(next_xpts, 2),
            "next_gw_xmins": gw_xmins.get(gw_list[0], 0.0) if gw_list else 0.0,
            # Points spread for next GW (P10/P50/P90, chance of 10+ / of <=2 pts), M8
            "next_gw_range": points_range(next_pmfs, next_xpts) if next_pmfs else None,
            "horizon_xpts": round(raw_horizon, 2),
            "weighted_horizon_xpts": round(weighted_horizon, 2),
            "upcoming_fixtures": upcoming_fixtures,
            "warnings": warnings,
            "weight_breakdown": weight_breakdown,
            "net_transfers_event": int(el.get("transfers_in_event", 0) or 0)
            - int(el.get("transfers_out_event", 0) or 0),
        }
        if include_pmfs:
            players[eid]["next_gw_pmfs"] = next_pmfs

    return {
        "gws": gw_list,
        "ratings": ratings,
        "by_team_gw": by_team_gw,
        "team_form_map": team_form_map,
        "players": players,
        "summary_ids": sorted(int(k) for k in summaries.keys()),
        "odds_active": any(
            fx.get("odds_source") == "market"
            for gm in by_team_gw.values()
            for fxs in gm.values()
            for fx in fxs
        ),
    }
