"""Unit tests for Sharp Market Odds de-vig (Power), dynamic fallback totals, and CS_PROB_SCALE_MARKET."""

from __future__ import annotations

import unittest

from fpl_engine.model import (
    CS_PROB_SCALE,
    CS_PROB_SCALE_MARKET,
    _cs_prob_scale,
    _devig_power,
    parse_market_odds_map,
)


class TestMarketOdds(unittest.TestCase):
    def test_devig_power_sums_to_one_and_reduces_longshot_bias(self):
        # Typical high-vig 1X2 market (favourite, draw, longshot)
        prices = [1.45, 4.50, 7.50]
        raw = [1.0 / p for p in prices]
        prop = [r / sum(raw) for r in raw]
        pwr = _devig_power(prices)

        self.assertEqual(len(pwr), 3)
        self.assertAlmostEqual(sum(pwr), 1.0, places=9)
        # Power method gives slightly higher probability to the favourite and lower to the longshot
        self.assertGreater(pwr[0], prop[0])
        self.assertLess(pwr[2], prop[2])

    def test_devig_power_handles_zero_or_negative_vig(self):
        # Fair market (sum = 1.0)
        pwr = _devig_power([2.0, 2.0])
        self.assertAlmostEqual(pwr[0], 0.5, places=6)
        self.assertAlmostEqual(pwr[1], 0.5, places=6)
        self.assertEqual(_devig_power([]), [])

    def test_parse_market_odds_uses_dynamic_fallback_totals(self):
        event = [
            {
                "home_team": "Arsenal",
                "away_team": "Everton",
                "bookmakers": [
                    {
                        "key": "pinnacle",
                        "markets": [
                            {
                                "key": "h2h",
                                "outcomes": [
                                    {"name": "Arsenal", "price": 1.50},
                                    {"name": "Draw", "price": 4.20},
                                    {"name": "Everton", "price": 6.80},
                                ],
                            }
                        ],
                    }
                ],
            }
        ]
        low_tot = parse_market_odds_map(event, fallback_totals={("arsenal", "everton"): 2.1})
        high_tot = parse_market_odds_map(event, fallback_totals={("arsenal", "everton"): 3.6})
        self.assertAlmostEqual(sum(low_tot[("arsenal", "everton")]), 2.1, delta=0.05)
        self.assertAlmostEqual(sum(high_tot[("arsenal", "everton")]), 3.6, delta=0.05)

    def test_cs_prob_scale_market_avoids_double_discount(self):
        self.assertAlmostEqual(CS_PROB_SCALE_MARKET, 0.958, places=4)
        self.assertEqual(_cs_prob_scale({"odds_source": "market"}), CS_PROB_SCALE_MARKET)
        self.assertEqual(_cs_prob_scale({"odds_source": "fpl"}), CS_PROB_SCALE)
        self.assertEqual(_cs_prob_scale(None), CS_PROB_SCALE)
        self.assertGreater(CS_PROB_SCALE_MARKET, CS_PROB_SCALE)


if __name__ == "__main__":
    unittest.main()
