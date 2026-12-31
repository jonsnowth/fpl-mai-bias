"""Modular analytical engine package (zero formula changes from fpl_engine/model.py)."""

from .constants import (  # noqa: F401
    ATK_MULT_MAX, ATK_MULT_MIN, CS_PROB_SCALE, CS_PROB_SCALE_MARKET, CS_PTS,
    DC_MAX_GOALS, DC_RHO, DC_SHRINK_MINS, DC_TIME_DECAY_XI, DEFAULT_POS_CALIBRATION, DEFAULT_Q60,
    DEFAULT_START_MINS, DEFAULT_SUB_FREQ, DEFCON_NB_R, DEFCON_XPTS_SCALE,
    EARLY_OFF_MINS, FINISHING_MULT_MAX, FINISHING_MULT_MIN, FINISHING_PRIOR_XG,
    FORM_SHARE_BY_POS, GOAL_PRIOR_SHRINK, GOAL_PTS,
    GOAL_SOURCE_WEIGHTS, LEAGUE_PENS_PER_TEAM_MATCH, MARKET_ODDS_BLEND,
    MODEL_FEATURE_FLAGS, MODEL_WEIGHT_DEFAULTS, MW_MULT_MAX, MW_MULT_MIN,
    NEWS_SIGNAL_CAPS, NEWS_SIGNAL_FLOORS, PEN_SHARE_BY_ORDER,
    PEN_XG, POS_DC_PRIOR, POS_NAMES, POS_XA_PRIOR, POS_XG_PRIOR, POS_YC_RATE,
    PREV_MINS_CREDIT, SUB_MINS, TEAM_ASSIST_TO_GOAL, TEAM_GOAL_REC_ALPHA,
    VENUE_BLEND, XG_SHRINK_MINS, YC_SHRINK_MINS, Pmf, _CLUB_ALIAS_MAP,
    _FORM_LABELS, _FORM_RECENCY, _SHARP_BOOKMAKER_ORDER,
)
from .dixon_coles import (  # noqa: F401
    _clamp, _dc_tau, _poisson_pmf, dc_conceded_pmf, dc_win_prob, dixon_coles_matrix, dixon_coles_summary,
)
from .fixtures import (  # noqa: F401
    build_dgw_bgw_radar, compute_team_ratings, compute_team_recent_form,
    get_fixture_matrix, index_fixtures_by_team_gw,
)
from .market_odds import (  # noqa: F401
    _cs_prob_scale, _devig_power, _invert_odds_to_goals, _norm_club_name,
    _poisson_over_prob, parse_market_odds_map,
)
from .minutes import (  # noqa: F401
    _form_window_index, _is_completed_history_row, _negbin_sf_ge, build_penalty_info,
    compute_expected_minutes, compute_fixture_congestion, compute_rolling_stats, defcon_pressure,
    defcon_prob, fixture_defcon_info, minutes_profile, minutes_scenarios,
)
from .projections import (  # noqa: F401
    _coin, _conv, _count_pmf, _fixture_parts, _form_mult, _form_recency_score,
    _poisson_trunc, _resolve_model_weights, _venue_ratio, _weight_breakdown,
    build_player_projections, fixture_points_pmf, player_single_fixture_xpts,
    points_range, summary_for_current_team,
)
