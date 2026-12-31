"""Single-fixture xPts, discrete PMFs, weight breakdowns, and projections (verbatim)."""

from __future__ import annotations

import math
from collections import defaultdict
from typing import Any

from .constants import (
    ATK_MULT_MAX,
    ATK_MULT_MIN,
    CS_PTS,
    DC_SHRINK_MINS,
    DEFAULT_POS_CALIBRATION,
    DEFCON_XPTS_SCALE,
    FINISHING_MULT_MAX,
    FINISHING_MULT_MIN,
    FINISHING_PRIOR_XG,
    FORM_SHARE_BY_POS,
    GOAL_PTS,
    MODEL_FEATURE_FLAGS,
    MODEL_WEIGHT_DEFAULTS,
    MW_MULT_MAX,
    MW_MULT_MIN,
    PEN_XG,
    POS_DC_PRIOR,
    POS_NAMES,
    POS_XA_PRIOR,
    POS_XG_PRIOR,
    POS_YC_RATE,
    PREV_MINS_CREDIT,
    TEAM_ASSIST_TO_GOAL,
    TEAM_GOAL_REC_ALPHA,
    VENUE_BLEND,
    XG_SHRINK_MINS,
    YC_SHRINK_MINS,
    Pmf,
    _FORM_LABELS,
    _FORM_RECENCY,
)
from .dixon_coles import _clamp, _poisson_pmf, dc_conceded_pmf, dc_win_prob
from .fixtures import compute_team_ratings, compute_team_recent_form, index_fixtures_by_team_gw
from .market_odds import _cs_prob_scale
from .minutes import (
    _is_completed_history_row,
    build_penalty_info,
    compute_expected_minutes,
    compute_fixture_congestion,
    compute_rolling_stats,
    defcon_pressure,
    defcon_prob,
    fixture_defcon_info,
    minutes_profile,
    minutes_scenarios,
)

def _resolve_feature_flags(feature_flags: dict[str, bool] | None) -> dict[str, bool]:
    flags = dict(MODEL_FEATURE_FLAGS)
    if feature_flags:
        for k, v in feature_flags.items():
            if k in flags:
                flags[k] = bool(v)
    return flags


def _finishing_multiplier(rolling: dict[str, Any], pos: int) -> float:
    """Empirical Bayes finishing multiplier (career goals / career xG shrunk heavily toward 1.0)."""
    if pos not in (2, 3, 4):
        return 1.0
    c_xg = float(rolling.get("career_xg", 0.0) or 0.0)
    c_g = float(rolling.get("career_goals", 0.0) or 0.0)
    if c_xg < 2.0:
        return 1.0
    raw = (c_g + FINISHING_PRIOR_XG) / (c_xg + FINISHING_PRIOR_XG)
    return _clamp(raw, FINISHING_MULT_MIN, FINISHING_MULT_MAX)


