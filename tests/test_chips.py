"""Offline tests for the Chip Planner (fpl_engine/chips.py) using synthetic players."""

from __future__ import annotations

import random
import unittest

from fpl_engine.chips import (
    WC_WINDOW,
    assign_chips,
    combine_gw_pmf,
    compute_chip_values,
    extend_players_long_range,
    fixture_counts,
    solver_jobs,
    special_gameweeks,
    wildcard_followup_values,
)
from fpl_engine.optimizer import optimize_lineup, optimize_squad_from_scratch, validate_squad

GWS = [15, 16, 17, 18, 19, 20]


def make_players(seed: int = 1) -> dict[int, dict]:
    rnd = random.Random(seed)
    pm: dict[int, dict] = {}
    pid = 1
    for team in range(1, 21):
        for pos, count in {1: 3, 2: 8, 3: 8, 4: 5}.items():
            for _ in range(count):
                cost = int(round(({1: 4.5, 2: 4.5, 3: 5.5, 4: 6.0}[pos] + rnd.random() * {1: 1.5, 2: 2.5, 3: 7, 4: 8}[pos]) * 10))
                quality = (cost / 10 - 3.5) * 0.9 + rnd.gauss(0, 0.6)
                gw_xpts = {g: max(0.0, round(quality * (0.7 + 0.6 * rnd.random()), 2)) for g in GWS}
                pm[pid] = {
                    "id": pid, "pos": pos, "team_id": team, "now_cost": cost, "gw_xpts": gw_xpts,
                    "gw_xmins": {g: 80.0 for g in GWS},
                    "rolling": {"eff_xgi90": 0.2, "last3_xg": 0.1, "last3_xgi": 0.2},
                    "selected_by_percent": rnd.random() * 30, "status": "a", "web_name": f"P{pid}",
                    "team_short": f"T{team}", "pos_name": {1: "GK", 2: "DEF", 3: "MID", 4: "FWD"}[pos],
                    "horizon_xpts": sum(gw_xpts.values()), "upcoming_fixtures": [], "warnings": [],
                }
                pid += 1
    return pm


def cheapest_valid_squad(pm: dict[int, dict]) -> list[int]:
    squad: list[int] = []
    clubs: dict[int, int] = {}
    for pos, need in {1: 2, 2: 5, 3: 5, 4: 3}.items():
        for p in sorted((p for p in pm.values() if p["pos"] == pos), key=lambda p: p["now_cost"]):
            if need == 0:
                break
            if clubs.get(p["team_id"], 0) < 3:
                squad.append(p["id"])
                clubs[p["team_id"]] = clubs.get(p["team_id"], 0) + 1
                need -= 1
    return squad


def row(gw: int, **vals: float | None) -> dict:
    alias = {"wildcard": "wc", "freehit": "freehit", "bboost": "bb", "3xc": "tc"}
    return {"gw": gw, **{chip: {"value": vals.get(a, 0.0)} for chip, a in alias.items()}}


