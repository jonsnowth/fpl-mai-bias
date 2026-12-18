"""Walk-forward transfer backtest of recommend_transfers() against a real FPL team.

For every finished GW g from --from (default 6) to --to (default: last finished GW) the model
starts from the team's real picks at g-1, sees only player history and results before g, and is
allowed to make transfers with the Free Transfers it would have had. Its squad is then scored on
real points (2x captain, simple FPL-style auto-subs) minus any -4 hits, and compared with:

  - Actual: the real manager's net score (points - event_transfers_cost).
  - Hold:   the starting squad (picks at --from - 1), never transferred, with the model's best XI
            and captain in every GW.

Valuations are deliberately simple: selling price = the historical now_cost at that GW and no
locked profit, so the backtest measures the transfer logic, not purchase-price bookkeeping.
Each GW the model applies its best free deal, or its best -4 hit when it rates that hit WORTH_HIT;
otherwise it rolls. Model points are net of hit costs. Chips are not modelled (the real team's
chip points still count in Actual).

Usage: python scripts/backtest_transfers.py --team 123456 [--from 6] [--to 20] [--horizon 5] [--cache .bt_cache]
"""

from __future__ import annotations

import argparse
import json
import random
import statistics
import sys
from collections import Counter
from pathlib import Path

import requests

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(Path(__file__).resolve().parent))
from fpl_engine.model import build_player_projections  # noqa: E402
from fpl_engine.optimizer import optimize_lineup, recommend_transfers  # noqa: E402
from backtest_players import (  # noqa: E402
    API,
    OOS_SPLITS,
    _get,
    check_snapshot_integrity,
    format_integrity_report,
    load_clean_snapshot,
    load_data,
    snapshot,
    snapshot_for_gw,
)

MAX_FT = 5


def fetch_entry(
    sess: requests.Session, cache: Path, team_id: int, start_gw: int, refresh: bool = False
) -> tuple[dict, dict]:
    """Entry history plus the picks from the GW before the backtest starts."""
    entry_hist = _get(sess, cache, f"entry_{team_id}_history.json", f"{API}/entry/{team_id}/history/", refresh=refresh)
    prev_gw = start_gw - 1
    picks = _get(sess, cache, f"entry_{team_id}_picks_{prev_gw}.json", f"{API}/entry/{team_id}/event/{prev_gw}/picks/", refresh=refresh)
    return entry_hist, picks


def historical_cost(hist, eid: int, g: int) -> int | None:
    """Player price (tenths) at the end of the last GW before g."""
    rows = [r for r in hist.get(int(eid), {}).get("history", []) if int(r["round"]) < g and r.get("value") is not None]
    if not rows:
        return None
    return int(max(rows, key=lambda r: int(r["round"]))["value"])


def set_gw_costs(b_s, hist, g: int) -> None:
    """Overwrite today's prices in the snapshot with the prices that were live before GW g."""
    for el in b_s["elements"]:
        cost = historical_cost(hist, el["id"], g)
        if cost is not None:
            el["now_cost"] = cost


def squad_valuations(squad_ids: list[int], players_map: dict[int, dict]) -> dict[int, dict]:
    """Simple valuations: sell at the GW price, no locked profit."""
    return {
        eid: {
            "purchase_cost": int(players_map[eid]["now_cost"]),
            "selling_cost": int(players_map[eid]["now_cost"]),
            "locked_profit": 0,
        }
        for eid in squad_ids
    }


def pick_plan(rec: dict) -> dict:
    """Best free deal, or a hit the model judged WORTH_HIT; otherwise roll the FT."""
    options = []
    free = rec.get("best_free_plan")
    if free and float(free.get("net_horizon_gain") or 0) > 0:
        options.append(free)
    hit = rec.get("best_hit_plan")
    if hit and hit.get("hit_verdict") == "WORTH_HIT" and float(hit.get("net_horizon_gain") or 0) > 0:
        options.append(hit)
    if not options:
        return rec.get("roll_ft_plan") or {"swaps": [], "hit_cost": 0}
    return max(options, key=lambda plan: float(plan.get("net_horizon_gain") or 0))


