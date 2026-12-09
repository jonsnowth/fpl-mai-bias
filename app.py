"""FPL Strategist Pro: Local Web Dashboard & Analytics API Server."""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
import gzip
import json
import mimetypes
import os
import difflib
import re
import threading
import time
from datetime import datetime, timedelta, timezone
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlparse

from fpl_engine.chips import (
    assign_chips,
    compute_chip_values,
    extend_players_long_range,
    wildcard_followup_values,
    fixture_counts,
    solver_jobs,
    special_gameweeks,
)
from fpl_engine.client import FPLAPIError, FPLClient, get_gw_context
from fpl_engine.lru import LRUDict
from fpl_engine.error_log import ClientErrorLog
from fpl_engine.review import review_gameweek
from fpl_engine.backtest import evaluate as evaluate_backtest, merged_snapshots
from fpl_engine.model import build_player_projections, get_fixture_matrix
from fpl_engine.optimizer import (
    optimize_lineup,
    optimize_squad_from_scratch,
    recommend_transfers,
    simulate_custom_transfers,
)
from fpl_engine.valuation import (
    get_available_chips,
    infer_free_transfers,
    reconstruct_squad_valuations,
)

STATIC_DIR = Path(__file__).resolve().parent / "static"
RESP_CACHE_MAX_ENTRIES = int(os.environ.get("RESP_CACHE_MAX_ENTRIES", "600"))
RESP_CACHE_MAX_STALE_S = 6 * 3600
ADMIN_TOKEN = os.environ.get("ADMIN_TOKEN", "")  # enables GET /api/client-errors when set
CLIENT_ERRORS = ClientErrorLog()  # never serve a stale-while-revalidate answer older than this



# Common Thai spellings of EPL player names -> English search term (extend as needed)
THAI_NAME_ALIASES = {
    "ซาลาห์": "salah",
    "ฮาลันด์": "haaland",
    "ฮาแลนด์": "haaland",
    "ซาก้า": "saka",
    "ซอน": "son",
    "มาร์มูช": "marmoush",
    "ซาวินโญ่": "gabriel",
}

