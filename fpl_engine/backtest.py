"""Honest model backtest: pre-deadline predictions (data/predictions/gw<N>.json) vs actual points.

Snapshots hold, per player, this site's xPts and FPL's own ep_next taken at the same moment,
so both can be scored on exactly the same players and GWs.
"""

from __future__ import annotations

import json
import math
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


def _average_ranks(values: list[float]) -> list[float]:
    """Ranks starting at 1, with ties receiving the average of their occupied ranks."""
    order = sorted(range(len(values)), key=lambda i: values[i])
    ranks = [0.0] * len(values)
    i = 0
    while i < len(order):
        j = i
        while j + 1 < len(order) and values[order[j + 1]] == values[order[i]]:
            j += 1
        avg_rank = (i + j) / 2.0 + 1.0
        for k in range(i, j + 1):
            ranks[order[k]] = avg_rank
        i = j + 1
    return ranks


def _spearman_corr(pairs: list[tuple[float, float]]) -> float | None:
    """Spearman rank correlation with average ranks for ties.

    Returns None for fewer than 3 pairs or when either series has zero variance.
    """
    n = len(pairs)
    if n < 3:
        return None
    xs = [float(p) for p, _ in pairs]
    ys = [float(a) for _, a in pairs]
    if len(set(xs)) < 2 or len(set(ys)) < 2:
        return None
    rx = _average_ranks(xs)
    ry = _average_ranks(ys)
    mx = sum(rx) / n
    my = sum(ry) / n
    num = sum((x - mx) * (y - my) for x, y in zip(rx, ry))
    dx = sum((x - mx) ** 2 for x in rx)
    dy = sum((y - my) ** 2 for y in ry)
    if dx <= 0 or dy <= 0:
        return None
    return round(num / math.sqrt(dx * dy), 3)


def _stats(pairs: list[tuple[float, float]]) -> dict[str, Any]:
    n = len(pairs)
    if not n:
        return {
            "n": 0,
            "mae": None,
            "bias": None,
            "within2_pct": None,
            "rmse": None,
            "rank_corr": None,
        }
    return {
        "n": n,
        "mae": round(sum(abs(p - a) for p, a in pairs) / n, 2),
        "bias": round(sum(p - a for p, a in pairs) / n, 2),  # + = over-predicts
        "within2_pct": round(100.0 * sum(1 for p, a in pairs if abs(p - a) <= 2) / n, 1),
        "rmse": round(math.sqrt(sum((p - a) ** 2 for p, a in pairs) / n), 2),
        "rank_corr": _spearman_corr(pairs),
    }


def _cost_tenths(raw: Any) -> float | None:
    """Normalize a price to FPL tenths (55 = £5.5m), tolerating £m-style inputs."""
    if raw is None:
        return None
    try:
        c = float(raw)
    except (TypeError, ValueError):
        return None
    if c <= 0:
        return None
    if c < 20:  # given in £m rather than tenths
        c *= 10.0
    return c


def _price_tier(raw: Any) -> str | None:
    c = _cost_tenths(raw)
    if c is None:
        return None
    if c < 55:
        return "Budget (<£5.5m)"
    if c < 85:
        return "Mid (£5.5–8.4m)"
    return "Premium (≥£8.5m)"


def _minutes_tier(minutes: int) -> str:
    if minutes <= 44:
        return "0–44m"
    if minutes <= 74:
        return "45–74m"
    return "75+m"


# ==================== FPL-SPECIFIC EVALUATION METRICS & POSITION CALIBRATION ====================

