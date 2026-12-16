# All-levels design and domain review (Pat Ruley centred)

2026-12-16, branch `coach-network-mvp`, dev server on :3000 against the reseeded `coachnet` DB (7,274 coaches). No code edited.
Screenshots: `design/screens/audit-alllevels/<page>-<width>-<theme>.png` (1440 and 390, light and dark). Signed-out pages are plain names; `coach-*` files are the coach demo session (`cn_demo_session=coach`, Justin Leatherman). Pages: profile, tree, rowan (+ `-history`, `-alumni`, `-jobs`), ohio-state (+ `-history`), juco-hinds, naia-kansas-wesleyan, search (+ `-fbs`, `-q`), feed, jobs, job-9 (Southeastern Louisiana HC), jobs-1 (Hinds), about, home.

## What checks out
- **Ruley → Perkovich.** The profile tree shows "Worked under: Tom Perkovich 2017–23, At Susquehanna" (`profile-1440-light.png`). The DB has `worked_under` from Perkovich to Ruley at ncaa-685, 2017–2023. Every Ruley stint matches the Rowan bio extract (Towson 2013, Muhlenberg 2014–15, Alderson Broaddus 2016, Susquehanna 2017–23, Rowan HC since 2024, played 2009–12).
- **Counts match across pages.**
  - Rowan shows 13 staff, 3 alumni coaches and 0 jobs on the program header, the profile rail and the tabs.
  - Ruley's tree is 21 people (1 + 9 + 12 with one overlap) on the profile, the tree page and search.
  - The level facets add up to 7,274.
  - About's per-level programs add up to 883 total and 568 with staff, matching the home page and search.
- **Unclaimed labels.** Every real person shows Unclaimed. The demo coach has no claimed flag (`people.claimed = f` for Leatherman, Ruley and Perkovich), and the demo AD is labelled Demo. I found no gendered pronouns in the profile, program or feed copy.
- **Dark mode** renders cleanly on every page I captured (e.g. `coach-rowan-1440-dark.png`).

## P0: the main demo story fails on the example program
1. **The "Your way in" demo is empty on Rowan and on Ruley's profile.** The coach demo (Leatherman, Pacific (OR)) gets "No one on Rowan's staff is within three steps of you", "3 coaches have coached at Rowan before; none is within three steps", and on Ruley's profile "No connection within three steps".
   - The data supports this: Leatherman has 14 first-degree, 49 second-degree and 369 third-degree people, and none is on Rowan's staff.
   - The problem is the result. Every surface tells the visitor to "Try the coach demo" on the featured program, and they land on an empty state.
   - Fix options:
     - (a) Pick a demo coach with real 1st- or 2nd-degree paths into Rowan's staff. Candidates are Washington & Lee or Susquehanna staff, who reach Rowan through Kirkland or Ruley. The person must still never be marked as claimed.
     - (b) Keep Leatherman, and have the empty state link to programs where the demo does have routes.
   - Screens: `coach-rowan-1440-light.png`, `coach-profile-1440-light.png` (and the 390/dark variants).

## P1: claims more than the data supports, or wrong data shown
2. **About still has sample-job and "claimed" text.**
   - The Terms section says "Sample job listings, demo messages and demo accounts are labeled…". The sample listings are gone; all 9 jobs are real.
   - The lede says "Built from public staff pages and claimed by coaches", but no profile is claimed. Use "coaches can claim" instead.
   - Screens: `about-1440-light.png`, `about-390-light.png`.
3. **The "Independent" conference (105 coaches) is filed under "NJCAA junior college" on /search.**
   - It pools independents from every level: FBS (Notre Dame, UConn), FCS, D-II, D-III, NAIA and JUCO. They all have `conference_abbr = 'Independent'`.
   - Under the JUCO heading it also contradicts the JUCO level facet (85 coaches).
   - There is a data error underneath: Notre Dame's row reads `conference = 'Atlantic Coast Conference'` with abbr "Independent", and another FBS program reads "BIG EAST Conference".
   - Fix: group independents per level, and fix the conference name and abbr pairs.
   - Screen: `search-1440-light.png` (bottom of Browse by conference).
4. **Ohio State's staff page looks complete but is missing most on-field assistants.**
   - "Staff listed 32", but Offense has 4 people (no OC, OL, RB, WR or TE coach) and Defense has 5. 21 of the 32 are support staff.
   - The roles are also grouped wrongly: "Assistant Sport Scientist" sits alone under "Assistant coaches", "Director, Rehab Coordinator" and "Assistant Director, Player Development" are typed `position_coach`, and Ryan Day shows "Start year not in source".
   - For an FBS showcase this reads as wrong. Add a "partial staff list: the staff page didn't list every coach" note when a program has a head coach but fewer than ~6 on-field assistants. Also re-type non-coaching titles as support.
   - Screens: `ohio-state-1440-light.png`, `ohio-state-390-dark.png`, `coach-ohio-state-1440-light.png`.
5. **Intro-path copy overclaims.**
   - The Ohio State way-in says former staff "can vouch for you there". The paths shown are 3rd-degree, e.g. You → Jim Craft → Aristotle Thompson → Tim Drevno. Nobody in that chain can vouch for the viewer. Use "worked there and could tell you about the staff", and rank 1st- and 2nd-degree routes first.
   - Former-staff targets include non-coaches (Cass Simmons, Assistant GM, Recruiting). For a coach who wants an interview, the useful targets are the current HC and coordinators. Flag "former staff" routes as weaker than "current staff" routes.
   - Screen: `coach-ohio-state-1440-light.png`.
