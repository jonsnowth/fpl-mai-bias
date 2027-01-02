"""Unit tests for Season Wrapped & Manager Analytics (สรุปฟอร์มทั้งฤดูกาล + การ์ดแชร์).

Covers: KPIs, green/red arrows, trajectory, chip summary, archetype classification,
mid-season starter, and the 0-chip edge case. No network is used.
"""

from __future__ import annotations

import unittest

from fpl_engine.service import FPLService
from fpl_engine.services.team import TeamMixin, compute_season_wrapped_detail


class _DummyClient:
    def __init__(self, bootstrap, entry, history, transfers) -> None:
        self.bootstrap = bootstrap
        self.entry = entry
        self.history = history
        self.transfers = transfers
        self.calls = {"bootstrap": 0, "entry": 0, "history": 0, "transfers": 0}

    def get_bootstrap(self):
        self.calls["bootstrap"] += 1
        return self.bootstrap

    def get_entry(self, team_id):
        self.calls["entry"] += 1
        return self.entry

    def get_entry_history(self, team_id):
        self.calls["history"] += 1
        return self.history

    def get_entry_transfers(self, team_id):
        self.calls["transfers"] += 1
        return self.transfers


BASE_BOOTSTRAP = {
    "total_players": 5_000_000,
    "events": [
        {"id": 1, "average_entry_score": 55.0, "finished": True},
        {"id": 2, "average_entry_score": 48.0, "finished": True},
        {"id": 3, "average_entry_score": 62.0, "finished": True},
    ],
}

ENTRY = {
    "id": 7,
    "name": "My FC",
    "player_first_name": "Jane",
    "player_last_name": "Doe",
    "summary_overall_points": 200,
    "summary_overall_rank": 12345,
}

# A typical 3-GW slice: two hit weeks, one Bench Boost week, rank up then down.
HISTORY = {
    "current": [
        {"event": 1, "points": 60, "total_points": 60, "overall_rank": 400000, "points_on_bench": 4, "event_transfers_cost": 0},
        {"event": 2, "points": 80, "total_points": 140, "overall_rank": 150000, "points_on_bench": 2, "event_transfers_cost": 4},
        {"event": 3, "points": 50, "total_points": 190, "overall_rank": 200000, "points_on_bench": 2, "event_transfers_cost": 4},
    ],
    "chips": [{"name": "bboost", "event": 2}],
}

TRANSFERS = [
    {"event": 2, "element_out": 10, "element_in": 20},
    {"event": 2, "element_out": 11, "element_in": 21},
    {"event": 3, "element_out": 12, "element_in": 22},
]


def _make_detail() -> dict:
    return compute_season_wrapped_detail(7, ENTRY, HISTORY, TRANSFERS, BASE_BOOTSTRAP)


TRAJECTORY_KEYS = {"gw", "points", "avg_points", "net_points", "total_points", "overall_rank",
                   "rank_delta", "transfers", "hit", "bench_points", "chip"}


