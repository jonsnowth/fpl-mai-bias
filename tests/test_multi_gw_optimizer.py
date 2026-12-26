"""Unit tests for Multi-GW Transfer & Chip Joint Optimizer (6-8 GW) and /api/multi-gw-plan."""

from __future__ import annotations

import json
import threading
import time
import unittest
import urllib.error
import urllib.request
from collections import Counter
from http.server import ThreadingHTTPServer
from unittest import mock

from fpl_engine import server
from fpl_engine.lru import LRUDict
from fpl_engine.multi_gw_optimizer import (
    _gw_fixture_tags,
    _next_ft_after,
    optimize_multi_gw_joint,
)
from fpl_engine.optimizer import VALID_FORMATIONS, validate_squad


def _make_player(
    pid: int,
    pos: int,
    team_id: int,
    cost: int = 50,
    xpts_by_gw: dict[int, float] | None = None,
    xmins: float = 85.0,
    eo: float = 20.0,
    eff_xgi90: float = 0.2,
    fixtures: list[dict] | None = None,
    next_p90: float | None = None,
    status: str = "a",
) -> dict:
    xmap = dict(xpts_by_gw or {g: 4.0 for g in range(1, 9)})
    first_gw = min(xmap)
    p: dict = {
        "id": pid,
        "web_name": f"P{pid}",
        "team_id": team_id,
        "team_short": f"T{team_id}",
        "pos": pos,
        "pos_name": {1: "GK", 2: "DEF", 3: "MID", 4: "FWD"}[pos],
        "now_cost": cost,
        "status": status,
        "selected_by_percent": eo,
        "rolling": {"eff_xgi90": eff_xgi90},
        "gw_xpts": xmap,
        "gw_xmins": {g: xmins for g in xmap},
        "next_gw_xpts": xmap[first_gw],
        "upcoming_fixtures": fixtures if fixtures is not None else [],
    }
    if next_p90 is not None:
        p["next_gw_range"] = {"p90": next_p90, "p50": xmap[first_gw], "p10": 1.0}
    return p


def _base_world(gws: list[int], base_xpts: float = 4.0) -> tuple[list[int], dict[int, dict], dict[int, dict]]:
    """Build a legal 15-man starting squad (1 player per club 1..15) and valuation map."""
    players_map: dict[int, dict] = {}
    squad_ids: list[int] = []
    pid = 1
    for pos, cnt in ((1, 2), (2, 5), (3, 5), (4, 3)):
        for _ in range(cnt):
            players_map[pid] = _make_player(
                pid=pid,
                pos=pos,
                team_id=pid,
                cost=50,
                xpts_by_gw={g: base_xpts for g in gws},
                eo=25.0,
            )
            squad_ids.append(pid)
            pid += 1
    vals = {
        eid: {"selling_cost": 50, "purchase_cost": 50, "locked_profit": 0}
        for eid in squad_ids
    }
    return squad_ids, players_map, vals


