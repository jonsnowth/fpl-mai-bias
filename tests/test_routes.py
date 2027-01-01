"""HTTP route table: every endpoint reaches the right FPLService call, offline (service mocked)."""

import json
import threading
import unittest
import urllib.error
import urllib.request
from http.server import ThreadingHTTPServer
from unittest import mock

from fpl_engine import server
from fpl_engine.client import FPLAPIError
from fpl_engine.server import Query, match_get_route

GET_CASES = [
    # (path, service method that must be called, expected args/kwargs subset)
    ("/api/overview", "get_overview", None),
    ("/api/team/123?horizon=3", "get_team_analysis", {"team_id": 123, "horizon": 3}),
    ("/api/team/123?ft=2&bank=5", "get_team_analysis", {"ft_override": 2, "bank_override": 5}),
    ("/api/transfers/9?horizon=99", "get_transfer_recommendations", {"team_id": 9, "horizon": 38}),
    ("/api/chip-plan/9", "get_chip_plan", None),
    ("/api/creator/77", "get_creator_team", None),
    ("/api/fixtures?horizon=8", "get_fixtures_data", {"horizon": 8}),
    ("/api/standings", "get_standings_data", None),
    ("/api/league/314", "get_league_standings", None),
    ("/api/league/314/rivals?team=100&scope=top", "get_league_rivals", None),
    ("/api/player-history/5", "get_player_history", None),
    ("/api/gw-review/9?gw=12", "get_gw_review", None),
    ("/api/live/9", "get_live_team_points", None),
    ("/api/players?pos=3&q=salah&sort=form", "get_players_list", {"pos": 3, "query": "salah", "sort_by": "form"}),
    ("/api/compare?id1=1&id2=2", "compare_players", None),
    ("/api/injuries?min_eo=5&status=injured", "get_injuries_report", {"min_eo": 5.0, "status_filter": "injured"}),
    ("/api/set-pieces", "get_set_piece_matrix", None),
    ("/api/backtest", "get_model_backtest", None),
]


def _fake_service() -> mock.MagicMock:
    svc = mock.MagicMock()
    svc._cached.side_effect = lambda key, ttl, fn, max_stale=None: fn()
    svc._resp_cache = svc.client._mem_cache = mock.MagicMock(__len__=lambda s: 0, max_entries=1, evictions=0)
    return svc