class TestSeasonWrappedDetail(unittest.TestCase):
    def test_team_profile_and_total_players(self) -> None:
        d = _make_detail()
        self.assertEqual(d["team"]["id"], 7)
        self.assertEqual(d["team"]["name"], "My FC")
        self.assertEqual(d["team"]["player_name"], "Jane Doe")
        self.assertEqual(d["team"]["overall_points"], 200)
        self.assertEqual(d["team"]["overall_rank"], 12345)
        self.assertEqual(d["team"]["total_players"], 5_000_000)

    def test_overview_kpis(self) -> None:
        d = _make_detail()
        ov = d["overview"]
        self.assertEqual(ov["gws_played"], 3)
        self.assertEqual(ov["avg_points"], 63.3)  # (60 + 80 + 50) / 3
        self.assertEqual(ov["best_rank"], 150000)
        self.assertEqual(ov["best_rank_gw"], 2)
        self.assertEqual(ov["worst_rank"], 400000)
        self.assertEqual(ov["worst_rank_gw"], 1)

    def test_green_and_red_arrows(self) -> None:
        d = _make_detail()
        ov = d["overview"]
        # GW1 has no previous rank -> no arrow; GW2 400000 -> 150000 (up); GW3 150000 -> 200000 (down)
        self.assertEqual(ov["green_arrows"], 1)
        self.assertEqual(ov["red_arrows"], 1)
        self.assertEqual(ov["green_arrow_pct"], 50)
        # beat global average: GW1 60>55, GW2 80>48, GW3 50<62
        self.assertEqual(ov["beat_avg_count"], 2)
        self.assertEqual(ov["beat_avg_pct"], 67)

    def test_trajectory_fields_and_rank_delta(self) -> None:
        d = _make_detail()
        tr = d["trajectory"]
        self.assertEqual(len(tr), 3)
        for row in tr:
            self.assertEqual(set(row.keys()), TRAJECTORY_KEYS)
        self.assertEqual(tr[0]["gw"], 1)
        self.assertEqual(tr[0]["points"], 60)
        self.assertEqual(tr[0]["avg_points"], 60.0)
        self.assertEqual(tr[0]["net_points"], 60)
        self.assertEqual(tr[0]["overall_rank"], 400000)
        self.assertEqual(tr[0]["rank_delta"], None)  # GW1: no previous rank
        self.assertEqual(tr[0]["transfers"], 0)
        self.assertEqual(tr[0]["hit"], 0)
        self.assertEqual(tr[0]["bench_points"], 4)
        self.assertIsNone(tr[0]["chip"])
        self.assertEqual(tr[1]["gw"], 2)
        self.assertEqual(tr[1]["points"], 80)
        self.assertEqual(tr[1]["avg_points"], 70.0)
        self.assertEqual(tr[1]["net_points"], 76)  # 80 - 4 hit
        self.assertEqual(tr[1]["rank_delta"], 250000)  # 400000 - 150000
        self.assertEqual(tr[1]["transfers"], 2)
        self.assertEqual(tr[1]["hit"], 4)
        self.assertEqual(tr[1]["bench_points"], 2)
        self.assertEqual(tr[1]["chip"], "bboost")
        self.assertEqual(tr[2]["gw"], 3)
        self.assertEqual(tr[2]["net_points"], 46)  # 50 - 4 hit
        self.assertEqual(tr[2]["rank_delta"], -50000)

    def test_audit_block(self) -> None:
        d = _make_detail()
        a = d["audit"]
        self.assertEqual(a["total_transfers"], 3)
        self.assertEqual(a["total_hits"], 8)  # hit costs 4 + 4
        self.assertEqual(a["hit_gws"], [2, 3])
        self.assertEqual(a["best_gw"], {"gw": 2, "points": 80, "net_points": 76})
        self.assertEqual(a["worst_gw"], {"gw": 3, "points": 50, "net_points": 46})
        self.assertEqual(a["total_bench_points"], 8)
        self.assertEqual(a["max_bench_gw"], {"gw": 1, "bench_points": 4})

    def test_chip_summary(self) -> None:
        d = _make_detail()
        self.assertEqual(d["chips"], [
            {"name": "bboost", "label": "Bench Boost", "gw": 2, "points": 80, "net_points": 76},
        ])
        self.assertEqual(d["archetype"]["code"], "hit_heavy")  # 2 of 3 GWs had hits

    def test_archetype_contains_required_keys(self) -> None:
        d = _make_detail()
        arch = d["archetype"]
        self.assertEqual(set(arch.keys()), {"code", "title", "emoji", "description"})
        self.assertTrue(arch["title"])
        self.assertTrue(arch["emoji"])
        self.assertTrue(arch["description"])


class TestSeasonWrappedArchetypes(unittest.TestCase):
    def _detail(self, history_rows, transfers=None, chips=None):
        hist = {"current": history_rows, "chips": chips or []}
        return compute_season_wrapped_detail(1, ENTRY, hist, transfers or [], BASE_BOOTSTRAP)

    def test_bench_heavy(self) -> None:
        # high average bench points -> เจ้าพ่อม้านั่งสำรอง
        rows = [
            {"event": 1, "points": 50, "total_points": 50, "overall_rank": 200000, "points_on_bench": 6, "event_transfers_cost": 0},
            {"event": 2, "points": 70, "total_points": 120, "overall_rank": 190000, "points_on_bench": 5, "event_transfers_cost": 0},
            {"event": 3, "points": 60, "total_points": 180, "overall_rank": 180000, "points_on_bench": 4, "event_transfers_cost": 0},
        ]
        d = self._detail(rows)
        self.assertEqual(d["archetype"]["code"], "bench_heavy")
        self.assertEqual(d["archetype"]["title"], "เจ้าพ่อม้านั่งสำรอง")

    def test_climber(self) -> None:
        # steady rank improvement, few hits, low bench -> เครื่องจักรไต่แรงค์
        rows = [
            {"event": 1, "points": 50, "total_points": 50, "overall_rank": 250000, "points_on_bench": 0, "event_transfers_cost": 0},
            {"event": 2, "points": 70, "total_points": 120, "overall_rank": 200000, "points_on_bench": 0, "event_transfers_cost": 0},
            {"event": 3, "points": 80, "total_points": 200, "overall_rank": 150000, "points_on_bench": 1, "event_transfers_cost": 0},
        ]
        d = self._detail(rows)
        self.assertEqual(d["archetype"]["code"], "climber")
        self.assertEqual(d["archetype"]["title"], "เครื่องจักรไต่แรงค์")
        self.assertEqual(d["overview"]["green_arrow_pct"], 100)

    def test_roll_ft(self) -> None:
        # few hits, flat rank -> สายอดทน Roll FT
        rows = [
            {"event": 1, "points": 55, "total_points": 55, "overall_rank": 150000, "points_on_bench": 1, "event_transfers_cost": 0},
            {"event": 2, "points": 57, "total_points": 112, "overall_rank": 150000, "points_on_bench": 0, "event_transfers_cost": 0},
            {"event": 3, "points": 56, "total_points": 168, "overall_rank": 150000, "points_on_bench": 2, "event_transfers_cost": 0},
        ]
        d = self._detail(rows)
        self.assertEqual(d["archetype"]["code"], "roll_ft")
        self.assertEqual(d["archetype"]["title"], "สายอดทน Roll FT")

    def test_balanced(self) -> None:
        # mixed weeks, some rank noise, not enough signal for any specialist style
        rows = [
            {"event": 1, "points": 55, "total_points": 55, "overall_rank": 160000, "points_on_bench": 0, "event_transfers_cost": 0},
            {"event": 2, "points": 45, "total_points": 100, "overall_rank": 165000, "points_on_bench": 0, "event_transfers_cost": 4},
            {"event": 3, "points": 75, "total_points": 175, "overall_rank": 155000, "points_on_bench": 1, "event_transfers_cost": 0},
            {"event": 4, "points": 50, "total_points": 225, "overall_rank": 160000, "points_on_bench": 0, "event_transfers_cost": 0},
        ]
        d = self._detail(rows)
        self.assertEqual(d["archetype"]["code"], "balanced")
        self.assertEqual(d["archetype"]["title"], "กุนซือสมดุล")


