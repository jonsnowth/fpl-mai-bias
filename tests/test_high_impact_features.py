"""Unit tests for High-Impact Features Batch 1 (#1, #4, #5) and Batch 2 (#6, #7, #8, #9)."""

from __future__ import annotations

import unittest

from fpl_engine.model import get_fixture_matrix
from fpl_engine.review import compute_team_score_forecast


class TestBatch1Features(unittest.TestCase):
    def test_compute_team_score_forecast_exact_pmf(self):
        # 11 starters: 10 players deterministic 4 pts, captain {4: 0.5, 10: 0.5} doubled -> {8: 0.5, 20: 0.5}
        starters_pmfs = [(i, {4: 1.0}) for i in range(1, 12)]
        starters_pmfs[10] = (11, {4: 0.5, 10: 0.5})
        sf = compute_team_score_forecast(starters_pmfs, captain_id=11, cap_mult=2)
        # Totals: {48: 0.5, 60: 0.5} -> mean = 54.0, p_60plus = 50.0%
        self.assertEqual(sf["mean"], 54.0)
        self.assertEqual(sf["p10"], 48.0)
        self.assertEqual(sf["p90"], 60.0)
        self.assertEqual(sf["p_60plus"], 50.0)
        self.assertEqual(sf["p_80plus"], 0.0)

    def test_fixture_matrix_includes_next_gw_board(self):
        boot = {
            "teams": [
                {"id": 1, "name": "Arsenal", "short_name": "ARS", "strength_overall_home": 1300, "strength_overall_away": 1300,
                 "strength_attack_home": 1300, "strength_attack_away": 1300, "strength_defence_home": 1300, "strength_defence_away": 1300},
                {"id": 2, "name": "Everton", "short_name": "EVE", "strength_overall_home": 1100, "strength_overall_away": 1100,
                 "strength_attack_home": 1100, "strength_attack_away": 1100, "strength_defence_home": 1100, "strength_defence_away": 1100},
            ],
            "events": [{"id": 17, "is_next": True, "finished": False}],
        }
        fixtures = [{"id": 200, "event": 17, "team_h": 1, "team_a": 2, "finished": False}]
        matrix = get_fixture_matrix(boot, fixtures, next_gw=17, horizon=2)
        self.assertIn("next_gw_board", matrix)
        self.assertEqual(len(matrix["next_gw_board"]), 1)
        row = matrix["next_gw_board"][0]
        self.assertEqual(row["home_short"], "ARS")
        self.assertEqual(row["away_short"], "EVE")
        self.assertIn("home_goals", row)
        self.assertIn("home_cs_pct", row)
        self.assertIn("odds_source", row)


if __name__ == "__main__":
    unittest.main()
