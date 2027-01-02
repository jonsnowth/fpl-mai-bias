"""Fixture Swing & Pivot Radar: scan 8-10 GW fixture schedules for Buy/Sell windows and Pivot Pairs."""

from __future__ import annotations

from typing import Any


def _cell_effective_fdr(cell: dict[str, Any] | None) -> float:
    """Compute effective FDR for a GW cell (blank = 5.0, double = discounted)."""
    if not cell or cell.get("is_blank"):
        return 5.0
    base = float(cell.get("overall_fdr", 3.0) or 3.0)
    if cell.get("is_double"):
        return round(max(1.0, base * 0.72), 2)
    return base


# FDR key used per position when judging how "easy" a team's fixture is.
_POS_FDR_KEY: dict[str, str] = {"GK": "defensive_fdr", "DEF": "defensive_fdr", "MID": "attacking_fdr"}


def _cell_pos_fdr(cell: dict[str, Any] | None, pos: str) -> tuple[float, dict[str, Any] | None]:
    """Effective FDR for `pos` in one GW cell, plus the matched fixture (opponent / H/A) if any."""
    if not cell or cell.get("is_blank"):
        return 5.0, None
    key = _POS_FDR_KEY.get(pos, "overall_fdr")
    return float(cell.get(key, cell.get("overall_fdr", 3.0)) or 3.0), (cell.get("fixtures") or [None])[0]


def _team_brief(
    teams: list[dict[str, Any]], team_id: int
) -> dict[str, Any] | None:
    for t in teams or []:
        if int(t.get("team_id", 0) or 0) == int(team_id):
            return {
                "team_id": int(t["team_id"]),
                "short_name": str(t.get("short_name", "")),
                "name": str(t.get("name", t.get("short_name", ""))),
            }
    return None


def _team_top_players(
    team_id: int,
    players_map: dict[int, dict[str, Any]] | None,
    limit: int = 3,
) -> list[dict[str, Any]]:
    if not players_map:
        return []
    cands = [
        p
        for p in players_map.values()
        if int(p.get("team_id", p.get("team", -1))) == int(team_id)
        and str(p.get("status", "a")) not in ("i", "s", "u", "n")
    ]
    cands.sort(
        key=lambda p: (
            float(p.get("ep_next", p.get("next_gw_xpts", 0.0)) or 0.0),
            float(p.get("form", 0.0) or 0.0),
            float(p.get("selected_by_percent", 0.0) or 0.0),
        ),
        reverse=True,
    )
    out: list[dict[str, Any]] = []
    for p in cands[:limit]:
        pos = int(p.get("pos", p.get("element_type", 3)) or 3)
        pos_name = p.get("pos_name") or {1: "GK", 2: "DEF", 3: "MID", 4: "FWD"}.get(pos, "MID")
        out.append(
            {
                "id": int(p["id"]),
                "web_name": str(p.get("web_name", "")),
                "pos": pos,
                "pos_name": pos_name,
                "now_cost": int(p.get("now_cost", 0) or 0),
                "xpts": round(float(p.get("ep_next", p.get("next_gw_xpts", 0.0)) or 0.0), 2),
                "selected_by_percent": round(float(p.get("selected_by_percent", 0.0) or 0.0), 1),
            }
        )
    return out


