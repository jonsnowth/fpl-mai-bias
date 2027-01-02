"""Player endpoints: scout list, history, compare, injuries, set pieces, model backtest."""

from __future__ import annotations

from pathlib import Path
import json
import difflib
import unicodedata
from datetime import datetime, timedelta, timezone
from typing import Any

from fpl_engine.client import FPLAPIError, get_gw_context
from fpl_engine.backtest import (
    calibrate_model_weights,
    walk_forward_blend,
    evaluate as evaluate_backtest,
    merged_snapshots,
)
from fpl_engine.model import minutes_scenarios
from fpl_engine.services.core import THAI_NAME_ALIASES


# Match the Scout input's accent folding without discarding Thai vowel signs.
_SEARCH_CHARS = str.maketrans({"ø": "o", "ß": "ss", "æ": "ae", "œ": "oe", "đ": "d", "ð": "d", "þ": "th"})


def _search_text(value: str) -> str:
    decomposed = unicodedata.normalize("NFD", value.lower())
    return "".join(c for c in decomposed if not "\u0300" <= c <= "\u036f").translate(_SEARCH_CHARS)


def _search_players(players: list[dict[str, Any]], query: str) -> list[dict[str, Any]]:
    q = _search_text(query.strip())
    q = THAI_NAME_ALIASES.get(q, q)
    if not q:
        return players
    names = [(p, _search_text(p["web_name"]), _search_text(p["full_name"])) for p in players]
    matches = [p for p, web, full in names if q in web or q in full or q in p["team_short"].lower()]
    # Keep an exact name search precise even when filters exclude the matching player.
    if matches or len(q) < 4:
        return matches
    tokens = [(p, (web + " " + full).split()) for p, web, full in names]
    vocab = {word for _, words in tokens for word in words}
    close = set(difflib.get_close_matches(q, sorted(vocab), n=10, cutoff=0.72))
    return [p for p, words in tokens if not close.isdisjoint(words)]


