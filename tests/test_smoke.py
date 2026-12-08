import subprocess
import unittest

from app import SERVICE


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

        files = ["static/app.js", "static/lazy-extras.js", *sorted(str(p) for p in Path("static/tabs").glob("*.js"))]
        for f in files:
            res = subprocess.run(["node", "--check", f], capture_output=True, text=True)
            self.assertEqual(res.returncode, 0, f"{f}: {res.stderr}")

    def test_frontend_static_checks(self) -> None:
        res = subprocess.run(["node", "tests/frontend_check.mjs"], capture_output=True, text=True)
        self.assertEqual(res.returncode, 0, res.stderr or res.stdout)


if __name__ == "__main__":
    unittest.main()
