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


if __name__ == "__main__":
    unittest.main()