class PlayersMixin:
    def get_player_history(self, element_id: int, model_weights: dict[str, float] | None = None) -> dict[str, Any]:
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
        explain: dict[str, Any] | None = None
        try:
            _, _, _, proj = self._load_projections(horizon=6, model_weights=model_weights)
            pp = proj["players"].get(element_id)
            if pp:
                proj_xpts = {int(g): round(float(v), 2) for g, v in pp["gw_xpts"].items()}
                explain = self._explain_player(pp)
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
        out: dict[str, Any] = {"id": element_id, "web_name": el.get("web_name"), "past": past, "upcoming": upcoming}
        if explain is not None:
            out["explain"] = explain
        return out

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

    def get_model_gw_eval(self, gw: int | None = None) -> dict[str, Any]:
        """Feature #7: Expose evaluate_gw_snapshot() for paired pre+actuals GW snapshots."""
        import re
        from fpl_engine.backtest import evaluate_gw_snapshot

        sdir = Path(".bt_cache/snapshots")
        paired: list[int] = []
        if sdir.exists():
            pre_re = re.compile(r"^gw(\d+)_pre\.json\.gz$")
            act_re = re.compile(r"^gw(\d+)_actuals\.json\.gz$")
            pre_gws = {int(m.group(1)) for fp in sdir.iterdir() if (m := pre_re.match(fp.name))}
            act_gws = {int(m.group(1)) for fp in sdir.iterdir() if (m := act_re.match(fp.name))}
            paired = sorted(pre_gws & act_gws, reverse=True)

        if not paired:
            return {
                "available_gws": [],
                "gw": None,
                "evaluation": None,
                "message": "ยังไม่มีคู่ไฟล์ pre + actuals (รอเก็บ gw16_actuals.json.gz หลังจบ GW16)",
            }

        target_gw = int(gw) if (gw is not None and int(gw) in paired) else paired[0]
        evaluation = evaluate_gw_snapshot(target_gw, snapshots_dir=sdir)
        return {
            "available_gws": paired,
            "gw": target_gw,
            "evaluation": evaluation,
            "message": None,
        }

    @staticmethod
    def _build_gw_eval_summary() -> dict[str, Any] | None:
        """Aggregate paired pre/actuals GW snapshot evaluations; None if unavailable or on error."""
        try:
            import re
            from fpl_engine.backtest import evaluate_gw_snapshot

            sdir = Path(".bt_cache/snapshots")
            if not sdir.exists():
                return None
            pre_re = re.compile(r"^gw(\d+)_pre\.json\.gz$")
            act_re = re.compile(r"^gw(\d+)_actuals\.json\.gz$")
            pre_gws = {int(m.group(1)) for fp in sdir.iterdir() if (m := pre_re.match(fp.name))}
            act_gws = {int(m.group(1)) for fp in sdir.iterdir() if (m := act_re.match(fp.name))}
            paired = sorted(pre_gws & act_gws)
            if not paired:
                return None

            per_gw: list[dict[str, Any]] = []
            weighted: dict[str, float] = {"abs": 0.0, "sq": 0.0, "err": 0.0, "n": 0.0}
            xmins_w: dict[str, float] = {"abs": 0.0, "err": 0.0, "n": 0.0}
            variant_w: dict[str, dict[str, float]] = {}
            for gw in paired:
                try:
                    res = evaluate_gw_snapshot(gw, snapshots_dir=sdir)
                except Exception:
                    continue
                pl = res.get("players") or {}
                n = int(pl.get("player_count") or 0)
                mae = pl.get("xpts_mae")
                rmse = pl.get("xpts_rmse")
                bias = pl.get("xpts_bias")
                if n and mae is not None:
                    weighted["n"] += n
                    weighted["abs"] += float(mae) * n
                    weighted["err"] += float(bias or 0.0) * n
                    weighted["sq"] += (float(rmse or 0.0) ** 2) * n
                xn = int(pl.get("xmins_n") or 0)
                if xn and pl.get("xmins_mae") is not None:
                    xmins_w["n"] += xn
                    xmins_w["abs"] += float(pl["xmins_mae"]) * xn
                    xmins_w["err"] += float(pl.get("xmins_bias") or 0.0) * xn
                for name, v in (res.get("variants") or {}).items():
                    m = int(v.get("matches") or 0)
                    if not m:
                        continue
                    acc = variant_w.setdefault(name, {"matches": 0.0, "goals_abs": 0.0, "goals_sq": 0.0, "cs_brier": 0.0, "cs_n": 0.0})
                    acc["matches"] += m
                    if v.get("goals_mae") is not None:
                        acc["goals_abs"] += float(v["goals_mae"]) * m
                    if v.get("goals_rmse") is not None:
                        acc["goals_sq"] += (float(v["goals_rmse"]) ** 2) * m
                    if v.get("cs_brier") is not None:
                        acc["cs_brier"] += float(v["cs_brier"]) * m
                        acc["cs_n"] += m
                per_gw.append({
                    "gw": gw,
                    "player_count": n,
                    "xpts_mae": mae,
                    "xpts_rmse": rmse,
                    "xpts_bias": bias,
                    "xmins_n": xn,
                    "xmins_mae": pl.get("xmins_mae"),
                    "xmins_bias": pl.get("xmins_bias"),
                    "variants": res.get("variants"),
                })

            if not per_gw:
                return None

            n_all = int(weighted["n"])
            variants_agg: dict[str, Any] = {}
            for name, acc in variant_w.items():
                m = int(acc["matches"])
                variants_agg[name] = {
                    "matches": m,
                    "goals_mae": round(acc["goals_abs"] / m, 3) if m else None,
                    "goals_rmse": round((acc["goals_sq"] / m) ** 0.5, 3) if m else None,
                    "cs_brier": round(acc["cs_brier"] / acc["cs_n"], 4) if acc["cs_n"] else None,
                }
            xn_all = int(xmins_w["n"])
            return {
                "gws": [r["gw"] for r in per_gw],
                "gw_count": len(per_gw),
                "player_count": n_all,
                "xpts_mae": round(weighted["abs"] / n_all, 3) if n_all else None,
                "xpts_rmse": round((weighted["sq"] / n_all) ** 0.5, 3) if n_all else None,
                "xpts_bias": round(weighted["err"] / n_all, 3) if n_all else None,
                "xmins_n": xn_all,
                "xmins_mae": round(xmins_w["abs"] / xn_all, 3) if xn_all else None,
                "xmins_bias": round(xmins_w["err"] / xn_all, 3) if xn_all else None,
                "variants": variants_agg,
                "per_gw": per_gw,
            }
        except Exception:
            return None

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
        elements_meta = {
            int(el["id"]): {
                "web_name": el.get("web_name"),
                "team": el.get("team"),
                "now_cost": el.get("now_cost"),
                "chance_of_playing_next_round": el.get("chance_of_playing_next_round"),
            }
            for el in bootstrap.get("elements", [])
            if el.get("id") is not None
        }
        teams_meta = {
            int(t["id"]): {"short_name": t.get("short_name")}
            for t in bootstrap.get("teams", [])
            if t.get("id") is not None
        }
        # Real backtest of this site's model, once pre-deadline snapshots exist (data/predictions/)
        model_bt = None
        blend_test = None
        calibration = {
            "available": False,
            "gws_used": [],
            "sample_size": 0,
            "summary_th": "ยังไม่มี snapshot ที่จบ GW แล้วเพียงพอสำหรับการปรับน้ำหนักอัตโนมัติ",
            "recommended_weights": None,
        }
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
            done_snaps = {g: snapshots[g] for g in done}
            model_bt = evaluate_backtest(
                done_snaps, actual, elements_meta=elements_meta, teams_meta=teams_meta
            )
            calibration = calibrate_model_weights(done_snaps, actual)
            blend_test = walk_forward_blend(
                done_snaps, actual, {int(e["id"]): e.get("deadline_time") for e in bootstrap.get("events", [])}
            )

        gw_eval_summary = self._build_gw_eval_summary()

        return {
            # Reference only: FPL's own ep_next vs season points-per-game (not this site's model)
            "source": "fpl_ep_next_vs_ppg",
            "sample_size": len(all_pairs),
            "mae": mae,
            "within_2pts_pct": within2,
            "by_position": by_pos,
            "model_backtest": model_bt,
            "calibration": calibration,
            "blend_walk_forward": blend_test,
            "gw_eval_summary": gw_eval_summary,
            "snapshots_pending": sorted(g for g in snapshots if g not in finished),
            # Weekly walk-forward backtests written by CI (scripts/backtest_players.py, backtest_goal_model.py)
            "walkforward": _read_backtest_file("player_model.json"),
            "goal_model": _slim_goal_backtest(_read_backtest_file("goal_model.json")),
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

    _SLIM_ROLLING_KEYS = (
        "matches_sampled", "last3_xg", "last3_xgi", "rolling_mins_avg",
        "rolling_xg90", "rolling_xa90", "rolling_xgi90", "rolling_defcon90",
        "rolling_pts_pg", "eff_xgi90", "eff_defcon90",
    )

    def get_players_list(
        self,
        pos: int | None = None,
        team_id: int | None = None,
        max_cost: int | None = None,
        query: str = "",
        sort_by: str = "horizon",
        limit: int = 60,
        horizon: int = 6,
        model_weights: dict[str, float] | None = None,
        slim: bool = False,
    ) -> dict[str, Any]:
        hz = max(1, min(7, int(horizon if horizon is not None else 6)))
        _, _, gw_ctx, proj = self._load_projections(horizon=hz, model_weights=model_weights)
        understat = self.client.get_understat_epl_players()
        players = list(proj["players"].values())
        filtered = []
        for p in _search_players(players, query):
            if pos is not None and p["pos"] != pos:
                continue
            if team_id is not None and p["team_id"] != team_id:
                continue
            if max_cost is not None and p["now_cost"] > max_cost:
                continue
            filtered.append(p)

        key_map = {
            "horizon": lambda p: p["horizon_xpts"],
            "next": lambda p: p["next_gw_xpts"],
            "3gw": lambda p: sum(v for _gw, v in sorted((p.get("gw_xpts") or {}).items())[:3]),
            "xgi": lambda p: p["rolling"]["eff_xgi90"],
            "defcon": lambda p: p["rolling"]["eff_defcon90"],
            "form": lambda p: p["form"],
            "cost": lambda p: p["now_cost"],
            "value": lambda p: p["horizon_xpts"] / max(3.5, p["now_cost"] / 10.0),
        }
        sort_fn = key_map.get(sort_by, key_map["horizon"])
        filtered.sort(key=sort_fn, reverse=True)

        items = []
        for p in filtered[:limit]:
            scen = minutes_scenarios(float(p.get("next_gw_xmins", 0.0) or 0.0), (p.get("rolling") or {}).get("min_profile"))
            p_60 = round(sum(prob for prob, _, app in scen if app == 2), 4)
            p_none = round(sum(prob for prob, mins, _ in scen if mins <= 0.0), 4)
            first_fx = (p.get("upcoming_fixtures") or [{}])[0] or {}
            row: dict[str, Any] = {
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
                    "form": p["form"],
                    "next_gw_xpts": p["next_gw_xpts"],
                    "horizon_xpts": p["horizon_xpts"],
                    "xmins": p["next_gw_xmins"],
                    "p_60": p_60,
                    "p_none": p_none,
                    "range": p.get("next_gw_range"),
                    "dc_prob": first_fx.get("dc_prob"),
                    "rolling": (
                        {k: p["rolling"][k] for k in self._SLIM_ROLLING_KEYS if k in p["rolling"]}
                        if slim
                        else p["rolling"]
                    ),
                    "net_transfers": p.get("transfers_in_event", 0) - p.get("transfers_out_event", 0),
                    "goals_minus_xg": round(float(p.get("goals_scored", 0)) - float(p.get("expected_goals", 0)), 2),
                    "xg90": round(float(p["rolling"].get("eff_xg90", 0) or 0), 2),
                    "xpts_3gw": round(sum(v for _gw, v in sorted((p.get("gw_xpts") or {}).items())[:3]), 2),
                    "xpts_4gw": round(sum(v for _gw, v in sorted((p.get("gw_xpts") or {}).items())[:4]), 2),
                    "xg90_home": round(float(p["rolling"]["home_rates"][0]), 2) if p["rolling"].get("has_home_rates") else None,
                    "xg90_away": round(float(p["rolling"]["away_rates"][0]), 2) if p["rolling"].get("has_away_rates") else None,
                    "xa90": round(float(p["rolling"].get("eff_xa90", 0) or 0), 2),
                    "bps90": round(float(p.get("bps", 0)) / max(1.0, float(p.get("minutes", 0)) / 90.0), 1) if int(p.get("minutes", 0) or 0) > 0 else 0.0,
                    "pts_per_m": round(float(p["horizon_xpts"]) / max(3.5, float(p["now_cost"]) / 10.0), 2),
                    "points_per_game": round(float(p.get("points_per_game", 0) or 0), 1),
                    "goals": int(p.get("goals_scored", 0) or 0),
                    "assists": int(p.get("assists", 0) or 0),
                    "upcoming_fixtures": p["upcoming_fixtures"][:5],
            }
            if not slim:
                us = understat.get(p["full_name"].lower()) or understat.get(p["web_name"].lower()) or {}
                row["total_points"] = p["total_points"]
                row["shots_pg"] = us.get("shots_pg", round(float(p.get("threat", 0) or 0) / 18.0 / max(1, int(p.get("starts", 0) or 1)), 2))
                row["shots_p90"] = us.get("shots_p90", round((float(p.get("threat", 0) or 0) / 18.0) / max(1.0, float(p.get("minutes", 0) or 0) / 90.0), 2) if int(p.get("minutes", 0) or 0) > 0 else 0.0)
                row["sot_p90"] = us.get("shots_p90", round((float(p.get("expected_goals", 0) or 0) * 3.1) / max(1.0, float(p.get("minutes", 0) or 0) / 90.0), 2) if int(p.get("minutes", 0) or 0) > 0 else 0.0)
                row["explain"] = self._explain_player(p)
            items.append(row)
        return {"gw_ctx": gw_ctx, "horizon": hz, "total_matched": len(filtered), "players": items}

    def compare_players(
        self,
        id1: int,
        id2: int,
        horizon: int = 6,
        model_weights: dict[str, float] | None = None,
    ) -> dict[str, Any]:
        hz = max(1, min(7, int(horizon if horizon is not None else 6)))
        _, _, gw_ctx, proj = self._load_projections(extra_ids=[id1, id2], horizon=hz, model_weights=model_weights)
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
        # Shots per 90 from Understat when the player is matched; no source has shots on target -> None (UI shows "—")
        try:
            understat = self.client.get_understat_epl_players() or {}
        except Exception:  # noqa: BLE001 - shooting stats are optional
            understat = {}

        def shooting(p: dict[str, Any]) -> dict[str, Any]:
            u = understat.get(str(p.get("full_name", "")).lower()) or understat.get(str(p.get("web_name", "")).lower()) or {}
            return {"shots_p90": u.get("shots_p90"), "sot_p90": u.get("sot_p90")}

        # ---- GW history (last-N lookback for the 1v1 compare page) ----
        def _gw_history(pid: int) -> list[dict[str, Any]]:
            try:
                summary = self.client.get_element_summary(pid) or {}
            except Exception:  # summary unavailable -> no history, but keep player compare usable
                return []
            rows = []
            for h in summary.get("history", []):
                try:
                    gw = int(h.get("round", 0) or 0)
                except (TypeError, ValueError):
                    continue
                if gw <= 0:
                    continue
                minutes = int(h.get("minutes", 0) or 0)
                xg = round(float(h.get("expected_goals", 0) or 0), 3)
                xa = round(float(h.get("expected_assists", 0) or 0), 3)
                xgi_v = h.get("expected_goal_involvements", 0) or 0
                try:
                    xgi = round(float(xgi_v), 3)
                except (TypeError, ValueError):
                    xgi = round(xg + xa, 3)
                rows.append({
                    "gw": gw,
                    "minutes": minutes,
                    "xg": xg,
                    "xa": xa,
                    "xgi": xgi,
                    "goals": int(h.get("goals_scored", 0) or 0),
                    "assists": int(h.get("assists", 0) or 0),
                    "points": int(h.get("total_points", 0) or 0),
                    "defcon": round(float(h.get("defensive_contribution", 0) or 0), 2),
                })
            rows.sort(key=lambda r: r["gw"])
            return rows

        gw_hist1 = _gw_history(id1)
        gw_hist2 = _gw_history(id2)

        def enrich_cmp(p: dict[str, Any]) -> dict[str, Any]:
            scen = minutes_scenarios(float(p.get("next_gw_xmins", 0.0) or 0.0), (p.get("rolling") or {}).get("min_profile"))
            p_60 = round(sum(prob for prob, _, app in scen if app == 2), 4)
            p_none = round(sum(prob for prob, mins, _ in scen if mins <= 0.0), 4)
            first_fx = (p.get("upcoming_fixtures") or [{}])[0] or {}
            return {**p, "p_60": p_60, "p_none": p_none, "dc_prob": first_fx.get("dc_prob")}

        player1 = enrich_cmp(p1)
        player2 = enrich_cmp(p2)
        player1["gw_history"] = gw_hist1
        player2["gw_history"] = gw_hist2

        return {
            "gw_ctx": gw_ctx,
            "horizon": hz,
            "gws": proj["gws"],
            "shooting": {str(id1): shooting(p1), str(id2): shooting(p2)},
            "player1": player1,
            "player2": player2,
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


_BACKTEST_DIR = Path(__file__).resolve().parents[2] / "data" / "backtest"


def _read_backtest_file(name: str) -> dict[str, Any] | None:
    try:
        return json.loads((_BACKTEST_DIR / name).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def _slim_goal_backtest(d: dict[str, Any] | None) -> dict[str, Any] | None:
    if not d:
        return None
    return {k: d.get(k) for k in ("updated_at", "matches", "gws", "live_params", "live_metrics", "live_poisson_metrics")}