def compute_captain_regret(gw_rows: list[dict[str, Any]]) -> dict[str, Any]:
    """Compute captain pick regret: pick captain by highest pred, compare vs best top-10 actual.

    Given list of dicts with keys ('pred', 'actual', optional 'name'), picks the player with
    highest 'pred' as captain; compares against the best 'actual' among the top-10 players by
    'pred' (and also overall max actual if <=10).
    """
    if not gw_rows:
        return {"pick_actual": 0.0, "best_top10_actual": 0.0, "regret": 0.0, "hit_top3": False}

    # Sort by pred descending
    sorted_rows = sorted(gw_rows, key=lambda r: float(r.get("pred", 0.0)), reverse=True)

    # Captain is the player with highest pred
    pick = sorted_rows[0]
    pick_actual = float(pick.get("actual", 0.0))

    # Best among top-10 by pred
    top10 = sorted_rows[:10]
    best_top10_actual = max(float(r.get("actual", 0.0)) for r in top10) if top10 else pick_actual

    # If <=10 players total, also consider overall max actual
    if len(sorted_rows) <= 10:
        overall_max_actual = max(float(r.get("actual", 0.0)) for r in sorted_rows)
        best_top10_actual = max(best_top10_actual, overall_max_actual)

    # Regret is max(0, best_top10_actual - pick_actual)
    regret = max(0.0, best_top10_actual - pick_actual)

    # hit_top3: is the pick's actual in top 3 by actual among all?
    all_actuals = [float(r.get("actual", 0.0)) for r in sorted_rows]
    sorted_actuals = sorted(all_actuals, reverse=True)
    if len(sorted_actuals) >= 3:
        top3_cutoff = sorted_actuals[2]
    else:
        top3_cutoff = sorted_actuals[0] if sorted_actuals else 0.0
    hit_top3 = pick_actual >= top3_cutoff

    return {
        "pick_actual": round(pick_actual, 4),
        "best_top10_actual": round(best_top10_actual, 4),
        "regret": round(regret, 4),
        "hit_top3": hit_top3,
    }


def compute_ndcg_at_k(pairs: list[tuple[float, float]], k: int = 15) -> float | None:
    """Compute NDCG@k using gain = max(0.0, actual) and log2(rank+1) discount.

    Ranking by pred descending vs ideal ranking by actual descending.
    Returns None if <2 pairs or ideal DCG == 0.
    """
    if not pairs or len(pairs) < 2:
        return None

    k_eff = min(k, len(pairs))

    def _dcg(seq: list[tuple[float, float]]) -> float:
        return sum(max(0.0, float(act)) / math.log2(rank + 2) for rank, (_, act) in enumerate(seq))

    # Ideal ranking: sorted by actual descending
    ideal = sorted(pairs, key=lambda t: float(t[1]), reverse=True)[:k_eff]
    idcg = _dcg(ideal)
    if idcg <= 0.0:
        return None

    # Predicted ranking: sorted by pred descending
    pred_ranked = sorted(pairs, key=lambda t: float(t[0]), reverse=True)[:k_eff]
    dcg = _dcg(pred_ranked)

    return round(dcg / idcg, 4)


def compute_top_k_spearman(pairs: list[tuple[float, float]], k: int = 15) -> float | None:
    """Take top k items sorted by pred descending and compute _spearman_corr on them."""
    if not pairs or len(pairs) < 3:
        return None
    top_k = sorted(pairs, key=lambda t: float(t[0]), reverse=True)[:k]
    return _spearman_corr(top_k)


def compute_calibration_ece(probs: list[float], actuals: list[int], n_bins: int = 10) -> dict[str, Any]:
    """Compute Expected Calibration Error (ECE) and binary Brier score.

    Returns dict with 'n', 'brier', 'ece', 'pred_mean', 'actual_mean'.
    """
    n = len(probs)
    if not n or len(actuals) != n:
        return {"n": 0, "brier": None, "ece": None, "pred_mean": None, "actual_mean": None}

    clamped = [min(max(float(p), 0.0), 1.0) for p in probs]
    acts = [1 if int(a) else 0 for a in actuals]

    bins: list[list[tuple[float, int]]] = [[] for _ in range(max(1, n_bins))]
    for p, a in zip(clamped, acts):
        idx = min(n_bins - 1, int(p * n_bins))
        bins[idx].append((p, a))

    ece = 0.0
    for b in bins:
        if not b:
            continue
        avg_p = sum(x[0] for x in b) / len(b)
        avg_a = sum(x[1] for x in b) / len(b)
        ece += (len(b) / n) * abs(avg_p - avg_a)

    return {
        "n": n,
        "brier": _binary_brier(clamped, acts),
        "ece": round(ece, 4),
        "pred_mean": round(sum(clamped) / n, 4),
        "actual_mean": round(sum(acts) / n, 4),
    }


