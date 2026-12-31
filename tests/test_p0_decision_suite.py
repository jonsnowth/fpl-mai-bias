"""Append-only regression suite for the P0 decision & prediction features.

Covers:
  - P0.3 Transfer Decision Engine (recommend_transfers + FT option value)
  - P0.4 Prediction Accuracy (backtest._spearman_corr / _stats / evaluate)
  - P0.2 Multi-GW Planner (optimize_multi_gw_joint risk flags)
"""

from __future__ import annotations

import unittest

from fpl_engine.backtest import _spearman_corr, _stats, evaluate
from fpl_engine.multi_gw_optimizer import optimize_multi_gw_joint
from fpl_engine.optimizer import FT_OPTION_VALUE, recommend_transfers

try:
    from tests.test_transfer_gk import build_market
except ImportError:  # unittest discover imports test modules top-level
    from test_transfer_gk import build_market  # type: ignore[no-redef]

GWS = [1, 2, 3, 4, 5]
POS_NAMES = {1: "GK", 2: "DEF", 3: "MID", 4: "FWD"}

# Market player ids created by test_transfer_gk.build_market, mapped to their position.
_MARKET_POS = {101: 1, 102: 1}
_MARKET_POS.update({i: 2 for i in range(110, 115)})
_MARKET_POS.update({i: 3 for i in range(120, 125)})
_MARKET_POS.update({i: 4 for i in range(130, 133)})

# Squad xPts baseline per position in build_market's default market.
_SQUAD_BASE = {1: 4.0, 2: 3.0, 3: 4.0, 4: 4.0}


def _valuations(squad_ids: list[int], pm: dict[int, dict]) -> dict[int, dict]:
    return {
        eid: {"selling_cost": pm[eid]["now_cost"], "locked_profit": 0}
        for eid in squad_ids
    }


def _recommend(
    squad_ids: list[int],
    pm: dict[int, dict],
    available_ft: int = 2,
    chips: list[dict] | None = None,
) -> dict:
    return recommend_transfers(
        squad_ids,
        _valuations(squad_ids, pm),
        bank=20,
        available_ft=available_ft,
        players_map=pm,
        gws=GWS,
        horizon=5,
        available_chips=chips,
    )


def _detune_market(pm: dict[int, dict], delta: float = 0.05) -> dict[int, dict]:
    """Make every market alternative only ``delta`` xPts better than the squad baseline."""
    for pid, pos in _MARKET_POS.items():
        x = _SQUAD_BASE[pos] + delta
        pm[pid]["gw_xpts"] = {g: x for g in GWS}
        pm[pid]["next_gw_xpts"] = x
    return pm


def _row(result: dict, key: str) -> dict:
    return next(r for r in result["decision_matrix"] if r["key"] == key)


class TestP03TransferDecisionEngine(unittest.TestCase):
    """P0.3: Transfer Decision Engine (recommend_transfers)."""

    def test_01_horizon_xpts_map_has_1_3_5_8_keys(self) -> None:
        squad_ids, pm = build_market(owned_gk_xmins=(90.0, 0.0))
        result = _recommend(squad_ids, pm, available_ft=2)

        hmap = result["roll_ft_plan"]["horizon_xpts_map"]
        self.assertEqual(set(hmap), {"1", "3", "5", "8"})
        for key in ("1", "3", "5", "8"):
            entry = hmap[key]
            self.assertIn("xpts", entry)
            self.assertIn("net_gain", entry)
            self.assertIn("gws", entry)
        self.assertEqual(hmap["1"]["gws"], 1)
        self.assertEqual(hmap["3"]["gws"], 3)
        self.assertEqual(hmap["5"]["gws"], 5)
        self.assertEqual(hmap["8"]["gws"], 5)  # clipped to the 5 available GWs
        # Rolling is the baseline, so net gain is zero at every horizon.
        self.assertEqual(hmap["1"]["net_gain"], 0.0)
        self.assertEqual(hmap["5"]["net_gain"], 0.0)

    def test_02_marginal_gain_below_option_value_prefers_roll(self) -> None:
        squad_ids, pm = build_market(owned_gk_xmins=(90.0, 0.0))
        # Best transfers improve the XI by only ~0.05 xPts/GW (horizon gain ~0.23 < 1.6).
        pm = _detune_market(pm, delta=0.05)
        result = _recommend(squad_ids, pm, available_ft=2)

        roll_row = _row(result, "roll")
        self.assertTrue(roll_row["is_recommended"])

        # The 1-FT plan exists but is not worth giving up the FT option value.
        t1_row = _row(result, "t1")
        self.assertFalse(t1_row["is_recommended"])
        self.assertIsNotNone(t1_row["plan"])
        self.assertEqual(t1_row["plan"]["ft_value_cost"], round(FT_OPTION_VALUE, 2))
        self.assertLess(t1_row["plan"]["net_gain_vs_roll"], 0.0)

        rec = [r for r in result["decision_matrix"] if r["is_recommended"]]
        self.assertEqual(len(rec), 1)
        self.assertEqual(rec[0]["key"], "roll")

    def test_03_ft_cap_at_5_first_ft_has_zero_option_cost(self) -> None:
        squad_ids, pm = build_market(owned_gk_xmins=(90.0, 0.0))
        result = _recommend(squad_ids, pm, available_ft=5)

        t1_row = _row(result, "t1")
        self.assertIsNotNone(t1_row["plan"])
        # At the FT cap the first spent FT would be lost on a roll anyway -> 0 option cost.
        self.assertEqual(t1_row["plan"]["ft_value_cost"], 0.0)
        self.assertEqual(t1_row["plan"]["num_transfers"], 1)

    def test_04_single_recommendation_and_strategy_profiles(self) -> None:
        squad_ids, pm = build_market(owned_gk_xmins=(90.0, 0.0))
        result = _recommend(squad_ids, pm, available_ft=2)

        recommended = [r for r in result["decision_matrix"] if r["is_recommended"]]
        self.assertEqual(len(recommended), 1)

        profiles = result["strategy_profiles"]
        self.assertEqual(set(profiles), {"safe", "balanced", "aggressive"})

    def test_05_chip_row_gated_without_wildcard_or_freehit(self) -> None:
        squad_ids, pm = build_market(owned_gk_xmins=(90.0, 0.0))
        result = _recommend(squad_ids, pm, available_ft=2, chips=[])
        self.assertNotIn("chip", {r["key"] for r in result["decision_matrix"]})