def apply_swaps(squad_ids: list[int], swaps: list[dict], bank: int) -> tuple[list[int], int]:
    ids = list(squad_ids)
    for s in swaps:
        out_id = int(s["out"]["id"])
        in_id = int(s["in"]["id"])
        ids[ids.index(out_id)] = in_id
        bank += int(s["out"]["selling_cost"]) - int(s["in"]["now_cost"])
    return ids, bank


def actual_points(hist, eid: int, g: int) -> tuple[int, int]:
    """(points, minutes) for round g; DGWs are summed."""
    rows = [r for r in hist.get(int(eid), {}).get("history", []) if int(r["round"]) == g]
    return sum(int(r["total_points"]) for r in rows), sum(int(r["minutes"]) for r in rows)


def score_lineup(lineup: dict, hist, g: int) -> dict:
    """Score an optimize_lineup() result on real points: 2x captain + simple auto-subs."""
    pts: dict[int, int] = {}
    mins: dict[int, int] = {}
    pos: dict[int, int] = {}
    for p in lineup["starters"] + lineup["bench"]:
        pts[p["id"]], mins[p["id"]] = actual_points(hist, p["id"], g)
        pos[p["id"]] = p["pos"]

    starters = [p["id"] for p in lineup["starters"]]
    bench = [p["id"] for p in lineup["bench"]]
    used: set[int] = set()
    subs = 0
    for i, sid in enumerate(starters):
        if mins.get(sid, 0) > 0:
            continue
        wants_gk = pos.get(sid) == 1
        for bid in bench:
            if bid in used or mins.get(bid, 0) == 0:
                continue
            if (pos.get(bid) == 1) != wants_gk:  # keepers only replace keepers
                continue
            starters[i] = bid
            used.add(bid)
            subs += 1
            break

    captain = lineup.get("captain_id")
    if captain is not None and mins.get(captain, 0) == 0:
        vice = lineup.get("vice_captain_id")
        captain = vice if vice is not None and mins.get(vice, 0) > 0 else None

    total = sum(pts.get(pid, 0) for pid in starters)
    if captain is not None:
        total += pts.get(captain, 0)
    return {"points": total, "autosubs": subs}


