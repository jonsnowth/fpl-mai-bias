import math
import unittest

from fpl_engine.model import _poisson_pmf, dc_conceded_pmf, dixon_coles_matrix, dixon_coles_summary


class DixonColesTest(unittest.TestCase):
    def test_matrix_sums_to_one_and_lifts_low_draws(self):
        lam, mu = 1.4, 1.1
        m = dixon_coles_matrix(lam, mu)
        self.assertAlmostEqual(sum(map(sum, m)), 1.0, places=12)
        indep = lambda x, y: _poisson_pmf(lam, x) * _poisson_pmf(mu, y)
        self.assertGreater(m[0][0], indep(0, 0))
        self.assertGreater(m[1][1], indep(1, 1))
        self.assertLess(m[1][0], indep(1, 0))
        self.assertLess(m[0][1], indep(0, 1))

    def test_summary_consistent(self):
        s = dixon_coles_summary(1.4, 1.1)
        self.assertAlmostEqual(s["home_win"] + s["draw"] + s["away_win"], 1.0, places=9)
        self.assertTrue(0 < s["home_cs"] < 1 and 0 < s["away_cs"] < 1)
        self.assertAlmostEqual(s["home_xg"], 1.4, delta=0.05)

    def test_rho_zero_is_poisson(self):
        m = dixon_coles_matrix(1.4, 1.1, rho=0.0)
        self.assertAlmostEqual(m[0][0], math.exp(-2.5), places=4)
        self.assertAlmostEqual(dc_conceded_pmf(1.4, 1.1, rho=0.0)[0], math.exp(-1.1), places=4)


if __name__ == "__main__":
    unittest.main()
