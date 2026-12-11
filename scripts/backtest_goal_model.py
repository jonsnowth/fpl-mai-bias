"""Walk-forward backtest of the pre-match goal model on this season's finished fixtures.

For every finished GW g, team strength is rebuilt only from fixtures and player xG before g,
ClubElo is taken from the day before the GW starts, and the Dixon-Coles log-likelihood of the
real scorelines is scored. Then rho, the source weights (FPL / ClubElo / prior), the shrink to the
league average and the time-decay xi are tuned on that likelihood.

Usage: python scripts/backtest_goal_model.py [cache_dir]
"""

from __future__ import annotations

import csv
import io
import itertools
import json
import math
import sys
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta
from pathlib import Path

import requests

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from fpl_engine import model  # noqa: E402

CACHE = Path(sys.argv[1] if len(sys.argv) > 1 else ".bt_cache")
CACHE.mkdir(parents=True, exist_ok=True)
S = requests.Session()
S.headers["User-Agent"] = "Mozilla/5.0"


def cached(name: str, url: str, kind: str = "json"):
    f = CACHE / name
    if f.exists():
        t = f.read_text(encoding="utf-8")
    else:
        for attempt in range(5):
            try:
                r = S.get(url, timeout=8)
                r.raise_for_status()
                break
            except requests.RequestException:
                if attempt == 1:
                    raise
                import time

                time.sleep(3 * (attempt + 1))
        t = r.text
        f.write_text(t, encoding="utf-8")
    return json.loads(t) if kind == "json" else t


boot = cached("bootstrap.json", "https://fantasy.premierleague.com/api/bootstrap-static/")
fixtures = cached("fixtures.json", "https://fantasy.premierleague.com/api/fixtures/")
players = [e for e in boot["elements"] if int(e.get("minutes") or 0) > 0]


def hist(e):
    return e["id"], cached(f"el_{e['id']}.json", f"https://fantasy.premierleague.com/api/element-summary/{e['id']}/")["history"]


with ThreadPoolExecutor(8) as ex:
    histories = dict(ex.map(hist, players))


ELO_MISSING: list[str] = []
USE_ELO = False  # ClubElo dropped from the live model; set True to re-evaluate it


def elo_on(day: str) -> dict[str, float]:
    if not USE_ELO:
        return {}
    if day in ELO_MISSING:
        return {}
    try:
        t = cached(f"elo_{day}.csv", f"http://api.clubelo.com/{day}", "text")
    except requests.RequestException:
        ELO_MISSING.append(day)  # ClubElo down: the model falls back to the FPL estimate for that source
        return {}
    out = {}
    for row in csv.DictReader(io.StringIO(t)):
        if row.get("Country") == "ENG" and row.get("Elo"):
            out[row["Club"].strip().lower()] = float(row["Elo"])
    return out


def ko(f):
    return datetime.fromisoformat(f["kickoff_time"].replace("Z", "+00:00"))


done = [f for f in fixtures if f.get("finished") and f.get("team_h_score") is not None and f.get("event")]
gws = sorted({int(f["event"]) for f in done})
TEST_FROM = 4  # need a few GWs of history before predictions mean anything


def snapshot(g: int):
    """bootstrap + fixtures as they looked before GW g kicked off."""
    els = []
    for e in boot["elements"]:
        h = [r for r in histories.get(e["id"], []) if int(r["round"]) < g]
        e2 = dict(e)
        e2["minutes"] = sum(int(r["minutes"]) for r in h)
        e2["expected_goals"] = sum(float(r["expected_goals"]) for r in h)
        e2["expected_goals_conceded"] = sum(float(r["expected_goals_conceded"]) for r in h)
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
    return b, fx


