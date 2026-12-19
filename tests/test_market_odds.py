"""Unit tests for Sharp Market Odds: aliases, inversion, Pinnacle selection, caching,
cache-stats status, Power de-vig, dynamic fallback totals, and CS_PROB_SCALE_MARKET.
"""

from __future__ import annotations

import os
import tempfile
import unittest
from unittest.mock import MagicMock, patch

from fpl_engine.client import FPLClient
from fpl_engine.model import (
    CS_PROB_SCALE,
    CS_PROB_SCALE_MARKET,
    _cs_prob_scale,
    _devig_power,
    _invert_odds_to_goals,
    _norm_club_name,
    index_fixtures_by_team_gw,
    parse_market_odds_map,
)


def _sample_odds_event(home="Manchester City", away="Hull City", oh=1.18, od=7.5, oa=15.0, over25=1.55, under25=2.45):
    return {
        "home_team": home,
        "away_team": away,
        "bookmakers": [
            {
                "key": "soft_book",
                "markets": [
                    {
                        "key": "h2h",
                        "outcomes": [
                            {"name": home, "price": 1.30},
                            {"name": "Draw", "price": 5.50},
                            {"name": away, "price": 9.00},
                        ],
                    }
                ],
            },
            {
                "key": "pinnacle",
                "markets": [
                    {
                        "key": "h2h",
                        "outcomes": [
                            {"name": home, "price": oh},
                            {"name": "Draw", "price": od},
                            {"name": away, "price": oa},
                        ],
                    },
                    {
                        "key": "totals",
                        "outcomes": [
                            {"name": "Over", "point": 2.5, "price": over25},
                            {"name": "Under", "point": 2.5, "price": under25},
                        ],
                    },
                ],
            },
        ],
    }


