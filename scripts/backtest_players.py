"""Walk-forward backtest of player xPts against real FPL points.

For every finished GW g (from --from, default 6) the model only sees player history and results
before g: bootstrap totals/per-90 stats are rebuilt from history rows < g, later results are wiped
from the fixture list, and status/news are cleared (no injury foresight, but no injury knowledge
either). Scored on "regulars" (played in 2+ of their last 3 GWs before g).

Compared with two simple baselines that use the same information:
  - last4: average points over the player's last 4 GWs
  - ppg:   season points per game played before g
FPL's own ep_next is not stored historically, so it can't be scored here.

Optional grid over the opponent attack clamp and the home/away blend:
  python scripts/backtest_players.py --grid

Caveat: penalty counts (Sofascore) and FPL penalties_order are today's values (slight lookahead).

Usage: python scripts/backtest_players.py [--cache .bt_cache] [--from 6] [--grid] [--json] [--out file.json]
"""

from __future__ import annotations

import argparse
import gzip
import itertools
import json
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path

import requests

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from fpl_engine import model  # noqa: E402
from fpl_engine.penalties import load_pens_taken  # noqa: E402

API = "https://fantasy.premierleague.com/api"


def _get(sess: requests.Session, cache: Path, name: str, url: str, refresh: bool = False):
    f = cache / name
    if f.exists() and not refresh:
        return json.loads(f.read_text(encoding="utf-8"))
    for attempt in range(4):
        try:
            r = sess.get(url, timeout=15)
            r.raise_for_status()
            f.write_text(r.text, encoding="utf-8")
            return r.json()
        except requests.RequestException:
            if attempt == 3:
                raise
            time.sleep(2 * (attempt + 1))


def load_data(cache: Path, refresh: bool = False):
    cache.mkdir(parents=True, exist_ok=True)
    sess = requests.Session()
    sess.headers["User-Agent"] = "Mozilla/5.0"
    boot = _get(sess, cache, "bootstrap.json", f"{API}/bootstrap-static/", refresh=refresh)
    fixtures = _get(sess, cache, "fixtures.json", f"{API}/fixtures/", refresh=refresh)
    ids = [e["id"] for e in boot["elements"] if int(e.get("minutes") or 0) > 0]
    with ThreadPoolExecutor(8) as ex:
        got = list(ex.map(lambda i: (i, _get(sess, cache, f"el_{i}.json", f"{API}/element-summary/{i}/", refresh=refresh)), ids))
    return boot, fixtures, dict(got)


def snapshot(boot, fixtures, hist, g: int):
    """Bootstrap, fixtures and summaries exactly as they would have looked before GW g."""
    els = []
    for e in boot["elements"]:
        h = [r for r in hist.get(e["id"], {}).get("history", []) if int(r["round"]) < g]
        e2 = dict(e)
        mins = sum(int(r["minutes"]) for r in h)
        e2.update(
            minutes=mins,
            starts=sum(int(r.get("starts", 0)) for r in h),
            status="a",
            chance_of_playing_next_round=None,
            bps=sum(int(r["bps"]) for r in h),
            total_points=sum(int(r["total_points"]) for r in h),
            news="",
            yellow_cards=0,
            expected_goals=round(sum(float(r.get("expected_goals", 0) or 0) for r in h), 2),
            expected_assists=round(sum(float(r.get("expected_assists", 0) or 0) for r in h), 2),
            expected_goals_conceded=round(sum(float(r.get("expected_goals_conceded", 0) or 0) for r in h), 2),
        )
        for k, src in (
            ("expected_goals_per_90", "expected_goals"),
            ("expected_assists_per_90", "expected_assists"),
            ("defensive_contribution_per_90", "defensive_contribution"),
            ("saves_per_90", "saves"),
        ):
            e2[k] = sum(float(r.get(src, 0) or 0) for r in h) * 90 / mins if mins else 0
        e2["expected_goal_involvements_per_90"] = e2["expected_goals_per_90"] + e2["expected_assists_per_90"]
        els.append(e2)
    b = dict(boot)
    b["elements"] = els
    fx = []
    for f in fixtures:
        f2 = dict(f)
        if f.get("event") is None or int(f["event"]) >= g:
            f2["team_h_score"] = f2["team_a_score"] = None
            f2["finished"] = f2["finished_provisional"] = False
        fx.append(f2)
    summ = {
        eid: {"history": [r for r in d["history"] if int(r["round"]) < g], "history_past": d.get("history_past", [])}
        for eid, d in hist.items()
    }
    return b, fx, summ


