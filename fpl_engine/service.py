"""FPLService: data assembly + response caching behind every API endpoint.

The methods live in fpl_engine/services/ by topic:
  core.py       cache, projections, team context, overview
  team.py       team analysis, live points, GW review, creator teams
  transfers.py  transfer plans, chip plan, squad optimizer
  players.py    scout list, player history, compare, injuries, set pieces, backtest
  league.py     fixtures, PL table, mini-league standings
"""

from __future__ import annotations

from fpl_engine.services.core import (  # noqa: F401
    RESP_CACHE_MAX_ENTRIES,
    RESP_CACHE_MAX_STALE_S,
    THAI_NAME_ALIASES,
    ServiceCore,
)
from fpl_engine.services.league import LeagueMixin
from fpl_engine.services.players import PlayersMixin
from fpl_engine.services.team import TeamMixin
from fpl_engine.services.transfers import TransfersMixin


class FPLService(TeamMixin, TransfersMixin, PlayersMixin, LeagueMixin, ServiceCore):
    """Aggregates FPL API data into the shapes the dashboard needs."""
