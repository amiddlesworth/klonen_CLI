# All-levels data accuracy audit (2026-12-16)

Spot check of the resolved all-levels dataset (`data/people.json` 7,274 people, `data/tenures.json` 33,410 stints, `data/tree_edges.json` 92,785 edges) against the source text. No code or data was changed.

## Bottom line

- **Stints that are stored are accurate.** In the hand-checked sample, 173 of 178 stints (97.2%) match the source text on org, role, years and current status. No wrong org matches, wrong years, invented end years or player stints stored as coaching jobs turned up. The 5 errors are role-group, unit or current-status labels.
- **The biggest problem is missing history, not wrong history.** `pipeline/bundle.py` cuts every bio to 7,000 characters before extraction (`clean()` returns `out[:7000]`). In long bios the career summary usually comes after the season-by-season narrative, so it gets cut off. 1 of the 40 sampled coaches lost about 6 stints this way, and outside the sample I found the same loss for several more coaches. 273 bios are over the limit.
- **Tree edges are sound.** 20 of 20 random edges are backed by both people's stints. `pipeline/check_dataset.py` reports "all invariants hold".
- **Evidence quotes are real.** 24,826 of 24,874 checkable stint evidence quotes (99.8%) appear word for word in the fetched bio. All 48 misses I looked at were formatting differences (`[2018]`, `1987 89`, ellipses), not made-up quotes.

## Method

- **Sample:** 40 coaches, stratified by the level of their current program, fixed seed: FBS 8, FCS 7, D-II 7, D-III 7, NAIA 6, JUCO 5. Each level includes one head coach (6 in total): Brent Key (Georgia Tech), Jordan Stevens (Maine), Ernie McCook (Shepherd), Eric Jendryaszek (SUNY Morrisville), Nathan Koziol (Briar Cliff), Les George (Southwest Mississippi). Coaches were drawn only from those whose bio text is on disk, from `pipeline/work/bundles/<program_id>.txt`, `pipeline/work/bios/` or the crawl cache.
- **Stint checks:** every stint (org, role, role group/unit, start/end year, `isCurrent`, `asPlayer`) was compared by hand with its evidence quote and the full bio text.
- **Edge checks:** 10 random `worked_under` and 10 random `worked_alongside` edges were checked against both people's stints at that org.
- **Dataset-wide scans:** to size each error type: evidence-in-bio match, explicit years present in the evidence, raw extractor org versus resolved org, unit versus role-text conflicts, coordinator titles versus role group, and coaching evidence on non-player rows.
- **D-III caveat:** only 88 of the 2,264 D-III people have bio text on disk; the earlier D-III crawl cache is not in this checkout. The D-III sample (7 coaches, 32 stints) comes from those 88. For the rest of D-III, the stored evidence quote is the only source available to check against.

## Sample results by level

| Level | Coaches | Stints | Stint errors | Missing stints (omissions) |
|---|---|---|---|---|
| FBS | 8 | 50 | 1 (role group) | 0 |
| FCS | 7 | 21 | 0 (plus 1 person-level role group) | ~6 (Pepe Pearson, bio cut off) |
| D-II | 7 | 29 | 1 (unit) | 0 |
| D-III | 7 | 32 | 3 (current flag, role group, unit) | 0 |
| NAIA | 6 | 18 | 0 | 0 |
| JUCO | 5 | 28 | 0 | 0 |
| **All** | **40** | **178** | **5 (2.8%)** | **1 coach of 40** |

## Error rate by category (sample of 178 stints)

