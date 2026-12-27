"""Unit tests for Upgrade Bundle: Multi-GW v2, Fixture Swing Radar, H2H Captaincy PMF, Modularization."""

from __future__ import annotations

import json
import pathlib
import threading
import unittest
import urllib.error
import urllib.request
from http.server import ThreadingHTTPServer
from unittest import mock

from fpl_engine import model as model_facade
from fpl_engine import modeling as modeling_pkg
from fpl_engine import server
from fpl_engine.captaincy_h2h import compare_captain_pair, compute_captain_h2h_matrix
from fpl_engine.fixture_swing import compute_fixture_swing_radar
from fpl_engine.multi_gw_optimizer import _swap_price_urgency, optimize_multi_gw_joint


def _mk_player(
    pid: int,
    pos: int,
    team_id: int,
    cost: int = 50,
    xpts_by_gw: dict[int, float] | None = None,
    eo: float = 20.0,
    price_alert: str = "stable",
) -> dict:
    xmap = dict(xpts_by_gw or {g: 4.0 for g in range(1, 9)})
    return {
        "id": pid,
        "web_name": f"P{pid}",
        "team_id": team_id,
        "team_short": f"T{team_id}",
        "pos": pos,
        "pos_name": {1: "GK", 2: "DEF", 3: "MID", 4: "FWD"}[pos],
        "now_cost": cost,
        "status": "a",
        "selected_by_percent": eo,
        "price_alert": price_alert,
        "rolling": {"eff_xgi90": 0.2},
        "gw_xpts": xmap,
        "gw_xmins": {g: 85.0 for g in xmap},
        "next_gw_xpts": xmap[min(xmap)],
        "upcoming_fixtures": [],
    }


def _mk_world(gws: list[int]) -> tuple[list[int], dict[int, dict], dict[int, dict]]:
    pm: dict[int, dict] = {}
    sq: list[int] = []
    pid = 1
    for pos, cnt in ((1, 2), (2, 5), (3, 5), (4, 3)):
        for _ in range(cnt):
            pm[pid] = _mk_player(pid, pos, pid, cost=50, xpts_by_gw={g: 4.0 for g in gws})
            sq.append(pid)
            pid += 1
    vals = {eid: {"selling_cost": 50, "purchase_cost": 50, "locked_profit": 0} for eid in sq}
    return sq, pm, vals


def _mk_matrix(gws: list[int], team_fdrs: dict[int, tuple[str, list[float]]]) -> dict:
    teams = []
    for tid, (short, fdrs) in team_fdrs.items():
        cells = [
            {
                "gw": g,
                "label": f"OPP{i} (H)",
                "overall_fdr": fdrs[i],
                "attacking_fdr": fdrs[i],
                "defensive_fdr": fdrs[i],
                "is_blank": False,
                "is_double": False,
            }
            for i, g in enumerate(gws)
        ]
        teams.append({"team_id": tid, "short_name": short, "name": f"Team {short}", "cells": cells})
    return {"gws": gws, "teams": teams}


