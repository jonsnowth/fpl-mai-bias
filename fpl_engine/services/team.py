"""My-team endpoints: analysis, live points, GW review, creator teams."""

from __future__ import annotations

import math
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from typing import Any

from fpl_engine.client import get_gw_context
from fpl_engine.review import review_gameweek
from fpl_engine.model import build_player_projections
from fpl_engine.optimizer import optimize_lineup


def _safety_score(
    bootstrap: dict[str, Any],
    current_gw: int,
    old_rank: int,
    elements_by_id: dict[int, dict[str, Any]] | None = None,
    live_map: dict[int, dict[str, Any]] | None = None,
    est_bonus_map: dict[int, int] | None = None,
) -> float:
    """Average GW score plus a small bonus for higher-ranked managers (they sit above the average)."""
    official_avg = 0.0
    for e in bootstrap.get("events", []):
        if int(e.get("id", 0) or 0) == current_gw:
            official_avg = float(e.get("average_entry_score") or 0)
            break
    base_avg = official_avg
    if elements_by_id and live_map:
        raw_eo_pts = 0.0
        for eid, el in elements_by_id.items():
            st = live_map.get(eid, {})
            own = float(el.get("selected_by_percent") or 0) / 100.0
            est_bonus = est_bonus_map.get(eid, 0) if (est_bonus_map and int(st.get("bonus", 0) or 0) == 0) else 0
            raw_eo_pts += own * (int(st.get("total_points", 0) or 0) + est_bonus)
        playing = []
        for eid, el in elements_by_id.items():
            if int(el.get("element_type", 0) or 0) == 1:
                continue
            st = live_map.get(eid, {})
            pts = int(st.get("total_points", 0) or 0)
            if int(st.get("minutes", 0) or 0) > 0 or pts != 0:
                playing.append((float(el.get("selected_by_percent") or 0), pts))
        playing.sort(key=lambda x: x[0], reverse=True)
        cap_pts = sum(w * pts for w, (_, pts) in zip([0.35, 0.13, 0.07], playing[:3]))
        live_overall = raw_eo_pts * 0.85 + cap_pts
        base_avg = max(official_avg, live_overall)
    tier = 6 if old_rank <= 10_000 else 5 if old_rank <= 100_000 else 4 if old_rank <= 500_000 else 3 if old_rank <= 1_000_000 else 1.5
    return round(base_avg + tier, 1)


def _bottom_line_side(net_pts: int, safety: float, old_rank: int) -> dict[str, Any]:
    """Estimated live rank for one auto-sub view. The rank move is a smooth tanh of the margin, capped at ±35%."""
    margin = round(net_pts - safety, 1)
    live_rank = max(1, round(old_rank * (1 - 0.35 * math.tanh(margin / 12))))
    rank_diff = old_rank - live_rank
    return {
        "pts": net_pts,
        "margin": margin,
        "live_rank": live_rank,
        "rank_diff": rank_diff,
        "rank_pct": round(rank_diff / max(1, old_rank) * 100, 1),
        "arrow": "green" if rank_diff >= 0 else "red",
    }


def _template_rating(elements: list[dict[str, Any]], starters: list[dict[str, Any]]) -> int:
    """0-100: starters' total ownership as a share of the most-owned template XI (1-4-4-2)."""
    need = {1: 1, 2: 4, 3: 4, 4: 2}
    template = 0.0
    for pos, n in need.items():
        owned = sorted((float(e.get("selected_by_percent") or 0) for e in elements if int(e.get("element_type", 0) or 0) == pos), reverse=True)
        template += sum(owned[:n])
    if template <= 0:
        return 0
    user = sum(float(e.get("selected_by_percent") or 0) for e in starters)
    return max(0, min(100, round(user / template * 100)))


