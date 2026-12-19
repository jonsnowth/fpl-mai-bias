import sys
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))

import backtest_players  # noqa: E402
import capture_snapshot  # noqa: E402


def _make_boot(gw_next=16, deadline_dt=None, finished_gws=None, unchecked_gws=None):
    deadline_dt = deadline_dt or datetime(2026, 12, 19, 11, 0, tzinfo=timezone.utc)
    finished_gws = set(finished_gws or [])
    unchecked_gws = set(unchecked_gws or [])
    events = []
    for g in range(14, gw_next + 2):
        ev = {
            "id": g,
            "is_next": g == gw_next,
            "finished": g in finished_gws or g in unchecked_gws,
            "data_checked": g in finished_gws,
            "deadline_time": deadline_dt.isoformat().replace("+00:00", "Z") if g == gw_next else "2026-12-01T11:00:00Z",
        }
        events.append(ev)
    return {
        "events": events,
        "elements": [{"id": 1, "web_name": "Salah", "status": "a", "now_cost": 130}],
        "teams": [{"id": 1, "short_name": "LIV"}],
    }


class TestCaptureSnapshot(unittest.TestCase):
    def test_pre_deadline_90m_20m_update_and_5m_post_deadline_block(self):
        deadline = datetime(2026, 12, 19, 11, 0, tzinfo=timezone.utc)
        boot_90 = _make_boot(gw_next=16, deadline_dt=deadline)
        boot_20 = _make_boot(gw_next=16, deadline_dt=deadline)
        boot_20["elements"][0]["status"] = "d"  # late injury news 20m before deadline
        boot_after = _make_boot(gw_next=16, deadline_dt=deadline)
        boot_after["elements"][0]["status"] = "i"

        calls = []

        def fake_fetch(url: str):
            calls.append(url)
            if "fixtures" in url:
                return [{"id": 100, "event": 16, "finished": False}]
            return {}

        with tempfile.TemporaryDirectory() as tmp:
            out_dir = Path(tmp) / "snapshots"

            # 1) 90 minutes before deadline -> captured
            r1 = capture_snapshot.capture_pre_deadline(
                boot_90, out_dir, fake_fetch, now_utc=deadline - timedelta(minutes=90)
            )
            self.assertEqual(r1["action"], "captured_pre")
            self.assertEqual(r1["minutes_before_deadline"], 90.0)
            snap_file = out_dir / "gw16_pre.json.gz"
            self.assertTrue(snap_file.exists())

            # 2) 20 minutes before deadline -> updated cleanly
            r2 = capture_snapshot.capture_pre_deadline(
                boot_20, out_dir, fake_fetch, now_utc=deadline - timedelta(minutes=20)
            )
            self.assertEqual(r2["action"], "updated_pre")
            self.assertEqual(r2["minutes_before_deadline"], 20.0)
            saved = capture_snapshot.load_gzip_json(snap_file)
            self.assertTrue(saved["metadata"]["leakage_free"])
            self.assertEqual(saved["bootstrap"]["elements"][0]["status"], "d")

            # 3) 5 minutes AFTER deadline -> strictly blocked (even with force_gw)
            r3 = capture_snapshot.capture_pre_deadline(
                boot_after, out_dir, fake_fetch, now_utc=deadline + timedelta(minutes=5)
            )
            self.assertEqual(r3["action"], "blocked_past_deadline")
            r3_forced = capture_snapshot.capture_pre_deadline(
                boot_after, out_dir, fake_fetch, now_utc=deadline + timedelta(minutes=5), force_gw=16
            )
            self.assertEqual(r3_forced["action"], "blocked_past_deadline")

            # Original 20m pre-deadline file must remain untouched
            after_data = capture_snapshot.load_gzip_json(snap_file)
            self.assertEqual(after_data["bootstrap"]["elements"][0]["status"], "d")
            self.assertEqual(after_data["metadata"]["minutes_before_deadline"], 20.0)

            # 4) Outside window (180m before) -> skipped
            r4 = capture_snapshot.capture_pre_deadline(
                boot_90, out_dir, fake_fetch, now_utc=deadline - timedelta(minutes=180)
            )
            self.assertEqual(r4["action"], "outside_window")

    def test_post_gw_actuals_and_backtest_adapter(self):
        # GW14 (< 15) should be ignored, GW15 (finished & data_checked) captured, GW16 (unchecked) ignored
        boot = _make_boot(gw_next=17, finished_gws={14, 15}, unchecked_gws={16})

        def fake_fetch(url: str):
            if "event/15/live" in url:
                return {"elements": [{"id": 1, "stats": {"total_points": 12}}]}
            if "fixtures" in url:
                return [{"id": 99, "event": 15, "finished": True, "team_h_score": 2, "team_a_score": 1}]
            return {}

        with tempfile.TemporaryDirectory() as tmp:
            cache_dir = Path(tmp)
            out_dir = cache_dir / "snapshots"

            res = capture_snapshot.capture_post_gw_actuals(boot, out_dir, fake_fetch)
            self.assertEqual(len(res), 1)
            self.assertEqual(res[0]["action"], "captured_actuals")
            self.assertEqual(res[0]["gw"], 15)
            self.assertFalse((out_dir / "gw14_actuals.json.gz").exists())
            self.assertTrue((out_dir / "gw15_actuals.json.gz").exists())
            self.assertFalse((out_dir / "gw16_actuals.json.gz").exists())

            # Re-running should skip existing GW15 actuals
            res_again = capture_snapshot.capture_post_gw_actuals(boot, out_dir, fake_fetch)
            self.assertEqual(res_again, [])

            # Adapter in backtest_players.py reads .json.gz cleanly
            actuals = backtest_players.load_actuals_snapshot(cache_dir, 15)
            self.assertIsNotNone(actuals)
            self.assertEqual(actuals["live"]["elements"][0]["stats"]["total_points"], 12)

    def test_dry_run_writes_nothing(self):
        deadline = datetime(2026, 12, 19, 11, 0, tzinfo=timezone.utc)
        boot = _make_boot(gw_next=16, deadline_dt=deadline, finished_gws={15})
        with tempfile.TemporaryDirectory() as tmp:
            out_dir = Path(tmp) / "snapshots"
            pre = capture_snapshot.capture_pre_deadline(
                boot, out_dir, lambda u: [], now_utc=deadline - timedelta(minutes=45), dry_run=True
            )
            act = capture_snapshot.capture_post_gw_actuals(boot, out_dir, lambda u: [], dry_run=True)
            self.assertEqual(pre["action"], "dry_run_pre")
            self.assertEqual(act[0]["action"], "dry_run_actuals")
            self.assertFalse(out_dir.exists())

    def test_snapshot_integrity_check(self):
        with tempfile.TemporaryDirectory() as tmp:
            cache_dir = Path(tmp)
            snap_dir = cache_dir / "snapshots"
            # GW15 clean (28m before deadline)
            capture_snapshot.save_gzip_json(
                snap_dir / "gw15_pre.json.gz",
                {
                    "metadata": {
                        "gw": 15,
                        "captured_at_utc": "2026-12-12T10:32:00+00:00",
                        "deadline_time_utc": "2026-12-12T11:00:00+00:00",
                        "leakage_free": True,
                    },
                    "bootstrap": {"elements": []},
                    "fixtures": [],
                },
            )
            # GW16 leaked (5m after deadline)
            capture_snapshot.save_gzip_json(
                snap_dir / "gw16_pre.json.gz",
                {
                    "metadata": {
                        "gw": 16,
                        "captured_at_utc": "2026-12-19T11:05:00+00:00",
                        "deadline_time_utc": "2026-12-19T11:00:00+00:00",
                        "leakage_free": True,
                    },
                    "bootstrap": {"elements": []},
                    "fixtures": [],
                },
            )
            report = backtest_players.check_snapshot_integrity(cache_dir, [14, 15, 16])
            self.assertEqual(report["clean_gws"], [15])
            self.assertEqual(report["leaked_gws"], [16])
            self.assertIsNotNone(backtest_players.load_clean_snapshot(cache_dir, 15))
            self.assertIsNone(backtest_players.load_clean_snapshot(cache_dir, 16))
            text = backtest_players.format_integrity_report(report)
            self.assertIn("GW15: T-28m OK", text)
            self.assertIn("GW16: LEAKED", text)

    def test_pre_deadline_freezes_market_odds_with_fallback_and_preserve(self):
        deadline = datetime(2026, 12, 19, 11, 0, tzinfo=timezone.utc)
        boot = _make_boot(gw_next=16, deadline_dt=deadline)
        sample_odds = [{"home_team": "Arsenal", "away_team": "Liverpool", "bookmakers": []}]

        def fake_fetch(url: str):
            return [{"id": 100, "event": 16, "finished": False}]

        def failing_odds():
            raise RuntimeError("API down")

        with tempfile.TemporaryDirectory() as tmp:
            out_dir = Path(tmp) / "snapshots"

            # 1) First run with failing odds_fn -> falls back cleanly, saves empty list
            r0 = capture_snapshot.capture_pre_deadline(
                boot,
                out_dir,
                fake_fetch,
                now_utc=deadline - timedelta(minutes=90),
                odds_fn=failing_odds,
            )
            self.assertEqual(r0["action"], "captured_pre")
            self.assertEqual(r0["market_odds_events"], 0)
            s0 = capture_snapshot.load_gzip_json(out_dir / "gw16_pre.json.gz")
            self.assertFalse(s0["metadata"]["has_market_odds"])
            self.assertEqual(s0["metadata"]["market_odds_meta"]["source"], "fallback")
            self.assertEqual(s0["market_odds"], [])

            # 2) Second run with valid odds_fn (at T-100m, or 70m before run 3) -> freezes odds
            r1 = capture_snapshot.capture_pre_deadline(
                boot,
                out_dir,
                fake_fetch,
                now_utc=deadline - timedelta(minutes=100),
                odds_fn=lambda: (sample_odds, {"source": "the_odds_api", "status": 200, "events_count": 1}),
            )
            self.assertEqual(r1["action"], "updated_pre")
            self.assertEqual(r1["market_odds_events"], 1)
            s1 = capture_snapshot.load_gzip_json(out_dir / "gw16_pre.json.gz")
            self.assertTrue(s1["metadata"]["has_market_odds"])
            self.assertEqual(s1["market_odds"], sample_odds)

            # 3) Third run 70m later (beyond 60m reuse TTL) with failing odds_fn -> preserves previously frozen odds
            r2 = capture_snapshot.capture_pre_deadline(
                boot,
                out_dir,
                fake_fetch,
                now_utc=deadline - timedelta(minutes=30),
                odds_fn=failing_odds,
            )
            self.assertEqual(r2["action"], "updated_pre")
            self.assertEqual(r2["market_odds_events"], 1)
            s2 = capture_snapshot.load_gzip_json(out_dir / "gw16_pre.json.gz")
            self.assertTrue(s2["metadata"]["has_market_odds"])
            self.assertTrue(s2["metadata"]["market_odds_meta"].get("preserved_from_previous"))
            self.assertEqual(s2["market_odds"], sample_odds)

    def test_pre_deadline_reuses_market_odds_within_60m_and_refreshes_after(self):
        deadline = datetime(2026, 12, 19, 11, 0, tzinfo=timezone.utc)
        boot = _make_boot(gw_next=16, deadline_dt=deadline)
        sample_odds = [
            {
                "home_team": "Arsenal",
                "away_team": "Liverpool",
                "bookmakers": [
                    {
                        "key": "pinnacle",
                        "markets": [
                            {
                                "key": "h2h",
                                "outcomes": [
                                    {"name": "Arsenal", "price": 2.10},
                                    {"name": "Draw", "price": 3.50},
                                    {"name": "Liverpool", "price": 3.40},
                                ],
                            },
                            {
                                "key": "totals",
                                "outcomes": [
                                    {"name": "Over", "point": 2.5, "price": 1.80},
                                    {"name": "Under", "point": 2.5, "price": 2.05},
                                ],
                            },
                        ],
                    }
                ],
            }
        ]
        odds_calls = []

        def fake_fetch(url: str):
            return [{"id": 100, "event": 16, "finished": False}]

        def fake_odds():
            ts = (deadline - timedelta(minutes=110 - 70 * len(odds_calls))).isoformat()
            odds_calls.append(ts)
            return sample_odds, {"source": "the_odds_api", "status": 200, "events_count": 1, "captured_at_utc": ts}

        with tempfile.TemporaryDirectory() as tmp:
            out_dir = Path(tmp) / "snapshots"

            # 1) T-110m -> fetches odds once and freezes raw + implied goals
            r1 = capture_snapshot.capture_pre_deadline(
                boot, out_dir, fake_fetch, now_utc=deadline - timedelta(minutes=110), odds_fn=fake_odds
            )
            self.assertEqual(len(odds_calls), 1)
            self.assertFalse(r1["market_odds_reused"])
            s1 = capture_snapshot.load_gzip_json(out_dir / "gw16_pre.json.gz")
            implied = s1.get("market_odds_implied") or []
            self.assertEqual(len(implied), 1)
            self.assertEqual(implied[0]["bookmaker"], "pinnacle")
            self.assertGreater(implied[0]["exp_goals_home"], 0)
            self.assertGreater(implied[0]["exp_goals_away"], 0)
            self.assertTrue(implied[0]["captured_at_utc"])

            # 2) T-80m (30m later, < 60m) -> reuses frozen odds without calling odds_fn
            r2 = capture_snapshot.capture_pre_deadline(
                boot, out_dir, fake_fetch, now_utc=deadline - timedelta(minutes=80), odds_fn=fake_odds
            )
            self.assertEqual(len(odds_calls), 1)
            self.assertTrue(r2["market_odds_reused"])
            self.assertEqual(r2["market_odds_events"], 1)

            # 3) T-40m (70m after original capture, >= 60m) -> refreshes odds
            r3 = capture_snapshot.capture_pre_deadline(
                boot, out_dir, fake_fetch, now_utc=deadline - timedelta(minutes=40), odds_fn=fake_odds
            )
            self.assertEqual(len(odds_calls), 2)
            self.assertFalse(r3["market_odds_reused"])

    def test_evaluate_gw_snapshot_compares_models_and_players(self):
        from fpl_engine.backtest import evaluate_gw_snapshot, format_gw_evaluation_report
        from fpl_engine.review import clear_projection_cache

        clear_projection_cache()
        with tempfile.TemporaryDirectory() as tmp:
            sdir = Path(tmp)
            boot = {
                "events": [{"id": 16, "is_next": True, "finished": False}],
                "teams": [
                    {"id": 1, "name": "Arsenal", "short_name": "ARS", "strength_overall_home": 1300, "strength_overall_away": 1300,
                     "strength_attack_home": 1300, "strength_attack_away": 1300, "strength_defence_home": 1300, "strength_defence_away": 1300},
                    {"id": 2, "name": "Man Utd", "short_name": "MUN", "strength_overall_home": 1100, "strength_overall_away": 1100,
                     "strength_attack_home": 1100, "strength_attack_away": 1100, "strength_defence_home": 1100, "strength_defence_away": 1100},
                ],
                "elements": [
                    {"id": 10, "web_name": "Saka", "team": 1, "element_type": 3, "now_cost": 100, "status": "a", "minutes": 900, "total_points": 80},
                    {"id": 20, "web_name": "Bruno", "team": 2, "element_type": 3, "now_cost": 85, "status": "a", "minutes": 900, "total_points": 60},
                ],
            }
            pre_fxs = [{"id": 100, "event": 16, "team_h": 1, "team_a": 2, "finished": False, "team_h_score": None, "team_a_score": None}]
            mkt_odds = [
                {
                    "home_team": "Arsenal",
                    "away_team": "Manchester United",
                    "bookmakers": [
                        {
                            "key": "pinnacle",
                            "markets": [
                                {"key": "h2h", "outcomes": [{"name": "Arsenal", "price": 1.50}, {"name": "Draw", "price": 4.20}, {"name": "Manchester United", "price": 6.50}]},
                                {"key": "totals", "outcomes": [{"name": "Over", "point": 2.5, "price": 1.75}, {"name": "Under", "point": 2.5, "price": 2.15}]},
                            ],
                        }
                    ],
                }
            ]
            act_fxs = [{"id": 100, "event": 16, "team_h": 1, "team_a": 2, "finished": True, "team_h_score": 2, "team_a_score": 0}]
            live = {
                "elements": [
                    {"id": 10, "stats": {"minutes": 90, "total_points": 11}},
                    {"id": 20, "stats": {"minutes": 90, "total_points": 2}},
                ]
            }
            capture_snapshot.save_gzip_json(
                sdir / "gw16_pre.json.gz",
                {"metadata": {"gw": 16, "leakage_free": True}, "bootstrap": boot, "fixtures": pre_fxs, "market_odds": mkt_odds},
            )
            capture_snapshot.save_gzip_json(
                sdir / "gw16_actuals.json.gz",
                {"metadata": {"gw": 16, "finished": True}, "live": live, "fixtures": act_fxs},
            )

            res = evaluate_gw_snapshot(16, snapshots_dir=sdir)
            self.assertEqual(res["gw"], 16)
            self.assertEqual(res["variants"]["new_model"]["matches"], 1)
            self.assertEqual(res["variants"]["fpl_only"]["matches"], 1)
            self.assertEqual(res["variants"]["market_only"]["matches"], 1)
            self.assertEqual(res["players"]["player_count"], 2)
            self.assertEqual(res["matches"][0]["odds_source"], "market")
            report = format_gw_evaluation_report(res)
            self.assertIn("GW16 Post-GW Evaluation", report)
            self.assertIn("ARS vs MUN", report)


if __name__ == "__main__":
    unittest.main()
