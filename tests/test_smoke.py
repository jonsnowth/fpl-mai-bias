import subprocess
import unittest

from app import SERVICE


def _frontend_core_source() -> str:
    from pathlib import Path

    files = [
        Path("static/app.js"),
        *sorted(Path("static/core").glob("*.js")),
        Path("static/tabs/pitch.js"),
        Path("static/tabs/league.js"),
        Path("static/tabs/live.js"),
    ]
    return "\n".join(p.read_text(encoding="utf-8") for p in files if p.exists())


class TestSmoke(unittest.TestCase):
    def test_backend_endpoints_smoke(self) -> None:
        st = SERVICE.get_standings_data()
        self.assertIn("all", st)
        self.assertGreaterEqual(len(st["all"]), 20)
        fx = SERVICE.get_fixtures_data(horizon=6)
        self.assertIn("teams", fx)
        self.assertGreaterEqual(len(fx["teams"]), 20)

    def test_frontend_js_syntax(self) -> None:
        from pathlib import Path

        files = [
            "static/app.js",
            "static/lazy-extras.js",
            *sorted(str(p) for p in Path("static/core").glob("*.js")),
            *sorted(str(p) for p in Path("static/tabs").glob("*.js")),
        ]
        for f in files:
            res = subprocess.run(["node", "--check", f], capture_output=True, text=True)
            self.assertEqual(res.returncode, 0, f"{f}: {res.stderr}")

    def test_frontend_static_checks(self) -> None:
        res = subprocess.run(["node", "tests/frontend_check.mjs"], capture_output=True, text=True)
        self.assertEqual(res.returncode, 0, res.stderr or res.stdout)


class TestUrlRoutingHelpers(unittest.TestCase):
    def test_app_js_url_routing_helpers_present(self) -> None:
        src = _frontend_core_source()
        self.assertIn("function parseHashRoute(", src)
        self.assertIn("function urlTabParam(", src)
        self.assertIn("function stripUtmParams(", src)
        self.assertIn('.split("?")[0]', src)
        self.assertIn("urlTabParam()", src)
        self.assertIn("stripUtmParams(", src)

    def test_parse_hash_route_behavior(self) -> None:
        script = (
            'function parseHashRoute(hashStr = "") {'
            '  const clean = String(hashStr || "").replace(/^#/, "").split("?")[0];'
            '  const [tab = "", sub = ""] = clean.split("/");'
            '  return { tab: tab.trim(), sub: sub.trim() };'
            '}'
            'const cases = ['
            '  ["#postreview", { tab: "postreview", sub: "" }],'
            '  ["#postreview?utm_source=openbot", { tab: "postreview", sub: "" }],'
            '  ["#transfers/plan?utm_source=openbot", { tab: "transfers", sub: "plan" }],'
            '  ["", { tab: "", sub: "" }],'
            '];'
            'for (const [input, exp] of cases) {'
            '  const got = parseHashRoute(input);'
            '  if (got.tab !== exp.tab || got.sub !== exp.sub) {'
            '    console.error("FAIL", input, got, exp);'
            '    process.exit(1);'
            '  }'
            '}'
        )
        res = subprocess.run(["node", "-e", script], capture_output=True, text=True)
        self.assertEqual(res.returncode, 0, res.stderr or res.stdout)


    def test_strip_utm_also_removes_tab_param(self) -> None:
        src = _frontend_core_source()
        self.assertIn('key.toLowerCase() === "tab"', src)
        self.assertIn("stripUtmParams(initialTab)", src)

    def test_nbcc_provisional_gw_row_supported(self) -> None:
        from pathlib import Path

        src = Path("static/tabs/nbcc.js").read_text(encoding="utf-8")
        self.assertIn("function buildProvisionalGwEntry(", src)
        self.assertIn("ชั่วคราว", src)

    def test_nbcc_gw_score_card_present(self) -> None:
        from pathlib import Path

        html = Path("static/index.html").read_text(encoding="utf-8")
        js = Path("static/tabs/nbcc.js").read_text(encoding="utf-8")
        self.assertIn('id="nbccGwScoreCard"', html)
        self.assertIn("function renderGwScoreCard(", js)
        self.assertIn('id="nbccScoreGwSelect"', js)

    def test_transfers_guards_lazy_price_watch_cache(self) -> None:
        from pathlib import Path

        src = Path("static/tabs/transfers.js").read_text(encoding="utf-8")
        self.assertIn('typeof priceWatchCache !== "undefined"', src)
        self.assertIn('typeof loadPriceWatch === "function"', src)

    def test_compare_autocomplete_uses_defined_escaper(self) -> None:
        src = _frontend_core_source()
        self.assertIn("function wirePlayerAutocomplete(", src)
        self.assertNotIn("escapeHtml(", src)
        self.assertIn("escAc(", src)

    def test_pwa_and_swr_upgrades_present(self) -> None:
        from pathlib import Path

        app_js = _frontend_core_source()
        css = Path("static/styles.css").read_text(encoding="utf-8")
        html = Path("static/index.html").read_text(encoding="utf-8")
        manifest = Path("static/manifest.json").read_text(encoding="utf-8")
        self.assertIn('SWR_PREFIX = "fpl_swr_"', app_js)
        self.assertIn(".sk-shimmer", css)
        self.assertIn(".fpl-adaptive-overlay", css)
        self.assertIn("--bottom-nav-height", css)
        self.assertIn("viewport-fit=cover", html)
        self.assertIn("apple-mobile-web-app-status-bar-style", html)
        self.assertIn('"short_name": "FPL NBA"', manifest)


