"""ServiceCore: response cache, projections and team-context loading shared by every mixin."""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
import json
import os
import threading
import time
from typing import Any

from fpl_engine.client import FPLClient, get_gw_context
from fpl_engine.lru import LRUDict
from fpl_engine.penalties import load_pens_taken
from fpl_engine.model import build_player_projections
from fpl_engine.valuation import (
    get_available_chips,
    infer_free_transfers,
    reconstruct_squad_valuations,
)

RESP_CACHE_MAX_ENTRIES = int(os.environ.get("RESP_CACHE_MAX_ENTRIES", "600"))
RESP_CACHE_MAX_STALE_S = 6 * 3600  # never serve a stale-while-revalidate answer older than this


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

class ServiceCore:
    """High-level orchestrator combining FPLClient, Valuation, Model, and Optimizer."""

    def __init__(self, client: FPLClient | None = None) -> None:
        self.client = client or FPLClient()
        # Bounded: per-team keys (team_analysis:<id>, chip_plan:<id>, ...) would otherwise grow forever.
        self._resp_cache: LRUDict = LRUDict(max_entries=RESP_CACHE_MAX_ENTRIES)
        self._refreshing_keys: set[str] = set()
        self._cache_meta_lock = threading.Lock()
        self._key_locks: dict[str, threading.Lock] = {}
        # Thread-local set of cache keys currently being computed on THIS thread.
        # Detects re-entrant _cached() calls with the same key so they bypass the
        # single-flight lock instead of self-deadlocking.
        self._reentrant_guard: threading.local = threading.local()

    def _get_key_lock(self, key: str) -> threading.Lock:
        with self._cache_meta_lock:
            lock = self._key_locks.get(key)
            if lock is None:
                if len(self._key_locks) > RESP_CACHE_MAX_ENTRIES * 2:
                    self._key_locks.clear()
                lock = threading.Lock()
                self._key_locks[key] = lock
            return lock

    def _cached(self, key: str, ttl: int, fn: Any, max_stale: int | None = None) -> Any:
        now = time.time()
        stale_window = max(ttl, max_stale) if max_stale is not None else max(ttl, RESP_CACHE_MAX_STALE_S)
        hit = self._resp_cache.get(key)
        if hit and now - hit[0] > stale_window:
            hit = None  # too old to serve even as stale: recompute synchronously
        if hit:
            if now - hit[0] < ttl:
                return hit[1]
            # Stale-while-revalidate: return stale immediately and refresh in background
            with self._cache_meta_lock:
                should_refresh = key not in self._refreshing_keys
                if should_refresh:
                    self._refreshing_keys.add(key)
            if should_refresh:
                def _bg_refresh() -> None:
                    try:
                        val = fn()
                        self._resp_cache[key] = (time.time(), val)
                    except Exception as exc:
                        print(f"[cache bg refresh failed] {key}: {exc}", flush=True)
                    finally:
                        with self._cache_meta_lock:
                            self._refreshing_keys.discard(key)

                threading.Thread(target=_bg_refresh, daemon=True).start()
            return hit[1]
        # Single-flight lock on cold miss prevents thundering herd after spin-down.
        lock = self._get_key_lock(key)
        active = self._active_keys()
        if key in active:
            # Re-entrant call on the same thread: this thread already holds the
            # single-flight lock for `key`. Acquiring it again would self-deadlock,
            # so bypass the lock and compute directly instead.
            print(f"[cache re-entrant bypass] {key}", flush=True)
            return fn()
        active.add(key)
        try:
            with lock:
                now = time.time()
                hit = self._resp_cache.get(key)
                if hit and now - hit[0] < stale_window:
                    return hit[1]
                val = fn()
                self._resp_cache[key] = (time.time(), val)
                return val
        finally:
            active.discard(key)

    def _active_keys(self) -> set[str]:
        """Thread-local set of cache keys being computed on the current thread."""
        active = getattr(self._reentrant_guard, "active", None)
        if active is None:
            active = set()
            self._reentrant_guard.active = active
        return active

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

    def _data_fingerprint(self) -> str:
        """Cheap key that changes when FPL data that feeds xPts changes (prices, status, results)."""
        bootstrap = self.client.get_bootstrap()
        fixtures = self.client.get_fixtures()
        els = bootstrap.get("elements", [])
        h = hash(
            (
                len(els),
                sum(int(e.get("now_cost", 0) or 0) for e in els),
                sum(int(e.get("total_points", 0) or 0) for e in els),
                tuple(str(e.get("status", "")) + str(e.get("chance_of_playing_next_round")) for e in els),
                tuple(int(e.get("team", 0) or 0) for e in els),
                sum(1 for f in fixtures if f.get("finished")),
                tuple((f.get("event"), f.get("kickoff_time")) for f in fixtures),
            )
        )
        return format(h & 0xFFFFFFFF, "08x")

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
            # The odds feed and the FPL player summaries are independent.
            with ThreadPoolExecutor(max_workers=1) as pool:
                odds_request = pool.submit(self.client.get_market_odds_epl)
                summaries = self.client.get_element_summaries_bulk(target_ids)
                market_odds = odds_request.result()
            proj = build_player_projections(
                bootstrap,
                fixtures,
                summaries,
                gw_ctx["next_gw"],
                horizon=horizon,
                team_goal_bias=team_goal_bias,
                market_odds=market_odds,
                model_weights=model_weights,
                pens_taken=load_pens_taken(bootstrap),
            )
            proj["goal_sources_note"] = (
                "แหล่งข้อมูลทำนายประตู: Sharp Market Odds 65% • FPL Official 35% • สกอร์/CS: Dixon-Coles"
                if proj.get("odds_active")
                else "แหล่งข้อมูลทำนายประตู: FPL Official 55% • League Prior 45% • สกอร์/CS: Dixon-Coles"
            )
            return bootstrap, fixtures, gw_ctx, proj

        def _compute_shared() -> tuple[dict[str, Any], list[dict[str, Any]], dict[str, Any], dict[str, Any]]:
            nonlocal extra_ids
            saved, extra_ids = extra_ids, []
            try:
                return _compute()
            finally:
                extra_ids = saved

        if team_goal_bias:
            return _compute()

        # Shared league-wide projection (top candidates), keyed by a data fingerprint so it is
        # rebuilt only when FPL data actually changes. Squad / compare players without a rolling
        # summary in the shared build are then projected on their own and merged in, so the
        # result no longer depends on which team happened to warm the cache first.
        mw_key = json.dumps(model_weights or {}, sort_keys=True)
        fp = self._data_fingerprint()
        bootstrap, fixtures, gw_ctx, base = self._cached(
            f"base_proj:{horizon}:{include_candidates}:{mw_key}:{fp}", 900, _compute_shared
        )
        have = set(base.get("summary_ids") or ())
        missing = [int(i) for i in dict.fromkeys(extra_ids or []) if int(i) not in have]
        if not missing:
            return bootstrap, fixtures, gw_ctx, base
        summaries = self.client.get_element_summaries_bulk(missing)
        patch = build_player_projections(
            bootstrap,
            fixtures,
            summaries,
            gw_ctx["next_gw"],
            horizon=horizon,
            model_weights=model_weights,
            only_ids=set(missing),
            precomputed=base,
            pens_taken=load_pens_taken(bootstrap),
        )
        merged = dict(base)
        merged["players"] = {**base["players"], **patch["players"]}
        merged["summary_ids"] = sorted(have | set(missing))
        return bootstrap, fixtures, gw_ctx, merged

    def _load_team_context(
        self,
        team_id: int,
        ft_override: int | None = None,
        bank_override: int | None = None,
        horizon: int = 5,
        team_goal_bias: dict[int, float] | None = None,
        include_candidates: bool = True,
        model_weights: dict[str, float] | None = None,
        sim_swaps: list[tuple[int, int]] | None = None,
    ) -> dict[str, Any]:
        with ThreadPoolExecutor(max_workers=4) as pool:
            f_bootstrap = pool.submit(self.client.get_bootstrap)
            f_entry = pool.submit(self.client.get_entry, team_id)
            f_hist = pool.submit(self.client.get_entry_history, team_id)
            f_tr = pool.submit(self.client.get_entry_transfers, team_id)
            bootstrap = f_bootstrap.result()
            gw_ctx = get_gw_context(bootstrap)
            current_gw = gw_ctx["current_gw"]
            next_gw = gw_ctx["next_gw"]
            f_picks = pool.submit(self.client.get_entry_picks, team_id, current_gw)
            entry = f_entry.result()
            history = f_hist.result()
            transfers = f_tr.result()
            picks_data = f_picks.result()

        freehit_rollback = False
        if picks_data.get("active_chip") == "freehit" and current_gw > 1:
            picks_data = self.client.get_entry_picks(team_id, current_gw - 1)
            freehit_rollback = True

        picks = [dict(p) for p in picks_data.get("picks", [])]
        # Transfers already made for the upcoming GW (before its deadline) are public in
        # /entry/{id}/transfers/ but not yet in the picks: apply them to squad, bank and FT.
        pending_transfers = []
        if next_gw and next_gw != current_gw:
            pending_transfers = sorted(
                (t for t in transfers if int(t.get("event") or 0) == next_gw),
                key=lambda t: str(t.get("time") or ""),
            )
        pending_bank_delta = 0
        for t in pending_transfers:
            out_id, in_id = int(t["element_out"]), int(t["element_in"])
            for pk in picks:
                if int(pk["element"]) == out_id:
                    pk["element"] = in_id
                    break
            pending_bank_delta += int(t.get("element_out_cost") or 0) - int(t.get("element_in_cost") or 0)
        elements_by_id = {int(e["id"]): e for e in bootstrap.get("elements", [])}
        chips_history = history.get("chips", [])
        # Sandbox deals the user already simulated: apply them on top (selling price from
        # the pre-deal valuations, buy at current price) so recommendations start from there.
        sim_applied: list[tuple[int, int]] = []
        sim_bank_delta = 0
        if sim_swaps:
            pre_vals = {
                v["element"]: v for v in reconstruct_squad_valuations(picks, elements_by_id, transfers, chips_history)
            }
            transfers = list(transfers)
            for out_id, in_id in sim_swaps:
                pk = next((pk for pk in picks if int(pk["element"]) == out_id), None)
                if pk is None or in_id not in elements_by_id or any(int(x["element"]) == in_id for x in picks):
                    continue
                in_cost = int(elements_by_id[in_id].get("now_cost") or 0)
                sim_bank_delta += int(pre_vals.get(out_id, {}).get("selling_cost") or 0) - in_cost
                pk["element"] = in_id
                transfers.append(
                    {"element_in": in_id, "element_out": out_id, "element_in_cost": in_cost,
                     "element_out_cost": int(elements_by_id.get(out_id, {}).get("now_cost") or 0),
                     "event": next_gw, "time": "9999-sim"}
                )
                sim_applied.append((out_id, in_id))
        squad_ids = [int(p["element"]) for p in picks]

        _, fixtures, _, proj = self._load_projections(
            extra_ids=squad_ids,
            horizon=max(6, horizon),
            team_goal_bias=team_goal_bias,
            include_candidates=include_candidates,
            model_weights=model_weights,
        )
        players_map = proj["players"]

        history_current = history.get("current", [])

        valuations = reconstruct_squad_valuations(picks, elements_by_id, transfers, chips_history)
        valuations_by_id = {v["element"]: v for v in valuations}

        inferred_ft = infer_free_transfers(history_current, chips_history, max_ft=gw_ctx["max_ft"])
        inferred_ft = max(0, inferred_ft - len(pending_transfers))
        available_ft = max(0, min(gw_ctx["max_ft"], ft_override)) if ft_override is not None else inferred_ft
        sim_hit = max(0, len(sim_applied) - available_ft) * 4
        available_ft = max(0, available_ft - len(sim_applied))

        entry_bank = int(picks_data.get("entry_history", {}).get("bank", 0) or 0) + pending_bank_delta
        bank = max(0, bank_override) if bank_override is not None else entry_bank
        bank = max(0, bank + sim_bank_delta)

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
            "sim_applied": [{"out": o, "in": i} for o, i in sim_applied],
            "sim_hit": sim_hit,
            "pending_transfers": [
                {
                    "out": int(t["element_out"]),
                    "in": int(t["element_in"]),
                    "out_name": elements_by_id.get(int(t["element_out"]), {}).get("web_name", ""),
                    "in_name": elements_by_id.get(int(t["element_in"]), {}).get("web_name", ""),
                }
                for t in pending_transfers
            ],
        }

    def get_overview(self, model_weights: dict[str, float] | None = None) -> dict[str, Any]:
        # Same model weights as the team view, so xPts agree across every tab
        bootstrap, fixtures, gw_ctx, proj = self._load_projections(horizon=6, model_weights=model_weights)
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
                "form": round(float(p.get("form", 0.0) or 0.0), 1),
                "selected_by_percent": p.get("selected_by_percent", 0.0),
                "penalties_order": p.get("penalties_order"),
                "direct_freekicks_order": p.get("direct_freekicks_order"),
                "cs_prob": p.get("cs_prob", 0.0),
                "pos": p["pos"],
                "pos_name": p["pos_name"],
                "now_cost": p["now_cost"],
                "next_gw_xpts": p["next_gw_xpts"],
                "horizon_xpts": p["horizon_xpts"],
                "status": p["status"],
                "yellow_cards": int(p.get("yellow_cards", 0) or 0),
                "next_fx": ((p.get("upcoming_fixtures") or [{}])[0] or {}).get("label"),
                "next_fdr": ((p.get("upcoming_fixtures") or [{}])[0] or {}).get("fdr"),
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