class TestMultiGwV2(unittest.TestCase):
    def test_01_locked_ids_never_sold(self) -> None:
        gws = [1, 2, 3, 4, 5, 6]
        sq, pm, vals = _mk_world(gws)
        pm[15] = _mk_player(15, 4, 15, cost=50, xpts_by_gw={g: 0.5 for g in gws})
        pm[101] = _mk_player(101, 4, 16, cost=50, xpts_by_gw={g: 10.0 for g in gws})

        res = optimize_multi_gw_joint(
            sq, vals, bank=0, available_ft=2, players_map=pm, gws=gws, locked_ids=[15]
        )
        self.assertTrue(res["valid"])
        for path in res["paths"]:
            sold_ids = {sw["out"]["id"] for st in path["steps"] for sw in st["swaps"]}
            self.assertNotIn(15, sold_ids)

    def test_02_banned_ids_never_bought(self) -> None:
        gws = [1, 2, 3, 4, 5, 6]
        sq, pm, vals = _mk_world(gws)
        pm[15] = _mk_player(15, 4, 15, cost=50, xpts_by_gw={g: 1.0 for g in gws})
        pm[101] = _mk_player(101, 4, 16, cost=50, xpts_by_gw={g: 12.0 for g in gws})
        pm[102] = _mk_player(102, 4, 17, cost=50, xpts_by_gw={g: 7.0 for g in gws})

        res = optimize_multi_gw_joint(
            sq, vals, bank=0, available_ft=2, players_map=pm, gws=gws, banned_ids=[101]
        )
        self.assertTrue(res["valid"])
        for path in res["paths"]:
            bought_ids = {sw["in"]["id"] for st in path["steps"] for sw in st["swaps"]}
            self.assertNotIn(101, bought_ids)
        opt = next(p for p in res["paths"] if p["key"] == "optimal")
        self.assertIn(102, {sw["in"]["id"] for st in opt["steps"] for sw in st["swaps"]})

    def test_03_pinned_chip_forced_to_exact_gw(self) -> None:
        gws = [1, 2, 3, 4, 5, 6]
        sq, pm, vals = _mk_world(gws)
        # Peak is GW4, but user pins 3xc to GW2 -> must play 3xc on GW2!
        pm[15]["gw_xpts"][4] = 15.0
        pm[15]["gw_xpts"][2] = 6.0

        res = optimize_multi_gw_joint(
            sq,
            vals,
            bank=0,
            available_ft=1,
            players_map=pm,
            gws=gws,
            allowed_chips=["3xc"],
            pinned_chips={"3xc": 2},
        )
        self.assertTrue(res["valid"])
        for path in res["paths"]:
            self.assertEqual(path["chips_used"], [{"chip": "3xc", "gw": 2}])

    def test_04_pinned_wildcard_and_dead_end_setup(self) -> None:
        gws = [10, 11, 12, 13, 14, 15]
        sq, pm, vals = _mk_world(gws)
        wc_ids = []
        pid = 501
        for pos, cnt in ((1, 2), (2, 5), (3, 5), (4, 3)):
            for _ in range(cnt):
                pm[pid] = _mk_player(pid, pos, pid - 480, cost=50, xpts_by_gw={g: 6.5 for g in gws})
                wc_ids.append(pid)
                pid += 1

        def fake_solver(sub_gws: list[int], mode: str, budget: int) -> list[int] | None:
            return wc_ids if mode == "wildcard" else None

        res = optimize_multi_gw_joint(
            sq,
            vals,
            bank=0,
            available_ft=2,
            players_map=pm,
            gws=gws,
            pinned_chips={"wildcard": 13},
            chip_solver=fake_solver,
        )
        self.assertTrue(res["valid"])
        for path in res["paths"]:
            self.assertEqual(path["chips_used"], [{"chip": "wildcard", "gw": 13}])
            gw13 = next(st for st in path["steps"] if st["gw"] == 13)
            self.assertEqual(gw13["hit_cost"], 0)
            self.assertEqual(gw13["ft_after"], gw13["ft_before"])

    def test_05_price_rise_urgency_guard(self) -> None:
        out_p = _mk_player(1, 3, 1, cost=50, price_alert="falling")
        in_p = _mk_player(2, 3, 2, cost=50, price_alert="rising")

        warn_tight = _swap_price_urgency(out_p, in_p, bank_after=0)
        self.assertEqual(len(warn_tight), 2)
        self.assertTrue(all(w["urgent"] for w in warn_tight))
        self.assertEqual({w["kind"] for w in warn_tight}, {"buy_soon", "sell_soon"})

        warn_slack = _swap_price_urgency(out_p, in_p, bank_after=10)
        self.assertEqual(len(warn_slack), 2)
        self.assertTrue(all(not w["urgent"] for w in warn_slack))

    def test_06_multi_gw_v2_propagates_warnings_in_steps(self) -> None:
        gws = [1, 2, 3, 4, 5, 6]
        sq, pm, vals = _mk_world(gws)
        pm[15] = _mk_player(15, 4, 15, cost=50, xpts_by_gw={g: 1.0 for g in gws}, price_alert="falling")
        pm[101] = _mk_player(101, 4, 16, cost=50, xpts_by_gw={g: 8.5 for g in gws}, price_alert="rising")

        res = optimize_multi_gw_joint(sq, vals, bank=0, available_ft=1, players_map=pm, gws=gws)
        opt = next(p for p in res["paths"] if p["key"] == "optimal")
        warn_steps = [st for st in opt["steps"] if st.get("price_warnings")]
        self.assertTrue(warn_steps)
        self.assertTrue(any(w["urgent"] for w in warn_steps[0]["price_warnings"]))

    def test_07_server_validates_locked_banned_and_pin(self) -> None:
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

                self.assertEqual(_get("/api/multi-gw-plan/10?locked=abc")[0], 400)
                self.assertEqual(_get("/api/multi-gw-plan/10?banned=-5")[0], 400)
                self.assertEqual(_get("/api/multi-gw-plan/10?pin=bad")[0], 400)
                self.assertEqual(_get("/api/multi-gw-plan/10?pin=nope:12")[0], 400)
                self.assertEqual(_get("/api/multi-gw-plan/10?pin=wildcard:99")[0], 400)
                self.assertEqual(_get("/api/multi-gw-plan/10?pin=wildcard:20,freehit:20")[0], 400)

                st, _ = _get("/api/multi-gw-plan/10?locked=1,2&banned=3,4&pin=wildcard:20,3xc:22")
                self.assertEqual(st, 200)
                kw = svc.get_multi_gw_plan.call_args.kwargs
                self.assertEqual(kw["locked_ids"], [1, 2])
                self.assertEqual(kw["banned_ids"], [3, 4])
                self.assertEqual(kw["pinned_chips"], {"wildcard": 20, "3xc": 22})
        finally:
            httpd.shutdown()
            httpd.server_close()


