"""Walk-forward ablation study for FPL xPts model feature flags (local caches only, zero network).

Evaluates each feature individually and combined strictly out-of-sample across:
  1. Historical walk-forward GW6-15 (.bt_cache/bootstrap.json, fixtures.json, el_*.json)
  2. Clean pre-deadline snapshots GW16-17 (.bt_cache/snapshots/gw{N}_pre.json.gz + actuals + news)

Usage:
  python -m scripts.ablate_model
"""

from __future__ import annotations

import gzip
import json
import sys
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from fpl_engine.backtest import (
    evaluate_fpl_metrics,
    fit_position_calibration,
)
from fpl_engine.modeling import build_player_projections
from fpl_engine.penalties import load_pens_taken
from scripts.backtest_players import snapshot as build_hist_snapshot


def _load_bt_cache(cache_dir: Path) -> tuple[dict[str, Any], list[dict[str, Any]], dict[int, dict[str, Any]]]:
    boot = json.loads((cache_dir / "bootstrap.json").read_text(encoding="utf-8"))
    fixtures = json.loads((cache_dir / "fixtures.json").read_text(encoding="utf-8"))
    hist: dict[int, dict[str, Any]] = {}
    for p in cache_dir.glob("el_*.json"):
        try:
            eid = int(p.stem.split("_")[1])
            hist[eid] = json.loads(p.read_text(encoding="utf-8"))
        except (ValueError, OSError):
            continue
    return boot, fixtures, hist


def _load_news_signals(snap_dir: Path, gw: int) -> dict[int, str]:
    path = snap_dir / f"gw{gw}_news_pre.json.gz"
    if not path.exists():
        return {}
    with gzip.open(path, "rt", encoding="utf-8") as fh:
        raw = json.load(fh)
    items = (raw.get("data") or {}).get("items") or []
    priority = {
        "RULED_OUT": 6,
        "MAJOR_DOUBT": 5,
        "LATE_FITNESS_TEST": 4,
        "INDIVIDUAL_TRAINING": 3,
        "FULL_TRAINING": 2,
        "CONFIRMED_FIT": 1,
    }
    out: dict[int, str] = {}
    for it in items:
        eid = it.get("element_id")
        sig = str(it.get("signal") or "").upper()
        if not eid or sig not in priority:
            continue
        eid_i = int(eid)
        prev = out.get(eid_i)
        if prev is None or priority[sig] > priority[prev]:
            out[eid_i] = sig
    return out


def _eval_walk_forward_hist(
    boot: dict[str, Any],
    fixtures: list[dict[str, Any]],
    hist: dict[int, dict[str, Any]],
    pens_taken: dict[int, dict[str, float]],
    flags: dict[str, bool],
    gws: list[int],
) -> tuple[dict[str, Any], dict[int, dict[str, float]]]:
    """Strictly expanding-window out-of-sample evaluation on GW6..15."""
    gw_records: dict[int, list[dict[str, Any]]] = {}
    train_cal_rows: list[tuple[float, float, int]] = []
    use_cal = bool(flags.get("pos_calibration"))
    raw_flags = dict(flags)
    raw_flags["pos_calibration"] = False

    # Pre-index actual rows per GW from player history
    actual_by_gw: dict[int, dict[int, dict[str, Any]]] = {}
    for eid, d in hist.items():
        for r in d.get("history", []):
            g = int(r["round"])
            prev = actual_by_gw.setdefault(g, {}).get(eid)
            if prev is None:
                actual_by_gw[g][eid] = {
                    "points": int(r.get("total_points", 0) or 0),
                    "minutes": int(r.get("minutes", 0) or 0),
                    "clean_sheets": int(r.get("clean_sheets", 0) or 0),
                }
            else:
                prev["points"] += int(r.get("total_points", 0) or 0)
                prev["minutes"] += int(r.get("minutes", 0) or 0)
                prev["clean_sheets"] = max(prev["clean_sheets"], int(r.get("clean_sheets", 0) or 0))

    for g in gws:
        b_g, fx_g, summ_g = build_hist_snapshot(boot, fixtures, hist, g)
        # Fit position calibration ONLY on strictly earlier GWs (< g)
        cal_map = fit_position_calibration(train_cal_rows, shrink_n=180.0) if (use_cal and len(train_cal_rows) >= 200) else None
        run_flags = dict(raw_flags)
        run_flags["pos_calibration"] = bool(cal_map)
        proj = build_player_projections(
            b_g, fx_g, summ_g, next_gw=g, horizon=1, pens_taken=pens_taken,
            feature_flags=run_flags, pos_calibration=cal_map,
        )
        # Also get uncalibrated predictions for expanding calibration training set (zero leakage)
        if use_cal and cal_map:
            proj_raw = build_player_projections(
                b_g, fx_g, summ_g, next_gw=g, horizon=1, pens_taken=pens_taken,
                feature_flags=raw_flags,
            )["players"]
        else:
            proj_raw = proj["players"]

        act_g = actual_by_gw.get(g) or {}
        rows: list[dict[str, Any]] = []
        for eid, p in proj["players"].items():
            # Regulars filter matching backtest_players.py: played >=2 of last 3 GWs before g
            h_prev = [r for r in hist.get(eid, {}).get("history", []) if g - 3 <= int(r["round"]) < g and int(r.get("minutes", 0) or 0) > 0]
            if len(h_prev) < 2:
                continue
            act = act_g.get(eid)
            if not act:
                continue
            pts = float(act["points"])
            mins = int(act["minutes"])
            rng = p.get("next_gw_range") or {}
            pos = int(p["pos"])
            rows.append({
                "name": p["web_name"],
                "pos": pos,
                "pred": float(p["next_gw_xpts"]),
                "actual": pts,
                "p_60": float(p.get("p_60", 0.0)),
                "actual_60": 1 if mins >= 60 else 0,
                "cs_prob": float(p.get("cs_prob", 0.0)) / 100.0 if pos in (1, 2) else None,
                "actual_cs": 1 if (act["clean_sheets"] > 0 and mins >= 60) else 0 if pos in (1, 2) else None,
                "p_ge10": float(rng.get("p_ge10", 0.0)) / 100.0 if rng else None,
                "actual_ge10": 1 if pts >= 10 else 0 if rng else None,
                "p_blank": float(rng.get("p_blank", 0.0)) / 100.0 if rng else None,
                "actual_blank": 1 if pts <= 2 else 0 if rng else None,
            })
            raw_p = proj_raw.get(eid)
            if raw_p:
                train_cal_rows.append((float(raw_p["next_gw_xpts"]), pts, pos))
        gw_records[g] = rows

    final_cal = fit_position_calibration(train_cal_rows, shrink_n=180.0) if train_cal_rows else {}
    return evaluate_fpl_metrics(gw_records), final_cal


