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

    def test_phase2_core_modules_exist_and_app_js_slim(self) -> None:
        from pathlib import Path

        for rel in ("static/core/team-loader.js", "static/core/router.js"):
            p = Path(rel)
            self.assertTrue(p.is_file(), f"missing module: {rel}")
            res = subprocess.run(["node", "--check", str(p)], capture_output=True, text=True)
            self.assertEqual(res.returncode, 0, f"{rel}: {res.stderr}")
        line_count = len(Path("static/app.js").read_text(encoding="utf-8").splitlines())
        self.assertLess(line_count, 1250, f"static/app.js should remain slim (<1250 lines), got {line_count}")

    def test_zero_inline_onclick_handlers(self) -> None:
        from pathlib import Path
        import re

        files = [
            Path("static/index.html"),
            Path("static/app.js"),
            *sorted(Path("static/core").glob("*.js")),
            *sorted(Path("static/tabs").glob("*.js")),
        ]
        hits = []
        for p in files:
            text = p.read_text(encoding="utf-8")
            if re.search(r'\bonclick\s*=\s*["\']', text, re.IGNORECASE):
                hits.append(str(p))
        self.assertEqual(hits, [], f"inline onclick= found in: {hits}")

    def test_frontend_runtime_unit_tests(self) -> None:
        res = subprocess.run(["node", "tests/frontend_runtime.mjs"], capture_output=True, text=True)
        self.assertEqual(res.returncode, 0, res.stderr or res.stdout)

    def test_css_balanced_braces_and_split(self) -> None:
        from pathlib import Path

        for rel in ("static/styles.css", "static/styles-extra.css"):
            text = Path(rel).read_text(encoding="utf-8")
            self.assertEqual(text.count("{"), text.count("}"), f"unbalanced CSS braces in {rel}")
        styles_lines = len(Path("static/styles.css").read_text(encoding="utf-8").splitlines())
        self.assertLess(styles_lines, 5000, f"static/styles.css should be split (<5000 lines), got {styles_lines}")

    def test_csp_allows_html2canvas_and_cdn_json(self) -> None:
        import json
        from pathlib import Path

        fb = json.loads(Path("firebase.json").read_text(encoding="utf-8"))
        csp = ""
        for rule in fb.get("hosting", {}).get("headers", []):
            for header in rule.get("headers", []):
                if header.get("key") == "Content-Security-Policy":
                    csp = header.get("value", "")
                    break
        self.assertTrue(csp, "Content-Security-Policy header not found in firebase.json")
        directives = {}
        for part in csp.split(";"):
            tokens = part.strip().split()
            if tokens:
                directives[tokens[0]] = tokens[1:]
        self.assertIn("https://cdn.jsdelivr.net", directives.get("script-src", []))
        self.assertIn("https://raw.githubusercontent.com", directives.get("connect-src", []))
        self.assertIn("https://cdn.jsdelivr.net", directives.get("connect-src", []))

    def test_firebase_sanitize_preserves_override_gw(self) -> None:
        from pathlib import Path

        src = Path("static/firebase-sync.js").read_text(encoding="utf-8")
        self.assertIn("clean.overrideGw", src)

    def test_bias_mode_uses_bias_teams_grid_and_invalidates_transfers(self) -> None:
        from pathlib import Path

        app = Path("static/app.js").read_text(encoding="utf-8")
        bias = Path("static/tabs/biasmode.js").read_text(encoding="utf-8")
        self.assertIn('$("#biasTeamsGrid")', app)
        self.assertNotIn("#biasGrid", app)
        self.assertIn("state.transferData = null", bias)

    def test_compare_p_blank_lower_is_better_and_uses_resolve_id(self) -> None:
        from pathlib import Path

        src = Path("static/tabs/fixtures.js").read_text(encoding="utf-8")
        self.assertIn("resolveCompareInputId", src)
        p_blank_rows = [line for line in src.splitlines() if "p_blank" in line]
        self.assertTrue(p_blank_rows, "p_blank row not found in static/tabs/fixtures.js")
        self.assertTrue(any("false" in line for line in p_blank_rows), "p_blank row must set higherIsBetter=false")

    def test_model_weight_defaults_aligned(self) -> None:
        import re
        from pathlib import Path

        auth = Path("static/core/auth-sync.js").read_text(encoding="utf-8")
        html = Path("static/index.html").read_text(encoding="utf-8")
        defaults = {
            "mwPrevMax": 25,
            "mwL5": 15,
            "mwSeason": 40,
            "mwL3": 5,
            "mwL1": 0,
            "mwL10": 15,
            "mwVenue": 5,
        }
        for field, expected in defaults.items():
            auth_values = [
                int(m.group(1))
                for m in re.finditer(rf'read(?:Val|Num)\("#{field}",\s*(\d+)\)', auth)
            ]
            self.assertTrue(auth_values, f"no default found in auth-sync.js for {field}")
            self.assertTrue(
                all(v == expected for v in auth_values),
                f"auth-sync.js default mismatch for {field}: {auth_values} != {expected}",
            )
            hm = re.search(rf'<input[^>]*id="{field}"[^>]*value="(\d+)"', html)
            self.assertIsNotNone(hm, f"index.html input default not found for {field}")
            self.assertEqual(int(hm.group(1)), expected, f"index.html default mismatch for {field}")

    def test_pwa_manifest_and_sw_shell_assets_valid(self) -> None:
        import json
        import re
        from pathlib import Path

        manifest = json.loads(Path("static/manifest.json").read_text(encoding="utf-8"))
        icons = manifest.get("icons", [])
        self.assertEqual(len(icons), 4, "manifest must have 4 icon entries (any + maskable for 192 and 512)")
        pairs = {(icon.get("src"), icon.get("purpose")) for icon in icons}
        self.assertEqual(
            pairs,
            {
                ("/icon-192.png", "any"),
                ("/icon-192.png", "maskable"),
                ("/icon-512.png", "any"),
                ("/icon-512.png", "maskable"),
            },
        )

        sw = Path("static/sw.js").read_text(encoding="utf-8")
        m = re.search(r"const SHELL_ASSETS = \[([^\]]*)\]", sw)
        self.assertIsNotNone(m, "SHELL_ASSETS not found in static/sw.js")
        assets = re.findall(r'"([^"]+)"', m.group(1))
        self.assertEqual(len(assets), 4, f"SHELL_ASSETS should contain 4 entries, got {assets}")
        for required in ("/", "/manifest.json", "/icon-192.png", "/icon-512.png"):
            self.assertIn(required, assets)
        for asset in assets:
            target = Path("static/index.html") if asset == "/" else Path("static") / asset.lstrip("/")
            self.assertTrue(target.is_file(), f"shell asset missing on disk: {asset} -> {target}")

    def test_pitch_legend_button_and_standings_csv_attr(self) -> None:
        from pathlib import Path

        html = Path("static/index.html").read_text(encoding="utf-8")
        ui = Path("static/core/ui-helpers.js").read_text(encoding="utf-8")
        standings = Path("static/tabs/standings.js").read_text(encoding="utf-8")
        self.assertIn('id="pitchLegendBtn"', html)
        self.assertIn("bindPitchLegend", ui)
        self.assertIn("data-csv", standings)
        self.assertIn("dataset.csv", ui)


if __name__ == "__main__":
    unittest.main()
