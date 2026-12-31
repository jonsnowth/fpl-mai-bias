"""Rolling stats, expected minutes, DefCon probabilities, and penalties (verbatim)."""

from __future__ import annotations

import math
from collections import defaultdict
from datetime import datetime
from typing import Any

from .constants import (
    DC_SHRINK_MINS,
    DEFAULT_Q60,
    DEFAULT_START_MINS,
    DEFAULT_SUB_FREQ,
    DEFCON_NB_R,
    EARLY_OFF_MINS,
    LEAGUE_PENS_PER_TEAM_MATCH,
    NEWS_SIGNAL_CAPS,
    NEWS_SIGNAL_FLOORS,
    PEN_SHARE_BY_ORDER,
    PEN_XG,
    POS_DC_PRIOR,
    POS_XA_PRIOR,
    POS_XG_PRIOR,
    PREV_MINS_CREDIT,
    SUB_MINS,
    VENUE_BLEND,
    XG_SHRINK_MINS,
)
from .dixon_coles import _clamp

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


def _parse_kickoff_ts(raw: Any) -> float | None:
    if not raw:
        return None
    try:
        dt = datetime.fromisoformat(str(raw).replace("Z", "+00:00"))
        return dt.timestamp()
    except (ValueError, TypeError, OverflowError):
        return None


def compute_fixture_congestion(
    fixtures: list[dict[str, Any]] | None,
) -> dict[tuple[int, int], dict[str, float]]:
    """Compute per-(team_id, gw) rest days since prior match and fixture density in an 8-day window."""
    if not fixtures:
        return {}
    by_team: dict[int, list[tuple[float, int]]] = defaultdict(list)
    for fx in fixtures:
        ev = fx.get("event")
        ts = _parse_kickoff_ts(fx.get("kickoff_time"))
        if ev is None or ts is None:
            continue
        gw = int(ev)
        th = fx.get("team_h")
        ta = fx.get("team_a")
        if th is not None:
            by_team[int(th)].append((ts, gw))
        if ta is not None:
            by_team[int(ta)].append((ts, gw))

    out: dict[tuple[int, int], dict[str, float]] = {}
    for tid, items in by_team.items():
        items.sort(key=lambda x: x[0])
        for i, (ts, gw) in enumerate(items):
            days_rest = (ts - items[i - 1][0]) / 86400.0 if i > 0 else 7.0
            window_matches = sum(1 for other_ts, _ in items if abs(other_ts - ts) <= 4.0 * 86400.0)
            key = (tid, gw)
            prev = out.get(key)
            if prev is None or days_rest < prev["days_rest"]:
                out[key] = {
                    "days_rest": round(max(0.0, days_rest), 2),
                    "matches_in_8d": float(window_matches),
                }
    return out


def _opp_adj_factors(
    h: dict[str, Any],
    ratings: dict[int, dict[str, Any]] | None,
) -> tuple[float, float]:
    """Return (attack_adj, defcon_adj) factors to neutralize opponent difficulty in a past match."""
    if not ratings:
        return 1.0, 1.0
    opp_id = int(h.get("opponent_team", 0) or 0)
    opp = ratings.get(opp_id)
    if not opp:
        return 1.0, 1.0
    l_avg = float(opp.get("league_avg", 1.35) or 1.35)
    was_home = bool(h.get("was_home"))
    opp_def = float(opp.get("def_away" if was_home else "def_home", l_avg) or l_avg)
    opp_atk = float(opp.get("atk_away" if was_home else "atk_home", l_avg) or l_avg)
    att_adj = _clamp((l_avg / max(0.7, opp_def)) ** 0.55, 0.78, 1.28)
    dc_adj = _clamp((l_avg / max(0.7, opp_atk)) ** 0.40, 0.85, 1.18)
    return att_adj, dc_adj


