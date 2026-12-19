"""Unit & integration tests for FPL Strategist Pro engine and service."""

from __future__ import annotations

import unittest

from app import FPLService
from fpl_engine.client import FPLAPIError
from fpl_engine.optimizer import optimize_squad_from_scratch, validate_squad
from fpl_engine.valuation import (
    calculate_selling_price,
    get_available_chips,
    infer_free_transfers,
)


class TestValuation(unittest.TestCase):
    def test_selling_price_rules(self) -> None:
        # Unchanged
        self.assertEqual(calculate_selling_price(50, 50), 50)
        # Loss -> full drop
        self.assertEqual(calculate_selling_price(60, 57), 57)
        # Even profit (+0.4m -> +0.2m)
        self.assertEqual(calculate_selling_price(50, 54), 52)
        # Odd profit (+0.5m -> +0.2m rounded down)
        self.assertEqual(calculate_selling_price(50, 55), 52)
        # +0.1m profit -> 0 gain
        self.assertEqual(calculate_selling_price(75, 76), 75)

    def test_infer_free_transfers_rollover_and_wildcard(self) -> None:
        history = [
            {"event": 1, "event_transfers": 0, "event_transfers_cost": 0},
            {"event": 2, "event_transfers": 0, "event_transfers_cost": 0},  # -> 2 FT for GW3
            {"event": 3, "event_transfers": 0, "event_transfers_cost": 0},  # -> 3 FT for GW4
            {"event": 4, "event_transfers": 0, "event_transfers_cost": 0},  # WC preserves 3 FT for GW5
            {"event": 5, "event_transfers": 1, "event_transfers_cost": 0},  # 3-1+1 = 3 FT for GW6
            {"event": 6, "event_transfers": 0, "event_transfers_cost": 0},  # -> 4 FT
            {"event": 7, "event_transfers": 0, "event_transfers_cost": 0},  # -> 5 FT (cap)
            {"event": 8, "event_transfers": 0, "event_transfers_cost": 0},  # -> still 5 FT
        ]
        chips = [{"name": "wildcard", "event": 4}]
        self.assertEqual(infer_free_transfers(history, chips, max_ft=5), 5)

        # Taking a hit resets FT to 1
        history_hit = [
            {"event": 1, "event_transfers": 0, "event_transfers_cost": 0},
            {"event": 2, "event_transfers": 2, "event_transfers_cost": 4},
        ]
        self.assertEqual(infer_free_transfers(history_hit, [], max_ft=5), 1)

    def test_double_set_chips_window(self) -> None:
        bootstrap_chips = [
            {"name": "wildcard", "start_event": 2, "stop_event": 19},
            {"name": "wildcard", "start_event": 20, "stop_event": 38},
            {"name": "bboost", "start_event": 1, "stop_event": 19},
            {"name": "bboost", "start_event": 20, "stop_event": 38},
        ]
        used = [{"name": "wildcard", "event": 6}]
        avail_gw14 = {c["name"]: c["available"] for c in get_available_chips(bootstrap_chips, used, 14)}
        self.assertFalse(avail_gw14["wildcard"])
        self.assertTrue(avail_gw14["bboost"])

        avail_gw21 = {c["name"]: c["available"] for c in get_available_chips(bootstrap_chips, used, 21)}
        self.assertTrue(avail_gw21["wildcard"])
        self.assertTrue(avail_gw21["bboost"])


class TestLiveIntegration(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.service = FPLService()

    def test_team_100_analysis_and_transfers(self) -> None:
        try:
            team_data = self.service.get_team_analysis(100, horizon=5)
        except FPLAPIError as exc:
            if exc.status_code in (429, 500, 502, 503, 504):
                self.skipTest(f"Live FPL API temporarily unavailable ({exc.status_code})")
            raise
        lu = team_data["lineup"]
        self.assertEqual(len(lu["starters"]), 11)
        self.assertEqual(len(lu["bench"]), 4)
        all_ids = [p["id"] for p in lu["starters"] + lu["bench"]]
        self.assertEqual(len(set(all_ids)), 15)

        try:
            tr = self.service.get_transfer_recommendations(100, horizon=5)
        except FPLAPIError as exc:
            if exc.status_code in (429, 500, 502, 503, 504):
                self.skipTest(f"Live FPL API temporarily unavailable ({exc.status_code})")
            raise
        self.assertIsNotNone(tr["best_free_plan"])
        self.assertGreater(len(tr["top_alternatives"]), 0)

        # Verify every recommended transfer plan obeys FPL squad & budget rules
        _, _, _, proj = self.service._load_projections(extra_ids=all_ids, horizon=5)
        for plan in tr["top_alternatives"]:
            self.assertGreaterEqual(plan["bank_after"], 0)
            ok, errs, _ = validate_squad(plan["new_squad_ids"], proj["players"])
            self.assertTrue(ok, f"Invalid transfer squad: {errs}")

    def test_wildcard_and_freehit_optimizers(self) -> None:
        try:
            _, _, _, proj = self.service._load_projections(horizon=6)
        except FPLAPIError as exc:
            if exc.status_code in (429, 500, 502, 503, 504):
                self.skipTest(f"Live FPL API temporarily unavailable ({exc.status_code})")
            raise
        wc = optimize_squad_from_scratch(
            proj["players"], proj["gws"], mode="wildcard", budget=1000
        )
        self.assertTrue(wc["valid"], wc.get("errors"))
        self.assertLessEqual(wc["total_cost"], 1000)
        ok, errs, _ = validate_squad(wc["squad_ids"], proj["players"], budget_limit=1000)
        self.assertTrue(ok, errs)

        fh = optimize_squad_from_scratch(
            proj["players"], proj["gws"], mode="freehit", budget=1000
        )
        self.assertTrue(fh["valid"], fh.get("errors"))
        self.assertLessEqual(fh["total_cost"], 1000)

    def test_fixtures_matrix(self) -> None:
        fx = self.service.get_fixtures_data(horizon=6)
        self.assertEqual(len(fx["teams"]), 20)
        self.assertEqual(len(fx["gws"]), 6)


if __name__ == "__main__":
    unittest.main()
