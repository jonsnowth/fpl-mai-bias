"""Tests for the model-weight explain payload returned by /api/players and /api/optimize-squad."""
import unittest

from app import FPLService
from fpl_engine.model import MODEL_WEIGHT_DEFAULTS, _FORM_RECENCY, _weight_breakdown

# The "balanced" preset the frontend sends to the backend.
BALANCED = {"prev_max": 10.0, "l5": 35.0, "season": 25.0, "l3": 15.0, "l1": 10.0, "l10": 5.0, "venue": 30.0}


def _player(breakdown=None, **over):
    base = {
        "id": 1,
        "web_name": "Test",
        "pos": 4,
        "now_cost": 80,
        "next_gw_xmins": 90,
        "next_gw_xpts": 6.4,
        "horizon_xpts": 33.0,
        "cs_prob": 22.0,
        "status": "a",
        "chance_of_playing": None,
        "penalties_order": 1,
        "direct_freekicks_order": None,
        "rolling": {"last3_xgi": 2.4, "eff_xgi90": 0.72},
        "upcoming_fixtures": [
            {"gw": 15, "label": "CHE (H)", "fdr": 2.0, "is_blank": False, "is_double": False}
        ],
        "weight_breakdown": breakdown or [],
    }
    base.update(over)
    return base


class TestWeightBreakdown(unittest.TestCase):
    def test_parts_sum_to_next_gw_xpts(self):
        for final in (0.0, 1.4, 6.4, 12.8):
            rows = _weight_breakdown(
                base_next=5.0,
                final_next=final,
                weights=BALANCED,
                form_mult=1.08,
                venue_mult=1.03,
            )
            self.assertAlmostEqual(sum(r["value"] for r in rows), final, places=2)

    def test_every_weight_appears_once_with_its_percentage(self):
        rows = _weight_breakdown(
            base_next=5.0,
            final_next=6.1,
            weights=BALANCED,
            form_mult=1.05,
            venue_mult=1.02,
        )
        by_key = {r["key"]: r for r in rows}
        self.assertIn("base", by_key)
        self.assertIsNone(by_key["base"]["weight"])
        for key in list(_FORM_RECENCY) + ["venue"]:
            self.assertIn(key, by_key, f"missing component {key}")
            self.assertAlmostEqual(by_key[key]["weight"], BALANCED[key], places=1)
        # Heaviest weight first after the base row.
        weights = [r["weight"] for r in rows[1:]]
        self.assertEqual(weights, sorted(weights, reverse=True))

    def test_default_weights_produce_no_extra_parts(self):
        # Default weights mean no multiplier, so the model never records a breakdown.
        self.assertEqual(
            _weight_breakdown(
                base_next=0.0, final_next=0.0, weights=MODEL_WEIGHT_DEFAULTS, form_mult=1.0, venue_mult=1.0
            ),
            [],
        )


class TestFormUsesRealWindowOutput(unittest.TestCase):
    def test_weighting_a_bad_window_lowers_xpts(self):
        from fpl_engine.model import _form_mult
        heavier_l1 = dict(MODEL_WEIGHT_DEFAULTS, l1=30.0, season=5.0)
        bad_last = {"l1": 0.6, "l3": 1.0, "l5": 1.0, "l10": 1.0, "season": 1.0, "prev_max": 1.0}
        good_last = dict(bad_last, l1=1.4)
        self.assertLess(_form_mult(heavier_l1, bad_last, 0.65), 1.0)
        self.assertGreater(_form_mult(heavier_l1, good_last, 0.65), 1.0)
        # Flat form: changing weights changes nothing.
        flat = {k: 1.0 for k in bad_last}
        self.assertAlmostEqual(_form_mult(heavier_l1, flat, 0.65), 1.0)
        rows = _weight_breakdown(
            base_next=5.0, final_next=5.0 * _form_mult(heavier_l1, bad_last, 0.65), weights=heavier_l1,
            form_mult=_form_mult(heavier_l1, bad_last, 0.65), venue_mult=1.0, window_index=bad_last, form_share=0.65,
        )
        l1 = next(r for r in rows if r["key"] == "l1")
        self.assertLess(l1["value"], 0)


class TestExplainPlayer(unittest.TestCase):
    def setUp(self):
        self.breakdown = _weight_breakdown(
            base_next=5.0,
            final_next=6.4,
            weights=BALANCED,
            form_mult=1.1,
            venue_mult=1.02,
        )

    def test_shape_matches_both_endpoints(self):
        ex = FPLService._explain_player(_player(self.breakdown))
        self.assertIn("components", ex)
        self.assertIn("flags", ex)
        self.assertIsInstance(ex["flags"], list)
        for comp in ex["components"]:
            self.assertEqual(set(comp), {"key", "label", "weight", "value"})
            self.assertIsInstance(comp["label"], str)
        self.assertAlmostEqual(ex["total"], 6.4, places=2)
        self.assertAlmostEqual(
            sum(c["value"] for c in ex["components"]), _player(self.breakdown)["next_gw_xpts"], places=2
        )

    def test_default_weights_fall_back_to_base_component(self):
        ex = FPLService._explain_player(_player([]))
        self.assertEqual(len(ex["components"]), 1)
        self.assertEqual(ex["components"][0]["key"], "base")
        self.assertAlmostEqual(ex["components"][0]["value"], 6.4, places=2)

    def test_blank_and_injury_block_recommendation(self):
        blank = _player(self.breakdown, upcoming_fixtures=[{"gw": 15, "label": "BLANK", "fdr": 5.0, "is_blank": True}])
        self.assertTrue(FPLService._explain_player(blank)["blocked"])
        injured = _player(self.breakdown, status="d", chance_of_playing=50.0)
        ex = FPLService._explain_player(injured)
        self.assertTrue(ex["blocked"])
        self.assertTrue(any("โอกาสลงเล่น" in f for f in ex["flags"]))

    def test_headline_reports_net_weight_effect(self):
        ex = FPLService._explain_player(_player(self.breakdown))
        self.assertIn("น้ำหนักโมเดล", ex["headline"])
        self.assertNotEqual(ex["weighted_net"], 0.0)


if __name__ == "__main__":
    unittest.main()
