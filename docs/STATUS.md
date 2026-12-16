# Status and decisions (2026-12-16)

The source of truth if the conversation is summarized. Read with `docs/PROGRESS.md`, `design/integration-todo.md` and `docs/MORNING_REPORT.md`.

## Founder decisions
- **Scope:** coach profiles for every college football staff: NCAA FBS, FCS, D-II, D-III, NAIA and junior colleges (NJCAA + California CCCAA). No high schools.
- **Jobs:** real listings from **public colleges only** (facts plus a link to the official posting; never copy posting text). Replace the fictional sample listings.
- **Profiles are owned by coaches once they sign up.** No per-stint source/confidence markers in the UI. Coach-editable profiles after claiming.
- **Coaching tree priority:** "way in": who can introduce you to a school's staff, with where and when each pair worked together; 1st/2nd/3rd-degree visualization supports it.
- **Wanted:** staff history chart on program pages; accessibility and speed pass; salary records; archived staff history; weekly re-crawl with change detection; cross-source person matching.
- **Not now:** side-by-side candidate comparison ("better in theory"); per-stint confidence UI.
- **Example profile:** Pat Ruley, Rowan head coach (`/in/pat-ruley`), everywhere a profile is featured.
- **AFCA leads:** the founder can buy them; most useful for junior colleges (almost all JUCO sites block crawlers). Ask AFCA about display rights vs. outreach-only, JUCO coverage, refresh rate, and a one-conference sample.
- **Unchanged rules:** respect every site that blocks crawlers; never mark a real person as claimed; no gendered pronouns for coaches; never state facts about real people the sources don't support.

## Honest data status
- "Verified" in the D-III data mostly means the bio matches the same school's staff page (2,175 of 2,184); only 9 past stints are backed by another coach's bio. Past history is single-source until salary records, archived staff pages and identity matching land.

## Coverage after crawling (883 programs)
- Staff found: FBS 62/138, FCS 79/128, D-II 153/161, D-III 205/244, NAIA+JUCO 71/212 = 570. Most of the rest refuse automated access.
- New bios fetched: 5,216 (2,318 with little or no history), from 372 programs.

## Running workstreams (background workflows)
1. Extraction of the 372 new programs (4 shards, `pipeline/workflows/extract.js`); outputs `pipeline/work/extract/*.json` (gitignored, so re-extraction needs the crawl cache).
2. Public-college jobs: platform discovery, connectors (`pipeline/jobs.py`), app integration.
3. Salary records: datasets, `pipeline/salaries.py`, corroboration in `resolve.py`, `tenures.sources/corroboration` columns.
4. App: all-levels update, then staff history chart, coach-editable profiles, intro paths + interactive tree, then accessibility/speed pass.
5. Data: `pipeline/archive_history.py` (Wayback snapshots), `pipeline/staff_changes.py` + `docs/RECRAWL.md`, `pipeline/identity.py`.

