"""Edge cases: Double GWs, blank GWs, mid-season transfers, FPL API retry/backoff."""

import tempfile
import unittest
from unittest import mock

import requests

from fpl_engine import client as client_mod
from fpl_engine.client import FPLAPIError, FPLClient
from fpl_engine.model import build_player_projections, summary_for_current_team

TEAMS = [1, 2, 3, 4]


def _element(eid, team, pos=3):
    return {
        "id": eid, "team": team, "element_type": pos, "web_name": f"P{eid}", "first_name": "", "second_name": f"P{eid}",
        "now_cost": 60, "minutes": 900, "starts": 10, "status": "a", "chance_of_playing_next_round": None,
        "expected_goals_per_90": 0.4, "expected_assists_per_90": 0.2, "expected_goal_involvements_per_90": 0.6,
        "defensive_contribution_per_90": 5.0, "saves_per_90": 0.0, "bps": 200, "total_points": 60,
        "expected_goals": 4.0, "form": "5.0", "selected_by_percent": "10.0", "yellow_cards": 0,
    }


def _world(dgw_team=None, blank_team=None):
    """10 finished GWs of round-robin results, then GW11 with an optional double / blank."""
    bootstrap = {
        "teams": [{"id": t, "name": f"T{t}", "short_name": f"T{t}", "strength": 3} for t in TEAMS],
        "elements": [_element(10 + t, t) for t in TEAMS],
        "events": [{"id": g, "is_current": g == 10, "is_next": g == 11, "finished": g <= 10} for g in range(1, 39)],
    }
    fixtures, fid = [], 1
    for g in range(1, 11):
        pairs = [(1, 2), (3, 4)] if g % 2 else [(1, 3), (2, 4)]
        for h, a in pairs:
            fixtures.append({"id": fid, "event": g, "team_h": h, "team_a": a, "team_h_score": 2, "team_a_score": 1,
                             "finished": True, "kickoff_time": f"2026-0{1 + g // 5}-{10 + g:02d}T15:00:00Z",
                             "team_h_difficulty": 3, "team_a_difficulty": 3})
            fid += 1
    for h, a in [(1, 2), (3, 4)]:
        if blank_team in (h, a):
            continue
        fixtures.append({"id": fid, "event": 11, "team_h": h, "team_a": a, "finished": False,
                         "kickoff_time": "2026-04-01T15:00:00Z", "team_h_difficulty": 3, "team_a_difficulty": 3})
        fid += 1
    if dgw_team:
        opp = 4 if dgw_team != 4 else 3
        fixtures.append({"id": fid, "event": 11, "team_h": opp, "team_a": dgw_team, "finished": False,
                         "kickoff_time": "2026-04-03T15:00:00Z", "team_h_difficulty": 3, "team_a_difficulty": 3})
    return bootstrap, fixtures


class DoubleAndBlankGwTest(unittest.TestCase):
    def test_double_gw_two_fixtures_each_with_valid_probabilities(self):
        b, f = _world(dgw_team=1)
        proj = build_player_projections(b, f, {}, 11, horizon=1)
        fxs = proj["by_team_gw"][1][11]
        self.assertEqual(len(fxs), 2)
        for fx in fxs:
            self.assertAlmostEqual(fx["win_prob"] + fx["draw_prob"] + fx["loss_prob"], 1.0, places=2)
            self.assertTrue(0.0 < fx["cs_prob"] < 1.0)
        p = proj["players"][11]
        self.assertTrue(p["upcoming_fixtures"][0]["is_double"])

    def test_double_gw_scores_more_than_single_and_blank_scores_zero(self):
        b, f = _world()
        single = build_player_projections(b, f, {}, 11, horizon=1)["players"][11]["next_gw_xpts"]
        b, f = _world(dgw_team=1)
        double = build_player_projections(b, f, {}, 11, horizon=1)["players"][11]["next_gw_xpts"]
        self.assertGreater(double, single * 1.5)
        b, f = _world(blank_team=1)
        blank = build_player_projections(b, f, {}, 11, horizon=1)["players"][11]
        self.assertEqual(blank["next_gw_xpts"], 0.0)
        self.assertTrue(blank["upcoming_fixtures"][0]["is_blank"])