class FPLService:
    """High-level orchestrator combining FPLClient, Valuation, Model, and Optimizer."""

    def __init__(self, client: FPLClient | None = None) -> None:
        self.client = client or FPLClient()
        # Bounded: per-team keys (team_analysis:<id>, chip_plan:<id>, ...) would otherwise grow forever.
        self._resp_cache: LRUDict = LRUDict(max_entries=RESP_CACHE_MAX_ENTRIES)
        self._refreshing_keys: set[str] = set()

    def _cached(self, key: str, ttl: int, fn: Any) -> Any:
        now = time.time()
        hit = self._resp_cache.get(key)
        if hit and now - hit[0] > max(ttl, RESP_CACHE_MAX_STALE_S):
            hit = None  # too old to serve even as stale: recompute synchronously
        if hit:
            if now - hit[0] < ttl:
                return hit[1]
            # Stale-while-revalidate: return stale immediately and refresh in background
            if key not in self._refreshing_keys:
                self._refreshing_keys.add(key)

                def _bg_refresh() -> None:
                    try:
                        val = fn()
                        self._resp_cache[key] = (time.time(), val)
                    except Exception as exc:
                        print(f"[cache bg refresh failed] {key}: {exc}", flush=True)
                    finally:
                        self._refreshing_keys.discard(key)

                threading.Thread(target=_bg_refresh, daemon=True).start()
            return hit[1]
        val = fn()
        self._resp_cache[key] = (now, val)
        return val

    def _invalidate_prefix(self, prefix: str) -> None:
        """Drop all cached entries whose key starts with ``prefix``."""
        for key in list(self._resp_cache.keys()):
            if key.startswith(prefix):
                self._resp_cache.pop(key, None)

    def _get_top_candidate_ids(self, bootstrap: dict[str, Any], limit: int = 48) -> list[int]:
        """Select top active players across positions to pre-fetch rolling match summaries."""
        elements = bootstrap.get("elements", [])
        by_score = sorted(
            [e for e in elements if int(e.get("minutes", 0) or 0) > 0],
            key=lambda e: (
                float(e.get("ep_next", 0) or 0) * 1.4
                + float(e.get("form", 0) or 0)
                + float(e.get("total_points", 0) or 0) / 30.0
            ),
            reverse=True,
        )
        return [int(e["id"]) for e in by_score[:limit]]

    def _load_projections(
        self,
        extra_ids: list[int] | None = None,
        horizon: int = 6,
        team_goal_bias: dict[int, float] | None = None,
        include_candidates: bool = True,
        model_weights: dict[str, float] | None = None,
    ) -> tuple[dict[str, Any], list[dict[str, Any]], dict[str, Any], dict[str, Any]]:
        def _compute() -> tuple[dict[str, Any], list[dict[str, Any]], dict[str, Any], dict[str, Any]]:
            bootstrap = self.client.get_bootstrap()
            fixtures = self.client.get_fixtures()
            gw_ctx = get_gw_context(bootstrap)
            target_ids = list(dict.fromkeys(list(extra_ids or [])))
            if include_candidates:
                target_ids = list(dict.fromkeys(target_ids + self._get_top_candidate_ids(bootstrap, limit=100)))
            summaries = self.client.get_element_summaries_bulk(target_ids)
            clubelo_map = self.client.get_clubelo_ratings()
            market_odds = self.client.get_market_odds_epl()
            proj = build_player_projections(
                bootstrap,
                fixtures,
                summaries,
                gw_ctx["next_gw"],
                horizon=horizon,
                team_goal_bias=team_goal_bias,
                clubelo_map=clubelo_map,
                market_odds=market_odds,
                model_weights=model_weights,
            )
            proj["goal_sources_note"] = (
                f"แหล่งข้อมูลทำนายประตู: FPL Official 40% • ClubElo 30% • "
                f"{'The Odds API 30%' if market_odds else 'Poisson Prior 30%'}"
            )
            return bootstrap, fixtures, gw_ctx, proj

        if not team_goal_bias:
            mw_key = json.dumps(model_weights or {}, sort_keys=True)
            return self._cached(f"base_proj:{horizon}:{include_candidates}:{mw_key}", 120, _compute)
        return _compute()

    def _load_team_context(
        self,
        team_id: int,
        ft_override: int | None = None,
        bank_override: int | None = None,
        horizon: int = 5,
        team_goal_bias: dict[int, float] | None = None,
        include_candidates: bool = True,
        model_weights: dict[str, float] | None = None,
    ) -> dict[str, Any]:
        bootstrap = self.client.get_bootstrap()
        fixtures = self.client.get_fixtures()
        gw_ctx = get_gw_context(bootstrap)
        current_gw = gw_ctx["current_gw"]
        unfinished_teams = set()
        for fx in fixtures:
            if fx.get("event") == current_gw and not (fx.get("finished") or fx.get("finished_provisional")):
                unfinished_teams.add(int(fx["team_h"]))
                unfinished_teams.add(int(fx["team_a"]))
        next_gw = gw_ctx["next_gw"]

        with ThreadPoolExecutor(max_workers=4) as pool:
            f_entry = pool.submit(self.client.get_entry, team_id)
            f_hist = pool.submit(self.client.get_entry_history, team_id)
            f_tr = pool.submit(self.client.get_entry_transfers, team_id)
            f_picks = pool.submit(self.client.get_entry_picks, team_id, current_gw)
            entry = f_entry.result()
            history = f_hist.result()
            transfers = f_tr.result()
            picks_data = f_picks.result()

        freehit_rollback = False
        if picks_data.get("active_chip") == "freehit" and current_gw > 1:
            picks_data = self.client.get_entry_picks(team_id, current_gw - 1)
            freehit_rollback = True

        picks = picks_data.get("picks", [])
        squad_ids = [int(p["element"]) for p in picks]
        elements_by_id = {int(e["id"]): e for e in bootstrap.get("elements", [])}

        _, fixtures, _, proj = self._load_projections(
            extra_ids=squad_ids,
            horizon=max(6, horizon),
            team_goal_bias=team_goal_bias,
            include_candidates=include_candidates,
            model_weights=model_weights,
        )
        players_map = proj["players"]

        chips_history = history.get("chips", [])
        history_current = history.get("current", [])

        valuations = reconstruct_squad_valuations(picks, elements_by_id, transfers, chips_history)
        valuations_by_id = {v["element"]: v for v in valuations}

        inferred_ft = infer_free_transfers(history_current, chips_history, max_ft=gw_ctx["max_ft"])
        available_ft = max(0, min(gw_ctx["max_ft"], ft_override)) if ft_override is not None else inferred_ft

        entry_bank = int(picks_data.get("entry_history", {}).get("bank", 0) or 0)
        bank = max(0, bank_override) if bank_override is not None else entry_bank

        available_chips = get_available_chips(bootstrap.get("chips", []), chips_history, next_gw)
        total_sellable_squad = sum(v["selling_cost"] for v in valuations)
        total_market_squad = sum(v["now_cost"] for v in valuations)
        official_market_value = int(
            picks_data.get("entry_history", {}).get("value")
            or entry.get("last_deadline_value")
            or (total_market_squad + bank)
        )
        locked_profit_total = max(0, total_market_squad - total_sellable_squad)

        return {
            "bootstrap": bootstrap,
            "fixtures": fixtures,
            "gw_ctx": gw_ctx,
            "proj": proj,
            "players_map": players_map,
            "entry": entry,
            "history": history,
            "transfers": transfers,
            "picks": picks,
            "squad_ids": squad_ids,
            "valuations": valuations,
            "valuations_by_id": valuations_by_id,
            "inferred_ft": inferred_ft,
            "available_ft": available_ft,
            "entry_bank": entry_bank,
            "bank": bank,
            "available_chips": available_chips,
            "total_sellable_value": max(0, official_market_value - locked_profit_total),
            "total_market_value": official_market_value,
            "prev_overall_rank": int(history_current[-2].get("overall_rank") or 0) if len(history_current) >= 2 else 0,
            "rank_history": [
                {"gw": int(h.get("event", 0)), "rank": int(h.get("overall_rank", 0) or 0), "pts": int(h.get("points", 0) or 0)}
                for h in history_current
                if h.get("overall_rank")
            ],
            "freehit_rollback": freehit_rollback,
        }

    def get_overview(self) -> dict[str, Any]:
        bootstrap, fixtures, gw_ctx, proj = self._load_projections(horizon=6)
        players = sorted(
            proj["players"].values(),
            key=lambda p: (p["next_gw_xpts"], p["horizon_xpts"]),
            reverse=True,
        )
        search_index = [
            {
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
                "next_gw_xpts": p["next_gw_xpts"],
                "horizon_xpts": p["horizon_xpts"],
                "selected_by_percent": p["selected_by_percent"],
                "status": p["status"],
            }
            for p in players
        ]
        teams = [
            {"id": int(t["id"]), "name": t["name"], "short_name": t["short_name"]}
            for t in bootstrap.get("teams", [])
        ]
        return {
            "gw_ctx": gw_ctx,
            "total_players": bootstrap.get("total_players", 0),
            "teams": teams,
            "top_spotlight": search_index[:12],
            "players_index": search_index,
        }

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
                "starters": starters_enriched,
                "bench": bench_enriched,
            },
        }

    def get_transfer_recommendations(
        self,
        team_id: int,
        ft_override: int | None = None,
        bank_override: int | None = None,
        horizon: int = 5,
        model_weights: dict[str, float] | None = None,
    ) -> dict[str, Any]:
        ctx = self._load_team_context(
            team_id,
            ft_override,
            bank_override,
            horizon=horizon,
            include_candidates=True,
            model_weights=model_weights,
        )
        recs = recommend_transfers(
            squad_ids=ctx["squad_ids"],
            valuations_by_id=ctx["valuations_by_id"],
            bank=ctx["bank"],
            available_ft=ctx["available_ft"],
            players_map=ctx["players_map"],
            gws=ctx["proj"]["gws"],
            horizon=horizon,
            max_ft=ctx["gw_ctx"]["max_ft"],
        )
        # Also include current squad summary for the interactive Sandbox
        squad_table = []
        for eid in ctx["squad_ids"]:
            p = ctx["players_map"][eid]
            val = ctx["valuations_by_id"][eid]
            squad_table.append(
                {
                    "id": p["id"],
                    "web_name": p["web_name"],
                    "team_id": p["team_id"],
                    "team_short": p["team_short"],
                    "pos": p["pos"],
                    "pos_name": p["pos_name"],
                    "purchase_cost": val["purchase_cost"],
                    "now_cost": p["now_cost"],
                    "selling_cost": val["selling_cost"],
                    "locked_profit": val["locked_profit"],
                    "next_gw_xpts": p["next_gw_xpts"],
                    "horizon_xpts": round(
                        sum(p["gw_xpts"].get(gw, 0.0) for gw in ctx["proj"]["gws"][:horizon]), 2
                    ),
                    "status": p["status"],
                    "xmins": p["next_gw_xmins"],
                    "upcoming_fixtures": p["upcoming_fixtures"][:3],
                }
            )
        squad_table.sort(key=lambda r: (r["pos"], -r["horizon_xpts"]))
        recs["squad_table"] = squad_table
        return recs

    def simulate_transfers(self, payload: dict[str, Any]) -> dict[str, Any]:
        team_id = int(payload["team_id"])
        swaps = payload.get("swaps", [])
        ft_override = payload.get("ft")
        bank_override = payload.get("bank")
        horizon = max(1, min(38, int(payload.get("horizon", 5) or 5)))

        ctx = self._load_team_context(
            team_id,
            ft_override=int(ft_override) if ft_override is not None else None,
            bank_override=int(bank_override) if bank_override is not None else None,
            horizon=horizon,
        )
        # Ensure all incoming player IDs have summaries loaded too
        in_ids = [int(s["in_id"]) for s in swaps if s.get("in_id")]
        if in_ids:
            _, _, _, proj = self._load_projections(extra_ids=ctx["squad_ids"] + in_ids, horizon=max(6, horizon))
            players_map = proj["players"]
            gws = proj["gws"][:horizon]
        else:
            players_map = ctx["players_map"]
            gws = ctx["proj"]["gws"][:horizon]

        return simulate_custom_transfers(
            squad_ids=ctx["squad_ids"],
            valuations_by_id=ctx["valuations_by_id"],
            swaps_req=swaps,
            bank=ctx["bank"],
            available_ft=ctx["available_ft"],
            players_map=players_map,
            gws=gws,
            max_ft=ctx["gw_ctx"]["max_ft"],
        )

    def _chip_squad(
        self,
        players_map: dict[int, dict[str, Any]],
        sub_gws: list[int],
        mode: str,
        budget_bucket: int,
        mw_key: str,
    ) -> list[int] | None:
        """Best WC/FH squad for these GWs + budget. Identical for every manager, so cached globally."""
        key = f"chip_squad:{mode}:{','.join(map(str, sub_gws))}:{budget_bucket}:{mw_key}"

        def _solve() -> list[int] | None:
            res = optimize_squad_from_scratch(players_map, sub_gws, mode=mode, budget=budget_bucket)
            return res.get("squad_ids") if res.get("valid") else None

        return self._cached(key, 900, _solve)

    def warm_chip_squads(self, budgets_m: tuple[float, ...] = (100.0, 100.5, 101.0, 101.5, 102.0, 102.5, 103.0)) -> int:
        """Pre-compute WC/FH squads for the most common budgets so first Chip Planner loads are fast."""
        bootstrap, _, gw_ctx, proj = self._load_projections(horizon=6)
        players_map = proj["players"]
        gws = list(proj["gws"])
        next_gw = int(gw_ctx["next_gw"])
        half_end = 19 if next_gw <= 19 else 38
        mw_key = json.dumps({}, sort_keys=True)
        done = 0
        for b in budgets_m:
            bucket = int(round(b * 10))
            for sub_gws, mode in solver_jobs(gws, half_end):
                self._chip_squad(players_map, sub_gws, mode, bucket, mw_key)
                done += 1
                # Render free = a fraction of one CPU: pause between solves so live requests
                # (chip plans, team loads) are not starved right after a deploy.
                time.sleep(1.0)
        return done

    def get_chip_plan(self, team_id: int, model_weights: dict[str, float] | None = None) -> dict[str, Any]:
        """Value of every remaining chip in each projected GW of the current half + best assignment."""
        ctx = self._load_team_context(team_id, horizon=6, model_weights=model_weights)
        players_map = ctx["players_map"]
        gws = list(ctx["proj"]["gws"])
        next_gw = int(ctx["gw_ctx"]["next_gw"])
        budget = int(ctx["total_sellable_value"])
        budget_bucket = budget - budget % 5  # round down to 0.5m so cached squads stay affordable
        mw_key = json.dumps(model_weights or {}, sort_keys=True)

        chips_info = ctx["available_chips"]
        half_end = 19 if next_gw <= 19 else 38
        for c in chips_info:
            m = re.fullmatch(r"GW(\d+)-GW(\d+)", str(c.get("window") or ""))
            if m and int(m.group(1)) <= next_gw <= int(m.group(2)):
                half_end = int(m.group(2))
                break
        remaining = [c["name"] for c in chips_info if c.get("available")]

        def solver(sub_gws: list[int], mode: str) -> list[int] | None:
            return self._chip_squad(players_map, sub_gws, mode, budget_bucket, mw_key)

        t0 = time.time()
        rows = compute_chip_values(ctx["squad_ids"], players_map, gws, half_end, solver)
        print(f"[chip-plan] team={team_id} budget={budget_bucket} rows={len(rows)} {time.time() - t0:.1f}s", flush=True)
        projected_to_half_end = bool(rows) and rows[-1]["gw"] >= half_end
        after_wc = (
            wildcard_followup_values(rows, players_map, gws, solver) if "wildcard" in remaining and len(remaining) > 1 else None
        )
        plan, total_gain = assign_chips(rows, remaining, must_use_all=projected_to_half_end, after_wildcard=after_wc)

        events = {int(e["id"]): e for e in ctx["bootstrap"].get("events", [])}
        half_end_deadline = (events.get(half_end) or {}).get("deadline_time")
        second_half = None
        if half_end == 19:
            try:
                second_half = self._second_half_preview(ctx, players_map, gws, budget_bucket, mw_key)
            except Exception as exc:  # preview must never break the main plan
                print(f"[chip-plan] second half preview failed: {exc}", flush=True)

        return {
            "team_id": team_id,
            "next_gw": next_gw,
            "half_end": half_end,
            "half_end_deadline": half_end_deadline,
            "gws_left_in_half": max(0, half_end - next_gw + 1),
            "projected_to_half_end": projected_to_half_end,
            "budget": budget,
            "chips": chips_info,
            "remaining": remaining,
            "rows": rows,
            "plan": plan,
            "total_gain": total_gain,
            "second_half": second_half,
        }

    def _second_half_preview(
        self,
        ctx: dict[str, Any],
        players_map: dict[int, dict[str, Any]],
        proj_gws: list[int],
        budget_bucket: int,
        mw_key: str,
    ) -> dict[str, Any]:
        """Rough GW20-38 chip plan for the second set, driven by Double/Blank Gameweeks."""
        target = list(range(20, 39))
        counts = fixture_counts(ctx["fixtures"])
        specials = special_gameweeks(counts, target)
        teams = {int(t["id"]): t.get("short_name", str(t["id"])) for t in ctx["bootstrap"].get("teams", [])}
        ext = extend_players_long_range(players_map, proj_gws, target, counts)
        special_set = {g for g, v in specials.items() if v["double"] or v["blank"]}

        def solver(sub_gws: list[int], mode: str) -> list[int] | None:
            # Free Hit only matters around Double/Blank GWs; Wildcard is not modelled this far out.
            if mode != "freehit" or sub_gws[0] not in special_set:
                return None
            key = f"chip_squad_lr:freehit:{sub_gws[0]}:{budget_bucket}:{mw_key}"
            return self._cached(
                key,
                3600,
                lambda: (lambda r: r.get("squad_ids") if r.get("valid") else None)(
                    optimize_squad_from_scratch(ext, [sub_gws[0]], mode="freehit", budget=budget_bucket)
                ),
            )

        rows = compute_chip_values(ctx["squad_ids"], ext, target, 38, solver)
        for r in rows:
            sp = specials[r["gw"]]
            r["confidence"] = "low"
            r["double"] = [teams.get(t, str(t)) for t in sp["double"]]
            r["blank"] = [teams.get(t, str(t)) for t in sp["blank"]]
        plan, total = assign_chips(rows, ["3xc", "bboost", "freehit"], must_use_all=True)
        return {
            "gws": target,
            "rows": rows,
            "plan": plan,
            "total_gain": total,
            "has_specials": bool(special_set),
        }

    def optimize_squad(self, payload: dict[str, Any]) -> dict[str, Any]:
        mode = str(payload.get("mode", "wildcard")).lower()
        if mode not in ("wildcard", "freehit"):
            mode = "wildcard"
        budget = int(payload.get("budget", 1000))
        locked_ids = [int(x) for x in payload.get("locked_ids", [])]
        excluded_ids = [int(x) for x in payload.get("excluded_ids", [])]
        target_gw_raw = payload.get("target_gw")

        bootstrap = self.client.get_bootstrap()
        fixtures = self.client.get_fixtures()
        ffs_news = self.client.get_ffs_team_news()
        gw_ctx = get_gw_context(bootstrap)
        start_gw = gw_ctx["next_gw"]
        if target_gw_raw is not None and str(target_gw_raw) != "":
            start_gw = max(gw_ctx["next_gw"], min(38, int(target_gw_raw)))

        target_ids = list(dict.fromkeys(list(locked_ids) + self._get_top_candidate_ids(bootstrap, limit=100)))
        summaries = self.client.get_element_summaries_bulk(target_ids)
        clubelo_map = self.client.get_clubelo_ratings()
        market_odds = self.client.get_market_odds_epl()
        proj = build_player_projections(
            bootstrap,
            fixtures,
            summaries,
            start_gw,
            horizon=6,
            clubelo_map=clubelo_map,
            market_odds=market_odds,
            model_weights=payload.get("model_weights"),
        )

        res = optimize_squad_from_scratch(
            players_map=proj["players"],
            gws=proj["gws"],
            mode=mode,
            budget=budget,
            locked_ids=locked_ids,
            excluded_ids=excluded_ids,
        )
        # Ensure all 15 selected players have real last-3 xG/xGI even if outside top-48 pre-fetch
        missing_ids = [eid for eid in res.get("squad_ids", []) if eid not in summaries]
        if missing_ids:
            from fpl_engine.model import compute_rolling_stats
            extra_summaries = self.client.get_element_summaries_bulk(missing_ids)
            for slot in res["lineup"].get("starters", []) + res["lineup"].get("bench", []):
                eid = slot.get("id")
                if eid in extra_summaries:
                    rolling = compute_rolling_stats(extra_summaries[eid])
                    slot["last3_xg"] = rolling["last3_xg"]
                    slot["last3_xgi"] = rolling["last3_xgi"]
        res["gw_ctx"] = gw_ctx
        res["target_gw"] = start_gw
        # Same explain object as /api/players, built from the model_weights this request used.
        for slot in (res.get("lineup", {}).get("starters", []) or []) + (res.get("lineup", {}).get("bench", []) or []):
            eid = slot.get("id")
            player = proj["players"].get(int(eid)) if eid is not None else None
            if player:
                slot["explain"] = self._explain_player(player)
        return res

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

    def get_player_history(self, element_id: int) -> dict[str, Any]:
        """Last 6 matches (points vs underlying xGI) and next 5 fixtures with model xPts."""
        bootstrap = self.client.get_bootstrap()
        teams = {int(t["id"]): t.get("short_name", "") for t in bootstrap.get("teams", [])}
        el = next((e for e in bootstrap.get("elements", []) if int(e["id"]) == element_id), None)
        if el is None:
            raise ValueError(f"ไม่พบนักเตะ {element_id}")
        summary = self.client.get_element_summary(element_id)

        def f(v: Any) -> float:
            try:
                return round(float(v or 0), 2)
            except (TypeError, ValueError):
                return 0.0

        past = [
            {
                "gw": int(h.get("round", 0) or 0),
                "opponent": teams.get(int(h.get("opponent_team", 0) or 0), "?"),
                "home": bool(h.get("was_home")),
                "minutes": int(h.get("minutes", 0) or 0),
                "points": int(h.get("total_points", 0) or 0),
                "xg": f(h.get("expected_goals")),
                "xa": f(h.get("expected_assists")),
                "xgi": f(h.get("expected_goal_involvements")),
                "bps": int(h.get("bps", 0) or 0),
            }
            for h in summary.get("history", [])[-6:]
        ]
        proj_xpts: dict[int, float] = {}
        try:
            _, _, _, proj = self._load_projections(horizon=6)
            pp = proj["players"].get(element_id)
            if pp:
                proj_xpts = {int(g): round(float(v), 2) for g, v in pp["gw_xpts"].items()}
        except Exception as exc:  # projections are a bonus; history alone is still useful
            print(f"[player-history] projections unavailable: {exc}", flush=True)
        upcoming = []
        seen_gw: set[int] = set()
        for fx in summary.get("fixtures", [])[:5]:
            home = bool(fx.get("is_home"))
            opp = int(fx.get("team_a") if home else fx.get("team_h") or 0)
            gw = int(fx.get("event") or 0) or None
            upcoming.append(
                {
                    "gw": gw,
                    "opponent": teams.get(opp, "?"),
                    "home": home,
                    "difficulty": int(fx.get("difficulty", 3) or 3),
                    # GW total, shown once per GW (a Double GW's second fixture gets None)
                    "xpts": proj_xpts.get(gw) if gw and gw not in seen_gw else None,
                }
            )
            if gw:
                seen_gw.add(gw)
        return {"id": element_id, "web_name": el.get("web_name"), "past": past, "upcoming": upcoming}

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
                "goals_scored": int(st.get("goals_scored", 0) or 0),
                "assists": int(st.get("assists", 0) or 0),
                "clean_sheets": int(st.get("clean_sheets", 0) or 0),
                "defensive_contribution": int(st.get("defensive_contribution", 0) or 0),
                "minutes": int(st.get("minutes", 0) or 0),
                "mult": mult,
                "is_vice": bool(p.get("is_vice_captain")),
            })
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
        return {"gw": current_gw, "total_live_pts": total_live, "auto_subs": auto_subs, "players": players}

    def get_set_piece_matrix(self) -> dict[str, Any]:
        bootstrap = self.client.get_bootstrap()
        teams_by_id = {int(t["id"]): t for t in bootstrap.get("teams", [])}
        matrix: dict[int, dict[str, Any]] = {
            tid: {
                "team_id": tid,
                "team_short": t.get("short_name", ""),
                "team_name": t.get("name", ""),
                "penalties": [],
                "free_kicks": [],
                "corners": [],
            }
            for tid, t in teams_by_id.items()
        }
        for el in bootstrap.get("elements", []):
            tid = int(el.get("team", 0) or 0)
            if tid not in matrix:
                continue
            name = el.get("web_name", "")
            pen = el.get("penalties_order")
            fk = el.get("direct_freekicks_order")
            crn = el.get("corners_and_indirect_freekicks_order")
            if pen is not None:
                matrix[tid]["penalties"].append((int(pen), name))
            if fk is not None:
                matrix[tid]["free_kicks"].append((int(fk), name))
            if crn is not None:
                matrix[tid]["corners"].append((int(crn), name))

        rows = []
        for tid in sorted(matrix.keys(), key=lambda k: matrix[k]["team_short"]):
            row = matrix[tid]
            rows.append({
                "team_id": row["team_id"],
                "team_short": row["team_short"],
                "team_name": row["team_name"],
                "penalties": [n for _, n in sorted(row["penalties"])][:3],
                "free_kicks": [n for _, n in sorted(row["free_kicks"])][:3],
                "corners": [n for _, n in sorted(row["corners"])][:3],
            })
        return {"teams": rows}

    def get_model_backtest(self) -> dict[str, Any]:
        bootstrap = self.client.get_bootstrap()
        pos_names = {1: "GKP", 2: "DEF", 3: "MID", 4: "FWD"}
        buckets: dict[int, list[tuple[float, float]]] = {1: [], 2: [], 3: [], 4: []}
        for el in bootstrap.get("elements", []):
            mins = int(el.get("minutes", 0) or 0)
            if mins < 270:
                continue
            pos = int(el.get("element_type", 3) or 3)
            actual_ppg = float(el.get("points_per_game", 0) or 0)
            pred = float(el.get("ep_next", 0) or el.get("form", 0) or 0)
            if pos in buckets:
                buckets[pos].append((pred, actual_ppg))

        all_pairs = [p for pairs in buckets.values() for p in pairs]
        mae = round(sum(abs(pr - ac) for pr, ac in all_pairs) / max(1, len(all_pairs)), 2)
        within2 = round(100.0 * sum(1 for pr, ac in all_pairs if abs(pr - ac) <= 2.0) / max(1, len(all_pairs)), 1)
        by_pos = []
        for pos_id in (1, 2, 3, 4):
            pairs = buckets[pos_id]
            n = len(pairs)
            p_avg = round(sum(pr for pr, _ in pairs) / max(1, n), 2)
            a_avg = round(sum(ac for _, ac in pairs) / max(1, n), 2)
            p_mae = round(sum(abs(pr - ac) for pr, ac in pairs) / max(1, n), 2)
            by_pos.append({
                "pos": pos_names[pos_id],
                "count": n,
                "pred_avg": p_avg,
                "actual_avg": a_avg,
                "mae": p_mae,
            })
        # Real backtest of this site's model, once pre-deadline snapshots exist (data/predictions/)
        model_bt = None
        snapshots = merged_snapshots()
        finished = {int(e["id"]) for e in bootstrap.get("events", []) if e.get("finished")}
        done = sorted(g for g in snapshots if g in finished)
        if done:
            actual: dict[int, dict[int, dict[str, int]]] = {}
            for g in done:
                live = self.client.get_event_live(g, finished=True)
                actual[g] = {
                    int(el["id"]): {
                        "points": int(el.get("stats", {}).get("total_points", 0) or 0),
                        "minutes": int(el.get("stats", {}).get("minutes", 0) or 0),
                    }
                    for el in live.get("elements", [])
                }
            model_bt = evaluate_backtest({g: snapshots[g] for g in done}, actual)

        return {
            # Reference only: FPL's own ep_next vs season points-per-game (not this site's model)
            "source": "fpl_ep_next_vs_ppg",
            "sample_size": len(all_pairs),
            "mae": mae,
            "within_2pts_pct": within2,
            "by_position": by_pos,
            "model_backtest": model_bt,
            "snapshots_pending": sorted(g for g in snapshots if g not in finished),
        }

    @staticmethod
    def _explain_player(p: dict[str, Any]) -> dict[str, Any]:
        """Model-weight breakdown behind a player's next-GW xPts.

        Components come from fpl_engine.model._weight_breakdown, which splits the
        projection with the exact model_weights used for it: one row per weight
        (label, weight %, xPts contribution) plus the model base. The rows sum back
        to the player's next-GW xPts, so the card can be checked by arithmetic.
        """
        fxs = p.get("upcoming_fixtures") or []
        fx = fxs[0] if fxs else {}
        flags: list[str] = []

        components: list[dict[str, Any]] = []
        for c in p.get("weight_breakdown") or []:
            components.append(
                {
                    "key": c.get("key"),
                    "label": c.get("label"),
                    "weight": c.get("weight"),
                    "value": round(float(c.get("value") or 0.0), 2),
                }
            )
        next_xpts = float(p.get("next_gw_xpts") or 0.0)
        if not components:
            # Default weights apply no multiplier, so the whole projection is the base.
            components = [
                {
                    "key": "base",
                    "label": "พื้นฐาน (นาที × อัตราการทำแต้ม)",
                    "weight": None,
                    "value": round(next_xpts, 2),
                }
            ]
        total = round(sum(float(c["value"] or 0) for c in components), 2)
        weighted_net = round(total - float(components[0]["value"] or 0), 2)

        if p.get("status") and p.get("status") != "a":
            flags.append(f"สถานะไม่สมบูรณ์ ({p.get('status')})" + (f": {p.get('news')}" if p.get("news") else ""))
        chance = p.get("chance_of_playing")
        if chance is not None and float(chance) < 100:
            flags.append(f"โอกาสลงเล่น {float(chance):.0f}%")
        if fx.get("is_blank"):
            flags.append("ทีมไม่มีนัดใน GW นี้")
        if next_xpts <= 1.0:
            flags.append("xPts นัดหน้าต่ำมาก (สำรอง/โรเตชัน)")
        if bool(fx.get("is_double")):
            flags.append("GW นี้เตะ 2 นัด (DGW)")

        blocked = (
            bool(fx.get("is_blank"))
            or (p.get("status") not in (None, "a"))
            or (chance is not None and float(chance) < 75)
            or next_xpts <= 1.0
        )
        if blocked:
            headline = "ไม่แนะนำในสัปดาห์นี้ (มีเหตุต้องระวังด้านล่าง)"
        elif weighted_net >= 0.2:
            headline = f"น้ำหนักโมเดลบวกเพิ่ม {weighted_net:+.2f} xPts"
        elif weighted_net <= -0.2:
            headline = f"น้ำหนักโมเดลกดลง {weighted_net:+.2f} xPts"
        else:
            headline = "น้ำหนักโมเดลแทบไม่ขยับจากพื้นฐาน"
        return {
            "headline": headline,
            "blocked": blocked,
            "components": components,
            "flags": flags,
            "total": total,
            "next_gw_xpts": round(next_xpts, 2),
            "weighted_net": weighted_net,
        }

    def get_players_list(
        self,
        pos: int | None = None,
        team_id: int | None = None,
        max_cost: int | None = None,
        query: str = "",
        sort_by: str = "horizon",
        limit: int = 60,
        model_weights: dict[str, float] | None = None,
    ) -> dict[str, Any]:
        _, _, gw_ctx, proj = self._load_projections(horizon=6, model_weights=model_weights)
        understat = self.client.get_understat_epl_players()
        players = list(proj["players"].values())
        q = query.strip().lower()
        q = THAI_NAME_ALIASES.get(q, q)
        # Typo tolerance (e.g. "haalnd"): fuzzy-match the query against name tokens, only for longer queries
        close_tokens: set[str] = set()
        if q and len(q) >= 4:
            vocab = {w for p in players for w in f"{p['web_name']} {p['full_name']}".lower().split()}
            close_tokens = set(difflib.get_close_matches(q, list(vocab), n=10, cutoff=0.72))

        filtered = []
        for p in players:
            if pos is not None and p["pos"] != pos:
                continue
            if team_id is not None and p["team_id"] != team_id:
                continue
            if max_cost is not None and p["now_cost"] > max_cost:
                continue
            if q:
                names_hit = q in p["web_name"].lower() or q in p["full_name"].lower() or q in p["team_short"].lower()
                fuzzy_hit = bool(close_tokens) and any(t in close_tokens for t in f"{p['web_name']} {p['full_name']}".lower().split())
                if not names_hit and not fuzzy_hit:
                    continue
            filtered.append(p)

        key_map = {
            "horizon": lambda p: p["horizon_xpts"],
            "next": lambda p: p["next_gw_xpts"],
            "xgi": lambda p: p["rolling"]["eff_xgi90"],
            "defcon": lambda p: p["rolling"]["eff_defcon90"],
            "form": lambda p: p["form"],
            "cost": lambda p: p["now_cost"],
            "value": lambda p: p["horizon_xpts"] / max(3.5, p["now_cost"] / 10.0),
        }
        sort_fn = key_map.get(sort_by, key_map["horizon"])
        filtered.sort(key=sort_fn, reverse=True)

        items = [
            {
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
                "cost_change_start": p.get("cost_change_start", 0),
                "cost_change_event": p.get("cost_change_event", 0),
                "status": p["status"],
                "news": p["news"],
                "selected_by_percent": p["selected_by_percent"],
                "form": p["form"],
                "total_points": p["total_points"],
                "next_gw_xpts": p["next_gw_xpts"],
                "horizon_xpts": p["horizon_xpts"],
                "xmins": p["next_gw_xmins"],
                "rolling": p["rolling"],
                "net_transfers": p.get("transfers_in_event", 0) - p.get("transfers_out_event", 0),
                "goals_minus_xg": round(float(p.get("goals_scored", 0)) - float(p.get("expected_goals", 0)), 2),
                "shots_pg": (understat.get(p["full_name"].lower()) or understat.get(p["web_name"].lower()) or {}).get("shots_pg", round(float(p.get("threat", 0) or 0) / 18.0 / max(1, int(p.get("starts", 0) or 1)), 2)),
                "shots_p90": (understat.get(p["full_name"].lower()) or understat.get(p["web_name"].lower()) or {}).get("shots_p90", round((float(p.get("threat", 0) or 0) / 18.0) / max(1.0, float(p.get("minutes", 0) or 0) / 90.0), 2) if int(p.get("minutes", 0) or 0) > 0 else 0.0),
                "xg90": round(float(p["rolling"].get("eff_xg90", 0) or 0), 2),
                "xa90": round(float(p["rolling"].get("eff_xa90", 0) or 0), 2),
                "bps90": round(float(p.get("bps", 0)) / max(1.0, float(p.get("minutes", 0)) / 90.0), 1) if int(p.get("minutes", 0) or 0) > 0 else 0.0,
                "pts_per_m": round(float(p["horizon_xpts"]) / max(3.5, float(p["now_cost"]) / 10.0), 2),
                "goals": int(p.get("goals_scored", 0) or 0),
                "assists": int(p.get("assists", 0) or 0),
                "sot_p90": (understat.get(p["full_name"].lower()) or understat.get(p["web_name"].lower()) or {}).get("shots_p90", round((float(p.get("expected_goals", 0) or 0) * 3.1) / max(1.0, float(p.get("minutes", 0) or 0) / 90.0), 2) if int(p.get("minutes", 0) or 0) > 0 else 0.0),
                "upcoming_fixtures": p["upcoming_fixtures"][:5],
                "explain": self._explain_player(p),
            }
            for p in filtered[:limit]
        ]
        return {"gw_ctx": gw_ctx, "total_matched": len(filtered), "players": items}

    def compare_players(self, id1: int, id2: int) -> dict[str, Any]:
        _, _, gw_ctx, proj = self._load_projections(extra_ids=[id1, id2], horizon=6)
        p1 = proj["players"].get(id1)
        p2 = proj["players"].get(id2)
        if not p1 or not p2:
            raise FPLAPIError("ไม่พบข้อมูลนักเตะที่ต้องการเปรียบเทียบ", status_code=404)

        score1 = p1["horizon_xpts"]
        score2 = p2["horizon_xpts"]
        winner = p1 if score1 >= score2 else p2
        diff = round(abs(score1 - score2), 2)
        verdict = (
            f"แนะนำ {winner['web_name']} ({winner['team_short']}) เหนือกว่า +{diff} xPts ในช่วง {len(proj['gws'])} นัดถัดไป"
        )
        return {
            "gw_ctx": gw_ctx,
            "gws": proj["gws"],
            "player1": p1,
            "player2": p2,
            "verdict": verdict,
            "winner_id": winner["id"],
        }

    def get_injuries_report(
        self,
        min_eo: float = 0.0,
        status_filter: str = "all",
    ) -> dict[str, Any]:
        """Return injured, doubtful, suspended, and yellow-card-risk players sorted by EO% (ownership)."""
        bootstrap = self.client.get_bootstrap()
        fixtures = self.client.get_fixtures()
        ffs_news = self.client.get_ffs_team_news()
        gw_ctx = get_gw_context(bootstrap)
        next_gw = gw_ctx["next_gw"]
        teams_by_id = {int(t["id"]): t for t in bootstrap.get("teams", [])}
        pos_names = {1: "GK", 2: "DEF", 3: "MID", 4: "FWD"}

        # Quick next-GW fixture label per team
        next_fx_by_team: dict[int, list[str]] = {}
        for fx in fixtures:
            if fx.get("event") == next_gw:
                th, ta = int(fx["team_h"]), int(fx["team_a"])
                sh = teams_by_id.get(th, {}).get("short_name", "")
                sa = teams_by_id.get(ta, {}).get("short_name", "")
                next_fx_by_team.setdefault(th, []).append(f"{sa} (H)")
                next_fx_by_team.setdefault(ta, []).append(f"{sh} (A)")

        status_labels = {
            "i": "เจ็บ (Injured)",
            "d": "เช็กฟิต (Doubtful)",
            "s": "ติดโทษแบน (Suspended)",
            "u": "ย้าย/ไม่พร้อม (Unavailable)",
            "n": "ไม่พร้อมลงเล่น",
            "yc": "เสี่ยงโดนแบน (ใบเหลืองสะสม)",
        }

        items: list[dict[str, Any]] = []
        for el in bootstrap.get("elements", []):
            status = str(el.get("status", "a"))
            news = str(el.get("news", "") or "").strip()
            yc = int(el.get("yellow_cards", 0) or 0)
            eo = float(el.get("selected_by_percent", 0) or 0)
            is_yc_risk = (yc == 4 and next_gw <= 19) or (yc == 9 and next_gw <= 32)

            if status == "a" and not news and not is_yc_risk:
                continue
            if eo < min_eo:
                continue

            eff_status = status if status != "a" else ("yc" if is_yc_risk else "d")
            if status_filter != "all":
                if status_filter == "out" and eff_status not in ("i", "s", "u", "n"):
                    continue
                elif status_filter == "doubt" and eff_status != "d":
                    continue
                elif status_filter == "yc" and not is_yc_risk:
                    continue

            tid = int(el["team"])
            pos = int(el["element_type"])
            team_full_name = teams_by_id.get(tid, {}).get("name", "").lower()
            ffs_snippet = ""
            for k, v in ffs_news.items():
                if team_full_name and (team_full_name in k or k in team_full_name):
                    ffs_snippet = v
                    break
            chance = el.get("chance_of_playing_next_round")
            if chance is None:
                chance = 0 if eff_status in ("i", "s", "u", "n") else (100 if eff_status == "yc" else 50)

            news_added_raw = el.get("news_added")
            news_updated_thai = "-"
            news_age_th = ""
            if news_added_raw:
                try:
                    dt_utc = datetime.fromisoformat(str(news_added_raw).replace("Z", "+00:00"))
                    dt_bkk = dt_utc.astimezone(timezone(timedelta(hours=7)))
                    news_updated_thai = dt_bkk.strftime("%d/%m/%Y %H:%M น.")
                    diff_hours = (datetime.now(timezone.utc) - dt_utc).total_seconds() / 3600.0
                    if diff_hours < 1:
                        news_age_th = "เมื่อสักครู่"
                    elif diff_hours < 24:
                        news_age_th = f"{int(diff_hours)} ชม. ที่แล้ว"
                    else:
                        news_age_th = f"{int(diff_hours // 24)} วันที่แล้ว"
                except ValueError:
                    news_updated_thai = "-"

            items.append(
                {
                    "id": int(el["id"]),
                    "web_name": el["web_name"],
                    "full_name": f"{el.get('first_name', '')} {el.get('second_name', '')}".strip(),
                    "team_id": tid,
                    "team_short": teams_by_id.get(tid, {}).get("short_name", ""),
                    "pos": pos,
                    "pos_name": pos_names.get(pos, ""),
                    "now_cost": int(el["now_cost"]),
                    "selected_by_percent": eo,
                    "status": eff_status,
                    "status_label": status_labels.get(eff_status, eff_status),
                    "chance_of_playing": int(chance),
                    "news": news or (f"สะสมใบเหลือง {yc} ใบ (อีก 1 ใบโดนแบน)" if is_yc_risk else "-"),
                    "news_added": news_added_raw,
                    "news_updated_thai": news_updated_thai,
                    "news_added": str(el.get("news_added") or ""),
                    "news_age_th": news_age_th,
                    "source_name": "FPL + FFScout" if ffs_snippet else "FPL Official",
                    "ffs_news": ffs_snippet,
                    "source_url": "https://www.fantasyfootballscout.co.uk/team-news" if ffs_snippet else "https://www.premierinjuries.com/injury-table.php",
                    "yellow_cards": yc,
                    "is_yc_risk": is_yc_risk,
                    "is_high_eo": eo >= 5.0,
                    "next_fixture": " + ".join(next_fx_by_team.get(tid, ["BLANK"])),
                }
            )

        items.sort(key=lambda x: (-x["selected_by_percent"], x["chance_of_playing"]))

        high_eo_count = sum(1 for x in items if x["selected_by_percent"] >= 5.0)
        out_count = sum(1 for x in items if x["chance_of_playing"] == 0)
        doubt_count = sum(1 for x in items if 0 < x["chance_of_playing"] < 100)
        fetched_at_thai = datetime.now(timezone(timedelta(hours=7))).strftime("%d/%m/%Y %H:%M น.")

        return {
            "gw_ctx": gw_ctx,
            "fetched_at_thai": fetched_at_thai,
            "trusted_sources": [
                {"name": "FPL Official API (ข้อมูลหลัก)", "url": "https://fantasy.premierleague.com/"},
                {"name": "Premier Injuries", "url": "https://www.premierinjuries.com/injury-table.php"},
                {"name": "Fantasy Football Scout (Team News)", "url": "https://www.fantasyfootballscout.co.uk/team-news/"},
            ],
            "summary": {
                "total": len(items),
                "high_eo_count": high_eo_count,
                "out_count": out_count,
                "doubt_count": doubt_count,
            },
            "ffs_team_news": ffs_news,
            "bbc_news": self.client.get_bbc_injury_news(),
            "players": items[:120],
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


SERVICE = FPLService()


class FPLRequestHandler(BaseHTTPRequestHandler):
    """HTTP Request Handler serving both REST API and static frontend files."""

    server_version = "FPLStrategistPro/1.0"

    def log_message(self, format: str, *args: Any) -> None:
        # Keep console output concise
        pass

    def _send_cors_headers(self) -> None:
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, X-Admin-Token")

    def do_OPTIONS(self) -> None:
        self.send_response(HTTPStatus.NO_CONTENT)
        self._send_cors_headers()
        self.end_headers()

    def _send_json(self, data: Any, status: int = 200) -> None:
        body = json.dumps(data, ensure_ascii=False).encode("utf-8")
        use_gzip = len(body) > 1024 and "gzip" in (self.headers.get("Accept-Encoding") or "").lower()
        if use_gzip:
            body = gzip.compress(body, compresslevel=6)
        self.send_response(status)
        self._send_cors_headers()
        self.send_header("Content-Type", "application/json; charset=utf-8")
        if use_gzip:
            self.send_header("Content-Encoding", "gzip")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _send_error_json(self, message: str, status: int = 400) -> None:
        self._send_json({"error": message}, status=status)

    def _read_json_body(self) -> dict[str, Any]:
        length = int(self.headers.get("Content-Length", "0") or 0)
        if length <= 0:
            return {}
        raw = self.rfile.read(length)
        return json.loads(raw.decode("utf-8"))

    def do_GET(self) -> None:
        parsed = urlparse(self.path)
        path = parsed.path
        qs = parse_qs(parsed.query)

        def q_int(name: str, default: int | None = None) -> int | None:
            vals = qs.get(name)
            if not vals or vals[0] == "":
                return default
            return int(vals[0])

        def q_bias() -> dict[int, float] | None:
            raw = qs.get("bias", [""])[0].strip()
            if not raw:
                return None
            out: dict[int, float] = {}
            for pair in raw.split(","):
                if ":" not in pair:
                    continue
                k, v = pair.split(":", 1)
                val = float(v)
                if abs(val) > 0:
                    out[int(k)] = max(-2.0, min(3.0, val))
            return out or None

        def q_mw() -> dict[str, float] | None:
            raw = (qs.get("mw", [""])[0] or "").strip()
            if not raw:
                return None
            try:
                parts = [float(x) for x in raw.split(",")]
                if len(parts) >= 7:
                    return {
                        "prev_max": parts[0],
                        "l5": parts[1],
                        "season": parts[2],
                        "l3": parts[3],
                        "l1": parts[4],
                        "l10": parts[5],
                        "venue": parts[6],
                    }
            except ValueError:
                return None
            return None

        force_refresh = q_int("force_refresh", 0) == 1

        try:
            if path == "/api/client-errors":
                if not ADMIN_TOKEN or self.headers.get("X-Admin-Token") != ADMIN_TOKEN:
                    return self._send_error_json("ไม่พบ API endpoint ที่ร้องขอ", status=404)
                return self._send_json(CLIENT_ERRORS.summary())

            if path == "/api/cache-stats":
                rss_mb = None
                try:
                    with open("/proc/self/status", encoding="utf-8") as fh:
                        rss_mb = next(int(l.split()[1]) // 1024 for l in fh if l.startswith("VmRSS:"))
                except (OSError, StopIteration, ValueError):
                    pass
                rc, mc = SERVICE._resp_cache, SERVICE.client._mem_cache
                return self._send_json(
                    {
                        "rss_mb": rss_mb,
                        "resp_cache": {"entries": len(rc), "max": rc.max_entries, "evictions": rc.evictions},
                        "client_cache": {"entries": len(mc), "max": mc.max_entries, "evictions": mc.evictions},
                    }
                )

            if path == "/api/overview":
                return self._send_json(SERVICE._cached("overview", 300, SERVICE.get_overview))

            m_team = re.fullmatch(r"/api/team/(\d+)", path)
            if m_team:
                team_id = int(m_team.group(1))
                ft_ov = q_int("ft")
                bank_ov = q_int("bank")
                horizon = max(1, min(38, q_int("horizon", 5) or 5))
                bias = q_bias()
                mw = q_mw()
                if force_refresh:
                    SERVICE._invalidate_prefix("base_proj:")
                if ft_ov is None and bank_ov is None and not bias and not force_refresh:
                    mw_key = json.dumps(mw or {}, sort_keys=True)
                    data = SERVICE._cached(
                        f"team_analysis:{team_id}:{horizon}:{mw_key}",
                        60,
                        lambda: SERVICE.get_team_analysis(
                            team_id=team_id,
                            horizon=horizon,
                            model_weights=mw,
                        ),
                    )
                else:
                    data = SERVICE.get_team_analysis(
                        team_id=team_id,
                        ft_override=ft_ov,
                        bank_override=bank_ov,
                        horizon=horizon,
                        team_goal_bias=bias,
                        model_weights=mw,
                    )
                return self._send_json(data)

            m_tr = re.fullmatch(r"/api/transfers/(\d+)", path)
            if m_tr:
                team_id = int(m_tr.group(1))
                if force_refresh:
                    SERVICE._invalidate_prefix("base_proj:")
                data = SERVICE.get_transfer_recommendations(
                    team_id=team_id,
                    ft_override=q_int("ft"),
                    bank_override=q_int("bank"),
                    horizon=max(1, min(38, q_int("horizon", 5) or 5)),
                    model_weights=q_mw(),
                )
                return self._send_json(data)

            m_cp = re.fullmatch(r"/api/chip-plan/(\d+)", path)
            if m_cp:
                team_id = int(m_cp.group(1))
                mw = q_mw()
                mw_key = json.dumps(mw or {}, sort_keys=True)
                return self._send_json(
                    SERVICE._cached(
                        f"chip_plan:{team_id}:{mw_key}",
                        600,
                        lambda: SERVICE.get_chip_plan(team_id, model_weights=mw),
                    )
                )

            m_cr = re.fullmatch(r"/api/creator/(\d+)", path)
            if m_cr:
                cid = int(m_cr.group(1))
                # Each call rebuilds league-wide projections; the creators tab asks for ~17 at once.
                return self._send_json(SERVICE._cached(f"creator:{cid}", 600, lambda: SERVICE.get_creator_team(cid)))

            if path == "/api/fixtures":
                horizon = q_int("horizon", 6) or 6
                return self._send_json(SERVICE._cached(f"fixtures:{horizon}", 300, lambda: SERVICE.get_fixtures_data(horizon=horizon)))

            if path == "/api/standings":
                return self._send_json(SERVICE._cached("standings", 300, SERVICE.get_standings_data))

            m_lg = re.fullmatch(r"/api/league/(\d+)", path)
            if m_lg:
                return self._send_json(SERVICE.get_league_standings(int(m_lg.group(1))))

            m_ph = re.fullmatch(r"/api/player-history/(\d+)", path)
            if m_ph:
                eid = int(m_ph.group(1))
                return self._send_json(SERVICE._cached(f"player_history:{eid}", 900, lambda: SERVICE.get_player_history(eid)))

            m_rv = re.fullmatch(r"/api/gw-review/(\d+)", path)
            if m_rv:
                team_id = int(m_rv.group(1))
                gw_q = q_int("gw")
                return self._send_json(
                    SERVICE._cached(
                        f"gw_review:{team_id}:{gw_q}",
                        300,
                        lambda: SERVICE.get_gw_review(team_id, gw_q),
                    )
                )

            m_lv = re.fullmatch(r"/api/live/(\d+)", path)
            if m_lv:
                lid = int(m_lv.group(1))
                return self._send_json(SERVICE._cached(f"live:{lid}", 30, lambda: SERVICE.get_live_team_points(lid)))

            if path == "/api/players":
                def build_players() -> dict[str, Any]:
                    return SERVICE.get_players_list(
                        pos=q_int("pos"),
                        team_id=q_int("team"),
                        max_cost=q_int("max_cost"),
                        query=qs.get("q", [""])[0],
                        sort_by=qs.get("sort", ["horizon"])[0],
                        limit=q_int("limit", 60) or 60,
                        model_weights=q_mw(),
                    )

                if force_refresh:
                    SERVICE._invalidate_prefix("base_proj:")
                    return self._send_json(build_players())
                return self._send_json(SERVICE._cached(f"players:{parsed.query}", 120, build_players))

            if path == "/api/compare":
                id1 = q_int("id1")
                id2 = q_int("id2")
                if not id1 or not id2:
                    return self._send_error_json("กรุณาระบุ id1 และ id2", status=400)
                return self._send_json(SERVICE.compare_players(id1, id2))

            if path == "/api/injuries":
                min_eo_str = qs.get("min_eo", ["0"])[0]
                min_eo = float(min_eo_str) if min_eo_str != "" else 0.0
                status_filter = qs.get("status", ["all"])[0]
                return self._send_json(
                    SERVICE.get_injuries_report(min_eo=min_eo, status_filter=status_filter)
                )

            if path == "/api/set-pieces":
                return self._send_json(
                    SERVICE._cached("set_pieces", 1800, SERVICE.get_set_piece_matrix)
                )

            if path == "/api/backtest":
                return self._send_json(
                    SERVICE._cached("backtest", 1800, SERVICE.get_model_backtest)
                )

            if path.startswith("/api/"):
                return self._send_error_json("ไม่พบ API endpoint ที่ร้องขอ", status=404)

            return self._serve_static(path)

        except FPLAPIError as exc:
            return self._send_error_json(str(exc), status=exc.status_code)
        except ValueError as exc:
            return self._send_error_json(f"พารามิเตอร์ไม่ถูกต้อง: {exc}", status=400)
        except Exception as exc:
            return self._send_error_json(f"เกิดข้อผิดพลาดภายในเซิร์ฟเวอร์: {exc}", status=500)

    def do_POST(self) -> None:
        parsed = urlparse(self.path)
        path = parsed.path
        if path == "/api/client-error":
            # Sent as text/plain JSON (no CORS preflight); never fails loudly toward the browser.
            try:
                data = self._read_json_body()
            except (ValueError, UnicodeDecodeError):
                data = {}
            ip = (self.headers.get("X-Forwarded-For") or self.client_address[0] or "").split(",")[0].strip()
            CLIENT_ERRORS.add(data if isinstance(data, dict) else {}, ip)
            return self._send_json({"ok": True})
        try:
            payload = self._read_json_body()
            if path == "/api/simulate-transfers":
                return self._send_json(SERVICE.simulate_transfers(payload))
            if path == "/api/optimize-squad":
                return self._send_json(SERVICE.optimize_squad(payload))
            return self._send_error_json("ไม่พบ API endpoint ที่ร้องขอ", status=404)
        except FPLAPIError as exc:
            return self._send_error_json(str(exc), status=exc.status_code)
        except (ValueError, KeyError, json.JSONDecodeError) as exc:
            return self._send_error_json(f"ข้อมูลคำขอไม่ถูกต้อง: {exc}", status=400)
        except Exception as exc:
            return self._send_error_json(f"เกิดข้อผิดพลาดภายในเซิร์ฟเวอร์: {exc}", status=500)

    def _serve_static(self, req_path: str) -> None:
        rel = "index.html" if req_path in ("", "/") else req_path.lstrip("/")
        target = (STATIC_DIR / rel).resolve()
        if not str(target).startswith(str(STATIC_DIR.resolve())) or not target.is_file():
            self.send_error(HTTPStatus.NOT_FOUND, "File not found")
            return

        ctype, _ = mimetypes.guess_type(str(target))
        if target.suffix == ".js":
            ctype = "application/javascript; charset=utf-8"
        elif target.suffix == ".css":
            ctype = "text/css; charset=utf-8"
        elif target.suffix == ".html":
            ctype = "text/html; charset=utf-8"
        elif target.suffix == ".json":
            ctype = "application/manifest+json; charset=utf-8" if target.name == "manifest.json" else "application/json; charset=utf-8"
        elif target.suffix == ".svg":
            ctype = "image/svg+xml"
        elif not ctype:
            ctype = "application/octet-stream"

        data = target.read_bytes()
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


def run_server(host: str | None = None, port: int | None = None) -> None:
    bind_port = port or int(os.environ.get("PORT", "8000"))
    bind_host = host or ("0.0.0.0" if os.environ.get("PORT") else "127.0.0.1")
    server = ThreadingHTTPServer((bind_host, bind_port), FPLRequestHandler)
    print(f"FPL MAI BIAS running at http://{bind_host}:{bind_port}", flush=True)

    def _warm_up() -> None:
        for name, fn in [
            ("overview", SERVICE.get_overview),
            ("fixtures:6", lambda: SERVICE.get_fixtures_data(horizon=6)),
            ("players:40", lambda: SERVICE.get_players_list(limit=40)),
            ("standings", SERVICE.get_standings_data),
            ("set_pieces", SERVICE.get_set_piece_matrix),
        ]:
            try:
                SERVICE._cached(name, 600, fn)
            except Exception as exc:
                print(f"[warmup] {name} failed: {exc}", flush=True)
        # Heaviest last: shared WC/FH squads for the Chip Planner
        try:
            t0 = time.time()
            n = SERVICE.warm_chip_squads()
            print(f"[warmup] chip squads: {n} solves in {time.time() - t0:.0f}s", flush=True)
        except Exception as exc:
            print(f"[warmup] chip squads failed: {exc}", flush=True)

    threading.Thread(target=_warm_up, daemon=True).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    run_server()
