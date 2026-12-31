"""Append-only unit tests for Phase 2 (P1) features: Mini League Strategy."""

from __future__ import annotations

import unittest

from fpl_engine.rivals import analyze_rivals, build_protect_chase_advice, simulate_rival_duel


class TestP1MiniLeagueStrategy(unittest.TestCase):
    def _sample_data(self):
        my_picks = [
            {"element": 1, "multiplier": 2, "is_captain": True},
            {"element": 2, "multiplier": 1},
            {"element": 3, "multiplier": 1},
            {"element": 4, "multiplier": 1},
            {"element": 5, "multiplier": 1},
            {"element": 12, "multiplier": 0},
        ]
        rivals = [
            {
                "entry": 201,
                "entry_name": "Rival A",
                "player_name": "Alice",
                "rank": 1,
                "total": 900,
                "picks": [
                    {"element": 1, "multiplier": 2, "is_captain": True},
                    {"element": 2, "multiplier": 1},
                    {"element": 6, "multiplier": 1},
                    {"element": 7, "multiplier": 1},
                ],
                "active_chip": None,
            },
            {
                "entry": 202,
                "entry_name": "Rival B",
                "player_name": "Bob",
                "rank": 2,
                "total": 890,
                "picks": [
                    {"element": 1, "multiplier": 1},
                    {"element": 2, "multiplier": 2, "is_captain": True},
                    {"element": 6, "multiplier": 1},
                    {"element": 8, "multiplier": 1},
                ],
                "active_chip": "bboost",
            },
        ]
        xpts = {1: 7.2, 2: 5.8, 3: 5.1, 4: 4.5, 5: 3.9, 6: 6.0, 7: 4.2, 8: 4.0, 12: 2.5}
        meta = {
            eid: {
                "web_name": f"P{eid}",
                "team_short": "ARS" if eid % 2 else "LIV",
                "pos": 3,
                "pos_name": "MID",
            }
            for eid in xpts
        }
        return my_picks, rivals, xpts, meta

    def test_analyze_rivals_template_team_and_coverage(self):
        my_picks, rivals, xpts, meta = self._sample_data()
        res = analyze_rivals(my_picks, rivals, xpts, meta)
        self.assertIn("template_team", res)
        self.assertIn("template_coverage_pct", res)
        self.assertGreater(len(res["template_team"]), 0)
        self.assertLessEqual(len(res["template_team"]), 11)
        # Ensure template_team is sorted descending by eo_pct
        eos = [p["eo_pct"] for p in res["template_team"]]
        self.assertEqual(eos, sorted(eos, reverse=True))
        self.assertGreaterEqual(res["template_coverage_pct"], 0.0)
        self.assertLessEqual(res["template_coverage_pct"], 100.0)

    def test_strategy_modes_includes_high_risk(self):
        players = {
            1: {"id": 1, "web_name": "Tpl", "team_short": "MCI", "pos": 4, "pos_name": "FWD", "eo_pct": 85.0, "xpts": 6.5, "my_multiplier": 1},
            2: {"id": 2, "web_name": "Chase", "team_short": "NEW", "pos": 3, "pos_name": "MID", "eo_pct": 15.0, "xpts": 4.8, "my_multiplier": 0},
            3: {"id": 3, "web_name": "Punt", "team_short": "BHA", "pos": 3, "pos_name": "MID", "eo_pct": 5.0, "xpts": 4.4, "my_multiplier": 0},
        }
        modes = build_protect_chase_advice(players)
        self.assertIn("protect", modes)
        self.assertIn("chase", modes)
        self.assertIn("high_risk", modes)
        self.assertEqual([p["web_name"] for p in modes["protect"]], ["Tpl"])
        self.assertEqual([p["web_name"] for p in modes["high_risk"]], ["Punt"])

    def test_simulate_rival_duel_monotonic_with_captain_upgrade(self):
        my_picks, rivals, xpts, _ = self._sample_data()
        low = simulate_rival_duel(
            my_picks, rivals[0]["picks"], my_total=880, rival_total=900,
            xpts={**xpts, 5: 3.0}, new_cap_id=5, horizon_gws=3, n_sims=1000, seed=7,
        )
        high = simulate_rival_duel(
            my_picks, rivals[0]["picks"], my_total=880, rival_total=900,
            xpts={**xpts, 1: 9.0}, new_cap_id=1, horizon_gws=3, n_sims=1000, seed=7,
        )
        self.assertGreater(high["overtake_or_stay_ahead_pct"], low["overtake_or_stay_ahead_pct"])


if __name__ == "__main__":
    unittest.main()
