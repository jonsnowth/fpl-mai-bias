"""Firebase Cloud Functions (Python 2nd gen) entry point for FPL Strategist Pro API."""

from __future__ import annotations

import json
import re
from typing import Any

from firebase_functions import https_fn, options

from fpl_engine.client import FPLAPIError, FPLClient
from service_app import FPLService

SERVICE = FPLService(client=FPLClient(cache_dir="/tmp/fpl_cache"))


def _json_response(data: Any, status: int = 200) -> https_fn.Response:
    return https_fn.Response(
        json.dumps(data, ensure_ascii=False),
        status=status,
        headers={
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": "no-store",
        },
    )


@https_fn.on_request(
    region="asia-southeast1",
    memory=options.MemoryOption.MB_512,
    timeout_sec=60,
)
def fpl_api(req: https_fn.Request) -> https_fn.Response:
    """Route /api/* requests to FPLService."""
    path = req.path or "/"
    method = (req.method or "GET").upper()

    def q_int(name: str, default: int | None = None) -> int | None:
        val = req.args.get(name)
        if val is None or val == "":
            return default
        return int(val)

    try:
        if method == "GET":
            if path == "/api/overview":
                return _json_response(SERVICE.get_overview())

            m_team = re.fullmatch(r"/api/team/(\d+)", path)
            if m_team:
                return _json_response(
                    SERVICE.get_team_analysis(
                        team_id=int(m_team.group(1)),
                        ft_override=q_int("ft"),
                        bank_override=q_int("bank"),
                        horizon=q_int("horizon", 5) or 5,
                    )
                )

            m_tr = re.fullmatch(r"/api/transfers/(\d+)", path)
            if m_tr:
                return _json_response(
                    SERVICE.get_transfer_recommendations(
                        team_id=int(m_tr.group(1)),
                        ft_override=q_int("ft"),
                        bank_override=q_int("bank"),
                        horizon=q_int("horizon", 5) or 5,
                    )
                )

            if path == "/api/fixtures":
                return _json_response(SERVICE.get_fixtures_data(horizon=q_int("horizon", 6) or 6))

            if path == "/api/players":
                return _json_response(
                    SERVICE.get_players_list(
                        pos=q_int("pos"),
                        team_id=q_int("team"),
                        max_cost=q_int("max_cost"),
                        query=req.args.get("q", ""),
                        sort_by=req.args.get("sort", "horizon"),
                        limit=q_int("limit", 60) or 60,
                    )
                )

            if path == "/api/compare":
                id1 = q_int("id1")
                id2 = q_int("id2")
                if not id1 or not id2:
                    return _json_response({"error": "กรุณาระบุ id1 และ id2"}, status=400)
                return _json_response(SERVICE.compare_players(id1, id2))

            return _json_response({"error": "ไม่พบ API endpoint ที่ร้องขอ"}, status=404)

        if method == "POST":
            payload = req.get_json(silent=True) or {}
            if path == "/api/simulate-transfers":
                return _json_response(SERVICE.simulate_transfers(payload))
            if path == "/api/optimize-squad":
                return _json_response(SERVICE.optimize_squad(payload))
            return _json_response({"error": "ไม่พบ API endpoint ที่ร้องขอ"}, status=404)

        return _json_response({"error": "Method not allowed"}, status=405)

    except FPLAPIError as exc:
        return _json_response({"error": str(exc)}, status=exc.status_code)
    except ValueError as exc:
        return _json_response({"error": f"พารามิเตอร์ไม่ถูกต้อง: {exc}"}, status=400)
    except Exception as exc:
        return _json_response({"error": f"เกิดข้อผิดพลาดภายในเซิร์ฟเวอร์: {exc}"}, status=500)