OOS_SPLITS = (
    ("early", "Early (GW6-10)", 6, 10),
    ("mid", "Mid (GW11-14)", 11, 14),
    ("festive_late", "Festive/Late (GW15+)", 15, 38),
)


def _parse_utc(iso_str: str) -> datetime | None:
    s = str(iso_str or "").strip()
    if not s:
        return None
    if s.endswith("Z"):
        s = s[:-1] + "+00:00"
    try:
        dt = datetime.fromisoformat(s)
    except ValueError:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def check_snapshot_integrity(cache: Path, gws: list[int], strict_from_gw: int = 15) -> dict:
    """Verify that every GW>=15 clean snapshot was captured strictly before deadline_time_utc."""
    entries = []
    leaked_gws = []
    clean_gws = []
    for g in gws:
        snap_path = cache / "snapshots" / f"gw{g}_pre.json.gz"
        if snap_path.exists():
            try:
                with gzip.open(snap_path, "rt", encoding="utf-8") as fh:
                    meta = (json.load(fh) or {}).get("metadata", {})
                cap_dt = _parse_utc(meta.get("captured_at_utc", ""))
                dl_dt = _parse_utc(meta.get("deadline_time_utc", ""))
                if cap_dt and dl_dt and cap_dt < dl_dt and meta.get("leakage_free") is True:
                    mins = round((dl_dt - cap_dt).total_seconds() / 60.0)
                    clean_gws.append(g)
                    entries.append({"gw": g, "status": "clean", "minutes_before": mins, "summary": f"GW{g}: T-{mins}m OK"})
                else:
                    leaked_gws.append(g)
                    entries.append({"gw": g, "status": "leaked", "summary": f"GW{g}: LEAKED (post-deadline, skipped)"})
            except Exception:
                leaked_gws.append(g)
                entries.append({"gw": g, "status": "leaked", "summary": f"GW{g}: LEAKED (unreadable, skipped)"})
        elif g < strict_from_gw:
            entries.append({"gw": g, "status": "legacy", "summary": f"GW{g}: legacy"})
        else:
            entries.append({"gw": g, "status": "legacy_fallback", "summary": f"GW{g}: legacy (no clean snapshot)"})
    return {"entries": entries, "leaked_gws": leaked_gws, "clean_gws": clean_gws}


def format_integrity_report(report: dict) -> str:
    parts = [e["summary"] for e in report.get("entries", []) if e["status"] != "legacy"]
    if not parts:
        legacy_gws = [e["gw"] for e in report.get("entries", []) if e["status"] == "legacy"]
        if legacy_gws:
            return f"Snapshot Integrity: GW{legacy_gws[0]}-{legacy_gws[-1]} legacy walk-forward (no GW15+ snapshots)"
        return "Snapshot Integrity: OK"
    head = "Snapshot Integrity: " + ", ".join(parts)
    if report.get("leaked_gws"):
        head += f"  [WARNING: leaked GWs skipped -> {report['leaked_gws']}]"
    return head


def load_clean_snapshot(cache: Path, g: int) -> dict | None:
    """Load a leakage-free pre-deadline .json.gz snapshot for GW g if available."""
    snap_path = cache / "snapshots" / f"gw{g}_pre.json.gz"
    if not snap_path.exists():
        return None
    with gzip.open(snap_path, "rt", encoding="utf-8") as fh:
        data = json.load(fh)
    meta = data.get("metadata", {})
    if meta.get("leakage_free") is not True:
        return None
    cap_dt = _parse_utc(meta.get("captured_at_utc", ""))
    dl_dt = _parse_utc(meta.get("deadline_time_utc", ""))
    if not (cap_dt and dl_dt and cap_dt < dl_dt):
        return None
    return data


def load_actuals_snapshot(cache: Path, g: int) -> dict | None:
    """Load a post-GW actuals .json.gz snapshot for GW g if available."""
    snap_path = cache / "snapshots" / f"gw{g}_actuals.json.gz"
    if not snap_path.exists():
        return None
    with gzip.open(snap_path, "rt", encoding="utf-8") as fh:
        return json.load(fh)


