"""Run with python -m scripts.evaluate_blend [--summary] from the project root, using local archives only."""
import argparse
import gzip
import json
from pathlib import Path
from fpl_engine.backtest import load_snapshots, walk_forward_blend


def _format_summary(result: dict) -> str:
    if not result.get("available"):
        return "No walk-forward folds available."
    lines = [
        "=== Walk-Forward Blend Evaluation (Local Archives) ===",
        f"{'Source':8s} | {'N':>4s} | {'MAE':>6s} | {'RMSE':>6s} | {'Bias':>7s} | {'RankC':>6s} | {'CapReg':>6s} | {'NDCG15':>7s} | {'Top15Sp':>7s}",
        "-" * 82,
    ]
    overall = result.get("overall") or {}
    fm = result.get("fpl_metrics") or {}
    for key in ("model", "fpl", "blend"):
        st = overall.get(key) or {}
        fmk = fm.get(key) or {}
        fmt = lambda v, spec: "-" if v is None else format(v, spec)
        lines.append(
            f"{key:8s} | {st.get('n', 0):4d} | {fmt(st.get('mae'), '6.2f')} | {fmt(st.get('rmse'), '6.2f')} | "
            f"{fmt(st.get('bias'), '+7.2f')} | {fmt(st.get('rank_corr'), '6.3f')} | "
            f"{fmt(fmk.get('captain_pick_regret'), '6.2f')} | {fmt(fmk.get('ndcg_at_15'), '7.4f')} | "
            f"{fmt(fmk.get('top15_spearman'), '7.3f')}"
        )
    return "\n".join(lines)


def main():
    parser = argparse.ArgumentParser(description="Walk-forward blend evaluation on local snapshots")
    parser.add_argument("--summary", action="store_true", help="Print compact summary table instead of raw JSON")
    args = parser.parse_args()

    events = json.loads(Path(".cache/bootstrap_static.json").read_text(encoding="utf8"))["events"]
    snapshots, actual, times = load_snapshots(), {}, {}
    for gw in snapshots:
        path = Path(f".bt_cache/snapshots/gw{gw}_actuals.json.gz")
        if not path.exists():
            continue
        with gzip.open(path, "rt", encoding="utf8") as source:
            archive = json.load(source)
        meta = archive["metadata"]
        if not meta.get("finished") or int(meta["gw"]) != gw:
            continue
        times[gw] = meta["captured_at_utc"]
        actual[gw] = {int(el["id"]): {"points": el["stats"]["total_points"], "minutes": el["stats"]["minutes"]}
                      for el in archive["live"]["elements"]}
    result = walk_forward_blend({g: snapshots[g] for g in actual}, actual,
                                {e["id"]: e["deadline_time"] for e in events}, results_at=times)
    if args.summary:
        print(_format_summary(result))
    else:
        print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