def _eval_clean_snapshots(
    snap_dir: Path,
    hist: dict[int, dict[str, Any]],
    pens_taken: dict[int, dict[str, float]],
    flags: dict[str, bool],
    cal_map: dict[int, dict[str, float]] | None,
    gws: list[int] = [16, 17],
) -> dict[str, Any]:
    """Evaluate on frozen pre-deadline snapshots (with real market odds, status, and news)."""
    gw_records: dict[int, list[dict[str, Any]]] = {}
    for gw in gws:
        pre_path = snap_dir / f"gw{gw}_pre.json.gz"
        act_path = snap_dir / f"gw{gw}_actuals.json.gz"
        if not (pre_path.exists() and act_path.exists()):
            continue
        with gzip.open(pre_path, "rt", encoding="utf-8") as fh:
            pre = json.load(fh)
        with gzip.open(act_path, "rt", encoding="utf-8") as fh:
            act = json.load(fh)
        boot = pre.get("bootstrap") or {}
        fxs = pre.get("fixtures") or []
        mkt = pre.get("market_odds") or None
        summ_g = {
            eid: {"history": [r for r in d.get("history", []) if int(r["round"]) < gw], "history_past": d.get("history_past", [])}
            for eid, d in hist.items()
        }
        news_sig = _load_news_signals(snap_dir, gw) if flags.get("news_signal_mins") else None
        proj = build_player_projections(
            boot, fxs, summ_g, next_gw=gw, horizon=1, market_odds=mkt,
            pens_taken=pens_taken, feature_flags=flags, news_signals=news_sig,
            pos_calibration=cal_map if flags.get("pos_calibration") else None,
        )["players"]

        rows: list[dict[str, Any]] = []
        for el in (act.get("live") or {}).get("elements") or []:
            eid = int(el.get("id", 0) or 0)
            if eid not in proj:
                continue
            p = proj[eid]
            st = el.get("stats") or {}
            mins = int(st.get("minutes", 0) or 0)
            pts = float(st.get("total_points", 0) or 0)
            pred = float(p["next_gw_xpts"])
            if mins == 0 and pred < 2.0:
                continue
            rng = p.get("next_gw_range") or {}
            pos = int(p["pos"])
            rows.append({
                "name": p["web_name"],
                "pos": pos,
                "pred": pred,
                "actual": pts,
                "p_60": float(p.get("p_60", 0.0)),
                "actual_60": 1 if mins >= 60 else 0,
                "cs_prob": float(p.get("cs_prob", 0.0)) / 100.0 if pos in (1, 2) else None,
                "actual_cs": 1 if (int(st.get("clean_sheets", 0) or 0) > 0 and mins >= 60) else 0 if pos in (1, 2) else None,
                "p_ge10": float(rng.get("p_ge10", 0.0)) / 100.0 if rng else None,
                "actual_ge10": 1 if pts >= 10 else 0 if rng else None,
                "p_blank": float(rng.get("p_blank", 0.0)) / 100.0 if rng else None,
                "actual_blank": 1 if pts <= 2 else 0 if rng else None,
            })
        gw_records[gw] = rows
    return evaluate_fpl_metrics(gw_records)


