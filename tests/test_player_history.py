"""Offline test for /api/player-history service method."""

from __future__ import annotations

import unittest
from unittest import mock

from app import FPLService


class TestPlayerHistory(unittest.TestCase):
    def test_last6_and_next5_with_double_gw(self) -> None:
        svc = FPLService()
        boot = {
            "teams": [{"id": i, "short_name": f"T{i}"} for i in range(1, 21)],
            "elements": [{"id": 7, "web_name": "Saka"}],
        }
        hist = [
            {"round": g, "opponent_team": g % 20 + 1, "was_home": g % 2 == 0, "minutes": 90, "total_points": g,
             "expected_goals": "0.31", "expected_assists": "0.12", "expected_goal_involvements": "0.43", "bps": 20}
            for g in range(1, 15)
        ]
        fixtures = [
            {"event": 15, "team_h": 1, "team_a": 5, "is_home": True, "difficulty": 2},
            {"event": 16, "team_h": 9, "team_a": 1, "is_home": False, "difficulty": 4},
            {"event": 16, "team_h": 1, "team_a": 3, "is_home": True, "difficulty": 3},
            {"event": 17, "team_h": 1, "team_a": 4, "is_home": True, "difficulty": 2},
            {"event": None, "team_h": 6, "team_a": 1, "is_home": False, "difficulty": 3},
            {"event": 19, "team_h": 1, "team_a": 8, "is_home": True, "difficulty": 2},
        ]
        proj = {"players": {7: {"gw_xpts": {15: 6.1, 16: 9.4, 17: 5.2}}}}
        with mock.patch.multiple(
            svc.client,
            get_bootstrap=mock.Mock(return_value=boot),
            get_element_summary=mock.Mock(return_value={"history": hist, "fixtures": fixtures}),
        ), mock.patch.object(FPLService, "_load_projections", return_value=(None, None, None, proj)):
            r = svc.get_player_history(7)
        self.assertEqual([m["gw"] for m in r["past"]], [9, 10, 11, 12, 13, 14])
        self.assertEqual(r["past"][-1]["xgi"], 0.43)
        up = r["upcoming"]
        self.assertEqual(len(up), 5)
        self.assertEqual([u["xpts"] for u in up], [6.1, 9.4, None, 5.2, None])  # DGW total shown once
        self.assertEqual(up[1]["opponent"], "T9")
        self.assertFalse(up[1]["home"])

    def test_compare_players_gw_history(self) -> None:
        svc = FPLService()
        boot = {
            "teams": [{"id": i, "short_name": f"T{i}"} for i in range(1, 21)],
            "elements": [
                {"id": 7, "web_name": "Saka"},
                {"id": 11, "web_name": "Salah"},
            ],
        }
        hist7 = [
            {"round": 10, "minutes": 90, "expected_goals": "0.40", "expected_assists": "0.20",
             "expected_goal_involvements": "0.60", "goals_scored": 1, "assists": 0,
             "total_points": 8, "defensive_contribution": "0.0"},
            {"round": 12, "minutes": 90, "expected_goals": "0.30", "expected_assists": "0.10",
             "expected_goal_involvements": "0.40", "goals_scored": 0, "assists": 1,
             "total_points": 6, "defensive_contribution": "0.0"},
            {"round": 11, "minutes": 45, "expected_goals": "0.10", "expected_assists": "0.00",
             "expected_goal_involvements": "0.10", "goals_scored": 0, "assists": 0,
             "total_points": 2, "defensive_contribution": "0.0"},
        ]
        hist11 = [
            {"round": 10, "minutes": 90, "expected_goals": "0.50", "expected_assists": "0.30",
             "expected_goal_involvements": "0.80", "goals_scored": 2, "assists": 0,
             "total_points": 10, "defensive_contribution": "0.0"},
            {"round": 12, "minutes": 90, "expected_goals": "0.20", "expected_assists": "0.10",
             "expected_goal_involvements": "0.30", "goals_scored": 1, "assists": 0,
             "total_points": 6, "defensive_contribution": "0.0"},
        ]
        fixtures = []
        proj = {"gws": [10, 11, 12], "players": {
            7: {"id": 7, "web_name": "Saka", "team_short": "T1", "horizon_xpts": 4.0, "next_gw_xpts": 2.0, "next_gw_xmins": 90.0, "rolling": {}, "upcoming_fixtures": []},
            11: {"id": 11, "web_name": "Salah", "team_short": "T2", "horizon_xpts": 5.0, "next_gw_xpts": 2.5, "next_gw_xmins": 90.0, "rolling": {}, "upcoming_fixtures": []},
        }}

        def summary(pid):
            return {"history": hist7 if pid == 7 else hist11, "fixtures": fixtures}

        with mock.patch.multiple(
            svc.client,
            get_bootstrap=mock.Mock(return_value=boot),
            get_element_summary=mock.Mock(side_effect=summary),
        ), mock.patch.object(FPLService, "_load_projections", return_value=(None, None, None, proj)):
            r = svc.compare_players(7, 11)

        self.assertEqual(len(r["player1"]["gw_history"]), 3)
        self.assertEqual(len(r["player2"]["gw_history"]), 2)
        # Sorted ascending by gw
        self.assertEqual([h["gw"] for h in r["player1"]["gw_history"]], [10, 11, 12])
        self.assertEqual([h["gw"] for h in r["player2"]["gw_history"]], [10, 12])
        # Expected fields present
        p1_last = r["player1"]["gw_history"][-1]
        self.assertEqual(set(p1_last.keys()), {"gw", "minutes", "xg", "xa", "xgi", "goals", "assists", "points", "defcon"})
        self.assertEqual(p1_last["xg"], 0.3)
        self.assertEqual(p1_last["xa"], 0.1)
        self.assertEqual(p1_last["xgi"], 0.4)
        self.assertEqual(p1_last["defcon"], 0.0)
        # xgi falls back to xg + xa when not provided
        self.assertEqual(r["player1"]["gw_history"][0]["xgi"], 0.6)


if __name__ == "__main__":
    unittest.main()
