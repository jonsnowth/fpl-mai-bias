"""Offline tests for the bounded in-memory caches."""

from __future__ import annotations

import threading
import time
import unittest

import app
from app import FPLService
from fpl_engine.lru import LRUDict


class TestLRUDict(unittest.TestCase):
    def test_evicts_least_recently_used(self) -> None:
        c = LRUDict(max_entries=3)
        c["a"], c["b"], c["c"] = 1, 2, 3
        _ = c["a"]  # touch a -> b becomes the oldest
        c["d"] = 4
        self.assertEqual(sorted(c.keys()), ["a", "c", "d"])
        self.assertEqual(c.evictions, 1)
        self.assertIsNone(c.get("b"))
        self.assertFalse("b" in c)

    def test_thread_safety_under_load(self) -> None:
        c = LRUDict(max_entries=50)

        def worker(n: int) -> None:
            for i in range(2000):
                c[f"{n}:{i}"] = i
                c.get(f"{n}:{i - 1}")
                for _ in c.keys():
                    break

        threads = [threading.Thread(target=worker, args=(n,)) for n in range(8)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        self.assertLessEqual(len(c), 50)


class TestServiceCache(unittest.TestCase):
    def test_response_cache_is_bounded(self) -> None:
        svc = FPLService()
        svc._resp_cache.max_entries = 10
        for team in range(100):
            svc._cached(f"team_analysis:{team}", 60, lambda t=team: {"team": t})
        self.assertEqual(len(svc._resp_cache), 10)
        self.assertEqual(svc._cached("team_analysis:99", 60, lambda: "recomputed"), {"team": 99})

    def test_very_old_entry_is_recomputed_not_served_stale(self) -> None:
        svc = FPLService()
        svc._resp_cache["k"] = (time.time() - app.RESP_CACHE_MAX_STALE_S - 10, "ancient")
        self.assertEqual(svc._cached("k", 60, lambda: "fresh"), "fresh")

    def test_recently_expired_entry_still_served_stale(self) -> None:
        svc = FPLService()
        svc._resp_cache["k"] = (time.time() - 120, "stale-ok")
        done = threading.Event()

        def refresh() -> str:
            done.set()
            return "fresh"

        self.assertEqual(svc._cached("k", 60, refresh), "stale-ok")
        self.assertTrue(done.wait(2))

    def test_client_cache_is_bounded(self) -> None:
        self.assertIsInstance(FPLService().client._mem_cache, LRUDict)

    def test_single_flight_lock_prevents_duplicate_compute(self) -> None:
        svc = FPLService()
        calls = 0
        calls_lock = threading.Lock()
        barrier = threading.Barrier(4)
        results: list[int] = []

        def slow_fn() -> int:
            nonlocal calls
            with calls_lock:
                calls += 1
            time.sleep(0.08)
            return 42

        def worker() -> None:
            barrier.wait()
            results.append(svc._cached("cold:single_flight", 60, slow_fn))

        threads = [threading.Thread(target=worker) for _ in range(4)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        self.assertEqual(calls, 1)
        self.assertEqual(results, [42, 42, 42, 42])

    def test_send_json_etag_304(self) -> None:
        import io
        from fpl_engine.server import FPLRequestHandler

        def make_handler(headers: dict[str, str]):
            h = FPLRequestHandler.__new__(FPLRequestHandler)
            h.command = "GET"
            h.path = "/api/fixtures"
            h.headers = headers
            h.wfile = io.BytesIO()
            sent: dict[str, object] = {"status": None, "headers": {}}

            def send_response(code: int, message=None) -> None:
                sent["status"] = code

            def send_header(k: str, v: str) -> None:
                sent["headers"][k] = v

            def end_headers() -> None:
                pass

            h.send_response = send_response
            h.send_header = send_header
            h.end_headers = end_headers
            return h, sent

        h1, s1 = make_handler({})
        h1._send_json({"ok": True, "gw": 17})
        self.assertEqual(s1["status"], 200)
        etag = s1["headers"].get("ETag")
        self.assertTrue(etag and str(etag).startswith('W/"'))

        h2, s2 = make_handler({"If-None-Match": str(etag)})
        h2._send_json({"ok": True, "gw": 17})
        self.assertEqual(s2["status"], 304)
        self.assertEqual(h2.wfile.getvalue(), b"")

    def test_players_list_slim_trims_payload(self) -> None:
        from unittest.mock import MagicMock

        svc = FPLService()
        sample_player = {
            "id": 1,
            "web_name": "Saka",
            "full_name": "Bukayo Saka",
            "team_id": 1,
            "team_short": "ARS",
            "pos": 3,
            "pos_name": "MID",
            "now_cost": 100,
            "status": "a",
            "news": "",
            "selected_by_percent": 35.0,
            "form": 6.5,
            "total_points": 90,
            "next_gw_xpts": 6.2,
            "horizon_xpts": 34.0,
            "next_gw_xmins": 90.0,
            "next_gw_range": {"p10": 2, "p50": 5, "p90": 11},
            "rolling": {
                "matches_sampled": 5,
                "last3_xg": 1.2,
                "last3_xgi": 2.0,
                "rolling_mins_avg": 88.0,
                "rolling_xg90": 0.5,
                "rolling_xa90": 0.3,
                "rolling_xgi90": 0.8,
                "rolling_defcon90": 2.1,
                "rolling_pts_pg": 6.0,
                "eff_xgi90": 0.78,
                "eff_defcon90": 2.0,
                "min_profile": {"start_mins": 88.0, "q60": 0.88, "sub_freq": 0.1},
                "pen": {"share": 0.9},
            },
            "gw_xpts": {17: 6.2, 18: 5.8},
            "upcoming_fixtures": [{"gw": 17, "label": "IPS (H)", "fdr": 2.0, "is_blank": False, "is_double": False, "dc_prob": 0.0}],
            "goals_scored": 5,
            "assists": 6,
            "expected_goals": 4.5,
            "minutes": 900,
            "bps": 250,
            "points_per_game": 6.0,
        }
        svc._load_projections = MagicMock(return_value=({}, [], {"next_gw": 17}, {"players": {1: sample_player}}))
        svc.client.get_understat_epl_players = MagicMock(return_value={})
        full = svc.get_players_list(limit=10, slim=False)["players"][0]
        slim = svc.get_players_list(limit=10, slim=True)["players"][0]
        self.assertIn("explain", full)
        self.assertIn("shots_pg", full)
        self.assertNotIn("explain", slim)
        self.assertNotIn("shots_pg", slim)
        self.assertNotIn("min_profile", slim["rolling"])
        self.assertIn("rolling_xgi90", slim["rolling"])


if __name__ == "__main__":
    unittest.main()
