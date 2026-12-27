#!/usr/bin/env python3
"""Auto-Digest Bot for FPL NBA: sends Pre-Deadline or Post-GW summaries to Telegram / LINE.

Usage:
  python scripts/send_digest.py --mode pre-deadline --dry-run
  python scripts/send_digest.py --mode post-gw --league 165167
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import urllib.request
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))


def format_pre_deadline_digest(
    gw: int,
    top_captains: list[dict[str, Any]],
    injuries: list[dict[str, Any]],
    deadline_str: str = "",
) -> str:
    """Pure formatter for Pre-Deadline Thai digest (offline unit-testable)."""
    lines = [
        f"⏰ แจ้งเตือนก่อน Deadline GW{gw}" + (f" ({deadline_str})" if deadline_str else ""),
        "",
        "🎖️ Top 3 กัปตัน xPts สูงสุด:",
    ]
    if top_captains:
        for i, c in enumerate(top_captains[:3], 1):
            lines.append(f"{i}. {c.get('web_name', '?')} ({c.get('team_short', '')}) — {float(c.get('ep_next', c.get('xpts', 0)) or 0):.1f} xPts")
    else:
        lines.append("• ยังไม่มีข้อมูลกัปตัน")

    lines.append("")
    lines.append("🏥 ตัวเจ็บ / เช็กฟิตที่คนถือเยอะ:")
    if injuries:
        for p in injuries[:5]:
            chance = p.get("chance_of_playing_next_round")
            ch_txt = f"{chance}%" if chance is not None else "รอเช็ก"
            lines.append(f"• {p.get('web_name', '?')} ({p.get('team_short', '')}) — {ch_txt} ({p.get('news', 'อัปเดตล่าสุด')[:50]})")
    else:
        lines.append("• ไม่มีตัวหลักเจ็บด่วน")

    lines.append("")
    lines.append("🔗 ดูทีม & จัดตัวได้ที่ https://fplnba.web.app")
    return "\n".join(lines)


def format_post_gw_digest(league_history: dict[str, Any]) -> str:
    """Pure formatter for Post-GW NBCC/Mini-League prize summary (offline unit-testable)."""
    lname = league_history.get("league_name") or f"League #{league_history.get('league_id', '')}"
    hist = sorted(league_history.get("gw_history") or [], key=lambda g: -int(g.get("gw", 0) or 0))
    latest = hist[0] if hist else None
    gw_lbl = f"GW{latest['gw']}" if latest else f"GW{league_history.get('current_gw', '')}"
    medals = ["🥇", "🥈", "🥉"]
    lines = [f"🏆 สรุปผล {lname} ({gw_lbl})", ""]

    if latest and latest.get("podium"):
        lines.append("💰 โพเดียมประจำวีค (60฿/40฿/20฿):")
        for i, p in enumerate(latest["podium"][:3]):
            prize = p.get("prize", 0)
            lines.append(f"{medals[i] if i < 3 else '#' + str(i+1)} {p.get('entry_name', '?')} — {p.get('net_points', 0)} แต้ม ({prize}฿)")
    else:
        lines.append("• ยังไม่มีผลโพเดียม GW ล่าสุด")

    top_earners = (league_history.get("prize_leaderboard") or [])[:5]
    if top_earners:
        lines.extend(["", "👑 Top 5 เงินรางวัลสะสม:"])
        for i, r in enumerate(top_earners, 1):
            lines.append(f"{i}. {r.get('entry_name', '?')} ({r.get('player_name', '')}) — {r.get('total_prize', 0)}฿")

    leader = (league_history.get("summary") or {}).get("leader")
    if leader:
        lines.extend(["", f"📊 จ่าฝูงคะแนนรวม: {leader.get('entry_name', '?')} ({leader.get('total', 0)} แต้ม)"])

    lines.extend(["", "🔗 https://fplnba.web.app"])
    return "\n".join(lines)


def _post_json(url: str, payload: dict[str, Any], headers: dict[str, str] | None = None) -> int:
    data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(url, data=data, headers={"Content-Type": "application/json", **(headers or {})})
    with urllib.request.urlopen(req, timeout=15) as resp:
        return int(resp.status)


def send_telegram(text: str) -> bool:
    token = os.environ.get("TELEGRAM_BOT_TOKEN", "").strip()
    chat_id = os.environ.get("TELEGRAM_CHAT_ID", "").strip()
    if not token or not chat_id:
        return False
    status = _post_json(
        f"https://api.telegram.org/bot{token}/sendMessage",
        {"chat_id": chat_id, "text": text, "disable_web_page_preview": True},
    )
    print(f"[telegram] HTTP {status}")
    return 200 <= status < 300


def send_line_push(text: str) -> bool:
    token = os.environ.get("LINE_CHANNEL_ACCESS_TOKEN", "").strip()
    target = os.environ.get("LINE_TARGET_ID", "").strip()
    if not token or not target:
        return False
    status = _post_json(
        "https://api.line.me/v2/bot/message/push",
        {"to": target, "messages": [{"type": "text", "text": text[:4900]}]},
        headers={"Authorization": f"Bearer {token}"},
    )
    print(f"[line] HTTP {status}")
    return 200 <= status < 300


def build_live_digest(mode: str, league_id: int) -> str:
    from fpl_engine.client import get_gw_context
    from fpl_engine.service import FPLService

    svc = FPLService()
    if mode == "pre-deadline":
        bs = svc.client.get_bootstrap()
        gw_ctx = get_gw_context(bs)
        teams = {int(t["id"]): t.get("short_name", "") for t in bs.get("teams", [])}
        els = bs.get("elements") or []
        top_caps = sorted(
            [e for e in els if float(e.get("ep_next") or 0) > 0],
            key=lambda e: -float(e.get("ep_next") or 0),
        )[:5]
        for c in top_caps:
            c["team_short"] = teams.get(int(c.get("team") or 0), "")
        flagged = sorted(
            [
                {**e, "team_short": teams.get(int(e.get("team") or 0), "")}
                for e in els
                if e.get("chance_of_playing_next_round") is not None
                and int(e.get("chance_of_playing_next_round") or 0) < 100
                and float(e.get("selected_by_percent") or 0) >= 8.0
            ],
            key=lambda e: -float(e.get("selected_by_percent") or 0),
        )[:6]
        return format_pre_deadline_digest(
            int(gw_ctx.get("next_gw") or 1),
            top_caps,
            flagged,
            str(gw_ctx.get("deadline_time") or ""),
        )
    else:
        hist = svc.get_league_prize_history(league_id)
        return format_post_gw_digest(hist)


def main() -> int:
    parser = argparse.ArgumentParser(description="FPL NBA Auto-Digest Bot")
    parser.add_argument("--mode", choices=["pre-deadline", "post-gw"], required=True)
    parser.add_argument("--league", type=int, default=165167)
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()

    text = build_live_digest(args.mode, args.league)
    print(text)
    if args.dry_run:
        return 0

    sent_tg = send_telegram(text)
    sent_ln = send_line_push(text)
    if not sent_tg and not sent_ln:
        print("[digest] No TELEGRAM/LINE tokens configured — printed preview only.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
