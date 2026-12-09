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