def _build_synthetic_squad(
    players_map: dict[int, dict],
    style: str,
    rng: random.Random,
    budget: int = 1000,
) -> tuple[list[int], int]:
    """Build a legal 15-man FPL squad (2 GK, 5 DEF, 5 MID, 3 FWD, <=3/club, <=budget) from GW-start data."""
    need = {1: 2, 2: 5, 3: 5, 4: 3}
    # Pool of players with realistic GW-start price and some minutes
    by_pos: dict[int, list[dict]] = {1: [], 2: [], 3: [], 4: []}
    for p in players_map.values():
        pos = int(p["pos"])
        cost = int(p["now_cost"])
        if cost <= 0:
            continue
        if int(p.get("minutes", 0) or 0) >= 90 or cost <= 45:
            by_pos[pos].append(p)

    # Minimum possible cost per position to ensure feasibility when picking
    min_cost = {pos: sorted(int(p["now_cost"]) for p in lst)[:cnt] for pos, (lst, cnt) in ((k, (by_pos[k], need[k])) for k in need)}

    for _attempt in range(400):
        squad: list[dict] = []
        used_ids: set[int] = set()
        clubs: Counter[int] = Counter()
        rem_need = dict(need)
        rem_budget = budget

        def min_reserve(excl_pos: int | None = None) -> int:
            tot = 0
            for pos, cnt in rem_need.items():
                c = cnt - (1 if pos == excl_pos else 0)
                if c > 0:
                    tot += sum(min_cost[pos][:c])
            return tot

        def pick_one(pos: int, pool: list[dict], weight_fn) -> bool:
            nonlocal rem_budget
            reserve = min_reserve(excl_pos=pos)
            max_c = rem_budget - reserve
            cands = [
                p for p in pool
                if p["id"] not in used_ids
                and int(p["now_cost"]) <= max_c
                and clubs[int(p["team_id"])] < 3
            ]
            if not cands:
                return False
            weights = [max(0.01, float(weight_fn(p))) for p in cands]
            chosen = rng.choices(cands, weights=weights, k=1)[0]
            squad.append(chosen)
            used_ids.add(chosen["id"])
            clubs[int(chosen["team_id"])] += 1
            rem_need[pos] -= 1
            rem_budget -= int(chosen["now_cost"])
            return True

        ok = True
        if style == "premium":
            # Force 2-3 premiums (>= 8.0m) in MID/FWD first
            prem_pool = [p for pos in (3, 4) for p in by_pos[pos] if int(p["now_cost"]) >= 80]
            rng.shuffle(prem_pool)
            n_prem = rng.choice([2, 3])
            for _ in range(n_prem):
                cands = [
                    p for p in prem_pool
                    if p["id"] not in used_ids
                    and rem_need[int(p["pos"])] > 0
                    and int(p["now_cost"]) <= rem_budget - min_reserve(excl_pos=int(p["pos"]))
                    and clubs[int(p["team_id"])] < 3
                ]
                if not cands:
                    break
                w = [max(0.1, float(p.get("selected_by_percent", 1.0)) + 2.0 * float(p.get("next_gw_xpts", 2.0))) for p in cands]
                ch = rng.choices(cands, weights=w, k=1)[0]
                squad.append(ch)
                used_ids.add(ch["id"])
                clubs[int(ch["team_id"])] += 1
                rem_need[int(ch["pos"])] -= 1
                rem_budget -= int(ch["now_cost"])

        # Fill remaining slots (FWD -> MID -> DEF -> GK so budget distributes naturally)
        for pos in (4, 3, 2, 1):
            while rem_need[pos] > 0:
                if style == "template":
                    pool = sorted(by_pos[pos], key=lambda p: float(p.get("selected_by_percent", 0.0)), reverse=True)[:22]
                    wfn = lambda p: (float(p.get("selected_by_percent", 0.0)) + 1.0) ** 1.2
                elif style == "premium":
                    pool = sorted(by_pos[pos], key=lambda p: (int(p["now_cost"]) <= 70, float(p.get("total_points", 0))), reverse=True)[:30]
                    wfn = lambda p: (float(p.get("total_points", 0)) + 5.0) / max(3.8, int(p["now_cost"]) / 10.0)
                else:  # spread
                    pool = [p for p in by_pos[pos] if 42 <= int(p["now_cost"]) <= 88] or by_pos[pos]
                    pool = sorted(pool, key=lambda p: float(p.get("total_points", 0)), reverse=True)[:30]
                    wfn = lambda p: max(1.0, float(p.get("total_points", 0)) + 3.0 * float(p.get("next_gw_xpts", 2.0)))
                if not pick_one(pos, pool, wfn):
                    # Fallback to full position pool
                    if not pick_one(pos, by_pos[pos], lambda p: 1.0):
                        ok = False
                        break
            if not ok:
                break

        if ok and len(squad) == 15 and rem_budget >= 0:
            # Verify legality
            pos_c = Counter(int(p["pos"]) for p in squad)
            club_c = Counter(int(p["team_id"]) for p in squad)
            if dict(pos_c) == need and max(club_c.values()) <= 3:
                return [int(p["id"]) for p in squad], rem_budget

    raise RuntimeError(f"Failed to generate legal synthetic squad for style={style}")


