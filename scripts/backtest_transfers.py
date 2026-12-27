"""Walk-forward backtest of recommend_transfers() against a real FPL team.

For each finished GW g in [--from, --to] the model only sees data before g: bootstrap, fixtures and
player summaries come from snapshot(), and prices are set to their historical value before g.
Starting squad and bank come from the picks of GW (from - 1). Each GW the model applies its
recommended transfers, then both the Hold (untouched start squad) and Model lineups are scored with
actual points, a simple auto-sub for 0-minute starters, and 2x captain.

Usage: python scripts/backtest_transfers.py --team 123456 [--from 6] [--to 30] [--horizon 5] [--cache .bt_cache]
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

import requests

sys.path.insert(0, str(Path(__file__).resolve().parent))
from backtest_players import API, _get, load_data, snapshot  # noqa: E402

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from fpl_engine import model  # noqa: E402
from fpl_engine.optimizer import optimize_lineup, recommend_transfers  # noqa: E402
from fpl_engine.penalties import load_pens_taken  # noqa: E402

START_FT = 1


def gw_stats(hist: dict, g: int) -> dict[int, tuple[int, int]]:
    """eid -> (points, minutes) for GW g; sums rows so DGWs count both fixtures."""
    out: dict[int, tuple[int, int]] = {}
    for eid, d in hist.items():
        pts = mins = 0
        for r in d.get("history", []):
            if int(r["round"]) == g:
                pts += int(r["total_points"])
                mins += int(r["minutes"])
        out[eid] = (pts, mins)
    return out


def _xi_valid(xi: list[dict]) -> bool:
    cnt = {1: 0, 2: 0, 3: 0, 4: 0}
    for p in xi:
        cnt[p["pos"]] += 1
    return cnt[1] == 1 and cnt[2] >= 3 and cnt[3] >= 2 and cnt[4] >= 1


def score_lineup(lineup: dict, stats: dict[int, tuple[int, int]]) -> int:
    """Actual points for the XI after simple auto-subs (0-minute starters) and captaincy."""
    mins = {eid: m for eid, (_, m) in stats.items()}
    pts = {eid: p for eid, (p, _) in stats.items()}
    bench_pool = [b for b in lineup["bench"] if mins.get(b["id"], 0) > 0]
    final = list(lineup["starters"])
    used: set[int] = set()
    for i, s in enumerate(lineup["starters"]):
        if mins.get(s["id"], 0) > 0:
            continue
        for b in bench_pool:
            if b["id"] in used or (s["pos"] == 1) != (b["pos"] == 1):
                continue
            trial = list(final)
            trial[i] = b
            if _xi_valid(trial):
                final[i] = b
                used.add(b["id"])
                break
    xi_ids = {p["id"] for p in final}
    cap = next(
        (c for c in (lineup["captain_id"], lineup["vice_captain_id"]) if c in xi_ids and mins.get(c, 0) > 0),
        None,
    )
    return sum(pts.get(p["id"], 0) * (2 if p["id"] == cap else 1) for p in final)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--team", type=int, required=True)
    ap.add_argument("--from", dest="from_gw", type=int, default=6)
    ap.add_argument("--to", dest="to_gw", type=int, default=None)
    ap.add_argument("--horizon", type=int, default=5)
    ap.add_argument("--cache", default=str(ROOT / ".bt_cache"))
    a = ap.parse_args()

    cache = Path(a.cache)
    boot, fixtures, hist = load_data(cache)
    done = sorted({int(f["event"]) for f in fixtures if f.get("finished") and f.get("event")})
    end_gw = a.to_gw if a.to_gw is not None else done[-1]
    gws = [g for g in done if a.from_gw <= g <= end_gw]
    if not gws:
        sys.exit("no finished GWs in range")
    start_gw = gws[0]
    if start_gw - 1 < 1:
        sys.exit("--from must be at least 2 (needs picks from the GW before)")

    sess = requests.Session()
    sess.headers["User-Agent"] = "Mozilla/5.0"
    team_hist = _get(sess, cache, f"entry_{a.team}_history.json", f"{API}/entry/{a.team}/history/")
    picks = _get(
        sess,
        cache,
        f"entry_{a.team}_event_{start_gw - 1}_picks.json",
        f"{API}/entry/{a.team}/event/{start_gw - 1}/picks/",
    )
    actual_rows = {int(r["event"]): r for r in team_hist["current"]}
    pens = load_pens_taken(boot)

    squad_ids = [int(p["element"]) for p in picks["picks"]]
    hold_ids = list(squad_ids)
    bank = int(picks["entry_history"]["bank"])
    available_ft = START_FT

    rows = []
    for g in gws:
        b_s, f_s, h_s = snapshot(boot, fixtures, hist, g)
        for el in b_s["elements"]:
            prior = h_s.get(el["id"], {}).get("history", [])
            if prior:
                el["now_cost"] = int(prior[-1]["value"])
        proj = model.build_player_projections(b_s, f_s, h_s, g, horizon=a.horizon, pens_taken=pens)
        players = proj["players"]

        vals = {eid: {"selling_cost": players[eid]["now_cost"], "locked_profit": 0} for eid in squad_ids}
        rec = recommend_transfers(
            squad_ids, vals, bank, available_ft, players, list(range(g, 39)), horizon=a.horizon
        )
        swaps = rec["swaps"]
        hit = int(rec.get("hit_cost", 0))
        for s in swaps:
            out_id, in_id = s["out"]["id"], s["in"]["id"]
            squad_ids[squad_ids.index(out_id)] = in_id
            bank += s["out"]["now_cost"] - s["in"]["now_cost"]
        available_ft = min(5, max(0, available_ft - len(swaps)) + 1)

        stats = gw_stats(hist, g)
        model_pts = score_lineup(optimize_lineup(squad_ids, players, g), stats) - hit
        hold_pts = score_lineup(optimize_lineup(hold_ids, players, g), stats)
        act = actual_rows.get(g, {})
        actual_pts = int(act.get("points", 0)) - int(act.get("event_transfers_cost", 0))

        rows.append(
            {
                "gw": g,
                "transfers": len(swaps),
                "hits": hit,
                "actual": actual_pts,
                "hold": hold_pts,
                "model": model_pts,
            }
        )

    print(f"Team {a.team}  GW{start_gw}-{gws[-1]}  horizon {a.horizon}")
    print(f"{'GW':>3} {'Tr':>3} {'Hit':>4} {'Actual':>7} {'Hold':>6} {'Model':>6} {'M-Act':>6} {'M-Hold':>7}")
    for r in rows:
        print(
            f"{r['gw']:>3} {r['transfers']:>3} {r['hits']:>4} {r['actual']:>7} {r['hold']:>6} {r['model']:>6}"
            f" {r['model'] - r['actual']:>+6} {r['model'] - r['hold']:>+7}"
        )

    tot_act = sum(r["actual"] for r in rows)
    tot_hold = sum(r["hold"] for r in rows)
    tot_model = sum(r["model"] for r in rows)
    print("-" * 50)
    print(f"Total Net Points  Actual {tot_act}  Hold {tot_hold}  Model {tot_model}")
    print(f"Diff vs Actual    {tot_model - tot_act:+d}")
    print(f"Diff vs Hold      {tot_model - tot_hold:+d}")
    print(f"Total Transfers   {sum(r['transfers'] for r in rows)}")
    print(f"Total Hits        {sum(r['hits'] for r in rows)} pts")


if __name__ == "__main__":
    main()