# Per test fixture: the three source estimates (each weight vector = unit) and league avgs, per xi
def components(xi: float):
    model.DC_TIME_DECAY_XI = xi
    rows = []
    for g in gws:
        if g < TEST_FROM:
            continue
        gfx = [f for f in done if int(f["event"]) == g]
        start = min(ko(f) for f in gfx) - timedelta(days=1)
        elo = elo_on(start.strftime("%Y-%m-%d"))
        b, fx = snapshot(g)
        ratings = model.compute_team_ratings(b, fx)
        parts = []
        for wv in ((1, 0, 0), (0, 1, 0), (0, 0, 1)):
            idx = model.index_fixtures_by_team_gw(fx, ratings, clubelo_map=elo, source_weights=wv, prior_shrink=0.0, rho=0.0)
            parts.append({(f["fixture_id"]): f for t in idx.values() for f in t.get(g, []) if f["is_home"]})
        for f in gfx:
            r = ratings[int(f["team_h"])]
            rows.append({
                "gw": g,
                "gh": int(f["team_h_score"]), "ga": int(f["team_a_score"]),
                "lh": [p[f["id"]]["exp_goals_for"] for p in parts],
                "la": [p[f["id"]]["exp_goals_against"] for p in parts],
                "avg_h": r["league_h_avg"], "avg_a": r["league_a_avg"],
            })
    return rows


def predict(r, w, shrink):
    lh = sum(wi * x for wi, x in zip(w, r["lh"]))
    la = sum(wi * x for wi, x in zip(w, r["la"]))
    lh = model._clamp((1 - shrink) * lh + shrink * r["avg_h"], 0.2, 4.8)
    la = model._clamp((1 - shrink) * la + shrink * r["avg_a"], 0.2, 4.8)
    return lh, la


def loglik(rows, w, shrink, rho):
    ll = 0.0
    for r in rows:
        lh, la = predict(r, w, shrink)
        m = model.dixon_coles_matrix(lh, la, rho)
        x, y = min(r["gh"], 8), min(r["ga"], 8)
        ll += math.log(max(1e-12, m[x][y]))
    return ll


def metrics(rows, w, shrink, rho):
    """mean log-loss of exact score, Brier of 1X2, Brier of home+away clean sheet."""
    ll = br = cs = 0.0
    for r in rows:
        lh, la = predict(r, w, shrink)
        s = model.dixon_coles_summary(lh, la, rho)
        m = model.dixon_coles_matrix(lh, la, rho)
        ll -= math.log(max(1e-12, m[min(r["gh"], 8)][min(r["ga"], 8)]))
        o = (1, 0, 0) if r["gh"] > r["ga"] else (0, 1, 0) if r["gh"] == r["ga"] else (0, 0, 1)
        br += sum((p - q) ** 2 for p, q in zip((s["home_win"], s["draw"], s["away_win"]), o))
        cs += (s["home_cs"] - (r["ga"] == 0)) ** 2 + (s["away_cs"] - (r["gh"] == 0)) ** 2
    n = len(rows)
    return {"logloss": round(ll / n, 4), "brier_1x2": round(br / n, 4), "brier_cs": round(cs / (2 * n), 4)}


RHOS = [round(-0.15 + 0.01 * i, 2) for i in range(16)]
WEIGHTS = (
    [(a / 10, b / 10, round(1 - a / 10 - b / 10, 1)) for a in range(11) for b in range(11 - a)]
    if USE_ELO
    else [(a / 20, 0.0, round(1 - a / 20, 2)) for a in range(21)]
)
SHRINKS = [0.0, 0.1, 0.2, 0.25, 0.3, 0.4]
XIS = [0.0, 0.002, 0.004, 0.006, 0.01]