def evaluate_fpl_metrics(gw_records: dict[int, list[dict[str, Any]]]) -> dict[str, Any]:
    """Aggregate FPL-specific accuracy, ranking, captain regret, and calibration metrics across GWs.

    Each item in gw_records[gw] should have keys: 'pred', 'actual', 'pos', and optional
    'name', 'p_60', 'actual_60', 'cs_prob', 'actual_cs', 'p_ge10', 'actual_ge10', 'p_blank', 'actual_blank'.
    """
    all_pairs: list[tuple[float, float]] = []
    pos_pairs: dict[int, list[tuple[float, float]]] = {p: [] for p in POS}
    cap_per_gw: list[dict[str, Any]] = []
    ndcg_vals: list[float] = []
    top15_sp_vals: list[float] = []
    cal_buckets: dict[str, tuple[list[float], list[int]]] = {
        "p_60": ([], []),
        "cs_prob": ([], []),
        "p_ge10": ([], []),
        "p_blank": ([], []),
    }
    cal_keys = (
        ("p_60", "actual_60"),
        ("cs_prob", "actual_cs"),
        ("p_ge10", "actual_ge10"),
        ("p_blank", "actual_blank"),
    )

    for gw in sorted(gw_records):
        rows = gw_records[gw] or []
        if not rows:
            continue
        gw_pairs = [(float(r["pred"]), float(r["actual"])) for r in rows]
        all_pairs.extend(gw_pairs)
        for r in rows:
            p_i = int(r.get("pos") or 0)
            if p_i in pos_pairs:
                pos_pairs[p_i].append((float(r["pred"]), float(r["actual"])))
            for pk, ak in cal_keys:
                if r.get(pk) is not None and r.get(ak) is not None:
                    pv = float(r[pk])
                    if pv > 1.0:
                        pv /= 100.0
                    cal_buckets[pk][0].append(pv)
                    cal_buckets[pk][1].append(1 if int(r[ak]) else 0)
        cap = compute_captain_regret(rows)
        cap["gw"] = gw
        cap_per_gw.append(cap)
        nd = compute_ndcg_at_k(gw_pairs, k=15)
        if nd is not None:
            ndcg_vals.append(nd)
        sp15 = compute_top_k_spearman(gw_pairs, k=15)
        if sp15 is not None:
            top15_sp_vals.append(sp15)

    regrets = [c["regret"] for c in cap_per_gw if c.get("regret") is not None]
    hits = [1.0 if c.get("hit_top3") else 0.0 for c in cap_per_gw if c.get("regret") is not None]
    return {
        "gws": len(cap_per_gw),
        "overall": _stats(all_pairs),
        "by_position": {label: _stats(pos_pairs[pos]) for pos, label in POS.items()},
        "captain_pick_regret": round(sum(regrets) / len(regrets), 2) if regrets else None,
        "captain_top3_rate": round(100.0 * sum(hits) / len(hits), 1) if hits else None,
        "captain_by_gw": cap_per_gw,
        "ndcg_at_15": round(sum(ndcg_vals) / len(ndcg_vals), 4) if ndcg_vals else None,
        "top15_spearman": round(sum(top15_sp_vals) / len(top15_sp_vals), 3) if top15_sp_vals else None,
        "calibration": {
            k: compute_calibration_ece(ps, acts)
            for k, (ps, acts) in cal_buckets.items()
            if ps
        },
    }


