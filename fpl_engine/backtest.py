"""Honest model backtest: pre-deadline predictions (data/predictions/gw<N>.json) vs actual points.

Snapshots hold, per player, this site's xPts and FPL's own ep_next taken at the same moment,
so both can be scored on exactly the same players and GWs.
"""

from __future__ import annotations

import json
import os
import urllib.request
from pathlib import Path
from typing import Any

POS = {1: "GKP", 2: "DEF", 3: "MID", 4: "FWD"}
SNAPSHOT_DIR = Path(__file__).resolve().parent.parent / "data" / "predictions"


def load_snapshots(directory: Path = SNAPSHOT_DIR) -> dict[int, dict[str, Any]]:
    out: dict[int, dict[str, Any]] = {}
    for f in sorted(directory.glob("gw*.json")):
        try:
            d = json.loads(f.read_text(encoding="utf-8"))
            out[int(d["gw"])] = d
        except (OSError, ValueError, KeyError):
            continue
    return out


# Public repo that the snapshot workflow commits to. Snapshots are read from here at runtime, so a
# new GW appears as soon as the workflow pushes it, without waiting for a Render redeploy.
SNAPSHOT_REPO = os.environ.get("SNAPSHOT_REPO", "jonsnowth/fpl-mai-bias")
SNAPSHOT_BRANCH = os.environ.get("SNAPSHOT_BRANCH", "main")
SNAPSHOT_REMOTE_MAX = 60


def _http_json(url: str, timeout: float) -> Any:
    req = urllib.request.Request(url, headers={"User-Agent": "fplnba-backtest/1.0", "Accept": "application/vnd.github+json"})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def load_remote_snapshots(timeout: float = 8.0, fetch: Any = None, skip: set[int] | None = None) -> dict[int, dict[str, Any]]:
    """Fetch gw<N>.json files from the public GitHub repo. Any failure returns {} (never raises).

    ``fetch`` is injectable for tests: fetch(url, timeout) -> parsed JSON.
    """
    get = fetch or _http_json
    out: dict[int, dict[str, Any]] = {}
    try:
        listing = get(
            f"https://api.github.com/repos/{SNAPSHOT_REPO}/contents/data/predictions?ref={SNAPSHOT_BRANCH}",
            timeout,
        )
    except Exception:
        return out
    if not isinstance(listing, list):
        return out
    skip = skip or set()
    for item in listing[:SNAPSHOT_REMOTE_MAX]:
        name = str(item.get("name", ""))
        url = item.get("download_url")
        if not (name.startswith("gw") and name.endswith(".json") and url):
            continue
        try:
            gw = int(name[2:-5])
        except ValueError:
            continue
        if gw in skip:  # snapshots never change once written, so a local copy is final
            continue
        try:
            d = get(str(url), timeout)
            out[int(d["gw"])] = d
        except Exception:
            continue
    return out


def merged_snapshots(directory: Path = SNAPSHOT_DIR, remote: dict[int, dict[str, Any]] | None = None) -> dict[int, dict[str, Any]]:
    """Local files and the public repo's copies combined. Only GWs missing locally are fetched."""
    local = load_snapshots(directory)
    if os.environ.get("SNAPSHOT_REMOTE", "1") == "0":
        return local
    rem = remote if remote is not None else load_remote_snapshots(skip=set(local))
    return {**rem, **local}


def _stats(pairs: list[tuple[float, float]]) -> dict[str, Any]:
    n = len(pairs)
    if not n:
        return {"n": 0, "mae": None, "bias": None, "within2_pct": None}
    return {
        "n": n,
        "mae": round(sum(abs(p - a) for p, a in pairs) / n, 2),
        "bias": round(sum(p - a for p, a in pairs) / n, 2),  # + = over-predicts
        "within2_pct": round(100.0 * sum(1 for p, a in pairs if abs(p - a) <= 2) / n, 1),
    }