def generate_multi_teams(players_map: dict[int, dict], n_teams: int = 30, seed: int = 42) -> list[dict]:
    """Generate n_teams legal GW-start squads across Template, Premium, and Spread styles."""
    rng = random.Random(seed)
    styles = ["template", "premium", "spread"]
    teams = []
    for i in range(n_teams):
        st = styles[i % len(styles)]
        ids, bank = _build_synthetic_squad(players_map, st, rng, budget=1000)
        teams.append({"id": i + 1, "style": st, "squad_ids": ids, "bank": bank})
    return teams


def simulate_squad(
    init_squad: list[int],
    init_bank: int,
    gws: list[int],
    proj_by_gw: dict[int, dict],
    hist: dict,
    horizon: int,
) -> dict:
    """Run walk-forward transfer simulation for one squad using precomputed GW projections."""
    squad_ids = list(init_squad)
    hold_ids = list(init_squad)
    bank = init_bank
    available_ft = 1
    model_total = hold_total = total_transfers = total_hit = hit_count = 0
    cap_pts_total = 0
    hit_rois_1gw: list[int] = []
    hit_rois_3gw: list[int] = []

    for idx_g, g in enumerate(gws):
        proj = proj_by_gw[g]
        players_map = proj["players"]
        rec = recommend_transfers(
            squad_ids,
            squad_valuations(squad_ids, players_map),
            bank,
            available_ft,
            players_map,
            proj["gws"],
            horizon=horizon,
        )
        plan = pick_plan(rec)
        swaps = plan.get("swaps", [])
        hit = int(plan.get("hit_cost", 0) or 0)

        if hit > 0 and swaps:
            # Measure actual swap gain over 1 GW and up to 3 GWs minus hit_cost
            g_win = gws[idx_g : idx_g + 3]
            gain_1 = sum(actual_points(hist, int(s["in"]["id"]), g)[0] - actual_points(hist, int(s["out"]["id"]), g)[0] for s in swaps) - hit
            gain_3 = sum(
                actual_points(hist, int(s["in"]["id"]), gg)[0] - actual_points(hist, int(s["out"]["id"]), gg)[0]
                for s in swaps for gg in g_win
            ) - hit
            hit_rois_1gw.append(gain_1)
            hit_rois_3gw.append(gain_3)

        squad_ids, bank = apply_swaps(squad_ids, swaps, bank)
        available_ft = min(MAX_FT, max(0, available_ft - len(swaps)) + 1)

        hold_pts = score_lineup(optimize_lineup(hold_ids, players_map, g), hist, g)["points"]
        lineup = optimize_lineup(squad_ids, players_map, g)
        model_pts = score_lineup(lineup, hist, g)["points"]
        cap_id = lineup.get("captain_id")
        if cap_id is not None:
            cp, cm = actual_points(hist, cap_id, g)
            if cm == 0 and lineup.get("vice_captain_id") is not None:
                cp, _ = actual_points(hist, lineup["vice_captain_id"], g)
            cap_pts_total += cp

        model_total += model_pts - hit
        hold_total += hold_pts
        total_transfers += len(swaps)
        total_hit += hit
        if hit > 0:
            hit_count += 1

    return {
        "model_net": model_total,
        "hold_pts": hold_total,
        "alpha_vs_hold": model_total - hold_total,
        "transfers": total_transfers,
        "hits": hit_count,
        "hit_cost": total_hit,
        "cap_avg": round(cap_pts_total / max(1, len(gws)), 2),
        "hit_rois_1gw": hit_rois_1gw,
        "hit_rois_3gw": hit_rois_3gw,
    }