def compute_fixture_swing_radar(
    matrix: dict[str, Any],
    players_map: dict[int, dict[str, Any]] | None = None,
    window: int = 4,
) -> dict[str, Any]:
    """Scan all teams in `matrix` for Buy Windows (hard->easy), Sell Windows (easy->hard), and Pivot Pairs."""
    gws = [int(g) for g in (matrix.get("gws") or [])]
    teams = list(matrix.get("teams") or [])
    win = max(2, min(6, int(window)))

    if len(gws) < 3 or not teams:
        return {
            "gws": gws,
            "window": win,
            "buy_windows": [],
            "sell_windows": [],
            "pivot_pairs": [],
        }

    max_split = min(4, len(gws) - 2)
    buy_windows: list[dict[str, Any]] = []
    sell_windows: list[dict[str, Any]] = []

    for team in teams:
        tid = int(team.get("team_id", 0) or 0)
        short = str(team.get("short_name", ""))
        name = str(team.get("name", short))
        cells = list(team.get("cells") or [])
        if len(cells) < 3:
            continue

        best_buy: dict[str, Any] | None = None
        best_sell: dict[str, Any] | None = None

        for split_idx in range(1, max_split + 1):
            before_cells = cells[:split_idx]
            after_cells = cells[split_idx : split_idx + win]
            if not before_cells or len(after_cells) < 2:
                continue

            before_avg = sum(_cell_effective_fdr(c) for c in before_cells) / len(before_cells)
            after_avg = sum(_cell_effective_fdr(c) for c in after_cells) / len(after_cells)
            swing = before_avg - after_avg
            dgw_cnt = sum(1 for c in after_cells if c.get("is_double"))
            bgw_cnt = sum(1 for c in after_cells if c.get("is_blank"))
            run_end_idx = min(len(gws) - 1, split_idx + len(after_cells) - 1)
            entry_gw = gws[split_idx]
            run_end_gw = gws[run_end_idx]

            if swing >= 0.35 and after_avg <= 2.85:
                cand = {
                    "team_id": tid,
                    "short_name": short,
                    "name": name,
                    "entry_gw": entry_gw,
                    "run_end_gw": run_end_gw,
                    "before_fdr": round(before_avg, 2),
                    "after_fdr": round(after_avg, 2),
                    "swing": round(swing, 2),
                    "dgw_in_window": dgw_cnt,
                    "bgw_in_window": bgw_cnt,
                    "sample_fixtures": [str(c.get("label", "")) for c in after_cells[:4]],
                }
                if best_buy is None or (cand["swing"], -cand["after_fdr"]) > (
                    best_buy["swing"],
                    -best_buy["after_fdr"],
                ):
                    best_buy = cand

            if swing <= -0.35 and after_avg >= 3.20:
                cand = {
                    "team_id": tid,
                    "short_name": short,
                    "name": name,
                    "exit_gw": entry_gw,
                    "run_end_gw": run_end_gw,
                    "before_fdr": round(before_avg, 2),
                    "after_fdr": round(after_avg, 2),
                    "swing": round(swing, 2),
                    "dgw_in_window": dgw_cnt,
                    "bgw_in_window": bgw_cnt,
                    "sample_fixtures": [str(c.get("label", "")) for c in after_cells[:4]],
                }
                if best_sell is None or (cand["swing"], -cand["after_fdr"]) < (
                    best_sell["swing"],
                    -best_sell["after_fdr"],
                ):
                    best_sell = cand

        if best_buy is not None:
            best_buy["top_players"] = _team_top_players(tid, players_map, limit=2)
            buy_windows.append(best_buy)
        if best_sell is not None:
            best_sell["top_players"] = _team_top_players(tid, players_map, limit=2)
            sell_windows.append(best_sell)

    buy_windows.sort(key=lambda x: (x["swing"], -x["after_fdr"]), reverse=True)
    sell_windows.sort(key=lambda x: (x["swing"], -x["after_fdr"]))

    # Match Pivot Pairs (Sell Window -> Buy Window with crossover GW within +-1)
    pivot_pairs: list[dict[str, Any]] = []
    used_player_pairs: set[tuple[int, int]] = set()
    used_team_pairs: set[tuple[int, int]] = set()

    for s_win in sell_windows[:6]:
        for b_win in buy_windows[:6]:
            if s_win["team_id"] == b_win["team_id"]:
                continue
            if abs(s_win["exit_gw"] - b_win["entry_gw"]) > 1:
                continue
            pivot_gw = max(s_win["exit_gw"], b_win["entry_gw"])
            combined_swing = round(b_win["swing"] - s_win["swing"], 2)

            if players_map:
                out_cands = _team_top_players(s_win["team_id"], players_map, limit=6)
                in_cands = _team_top_players(b_win["team_id"], players_map, limit=6)
                best_pair: tuple[dict[str, Any], dict[str, Any]] | None = None
                best_score = float("-inf")
                for o_p in out_cands:
                    for i_p in in_cands:
                        if o_p["pos"] != i_p["pos"]:
                            continue
                        if abs(o_p["now_cost"] - i_p["now_cost"]) > 15:
                            continue
                        if (o_p["id"], i_p["id"]) in used_player_pairs:
                            continue
                        score = (i_p["xpts"] - o_p["xpts"]) + 0.4 * combined_swing - abs(o_p["now_cost"] - i_p["now_cost"]) * 0.02
                        if score > best_score:
                            best_score = score
                            best_pair = (o_p, i_p)
                if best_pair is not None:
                    o_p, i_p = best_pair
                    used_player_pairs.add((o_p["id"], i_p["id"]))
                    pivot_pairs.append(
                        {
                            "pivot_gw": pivot_gw,
                            "out_team": s_win["short_name"],
                            "in_team": b_win["short_name"],
                            "out_team_fdr_after": s_win["after_fdr"],
                            "in_team_fdr_after": b_win["after_fdr"],
                            "fdr_swing": round(s_win["after_fdr"] - b_win["after_fdr"], 2),
                            "combined_swing": combined_swing,
                            "pos_name": o_p["pos_name"],
                            "out_player": o_p,
                            "in_player": i_p,
                            "cost_diff": int(i_p["now_cost"] - o_p["now_cost"]),
                        }
                    )
                    continue

            tpair = (s_win["team_id"], b_win["team_id"])
            if not players_map and tpair not in used_team_pairs:
                used_team_pairs.add(tpair)
                pivot_pairs.append(
                    {
                        "pivot_gw": pivot_gw,
                        "out_team": s_win["short_name"],
                        "in_team": b_win["short_name"],
                        "out_team_fdr_after": s_win["after_fdr"],
                        "in_team_fdr_after": b_win["after_fdr"],
                        "fdr_swing": round(s_win["after_fdr"] - b_win["after_fdr"], 2),
                        "combined_swing": combined_swing,
                        "pos_name": None,
                        "out_player": None,
                        "in_player": None,
                        "cost_diff": 0,
                    }
                )

    pivot_pairs.sort(key=lambda x: (x["fdr_swing"], x["combined_swing"]), reverse=True)

    return {
        "gws": gws,
        "window": win,
        "buy_windows": buy_windows[:6],
        "sell_windows": sell_windows[:6],
        "pivot_pairs": pivot_pairs[:6],
    }