class TestFixtureSwingRadar(unittest.TestCase):
    def test_08_detects_buy_window(self) -> None:
        gws = [10, 11, 12, 13, 14, 15, 16, 17]
        mat = _mk_matrix(
            gws,
            {1: ("ARS", [4.5, 4.2, 2.0, 1.8, 2.1, 2.0, 2.5, 2.5])},
        )
        radar = compute_fixture_swing_radar(mat, window=4)
        self.assertEqual(len(radar["buy_windows"]), 1)
        bw = radar["buy_windows"][0]
        self.assertEqual(bw["short_name"], "ARS")
        self.assertEqual(bw["entry_gw"], 12)
        self.assertGreater(bw["swing"], 1.5)

    def test_09_detects_sell_window(self) -> None:
        gws = [10, 11, 12, 13, 14, 15, 16, 17]
        mat = _mk_matrix(
            gws,
            {2: ("CHE", [1.8, 2.0, 4.2, 4.0, 3.8, 4.5, 3.5, 3.5])},
        )
        radar = compute_fixture_swing_radar(mat, window=4)
        self.assertEqual(len(radar["sell_windows"]), 1)
        sw = radar["sell_windows"][0]
        self.assertEqual(sw["short_name"], "CHE")
        self.assertEqual(sw["exit_gw"], 12)
        self.assertLess(sw["swing"], -1.5)

    def test_10_generates_matching_pivot_pairs(self) -> None:
        gws = [10, 11, 12, 13, 14, 15, 16, 17]
        mat = _mk_matrix(
            gws,
            {
                1: ("ARS", [4.5, 4.2, 2.0, 1.8, 2.1, 2.0, 2.5, 2.5]),
                2: ("CHE", [1.8, 2.0, 4.2, 4.0, 3.8, 4.5, 3.5, 3.5]),
            },
        )
        players = {
            10: {"id": 10, "web_name": "Saka", "team": 1, "element_type": 3, "now_cost": 100, "ep_next": "6.5", "status": "a"},
            20: {"id": 20, "web_name": "Palmer", "team": 2, "element_type": 3, "now_cost": 105, "ep_next": "5.5", "status": "a"},
            30: {"id": 30, "web_name": "CheapGK", "team": 1, "element_type": 1, "now_cost": 45, "ep_next": "3.0", "status": "a"},
        }
        radar = compute_fixture_swing_radar(mat, players_map=players, window=4)
        self.assertTrue(radar["pivot_pairs"])
        pv = radar["pivot_pairs"][0]
        self.assertEqual(pv["out_player"]["web_name"], "Palmer")
        self.assertEqual(pv["in_player"]["web_name"], "Saka")
        self.assertEqual(pv["pivot_gw"], 12)
        self.assertLessEqual(abs(pv["cost_diff"]), 15)

    def test_11_fixture_swing_api_validation(self) -> None:
        svc = mock.MagicMock()
        svc._cached.side_effect = lambda key, ttl, fn: fn()
        svc.get_fixture_swing_data.return_value = {"gws": [1, 2, 3], "buy_windows": [], "sell_windows": [], "pivot_pairs": []}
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

                self.assertEqual(_get("/api/fixture-swing?horizon=2")[0], 400)
                self.assertEqual(_get("/api/fixture-swing?horizon=20")[0], 400)
                self.assertEqual(_get("/api/fixture-swing?window=1")[0], 400)
                self.assertEqual(_get("/api/fixture-swing?window=9")[0], 400)
                st, _ = _get("/api/fixture-swing?horizon=10&window=4")
                self.assertEqual(st, 200)
                svc.get_fixture_swing_data.assert_called_once_with(horizon=10, window=4)
        finally:
            httpd.shutdown()
            httpd.server_close()