class TestChipValues(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.pm = make_players()
        cls.squad = cheapest_valid_squad(cls.pm)
        ok, errs, _ = validate_squad(cls.squad, cls.pm)
        assert ok, errs
        cls.budget = 1000

        def solver(gws: list[int], mode: str) -> list[int] | None:
            res = optimize_squad_from_scratch(cls.pm, gws, mode=mode, budget=cls.budget)
            return res["squad_ids"] if res["valid"] else None

        cls.rows = compute_chip_values(cls.squad, cls.pm, GWS, half_end=19, solver=solver)

    def test_rows_stop_at_half_end(self) -> None:
        self.assertEqual([r["gw"] for r in self.rows], [15, 16, 17, 18, 19])

    def test_wildcard_is_real_squad_rebuild_not_bench_reshuffle(self) -> None:
        # A cheap starting squad with 100m budget must show a large WC gain over 5 GWs.
        # The old frontend logic (best XI from the same 15) would give ~0 for a correctly set lineup.
        first = self.rows[0]
        manual = 0.0
        wc = optimize_squad_from_scratch(self.pm, GWS[:WC_WINDOW], mode="wildcard", budget=self.budget)
        for g in GWS[:WC_WINDOW]:
            manual += optimize_lineup(wc["squad_ids"], self.pm, g)["starting_xpts_with_captain"]
            manual -= optimize_lineup(self.squad, self.pm, g)["starting_xpts_with_captain"]
        self.assertGreater(first["wildcard"]["value"], 10)
        self.assertAlmostEqual(first["wildcard"]["value"], round(manual, 2), places=1)
        self.assertFalse(first["wildcard"]["partial"])

    def test_wildcard_partial_window_scaled(self) -> None:
        last = self.rows[-1]  # GW19: only GW19-20 projected
        self.assertTrue(last["wildcard"]["partial"])
        self.assertEqual(last["wildcard"]["window"], [19, 20])

    def test_freehit_beats_current_squad_and_is_non_negative(self) -> None:
        for r in self.rows:
            self.assertIsNotNone(r["freehit"]["value"])
            self.assertGreaterEqual(r["freehit"]["value"], 0.0)
        self.assertGreater(self.rows[0]["freehit"]["value"], 5)

    def test_tc_and_bb_match_lineup(self) -> None:
        lu = optimize_lineup(self.squad, self.pm, 15)
        cap = self.pm[lu["captain_id"]]["gw_xpts"][15]
        self.assertAlmostEqual(self.rows[0]["3xc"]["value"], round(cap, 2))
        self.assertAlmostEqual(self.rows[0]["bboost"]["value"], lu["bench_xpts"])

    def test_confidence_drops_with_distance(self) -> None:
        self.assertEqual(self.rows[0]["confidence"], "high")
        self.assertEqual(self.rows[-1]["confidence"], "low")


class TestLongRange(unittest.TestCase):
    def test_double_and_blank_detection_and_scaling(self) -> None:
        fixtures = [{"event": g, "team_h": 2 * k + 1, "team_a": 2 * k + 2} for g in range(15, 30) for k in range(10)]
        fixtures = [f for f in fixtures if not (f["event"] == 25 and f["team_h"] == 1)]  # teams 1,2 blank GW25
        fixtures.append({"event": 26, "team_h": 1, "team_a": 2})  # rearranged -> teams 1,2 double GW26
        fixtures.append({"event": None, "team_h": 3, "team_a": 4})  # unscheduled, ignored
        counts = fixture_counts(fixtures)
        sp = special_gameweeks(counts, [24, 25, 26])
        self.assertEqual(sp[24], {"double": [], "blank": []})
        self.assertEqual(sp[25]["blank"], [1, 2])
        self.assertEqual(sp[26]["double"], [1, 2])

        pm = {1: {"id": 1, "team_id": 1, "gw_xpts": {15: 4.0, 16: 6.0}, "gw_xmins": {15: 90.0, 16: 80.0}}}
        ext = extend_players_long_range(pm, [15, 16], [24, 25, 26], counts)
        self.assertEqual(ext[1]["gw_xpts"][24], 5.0)  # avg 5 per fixture x 1
        self.assertEqual(ext[1]["gw_xpts"][25], 0.0)  # blank
        self.assertEqual(ext[1]["gw_xpts"][26], 10.0)  # double
        self.assertNotIn(24, pm[1]["gw_xpts"])  # original untouched


class TestWildcardFollowUp(unittest.TestCase):
    def test_assignment_uses_post_wildcard_values(self) -> None:
        rows = [row(15, wc=20.0, bb=5.0), row(16, wc=18.0, bb=6.0), row(17, wc=10.0, bb=7.0)]
        # With the WC squad from GW15, Bench Boost in GW17 is worth far more than on the old team
        after = {(15, 16, "bboost"): 9.0, (15, 17, "bboost"): 16.0, (16, 17, "bboost"): 12.0}
        plan, total = assign_chips(rows, ["wildcard", "bboost"], must_use_all=False, after_wildcard=after)
        by = {p["chip"]: p for p in plan}
        self.assertEqual((by["wildcard"]["gw"], by["bboost"]["gw"]), (15, 17))
        self.assertAlmostEqual(total, 36.0)
        self.assertTrue(by["bboost"].get("after_wildcard"))
        # Without follow-up values the planner would only see BB = 7 in GW17
        _, total_plain = assign_chips(rows, ["wildcard", "bboost"], must_use_all=False)
        self.assertAlmostEqual(total_plain, 27.0)

    def test_bb_before_wildcard_keeps_old_value(self) -> None:
        rows = [row(15, wc=1.0, bb=30.0), row(16, wc=25.0, bb=1.0)]
        plan, _ = assign_chips(rows, ["wildcard", "bboost"], must_use_all=True, after_wildcard={(15, 16, "bboost"): 2.0})
        by = {p["chip"]: p for p in plan}
        self.assertEqual((by["bboost"]["gw"], by["wildcard"]["gw"]), (15, 16))
        self.assertNotIn("after_wildcard", by["bboost"])

    def test_followup_values_use_wc_squad(self) -> None:
        pm = make_players(seed=7)
        squad = cheapest_valid_squad(pm)

        def solver(gws: list[int], mode: str) -> list[int] | None:
            res = optimize_squad_from_scratch(pm, gws, mode=mode, budget=1000)
            return res["squad_ids"] if res["valid"] else None

        rows = compute_chip_values(squad, pm, GWS, 19, solver)
        after = wildcard_followup_values(rows, pm, GWS, solver)
        self.assertIn((15, 16, "bboost"), after)
        self.assertNotIn((16, 15, "bboost"), after)  # only GWs after the wildcard
        # A 100m WC squad captain beats the cheapest-squad captain
        self.assertGreater(after[(15, 16, "3xc")], rows[1]["3xc"]["value"])


class TestSolverJobs(unittest.TestCase):
    def test_warmup_jobs_match_planner_calls(self) -> None:
        # Warm-up must pre-compute exactly the cache keys the planner will ask for.
        pm = make_players(seed=5)
        calls: list[tuple[tuple[int, ...], str]] = []

        def recorder(gws: list[int], mode: str) -> list[int] | None:
            calls.append((tuple(gws), mode))
            return None

        compute_chip_values(cheapest_valid_squad(pm), pm, GWS, 19, recorder)
        self.assertEqual(calls, [(tuple(g), m) for g, m in solver_jobs(GWS, 19)])


class TestAssignChips(unittest.TestCase):
    def test_one_chip_per_gw_when_two_chips_want_same_gw(self) -> None:
        rows = [row(15, tc=12.0, bb=10.0), row(16, tc=6.0, bb=3.0), row(17, tc=5.0, bb=8.0)]
        plan, total = assign_chips(rows, ["3xc", "bboost"], must_use_all=False)
        gws = [p["gw"] for p in plan]
        self.assertEqual(len(gws), len(set(gws)))
        by_chip = {p["chip"]: p["gw"] for p in plan}
        # Best split: TC GW15 (12) + BB GW17 (8) = 20  >  BB GW15 (10) + TC GW16 (6) = 16
        self.assertEqual(by_chip, {"3xc": 15, "bboost": 17})
        self.assertAlmostEqual(total, 20.0)

    def test_must_use_all_assigns_every_chip_even_low_value(self) -> None:
        rows = [row(18, tc=5.0, bb=0.0, freehit=0.0), row(19, tc=4.0, bb=1.0, freehit=0.0)]
        plan, _ = assign_chips(rows, ["3xc", "bboost", "freehit"], must_use_all=True)
        assigned = [p for p in plan if p["gw"] is not None]
        self.assertEqual(len(assigned), 2)  # only 2 GWs left for 3 chips
        self.assertEqual(len({p["gw"] for p in assigned}), 2)

    def test_can_hold_chip_when_half_not_fully_projected(self) -> None:
        rows = [row(25, tc=0.0, bb=4.0)]
        plan, _ = assign_chips(rows, ["3xc", "bboost"], must_use_all=False)
        by_chip = {p["chip"]: p["gw"] for p in plan}
        self.assertEqual(by_chip, {"3xc": None, "bboost": 25})

    def test_skips_gw_with_unknown_value(self) -> None:
        rows = [row(15, freehit=None), row(16, freehit=7.0)]
        plan, _ = assign_chips(rows, ["freehit"], must_use_all=True)
        self.assertEqual(plan[0]["gw"], 16)


class TestChipPlanService(unittest.TestCase):
    def test_get_chip_plan_with_stubbed_team(self) -> None:
        from unittest import mock

        from app import FPLService

        pm = make_players(seed=3)
        squad = cheapest_valid_squad(pm)
        ctx = {
            "players_map": pm,
            "proj": {"gws": GWS},
            "gw_ctx": {"next_gw": 15},
            "total_sellable_value": 1003,
            "squad_ids": squad,
            "available_chips": [
                {"name": "wildcard", "available": False, "used_event": 4, "window": "GW2-GW19"},
                {"name": "freehit", "available": True, "used_event": None, "window": "GW2-GW19"},
                {"name": "bboost", "available": True, "used_event": None, "window": "GW1-GW19"},
                {"name": "3xc", "available": True, "used_event": None, "window": "GW1-GW19"},
            ],
            "bootstrap": {
                "events": [{"id": 19, "deadline_time": "2027-01-02T13:30:00Z"}],
                "teams": [{"id": t, "short_name": f"T{t}"} for t in range(1, 21)],
            },
            # Full round each GW, except teams 1 & 2 blank in GW30 and double in GW33
            "fixtures": [
                {"event": g, "team_h": 2 * k + 1, "team_a": 2 * k + 2}
                for g in range(15, 39)
                for k in range(10)
                if not (g == 30 and k == 0)
            ]
            + [{"event": 33, "team_h": 1, "team_a": 2}],
        }
        svc = FPLService()
        with mock.patch.object(FPLService, "_load_team_context", return_value=ctx):
            res = svc.get_chip_plan(123)
        self.assertEqual(res["half_end"], 19)
        self.assertEqual(res["half_end_deadline"], "2027-01-02T13:30:00Z")
        self.assertTrue(res["projected_to_half_end"])
        self.assertEqual(sorted(res["remaining"]), ["3xc", "bboost", "freehit"])
        planned = [p for p in res["plan"] if p["gw"] is not None]
        self.assertEqual(len(planned), 3)  # expiring chips must all be scheduled
        self.assertEqual(len({p["gw"] for p in planned}), 3)
        self.assertTrue(all(15 <= p["gw"] <= 19 for p in planned))

        sh = res["second_half"]
        self.assertIsNotNone(sh)
        self.assertEqual([r["gw"] for r in sh["rows"]], list(range(20, 39)))
        self.assertTrue(sh["has_specials"])
        by_gw = {r["gw"]: r for r in sh["rows"]}
        self.assertEqual(by_gw[30]["blank"], ["T1", "T2"])
        self.assertEqual(by_gw[33]["double"], ["T1", "T2"])
        self.assertIsNotNone(by_gw[30]["freehit"]["value"])  # FH evaluated on special GWs
        self.assertIsNone(by_gw[25]["freehit"]["value"])  # ...and skipped on normal GWs
        sh_gws = [p["gw"] for p in sh["plan"] if p["gw"]]
        self.assertEqual(len(sh_gws), len(set(sh_gws)))


class TestCalibratedChipScoring(unittest.TestCase):
    def test_tc_score_rewards_upside_and_penalizes_pnone(self) -> None:
        pm = make_players(seed=3)
        squad = cheapest_valid_squad(pm)
        lu = optimize_lineup(squad, pm, GWS[0])
        cap_id = lu["captain_id"]
        pm[cap_id]["gw_xpts"][GWS[0]] = 8.0
        pm[cap_id]["gw_xmins"][GWS[0]] = 85.0
        pm[cap_id]["next_gw_range"] = {"p10": 2.0, "p50": 7.0, "p90": 15.0, "p_ge10": 25.0, "p_blank": 15.0}
        rows_hi = compute_chip_values(squad, pm, GWS[:2], half_end=GWS[1], solver=lambda g, m: None)

        pm[cap_id]["next_gw_range"] = {"p10": 2.0, "p50": 7.0, "p90": 10.0, "p_ge10": 5.0, "p_blank": 15.0}
        rows_lo = compute_chip_values(squad, pm, GWS[:2], half_end=GWS[1], solver=lambda g, m: None)
        self.assertGreater(rows_hi[0]["3xc"]["score"], rows_lo[0]["3xc"]["score"])
        self.assertAlmostEqual(rows_hi[0]["3xc"]["value"], rows_lo[0]["3xc"]["value"])

        # High rotation/no-appearance risk lowers TC score
        pm[cap_id]["gw_xmins"][GWS[0]] = 25.0
        rows_risk = compute_chip_values(squad, pm, GWS[:2], half_end=GWS[1], solver=lambda g, m: None)
        self.assertLess(rows_risk[0]["3xc"]["score"], rows_lo[0]["3xc"]["score"])
        self.assertGreater(rows_risk[0]["3xc"]["p_none"], rows_lo[0]["3xc"]["p_none"])

    def test_bb_score_prefers_nailed_bench_and_assign_chips_uses_score(self) -> None:
        pm = make_players(seed=4)
        squad = cheapest_valid_squad(pm)
        lu = optimize_lineup(squad, pm, GWS[0])
        for bp in lu["bench"]:
            pm[bp["id"]]["gw_xmins"][GWS[0]] = 85.0
        rows_nailed = compute_chip_values(squad, pm, GWS[:2], half_end=GWS[1], solver=lambda g, m: None)
        for bp in lu["bench"]:
            pm[bp["id"]]["gw_xmins"][GWS[0]] = 20.0
        rows_risky = compute_chip_values(squad, pm, GWS[:2], half_end=GWS[1], solver=lambda g, m: None)
        self.assertGreater(rows_nailed[0]["bboost"]["expected_playing"], rows_risky[0]["bboost"]["expected_playing"])
        self.assertGreater(rows_nailed[0]["bboost"]["score"], rows_risky[0]["bboost"]["score"])

        # assign_chips breaks ties on value using score
        tie_rows = [
            {"gw": 15, "3xc": {"value": 8.0, "score": 8.1}},
            {"gw": 16, "3xc": {"value": 8.0, "score": 9.2}},
        ]
        plan, total = assign_chips(tie_rows, ["3xc"], must_use_all=False)
        self.assertEqual(plan[0]["gw"], 16)
        self.assertAlmostEqual(total, 8.0)

    def test_combine_gw_pmf_sgw_and_dgw(self) -> None:
        sgw_pmf = {2: 0.5, 6: 0.3, 10: 0.2}
        sgw = combine_gw_pmf([sgw_pmf])
        self.assertAlmostEqual(sgw["mean"], 4.8, places=3)
        self.assertEqual(sgw["gw_p_10plus"], 0.2)
        self.assertEqual(sgw["gw_p_blank"], 0.5)

        # DGW: convolve two identical SGW PMFs -> mean doubles (9.6), P(10+) & P(15+) jump
        dgw = combine_gw_pmf([sgw_pmf, sgw_pmf])
        self.assertAlmostEqual(dgw["mean"], 9.6, places=3)
        self.assertGreater(dgw["gw_p_10plus"], sgw["gw_p_10plus"])
        self.assertGreater(dgw["gw_p_15plus"], 0.0)
        self.assertLessEqual(dgw["gw_p10"], dgw["gw_p50"])
        self.assertLessEqual(dgw["gw_p50"], dgw["gw_p90"])

    def test_bb_autosub_overlap_when_starter_injured(self) -> None:
        pm = make_players(seed=7)
        squad = cheapest_valid_squad(pm)
        lu = optimize_lineup(squad, pm, GWS[0])
        # Injure one outfield starter (xmins=0 -> high p_none)
        out_starter = next(sp for sp in lu["starters"] if sp["pos"] != 1)
        pm[out_starter["id"]]["gw_xmins"][GWS[0]] = 0.0
        rows = compute_chip_values(squad, pm, GWS[:2], half_end=GWS[1], solver=lambda g, m: None)
        bb = rows[0]["bboost"]
        self.assertGreater(bb["bb_autosub_overlap"], 0.0)
        self.assertLess(bb["bb_net_ev"], bb["bb_raw_ev"])
        self.assertIn("bb_p10", bb)
        self.assertIn("bb_p50", bb)
        self.assertIn("bb_p90", bb)
        self.assertIn("bb_p_15plus", bb)

    def test_tc_soft_guard_and_fh_metrics(self) -> None:
        pm = make_players(seed=9)
        squad = cheapest_valid_squad(pm)
        lu = optimize_lineup(squad, pm, GWS[0])
        cap_id = lu["captain_id"]
        # Force rotation risk on captain (p_60 < 0.75)
        pm[cap_id]["gw_xmins"][GWS[0]] = 55.0

        def fh_solver(gws: list[int], mode: str) -> list[int] | None:
            if mode == "freehit":
                res = optimize_squad_from_scratch(pm, gws, mode="freehit", budget=1000)
                return res["squad_ids"] if res["valid"] else None
            return None

        rows = compute_chip_values(squad, pm, GWS[:2], half_end=GWS[1], solver=fh_solver)
        tc = rows[0]["3xc"]
        self.assertTrue(tc["tc_rotation_guard"])
        self.assertLess(tc["tc_reliability"], 0.75)
        self.assertIn("tc_p10plus", tc)
        self.assertIn("tc_p15plus", tc)
        self.assertIn("tc_blank_prob", tc)

        fh = rows[0]["freehit"]
        self.assertIsNotNone(fh["fh_ev_gain"])
        self.assertGreater(fh["fh_current_active"], 0.0)
        self.assertGreater(fh["fh_upside_p10plus"], 0.0)


if __name__ == "__main__":
    unittest.main()
