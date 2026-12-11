"""Fixtures, Premier League table and mini-league standings."""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from typing import Any

from fpl_engine.client import FPLAPIError, get_gw_context
from fpl_engine.model import get_fixture_matrix
from fpl_engine.rivals import analyze_rivals
from fpl_engine.valuation import get_available_chips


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

    def _fetch_league_page(self, league_id: int) -> tuple[dict[str, Any], list[dict[str, Any]]]:
        """(league info, first page of standings, max 25 rows)."""
        resp = self.client._get_session().get(
            f"https://fantasy.premierleague.com/api/leagues-classic/{league_id}/standings/",
            timeout=10,
        )
        if resp.status_code != 200:
            raise FPLAPIError(f"ไม่พบข้อมูลลีก #{league_id}", status_code=404)
        raw = resp.json()
        return raw.get("league", {}), raw.get("standings", {}).get("results", [])[:25]

    def get_league_standings(self, league_id: int) -> dict[str, Any]:
        league, results = self._fetch_league_page(league_id)

        def fetch_chips(entry_id: int) -> list[dict[str, Any]]:
            try:
                hist = self.client.get_entry_history(entry_id)
            except Exception:
                return []
            return [
                {"name": c.get("name", ""), "event": int(c.get("event", 0) or 0)}
                for c in (hist or {}).get("chips", []) or []
            ]

        # Captain for the current GW (one picks call per entry, run alongside the chip history calls)
        try:
            bootstrap = self.client.get_bootstrap()
            current_gw = int(get_gw_context(bootstrap)["current_gw"])
            names = {int(e["id"]): e.get("web_name", "") for e in bootstrap.get("elements", [])}
        except Exception:
            bootstrap, current_gw, names = None, 0, {}

        def fetch_captain(entry_id: int) -> dict[str, Any] | None:
            if not current_gw:
                return None
            try:
                data = self.client.get_entry_picks(entry_id, current_gw) or {}
            except Exception:
                return None
            picks = data.get("picks", []) or []
            cap = next((p for p in picks if p.get("is_captain")), None)
            vice = next((p for p in picks if p.get("is_vice_captain")), None)
            if not cap:
                return None
            return {
                "id": int(cap.get("element", 0) or 0),
                "name": names.get(int(cap.get("element", 0) or 0), ""),
                "mult": int(cap.get("multiplier", 2) or 2),
                "vice": names.get(int((vice or {}).get("element", 0) or 0), ""),
                "active_chip": data.get("active_chip"),
                "gw": current_gw,
            }

        entry_ids = [int(r.get("entry", 0) or 0) for r in results]
        with ThreadPoolExecutor(max_workers=8) as pool:
            chips_by_entry = dict(zip(entry_ids, pool.map(fetch_chips, entry_ids)))
            captain_by_entry = dict(zip(entry_ids, pool.map(fetch_captain, entry_ids)))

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
                    "captain": captain_by_entry.get(int(r.get("entry", 0) or 0)),
                }
                for r in results
            ],
        }

    def get_league_rivals(
        self, league_id: int, team_id: int, scope: str = "near", model_weights: dict[str, float] | None = None
    ) -> dict[str, Any]:
        """EO inside a mini-league and what it means for my next GW (see fpl_engine/rivals.py).

        scope: "near" = up to 5 places above and below me (top 10 if I'm not on the first page),
               "top"  = the top 10, "all" = the whole first page (max 25),
               "above" = everyone ranked above me on the first page (top 10 if I'm first or not on it).
        """
        league, results = self._fetch_league_page(league_id)
        bootstrap, _fixtures, gw_ctx, proj = self._load_projections(model_weights=model_weights)
        current_gw, next_gw = gw_ctx["current_gw"], gw_ctx["next_gw"]

        rows = [r for r in results if int(r.get("entry", 0) or 0)]
        my_idx = next((i for i, r in enumerate(rows) if int(r["entry"]) == team_id), None)
        if scope == "all":
            chosen = rows
        elif scope == "near" and my_idx is not None:
            chosen = rows[max(0, my_idx - 5): my_idx + 6]
        elif scope == "above" and my_idx:
            chosen = rows[:my_idx]
        else:
            scope = "top"
            chosen = rows[:10]
        chosen = [r for r in chosen if int(r["entry"]) != team_id]

        def picks_of(entry_id: int) -> dict[str, Any] | None:
            try:
                return self.client.get_entry_picks(entry_id, current_gw)
            except Exception:
                return None  # new or private team: skip it rather than fail the whole league

        my_data = self.client.get_entry_picks(team_id, current_gw)
        def chips_left(entry_id: int) -> list[str] | None:
            try:  # chips are extra info: any failure just hides them for that rival
                hist = self.client.get_entry_history(entry_id)
                chips = get_available_chips(bootstrap.get("chips", []), hist.get("chips", []), next_gw)
                return [str(c.get("short") or c["name"]) for c in chips if c.get("available")]
            except Exception:
                return None

        with ThreadPoolExecutor(max_workers=8) as pool:
            rival_data = list(pool.map(picks_of, [int(r["entry"]) for r in chosen]))
            rival_chips = list(pool.map(chips_left, [int(r["entry"]) for r in chosen]))

        rivals = [
            {
                "entry": int(r["entry"]),
                "entry_name": r.get("entry_name", ""),
                "player_name": r.get("player_name", ""),
                "rank": r.get("rank"),
                "total": r.get("total", 0),
                "picks": (d or {}).get("picks", []),
                "active_chip": (d or {}).get("active_chip"),
            }
            for r, d in zip(chosen, rival_data)
        ]
        players = proj["players"]
        xpts = {eid: float(p["gw_xpts"].get(next_gw, 0.0)) for eid, p in players.items()}
        meta = {
            eid: {"web_name": p["web_name"], "team_short": p["team_short"], "pos": p["pos"], "pos_name": p["pos_name"]}
            for eid, p in players.items()
        }
        my_row = rows[my_idx] if my_idx is not None else None
        analysis = analyze_rivals(my_data.get("picks", []), rivals, xpts, meta)
        chips_by_entry = {int(r["entry"]): c for r, c in zip(chosen, rival_chips)}
        my_total = int(my_row.get("total") or 0) if my_row else None
        gws_left = max(0, 38 - current_gw)
        for h in analysis["head_to_head"]:
            h["chips_left"] = chips_by_entry.get(int(h["entry"]))
            # positive = I'm ahead; per_gw = points per remaining GW needed to close it
            if my_total is not None:
                gap = my_total - int(h.get("total") or 0)
                h["gap"] = gap
                h["gap_per_gw"] = round(abs(gap) / gws_left, 1) if gws_left else None
        return {
            "league_id": league_id,
            "league_name": league.get("name", f"League #{league_id}"),
            "team_id": team_id,
            "scope": scope,
            "in_league_page": my_idx is not None,
            "my_rank": my_row.get("rank") if my_row else None,
            "my_total": my_row.get("total") if my_row else None,
            "picks_gw": current_gw,
            "next_gw": next_gw,
            "my_active_chip": my_data.get("active_chip"),
            "skipped": sum(1 for r in rivals if not r["picks"]),
            "gws_left": gws_left,
            **analysis,
        }