LIVE_XI = model.DC_TIME_DECAY_XI
LIVE = {"weights": model.GOAL_SOURCE_WEIGHTS, "shrink": model.GOAL_PRIOR_SHRINK, "rho": model.DC_RHO, "xi": LIVE_XI}
results = {}
best = None
for xi in XIS:
    rows = components(xi)
    cur = {"w": model.GOAL_SOURCE_WEIGHTS, "shrink": model.GOAL_PRIOR_SHRINK, "rho": model.DC_RHO}
    # coordinate search: weights x shrink at rho=-0.06, then rho, then weights again
    rho = -0.06
    for _ in range(2):
        w, sh = max(itertools.product(WEIGHTS, SHRINKS), key=lambda ws: loglik(rows, ws[0], ws[1], rho))
        rho = max(RHOS, key=lambda rr: loglik(rows, w, sh, rr))
    ll = loglik(rows, w, sh, rho)
    results[xi] = {"w": w, "shrink": sh, "rho": rho, "ll": ll, "n": len(rows),
                   "fit": metrics(rows, w, sh, rho),
                   "current": metrics(rows, cur["w"], cur["shrink"], cur["rho"]) if xi == LIVE_XI else None,
                   "poisson_current": metrics(rows, cur["w"], cur["shrink"], 0.0) if xi == LIVE_XI else None}
    print(xi, results[xi])
    if best is None or ll > best[1]["ll"]:
        best = (xi, results[xi])

# per-source alone (at best xi) so the user sees which source is most accurate on its own
xi, b = best
rows = components(xi)
solo = {name: metrics(rows, w, b["shrink"], b["rho"]) for name, w in
        (("FPL only", (1, 0, 0)), ("ClubElo only", (0, 1, 0)), ("Prior only", (0, 0, 1)))}
# rho profile at best weights
prof = {rr: round(-loglik(rows, b["w"], b["shrink"], rr) / len(rows), 5) for rr in RHOS + [0.0]}
live = results[LIVE_XI]
out = {"updated_at": datetime.utcnow().strftime("%Y-%m-%dT%H:%M:%SZ"), "matches": b["n"],
       "gws": [g for g in gws if g >= TEST_FROM], "live_params": LIVE, "live_metrics": live["current"],
       "live_poisson_metrics": live["poisson_current"],
       "best_params": {"weights": b["w"], "shrink": b["shrink"], "rho": b["rho"], "xi": xi}, "best_metrics": b["fit"],
       "elo_missing_days": sorted(set(ELO_MISSING)), "best_xi": xi, "best": b, "solo": solo, "rho_profile_logloss": prof, "all": {str(k): v for k, v in results.items()}}
(CACHE / "result.json").write_text(json.dumps(out, indent=1), encoding="utf-8")
OUT = Path(sys.argv[2]) if len(sys.argv) > 2 else None
if OUT:
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(out, indent=1), encoding="utf-8")
    gain = round(out["live_metrics"]["logloss"] - out["best_metrics"]["logloss"], 4)
    md = [
        f"## Goal model backtest ({out['matches']} matches, GW{out['gws'][0]}-{out['gws'][-1]})",
        "| | weights FPL/Elo/Prior | shrink | rho | xi | logloss | Brier 1X2 | Brier CS |",
        "|---|---|---|---|---|---|---|---|",
        f"| live | {LIVE['weights']} | {LIVE['shrink']} | {LIVE['rho']} | {LIVE['xi']} | {out['live_metrics']['logloss']} | {out['live_metrics']['brier_1x2']} | {out['live_metrics']['brier_cs']} |",
        f"| best | {tuple(b['w'])} | {b['shrink']} | {b['rho']} | {xi} | {b['fit']['logloss']} | {b['fit']['brier_1x2']} | {b['fit']['brier_cs']} |",
        f"| Poisson (live, rho 0) | | | 0 | | {out['live_poisson_metrics']['logloss']} | {out['live_poisson_metrics']['brier_1x2']} | {out['live_poisson_metrics']['brier_cs']} |",
        "",
        f"Log-loss gain if switched to best: **{gain}** " + ("(worth reviewing)" if gain >= 0.005 else "(noise level, keep live)"),
    ]
    Path(OUT.with_suffix(".md")).write_text("\n".join(md) + "\n", encoding="utf-8")
print("ClubElo missing for", len(set(ELO_MISSING)), "GW dates")
print(json.dumps({"best_xi": xi, "best": b, "solo": solo}, indent=1))
