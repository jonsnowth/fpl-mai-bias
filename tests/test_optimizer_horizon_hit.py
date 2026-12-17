"""Unit tests for HORIZON_DECAY=0.95, conditional undiscounted evaluation, and HIT_MIN_IN_XMINS=75 guard."""

from __future__ import annotations

import unittest

from fpl_engine.optimizer import (
    HIT_MIN_IN_XMINS,
    HORIZON_DECAY,
    _build_plan_record,
    _evaluate_horizon_score,
)


def _make_player(pid: int, pos: int, team: int, xpts_by_gw: dict[int, float], xmins: float = 85.0) -> dict:
    return {
        "id": pid,
        "web_name": f"P{pid}",
        "team_id": team,
        "team_short": f"T{team}",
        "pos": pos,
        "pos_name": {1: "GK", 2: "DEF", 3: "MID", 4: "FWD"}[pos],
        "now_cost": 50,
        "status": "a",
        "selected_by_percent": 10.0,
        "rolling": {"eff_xgi90": 0.2},
        "gw_xpts": xpts_by_gw,
        "gw_xmins": {g: xmins for g in xpts_by_gw},
        "next_gw_xpts": xpts_by_gw[min(xpts_by_gw)],
        "upcoming_fixtures": [],
    }


def _base_squad_and_map(gws: list[int]) -> tuple[list[int], dict[int, dict], dict[int, dict]]:
    pm: dict[int, dict] = {}
    squad_ids: list[int] = []
    pid = 1
    for pos, cnt in ((1, 2), (2, 5), (3, 5), (4, 3)):
        for _ in range(cnt):
            pm[pid] = _make_player(pid, pos, (pid % 15) + 1, {g: 4.0 for g in gws}, xmins=85.0)
            squad_ids.append(pid)
            pid += 1
    vals = {eid: {"selling_cost": 50, "locked_profit": 0} for eid in squad_ids}
    return squad_ids, pm, vals


class TestOptimizerHorizonAndHitGuard(unittest.TestCase):
    def test_evaluate_horizon_score_applies_decay(self) -> None:
        gws = [6, 7, 8]
        squad_ids, pm, _ = _base_squad_and_map(gws)
        total, next_pts, _ = _evaluate_horizon_score(squad_ids, pm, gws)
        # 11 starters * 4.0 + 1 captain * 4.0 = 48.0 per GW
        expected = round(sum(48.0 * (HORIZON_DECAY ** i) for i in range(3)), 2)
        self.assertAlmostEqual(next_pts, 48.0)
        self.assertAlmostEqual(total, expected)

    def test_hit_guard_blocks_low_xmins_when_playable_11(self) -> None:
        gws = [6, 7, 8, 9, 10]
        squad_ids, pm, vals = _base_squad_and_map(gws)
        out_p = pm[15]  # FWD
        in_low = _make_player(99, 4, 19, {g: 6.0 for g in gws}, xmins=HIT_MIN_IN_XMINS - 5.0)
        in_high = _make_player(100, 4, 20, {g: 6.0 for g in gws}, xmins=HIT_MIN_IN_XMINS + 5.0)
        pm[99] = in_low
        pm[100] = in_high

        base_h, base_n, _ = _evaluate_horizon_score(squad_ids, pm, gws)

        # available_ft=0 -> 1 transfer is a -4 hit
        new_low = [99 if eid == 15 else eid for eid in squad_ids]
        rec_low = _build_plan_record([(out_p, in_low)], new_low, vals, 0, 0, 5, pm, gws, base_h, base_n, baseline_playable=11)
        self.assertEqual(rec_low["hit_verdict"], "AVOID_HIT")

        new_high = [100 if eid == 15 else eid for eid in squad_ids]
        rec_high = _build_plan_record([(out_p, in_high)], new_high, vals, 0, 0, 5, pm, gws, base_h, base_n, baseline_playable=11)
        self.assertEqual(rec_high["hit_verdict"], "WORTH_HIT")

        # When baseline_playable < 11, emergency hit is still allowed
        rec_emerg = _build_plan_record([(out_p, in_low)], new_low, vals, 0, 0, 5, pm, gws, base_h, base_n, baseline_playable=10)
        self.assertEqual(rec_emerg["hit_verdict"], "WORTH_HIT")


if __name__ == "__main__":
    unittest.main()
