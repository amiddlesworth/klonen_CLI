# Build and runtime audit: all-levels dataset (2026-12-16)

Branch `coach-network-mvp`, database `coachnet` (people 7,282 incl. demo rows; tenures 33,426; tree_edges 92,785; jobs 9; claims 0; `people.claimed = true`: 0). No code was edited.

## Summary

| Check | Result |
|---|---|
| `npm run build` (Next 15.5.28) | Pass. 0 errors, 0 warnings, 17 static pages generated, lint and type check inside the build pass |
| `tsc --noEmit` | Pass, 0 errors |
| `eslint .` | Pass, 0 problems |
| `vitest run` | Pass: 24 files, 373 passed, 1 skipped (`src/lib/__tests__/queries.test.ts`) |
| Pipeline pytest | Pass: test_resolve 23, test_jobs 20, test_salaries 41, test_identity 10, test_staff_changes 11 (plus test_archive_history 11, test_season_staffs 16) |
| Link crawl (600 pages, 2 viewers) | 0 bad statuses (4xx/5xx), 0 error markers, 0 soft 404s, 0 h1 problems, 0 empty-name links, 0 inline alerts, 0 flaky |
| Server time over 2 s | None. Slowest crawled page 979 ms (`/search`, coach viewer) |
| Console errors (browser) | None on 25 browser-loaded pages per viewer, and none on the 14 axe pages in 3 modes |
| axe (WCAG 2.0/2.1/2.2 A+AA + best practice) | 1 serious rule on 1 page: `target-size` on the FBS program staff history tab (desktop only). Everything else clean |

## How it was run

- Build: `cd web && npm run build`. Clean (log above).
- **Environment issue:** a `next dev -p 3000` (pid 15304, started 07:47, not by this audit) runs from the same `web/` folder and shares `web/.next`. Running `next start` from `web/` after the build returned **500 on every route** (`Cannot find module './vendor-chunks/drizzle-orm.js'` from `.next/server/webpack-runtime.js`) because the dev server rewrote `.next`. To get a valid production run, the audit copied `web/` (without `.next`; `node_modules` symlinked) to the scratchpad, rebuilt there (also clean: exit 0, no warnings) and served it with `next start -p 3100` against the same database. The dev server on :3000 was left running and answers 200 again.
  - Recommendation: never run `next build`/`next start` in `web/` while `next dev` is running there. Either stop dev first, or give production runs their own `distDir` (for example an env-driven `distDir` in `next.config`).
- **Tooling issue:** `tools/crawl-links.mjs` (browser pass) and `tools/a11y.mjs` crash on launch: Playwright's default launch fails and the fallback looks for `/opt/pw-browsers/chromium-*/chrome-linux/chrome`, but the installed build is at `chromium-1243/chrome-linux64/chrome` (also symlinked as `/opt/pw-browsers/chromium`). The audit ran scratch copies that pass `executablePath: '/opt/pw-browsers/chromium'`. Suggested fix: try `/opt/pw-browsers/chromium` first, then `chrome-linux64`, then `chrome-linux`.
- **Stale fixtures:** `tools/a11y.mjs` targets `/in/justin-leatherman`, `/programs/iowa`, `/programs/pacific-or`, and `crawl-links.mjs` defaults to seeds `/programs/pacific-or`, `/in/ian-falconer`. The example profile is now Pat Ruley; these should be updated to `/in/pat-ruley` and current all-levels programs (below). The audit used its own route list instead.

## Crawl

`node crawl-links.mjs --base http://localhost:3100 --max 300 --viewer anon= --viewer coach=coach --browser 25` with seeds `/`, `/in/pat-ruley`, `/search`, `/feed`, `/jobs`, `/about` and the largest program per level by current staff:

| Level | Program | Current staff rows |
|---|---|---|
| FBS | `/programs/texas-a-m` | 90 |
| FCS | `/programs/tennessee-tech` | 39 |
| D-II | `/programs/newberry` | 21 |
| D-III | `/programs/adrian` | 21 |
| NAIA | `/programs/saint-thomas` | 18 |
| JUCO | `/programs/dupage` | 12 |

