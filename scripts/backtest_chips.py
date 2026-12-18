"""Walk-forward Chip Timing Backtest (TC, BB, FH) across 90 simulated teams.

Compares 4 chip-timing strategies over GW6-14 using .bt_cache/:
  1. Random GW Baseline  (exact expectation: mean realized gain across GWs)
  2. Naive EV            (legacy chips.py `value` = raw xPts)
  3. Upgraded chips.py   (calibrated `score` = P(10+), p_60 guard, bb_net_ev, FH hit/p60)
  4. Oracle Best GW      (upper bound with perfect foresight)

Usage:
  python scripts/backtest_chips.py [--from 6] [--to 14] [--seeds 42 100 2026] [--teams-per-seed 30]
"""

from __future__ import annotations

import argparse
import random
import statistics
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(Path(__file__).resolve().parent))

from backtest_players import load_clean_snapshot, load_data, snapshot_for_gw  # noqa: E402
from backtest_transfers import (  # noqa: E402
    generate_multi_teams,
    score_lineup,
    set_gw_costs,
)
from fpl_engine.chips import compute_chip_values  # noqa: E402
from fpl_engine.model import build_player_projections  # noqa: E402
from fpl_engine.optimizer import optimize_lineup, optimize_squad_from_scratch  # noqa: E402


def _actual_gw_stats(hist: dict, eid: int, gw: int) -> tuple[int, int]:
    rows = [r for r in hist.get(int(eid), {}).get("history", []) if int(r.get("round", 0)) == gw]
    return sum(int(r.get("total_points", 0) or 0) for r in rows), sum(int(r.get("minutes", 0) or 0) for r in rows)


def _p10(vals: list[float]) -> float:
    if not vals:
        return 0.0
    s = sorted(vals)
    idx = max(0, min(len(s) - 1, int(0.10 * (len(s) - 1))))
    return s[idx]


def _realized_tc_gain(lu: dict, hist: dict, gw: int) -> float:
    cap_id = int(lu["captain_id"])
    vice_id = int(lu["vice_captain_id"])
    cap_pts, cap_mins = _actual_gw_stats(hist, cap_id, gw)
    if cap_mins > 0:
        return float(cap_pts)
    vice_pts, vice_mins = _actual_gw_stats(hist, vice_id, gw)
    return float(vice_pts) if vice_mins > 0 else 0.0


def _realized_bb_gain(squad_ids: list[int], lu: dict, hist: dict, gw: int) -> float:
    all_15_pts = sum(_actual_gw_stats(hist, eid, gw)[0] for eid in squad_ids)
    # score_lineup includes 2x captain; subtract 1x captain to get XI-without-cap
    xi_with_cap = score_lineup(lu, hist, gw)["points"]
    tc_extra = _realized_tc_gain(lu, hist, gw)
    xi_no_cap = xi_with_cap - tc_extra
    return float(all_15_pts - xi_no_cap)


