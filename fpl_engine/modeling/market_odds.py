"""Sharp market odds devigging and goal inversion helpers (verbatim)."""

from __future__ import annotations

import math
from collections import defaultdict
from typing import Any

from .constants import (
    CS_PROB_SCALE,
    CS_PROB_SCALE_MARKET,
    DC_RHO,
    _CLUB_ALIAS_MAP,
    _SHARP_BOOKMAKER_ORDER,
)
from .dixon_coles import _clamp, dixon_coles_summary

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