class TeamMixin:
    def get_team_analysis(
        self,
        team_id: int,
        ft_override: int | None = None,
        bank_override: int | None = None,
        horizon: int = 5,
        team_goal_bias: dict[int, float] | None = None,
        include_candidates: bool = False,
        model_weights: dict[str, float] | None = None,
    ) -> dict[str, Any]:
        ctx = self._load_team_context(
            team_id,
            ft_override,
            bank_override,
            horizon=horizon,
            team_goal_bias=team_goal_bias,
            include_candidates=include_candidates,
            model_weights=model_weights,
        )
        gw_ctx = ctx["gw_ctx"]
        next_gw = gw_ctx["next_gw"]
        players_map = ctx["players_map"]
        valuations_by_id = ctx["valuations_by_id"]

        lineup = optimize_lineup(ctx["squad_ids"], players_map, next_gw)

        def enrich_card(p: dict[str, Any]) -> dict[str, Any]:
            val = valuations_by_id.get(p["id"], {})
            fx = next((f for f in p["upcoming_fixtures"] if f["gw"] == next_gw), None)
            return {
                "id": p["id"],
                "web_name": p["web_name"],
                "full_name": p["full_name"],
                "team_id": p["team_id"],
                "team_short": p["team_short"],
                "team_form_tier": p.get("team_form_tier", "mid"),
                "team_form_wdl": p.get("team_form_wdl", ""),
                "selected_by_percent": p.get("selected_by_percent", 0.0),
                "penalties_order": p.get("penalties_order"),
                "direct_freekicks_order": p.get("direct_freekicks_order"),
                "cs_prob": p.get("cs_prob", 0.0),
                "pos": p["pos"],
                "pos_name": p["pos_name"],
                "now_cost": p["now_cost"],
                "purchase_cost": val.get("purchase_cost", p["now_cost"]),
                "selling_cost": val.get("selling_cost", p["now_cost"]),
                "locked_profit": val.get("locked_profit", 0),
                "price_alert": val.get("price_alert", "stable"),
                "xpts": round(p["gw_xpts"].get(next_gw, 0.0), 2),
                "horizon_xpts": round(
                    sum(p["gw_xpts"].get(gw, 0.0) for gw in ctx["proj"]["gws"][:horizon]), 2
                ),
                # Per-GW xPts across the projection horizon (used by the frontend Chip Planner)
                "gw_xpts": {str(gw): round(p["gw_xpts"].get(gw, 0.0), 2) for gw in ctx["proj"]["gws"]},
                "xmins": p["gw_xmins"].get(next_gw, 0.0),
                "last3_xg": p["rolling"].get("last3_xg", 0.0),
                "last3_xgi": p["rolling"].get("last3_xgi", 0.0),
                "status": p["status"],
                "news": p["news"],
                "warnings": p["warnings"],
                "selected_by_percent": p["selected_by_percent"],
                "rolling": p["rolling"],
                "fixture": fx,
                "upcoming_fixtures": p["upcoming_fixtures"][:5],
                "is_captain": p["id"] == lineup["captain_id"],
                "is_vice_captain": p["id"] == lineup["vice_captain_id"],
                # Next-GW points spread (P10/P50/P90, P(10+), P(<=2))
                "range": p.get("next_gw_range") if next_gw == min(p["gw_xpts"] or [next_gw]) else None,
            }

        starters_enriched = [enrich_card(p) for p in lineup["starters"]]
        bench_enriched = [enrich_card(p) for p in lineup["bench"]]

        # Compute readiness score (/10) and actionable Thai alerts
        alerts: list[dict[str, str]] = []
        if ctx["freehit_rollback"]:
            alerts.append(
                {
                    "type": "info",
                    "title": "ตรวจพบการใช้ Free Hit ในสัปดาห์ล่าสุด",
                    "detail": f"ระบบดึงรายชื่อทีมถาวรจาก GW{gw_ctx['current_gw'] - 1} มาใช้วางแผนสำหรับ GW{next_gw} ให้อัตโนมัติ",
                }
            )

        playable_starters = sum(1 for p in starters_enriched if p["xmins"] >= 45)
        injured_or_doubt = [p for p in starters_enriched + bench_enriched if p["status"] != "a" or p["xmins"] < 45]
        for p in injured_or_doubt:
            if p["status"] != "a":
                alerts.append(
                    {
                        "type": "danger" if p["xmins"] == 0 else "warning",
                        "title": f"{p['web_name']} ({p['team_short']}) มีปัญหาความพร้อม",
                        "detail": p["news"] or "เช็กความฟิตก่อน Deadline",
                    }
                )
            elif p["xmins"] < 45 and p["id"] in {s["id"] for s in lineup["starters"]}:
                alerts.append(
                    {
                        "type": "warning",
                        "title": f"{p['web_name']} ({p['team_short']}) เสี่ยงไม่ได้ลงตัวจริง",
                        "detail": f"คาดการณ์เวลาลงสนามเพียง ~{int(p['xmins'])} นาที",
                    }
                )

        for p in starters_enriched + bench_enriched:
            if p["price_alert"] == "falling":
                alerts.append(
                    {
                        "type": "warning",
                        "title": f"เตือนราคาตก: {p['web_name']}",
                        "detail": "มียอดขายสุทธิสูงในสัปดาห์นี้ อาจราคาตกคืนนี้",
                    }
                )
            if p["locked_profit"] >= 3:
                alerts.append(
                    {
                        "type": "info",
                        "title": f"กำไรที่ล็อกไว้สูง: {p['web_name']} (+£{p['locked_profit']/10:.1f}m)",
                        "detail": f"ซื้อมา £{p['purchase_cost']/10:.1f}m / ราคาตลาด £{p['now_cost']/10:.1f}m / ขายได้จริง £{p['selling_cost']/10:.1f}m (ขายออกแล้วซื้อคืนจะแพงขึ้น)",
                    }
                )

        # Readiness score calculation (0 - 10)
        xpts_score = min(5.0, (lineup["starting_xpts_with_captain"] / 66.0) * 5.0)
        starter_score = (playable_starters / 11.0) * 3.5
        depth_score = min(1.5, (sum(1 for p in bench_enriched if p["xmins"] >= 45) / 3.0) * 1.5)
        readiness = round(min(10.0, max(1.0, xpts_score + starter_score + depth_score)), 1)

        # Build 10-match pre-match goal predictions for next_gw (for BIAS Score Predictor)
        by_team_gw = ctx["proj"]["by_team_gw"]
        seen_fx: set[int] = set()
        next_gw_matches: list[dict[str, Any]] = []
        for fx in ctx["fixtures"]:
            if fx.get("event") != next_gw:
                continue
            fid = int(fx["id"])
            if fid in seen_fx:
                continue
            seen_fx.add(fid)
            th = int(fx["team_h"])
            ta = int(fx["team_a"])
            h_fx = next((f for f in by_team_gw[th].get(next_gw, []) if f["fixture_id"] == fid), None)
            if h_fx:
                next_gw_matches.append(
                    {
                        "fixture_id": fid,
                        "home_id": th,
                        "home_short": ctx["proj"]["ratings"][th]["short_name"],
                        "away_id": ta,
                        "away_short": h_fx["opponent_short"],
                        "pred_home": h_fx["exp_goals_for"],
                        "pred_away": h_fx["exp_goals_against"],
                        "kickoff": fx.get("kickoff_time"),
                    }
                )

        entry = ctx["entry"]
        return {
            "gw_ctx": gw_ctx,
            "goal_sources_note": ctx["proj"].get("goal_sources_note", ""),
            "next_gw_matches": next_gw_matches,
            "manager": {
                "team_id": team_id,
                "team_name": entry.get("name", f"Team #{team_id}"),
                "player_name": f"{entry.get('player_first_name', '')} {entry.get('player_last_name', '')}".strip(),
                "overall_points": entry.get("summary_overall_points", 0),
                "overall_rank": entry.get("summary_overall_rank", 0),
                "prev_overall_rank": int(ctx.get("prev_overall_rank", 0) or 0),
                "rank_history": ctx.get("rank_history", []),
                "transfer_history": [
                    {
                        "gw": int(t.get("event", 0)),
                        "out_name": players_map.get(int(t.get("element_out", 0)), {}).get("web_name", "?"),
                        "in_name": players_map.get(int(t.get("element_in", 0)), {}).get("web_name", "?"),
                        "out_cost": int(t.get("element_out_cost", 0) or 0),
                        "in_cost": int(t.get("element_in_cost", 0) or 0),
                    }
                    for t in reversed(ctx.get("transfers", [])[-10:])
                ],
                "inferred_ft": ctx["inferred_ft"],
                "pending_transfers": ctx.get("pending_transfers", []),
                "available_ft": ctx["available_ft"],
                "entry_bank": ctx["entry_bank"],
                "bank": ctx["bank"],
                "total_sellable_value": ctx["total_sellable_value"],
                "total_market_value": ctx["total_market_value"],
                "available_chips": ctx["available_chips"],
                "classic_leagues": [
                    {"id": int(l["id"]), "name": l.get("name", ""), "rank": l.get("entry_rank")}
                    for l in entry.get("leagues", {}).get("classic", [])
                    if l.get("id")
                ],
            },
            "readiness_score": readiness,
            "playable_starters": playable_starters,
            "alerts": alerts,
            "lineup": {
                "gw": lineup["gw"],
                "formation": lineup["formation"],
                "starting_xpts": lineup["starting_xpts"],
                "starting_xpts_with_captain": lineup["starting_xpts_with_captain"],
                "bench_xpts": lineup["bench_xpts"],
                "captain_id": lineup["captain_id"],
                "vice_captain_id": lineup["vice_captain_id"],
                "captain_picks": lineup["captain_picks"],
                "captain_outsiders": self._captain_outsiders(players_map, ctx["squad_ids"], next_gw),
                "starters": starters_enriched,
                "bench": bench_enriched,
            },
        }

    @staticmethod
    def _captain_outsiders(players_map: dict, squad_ids: list, next_gw: int, n_gws: int = 5, top: int = 3) -> dict:
        """Best captain options NOT in the squad, per GW (top `top` by that GW's xPts)."""
        mine = {int(i) for i in squad_ids}
        pool = [
            p for pid, p in players_map.items()
            if int(pid) not in mine and str(p.get("status", "a")) not in ("i", "s", "u", "n")
        ]
        out: dict[int, list] = {}
        for gw in range(next_gw, next_gw + n_gws):
            ranked = sorted(pool, key=lambda p: float(p.get("gw_xpts", {}).get(gw, 0.0)), reverse=True)[:top]
            out[gw] = [
                {
                    "id": int(p["id"]),
                    "web_name": p.get("web_name", "?"),
                    "team_short": p.get("team_short", ""),
                    "xpts": round(float(p["gw_xpts"].get(gw, 0.0)), 2),
                    "fx": " + ".join(f["label"] for f in p.get("upcoming_fixtures", []) if f["gw"] == gw) or "ไม่มีแข่ง",
                    "fdr": next((f["fdr"] for f in p.get("upcoming_fixtures", []) if f["gw"] == gw), 5),
                    "dbl": sum(1 for f in p.get("upcoming_fixtures", []) if f["gw"] == gw) > 1,
                    "eo": p.get("selected_by_percent", 0),
                }
                for p in ranked
                if float(p.get("gw_xpts", {}).get(gw, 0.0)) > 0
            ]
        return out

    def get_gw_review(self, team_id: int, gw: int | None = None) -> dict[str, Any]:
        """How a manager's GW decisions (captain, XI, bench, transfers) actually played out."""
        bootstrap = self.client.get_bootstrap()
        events = {int(e["id"]): e for e in bootstrap.get("events", [])}
        finished = sorted(g for g, e in events.items() if e.get("finished") or e.get("data_checked"))
        current = next((g for g, e in events.items() if e.get("is_current")), None)
        if gw is None:
            gw = finished[-1] if finished else (current or 1)
        if gw not in events:
            raise ValueError(f"ไม่มี GW{gw}")
        ev = events[gw]
        is_final = bool(ev.get("finished"))

        with ThreadPoolExecutor(max_workers=4) as pool:
            f_picks = pool.submit(self.client.get_entry_picks, team_id, gw)
            f_hist = pool.submit(self.client.get_entry_history, team_id)
            f_tr = pool.submit(self.client.get_entry_transfers, team_id)
            f_live = pool.submit(self.client.get_event_live, gw, is_final)
            picks, history, transfers, live_raw = f_picks.result(), f_hist.result(), f_tr.result(), f_live.result()

        live = {int(el["id"]): int(el.get("stats", {}).get("total_points", 0) or 0) for el in live_raw.get("elements", [])}
        minutes = {int(el["id"]): int(el.get("stats", {}).get("minutes", 0) or 0) for el in live_raw.get("elements", [])}
        elements = {int(e["id"]): e for e in bootstrap.get("elements", [])}
        hist_rows = {int(h["event"]): h for h in history.get("current", [])}
        prev_rank = int((hist_rows.get(gw - 1) or {}).get("overall_rank") or 0) or None

        res = review_gameweek(gw, picks, live, elements, transfers, ev, prev_rank, minutes=minutes)
        res["team_id"] = team_id
        res["is_final"] = is_final
        res["available_gws"] = finished + ([current] if current and current not in finished else [])
        return res

    def get_live_team_points(self, team_id: int) -> dict[str, Any]:
        bootstrap = self.client.get_bootstrap()
        fixtures = self.client.get_fixtures()
        gw_ctx = get_gw_context(bootstrap)
        current_gw = gw_ctx["current_gw"]
        unfinished_teams = set()
        for fx in fixtures:
            if fx.get("event") == current_gw and not (fx.get("finished") or fx.get("finished_provisional")):
                unfinished_teams.add(int(fx["team_h"]))
                unfinished_teams.add(int(fx["team_a"]))
        picks_data = self.client.get_entry_picks(team_id, current_gw)
        picks = picks_data.get("picks", [])
        elements_by_id = {int(e["id"]): e for e in bootstrap.get("elements", [])}
        teams_by_id = {int(t["id"]): t for t in bootstrap.get("teams", [])}

        resp = self.client._get_session().get(
            f"https://fantasy.premierleague.com/api/event/{current_gw}/live/",
            timeout=10,
        )
        live_map: dict[int, dict[str, Any]] = {}
        if resp.status_code == 200:
            for el in resp.json().get("elements", []):
                live_map[int(el["id"])] = el.get("stats", {})

        # Compute provisional bonus (3/2/1) per team/fixture from BPS when official bonus is 0
        est_bonus_map: dict[int, int] = {}
        for fx in fixtures:
            if fx.get("event") != current_gw or not fx.get("started"):
                continue
            fx_teams = {int(fx["team_h"]), int(fx["team_a"])}
            fx_bps = []
            for eid, st in live_map.items():
                el_info = elements_by_id.get(eid)
                if el_info and int(el_info.get("team", 0) or 0) in fx_teams and int(st.get("minutes", 0) or 0) > 0:
                    fx_bps.append((int(st.get("bps", 0) or 0), eid, int(st.get("bonus", 0) or 0)))
            if not fx_bps:
                continue
            if any(b > 0 for _, _, b in fx_bps):
                continue
            fx_bps.sort(key=lambda x: x[0], reverse=True)
            bonus_pts = [3, 2, 1]
            idx = 0
            rank_idx = 0
            while idx < len(fx_bps) and rank_idx < 3:
                top_score = fx_bps[idx][0]
                if top_score <= 0:
                    break
                tied = []
                while idx < len(fx_bps) and fx_bps[idx][0] == top_score:
                    tied.append(fx_bps[idx][1])
                    idx += 1
                b_val = bonus_pts[rank_idx]
                for eid in tied:
                    est_bonus_map[eid] = b_val
                rank_idx += len(tied)

        players = []
        total_live = 0
        for p in sorted(picks, key=lambda x: int(x.get("position", 0))):
            eid = int(p["element"])
            mult = int(p.get("multiplier", 0))
            st = live_map.get(eid, {})
            pts = int(st.get("total_points", 0) or 0)
            est_bonus = est_bonus_map.get(eid, 0) if int(st.get("bonus", 0) or 0) == 0 else 0
            if mult > 0:
                total_live += pts * mult
            el_info = elements_by_id.get(eid, {})
            players.append({
                "id": eid,
                "web_name": el_info.get("web_name", f"#{eid}"),
                "team_id": int(el_info.get("team", 0) or 0),
                "team_short": teams_by_id.get(int(el_info.get("team", 0) or 0), {}).get("short_name", ""),
                "pos": int(el_info.get("element_type", 3)),
                "pts": pts,
                "bps": int(st.get("bps", 0) or 0),
                "est_bonus": est_bonus,
                "bonus": int(st.get("bonus", 0) or 0),
                "goals_scored": int(st.get("goals_scored", 0) or 0),
                "assists": int(st.get("assists", 0) or 0),
                "clean_sheets": int(st.get("clean_sheets", 0) or 0),
                "defensive_contribution": int(st.get("defensive_contribution", 0) or 0),
                "minutes": int(st.get("minutes", 0) or 0),
                "mult": mult,
                "is_vice": bool(p.get("is_vice_captain")),
            })
        pre_autosubs_pts = total_live
        # Live Auto-Sub (#1): sub in bench players for 0-min starters (respecting FPL formation minimums)
        auto_subs = []
        starters_lv = [p for p in players if p["mult"] > 0]
        bench_lv = [p for p in players if p["mult"] == 0]
        pos_counts = {1: 0, 2: 0, 3: 0, 4: 0}
        for st_p in starters_lv:
            pos_counts[st_p["pos"]] = pos_counts.get(st_p["pos"], 0) + 1
        for st_p in starters_lv:
            if st_p["minutes"] == 0 and st_p["team_id"] not in unfinished_teams:
                for b_p in bench_lv:
                    if b_p["minutes"] > 0 and not b_p.get("_subbed") and ((st_p["pos"] == 1) == (b_p["pos"] == 1)):
                        nc = dict(pos_counts)
                        nc[st_p["pos"]] -= 1
                        nc[b_p["pos"]] = nc.get(b_p["pos"], 0) + 1
                        if nc[1] == 1 and nc[2] >= 3 and nc[3] >= 2 and nc[4] >= 1:
                            pos_counts = nc
                            b_p["_subbed"] = True
                            total_live += b_p["pts"]
                            auto_subs.append(f"{st_p['web_name']} ➔ {b_p['web_name']} (+{b_p['pts']})")
                            break
        post_autosubs_pts = total_live
        # How many GW matches are being played now, and the next kickoff: the page polls only while it matters
        gw_fx = [fx for fx in fixtures if fx.get("event") == current_gw]

        def _pts(eid: int) -> int:
            """The player's live FPL points this GW (bonus counted once confirmed)."""
            return int((live_map.get(eid) or {}).get("total_points", 0) or 0)

        def _scorers(fx: dict[str, Any], side: str) -> list[dict[str, Any]]:
            """Goal scorers of one side (own goals count for the other side), from the fixture's stats."""
            out: list[dict[str, Any]] = []
            for st in fx.get("stats") or []:
                ident = st.get("identifier")
                if ident not in ("goals_scored", "own_goals"):
                    continue
                own = ident == "own_goals"
                for row in st.get("a" if (side == "h") == own else "h") or []:
                    el = elements_by_id.get(int(row.get("element", 0)), {})
                    out.append({"id": int(row.get("element", 0)), "name": el.get("web_name", "?"), "goals": int(row.get("value", 1) or 1), "og": own, "pts": _pts(int(row.get("element", 0)))})
            return out

        def _events(fx: dict[str, Any], side: str, ident: str) -> list[dict[str, Any]]:
            """Players of one side with an FPL stat (assists, yellow_cards, red_cards) in this fixture."""
            out: list[dict[str, Any]] = []
            for st in fx.get("stats") or []:
                if st.get("identifier") != ident:
                    continue
                for row in st.get(side) or []:
                    el = elements_by_id.get(int(row.get("element", 0)), {})
                    out.append({"id": int(row.get("element", 0)), "name": el.get("web_name", "?"), "n": int(row.get("value", 1) or 1), "pts": _pts(int(row.get("element", 0)))})
            return out

        def _bonus(fx: dict[str, Any], side: str, team_id: int) -> list[dict[str, Any]]:
            """Bonus points of one side: official once FPL adds them, else the provisional 3/2/1 from BPS."""
            official = _events(fx, side, "bonus")
            if official:
                return [dict(b, est=False) for b in sorted(official, key=lambda b: -b["n"])]
            if not fx.get("started"):
                return []
            out = []
            for eid, b in est_bonus_map.items():
                el = elements_by_id.get(eid)
                if b > 0 and el and int(el.get("team", 0) or 0) == team_id:
                    out.append({"id": eid, "name": el.get("web_name", "?"), "n": int(b), "pts": _pts(eid) + int(b), "est": True})
            return sorted(out, key=lambda b: -b["n"])

        def _dc(fx: dict[str, Any], team_id: int) -> list[dict[str, Any]]:
            """Defensive contribution race: DEF need 10 (CBIT), MID/FWD 12 (CBIRT) for +2. Shows done + within 4."""
            if not fx.get("started"):
                return []
            out: list[dict[str, Any]] = []
            for eid, st in live_map.items():
                el = elements_by_id.get(eid)
                if not el or int(el.get("team", 0) or 0) != team_id or int(st.get("minutes", 0) or 0) <= 0:
                    continue
                pos = int(el.get("element_type", 0) or 0)
                if pos == 1:
                    continue
                need = 10 if pos == 2 else 12
                val = int(st.get("defensive_contribution", 0) or 0)
                if val >= need - 4:
                    out.append({"id": eid, "name": el.get("web_name", "?"), "dc": val, "need": need, "done": val >= need, "pts": _pts(eid)})
            out.sort(key=lambda r: (not r["done"], r["need"] - r["dc"]))
            return out
        matches_live = sum(1 for fx in gw_fx if fx.get("started") and not (fx.get("finished") or fx.get("finished_provisional")))
        upcoming = sorted(fx["kickoff_time"] for fx in gw_fx if not fx.get("started") and fx.get("kickoff_time"))

        # The Bottom Line (LiveFPL-style): estimated rank move vs the overall rank before this GW
        hit_cost = int(picks_data.get("entry_history", {}).get("event_transfers_cost", 0) or 0)
        old_rank = None
        try:
            old_rank = next(
                (int(r["overall_rank"]) for r in self.client.get_entry_history(team_id).get("current", []) if int(r.get("event", 0) or 0) == current_gw - 1 and r.get("overall_rank")),
                None,
            )
        except Exception:
            old_rank = None
        if old_rank is None:
            try:
                old_rank = int(self.client.get_entry(team_id).get("summary_overall_rank") or 1_000_000)
            except Exception:
                old_rank = 1_000_000
        safety = _safety_score(bootstrap, current_gw, old_rank, elements_by_id=elements_by_id, live_map=live_map, est_bonus_map=est_bonus_map)
        starters_el = [elements_by_id.get(p["id"], {}) for p in players if p["mult"] > 0]
        bottom_line = {
            "gw": current_gw,
            "old_rank": old_rank,
            "safety_score": safety,
            "template_rating": _template_rating(bootstrap.get("elements", []), starters_el),
            "hit_cost": hit_cost,
            "post": _bottom_line_side(post_autosubs_pts - hit_cost, safety, old_rank),
            "pre": _bottom_line_side(pre_autosubs_pts - hit_cost, safety, old_rank),
        }
        return {
            "gw": current_gw,
            "total_live_pts": total_live,
            "auto_subs": auto_subs,
            "players": players,
            "matches_live": matches_live,
            "next_kickoff": upcoming[0] if upcoming else None,
            "bottom_line": bottom_line,
            "fixtures": [
                {
                    "id": int(fx["id"]),
                    "kickoff": fx.get("kickoff_time"),
                    "home_id": int(fx["team_h"]),
                    "away_id": int(fx["team_a"]),
                    "home_short": teams_by_id.get(int(fx["team_h"]), {}).get("short_name", ""),
                    "away_short": teams_by_id.get(int(fx["team_a"]), {}).get("short_name", ""),
                    "home_score": fx.get("team_h_score"),
                    "away_score": fx.get("team_a_score"),
                    "started": bool(fx.get("started")),
                    "finished": bool(fx.get("finished") or fx.get("finished_provisional")),
                    "minutes": int(fx.get("minutes") or 0),
                    "home_scorers": _scorers(fx, "h"),
                    "away_scorers": _scorers(fx, "a"),
                    "home_assists": _events(fx, "h", "assists"),
                    "away_assists": _events(fx, "a", "assists"),
                    "home_cards": [dict(c, red=False) for c in _events(fx, "h", "yellow_cards")] + [dict(c, red=True) for c in _events(fx, "h", "red_cards")],
                    "away_cards": [dict(c, red=False) for c in _events(fx, "a", "yellow_cards")] + [dict(c, red=True) for c in _events(fx, "a", "red_cards")],
                    "home_bonus": _bonus(fx, "h", int(fx["team_h"])),
                    "away_bonus": _bonus(fx, "a", int(fx["team_a"])),
                    "home_dc": _dc(fx, int(fx["team_h"])),
                    "away_dc": _dc(fx, int(fx["team_a"])),
                }
                for fx in sorted(gw_fx, key=lambda f: (f.get("kickoff_time") or "", f["id"]))
            ],
        }

    def get_creator_team(self, team_id: int) -> dict[str, Any]:
        """Fetch the latest public 15-man squad of a famous/creator FPL manager."""
        bootstrap = self.client.get_bootstrap()
        fixtures = self.client.get_fixtures()
        ffs_news = self.client.get_ffs_team_news()
        gw_ctx = get_gw_context(bootstrap)
        current_gw = gw_ctx["current_gw"]

        entry = self.client.get_entry(team_id)
        picks_data = self.client.get_entry_picks(team_id, current_gw)
        picks = picks_data.get("picks", [])
        squad_ids = [int(p["element"]) for p in picks]

        summaries = self.client.get_element_summaries_bulk(squad_ids)
        proj = build_player_projections(bootstrap, fixtures, summaries, current_gw, horizon=2)
        players_map = proj["players"]

        starters = []
        bench = []
        for pick in sorted(picks, key=lambda x: int(x.get("position", 0))):
            eid = int(pick["element"])
            p = players_map.get(eid)
            if not p:
                continue
            fx = next((f for f in p["upcoming_fixtures"] if f["gw"] == current_gw), None)
            card = {
                "id": p["id"],
                "web_name": p["web_name"],
                "full_name": p["full_name"],
                "team_id": p["team_id"],
                "team_short": p["team_short"],
                "team_form_tier": p.get("team_form_tier", "mid"),
                "team_form_wdl": p.get("team_form_wdl", ""),
                "selected_by_percent": p.get("selected_by_percent", 0.0),
                "penalties_order": p.get("penalties_order"),
                "direct_freekicks_order": p.get("direct_freekicks_order"),
                "cs_prob": p.get("cs_prob", 0.0),
                "pos": p["pos"],
                "pos_name": p["pos_name"],
                "now_cost": p["now_cost"],
                "xpts": round(p["gw_xpts"].get(current_gw, 0.0), 2),
                "xmins": p["gw_xmins"].get(current_gw, 0.0),
                "last3_xg": p["rolling"].get("last3_xg", 0.0),
                "last3_xgi": p["rolling"].get("last3_xgi", 0.0),
                "status": p["status"],
                "fixture": fx,
                "is_captain": bool(pick.get("is_captain")),
                "is_vice_captain": bool(pick.get("is_vice_captain")),
            }
            if int(pick.get("position", 0)) <= 11:
                starters.append(card)
            else:
                bench.append(card)

        fetched_at_thai = datetime.now(timezone(timedelta(hours=7))).strftime("%d/%m/%Y %H:%M น.")
        return {
            "gw": current_gw,
            "fetched_at_thai": fetched_at_thai,
            "active_chip": picks_data.get("active_chip"),
            "manager": {
                "team_id": team_id,
                "team_name": entry.get("name", f"Team #{team_id}"),
                "player_name": f"{entry.get('player_first_name', '')} {entry.get('player_last_name', '')}".strip(),
                "overall_points": entry.get("summary_overall_points", 0),
                "overall_rank": entry.get("summary_overall_rank", 0),
            },
            "lineup": {
                "gw": current_gw,
                "starters": starters,
                "bench": bench,
            },
        }
