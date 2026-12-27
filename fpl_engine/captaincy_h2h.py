"""Head-to-Head Captaincy Matrix using exact discrete PMF comparisons."""

from __future__ import annotations

from typing import Any


def _normalize_pmf(raw: dict[int, float] | None) -> dict[int, float]:
    if not raw:
        return {0: 1.0}
    total = sum(float(v) for v in raw.values() if float(v) > 0.0)
    if total <= 1e-12:
        return {0: 1.0}
    return {int(k): float(v) / total for k, v in raw.items() if float(v) > 0.0}


def compare_captain_pair(
    pmf_a: dict[int, float],
    pmf_b: dict[int, float],
    eo_b: float = 0.0,
    cap_mult: int = 2,
    big_swing_pts: int = 10,
) -> dict[str, Any]:
    """Compare captain A vs captain B using full discrete PMFs under `cap_mult` (default 2x)."""
    pa = _normalize_pmf(pmf_a)
    pb = _normalize_pmf(pmf_b)

    p_win = 0.0
    p_draw = 0.0
    p_loss = 0.0
    p_big_win = 0.0
    p_big_loss = 0.0
    ev_diff = 0.0

    for pts_a, prob_a in pa.items():
        ca = pts_a * cap_mult
        for pts_b, prob_b in pb.items():
            cb = pts_b * cap_mult
            prob = prob_a * prob_b
            diff = ca - cb
            ev_diff += diff * prob
            if diff > 0:
                p_win += prob
                if diff >= big_swing_pts:
                    p_big_win += prob
            elif diff == 0:
                p_draw += prob
            else:
                p_loss += prob
                if -diff >= big_swing_pts:
                    p_big_loss += prob

    p_win_pct = round(p_win * 100.0, 1)
    p_draw_pct = round(p_draw * 100.0, 1)
    p_loss_pct = round(p_loss * 100.0, 1)
    p_big_win_pct = round(p_big_win * 100.0, 1)
    p_big_loss_pct = round(p_big_loss * 100.0, 1)

    if eo_b >= 40.0 and p_big_loss_pct >= 25.0:
        eo_risk_note = "เสี่ยงหนักหากสวนกัปตันมหาชน"
    elif eo_b >= 25.0 and p_big_loss_pct >= 18.0:
        eo_risk_note = "ระวังโดนฉีกแต้ม (EO สูง)"
    elif p_big_win_pct >= 25.0 and ev_diff >= 0:
        eo_risk_note = "โอกาสฉีกแต้มสูง"
    elif p_win_pct > p_loss_pct + 8.0:
        eo_risk_note = "ได้เปรียบชัดเจน"
    else:
        eo_risk_note = "สูสี ลุ้นผลตัดสิน"

    return {
        "p_win": p_win_pct,
        "p_draw": p_draw_pct,
        "p_loss": p_loss_pct,
        "ev_diff": round(ev_diff, 2),
        "p_big_win": p_big_win_pct,
        "p_big_loss": p_big_loss_pct,
        "eo_risk_note": eo_risk_note,
    }


def compute_captain_h2h_matrix(
    candidates: list[dict[str, Any]],
    pmfs_by_id: dict[int, dict[int, float]],
    cap_mult: int = 2,
) -> dict[str, Any]:
    """Build pairwise H2H captaincy matrix for top 3-4 candidates (plus template EO pick)."""
    if len(candidates) < 2:
        return {"candidates": [], "matrix": [], "template_id": None}

    sorted_by_x = sorted(candidates, key=lambda p: float(p.get("xpts", 0.0) or 0.0), reverse=True)
    picked: list[dict[str, Any]] = []
    seen: set[int] = set()
    for p in sorted_by_x[:3]:
        pid = int(p["id"])
        if pid not in seen:
            picked.append(p)
            seen.add(pid)

    template = max(candidates, key=lambda p: float(p.get("selected_by_percent", 0.0) or 0.0))
    tid = int(template["id"])
    if tid not in seen:
        picked.append(template)
        seen.add(tid)
    elif len(picked) < 4 and len(sorted_by_x) >= 4:
        p4 = sorted_by_x[3]
        if int(p4["id"]) not in seen:
            picked.append(p4)
            seen.add(int(p4["id"]))

    cand_out = [
        {
            "id": int(p["id"]),
            "web_name": str(p.get("web_name", "")),
            "team_short": str(p.get("team_short", "")),
            "xpts": round(float(p.get("xpts", 0.0) or 0.0), 2),
            "selected_by_percent": round(float(p.get("selected_by_percent", 0.0) or 0.0), 1),
            "is_template": int(p["id"]) == tid,
        }
        for p in picked
    ]

    matrix: list[dict[str, Any]] = []
    for a in cand_out:
        pmf_a = pmfs_by_id.get(a["id"], {0: 1.0})
        for b in cand_out:
            if a["id"] == b["id"]:
                continue
            pmf_b = pmfs_by_id.get(b["id"], {0: 1.0})
            cmp = compare_captain_pair(pmf_a, pmf_b, eo_b=b["selected_by_percent"], cap_mult=cap_mult)
            matrix.append(
                {
                    "a_id": a["id"],
                    "a_name": a["web_name"],
                    "b_id": b["id"],
                    "b_name": b["web_name"],
                    "b_eo": b["selected_by_percent"],
                    **cmp,
                }
            )

    return {
        "candidates": cand_out,
        "matrix": matrix,
        "template_id": tid,
    }
