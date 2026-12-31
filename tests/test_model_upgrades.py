"""Unit tests for modular xPts model upgrades (6 pillars) and FPL backtest metrics."""

from __future__ import annotations

import unittest

from fpl_engine.backtest import (
    apply_position_calibration,
    compute_calibration_ece,
    compute_captain_regret,
    compute_ndcg_at_k,
    compute_top_k_spearman,
    evaluate_fpl_metrics,
    fit_position_calibration,
)
from fpl_engine.modeling import (
    MODEL_FEATURE_FLAGS,
    build_player_projections,
    compute_expected_minutes,
    compute_fixture_congestion,
    compute_rolling_stats,
    dc_win_prob,
)


class ModelUpgradesTest(unittest.TestCase):
    def test_opp_adj_rolling_discounts_weak_defenses_and_boosts_strong_defenses(self):
        el = {
            "id": 10,
            "element_type": 4,
            "minutes": 450,
            "starts": 5,
            "total_points": 30,
            "bps": 100,
            "expected_goals_per_90": 0.5,
            "expected_assists_per_90": 0.1,
            "expected_goal_involvements_per_90": 0.6,
            "defensive_contribution_per_90": 2.0,
            "saves_per_90": 0.0,
        }
        hist_weak = [
            {
                "round": i,
                "kickoff_time": f"2026-10-0{i}T15:00:00Z",
                "team_h_score": 2,
                "team_a_score": 0,
                "minutes": 90,
                "starts": 1,
                "was_home": True,
                "opponent_team": 2,  # weak defense
                "expected_goals": 0.6,
                "expected_assists": 0.2,
                "expected_goal_involvements": 0.8,
                "defensive_contribution": 2.0,
                "saves": 0.0,
                "bps": 24,
                "total_points": 6,
                "yellow_cards": 0,
            }
            for i in range(1, 6)
        ]
        hist_strong = [{**h, "opponent_team": 3} for h in hist_weak]  # strong defense
        ratings = {
            2: {"league_avg": 1.35, "def_away": 2.0, "def_home": 1.9, "atk_away": 0.9, "atk_home": 1.0},
            3: {"league_avg": 1.35, "def_away": 0.8, "def_home": 0.8, "atk_away": 1.8, "atk_home": 1.9},
        }
        r_weak = compute_rolling_stats(el, {"history": hist_weak}, ratings=ratings, opp_adj=True)
        r_strong = compute_rolling_stats(el, {"history": hist_strong}, ratings=ratings, opp_adj=True)
        self.assertLess(r_weak["rolling_xg90"], r_strong["rolling_xg90"])
        self.assertLess(r_weak["eff_xg90"], r_strong["eff_xg90"])

    def test_fixture_congestion_penalizes_short_rest_outfield_not_gk(self):
        fixtures = [
            {"id": 1, "event": 15, "team_h": 1, "team_a": 2, "kickoff_time": "2026-12-26T15:00:00Z"},
            {"id": 2, "event": 16, "team_h": 1, "team_a": 3, "kickoff_time": "2026-12-28T15:00:00Z"},
            {"id": 3, "event": 17, "team_h": 4, "team_a": 1, "kickoff_time": "2026-12-30T15:00:00Z"},
        ]
        cong = compute_fixture_congestion(fixtures)
        self.assertAlmostEqual(cong[(1, 16)]["days_rest"], 2.0, places=1)
        self.assertGreaterEqual(cong[(1, 16)]["matches_in_8d"], 3.0)

        rolling = {"has_rolling": True, "rolling_mins_avg": 82.0, "min_profile": {"start_mins": 80.0}}
        el_mid = {"element_type": 3, "status": "a", "minutes": 800, "starts": 10}
        el_gk = {"element_type": 1, "status": "a", "minutes": 900, "starts": 10}

        m_rested, _ = compute_expected_minutes(el_mid, rolling, 10, gw_offset=0, congestion=None)
        m_congested, warns = compute_expected_minutes(el_mid, rolling, 10, gw_offset=0, congestion=cong[(1, 16)])
        self.assertLess(m_congested, m_rested)
        self.assertTrue(any("โปรแกรมถี่" in w for w in warns))

        gk_rested, _ = compute_expected_minutes(el_gk, rolling, 10, gw_offset=0, congestion=None)
        gk_congested, _ = compute_expected_minutes(el_gk, rolling, 10, gw_offset=0, congestion=cong[(1, 16)])
        self.assertEqual(gk_rested, gk_congested)

    def test_news_signal_adjusts_expected_minutes_safely(self):
        rolling = {"has_rolling": True, "rolling_mins_avg": 85.0}
        el_fit = {"element_type": 3, "status": "a", "minutes": 850, "starts": 10}
        m_out, _ = compute_expected_minutes(el_fit, rolling, 10, gw_offset=0, news_signal="RULED_OUT")
        m_doubt, _ = compute_expected_minutes(el_fit, rolling, 10, gw_offset=0, news_signal="MAJOR_DOUBT")
        m_normal, _ = compute_expected_minutes(el_fit, rolling, 10, gw_offset=0, news_signal=None)
        self.assertLess(m_out, 10.0)
        self.assertLess(m_doubt, m_normal * 0.5)

        el_d = {"element_type": 3, "status": "d", "chance_of_playing_next_round": 50, "minutes": 850, "starts": 10}
        m_d_raw, _ = compute_expected_minutes(el_d, rolling, 10, gw_offset=0, news_signal=None)
        m_d_fit, _ = compute_expected_minutes(el_d, rolling, 10, gw_offset=0, news_signal="CONFIRMED_FIT")
        self.assertGreater(m_d_fit, m_d_raw)

    def test_finishing_skill_and_match_script_bps_flags_in_projections(self):
        boot = {
            "teams": [
                {"id": 1, "name": "Arsenal", "short_name": "ARS", "strength_attack_home": 1350, "strength_attack_away": 1300, "strength_defence_home": 1350, "strength_defence_away": 1300},
                {"id": 2, "name": "Wolves", "short_name": "WOL", "strength_attack_home": 1000, "strength_attack_away": 980, "strength_defence_home": 1020, "strength_defence_away": 990},
            ],
            "elements": [
                {
                    "id": 1,
                    "web_name": "ClinicalFwd",
                    "first_name": "Clinical",
                    "second_name": "Fwd",
                    "team": 1,
                    "element_type": 4,
                    "now_cost": 100,
                    "status": "a",
                    "minutes": 900,
                    "starts": 10,
                    "goals_scored": 14,
                    "assists": 2,
                    "expected_goals": 8.0,
                    "expected_goals_per_90": 0.80,
                    "expected_assists_per_90": 0.15,
                    "expected_goal_involvements_per_90": 0.95,
                    "defensive_contribution_per_90": 2.0,
                    "saves_per_90": 0.0,
                    "bps": 280,
                    "total_points": 80,
                    "form": "7.5",
                    "selected_by_percent": "40.0",
                },
            ],
        }
        fixtures = [
            {"id": 100, "event": 11, "team_h": 1, "team_a": 2, "finished": False, "kickoff_time": "2026-11-10T15:00:00Z"},
        ]
        summaries = {
            1: {
                "history": [],
                "history_past": [{"minutes": 2700, "goals_scored": 32, "expected_goals": 22.0, "expected_assists": 4.0, "bps": 700, "total_points": 220}],
            }
        }
        base_flags = {k: False for k in MODEL_FEATURE_FLAGS}
        p_off = build_player_projections(boot, fixtures, summaries, next_gw=11, horizon=1, feature_flags=base_flags)["players"][1]
        p_fin = build_player_projections(
            boot, fixtures, summaries, next_gw=11, horizon=1, feature_flags={**base_flags, "finishing_skill": True}
        )["players"][1]
        self.assertGreater(p_fin["next_gw_xpts"], p_off["next_gw_xpts"])
        self.assertGreater(dc_win_prob(2.2, 0.7), dc_win_prob(0.7, 2.2))

    def test_fpl_metrics_and_position_calibration(self):
        cap = compute_captain_regret([
            {"name": "A", "pred": 7.5, "actual": 8},
            {"name": "B", "pred": 7.0, "actual": 14},
            {"name": "C", "pred": 6.5, "actual": 2},
        ])
        self.assertEqual(cap["regret"], 6.0)
        self.assertTrue(cap["hit_top3"])

        ndcg_perfect = compute_ndcg_at_k([(10, 12), (8, 9), (5, 4), (2, 1)], k=4)
        self.assertEqual(ndcg_perfect, 1.0)
        sp_perfect = compute_top_k_spearman([(10, 12), (8, 9), (5, 4), (2, 1)], k=4)
        self.assertEqual(sp_perfect, 1.0)

        cal = compute_calibration_ece([0.9, 0.8, 0.2, 0.1], [1, 1, 0, 0], n_bins=5)
        self.assertEqual(cal["n"], 4)
        self.assertLess(cal["brier"], 0.05)

        agg = evaluate_fpl_metrics({
            16: [
                {"name": "A", "pos": 4, "pred": 7.0, "actual": 10, "p_60": 0.9, "actual_60": 1, "p_ge10": 0.25, "actual_ge10": 1},
                {"name": "B", "pos": 3, "pred": 5.0, "actual": 4, "p_60": 0.8, "actual_60": 1, "p_ge10": 0.10, "actual_ge10": 0},
                {"name": "C", "pos": 2, "pred": 4.0, "actual": 2, "p_60": 0.7, "actual_60": 0, "p_ge10": 0.05, "actual_ge10": 0},
            ]
        })
        self.assertEqual(agg["captain_pick_regret"], 0.0)
        self.assertIn("p_60", agg["calibration"])

        train_rows = [(float(i % 6 + 1), float(i % 6 + 1) * 0.9 + 0.3, 3) for i in range(200)]
        cal_map = fit_position_calibration(train_rows, shrink_n=100.0)
        self.assertIn(3, cal_map)
        self.assertGreaterEqual(cal_map[3]["slope"], 0.75)
        self.assertLessEqual(cal_map[3]["slope"], 1.25)
        self.assertGreaterEqual(apply_position_calibration(4.0, 3, cal_map), 0.0)


if __name__ == "__main__":
    unittest.main()
