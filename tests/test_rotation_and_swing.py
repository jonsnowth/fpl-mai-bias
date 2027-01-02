"""Phase 2: Fixture Swing Radar, Rotation Pairs & 6-GW Captain Matrix.

Covers /api/rotation-pairs (swing_radar, rotation_pairs, captain_matrix)
and the compute helpers in fpl_engine/fixture_swing.py.
"""

from __future__ import annotations

import json
import threading
import unittest
import urllib.error
import urllib.request
from http.server import ThreadingHTTPServer
from unittest import mock

from fpl_engine import server
from fpl_engine.fixture_swing import (
    compute_captain_matrix,
    compute_rotation_pairs,
    compute_fixture_swing_radar,
)
from fpl_engine.server import match_get_route


def _mk_cell(gw, fdr, opp, home=True, blank=False, dbl=False):
    if blank:
        return {
            "gw": gw,
            "label": "BLANK",
            "overall_fdr": 5.0,
            "attacking_fdr": 5.0,
            "defensive_fdr": 5.0,
            "is_blank": True,
            "is_double": False,
            "fixtures": [],
        }
    return {
        "gw": gw,
        "label": f"{opp} {'(H)' if home else '(A)'}",
        "overall_fdr": fdr,
        "attacking_fdr": fdr,
        "defensive_fdr": fdr,
        "is_blank": False,
        "is_double": dbl,
        "fixtures": [{"opponent_short": opp, "opponent_name": opp, "is_home": home}],
    }


def _mk_matrix(gws, team_fdrs):
    teams = []
    for tid, (short, fdrs) in team_fdrs.items():
        cells = [_mk_cell(g, f, f"OPP{tid}") for g, f in zip(gws, fdrs)]
        teams.append({"team_id": tid, "short_name": short, "name": f"Team {short}", "cells": cells})
    return {"gws": list(gws), "teams": teams}


def _mk_player(pid, team_id, pos, cost, ep_next, eo=20.0, status="a"):
    return {
        "id": pid,
        "web_name": f"P{pid}",
        "team_id": team_id,
        "element_type": pos,
        "pos": pos,
        "pos_name": {1: "GK", 2: "DEF", 3: "MID", 4: "FWD"}[pos],
        "now_cost": cost,
        "status": status,
        "ep_next": ep_next,
        "next_gw_xpts": ep_next,
        "selected_by_percent": eo,
    }


class TestSwingRadarKeyPlayers(unittest.TestCase):
    def test_buy_and_sell_windows_carry_key_players(self) -> None:
        gws = [10, 11, 12, 13, 14, 15, 16, 17]
        mat = _mk_matrix(
            gws,
            {
                1: ("ARS", [4.5, 4.2, 2.0, 1.8, 2.1, 2.0, 2.5, 2.5]),
                2: ("CHE", [1.8, 2.0, 4.2, 4.0, 3.8, 4.5, 3.5, 3.5]),
            },
        )
        players = {
            10: _mk_player(10, 1, 3, 105, 6.5, 45.0),
            11: _mk_player(11, 1, 3, 85, 5.0, 20.0),
            12: _mk_player(12, 2, 3, 110, 5.5, 30.0),
            13: _mk_player(13, 2, 2, 55, 3.0, 15.0),
        }
        radar = compute_fixture_swing_radar(mat, players_map=players, window=4)

        self.assertIsInstance(radar["gws"], list)
        self.assertGreaterEqual(len(radar["buy_windows"]) + len(radar["sell_windows"]), 1)
        for window in radar["buy_windows"] + radar["sell_windows"]:
            self.assertIn("top_players", window)
            self.assertTrue(1 <= len(window["top_players"]) <= 3)
            for p in window["top_players"]:
                for key in ("id", "web_name", "pos", "now_cost", "selected_by_percent", "xpts"):
                    self.assertIn(key, p, f"missing {key} in {p}")
                self.assertIsInstance(p["id"], int)
                self.assertIsInstance(p["web_name"], str)
                self.assertIn(p["pos"], (1, 2, 3, 4))


