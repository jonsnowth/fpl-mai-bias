"""FPL valuation engine: selling price, purchase cost, Free Transfers, chips, and price alerts."""

from __future__ import annotations

from typing import Any

CHIP_LABELS_TH = {
    "wildcard": "Wildcard (จัดทีมใหม่ไม่จำกัด)",
    "freehit": "Free Hit (เปลี่ยนทั้งทีมเฉพาะสัปดาห์)",
    "bboost": "Bench Boost (นับแต้มตัวสำรอง)",
    "3xc": "Triple Captain (กัปตัน x3)",
}

CHIP_SHORT_LABELS = {
    "wildcard": "WC",
    "freehit": "FH",
    "bboost": "BB",
    "3xc": "TC",
}


def calculate_selling_price(purchase_cost: int, now_cost: int) -> int:
    """Calculate exact FPL selling price in 0.1m integer units (50% sell-on fee rounded down)."""
    if now_cost <= purchase_cost:
        return int(now_cost)
    profit = int(now_cost) - int(purchase_cost)
    return int(purchase_cost) + (profit // 2)


def get_price_alert(el: dict[str, Any]) -> str:
    """Estimate short-term price pressure from net transfers in the current gameweek."""
    net_ev = int(el.get("transfers_in_event", 0) or 0) - int(el.get("transfers_out_event", 0) or 0)
    selected = max(1, int(float(el.get("selected_by_percent", 0) or 0) * 100000))
    # Heuristic threshold combining absolute net flow & ownership share
    if net_ev >= 120000 or (net_ev >= 50000 and net_ev / selected >= 0.08):
        return "rising"
    if net_ev <= -120000 or (net_ev <= -50000 and abs(net_ev) / selected >= 0.08):
        return "falling"
    return "stable"


def reconstruct_squad_valuations(
    picks: list[dict[str, Any]],
    elements_by_id: dict[int, dict[str, Any]],
    transfers: list[dict[str, Any]],
    chips_history: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    """Reconstruct purchase price, true selling price, locked profit, and price alerts for a 15-man squad."""
    fh_events = {int(c["event"]) for c in chips_history if c.get("name") == "freehit"}

    # Transfers from FPL API are ordered newest-first, but sort explicitly to be safe.
    valid_transfers = [t for t in transfers if int(t.get("event", 0)) not in fh_events]
    valid_transfers.sort(key=lambda t: (int(t.get("event", 0)), str(t.get("time", ""))), reverse=True)

    latest_buy_cost: dict[int, int] = {}
    for tr in valid_transfers:
        eid = int(tr.get("element_in", 0))
        if eid and eid not in latest_buy_cost:
            latest_buy_cost[eid] = int(tr.get("element_in_cost", 0))

    valuations: list[dict[str, Any]] = []
    for pick in picks:
        eid = int(pick["element"])
        el = elements_by_id.get(eid)
        if not el:
            continue
        now_cost = int(el["now_cost"])
        if eid in latest_buy_cost and latest_buy_cost[eid] > 0:
            purchase_cost = latest_buy_cost[eid]
        else:
            purchase_cost = now_cost - int(el.get("cost_change_start", 0) or 0)
            if purchase_cost <= 0:
                purchase_cost = now_cost

        selling_cost = calculate_selling_price(purchase_cost, now_cost)
        locked_profit = max(0, now_cost - selling_cost)
        net_transfers = int(el.get("transfers_in_event", 0) or 0) - int(
            el.get("transfers_out_event", 0) or 0
        )

        valuations.append(
            {
                "element": eid,
                "position_slot": int(pick.get("position", 0)),
                "purchase_cost": purchase_cost,
                "now_cost": now_cost,
                "selling_cost": selling_cost,
                "locked_profit": locked_profit,
                "net_transfers_event": net_transfers,
                "price_alert": get_price_alert(el),
            }
        )
    return valuations


def infer_free_transfers(
    history_current: list[dict[str, Any]],
    chips_history: list[dict[str, Any]],
    max_ft: int = 5,
) -> int:
    """Replay GW history chronologically to infer available Free Transfers for the upcoming GW."""
    if not history_current:
        return 1

    chip_by_event = {int(c["event"]): str(c.get("name", "")) for c in chips_history}
    ordered = sorted(history_current, key=lambda r: int(r["event"]))

    ft = 1
    for row in ordered:
        ev = int(row["event"])
        if ev == 1:
            ft = 1
            continue

        chip = chip_by_event.get(ev, "")
        if chip in ("wildcard", "freehit"):
            # Under current FPL rules, banked FTs are preserved (do not gain +1 on chip week).
            ft = max(1, min(max_ft, ft))
            continue

        cost = int(row.get("event_transfers_cost", 0) or 0)
        made = int(row.get("event_transfers", 0) or 0)
        if cost > 0:
            ft = 1
        else:
            rem = max(0, ft - made)
            ft = min(max_ft, rem + 1)

    return ft


def get_available_chips(
    bootstrap_chips: list[dict[str, Any]],
    chips_history: list[dict[str, Any]],
    next_gw: int,
) -> list[dict[str, Any]]:
    """Determine which chips are available in the active half-season window for next_gw."""
    if not bootstrap_chips:
        used_names = {c.get("name") for c in chips_history}
        return [
            {
                "name": name,
                "short": CHIP_SHORT_LABELS.get(name, name),
                "label": CHIP_LABELS_TH.get(name, name),
                "available": name not in used_names,
                "used_event": next((c["event"] for c in chips_history if c.get("name") == name), None),
            }
            for name in ("wildcard", "freehit", "bboost", "3xc")
        ]

    active_window = [
        c
        for c in bootstrap_chips
        if int(c.get("start_event", 1)) <= next_gw <= int(c.get("stop_event", 38))
    ]
    # Deduplicate by chip name inside the active window
    seen: dict[str, dict[str, Any]] = {}
    for c in active_window:
        name = str(c["name"])
        if name not in seen:
            seen[name] = c

    result: list[dict[str, Any]] = []
    for name, cfg in seen.items():
        start_ev = int(cfg.get("start_event", 1))
        stop_ev = int(cfg.get("stop_event", 38))
        used = next(
            (
                h
                for h in chips_history
                if h.get("name") == name and start_ev <= int(h.get("event", 0)) <= stop_ev
            ),
            None,
        )
        result.append(
            {
                "name": name,
                "short": CHIP_SHORT_LABELS.get(name, name.upper()),
                "label": CHIP_LABELS_TH.get(name, name),
                "available": used is None,
                "used_event": int(used["event"]) if used else None,
                "window": f"GW{start_ev}-GW{stop_ev}",
            }
        )
    return result