class TestCaptaincyH2hMatrix(unittest.TestCase):
    def test_12_probabilities_sum_to_100_and_ev_matches(self) -> None:
        pmf_a = {2: 0.4, 8: 0.4, 14: 0.2}  # E = 6.8
        pmf_b = {2: 0.5, 6: 0.3, 12: 0.2}  # E = 5.2
        res = compare_captain_pair(pmf_a, pmf_b, eo_b=45.0, cap_mult=2)
        self.assertAlmostEqual(res["p_win"] + res["p_draw"] + res["p_loss"], 100.0, places=0)
        self.assertAlmostEqual(res["ev_diff"], 2 * (6.8 - 5.2), places=2)

    def test_13_identical_pmfs_are_symmetric(self) -> None:
        pmf = {2: 0.3, 6: 0.4, 10: 0.3}
        res = compare_captain_pair(pmf, pmf, eo_b=20.0, cap_mult=2)
        self.assertEqual(res["p_win"], res["p_loss"])
        self.assertEqual(res["ev_diff"], 0.0)
        self.assertEqual(res["p_big_win"], res["p_big_loss"])

    def test_14_dominating_pmf_wins_100_percent(self) -> None:
        res = compare_captain_pair({10: 1.0}, {2: 1.0}, eo_b=50.0, cap_mult=2)
        self.assertEqual(res["p_win"], 100.0)
        self.assertEqual(res["p_draw"], 0.0)
        self.assertEqual(res["p_loss"], 0.0)
        self.assertEqual(res["p_big_win"], 100.0)
        self.assertEqual(res["p_big_loss"], 0.0)
        self.assertEqual(res["ev_diff"], 16.0)

    def test_15_matrix_includes_template_eo_captain(self) -> None:
        cands = [
            {"id": 1, "web_name": "A", "team_short": "T1", "xpts": 7.0, "selected_by_percent": 15.0},
            {"id": 2, "web_name": "B", "team_short": "T2", "xpts": 6.5, "selected_by_percent": 10.0},
            {"id": 3, "web_name": "C", "team_short": "T3", "xpts": 6.2, "selected_by_percent": 5.0},
            {"id": 4, "web_name": "Tpl", "team_short": "T4", "xpts": 5.8, "selected_by_percent": 65.0},
        ]
        pmfs = {
            1: {2: 0.5, 12: 0.5},
            2: {6: 0.8, 10: 0.2},
            3: {2: 0.7, 14: 0.3},
            4: {6: 0.5, 10: 0.5},
        }
        out = compute_captain_h2h_matrix(cands, pmfs, cap_mult=2)
        self.assertEqual(out["template_id"], 4)
        self.assertIn(4, [c["id"] for c in out["candidates"]])
        self.assertEqual(len(out["matrix"]), 12)  # 4 * 3 pairs

    def test_16_high_variance_vs_steady_template_downside_risk(self) -> None:
        boom_bust = {2: 0.6, 15: 0.4}
        steady = {8: 1.0}
        res = compare_captain_pair(boom_bust, steady, eo_b=55.0, cap_mult=2)
        # When boom_bust blanks (4 pts) vs steady (16 pts) -> loss of 12 >= 10 pts with 60% prob!
        self.assertAlmostEqual(res["p_big_loss"], 60.0, places=1)
        self.assertAlmostEqual(res["p_big_win"], 40.0, places=1)
        self.assertIn("เสี่ยง", res["eo_risk_note"])


class TestModularizationAndDocs(unittest.TestCase):
    def test_17_model_facade_matches_modeling_package(self) -> None:
        self.assertEqual(
            model_facade.dixon_coles_summary(1.8, 1.1),
            modeling_pkg.dixon_coles_summary(1.8, 1.1),
        )
        self.assertEqual(
            model_facade.points_range([{2: 0.5, 6: 0.5}], 4.0),
            modeling_pkg.points_range([{2: 0.5, 6: 0.5}], 4.0),
        )
        self.assertIs(model_facade.build_player_projections, modeling_pkg.build_player_projections)
        self.assertIs(model_facade.get_fixture_matrix, modeling_pkg.get_fixture_matrix)
        self.assertIs(model_facade.build_dgw_bgw_radar, modeling_pkg.build_dgw_bgw_radar)

    def test_18_model_py_is_thin_facade(self) -> None:
        model_lines = pathlib.Path("fpl_engine/model.py").read_text(encoding="utf-8").splitlines()
        self.assertLess(len(model_lines), 100)
        self.assertTrue(pathlib.Path("fpl_engine/modeling/projections.py").is_file())

    def test_19_styles_css_slimmed_and_preserves_critical_tokens(self) -> None:
        css = pathlib.Path("static/styles.css").read_text(encoding="utf-8")
        extra = pathlib.Path("static/styles-extra.css").read_text(encoding="utf-8")
        self.assertLess(len(css.splitlines()), 4600)
        for tok in (".sk-shimmer", ".fpl-adaptive-overlay", "--bottom-nav-height"):
            self.assertIn(tok, css)
        for cls in (".mgw-pin-row", ".fx-pivot-radar", ".cap-h2h-box"):
            self.assertIn(cls, extra)

    def test_20_readme_documents_new_features(self) -> None:
        readme = pathlib.Path("README.md").read_text(encoding="utf-8")
        for kw in ("Multi-GW Transfer & Chip Joint Optimizer", "Fixture Swing & Pivot Radar", "Head-to-Head Captaincy Matrix", "modeling/"):
            self.assertIn(kw, readme)


if __name__ == "__main__":
    unittest.main()