def compute_rolling_stats(
    el: dict[str, Any],
    summary: dict[str, Any] | None = None,
    ratings: dict[int, dict[str, Any]] | None = None,
    opp_adj: bool = False,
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

    # Cumulative career Goals & xG (current season + prior seasons with xG data) for finishing skill
    career_goals = float(el.get("goals_scored", 0) or 0)
    career_xg = float(el.get("expected_goals", 0) or 0)
    for hp in history_past:
        pxg = float(hp.get("expected_goals", 0) or 0)
        if pxg > 0:
            career_xg += pxg
            career_goals += float(hp.get("goals_scored", 0) or 0)

    # Opponent-adjusted copy of completed_hist when flag is enabled
    if opp_adj and ratings and completed_hist:
        adj_hist: list[dict[str, Any]] = []
        for h in completed_hist:
            att_adj, dc_adj = _opp_adj_factors(h, ratings)
            h2 = dict(h)
            xg_v = float(h.get("expected_goals", 0) or 0) * att_adj
            xa_v = float(h.get("expected_assists", 0) or 0) * att_adj
            h2["expected_goals"] = xg_v
            h2["expected_assists"] = xa_v
            h2["expected_goal_involvements"] = xg_v + xa_v
            h2["defensive_contribution"] = float(h.get("defensive_contribution", 0) or 0) * dc_adj
            adj_hist.append(h2)
        work_hist = adj_hist
    else:
        work_hist = completed_hist

    hist_yc = sum(float(h.get("yellow_cards", 0) or 0) for h in work_hist)
    hist_mins_yc = sum(float(h.get("minutes", 0) or 0) for h in work_hist)
    prev_yc = float(history_past[-1].get("yellow_cards", 0) or 0) if history_past else 0.0
    recent = work_hist[-5:]
    last1 = work_hist[-1:]
    last3 = work_hist[-3:]
    last10 = work_hist[-10:]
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
            [h for h in work_hist if h.get("was_home")][-5:]
        )
        a_mins, a_xg90, a_xa90, a_dc90, a_sv90, a_bps90 = _window_rates(
            [h for h in work_hist if not h.get("was_home")][-5:]
        )

        window_index = _form_window_index(
            el, work_hist, recent, last1, last3, last10, history_past[-1] if has_prev else None
        )

        return {
            "has_rolling": True,
            "window_index": window_index,
            "matches_sampled": n_matches,
            "prev_mins": prev_mins,
            "career_goals": round(career_goals, 2),
            "career_xg": round(career_xg, 2),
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
        "career_goals": round(career_goals, 2),
        "career_xg": round(career_xg, 2),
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
    congestion: dict[str, float] | None = None,
    news_signal: str | None = None,
) -> tuple[float, list[str]]:
    """Estimate expected minutes for a fixture at gw_offset (0 = next GW) and return risk warnings."""
    warnings: list[str] = []
    status = str(el.get("status", "a"))
    chance = el.get("chance_of_playing_next_round")
    season_mins = float(el.get("minutes", 0) or 0)
    starts = float(el.get("starts", 0) or 0)
    pos = int(el.get("element_type", 3) or 3)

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

    # Optional Fixture Congestion penalty (outfield players on short turnaround / dense schedule)
    if congestion and pos != 1 and base_mins > 0:
        days_rest = float(congestion.get("days_rest", 7.0))
        m8 = float(congestion.get("matches_in_8d", 1.0))
        min_prof = rolling.get("min_profile") or {}
        start_m = float(min_prof.get("start_mins", DEFAULT_START_MINS))
        rot_risk = 1.0 if start_m < 84.0 else 0.5
        cong_mult = 1.0
        if days_rest <= 3.2:
            cong_mult *= 1.0 - 0.05 * rot_risk
        if m8 >= 3.0:
            cong_mult *= 1.0 - 0.04 * rot_risk
        if cong_mult < 0.995:
            base_mins = _clamp(base_mins * cong_mult, 0.0, 90.0)
            if gw_offset == 0 and days_rest <= 3.2:
                warnings.append(f"โปรแกรมถี่ (พัก {days_rest:.1f} วัน): เสี่ยงโรเตชั่นเล็กน้อย")

    # Optional Live News Signal adjustment (GW+0 only; safe fallback if signal unknown/None)
    sig = str(news_signal or "").upper().strip()
    if gw_offset == 0 and sig:
        if sig in NEWS_SIGNAL_CAPS:
            cap_p = NEWS_SIGNAL_CAPS[sig]
            base_p = (int(chance) / 100.0) if chance is not None else (0.0 if status in ("i", "s", "u", "n") else 1.0)
            eff_p = min(base_p, cap_p)
            if sig == "RULED_OUT":
                warnings.append(el.get("news") or "ข่าวล่าสุด: หมดสิทธิ์ลงสนาม (RULED_OUT)")
                return round(base_mins * eff_p, 1), warnings
            if sig in ("MAJOR_DOUBT", "LATE_FITNESS_TEST", "INDIVIDUAL_TRAINING"):
                warnings.append(el.get("news") or f"ข่าวล่าสุด: {sig} ({int(eff_p * 100)}%)")
                return round(base_mins * eff_p, 1), warnings
        elif sig in NEWS_SIGNAL_FLOORS and status == "d":
            floor_p = NEWS_SIGNAL_FLOORS[sig]
            cur_p = (int(chance) / 100.0) if chance is not None else 0.5
            eff_p = max(cur_p, floor_p)
            return round(base_mins * eff_p, 1), warnings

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


def _negbin_sf_ge(mu: float, r: float, k: int) -> float:
    if mu <= 1e-9:
        return 0.0
    if k <= 0:
        return 1.0
    q = mu / (r + mu)
    p = math.exp(r * math.log(r / (r + mu)))
    cdf = p
    for i in range(1, k):
        p *= ((r + i - 1.0) / i) * q
        cdf += p
    return max(0.0, min(1.0, 1.0 - cdf))


def defcon_prob(pos: int, defcon90: float, min_ratio: float, pressure: float = 1.0, scenarios: list[tuple[float, float, int]] | None = None) -> float:
    """Probability of the +2 defensive-contribution bonus (>=10 CBIT for DEF, >=12 CBIRT for MID/FWD).

    pressure (see defcon_pressure) scales the expected defensive actions for this opponent.
    """
    if defcon90 <= 0 or pos not in (2, 3, 4):
        return 0.0
    k = 10 if pos == 2 else 12
    r = DEFCON_NB_R.get(pos, 12.0)
    if scenarios:
        return sum(prob * _negbin_sf_ge(defcon90 * pressure * (mins / 90.0), r, k) for prob, mins, _ in scenarios if mins > 1.0)
    return _negbin_sf_ge(defcon90 * pressure * min_ratio, r, k)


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
    eff_sample_mins = float(el.get("minutes", 0) or 0) + PREV_MINS_CREDIT * float(rolling.get("prev_mins", 0.0))
    w_dc = eff_sample_mins / (eff_sample_mins + DC_SHRINK_MINS)
    dc90 = w_dc * dc90 + (1.0 - w_dc) * POS_DC_PRIOR.get(pos, 0.0)
    prob = defcon_prob(
        pos,
        dc90,
        xmins / 90.0,
        defcon_pressure(fx["exp_goals_against"], l_avg),
        scenarios=minutes_scenarios(xmins, rolling.get("min_profile")),
    ) if xmins > 1.0 else 0.0
    return prob, float(fx["exp_goals_against"]) / max(0.7, l_avg)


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

