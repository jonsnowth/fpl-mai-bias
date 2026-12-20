import sys
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import MagicMock, patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))

import fetch_injury_news as fin  # noqa: E402


def _sample_teams():
    return [
        {"id": 1, "name": "Arsenal", "short_name": "ARS"},
        {"id": 2, "name": "Chelsea", "short_name": "CHE"},
        {"id": 3, "name": "Brighton", "short_name": "BHA"},
        {"id": 4, "name": "Man City", "short_name": "MCI"},
        {"id": 5, "name": "Crystal Palace", "short_name": "CRY"},
        {"id": 6, "name": "Spurs", "short_name": "TOT"},
        {"id": 7, "name": "Aston Villa", "short_name": "AVL"},
    ]


def _sample_elements():
    return [
        {
            "id": 10, "web_name": "Gabriel", "first_name": "Gabriel", "second_name": "dos Santos Magalhães",
            "team": 1, "status": "d", "chance_of_playing_next_round": 75,
            "news": "Knock - 75% chance of playing", "news_added": "2026-12-18T10:00:00Z",
        },
        {
            "id": 11, "web_name": "Gabriel", "first_name": "Gabriel", "second_name": "Jesus",
            "team": 1, "status": "a", "chance_of_playing_next_round": 100,
            "news": "", "news_added": None,
        },
        {
            "id": 20, "web_name": "João Pedro", "first_name": "João Pedro", "second_name": "Junqueira de Jesus",
            "team": 3, "status": "a", "chance_of_playing_next_round": 100,
            "news": "", "news_added": None,
        },
        {
            "id": 21, "web_name": "Pedro Neto", "first_name": "Pedro", "second_name": "Neto",
            "team": 2, "status": "a", "chance_of_playing_next_round": 100,
            "news": "", "news_added": None,
        },
        {
            "id": 30, "web_name": "Saka", "first_name": "Bukayo", "second_name": "Saka",
            "team": 1, "status": "i", "chance_of_playing_next_round": 0,
            "news": "Hamstring injury", "news_added": "2026-12-17T12:00:00Z",
        },
        {
            "id": 40, "web_name": "Sarr", "first_name": "Ismaïla", "second_name": "Sarr",
            "team": 5, "status": "a", "chance_of_playing_next_round": 100,
            "news": "", "news_added": None,
        },
        {
            "id": 41, "web_name": "P.M.Sarr", "first_name": "Pape Matar", "second_name": "Sarr",
            "team": 6, "status": "a", "chance_of_playing_next_round": 100,
            "news": "", "news_added": None,
        },
        {
            "id": 50, "web_name": "James", "first_name": "Reece", "second_name": "James",
            "team": 2, "status": "a", "chance_of_playing_next_round": 100,
            "news": "", "news_added": None,
        },
        {
            "id": 60, "web_name": "Martínez", "first_name": "Emiliano", "second_name": "Martínez",
            "team": 7, "status": "a", "chance_of_playing_next_round": 100,
            "news": "", "news_added": None,
        },
    ]


