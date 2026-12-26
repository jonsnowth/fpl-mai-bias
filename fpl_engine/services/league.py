"""Fixtures, Premier League table and mini-league standings."""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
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
        market_odds = self.client.get_market_odds_epl()
        matrix = get_fixture_matrix(bootstrap, fixtures, gw_ctx["next_gw"], horizon=horizon, market_odds=market_odds)
        matrix["gw_ctx"] = gw_ctx
        return matrix

    def get_standings_data(
        self,
        from_gw: int | None = None,
        to_gw: int | None = None,
    ) -> dict[str, Any]:
        bootstrap = self.client.get_bootstrap()
        fixtures = self.client.get_fixtures()
        gw_ctx = get_gw_context(bootstrap)
        teams_by_id = {int(t["id"]): t for t in bootstrap.get("teams", [])}

        def _fx_done(fx: dict[str, Any]) -> bool:
            return bool(fx.get("finished") or fx.get("finished_provisional"))

        finished_gws = [int(fx.get("event") or 0) for fx in fixtures if _fx_done(fx) and fx.get("event")]
        max_gw = max(finished_gws) if finished_gws else max(1, int(gw_ctx.get("current_gw") or 1))
        is_filtered = from_gw is not None or to_gw is not None
        if is_filtered:
            g_from = max(1, min(38, int(from_gw if from_gw is not None else 1)))
            g_to = max(1, min(38, int(to_gw if to_gw is not None else max_gw)))
            if g_from > g_to:
                g_from, g_to = g_to, g_from
        else:
            g_from, g_to = 1, max_gw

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
                if not _fx_done(fx):
                    continue
                if is_filtered:
                    ev = int(fx.get("event") or 0)
                    if not (g_from <= ev <= g_to):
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
                ratio = (s["p"] / all_p) if (mode != "all" or is_filtered) else 1.0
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
            "max_gw": max_gw,
            "from_gw": g_from,
            "to_gw": g_to,
            "is_filtered": is_filtered,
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

        def fetch_hist_info(entry_id: int) -> tuple[list[dict[str, Any]], int | None]:
            try:
                hist = self.client.get_entry_history(entry_id)
            except Exception:
                return [], None
            chips = [
                {"name": c.get("name", ""), "event": int(c.get("event", 0) or 0)}
                for c in (hist or {}).get("chips", []) or []
            ]
            current_rows = (hist or {}).get("current", []) or []
            or_val = None
            for ev in reversed(current_rows):
                if ev.get("overall_rank"):
                    or_val = int(ev["overall_rank"])
                    break
            return chips, or_val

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
            hist_info_by_entry = dict(zip(entry_ids, pool.map(fetch_hist_info, entry_ids)))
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
                    "club_badge_src": r.get("club_badge_src") or None,
                    "overall_rank": hist_info_by_entry.get(int(r.get("entry", 0) or 0), ([], None))[1],
                    "event_total": r.get("event_total", 0),
                    "total": r.get("total", 0),
                    "chips_history": hist_info_by_entry.get(int(r.get("entry", 0) or 0), ([], None))[0],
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
                "club_badge_src": r.get("club_badge_src") or None,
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
        live_points_map: dict[int, int] | None = None
        try:
            live_raw = self.client.get_event_live(current_gw, finished=False)
            if isinstance(live_raw, dict) and live_raw.get("elements"):
                live_points_map = {
                    int(el["id"]): int((el.get("stats") or {}).get("total_points", 0) or 0)
                    for el in live_raw["elements"]
                }
        except Exception:
            live_points_map = None
        analysis = analyze_rivals(my_data.get("picks", []), rivals, xpts, meta, live_points=live_points_map)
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

    def get_league_prize_history(
        self, league_id: int, prizes: tuple[int, int, int] = (60, 40, 20)
    ) -> dict[str, Any]:
        """GW-by-GW Top 1-3 prize history & cumulative leaderboard for a mini-league."""
        league, results = self._fetch_league_page(league_id)
        bootstrap = self.client.get_bootstrap()
        events = bootstrap.get("events", []) or []
        finished_gws = sorted(
            int(e["id"])
            for e in events
            if e.get("id") and (e.get("finished") or e.get("data_checked"))
        )
        current_gw = next(
            (int(e["id"]) for e in events if e.get("is_current")),
            finished_gws[-1] if finished_gws else 0,
        )
        in_progress_gw = current_gw if (current_gw and current_gw not in finished_gws) else None

        members = [r for r in results if int(r.get("entry", 0) or 0)]
        entry_ids = [int(r["entry"]) for r in members]

        def fetch_hist(entry_id: int) -> dict[str, Any]:
            try:
                return self.client.get_entry_history(entry_id) or {}
            except Exception:
                return {}

        with ThreadPoolExecutor(max_workers=8) as pool:
            histories = dict(zip(entry_ids, pool.map(fetch_hist, entry_ids)))

        member_meta: dict[int, dict[str, Any]] = {}
        gw_scores_by_entry: dict[int, dict[int, dict[str, Any]]] = {}
        for r in members:
            eid = int(r["entry"])
            hist = histories.get(eid, {})
            chip_map = {
                int(c["event"]): str(c.get("name") or "")
                for c in (hist.get("chips", []) or [])
                if c.get("event")
            }
            ev_map: dict[int, dict[str, Any]] = {}
            for ev in hist.get("current", []) or []:
                gw = int(ev.get("event", 0) or 0)
                if not gw:
                    continue
                gross = int(ev.get("points", 0) or 0)
                hit = int(ev.get("event_transfers_cost", 0) or 0)
                ev_map[gw] = {
                    "gw": gw,
                    "gross_points": gross,
                    "hit": hit,
                    "net_points": gross,
                    "chip": chip_map.get(gw),
                }
            gw_scores_by_entry[eid] = ev_map
            current_rows = hist.get("current", []) or []
            or_val = None
            for ev in reversed(current_rows):
                if ev.get("overall_rank"):
                    or_val = int(ev["overall_rank"])
                    break
            member_meta[eid] = {
                "entry": eid,
                "entry_name": r.get("entry_name", ""),
                "player_name": r.get("player_name", ""),
                "club_badge_src": r.get("club_badge_src") or None,
                "overall_rank": or_val,
                "rank": int(r.get("rank") or 0),
                "last_rank": int(r.get("last_rank") or 0),
                "event_total": int(r.get("event_total") or 0),
                "total": int(r.get("total") or 0),
                "total_prize": 0,
                "wins_1st": 0,
                "wins_2nd": 0,
                "wins_3rd": 0,
                "podiums": 0,
                "best_gw_pts": None,
                "best_gw": None,
                "gws_played": 0,
                "total_net_sum": 0,
            }

        gw_history: list[dict[str, Any]] = []
        total_payout_all = 0

        for gw in finished_gws:
            rows_gw: list[dict[str, Any]] = []
            for eid in entry_ids:
                sc = gw_scores_by_entry.get(eid, {}).get(gw)
                if not sc:
                    continue
                m = member_meta[eid]
                net_pts = sc["net_points"]
                m["gws_played"] += 1
                m["total_net_sum"] += net_pts
                if m["best_gw_pts"] is None or net_pts > m["best_gw_pts"]:
                    m["best_gw_pts"] = net_pts
                    m["best_gw"] = gw
                rows_gw.append({
                    "entry": eid,
                    "entry_name": m["entry_name"],
                    "player_name": m["player_name"],
                    "net_points": net_pts,
                    "gross_points": sc["gross_points"],
                    "hit": sc["hit"],
                    "chip": sc["chip"],
                })

            if not rows_gw:
                continue

            rows_gw.sort(key=lambda x: (-x["net_points"], -x["gross_points"], x["entry_name"].lower()))

            podium: list[dict[str, Any]] = []
            gw_payout = 0
            idx = 0
            n_rows = len(rows_gw)
            while idx < n_rows:
                net_val = rows_gw[idx]["net_points"]
                end = idx + 1
                while end < n_rows and rows_gw[end]["net_points"] == net_val:
                    end += 1
                k = end - idx
                pool = sum(prizes[p] for p in range(idx, min(idx + k, len(prizes))))
                share: int | float = 0
                if pool > 0:
                    share = pool // k if pool % k == 0 else round(pool / k, 2)
                place = idx + 1
                tied = k > 1
                for j in range(idx, end):
                    row = rows_gw[j]
                    row["place"] = place
                    row["tied"] = tied
                    row["prize"] = share
                    if share > 0:
                        m = member_meta[row["entry"]]
                        m["total_prize"] = round(m["total_prize"] + share, 2)
                        if isinstance(m["total_prize"], float) and m["total_prize"].is_integer():
                            m["total_prize"] = int(m["total_prize"])
                        m["podiums"] += 1
                        if place == 1:
                            m["wins_1st"] += 1
                        elif place == 2:
                            m["wins_2nd"] += 1
                        elif place == 3:
                            m["wins_3rd"] += 1
                        gw_payout += share
                        podium.append(dict(row))
                idx = end

            if isinstance(gw_payout, float) and gw_payout.is_integer():
                gw_payout = int(gw_payout)
            else:
                gw_payout = round(gw_payout, 2)
            total_payout_all += gw_payout

            gw_history.append({
                "gw": gw,
                "total_payout": gw_payout,
                "podium": podium,
                "all_scores": rows_gw,
            })

        gw_history.sort(key=lambda x: -x["gw"])

        standings = sorted(member_meta.values(), key=lambda m: (m["rank"] or 9999, -m["total"]))
        prize_leaderboard = sorted(
            member_meta.values(),
            key=lambda m: (-m["total_prize"], -m["wins_1st"], -m["wins_2nd"], -m["wins_3rd"], -m["total"]),
        )

        if isinstance(total_payout_all, float) and total_payout_all.is_integer():
            total_payout_all = int(total_payout_all)
        else:
            total_payout_all = round(total_payout_all, 2)

        top_earner = prize_leaderboard[0] if prize_leaderboard else None
        leader = standings[0] if standings else None

        live_gw: dict[str, Any] | None = None
        if in_progress_gw:
            live_pts: dict[int, int] = {}
            live_mins: dict[int, int] = {}
            try:
                ev_live = self.client.get_event_live(in_progress_gw) or {}
                for el in ev_live.get("elements", []) or []:
                    eid_el = int(el.get("id", 0) or 0)
                    st = el.get("stats") or {}
                    live_pts[eid_el] = int(st.get("total_points", 0) or 0)
                    live_mins[eid_el] = int(st.get("minutes", 0) or 0)
            except Exception:
                pass

            el_name = {int(el["id"]): str(el.get("web_name") or "") for el in (bootstrap.get("elements") or []) if el.get("id")}
            el_pos = {int(el["id"]): int(el.get("element_type") or 0) for el in (bootstrap.get("elements") or []) if el.get("id")}
            el_team = {int(el["id"]): int(el.get("team") or 0) for el in (bootstrap.get("elements") or []) if el.get("id")}
            unfinished_teams: set[int] = set()
            try:
                for fx in (self.client.get_fixtures() or []):
                    if fx.get("event") == in_progress_gw and not (fx.get("finished") or fx.get("finished_provisional")):
                        if fx.get("team_h"):
                            unfinished_teams.add(int(fx["team_h"]))
                        if fx.get("team_a"):
                            unfinished_teams.add(int(fx["team_a"]))
            except Exception:
                pass

            def fetch_picks(entry_id: int) -> dict[str, Any]:
                try:
                    return self.client.get_entry_picks(entry_id, in_progress_gw) or {}
                except Exception:
                    return {}

            with ThreadPoolExecutor(max_workers=8) as pool:
                picks_by_entry = dict(zip(entry_ids, pool.map(fetch_picks, entry_ids)))

            live_rows: list[dict[str, Any]] = []
            for eid in entry_ids:
                m = member_meta[eid]
                pdata = picks_by_entry.get(eid) or {}
                picks = sorted(pdata.get("picks") or [], key=lambda x: int(x.get("position", 0) or 0))
                active_chip = pdata.get("active_chip")
                if picks and live_pts:
                    pts_sum = 0
                    played = 0
                    starters = 0
                    cap_name = ""
                    cap_pick = None
                    vc_pick = None
                    starters_list: list[dict[str, Any]] = []
                    bench_list: list[dict[str, Any]] = []
                    pos_counts = {1: 0, 2: 0, 3: 0, 4: 0}
                    for p in picks:
                        pid = int(p.get("element", 0) or 0)
                        mult = int(p.get("multiplier", 0) or 0)
                        pos = el_pos.get(pid, 0)
                        if mult > 0:
                            starters += 1
                            pts_sum += live_pts.get(pid, 0) * mult
                            if live_mins.get(pid, 0) > 0:
                                played += 1
                            pos_counts[pos] = pos_counts.get(pos, 0) + 1
                            starters_list.append(p)
                        else:
                            bench_list.append(p)
                        if p.get("is_captain"):
                            cap_name = el_name.get(pid, "")
                            cap_pick = p
                        if p.get("is_vice_captain"):
                            vc_pick = p

                    # FPL-compliant live auto-sub (skipped on Bench Boost)
                    auto_subs: list[dict[str, Any]] = []
                    if active_chip != "bboost" and starters_list and bench_list:
                        used_bench: set[int] = set()
                        for st_p in starters_list:
                            st_id = int(st_p.get("element", 0) or 0)
                            st_pos = el_pos.get(st_id, 0)
                            st_team = el_team.get(st_id, 0)
                            if live_mins.get(st_id, 0) == 0 and st_team and st_team not in unfinished_teams:
                                for b_p in bench_list:
                                    b_id = int(b_p.get("element", 0) or 0)
                                    b_pos = el_pos.get(b_id, 0)
                                    if b_id in used_bench or live_mins.get(b_id, 0) <= 0:
                                        continue
                                    if (st_pos == 1) != (b_pos == 1):
                                        continue
                                    nc = dict(pos_counts)
                                    nc[st_pos] = nc.get(st_pos, 0) - 1
                                    nc[b_pos] = nc.get(b_pos, 0) + 1
                                    if nc.get(1, 0) == 1 and nc.get(2, 0) >= 3 and nc.get(3, 0) >= 2 and nc.get(4, 0) >= 1:
                                        pos_counts = nc
                                        used_bench.add(b_id)
                                        b_pts = live_pts.get(b_id, 0)
                                        pts_sum += b_pts
                                        played += 1
                                        auto_subs.append({
                                            "out_id": st_id,
                                            "out_name": el_name.get(st_id, ""),
                                            "in_id": b_id,
                                            "in_name": el_name.get(b_id, ""),
                                            "pts": b_pts,
                                        })
                                        break

                    # Captain -> Vice-Captain switch if captain DNP after team's fixture finishes
                    if cap_pick and vc_pick:
                        c_id = int(cap_pick.get("element", 0) or 0)
                        c_team = el_team.get(c_id, 0)
                        c_mult = int(cap_pick.get("multiplier", 0) or 0)
                        v_id = int(vc_pick.get("element", 0) or 0)
                        if c_mult >= 2 and live_mins.get(c_id, 0) == 0 and c_team and c_team not in unfinished_teams and live_mins.get(v_id, 0) > 0:
                            pts_sum += live_pts.get(v_id, 0) * (c_mult - 1)
                            cap_name = el_name.get(v_id, cap_name)

                    live_rows.append({
                        "entry": eid,
                        "entry_name": m["entry_name"],
                        "player_name": m["player_name"],
                        "club_badge_src": m.get("club_badge_src"),
                        "live_points": pts_sum,
                        "played": played,
                        "starters": starters,
                        "captain": cap_name,
                        "chip": active_chip,
                        "auto_subs": auto_subs,
                    })
                else:
                    live_rows.append({
                        "entry": eid,
                        "entry_name": m["entry_name"],
                        "player_name": m["player_name"],
                        "live_points": int(m.get("event_total") or 0),
                        "played": 0,
                        "starters": 11,
                        "captain": "",
                        "chip": None,
                    })

            live_rows.sort(key=lambda x: (-x["live_points"], x["entry_name"].lower()))
            idx = 0
            n_live = len(live_rows)
            while idx < n_live:
                val = live_rows[idx]["live_points"]
                end = idx + 1
                while end < n_live and live_rows[end]["live_points"] == val:
                    end += 1
                k = end - idx
                pool_val = sum(prizes[p] for p in range(idx, min(idx + k, len(prizes))))
                share: int | float = 0
                if pool_val > 0:
                    share = pool_val // k if pool_val % k == 0 else round(pool_val / k, 2)
                place = idx + 1
                tied = k > 1
                for j in range(idx, end):
                    live_rows[j]["place"] = place
                    live_rows[j]["tied"] = tied
                    live_rows[j]["projected_prize"] = share
                idx = end

            live_gw = {
                "gw": in_progress_gw,
                "updated_at_utc": datetime.now(timezone.utc).isoformat(),
                "rows": live_rows,
            }

        return {
            "league_id": league_id,
            "league_name": league.get("name", f"League #{league_id}"),
            "current_gw": current_gw,
            "in_progress_gw": in_progress_gw,
            "prizes": list(prizes),
            "summary": {
                "total_gws": len(gw_history),
                "total_payout": total_payout_all,
                "prizes": list(prizes),
                "top_earner": top_earner,
                "leader": leader,
                "in_progress_gw": in_progress_gw,
            },
            "standings": standings,
            "prize_leaderboard": prize_leaderboard,
            "gw_history": gw_history,
            "live_gw": live_gw,
        }
