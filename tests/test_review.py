"""Offline tests for the post-GW review (fpl_engine/review.py)."""

from __future__ import annotations

import unittest

from fpl_engine.review import best_xi_points, review_gameweek

# 15-man squad: ids 1-2 GK, 3-7 DEF, 8-12 MID, 13-15 FWD
ELEMENTS = {i: {"web_name": f"P{i}", "element_type": 1 if i <= 2 else 2 if i <= 7 else 3 if i <= 12 else 4} for i in range(1, 16)}
ELEMENTS[99] = {"web_name": "Sold", "element_type": 3}


def picks(captain=10, vice=8, chip=None, subs=(), hit=0, points=60):
    # XI: 1 | 3,4,5,6 | 8,9,10,11 | 13,14   bench: 2, 7, 12, 15
    order = [1, 3, 4, 5, 6, 8, 9, 10, 11, 13, 14, 2, 7, 12, 15]
    return {
        "active_chip": chip,
        "automatic_subs": [{"element_out": o, "element_in": i} for o, i in subs],
        "entry_history": {"points": points, "event_transfers_cost": hit, "overall_rank": 50000},
        "picks": [
            {"element": e, "position": n + 1, "is_captain": e == captain, "is_vice_captain": e == vice}
            for n, e in enumerate(order)
        ],
    }


LIVE = {i: 2 for i in range(1, 16)}
LIVE.update({10: 5, 11: 13, 12: 9, 7: 6, 99: 1})


class TestReview(unittest.TestCase):
    def test_captain_and_bench(self) -> None:
        r = review_gameweek(15, picks(captain=10), LIVE, ELEMENTS, [], {"average_entry_score": 50, "highest_score": 120}, 60000)
        self.assertEqual(r["captain"]["name"], "P10")
        self.assertEqual(r["captain"]["best_name"], "P11")
        self.assertEqual(r["captain"]["missed"], 13 - 5)  # x2 captain: one extra copy
        self.assertEqual(r["bench_points"], 2 + 6 + 9 + 2)
        self.assertEqual(r["vs_average"], 10)
        self.assertEqual(r["rank_change"], 10000)

    def test_selection_lost_uses_legal_formation(self) -> None:
        r = review_gameweek(15, picks(), LIVE, ELEMENTS, [], None, None)
        # Best XI swaps in MID 12 (9) and DEF 7 (6) for 2-pointers: 3-5-2 or 4-5-1 are legal
        pts, xi = best_xi_points([int(p["element"]) for p in picks()["picks"]], LIVE, ELEMENTS)
        self.assertIn(12, xi)
        self.assertEqual(r["selection_lost"], pts - sum(LIVE[e] for e in [1, 3, 4, 5, 6, 8, 9, 10, 11, 13, 14]))
        self.assertTrue(any(b["name"] == "P12" for b in r["benched_better"]))

    def test_auto_subs_applied_before_judging(self) -> None:
        live = {**LIVE, 6: 0}
        r = review_gameweek(15, picks(subs=[(6, 7)]), live, ELEMENTS, [], None, None)
        self.assertNotIn("P7", [b["name"] for b in r["benched_better"]])  # 7 already came on
        self.assertEqual(r["bench_points"], 2 + 0 + 9 + 2)  # 6 sat on the bench after the sub

    def test_triple_captain_and_bench_boost(self) -> None:
        tc = review_gameweek(15, picks(captain=10, chip="3xc"), LIVE, ELEMENTS, [], None, None)
        self.assertEqual(tc["captain"]["missed"], (13 - 5) * 2)
        bb = review_gameweek(15, picks(chip="bboost"), LIVE, ELEMENTS, [], None, None)
        self.assertEqual(bb["bench_points"], 0)
        self.assertEqual(bb["selection_lost"], 0)

    def test_vice_takes_armband_when_captain_benched_by_autosub(self) -> None:
        live = {**LIVE, 10: 0}
        r = review_gameweek(15, picks(captain=10, vice=11, subs=[(10, 12)]), live, ELEMENTS, [], None, None)
        self.assertEqual(r["captain"]["name"], "P11")
        self.assertEqual(r["captain"]["missed"], 0)

    def test_vice_takes_armband_when_captain_did_not_play_and_no_sub(self) -> None:
        mins = {i: 90 for i in range(1, 16)}
        mins[10] = 0
        r = review_gameweek(15, picks(captain=10, vice=11), {**LIVE, 10: 0}, ELEMENTS, [], None, None, minutes=mins)
        self.assertEqual(r["captain"]["name"], "P11")

    def test_transfers_net_with_hit(self) -> None:
        tr = [{"event": 15, "element_in": 11, "element_out": 99}, {"event": 14, "element_in": 12, "element_out": 99}]
        r = review_gameweek(15, picks(hit=4), LIVE, ELEMENTS, tr, None, None)
        self.assertEqual(len(r["transfers"]), 1)
        self.assertEqual(r["transfers"][0]["diff"], 13 - 1)
        self.assertEqual(r["transfers_net"], 12 - 4)
        self.assertEqual(r["net_points"], 56)
        fh = review_gameweek(15, picks(chip="freehit"), LIVE, ELEMENTS, tr, None, None)
        self.assertIsNone(fh["transfers_net"])


class TestReviewService(unittest.TestCase):
    def test_get_gw_review_defaults_to_last_finished_gw(self) -> None:
        from unittest import mock

        from app import FPLService

        svc = FPLService()
        boot = {
            "events": [
                {"id": 14, "finished": True, "average_entry_score": 48, "highest_score": 110},
                {"id": 15, "finished": False, "is_current": True},
            ],
            "elements": [{"id": i, **ELEMENTS[i]} for i in range(1, 16)],
        }
        live = {"elements": [{"id": i, "stats": {"total_points": LIVE[i], "minutes": 90}} for i in range(1, 16)]}
        with mock.patch.multiple(
            svc.client,
            get_bootstrap=mock.Mock(return_value=boot),
            get_entry_picks=mock.Mock(return_value=picks()),
            get_entry_history=mock.Mock(return_value={"current": [{"event": 13, "overall_rank": 70000}]}),
            get_entry_transfers=mock.Mock(return_value=[]),
            get_event_live=mock.Mock(return_value=live),
        ):
            r = svc.get_gw_review(123)
            svc.client.get_entry_picks.assert_called_with(123, 14)
        self.assertEqual(r["gw"], 14)
        self.assertTrue(r["is_final"])
        self.assertEqual(r["average"], 48)
        self.assertEqual(r["rank_change"], 20000)
        self.assertEqual(r["available_gws"], [14, 15])


if __name__ == "__main__":
    unittest.main()
