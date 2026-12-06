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
        res = subprocess.run(["node", "--check", "static/app.js"], capture_output=True, text=True)
        self.assertEqual(res.returncode, 0, res.stderr)


if __name__ == "__main__":
    unittest.main()
