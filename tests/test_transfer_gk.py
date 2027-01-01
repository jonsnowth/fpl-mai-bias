"""Regression tests: recommend_transfers should not sell a GK when a playable GK is owned."""

from __future__ import annotations

import unittest

from fpl_engine.optimizer import recommend_transfers

GWS = [1, 2, 3, 4, 5]
POS_NAMES = {1: "GK", 2: "DEF", 3: "MID", 4: "FWD"}


def make_player(pid: int, pos: int, xpts: float, xmins: float, cost: int = 50) -> dict:
    return {
        "id": pid,
        "team_id": pid,
        "pos": pos,
        "pos_name": POS_NAMES[pos],
        "web_name": f"P{pid}",
        "team_short": f"T{pid}",
        "now_cost": cost,
        "status": "a",
        "selected_by_percent": 10.0,
        "gw_xpts": {gw: xpts for gw in GWS},
        "gw_xmins": {gw: xmins for gw in GWS},
        "rolling": {"eff_xgi90": 0.3, "rolling_xgi90": 0.3, "rolling_defcon90": 0.0},
        "upcoming_fixtures": [],
        "next_gw_xpts": xpts,
    }


def build_market(owned_gk_xmins: tuple[float, float]) -> tuple[list[int], dict[int, dict]]:
    squad = [
        make_player(1, 1, 4.0, owned_gk_xmins[0]),
        make_player(2, 1, 0.0, owned_gk_xmins[1]),
    ]
    squad += [make_player(i, 2, 3.0, 90.0) for i in range(10, 15)]
    squad += [make_player(i, 3, 4.0, 90.0) for i in range(20, 25)]
    squad += [make_player(i, 4, 4.0, 90.0) for i in range(30, 33)]
    market = [make_player(101, 1, 20.0, 90.0), make_player(102, 1, 6.0, 90.0)]
    market += [make_player(i, 2, 4.0, 90.0) for i in range(110, 115)]
    market += [make_player(i, 3, 5.0, 90.0) for i in range(120, 125)]
    market += [make_player(i, 4, 5.0, 90.0) for i in range(130, 133)]
    pm = {p["id"]: p for p in squad + market}
    return [p["id"] for p in squad], pm


def run(squad_ids: list[int], pm: dict[int, dict]) -> dict:
    valuations = {
        eid: {"selling_cost": pm[eid]["now_cost"], "locked_profit": 0} for eid in squad_ids
    }
    return recommend_transfers(
        squad_ids, valuations, bank=20, available_ft=2, players_map=pm, gws=GWS, horizon=5
    )


def sold_gk_ids(result: dict) -> set[int]:
    plans = result["top_alternatives"]
    return {
        s["out"]["id"]
        for plan in plans
        for s in plan["swaps"]
        if s["out"]["pos_name"] == "GK"
    }


class TestGoalkeeperTransferGuard(unittest.TestCase):
    def test_no_gk_sold_when_playable_gk_owned(self) -> None:
        squad_ids, pm = build_market(owned_gk_xmins=(90.0, 0.0))
        result = run(squad_ids, pm)
        self.assertGreater(len(result["top_alternatives"]), 0)
        self.assertEqual(sold_gk_ids(result), set())

    def test_gk_can_be_sold_when_no_playable_gk(self) -> None:
        squad_ids, pm = build_market(owned_gk_xmins=(30.0, 0.0))
        result = run(squad_ids, pm)
        self.assertTrue(sold_gk_ids(result))


if __name__ == "__main__":
    unittest.main()

class TestTransferScoringParity(unittest.TestCase):
    def test_score_only_lineup_matches_detailed_lineup(self):
        from fpl_engine.optimizer import _evaluate_horizon_score, optimize_lineup

        squad, players = build_market((90.0, 0.0))
        for gw in GWS:
            for pid in squad:
                players[pid]["gw_xpts"][gw] = (pid * gw % 17) / 3
        for gw in GWS:
            _, points, breakdown = _evaluate_horizon_score(squad, players, [gw])
            lineup = optimize_lineup(squad, players, gw)
            self.assertEqual(points, lineup["starting_xpts_with_captain"])
            self.assertEqual(breakdown[0]["formation"], lineup["formation"])
