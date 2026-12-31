import unittest

from fpl_engine.backtest import walk_forward_blend


class TestBlendTime(unittest.TestCase):
    def setUp(self):
        self.snaps = {gw: {"taken_at":f"2026-02-0{gw}T12:00:00Z",
                           "players":{"1":{"xpts":6,"ep_next":1,"pos":4},
                                      "2":{"xpts":1,"ep_next":0,"pos":2}}} for gw in (1,2,3)}
        self.deadlines = {g:f"2026-02-0{g}T13:00:00Z" for g in self.snaps}
        self.actual = {g:{1:{"points":6,"minutes":90},2:{"points":0,"minutes":0}} for g in self.snaps}

    def evaluate(self, **options):
        return walk_forward_blend(self.snaps,self.actual,self.deadlines,**options)

    def test_future_scores_do_not_change_prior_fit(self):
        before = self.evaluate()
        self.actual[3][1]["points"] = 0
        after = self.evaluate()
        self.assertEqual(before["by_gw"][0],after["by_gw"][0])
        self.assertEqual(after["by_gw"][-1]["alpha"],1)
        self.assertEqual(after["by_position"]["FWD"]["blend"]["bias"],3)
        self.assertEqual(after["overall"]["model"]["n"],2)

    def test_missing_or_late_data(self):
        self.snaps[2]["taken_at"] = self.deadlines[2]
        self.snaps[3]["players"]["1"]["ep_next"] = None
        result = self.evaluate()
        self.assertFalse(result["available"])
        self.assertEqual(result["missing_pairs"],1)

    def test_outcomes_delayed_until_after_forecast(self):
        result = self.evaluate(results_at={1:"2026-02-02T14:00:00Z"})
        self.assertEqual([r["train_gws"] for r in result["by_gw"]],[[1]])
        self.assertEqual(result["by_gw"][0]["gw"],3)
