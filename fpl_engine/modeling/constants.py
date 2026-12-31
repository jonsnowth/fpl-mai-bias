"""Model constants and defaults (extracted verbatim from fpl_engine/model.py)."""

from __future__ import annotations

import math
from collections import defaultdict
from typing import Any

GOAL_PTS = {1: 6.0, 2: 6.0, 3: 5.0, 4: 4.0}
CS_PTS = {1: 4.0, 2: 4.0, 3: 1.0, 4: 0.0}
POS_XG_PRIOR = {1: 0.0, 2: 0.05, 3: 0.16, 4: 0.38}
POS_XA_PRIOR = {1: 0.0, 2: 0.06, 3: 0.13, 4: 0.10}
POS_YC_RATE = {1: 0.04, 2: 0.17, 3: 0.15, 4: 0.09}
POS_DC_PRIOR = {1: 0.0, 2: 7.5, 3: 7.0, 4: 3.5}
DC_SHRINK_MINS = 450.0
DEFCON_NB_R = {2: 8.0, 3: 12.0, 4: 12.0}
YC_SHRINK_MINS = 1200.0
TEAM_GOAL_REC_ALPHA = 0.50
TEAM_ASSIST_TO_GOAL = 0.85
XG_SHRINK_MINS = 270.0
PREV_MINS_CREDIT = 0.50
POS_NAMES = {1: "GK", 2: "DEF", 3: "MID", 4: "FWD"}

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

ATK_MULT_MIN = 0.75
ATK_MULT_MAX = 1.35
VENUE_BLEND = 0.05
GOAL_PRIOR_SHRINK = 0.0

SUB_MINS = 20.0
EARLY_OFF_MINS = 45.0
DEFAULT_START_MINS = 82.0
DEFAULT_Q60 = 0.88  # share of starts that reach 60 minutes
DEFAULT_SUB_FREQ = 0.10

PEN_XG = 0.78  # Opta/FPL xG of a penalty
LEAGUE_PENS_PER_TEAM_MATCH = 0.10
PEN_SHARE_BY_ORDER = {1: 0.88, 2: 0.08, 3: 0.04}

Pmf = dict[int, float]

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

MW_MULT_MIN = 0.75
MW_MULT_MAX = 1.25
# Scale applied to expected DefCon points (defenders' DefCon bonus was inflating DEF xPts)
DEFCON_XPTS_SCALE = 0.75
# Scale applied to the Dixon-Coles clean-sheet probability
CS_PROB_SCALE = 0.88
CS_PROB_SCALE_MARKET = round(1.0 - (1.0 - CS_PROB_SCALE) * (1.0 - MARKET_ODDS_BLEND), 4)

_FORM_LABELS: dict[str, str] = {
    "l5": "ฟอร์ม 5 นัด",
    "season": "ผลงานทั้งฤดูกาล",
    "l3": "ฟอร์ม 3 นัด",
    "l1": "นัดล่าสุด",
    "l10": "ฟอร์ม 10 นัด",
    "prev_max": "ผลงานสูงสุดฤดูกาลก่อน",
    "venue": "เหย้า / เยือน",
}

# Modular accuracy-upgrade feature flags (defaults reflect walk-forward ablation winners)
MODEL_FEATURE_FLAGS: dict[str, bool] = {
    "opp_adj_rolling": True,
    "congestion_mins": False,
    "news_signal_mins": False,
    "finishing_skill": True,
    "match_script_bps_saves": False,
    "pos_calibration": False,
}

# Empirical Bayes finishing skill prior (cumulative xG pseudo-count shrinking Goals/xG -> 1.0)
FINISHING_PRIOR_XG = 40.0
FINISHING_MULT_MIN = 0.88
FINISHING_MULT_MAX = 1.15

# Live injury-news signal multipliers / probability floors for expected minutes (GW+0 only)
NEWS_SIGNAL_CAPS: dict[str, float] = {
    "RULED_OUT": 0.05,
    "MAJOR_DOUBT": 0.35,
    "LATE_FITNESS_TEST": 0.65,
    "INDIVIDUAL_TRAINING": 0.78,
}
NEWS_SIGNAL_FLOORS: dict[str, float] = {
    "FULL_TRAINING": 0.88,
    "CONFIRMED_FIT": 0.95,
}

# Default walk-forward position-specific calibration (identity until validated by ablation)
DEFAULT_POS_CALIBRATION: dict[int, dict[str, float]] = {
    1: {"slope": 1.0, "intercept": 0.0},
    2: {"slope": 1.0, "intercept": 0.0},
    3: {"slope": 1.0, "intercept": 0.0},
    4: {"slope": 1.0, "intercept": 0.0},
}