def _team_fixture_lines(
    teams: list[dict[str, Any]], gws: list[int], pos: str
) -> dict[int, list[dict[str, Any]]]:
    """Per-GW FDR line for every team over `gws`: {gw, fdr, fx(fixture or None), blank}."""
    lines: dict[int, list[dict[str, Any]]] = {}
    for team in teams or []:
        tid = int(team.get("team_id", 0) or 0)
        by_gw: dict[int, dict[str, Any]] = {}
        for c in team.get("cells") or []:
            try:
                by_gw[int(c.get("gw", 0) or 0)] = c
            except (TypeError, ValueError):
                continue
        out: list[dict[str, Any]] = []
        for gw in gws:
            cell = by_gw.get(gw)
            fdr, fx = _cell_pos_fdr(cell, pos)
            out.append(
                {
                    "gw": int(gw),
                    "fdr": round(fdr, 2),
                    "fx": fx,
                    "blank": bool(cell and cell.get("is_blank")),
                }
            )
        lines[tid] = out
    return lines


def compute_rotation_pairs(
    matrix: dict[str, Any],
    players_map: dict[int, dict[str, Any]] | None = None,
    horizon: int = 6,
    pos: str = "DEF",
) -> dict[str, Any]:
    """Top pairs of 2 clubs to rotate between over the next `horizon` GWs.

    For each GW the manager picks the club of the pair with the easier fixture
    (lower FDR for `pos`). Ranked by the average rotated FDR (lowest first).
    """
    hz = max(4, min(8, int(horizon)))
    pos = pos if pos in ("GK", "DEF", "MID") else "DEF"
    gws = [int(g) for g in (matrix.get("gws") or [])][:hz]
    teams = list(matrix.get("teams") or [])
    result: dict[str, Any] = {
        "gws": gws,
        "horizon": hz,
        "pos": pos,
        "pairs": [],
    }
    if len(gws) < 2 or len(teams) < 2:
        return result

    lines = _team_fixture_lines(teams, gws, pos)
    tids = sorted(lines)

    pair_results: list[dict[str, Any]] = []
    for i in range(len(tids)):
        for j in range(i + 1, len(tids)):
            a, b = tids[i], tids[j]
            la, lb = lines[a], lines[b]
            ta, tb = _team_brief(teams, a), _team_brief(teams, b)
            if not ta or not tb:
                continue
            picks: list[dict[str, Any]] = []
            total = 0.0
            for ga, gb in zip(la, lb):
                pick, picked = (ga, a) if ga["fdr"] <= gb["fdr"] else (gb, b)
                fx = pick["fx"] or {}
                opponent = (
                    str(fx.get("opponent_short") or fx.get("opponent_name") or "—")
                    if not pick["blank"]
                    else "ว่าง"
                )
                picks.append(
                    {
                        "gw": pick["gw"],
                        "pick": "team_a" if picked == a else "team_b",
                        "team_id": picked,
                        "short_name": (ta if picked == a else tb)["short_name"],
                        "opponent": opponent,
                        "home": bool(fx.get("is_home")) if fx and not pick["blank"] else None,
                        "fdr": pick["fdr"],
                        "blank": pick["blank"],
                    }
                )
                total += pick["fdr"]
            pair_results.append(
                {
                    "team_a": ta,
                    "team_b": tb,
                    "pos": pos,
                    "horizon": hz,
                    "picks": picks,
                    "avg_fdr": round(total / max(1, len(picks)), 2),
                }
            )

    pair_results.sort(key=lambda p: (p["avg_fdr"], -p["picks"][0]["fdr"] if p["picks"] else 0))
    result["pairs"] = pair_results[:10]
    return result


