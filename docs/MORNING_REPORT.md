# Morning report: Coach Network, night 2

Wednesday 2026-12-16. Branch `coach-network-mvp` on [amiddlesworth/klonen_CLI](https://github.com/amiddlesworth/klonen_CLI/tree/coach-network-mvp). Nothing merged to main.

## Start here

- **Demo (phone friendly, private to you):** https://claude.ai/artifact/ABcGxBrouh6QBxD3verZgw. This is a read-only snapshot of about 390 real pages. Start with Pat Ruley.
- **Example profile:** Pat Ruley, Rowan head coach. The record covers Towson 2013, Muhlenberg 2014–15, Alderson Broaddus 2016, Susquehanna 2017–23 (defensive coordinator, associate head coach in 2023), Rowan head coach since 2024, and playing at Rowan 2009–12. The coaching tree shows **worked under Tom Perkovich at Susquehanna, 2017–2023**. Perkovich is now head coach at Albany.

## What changed overnight

### Data: every college level

| Level | Programs with staff / total | Main reasons for gaps |
| --- | --- | --- |
| FBS | 60 / 138 | 46 sites block crawlers; ~30 staff pages we could not parse |
| FCS | 78 / 128 | 33 block crawlers; ~15 not parsed |
| D-II | 153 / 161 | 6 block crawlers; 2 other |
| D-III | 206 / 244 | 29 block crawlers; 6 not parsed; 4 robots.txt |
| NAIA | 61 / 96 | 33 block crawlers; 2 other |
| JUCO (NJCAA + CCCAA) | 10 / 116 | 97 block crawlers; 7 not parsed |
| **All** | **568 / 883** | Mostly blocks, which we respect (no workarounds) |

The gap counts come from the crawl log. A few programs were merged or dropped later, so the counts are approximate.

| Dataset | Count |
| --- | --- |
| Coaches | 7,274 |
| Coaching stints | 34,102 |
| Coaching-tree links | 96,447 (9,554 worked under, 86,893 worked alongside) |
| Coaches with at least one earlier stop | 4,506 |

- **Extraction:** 372 new programs, all extracted and validated.
- **Long bios re-extracted:** 273 bios over 7,000 characters had lost the career history at the end. They were re-run at full length (113 programs, 2,920 stints).
- **Past season staffs:** these come from programs' own season roster pages. That covers 5,889 program-seasons (2010–2025) at 483 programs. They confirm 6,924 stints and gave dates to 1,118 undated ones. They never create a stint on their own.
- **Public payroll:** 54,009 rows from 33 state payroll datasets in 24 states. They confirm 868 stints for 609 coaches.
- **Head coaches:** 547 of 568 programs have exactly one current head coach. The 21 exceptions are listed with causes in `data/stats.json`: 14 staff pages list no head coach, 3 give no titles, plus co-head coaches and coaches who have moved on.

### How to read the corroboration counts

| Level | Stints | What it means |
| --- | --- | --- |
| `public_record` | 868 | A state payroll record names the person at that school in a matching season. This is the only source that doesn't come from a college's own website. |
| `multi_source` | 10,270 | Two kinds of source agree, usually the coach's own bio plus the school's staff or season page. |
| `single_source` | 22,964 | One kind of source, usually the coach's bio alone. |

- **The catch:** the bio and the staff page come from the same athletics department, so `multi_source` is not truly independent.
- Only 161 stints are also named in **another coach's** bio.
- Most past history is still self-reported by the school. The payroll records are the real cross-check.

### Jobs: real listings only (updated 2026-12-18)

- **13 real football postings** from 12 public colleges (was 9): Southeastern Louisiana (head coach), Midwestern State and Navarro (offensive coordinators), Western Kentucky (Senior Director, Football Staff), Memphis (equipment), Eastern Washington (assistant coach and athletic performance), Idaho, Fort Hays State, Northeastern Oklahoma A&M, Hinds and Maine Maritime (assistant coaches), and a Navarro football intern. Each shows the facts and links to the official posting. Expired postings are dropped.
- **Per-school status:** `data/jobs_sources.json` lists all 451 public schools with their job system, what was read, what was found and what blocked us.
- **Coverage is 114 schools**, up from 86: FBS 46, D-II 24, FCS 19, JUCO 16, D-III 6, NAIA 3. 56 schools missing from the plan were looked up (Michigan State, Kentucky, Maryland, Penn State, Rowan, Cal Poly, WVU and others), and job sites' own sitemaps are now read for football postings.
- **Why not more:** most public schools are out of reach under our rules:
  - 106 PeopleAdmin sites disallow all crawlers but named search engines in robots.txt; 70 NEOGOV schools' terms forbid scraping.
  - 56 schools answered with bot challenges or 403s today: 40 Workday tenants (Ohio State, Texas, LSU, Penn State, Texas A&M, Arizona State ...), 8 Interview Exchange and 8 PageUp sites (Rowan among them).
  - 82 run JavaScript-only systems (PeopleSoft, Cornerstone, ADP, Paycom, iCIMS) or have no findable job system.
- **Decision for you:** Cornerstone schools (15, incl. Arizona, UNM, Southern Miss, Louisiana) could be read through the search the career page itself uses, with the guest token the page carries. That was not done in this session. Your call.

### App

- **All six levels** run through search, program pages and the feed, with conferences named per level.
- **Staff history chart** on program pages, plus a "Former staff" tab showing where people went.
- **Editable profiles:** after claiming, a coach can change titles, years and About. The edits show only on the owner view.
- **Coaching tree and "Your way in":** a program page shows who could introduce you to its staff, and where and when each pair worked together, across 1st, 2nd and 3rd degree.
- **Accessibility and speed:** axe finds 0 serious issues at 1440, 390 and dark mode. No page is slower than 1 second on the server.
- **No per-stint source toggles** on public profiles, per your decision. The evidence stays in the database, the edit view and claim review. The header links the coach's official bio once.
- The home page and the demo feature Pat Ruley.

## Audit results

| Check | Result |
| --- | --- |
| Random stints vs. source bios (40 coaches, all levels) | 173 of 178 correct (97.2%). The 5 errors are role-group, unit or current-status labels. No wrong schools or years. |
| Random tree links vs. both coaches' stints | 20 of 20 justified |
| Evidence quotes found word for word in the bio | 99.8% (the misses are formatting) |
| Build, typecheck, lint, tests, link crawl | Clean: 373 tests pass, 600 crawled pages with 0 errors |

Fixes from the audit have shipped, along with the long-bio re-extraction.

## Still open, and decisions for you

1. **Workday jobs:** still challenged on 40 tenants today (2026-12-18). Rerun `python3 -I pipeline/jobs.py` on a later day; Nevada, Northern Iowa, Toledo and Plymouth State had football postings up but were only seen after they had challenged us, so they were not used.
2. **Archived staff pages:** web.archive.org resets the connection from this machine. The live season roster pages, which you approved, covered most of this need. Wayback can wait.
3. **AFCA leads:** worth buying mainly for junior colleges, where we reach only 10 of 116. Ask AFCA:
   - Can we display the data, or only use it for outreach?
   - How much of JUCO do they cover?
   - How often is it refreshed?
   - Can we see a sample for one conference?
4. **USAJOBS:** skipped, per your decision. No key was requested.
5. **Demo coach routes:** the demo coach (Justin Leatherman, Pacific (OR)) has no route into Rowan within three steps. The way-in card lists staffs the demo coach can reach instead. Should we switch to a demo account with real 1st- or 2nd-degree routes into Rowan?
6. **Identity matching** was rerun on the final data: 140,057 links across bios, staff pages, season lists and payroll, 0 ambiguous, 4 possible duplicate people flagged. The app does not use it yet; fold it into the next resolve.
7. **School logos:** 44 schools show their own logo (mostly FBS, from sites on the WMT platform); everyone else keeps the initials. Logos come only from each school's own athletics site. Most SIDEARM sites disallow /images/ for crawlers, and that is where their logo lives, so those schools (Rowan among them) have no logo. Logos are school trademarks: fine for the private demo, but get licensing/legal review (the schools or their licensing agent) before any public launch. A licence would also cover the SIDEARM schools.
8. **Logos from Wikimedia Commons (new, blocked at the download step):** the matching and licence check are done, but upload.wikimedia.org refuses our file downloads (details below). Decision for you: can the logo fetcher's User-Agent carry a generic project contact (a role mailbox or a project URL, nothing personal)? Wikimedia's robot policy requires one.
9. **Unchanged from night 1:** product name, legal review before any public launch (publicity rights, site terms, takedown flow), and hosting secrets.

## School logos: Wikimedia Commons and uploads

**Coverage by level** (registry programs with staff / all registry programs). The Commons step added one logo: California (FBS, no staff listed).

| Level | Before | After |
| --- | --- | --- |
| FBS | 26/60 (29/138) | 26/60 (30/138) |
| FCS | 1/78 (1/128) | 1/78 (1/128) |
| D-II | 0/153 (1/161) | 0/153 (1/161) |
| D-III | 2/206 (7/244) | 2/206 (7/244) |
| NAIA | 0/61 (0/96) | 0/61 (0/96) |
| JUCO | 0/10 (3/116) | 0/10 (3/116) |

**What is ready once downloads work:**

- Matching through Wikidata found an item with a logo for 715 registry programs, plus 73 other colleges. A match needs the website, or the name plus the state or conference. A name alone never counts.
- Licence check on all 795 candidate files: 738 programs have a file we may use (726 public domain, 7 CC BY-SA, 4 CC BY, 1 CC0). Two files were rejected for their licence, and nine for their file name.
- That would cover, before the visual check: FBS 59/60 (135/138), FCS 76/78 (126/128), D-II 134/153 (142/161), D-III 194/206 (230/244), NAIA 40/61 (57/96), JUCO 2/10 (20/116).
- Rowan, Muhlenberg and Susquehanna all have an eligible public-domain file.

**Why it stopped:** upload.wikimedia.org answers `429 ... Your request does not comply with our robot policy, https://w.wiki/4wJS` for any file it hasn't already cached. The policy asks for contact details in the User-Agent, and we were told not to include names or emails. We did not work around this. The Commons and Wikidata APIs also rate-limit this shared IP; waiting for their Retry-After got everything through. Per-org status is in `data/logos_commons_status.json`.

**App changes:**

- `/credits` (linked from the footer) lists each Commons logo with its file page, author and licence.
- A program's own account (the demo athletic director at Pacific (OR)) can upload a logo from the program page: PNG, SVG or WebP up to 1 MB, sanitised and resized. In the demo the upload is shown only in that browser.

**Caveat:** logos are school trademarks. A public-domain or CC licence covers copyright only, so this still needs licensing review before any public launch.

## Recommended openings (new)

- **What:** each signed-in coach sees open jobs that fit their record on /jobs (and the top one or two on their home feed), with plain reasons: side of ball and position group, level step (e.g. "Step up: D-III → FCS"), title step, listed pay or public payroll for a similar role there, and people they have worked with on that staff. Only the coach sees it; nothing appears on profiles. Demo preview for Pat Ruley's public record: /demo/openings (labelled Demo, with made-up Sample postings in their own section).
- **How it scores:** fit 40%, level 25%, title 20%, pay 5%, network 10%; details in docs/STATUS.md.
- **"Good fit" is now stricter:** a coordinator job is a good fit for a position coach only with coordinator history on that side (pass/run game and recruiting coordinator count) or 5+ seasons on that side and no level step up; a head coach job needs a 2+ season coordinator stint; staff jobs match the exact kind (equipment, S&C, video, recruiting, operations) done in the last 4 seasons, and on-field coaches never see them. Good fits fell from 3,585 to 1,882 coaches (Midwestern State OC 2,007 -> 1,125, Memphis equipment 716 -> 93).
- **Still thin:** 13 real postings, 6 of them generic "Assistant Football Coach", none a defensive position job. 2,230 of 7,274 coaches now have a good fit (was 1,821); most come from the Midwestern State OC (1,068), Southeastern Louisiana head coach (748) and the new Western Kentucky football staff job (432). More postings need the blocked job sites to let us in (see Jobs above).

## Athletic directors (new): the hiring managers

- **Who hires:** a head coach job shows its **hiring manager**, the athletic director; an assistant job shows the head coach, with the AD under "Also involved". Each has a profile and your way in. Example: Southeastern Louisiana's head coach job (/jobs/11) names Jay Artigues, Director of Athletics.
- **Coverage:** ADs at 598 of 883 programs (was 458): FBS 115/138 (was 31), FCS 102/128 (was 55), D-II 143/161, D-III 172/244, NAIA 56/96, JUCO 10/116. Most come from each school's athletics staff directory. Where that site blocks us, the AD now comes from the university's own leadership page (114) or an official hire announcement (13), checked by hand against the page; the program card says which. The NCAA, NAIA, NJCAA, CCCAA and most conference directories block automated access, so they were skipped. The 23 FBS programs still missing either block their university pages too (Michigan, Maryland, Ole Miss and others) or name no AD there. Football sport administrators: 38 programs.
- **Connections:** 10,657 AD and coach overlaps at the same school, plus 229 "AD when hired" links. 228 of those are inferred from dates (the AD started before the head coach's first season), and one is quoted (Norfolk State hiring Michael Vick). Start years come from the AD's own bio or, for 60 ADs found on university pages, from the university's own announcement of the hire (kept with its link and a quote). Those added 7 links, among them Chris Del Conte hiring Steve Sarkisian at Texas and Nina King hiring Mike Elko at Duke; most of those schools' current head coaches are not in the data because their athletics sites block us. Recommended openings now rank a link to the hiring manager above other links.
- **AD careers:** extracted from 476 AD bios at 455 programs: 3,100 stints (1,731 administration jobs, 783 roles in other sports, 412 playing stints, 174 football coaching or staff jobs). 375 ADs have a dated start in the current job. 57 ADs coached football, and their coaching years add 213 coaching-tree links. Other sports' coaching shows on profiles under its sport and never counts as football.
- **Rowan:** Shawn Tucker, Director of Athletics since spring 2025 (the bio says so). Rowan's program page shows Tucker, and Tucker's profile lists the Rowan staff. Pat Ruley started in 2024, before Tucker, so the link is "worked alongside", not "AD when hired".
- Employer accounts are described as belonging to the AD's office; no real person is marked claimed.

## Your way to the hiring manager (new)

- **What it does:** on every job page and program page, a signed-in coach sees who hires (the athletic director for a head coach job; the head coach for other jobs, with the AD also involved) and up to three introduction paths to them, up to three steps. Every step says where and when the two people worked together (program and overlapping seasons) and how ("Spencer was head coach", "Jay was AD when Frank was hired"). Direct links come first, then 2-step, then 3-step routes; longer, more recent and head-coach links rank above brief overlaps.
- **Also shown:** the people at that school you have already shared a staff with. With no path, it says so plainly, gives the shortest route there is (4–6 steps) and lists the nearest people you can reach at the school.
- **Demo coach:** no one at SE Louisiana or Rowan is within three steps of Justin Leatherman, so /jobs/11 and /programs/rowan show the "no path" state: Jay Artigues (SE Louisiana AD) is 4 steps away and Pat Ruley 5. /programs/george-fox shows three 2-step paths to the head coach.
- **Speed:** about 60–70 ms per page once the server is warm.
- Visitors see who hires and a "Try the coach demo" button. Screens: design/screens/hiring-paths/.

## How to run things

```sh
# App (Postgres 16; defaults to postgres://coach:coach@localhost:5432/coachnet)
cd web && npm install && npm run db:reset && npm run dev        # http://localhost:3000
npm run build:prod && npm run start:prod -- -p 3300             # production build in .next-prod
npx tsx scripts/recommend-report.ts pat-ruley                   # recommended openings: coverage numbers and one coach's top matches

# Data pipeline (run from the repo root)
python3 -I pipeline/resolve.py pipeline/extracts                # rebuild data/*.json
python3 -I pipeline/check_dataset.py                             # invariants
python3 -I pipeline/jobs.py                                      # refresh real job postings
python3 -I pipeline/salaries.py --cache-only                     # payroll matching
python3 -I pipeline/season_staffs.py report                      # past season staffs
python3 -I pipeline/staff_changes.py refresh --write-staff       # weekly re-crawl (see docs/RECRAWL.md)
python3 -I pipeline/logos.py build                               # school logos -> data/logos.json, web/public/logos
python3 -I pipeline/logos_commons.py match                       # Wikidata matching (4 SPARQL queries)
python3 -I pipeline/logos_commons.py build                       # Commons licences + files, fills gaps only (resumable)
python3 -I pipeline/logos_commons.py sheet design/logos-commons/contact-sheet.html   # then render with tools/screenshot.mjs

# Demo snapshot (with the app running)
node tools/snapshot.mjs http://localhost:3300 <outDir> <pages.json>
node tools/snapshot-shrink.mjs <outDir>
```

`pipeline/work/` holds the crawl cache, bios and extract scratch. It isn't in git and doesn't survive a container change. Resolve inputs are tracked in `pipeline/extracts/`.