def evaluate(
    snapshots: dict[int, dict[str, Any]],
    actual_by_gw: dict[int, dict[int, dict[str, int]]],
) -> dict[str, Any]:
    """actual_by_gw: gw -> {player_id: {"points": int, "minutes": int}} for finished GWs.

    Players are scored if they played or either source expected >= 2 points, so the score
    is not inflated by hundreds of benchwarmers predicted 0 and scoring 0.
    """
    rows = []
    all_model: list[tuple[float, float]] = []
    all_fpl: list[tuple[float, float]] = []
    pos_model: dict[int, list[tuple[float, float]]] = {p: [] for p in POS}
    pos_fpl: dict[int, list[tuple[float, float]]] = {p: [] for p in POS}
    for gw in sorted(snapshots):
        actual = actual_by_gw.get(gw)
        if not actual:
            continue
        gm, gf = [], []
        for pid_s, pr in snapshots[gw].get("players", {}).items():
            act = actual.get(int(pid_s))
            if act is None:
                continue
            model, fpl = float(pr.get("xpts") or 0), pr.get("ep_next")
            fpl = None if fpl is None else float(fpl)
            if act["minutes"] == 0 and model < 2 and (fpl or 0) < 2:
                continue
            pos = int(pr.get("pos") or 0)
            gm.append((model, act["points"]))
            if pos in pos_model:
                pos_model[pos].append((model, act["points"]))
            if fpl is not None:
                gf.append((fpl, act["points"]))
                if pos in pos_fpl:
                    pos_fpl[pos].append((fpl, act["points"]))
        all_model += gm
        all_fpl += gf
        rows.append({"gw": gw, "model": _stats(gm), "fpl": _stats(gf)})
    return {
        "gws": [r["gw"] for r in rows],
        "overall": {"model": _stats(all_model), "fpl": _stats(all_fpl)},
        "by_gw": rows,
        "by_position": [
            {"pos": POS[p], "model": _stats(pos_model[p]), "fpl": _stats(pos_fpl[p])} for p in POS
        ],
    }


def calibrate_model_weights(
    snapshots: dict[int, dict[str, Any]],
    actual_by_gw: dict[int, dict[int, dict[str, int]]],
) -> dict[str, Any]:
    """Grid-search optimal blend alpha between model xPts and FPL ep_next minimizing MAE."""
    pairs: list[tuple[float, float, float, int]] = []  # (model_xpts, fpl_ep, actual_pts, pos)
    gws_used: list[int] = []
    for gw in sorted(snapshots):
        actual = actual_by_gw.get(gw)
        if not actual:
            continue
        gw_matched = 0
        for pid_s, pr in (snapshots[gw].get("players") or {}).items():
            act = actual.get(int(pid_s))
            if act is None:
                continue
            model_val = float(pr.get("xpts") or 0.0)
            fpl_raw = pr.get("ep_next")
            if fpl_raw is None:
                continue
            fpl_val = float(fpl_raw)
            if int(act.get("minutes", 0) or 0) == 0 and model_val < 2.0 and fpl_val < 2.0:
                continue
            pairs.append((model_val, fpl_val, float(act.get("points", 0) or 0), int(pr.get("pos") or 0)))
            gw_matched += 1
        if gw_matched > 0:
            gws_used.append(gw)

    if not pairs:
        return {
            "available": False,
            "gws_used": [],
            "sample_size": 0,
            "summary_th": "ยังไม่มี snapshot ที่จบ GW แล้วเพียงพอสำหรับการปรับน้ำหนักอัตโนมัติ",
            "recommended_weights": None,
        }

    n = len(pairs)
    def _mae_for_alpha(alpha: float) -> float:
        return sum(abs((alpha * m + (1.0 - alpha) * f) - a) for m, f, a, _ in pairs) / n

    current_mae = _mae_for_alpha(1.0)
    fpl_mae = _mae_for_alpha(0.0)
    best_alpha = 1.0
    best_mae = current_mae
    for step in range(21):  # 0.00 .. 1.00 step 0.05
        a = step * 0.05
        mae_a = _mae_for_alpha(a)
        if mae_a < best_mae - 1e-9:
            best_mae = mae_a
            best_alpha = a

    bias = sum(m - a for m, _, a, _ in pairs) / n
    mae_imp = round(current_mae - best_mae, 3)

    # Map calibrated alpha + bias into intuitive model-weight percentages summing to 100
    w_xgi = round(35 + 15 * best_alpha)
    w_form = round(30 - 10 * best_alpha)
    w_fdr = 20
    w_mins = max(5, 100 - (w_xgi + w_form + w_fdr))
    # Normalize strictly to 100
    total_w = w_xgi + w_form + w_fdr + w_mins
    w_xgi += 100 - total_w

    summary_th = (
        f"จากข้อมูลจริง {len(gws_used)} GW ({n} คน-นัด): "
        f"สัดส่วนที่ดีที่สุดคือ โมเดลเรา {int(round(best_alpha * 100))}% + FPL {int(round((1 - best_alpha) * 100))}% "
        f"(MAE ลดจาก ±{current_mae:.3f} เหลือ ±{best_mae:.3f})"
    )

    return {
        "available": True,
        "gws_used": gws_used,
        "sample_size": n,
        "best_alpha": round(best_alpha, 2),
        "current_model_mae": round(current_mae, 3),
        "fpl_mae": round(fpl_mae, 3),
        "best_mae": round(best_mae, 3),
        "mae_improvement": mae_imp,
        "bias": round(bias, 3),
        "summary_th": summary_th,
        "recommended_weights": {
            "model_blend_alpha": round(best_alpha, 2),
            "xgi": w_xgi,
            "form": w_form,
            "fdr": w_fdr,
            "mins": w_mins,
        },
    }


