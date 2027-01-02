import unittest

from fpl_engine.model import build_dgw_bgw_radar
from fpl_engine.services.league import (
    LeagueMixin,
    compute_h2h_matrix,
    compute_league_streaks_and_records,
    compute_manager_skill_metrics,
    compute_provisional_bonus_map,
    compute_season_trajectory,
    run_monte_carlo_simulation,
)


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

    def _cached(self, key: str, ttl: int, fn: Any, max_stale: int | None = None) -> Any:
        return fn()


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

    def test_season_trajectory_cumulative_points_and_ranks(self):
        members = [
            {"entry": 1, "entry_name": "Alpha", "player_name": "A"},
            {"entry": 2, "entry_name": "Beta", "player_name": "B"},
            {"entry": 3, "entry_name": "Gamma", "player_name": "C"},
        ]
        gw_scores = {
            1: {
                1: {"gross_points": 50, "hit": 0, "net_points": 50, "total_points": 50},
                2: {"gross_points": 80, "hit": 4, "net_points": 80, "total_points": 126},
            },
            2: {
                1: {"gross_points": 70, "hit": 0, "net_points": 70, "total_points": 70},
                2: {"gross_points": 40, "hit": 0, "net_points": 40, "total_points": 110},
            },
            3: {
                1: {"gross_points": 70, "hit": 0, "net_points": 70},
                2: {"gross_points": 40, "hit": 0, "net_points": 40},
            },
        }
        traj = compute_season_trajectory(members, gw_scores, [1, 2])
        self.assertEqual(traj["gws"], [1, 2])
        by_e = {s["entry"]: s for s in traj["series"]}
        # GW1: Beta(70)=Gamma(70) tie #1, Alpha(50) #3
        self.assertEqual(by_e[2]["ranks"], [1, 2])
        self.assertEqual(by_e[3]["ranks"], [1, 2])
        # GW2: Alpha(126) #1, Beta(110)=Gamma(110) tie #2
        self.assertEqual(by_e[1]["ranks"], [3, 1])
        self.assertEqual(by_e[1]["points"], [50, 126])
        self.assertEqual(by_e[1]["best_rank"], 1)
        self.assertEqual(by_e[1]["worst_rank"], 3)
        self.assertEqual(by_e[1]["current_rank"], 1)

    def test_season_trajectory_empty_history(self):
        members = [{"entry": 1, "entry_name": "Solo", "player_name": "S"}]
        traj = compute_season_trajectory(members, {}, [])
        self.assertEqual(traj["gws"], [])
        self.assertEqual(len(traj["series"]), 1)
        self.assertEqual(traj["series"][0]["ranks"], [])
        self.assertIsNone(traj["series"][0]["current_rank"])
        self.assertEqual(compute_season_trajectory([], {}, [1, 2])["series"], [])

    def test_skill_metrics_bench_points_consistency_and_best_worst_gw(self):
        member_meta = {
            1: {"entry": 1, "entry_name": "Steady", "player_name": "S", "rank": 1, "total": 180, "podiums": 2},
            2: {"entry": 2, "entry_name": "Volatile", "player_name": "V", "rank": 2, "total": 180, "podiums": 1},
        }
        gw_scores = {
            1: {
                1: {"net_points": 60, "gross_points": 60, "hit": 0, "points_on_bench": 5, "event_transfers": 1},
                2: {"net_points": 60, "gross_points": 60, "hit": 0, "points_on_bench": 4, "event_transfers": 1},
                3: {"net_points": 60, "gross_points": 60, "hit": 0, "points_on_bench": 3, "event_transfers": 0},
            },
            2: {
                1: {"net_points": 90, "gross_points": 90, "hit": 0, "points_on_bench": 10, "event_transfers": 2},
                2: {"net_points": 30, "gross_points": 30, "hit": 0, "points_on_bench": 15, "event_transfers": 1},
                3: {"net_points": 60, "gross_points": 60, "hit": 0, "points_on_bench": 5, "event_transfers": 1},
            },
        }
        res = compute_manager_skill_metrics(member_meta, gw_scores, [], [1, 2, 3])
        by_e = {m["entry"]: m for m in res["metrics"]}
        self.assertEqual(by_e[1]["bench_points_left"], 12)
        self.assertEqual(by_e[1]["consistency_sd"], 0.0)
        self.assertEqual((by_e[1]["best_gw"], by_e[1]["best_gw_pts"]), (1, 60))
        self.assertEqual((by_e[1]["worst_gw"], by_e[1]["worst_gw_pts"]), (1, 60))
        self.assertEqual(by_e[2]["bench_points_left"], 30)
        self.assertGreater(by_e[2]["consistency_sd"], 20.0)
        self.assertEqual((by_e[2]["best_gw"], by_e[2]["best_gw_pts"]), (1, 90))
        self.assertEqual((by_e[2]["worst_gw"], by_e[2]["worst_gw_pts"]), (2, 30))

    def test_skill_metrics_transfer_hit_roi_worth_vs_not_worth(self):
        member_meta = {
            1: {"entry": 1, "entry_name": "SmartHit", "player_name": "A", "rank": 1, "total": 100, "podiums": 1},
            2: {"entry": 2, "entry_name": "BadHit", "player_name": "B", "rank": 2, "total": 70, "podiums": 0},
            3: {"entry": 3, "entry_name": "NoHit", "player_name": "C", "rank": 3, "total": 60, "podiums": 0},
        }
        # League GW1 avg = (80 + 40 + 60) / 3 = 60.0
        # Entry 1: (80 - 4) - 60 = +16.0 -> "คุ้ม"
        # Entry 2: (40 - 8) - 60 = -28.0 -> "ไม่คุ้ม"
        # Entry 3: no hit -> "ไม่เคยติดลบ"
        gw_scores = {
            1: {1: {"net_points": 80, "gross_points": 80, "hit": 4, "points_on_bench": 2, "event_transfers": 2}},
            2: {1: {"net_points": 40, "gross_points": 40, "hit": 8, "points_on_bench": 2, "event_transfers": 3}},
            3: {1: {"net_points": 60, "gross_points": 60, "hit": 0, "points_on_bench": 2, "event_transfers": 1}},
        }
        res = compute_manager_skill_metrics(member_meta, gw_scores, [], [1])
        by_e = {m["entry"]: m for m in res["metrics"]}
        self.assertEqual(by_e[1]["transfer_hit_roi"], 16.0)
        self.assertEqual(by_e[1]["transfer_hit_verdict"], "คุ้ม")
        self.assertEqual(by_e[2]["transfer_hit_roi"], -28.0)
        self.assertEqual(by_e[2]["transfer_hit_verdict"], "ไม่คุ้ม")
        self.assertEqual(by_e[3]["transfer_hit_roi"], 0.0)
        self.assertEqual(by_e[3]["transfer_hit_verdict"], "ไม่เคยติดลบ")

    def test_skill_metrics_captaincy_efficiency_from_picks_and_proxy(self):
        member_meta = {
            1: {"entry": 1, "entry_name": "PicksExact", "player_name": "A", "rank": 1, "total": 100, "podiums": 1},
            2: {"entry": 2, "entry_name": "HistoryProxy", "player_name": "B", "rank": 2, "total": 100, "podiums": 1},
        }
        gw_scores = {
            1: {1: {"net_points": 80, "gross_points": 80, "hit": 0, "points_on_bench": 20, "captain_points": 12, "max_starter_points": 15}},
            2: {1: {"net_points": 80, "gross_points": 80, "hit": 0, "points_on_bench": 20}},
        }
        res = compute_manager_skill_metrics(member_meta, gw_scores, [], [1])
        by_e = {m["entry"]: m for m in res["metrics"]}
        self.assertEqual(by_e[1]["captaincy_source"], "picks")
        self.assertEqual(by_e[1]["captaincy_efficiency_pct"], 80.0)
        self.assertEqual(by_e[2]["captaincy_source"], "history_proxy")
        self.assertEqual(by_e[2]["captaincy_efficiency_pct"], 80.0)
        self.assertGreaterEqual(by_e[1]["captaincy_efficiency_pct"], 0.0)
        self.assertLessEqual(by_e[1]["captaincy_efficiency_pct"], 100.0)

    def test_awards_and_hall_of_shame_selection(self):
        member_meta = {
            1: {"entry": 1, "entry_name": "CapKing", "player_name": "A", "rank": 1, "total": 200, "podiums": 1},
            2: {"entry": 2, "entry_name": "BenchKing", "player_name": "B", "rank": 2, "total": 180, "podiums": 2},
            3: {"entry": 3, "entry_name": "HitKing", "player_name": "C", "rank": 3, "total": 150, "podiums": 3},
            4: {"entry": 4, "entry_name": "SteadyBot", "player_name": "D", "rank": 4, "total": 160, "podiums": 0},
        }
        gw_scores = {
            1: {
                1: {"net_points": 70, "gross_points": 70, "hit": 0, "points_on_bench": 1, "captain_points": 15, "max_starter_points": 15},
                2: {"net_points": 65, "gross_points": 65, "hit": 0, "points_on_bench": 2, "captain_points": 10, "max_starter_points": 10},
                3: {"net_points": 65, "gross_points": 65, "hit": 0, "points_on_bench": 1, "captain_points": 12, "max_starter_points": 12},
            },
            2: {
                1: {"net_points": 70, "gross_points": 70, "hit": 0, "points_on_bench": 20, "captain_points": 5, "max_starter_points": 15},
                2: {"net_points": 50, "gross_points": 50, "hit": 0, "points_on_bench": 18, "captain_points": 5, "max_starter_points": 15},
                3: {"net_points": 60, "gross_points": 60, "hit": 0, "points_on_bench": 12, "captain_points": 5, "max_starter_points": 15},
            },
            3: {
                1: {"net_points": 65, "gross_points": 65, "hit": 8, "points_on_bench": 5, "captain_points": 6, "max_starter_points": 12},
                2: {"net_points": 35, "gross_points": 35, "hit": 8, "points_on_bench": 5, "captain_points": 6, "max_starter_points": 12},
                3: {"net_points": 50, "gross_points": 50, "hit": 8, "points_on_bench": 5, "captain_points": 6, "max_starter_points": 12},
            },
            4: {
                1: {"net_points": 53, "gross_points": 53, "hit": 0, "points_on_bench": 2, "captain_points": 4, "max_starter_points": 10},
                2: {"net_points": 53, "gross_points": 53, "hit": 0, "points_on_bench": 2, "captain_points": 4, "max_starter_points": 10},
                3: {"net_points": 53, "gross_points": 53, "hit": 0, "points_on_bench": 2, "captain_points": 4, "max_starter_points": 10},
            },
        }
        res = compute_manager_skill_metrics(member_meta, gw_scores, [], [1, 2, 3])
        awards = res["awards"]
        self.assertEqual(awards["best_captain"]["entry"], 1)
        self.assertEqual(awards["bench_warmer"]["entry"], 2)
        self.assertEqual(awards["hit_maniac"]["entry"], 3)
        self.assertEqual(awards["luckiest"]["entry"], 3)
        self.assertEqual(awards["most_consistent"]["entry"], 4)
        self.assertIsNotNone(awards["best_hit_roi"])

    def test_monte_carlo_probabilities_sum_and_determinism(self):
        standings = [
            {"entry": 1, "entry_name": "Leader", "player_name": "A", "rank": 1, "total": 1000},
            {"entry": 2, "entry_name": "Chaser", "player_name": "B", "rank": 2, "total": 960},
            {"entry": 3, "entry_name": "Mid", "player_name": "C", "rank": 3, "total": 920},
            {"entry": 4, "entry_name": "Trailer", "player_name": "D", "rank": 4, "total": 850},
        ]
        skills = [
            {"entry": 1, "avg_gw_pts": 62.0, "consistency_sd": 10.0},
            {"entry": 2, "avg_gw_pts": 60.0, "consistency_sd": 12.0},
            {"entry": 3, "avg_gw_pts": 58.0, "consistency_sd": 12.0},
            {"entry": 4, "avg_gw_pts": 54.0, "consistency_sd": 14.0},
        ]
        r1 = run_monte_carlo_simulation(standings, skills, gws_left=10, n_sims=5000, seed=123)
        r2 = run_monte_carlo_simulation(standings, skills, gws_left=10, n_sims=5000, seed=123)
        self.assertEqual(r1, r2)
        self.assertEqual(r1["simulations"], 5000)
        total_win_pct = sum(row["season_win_pct"] for row in r1["rows"])
        self.assertAlmostEqual(total_win_pct, 100.0, delta=0.5)
        by_e = {row["entry"]: row for row in r1["rows"]}
        self.assertGreater(by_e[1]["season_win_pct"], by_e[4]["season_win_pct"])

    def test_monte_carlo_uses_xpts_and_p10_p90_spread(self):
        standings = [
            {"entry": 1, "entry_name": "LowProj", "player_name": "A", "rank": 1, "total": 500},
            {"entry": 2, "entry_name": "HighProj", "player_name": "B", "rank": 2, "total": 500},
            {"entry": 3, "entry_name": "MidProj", "player_name": "C", "rank": 3, "total": 500},
            {"entry": 4, "entry_name": "WeakProj", "player_name": "D", "rank": 4, "total": 500},
        ]
        skills = [{"entry": i, "avg_gw_pts": 50.0, "consistency_sd": 10.0} for i in range(1, 5)]
        next_proj = {
            1: {"xpts": 40.0, "p10": 28.0, "p90": 52.0},
            2: {"xpts": 78.0, "p10": 62.0, "p90": 94.0},
            3: {"xpts": 55.0, "p10": 43.0, "p90": 67.0},
            4: {"xpts": 35.0, "p10": 22.0, "p90": 48.0},
        }
        res = run_monte_carlo_simulation(standings, skills, gws_left=5, next_gw_proj=next_proj, n_sims=5000, seed=7)
        by_e = {row["entry"]: row for row in res["rows"]}
        self.assertEqual(by_e[2]["next_gw_xpts"], 78.0)
        self.assertEqual(by_e[2]["next_gw_p10"], 62.0)
        self.assertEqual(by_e[2]["next_gw_p90"], 94.0)
        self.assertGreater(by_e[2]["next_gw_top3_pct"], by_e[4]["next_gw_top3_pct"])

    def test_monte_carlo_edge_cases_zero_gws_left_and_single_member(self):
        standings = [
            {"entry": 1, "entry_name": "TieA", "player_name": "A", "rank": 1, "total": 500},
            {"entry": 2, "entry_name": "TieB", "player_name": "B", "rank": 1, "total": 500},
            {"entry": 3, "entry_name": "Third", "player_name": "C", "rank": 3, "total": 450},
        ]
        res0 = run_monte_carlo_simulation(standings, [], gws_left=0, n_sims=5000, seed=1)
        by_e = {row["entry"]: row for row in res0["rows"]}
        self.assertEqual(by_e[1]["season_win_pct"], 50.0)
        self.assertEqual(by_e[2]["season_win_pct"], 50.0)
        self.assertEqual(by_e[3]["season_win_pct"], 0.0)
        self.assertEqual(by_e[1]["next_gw_top3_pct"], 0.0)

        solo = run_monte_carlo_simulation([standings[0]], [], gws_left=3, n_sims=200, seed=2)
        self.assertEqual(solo["rows"][0]["season_win_pct"], 100.0)
        self.assertEqual(solo["rows"][0]["next_gw_top3_pct"], 100.0)

        empty = run_monte_carlo_simulation([], [], gws_left=5, n_sims=100, seed=3)
        self.assertEqual(empty["rows"], [])

    def test_live_gw_what_if_players_ownership_and_multipliers(self):
        svc = self._make_service({1: [(1, 70, 0), (2, 68, 0), (3, 60, 0), (4, 50, 0)]}, unfinished_gw=2)
        svc.client._bootstrap_data["elements"] = [
            {"id": 101, "web_name": "Haaland", "element_type": 4, "team": 1},
            {"id": 102, "web_name": "Salah", "element_type": 3, "team": 2},
        ]
        svc.client.get_event_live = lambda gw: {
            "elements": [
                {"id": 101, "stats": {"total_points": 10, "minutes": 90}},
                {"id": 102, "stats": {"total_points": 8, "minutes": 90}},
            ]
        }
        picks_map = {
            1: {"active_chip": "3xc", "picks": [{"element": 101, "position": 1, "multiplier": 3, "is_captain": True}]},
            2: {"active_chip": None, "picks": [{"element": 101, "position": 1, "multiplier": 2, "is_captain": True}]},
            3: {"active_chip": None, "picks": [{"element": 102, "position": 1, "multiplier": 2, "is_captain": True}]},
            4: {"active_chip": None, "picks": [{"element": 101, "position": 1, "multiplier": 1, "is_captain": False}]},
        }
        svc.client.get_entry_picks = lambda eid, gw: picks_map[eid]

        res = svc.get_league_prize_history(165167)
        wi = res["live_gw"]["what_if_players"]
        self.assertTrue(wi)
        self.assertEqual(wi[0]["id"], 101)
        self.assertEqual(wi[0]["name"], "Haaland")
        self.assertEqual(wi[0]["pos"], 4)
        self.assertEqual(len(wi[0]["owners"]), 3)
        owner_mults = {o["entry"]: o["mult"] for o in wi[0]["owners"]}
        self.assertEqual(owner_mults, {1: 3, 2: 2, 4: 1})

    def test_special_chars_in_names_do_not_break_league_history(self):
        events = [{"id": 1, "finished": True, "data_checked": True, "is_current": False}]
        entries = [
            {
                "entry": 1,
                "entry_name": "<script>alert('x')</script>",
                "player_name": 'Bob "O\'Reilly" & Co',
                "rank": 1,
                "last_rank": 1,
                "event_total": 60,
                "total": 60,
            },
            {
                "entry": 2,
                "entry_name": "Normal <b>Team</b>",
                "player_name": "Alice <img src=x>",
                "rank": 2,
                "last_rank": 2,
                "event_total": 50,
                "total": 50,
            },
        ]
        histories = {
            1: {"current": [{"event": 1, "points": 60, "event_transfers_cost": 4, "points_on_bench": 5, "total_points": 56}], "chips": []},
            2: {"current": [{"event": 1, "points": 50, "event_transfers_cost": 0, "points_on_bench": 3, "total_points": 50}], "chips": []},
        }
        client = _FakeClient(
            {"league": {"name": '<svg onload=alert(1)>'}, "standings": {"results": entries}},
            {"events": events},
            histories,
        )
        svc = _DummyLeagueService(client)
        res = svc.get_league_prize_history(165167)
        self.assertIn("season_trajectory", res)
        self.assertIn("skill_metrics", res)
        self.assertIn("awards", res)
        self.assertIn("monte_carlo", res)
        self.assertEqual(res["season_trajectory"]["series"][0]["entry_name"], "<script>alert('x')</script>")

    def test_h2h_matrix_all_play_all_points_and_ties(self):
        members = [
            {"entry": 1, "entry_name": "Alpha", "player_name": "A"},
            {"entry": 2, "entry_name": "Beta", "player_name": "B"},
            {"entry": 3, "entry_name": "Gamma", "player_name": "C"},
        ]
        # GW1: A=70, B=60, C=60 -> A beats B,C (2W); B draws C (1D,1L); C draws B (1D,1L)
        # GW2: A=50, B=80, C=40 -> B beats A,C (2W); A beats C (1W,1L); C (2L)
        gw_scores = {
            1: {1: {"net_points": 70}, 2: {"net_points": 50}},
            2: {1: {"net_points": 60}, 2: {"net_points": 80}},
            3: {1: {"net_points": 60}, 2: {"net_points": 40}},
        }
        res = compute_h2h_matrix(members, gw_scores, [1, 2])
        self.assertEqual(res["gws_count"], 2)
        by_e = {r["entry"]: r for r in res["table"]}
        # A: 3W 0D 1L = 9 pts, B: 2W 1D 1L = 7 pts, C: 0W 1D 3L = 1 pt
        self.assertEqual((by_e[1]["wins"], by_e[1]["draws"], by_e[1]["losses"], by_e[1]["h2h_pts"]), (3, 0, 1, 9))
        self.assertEqual((by_e[2]["wins"], by_e[2]["draws"], by_e[2]["losses"], by_e[2]["h2h_pts"]), (2, 1, 1, 7))
        self.assertEqual((by_e[3]["wins"], by_e[3]["draws"], by_e[3]["losses"], by_e[3]["h2h_pts"]), (0, 1, 3, 1))
        self.assertEqual(by_e[1]["vs"]["2"], {"w": 1, "d": 0, "l": 1})

    def test_provisional_bonus_map_handles_ties_and_skips_official_bonus(self):
        fixtures = [
            {"event": 2, "team_h": 1, "team_a": 2, "started": True},
            {"event": 2, "team_h": 3, "team_a": 4, "started": True},
        ]
        elements_by_id = {
            10: {"id": 10, "team": 1},
            11: {"id": 11, "team": 1},
            12: {"id": 12, "team": 2},
            20: {"id": 20, "team": 3},
        }
        live_elements = [
            {"id": 10, "stats": {"minutes": 90, "bps": 40, "bonus": 0}},
            {"id": 11, "stats": {"minutes": 90, "bps": 40, "bonus": 0}},
            {"id": 12, "stats": {"minutes": 90, "bps": 30, "bonus": 0}},
            # Fixture 2 already has official bonus -> must be skipped
            {"id": 20, "stats": {"minutes": 90, "bps": 50, "bonus": 3}},
        ]
        bmap = compute_provisional_bonus_map(fixtures, live_elements, elements_by_id, 2)
        self.assertEqual(bmap.get(10), 3)
        self.assertEqual(bmap.get(11), 3)
        self.assertEqual(bmap.get(12), 1)
        self.assertNotIn(20, bmap)

    def test_live_gw_includes_provisional_bonus_and_defcon_alerts(self):
        svc = self._make_service({1: [(1, 70, 0), (2, 68, 0), (3, 60, 0), (4, 50, 0)]}, unfinished_gw=2)
        svc.client._bootstrap_data["elements"] = [
            {"id": 101, "web_name": "DefenderA", "element_type": 2, "team": 1},
            {"id": 102, "web_name": "MidB", "element_type": 3, "team": 2},
        ]
        svc.client.get_fixtures = lambda: [{"event": 2, "team_h": 1, "team_a": 2, "started": True, "finished": False}]
        svc.client.get_event_live = lambda gw: {
            "elements": [
                {"id": 101, "stats": {"total_points": 6, "minutes": 90, "bps": 42, "bonus": 0, "defensive_contribution": 10}},
                {"id": 102, "stats": {"total_points": 5, "minutes": 90, "bps": 30, "bonus": 0, "defensive_contribution": 10}},
            ]
        }
        picks_map = {
            1: {"active_chip": None, "picks": [{"element": 101, "position": 1, "multiplier": 2, "is_captain": True}]},
            2: {"active_chip": None, "picks": [{"element": 102, "position": 1, "multiplier": 1, "is_captain": False}]},
            3: {"active_chip": None, "picks": [{"element": 102, "position": 1, "multiplier": 1, "is_captain": False}]},
            4: {"active_chip": None, "picks": [{"element": 101, "position": 1, "multiplier": 1, "is_captain": False}]},
        }
        svc.client.get_entry_picks = lambda eid, gw: picks_map[eid]
        res = svc.get_league_prize_history(165167)
        live = res["live_gw"]
        by_e = {r["entry"]: r for r in live["rows"]}
        # DefenderA BPS +3, captained by entry 1 -> +6 provisional bonus
        self.assertEqual(by_e[1]["provisional_bonus"], 6)
        self.assertEqual(by_e[1]["live_points_with_bonus"], 18)
        alerts = live["defcon_alerts"]
        self.assertEqual(len(alerts), 2)
        self.assertTrue(any(a["name"] == "DefenderA" and a["done"] for a in alerts))
        self.assertTrue(any(a["name"] == "MidB" and not a["done"] and a["dc"] == 10 and a["need"] == 12 for a in alerts))

    def test_league_deep_scan_exact_captaincy_and_lineup_pts_left(self):
        svc = self._make_service({1: [(1, 70, 0), (2, 60, 0), (3, 50, 0), (4, 40, 0)]})
        svc.client._bootstrap_data["elements"] = [
            {"id": 1, "web_name": "CapPick", "element_type": 3},
            {"id": 2, "web_name": "BestStarter", "element_type": 3},
            {"id": 3, "web_name": "BenchHero", "element_type": 3},
        ]
        svc.client.get_event_live = lambda gw, finished=True: {
            "elements": [
                {"id": 1, "stats": {"total_points": 5}},
                {"id": 2, "stats": {"total_points": 10}},
                {"id": 3, "stats": {"total_points": 9}},
            ]
        }
        picks_map = {
            1: {"active_chip": None, "picks": [
                {"element": 1, "position": 1, "multiplier": 2, "is_captain": True},
                {"element": 2, "position": 2, "multiplier": 1, "is_captain": False},
                {"element": 3, "position": 12, "multiplier": 0, "is_captain": False},
            ]},
            2: {"active_chip": None, "picks": [
                {"element": 2, "position": 1, "multiplier": 2, "is_captain": True},
                {"element": 1, "position": 2, "multiplier": 1, "is_captain": False},
            ]},
            3: {"active_chip": None, "picks": []},
            4: {"active_chip": None, "picks": []},
        }
        svc.client.get_entry_picks = lambda eid, gw: picks_map[eid]
        scan = svc.get_league_deep_scan(165167, max_gws=5)
        self.assertEqual(scan["gws_scanned"], [1])
        by_e = {r["entry"]: r for r in scan["rows"]}
        # Entry 1 captained 5 instead of 10 -> 50% efficiency, cap_pts_left=5, lineup_pts_left=9-5=4
        self.assertEqual(by_e[1]["exact_captaincy_efficiency_pct"], 50.0)
        self.assertEqual(by_e[1]["cap_pts_left"], 5)
        self.assertEqual(by_e[1]["lineup_pts_left"], 4)
        self.assertEqual(by_e[1]["best_bench_pts"], 9)
        # Entry 2 captained 10 (best starter) -> 100%
        self.assertEqual(by_e[2]["exact_captaincy_efficiency_pct"], 100.0)

    def test_dgw_bgw_radar_detects_double_blank_and_postponed(self):
        bootstrap = {
            "teams": [
                {"id": 1, "short_name": "ARS", "name": "Arsenal"},
                {"id": 2, "short_name": "MCI", "name": "Man City"},
                {"id": 3, "short_name": "LIV", "name": "Liverpool"},
                {"id": 4, "short_name": "CHE", "name": "Chelsea"},
                {"id": 5, "short_name": "TOT", "name": "Spurs"},
                {"id": 6, "short_name": "MUN", "name": "Man Utd"},
            ]
        }
        fixtures = [
            # GW20: ARS & MCI double (2 matches each) -> BB, TC on GW20; WC on GW19
            {"event": 20, "team_h": 1, "team_a": 2, "finished": False},
            {"event": 20, "team_h": 2, "team_a": 1, "finished": False},
            # GW21: 4+ teams blank (only 1 match played between ARS and MCI) -> FH on GW21
            {"event": 21, "team_h": 1, "team_a": 2, "finished": False},
            # Postponed TBD
            {"event": None, "team_h": 3, "team_a": 4, "finished": False},
        ]
        radar = build_dgw_bgw_radar(bootstrap, fixtures, start_gw=19, horizon=3)
        self.assertEqual(radar["unscheduled_count"], 1)
        by_gw = {g["gw"]: g for g in radar["gws"]}
        self.assertIn("WC", by_gw[19]["recommended_chips"])
        self.assertIn("BB", by_gw[20]["recommended_chips"])
        self.assertIn("TC", by_gw[20]["recommended_chips"])
        self.assertEqual(by_gw[20]["double_count"], 2)
        self.assertIn("FH", by_gw[21]["recommended_chips"])
        self.assertEqual(by_gw[21]["blank_count"], 4)

    def test_hall_of_fame_streaks_drought_and_records(self):
        member_meta = {
            1: {"entry": 1, "entry_name": "Hot", "player_name": "A"},
            2: {"entry": 2, "entry_name": "Cold", "player_name": "B"},
        }
        gw_history = [
            {"gw": 1, "podium": [{"entry": 1}]},
            {"gw": 2, "podium": [{"entry": 1}]},
            {"gw": 3, "podium": [{"entry": 1}]},
        ]
        gw_scores = {
            1: {
                1: {"net_points": 90, "points_on_bench": 2, "hit": 0},
                2: {"net_points": 80, "points_on_bench": 18, "hit": 4},
                3: {"net_points": 70, "points_on_bench": 3, "hit": 0},
            },
            2: {
                1: {"net_points": 40, "points_on_bench": 5, "hit": 8},
                2: {"net_points": 30, "points_on_bench": 1, "hit": 0},
                3: {"net_points": 50, "points_on_bench": 0, "hit": 0},
            },
        }
        hof = compute_league_streaks_and_records(member_meta, gw_history, gw_scores, [1, 2, 3])
        self.assertEqual(hof["longest_podium_streak"]["entry"], 1)
        self.assertEqual(hof["longest_podium_streak"]["streak"], 3)
        self.assertEqual(hof["longest_drought"]["entry"], 2)
        self.assertEqual(hof["longest_drought"]["drought"], 3)
        self.assertEqual(hof["records"]["highest_single_gw"]["value"], 90)
        self.assertEqual(hof["records"]["lowest_single_gw"]["value"], 30)
        self.assertEqual(hof["records"]["highest_single_bench"]["value"], 18)
        self.assertEqual(hof["records"]["biggest_single_hit"]["value"], 8)
        self.assertEqual(hof["form_table_5gw"][0]["entry"], 1)

    def test_hall_of_fame_empty_history(self):
        hof = compute_league_streaks_and_records({}, [], {}, [])
        self.assertIsNone(hof["longest_podium_streak"])
        self.assertIsNone(hof["longest_drought"])
        self.assertEqual(hof["form_table_5gw"], [])