The crawler is breadth-first with a page cap rather than a strict depth limit; the 300-per-viewer cap (600 total) was hit with 2,049 (anon) and 3,496 (coach) URLs still queued, so coverage is seeds plus their first one to two link levels.

- anon: 300 pages (299 x 200, 1 x 307 = `/feed` redirect for signed-out). Routes: 216 profiles, 53 program pages/tabs, 9 job pages, search, claim, tree, post-job.
- coach: 300 pages (299 x 200, 1 x 307). Routes: 125 profiles, 48 program pages/tabs, 90 search filters, feed filters, tree (incl. `?path=&view=`), network, messaging, notifications, availability, claim.
- Server time (fetch, cold cache): anon p50 150 ms, p95 238 ms, max 657 ms; coach p50 184 ms, p95 462 ms, max 979 ms. Slowest: `/search` (657/979 ms), `/search?type=programs` (796 ms), `/search?conference=NJAC` (716 ms), `/feed` (664 ms), `/in/pat-ruley` coach (641 ms), program-list searches by conference (~450 ms).
- Directly timed heavy pages (warm): `/in/allen-gaudet/tree` (biggest tree) 364 ms anon / 186 ms coach; `/in/pat-ruley/tree` 84 ms (first hit 937 ms cold); `/programs/texas-a-m?tab=history` 79 ms; `/search?q=coordinator` 153 ms; `/in/no-such-coach-xyz` returns a real 404.
- Full browser load to network idle (axe run): 650 to 1,320 ms per page; slowest is the FBS staff history tab (1,318 ms).

## Accessibility (axe-core, 14 pages x light 1440 / light 390 / dark 1440)

Pages: `/`, `/in/pat-ruley`, `/in/pat-ruley/tree` (coach), `/search?q=coordinator`, `/search?type=programs&division=d3`, `/feed` (coach), `/jobs`, `/jobs/1`, `/about`, `/programs/texas-a-m?tab=history`, `/programs/adrian`, `/programs/dupage`, `/claim/pat-ruley`, `/in/pat-ruley/edit` (coach). All returned 200, no console errors or page errors.

Only violation:

- **`target-size` (serious, WCAG 2.2 2.5.8), 10 nodes, `/programs/texas-a-m?tab=history` at 1440 px (light and dark; not at 390 px).** The "went to" program links in the sticky right column of the staff history chart (for example `alabama`, `fresno-state`, `middle-tennessee`, `auburn`) are 15 px tall with 16 to 21 px clear space between stacked rows (needs 24 px). Source: `web/src/components/program/StaffHistoryTab.tsx:287` (cell `sticky right-0 ... items-stretch pl-3`, rendering `WentMarker`). Fix: give the link `min-h-6` / `py-1` (or `inline-flex items-center min-h-6`) or increase row height; smaller programs (D-III, JUCO) do not trigger it because fewer rows have a destination.

## Content-rule spot check

Rendered text of `/`, `/in/pat-ruley`, `/in/allen-gaudet`, `/in/pat-ruley/tree`, `/programs/texas-a-m`, `/programs/dupage`, `/jobs`, `/about`, `/search`: no gendered pronouns (he/she/his/her/him). The only "claimed" text is the tooltip "This coach has not claimed the profile yet."; no person is marked claimed in the database (0 rows) and the claims table is empty.

## Minor notes

- Pytest: `test_resolve.py::test_classify` and `test_identity.py::test_names` return lists, which raises `PytestReturnNotNoneWarning` (23 and 10 warnings). Harmless today; becomes an error in a future pytest.
- One vitest case is skipped in `src/lib/__tests__/queries.test.ts`.

## Recommended follow-ups (in order)

1. Fix the staff history `target-size` issue (`StaffHistoryTab.tsx` went-to links).
2. Fix the Chromium path fallback in `tools/crawl-links.mjs` and `tools/a11y.mjs`, and refresh their fixtures to Pat Ruley and current programs.
3. Separate production build output from the dev server (`distDir`) or document "stop dev before build/start".
4. If search latency matters, `/search` (default, no query) and conference-filtered searches are the slowest pages (0.5 to 1 s cold); everything else is under 0.5 s.