def walk_forward_blend(snapshots, actual_by_gw, deadlines, *, results_at=None) -> dict[str, Any]:
    """Expanding-window blend, scored only on complete pre-deadline pairs.

    When archived result timestamps exist, exclude outcomes unavailable at the
    next forecast. The API otherwise knows only GW order and final status.
    """
    from datetime import datetime
    from math import isfinite

    def stamp(value):
        try:
            dt = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
            return dt.timestamp() if dt.tzinfo else None
        except (ValueError, OverflowError):
            return None

    def report(rows):
        return {name: _stats([(r[i], r[3]) for r in rows])
                for i, name in enumerate(("model", "fpl", "blend"))}

    history, folds, scored, skipped = {}, [], [], []
    missing = 0
    for gw, snap in sorted(snapshots.items()):
        taken, deadline = stamp(snap.get("taken_at")), stamp(deadlines.get(gw))
        if not taken or not deadline or taken >= deadline or snap.get("gw", gw) != gw:
            skipped.append({"gw": gw, "reason": "unverified_time"})
            continue
        pairs = []
        for pid, pred in (snap.get("players") or {}).items():
            actual = actual_by_gw.get(gw, {}).get(int(pid))
            try:
                m, f = float(pred["xpts"]), float(pred["ep_next"])
                pts, minutes = float(actual["points"]), int(actual["minutes"])
                if not all(map(isfinite, (m, f, pts))):
                    raise ValueError
            except (TypeError, ValueError, KeyError):
                missing += 1
                continue
            if minutes == 0 and max(m, f) < 2:
                continue
            pairs.append((m, f, pts, int(pred.get("pos") or 0)))
        if not pairs:
            skipped.append({"gw": gw, "reason": "no_pairs"})
            continue
        train = [g for g in history if results_at is None or
                 (stamp(results_at.get(g)) or float("inf")) < taken]
        if train:
            # Error sums are additive. Prefer the incumbent model on ties.
            best = min(range(20, -1, -1), key=lambda k: sum(history[g][k] for g in train))
            alpha = best / 20
            rows = [(m, f, alpha*m + (1-alpha)*f, pts, pos) for m, f, pts, pos in pairs]
            folds.append({"gw": gw, "train_gws": train, "alpha": alpha, **report(rows)})
            scored.extend(rows)
        else:
            skipped.append({"gw": gw, "reason": "no_prior_results"})
        history[gw] = [sum(abs(k/20*m + (1-k/20)*f - pts) for m, f, pts, _ in pairs)
                       for k in range(21)]
    return {
        "available": bool(scored), "by_gw": folds, "overall": report(scored),
        "by_position": {label: report([r for r in scored if r[4] == pos]) for pos, label in POS.items()},
        "skipped": skipped, "missing_pairs": missing, "verified_results_at": results_at is not None,
    }


def _binary_brier(probs: list[float], actuals: list[int]) -> float | None:
    if not probs:
        return None
    return round(sum((p - a) ** 2 for p, a in zip(probs, actuals)) / len(probs), 4)


def _binary_logloss(probs: list[float], actuals: list[int]) -> float | None:
    import math

    if not probs:
        return None
    eps = 1e-6
    total = 0.0
    for p, a in zip(probs, actuals):
        pc = min(max(p, eps), 1.0 - eps)
        total += -(a * math.log(pc) + (1 - a) * math.log(1.0 - pc))
    return round(total / len(probs), 4)