def main() -> None:
    cache_dir = ROOT / ".bt_cache"
    snap_dir = cache_dir / "snapshots"
    boot, fixtures, hist = _load_bt_cache(cache_dir)
    pens_taken = load_pens_taken(boot)
    finished_gws = sorted({int(f["event"]) for f in fixtures if f.get("finished") and f.get("event") is not None})
    gws = [g for g in finished_gws if g >= 6]

    base_flags = {
        "opp_adj_rolling": False,
        "congestion_mins": False,
        "news_signal_mins": False,
        "finishing_skill": False,
        "match_script_bps_saves": False,
        "pos_calibration": False,
    }
    variants: list[tuple[str, dict[str, bool]]] = [
        ("baseline", dict(base_flags)),
        ("+opp_adj_rolling", {**base_flags, "opp_adj_rolling": True}),
        ("+congestion_mins", {**base_flags, "congestion_mins": True}),
        ("+news_signal_mins", {**base_flags, "news_signal_mins": True}),
        ("+finishing_skill", {**base_flags, "finishing_skill": True}),
        ("+match_script_bps", {**base_flags, "match_script_bps_saves": True}),
        ("+pos_calibration", {**base_flags, "pos_calibration": True}),
        ("WIN_opp+finish", {**base_flags, "opp_adj_rolling": True, "finishing_skill": True}),
        ("ALL_ON", {k: True for k in base_flags}),
    ]

    print(f"=== Historical Walk-Forward Ablation (GW{gws[0]}-{gws[-1]}) ===")
    print(f"{'Variant':20s} | {'MAE':>6s} | {'RMSE':>6s} | {'Bias':>7s} | {'RankC':>6s} | {'CapReg':>6s} | {'NDCG15':>7s} | {'Top15Sp':>7s} | {'p60ECE':>6s} | {'10+ECE':>6s}")
    print("-" * 104)
    cal_by_variant: dict[str, dict[int, dict[str, float]]] = {}
    for name, fl in variants:
        res, final_cal = _eval_walk_forward_hist(boot, fixtures, hist, pens_taken, fl, gws)
        cal_by_variant[name] = final_cal
        ov = res["overall"]
        cal = res["calibration"]
        p60_ece = (cal.get("p_60") or {}).get("ece")
        p10_ece = (cal.get("p_ge10") or {}).get("ece")
        fmt = lambda v, s: "-" if v is None else format(v, s)
        print(
            f"{name:20s} | {fmt(ov['mae'], '6.3f')} | {fmt(ov['rmse'], '6.3f')} | {fmt(ov['bias'], '+7.3f')} | "
            f"{fmt(ov['rank_corr'], '6.3f')} | {fmt(res['captain_pick_regret'], '6.2f')} | "
            f"{fmt(res['ndcg_at_15'], '7.4f')} | {fmt(res['top15_spearman'], '7.3f')} | "
            f"{fmt(p60_ece, '6.4f')} | {fmt(p10_ece, '6.4f')}"
        )

    print("\n=== Clean Pre-Deadline Snapshots Ablation (GW16-17 w/ Market Odds & News) ===")
    print(f"{'Variant':20s} | {'MAE':>6s} | {'RMSE':>6s} | {'Bias':>7s} | {'RankC':>6s} | {'CapReg':>6s} | {'NDCG15':>7s} | {'Top15Sp':>7s} | {'csBrier':>7s} | {'blkECE':>6s}")
    print("-" * 105)
    for name, fl in variants:
        res = _eval_clean_snapshots(snap_dir, hist, pens_taken, fl, cal_by_variant.get(name), gws=[16, 17])
        ov = res["overall"]
        cal = res["calibration"]
        cs_br = (cal.get("cs_prob") or {}).get("brier")
        blk_ece = (cal.get("p_blank") or {}).get("ece")
        fmt = lambda v, s: "-" if v is None else format(v, s)
        print(
            f"{name:20s} | {fmt(ov['mae'], '6.3f')} | {fmt(ov['rmse'], '6.3f')} | {fmt(ov['bias'], '+7.3f')} | "
            f"{fmt(ov['rank_corr'], '6.3f')} | {fmt(res['captain_pick_regret'], '6.2f')} | "
            f"{fmt(res['ndcg_at_15'], '7.4f')} | {fmt(res['top15_spearman'], '7.3f')} | "
            f"{fmt(cs_br, '7.4f')} | {fmt(blk_ece, '6.4f')}"
        )

    print("\nLearned Out-of-Sample Position Calibration (from GW6-15):")
    print(json.dumps(cal_by_variant.get("+pos_calibration"), indent=2))


if __name__ == "__main__":
    main()