| Category | Errors | Rate | Notes |
|---|---|---|---|
| Wrong org match | 0 | 0% | Dataset-wide, only 21 of 26,289 raw→resolved college matches share no word. All 21 are renames or abbreviations (Hawai'i, Dixie State → Utah Tech, NC State). |
| Wrong years | 0 | 0% | 127 dated stints. Years worked out from text ("third season in 2026" → 2024) were all right. |
| Invented end years | 0 | 0% | One example outside the sample (below). |
| Wrong role group / unit | 4 | 2.2% | Plus 1 person-level role group. |
| Wrong current status | 1 | 0.6% | A role the source says is held "present" is stored as not current. |
| Player stint stored as coaching | 0 | 0% | 28 player stints in the sample are all flagged `asPlayer`. A dataset-wide scan found none either (7 hits, all "played a key role"). |
| Non-football stints | 0 | 0% | Lacrosse, softball and basketball stints carry the right `sport`. |
| **Omitted stints** | 1 coach | 2.5% of coaches | Caused by the 7,000-character limit. See finding 1. |

## Findings, most important first

### 1. Long bios lose their career history (the 7,000-character limit)
- **Pepe Pearson, Tarleton State, in the sample.** The fetched bio is 14,640 characters. The stored history is only "Tarleton State RB coach 2023–". It leaves out stops the bio lists at character ~10,000: "Tennessee State (2021-22), Marshall (2016-20), Youngstown State (2015) and Ohio Dominican (2001-14)". It also leaves out the Ohio State playing career and the NFL stints.
- **Others outside the sample, same cause:**
  - Tony Elliott (Virginia): missing Furman 2008-10, South Carolina State 2006-07, the Clemson playing career and the Clemson role breakdown (co-OC 2014-20). The only Clemson stint is "Assistant coach 2011-2021".
  - Mike Burket (Shippensburg): missing Juniata 1997-98 and Huntingdon/Waynesboro High School 1989-96; Shippensburg is split into only 2 rows.
  - Todd Knight (Newberry): the DC stint is undated although the tail names 2006 and 2008; the Gardner-Webb playing career is missing.
  - Garin Higgins (Emporia State): missing the Northeastern State graduate assistant job, 1992-93.
- **Size:** 273 bios exceed 7,000 characters after cleaning: FBS 119, FCS 38, D-II 35, other levels about 6. 198 of them mention years in the cut-off part that appear in none of the person's stints. In a hand check of 10 of those 198, 5 really lost stints and 4 were false alarms (award years). Some long bios kept their tail content anyway (Joe Rudolph, Darin Hinshaw, which suggests a different extraction pass). An estimate of roughly 100 coaches with incomplete history, mostly FBS/FCS assistants and head coaches with long careers, is reasonable.
- **Related, not caused by the limit:** Dabo Swinney (Clemson HC) has one stint. The fetched 15,000-character bio is all season recaps with no career history, so the source does not support more. The profile is honest but thin.
- **Recommendation:** re-run extraction for the 273 long bios with the full text, or feed the bio's own career table section first. These are high-traffic profiles.

### 2. Current status lost for concurrent "present" roles
- **Ryan Paquette (Middlebury):** the evidence says "Director of strength and conditioning - Middlebury College (2014-present)". It is stored as 2014–(no end) with `isCurrent=false`. `resolve.choose_current` keeps only one current stint. Another open stint at the same program stays current only if the staff-page title names it (overlap ≥ 0.6). Otherwise it is treated as "no longer held". Here the source says it is still held.
- **Size:** 33 non-player stints have "present/current" in the evidence, no end year and `isCurrent=false`; some are true positives (e.g. Sione Po'uha "2022-present, BYU defensive tackles coach"; Anthony Marsella "Middlebury College (2025-present)"; Lisa Horton "2018-Present: Pittsburgh Passion").
- **Related display issue:** when the staff title does name a concurrent role, the role gets `endYear=2026, isCurrent=false`. Ben McKaig's Bryant OC role shows as "2024–2026" although the coach is still OC. This is not an error under the resolver's rules, but a reader takes it as ended.
- **Recommendation:** treat "present" in the evidence as still held (endYear = current season), and show `endYear == CURRENT_SEASON` as "– present".

### 3. Role group and unit labels (4 of 178 in the sample)
| Person | Stint | Problem |
|---|---|---|
| Owen Cooper (Iowa) | "Offensive Administrative Assistant (Tight Ends)", 2015-16 | stored as `position_coach`; should be support/analyst. Only 4 such rows dataset-wide. |
| Gavin Robertson (Minnesota Duluth) | "Secondary coach / pass game coordinator", Mary 2025 | `unit=offense`; should be defense. |
| Carlin Shoemaker (Gustavus) | "Offensive and Recruiting Coordinator and Director of Football Operations" | `position_coach`. The group came from the staff title ("Director of Operations / Wide Receivers Coach"), but the role text came from the older bio, so the two disagree. |
| Matt Hull (SUNY Morrisville) | Sherburne-Earlville HS "Offensive Coordinator / … / Defensive Coordinator" | `unit=defense` (minor) |

- **Unit, dataset-wide:** 23 of 17,244 offense/defense stints have a unit that contradicts the role text. Almost all are "Pass Game Coordinator" or "Run Game Coordinator" paired with a defensive position, stored as offense. Examples: Amechie Walker "Pass Game Coordinator (Corners & Nickels)", Darrin Walls "Pass game coordinator / cornerbacks", Bojay Filimoeatu "Inside Linebackers Coach / Run Game Coordinator".
- **Coordinator grouping, dataset-wide:** 98.4% of "special teams coordinator" stints and 95.6% of offensive/defensive coordinator stints are grouped `coordinator`. Most of the rest are high-school JV or freshman coordinator jobs, which is defensible.
- **Person-level role group:** 37 people have a title that names an OC/DC/STC job but a person `roleGroup` that is not `coordinator`. Examples: Ben McKaig "Offensive Coordinator / Offensive Line / Pro Liaison", Jerry Maher "Special Teams Coordinator / Wide Receivers", Cameron Clark "…Offensive Coordinator…". These people drop out of coordinator filters. The cause is that the person group follows the chosen current stint, not the staff title.

### 4. Fall-year rule shortens stated end years, but the rows stay `yearsExplicit=true`
- **The rule:** `pipeline/workflows/extract.js` tells the extractor "Football seasons use the fall year ('2019-20' -> 2019)". The extractor also applies it to multi-year ranges:
  - Dom Bourne "2024-26: Tampa Catholic" → 2024-2025
  - Jay Civetti "Boston College (2003-2007)" → 2003-2006
  - Anthony Franz "[2006—2012]" → 2006-2011
- **Assessment:** usually right for a hire made in December or January, but the stated end year is then not what is stored.
- **Size:** of explicit, non-player, ended stints, 1,023 have an end year that is not literally in the evidence. In a hand check of 15 of those, none was wrong:
  - about 5 were fall-year shifts like the ones above;
  - about 7 were role changes at the same program where the next role's start sets the end (e.g. Mac Carruth "joined … in 2019 as a linebacker coach and moved to … defensive line coach in 2022" → 2019-2021, correct);
  - 1 was a one-year end inferred without support (Carson Morris, Ole Miss GA "promotion to graduate assistant in 2022" stored as 2022-2022).

### 5. Isolated issues outside the sample
- **Invented end year:** Garin Higgins's player stint "Since 1989, when Higgins suited up as a quarterback" is stored as 1989–1989. The bio says four-year letterman, graduated 1992.
- **Split current head-coach stint:** Chris Villarrial (Saint Francis) has "Head Coach 2010–2025" and "Head Coach 2026–" as two rows (Jacob Craig's DC role is split the same way). There are only 2 such rows.
- **Undated duplicate of a dated stint:** 13 rows, e.g. Erik Raeburn's head-coach rows. Aaron Juarez has an undated "Nevada Assistant AD" next to the dated one.
- **Duplicate org records** split one school into two nodes, which silently drops tree edges between people at that school:
  - "Concordia University" (MI) versus "Concordia University Ann Arbor"
  - "Iowa Wesleyan College" versus "Iowa Wesleyan University"
  - "Northwestern University Athletics" versus Northwestern University
  - "Augustana College" (no state) versus "Augustana College (Illinois)"
  - "Miami University" (no state) versus "Miami University (Ohio)"
  - "Cumberland College (Ky.)" versus University of the Cumberlands
- **Ambiguous name guesses:** Ivan Simmons's unqualified "Lincoln University" became the California school. Jay Peterson's "Miami" became the unstated-state Miami University record.

## Tree edges (20 random)

| # | Kind | Pair, program, years | Backed by stints? |
|---|---|---|---|
| E0 | under | Curt Wiese → Cory Flesch, Minnesota Duluth 2026 | yes (HC 2013–; staff-page current) |
| E1 | under | DeSean Jackson → Samie Parker, Delaware State 2026 | yes |
| E2 | under | Henry Frazier III → Lamar Manigo, Prairie View 2007-10 | yes (HC 2003-10; GA 2007-08, WR 2009-10) |
| E3 | under | Fran Johnson → Dylan Pettway, Texas Wesleyan 2026 | yes (player stint correctly excluded) |
| E4 | under | Bob Chesney → Colin Hitschler, UCLA 2026 | yes |
| E5 | under | Ryan Munz → Tyler Bacon, UW-Platteville 2026 | yes |
| E6 | under | Rich Renner → Landon Wright, Midwestern State 2026 | yes |
| E7 | under | Rich Wright → Neil Novak, Northwest Missouri 2024 | yes (HC 2017-2024) |
| E8 | under | Mike Tesch → Nahshawn Hezekiah, Charleston (WV) 2026 | yes |
| E9 | under | Dan DiCenzo → Josh Rosek, Wesleyan 2025-26 | yes |
| E10 | alongside | Che Hendrix – James Beasley, Arkansas 2026 | yes (support staff count as staff) |
| E11 | alongside | Justin MacArthur – Todd Patridge, Fort Lewis 2026 | yes |
| E12 | alongside | Graydon Kulick – Mike Smith, Pacific Lutheran 2025-26 | yes |
| E13 | alongside | Cameron Hunt – Frank Forcucci, Southern Connecticut 2026 | yes |
| E14 | alongside | David Lose – Demetrius Sumler, San Diego State 2024-26 | yes |
| E15 | alongside | Alphonso Belnavis – Tom Yario, New England 2025-26 | yes |
| E16 | alongside | Bobby Mitchell – Breeland Speaks, Jackson State 2026 | yes |
| E17 | alongside | Daniel Gallagher – Jacob Mooney, Chicago 2026 | yes |
| E18 | alongside | Greg Wood – Tristin Iannone, Virginia Tech 2026 | yes |
| E19 | alongside | Andre George – Ken Hill, Shaw 2024 | yes (a second row covers 2016-18, split at the gap) |

- **Wrong edges:** 0 of 20.
- **Edge composition:** 13 of the 20 rest only on undated staff-page stints that count as the 2026 season. That is valid ("on the same staff now") but says nothing about history.
- **Where edge errors would come from:** edges are built mechanically from stints, so any edge error comes from stint errors. Missing history (finding 1) and duplicate org records (finding 5) mean missing edges, not wrong ones.

## Per-coach notes (sample)

| # | Level | Coach | Stints | Result |
|---|---|---|---|---|
| 0 | FBS | Brent Key (HC, Georgia Tech) | 16 | all correct |
| 1 | FBS | Amber Giese (Penn State) | 1 | correct |
| 2 | FBS | Owen Cooper (Iowa) | 8 | 1 role-group error (admin assistant as position coach) |
| 3 | FBS | Coleby Clawson (BYU) | 2 | correct, player flagged |
| 4 | FBS | Kelly Clarke (Stanford) | 1 | correct |
| 5 | FBS | Chris Gistorb (Texas State) | 9 | correct (5 undated high-school stints from one list) |
| 6 | FBS | Brian Benitez (UTSA) | 1 | correct |
| 7 | FBS | Eti Ena (Washington State) | 12 | correct |
| 8 | FCS | Jordan Stevens (HC, Maine) | 1 | correct (staff page only) |
| 9 | FCS | Ben McKaig (Bryant) | 8 | stints correct; person role group wrong; OC shown 2024–2026 |
| 10 | FCS | Collin Guggenheim (Nicholls) | 2 | correct |
| 11 | FCS | Mike McClanathan (Eastern Illinois) | 7 | correct |
| 12 | FCS | D'Anfernee McGriff (Alabama A&M) | 1 | correct (no bio) |
| 13 | FCS | Mason Williams (Incarnate Word) | 1 | correct (no bio) |
| 14 | FCS | Pepe Pearson (Tarleton State) | 1 | correct, but ~6 stints missing (bio cut off) |
| 15 | D-II | Ernie McCook (HC, Shepherd) | 10 | correct |
| 16 | D-II | Kaleb Johnson (West Alabama) | 1 | correct (no bio) |
| 17 | D-II | Gavin Robertson (Minnesota Duluth) | 5 | 1 unit error |
| 18 | D-II | Jontrell Mitchell (Roosevelt) | 1 | correct |
| 19 | D-II | Harold Nelson (Savannah State) | 6 | correct |
| 20 | D-II | Joseph Nieves (Edward Waters) | 1 | correct |
| 21 | D-II | Caleb Kizewski (Adams State) | 5 | correct |
| 22 | D-III | Eric Jendryaszek (HC, SUNY Morrisville) | 7 | correct |
| 23 | D-III | Tre Alexander (Guilford) | 1 | correct |
| 24 | D-III | Ryan Paquette (Middlebury) | 7 | 1 current-status error |
| 25 | D-III | Jack Raba (Wesleyan) | 5 | correct (lacrosse stints labelled) |
| 26 | D-III | Kelly Ellis (Wesleyan) | 2 | correct |
| 27 | D-III | Carlin Shoemaker (Gustavus) | 6 | 1 role/group mismatch |
| 28 | D-III | Matt Hull (SUNY Morrisville) | 4 | 1 minor unit error |
| 29 | NAIA | Nathan Koziol (HC, Briar Cliff) | 6 | correct |
| 30 | NAIA | Taylor Roelofs (Dordt) | 3 | correct |
| 31 | NAIA | Jimmy Smith (Saint Mary) | 5 | correct (relative's career not attributed) |
| 32 | NAIA | Rayden Kaneshiro (Southern Oregon) | 1 | correct |
| 33 | NAIA | Henry Baxter (Friends) | 1 | correct |
| 34 | NAIA | Dave Rausch (Valley City State) | 2 | correct |
| 35 | JUCO | Les George (HC, Southwest Mississippi) | 5 | correct |
| 36 | JUCO | Scott Oakley (Northwest Mississippi) | 6 | correct |
| 37 | JUCO | Steve McCollom (Dodge City) | 9 | correct |
| 38 | JUCO | Matt Cotiguala (DuPage) | 1 | correct |
| 39 | JUCO | Joel Beard (DuPage) | 7 | correct |

**Rules check:** no record in the dataset is `claimed: true` or `isDemo: true` (7,274 of 7,274 are false/false).

## Recommended fixes, by impact
1. Re-extract the 273 bios over 7,000 characters with the full text. This restores the history missing from about 100 of the most-viewed profiles.
2. Store "present" in the evidence as still held, and show `endYear == CURRENT_SEASON` as "– present".
3. Take the person `roleGroup` from the staff title when it names an OC/DC/STC job (37 people).
4. Classify "pass/run game coordinator" by the position it is paired with (23 rows).
5. Merge the duplicate org records listed in finding 5, then rebuild edges.
6. Set `yearsExplicit=false` when the fall-year rule changes a stated end year.