class TestMarketOdds(unittest.TestCase):
    # --- Restored 6 original tests from 421cd57 ---
    def test_club_aliases_match_pl_and_promoted(self):
        self.assertEqual(_norm_club_name("Manchester City"), _norm_club_name("Man City"))
        self.assertEqual(_norm_club_name("Manchester United"), _norm_club_name("Man Utd"))
        self.assertEqual(_norm_club_name("Nottingham Forest"), _norm_club_name("Nott'm Forest"))
        self.assertEqual(_norm_club_name("Tottenham Hotspur"), _norm_club_name("Spurs"))
        self.assertEqual(_norm_club_name("Brighton and Hove Albion"), _norm_club_name("Brighton"))
        self.assertEqual(_norm_club_name("Hull City"), _norm_club_name("Hull"))
        self.assertEqual(_norm_club_name("Coventry City"), _norm_club_name("Coventry"))
        self.assertEqual(_norm_club_name("AFC Bournemouth"), _norm_club_name("Bournemouth"))

    def test_invert_odds_strong_home_favorite(self):
        gh, ga = _invert_odds_to_goals(0.80, 0.13, 0.07, p_over=0.61, line=2.5)
        self.assertGreater(gh, 2.3)
        self.assertLess(ga, 1.0)
        self.assertGreater(gh, ga * 2.5)

    def test_parse_market_odds_prefers_pinnacle(self):
        parsed = parse_market_odds_map([_sample_odds_event()])
        key = (_norm_club_name("Man City"), _norm_club_name("Hull"))
        self.assertIn(key, parsed)
        gh, ga = parsed[key]
        # Pinnacle heavily favors Man City compared to soft_book
        self.assertGreater(gh, 2.2)
        self.assertLess(ga, 1.0)

    def test_build_fixture_map_blends_market_odds_and_falls_back(self):
        ratings = {
            1: {"name": "Man City", "short_name": "MCI", "atk_home": 1.6, "atk_away": 1.5, "def_home": 1.1, "def_away": 1.1, "league_avg": 1.4, "league_h_avg": 1.55, "league_a_avg": 1.25},
            2: {"name": "Hull", "short_name": "HUL", "atk_home": 1.1, "atk_away": 1.0, "def_home": 1.6, "def_away": 1.6, "league_avg": 1.4, "league_h_avg": 1.55, "league_a_avg": 1.25},
        }
        fixtures = [{"id": 10, "event": 16, "team_h": 1, "team_a": 2, "team_h_difficulty": 2, "team_a_difficulty": 5}]

        without_odds = index_fixtures_by_team_gw(fixtures, ratings, market_odds=None)
        fx_no = without_odds[1][16][0]
        self.assertEqual(fx_no["odds_source"], "fpl")

        with_odds = index_fixtures_by_team_gw(fixtures, ratings, market_odds=[_sample_odds_event()])
        fx_yes = with_odds[1][16][0]
        self.assertEqual(fx_yes["odds_source"], "market")
        self.assertGreater(fx_yes["exp_goals_for"], fx_no["exp_goals_for"])
        self.assertGreater(fx_yes["cs_prob"], fx_no["cs_prob"])

    def test_client_odds_cache_and_cooldown(self):
        with tempfile.TemporaryDirectory() as tmp:
            # 1) No API key -> empty list, no HTTP call
            with patch.dict(os.environ, {"ODDS_API_KEY": ""}, clear=False):
                c0 = FPLClient(cache_dir=tmp)
                with patch.object(c0, "_get_session") as mock_sess:
                    self.assertEqual(c0.get_market_odds_epl(), [])
                    mock_sess.assert_not_called()

            # 2) Valid key -> fetches once, second call & new instance hit memory/disk cache
            payload = [_sample_odds_event()]
            mock_resp = MagicMock(status_code=200, headers={"x-requests-remaining": "498", "x-requests-used": "2"})
            mock_resp.json.return_value = payload
            mock_session = MagicMock()
            mock_session.get.return_value = mock_resp

            with patch.dict(os.environ, {"ODDS_API_KEY": "test_key", "ODDS_CACHE_TTL": "28800"}, clear=False):
                c1 = FPLClient(cache_dir=tmp)
                with patch.object(c1, "_get_session", return_value=mock_session):
                    res1 = c1.get_market_odds_epl()
                    res2 = c1.get_market_odds_epl()
                self.assertEqual(res1, payload)
                self.assertEqual(res2, payload)
                self.assertEqual(mock_session.get.call_count, 1)
                self.assertEqual(c1.odds_quota["remaining"], "498")

                # New client instance should read disk cache without calling HTTP
                c2 = FPLClient(cache_dir=tmp)
                with patch.object(c2, "_get_session", return_value=mock_session):
                    res3 = c2.get_market_odds_epl()
                self.assertEqual(res3, payload)
                self.assertEqual(mock_session.get.call_count, 1)

            # 3) HTTP 429 triggers cooldown and returns stale disk cache
            with patch.dict(os.environ, {"ODDS_API_KEY": "test_key", "ODDS_CACHE_TTL": "0"}, clear=False):
                c3 = FPLClient(cache_dir=tmp)
                err_resp = MagicMock(status_code=429, headers={"x-requests-remaining": "0"})
                err_session = MagicMock()
                err_session.get.return_value = err_resp
                with patch.object(c3, "_get_session", return_value=err_session):
                    r_stale1 = c3.get_market_odds_epl()
                    r_stale2 = c3.get_market_odds_epl()
                self.assertEqual(r_stale1, payload)
                self.assertEqual(r_stale2, payload)
                # Second call skipped HTTP because of 30m cooldown
                self.assertEqual(err_session.get.call_count, 1)

    def test_cache_stats_reports_goal_source_active(self):
        from fpl_engine import server

        fake_client = MagicMock()
        fake_client._mem_cache = MagicMock(max_entries=100, evictions=0)
        fake_client._mem_cache.__len__.return_value = 0
        fake_service = MagicMock()
        fake_service.client = fake_client
        fake_service._resp_cache = MagicMock(max_entries=100, evictions=0)
        fake_service._resp_cache.__len__.return_value = 0

        with patch.object(server, "SERVICE", fake_service):
            fake_client.odds_quota = {
                "key_set": True,
                "events_count": 20,
                "updated_at": "2026-12-19T07:00:00+00:00",
            }
            res_sharp = server._cache_stats(None, None, None)
            self.assertEqual(res_sharp["goal_source_active"], "sharp_odds")
            self.assertEqual(res_sharp["odds_updated_at"], "2026-12-19T07:00:00+00:00")

            fake_client.odds_quota = {
                "key_set": False,
                "events_count": 0,
                "updated_at": None,
            }
            res_fb = server._cache_stats(None, None, None)
            self.assertEqual(res_fb["goal_source_active"], "fallback")
            self.assertIsNone(res_fb["odds_updated_at"])

    # --- 4 tests added in 6d91008 ---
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
