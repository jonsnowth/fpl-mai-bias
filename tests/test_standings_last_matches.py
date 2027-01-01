import unittest
from unittest.mock import MagicMock

from fpl_engine.services.league import LeagueMixin


class TestStandingsLastMatches(unittest.TestCase):
    def test_last_matches_are_per_team_and_venue_not_per_gameweek(self):
        class Service(LeagueMixin):
            client = MagicMock()

        svc = Service()
        svc.client.get_bootstrap.return_value = {
            'events': [{'id': 5, 'is_current': True}],
            'teams': [{'id': n, 'short_name': str(n), 'name': str(n)} for n in (1, 2, 3)],
            'elements': [],
        }
        def fx(ident, gw, home, away, hs, away_score):
            return {'id': ident, 'event': gw, 'finished': True, 'team_h': home, 'team_a': away,
                    'team_h_score': hs, 'team_a_score': away_score, 'kickoff_time': f'2026-09-{ident:02}T12:00:00Z'}
        svc.client.get_fixtures.return_value = [fx(1, 1, 1, 2, 2, 0), fx(2, 3, 3, 1, 1, 1),
                                                fx(3, 3, 2, 1, 2, 0), fx(4, 5, 1, 3, 3, 0)]
        result = svc.get_standings_data(last_matches=2)
        row = lambda mode, team: next(r for r in result[mode] if r['team_id'] == team)
        self.assertEqual((row('all', 1)['p'], row('all', 1)['pts'], row('all', 1)['gf']), (2, 3, 3))
        self.assertEqual((row('home', 1)['p'], row('home', 1)['pts']), (2, 6))
        self.assertEqual((row('away', 1)['p'], row('away', 1)['pts']), (2, 1))
        self.assertEqual(row('all', 3)['p'], 2)
        self.assertEqual(result['last_matches'], 2)

    def test_fixture_xg_uses_complete_keeper_history_and_missing_is_not_zero(self):
        class Service(LeagueMixin):
            client = MagicMock()

        svc = Service()
        svc.client.get_bootstrap.return_value = {
            'events': [{'id': 2, 'is_current': True}],
            'teams': [{'id': 1, 'name': 'A'}, {'id': 2, 'name': 'B'}],
            'elements': [{'id': 11, 'team': 1, 'element_type': 1}, {'id': 22, 'team': 2, 'element_type': 1}],
        }
        svc.client.get_fixtures.return_value = [
            {'id': 99, 'event': 2, 'finished': True, 'team_h': 1, 'team_a': 2,
             'team_h_score': 2, 'team_a_score': 1, 'kickoff_time': '2026-09-01T12:00:00Z'}]
        svc.client.get_element_summaries_bulk.return_value = {
            11: {'history': [{'fixture': 99, 'was_home': True, 'minutes': 90, 'expected_goals_conceded': '0.73'}]},
            22: {'history': [{'fixture': 99, 'was_home': False, 'minutes': 90, 'expected_goals_conceded': '1.62'}]},
        }
        result = svc.get_standings_data(last_matches=1)
        rows = {r['team_id']: r for r in result['all']}
        self.assertEqual((rows[1]['xg'], rows[1]['xga'], rows[1]['xgd']), (1.62, .73, .89))
        self.assertEqual((rows[2]['xg'], rows[2]['xga']), (.73, 1.62))
        range_rows = {r['team_id']: r for r in svc.get_standings_data(from_gw=2, to_gw=2)['all']}
        self.assertEqual((range_rows[1]['xg'], range_rows[1]['xga']), (1.62, .73))
        svc.client.get_element_summaries_bulk.return_value[22]['history'][0]['minutes'] = 45
        rows = {r['team_id']: r for r in svc.get_standings_data(last_matches=1)['all']}
        self.assertIsNone(rows[1]['xg'])
        self.assertIsNone(rows[1]['xgd'])
        self.assertEqual(rows[1]['xga'], .73)

    def test_split_goalkeeper_uses_all_playing_opponent_xg(self):
        class Service(LeagueMixin):
            client = MagicMock()
        svc = Service()
        svc.client.get_bootstrap.return_value = {
            'events': [{'id': 2, 'is_current': True}],
            'teams': [{'id': 1, 'name': 'A'}, {'id': 2, 'name': 'B'}],
            'elements': [{'id': 11, 'team': 1, 'element_type': 1}, {'id': 22, 'team': 2, 'element_type': 1}],
        }
        svc.client.get_fixtures.return_value = [
            {'id': 99, 'event': 2, 'finished': True, 'team_h': 1, 'team_a': 2,
             'team_h_score': 2, 'team_a_score': 1, 'kickoff_time': '2026-09-01T12:00:00Z'}]
        histories = {
            11: {'history': [{'fixture': 99, 'was_home': True, 'minutes': 30, 'expected_goals_conceded': '.2', 'expected_goals': '0'}]},
            22: {'history': [{'fixture': 99, 'was_home': False, 'minutes': 90, 'expected_goals_conceded': '1.62', 'expected_goals': '0'}]},
            33: {'history': [{'fixture': 99, 'was_home': False, 'minutes': 90, 'expected_goals': '.73'}]},
        }
        svc.client.get_element_summaries_bulk.side_effect = lambda ids: {i: histories[i] for i in ids if i in histories}
        svc.client.get_event_live.return_value = {'elements': [
            {'id': i, 'explain': [{'fixture': 99, 'stats': [{'identifier': 'minutes', 'value': m}]}]}
            for i, m in [(11, 30), (22, 90), (33, 90)]]}
        rows = {r['team_id']: r for r in svc.get_standings_data(last_matches=1)['all']}
        self.assertEqual((rows[1]['xg'], rows[1]['xga']), (1.62, .73))
        self.assertEqual((rows[2]['xg'], rows[2]['xga']), (.73, 1.62))
