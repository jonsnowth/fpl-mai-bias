import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


class TestOvernightUpgrades(unittest.TestCase):
    def test_design_system_tokens_and_wcag_action(self):
        css = (ROOT / "static" / "compact-ui.css").read_text(encoding="utf-8")
        for token in (
            "--surface-page",
            "--surface-card",
            "--action: #c2410c",
            ".ui-modal-backdrop",
            "#dataAgeNotice",
        ):
            self.assertIn(token, css)

    def test_styles_css_under_4600_and_utf8_clean(self):
        css_files = [
            ROOT / "static" / "styles.css",
            ROOT / "static" / "styles-extra.css",
            ROOT / "static" / "compact-ui.css",
        ]
        for path in css_files:
            content = path.read_text(encoding="utf-8")
            self.assertNotIn("\x00", content, f"{path.name} contains null bytes")
            self.assertEqual(
                content.count("{"),
                content.count("}"),
                f"{path.name} has unbalanced braces",
            )
        styles = (ROOT / "static" / "styles.css").read_text(encoding="utf-8")
        self.assertLess(len(styles.splitlines()), 4600)

    def test_ui_helpers_state_builders_and_xss(self):
        js = (ROOT / "static" / "core" / "ui-helpers.js").read_text(encoding="utf-8")
        self.assertIn("renderEmptyStateHtml", js)
        self.assertIn("renderErrorStateHtml", js)
        self.assertIn("escHtml", js)

    def test_live_matchday_2_markers(self):
        live = (ROOT / "static" / "tabs" / "live.js").read_text(encoding="utf-8")
        for marker in ("live-watch-grid", "live-sim-strip", "average_entry_score"):
            self.assertIn(marker, live)

    def test_player_profile_2_and_scout_shortlist_4(self):
        modals = (ROOT / "static" / "core" / "modals.js").read_text(encoding="utf-8")
        self.assertIn("computePositionPercentilesHtml", modals)
        self.assertIn("state.watchlist instanceof Set", modals)
        scout = (ROOT / "static" / "tabs" / "scout.js").read_text(encoding="utf-8")
        self.assertIn("const SHORTLIST_MAX = 4;", scout)

    def test_sharecard_studio_2_theme_toggle(self):
        sharecard = (ROOT / "static" / "tabs" / "sharecard.js").read_text(encoding="utf-8")
        for fn in ("getShareTheme", "sharePostReviewCard", "onRenderTheme"):
            self.assertIn(fn, sharecard)
        review = (ROOT / "static" / "tabs" / "review.js").read_text(encoding="utf-8")
        self.assertIn("gwReviewShareBtn", review)

    def test_visual_a11y_script_and_week_modal_trap(self):
        e2e_path = ROOT / "tests" / "e2e_visual_a11y.mjs"
        self.assertTrue(e2e_path.exists(), "tests/e2e_visual_a11y.mjs missing")
        e2e = e2e_path.read_text(encoding="utf-8")
        self.assertIn("contrastWarnings", e2e)
        modals = (ROOT / "static" / "core" / "modals.js").read_text(encoding="utf-8")
        self.assertIn("setupAccessibleDialog", modals)
        self.assertIn("#weekModal", modals)

    def test_backtest_evaluate_exposes_calibration_bins_and_fpl_metrics(self):
        from fpl_engine.backtest import evaluate

        snapshots = {
            16: {
                "players": {
                    "1": {"xpts": 7.5, "ep_next": 6.0, "pos": 3, "now_cost": 100, "team": 1, "web_name": "P1"},
                    "2": {"xpts": 4.2, "ep_next": 4.0, "pos": 2, "now_cost": 50, "team": 1, "web_name": "P2"},
                    "3": {"xpts": 2.4, "ep_next": 2.0, "pos": 4, "now_cost": 65, "team": 2, "web_name": "P3"},
                }
            },
            17: {
                "players": {
                    "1": {"xpts": 6.8, "ep_next": 5.5, "pos": 3, "now_cost": 100, "team": 1, "web_name": "P1"},
                    "2": {"xpts": 3.5, "ep_next": 3.5, "pos": 2, "now_cost": 50, "team": 1, "web_name": "P2"},
                }
            },
        }
        actual = {
            16: {1: {"points": 10, "minutes": 90}, 2: {"points": 4, "minutes": 90}, 3: {"points": 2, "minutes": 60}},
            17: {1: {"points": 6, "minutes": 90}, 2: {"points": 2, "minutes": 75}},
        }
        res = evaluate(snapshots, actual)
        self.assertIn("calibration_bins", res)
        self.assertIn("fpl_metrics", res)
        self.assertTrue(len(res["calibration_bins"]) >= 2)
        for b in res["calibration_bins"]:
            for k in ("lo", "hi", "label", "n", "pred_mean", "actual_mean", "bias"):
                self.assertIn(k, b)
        fm = res["fpl_metrics"]
        for k in ("ndcg_at_15", "top15_spearman", "captain_pick_regret", "calibration_mae", "n_pairs"):
            self.assertIn(k, fm)
        self.assertEqual(fm["n_pairs"], 5)

    def test_model_tab_has_calibration_curve_renderer(self):
        model_js = (ROOT / "static" / "tabs" / "model.js").read_text(encoding="utf-8")
        self.assertIn("renderCalibrationCurveSvg", model_js)
        self.assertIn("bt-cal-svg", model_js)


    def test_backtest_evaluate_exposes_calibration_bins_and_fpl_metrics(self):
        from fpl_engine.backtest import evaluate
        snapshots = {1: {"players": {"1": {"xpts": 5.0, "pos": 3, "web_name": "Test Player", "now_cost": 60}}, "players": {}}}
        actual_by_gw = {1: {1: {"points": 4, "minutes": 90}}}
        result = evaluate(snapshots, actual_by_gw)
        self.assertIn("calibration_bins", result)
        self.assertIn("fpl_metrics", result)
        self.assertIn("ndcg_at_15", result["fpl_metrics"])
        self.assertIn("top15_spearman", result["fpl_metrics"])
        self.assertIn("captain_pick_regret", result["fpl_metrics"])
        self.assertIn("calibration_mae", result["fpl_metrics"])
        self.assertIn("n_pairs", result["fpl_metrics"])

    def test_model_tab_has_calibration_curve_renderer(self):
        self.assertTrue((ROOT / "static" / "tabs" / "model.js").exists(), "model.js missing")

    def test_editorial_ui_tokens_and_shared_shell(self):
        css = (ROOT / "static" / "compact-ui.css").read_text(encoding="utf-8")
        html = (ROOT / "static" / "index.html").read_text(encoding="utf-8")
        self.assertIn("editorial-ui", html)
        self.assertIn("--navy: #0b1f3a", css)
        self.assertIn("--navy: #0c2340", css)
        self.assertIn("--action: #c2410c", css)
        self.assertIn(".dup-page-title", css)
        self.assertIn(".fdr-2 { background: #0f766e", css)
        self.assertIn("MODERN FOOTBALL EDITORIAL", css)
        self.assertIn(".editorial-ui #tab-standings .standings-mode-btn.btn-primary", css)
        self.assertIn("max-width: 38%", css)
        self.assertIn("bottom: calc(88px + env(safe-area-inset-bottom))", css)
        helpers = (ROOT / "static" / "core" / "ui-helpers.js").read_text(encoding="utf-8")
        self.assertIn("กำลังโหลดรายชื่อนักเตะ", helpers)
        self.assertEqual(css.count("{"), css.count("}"))

    def test_editorial_page_hierarchy_pitch_live_and_leagues(self):
        html = (ROOT / "static" / "index.html").read_text(encoding="utf-8")
        css = (ROOT / "static" / "compact-ui.css").read_text(encoding="utf-8")
        pitch = html.split('id="tab-pitch"', 1)[1].split('id="tab-live"', 1)[0]
        self.assertLess(pitch.find('id="pitchGraphic"'), pitch.find('class="fplr-kpi-bar"'))
        self.assertLess(pitch.find('id="pitchGraphic"'), pitch.find('class="pitch-toolbar"'))
        live = html.split('id="tab-live"', 1)[1].split('id="tab-postreview"', 1)[0]
        self.assertLess(live.find('id="livePointsCard"'), live.find('id="liveManagerStats"'))
        league = html.split('id="tab-league"', 1)[1].split('id="tab-injuries"', 1)[0]
        self.assertLess(league.find('id="leagueTable"'), league.find("league-extra"))
        nbcc = html.split('id="tab-nbcc"', 1)[1].split('id="tab-creators"', 1)[0]
        self.assertLess(nbcc.find('id="nbccLeaderboardCard"'), nbcc.find('id="nbccLiveCard"'))
        self.assertIn("Hierarchy pass: pitch, live score, scout rows, tables and league ranking first.", css)
        self.assertIn('data-short="ตารางแข่ง"', html)
        router = (ROOT / "static" / "core" / "router.js").read_text(encoding="utf-8")
        self.assertIn("item?.dataset.short", router)

    def test_scout_rows_and_nbcc_ranking_stay_scannable(self):
        html = (ROOT / "static" / "index.html").read_text(encoding="utf-8")
        css = (ROOT / "static" / "compact-ui.css").read_text(encoding="utf-8")
        scout = (ROOT / "static" / "tabs" / "scout.js").read_text(encoding="utf-8")
        self.assertIn('class="scout-id-cell"', scout)
        self.assertIn("scout-id-main", scout)
        self.assertIn("scout-id-actions", scout)
        nbcc = html.split('id="tab-nbcc"', 1)[1].split('id="tab-creators"', 1)[0]
        self.assertLess(nbcc.find('id="nbccLeaderboardCard"'), nbcc.find('id="nbccDeepScanBtn"'))
        self.assertLess(nbcc.find('id="nbccShareLineBtn"'), nbcc.find('id="nbccLeaderboardCard"'))
        self.assertIn("Scout rows stay scannable", css)
        self.assertIn(".editorial-ui .net-load-pill", css)
        self.assertEqual(css.count("{"), css.count("}"))

    def test_creators_team_leads_and_toast_clears_pitch(self):
        html = (ROOT / "static" / "index.html").read_text(encoding="utf-8")
        css = (ROOT / "static" / "compact-ui.css").read_text(encoding="utf-8")
        creators = html.split('id="tab-creators"', 1)[1].split('id="tab-model"', 1)[0]
        self.assertLess(creators.find('id="creatorResultArea"'), creators.find('id="creatorPresetCard"'))
        self.assertLess(creators.find('id="creatorLoadBtn"'), creators.find('id="creatorResultArea"'))
        self.assertIn("Creators: loaded team, rank and points sit above the preset list.", css)
        self.assertIn("bottom: calc(88px + env(safe-area-inset-bottom))", css)
        self.assertEqual(css.count("{"), css.count("}"))

    def test_pitch_compare_injuries_and_standings_lead_with_main_content(self):
        html = (ROOT / "static" / "index.html").read_text(encoding="utf-8")
        css = (ROOT / "static" / "compact-ui.css").read_text(encoding="utf-8")
        compare = html.split('id="tab-compare"', 1)[1].split('id="tab-fixtures"', 1)[0]
        self.assertLess(compare.find('id="cmpSearch1"'), compare.find('id="cmpHorizonSelect"'))
        standings = html.split('id="tab-standings"', 1)[1].split('id="tab-league"', 1)[0]
        self.assertLess(standings.find('standings-mode-btn'), standings.find('id="standingsTable"'))
        self.assertLess(standings.find('id="standingsTable"'), standings.find("standings-extra"))
        self.assertIn('id="exportStandingsCsvBtn"', standings)
        self.assertIn('id="standingsFromGw"', standings)
        self.assertIn("#injuriesSection { order: 1; }", css)
        self.assertIn(".compact-side[open]", css)
        self.assertIn("Follow-up: field, pair and table lead", css)
        self.assertIn(".editorial-ui .net-load-pill", css)
        self.assertEqual(css.count("{"), css.count("}"))

if __name__ == "__main__":
    unittest.main()
