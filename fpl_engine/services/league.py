"""Fixtures, Premier League table and mini-league standings."""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from typing import Any

from fpl_engine.client import FPLAPIError, get_gw_context
from fpl_engine.model import get_fixture_matrix


class LeagueMixin:
    def get_fixtures_data(self, horizon: int = 6) -> dict[str, Any]:
        bootstrap = self.client.get_bootstrap()
        fixtures = self.client.get_fixtures()
        ffs_news = self.client.get_ffs_team_news()
        gw_ctx = get_gw_context(bootstrap)
        matrix = get_fixture_matrix(bootstrap, fixtures, gw_ctx["next_gw"], horizon=horizon)
        matrix["gw_ctx"] = gw_ctx
        return matrix

    def get_standings_data(self) -> dict[str, Any]:
        bootstrap = self.client.get_bootstrap()
        fixtures = self.client.get_fixtures()
        gw_ctx = get_gw_context(bootstrap)
        teams_by_id = {int(t["id"]): t for t in bootstrap.get("teams", [])}

        # Aggregate team xG and xGA from bootstrap elements
        team_xg: dict[int, float] = {tid: 0.0 for tid in teams_by_id}
        team_xga_samples: dict[int, list[float]] = {tid: [] for tid in teams_by_id}
        for el in bootstrap.get("elements", []):
            tid = int(el.get("team", 0))
            if tid in team_xg:
                team_xg[tid] += float(el.get("expected_goals", 0) or 0)
                mins = int(el.get("minutes", 0) or 0)
                if mins >= 270:
                    xga = float(el.get("expected_goals_conceded", 0) or 0)
                    team_xga_samples[tid].append(xga * (90.0 * max(1, mins / 90.0) / mins))

        def build_table(mode: str) -> list[dict[str, Any]]:
            stats: dict[int, dict[str, Any]] = {}
            for tid, t in teams_by_id.items():
                stats[tid] = {
                    "team_id": tid,
                    "team_short": t.get("short_name", ""),
                    "team_name": t.get("name", ""),
                    "p": 0, "w": 0, "d": 0, "l": 0,
                    "gf": 0, "ga": 0, "gd": 0, "pts": 0,
                    "cs": 0, "wdl5": [],
                }
            for fx in sorted(fixtures, key=lambda x: (int(x.get("event") or 0), str(x.get("kickoff_time") or ""))):
                if not fx.get("finished"):
                    continue
                th, ta = int(fx["team_h"]), int(fx["team_a"])
                sh, sa = fx.get("team_h_score"), fx.get("team_a_score")
                if sh is None or sa is None:
                    continue
                sh, sa = int(sh), int(sa)
                if mode in ("all", "home") and th in stats:
                    s = stats[th]
                    s["p"] += 1; s["gf"] += sh; s["ga"] += sa
                    if sa == 0: s["cs"] += 1
                    if sh > sa: s["w"] += 1; s["pts"] += 3; s["wdl5"].append("W")
                    elif sh == sa: s["d"] += 1; s["pts"] += 1; s["wdl5"].append("D")
                    else: s["l"] += 1; s["wdl5"].append("L")
                if mode in ("all", "away") and ta in stats:
                    s = stats[ta]
                    s["p"] += 1; s["gf"] += sa; s["ga"] += sh
                    if sh == 0: s["cs"] += 1
                    if sa > sh: s["w"] += 1; s["pts"] += 3; s["wdl5"].append("W")
                    elif sa == sh: s["d"] += 1; s["pts"] += 1; s["wdl5"].append("D")
                    else: s["l"] += 1; s["wdl5"].append("L")

            total_p_all: dict[int, int] = {}
            for fx in fixtures:
                if fx.get("finished"):
                    total_p_all[int(fx["team_h"])] = total_p_all.get(int(fx["team_h"]), 0) + 1
                    total_p_all[int(fx["team_a"])] = total_p_all.get(int(fx["team_a"]), 0) + 1

            rows = []
            for tid, s in stats.items():
                s["gd"] = s["gf"] - s["ga"]
                all_p = max(1, total_p_all.get(tid, s["p"] or 1))
                ratio = (s["p"] / all_p) if mode != "all" else 1.0
                xg_val = round(team_xg.get(tid, 0.0) * ratio, 2)
                xga_list = team_xga_samples.get(tid, [])
                xga_base = max(xga_list) if xga_list else 0.0
                xga_val = round(xga_base * ratio, 2)
                s["xg"] = xg_val
                s["xga"] = xga_val
                s["xgd"] = round(xg_val - xga_val, 2)
                s["wdl5"] = s["wdl5"][-5:]
                rows.append(s)

            rows.sort(key=lambda r: (-r["pts"], -r["gd"], -r["gf"], r["team_name"]))
            for idx, r in enumerate(rows, 1):
                r["rank"] = idx
            return rows

        return {
            "gw_ctx": gw_ctx,
            "all": build_table("all"),
            "home": build_table("home"),
            "away": build_table("away"),
        }

    def get_league_standings(self, league_id: int) -> dict[str, Any]:
        resp = self.client._get_session().get(
            f"https://fantasy.premierleague.com/api/leagues-classic/{league_id}/standings/",
            timeout=10,
        )
        if resp.status_code != 200:
            raise FPLAPIError(f"ไม่พบข้อมูลลีก #{league_id}", status_code=404)
        raw = resp.json()
        league = raw.get("league", {})
        results = raw.get("standings", {}).get("results", [])[:25]

        def fetch_chips(entry_id: int) -> list[dict[str, Any]]:
            try:
                hist = self.client.get_entry_history(entry_id)
            except Exception:
                return []
            return [
                {"name": c.get("name", ""), "event": int(c.get("event", 0) or 0)}
                for c in (hist or {}).get("chips", []) or []
            ]

        entry_ids = [int(r.get("entry", 0) or 0) for r in results]
        with ThreadPoolExecutor(max_workers=8) as pool:
            chips_by_entry = dict(zip(entry_ids, pool.map(fetch_chips, entry_ids)))

        return {
            "league_id": league_id,
            "league_name": league.get("name", f"League #{league_id}"),
            "standings": [
                {
                    "rank": r.get("rank"),
                    "last_rank": r.get("last_rank"),
                    "entry": r.get("entry"),
                    "entry_name": r.get("entry_name", ""),
                    "player_name": r.get("player_name", ""),
                    "event_total": r.get("event_total", 0),
                    "total": r.get("total", 0),
                    "chips_history": chips_by_entry.get(int(r.get("entry", 0) or 0), []),
                }
                for r in results
            ],
        }