class TestRouteTable(unittest.TestCase):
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
        self.svc = _fake_service()
        p = mock.patch.object(server, "SERVICE", self.svc)
        p.start()
        self.addCleanup(p.stop)

    def _req(self, path: str, body: dict | None = None) -> tuple[int, object]:
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(self.base + path, data=data)
        try:
            with urllib.request.urlopen(req, timeout=10) as r:
                return r.status, json.loads(r.read())
        except urllib.error.HTTPError as e:
            with e:
                return e.code, json.loads(e.read())

    def test_every_get_route_calls_its_service_method(self) -> None:
        for path, method, expect in GET_CASES:
            with self.subTest(path=path):
                self.svc.reset_mock()
                getattr(self.svc, method).return_value = {"route": method}
                status, data = self._req(path)
                self.assertEqual(status, 200, data)
                self.assertEqual(data, {"route": method})
                call = getattr(self.svc, method).call_args
                for k, v in (expect or {}).items():
                    self.assertEqual(call.kwargs[k], v)

    def test_post_routes(self) -> None:
        self.svc.simulate_transfers.return_value = {"sim": 1}
        self.svc.optimize_squad.return_value = {"opt": 1}
        self.assertEqual(self._req("/api/simulate-transfers", {"a": 1}), (200, {"sim": 1}))
        self.svc.simulate_transfers.assert_called_once_with({"a": 1}, model_weights=None)
        self.assertEqual(self._req("/api/optimize-squad", {}), (200, {"opt": 1}))
        self.assertEqual(self._req("/api/nope", {})[0], 404)

    def test_errors_map_to_status_codes(self) -> None:
        self.assertEqual(self._req("/api/does-not-exist")[0], 404)
        self.assertEqual(self._req("/api/compare?id1=1")[0], 400)
        self.assertEqual(self._req("/api/league/1/rivals")[0], 400)  # team is required
        self.assertEqual(self._req("/api/league/1/rivals?team=1&scope=bad")[0], 400)
        self.assertEqual(self._req("/api/team/1?horizon=abc")[0], 400)
        self.svc.get_league_standings.side_effect = FPLAPIError("gone", status_code=404)
        self.assertEqual(self._req("/api/league/1"), (404, {"error": "gone"}))
        self.svc.get_overview.side_effect = RuntimeError("boom")
        self.assertEqual(self._req("/api/overview")[0], 500)

    def test_client_errors_hidden_without_admin_token(self) -> None:
        self.assertEqual(self._req("/api/client-errors")[0], 404)

    def test_cache_stats(self) -> None:
        status, data = self._req("/api/cache-stats")
        self.assertEqual(status, 200)
        self.assertIn("resp_cache", data)

    def test_live_injury_news_route(self) -> None:
        status, data = self._req("/api/live-injury-news")
        self.assertEqual(status, 200)
        self.assertIn("items", data)
        self.assertIn("summary", data)

    def test_standings_gw_range_filter(self) -> None:
        from unittest.mock import MagicMock
        from fpl_engine.services.league import LeagueMixin

        class _DummyLeague(LeagueMixin):
            def __init__(self) -> None:
                self.client = MagicMock()

        svc = _DummyLeague()
        svc.client.get_bootstrap.return_value = {
            "events": [{"id": 1, "is_current": False}, {"id": 6, "is_current": True}],
            "teams": [
                {"id": 1, "short_name": "ARS", "name": "Arsenal"},
                {"id": 2, "short_name": "LIV", "name": "Liverpool"},
            ],
            "elements": [
                {"team": 1, "minutes": 540, "expected_goals": 10.0, "expected_goals_conceded": 4.0},
                {"team": 2, "minutes": 540, "expected_goals": 8.0, "expected_goals_conceded": 6.0},
            ],
        }
        svc.client.get_fixtures.return_value = [
            {"event": 1, "finished": True, "team_h": 1, "team_a": 2, "team_h_score": 2, "team_a_score": 0, "kickoff_time": "2026-08-15T14:00:00Z"},
            {"event": 5, "finished": True, "team_h": 2, "team_a": 1, "team_h_score": 3, "team_a_score": 1, "kickoff_time": "2026-09-15T14:00:00Z"},
            {"event": 6, "finished": True, "team_h": 2, "team_a": 1, "team_h_score": 1, "team_a_score": 0, "kickoff_time": "2026-09-22T14:00:00Z"},
        ]

        full = svc.get_standings_data()
        self.assertEqual(full["max_gw"], 6)
        self.assertFalse(full["is_filtered"])
        self.assertEqual(full["all"][0]["team_short"], "LIV")
        self.assertEqual(full["all"][0]["pts"], 6)

        rng = svc.get_standings_data(from_gw=5, to_gw=6)
        self.assertTrue(rng["is_filtered"])
        self.assertEqual(rng["from_gw"], 5)
        self.assertEqual(rng["to_gw"], 6)
        self.assertEqual(rng["all"][0]["team_short"], "LIV")
        self.assertEqual(rng["all"][0]["p"], 2)
        self.assertEqual(rng["all"][0]["pts"], 6)
        self.assertEqual(rng["all"][1]["pts"], 0)

        # Reversed bounds swap cleanly (5..1 -> 1..1 or 5..1 -> 1..5)
        rev = svc.get_standings_data(from_gw=5, to_gw=1)
        self.assertEqual((rev["from_gw"], rev["to_gw"]), (1, 5))
        self.assertEqual(rev["all"][0]["p"], 2)
        self.assertEqual(rev["all"][0]["pts"], 3)


class TestQuery(unittest.TestCase):
    def test_bias_is_clamped(self) -> None:
        self.assertEqual(Query("bias=1:9,2:-9,3:0").bias(), {1: 3.0, 2: -2.0})

    def test_model_weights(self) -> None:
        mw = Query("mw=1,2,3,4,5,6,7").mw()
        self.assertEqual(mw["prev_max"], 1.0)
        self.assertEqual(mw["venue"], 7.0)
        self.assertIsNone(Query("mw=1,2").mw())
        self.assertIsNone(Query("mw=a,b,c,d,e,f,g").mw())

    def test_unknown_paths_do_not_match(self) -> None:
        self.assertIsNone(match_get_route("/api/team/abc"))
        self.assertIsNone(match_get_route("/api/team/1/extra"))


if __name__ == "__main__":
    unittest.main()

class TestTransferRefresh(unittest.TestCase):
    def test_refresh_keeps_shared_forecast_and_other_recommendations(self):
        handler, match = match_get_route("/api/transfers/9")
        service = mock.MagicMock()
        service._resp_cache = {"base_proj:shared": object(), "transfers:other": object()}
        service._cached.side_effect = lambda key, ttl, compute, **opts: compute()
        with mock.patch.object(server, "SERVICE", service):
            handler(None, match, Query("horizon=5"))
            key = service._cached.call_args.args[0]
            service._resp_cache[key] = object()
            handler(None, match, Query("horizon=5&force_refresh=1"))
        self.assertEqual(service._cached.call_args.args[0], key)
        self.assertNotIn(key, service._resp_cache)
        self.assertIn("base_proj:shared", service._resp_cache)
        self.assertIn("transfers:other", service._resp_cache)
        self.assertEqual(service.get_transfer_recommendations.call_count, 2)
