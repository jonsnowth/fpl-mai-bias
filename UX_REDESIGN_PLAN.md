# UX Redesign Status

Editorial redesign deployed after the compact system. Shared chrome now uses a navy masthead, orange primary actions, and one page template across all 13 routes. Pitch, live score, 1v1 comparison and FDR tables keep their own content heroes. Compact spacing, 44 px targets, sticky table headers and existing functions are preserved.

Verification covers unittest, frontend runtime, route/interaction contracts, and overflow checks at 320, 390, 430, 820×1180, 1180×820 and 1440 in light and dark. Production screenshots and remaining limits are recorded in the release summary for this pass.

Still outstanding: physical device testing, authenticated cross-device sync, Core Web Vitals from field data, and a full screen-reader audit.

The pitch now opens on the field with a short team strip after it. Live score leads the points page. Scout column sets stay in one scrolling row, and each scout row keeps the player name on one line. Injury tables keep the player and status visible on a narrow screen, and the injury list sits above the source links. League ranking sits above the extra analysis. NBCC share stays with the league title, while LINE copy and captain analysis sit in a disclosure under the ranking. Compare puts the two player names ahead of the match window. Standings keep the table ahead of range and column tools. On a wide landscape pitch the analysis column opens only when requested, so the field keeps the first view.

## Compact and contrast follow-up

See `COMPACT_UI_AUDIT.md` for shared-component contrast pairs, test scope and limits. The editorial pass adds navy surfaces, FDR cell contrast, duplicate-title suppression, injury filter sheets, and live rank next to the large score. Follow-up keeps the mobile team switcher readable without covering the page title, places deadline toasts above the bottom navigation, and uses the orange action colour for selected standings and scout filters.
