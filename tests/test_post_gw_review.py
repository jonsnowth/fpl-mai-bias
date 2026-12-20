"""Unit tests for Post-GW Review (Luck vs Skill Scorecard) in fpl_engine/review.py."""

from __future__ import annotations

import gzip
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import numpy as np

from fpl_engine.chips import combine_gw_pmf
from fpl_engine.review import (
    _convolve_team_pmfs,
    _pmf_stats_and_midp,
    _scale_pmf,
    build_post_gw_review,
    clear_projection_cache,
    get_cached_gw_projections,
    list_available_gws,
)


def _make_squad() -> tuple[dict[int, dict], dict]:
    """Build a valid 15-man squad (2 GK, 5 DEF, 5 MID, 3 FWD) in 3-4-3 starting XI."""
    elements = {
        1: {"id": 1, "web_name": "GK1", "element_type": 1, "team": 1},
        2: {"id": 2, "web_name": "DEF1", "element_type": 2, "team": 1},
        3: {"id": 3, "web_name": "DEF2", "element_type": 2, "team": 2},
        4: {"id": 4, "web_name": "DEF3", "element_type": 2, "team": 2},
        5: {"id": 5, "web_name": "MID1", "element_type": 3, "team": 3},
        6: {"id": 6, "web_name": "MID2", "element_type": 3, "team": 3},
        7: {"id": 7, "web_name": "MID3", "element_type": 3, "team": 4},
        8: {"id": 8, "web_name": "MID4", "element_type": 3, "team": 4},
        9: {"id": 9, "web_name": "FWD1", "element_type": 4, "team": 5},
        10: {"id": 10, "web_name": "FWD2", "element_type": 4, "team": 5},
        11: {"id": 11, "web_name": "FWD3", "element_type": 4, "team": 6},
        # Bench
        12: {"id": 12, "web_name": "GK2", "element_type": 1, "team": 7},
        13: {"id": 13, "web_name": "DEF4", "element_type": 2, "team": 7},
        14: {"id": 14, "web_name": "DEF5", "element_type": 2, "team": 8},
        15: {"id": 15, "web_name": "MID5", "element_type": 3, "team": 8},
    }
    picks_list = [
        {
            "element": pos,
            "position": pos,
            "multiplier": 2 if pos == 9 else (1 if pos <= 11 else 0),
            "is_captain": pos == 9,
            "is_vice_captain": pos == 5,
        }
        for pos in range(1, 16)
    ]
    picks = {
        "active_chip": None,
        "automatic_subs": [],
        "entry_history": {"points": 0, "event_transfers_cost": 0, "overall_rank": 12345},
        "picks": picks_list,
    }
    return elements, picks


def _uniform_projs(
    elements: dict[int, dict],
    pmf_override: dict[int, dict[int, float]] | None = None,
    xpts_override: dict[int, float] | None = None,
) -> dict[int, dict]:
    out = {}
    for eid, el in elements.items():
        pmf = (pmf_override or {}).get(eid, {2: 0.5, 6: 0.5})
        xpts = (xpts_override or {}).get(eid, sum(k * p for k, p in pmf.items()))
        out[eid] = {
            "xpts": xpts,
            "pmf": pmf,
            "web_name": el["web_name"],
            "element_type": el["element_type"],
            "team": el["team"],
        }
    return out


