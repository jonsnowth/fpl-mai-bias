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


if __name__ == "__main__":
    unittest.main()
