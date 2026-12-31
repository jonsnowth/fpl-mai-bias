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


if __name__ == "__main__":
    unittest.main()