class TestSeasonWrappedEdgeCases(unittest.TestCase):
    def test_zero_chips(self) -> None:
        hist = {"current": HISTORY["current"], "chips": []}
        d = compute_season_wrapped_detail(7, ENTRY, hist, [], BASE_BOOTSTRAP)
        self.assertEqual(d["chips"], [])
        for row in d["trajectory"]:
            self.assertIsNone(row["chip"])

    def test_mid_season_starter(self) -> None:
        # Manager joined mid-season: history starts at GW12
        rows = [
            {"event": 12, "points": 70, "total_points": 70, "overall_rank": 300000, "points_on_bench": 0, "event_transfers_cost": 0},
            {"event": 13, "points": 90, "total_points": 160, "overall_rank": 250000, "points_on_bench": 3, "event_transfers_cost": 4},
        ]
        hist = {"current": rows, "chips": []}
        d = compute_season_wrapped_detail(7, ENTRY, hist, [], BASE_BOOTSTRAP)
        self.assertEqual(d["overview"]["gws_played"], 2)
        self.assertEqual(d["overview"]["avg_points"], 80.0)
        self.assertEqual(d["trajectory"][0]["rank_delta"], None)  # first row has no previous rank
        self.assertEqual(d["trajectory"][1]["rank_delta"], 50000)
        self.assertEqual(d["audit"]["hit_gws"], [13])
        self.assertEqual(d["audit"]["best_gw"]["gw"], 13)

    def test_gw1_missing_rank(self) -> None:
        rows = [
            {"event": 1, "points": 40, "total_points": 40, "overall_rank": None, "points_on_bench": 0, "event_transfers_cost": 0},
            {"event": 2, "points": 70, "total_points": 110, "overall_rank": 100000, "points_on_bench": 0, "event_transfers_cost": 0},
        ]
        hist = {"current": rows, "chips": []}
        d = compute_season_wrapped_detail(7, ENTRY, hist, [], BASE_BOOTSTRAP)
        # GW1 has no rank -> it cannot be compared; GW2 becomes the baseline (no previous rank)
        self.assertEqual(d["overview"]["green_arrows"], 0)
        self.assertEqual(d["overview"]["red_arrows"], 0)
        self.assertIsNone(d["trajectory"][0]["overall_rank"])
        self.assertIsNone(d["trajectory"][0]["rank_delta"])
        self.assertIsNone(d["trajectory"][1]["rank_delta"])

    def test_empty_season(self) -> None:
        hist = {"current": [], "chips": []}
        d = compute_season_wrapped_detail(7, ENTRY, hist, [], BASE_BOOTSTRAP)
        self.assertEqual(d["overview"]["gws_played"], 0)
        self.assertEqual(d["overview"]["avg_points"], 0.0)
        self.assertIsNone(d["overview"]["best_rank"])
        self.assertIsNone(d["audit"]["best_gw"]["gw"])
        self.assertIsNone(d["audit"]["worst_gw"]["gw"])
        self.assertIsNone(d["audit"]["max_bench_gw"]["gw"])
        self.assertEqual(d["archetype"]["code"], "balanced")


class TestSeasonWrappedServiceCache(unittest.TestCase):
    def test_cached_in_service_layer_only(self) -> None:
        client = _DummyClient(BASE_BOOTSTRAP, ENTRY, HISTORY, TRANSFERS)
        mixin = FPLService()
        mixin.client = client
        r1 = mixin.get_season_wrapped(7)
        r2 = mixin.get_season_wrapped(7)
        self.assertEqual(r1, r2)
        # Each upstream endpoint fetched exactly once (service-layer cache hit the second time)
        self.assertEqual(client.calls["bootstrap"], 1)
        self.assertEqual(client.calls["entry"], 1)
        self.assertEqual(client.calls["history"], 1)
        self.assertEqual(client.calls["transfers"], 1)
        # Cache lives in the service response cache under season_wrapped:<team_id>
        self.assertIn("season_wrapped:7", mixin._resp_cache)
        uncached = mixin._get_season_wrapped_uncached(7)
        self.assertEqual(uncached, r1)


if __name__ == "__main__":
    unittest.main()
