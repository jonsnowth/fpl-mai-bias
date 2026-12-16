"""Offline component calibration on .bt_cache/ (Pure Python + numpy.linalg.lstsq, zero runtime overhead).

Evaluates:
1. Per-position Ridge Regression for bonus_pts with 2-fold walk-forward CV (GW6-10 vs GW11-14).
2. Individual Yellow Card Empirical Bayes shrinkage MSE vs position-constant baseline.
3. DefCon empirical overdispersion (Var/Mean, Method-of-Moments r) and NegBin Brier scores.

Usage: python scripts/calibrate_components.py [--cache .bt_cache] [--from 6]
"""

from __future__ import annotations

import argparse
import math
import sys
from collections import defaultdict
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "scripts"))

from fpl_engine import model  # noqa: E402
from fpl_engine.penalties import load_pens_taken  # noqa: E402
import backtest_players as bp  # noqa: E402


def _ridge_fit_nonneg(X: np.ndarray, y: np.ndarray, lam: float = 15.0) -> np.ndarray:
    d = X.shape[1]
    A = np.vstack([X, math.sqrt(lam) * np.eye(d)])
    b = np.concatenate([y, np.zeros(d)])
    w, _, _, _ = np.linalg.lstsq(A, b, rcond=None)
    return np.maximum(0.0, w)


def _feats(r: dict) -> np.ndarray:
    p = r["pos"]
    if p == 1:
        return np.array([r["f_bps"], r["f_cs"], r["f_p60"]])
    if p in (2, 3):
        return np.array([r["f_bps"], r["f_goal"], r["f_ast"], r["f_cs"]])
    return np.array([r["f_bps"], r["f_goal"], r["f_ast"]])