def _replay_and_assert_rules(
    tc: unittest.TestCase,
    result: dict,
    start_squad: list[int],
    start_bank: int,
    start_ft: int,
    vals: dict[int, dict],
    players_map: dict[int, dict],
    expected_horizon: int,
) -> None:
    tc.assertTrue(result["valid"], result.get("errors"))
    tc.assertEqual(result["horizon"], expected_horizon)
    valid_form_strs = {f"{d}-{m}-{f}" for d, m, f in VALID_FORMATIONS}

    for path in result["paths"]:
        tc.assertEqual(len(path["steps"]), expected_horizon)
        sq = set(start_squad)
        sell_prices = {eid: int(vals[eid]["selling_cost"]) for eid in start_squad}
        bank = int(start_bank)
        ft = max(1, min(5, int(start_ft)))
        seen_chips: set[str] = set()

        for step in path["steps"]:
            tc.assertEqual(step["ft_before"], ft)
            tc.assertIn(step["formation"], valid_form_strs)
            chip = step["chip"]
            if chip is not None:
                tc.assertNotIn(chip, seen_chips)
                seen_chips.add(chip)

            if chip == "freehit":
                tc.assertEqual(step["hit_cost"], 0)
                tc.assertEqual(step["ft_after"], ft)
                tc.assertEqual(step["bank_after"], bank)
            elif chip == "wildcard":
                tc.assertEqual(step["hit_cost"], 0)
                tc.assertEqual(step["ft_after"], ft)
                for sw in step["swaps"]:
                    o_id = sw["out"]["id"]
                    i_id = sw["in"]["id"]
                    sq.discard(o_id)
                    sq.add(i_id)
                    sell_prices.pop(o_id, None)
                    sell_prices[i_id] = int(players_map[i_id]["now_cost"])
                bank = step["bank_after"]
                tc.assertGreaterEqual(bank, 0)
            else:
                for sw in step["swaps"]:
                    o_id = sw["out"]["id"]
                    i_id = sw["in"]["id"]
                    tc.assertIn(o_id, sq)
                    tc.assertNotIn(i_id, sq)
                    tc.assertEqual(players_map[o_id]["pos"], players_map[i_id]["pos"])
                    tc.assertEqual(sw["out"]["selling_cost"], sell_prices[o_id])
                    bank = bank + sell_prices[o_id] - int(players_map[i_id]["now_cost"])
                    sq.remove(o_id)
                    sq.add(i_id)
                    sell_prices.pop(o_id, None)
                    sell_prices[i_id] = int(players_map[i_id]["now_cost"])
                tc.assertGreaterEqual(bank, 0)
                tc.assertEqual(step["bank_after"], bank)

                k = step["num_transfers"]
                exp_hit, exp_next_ft = _next_ft_after(ft, k, None, max_ft=5)
                tc.assertEqual(step["hit_cost"], exp_hit)
                tc.assertEqual(step["ft_after"], exp_next_ft)

            ft = step["ft_after"]
            ok, errs, summary = validate_squad(list(sq), players_map)
            tc.assertTrue(ok, f"{path['key']} GW{step['gw']} invalid: {errs}")
            tc.assertTrue(all(c <= 3 for c in summary["club_counts"].values()))