class TestRotationPairs(unittest.TestCase):
    def test_clamps_horizon_to_4_and_8(self) -> None:
        gws = [10, 11, 12, 13, 14, 15]
        mat = _mk_matrix(gws, {1: ("ARS", [2.0] * 6), 2: ("CHE", [4.0] * 6)})
        for hz_in, hz_out in ((2, 4), (3, 4), (6, 6), (50, 8)):
            res = compute_rotation_pairs(mat, players_map=None, horizon=hz_in, pos="DEF")
            self.assertEqual(res["horizon"], hz_out, f"horizon {hz_in} should clamp to {hz_out}")
            self.assertEqual(res["pos"], "DEF")
            self.assertEqual(res["gws"], gws[:hz_out])

    def test_handles_gk_def_and_mid(self) -> None:
        gws = [10, 11, 12, 13, 14, 15]
        mat = _mk_matrix(gws, {1: ("ARS", [2.0] * 6), 2: ("CHE", [4.0] * 6)})
        for pos in ("GK", "DEF", "MID"):
            res = compute_rotation_pairs(mat, players_map=None, horizon=6, pos=pos)
            self.assertEqual(res["pos"], pos)
            self.assertEqual(len(res["pairs"]), 1)
            self.assertEqual(res["pairs"][0]["pos"], pos)

    def test_picks_lower_fdr_each_gw_and_ranks_by_average(self) -> None:
        # ARS is easier on odd GWs, CHE on even GWs -> rotation alternates, avg = mean of mins.
        gws = [10, 11, 12, 13, 14, 15]
        mat = _mk_matrix(
            gws,
            {
                1: ("ARS", [2.0, 4.0, 2.0, 4.0, 2.0, 4.0]),
                2: ("CHE", [4.0, 2.0, 4.0, 2.0, 4.0, 2.0]),
                3: ("LIV", [4.8, 4.8, 4.8, 4.8, 4.8, 4.8]),  # hard team, should lose
            },
        )
        res = compute_rotation_pairs(mat, players_map=None, horizon=6, pos="DEF")
        self.assertEqual(len(res["pairs"]), 3)
        best = res["pairs"][0]
        self.assertEqual((best["team_a"]["short_name"], best["team_b"]["short_name"]), ("ARS", "CHE"))
        self.assertAlmostEqual(best["avg_fdr"], 2.0)
        expected_pick = ["team_a", "team_b", "team_a", "team_b", "team_a", "team_b"]
        self.assertEqual([p["pick"] for p in best["picks"]], expected_pick)
        for p, want_fdr in zip(best["picks"], [2.0, 2.0, 2.0, 2.0, 2.0, 2.0]):
            self.assertEqual(p["fdr"], want_fdr)
            self.assertIn(p["pick"], ("team_a", "team_b"))
            self.assertIn("opponent", p)
            self.assertIsInstance(p["home"], bool)
        # A pair involving LIV must rotate away from it every GW.
        liv_pair = next(p for p in res["pairs"] if "LIV" in (p["team_a"]["short_name"], p["team_b"]["short_name"]))
        self.assertTrue(all(pick["team_id"] != 3 for pick in liv_pair["picks"]))
        self.assertGreater(liv_pair["avg_fdr"], best["avg_fdr"])