def fit_position_calibration(
    train_rows: list[tuple[float, float, int]],
    shrink_n: float = 120.0,
) -> dict[int, dict[str, Any]]:
    """Fit out-of-sample linear shrinkage calibration (slope, intercept) per position (1..4).

    Shrunk toward identity (slope=1.0, intercept=0.0) with weight w = n / (n + shrink_n),
    clamping slope to [0.75, 1.25] and intercept to [-0.8, 0.8].
    Returns {pos: {'slope': float, 'intercept': float, 'n': int}}.
    """
    by_pos: dict[int, list[tuple[float, float]]] = {p: [] for p in POS}
    for pred, actual, pos in train_rows:
        pi = int(pos)
        if pi in by_pos:
            by_pos[pi].append((float(pred), float(actual)))

    out: dict[int, dict[str, Any]] = {}
    for pos in POS:
        rows = by_pos[pos]
        n = len(rows)
        if n < 10:
            out[pos] = {"slope": 1.0, "intercept": 0.0, "n": n}
            continue
        mx = sum(p for p, _ in rows) / n
        my = sum(a for _, a in rows) / n
        var_x = sum((p - mx) ** 2 for p, _ in rows)
        if var_x < 1e-6:
            raw_slope = 1.0
            raw_intercept = my - mx
        else:
            cov_xy = sum((p - mx) * (a - my) for p, a in rows)
            raw_slope = cov_xy / var_x
            raw_intercept = my - raw_slope * mx
        w = n / (n + max(1.0, float(shrink_n)))
        slope = 1.0 + w * (raw_slope - 1.0)
        intercept = w * raw_intercept
        slope = min(1.25, max(0.75, slope))
        intercept = min(0.80, max(-0.80, intercept))
        out[pos] = {
            "slope": round(slope, 4),
            "intercept": round(intercept, 4),
            "n": n,
        }
    return out


def apply_position_calibration(
    xpts: float,
    pos: int,
    cal_map: dict[int, dict[str, float]] | None,
) -> float:
    """Apply position-specific linear calibration clamped to >= 0.0."""
    if not cal_map:
        return max(0.0, float(xpts))
    params = cal_map.get(int(pos))
    if not params:
        return max(0.0, float(xpts))
    slope = float(params.get("slope", 1.0))
    intercept = float(params.get("intercept", 0.0))
    return max(0.0, slope * float(xpts) + intercept)


