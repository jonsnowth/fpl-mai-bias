import unittest
from unittest import mock

from fpl_engine.rivals import analyze_rivals


def picks(starters, captain=None, bench=(), tc=False):
    out = []
    for i, e in enumerate(starters, 1):
        mult = (3 if tc else 2) if e == captain else 1
        out.append({"element": e, "multiplier": mult, "is_captain": e == captain, "position": i})
    for j, e in enumerate(bench, len(starters) + 1):
        out.append({"element": e, "multiplier": 0, "is_captain": False, "position": j})
    return out


META = {i: {"web_name": f"P{i}", "team_short": "AAA", "pos": 3, "pos_name": "MID"} for i in range(1, 10)}
XPTS = {1: 8.0, 2: 5.0, 3: 4.0, 4: 6.0, 5: 3.0}


def rival(entry, p):
    return {"entry": entry, "entry_name": f"R{entry}", "player_name": "x", "rank": entry, "total": 0, "picks": p}


class TestAnalyzeRivals(unittest.TestCase):
    def setUp(self):
        # Me: 1 (C), 2, 3.  Rival A: 1 (C), 2, 4.  Rival B: 1, 4 (C), 5 (bench 2).
        self.me = picks([1, 2, 3], captain=1)
        self.rivals = [rival(1, picks([1, 2, 4], captain=1)), rival(2, picks([1, 4, 5], captain=4, bench=[2]))]
        self.r = analyze_rivals(self.me, self.rivals, XPTS, META)

    def by_id(self, key, eid):
        return next(p for p in self.r[key] if p["id"] == eid)

    def test_effective_ownership_counts_captain_and_bench(self):
        # Player 1: A captains (2), B starts (1) -> EO 150%. Player 2: A starts, B benches -> 50%.
        p4 = self.by_id("threats", 4)  # 4: A starts (1) + B captains (2) -> 150%
        self.assertEqual(p4["eo_pct"], 150.0)
        self.assertEqual(p4["owned_pct"], 100.0)
        self.assertEqual(p4["captain_pct"], 50.0)
        self.assertAlmostEqual(p4["swing"], -1.5 * 6.0)

    def test_expected_vs_average_is_sum_of_swings(self):
        # 1: (2-1.5)*8=4, 2: (1-0.5)*5=2.5, 3: (1-0)*4=4, 4: -9, 5: (0-0.5)*3=-1.5 -> 0.0
        self.assertAlmostEqual(self.r["expected_vs_average"], 0.0)

    def test_head_to_head_expected_diff(self):
        h = {x["entry"]: x for x in self.r["head_to_head"]}
        # vs A: 1 same (2v2), 3: +4, 4: -6 -> -2.0
        self.assertEqual(h[1]["expected_diff"], -2.0)
        self.assertTrue(h[1]["same_captain"])
        self.assertEqual(h[1]["shared"], 2)
        # vs B: 1: (2-1)*8=8, 2: (1-0)*5=5, 3: 4, 4: -12, 5: -3 -> 2.0
        self.assertEqual(h[2]["expected_diff"], 2.0)
        self.assertEqual([c["id"] for c in h[2]["only_theirs"]], [4, 5])

    def test_captain_options_sorted_by_xpts_with_risk(self):
        opts = self.r["captain_options"]
        self.assertEqual([o["id"] for o in opts], [1, 2, 3])
        o1 = opts[0]
        self.assertTrue(o1["is_my_captain"])
        self.assertEqual(o1["captain_pct"], 50.0)
        self.assertAlmostEqual(o1["edge_if_captain"], 4.0)
        self.assertAlmostEqual(o1["exposure_if_not"], 4.0)
        self.assertEqual([c["id"] for c in self.r["rival_captains"]], [1, 4])

    def test_differentials_and_shields(self):
        self.assertEqual({p["id"] for p in self.r["differentials"]}, {1, 2, 3})
        self.assertEqual(self.r["differentials"][0]["id"], 1)  # tie 4.0 with 3, stable by order
        self.assertEqual({p["id"] for p in self.r["shields"]}, {1})

    def test_triple_captain_and_missing_picks(self):
        rivals = [rival(1, picks([1], captain=1, tc=True)), rival(2, [])]
        r = analyze_rivals(picks([2]), rivals, XPTS, META)
        self.assertEqual(r["rival_count"], 1)  # the team without picks is ignored
        self.assertEqual(self.by_key(r, "threats", 1)["eo_pct"], 300.0)

    @staticmethod
    def by_key(r, key, eid):
        return next(p for p in r[key] if p["id"] == eid)

    def test_no_rivals(self):
        r = analyze_rivals(picks([1, 2]), [], XPTS, META)
        self.assertEqual(r["rival_count"], 0)
        self.assertEqual(r["head_to_head"], [])


class TestLeagueRivalsService(unittest.TestCase):
    def test_scope_near_picks_neighbours_and_excludes_me(self):
        from app import FPLService

        svc = FPLService.__new__(FPLService)
        svc.client = mock.Mock()
        rows = [{"entry": e, "entry_name": f"T{e}", "player_name": "x", "rank": e, "total": 100 - e} for e in range(1, 21)]
        svc._fetch_league_page = mock.Mock(return_value=({"name": "L"}, rows))
        proj = {"players": {i: {"gw_xpts": {15: XPTS.get(i, 1.0)}, **META[i]} for i in META}}
        svc._load_projections = mock.Mock(return_value=({}, [], {"current_gw": 14, "next_gw": 15}, proj))
        svc.client.get_entry_picks.side_effect = lambda e, gw: {"picks": picks([1, 2], captain=1)}

        r = svc.get_league_rivals(1, 10, "near")
        self.assertEqual(r["my_rank"], 10)
        self.assertEqual(sorted(h["entry"] for h in r["head_to_head"]), [5, 6, 7, 8, 9, 11, 12, 13, 14, 15])

        r = svc.get_league_rivals(1, 999, "near")  # not on the page -> falls back to top 10
        self.assertEqual(r["scope"], "top")
        self.assertFalse(r["in_league_page"])
        self.assertEqual(len(r["head_to_head"]), 10)


if __name__ == "__main__":
    unittest.main()