class TestInjuryNewsPipeline(unittest.TestCase):
    def test_ambiguous_name_resolution_requires_club_or_manager_context(self):
        resolver = fin.PlayerResolver(_sample_elements(), _sample_teams())

        # Ambiguous single token with no club/manager context -> skipped (None / [])
        self.assertIsNone(resolver.resolve_name("Sarr", context_text="Sarr spotted in training"))
        self.assertEqual(resolver.find_mentions("Sarr has a hamstring doubt before the weekend"), [])
        self.assertIsNone(resolver.resolve_name("James", context_text="James ruled out with knock"))
        self.assertIsNone(resolver.resolve_name("Gabriel", context_text="Gabriel misses training"))

        # With club or manager context -> resolves unambiguously
        p_palace = resolver.resolve_name("Sarr", context_text="Glasner confirms Sarr is back in full training")
        self.assertIsNotNone(p_palace)
        self.assertEqual(p_palace["id"], 40)

        p_spurs = resolver.resolve_name("Sarr", context_text="Tottenham midfielder Sarr faces late fitness test")
        self.assertIsNotNone(p_spurs)
        self.assertEqual(p_spurs["id"], 41)

        p_james = resolver.resolve_name("James", context_text="Chelsea boss Maresca says James is available")
        self.assertIsNotNone(p_james)
        self.assertEqual(p_james["id"], 50)

        # Unambiguous full name always resolves
        p_saka = resolver.find_mentions("Bukayo Saka returned to full training with Arsenal")
        self.assertEqual([p["id"] for p in p_saka], [30])

    def test_signal_classification_distinguishes_individual_vs_full_training(self):
        self.assertEqual(fin.classify_signal("Player ruled out for 4 weeks with hamstring injury"), "RULED_OUT")
        self.assertEqual(fin.classify_signal("Doing light training and individual rehab on the grass"), "INDIVIDUAL_TRAINING")
        self.assertEqual(fin.classify_signal("Back in full training with the squad today"), "FULL_TRAINING")
        self.assertEqual(fin.classify_signal("Major doubt and unlikely to play on Saturday"), "MAJOR_DOUBT")
        self.assertEqual(fin.classify_signal("Will face a late fitness test tomorrow morning"), "LATE_FITNESS_TEST")
        self.assertEqual(fin.classify_signal("Confirmed fit and expected to start"), "CONFIRMED_FIT")

        # Crucial edge case: individual training must NOT be misclassified as FULL_TRAINING
        self.assertEqual(
            fin.classify_signal("Saka trained alone on the grass in modified training"),
            "INDIVIDUAL_TRAINING",
        )

    def test_conflict_with_fpl_api_both_directions_and_timestamp_guard(self):
        now = datetime(2026, 12, 19, 12, 0, tzinfo=timezone.utc)
        older = datetime(2026, 12, 16, 12, 0, tzinfo=timezone.utc)

        flagged_saka = {"status": "i", "chance_of_playing_next_round": 0, "news_added": "2026-12-17T12:00:00Z"}
        healthy_sarr = {"status": "a", "chance_of_playing_next_round": 100, "news_added": None}

        # Flagged in FPL, newer news says FULL_TRAINING -> conflict
        self.assertTrue(fin.compute_conflict_with_fpl("FULL_TRAINING", now, flagged_saka))
        # Flagged in FPL, older news says FULL_TRAINING -> NOT conflict
        self.assertFalse(fin.compute_conflict_with_fpl("FULL_TRAINING", older, flagged_saka))
        # Healthy in FPL, newer news says RULED_OUT -> conflict
        self.assertTrue(fin.compute_conflict_with_fpl("RULED_OUT", now, healthy_sarr))
        # INDIVIDUAL_TRAINING is ambiguous/cautious, should not trigger hard conflict
        self.assertFalse(fin.compute_conflict_with_fpl("INDIVIDUAL_TRAINING", now, flagged_saka))

    def test_reddit_403_falls_back_to_rss_atom_feed(self):
        now = datetime(2026, 12, 19, 12, 0, tzinfo=timezone.utc)
        updated_iso = (now - timedelta(hours=2)).isoformat()
        rss_xml = f"""<?xml version="1.0" encoding="UTF-8"?>
        <feed xmlns="http://www.w3.org/2005/Atom">
          <entry>
            <title>Bukayo Saka back in full training ahead of Arsenal clash (Ornstein)</title>
            <link href="https://www.reddit.com/r/FantasyPL/comments/abc123/" />
            <updated>{updated_iso}</updated>
            <content type="html">&lt;p&gt;Arsenal press conference confirms full training.&lt;/p&gt;</content>
          </entry>
          <entry>
            <title>Who is your captain this week?</title>
            <link href="https://www.reddit.com/r/FantasyPL/comments/xyz999/" />
            <updated>{updated_iso}</updated>
            <content type="html">&lt;p&gt;Just asking for advice.&lt;/p&gt;</content>
          </entry>
        </feed>"""

        resp_403 = MagicMock(status_code=403, text="Forbidden")
        resp_rss = MagicMock(status_code=200, text=rss_xml)
        mock_sess = MagicMock()
        mock_sess.get.side_effect = [resp_403, resp_rss]

        with patch.dict("os.environ", {"REDDIT_CLIENT_ID": "", "REDDIT_CLIENT_SECRET": ""}, clear=False):
            items, status = fin.fetch_reddit_fantasypl(mock_sess, now)

        self.assertTrue(status["ok"])
        self.assertEqual(status["mode"], "rss_fallback")
        self.assertEqual(status["json_status"], 403)
        self.assertEqual(len(items), 1)
        self.assertIn("Bukayo Saka", items[0]["title"])
        # Ornstein should upgrade Reddit item to Tier 1
        self.assertEqual(fin.classify_tier("reddit", items[0]["text"], via_rss=True), 1)

    def test_content_hash_stable_and_smart_polling(self):
        t1 = datetime(2026, 12, 19, 12, 11, tzinfo=timezone.utc)
        t2 = datetime(2026, 12, 19, 12, 41, tzinfo=timezone.utc)
        baseline = {"elements": _sample_elements(), "teams": _sample_teams()}
        raw = [
            {
                "source": "bbc_sport",
                "title": "Saka back in full training",
                "text": "Bukayo Saka returned to full training with Arsenal",
                "url": "https://bbc.co.uk/sport/1",
                "published_at_utc": t1.isoformat(),
                "score": None,
            }
        ]
        p1 = fin.build_news_payload(baseline, raw, {}, t1)
        p2 = fin.build_news_payload(baseline, raw, {}, t2)
        self.assertEqual(p1["content_hash"], p2["content_hash"])
        self.assertEqual(p1["summary"]["conflicts_count"], 1)

        # Smart polling: within 36h of deadline -> True
        ev_near = [{"is_next": True, "id": 17, "deadline_time": (t1 + timedelta(hours=20)).isoformat()}]
        self.assertTrue(fin.should_run_smart_poll(ev_near, t1)[0])
        # Far from deadline at non-6h hour -> False
        ev_far = [{"is_next": True, "id": 17, "deadline_time": (t1 + timedelta(days=5)).isoformat()}]
        self.assertFalse(fin.should_run_smart_poll(ev_far, datetime(2026, 12, 19, 14, 11, tzinfo=timezone.utc))[0])
        # Far from deadline at 6h boundary (12:11) -> True
        self.assertTrue(fin.should_run_smart_poll(ev_far, t1)[0])

    def test_single_word_club_mismatch_rejected(self):
        teams = _sample_teams() + [
            {"id": 4, "name": "Nott'm Forest", "short_name": "NFO"},
            {"id": 5, "name": "Spurs", "short_name": "TOT"},
        ]
        elements = _sample_elements() + [
            {
                "id": 99,
                "web_name": "N.Williams",
                "first_name": "Neco",
                "second_name": "Williams",
                "team": 4,
                "status": "a",
                "chance_of_playing_next_round": 100,
                "news": "",
                "news_added": None,
            }
        ]
        resolver = fin.PlayerResolver(elements, teams)
        # Spurs headline mentioning "Williams" must NOT match N.Williams (NFO)
        self.assertEqual(
            resolver.find_mentions("Spurs boss discusses Williams surgery", strict_club_match=True),
            [],
        )
        # Headline with no club context and strict_club_match=True must NOT match single-word surname
        self.assertEqual(
            resolver.find_mentions("Williams ruled out for three weeks", strict_club_match=True),
            [],
        )
        # Headline mentioning Forest DOES match N.Williams
        matched = resolver.find_mentions("Nottingham Forest confirm Williams knock", strict_club_match=True)
        self.assertEqual([p["id"] for p in matched], [99])

    def test_sources_status_populated_in_payload(self):
        t1 = datetime(2026, 12, 19, 12, 11, tzinfo=timezone.utc)
        baseline = {"elements": _sample_elements(), "teams": _sample_teams()}
        adapter_status = {"fpl_api": {"ok": True}, "bbc_sport": {"ok": True, "count": 0}}
        payload = fin.build_news_payload(baseline, [], adapter_status, t1)
        self.assertEqual(payload["sources_status"], adapter_status)
        self.assertEqual(payload["adapters"], adapter_status)


if __name__ == "__main__":
    unittest.main()
