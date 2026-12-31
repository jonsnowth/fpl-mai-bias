import unittest
from unittest.mock import patch
from fpl_engine import server


class TestCreatorRankRoute(unittest.TestCase):
    def test_empty_ids_do_not_fetch(self):
        self.assertEqual(server._creators_ranks(None, None, server.Query("")), {"ranks": {}})

    def test_real_query_with_duplicate_and_invalid_ids(self):
        with patch.object(server, "SERVICE") as service:
            service._cached.side_effect = lambda key, ttl, fetch: fetch()
            service.get_creator_ranks.return_value = {"ranks": {"41": {"overall_rank": 2}}}
            result = server._creators_ranks(None, None, server.Query("ids=100%2C41,0,foo,41"))
            service.get_creator_ranks.assert_called_once_with([41,100])
            self.assertEqual(result["ranks"]["41"]["overall_rank"], 2)