def main() -> int:
    ap = argparse.ArgumentParser(description="Backtest chip timing (TC, BB, FH) across synthetic teams.")
    ap.add_argument("--cache", default=str(ROOT / ".bt_cache"))
    ap.add_argument("--from", dest="from_gw", type=int, default=6)
    ap.add_argument("--to", dest="to_gw", type=int, default=14)
    ap.add_argument("--seeds", type=int, nargs="+", default=[42, 100, 2026])
    ap.add_argument("--teams-per-seed", type=int, default=30)
    args = ap.parse_args()

    cache = Path(args.cache)
    boot, fixtures, hist = load_data(cache)
    done = sorted({int(f["event"]) for f in fixtures if f.get("finished") and f.get("event")})
    gws = [g for g in done if args.from_gw <= g <= args.to_gw]
    if not gws:
        sys.exit("No finished GWs in requested range.")

    print(f"Pre-computing projections & Free Hit squads for GW{gws[0]}-{gws[-1]}...", flush=True)
    proj_by_gw: dict[int, dict] = {}
    fh_squad_by_gw: dict[int, list[int]] = {}
    fh_actual_by_gw: dict[int, int] = {}

    for g in gws:
        b_s, f_s, h_s = snapshot_for_gw(boot, fixtures, hist, g, cache=cache)
        if load_clean_snapshot(cache, g) is None:
            set_gw_costs(b_s, hist, g)
        proj = build_player_projections(b_s, f_s, h_s, g, horizon=1)
        proj_by_gw[g] = proj
        fh_res = optimize_squad_from_scratch(proj["players"], [g], mode="freehit", budget=1000)
        if fh_res.get("valid"):
            fh_ids = fh_res["squad_ids"]
            fh_squad_by_gw[g] = fh_ids
            fh_lu = optimize_lineup(fh_ids, proj["players"], g)
            fh_actual_by_gw[g] = score_lineup(fh_lu, hist, g)["points"]

    teams = []
    for seed in args.seeds:
        teams.extend(generate_multi_teams(proj_by_gw[gws[0]]["players"], n_teams=args.teams_per_seed, seed=seed))

    print(f"Evaluating {len(teams)} teams ({len(args.seeds)} seeds x {args.teams_per_seed}) over GW{gws[0]}-{gws[-1]}...\n")

    chips = ("3xc", "bboost", "freehit")
    # strat -> chip -> list[float]
    results: dict[str, dict[str, list[float]]] = {
        s: {c: [] for c in chips} for s in ("random", "naive", "upgraded", "oracle")
    }
    mc_p10_draws: dict[str, list[list[float]]] = {c: [[] for _ in range(200)] for c in chips}
    mc_rng = random.Random(2026)
    disagreements: dict[str, list[float]] = {"3xc": [], "bboost": []}

    for t in teams:
        squad_ids = t["squad_ids"]
        ev_by_gw: dict[int, dict] = {}
        real_by_gw: dict[int, dict[str, float]] = {}

        for g in gws:
            pm = proj_by_gw[g]["players"]
            lu = optimize_lineup(squad_ids, pm, g)
            row = compute_chip_values(
                squad_ids,
                pm,
                [g],
                half_end=g,
                solver=lambda _gws, mode, _g=g: fh_squad_by_gw.get(_g) if mode == "freehit" else None,
            )[0]
            ev_by_gw[g] = row
            xi_pts = score_lineup(lu, hist, g)["points"]
            fh_gain = float(fh_actual_by_gw[g] - xi_pts) if g in fh_actual_by_gw else 0.0
            real_by_gw[g] = {
                "3xc": _realized_tc_gain(lu, hist, g),
                "bboost": _realized_bb_gain(squad_ids, lu, hist, g),
                "freehit": fh_gain,
            }

        for c in chips:
            gains = [real_by_gw[g][c] for g in gws]
            results["random"][c].append(statistics.mean(gains))
            results["oracle"][c].append(max(gains))
            for r_idx in range(200):
                mc_p10_draws[c][r_idx].append(mc_rng.choice(gains))

            best_naive_gw = max(gws, key=lambda g: float(ev_by_gw[g][c].get("value") or 0.0))
            best_upg_gw = max(gws, key=lambda g: float(ev_by_gw[g][c].get("score") or 0.0))
            results["naive"][c].append(real_by_gw[best_naive_gw][c])
            results["upgraded"][c].append(real_by_gw[best_upg_gw][c])
            if c in disagreements and best_naive_gw != best_upg_gw:
                disagreements[c].append(real_by_gw[best_upg_gw][c] - real_by_gw[best_naive_gw][c])

    labels = {"3xc": "Triple Captain (TC)", "bboost": "Bench Boost (BB)", "freehit": "Free Hit (FH)"}
    strat_names = {
        "random": "Random GW Baseline",
        "naive": "Naive EV (value)",
        "upgraded": "Upgraded chips.py",
        "oracle": "Oracle Best GW",
    }

    for c in chips:
        oracle_mean = statistics.mean(results["oracle"][c])
        print(f"=== {labels[c]} (n={len(teams)}) ===")
        print(f"{'Strategy':22s} {'Mean':>7s} {'Median':>7s} {'P10':>7s} {'%Oracle':>8s}")
        print("-" * 55)
        for s in ("random", "naive", "upgraded", "oracle"):
            vals = results[s][c]
            mn = statistics.mean(vals)
            md = statistics.median(vals)
            p10 = statistics.mean(_p10(draw) for draw in mc_p10_draws[c]) if s == "random" else _p10(vals)
            pct = (100.0 * mn / oracle_mean) if oracle_mean > 0 else 0.0
            tag = " (MC)" if s == "random" else ""
            print(f"{strat_names[s]:22s} {mn:>7.2f} {md:>7.2f} {p10:>7.2f}{tag} {pct:>7.1f}%")
        print()

    print("Disagreement Audit (Upgraded vs Naive EV):")
    for c in ("3xc", "bboost"):
        d = disagreements[c]
        print(f"  {labels[c]:22s} n={len(d)}/{len(teams)}  net={sum(d):+.1f}  avg={(statistics.mean(d) if d else 0.0):+.2f}")

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
