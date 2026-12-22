import unittest

from fpl_engine.services.league import LeagueMixin


class _FakeClient:
    def __init__(self, league_data, bootstrap_data, histories):
        self._league_data = league_data
        self._bootstrap_data = bootstrap_data
        self._histories = histories

    def get_league_standings(self, league_id: int, page: int = 1):
        return self._league_data

    def get_bootstrap(self):
        return self._bootstrap_data

    def get_entry_history(self, entry_id: int):
        return self._histories.get(entry_id, {})


class _DummyLeagueService(LeagueMixin):
    def __init__(self, client):
        self.client = client

    def _fetch_league_page(self, league_id: int, page: int = 1):
        data = self.client.get_league_standings(league_id, page=page)
        return data.get("league", {}), data.get("standings", {}).get("results", [])


class TestLeaguePrizeHistory(unittest.TestCase):
    def _make_service(self, gw_rows_by_gw, unfinished_gw=None):
        events = []
        for gw in sorted(gw_rows_by_gw.keys()):
            events.append({"id": gw, "finished": True, "data_checked": True, "is_current": False})
        if unfinished_gw:
            events.append({"id": unfinished_gw, "finished": False, "data_checked": False, "is_current": True})

        entries = [
            {"entry": 1, "entry_name": "Alpha", "player_name": "A", "rank": 1, "last_rank": 1, "event_total": 60, "total": 200},
            {"entry": 2, "entry_name": "Beta", "player_name": "B", "rank": 2, "last_rank": 2, "event_total": 55, "total": 190},
            {"entry": 3, "entry_name": "Gamma", "player_name": "C", "rank": 3, "last_rank": 3, "event_total": 50, "total": 180},
            {"entry": 4, "entry_name": "Delta", "player_name": "D", "rank": 4, "last_rank": 4, "event_total": 45, "total": 170},
        ]
        histories = {e["entry"]: {"current": [], "chips": []} for e in entries}
        for gw, rows in gw_rows_by_gw.items():
            for eid, pts, hit in rows:
                histories[eid]["current"].append({"event": gw, "points": pts, "event_transfers_cost": hit})
        if unfinished_gw:
            for e in entries:
                histories[e["entry"]]["current"].append({"event": unfinished_gw, "points": 99, "event_transfers_cost": 0})

        client = _FakeClient(
            {"league": {"name": "NBCC Test"}, "standings": {"results": entries}},
            {"events": events},
            histories,
        )
        return _DummyLeagueService(client)

    def test_standard_ranking_ignores_hit_and_skips_unfinished_gw(self):
        # GW1: Alpha 70 (hit -4 ignored -> 70, 1st=60), Beta 68 (2nd=40), Gamma 60 (3rd=20)
        svc = self._make_service(
            {
                1: [(1, 70, 4), (2, 68, 0), (3, 60, 0), (4, 50, 0)],
            },
            unfinished_gw=2,
        )
        res = svc.get_league_prize_history(165167)
        self.assertEqual(res["summary"]["total_gws"], 1)
        self.assertEqual(res["in_progress_gw"], 2)
        self.assertEqual(res["summary"]["total_payout"], 120)

        podium = res["gw_history"][0]["podium"]
        self.assertEqual([(p["entry"], p["place"], p["net_points"], p["prize"]) for p in podium], [
            (1, 1, 70, 60),
            (2, 2, 68, 40),
            (3, 3, 60, 20),
        ])

    def test_tie_splitting_all_cases(self):
        svc = self._make_service({
            # GW1: 2-way tie for 1st -> (60+40)/2 = 50 each, 3rd gets 20
            1: [(1, 70, 0), (2, 70, 0), (3, 60, 0), (4, 50, 0)],
            # GW2: 2-way tie for 2nd -> 1st gets 60, (40+20)/2 = 30 each
            2: [(1, 80, 0), (2, 65, 0), (3, 65, 0), (4, 40, 0)],
            # GW3: 2-way tie for 3rd -> 1st 60, 2nd 40, 3rd split 20/2 = 10 each
            3: [(1, 80, 0), (2, 70, 0), (3, 55, 0), (4, 55, 0)],
            # GW4: 3-way tie for 1st -> (60+40+20)/3 = 40 each
            4: [(1, 60, 0), (2, 60, 0), (3, 60, 0), (4, 30, 0)],
        })
        res = svc.get_league_prize_history(165167)
        self.assertEqual(res["summary"]["total_gws"], 4)
        self.assertEqual(res["summary"]["total_payout"], 480)

        by_entry = {r["entry"]: r for r in res["prize_leaderboard"]}
        # Entry 1: 50 + 60 + 60 + 40 = 210
        self.assertEqual(by_entry[1]["total_prize"], 210)
        # Entry 2: 50 + 30 + 40 + 40 = 160
        self.assertEqual(by_entry[2]["total_prize"], 160)
        # Entry 3: 20 + 30 + 10 + 40 = 100
        self.assertEqual(by_entry[3]["total_prize"], 100)
        # Entry 4: 0 + 0 + 10 + 0 = 10
        self.assertEqual(by_entry[4]["total_prize"], 10)

    def test_live_gw_scores_and_projected_prizes(self):
        svc = self._make_service(
            {1: [(1, 70, 0), (2, 68, 0), (3, 60, 0), (4, 50, 0)]},
            unfinished_gw=2,
        )
        # Attach live data + picks + elements to fake client
        svc.client._bootstrap_data["elements"] = [
            {"id": 101, "web_name": "Haaland"},
            {"id": 102, "web_name": "Salah"},
        ]
        svc.client.get_event_live = lambda gw: {
            "elements": [
                {"id": 101, "stats": {"total_points": 12, "minutes": 90}},
                {"id": 102, "stats": {"total_points": 10, "minutes": 90}},
            ]
        }
        picks_map = {
            1: {"active_chip": "3xc", "picks": [{"element": 101, "multiplier": 3, "is_captain": True}]},
            2: {"active_chip": None, "picks": [{"element": 102, "multiplier": 2, "is_captain": True}]},
            3: {"active_chip": None, "picks": [{"element": 102, "multiplier": 2, "is_captain": True}]},
            4: {"active_chip": None, "picks": [{"element": 101, "multiplier": 1, "is_captain": False}]},
        }
        svc.client.get_entry_picks = lambda eid, gw: picks_map[eid]

        res = svc.get_league_prize_history(165167)
        live = res["live_gw"]
        self.assertIsNotNone(live)
        self.assertEqual(live["gw"], 2)
        rows = live["rows"]
        # Entry 1: 36 (1st=60), Entry 2 & 3: 20 each (tied 2nd=(40+20)/2=30), Entry 4: 12 (4th=0)
        self.assertEqual(
            [(r["entry"], r["live_points"], r["place"], r["tied"], r["projected_prize"]) for r in rows],
            [
                (1, 36, 1, False, 60),
                (2, 20, 2, True, 30),
                (3, 20, 2, True, 30),
                (4, 12, 4, False, 0),
            ],
        )
        self.assertEqual(rows[0]["captain"], "Haaland")
        self.assertEqual(rows[0]["chip"], "3xc")
        self.assertEqual(rows[0]["played"], 1)


    def test_live_gw_applies_fpl_auto_sub_rules(self) -> None:
        svc = self._make_service({1: [(1, 50, 0), (2, 40, 0), (3, 30, 0), (4, 20, 0)]})
        # 1 GK, 3 DEF, 4 MID, 3 FWD = valid 3-4-3 starting XI
        elements = [
            {"id": 1, "web_name": "GK1", "element_type": 1, "team": 1},
            {"id": 2, "web_name": "DEF1", "element_type": 2, "team": 1},
            {"id": 3, "web_name": "DEF2", "element_type": 2, "team": 1},
            {"id": 4, "web_name": "DEF3", "element_type": 2, "team": 1},
            {"id": 5, "web_name": "MID1", "element_type": 3, "team": 1},
            {"id": 6, "web_name": "MID2", "element_type": 3, "team": 1},
            {"id": 7, "web_name": "MID3", "element_type": 3, "team": 1},
            {"id": 8, "web_name": "MID4", "element_type": 3, "team": 1},
            {"id": 9, "web_name": "FWD1", "element_type": 4, "team": 1},
            {"id": 10, "web_name": "FWD2", "element_type": 4, "team": 1},
            {"id": 11, "web_name": "FWD3", "element_type": 4, "team": 1},
            # Bench: GK2, MID5 (pos 13), DEF4 (pos 14)
            {"id": 12, "web_name": "GK2", "element_type": 1, "team": 1},
            {"id": 13, "web_name": "MID5", "element_type": 3, "team": 1},
            {"id": 14, "web_name": "DEF4", "element_type": 2, "team": 1},
        ]
        svc.client.get_bootstrap = lambda: {
            "events": [
                {"id": 1, "finished": True, "data_checked": True, "is_current": False},
                {"id": 2, "finished": False, "data_checked": False, "is_current": True},
            ],
            "elements": elements,
        }
        svc.client.get_fixtures = lambda: [{"event": 2, "team_h": 1, "team_a": 2, "finished": True}]
        live_elements = []
        for el in elements:
            eid = el["id"]
            if eid == 2:  # DEF1 DNP -> must be replaced by DEF4 (not MID5, to keep >=3 DEF!)
                live_elements.append({"id": eid, "stats": {"total_points": 0, "minutes": 0}})
            elif eid == 13:
                live_elements.append({"id": eid, "stats": {"total_points": 9, "minutes": 90}})
            elif eid == 14:
                live_elements.append({"id": eid, "stats": {"total_points": 6, "minutes": 90}})
            else:
                live_elements.append({"id": eid, "stats": {"total_points": 2, "minutes": 90}})
        svc.client.get_event_live = lambda gw, finished=False: {"elements": live_elements}
        picks_1 = [
            {"element": i, "position": i, "multiplier": 1, "is_captain": False}
            for i in range(1, 12)
        ] + [
            {"element": 12, "position": 12, "multiplier": 0, "is_captain": False},
            {"element": 13, "position": 13, "multiplier": 0, "is_captain": False},
            {"element": 14, "position": 14, "multiplier": 0, "is_captain": False},
        ]
        svc.client.get_entry_picks = lambda eid, gw: {"active_chip": None, "picks": picks_1}

        res = svc.get_league_prize_history(165167)
        row = res["live_gw"]["rows"][0]
        self.assertEqual(row["played"], 11)
        # 10 starters * 2 pts = 20 + DEF4 (6 pts) = 26 (NOT MID5 9 pts!)
        self.assertEqual(row["live_points"], 26)
        self.assertEqual(row["auto_subs"][0]["out_name"], "DEF1")
        self.assertEqual(row["auto_subs"][0]["in_name"], "DEF4")


if __name__ == "__main__":
    unittest.main()
