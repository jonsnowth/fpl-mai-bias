"""Unit tests for Season Wrapped, Team Value Guard, Protect/Chase, Rival Duel, and Auto-Digest Bot."""

from __future__ import annotations

import unittest

from fpl_engine.rivals import build_protect_chase_advice, simulate_rival_duel
from fpl_engine.services.team import TeamMixin, compute_season_wrapped, compute_team_value_guard
from scripts.send_digest import format_post_gw_digest, format_pre_deadline_digest


class TestMegaFeatures(unittest.TestCase):
    def test_team_value_guard_fall_risk_and_rise_watch(self) -> None:
        squad = [
            {"id": 1, "web_name": "DropGuy", "team_short": "ARS", "purchase_price": 80, "selling_price": 80},
            {"id": 2, "web_name": "RiseGuy", "team_short": "LIV", "purchase_price": 90, "selling_price": 91},
        ]
        els = [
            {
                "id": 1, "web_name": "DropGuy", "now_cost": 80,
                "transfers_in_event": 5000, "transfers_out_event": 95000,
                "selected_by_percent": "10.0", "cost_change_event": 0,
            },
            {
                "id": 2, "web_name": "RiseGuy", "now_cost": 92,
                "transfers_in_event": 120000, "transfers_out_event": 5000,
                "selected_by_percent": "10.0", "cost_change_event": 0,
            },
        ]
        vg = compute_team_value_guard(squad, els)
        self.assertEqual(vg["at_risk_count"], 1)
        self.assertEqual(vg["fall_risks"][0]["web_name"], "DropGuy")
        self.assertTrue(vg["fall_risks"][0]["selling_price_drop_risk"])
        self.assertEqual(vg["potential_loss_tenths"], 1)
        self.assertEqual(vg["rise_watches"][0]["web_name"], "RiseGuy")

    def test_team_value_guard_profit_buffer_no_sell_drop(self) -> None:
        # bought at 80, now 81 (profit 1 tenth -> odd): -0.1 drop keeps selling price at 80
        squad = [{"id": 1, "web_name": "Buffered", "team_short": "MCI", "purchase_price": 80, "selling_price": 80}]
        els = [{
            "id": 1, "web_name": "Buffered", "now_cost": 81,
            "transfers_in_event": 0, "transfers_out_event": 90000,
            "selected_by_percent": "5.0", "cost_change_event": 0,
        }]
        vg = compute_team_value_guard(squad, els)
        self.assertEqual(vg["at_risk_count"], 1)
        self.assertFalse(vg["fall_risks"][0]["selling_price_drop_risk"])
        self.assertEqual(vg["potential_loss_tenths"], 0)

    def test_season_wrapped_or_chip_roi_and_transfer_regret(self) -> None:
        entry = {"name": "My FC", "player_first_name": "Jane", "player_last_name": "Doe", "summary_overall_rank": 150000}
        history = {
            "current": [
                {"event": 1, "points": 60, "total_points": 60, "overall_rank": 500000, "points_on_bench": 4, "event_transfers_cost": 0},
                {"event": 2, "points": 80, "total_points": 140, "overall_rank": 150000, "points_on_bench": 6, "event_transfers_cost": 4},
                {"event": 3, "points": 50, "total_points": 190, "overall_rank": 200000, "points_on_bench": 2, "event_transfers_cost": 0},
            ],
            "chips": [{"name": "bboost", "event": 2}],
        }
        transfers = [
            {"event": 2, "element_out": 10, "element_in": 20},
            {"event": 3, "element_out": 30, "element_in": 40},
        ]
        bootstrap = {
            "elements": [
                {"id": 10, "web_name": "OutBad"},
                {"id": 20, "web_name": "InGood"},
                {"id": 30, "web_name": "OutGood"},
                {"id": 40, "web_name": "InBad"},
            ]
        }
        live_by_gw = {
            2: {10: 2, 20: 10, 30: 5, 40: 1},
            3: {10: 2, 20: 6, 30: 8, 40: 2},
        }
        w = compute_season_wrapped(entry, history, transfers, bootstrap, live_by_gw)
        self.assertEqual(w["summary"]["best_or"], 150000)
        self.assertEqual(w["summary"]["best_gw"], 2)
        self.assertEqual(w["summary"]["worst_gw"], 3)
        self.assertEqual(w["summary"]["total_hits"], 4)
        self.assertEqual(w["summary"]["total_bench_pts"], 12)
        # Deal 1 (GW2-3): In(16) - Out(4) = +12; Deal 2 (GW3): In(2) - Out(8) = -6; Total = +6
        self.assertEqual(w["summary"]["total_transfer_gain"], 6)
        self.assertEqual(w["best_deal"]["in_name"], "InGood")
        self.assertEqual(w["worst_deal"]["in_name"], "InBad")
        self.assertEqual(w["chip_roi"][0]["name"], "bboost")
        self.assertGreater(w["chip_roi"][0]["est_gain"], 0)

    def test_protect_chase_advice_splits_eo_tiers(self) -> None:
        players = {
            1: {"id": 1, "web_name": "Template", "team_short": "MCI", "pos": 4, "pos_name": "FWD", "eo_pct": 120.0, "xpts": 8.0, "my_multiplier": 2},
            2: {"id": 2, "web_name": "DiffGem", "team_short": "CHE", "pos": 3, "pos_name": "MID", "eo_pct": 8.0, "xpts": 6.5, "my_multiplier": 0},
            3: {"id": 3, "web_name": "Fodder", "team_short": "SOU", "pos": 2, "pos_name": "DEF", "eo_pct": 1.0, "xpts": 1.5, "my_multiplier": 0},
        }
        adv = build_protect_chase_advice(players)
        self.assertEqual([p["web_name"] for p in adv["protect"]], ["Template"])
        self.assertEqual([p["web_name"] for p in adv["chase"]], ["DiffGem"])

    def test_simulate_rival_duel_determinism_and_swap_effect(self) -> None:
        my_picks = [
            {"element": 1, "multiplier": 2, "is_captain": True},
            {"element": 2, "multiplier": 1, "is_captain": False},
        ]
        rival_picks = [
            {"element": 1, "multiplier": 2, "is_captain": True},
            {"element": 2, "multiplier": 1, "is_captain": False},
        ]
        xpts = {1: 6.0, 2: 2.0, 3: 10.0}
        base = simulate_rival_duel(my_picks, rival_picks, my_total=500, rival_total=505, xpts=xpts, horizon_gws=3, n_sims=2000, seed=9)
        upgraded = simulate_rival_duel(
            my_picks, rival_picks, my_total=500, rival_total=505, xpts=xpts,
            swap_out_id=2, swap_in_id=3, new_cap_id=3, horizon_gws=3, n_sims=2000, seed=9,
        )
        self.assertEqual(base, simulate_rival_duel(my_picks, rival_picks, 500, 505, xpts, horizon_gws=3, n_sims=2000, seed=9))
        self.assertGreater(upgraded["overtake_or_stay_ahead_pct"], base["overtake_or_stay_ahead_pct"])

    def test_digest_formatters_output_thai_summary(self) -> None:
        pre = format_pre_deadline_digest(
            gw=18,
            top_captains=[{"web_name": "Haaland", "team_short": "MCI", "ep_next": 8.5}],
            injuries=[{"web_name": "Saka", "team_short": "ARS", "chance_of_playing_next_round": 50, "news": "Knock"}],
            deadline_str="Sat 18:30",
        )
        self.assertIn("GW18", pre)
        self.assertIn("Haaland", pre)
        self.assertIn("Saka", pre)

        post = format_post_gw_digest({
            "league_name": "NBCC 26/27",
            "current_gw": 17,
            "gw_history": [{"gw": 17, "podium": [{"entry_name": "Alpha", "net_points": 82, "prize": 60}]}],
            "prize_leaderboard": [{"entry_name": "Alpha", "player_name": "A", "total_prize": 300}],
            "summary": {"leader": {"entry_name": "Alpha", "total": 1100}},
        })
        self.assertIn("NBCC 26/27", post)
        self.assertIn("Alpha", post)
        self.assertIn("60฿", post)

    def test_get_creator_ranks_skips_failed_team_fetch(self) -> None:
        class _DummyClient:
            def get_entry(self, tid: int) -> dict:
                if tid == 200:
                    return {
                        "summary_overall_rank": 12345,
                        "summary_overall_points": 789,
                        "summary_event_points": 55,
                    }
                raise RuntimeError("boom")

        mixin = TeamMixin()
        mixin.client = _DummyClient()
        res = mixin.get_creator_ranks([100, 200, 200, -1, "bad", 0])
        self.assertEqual(
            res,
            {
                "ranks": {
                    "200": {
                        "overall_rank": 12345,
                        "overall_points": 789,
                        "event_points": 55,
                    }
                }
            },
        )


if __name__ == "__main__":
    unittest.main()
