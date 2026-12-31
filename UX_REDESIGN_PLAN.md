# UX redesign implementation and validation

## Audit
The supplied mobile screenshot places the pitch below an entire screen of controls. Duplicate GW tabs and selector, segmented metric controls, oversized simulation notice, KPI tiles and repeated actions compete for attention. Existing routes already share navigation icons and cards. Preserve their handlers and data model.

## Information hierarchy
1. Team, GW, deadline, four key numbers, formation and pitch.
2. Save and auto pick below the bench. Secondary actions in a native dialog with focus containment, Escape and return focus.
3. Readiness and side analysis in expandable sections, mounted once to retain data and listeners.
4. Help in settings. Existing account, settings and search remain accessible.

## Implemented
- Shared compact tokens and card surfaces, light/dark inherited from existing theme.
- Single GW selector, metric selector and toolbar using original DOM nodes.
- Secondary actions dialog, accessible name and explicit close button.
- Analysis disclosures, bench sort beside bench, primary actions after bench.
- Compact header, deadline and simulation notice on mobile/tablet.
- Responsive pitch columns and shared touch target sizing.
- No additional external libraries or model changes.
- Content hashing extended to new CSS and JS for cache invalidation.

## Validation and limitations
Existing browser fixtures cover 13 routes, retry, captain/vice, GW, search and browser history in both themes at 375 and 1280. Additional responsive measurements and screenshots are in test-results/redesign-* (local artifacts).
The redesign does not establish real user Core Web Vitals. Separate authenticated browser contexts and physical iOS/Android/tablet devices require additional verification. Existing page-specific filter drawers, player modals and analytics content have not all been converted to bottom sheets. These remain follow-up work, rather than a claim of completing all eight phases.
