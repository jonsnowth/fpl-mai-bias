# UX completion tracker
- Implemented: request season trend only after a user asks for it, and fetch missing review inputs concurrently.
- Implemented: keep deadline text in the shared header and lineup; ignore diagonal vertical swipes, close the lineup sheet before opening another tool, show focus outlines and keep fixture team names in view while scrolling.
- Pending: page-specific redesign, tablet navigation rail, full screenshot matrix, accessibility and cross-device sync verification, repeatable performance comparisons.

## Transfer latency and touch layout
- Added a 45 second server cache for identical transfer inputs, including team, overrides, horizon, model weights, bias and simulated swaps. Explicit refresh recalculates.
- Isolated optimizer benchmark on a fixed market. Seven runs per version, all recommendation payloads identical. Median 285.26 ms to 195.30 ms. P75 290.31 ms to 216.63 ms.
- Added a compact tablet navigation rail and a native mobile filter dialog for Scout. Desktop retains the inline filters.
- End-to-end API timings, screenshot review and limitations are recorded separately in the local QA artifacts.

## Transfer cold path and explicit refresh

- Recalculation invalidates the recommendation for the selected set of inputs. Shared xPts projections retain their normal freshness rules.
- Team context starts the bootstrap and three team requests together. Odds loading starts alongside the player summary batch.
- Startup warms the common eight-GW forecast. Other model weights and horizons can still require a new forecast.
- Transfer recommendations no longer start the Chip Planner automatically. The user can recalculate with the current plan still visible.
- Model evaluation now appears before the section for tuning settings.
- Remaining verification includes redesign details for other pages, field Core Web Vitals and authenticated sync across physical devices.