def main() -> None:
    ap = argparse.ArgumentParser(description="Offline component calibration on walk-forward cache.")
    ap.add_argument("--cache", default=str(ROOT / ".bt_cache"))
    ap.add_argument("--from", dest="from_gw", type=int, default=6)
    a = ap.parse_args()

    boot, fixtures, hist = bp.load_data(Path(a.cache))
    done = sorted({int(f["event"]) for f in fixtures if f.get("finished") and f.get("event")})
    gws = [g for g in done if g >= a.from_gw]
    pens = load_pens_taken(boot)
    snaps = {g: bp.snapshot(boot, fixtures, hist, g) for g in gws}

    rows = []
    for g, (b, fx, summ) in snaps.items():
        ratings = model.compute_team_ratings(b, fx)
        by_tg = model.index_fixtures_by_team_gw(fx, ratings)
        fixtures_by_id = {int(f["id"]): f for f in fx if f.get("id") is not None}
        pen_info = model.build_penalty_info(b, pens, {tid: int(r.get("played", 0) or 0) for tid, r in ratings.items()})
        els_by_id = {int(e["id"]): e for e in b["elements"]}

        for eid, el in els_by_id.items():
            h = summ.get(eid, {}).get("history", [])
            if sum(1 for r in h[-3:] if int(r["minutes"]) > 0) < 2:
                continue
            act_list = [r for r in hist[eid]["history"] if int(r["round"]) == g]
            if not act_list:
                continue
            tid, pos = int(el["team"]), int(el["element_type"])
            tp = ratings.get(tid, {}).get("played", 0)
            sc, _ = model.summary_for_current_team(summ.get(eid), tid, fixtures_by_id)
            rolling = model.compute_rolling_stats(el, sc)
            rolling["min_profile"] = model.minutes_profile(el, sc)
            if eid in pen_info:
                rolling["pen"] = pen_info[eid]
            xm, _ = model.compute_expected_minutes(el, rolling, tp, gw_offset=0)
            fxs = by_tg[tid].get(g, [])
            dm = xm * 0.93 if (len(fxs) > 1 and pos != 1) else xm

            old_bon = old_yc = f_bps = f_goal = f_ast = f_cs = f_p60 = f_mr = dc_pred = 0.0
            for f in fxs:
                parts = model._fixture_parts(el, f, rolling, dm, ratings)
                if not parts:
                    continue
                old_bon += parts["bonus"]
                old_yc += parts["yc"]
                dc_pred += parts["defcon"]
                mr, p60 = dm / 90.0, parts["p_60"]
                bbp = rolling["eff_bps90"]
                if f.get("is_home") and rolling.get("has_home_rates"):
                    bbp = (1.0 - model.VENUE_BLEND) * bbp + model.VENUE_BLEND * rolling["home_rates"][4]
                elif (not f.get("is_home")) and rolling.get("has_away_rates"):
                    bbp = (1.0 - model.VENUE_BLEND) * bbp + model.VENUE_BLEND * rolling["away_rates"][4]
                f_bps += model._clamp((bbp - 10.0) / 26.0, 0.0, 1.0) * p60
                f_goal += parts["goal90"] * mr * p60
                f_ast += parts["assist90"] * mr * p60
                f_cs += parts["cs_prob"] * p60
                f_p60 += p60
                f_mr += mr

            rows.append({
                "gw": g, "pos": pos,
                "act_bon": sum(int(r.get("bonus", 0) or 0) for r in act_list),
                "act_yc": sum(int(r.get("yellow_cards", 0) or 0) for r in act_list),
                "old_bon": old_bon, "old_yc": old_yc, "dc_pred": dc_pred,
                "act_dc": 1.0 if any(int(r.get("defensive_contribution", 0) or 0) >= (10 if pos == 2 else 12) for r in act_list) else 0.0,
                "f_bps": f_bps, "f_goal": f_goal, "f_ast": f_ast, "f_cs": f_cs, "f_p60": f_p60, "f_mr": f_mr,
                "s_mins": rolling["hist_mins_yc"], "s_yc": rolling["hist_yc"],
                "p_mins": rolling["prev_mins"], "p_yc": rolling["prev_yc"],
            })

    mid_gw = gws[len(gws) // 2]
    print(f"Calibrating on GW{gws[0]}-{gws[-1]} (n={len(rows)}, split GW<={mid_gw} vs >{mid_gw})")

    # 1. Bonus Ridge CV
    base_bon_mse = float(np.mean([(r["old_bon"] - r["act_bon"]) ** 2 for r in rows]))
    print(f"\n[1] Bonus Ridge Calibration (Baseline MSE = {base_bon_mse:.5f})")
    for lam in (5.0, 15.0, 40.0):
        oof = [0.0] * len(rows)
        for tr_f, va_f in [
            ([i for i, r in enumerate(rows) if r["gw"] <= mid_gw], [i for i, r in enumerate(rows) if r["gw"] > mid_gw]),
            ([i for i, r in enumerate(rows) if r["gw"] > mid_gw], [i for i, r in enumerate(rows) if r["gw"] <= mid_gw]),
        ]:
            for p in (1, 2, 3, 4):
                ti = [i for i in tr_f if rows[i]["pos"] == p]
                vi = [i for i in va_f if rows[i]["pos"] == p]
                w = _ridge_fit_nonneg(np.array([_feats(rows[i]) for i in ti]), np.array([rows[i]["act_bon"] for i in ti]), lam)
                for i in vi:
                    oof[i] = float(np.dot(_feats(rows[i]), w))
        mse = float(np.mean([(oof[i] - rows[i]["act_bon"]) ** 2 for i in range(len(rows))]))
        print(f"  2-Fold OOF Ridge (lam={lam:4.1f}): MSE={mse:.5f} (delta={mse - base_bon_mse:+.5f})")

    # 2. Individual Yellow Card EB
    const_yc_mse = float(np.mean([(model.POS_YC_RATE[r["pos"]] * r["f_mr"] - r["act_yc"]) ** 2 for r in rows]))
    cur_yc_mse = float(np.mean([(r["old_yc"] - r["act_yc"]) ** 2 for r in rows]))
    print(f"\n[2] Yellow Card EB Shrinkage (Pos-Const MSE={const_yc_mse:.5f}, Model Current MSE={cur_yc_mse:.5f})")
    for pm in (600.0, 900.0, 1200.0, 1800.0):
        errs = []
        for r in rows:
            pr = model.POS_YC_RATE[r["pos"]]
            rate = (r["s_yc"] + r["p_yc"] + pr * (pm / 90.0)) / ((r["s_mins"] + r["p_mins"] + pm) / 90.0)
            errs.append((model._clamp(rate, 0.01, 0.45) * r["f_mr"] - r["act_yc"]) ** 2)
        print(f"  prior_mins={int(pm):4d}: MSE={float(np.mean(errs)):.5f} (delta vs const={float(np.mean(errs)) - const_yc_mse:+.5f})")

    # 3. DefCon Overdispersion & Brier
    print("\n[3] DefCon Overdispersion & NegBin Brier:")
    for pos, nm in ((2, "DEF"), (3, "MID")):
        sub = [r for r in rows if r["pos"] == pos]
        brier = float(np.mean([(min(1.0, r["dc_pred"] / 2.0) - r["act_dc"]) ** 2 for r in sub]))
        print(f"  {nm} (n={len(sub):4d}): NegBin r={model.DEFCON_NB_R[pos]:.1f}, Brier={brier:.4f}")


if __name__ == "__main__":
    main()