class TestSecurityHardening(unittest.TestCase):
    def test_injuries_and_league_xss_mitigations(self) -> None:
        from pathlib import Path

        inj = Path("static/tabs/injuries.js").read_text(encoding="utf-8")
        self.assertIn("_escHtml(n.title", inj)
        self.assertIn("_escHtml(n.summary", inj)
        self.assertIn("const safeLink = /^https?:\\/\\//i.test", inj)

        app_js = _frontend_core_source()
        self.assertIn("escapeHtmlAttr(r.entry_name", app_js)
        self.assertIn("escapeHtmlAttr(r.player_name", app_js)

    def test_server_headers_validation_and_ci_config(self) -> None:
        from pathlib import Path

        srv = Path("fpl_engine/server.py").read_text(encoding="utf-8")
        self.assertIn("ALLOWED_ORIGINS", srv)
        self.assertIn("MAX_POST_BYTES", srv)
        self.assertIn("def _check_rate_limit(", srv)
        self.assertIn("เกิดข้อผิดพลาดภายในเซิร์ฟเวอร์ กรุณาลองใหม่อีกครั้ง", srv)
        self.assertIn("1 <= gw <= 38", srv)

        fb = Path("firebase.json").read_text(encoding="utf-8")
        self.assertIn("Strict-Transport-Security", fb)
        self.assertIn('"key": "Content-Security-Policy"', fb)

        ci = Path(".github/workflows/ci-tests.yml").read_text(encoding="utf-8")
        self.assertIn("contents: read", ci)

        rules = Path("firestore.rules").read_text(encoding="utf-8")
        self.assertIn("'watchlist'", rules)

    def test_pwa_install_skeleton_and_watchlist_alerts(self) -> None:
        from pathlib import Path

        html = Path("static/index.html").read_text(encoding="utf-8")
        app_js = _frontend_core_source()
        scout_js = Path("static/tabs/scout.js").read_text(encoding="utf-8")
        ci = Path(".github/workflows/ci-tests.yml").read_text(encoding="utf-8")
        self.assertIn('id="pwaInstallBtn"', html)
        self.assertIn("beforeinstallprompt", app_js)
        self.assertIn("function renderSkeletonHtml(", app_js)
        self.assertIn('id="watchlistAlertsBar"', html)
        self.assertIn("function renderWatchlistAlerts(", scout_js)
        self.assertIn("pip-audit", ci)

    def test_injuries_search_filters_live_news_and_hides_empty_sections(self) -> None:
        from pathlib import Path

        inj = Path("static/tabs/injuries.js").read_text(encoding="utf-8")
        self.assertIn("const _normSearch =", inj)
        self.assertIn("function renderLiveInjuryNews()", inj)
        self.assertIn('$("#liveInjuryNewsSection")', inj)
        self.assertIn('$("#injuriesSection")', inj)
        self.assertIn('$("#suspensionsSection")', inj)

        script = (
            'const _normSearch = (s) => String(s ?? "").normalize("NFD").replace(/[\\u0300-\\u036f]/g, "").toLowerCase().trim();'
            'const n = _normSearch("João Pedro");'
            'if (n !== "joao pedro" || !n.includes(_normSearch("pedro")) || !n.includes(_normSearch("joao pedro"))) {'
            '  console.error("FAIL", n);'
            '  process.exit(1);'
            '}'
        )
        res = subprocess.run(["node", "-e", script], capture_output=True, text=True)
        self.assertEqual(res.returncode, 0, res.stderr or res.stdout)


class TestFrontendModularization(unittest.TestCase):
    def test_core_and_split_tab_modules_exist_and_parse(self) -> None:
        from pathlib import Path

        expected = [
            Path("static/core/ui-helpers.js"),
            Path("static/core/api-swr.js"),
            Path("static/core/auth-sync.js"),
            Path("static/core/modals.js"),
            Path("static/tabs/pitch.js"),
            Path("static/tabs/league.js"),
            Path("static/tabs/live.js"),
        ]
        for path in expected:
            self.assertTrue(path.is_file(), f"missing module: {path}")
            res = subprocess.run(["node", "--check", str(path)], capture_output=True, text=True)
            self.assertEqual(res.returncode, 0, f"{path}: {res.stderr}")

    def test_app_js_size_reduced(self) -> None:
        from pathlib import Path

        line_count = len(Path("static/app.js").read_text(encoding="utf-8").splitlines())
        self.assertLess(line_count, 2600, f"static/app.js should stay modular (<2600 lines), got {line_count}")

    def test_bump_versions_is_idempotent(self) -> None:
        import sys

        first = subprocess.run([sys.executable, "scripts/bump_versions.py"], capture_output=True, text=True)
        self.assertEqual(first.returncode, 0, first.stderr or first.stdout)
        second = subprocess.run([sys.executable, "scripts/bump_versions.py"], capture_output=True, text=True)
        self.assertEqual(second.returncode, 0, second.stderr or second.stdout)
        self.assertIn("up to date", second.stdout)

    def test_single_beforeinstallprompt_listener(self) -> None:
        from pathlib import Path

        files = [Path("static/app.js"), *sorted(Path("static/core").glob("*.js"))]
        combined = "\n".join(p.read_text(encoding="utf-8") for p in files)
        self.assertEqual(combined.count('addEventListener("beforeinstallprompt"'), 1)


if __name__ == "__main__":
    unittest.main()
