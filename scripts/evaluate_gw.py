"""CLI to evaluate a frozen pre-deadline GW snapshot against post-GW actuals.

Usage:
  python scripts/evaluate_gw.py [--gw 16] [--snapshots-dir .bt_cache/snapshots] [--json]
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

REPO_ROOT = str(Path(__file__).resolve().parent.parent)
if REPO_ROOT not in sys.path:
    sys.path.insert(0, REPO_ROOT)

from fpl_engine.backtest import evaluate_gw_snapshot, format_gw_evaluation_report  # noqa: E402


def _latest_paired_gw(snapshots_dir: Path) -> int | None:
    if not snapshots_dir.exists():
        return None
    pre_re = re.compile(r"^gw(\d+)_pre\.json\.gz$")
    act_re = re.compile(r"^gw(\d+)_actuals\.json\.gz$")
    pre_gws: set[int] = set()
    act_gws: set[int] = set()
    for fp in snapshots_dir.iterdir():
        m = pre_re.match(fp.name)
        if m:
            pre_gws.add(int(m.group(1)))
        m = act_re.match(fp.name)
        if m:
            act_gws.add(int(m.group(1)))
    paired = sorted(pre_gws & act_gws)
    return paired[-1] if paired else None


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Evaluate pre-deadline GW snapshot against actual results.")
    parser.add_argument("--gw", type=int, default=None, help="Gameweek number (defaults to latest GW with both pre & actuals)")
    parser.add_argument("--snapshots-dir", type=Path, default=Path(".bt_cache/snapshots"), help="Snapshots directory")
    parser.add_argument("--json", action="store_true", help="Output raw JSON instead of text table")
    args = parser.parse_args(argv)

    gw = args.gw if args.gw is not None else _latest_paired_gw(args.snapshots_dir)
    if gw is None:
        print(f"ยังไม่มีคู่ไฟล์ gw{{N}}_pre.json.gz + gw{{N}}_actuals.json.gz ใน {args.snapshots_dir}")
        return 0

    try:
        res = evaluate_gw_snapshot(gw, snapshots_dir=args.snapshots_dir)
    except FileNotFoundError as exc:
        print(str(exc))
        return 0

    if args.json:
        print(json.dumps(res, ensure_ascii=False, indent=2))
    else:
        print(format_gw_evaluation_report(res))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