6. **A Source sentence doesn't support its role.**
   - Ruley's "Associate Head Coach, Susquehanna 2023" stint shows as its Source the sentence "Ruley arrived at Susquehanna in 2017 as defensive coordinator and inside linebackers coach". That sentence says nothing about associate head coach or 2023.
   - The profile header promises "Each role below shows the sentence it came from".
   - Fix: re-extract with the right evidence sentence, or hide the Source for that stint. Also sweep for stints whose evidence text contains neither the role nor the year.
   - Screen: `profile-1440-light.png` (Susquehanna block).
7. **The per-stint "Source" disclosure conflicts with a founder decision** ("No per-stint source/confidence markers in the UI"). Every stint on the profile has a "› Source" toggle, and the header says each role shows its sentence. Needs a decision: keep it as owner/edit-view evidence only, or keep it and update STATUS.md. Screens: `profile-*`.
8. **Home features other coaches instead of Ruley, and uses old level wording.**
   - The "Real coaching careers" section reads "Current FCS and Division III head coaches with long careers" and shows Norman Joseph, Vinny Marino and KiJuan Ware.
   - Ruley should be the featured profile, and the line should cover all levels.
   - "interim Head Coach - Quarterbacks" shows a lowercase source title in a hero card.
   - Screens: `home-1440-light.png`, `home-390-light.png` (/feed signed out renders the same landing: `feed-1440-light.png`).

## P1: layout
9. **Long conference names overflow at 390px.** No NAIA or JUCO conference has an abbreviation (`conference_abbr` = full name for 67 NAIA and 41 JUCO rows). The full name goes into the nowrap chip and pushes the page wider:
   - `/programs/hinds` is 427px wide;
   - `/jobs/1` is 419px;
   - `/search` is 415px (the "Mississippi Association of Community & Junior Colleges 32" chip).

   Fix: add abbreviations (MACJC, SWJCFC, KJCCC, ICCAC, MCAC, GPAC, HAAC, KCAC, MSFA, GCAA, AAC, SAC, TSC, Frontier, Mid-South), and let the chip truncate with a title as a fallback. The same long names make the job list rows and the "All … programs" links wrap awkwardly at 1440.

   Screens: `juco-hinds-390-light.png`, `jobs-1-390-light.png`, `search-390-light.png`, `jobs-1440-light.png`.

## P2: label and level consistency
10. **"Alumni coaches" means two different things.** On program pages it counts former staff (Rowan: Costadina, Clark, Henry). "Played here" counts former players. In football, "alumni" usually means former players. On the Southeastern Louisiana job page the "Alumni coaches" list includes an athletic trainer and an operations assistant.
    - Rename it "Former staff", and keep "Played here".
    - The job page also says "All 5 former players" under a "Played here" heading; use one term.
    - Screens: `rowan-alumni-1440-light.png`, `job-9-1440-light.png`.
11. **Junior-college label.** The facet and section heading say "NJCAA junior college", but the level also holds California CCCAA leagues (Bay 6, Golden Coast, Norcal, Pacific 7 and others). The chip says "JUCO". Use "Junior college (NJCAA, CCCAA)" for the full label.
12. **Experience legend vs. stint labels.** The legend counts Towson 2013 as a "Position coach" season, but the stint is labelled "GA / analyst". Either add a GA/analyst legend entry or fold the two consistently. Screen: `profile-1440-light.png`.
13. **The tree note gives the wrong reason for the overlap.** It says "Tom Perkovich is listed in two groups because the roles changed over the years". The real reason is two programs: alongside at Muhlenberg 2014 (Perkovich OC, Ruley OLB coach) and under at Susquehanna 2017–23. Better: "…because you worked together at two programs."
14. **Tree page.**
    - The "1st · 21" ring label collides with the Tom Perkovich / TP nodes.
    - Every expandable node shows "+10", which looks capped and reads as a real count.
    - "1951 people within three steps" lacks a thousands separator; the rest of the app uses 7,274.
    - Screen: `tree-1440-light.png`.
15. **Small copy inconsistencies.**
    - "No connection within three steps" is followed by a sentence that describes only two steps (`coach-profile-1440-light.png`).
    - Hinds and other non-registry levels write "Hinds's staff".
    - Southeastern Louisiana and Hinds job pages: alumni and former-player rows start with a stray " · " when the org is the page's own program (`job-9-1440-light.png`, `jobs-1-1440-light.png`).

## P3: polish and data hygiene
16. **Stale-looking job.** Navarro "Assistant Football Coach - Offensive Coordinator" was posted Jul 2 with no close date. Consider "Posted 5+ months ago, check the official posting" or an age cutoff. Screen: `jobs-1440-light.png`.
17. **Source typo shown as written.** "Special Teams Coorindator" (Andrew Kirkland, Rowan) appears verbatim on the profile, program and tree pages. That is fine as source fidelity, but the owner edit could fix it after a claim.
18. **Duplicate non-registry FBS orgs.** "Ohio State University Athletics" and "Ohio State University Department of Athletics" (level FBS, one tenure each) split stints from the real program. Fold them into `ncaa-518` in resolve.
19. **D-III-era comments in code.** `ProgramPicker.tsx:84` ("today every program is Division III") and `AvailabilityForm.tsx:64` are comments only, not user-visible. The claim-flow level chips now show because the list spans levels; re-check that flow at all levels.
20. **Rowan History tab is sparse.** The tab is labelled "15 people · 1994–2026" but shows 6 bars. The caveat line explains why. Consider defaulting the window to 2012–2026 and moving the 1994 GA to the "earlier" arrow, which it already does. Screen: `rowan-history-1440-light.png`.