def _estimate_gw_xpts(
    players_map: dict[int, dict[str, Any]] | None,
    lines_by_pos: dict[str, dict[int, list[dict[str, Any]]]],
) -> dict[int, list[float]]:
    """Per-GW xPts estimate per player: base xPts scaled by position-relevant fixture ease (3.0 / FDR)."""
    out: dict[int, list[float]] = {}
    if not players_map:
        return out
    for pid, p in players_map.items():
        try:
            pos = int(p.get("pos", p.get("element_type", 3)) or 3)
            tid = int(p.get("team_id", p.get("team", 0)) or 0)
            base = float(p.get("ep_next", p.get("next_gw_xpts", 0.0)) or 0.0)
        except (TypeError, ValueError):
            continue
        if base <= 0:
            continue
        key = "DEF" if pos in (1, 2) else "ATT"
        lines = lines_by_pos.get(key)
        if not lines or tid not in lines:
            continue
        out[int(pid)] = [round(base * (3.0 / max(1.0, line["fdr"])), 2) for line in lines[tid]]
    return out


def compute_captain_matrix(
    matrix: dict[str, Any],
    players_map: dict[int, dict[str, Any]] | None = None,
    horizon: int = 6,
) -> dict[str, Any]:
    """Top rotating captain pairs maximizing total captain xPts over the next 6 GWs.

    Each GW the captaincy rotates to the pair member with the higher estimated xPts
    for that GW (fixture-aware). Returns per-GW chosen captain plus an optional
    3-player combo note per pair.
    """
    hz = max(1, min(6, int(horizon)))
    gws = [int(g) for g in (matrix.get("gws") or [])][:hz]
    teams = list(matrix.get("teams") or [])
    result: dict[str, Any] = {
        "gws": gws,
        "horizon": hz,
        "pairs": [],
    }
    if len(gws) < 1 or not players_map:
        return result

    lines_by_pos = {
        "DEF": _team_fixture_lines(teams, gws, "DEF"),
        "ATT": _team_fixture_lines(teams, gws, "MID"),
    }
    xpts_map = _estimate_gw_xpts(players_map, lines_by_pos)

    # Premium candidates: active, nailed-ish starters with real xPts, cost >= £8.0m.
    cands: list[dict[str, Any]] = []
    for p in players_map.values():
        if str(p.get("status", "a")) not in ("a", "d"):
            continue
        cost = int(p.get("now_cost", 0) or 0)
        if cost < 80:
            continue
        pid = int(p["id"])
        if pid not in xpts_map:
            continue
        pos = int(p.get("pos", p.get("element_type", 3)) or 3)
        pos_name = p.get("pos_name") or {1: "GK", 2: "DEF", 3: "MID", 4: "FWD"}.get(pos, "MID")
        cands.append(
            {
                "id": pid,
                "web_name": str(p.get("web_name", "")),
                "pos": pos,
                "pos_name": pos_name,
                "fdr_key": "DEF" if pos in (1, 2) else "ATT",
                "team_id": (tid := int(p.get("team_id", p.get("team", 0)) or 0)),
                "team_short": (_team_brief(teams, tid) or {}).get("short_name", ""),
                "now_cost": cost,
                "selected_by_percent": round(float(p.get("selected_by_percent", 0.0) or 0.0), 1),
                "xpts": round(float(p.get("ep_next", p.get("next_gw_xpts", 0.0)) or 0.0), 2),
                "gw_xpts": xpts_map[pid],
            }
        )
    cands.sort(key=lambda p: (-p["xpts"], -p["selected_by_percent"]))
    cands = cands[:24]

    pair_results: list[dict[str, Any]] = []
    for i in range(len(cands)):
        for j in range(i + 1, len(cands)):
            pa, pb = cands[i], cands[j]
            xa, xb = pa["gw_xpts"], pb["gw_xpts"]
            gw_picks: list[dict[str, Any]] = []
            total = 0.0
            for k, gw in enumerate(gws):
                if xa[k] >= xb[k]:
                    cap = pa
                else:
                    cap = pb
                fdr_line = lines_by_pos[cap["fdr_key"]][cap["team_id"]][k]["fdr"]
                total += max(xa[k], xb[k])
                gw_picks.append(
                    {
                        "gw": gw,
                        "player_id": cap["id"],
                        "web_name": cap["web_name"],
                        "xpts": max(xa[k], xb[k]),
                        "fdr": round(fdr_line, 2),
                        "team": cap["team_short"],
                    }
                )
            # Optional 3-player combo note: best premium third player not in the pair.
            third = None
            for pc in cands:
                if pc["id"] in (pa["id"], pb["id"]):
                    continue
                third = pc
                break
            combo_note = ""
            if third is not None:
                combo_note = (
                    f"เสริมเป็น 3 แกนหมุนเวียน: {third['web_name']} ({third['team_short']}) "
                    f"£{(third['now_cost']/10):.1f} xPts {third['xpts']} —"
                    f" เลือกกัปตันรายวันที่ xPts สูงสุดจากเงื่อนไขฟอร์มและโปรแกรม"
                )
            pair_results.append(
                {
                    "players": [pa, pb],
                    "total_xpts": round(total, 2),
                    "horizon": hz,
                    "gws": gws,
                    "gw_picks": gw_picks,
                    "combo_note": combo_note,
                    "combo_third": third,
                }
            )

    pair_results.sort(key=lambda p: (-p["total_xpts"], p["players"][0]["web_name"]))
    result["pairs"] = pair_results[:5]
    return result
