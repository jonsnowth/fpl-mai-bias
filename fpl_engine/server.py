"""HTTP layer: REST API routes + static file serving for the dashboard."""

from __future__ import annotations

import gzip
import json
import mimetypes
import os
import re
import threading
import time
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlparse

from fpl_engine.client import FPLAPIError
from fpl_engine.error_log import ClientErrorLog
from fpl_engine.service import FPLService

STATIC_DIR = Path(__file__).resolve().parent.parent / "static"
ADMIN_TOKEN = os.environ.get("ADMIN_TOKEN", "")  # enables GET /api/client-errors when set
CLIENT_ERRORS = ClientErrorLog()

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
