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


class TestBatch2Features(unittest.TestCase):
    def test_post_gw_trend_cumulative_luck(self):
        from unittest.mock import patch
        from fpl_engine.services.team import TeamMixin

        svc = TeamMixin()
        avail = [
            {"gw": 16, "has_pre_snapshot": True, "has_actuals": True},
            {"gw": 17, "has_pre_snapshot": True, "has_actuals": True},
            {"gw": 15, "has_pre_snapshot": False, "has_actuals": True},
        ]
        revs = {
            16: {"mode": "full", "summary": {"actual_gross_pts": 60}, "luck": {"team_xpts": 55.0, "luck_delta": 5.0},
                 "bench_regret": {"bench_regret": 2}, "captaincy": {"cap_pts_lost": 0}, "verdict": {"code": "SKILL_AND_LUCK"}},
            17: {"mode": "full", "summary": {"actual_gross_pts": 48}, "luck": {"team_xpts": 56.0, "luck_delta": -8.0},
                 "bench_regret": {"bench_regret": 4}, "captaincy": {"cap_pts_lost": 6}, "verdict": {"code": "GOOD_PROCESS_UNLUCKY"}},
        }
        with patch("fpl_engine.services.team.list_available_gws", return_value=avail), \
             patch.object(svc, "get_post_gw_review", side_effect=lambda tid, gw: revs[gw]):
            tr = svc.get_post_gw_trend(199219)
        self.assertEqual(tr["gws"], [16, 17])
        self.assertEqual(tr["points"][0]["cum_luck_delta"], 5.0)
        self.assertEqual(tr["points"][1]["cum_luck_delta"], -3.0)
        self.assertEqual(tr["total_luck_delta"], -3.0)

    def test_analyze_rivals_live_points_and_threats(self):
        from fpl_engine.rivals import analyze_rivals

        my_picks = [{"element": 1, "position": 1, "multiplier": 1, "is_captain": False}]
        rivals = [
            {"entry": 10, "entry_name": "R1", "player_name": "P1", "rank": 1, "total": 500,
             "picks": [{"element": 1, "position": 1, "multiplier": 1}, {"element": 2, "position": 2, "multiplier": 2, "is_captain": True}]}
        ]
        xpts = {1: 5.0, 2: 7.0}
        meta = {
            1: {"web_name": "Own", "team_short": "AAA", "pos": 3, "pos_name": "MID"},
            2: {"web_name": "Haaland", "team_short": "MCI", "pos": 4, "pos_name": "FWD"},
        }
        live = {1: 2, 2: 12}
        res = analyze_rivals(my_picks, rivals, xpts, meta, live_points=live)
        self.assertTrue(len(res["live_threats"]) >= 1)
        top = res["live_threats"][0]
        self.assertEqual(top["id"], 2)
        self.assertEqual(top["live_pts"], 12)
        # (my_mult=0 - eo=2.0) * 12 = -24.0
        self.assertEqual(top["live_swing"], -24.0)

    def test_batch2_routes_match_and_model_eval_returns_gracefully(self):
        from unittest.mock import patch
        from fpl_engine.server import match_get_route
        from fpl_engine.services.players import PlayersMixin

        self.assertIsNotNone(match_get_route("/api/post-gw-trend"))
        self.assertIsNotNone(match_get_route("/api/model-eval"))

        svc = PlayersMixin()
        with patch("fpl_engine.services.players.Path.exists", return_value=False):
            out = svc.get_model_gw_eval()
        self.assertEqual(out["available_gws"], [])
        self.assertIsNone(out["evaluation"])

    def test_scout_horizon_clamped_1_to_7(self):
        from unittest.mock import MagicMock, patch
        from fpl_engine.services.players import PlayersMixin

        svc = PlayersMixin()
        svc.client = MagicMock()
        svc.client.get_understat_epl_players.return_value = {}
        seen = []

        def fake_load(horizon=6, model_weights=None):
            seen.append(horizon)
            return {}, [], {"next_gw": 17}, {"players": {}}

        svc._load_projections = fake_load
        r_low = svc.get_players_list(horizon=0)
        r_mid = svc.get_players_list(horizon=3)
        r_hi = svc.get_players_list(horizon=10)
        self.assertEqual(r_low["horizon"], 1)
        self.assertEqual(r_mid["horizon"], 3)
        self.assertEqual(r_hi["horizon"], 7)
        self.assertEqual(seen, [1, 3, 7])


if __name__ == "__main__":
    unittest.main()
