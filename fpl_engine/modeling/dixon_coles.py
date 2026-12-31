"""Poisson and Dixon-Coles goal/clean-sheet matrix helpers (verbatim)."""

from __future__ import annotations

import math
from collections import defaultdict
from typing import Any

from .constants import DC_MAX_GOALS, DC_RHO

def _poisson_pmf(lam: float, k: int) -> float:
    if lam <= 0:
        return 1.0 if k == 0 else 0.0
    return math.exp(-lam) * (lam ** k) / math.factorial(k)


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


def dc_win_prob(exp_gf: float, exp_ga: float, rho: float = DC_RHO) -> float:
    """Probability that the team expecting exp_gf for / exp_ga against wins the match."""
    m = dixon_coles_matrix(exp_gf, exp_ga, rho)
    n = len(m)
    return sum(m[x][y] for x in range(n) for y in range(n) if x > y)


def _clamp(val: float, lo: float, hi: float) -> float:
    return max(lo, min(hi, val))

