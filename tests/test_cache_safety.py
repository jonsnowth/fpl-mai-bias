"""Cache safety & reliability hardening tests (Phase 1).

Covers:
  * Re-entrant _cached() calls with the same key on the same thread (no deadlock).
  * Concurrent single-flight behaviour (fn() invoked once for the same uncached key).
  * Stale-while-revalidate fallback when fn() raises and a stale value exists.
  * Route matching smoke test for match_get_route().

Existing tests in tests/ are not modified or deleted.
"""

from __future__ import annotations

import threading
import time
import unittest

from app import FPLService
from fpl_engine.server import match_get_route


def _run_with_timeout(fn, timeout: float = 5.0):
    """Run ``fn`` in a daemon thread, raising if it does not complete in time.

    This guards the suite against hanging if a re-entrant _cached() call
    accidentally self-deadlocks.
    """
    holder: dict[str, object] = {}

    def target() -> None:
        try:
            holder["value"] = fn()
        except Exception as exc:  # noqa: BLE001 - surface the failure to the caller
            holder["exc"] = exc

    thread = threading.Thread(target=target, daemon=True)
    thread.start()
    thread.join(timeout)
    if thread.is_alive():
        raise AssertionError(f"operation did not complete within {timeout}s (possible deadlock)")
    if "exc" in holder:
        raise holder["exc"]  # type: ignore[misc]
    return holder.get("value")


class TestCacheReentrancy(unittest.TestCase):
    def test_reentrant_cached_same_key_same_thread_does_not_deadlock(self) -> None:
        svc = FPLService()
        log: list[str] = []

        def inner_fn() -> str:
            log.append("inner")
            return "inner-value"

        def outer_fn() -> str:
            log.append("outer")
            # Re-entrant _cached() with the SAME key on the SAME thread while the
            # outer call is mid-computation. Without the thread-local guard this
            # blocks forever on the same single-flight lock.
            inner = svc._cached("reentrant-key", 60, inner_fn)
            log.append(f"outer-got:{inner}")
            return "outer-value"

        result = _run_with_timeout(lambda: svc._cached("reentrant-key", 60, outer_fn))

        self.assertEqual(result, "outer-value")
        self.assertEqual(log, ["outer", "inner", "outer-got:inner-value"])
        # The outer (first to finish) value is the one cached.
        self.assertEqual(svc._resp_cache.get("reentrant-key")[1], "outer-value")
        # The key must have been discarded from the thread-local active set.
        self.assertFalse(_key_in_active(svc, "reentrant-key"))

    def test_reentrant_guard_does_not_break_normal_cache_hit(self) -> None:
        svc = FPLService()
        calls = 0

        def fn() -> str:
            nonlocal calls
            calls += 1
            return "cached-value"

        first = svc._cached("normal-key", 60, fn)
        second = svc._cached("normal-key", 60, fn)
        self.assertEqual(first, "cached-value")
        self.assertEqual(second, "cached-value")
        self.assertEqual(calls, 1)


class TestCacheSingleFlight(unittest.TestCase):
    def test_concurrent_single_flight_invokes_fn_once(self) -> None:
        svc = FPLService()
        calls = 0
        calls_lock = threading.Lock()
        barrier = threading.Barrier(8)
        results: list[int] = []
        results_lock = threading.Lock()

        def slow_fn() -> int:
            nonlocal calls
            with calls_lock:
                calls += 1
            time.sleep(0.05)
            return 7

        def worker() -> None:
            barrier.wait()
            with results_lock:
                results.append(svc._cached("concurrent:key", 60, slow_fn))

        threads = [threading.Thread(target=worker) for _ in range(8)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()

        self.assertEqual(calls, 1, "single-flight should invoke fn() exactly once")
        self.assertEqual(len(results), 8)
        self.assertTrue(all(r == 7 for r in results))

    def test_single_flight_waiters_see_computed_value(self) -> None:
        svc = FPLService()
        latch = threading.Event()
        results: list[str] = []

        def slow_fn() -> str:
            latch.wait()
            return "computed"

        def worker() -> None:
            results.append(svc._cached("latch:key", 60, slow_fn))

        threads = [threading.Thread(target=worker) for _ in range(5)]
        for t in threads:
            t.start()
        latch.set()
        for t in threads:
            t.join()

        self.assertEqual(results, ["computed", "computed", "computed", "computed", "computed"])


class TestCacheStaleFallback(unittest.TestCase):
    def test_stale_fallback_when_fn_raises(self) -> None:
        svc = FPLService()
        # Stale value: older than ttl but still within the stale window.
        svc._resp_cache["stale-key"] = (time.time() - 120, "stored-stale")
        started = threading.Event()

        def raising_fn() -> str:
            started.set()
            raise RuntimeError("compute failed")

        result = svc._cached("stale-key", 60, raising_fn, max_stale=3600)

        self.assertEqual(result, "stored-stale")
        self.assertTrue(started.wait(2), "background refresh fn should still be invoked")

    def test_stale_value_kept_when_background_refresh_raises(self) -> None:
        svc = FPLService()
        svc._resp_cache["stale-key"] = (time.time() - 120, "stored-stale")

        def raising_fn() -> str:
            raise RuntimeError("compute failed")

        # Repeated calls keep serving the stale value even though every refresh fails.
        for _ in range(3):
            self.assertEqual(svc._cached("stale-key", 60, raising_fn, max_stale=3600), "stored-stale")

    def test_cold_miss_fn_raise_propagates(self) -> None:
        svc = FPLService()

        def raising_fn() -> str:
            raise ValueError("boom")

        with self.assertRaises(ValueError):
            svc._cached("cold:fail", 60, raising_fn)

    def test_failed_cold_miss_does_not_cache(self) -> None:
        svc = FPLService()
        calls = 0

        def flaky() -> str:
            nonlocal calls
            calls += 1
            if calls < 2:
                raise ValueError("boom")
            return "recovered"

        with self.assertRaises(ValueError):
            svc._cached("flaky", 60, flaky)
        self.assertEqual(svc._cached("flaky", 60, flaky), "recovered")
        self.assertEqual(calls, 2)


def _key_in_active(svc: FPLService, key: str) -> bool:
    guard = svc._reentrant_guard
    active = getattr(guard, "active", None)
    return key in active if active is not None else False


class TestRouteMatchingSmoke(unittest.TestCase):
    def test_match_get_route_matches_key_get_routes(self) -> None:
        expected = [
            "/api/health",
            "/api/overview",
            "/api/season-wrapped",
            "/api/nbcc-gw-details",
            "/api/fixture-swing",
            "/api/fixtures",
            "/api/standings",
            "/api/backtest",
        ]
        for path in expected:
            with self.subTest(path=path):
                self.assertIsNotNone(
                    match_get_route(path),
                    f"match_get_route({path!r}) returned None",
                )


if __name__ == "__main__":
    unittest.main()