def evaluate_gw_snapshot(
    gw: int,
    snapshots_dir: Path | str = ".bt_cache/snapshots",
) -> dict[str, Any]:
    """Compare a frozen pre-deadline snapshot (gw{N}_pre.json.gz) against post-GW actuals
    (gw{N}_actuals.json.gz) for both match-level goals/CS and player-level xPts.

    Evaluates 3 variants:
      - new_model:   blended 65% Sharp Market Odds + 35% FPL with CS_PROB_SCALE_MARKET (0.958)
      - fpl_only:    FPL-only baseline with CS_PROB_SCALE (0.88)
      - market_only: raw implied goals from parse_market_odds_map with CS_PROB_SCALE = 1.0
    """
    import gzip
    import json
    import math
    from pathlib import Path

    from .model import (
        CS_PROB_SCALE,
        DC_RHO,
        _cs_prob_scale,
        _norm_club_name,
        compute_team_ratings,
        dc_conceded_pmf,
        index_fixtures_by_team_gw,
        parse_market_odds_map,
    )
    from .review import get_cached_gw_projections

    gw_i = int(gw)
    sdir = Path(snapshots_dir)
    pre_path = sdir / f"gw{gw_i}_pre.json.gz"
    act_path = sdir / f"gw{gw_i}_actuals.json.gz"

    if not pre_path.exists():
        raise FileNotFoundError(f"ไม่พบไฟล์ {pre_path} (ต้องมี pre-deadline snapshot ก่อน)")
    if not act_path.exists():
        raise FileNotFoundError(f"ไม่พบไฟล์ {act_path} (รอเก็บ actuals หลังจบ GW{gw_i})")

    with gzip.open(pre_path, "rt", encoding="utf-8") as fh:
        pre = json.load(fh)
    with gzip.open(act_path, "rt", encoding="utf-8") as fh:
        act = json.load(fh)

    boot = pre.get("bootstrap") or {}
    pre_fxs = pre.get("fixtures") or []
    mkt_odds = pre.get("market_odds") or []
    act_fxs = act.get("fixtures") or []
    live_els = (act.get("live") or {}).get("elements") or []

    teams = {int(t["id"]): t for t in (boot.get("teams") or [])}
    elements = {int(e["id"]): e for e in (boot.get("elements") or [])}

    ratings = compute_team_ratings(boot, pre_fxs)
    by_new = index_fixtures_by_team_gw(pre_fxs, ratings, market_odds=mkt_odds if mkt_odds else None)
    by_fpl = index_fixtures_by_team_gw(pre_fxs, ratings, market_odds=None)
    mkt_map = parse_market_odds_map(mkt_odds, rho=DC_RHO) if mkt_odds else {}

    # Index actual finished fixtures in this GW
    act_by_pair: dict[tuple[int, int], dict[str, Any]] = {}
    for fx in act_fxs:
        if fx.get("team_h_score") is None or fx.get("team_a_score") is None:
            continue
        act_by_pair[(int(fx["team_h"]), int(fx["team_a"]))] = fx

    def _new_acc() -> dict[str, Any]:
        return {
            "matches": 0,
            "g_abs": [],
            "g_sq": [],
            "cs_p": [],
            "cs_a": [],
            "pred_g_sum": 0.0,
            "actual_g_sum": 0,
            "pred_cs_sum": 0.0,
            "actual_cs_sum": 0,
        }

    accs = {k: _new_acc() for k in ("new_model", "fpl_only", "market_only")}
    match_rows: list[dict[str, Any]] = []

    def _record(name: str, ph: float, pa: float, csh: float, csa: float, ah: int, aa: int) -> None:
        a = accs[name]
        a["matches"] += 1
        a["g_abs"].extend([abs(ph - ah), abs(pa - aa)])
        a["g_sq"].extend([(ph - ah) ** 2, (pa - aa) ** 2])
        a["cs_p"].extend([csh, csa])
        a["cs_a"].extend([1 if aa == 0 else 0, 1 if ah == 0 else 0])
        a["pred_g_sum"] += ph + pa
        a["actual_g_sum"] += ah + aa
        a["pred_cs_sum"] += csh + csa
        a["actual_cs_sum"] += (1 if aa == 0 else 0) + (1 if ah == 0 else 0)

    for (th, ta), afx in sorted(act_by_pair.items()):
        ah = int(afx["team_h_score"])
        aa = int(afx["team_a_score"])
        t_h = teams.get(th) or {}
        t_a = teams.get(ta) or {}
        hs = str(t_h.get("short_name", th))
        as_ = str(t_a.get("short_name", ta))

        new_list = (by_new.get(th) or {}).get(gw_i) or []
        fpl_list = (by_fpl.get(th) or {}).get(gw_i) or []
        if not new_list or not fpl_list:
            continue
        hf_new = new_list[0]
        hf_fpl = fpl_list[0]

        ng_h, ng_a = float(hf_new["exp_goals_for"]), float(hf_new["exp_goals_against"])
        scale_new = _cs_prob_scale(hf_new)
        ncs_h = dc_conceded_pmf(ng_h, ng_a, DC_RHO)[0] * scale_new
        ncs_a = dc_conceded_pmf(ng_a, ng_h, DC_RHO)[0] * scale_new
        _record("new_model", ng_h, ng_a, ncs_h, ncs_a, ah, aa)

        fg_h, fg_a = float(hf_fpl["exp_goals_for"]), float(hf_fpl["exp_goals_against"])
        fcs_h = dc_conceded_pmf(fg_h, fg_a, DC_RHO)[0] * CS_PROB_SCALE
        fcs_a = dc_conceded_pmf(fg_a, fg_h, DC_RHO)[0] * CS_PROB_SCALE
        _record("fpl_only", fg_h, fg_a, fcs_h, fcs_a, ah, aa)

        mkt_pair = mkt_map.get((_norm_club_name(t_h.get("name", "")), _norm_club_name(t_a.get("name", ""))))
        mg_h = mg_a = mcs_h = mcs_a = None
        if mkt_pair is not None:
            mg_h, mg_a = float(mkt_pair[0]), float(mkt_pair[1])
            mcs_h = dc_conceded_pmf(mg_h, mg_a, DC_RHO)[0]
            mcs_a = dc_conceded_pmf(mg_a, mg_h, DC_RHO)[0]
            _record("market_only", mg_h, mg_a, mcs_h, mcs_a, ah, aa)

        match_rows.append(
            {
                "match": f"{hs} vs {as_}",
                "odds_source": hf_new.get("odds_source", "fpl"),
                "actual_h": ah,
                "actual_a": aa,
                "pred_h": round(ng_h, 2),
                "pred_a": round(ng_a, 2),
                "pred_cs_h": round(ncs_h * 100.0, 1),
                "pred_cs_a": round(ncs_a * 100.0, 1),
                "fpl_h": round(fg_h, 2),
                "fpl_a": round(fg_a, 2),
                "mkt_h": round(mg_h, 2) if mg_h is not None else None,
                "mkt_a": round(mg_a, 2) if mg_a is not None else None,
            }
        )

    def _summarize(a: dict[str, Any]) -> dict[str, Any]:
        n = len(a["g_abs"])
        return {
            "matches": a["matches"],
            "goals_mae": round(sum(a["g_abs"]) / n, 3) if n else None,
            "goals_rmse": round(math.sqrt(sum(a["g_sq"]) / n), 3) if n else None,
            "cs_brier": _binary_brier(a["cs_p"], a["cs_a"]),
            "cs_logloss": _binary_logloss(a["cs_p"], a["cs_a"]),
            "pred_goals_sum": round(a["pred_g_sum"], 2),
            "actual_goals_sum": a["actual_g_sum"],
            "pred_cs_sum": round(a["pred_cs_sum"], 2),
            "actual_cs_sum": a["actual_cs_sum"],
        }

    variants = {k: _summarize(v) for k, v in accs.items()}

    # Player-level xPts evaluation (players who played > 0 minutes)
    proj = get_cached_gw_projections(gw_i, snapshots_dir=sdir) or {}
    p_rows: list[dict[str, Any]] = []
    for el in live_els:
        eid = int(el.get("id", 0) or 0)
        stats = el.get("stats") or {}
        mins = int(stats.get("minutes", 0) or 0)
        if not eid or mins <= 0 or eid not in proj:
            continue
        actual_pts = int(stats.get("total_points", 0) or 0)
        xpts = float(proj[eid].get("xpts", 0.0) or 0.0)
        diff = actual_pts - xpts
        p_rows.append(
            {
                "id": eid,
                "name": str((elements.get(eid) or {}).get("web_name", proj[eid].get("web_name", eid))),
                "minutes": mins,
                "xpts": round(xpts, 2),
                "actual": actual_pts,
                "diff": round(diff, 2),
            }
        )

    if p_rows:
        p_abs = [abs(r["xpts"] - r["actual"]) for r in p_rows]
        p_sq = [(r["xpts"] - r["actual"]) ** 2 for r in p_rows]
        p_err = [r["xpts"] - r["actual"] for r in p_rows]
        player_summary: dict[str, Any] = {
            "player_count": len(p_rows),
            "xpts_mae": round(sum(p_abs) / len(p_rows), 3),
            "xpts_rmse": round(math.sqrt(sum(p_sq) / len(p_rows)), 3),
            "xpts_bias": round(sum(p_err) / len(p_rows), 3),
            "top_over": sorted(p_rows, key=lambda r: r["diff"], reverse=True)[:5],
            "top_under": sorted(p_rows, key=lambda r: r["diff"])[:5],
        }
    else:
        player_summary = {
            "player_count": 0,
            "xpts_mae": None,
            "xpts_rmse": None,
            "xpts_bias": None,
            "top_over": [],
            "top_under": [],
        }

    return {
        "gw": gw_i,
        "pre_metadata": pre.get("metadata") or {},
        "actuals_metadata": act.get("metadata") or {},
        "variants": variants,
        "matches": match_rows,
        "players": player_summary,
    }