class TestP04PredictionAccuracy(unittest.TestCase):
    """P0.4: Prediction Accuracy (backtest helpers + evaluate)."""

    def test_01_spearman_handles_ties(self) -> None:
        # Ties collapse to equal ranks while the ranking stays monotonic.
        self.assertAlmostEqual(
            _spearman_corr([(1.0, 2.0), (1.0, 3.0), (2.0, 1.0)]),
            -0.866,
            places=3,
        )
        self.assertEqual(_spearman_corr([(1.0, 1.0), (1.0, 1.0), (2.0, 2.0)]), 1.0)

    def test_02_spearman_lt3_and_zero_variance_return_none(self) -> None:
        self.assertIsNone(_spearman_corr([(1.0, 2.0), (2.0, 1.0)]))
        self.assertIsNone(_spearman_corr([(1.0, 1.0), (2.0, 1.0), (3.0, 1.0)]))
        self.assertIsNone(_spearman_corr([(5.0, 1.0), (5.0, 2.0), (5.0, 3.0)]))

    def test_03_spearman_perfect_positive_is_one(self) -> None:
        self.assertEqual(_spearman_corr([(1.0, 1.0), (2.0, 2.0), (3.0, 3.0)]), 1.0)
        self.assertEqual(_spearman_corr([(1.0, 1.0), (2.0, 2.0), (3.0, 3.0), (4.0, 4.0)]), 1.0)

    def test_04_stats_returns_all_fields(self) -> None:
        s = _stats([(0.0, 0.0), (2.0, 2.0), (4.0, 4.0)])
        self.assertEqual(s["n"], 3)
        self.assertEqual(s["mae"], 0.0)
        self.assertEqual(s["rmse"], 0.0)
        self.assertEqual(s["bias"], 0.0)
        self.assertEqual(s["within2_pct"], 100.0)
        self.assertEqual(s["rank_corr"], 1.0)

        s = _stats([(0.0, 2.0), (6.0, 2.0)])
        self.assertEqual(s["n"], 2)
        self.assertEqual(s["mae"], 3.0)
        self.assertEqual(s["bias"], 1.0)  # over-predicts by 1 on average
        self.assertEqual(s["within2_pct"], 50.0)  # only |0-2| is within ±2

        empty = _stats([])
        self.assertEqual(empty["n"], 0)
        self.assertIsNone(empty["mae"])
        self.assertIsNone(empty["rmse"])
        self.assertIsNone(empty["bias"])
        self.assertIsNone(empty["within2_pct"])
        self.assertIsNone(empty["rank_corr"])

    def test_05_evaluate_with_meta_returns_breakdowns(self) -> None:
        def snap(gw: int, players: dict[int, dict]) -> dict:
            return {"gw": gw, "players": {str(k): v for k, v in players.items()}}

        snaps = {
            20: snap(20, {1: {"pos": 3, "xpts": 6.0, "ep_next": 5.0}, 2: {"pos": 2, "xpts": 3.0, "ep_next": 3.0}}),
            21: snap(21, {1: {"pos": 3, "xpts": 7.0, "ep_next": 8.0}, 3: {"pos": 4, "xpts": 4.0, "ep_next": 4.0}}),
        }
        actual_by_gw = {
            20: {1: {"points": 8, "minutes": 90}, 2: {"points": 2, "minutes": 60}},
            21: {1: {"points": 5, "minutes": 80}, 3: {"points": 6, "minutes": 30}},
        }
        elements_meta = {
            1: {"web_name": "Saka", "team": 1, "now_cost": 90},
            2: {"web_name": "Digne", "team": 2, "now_cost": 45},
            3: {"web_name": "Watkins", "team": 3, "now_cost": 55},
        }
        teams_meta = {
            1: {"short_name": "ARS"},
            2: {"short_name": "CHE"},
            3: {"short_name": "LIV"},
        }

        r = evaluate(snaps, actual_by_gw, elements_meta, teams_meta)

        self.assertIn("by_price_tier", r)
        self.assertEqual({t["tier"] for t in r["by_price_tier"]},
                         {"Budget (<£5.5m)", "Mid (£5.5–8.4m)", "Premium (≥£8.5m)"})

        self.assertIn("by_team", r)
        self.assertEqual({t["team"] for t in r["by_team"]}, {"ARS", "CHE", "LIV"})

        self.assertIn("by_minutes_tier", r)
        self.assertEqual({t["tier"] for t in r["by_minutes_tier"]},
                         {"0–44m", "45–74m", "75+m"})

        self.assertIn("captain_accuracy", r)
        self.assertEqual(r["captain_accuracy"]["gws_evaluated"], 2)

        self.assertIn("player_bias_analysis", r)
        self.assertEqual(r["player_bias_analysis"]["min_gws"], 2)

        self.assertIn("data_limitations_th", r)
        self.assertGreaterEqual(len(r["data_limitations_th"]), 1)