class MidSeasonTransferTest(unittest.TestCase):
    def setUp(self):
        self.b, self.f = _world()
        self.fx = {x["id"]: x for x in self.f}

    def _row(self, fixture_id, team):
        fx = self.fx[fixture_id]
        return {"fixture": fixture_id, "was_home": fx["team_h"] == team, "minutes": 90,
                "kickoff_time": fx["kickoff_time"], "expected_goals": "0.1"}

    def test_drops_rows_from_previous_club(self):
        # Team 1 for fixtures of GW1-6, then team 3 for GW7-10
        rows = [self._row(fid, 1) for fid in (1, 3, 5, 7, 9, 11)]
        rows += [self._row(fid, 3) for fid in (14, 15, 18, 19)]
        summary, dropped = summary_for_current_team({"history": rows}, 3, self.fx)
        self.assertEqual(dropped, 6)
        self.assertEqual(len(summary["history"]), 4)

    def test_keeps_full_history_when_too_few_new_club_matches(self):
        rows = [self._row(fid, 1) for fid in (1, 3, 5)] + [self._row(14, 3)]
        summary, dropped = summary_for_current_team({"history": rows}, 3, self.fx)
        self.assertEqual(dropped, 0)
        self.assertEqual(len(summary["history"]), 4)

    def test_projection_warns_about_transfer(self):
        rows = [self._row(fid, 1) for fid in (1, 3, 5, 7, 9, 11)] + [self._row(fid, 3) for fid in (14, 15, 18, 19)]
        b = dict(self.b)
        b["elements"] = [dict(e) for e in b["elements"]]
        b["elements"][2]["team"] = 3  # element 13 now plays for team 3
        proj = build_player_projections(b, self.f, {13: {"history": rows}}, 11, horizon=1)
        self.assertTrue(any("ย้ายทีม" in w for w in proj["players"][13]["warnings"]))


class _Resp:
    def __init__(self, status, payload=None, headers=None):
        self.status_code, self._payload, self.headers = status, payload, headers or {}

    def json(self):
        return self._payload


class RetryBackoffTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.c = FPLClient(cache_dir=self.tmp.name)
        self.sleep = mock.patch.object(client_mod.time, "sleep").start()
        self.addCleanup(mock.patch.stopall)
        self.addCleanup(self.tmp.cleanup)

    def _session(self, responses):
        s = mock.Mock()
        s.get.side_effect = responses
        self.c._local.session = s
        return s

    def test_retries_503_then_succeeds(self):
        s = self._session([_Resp(503), _Resp(503), _Resp(200, {"ok": 1})])
        self.assertEqual(self.c.get_bootstrap(), {"ok": 1})
        self.assertEqual(s.get.call_count, 3)
        self.assertEqual(self.sleep.call_count, 2)

    def test_honours_retry_after_on_429(self):
        self._session([_Resp(429, headers={"Retry-After": "5"}), _Resp(200, {"ok": 1})])
        self.c.get_fixtures()
        self.assertGreaterEqual(self.sleep.call_args[0][0], 5)

    def test_serves_stale_disk_cache_when_api_keeps_failing(self):
        self._session([_Resp(200, {"v": "old"})])
        self.c.get_bootstrap()
        self.c._mem_cache.clear() if hasattr(self.c._mem_cache, "clear") else None
        self._session([_Resp(503)] * 10)
        self.assertEqual(self.c.get_bootstrap(force_refresh=True), {"v": "old"})

    def test_raises_503_without_cache_and_404_is_not_retried(self):
        self._session([requests.ConnectionError("down")] * 10)
        with self.assertRaises(FPLAPIError) as ctx:
            self.c.get_entry(1)
        self.assertEqual(ctx.exception.status_code, 503)
        s = self._session([_Resp(404)])
        with self.assertRaises(FPLAPIError):
            self.c.get_entry(2)
        self.assertEqual(s.get.call_count, 1)


if __name__ == "__main__":
    unittest.main()
