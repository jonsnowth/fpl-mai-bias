"""M1 minutes scenarios, M2 penalties, M8 points range."""

import unittest

from fpl_engine.model import (
    build_penalty_info,
    fixture_points_pmf,
    minutes_profile,
    minutes_scenarios,
    points_range,
    _fixture_parts,
)
from fpl_engine.penalties import match_rows


class MinutesTest(unittest.TestCase):
    def test_expected_minutes_preserved(self):
        prof = {"start_mins": 85.0, "q60": 0.9, "sub_freq": 0.2}
        for xm in (10.0, 35.0, 63.0, 80.0, 89.0):
            sc = minutes_scenarios(xm, prof)
            self.assertAlmostEqual(sum(p for p, _, _ in sc), 1.0, places=9)
            self.assertAlmostEqual(sum(p * m for p, m, _ in sc), xm, delta=0.5)

    def test_rotation_risk_lowers_60_minute_chance(self):
        nailed = minutes_profile({}, {"history": [{"kickoff_time": "x", "starts": 1, "minutes": 90}] * 10})
        rotated = minutes_profile(
            {},
            {"history": [{"kickoff_time": "x", "starts": 1, "minutes": 90}] * 6 + [{"kickoff_time": "x", "starts": 0, "minutes": 20}] * 4},
        )
        p60 = lambda prof: sum(p for p, _, app in minutes_scenarios(70.0, prof) if app == 2)
        self.assertGreater(nailed["q60"], 0.9)
        self.assertGreater(rotated["sub_freq"], nailed["sub_freq"])
        self.assertLess(p60(rotated), p60(nailed))

    def test_no_minutes(self):
        self.assertEqual(minutes_scenarios(0.0, None), [(1.0, 0.0, 0)])


class PenaltyTest(unittest.TestCase):
    def setUp(self):
        self.boot = {
            "teams": [{"id": 1, "short_name": "ARS"}],
            "elements": [
                {"id": 1, "team": 1, "penalties_order": 1, "status": "i", "chance_of_playing_next_round": 0},
                {"id": 2, "team": 1, "penalties_order": 2, "status": "a"},
                {"id": 3, "team": 1, "penalties_order": None, "status": "a"},
            ],
        }

    def test_injured_first_taker_passes_share_to_second(self):
        info = build_penalty_info(self.boot, {1: {"pens": 3, "mins": 900}, 2: {"pens": 0, "mins": 900}, 3: {"pens": 0, "mins": 900}}, {1: 10})
        self.assertGreater(info[2]["share"], 0.8)
        self.assertEqual(info[3]["share"], 0.0)
        self.assertAlmostEqual(info[1]["hist_xg90"], 3 * 0.78 * 90 / 900, places=3)
        self.assertAlmostEqual(info[1]["team_rate"], (3 + 1.0) / 20, places=3)

    def test_unmatched_players_untouched(self):
        self.assertEqual(build_penalty_info(self.boot, None, {1: 10}), {})
        self.assertNotIn(3, build_penalty_info(self.boot, {1: {"pens": 1, "mins": 900}}, {1: 10}))

    def test_name_matching_known_as_and_ambiguous(self):
        boot = {
            "teams": [{"id": 1, "short_name": "LIV"}],
            "elements": [
                {"id": 1, "team": 1, "web_name": "A.Becker", "first_name": "Alisson", "second_name": "Becker"},
                {"id": 2, "team": 1, "web_name": "Ødegaard", "first_name": "Martin", "second_name": "Ødegaard"},
            ],
        }
        rows = [{"name": "Alisson", "team": "Liverpool FC"}, {"name": "Martin Odegaard", "team": "Liverpool"}]
        m = match_rows(boot, rows)
        self.assertEqual(m[1]["name"], "Alisson")
        self.assertEqual(m[2]["name"], "Martin Odegaard")


class RangeTest(unittest.TestCase):
    def _parts(self, xmins=88.0, pos=4):
        el = {"element_type": pos, "team": 1}
        fx = {"exp_goals_for": 1.8, "exp_goals_against": 0.9, "is_home": True}
        rolling = {"eff_xg90": 0.7, "eff_xa90": 0.2, "eff_defcon90": 3.0, "eff_saves90": 0.0, "eff_bps90": 25.0}
        return _fixture_parts(el, fx, rolling, xmins, {1: {"league_avg": 1.35}})

    def test_mean_matches_xpts_and_quantiles_ordered(self):
        parts = self._parts()
        pmf = fixture_points_pmf(parts)
        self.assertAlmostEqual(sum(pmf.values()), 1.0, places=6)
        mean = sum(k * p for k, p in pmf.items())
        self.assertAlmostEqual(mean, parts["total"], delta=0.35)
        r = points_range([pmf], parts["total"])
        self.assertLessEqual(r["p10"], r["p50"])
        self.assertLessEqual(r["p50"], r["p90"])
        self.assertTrue(0 < r["p_ge10"] < 50)

    def test_double_gw_widens_range(self):
        parts = self._parts()
        single = points_range([fixture_points_pmf(parts)], parts["total"])
        double = points_range([fixture_points_pmf(parts)] * 2, parts["total"] * 2)
        self.assertGreater(double["p90"], single["p90"])
        self.assertGreater(double["p_ge10"], single["p_ge10"])


class BacktestHelpersTest(unittest.TestCase):
    def test_baselines_and_score(self):
        import sys
        from pathlib import Path

        sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
        import backtest_players as bp

        h = [{"round": 1, "total_points": 2, "minutes": 90}, {"round": 2, "total_points": 0, "minutes": 0},
             {"round": 3, "total_points": 6, "minutes": 90}, {"round": 3, "total_points": 1, "minutes": 20}]
        last4, ppg = bp._baselines(h)
        self.assertAlmostEqual(last4, 3.0)  # (2 + 0 + 7) / 3 rounds
        self.assertAlmostEqual(ppg, 4.5)  # (2 + 7) / 2 rounds played
        s = bp.score([{"gw": 1, "xpts": 3.0, "act": 1}, {"gw": 1, "xpts": 1.0, "act": 1}])
        self.assertEqual(s["mae"], 1.0)
        self.assertEqual(s["bias"], 1.0)


if __name__ == "__main__":
    unittest.main()