def snapshot_for_gw(boot, fixtures, hist, g: int, cache: Path | None = None):
    """Use real pre-deadline .json.gz snapshot if present; otherwise fall back to legacy snapshot()."""
    if cache is not None:
        clean = load_clean_snapshot(cache, g)
        if clean is not None:
            b_clean = clean["bootstrap"]
            fx_clean = []
            for f in clean["fixtures"]:
                f2 = dict(f)
                if f2.get("event") is None or int(f2["event"]) >= g:
                    f2["team_h_score"] = f2["team_a_score"] = None
                    f2["finished"] = f2["finished_provisional"] = False
                fx_clean.append(f2)
            summ = {
                eid: {"history": [r for r in d["history"] if int(r["round"]) < g], "history_past": d.get("history_past", [])}
                for eid, d in hist.items()
            }
            return b_clean, fx_clean, summ
    return snapshot(boot, fixtures, hist, g)


def _baselines(h_before):
    """last4 / ppg on GWs the player appeared in (sum per round so DGWs count once)."""
    by_round: dict[int, int] = {}
    played: set[int] = set()
    for r in h_before:
        rd = int(r["round"])
        by_round[rd] = by_round.get(rd, 0) + int(r["total_points"])
        if int(r["minutes"]) > 0:
            played.add(rd)
    rounds = sorted(by_round)
    last4 = [by_round[rd] for rd in rounds[-4:]]
    ppg = sum(by_round[rd] for rd in played) / len(played) if played else 0.0
    return (sum(last4) / len(last4) if last4 else 0.0), ppg


def run(snaps, hist, pens, from_gw: int):
    rows = []
    for g, (b, fx, summ) in snaps.items():
        proj = model.build_player_projections(b, fx, summ, g, horizon=1, pens_taken=pens)
        for eid, p in proj["players"].items():
            h = summ.get(eid, {}).get("history", [])
            if sum(1 for r in h[-3:] if int(r["minutes"]) > 0) < 2:
                continue
            act = [r for r in hist[eid]["history"] if int(r["round"]) == g]
            if not act:
                continue
            last4, ppg = _baselines(h)
            rows.append(
                {
                    "gw": g,
                    "xpts": float(p["next_gw_xpts"]),
                    "act": sum(int(r["total_points"]) for r in act),
                    "last4": last4,
                    "ppg": ppg,
                    "range": p.get("next_gw_range"),
                    "pos": int(p["pos"]),
                }
            )
    return rows


def score(rows, key="xpts"):
    n = len(rows)
    err = [r[key] - r["act"] for r in rows]
    out = {
        "mae": round(sum(abs(e) for e in err) / n, 3),
        "rmse": round((sum(e * e for e in err) / n) ** 0.5, 3),
        "bias": round(sum(err) / n, 3),
    }
    # Ranking quality inside each GW: do the top-20 predicted players actually score more?
    top = []
    for g in sorted({r["gw"] for r in rows}):
        gr = sorted((r for r in rows if r["gw"] == g), key=lambda r: r[key], reverse=True)[:20]
        top.append(sum(r["act"] for r in gr) / len(gr))
    out["top20_avg_pts"] = round(sum(top) / len(top), 2)
    return out


