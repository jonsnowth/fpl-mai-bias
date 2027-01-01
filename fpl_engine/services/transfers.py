"""Transfers, chip plan and squad optimizer endpoints."""

from __future__ import annotations

import json
import re
import time
from typing import Any

from fpl_engine.chips import (
    assign_chips,
    compute_chip_values,
    extend_players_long_range,
    wildcard_followup_values,
    fixture_counts,
    solver_jobs,
    special_gameweeks,
)
from fpl_engine.client import get_gw_context
from fpl_engine.model import build_player_projections
from fpl_engine.multi_gw_optimizer import optimize_multi_gw_joint
from fpl_engine.optimizer import (
    optimize_squad_from_scratch,
    recommend_transfers,
    simulate_custom_transfers,
)


class TransfersMixin:
    def get_transfer_recommendations(
        self,
        team_id: int,
        ft_override: int | None = None,
        bank_override: int | None = None,
        horizon: int = 5,
        team_goal_bias: dict[int, float] | None = None,
        model_weights: dict[str, float] | None = None,
        sim_swaps: list[tuple[int, int]] | None = None,
    ) -> dict[str, Any]:
        started = time.perf_counter()
        ctx = self._load_team_context(
            team_id,
            ft_override,
            bank_override,
            horizon=max(8, horizon),
            include_candidates=True,
            team_goal_bias=team_goal_bias,
            model_weights=model_weights,
            sim_swaps=sim_swaps,
        )
        context_ready = time.perf_counter()
        recs = recommend_transfers(
            squad_ids=ctx["squad_ids"],
            valuations_by_id=ctx["valuations_by_id"],
            bank=ctx["bank"],
            available_ft=ctx["available_ft"],
            players_map=ctx["players_map"],
            gws=ctx["proj"]["gws"],
            horizon=horizon,
            max_ft=ctx["gw_ctx"]["max_ft"],
            available_chips=ctx.get("available_chips"),
        )
        search_ready = time.perf_counter()
        print(
            f"[transfers] context_ms={(context_ready - started) * 1000:.0f} "
            f"search_ms={(search_ready - context_ready) * 1000:.0f} horizon={horizon}",
            flush=True,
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
        recs["sim_applied"] = ctx.get("sim_applied", [])
        recs["sim_hit"] = ctx.get("sim_hit", 0)
        return recs

    def simulate_transfers(self, payload: dict[str, Any], model_weights: dict[str, float] | None = None) -> dict[str, Any]:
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
            model_weights=model_weights,
        )
        # Ensure all incoming player IDs have summaries loaded too
        in_ids = [int(s["in_id"]) for s in swaps if s.get("in_id")]
        if in_ids:
            _, _, _, proj = self._load_projections(
                extra_ids=ctx["squad_ids"] + in_ids, horizon=max(6, horizon), model_weights=model_weights
            )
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

    def get_multi_gw_plan(
        self,
        team_id: int,
        horizon: int = 6,
        chips: list[str] | None = None,
        ft_override: int | None = None,
        bank_override: int | None = None,
        model_weights: dict[str, float] | None = None,
        locked_ids: list[int] | None = None,
        banned_ids: list[int] | None = None,
        pinned_chips: dict[str, int] | None = None,
    ) -> dict[str, Any]:
        """Jointly optimize transfers and chips over 6-8 GW comparing 3 strategies."""
        hz = max(2, min(8, int(horizon)))
        ctx = self._load_team_context(
            team_id,
            ft_override=ft_override,
            bank_override=bank_override,
            horizon=max(6, hz),
            include_candidates=True,
            model_weights=model_weights,
        )
        players_map = ctx["players_map"]
        gws = list(ctx["proj"]["gws"][:hz])
        mw_key = json.dumps(model_weights or {}, sort_keys=True)
        chips_info = ctx["available_chips"]
        allowed_chips = (
            [c["name"] for c in chips_info if c.get("available")]
            if chips is None
            else list(chips)
        )
        locked_clean = list(dict.fromkeys(int(x) for x in (locked_ids or [])))
        banned_clean = list(dict.fromkeys(int(x) for x in (banned_ids or [])))
        has_constraints = bool(locked_clean or banned_clean)

        def chip_solver(sub_gws: list[int], mode: str, budget: int) -> list[int] | None:
            bucket = int(budget) - (int(budget) % 5)
            if has_constraints:
                res = optimize_squad_from_scratch(
                    players_map,
                    sub_gws,
                    mode=mode,
                    budget=bucket,
                    locked_ids=locked_clean if mode == "wildcard" else None,
                    excluded_ids=banned_clean or None,
                )
                return res.get("squad_ids") if res.get("valid") else None
            return self._chip_squad(players_map, sub_gws, mode, bucket, mw_key)

        t0 = time.time()
        res = optimize_multi_gw_joint(
            squad_ids=ctx["squad_ids"],
            valuations_by_id=ctx["valuations_by_id"],
            bank=ctx["bank"],
            available_ft=ctx["available_ft"],
            players_map=players_map,
            gws=gws,
            allowed_chips=allowed_chips,
            chip_solver=chip_solver,
            max_ft=ctx["gw_ctx"]["max_ft"],
            locked_ids=locked_clean or None,
            banned_ids=banned_clean or None,
            pinned_chips=pinned_chips,
        )
        print(
            f"[multi-gw-plan] team={team_id} hz={hz} chips={allowed_chips} pins={pinned_chips} {time.time() - t0:.2f}s",
            flush=True,
        )
        res["team_id"] = int(team_id)
        res["available_chips_info"] = chips_info
        return res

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
        clubelo_map = None  # ClubElo dropped from the goal model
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