def run_multi_team(
    boot, fixtures, hist, gws: list[int], horizon: int, n_teams: int, seed: int, out_path: str | None, cache: Path | None = None
) -> dict:
    """Run multi-team walk-forward transfer backtest across n_teams legal synthetic squads."""
    proj_by_gw = {}
    for g in gws:
        b_s, f_s, h_s = snapshot_for_gw(boot, fixtures, hist, g, cache=cache)
        if cache is None or load_clean_snapshot(cache, g) is None:
            set_gw_costs(b_s, hist, g)
        proj_by_gw[g] = build_player_projections(b_s, f_s, h_s, g, horizon=horizon)

    teams = generate_multi_teams(proj_by_gw[gws[0]]["players"], n_teams=n_teams, seed=seed)
    results = []
    for t in teams:
        res = simulate_squad(t["squad_ids"], t["bank"], gws, proj_by_gw, hist, horizon)
        results.append({**t, **res})

    nets = sorted(r["model_net"] for r in results)
    holds = [r["hold_pts"] for r in results]
    alphas = [r["alpha_vs_hold"] for r in results]
    p10_idx = max(0, int(0.10 * (len(nets) - 1)))
    all_hit_1 = [x for r in results for x in r["hit_rois_1gw"]]
    all_hit_3 = [x for r in results for x in r["hit_rois_3gw"]]

    summary = {
        "gws": f"{gws[0]}-{gws[-1]}",
        "n_teams": n_teams,
        "seed": seed,
        "horizon": horizon,
        "median_net_pts": round(statistics.median(nets), 1),
        "mean_net_pts": round(statistics.mean(nets), 2),
        "p10_worst_case_pts": nets[p10_idx],
        "mean_hold_pts": round(statistics.mean(holds), 2),
        "mean_alpha_vs_hold": round(statistics.mean(alphas), 2),
        "median_alpha_vs_hold": round(statistics.median(alphas), 1),
        "beat_hold_pct": round(100.0 * sum(1 for a in alphas if a > 0) / len(alphas), 1),
        "avg_captain_pts": round(statistics.mean(r["cap_avg"] for r in results), 2),
        "avg_transfers": round(statistics.mean(r["transfers"] for r in results), 1),
        "total_hits": len(all_hit_1),
        "hit_win_rate_1gw_pct": round(100.0 * sum(1 for x in all_hit_1 if x > 0) / len(all_hit_1), 1) if all_hit_1 else 0.0,
        "hit_win_rate_3gw_pct": round(100.0 * sum(1 for x in all_hit_3 if x > 0) / len(all_hit_3), 1) if all_hit_3 else 0.0,
        "avg_hit_roi_3gw": round(statistics.mean(all_hit_3), 2) if all_hit_3 else 0.0,
        "by_style": {},
    }
    for st in ("template", "premium", "spread"):
        sub = [r for r in results if r["style"] == st]
        if sub:
            summary["by_style"][st] = {
                "n": len(sub),
                "median_net": round(statistics.median(r["model_net"] for r in sub), 1),
                "mean_net": round(statistics.mean(r["model_net"] for r in sub), 2),
                "mean_alpha_vs_hold": round(statistics.mean(r["alpha_vs_hold"] for r in sub), 2),
            }

    print(f"Multi-Team Transfer Backtest | {n_teams} legal squads (seed={seed}) | GW{gws[0]}-GW{gws[-1]} | horizon {horizon}")
    print("-" * 68)
    print(f"  Median Net Pts      : {summary['median_net_pts']:.1f}")
    print(f"  Mean Net Pts        : {summary['mean_net_pts']:.2f}  (Hold mean: {summary['mean_hold_pts']:.2f})")
    print(f"  10th Pct Worst-case : {summary['p10_worst_case_pts']}")
    print(f"  Alpha vs Hold       : mean {summary['mean_alpha_vs_hold']:+.2f} | median {summary['median_alpha_vs_hold']:+.1f} | beat Hold {summary['beat_hold_pct']:.1f}%")
    print(f"  Captaincy Avg Pts   : {summary['avg_captain_pts']:.2f} / GW")
    print(f"  Avg Transfers/Team  : {summary['avg_transfers']:.1f}  | Total Hits: {summary['total_hits']}")
    print(f"  Hit Win Rate (1GW)  : {summary['hit_win_rate_1gw_pct']:.1f}%  | (3GW): {summary['hit_win_rate_3gw_pct']:.1f}% | Avg 3GW Hit ROI: {summary['avg_hit_roi_3gw']:+.2f}")
    print("  By Style:")
    for st, info in summary["by_style"].items():
        print(f"    {st:10s} (n={info['n']:2d}): median={info['median_net']:5.1f}  mean={info['mean_net']:6.2f}  alpha_vs_hold={info['mean_alpha_vs_hold']:+6.2f}")

    if out_path:
        p = Path(out_path)
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(json.dumps(summary, indent=2), encoding="utf-8")
        print(f"\nSaved baseline to {p}")
    return summary