class TestP02MultiGwPlanner(unittest.TestCase):
    """P0.2: Multi-GW Planner (optimize_multi_gw_joint risk flags)."""

    FLAGGED_PID = 10

    @staticmethod
    def _make_player(
        pid: int,
        pos: int,
        team_id: int,
        gws: list[int],
        xpts: float = 4.0,
        xmins: float = 85.0,
        status: str = "a",
    ) -> dict:
        return {
            "id": pid,
            "web_name": f"P{pid}",
            "team_id": team_id,
            "team_short": f"T{team_id}",
            "pos": pos,
            "pos_name": POS_NAMES[pos],
            "now_cost": 50,
            "status": status,
            "selected_by_percent": 20.0,
            "rolling": {"eff_xgi90": 0.2},
            "gw_xpts": {g: xpts for g in gws},
            "gw_xmins": {g: xmins for g in gws},
            "next_gw_xpts": xpts,
            "upcoming_fixtures": [],
        }

    def _build_world(self) -> tuple[list[int], dict[int, dict], dict[int, dict], list[int]]:
        gws = [1, 2, 3, 4, 5, 6, 7, 8]
        pm: dict[int, dict] = {}
        squad_ids: list[int] = []
        pid = 1
        for pos, cnt in ((1, 2), (2, 5), (3, 5), (4, 3)):
            for _ in range(cnt):
                pm[pid] = self._make_player(pid, pos, pid, gws)
                squad_ids.append(pid)
                pid += 1
        # Flagged starter: a doubtful (status='d') MID with high xPts so they always start.
        pm[self.FLAGGED_PID] = self._make_player(
            self.FLAGGED_PID, 3, self.FLAGGED_PID, gws, xpts=6.0, xmins=40.0, status="d"
        )
        vals = {
            eid: {"selling_cost": 50, "purchase_cost": 50, "locked_profit": 0}
            for eid in squad_ids
        }
        return squad_ids, pm, vals, gws

    def test_01_optimizes_cleanly_at_horizons_3_5_8(self) -> None:
        squad_ids, pm, vals, gws = self._build_world()
        for horizon in (3, 5, 8):
            result = optimize_multi_gw_joint(
                squad_ids, vals, bank=0, available_ft=1, players_map=pm, gws=gws[:horizon]
            )
            self.assertTrue(result["valid"], result.get("errors"))
            self.assertEqual(result["horizon"], horizon)
            self.assertEqual(len(result["paths"]), 3)

    def test_02_every_step_has_risk_flags_and_flagged_starter(self) -> None:
        squad_ids, pm, vals, gws = self._build_world()
        for horizon in (3, 5, 8):
            result = optimize_multi_gw_joint(
                squad_ids, vals, bank=0, available_ft=1, players_map=pm, gws=gws[:horizon]
            )
            self.assertTrue(result["valid"], result.get("errors"))
            for path in result["paths"]:
                self.assertEqual(len(path["steps"]), horizon)
                for step in path["steps"]:
                    self.assertIsInstance(step["risk_flags"], list)
                    self.assertIsInstance(step["risk_count"], int)
                    self.assertTrue(
                        any(flag["id"] == self.FLAGGED_PID for flag in step["risk_flags"]),
                        f"{path['key']} GW{step['gw']} missing flagged starter {self.FLAGGED_PID}",
                    )


if __name__ == "__main__":
    unittest.main()
