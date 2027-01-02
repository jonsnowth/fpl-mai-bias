# Compact UI and contrast audit

## Scope

The shared shell, cards, toolbars, tables and controls serve all 13 pages. Pitch, player comparison, transfer plans and league tables retain their own content layouts. This pass changes layout and presentation only.

## Findings and changes

| Finding | Change | Acceptance |
| --- | --- | --- |
| Toolbar padding was applied inside a padded card | Shared section toolbar has no outer padding; card owns spacing | One content inset, 8 px between related controls |
| Individual pages enforce small control heights | Shared 44 px touch floor, border-box sizing | Comparison inputs/swap and navigation are usable at 320 px |
| Comparison history options consumed multiple rows before the player metrics | Collapsed history disclosure shows the selected window; tap to change | Main comparison stays visible while every history option remains reachable |
| Name could truncate while free header space remained | Brand text shares remaining header width | Single mobile header row with team switch and actions |
| Header collapsed when team data arrived | Use initial team selection to reserve final shell geometry | Initial CLS stays below 0.1 |
| Low contrast muted text, green values, input outlines and placeholder text | Shared semantic tokens strengthened for both themes | Text >=4.5:1; necessary control edges >=3:1 |
| Position badges and NBCC money used decorative colours for text | Use semantic ink colours | Automated scan plus visual review |
| Creator profile link used browser default blue in dark mode | Shared link colour uses information ink | Readable links in dark surfaces |
| Settings was positioned using layout viewport only | Clamp to VisualViewport, update on resize/viewport scroll | Remains visible with rotation and keyboard viewport resize |
| Page title icon copied empty SVG text | Render the same SVG icon as navigation | One icon family |

## Shared composition

- Card padding: 12 px mobile, 16 px tablet; section gap 12 px.
- Related controls use an 8 px gap. Toolbars wrap, tables scroll inside their own region.
- Shared radius: 8 px controls, 12 px cards; 44 px minimum button/input/select size.
- Existing navigation, advanced disclosures, skeletons, error/retry states and sheets remain shared components.
- Existing page modules contain fixed sizes with `!important`. One shared minimum-size rule bridges these legacy modules; page content is not scaled down.

## Contrast pairs

Calculated WCAG relative luminance for the exact shared foreground/background tokens. Alpha backgrounds, gradients and dynamic content additionally require rendered-page checks.

| Pair | Foreground | Background | Ratio |
| --- | --- | --- | --- |
| Light primary text | #0f172a | #ffffff | 17.85:1 |
| Light secondary / placeholder | #475569 | #ffffff | 7.58:1 |
| Light muted on subtle | #475569 | #f1f5f9 | 6.92:1 |
| Light primary button | #ffffff | #c2410c | 5.18:1 |
| Light input border | #64748b | #ffffff | 4.76:1 |
| Light positive value | #047857 | #ffffff | 5.48:1 |
| Dark primary text | #f1f5f9 | #151922 | 16.05:1 |
| Dark muted / input border | #94a3b8 | #1d2330 | 6.13:1 |
| Dark primary button | #1c1917 | #f97316 | 6.24:1 |
| Dark link | #7dd3fc | #151922 | 10.55:1 |

## Editorial contrast pairs

| Pair | Foreground | Background | Ratio |
| --- | --- | --- | --- |
| Navy masthead text | #f8fafc | #0b1f3a | 15.79:1 |
| Light body text | #0b1f3a | #ffffff | 16.52:1 |
| Light secondary text | #3d4f66 | #ffffff | 8.37:1 |
| Light primary button | #ffffff | #c2410c | 5.18:1 |
| Dark primary button | #1c1917 | #f97316 | 6.24:1 |
| FDR 2 cell | #f0fdfa | #0f766e | 5.25:1 |
| FDR 4 cell | #fff1f2 | #be123c | 5.72:1 |
| Dark navy masthead | #f1f5f9 | #0c2340 | checked on rendered header |

## Evidence and limits

`tests/e2e_compact_system.mjs` covers 13 routes at nine requested viewports in both themes (234 page checks), using actual navigation controls, player autocomplete, comparison response rendering, history selection, swapping players and settings/Escape. Fixture screenshots use identical data before and after. Full screenshots and metrics are in ignored `test-results/compact-before` and `test-results/compact-after`.

Axe scans cover 13 pages at 390 and 820 px in both themes. The final scan found no automatic violations in those 52 fixture scans; incomplete/manual checks remain. Fixture data cannot verify real league contents, authenticated Google Login or Firestore sync. Browser emulation does not replace physical Android/iPad testing or screen-reader review. Lab interaction/CLS values are not field Core Web Vitals.

Editorial follow-up: selected standings and scout filters now use the same orange action pair as other primary controls (`#ffffff` on `#c2410c`, 5.18:1). Mobile team names stay visible beside the page title at 320, 390 and 430 px.

Hierarchy follow-up keeps the same contrast pairs. Pitch starts on the field, live points start on the large score, and league tables keep sticky rank and team columns while extra analysis stays collapsed. Scout names stay on one line on a 390 px screen, and NBCC ranking stays above LINE and captain analysis.
