"""Run with python -m scripts.evaluate_blend from the project root, using local archives only."""
import gzip
import json
from pathlib import Path
from fpl_engine.backtest import load_snapshots, walk_forward_blend


def main():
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
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
