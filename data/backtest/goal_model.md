## Goal model backtest (120 matches, GW4-15)
| | weights FPL/Elo/Prior | shrink | rho | xi | logloss | Brier 1X2 | Brier CS |
|---|---|---|---|---|---|---|---|
| live | (0.55, 0.0, 0.45) | 0.0 | -0.06 | 0.006 | 3.0028 | 0.6284 | 0.2002 |
| best | (0.95, 0.0, 0.05) | 0.25 | -0.08 | 0.0 | 3.0016 | 0.6281 | 0.2007 |
| Poisson (live, rho 0) | | | 0 | | 3.0049 | 0.6304 | 0.2002 |

Log-loss gain if switched to best: **0.0012** (noise level, keep live)