def calibration(rows):
    rr = [r for r in rows if r["range"]]
    if not rr:
        return {}
    n = len(rr)
    return {
        "inside_p10_p90_%": round(100 * sum(r["range"]["p10"] <= r["act"] <= r["range"]["p90"] for r in rr) / n, 1),
        "pred_p_ge10_%": round(sum(r["range"]["p_ge10"] for r in rr) / n, 1),
        "actual_ge10_%": round(100 * sum(r["act"] >= 10 for r in rr) / n, 1),
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--cache", default=str(ROOT / ".bt_cache"))
    ap.add_argument("--from", dest="from_gw", type=int, default=6)
    ap.add_argument("--to", dest="to_gw", type=int, default=None)
    ap.add_argument("--grid", action="store_true")
    ap.add_argument("--json", action="store_true")
    ap.add_argument("--dry-run", action="store_true", help="run without writing --out file")
    ap.add_argument("--out", help="also write the result JSON here (e.g. data/backtest/player_model.json)")
    ap.add_argument("--refresh", action="store_true", help="force re-fetch API data into cache")
    a = ap.parse_args()

    cache_path = Path(a.cache)
    boot, fixtures, hist = load_data(cache_path, refresh=a.refresh)
    done = sorted({int(f["event"]) for f in fixtures if f.get("finished") and f.get("event")})
    gws = [g for g in done if g >= a.from_gw and (a.to_gw is None or g <= a.to_gw)]
    integrity = check_snapshot_integrity(cache_path, gws)
    snaps = {g: snapshot_for_gw(boot, fixtures, hist, g, cache=cache_path) for g in gws}
    pens = load_pens_taken(boot)

    rows = run(snaps, hist, pens, a.from_gw)
    result = {
        "gws": f"{gws[0]}-{gws[-1]}",
        "n": len(rows),
        "model": {**score(rows), **calibration(rows)},
        "baseline_last4": score(rows, "last4"),
        "baseline_ppg": score(rows, "ppg"),
        "settings": {"atk_min": model.ATK_MULT_MIN, "atk_max": model.ATK_MULT_MAX, "venue": model.VENUE_BLEND},
    }

    if a.grid:
        grid = []
        base = (model.ATK_MULT_MIN, model.ATK_MULT_MAX, model.VENUE_BLEND)
        for lo, hi, ven in itertools.product((0.82, 0.7, 0.6), (1.24, 1.4, 1.6), (0.0, 0.15, 0.30)):
            model.ATK_MULT_MIN, model.ATK_MULT_MAX, model.VENUE_BLEND = lo, hi, ven
            s = score(run(snaps, hist, pens, a.from_gw))
            grid.append({"atk_min": lo, "atk_max": hi, "venue": ven, **s})
            print(json.dumps(grid[-1]), flush=True)
        model.ATK_MULT_MIN, model.ATK_MULT_MAX, model.VENUE_BLEND = base
        result["grid_best_mae"] = min(grid, key=lambda r: r["mae"])

    result["calibration"] = calibration(rows)
    result["by_gw"] = [
        {"gw": g, "n": len(gr), "model": score(gr), "last4": score(gr, "last4")}
        for g in gws
        for gr in [[r for r in rows if r["gw"] == g]]
        if gr
    ]
    result["by_position"] = [
        {"pos": name, "n": len(pr), "model": score(pr), "last4": score(pr, "last4")}
        for pos, name in ((1, "GKP"), (2, "DEF"), (3, "MID"), (4, "FWD"))
        for pr in [[r for r in rows if r["pos"] == pos]]
        if pr
    ]
    result["integrity"] = integrity
    result["oos_splits"] = [
        {"key": key, "label": label, "n": len(sr), "model": score(sr), "last4": score(sr, "last4")}
        for key, label, lo, hi in OOS_SPLITS
        for sr in [[r for r in rows if lo <= r["gw"] <= hi]]
        if sr
    ]
    result["generated_at"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    if a.out and not a.dry_run:
        Path(a.out).parent.mkdir(parents=True, exist_ok=True)
        Path(a.out).write_text(json.dumps(result, indent=2), encoding="utf-8")
    if a.json:
        print(json.dumps(result))
        return
    print(format_integrity_report(integrity))
    print(f"Walk-forward GW{result['gws']}  ({result['n']} player-GWs, regulars only)")
    for name in ("model", "baseline_last4", "baseline_ppg"):
        r = result[name]
        print(f"  {name:15s} MAE {r['mae']:.3f}  RMSE {r['rmse']:.3f}  bias {r['bias']:+.3f}  top20 avg {r['top20_avg_pts']:.2f}")
    cal = result["calibration"]
    if cal:
        print(f"  range: {cal['inside_p10_p90_%']}% inside P10-P90; P(10+) pred {cal['pred_p_ge10_%']}% vs actual {cal['actual_ge10_%']}%")
    if result["oos_splits"]:
        print("  OOS splits:")
        for sp in result["oos_splits"]:
            m = sp["model"]
            print(f"    {sp['label']:22s} n={sp['n']:<4d} MAE {m['mae']:.3f}  RMSE {m['rmse']:.3f}  bias {m['bias']:+.3f}  top20 {m['top20_avg_pts']:.2f}")
    if a.grid:
        print("  best grid point by MAE:", result["grid_best_mae"])


if __name__ == "__main__":
    main()