def _fixture_parts(
    el: dict[str, Any],
    fx: dict[str, Any],
    rolling: dict[str, Any],
    xmins: float,
    ratings: dict[int, dict[str, Any]],
    team_rec: tuple[float, float] | None = None,
    feature_flags: dict[str, bool] | None = None,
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
    if team_rec is not None:
        eff_g_mult, eff_a_mult = team_rec
    else:
        eff_g_mult = eff_a_mult = atk_mult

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
    flags = _resolve_feature_flags(feature_flags)
    xg90 = _clamp(base_xg90, 0.0, 1.45)
    if flags["finishing_skill"]:
        xg90 = _clamp(xg90 * _finishing_multiplier(rolling, pos), 0.0, 1.55)
    xa90 = _clamp(base_xa90, 0.0, 0.95)
    goal90 = xg90 * eff_g_mult + pen_xg90 * atk_mult
    assist90 = xa90 * eff_a_mult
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
    lam_sv = 0.0
    if pos == 1:
        saves90 = max(1.8, base_sv90)
        own_avg_ga = 0.5 * (team_rating.get("def_home", l_avg) + team_rating.get("def_away", l_avg))
        if flags["match_script_bps_saves"]:
            sv_mult = _clamp(
                0.65 * (exp_ga / max(0.7, own_avg_ga)) + 0.35 * (exp_ga / max(0.7, l_avg)),
                0.68,
                1.50,
            )
        else:
            sv_mult = _clamp(exp_ga / max(0.7, own_avg_ga), 0.7, 1.45)
        lam_sv = saves90 * min_ratio * sv_mult
        save_pts = sum((k // 3) * _poisson_pmf(lam_sv, k) for k in range(15))

    # Defensive contribution points (+2 for >=10 DEF or >=12 MID/FWD), dampened
    w_dc = eff_sample_mins / (eff_sample_mins + DC_SHRINK_MINS)
    dc90_sh = w_dc * base_dc90 + (1.0 - w_dc) * POS_DC_PRIOR.get(pos, 0.0)
    defcon_pts = defcon_prob(
        pos, dc90_sh, min_ratio, defcon_pressure(exp_ga, l_avg), scenarios=scen
    ) * 2.0 * DEFCON_XPTS_SCALE

    # Expected Bonus Points
    bps_norm = _clamp((base_bps90 - 10.0) / 26.0, 0.0, 1.0)
    raw_attack_share = (goal90 * 0.45) + (assist90 * 0.35)
    fwd_goal_bonus = min(0.85, goal90 * min_ratio * 0.65) if pos == 4 else 0.0
    cs_bonus = (0.40 if pos == 1 else (0.12 if pos == 2 else 0.0)) * cs_prob
    if flags["match_script_bps_saves"]:
        win_prob = dc_win_prob(exp_gf, exp_ga)
        win_lift = _clamp(0.85 + 0.35 * win_prob, 0.85, 1.20)
        gk_save_bonus = _clamp((lam_sv - 3.0) * 0.10, 0.0, 0.35) if pos == 1 else 0.0
        event_bonus = (
            0.30 * bps_norm
            + 0.55 * min(1.15, raw_attack_share * (1.0 + 0.20 * win_prob))
            + cs_bonus * (1.0 + 0.25 * win_prob)
            + fwd_goal_bonus
            + gk_save_bonus
        ) * win_lift
        bonus_pts = min(2.4, event_bonus) * p_60
    else:
        bonus_pts = (0.40 * bps_norm + 0.50 * min(1.0, raw_attack_share) + cs_bonus + fwd_goal_bonus) * p_60

    prior_yc = POS_YC_RATE.get(pos, 0.10)
    eff_m_yc = float(rolling.get("hist_mins_yc", 0.0)) + float(rolling.get("prev_mins", 0.0))
    eff_yc = float(rolling.get("hist_yc", 0.0)) + float(rolling.get("prev_yc", 0.0))
    yc_rate = (eff_yc + prior_yc * (YC_SHRINK_MINS / 90.0)) / ((eff_m_yc + YC_SHRINK_MINS) / 90.0)
    yc_pen = _clamp(yc_rate, 0.01, 0.45) * min_ratio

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
            cs_p = _clamp(parts["cs_prob"], 0.0, 1.0)
            cs_opts = [(1, cs_p), (0, 1.0 - cs_p)] if CS_PTS[pos] > 0 else [(0, 1.0)]

            def _raw_bonus(kg: int, ka: int, has_cs: int) -> float:
                if kg >= 2 or (kg == 1 and ka >= 1):
                    return 3.0
                if kg == 1 or ka >= 2 or (ka == 1 and has_cs and pos in (1, 2)):
                    return 2.0
                if ka == 1:
                    return 1.0
                if has_cs and pos in (1, 2):
                    return 0.45
                return 0.0

            outcomes: list[tuple[int, int, int, float, float]] = []
            raw_bonus_mean = 0.0
            for kg, pg in enumerate(g_pmf):
                if pg < 1e-12:
                    continue
                for ka, pa in enumerate(a_pmf):
                    if pa < 1e-12:
                        continue
                    for has_cs, pcs in cs_opts:
                        if pcs < 1e-12:
                            continue
                        p_joint = pg * pa * pcs
                        b_raw = _raw_bonus(kg, ka, has_cs)
                        outcomes.append((kg, ka, has_cs, p_joint, b_raw))
                        raw_bonus_mean += p_joint * b_raw

            target_b = max(0.0, parts["bonus"] / p60)
            scale_down = 1.0
            mix_to_max = 0.0
            if target_b < raw_bonus_mean - 1e-12:
                scale_down = target_b / raw_bonus_mean if raw_bonus_mean > 0 else 0.0
            elif target_b > raw_bonus_mean + 1e-12:
                mix_to_max = _clamp((target_b - raw_bonus_mean) / max(1e-9, 3.0 - raw_bonus_mean), 0.0, 1.0)

            base_pmf: Pmf = defaultdict(float)
            for kg, ka, has_cs, p_joint, b_raw in outcomes:
                if b_raw <= 0.0:
                    b_dist: list[tuple[int, float]] = [(0, 1.0)]
                elif b_raw >= 3.0:
                    b_dist = [(3, 1.0)]
                else:
                    lo = int(math.floor(b_raw))
                    frac = b_raw - lo
                    b_dist = [(lo, 1.0 - frac)]
                    if frac > 1e-12:
                        b_dist.append((lo + 1, frac))

                if scale_down < 1.0:
                    pos_mass = sum(pb for b, pb in b_dist if b > 0)
                    b_dist = [(b, pb * scale_down) for b, pb in b_dist if b > 0]
                    b_dist.append((0, 1.0 - pos_mass * scale_down))
                elif mix_to_max > 0.0:
                    adjusted: dict[int, float] = defaultdict(float)
                    for b, pb in b_dist:
                        adjusted[b] += pb * (1.0 - mix_to_max)
                    adjusted[3] += mix_to_max
                    b_dist = list(adjusted.items())

                pts_core = app + kg * int(GOAL_PTS[pos]) + ka * 3 + has_cs * int(CS_PTS[pos])
                for b, pb in b_dist:
                    if pb > 1e-12:
                        base_pmf[pts_core + b] += p_joint * pb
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
    feature_flags: dict[str, bool] | None = None,
    news_signals: dict[int, str] | None = None,
    pos_calibration: dict[int, dict[str, float]] | None = None,
) -> dict[str, Any]:
    """Compute rolling stats, expected minutes, and GW-by-GW xPts for all players.

    ``only_ids`` limits the player loop to those ids; ``precomputed`` reuses the team-level
    ``ratings`` / ``by_team_gw`` / ``team_form_map`` of an earlier call with the same inputs.
    """
    flags = _resolve_feature_flags(feature_flags)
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
    congestion_map = compute_fixture_congestion(fixtures) if flags["congestion_mins"] else {}
    active_news = news_signals if (flags["news_signal_mins"] and news_signals) else {}
    active_cal = (
        (pos_calibration if pos_calibration is not None else DEFAULT_POS_CALIBRATION)
        if flags["pos_calibration"]
        else None
    )
    teams_by_id = {int(t["id"]): t for t in bootstrap.get("teams", [])}
    fixtures_by_id = {int(f["id"]): f for f in fixtures if f.get("id") is not None}
    pen_info = build_penalty_info(
        bootstrap, pens_taken, {tid: int(r.get("played", 0) or 0) for tid, r in ratings.items()}
    )
    gw_list = [gw for gw in range(next_gw, min(39, next_gw + horizon))]

    goal_rec_on = only_ids is None and TEAM_GOAL_REC_ALPHA > 0
    player_pre: dict[int, tuple[dict[str, Any] | None, int, dict[str, Any], dict[int, float]]] = {}
    team_raw_npxg: dict[tuple[int, int, int], float] = defaultdict(float)
    team_raw_xa: dict[tuple[int, int, int], float] = defaultdict(float)
    team_pen_g: dict[tuple[int, int, int], float] = defaultdict(float)
    if goal_rec_on:
        for el in bootstrap.get("elements", []):
            eid = int(el["id"])
            tid = int(el["team"])
            pos = int(el["element_type"])
            team_played = ratings.get(tid, {}).get("played", 0)
            summary, moved_rows = summary_for_current_team(summaries.get(eid), tid, fixtures_by_id)
            rolling = compute_rolling_stats(
                el, summary, ratings=ratings if flags["opp_adj_rolling"] else None, opp_adj=flags["opp_adj_rolling"]
            )
            rolling["min_profile"] = minutes_profile(el, summary)
            if eid in pen_info:
                rolling["pen"] = pen_info[eid]
            gw_xmins: dict[int, float] = {}
            eff_sample_mins = float(el.get("minutes", 0) or 0) + PREV_MINS_CREDIT * float(rolling.get("prev_mins", 0.0))
            w_obs = eff_sample_mins / (eff_sample_mins + XG_SHRINK_MINS)
            for idx, gw in enumerate(gw_list):
                xmins, _ = compute_expected_minutes(
                    el,
                    rolling,
                    team_played,
                    gw_offset=idx,
                    congestion=congestion_map.get((tid, gw)) if congestion_map else None,
                    news_signal=active_news.get(eid) if idx == 0 else None,
                )
                gw_xmins[gw] = xmins
                fxs = by_team_gw[tid].get(gw, [])
                if not fxs:
                    continue
                dgw_mins = xmins * 0.93 if (len(fxs) > 1 and pos != 1) else xmins
                if dgw_mins <= 1.0:
                    continue
                for fx in fxs:
                    base_xg90 = rolling["eff_xg90"]
                    base_xa90 = rolling["eff_xa90"]
                    if fx.get("is_home") and rolling.get("has_home_rates"):
                        hx, ha = rolling["home_rates"][0], rolling["home_rates"][1]
                        base_xg90 = (1.0 - VENUE_BLEND) * base_xg90 + VENUE_BLEND * hx
                        base_xa90 = (1.0 - VENUE_BLEND) * base_xa90 + VENUE_BLEND * ha
                    elif (not fx.get("is_home")) and rolling.get("has_away_rates"):
                        ax, aa = rolling["away_rates"][0], rolling["away_rates"][1]
                        base_xg90 = (1.0 - VENUE_BLEND) * base_xg90 + VENUE_BLEND * ax
                        base_xa90 = (1.0 - VENUE_BLEND) * base_xa90 + VENUE_BLEND * aa
                    base_xg90 = w_obs * base_xg90 + (1.0 - w_obs) * POS_XG_PRIOR[pos]
                    base_xa90 = w_obs * base_xa90 + (1.0 - w_obs) * POS_XA_PRIOR[pos]
                    pen = rolling.get("pen")
                    pen_xg90 = 0.0
                    if pen:
                        base_xg90 = max(base_xg90 * 0.25, base_xg90 - pen["hist_xg90"])
                        pen_xg90 = pen["team_rate"] * pen["share"] * PEN_XG
                    xg90 = _clamp(base_xg90, 0.0, 1.45)
                    xa90 = _clamp(base_xa90, 0.0, 0.95)
                    key = (tid, gw, int(fx["fixture_id"]))
                    team_raw_npxg[key] += xg90
                    team_raw_xa[key] += xa90
                    team_pen_g[key] += pen_xg90
            player_pre[eid] = (summary, moved_rows, rolling, gw_xmins)

    players: dict[int, dict[str, Any]] = {}
    for el in bootstrap.get("elements", []):
        eid = int(el["id"])
        if only_ids is not None and eid not in only_ids:
            continue
        tid = int(el["team"])
        pos = int(el["element_type"])
        team_info = teams_by_id.get(tid, {})
        team_played = ratings.get(tid, {}).get("played", 0)
        pre = player_pre.get(eid) if goal_rec_on else None
        if pre is not None:
            summary, moved_rows, rolling, pre_gw_xmins = pre
        else:
            summary, moved_rows = summary_for_current_team(summaries.get(eid), tid, fixtures_by_id)
            rolling = compute_rolling_stats(
                el, summary, ratings=ratings if flags["opp_adj_rolling"] else None, opp_adj=flags["opp_adj_rolling"]
            )
            rolling["min_profile"] = minutes_profile(el, summary)
            if eid in pen_info:
                rolling["pen"] = pen_info[eid]
            pre_gw_xmins = None
        next_pmfs: list[Pmf] = []
        next_p60: float = 0.0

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
            cong_gw = congestion_map.get((tid, gw)) if congestion_map else None
            ns_gw = active_news.get(eid) if idx == 0 else None
            if pre_gw_xmins is not None:
                xmins = pre_gw_xmins.get(gw, 0.0)
                w_list = (
                    compute_expected_minutes(el, rolling, team_played, gw_offset=idx, congestion=cong_gw, news_signal=ns_gw)[1]
                    if idx == 0
                    else []
                )
            else:
                xmins, w_list = compute_expected_minutes(
                    el, rolling, team_played, gw_offset=idx, congestion=cong_gw, news_signal=ns_gw
                )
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
                parts_list: list[dict[str, Any] | None] = []
                for fx in fxs:
                    team_rec: tuple[float, float] | None = None
                    if goal_rec_on:
                        exp_gf = fx["exp_goals_for"]
                        team_rating = ratings.get(tid, {})
                        l_avg = team_rating.get("league_avg", 1.35)
                        own_avg_gf = 0.5 * (
                            team_rating.get("atk_home", l_avg) + team_rating.get("atk_away", l_avg)
                        )
                        atk_mult = _clamp(exp_gf / max(0.7, own_avg_gf), ATK_MULT_MIN, ATK_MULT_MAX)
                        key = (tid, gw, int(fx["fixture_id"]))
                        t_raw_g = team_raw_npxg.get(key, 0.0)
                        t_pen_g = team_pen_g.get(key, 0.0)
                        t_raw_a = team_raw_xa.get(key, 0.0)
                        rec_g = (
                            _clamp(
                                max(0.05, exp_gf - t_pen_g * atk_mult) / max(0.25, t_raw_g),
                                0.65,
                                1.45,
                            )
                            if t_raw_g > 0.05
                            else atk_mult
                        )
                        rec_a = (
                            _clamp(
                                (exp_gf * TEAM_ASSIST_TO_GOAL) / max(0.20, t_raw_a),
                                0.65,
                                1.45,
                            )
                            if t_raw_a > 0.05
                            else atk_mult
                        )
                        team_rec = (
                            (1.0 - TEAM_GOAL_REC_ALPHA) * atk_mult + TEAM_GOAL_REC_ALPHA * rec_g,
                            (1.0 - TEAM_GOAL_REC_ALPHA) * atk_mult + TEAM_GOAL_REC_ALPHA * rec_a,
                        )
                    parts_list.append(_fixture_parts(el, fx, rolling, dgw_mins, ratings, team_rec=team_rec, feature_flags=flags))
                pts = sum(pt["total"] for pt in parts_list if pt)
                if active_cal and pts > 0.0:
                    cal_p = active_cal.get(pos)
                    if cal_p:
                        pts = max(0.0, float(cal_p.get("slope", 1.0)) * pts + float(cal_p.get("intercept", 0.0)))
                if idx == 0:
                    next_pmfs = [fixture_points_pmf(pt) for pt in parts_list]
                    p60_list = [float(pt["p_60"]) for pt in parts_list if pt]
                    next_p60 = (1.0 - math.prod(1.0 - p for p in p60_list)) if p60_list else 0.0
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
            "p_60": round(next_p60, 4),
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

