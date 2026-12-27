"""Offline tests for the honest backtest (fpl_engine/backtest.py)."""

from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path

from fpl_engine.backtest import evaluate, load_snapshots


def snap(gw, players):
    return {"gw": gw, "players": {str(k): v for k, v in players.items()}}


class TestBacktest(unittest.TestCase):
    def test_model_vs_fpl_by_gw_and_position(self) -> None:
        snaps = {
            14: snap(14, {1: {"pos": 3, "xpts": 6.0, "ep_next": 4.0}, 2: {"pos": 2, "xpts": 3.0, "ep_next": 3.0}}),
            15: snap(15, {1: {"pos": 3, "xpts": 5.0, "ep_next": 7.0}}),
            16: snap(16, {1: {"pos": 3, "xpts": 5.0, "ep_next": 5.0}}),  # not finished yet
        }
        actual = {14: {1: {"points": 8, "minutes": 90}, 2: {"points": 2, "minutes": 90}}, 15: {1: {"points": 5, "minutes": 90}}}
        r = evaluate(snaps, actual)
        self.assertEqual(r["gws"], [14, 15])
        gw14 = r["by_gw"][0]
        self.assertEqual(gw14["model"]["mae"], 1.5)  # |6-8|, |3-2|
        self.assertEqual(gw14["fpl"]["mae"], 2.5)  # |4-8|, |3-2|
        self.assertEqual(r["overall"]["model"]["n"], 3)
        mid = next(p for p in r["by_position"] if p["pos"] == "MID")
        self.assertEqual(mid["model"]["mae"], 1.0)  # (2 + 0) / 2
        self.assertEqual(mid["model"]["bias"], -1.0)  # under-predicted 8 by 2, exact on 5

    def test_benchwarmers_are_not_counted(self) -> None:
        snaps = {14: snap(14, {1: {"pos": 1, "xpts": 0.1, "ep_next": 0.0}, 2: {"pos": 4, "xpts": 2.5, "ep_next": 1.0}})}
        actual = {14: {1: {"points": 0, "minutes": 0}, 2: {"points": 0, "minutes": 0}}}
        r = evaluate(snaps, actual)
        self.assertEqual(r["overall"]["model"]["n"], 1)  # only player 2 (expected >= 2)

    def test_load_snapshots_skips_bad_files(self) -> None:
        with tempfile.TemporaryDirectory() as d:
            Path(d, "gw14.json").write_text(json.dumps(snap(14, {})), encoding="utf-8")
            Path(d, "gw15.json").write_text("{not json", encoding="utf-8")
            self.assertEqual(list(load_snapshots(Path(d))), [14])


if __name__ == "__main__":
    unittest.main()


class RemoteSnapshotTests(unittest.TestCase):
    def test_remote_loads_gw_files_and_skips_failures(self) -> None:
        from fpl_engine import backtest as bt

        listing = [
            {"name": "gw14.json", "download_url": "https://x/gw14.json"},
            {"name": "gw15.json", "download_url": "https://x/gw15.json"},
            {"name": "README.md", "download_url": "https://x/README.md"},
        ]
        files = {"https://x/gw14.json": {"gw": 14, "players": {}}, "https://x/gw15.json": "not-a-dict-json"}

        def fake(url, timeout):
            if "contents" in url:
                return listing
            if url not in files or isinstance(files[url], str):
                raise ValueError("bad")
            return files[url]

        got = bt.load_remote_snapshots(fetch=fake)
        self.assertEqual(list(got), [14])

    def test_remote_failure_returns_empty(self) -> None:
        from fpl_engine import backtest as bt

        def boom(url, timeout):
            raise OSError("offline")

        self.assertEqual(bt.load_remote_snapshots(fetch=boom), {})

    def test_merged_keeps_local_and_adds_missing(self) -> None:
        from fpl_engine import backtest as bt

        with tempfile.TemporaryDirectory() as d:
            (Path(d) / "gw14.json").write_text(json.dumps({"gw": 14, "src": "local"}), encoding="utf-8")
            merged = bt.merged_snapshots(Path(d), remote={14: {"gw": 14, "src": "remote"}, 15: {"gw": 15, "src": "remote"}})
            self.assertEqual(merged[14]["src"], "local")
            self.assertEqual(merged[15]["src"], "remote")

    def test_remote_skips_gws_already_local(self) -> None:
        from fpl_engine import backtest as bt

        calls: list[str] = []
        listing = [{"name": "gw14.json", "download_url": "https://x/gw14.json"}, {"name": "gw15.json", "download_url": "https://x/gw15.json"}]

        def fake(url, timeout):
            calls.append(url)
            if "contents" in url:
                return listing
            return {"gw": int(url[-7:-5])}

        got = bt.load_remote_snapshots(fetch=fake, skip={14})
        self.assertEqual(list(got), [15])
        self.assertFalse(any(u.endswith("gw14.json") for u in calls))

    def test_calibrate_model_weights_finds_optimal_blend(self) -> None:
        from fpl_engine.backtest import calibrate_model_weights

        # Actual is exactly 0.5 * model + 0.5 * fpl -> optimal alpha should be 0.5
        snaps = {
            14: snap(14, {
                1: {"pos": 3, "xpts": 8.0, "ep_next": 4.0},
                2: {"pos": 4, "xpts": 2.0, "ep_next": 6.0},
            })
        }
        actual = {
            14: {
                1: {"points": 6, "minutes": 90},
                2: {"points": 4, "minutes": 90},
            }
        }
        res = calibrate_model_weights(snaps, actual)
        self.assertTrue(res["available"])
        self.assertEqual(res["sample_size"], 2)
        self.assertEqual(res["best_alpha"], 0.5)
        self.assertEqual(res["best_mae"], 0.0)
        self.assertGreater(res["mae_improvement"], 0.0)
        rw = res["recommended_weights"]
        self.assertEqual(rw["xgi"] + rw["form"] + rw["fdr"] + rw["mins"], 100)

    def test_calibrate_model_weights_empty_snapshots_edge_case(self) -> None:
        from fpl_engine.backtest import calibrate_model_weights

        res = calibrate_model_weights({}, {})
        self.assertFalse(res["available"])
        self.assertEqual(res["sample_size"], 0)
        self.assertIsNone(res["recommended_weights"])