class TestPostGwReview(unittest.TestCase):
    def test_normal_sgw_full_review_and_midp(self):
        elements, picks = _make_squad()
        pmf_ov = {i: {4: 1.0} for i in range(1, 16)}
        pmf_ov[9] = {2: 0.5, 6: 0.5}  # Captain: scaled 2x -> {4: 0.5, 12: 0.5}, mean = 8
        xpts_ov = {i: 4.0 for i in range(1, 16)}
        projs = _uniform_projs(elements, pmf_ov, xpts_ov)

        actuals = {i: {"points": 4, "minutes": 90} for i in range(1, 16)}
        actuals[9] = {"points": 6, "minutes": 90}  # Captain gets 6*2 = 12
        actuals[15] = {"points": 10, "minutes": 90}  # Bench mid hauls 10
        actuals[8] = {"points": 1, "minutes": 90}  # Starter MID4 gets 1

        # Gross = 9*4 + 1 + 12 = 49
        picks["entry_history"]["points"] = 49
        picks["entry_history"]["event_transfers_cost"] = 4
        transfers = [{"event": 16, "element_in": 8, "element_out": 99}]

        res = build_post_gw_review(
            gw=16,
            picks=picks,
            transfers=transfers,
            actuals_live={**actuals, 99: {"points": 5, "minutes": 90}},
            elements={**elements, 99: {"id": 99, "web_name": "SOLD", "element_type": 3, "team": 9}},
            projections=projs,
            team_id=199219,
        )

        self.assertEqual(res["mode"], "full")
        self.assertIsNotNone(res["luck"])
        # Expected team score: 10*4 + 8 = 48. Totals: {44: 0.5, 52: 0.5} -> actual 49 => mid-p = 50.0%
        self.assertEqual(res["luck"]["team_xpts"], 48.0)
        self.assertEqual(res["luck"]["luck_delta"], 1.0)
        self.assertEqual(res["luck"]["luck_percentile"], 50.0)
        self.assertEqual(len(res["luck"]["top_over_performers"]), 2)
        self.assertEqual(len(res["luck"]["top_under_performers"]), 2)
        self.assertEqual(res["luck"]["top_over_performers"][0]["id"], 9)
        self.assertEqual(res["luck"]["top_under_performers"][0]["id"], 8)

        # Bench regret: optimal XI swaps MID5 (10) in for MID4 (1) -> gain 9
        self.assertEqual(res["bench_regret"]["bench_regret"], 9)
        self.assertEqual(res["bench_regret"]["process_lineup_regret"], 0.0)
        self.assertEqual(len(res["bench_regret"]["recommended_swaps"]), 1)
        self.assertEqual(res["bench_regret"]["recommended_swaps"][0]["in_id"], 15)
        self.assertEqual(res["bench_regret"]["recommended_swaps"][0]["out_id"], 8)

        # Captaincy: FWD1 scored 6 which is highest in playing XI
        self.assertEqual(res["captaincy"]["cap_actual_pts"], 6)
        self.assertEqual(res["captaincy"]["best_xi_cap_pts"], 6)
        self.assertEqual(res["captaincy"]["cap_pts_lost"], 0)
        self.assertEqual(res["captaincy"]["cap_efficiency_pct"], 100.0)
        self.assertEqual(res["captaincy"]["chosen_cap_xpts_rank"], 1)

        # Transfer audit: in(1) - out(5) - hit(4) = -8
        self.assertEqual(res["transfers"]["count"], 1)
        self.assertEqual(res["transfers"]["net_pts"], -8)
        self.assertEqual(res["verdict"]["code"], "SKILL_AND_LUCK")

    def test_dgw_combine_pmf(self):
        f1 = {2: 0.5, 6: 0.5}
        f2 = {2: 0.5, 6: 0.5}
        combined = combine_gw_pmf([f1, f2])["pmf"]
        self.assertAlmostEqual(combined[4], 0.25, places=6)
        self.assertAlmostEqual(combined[8], 0.50, places=6)
        self.assertAlmostEqual(combined[12], 0.25, places=6)

        scaled = _scale_pmf(combined, 2)
        self.assertAlmostEqual(scaled[8], 0.25, places=6)
        self.assertAlmostEqual(scaled[16], 0.50, places=6)
        self.assertAlmostEqual(scaled[24], 0.25, places=6)

    def test_bboost_zero_bench_regret_and_15_players(self):
        elements, picks = _make_squad()
        picks["active_chip"] = "bboost"
        pmf_ov = {i: {2: 1.0} for i in range(1, 16)}
        projs = _uniform_projs(elements, pmf_ov, {i: 2.0 for i in range(1, 16)})
        actuals = {i: {"points": 2, "minutes": 90} for i in range(1, 16)}
        actuals[15] = {"points": 12, "minutes": 90}

        res = build_post_gw_review(
            gw=16,
            picks=picks,
            transfers=[],
            actuals_live=actuals,
            elements=elements,
            projections=projs,
        )
        self.assertEqual(res["bench_regret"]["bench_regret"], 0)
        self.assertEqual(res["bench_regret"]["process_lineup_regret"], 0.0)
        self.assertEqual(res["luck"]["team_xpts"], 32.0)
        self.assertEqual(res["summary"]["actual_gross_pts"], 42)

    def test_triple_captain_scales_pmf_3x_with_negatives(self):
        elements, picks = _make_squad()
        picks["active_chip"] = "3xc"
        pmf_ov = {i: {2: 1.0} for i in range(1, 16)}
        pmf_ov[9] = {-2: 0.5, 4: 0.5}
        projs = _uniform_projs(elements, pmf_ov, {i: 2.0 for i in range(1, 16)})
        projs[9]["xpts"] = 1.0

        scaled = _scale_pmf(pmf_ov[9], 3)
        self.assertIn(-6, scaled)
        self.assertIn(12, scaled)

        actuals = {i: {"points": 2, "minutes": 90} for i in range(1, 16)}
        actuals[9] = {"points": -2, "minutes": 60}
        actuals[5] = {"points": 8, "minutes": 90}

        res = build_post_gw_review(
            gw=16,
            picks=picks,
            transfers=[],
            actuals_live=actuals,
            elements=elements,
            projections=projs,
        )
        self.assertEqual(res["captaincy"]["cap_multiplier"], 3)
        self.assertEqual(res["luck"]["team_xpts"], 23.0)
        self.assertEqual(res["captaincy"]["cap_pts_lost"], 20)
        self.assertEqual(res["captaincy"]["cap_efficiency_pct"], 0.0)

    def test_captain_0_mins_switches_to_vice_captain(self):
        elements, picks = _make_squad()
        pmf_ov = {i: {2: 1.0} for i in range(1, 16)}
        pmf_ov[9] = {10: 1.0}
        pmf_ov[5] = {6: 1.0}
        projs = _uniform_projs(elements, pmf_ov)
        picks["automatic_subs"] = [{"element_out": 9, "element_in": 13}]
        actuals = {i: {"points": 2, "minutes": 90} for i in range(1, 16)}
        actuals[9] = {"points": 0, "minutes": 0}
        actuals[5] = {"points": 7, "minutes": 90}

        res = build_post_gw_review(
            gw=16,
            picks=picks,
            transfers=[],
            actuals_live=actuals,
            elements=elements,
            projections=projs,
        )
        self.assertTrue(res["captaincy"]["switched_to_vice"])
        self.assertEqual(res["captaincy"]["cap_id"], 5)
        self.assertEqual(res["luck"]["team_xpts"], 32.0)

    def test_captain_zero_or_negative_efficiency_guards(self):
        elements, picks = _make_squad()
        actuals = {i: {"points": 0, "minutes": 90} for i in range(1, 16)}
        res_zero = build_post_gw_review(gw=15, picks=picks, transfers=[], actuals_live=actuals, elements=elements, projections=None)
        self.assertEqual(res_zero["captaincy"]["cap_efficiency_pct"], 100.0)

        actuals_neg = {i: {"points": -2, "minutes": 90} for i in range(1, 16)}
        actuals_neg[9] = {"points": -4, "minutes": 30}
        res_neg = build_post_gw_review(gw=15, picks=picks, transfers=[], actuals_live=actuals_neg, elements=elements, projections=None)
        self.assertEqual(res_neg["captaincy"]["cap_efficiency_pct"], 0.0)

    def test_partial_review_mode_without_pre_snapshot(self):
        elements, picks = _make_squad()
        actuals = {i: {"points": 4, "minutes": 90} for i in range(1, 16)}
        res = build_post_gw_review(
            gw=15,
            picks=picks,
            transfers=[],
            actuals_live=actuals,
            elements=elements,
            projections=None,
        )
        self.assertEqual(res["mode"], "partial")
        self.assertIsNone(res["luck"])
        self.assertIsNone(res["bench_regret"]["process_lineup_regret"])
        self.assertIsNone(res["captaincy"]["chosen_cap_xpts_rank"])
        self.assertIsNone(res["summary"]["team_xpts"])

    def test_projection_cache_hit_and_disk_persistence(self):
        clear_projection_cache()
        with tempfile.TemporaryDirectory() as tmp:
            snaps = Path(tmp) / "snapshots"
            snaps.mkdir()
            pre_path = snaps / "gw16_pre.json.gz"
            with gzip.open(pre_path, "wt", encoding="utf-8") as fh:
                json.dump({"bootstrap": {"elements": [], "teams": [], "events": []}, "fixtures": []}, fh)

            fake_proj = {
                "players": {
                    "10": {
                        "web_name": "Salah",
                        "pos": 3,
                        "team_id": 10,
                        "gw_xpts": {16: 6.5},
                        "next_gw_xpts": 6.5,
                        "next_gw_pmfs": [{2: 0.4, 8: 0.6}],
                    }
                }
            }
            with patch("fpl_engine.review.build_player_projections", return_value=fake_proj) as mock_build:
                p1 = get_cached_gw_projections(16, snapshots_dir=snaps)
                self.assertIsNotNone(p1)
                self.assertIn(10, p1)
                self.assertEqual(mock_build.call_count, 1)
                self.assertTrue((snaps / "gw16_proj_cache.json.gz").exists())

                p2 = get_cached_gw_projections(16, snapshots_dir=snaps)
                self.assertIs(p2, p1)
                self.assertEqual(mock_build.call_count, 1)

                clear_projection_cache()
                p3 = get_cached_gw_projections(16, snapshots_dir=snaps)
                self.assertIsNotNone(p3)
                self.assertEqual(p3[10]["xpts"], 6.5)
                self.assertEqual(mock_build.call_count, 1)

    def test_list_available_gws_snapshot_and_legacy(self):
        with tempfile.TemporaryDirectory() as tmp:
            snaps = Path(tmp) / "snapshots"
            snaps.mkdir()
            leg = Path(tmp) / "legacy"
            leg.mkdir()
            (snaps / "gw15_actuals.json.gz").write_bytes(b"")
            (snaps / "gw16_pre.json.gz").write_bytes(b"")
            (snaps / "gw16_actuals.json.gz").write_bytes(b"")
            (leg / "el_1.json").write_text(json.dumps({"history": [{"round": 14, "total_points": 5, "minutes": 90}]}), encoding="utf-8")

            gws = list_available_gws(snapshots_dir=snaps, legacy_dir=leg)
            by_gw = {r["gw"]: r for r in gws}
            self.assertTrue(by_gw[16]["has_pre_snapshot"])
            self.assertTrue(by_gw[16]["has_actuals"])
            self.assertEqual(by_gw[16]["source"], "snapshot")
            self.assertFalse(by_gw[15]["has_pre_snapshot"])
            self.assertTrue(by_gw[15]["has_actuals"])
            self.assertEqual(by_gw[15]["source"], "snapshot")
            self.assertFalse(by_gw[14]["has_pre_snapshot"])
            self.assertTrue(by_gw[14]["has_actuals"])
            self.assertEqual(by_gw[14]["source"], "legacy")

    def test_midp_cdf_ties(self):
        lo, arr = _convolve_team_pmfs([{4: 0.4, 6: 0.6}])
        stats = _pmf_stats_and_midp(lo, arr, 4)
        self.assertTrue(np.isclose(stats["luck_percentile"], 20.0))
        stats2 = _pmf_stats_and_midp(lo, arr, 6)
        self.assertTrue(np.isclose(stats2["luck_percentile"], 70.0))

    def test_wildcard_and_freehit_transfer_audit_skipped(self):
        elements, picks = _make_squad()
        actuals = {i: {"points": 4, "minutes": 90} for i in range(1, 16)}
        transfers = [{"event": 16, "element_in": 8, "element_out": 99}]
        for chip in ("wildcard", "freehit"):
            picks["active_chip"] = chip
            res = build_post_gw_review(
                gw=16,
                picks=picks,
                transfers=transfers,
                actuals_live={**actuals, 99: {"points": 2, "minutes": 90}},
                elements={**elements, 99: {"id": 99, "web_name": "SOLD", "element_type": 3, "team": 9}},
                projections=None,
            )
            self.assertTrue(res["transfers"]["chip_ignored"])
            self.assertIsNotNone(res["transfers"]["transfer_audit_skipped_reason"])
            self.assertEqual(res["transfers"]["rows"], [])
            self.assertEqual(res["transfers"]["count"], 0)
            self.assertIsNone(res["transfers"]["net_pts"])
            self.assertIsNone(res["transfers"]["net_xpts"])

    def test_both_captain_and_vice_0_mins_no_multiplier(self):
        elements, picks = _make_squad()
        pmf_ov = {i: {3: 1.0} for i in range(1, 16)}
        pmf_ov[9] = {10: 1.0}  # C plays 0 min
        pmf_ov[5] = {8: 1.0}   # VC plays 0 min
        projs = _uniform_projs(elements, pmf_ov)
        actuals = {i: {"points": 3, "minutes": 90} for i in range(1, 16)}
        actuals[9] = {"points": 0, "minutes": 0}
        actuals[5] = {"points": 0, "minutes": 0}

        res = build_post_gw_review(
            gw=16,
            picks=picks,
            transfers=[],
            actuals_live=actuals,
            elements=elements,
            projections=projs,
        )
        self.assertTrue(res["captaincy"]["both_cap_and_vc_absent"])
        self.assertFalse(res["captaincy"]["switched_to_vice"])
        self.assertIsNone(res["captaincy"]["cap_id"])
        self.assertEqual(res["captaincy"]["cap_multiplier"], 1)
        # 9 playing starters * 3 = 27 (no 2x multiplier applied to anyone)
        self.assertEqual(res["summary"]["actual_gross_pts"], 27)
        # Team xPts: 9*3 + 10 (C) + 8 (VC) = 45 (unmultiplied)
        self.assertEqual(res["luck"]["team_xpts"], 45.0)

    def test_post_gw_review_service_lru_cache_hits(self):
        from unittest.mock import MagicMock
        from fpl_engine.services.team import TeamMixin, clear_post_gw_review_cache

        clear_post_gw_review_cache()
        elements, picks = _make_squad()
        actuals = {i: {"points": 4, "minutes": 90} for i in range(1, 16)}

        svc = TeamMixin()
        svc.client = MagicMock()
        svc.client.get_bootstrap.return_value = {
            "events": [{"id": g, "finished": True, "data_checked": True} for g in range(1, 16)],
            "elements": list(elements.values()),
        }
        svc.client.get_entry_picks.return_value = picks
        svc.client.get_entry_transfers.return_value = []

        avail = [{"gw": 15, "has_pre_snapshot": False, "has_actuals": True, "source": "snapshot"}]
        with patch("fpl_engine.services.team.list_available_gws", return_value=avail), \
             patch("fpl_engine.services.team.load_gw_actuals", return_value=actuals), \
             patch("fpl_engine.services.team.load_gw_elements", return_value=elements), \
             patch("fpl_engine.services.team.get_cached_gw_projections", return_value=None):
            r1 = svc.get_post_gw_review(199219, 15)
            r2 = svc.get_post_gw_review(199219, 15)
            self.assertEqual(r1["gw"], 15)
            self.assertIs(r1, r2)
            self.assertEqual(svc.client.get_entry_picks.call_count, 1)
            self.assertEqual(svc.client.get_entry_transfers.call_count, 1)

    def test_available_gws_includes_gw1_to_latest_finished(self):
        from unittest.mock import MagicMock
        from fpl_engine.services.team import TeamMixin, clear_post_gw_review_cache

        clear_post_gw_review_cache()
        elements, picks = _make_squad()

        svc = TeamMixin()
        svc.client = MagicMock()
        svc.client.get_bootstrap.return_value = {
            "events": [{"id": g, "finished": True, "data_checked": True} for g in range(1, 17)],
            "elements": list(elements.values()),
        }
        svc.client.get_entry_picks.return_value = picks
        svc.client.get_entry_transfers.return_value = []
        svc.client.get_event_live.return_value = {
            "elements": [{"id": i, "stats": {"total_points": 4, "minutes": 90}} for i in range(1, 16)]
        }

        snap_avail = [
            {"gw": 16, "has_pre_snapshot": True, "has_actuals": True, "source": "snapshot"},
            {"gw": 15, "has_pre_snapshot": False, "has_actuals": True, "source": "snapshot"},
        ]
        with patch("fpl_engine.services.team.list_available_gws", return_value=snap_avail), \
             patch("fpl_engine.services.team.load_gw_actuals", return_value=None), \
             patch("fpl_engine.services.team.load_gw_elements", return_value=elements), \
             patch("fpl_engine.services.team.get_cached_gw_projections", return_value=None):
            res = svc.get_post_gw_review(199219, 1)
            by_gw = {r["gw"]: r for r in res["available_gws"]}
            self.assertEqual(len(by_gw), 16)
            self.assertTrue(by_gw[16]["has_pre_snapshot"])
            self.assertEqual(by_gw[16]["source"], "snapshot")
            self.assertFalse(by_gw[1]["has_pre_snapshot"])
            self.assertEqual(by_gw[1]["source"], "api")
            self.assertEqual(res["gw"], 1)
            self.assertEqual(res["mode"], "partial")
            self.assertIsNone(res["luck"])
            svc.client.get_event_live.assert_called_once_with(1, finished=True)

    def test_build_player_projections_omits_pmfs_by_default(self):
        from fpl_engine.model import build_player_projections

        boot = {
            "events": [{"id": 1, "is_next": True, "finished": False}],
            "teams": [
                {"id": 1, "name": "A", "short_name": "AAA", "strength_overall_home": 1100, "strength_overall_away": 1100,
                 "strength_attack_home": 1100, "strength_attack_away": 1100, "strength_defence_home": 1100, "strength_defence_away": 1100},
                {"id": 2, "name": "B", "short_name": "BBB", "strength_overall_home": 1100, "strength_overall_away": 1100,
                 "strength_attack_home": 1100, "strength_attack_away": 1100, "strength_defence_home": 1100, "strength_defence_away": 1100},
            ],
            "elements": [
                {"id": 1, "web_name": "P1", "team": 1, "element_type": 3, "now_cost": 80, "status": "a", "minutes": 900, "total_points": 50},
            ],
        }
        fixtures = [{"id": 1, "event": 1, "team_h": 1, "team_a": 2, "finished": False}]
        res_default = build_player_projections(boot, fixtures, {}, next_gw=1, horizon=1)
        self.assertNotIn("next_gw_pmfs", res_default["players"][1])
        res_with_pmf = build_player_projections(boot, fixtures, {}, next_gw=1, horizon=1, include_pmfs=True)
        self.assertIn("next_gw_pmfs", res_with_pmf["players"][1])

    def test_live_gw_uses_computed_gross_and_defaults_to_latest_gw(self):
        from unittest.mock import MagicMock
        from fpl_engine.services.team import TeamMixin, clear_post_gw_review_cache

        clear_post_gw_review_cache()
        elements, picks = _make_squad()
        # Simulate stale entry_history.points during an active/live GW
        picks["entry_history"]["points"] = 45
        picks["entry_history"]["event_transfers_cost"] = 0

        svc = TeamMixin()
        svc.client = MagicMock()
        svc.client.get_bootstrap.return_value = {
            "events": [
                {"id": 15, "finished": True, "data_checked": True, "is_current": False},
                {"id": 16, "finished": False, "data_checked": False, "is_current": True},
            ],
            "elements": list(elements.values()),
        }
        svc.client.get_entry_picks.return_value = picks
        svc.client.get_entry_transfers.return_value = []
        # Live points: 11 starters * 7 pts + captain bonus 7 = 84 pts (not stale 45)
        svc.client.get_event_live.return_value = {
            "elements": [{"id": i, "stats": {"total_points": 7, "minutes": 90}} for i in range(1, 16)]
        }

        snap_avail = [
            {"gw": 16, "has_pre_snapshot": True, "has_actuals": False, "source": "snapshot"},
            {"gw": 15, "has_pre_snapshot": False, "has_actuals": True, "source": "snapshot"},
        ]
        with patch("fpl_engine.services.team.list_available_gws", return_value=snap_avail), \
             patch("fpl_engine.services.team.load_gw_actuals", return_value=None), \
             patch("fpl_engine.services.team.load_gw_elements", return_value=elements), \
             patch("fpl_engine.services.team.get_cached_gw_projections", return_value=None):
            res = svc.get_post_gw_review(199219, gw=None)
            self.assertEqual(res["gw"], 16)
            self.assertEqual(res["summary"]["actual_gross_pts"], 84)
            self.assertEqual(res["summary"]["actual_net_pts"], 84)
            svc.client.get_event_live.assert_called_once_with(16, finished=False)


if __name__ == "__main__":
    unittest.main()
