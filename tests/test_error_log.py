"""Offline tests for the client error collector."""

from __future__ import annotations

import io
import json
import unittest
from unittest import mock

from fpl_engine.error_log import MAX_PER_IP_PER_MIN, ClientErrorLog


class TestClientErrorLog(unittest.TestCase):
    def test_groups_and_truncates(self) -> None:
        log = ClientErrorLog()
        with mock.patch("sys.stdout", new=io.StringIO()):
            for _ in range(3):
                log.add({"kind": "error", "message": "x is undefined", "source": "/app.js", "line": 10}, "1.1.1.1")
            log.add({"kind": "api", "message": "500 boom", "source": "/api/team/1"}, "2.2.2.2")
            log.add({"kind": "error", "message": "y" * 5000}, "3.3.3.3")
        s = log.summary()
        self.assertEqual(s["total"], 5)
        self.assertEqual(s["groups"][0]["count"], 3)
        self.assertEqual(s["groups"][0]["where"], "/app.js:10")
        self.assertTrue(all(len(g["message"]) <= 300 for g in s["groups"]))

    def test_rate_limit_per_ip_and_empty_message(self) -> None:
        log = ClientErrorLog()
        with mock.patch("sys.stdout", new=io.StringIO()):
            accepted = sum(log.add({"message": f"m{i}"}, "9.9.9.9") for i in range(MAX_PER_IP_PER_MIN + 5))
            self.assertFalse(log.add({"message": ""}, "8.8.8.8"))
        self.assertEqual(accepted, MAX_PER_IP_PER_MIN)

    def test_ring_buffer_bounded(self) -> None:
        log = ClientErrorLog(max_reports=5)
        with mock.patch("sys.stdout", new=io.StringIO()):
            for i in range(12):
                log.add({"message": f"m{i}"}, f"10.0.0.{i}")
        self.assertEqual(log.summary()["total"], 5)


class TestEndpoints(unittest.TestCase):
    def test_client_errors_hidden_without_token(self) -> None:
        import app

        self.assertEqual(app.ADMIN_TOKEN, "")  # default: the read endpoint is disabled (404)
        self.assertTrue(json.dumps(app.CLIENT_ERRORS.summary()))


if __name__ == "__main__":
    unittest.main()