class TestNbccGwDetails(unittest.TestCase):
    def _make_service(self):
        entries = [
            {"entry": 1, "entry_name": "Alpha", "player_name": "A", "rank": 1, "last_rank": 1, "event_total": 60, "total": 200},
            {"entry": 2, "entry_name": "Beta", "player_name": "B", "rank": 2, "last_rank": 2, "event_total": 55, "total": 190},
            {"entry": 3, "entry_name": "Gamma", "player_name": "C", "rank": 3, "last_rank": 3, "event_total": 50, "total": 180},
        ]
        bootstrap = {
            "events": [{"id": 18, "finished": True, "data_checked": True, "is_current": False}],
            "elements": [
                {"id": 101, "web_name": "Haaland", "element_type": 4, "team": 1},
                {"id": 102, "web_name": "Salah", "element_type": 3, "team": 2},
                {"id": 103, "web_name": "DNPPlayer", "element_type": 2, "team": 3},
            ],
        }
        client = _FakeClient(
            {"league": {"name": "NBCC Test"}, "standings": {"results": entries}},
            bootstrap,
            {},
        )
        # Event live for finished GW18: Haaland 90 mins, Salah 90 mins, DNPPlayer 0 mins
        client.get_event_live = lambda gw, finished=True: {
            "elements": [
                {"id": 101, "stats": {"total_points": 8, "minutes": 90}},
                {"id": 102, "stats": {"total_points": 6, "minutes": 90}},
                {"id": 103, "stats": {"total_points": 0, "minutes": 0}},
            ]
        }
        # Picks: Entry1 captains Haaland (11 starters, 11 played), Entry2 captains Salah (10 starters, 10 played, 1 DNP), Entry3 captains DNPPlayer
        picks_map = {
            1: {"active_chip": None, "picks": [{"element": 101, "position": i, "multiplier": 2 if i == 1 else 1, "is_captain": i == 1} for i in range(1, 12)] + [{"element": 103, "position": 12, "multiplier": 0, "is_captain": False}]},
            2: {"active_chip": None, "picks": [{"element": 102, "position": i, "multiplier": 2 if i == 1 else 1, "is_captain": i == 1} for i in range(1, 11)] + [{"element": 103, "position": 11, "multiplier": 1, "is_captain": False}, {"element": 101, "position": 12, "multiplier": 0, "is_captain": False}]},
            3: {"active_chip": None, "picks": [{"element": 103, "position": i, "multiplier": 2 if i == 1 else 1, "is_captain": i == 1} for i in range(1, 12)] + [{"element": 101, "position": 12, "multiplier": 0, "is_captain": False}]},
        }
        client.get_entry_picks = lambda eid, gw: picks_map.get(eid, {})
        return _DummyLeagueService(client)

    def test_get_nbcc_gw_details_returns_captain_starters_played(self):
        svc = self._make_service()
        res = svc.get_nbcc_gw_details(165167, 18)
        self.assertEqual(res["gw"], 18)
        by_e = {r["entry"]: r for r in res["rows"]}
        # Entry 1: captain Haaland, 11 starters, 11 played (all 90 mins)
        self.assertEqual(by_e[1]["captain"], "Haaland")
        self.assertEqual(by_e[1]["starters"], 11)
        self.assertEqual(by_e[1]["played"], 11)
        # Entry 2: captain Salah, 11 starters, 10 played (DNPPlayer at position 11 has 0 mins)
        self.assertEqual(by_e[2]["captain"], "Salah")
        self.assertEqual(by_e[2]["starters"], 11)
        self.assertEqual(by_e[2]["played"], 10)
        # Entry 3: captain DNPPlayer, 11 starters all DNPPlayer (0 mins) -> played=0
        self.assertEqual(by_e[3]["captain"], "DNPPlayer")
        self.assertEqual(by_e[3]["starters"], 11)
        self.assertEqual(by_e[3]["played"], 0)

    def test_get_nbcc_gw_details_cached(self):
        svc = self._make_service()
        res1 = svc.get_nbcc_gw_details(165167, 18)
        res2 = svc.get_nbcc_gw_details(165167, 18)
        self.assertEqual(res1, res2)


if __name__ == "__main__":
    unittest.main()
