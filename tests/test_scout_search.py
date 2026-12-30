"""Scout direct matches take precedence over spelling suggestions."""

import unittest

from fpl_engine.services.players import _search_players


class TestScoutSearch(unittest.TestCase):
    players = [
        {"web_name": "Haaland", "full_name": "Erling Haaland", "team_short": "MCI"},
        {"web_name": "Browne", "full_name": "Haalan Browne", "team_short": "SUN"},
        {"web_name": "Ødegaard", "full_name": "Martin Ødegaard", "team_short": "ARS"},
        {"web_name": "João", "full_name": "João Test", "team_short": "ARS"},
    ]

    def names(self, query):
        return [p["web_name"] for p in _search_players(self.players, query)]

    def test_direct_name_and_thai_alias_exclude_similar_tokens(self):
        for query in (" HAALAND ", "ฮาลันด์", "ฮาแลนด์"):
            with self.subTest(query=query):
                self.assertEqual(self.names(query), ["Haaland"])

    def test_misspelling_still_suggests_players(self):
        self.assertIn("Haaland", self.names("haalnd"))
        self.assertEqual(self.names("xyz"), [])

    def test_input_folding_and_club_filter(self):
        self.assertEqual(self.names("odegaard"), ["Ødegaard"])
        self.assertEqual(self.names("joao"), ["João"])
        self.assertEqual(self.names("ars"), ["Ødegaard", "João"])
        self.assertEqual(self.names(""), [p["web_name"] for p in self.players])