class TestCaptainMatrix(unittest.TestCase):
    def test_chooses_highest_xpts_captain_each_gw_over_6_gws(self) -> None:
        gws = [10, 11, 12, 13, 14, 15]
        # Team ARS easy on odd GWs, Team CHE easy on even GWs; equal base xPts.
        mat = _mk_matrix(
            gws,
            {
                1: ("ARS", [2.0, 4.0, 2.0, 4.0, 2.0, 4.0]),
                2: ("CHE", [4.0, 2.0, 4.0, 2.0, 4.0, 2.0]),
            },
        )
        players = {
            10: _mk_player(10, 1, 3, 105, 6.0, 45.0),  # Saka-like, ARS
            11: _mk_player(11, 2, 3, 110, 6.0, 30.0),  # Palmer-like, CHE
        }
        res = compute_captain_matrix(mat, players_map=players, horizon=6)
        self.assertEqual(len(res["pairs"]), 1)
        pair = res["pairs"][0]
        self.assertEqual({p["id"] for p in pair["players"]}, {10, 11})
        self.assertEqual(len(pair["gw_picks"]), 6)
        expected = [10, 11, 10, 11, 10, 11]  # ARS easier on 10,12,14; CHE on 11,13,15
        self.assertEqual([p["player_id"] for p in pair["gw_picks"]], expected)
        for p, gw in zip(pair["gw_picks"], gws):
            self.assertIn("web_name", p)
            self.assertEqual(p["xpts"], max(9.0 if gw in (10, 12, 14) else 4.5, 4.5 if gw in (10, 12, 14) else 9.0))
            self.assertIn("fdr", p)
        self.assertAlmostEqual(pair["total_xpts"], 6 * 9.0)
        self.assertTrue(pair["combo_note"] or pair["combo_third"] is None)

    def test_captain_matrix_empty_without_players(self) -> None:
        mat = _mk_matrix([10, 11, 12], {1: ("ARS", [2.0, 2.0, 2.0])})
        res = compute_captain_matrix(mat, players_map=None, horizon=6)
        self.assertEqual(res["pairs"], [])


class TestRotationPairsRoute(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.httpd = ThreadingHTTPServer(("127.0.0.1", 0), server.FPLRequestHandler)
        cls.base = f"http://127.0.0.1:{cls.httpd.server_address[1]}"
        threading.Thread(target=cls.httpd.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls) -> None:
        cls.httpd.shutdown()
        cls.httpd.server_close()

    def setUp(self) -> None:
        self.svc = mock.MagicMock()
        self.svc._cached.side_effect = lambda key, ttl, fn, max_stale=None: fn()
        self.svc.get_rotation_pairs.return_value = {
            "gws": [10, 11],
            "horizon": 6,
            "pos": "DEF",
            "swing_radar": {"buy_windows": [], "sell_windows": [], "pivot_pairs": []},
            "rotation_pairs": {"pairs": []},
            "captain_matrix": {"pairs": []},
        }
        p = mock.patch.object(server, "SERVICE", self.svc)
        p.start()
        self.addCleanup(p.stop)

    def _req(self, path: str) -> tuple[int, object]:
        req = urllib.request.Request(self.base + path)
        try:
            with urllib.request.urlopen(req, timeout=10) as r:
                return r.status, json.loads(r.read())
        except urllib.error.HTTPError as e:
            with e:
                return e.code, json.loads(e.read())

    def test_match_get_route_matches_rotation_pairs(self) -> None:
        self.assertIsNotNone(match_get_route("/api/rotation-pairs"))
        self.assertIsNone(match_get_route("/api/rotation-pair"))

    def test_route_calls_service_once_with_clamped_horizon(self) -> None:
        self.svc.reset_mock()
        status, data = self._req("/api/rotation-pairs?horizon=6&pos=DEF")
        self.assertEqual(status, 200, data)
        self.svc.get_rotation_pairs.assert_called_once_with(horizon=6, pos="DEF")
        self.assertEqual(data["horizon"], 6)
        self.assertEqual(data["pos"], "DEF")

    def test_route_clamps_horizon_before_service(self) -> None:
        self.svc.reset_mock()
        status, _ = self._req("/api/rotation-pairs?horizon=2&pos=GK")
        self.assertEqual(status, 200)
        self.svc.get_rotation_pairs.assert_called_once_with(horizon=4, pos="GK")

        self.svc.reset_mock()
        status, _ = self._req("/api/rotation-pairs?horizon=99&pos=MID")
        self.assertEqual(status, 200)
        self.svc.get_rotation_pairs.assert_called_once_with(horizon=8, pos="MID")

    def test_route_rejects_invalid_pos(self) -> None:
        self.assertEqual(self._req("/api/rotation-pairs?pos=FWD")[0], 400)
        self.svc.get_rotation_pairs.assert_not_called()


if __name__ == "__main__":
    unittest.main()
