"""Save this GW's pre-deadline predictions so the model can be judged honestly afterwards.

Writes data/predictions/gw<N>.json once, in the last few hours before the GW<N> deadline:
  {"gw": N, "taken_at": ..., "players": {"<id>": {"pos": 3, "xpts": 5.4, "ep_next": 4.8}}}
- xpts:    this site's model (Render API /api/players, next_gw_xpts)
- ep_next: FPL's own expected points at the same moment, as a reference baseline
Does nothing (exit 0) when it is not time yet. Set FORCE=1 to save immediately.
"""

from __future__ import annotations

import json
import os
import sys
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

API = os.environ.get("FPL_API_BASE", "https://fpl-mai-bias.onrender.com")
FPL = "https://fantasy.premierleague.com/api/bootstrap-static/"
WINDOW_HOURS = float(os.environ.get("SNAPSHOT_WINDOW_HOURS", "3"))
OUT_DIR = Path(__file__).resolve().parent.parent / "data" / "predictions"


def get_json(url: str, timeout: int = 120) -> dict:
    req = urllib.request.Request(url, headers={"User-Agent": "fplnba-snapshot/1.0"})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def main() -> int:
    boot = get_json(FPL)
    nxt = next((e for e in boot["events"] if e.get("is_next")), None)
    if not nxt:
        print("no upcoming GW")
        return 0
    gw = int(nxt["id"])
    deadline = datetime.fromisoformat(nxt["deadline_time"].replace("Z", "+00:00"))
    hours_left = (deadline - datetime.now(timezone.utc)).total_seconds() / 3600
    out = OUT_DIR / f"gw{gw}.json"
    if out.exists():
        print(f"GW{gw} already saved")
        return 0
    if not (0 < hours_left <= WINDOW_HOURS) and os.environ.get("FORCE") != "1":
        print(f"GW{gw}: {hours_left:.1f}h to deadline, waiting until <= {WINDOW_HOURS}h")
        return 0

    model = get_json(f"{API}/api/players?limit=1000&sort=horizon", timeout=300)
    elements = {int(e["id"]): e for e in boot["elements"]}
    ep = {int(e["id"]): float(e.get("ep_next") or 0) for e in boot["elements"]}

    def _entry(p: dict) -> dict:
        pid = int(p["id"])
        el = elements.get(pid) or {}
        xmins = p.get("next_gw_xmins")
        return {
            "pos": int(p["pos"]),
            "xpts": round(float(p["next_gw_xpts"]), 2),
            "ep_next": ep.get(pid),
            "xmins": round(float(xmins), 2) if xmins is not None else None,
            "now_cost": el.get("now_cost"),
            "team": el.get("team"),
            "chance_of_playing": el.get("chance_of_playing_next_round"),
        }

    players = {str(p["id"]): _entry(p) for p in model.get("players", [])}
    if len(players) < 300:
        print(f"only {len(players)} players returned, refusing to save a partial snapshot", file=sys.stderr)
        return 1
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    out.write_text(
        json.dumps({"gw": gw, "taken_at": datetime.now(timezone.utc).isoformat(), "players": players}, separators=(",", ":")),
        encoding="utf-8",
    )
    print(f"saved {out.name}: {len(players)} players, {hours_left:.1f}h before deadline")
    return 0


if __name__ == "__main__":
    sys.exit(main())