class TestMultiGwOptimizer(unittest.TestCase):
    def test_01_ft_roll_and_cap_5(self) -> None:
        self.assertEqual(_next_ft_after(1, 0, None, 5), (0, 2))
        self.assertEqual(_next_ft_after(4, 0, None, 5), (0, 5))
        self.assertEqual(_next_ft_after(5, 0, None, 5), (0, 5))
        self.assertEqual(_next_ft_after(5, 2, None, 5), (0, 4))
        self.assertEqual(_next_ft_after(3, 3, None, 5), (0, 1))

        gws = [1, 2, 3, 4, 5, 6]
        sq, pm, vals = _base_world(gws)
        res = optimize_multi_gw_joint(sq, vals, bank=0, available_ft=4, players_map=pm, gws=gws)
        self.assertTrue(res["valid"])
        for path in res["paths"]:
            for st in path["steps"]:
                self.assertGreaterEqual(st["ft_after"], 1)
                self.assertLessEqual(st["ft_after"], 5)
        cons = next(p for p in res["paths"] if p["key"] == "conservative")
        self.assertEqual(cons["steps"][0]["ft_after"], 5)
        self.assertEqual(cons["steps"][1]["ft_after"], 5)

    def test_02_ft_hit_reset_and_deduction(self) -> None:
        self.assertEqual(_next_ft_after(1, 2, None, 5), (4, 1))
        self.assertEqual(_next_ft_after(1, 3, None, 5), (8, 1))
        self.assertEqual(_next_ft_after(0, 2, None, 5), (8, 1))

        gws = [1, 2, 3, 4, 5, 6]
        sq, pm, vals = _base_world(gws)
        # Make two weak forwards and two super forwards so Optimal takes a -4 hit on GW1
        pm[14] = _make_player(14, 4, 14, cost=50, xpts_by_gw={g: 1.0 for g in gws})
        pm[15] = _make_player(15, 4, 15, cost=50, xpts_by_gw={g: 1.0 for g in gws})
        pm[101] = _make_player(101, 4, 16, cost=50, xpts_by_gw={g: 8.0 for g in gws})
        pm[102] = _make_player(102, 4, 17, cost=50, xpts_by_gw={g: 8.0 for g in gws})

        res = optimize_multi_gw_joint(sq, vals, bank=0, available_ft=1, players_map=pm, gws=gws)
        opt = next(p for p in res["paths"] if p["key"] == "optimal")
        self.assertEqual(opt["steps"][0]["num_transfers"], 2)
        self.assertEqual(opt["steps"][0]["hit_cost"], 4)
        self.assertEqual(opt["steps"][0]["ft_after"], 1)
        self.assertEqual(
            round(opt["steps"][0]["gw_xpts"] - 4, 2),
            opt["steps"][0]["gw_net_xpts"],
        )
        _replay_and_assert_rules(self, res, sq, 0, 1, vals, pm, 6)

    def test_03_selling_price_enforces_locked_profit(self) -> None:
        gws = [1, 2, 3, 4, 5, 6]
        sq, pm, vals = _base_world(gws)
        # Player 15 has now_cost=60, purchase_cost=50 -> selling_cost=55 (5 locked profit)
        pm[15] = _make_player(15, 4, 15, cost=60, xpts_by_gw={g: 2.0 for g in gws})
        vals[15] = {"selling_cost": 55, "purchase_cost": 50, "locked_profit": 5}
        # Expensive upgrade costs 60 (affordable only if using wrong now_cost=60, NOT selling_cost=55)
        pm[101] = _make_player(101, 4, 16, cost=60, xpts_by_gw={g: 10.0 for g in gws})
        # Cheaper upgrade costs 55 (affordable with exact selling_cost=55)
        pm[102] = _make_player(102, 4, 17, cost=55, xpts_by_gw={g: 7.0 for g in gws})

        res = optimize_multi_gw_joint(sq, vals, bank=0, available_ft=1, players_map=pm, gws=gws)
        opt = next(p for p in res["paths"] if p["key"] == "optimal")
        bought_ids = {sw["in"]["id"] for st in opt["steps"] for sw in st["swaps"]}
        self.assertNotIn(101, bought_ids)
        self.assertIn(102, bought_ids)
        _replay_and_assert_rules(self, res, sq, 0, 1, vals, pm, 6)

    def test_04_club_limit_max_3_enforced(self) -> None:
        gws = [1, 2, 3, 4, 5, 6]
        sq, pm, vals = _base_world(gws)
        # Already 3 players from club 18
        pm[1] = _make_player(1, 1, 18, cost=50, xpts_by_gw={g: 4.0 for g in gws})
        pm[3] = _make_player(3, 2, 18, cost=50, xpts_by_gw={g: 4.0 for g in gws})
        pm[8] = _make_player(8, 3, 18, cost=50, xpts_by_gw={g: 4.0 for g in gws})
        # Tempting 4th player from club 18 (FWD)
        pm[200] = _make_player(200, 4, 18, cost=50, xpts_by_gw={g: 15.0 for g in gws})
        # Legal alternative from club 19
        pm[201] = _make_player(201, 4, 19, cost=50, xpts_by_gw={g: 6.5 for g in gws})

        res = optimize_multi_gw_joint(sq, vals, bank=0, available_ft=2, players_map=pm, gws=gws)
        _replay_and_assert_rules(self, res, sq, 0, 2, vals, pm, 6)
        for path in res["paths"]:
            # Never hold 4 players from club 18 in any GW
            club18_after = Counter(
                pm[i]["team_id"] for i in sq
            )
            sq_cur = set(sq)
            for st in path["steps"]:
                for sw in st["swaps"]:
                    sq_cur.discard(sw["out"]["id"])
                    sq_cur.add(sw["in"]["id"])
                club18_after = Counter(pm[i]["team_id"] for i in sq_cur)
                self.assertLessEqual(club18_after[18], 3)

    def test_05_valid_formation_and_15_man_squad_all_gws(self) -> None:
        gws = [6, 7, 8, 9, 10, 11]
        sq, pm, vals = _base_world(gws)
        pm[101] = _make_player(101, 3, 16, cost=50, xpts_by_gw={g: 7.5 for g in gws})
        pm[102] = _make_player(102, 2, 17, cost=50, xpts_by_gw={g: 6.0 for g in gws})
        res = optimize_multi_gw_joint(sq, vals, bank=5, available_ft=2, players_map=pm, gws=gws)
        _replay_and_assert_rules(self, res, sq, 5, 2, vals, pm, 6)

    def test_06_hit_economics_worth_hit_vs_avoid_hit(self) -> None:
        gws = [1, 2, 3, 4, 5, 6]
        # Case A: Worth hit (+5.0 xPts above a 4.0 starter beats -4 hit cost in GW1)
        sq_a, pm_a, vals_a = _base_world(gws)
        pm_a[14] = _make_player(14, 4, 14, cost=50, xpts_by_gw={g: 1.0 for g in gws})
        pm_a[15] = _make_player(15, 4, 15, cost=50, xpts_by_gw={g: 1.0 for g in gws})
        pm_a[101] = _make_player(101, 4, 16, cost=50, xpts_by_gw={g: 9.0 for g in gws})
        pm_a[102] = _make_player(102, 4, 17, cost=50, xpts_by_gw={g: 9.0 for g in gws})
        res_a = optimize_multi_gw_joint(sq_a, vals_a, bank=0, available_ft=1, players_map=pm_a, gws=gws)
        opt_a = next(p for p in res_a["paths"] if p["key"] == "optimal")
        self.assertGreater(opt_a["total_hits"], 0)
        self.assertGreater(opt_a["gain_vs_hold"], 0)

        # Case B: Avoid hit (only +0.5 xPts better than current player -> wait for free FT!)
        sq_b, pm_b, vals_b = _base_world(gws)
        pm_b[101] = _make_player(101, 4, 16, cost=50, xpts_by_gw={g: 4.5 for g in gws})
        pm_b[102] = _make_player(102, 4, 17, cost=50, xpts_by_gw={g: 4.5 for g in gws})
        res_b = optimize_multi_gw_joint(sq_b, vals_b, bank=0, available_ft=1, players_map=pm_b, gws=gws)
        opt_b = next(p for p in res_b["paths"] if p["key"] == "optimal")
        self.assertEqual(opt_b["total_hits"], 0)

    def test_07_conservative_never_takes_hits(self) -> None:
        gws = [1, 2, 3, 4, 5, 6]
        sq, pm, vals = _base_world(gws)
        pm[14] = _make_player(14, 4, 14, cost=50, xpts_by_gw={g: 0.5 for g in gws})
        pm[15] = _make_player(15, 4, 15, cost=50, xpts_by_gw={g: 0.5 for g in gws})
        pm[101] = _make_player(101, 4, 16, cost=50, xpts_by_gw={g: 9.0 for g in gws})
        pm[102] = _make_player(102, 4, 17, cost=50, xpts_by_gw={g: 9.0 for g in gws})

        res = optimize_multi_gw_joint(sq, vals, bank=0, available_ft=1, players_map=pm, gws=gws)
        opt = next(p for p in res["paths"] if p["key"] == "optimal")
        cons = next(p for p in res["paths"] if p["key"] == "conservative")
        self.assertGreater(opt["total_hits"], 0)
        self.assertEqual(cons["total_hits"], 0)
        self.assertTrue(all(st["hit_cost"] == 0 for st in cons["steps"]))
        _replay_and_assert_rules(self, res, sq, 0, 1, vals, pm, 6)

    def test_08_differential_prefers_high_p90_low_eo(self) -> None:
        gws = [1, 2, 3, 4, 5, 6]
        sq, pm, vals = _base_world(gws)
        # Template steady pick: slightly higher xPts (6.1), high EO (55%), low eff_xgi90
        pm[101] = _make_player(
            101, 3, 16, cost=50, xpts_by_gw={g: 6.1 for g in gws}, eo=55.0, eff_xgi90=0.1, next_p90=8.0
        )
        # Explosive differential: slightly lower xPts (5.9), low EO (3%), huge eff_xgi90 + P90
        pm[102] = _make_player(
            102, 3, 17, cost=50, xpts_by_gw={g: 5.9 for g in gws}, eo=3.0, eff_xgi90=1.2, next_p90=18.0
        )
        res = optimize_multi_gw_joint(sq, vals, bank=0, available_ft=1, players_map=pm, gws=gws)
        cons = next(p for p in res["paths"] if p["key"] == "conservative")
        diff = next(p for p in res["paths"] if p["key"] == "differential")
        diff_in_ids = {sw["in"]["id"] for st in diff["steps"] for sw in st["swaps"]}
        self.assertIn(102, diff_in_ids)
        self.assertGreater(diff["total_p90_score"], cons["total_p90_score"])

    def test_09_triple_captain_targets_dgw_peak(self) -> None:
        gws = [1, 2, 3, 4, 5, 6]
        sq, pm, vals = _base_world(gws)
        # Give player 15 a massive DGW spike in GW4
        x15 = {g: 4.0 for g in gws}
        x15[4] = 14.0
        pm[15] = _make_player(15, 4, 15, cost=50, xpts_by_gw=x15)

        res = optimize_multi_gw_joint(
            sq, vals, bank=0, available_ft=1, players_map=pm, gws=gws, allowed_chips=["3xc"]
        )
        opt = next(p for p in res["paths"] if p["key"] == "optimal")
        self.assertEqual(opt["chips_used"], [{"chip": "3xc", "gw": 4}])
        gw4 = next(st for st in opt["steps"] if st["gw"] == 4)
        # 10 starters * 4.0 + 1 captain * 14.0 * 3 = 82.0
        self.assertAlmostEqual(gw4["gw_xpts"], 82.0, places=2)
        self.assertAlmostEqual(opt["gain_vs_hold"], 14.0, places=2)

    def test_10_bench_boost_targets_strongest_bench_gw(self) -> None:
        gws = [1, 2, 3, 4, 5, 6]
        sq, pm, vals = _base_world(gws)
        # On GW3, boost the 4 bench players (ids 2, 6, 7, 13 or any 4 players slightly below starters)
        for pid in (2, 6, 7, 13):
            xmap = {g: 1.0 for g in gws}
            xmap[3] = 3.8  # still slightly below 4.0 starters -> sits on bench
            pm[pid] = _make_player(pid, pm[pid]["pos"], pm[pid]["team_id"], cost=50, xpts_by_gw=xmap)

        res = optimize_multi_gw_joint(
            sq, vals, bank=0, available_ft=1, players_map=pm, gws=gws, allowed_chips=["bboost"]
        )
        opt = next(p for p in res["paths"] if p["key"] == "optimal")
        self.assertEqual(opt["chips_used"], [{"chip": "bboost", "gw": 3}])
        # Bench boost adds 4 * 3.8 = 15.2 over hold
        self.assertAlmostEqual(opt["gain_vs_hold"], 15.2, places=2)

    def test_11_freehit_preserves_ft_and_reverts_squad(self) -> None:
        gws = [1, 2, 3, 4, 5, 6]
        sq, pm, vals = _base_world(gws)
        # Blank GW2 for current squad
        for eid in sq:
            pm[eid]["gw_xpts"][2] = 0.0
        # FH squad has 15 awesome players only for GW2 (0.0 in all other GWs)
        fh_ids = []
        pid = 301
        for pos, cnt in ((1, 2), (2, 5), (3, 5), (4, 3)):
            for _ in range(cnt):
                xmap = {g: 0.0 for g in gws}
                xmap[2] = 8.0
                pm[pid] = _make_player(pid, pos, pid - 280, cost=50, xpts_by_gw=xmap)
                fh_ids.append(pid)
                pid += 1

        def fake_solver(sub_gws: list[int], mode: str, budget: int) -> list[int] | None:
            if mode == "freehit" and sub_gws[0] == 2:
                return fh_ids
            return None

        res = optimize_multi_gw_joint(
            sq,
            vals,
            bank=0,
            available_ft=2,
            players_map=pm,
            gws=gws,
            allowed_chips=["freehit"],
            chip_solver=fake_solver,
        )
        opt = next(p for p in res["paths"] if p["key"] == "optimal")
        self.assertEqual(opt["chips_used"], [{"chip": "freehit", "gw": 2}])
        gw2 = next(st for st in opt["steps"] if st["gw"] == 2)
        gw3 = next(st for st in opt["steps"] if st["gw"] == 3)
        # FH preserves FT (rolled 2->3 on GW1, stays 3 after FH GW2) and reverts to base squad on GW3
        self.assertEqual(gw2["ft_after"], gw2["ft_before"])
        self.assertEqual(gw2["hit_cost"], 0)
        self.assertAlmostEqual(gw2["gw_xpts"], 96.0, places=2)  # 11*8 + 8 captain
        self.assertAlmostEqual(gw3["gw_xpts"], 48.0, places=2)  # reverted to original squad
        _replay_and_assert_rules(self, res, sq, 0, 2, vals, pm, 6)

    def test_12_wildcard_transitions_permanently_within_budget(self) -> None:
        gws = [1, 2, 3, 4, 5, 6]
        sq, pm, vals = _base_world(gws)
        wc_ids = []
        pid = 401
        for pos, cnt in ((1, 2), (2, 5), (3, 5), (4, 3)):
            for _ in range(cnt):
                pm[pid] = _make_player(pid, pos, pid - 380, cost=49, xpts_by_gw={g: 6.5 for g in gws})
                wc_ids.append(pid)
                pid += 1

        def fake_solver(sub_gws: list[int], mode: str, budget: int) -> list[int] | None:
            if mode == "wildcard" and sub_gws[0] == 1:
                return wc_ids
            return None

        res = optimize_multi_gw_joint(
            sq,
            vals,
            bank=0,
            available_ft=3,
            players_map=pm,
            gws=gws,
            allowed_chips=["wildcard"],
            chip_solver=fake_solver,
        )
        opt = next(p for p in res["paths"] if p["key"] == "optimal")
        self.assertEqual(opt["chips_used"], [{"chip": "wildcard", "gw": 1}])
        gw1 = opt["steps"][0]
        self.assertEqual(gw1["ft_after"], 3)  # FT preserved on WC week
        self.assertEqual(gw1["hit_cost"], 0)
        self.assertEqual(gw1["bank_after"], 15)  # 750 - 15*49 = 15
        self.assertAlmostEqual(opt["steps"][5]["gw_xpts"], 78.0, places=2)  # 12*6.5 permanent
        _replay_and_assert_rules(self, res, sq, 0, 3, vals, pm, 6)

    def test_13_chip_constraints_one_per_gw_and_once_each(self) -> None:
        gws = [1, 2, 3, 4, 5, 6]
        sq, pm, vals = _base_world(gws)
        pm[15]["gw_xpts"][3] = 12.0
        for pid in (2, 6, 7, 13):
            pm[pid]["gw_xpts"][3] = 3.9

        res = optimize_multi_gw_joint(
            sq,
            vals,
            bank=0,
            available_ft=1,
            players_map=pm,
            gws=gws,
            allowed_chips=["3xc", "bboost"],
        )
        opt = next(p for p in res["paths"] if p["key"] == "optimal")
        chip_gws = [c["gw"] for c in opt["chips_used"]]
        chip_names = [c["chip"] for c in opt["chips_used"]]
        # Both chips placed on distinct GWs and never duplicated
        self.assertEqual(len(chip_gws), len(set(chip_gws)))
        self.assertEqual(len(chip_names), len(set(chip_names)))
        self.assertEqual(set(chip_names), {"3xc", "bboost"})

    def test_14_horizons_6_to_8_and_dgw_bgw_tags(self) -> None:
        gws = [10, 11, 12, 13, 14, 15, 16, 17]
        sq, pm, vals = _base_world(gws)
        for eid in sq:
            fxs = [{"gw": g, "label": "OPP (H)"} for g in gws if g != 12]
            if eid <= 3:
                fxs.append({"gw": 11, "label": "BOU (A)"})  # 3 players DGW in GW11
            pm[eid]["upcoming_fixtures"] = fxs  # all 15 blank in GW12

        tags11 = _gw_fixture_tags(pm, sq, 11)
        tags12 = _gw_fixture_tags(pm, sq, 12)
        self.assertEqual(tags11["dgw_players"], 3)
        self.assertEqual(tags12["bgw_players"], 15)

        t0 = time.time()
        for hz in (6, 7, 8):
            res = optimize_multi_gw_joint(
                sq, vals, bank=0, available_ft=1, players_map=pm, gws=gws[:hz]
            )
            self.assertTrue(res["valid"])
            self.assertEqual(res["horizon"], hz)
            self.assertEqual(len(res["paths"]), 3)
            gw11 = next(st for st in res["paths"][0]["steps"] if st["gw"] == 11)
            gw12 = next(st for st in res["paths"][0]["steps"] if st["gw"] == 12)
            self.assertEqual(gw11["dgw_count"], 3)
            self.assertEqual(gw12["bgw_count"], 15)
        self.assertLess(time.time() - t0, 3.0)

    def test_15_invalid_starting_squad_rejected(self) -> None:
        gws = [1, 2, 3, 4, 5, 6]
        sq, pm, vals = _base_world(gws)
        res = optimize_multi_gw_joint(sq[:14], vals, bank=0, available_ft=1, players_map=pm, gws=gws)
        self.assertFalse(res["valid"])
        self.assertTrue(res["errors"])

    def test_16_http_route_validation_and_dispatch(self) -> None:
        svc = mock.MagicMock()
        svc._cached.side_effect = lambda key, ttl, fn: fn()
        svc.get_multi_gw_plan.return_value = {"valid": True, "horizon": 6, "paths": []}
        httpd = ThreadingHTTPServer(("127.0.0.1", 0), server.FPLRequestHandler)
        base = f"http://127.0.0.1:{httpd.server_address[1]}"
        threading.Thread(target=httpd.serve_forever, daemon=True).start()
        try:
            with mock.patch.object(server, "SERVICE", svc):
                def _get(path: str) -> tuple[int, dict]:
                    try:
                        with urllib.request.urlopen(base + path, timeout=10) as r:
                            return r.status, json.loads(r.read())
                    except urllib.error.HTTPError as e:
                        with e:
                            return e.code, json.loads(e.read())

                # Validation errors
                self.assertEqual(_get("/api/multi-gw-plan/0")[0], 400)
                self.assertEqual(_get("/api/multi-gw-plan/123?horizon=1")[0], 400)
                self.assertEqual(_get("/api/multi-gw-plan/123?horizon=9")[0], 400)
                self.assertEqual(_get("/api/multi-gw-plan/123?horizon=abc")[0], 400)
                self.assertEqual(_get("/api/multi-gw-plan/123?chips=badchip")[0], 400)
                self.assertEqual(_get("/api/multi-gw-plan/123?ft=6")[0], 400)
                self.assertEqual(_get("/api/multi-gw-plan/123?ft=-1")[0], 400)
                self.assertEqual(_get("/api/multi-gw-plan/123?bank=-5")[0], 400)

                # Valid requests
                st, data = _get("/api/multi-gw-plan/123?horizon=7&chips=3xc,bboost&ft=2&bank=15")
                self.assertEqual(st, 200)
                self.assertTrue(data["valid"])
                call = svc.get_multi_gw_plan.call_args
                self.assertEqual(call.kwargs["team_id"], 123)
                self.assertEqual(call.kwargs["horizon"], 7)
                self.assertEqual(call.kwargs["chips"], ["3xc", "bboost"])
                self.assertEqual(call.kwargs["ft_override"], 2)
                self.assertEqual(call.kwargs["bank_override"], 15)

                # chips=none -> []
                self.assertEqual(_get("/api/multi-gw-plan/123?chips=none")[0], 200)
                self.assertEqual(svc.get_multi_gw_plan.call_args.kwargs["chips"], [])
        finally:
            httpd.shutdown()
            httpd.server_close()

    def test_17_bounded_lru_cache_hit_and_eviction(self) -> None:
        from fpl_engine.services.core import ServiceCore

        svc = ServiceCore(client=mock.MagicMock())
        svc._resp_cache = LRUDict(max_entries=2)
        calls = 0

        def _fake_plan(**kwargs: object) -> dict:
            nonlocal calls
            calls += 1
            return {"valid": True, "call": calls, "team_id": kwargs.get("team_id")}

        svc.get_multi_gw_plan = _fake_plan  # type: ignore[method-assign]
        httpd = ThreadingHTTPServer(("127.0.0.1", 0), server.FPLRequestHandler)
        base = f"http://127.0.0.1:{httpd.server_address[1]}"
        threading.Thread(target=httpd.serve_forever, daemon=True).start()
        try:
            with mock.patch.object(server, "SERVICE", svc):
                def _get(path: str) -> dict:
                    with urllib.request.urlopen(base + path, timeout=10) as r:
                        return json.loads(r.read())

                d1 = _get("/api/multi-gw-plan/1?horizon=6")
                d2 = _get("/api/multi-gw-plan/1?horizon=6")
                self.assertEqual(d1["call"], 1)
                self.assertEqual(d2["call"], 1)  # served from bounded LRU cache

                _get("/api/multi-gw-plan/2?horizon=6")
                _get("/api/multi-gw-plan/3?horizon=6")
                self.assertEqual(len(svc._resp_cache), 2)
                self.assertEqual(svc._resp_cache.evictions, 1)
        finally:
            httpd.shutdown()
            httpd.server_close()


if __name__ == "__main__":
    unittest.main()