def evaluate(
    snapshots: dict[int, dict[str, Any]],
    actual_by_gw: dict[int, dict[int, dict[str, int]]],
    elements_meta: dict[int, dict[str, Any]] | None = None,
    teams_meta: dict[int, dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """actual_by_gw: gw -> {player_id: {"points": int, "minutes": int}} for finished GWs.

    Players are scored if they played or either source expected >= 2 points, so the score
    is not inflated by hundreds of benchwarmers predicted 0 and scoring 0.
    """
    elements_meta = elements_meta or {}
    teams_meta = teams_meta or {}
    rows = []
    all_model: list[tuple[float, float]] = []
    all_fpl: list[tuple[float, float]] = []
    pos_model: dict[int, list[tuple[float, float]]] = {p: [] for p in POS}
    pos_fpl: dict[int, list[tuple[float, float]]] = {p: [] for p in POS}

    price_tiers = ["Budget (<£5.5m)", "Mid (£5.5–8.4m)", "Premium (≥£8.5m)"]
    minutes_tiers = ["0–44m", "45–74m", "75+m"]
    price_model: dict[str, list[tuple[float, float]]] = {t: [] for t in price_tiers}
    price_fpl: dict[str, list[tuple[float, float]]] = {t: [] for t in price_tiers}
    mins_model: dict[str, list[tuple[float, float]]] = {t: [] for t in minutes_tiers}
    mins_fpl: dict[str, list[tuple[float, float]]] = {t: [] for t in minutes_tiers}
    team_model: dict[int, list[tuple[float, float]]] = {}
    team_fpl: dict[int, list[tuple[float, float]]] = {}

    player_bias: dict[int, dict[str, Any]] = {}
    captain_rows: list[dict[str, Any]] = []
    gw_ndcg_vals: list[float] = []
    gw_sp15_vals: list[float] = []

    def _meta(pid: int, pr: dict[str, Any], key: str) -> Any:
        val = pr.get(key)
        if val is None:
            val = (elements_meta.get(pid) or {}).get(key)
        return val

    def _team_short(tid: Any) -> str:
        try:
            key: Any = int(tid)
        except (TypeError, ValueError):
            key = tid
        meta = teams_meta.get(key)
        if meta is None:
            meta = teams_meta.get(str(key))
        if isinstance(meta, dict) and meta.get("short_name"):
            return str(meta["short_name"])
        if isinstance(meta, str):
            return meta
        return str(tid)

    for gw in sorted(snapshots):
        actual = actual_by_gw.get(gw)
        if not actual:
            continue
        gm, gf = [], []
        candidates: list[dict[str, Any]] = []
        for pid_s, pr in snapshots[gw].get("players", {}).items():
            pid = int(pid_s)
            act = actual.get(pid)
            if act is None:
                continue
            model, fpl = float(pr.get("xpts") or 0), pr.get("ep_next")
            fpl = None if fpl is None else float(fpl)
            pts = act["points"]
            mins = int(act.get("minutes", 0) or 0)
            name = str(pr.get("web_name") or (elements_meta.get(pid) or {}).get("web_name") or pid)
            candidates.append({
                "id": pid, "name": name, "xpts": model, "ep_next": fpl, "points": pts,
            })
            if mins == 0 and model < 2 and (fpl or 0) < 2:
                continue
            pos = int(pr.get("pos") or 0)
            gm.append((model, pts))
            if pos in pos_model:
                pos_model[pos].append((model, pts))
            if fpl is not None:
                gf.append((fpl, pts))
                if pos in pos_fpl:
                    pos_fpl[pos].append((fpl, pts))

            tier = _price_tier(_meta(pid, pr, "now_cost"))
            if tier:
                price_model[tier].append((model, pts))
                if fpl is not None:
                    price_fpl[tier].append((fpl, pts))

            mtier = _minutes_tier(mins)
            mins_model[mtier].append((model, pts))
            if fpl is not None:
                mins_fpl[mtier].append((fpl, pts))

            tid = _meta(pid, pr, "team")
            if tid is not None:
                try:
                    tid_i = int(tid)
                except (TypeError, ValueError):
                    tid_i = None
                if tid_i is not None:
                    team_model.setdefault(tid_i, []).append((model, pts))
                    if fpl is not None:
                        team_fpl.setdefault(tid_i, []).append((fpl, pts))

            pb = player_bias.setdefault(pid, {"id": pid, "name": name, "preds": [], "actuals": []})
            pb["preds"].append(model)
            pb["actuals"].append(float(pts))
        all_model += gm
        all_fpl += gf
        rows.append({"gw": gw, "model": _stats(gm), "fpl": _stats(gf)})
        nd = compute_ndcg_at_k(gm, k=15)
        if nd is not None:
            gw_ndcg_vals.append(nd)
        sp15 = compute_top_k_spearman(gm, k=15)
        if sp15 is not None:
            gw_sp15_vals.append(sp15)

        if candidates:
            m_pick = max(candidates, key=lambda c: c["xpts"])
            fpl_cands = [c for c in candidates if c["ep_next"] is not None]
            f_pick = max(fpl_cands, key=lambda c: c["ep_next"]) if fpl_cands else None
            actual_top_id, actual_top_act = max(
                actual.items(), key=lambda kv: int(kv[1].get("points", 0) or 0)
            )
            cand_names = {c["id"]: c["name"] for c in candidates}
            actual_top_name = str(
                cand_names.get(actual_top_id)
                or (elements_meta.get(actual_top_id) or {}).get("web_name")
                or actual_top_id
            )
            actual_top_pts = int(actual_top_act.get("points", 0) or 0)
            top3 = sorted(candidates, key=lambda c: c["xpts"], reverse=True)[:3]
            top3_avg = round(sum(c["points"] for c in top3) / len(top3), 2) if top3 else None
            captain_rows.append({
                "gw": gw,
                "model_pick_id": m_pick["id"],
                "model_pick": m_pick["name"],
                "model_points": m_pick["points"],
                "fpl_pick_id": f_pick["id"] if f_pick else None,
                "fpl_pick": f_pick["name"] if f_pick else None,
                "fpl_points": f_pick["points"] if f_pick else None,
                "actual_top_id": actual_top_id,
                "actual_top": actual_top_name,
                "actual_top_points": actual_top_pts,
                "model_top3_avg": top3_avg,
                "model_returned_ge6": m_pick["points"] >= 6,
                "model_hit_top1": m_pick["id"] == actual_top_id,
                "fpl_hit_top1": bool(f_pick and f_pick["id"] == actual_top_id),
            })

    done_gws = [r["gw"] for r in rows]

    by_team: list[dict[str, Any]] = []
    for tid, mpairs in team_model.items():
        mstat = _stats(mpairs)
        if not mstat.get("n"):
            continue
        by_team.append({
            "team": _team_short(tid),
            "model": mstat,
            "fpl": _stats(team_fpl.get(tid, [])),
        })
    by_team.sort(key=lambda t: t["model"]["mae"] if t["model"]["mae"] is not None else float("inf"))

    if captain_rows:
        model_top1_avg = round(sum(r["model_points"] for r in captain_rows) / len(captain_rows), 2)
        fpl_pts = [r["fpl_points"] for r in captain_rows if r["fpl_points"] is not None]
        fpl_top1_avg = round(sum(fpl_pts) / len(fpl_pts), 2) if fpl_pts else None
        top3_vals = [r["model_top3_avg"] for r in captain_rows if r["model_top3_avg"] is not None]
        model_top3_avg = round(sum(top3_vals) / len(top3_vals), 2) if top3_vals else None
        ge6_pct = round(100.0 * sum(1 for r in captain_rows if r["model_returned_ge6"]) / len(captain_rows), 1)
    else:
        model_top1_avg = fpl_top1_avg = model_top3_avg = ge6_pct = None
    captain_accuracy = {
        "gws_evaluated": len(captain_rows),
        "model_top1_avg": model_top1_avg,
        "fpl_top1_avg": fpl_top1_avg,
        "model_top3_avg": model_top3_avg,
        "model_return_ge6_pct": ge6_pct,
        "rows": captain_rows,
    }

    min_gws = 2 if len(done_gws) >= 2 else 1
    bias_items: list[dict[str, Any]] = []
    for pb in player_bias.values():
        n_p = len(pb["preds"])
        if n_p < min_gws:
            continue
        avg_pred = round(sum(pb["preds"]) / n_p, 2)
        avg_actual = round(sum(pb["actuals"]) / n_p, 2)
        bias_items.append({
            "id": pb["id"],
            "name": pb["name"],
            "n": n_p,
            "avg_pred": avg_pred,
            "avg_actual": avg_actual,
            "mean_error": round(avg_pred - avg_actual, 2),
        })
    player_bias_analysis = {
        "top_overpredicted": sorted(bias_items, key=lambda b: b["mean_error"], reverse=True)[:8],
        "top_underpredicted": sorted(bias_items, key=lambda b: b["mean_error"])[:8],
        "min_gws": min_gws,
    }

    data_limitations_th = [
        f"ประเมินจาก snapshot ที่จบการแข่งขันแล้ว {len(done_gws)} GW (GW {', '.join(str(g) for g in done_gws) if done_gws else '-'}) เท่านั้น",
        f"ขนาดตัวอย่าง n={len(all_model)} คน-นัด ยังน้อย ตัวเลขจึงมีความผันผวนสูง",
        "snapshot ถูกบันทึกก่อน deadline จึงไม่รวมข่าวทีม/การเปลี่ยนแปลงตัวจริงช่วง late team news หลังเวลา snapshot",
        "น้ำหนักโมเดล production ไม่ถูกปรับอัตโนมัติจากผลนี้ ต้องตรวจสอบและอนุมัติแยกต่างหาก",
    ]

    bin_edges = [
        (0.0, 2.0, "0–2"),
        (2.0, 4.0, "2–4"),
        (4.0, 6.0, "4–6"),
        (6.0, 8.0, "6–8"),
        (8.0, 10.0, "8–10"),
        (10.0, 999.0, "10+"),
    ]
    calibration_bins: list[dict[str, Any]] = []
    for lo, hi, label in bin_edges:
        bucket = [
            (p, a)
            for p, a in all_model
            if (p >= lo and (p < hi if hi < 999.0 else True)) or (lo == 0.0 and p < 0.0)
        ]
        if not bucket:
            continue
        bn = len(bucket)
        pm = sum(p for p, _ in bucket) / bn
        am = sum(a for _, a in bucket) / bn
        calibration_bins.append({
            "lo": lo,
            "hi": hi,
            "label": label,
            "n": bn,
            "pred_mean": round(pm, 2),
            "actual_mean": round(am, 2),
            "bias": round(pm - am, 2),
        })
    cal_mae = (
        round(
            sum((b["n"] / len(all_model)) * abs(b["pred_mean"] - b["actual_mean"]) for b in calibration_bins),
            3,
        )
        if all_model and calibration_bins
        else None
    )
    cap_regrets = [r["actual_top_points"] - r["model_points"] for r in captain_rows]
    fpl_metrics = {
        "ndcg_at_15": round(sum(gw_ndcg_vals) / len(gw_ndcg_vals), 4) if gw_ndcg_vals else None,
        "top15_spearman": round(sum(gw_sp15_vals) / len(gw_sp15_vals), 3) if gw_sp15_vals else None,
        "captain_pick_regret": round(sum(cap_regrets) / len(cap_regrets), 2) if cap_regrets else None,
        "calibration_mae": cal_mae,
        "n_pairs": len(all_model),
    }

    return {
        "gws": [r["gw"] for r in rows],
        "overall": {"model": _stats(all_model), "fpl": _stats(all_fpl)},
        "by_gw": rows,
        "by_position": [
            {"pos": POS[p], "model": _stats(pos_model[p]), "fpl": _stats(pos_fpl[p])} for p in POS
        ],
        "by_price_tier": [
            {"tier": t, "model": _stats(price_model[t]), "fpl": _stats(price_fpl[t])} for t in price_tiers
        ],
        "by_team": by_team,
        "by_minutes_tier": [
            {"tier": t, "model": _stats(mins_model[t]), "fpl": _stats(mins_fpl[t])} for t in minutes_tiers
        ],
        "captain_accuracy": captain_accuracy,
        "player_bias_analysis": player_bias_analysis,
        "calibration_bins": calibration_bins,
        "fpl_metrics": fpl_metrics,
        "data_limitations_th": data_limitations_th,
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
            pairs.append((m, f, pts, int(pred.get("pos") or 0), str(pred.get("web_name") or pid)))
        if not pairs:
            skipped.append({"gw": gw, "reason": "no_pairs"})
            continue
        train = [g for g in history if results_at is None or
                 (stamp(results_at.get(g)) or float("inf")) < taken]
        if train:
            # Error sums are additive. Prefer the incumbent model on ties.
            best = min(range(20, -1, -1), key=lambda k: sum(history[g][k] for g in train))
            alpha = best / 20
            rows = [(m, f, alpha*m + (1-alpha)*f, pts, pos, name) for m, f, pts, pos, name in pairs]
            fold_fpl = {}
            for i, name_k in enumerate(("model", "fpl", "blend")):
                cap = compute_captain_regret([{"pred": r[i], "actual": r[3], "name": r[5]} for r in rows])
                p_pairs = [(r[i], r[3]) for r in rows]
                fold_fpl[name_k] = {
                    "captain_regret": cap["regret"],
                    "captain_pick_actual": cap["pick_actual"],
                    "captain_best_top10": cap["best_top10_actual"],
                    "captain_hit_top3": cap["hit_top3"],
                    "ndcg_at_15": compute_ndcg_at_k(p_pairs, k=15),
                    "top15_spearman": compute_top_k_spearman(p_pairs, k=15),
                }
            folds.append({"gw": gw, "train_gws": train, "alpha": alpha, **report(rows), "fpl_metrics": fold_fpl})
            scored.extend(rows)
        else:
            skipped.append({"gw": gw, "reason": "no_prior_results"})
        history[gw] = [sum(abs(k/20*m + (1-k/20)*f - pts) for m, f, pts, _, _ in pairs)
                       for k in range(21)]

    def _agg_fpl(name_k: str) -> dict[str, Any]:
        if not folds:
            return {"captain_pick_regret": None, "captain_top3_rate": None, "ndcg_at_15": None, "top15_spearman": None}
        regs = [fl["fpl_metrics"][name_k]["captain_regret"] for fl in folds if fl["fpl_metrics"][name_k]["captain_regret"] is not None]
        hits = [1.0 if fl["fpl_metrics"][name_k]["captain_hit_top3"] else 0.0 for fl in folds if fl["fpl_metrics"][name_k]["captain_regret"] is not None]
        ndcgs = [fl["fpl_metrics"][name_k]["ndcg_at_15"] for fl in folds if fl["fpl_metrics"][name_k]["ndcg_at_15"] is not None]
        sps = [fl["fpl_metrics"][name_k]["top15_spearman"] for fl in folds if fl["fpl_metrics"][name_k]["top15_spearman"] is not None]
        return {
            "captain_pick_regret": round(sum(regs) / len(regs), 2) if regs else None,
            "captain_top3_rate": round(100.0 * sum(hits) / len(hits), 1) if hits else None,
            "ndcg_at_15": round(sum(ndcgs) / len(ndcgs), 4) if ndcgs else None,
            "top15_spearman": round(sum(sps) / len(sps), 3) if sps else None,
        }

    return {
        "available": bool(scored), "by_gw": folds, "overall": report(scored),
        "by_position": {label: report([r for r in scored if r[4] == pos]) for pos, label in POS.items()},
        "fpl_metrics": {k: _agg_fpl(k) for k in ("model", "fpl", "blend")},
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
    xmins_pairs: list[tuple[float, int]] = []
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
        pred_xmins = proj[eid].get("xmins")
        if pred_xmins is None:
            pred_xmins = proj[eid].get("next_gw_xmins")
        if pred_xmins is not None:
            xmins_pairs.append((float(pred_xmins or 0.0), mins))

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
    if xmins_pairs:
        player_summary["xmins_n"] = len(xmins_pairs)
        player_summary["xmins_mae"] = round(sum(abs(p - a) for p, a in xmins_pairs) / len(xmins_pairs), 3)
        player_summary["xmins_bias"] = round(sum(p - a for p, a in xmins_pairs) / len(xmins_pairs), 3)
    else:
        player_summary["xmins_n"] = 0
        player_summary["xmins_mae"] = None
        player_summary["xmins_bias"] = None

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