def format_gw_evaluation_report(res: dict[str, Any]) -> str:
    """Format evaluate_gw_snapshot() output as a concise readable report."""
    gw = res.get("gw")
    lines = [f"=== GW{gw} Post-GW Evaluation (Pre-Deadline vs Actuals) ===", ""]
    lines.append("Model Comparison (Goals & Clean Sheets):")
    lines.append(f"{'Variant':12s} | {'N':>2s} | {'G MAE':>6s} | {'G RMSE':>6s} | {'CS Brier':>8s} | {'CS LogL':>7s} | {'Pred/Act G':>11s} | {'Pred/Act CS':>11s}")
    lines.append("-" * 86)
    for name in ("new_model", "fpl_only", "market_only"):
        v = (res.get("variants") or {}).get(name) or {}
        if not v.get("matches"):
            lines.append(f"{name:12s} |  0 |      - |      - |        - |       - |           - |           -")
            continue
        lines.append(
            f"{name:12s} | {v['matches']:2d} | {v['goals_mae']:6.3f} | {v['goals_rmse']:6.3f} | "
            f"{v['cs_brier']:8.4f} | {v['cs_logloss']:7.4f} | "
            f"{v['pred_goals_sum']:5.2f}/{v['actual_goals_sum']:<5d} | "
            f"{v['pred_cs_sum']:5.2f}/{v['actual_cs_sum']:<5d}"
        )

    matches = res.get("matches") or []
    if matches:
        lines.append("")
        lines.append("Match-by-Match (new_model):")
        lines.append(f"{'Match':12s} | {'Actual':>6s} | {'New xG':>11s} | {'CS% (H/A)':>11s} | {'Src':6s}")
        lines.append("-" * 58)
        for m in matches:
            lines.append(
                f"{m['match']:12s} | {m['actual_h']:2d}-{m['actual_a']:<3d} | "
                f"{m['pred_h']:4.2f}-{m['pred_a']:<5.2f} | "
                f"{m['pred_cs_h']:4.1f}/{m['pred_cs_a']:<4.1f}% | {m['odds_source']:6s}"
            )

    pl = res.get("players") or {}
    lines.append("")
    if pl.get("player_count"):
        lines.append(
            f"Player xPts (n={pl['player_count']}, mins>0): "
            f"MAE={pl['xpts_mae']:.3f} | RMSE={pl['xpts_rmse']:.3f} | Bias(pred-act)={pl['xpts_bias']:+.3f}"
        )
        over = ", ".join(f"{r['name']}({r['actual']} vs {r['xpts']:.1f})" for r in pl.get("top_over", [])[:3])
        under = ", ".join(f"{r['name']}({r['actual']} vs {r['xpts']:.1f})" for r in pl.get("top_under", [])[:3])
        if over:
            lines.append(f"  Top Over : {over}")
        if under:
            lines.append(f"  Top Under: {under}")
    else:
        lines.append("Player xPts: ไม่มีข้อมูลผู้เล่นที่ลงสนาม")

    return "\n".join(lines)