def main() -> None:
    ap = argparse.ArgumentParser(description="Walk-forward transfer backtest for one FPL entry or multi-team cohort.")
    ap.add_argument("--team", type=int, help="FPL entry id (single-team mode)")
    ap.add_argument("--multi-team", dest="multi_team", type=int, default=0, help="simulate N legal synthetic squads (e.g. 30)")
    ap.add_argument("--seed", type=int, default=42, help="RNG seed for --multi-team")
    ap.add_argument("--out", help="optional JSON output path for --multi-team summary")
    ap.add_argument("--from", dest="from_gw", type=int, default=6, help="first GW to simulate (needs picks from GW-1)")
    ap.add_argument("--to", dest="to_gw", type=int, help="last GW to simulate (default: last finished GW)")
    ap.add_argument("--horizon", type=int, default=5, help="projection/transfer-planning horizon")
    ap.add_argument("--cache", default=str(ROOT / ".bt_cache"), help="cache directory")
    ap.add_argument("--dry-run", action="store_true", help="run without writing --out file")
    ap.add_argument("--refresh", action="store_true", help="force re-fetch API data into cache")
    a = ap.parse_args()

    if not a.multi_team and a.team is None:
        ap.error("provide either --team <id> or --multi-team <N>")
    if a.from_gw < 2:
        ap.error("--from must be >= 2 (the backtest needs picks from the previous GW)")
    if a.horizon < 1:
        ap.error("--horizon must be >= 1")

    cache = Path(a.cache)
    cache.mkdir(parents=True, exist_ok=True)
    sess = requests.Session()
    sess.headers["User-Agent"] = "Mozilla/5.0"

    boot, fixtures, hist = load_data(cache, refresh=a.refresh)
    finished = sorted({int(f["event"]) for f in fixtures if f.get("finished") and f.get("event")})
    if not finished:
        sys.exit("No finished gameweeks found in the fixtures data.")
    end_gw = a.to_gw if a.to_gw is not None else finished[-1]
    if end_gw < a.from_gw:
        ap.error("--to must be >= --from")
    gws = [g for g in finished if a.from_gw <= g <= end_gw]
    if not gws:
        sys.exit(f"No finished GWs between GW{a.from_gw} and GW{end_gw}.")

    integrity = check_snapshot_integrity(cache, gws)
    print(format_integrity_report(integrity))

    if a.multi_team > 0:
        run_multi_team(boot, fixtures, hist, gws, a.horizon, a.multi_team, a.seed, None if a.dry_run else a.out, cache=cache)
        return

    entry_hist, picks = fetch_entry(sess, cache, a.team, a.from_gw, refresh=a.refresh)

    pick_rows = sorted(picks.get("picks", []), key=lambda p: int(p.get("position", 0)))
    squad_ids = [int(p["element"]) for p in pick_rows]
    if len(squad_ids) != 15:
        sys.exit(f"Entry {a.team} has no valid picks for GW{a.from_gw - 1} ({len(squad_ids)} players).")
    bank = int((picks.get("entry_history") or {}).get("bank", 0) or 0)
    available_ft = 1
    hold_ids = list(squad_ids)

    actual_by_gw = {int(r["event"]): r for r in entry_hist.get("current", [])}

    print(
        f"Entry {a.team} | GW{gws[0]}-GW{gws[-1]} | horizon {a.horizon} | "
        f"start bank {bank / 10:.1f}m | {available_ft} FT"
    )
    print(f"{'GW':>3} {'Actual':>6} {'Hold':>5} {'Model':>5} {'vs Act':>6} {'Tr':>3} {'Hits':>4}")
    print("-" * 38)

    total_transfers = total_hit = hit_count = 0
    actual_total = hold_total = model_total = 0
    played_gws = 0
    gw_rows = []

    for g in gws:
        if g not in actual_by_gw:
            print(f"{g:>3}  (no entry history row for this GW, skipped)")
            continue

        b_s, f_s, h_s = snapshot_for_gw(boot, fixtures, hist, g, cache=cache)
        if load_clean_snapshot(cache, g) is None:
            set_gw_costs(b_s, hist, g)
        proj = build_player_projections(b_s, f_s, h_s, g, horizon=a.horizon)
        players_map = proj["players"]
        missing = [eid for eid in dict.fromkeys(squad_ids + hold_ids) if eid not in players_map]
        if missing:
            sys.exit(f"GW{g}: no projection data for squad player(s) {missing}")

        rec = recommend_transfers(
            squad_ids,
            squad_valuations(squad_ids, players_map),
            bank,
            available_ft,
            players_map,
            proj["gws"],
            horizon=a.horizon,
        )
        plan = pick_plan(rec)
        swaps = plan.get("swaps", [])
        squad_ids, bank = apply_swaps(squad_ids, swaps, bank)
        hit = int(plan.get("hit_cost", 0) or 0)
        available_ft = min(MAX_FT, max(0, available_ft - len(swaps)) + 1)

        hold_pts = score_lineup(optimize_lineup(hold_ids, players_map, g), hist, g)["points"]
        model_pts = score_lineup(optimize_lineup(squad_ids, players_map, g), hist, g)["points"]

        entry_row = actual_by_gw[g]
        actual = int(entry_row.get("points", 0) or 0) - int(entry_row.get("event_transfers_cost", 0) or 0)
        model_net = model_pts - hit

        actual_total += actual
        hold_total += hold_pts
        model_total += model_net
        total_transfers += len(swaps)
        total_hit += hit
        hit_count += 1 if hit else 0
        played_gws += 1
        gw_rows.append({"gw": g, "actual": actual, "hold": hold_pts, "model": model_net})

        print(
            f"{g:>3} {actual:>6} {hold_pts:>5} {model_net:>5} {model_net - actual:>+6} "
            f"{len(swaps):>3} {hit:>4}"
        )

    print("-" * 38)
    print(f"{'Tot':>3} {actual_total:>6} {hold_total:>5} {model_total:>5} {model_total - actual_total:>+6} "
          f"{total_transfers:>3} {total_hit:>4}")
    print()
    print(f"GWs scored        {played_gws}")
    print(f"Total net points  Actual {actual_total}   Hold {hold_total}   Model {model_total}")
    print(f"Model vs Actual   {model_total - actual_total:+d}")
    print(f"Model vs Hold     {model_total - hold_total:+d}")
    print(f"Total transfers   {total_transfers}")
    if hit_count:
        print(f"Total hits        {hit_count} (-{total_hit} pts)")
    else:
        print("Total hits        0")

    oos_lines = []
    for _key, label, lo, hi in OOS_SPLITS:
        sub = [r for r in gw_rows if lo <= r["gw"] <= hi]
        if sub:
            sa = sum(r["actual"] for r in sub)
            sh = sum(r["hold"] for r in sub)
            sm = sum(r["model"] for r in sub)
            oos_lines.append(f"  {label:22s} GWs={len(sub):<2d}  Actual {sa:>3d}  Hold {sh:>3d}  Model {sm:>3d}  ({sm - sa:+d} vs Act)")
    if oos_lines:
        print("\nOOS splits:")
        for line in oos_lines:
            print(line)


if __name__ == "__main__":
    main()