## After they finish (orchestrator)
- Resolve the full dataset (D-III + new extracts), fold in identity links, archive staffs and salary corroboration; run `check_dataset.py`; reseed.
- Audit: random-stint spot-check against bios, design/domain review of the new screens with Pat Ruley as the example, link crawl, production build.
- Refresh the private demo (https://claude.ai/artifact/WHdcyt6LcaGe6z51aWZnGf) and the report; update the strategy doc's Ingestion numbers.
- Note: `pipeline/work/` (crawl cache, bios, extracts) is not in git and does not survive a container change. Commit `data/*.json` outputs promptly.

## History & freshness workstream (finished)
- staff_changes.py + docs/RECRAWL.md: built, 11/11 tests. Verified. Blank-title false "demotions" fixed. Live refresh not yet run.
- identity.py: 50/50 on hand-labelled pairs (22 true matches). data/identity_links.json is STALE: rerun `python3 -I pipeline/identity.py` after extraction + salaries finish, before resolve.
- archive_history.py: built, 11 tests, but web.archive.org resets TLS from this machine (archive.org itself answers). Not worked around. Resume with `pilot` then `run --budget 10800` when reachable. Programs that blocked our live crawler stay excluded by default.
- Alternative for past seasons: SIDEARM season roster pages (/sports/football/roster/<year>) list that year's staff.
- 2026-12-16 03:05 ET: founder approved season roster pages for past staffs (instead of Wayback). Agent building pipeline/season_staffs.py → data/season_staffs.json (same shape as archive_staffs.json). Fold into resolve with the final assembly. 8am ET is not a deadline: the founder wanted at least five hours of work queued. Keep going past 8am if work remains.
- Salary workstream (finished): salaries.py, 30,665 payroll rows across 32 public programs (GA, IA, OH, NE, CT, MA, WA, ...). resolve.py now sets tenures sources + corroboration (single_source / multi_source / public_record). On an 87-program snapshot: 241 stints have an independent public payroll record (156 people). Run full resolve after extraction.
- 2026-12-16 ~03:20 ET: founder is away and said: no more questions; if I think something should be done or would recommend it, just do it. Standing constraints still apply (respect blocks, no claims for real people, no unsupported facts, no outreach to anyone outside).
- Salary expansion workflow launched (more states: South/Southeast, Midwest/Plains, West/Northeast; retry UT, IN, PA). Then rerun full resolve.
- Extraction shard 3 done (92 programs, 6,005 stints, 0 failed). 324/372 extract files present, all pass validate_extract.py. Perkovich (ncaa-14) extracted: Susquehanna HC 2015–2025.
- Extraction shard 0 done (94 programs, 6,126 stints, 0 failed).
- Extraction shard 1 done (94 programs, 6,300 stints, 0 failed).
- ~04:30 ET: all 4 extraction shards done (372/372 valid). D-III extracts were lost with the old container; rebuilt from committed data via pipeline/rebuild_d3_extracts.py. All extracts now tracked in pipeline/extracts/ (resolve input: `python3 -I pipeline/resolve.py pipeline/extracts`).
- Full dataset committed (357617b): 568 programs, 7,238 coaches, 33,379 stints, 8,717 worked_under + 83,241 worked_alongside edges; 360 stints confirmed by public payroll (246 people). Perkovich→Ruley worked_under Susquehanna 2017–2023 ✓.
- Agent fixing: ~60 programs without a parsed head coach, false multi-HC, 2027 stints, role artifacts. NOT reseeded yet (jobs + UI workflows still running). Still to fold in: identity_links (rerun identity.py), season_staffs, salary expansion.
- Jobs workstream (finished): pipeline/jobs.py (Workday, PageUp, Oracle, Taleo, Avature, RSS, generic HTML connectors; 20 tests). 9 real football postings from public colleges in data/jobs_public.json; the 28 sample listings are gone. Coverage 86 of 233 allowed schools (37%); 97 robots-disallowed (all PeopleAdmin), 64 NEOGOV (terms forbid scraping), 46 bot challenges (36 Workday, probably from the parallel first run; Workday now shares one rate budget). Retry Workday on a later day; USAJOBS needs an API key (founder decision).
- Head-coach fixes (1f3924d): 548/568 programs have exactly one current head coach (was 492); 20 documented exceptions with causes in stats.json. 7,274 people, 92,785 edges. Interim-beside-permanent rule documented in resolve.py. Ruley edge intact.
- Salary expansion (finished, 70d4782): 25 more public payroll sources in ~20 states, 54,009 rows at 98 programs; 834 stints (590 coaches) confirmed by public payroll.
- UI night 2 workflow finished (all levels, staff history chart, editable profiles, intro paths/tree, a11y/speed). DB reseeded with full dataset (~05:30 ET).
- USAJOBS: founder said skip the key for now. Do not pursue.
- Audit workflow launched on the full app (data spot-check, Ruley-centred review, build + link crawl + axe, then fixes).
- Still to do: fold season_staffs into resolve when that agent returns; rerun identity.py; refresh demo artifact + morning report + strategy doc numbers.
- Season staffs (finished, c91e7bf): data/season_staffs.json, 483/637 eligible programs, 5,889 program-seasons 2010–2025, 65,664 rows; hand-checked 11 seasons. Susquehanna unreachable (robots.txt never loaded). Ruley on Muhlenberg 2014–15, Perkovich Muhlenberg 2012–13 (OC). NEXT (after the audit fix agent finishes with resolve.py): fold into resolve as source "season_staff_page" — corroborate stints by name+program+season, never invent stints from it alone (candidates file like salaries), then rerun identity.py.
- Audit fixes (finished, 6a413c1..686eba9; data rebuilt + reseeded): resolve now keeps '(2014-present)' stints held, merges back-to-back rows of one job (25) and drops undated repeats (6), makes staff-title OC/DC/STC people coordinators (31 → 0 missed), sides pass/run game coordinators with their position (24 → 2), drops a shared sentence from rows it doesn't name (148, incl. Ruley's 2023 Associate HC), marks fall-year-shifted end years as not explicit, merges duplicate orgs (Concordia Ann Arbor, Iowa Wesleyan, Ohio State/Northwestern athletics, Cumberland College), keeps 'Lincoln University' ambiguous, uses football conference names (Notre Dame = FBS Independent; independents grouped per level) and short NAIA/JUCO conference names. 7,274 people, 33,390 stints, 93,475 edges (was 92,785). Ruley ← Perkovich (Susquehanna 2017–23) intact. All invariants hold.
- App: way-in empty state lists staffs the viewer can reach (coach demo on Rowan no longer dead-ends); home features Ruley; About copy fixed; partial-staff note (Ohio State); 'Former staff'; conference chips truncate (no 390px overflow); '–Present' for concurrent roles; axe target-size fixed (0 serious at 1440/390/dark, 62 loads each). `npm run build:prod`/`start:prod` build into .next-prod so a running dev server can't break them; tools/chromium.mjs finds the installed Chromium.
- OPEN, needs the full re-extraction: bundle.py no longer cuts bios at 7,000 chars. 273 long bios (FBS 119, FCS 38, D-II 35) still miss career history; only Pepe Pearson was re-extracted by hand. Run `python3 -I pipeline/bundle.py --long`, extract.js with `args.long` (113 programs, 2.7M chars), then `python3 -I pipeline/merge_reextract.py`, resolve, check_dataset, reseed.
- DONE: per-stint "Source" toggles, "Coach-provided" row labels and bio-title notes removed from the public profile (Experience, Playing career); the header banner links the coach's official bio once ("the Rowan athletics bio"). Evidence stays in the DB, the edit view and claim review. Screens: design/screens/no-source-toggle/. Still open: a different coach-demo account with real 1st/2nd-degree routes into Rowan (would need seed.ts, PINNED_SLUGS and check_dataset changes).
- ~07:00 ET: audit done (97.2% of 178 sampled stints match bios; 20/20 edges justified). Fixes shipped. Running now: long-bio re-extraction (273 bios, 113 programs → work/extract_long, then merge_reextract.py); season_staffs folded into resolve as a corroboration/dating source + identity rerun; removing per-stint Source toggle from public profiles (founder decision: no per-stint source markers). After all three: resolve, check, reseed, then demo artifact + morning report + strategy doc numbers.
- ~08:15 ET: long bios merged (f8efaf5); season staffs folded into resolve (6a3f53c): 6,924 stints carry a season_staff_page source, 1,118 undated stints dated from contiguous season runs, multi_source 10,270 / public_record 868; 96,447 edges. Head coach 547/568. DB reseeded (34,102 tenures). identity.py now reads pipeline/extracts + season_staffs (rerun in progress). Agent building demo snapshot v5 (hub features Pat Ruley) + rewriting docs/MORNING_REPORT.md; coordinator publishes the artifact (same URL as v4) and updates the strategy doc numbers.
- Demo v5 published as a NEW artifact (old v4 link kept, it holds 451 D-III-era files and the 511-file version cap blocked an in-place update): https://claude.ai/artifact/ABcGxBrouh6QBxD3verZgw (391 pages, hub features Pat Ruley). Strategy doc Ingestion section has an 'All college levels' table.
- School logos (pipeline/logos.py, data/logos.json, web/public/logos, SchoolLogo component; initials stay the fallback): 44 logos, all hand-checked on a contact sheet, all taken only from each school's own athletics site (41 from pages already in the crawl cache, 3 from a newly fetched home page; images fetched through crawl's robots/rate rules). By level (registry programs with staff / all registry): FBS 26/62 (29/138), FCS 1/79 (1/128), D-II 0/153 (1/161), D-III 2/205 (7/244), NAIA 0/61 (0/96), JUCO 0/10 (3/116); plus 3 non-registry D-I schools. Why so few: 357 orgs are skipped because their site blocked us (staff or season crawl 403/robots, or a refused home page), and 544 SIDEARM sites disallow /images/ in robots.txt for every crawler, which is where the site logo lives (/images/logos/site/site.png). We do not take that file from SIDEARM's CDN or image service either. Rowan, Muhlenberg, Susquehanna and all 9 job employers therefore keep initials. No third-party logo sources, nothing generated.
- Logos are school trademarks: fine for the private demo, but get licensing/legal review (the schools or their licensing agent) before any public launch. A licence would also be the way to get the SIDEARM schools' logos.

