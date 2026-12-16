"""Unit tests for the resolve rules (and the crawl fixes they depend on).

Run: python3 -I pipeline/test_resolve.py
Covers: role classification (cases from audit 1), sport handling, name cleaning, role and
title cleaning, semicolon splitting, yearsExplicit, spans and edge intervals, org matching
(ties, renamed schools, guarded fuzzy matches, state hints), unmatched-org keys, org kinds,
bio excerpts, public salary record matching and corroboration levels, past season staff lists (corroboration,
dating of undated stints, review candidates, edges from dated stints), crawl.py's robots/429 handling and header-aware staff parsing, and the residual-data
fixes: superseded stints keep an unknown end (no invented continuous tenure), the Hendrix F10 edge,
support-staff sports, role annotations and placeholders, and stable namesake slugs; head-coach
selection (named/endowed titles, name-only staff titles, staff-page-only head coaches, interim beside
a head coach), next-season starts, and '/ coach' and placeholder role cleanup.
"""
import json
import sys
import tempfile
import traceback
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import crawl  # noqa: E402
import resolve as R  # noqa: E402
from resolve import (  # noqa: E402
    corroboration_level, first_name_match, match_salaries, name_tokens, payroll_season, split_payroll_name,
    title_compatible,
)
from resolve import (  # noqa: E402
    CURRENT_SEASON, PINNED_SLUGS, apply_staff_title, assign_slugs, assign_unmatched, bio_excerpt, build_edges,
    choose_current, classify, clean_conference_abbr, clean_role, clean_title, current_title_note, normalize_sport,
    norm_org, org_kind, org_query, parse_name, span, split_stint, state_hint_in, strip_annotations, years_explicit,
)

CASES = [
    # existing behaviour
    ("Head Coach", ("head_coach", None)),
    ("Head Football Coach", ("head_coach", None)),
    ("Associate Head Coach/Defensive Coordinator", ("coordinator", "defense")),
    ("Assistant Head Coach/Run Game Coordinator/Offensive Line Coach", ("coordinator", "offense")),
    ("Offensive Coordinator/QB/TE", ("coordinator", "offense")),
    ("Defensive Backs Coach", ("position_coach", "defense")),
    ("Linebackers Coach / Recruiting Coordinator", ("position_coach", "defense")),
    ("Wide Receivers Coach", ("position_coach", "offense")),
    ("Special Teams Coordinator/Recruiting Coordinator", ("coordinator", "special_teams")),
    ("Graduate Assistant - Defense", ("ga_analyst", "defense")),
    ("Offensive Quality Control / Assistant WR", ("ga_analyst", "offense")),
    ("Director of Football Operations", ("support", "staff")),
    ("Head Strength and Conditioning Coach", ("support", "staff")),
    # F3: bare position titles and support titles that name a position are position coaches
    ("Wide Receivers", ("position_coach", "offense")),
    ("Defensive Line", ("position_coach", "defense")),
    ("Running Backs", ("position_coach", "offense")),
    ("Tight Ends", ("position_coach", "offense")),
    ("Secondary", ("position_coach", "defense")),
    ("Cornerbacks / Strength & Conditioning", ("position_coach", "defense")),
    ("Director of Football Operations/Outside Linebackers", ("position_coach", "defense")),
    ("Defensive G.A. / Defensive Line", ("ga_analyst", "defense")),
    # F4: head coach only for the varsity football head coach
    ("Junior Varsity Head Coach", ("position_coach", None)),
    ("Special Teams Coordinator / Junior Varsity Head Coach", ("coordinator", "special_teams")),
    ("JV head coach (2019)", ("position_coach", None)),
    ("Special Teams Coordinator / Secondary Coach / Freshman Head Coach", ("coordinator", "defense")),
    ("Senior Consultant to the Head Coach and Staff", ("support", "staff")),
    ("Advisor to the Head Coach / Talent Scout", ("support", "staff")),
    ("Defensive Coordinator / Linebackers (interim head coach for two games in 2024)", ("coordinator", "defense")),
    ("Head Coach (also Associate Director of Athletics for External Relations)", ("head_coach", None)),
    ("Head Football Coach / Assistant Athletic Director", ("head_coach", None)),
    ("Head Coach / Assistant AD", ("head_coach", None)),
    ("Interim Head Coach", ("head_coach", None)),
    ("Co-Head Coach (Def. Coordinator / Defensive Backs)", ("head_coach", None)),
    ("Fish Family Head Coach of Football", ("head_coach", None)),
    ("Assistant Head Coach", ("coordinator", None)),
    ("Associate Head Coach", ("coordinator", None)),
    ("Assistant Head Coach / Offensive Line", ("coordinator", "offense")),
    ("Specialist Head Coach / Strength and Speed Assistant", ("position_coach", "special_teams")),
    ("Futures Head Coach / Chief Advisor for Player Experience / Asst. Defensive Line", ("position_coach", "defense")),
    ("Not stated (described as his tenure leading the program; likely Head Coach)", ("other", None)),
    # one rule for run and passing game coordinators
    ("Passing Game Coordinator", ("coordinator", "offense")),
    ("Run Game Coordinator", ("coordinator", "offense")),
    ("Quarterbacks / Passing Game Coordinator", ("coordinator", "offense")),
    # player vs player-personnel
    ("Player Personnel / Offensive Line Assistant", ("position_coach", "offense")),
    ("Student Manager (offensive line)", ("support", "staff")),
    # notes about other periods do not define the stint's role
    ("Defensive Backs Coach (now Co-Defensive Coordinator)", ("position_coach", "defense")),
    ("Defensive Assistant (Defensive Coordinator in 2011)", ("position_coach", "defense")),
    # placeholders name no job: 'other', never a position coach; 'Fullbacks' is a position
    ("Coach", ("other", None)),
    ("Staff", ("other", None)),
    ("unspecified", ("other", None)),
    ("Coach (role not stated)", ("other", None)),
    ("Staff (role not stated)", ("other", None)),
    ("Staff member (role not specified)", ("other", None)),
    ("Coaching staff under Frank Beamer (role not stated)", ("other", None)),
    ("Football Coach", ("other", None)),
    ("Coach (head coach implied; two-time Section II Class D Coach of the Year)", ("other", None)),
    ("Coach (running backs, per accomplishments; title not stated)", ("other", None)),
    ("Assistant Coach (role not stated)", ("position_coach", None)),  # an assistant coach is a job
    ("Assistant Coach (role not stated; offense)", ("position_coach", "offense")),
    ("Coach (offense)", ("position_coach", "offense")),
    ("Staff (Graduate Assistant)", ("ga_analyst", None)),
    ("Fullbacks", ("position_coach", "offense")),
    ("Tight Ends / Fullbacks", ("position_coach", "offense")),
    # all-levels audit: pass/run game coordinator takes the side of the position it is paired with;
    # administrative assistants and sport science / rehab / player development titles are support
    ("Secondary coach / pass game coordinator", ("coordinator", "defense")),
    ("Pass Game Coordinator (Corners & Nickels)", ("coordinator", "defense")),
    ("Inside Linebackers Coach / Run Game Coordinator", ("coordinator", "defense")),
    ("Pass Game Coordinator / Wide Receivers", ("coordinator", "offense")),
    ("Offensive Administrative Assistant (Tight Ends)", ("support", "staff")),
    ("Assistant Sport Scientist", ("support", "staff")),
    ("Director, Rehab Coordinator", ("support", "staff")),
    ("Assistant Director, Player Development", ("support", "staff")),
    # extractor annotations do not define the role
    ("Cornerbacks Coach (bio says wide receivers)", ("position_coach", "defense")),
    ("Assistant Coach (Defensive Line; bio says Offensive Line)", ("position_coach", "defense")),
]
NOT_HEAD_COACH = [
    "Head Coach, Women's Flag Football",
    "Head Coach (inaugural women's flag football program)",
    "Head Men's Soccer Coach",
    "Head Softball Coach",
    "Middle School Head Coach",
    "Head Coach (middle school)",
    "Eighth-Grade Head Coach",
]


def test_classify() -> list[str]:
    errors = [f"classify({t!r}) = {classify(t, False)}, want {w}" for t, w in CASES if classify(t, False) != w]
    errors += [f"{t!r} must not be head_coach" for t in NOT_HEAD_COACH if classify(t, False)[0] == "head_coach"]
    if classify("Cornerback", True) != ("player", None):
        errors.append("as_player -> player")
    return errors


def test_sport() -> list[str]:
    want = {
        "football": "football", "": "football", "arena football": "football", "Indoor Football": "football",
        "sprint football": "football", "football and baseball": "football",
        "women's flag football": "women's flag football", "flag football": "flag football",
        "women's tackle football": "women's tackle football", "Baseball": "baseball", "track and field": "track and field",
        # football-staff support work is football staff work
        "strength and conditioning": "football", "Strength and Conditioning": "football", "athletic training": "football",
        "football operations": "football", "sports performance": "football", "sports performance training": "football",
        "athletic performance training": "football", "strength and conditioning (all sports)": "football",
        "strength and conditioning (sport not specified)": "football", "athletic training (strength and conditioning)": "football",
        "strength and conditioning (football and olympic sports)": "football",
        # ...unless the tag names a genuinely different sport
        "basketball (strength and conditioning)": "basketball (strength and conditioning)",
        "strength and conditioning (baseball, women's soccer)": "strength and conditioning (baseball, women's soccer)",
        "athletic training / powerlifting": "athletic training / powerlifting",
        "basketball": "basketball", "lacrosse": "lacrosse", "soccer": "soccer", "wrestling": "wrestling",
        "athletics administration": "athletics administration",
    }
    return [f"normalize_sport({k!r}) = {normalize_sport(k)!r}, want {v!r}" for k, v in want.items() if normalize_sport(k) != v]


def test_names() -> list[str]:
    cases = [
        ("Mike Smith '09", "Mike Smith", "Mike", "Smith", "mike-smith"),
        ("Mike Smith Jr.", "Mike Smith Jr.", "Mike", "Smith", "mike-smith"),
        ("Tucker Buzzell '24, '24G", "Tucker Buzzell", "Tucker", "Buzzell", "tucker-buzzell"),
        ("Tim Viall '23M", "Tim Viall", "Tim", "Viall", "tim-viall"),
        ("Dr. Karl Liedtka '91", "Karl Liedtka", "Karl", "Liedtka", "karl-liedtka"),
        ("DeMontre Thomas II", "DeMontre Thomas II", "DeMontre", "Thomas", "demontre-thomas"),
        ("AJ Glines '18, DPT '21", "AJ Glines", "AJ", "Glines", "aj-glines"),
        ("Lt. Col William Atwell", "William Atwell", "William", "Atwell", "william-atwell"),
        ("LCDR Paul Puddington '16", "Paul Puddington", "Paul", "Puddington", "paul-puddington"),
        ("Chris Rutledge, Jr.", "Chris Rutledge Jr.", "Chris", "Rutledge", "chris-rutledge"),
        ("Roy Dangel. Jr.", "Roy Dangel Jr.", "Roy", "Dangel", "roy-dangel"),
        ("Jake O'Donnell", "Jake O'Donnell", "Jake", "O'Donnell", "jake-o-donnell"),
        ("Mo De La Garza", "Mo De La Garza", "Mo", "De La Garza", "mo-de-la-garza"),
        ("Joseph  Detorie IV", "Joseph Detorie IV", "Joseph", "Detorie", "joseph-detorie"),
        ("Danny “DJ” Bunn", "Danny “DJ” Bunn", "Danny", "Bunn", "danny-bunn"),
        ("Jose Muñoz-Dominguez", "Jose Muñoz-Dominguez", "Jose", "Muñoz-Dominguez", "jose-munoz-dominguez"),
        ("Justin Leatherman", "Justin Leatherman", "Justin", "Leatherman", "justin-leatherman"),
    ]
    errors = []
    for raw, full, first, last, slug in cases:
        got = parse_name(raw)
        if (got["fullName"], got["firstName"], got["lastName"], got["slug"]) != (full, first, last, slug):
            errors.append(f"parse_name({raw!r}) = {got}")
    return errors


def test_roles_and_titles() -> list[str]:
    roles = {
        "Head Football Coach (16 years) / coach": "Head Football Coach",
        "Offensive Coordinator (2017-2018) / Wide Receivers Coach": "Offensive Coordinator / Wide Receivers Coach",
        "Defensive Line (2025- )": "Defensive Line",
        "Coach (role not stated)": "Coach",
        "Assistant Coach (role not stated)": "Assistant Coach",
        "Running Backs Coach; now Tight Ends / Snappers Coach": "Running Backs Coach / Tight Ends / Snappers Coach",
        "Defensive Coordinator (Linebackers); Special Teams Coordinator in 2024-25": "Defensive Coordinator (Linebackers) / Special Teams Coordinator",
        "Player (walk-on, later scholarship); position not stated": "Player (walk-on, later scholarship)",
        "Offensive Coordinator / Offensive Line (six seasons)": "Offensive Coordinator / Offensive Line",
        "Guard": "Guard",
        "wide receivers and defensive backs": "Wide receivers and defensive backs",
        "Interim Head Coach (previously Defensive Coordinator, then Associate Head Coach)": "Interim Head Coach",
        # extractor annotations are stripped; the substantive role (and substantive notes) stay
        "Co-Defensive Coordinator/Linebackers (bio text: Special Teams/Defensive Backs Coach)": "Co-Defensive Coordinator / Linebackers",
        "Tight Ends / Pass Game Coordinator / Special Teams Coordinator (bio text: Wide Receivers Coach)":
            "Tight Ends / Pass Game Coordinator / Special Teams Coordinator",
        "Recruiting Coordinator / Cornerbacks (bio also lists Tight Ends)": "Recruiting Coordinator / Cornerbacks",
        "Running Backs / Recruiting (bio: tight ends and recruiting assistant)": "Running Backs / Recruiting",
        "Defensive Line Coach (per bio)": "Defensive Line Coach",
        "Assistant Coach (Defensive Line; bio says Offensive Line)": "Assistant Coach (Defensive Line)",
        "Volunteer Assistant Coach (Linebackers; bio says defensive backs / nickel backs)": "Volunteer Assistant Coach (Linebackers)",
        "Special Teams Coordinator and Offensive Line Coach (bio text describes him as Defensive Line coach; also oversees equipment operations)":
            "Special Teams Coordinator and Offensive Line Coach (also oversees equipment operations)",
        "Coach (Hall of Fame Coach; led the Cedars, implying head coach)": "Coach (Hall of Fame Coach)",
        "Coach (head coach implied)": "Coach",
        "Running Backs Coach (second stint, current title Co-Offensive Coordinator)": "Running Backs Coach",
        "Staff (role not stated)": "Staff",
        "Role not stated": "",
        "unspecified": "",
    }
    titles = {
        "Head Football Coach (Quarterbacks) Recruiting States - AK, AZ, CA": "Head Football Coach (Quarterbacks)",
        "Quarterbacks (11th Season)": "Quarterbacks",
        "Offensive Assistant (2026- )": "Offensive Assistant",
        "Head Coach (14th Season, 31st on Staff)": "Head Coach",
        "Assistant Coach | Offensive Line": "Assistant Coach / Offensive Line",
        "Assistant Coach – Special Teams Coordinator / Defensive Line": "Assistant Coach – Special Teams Coordinator / Defensive Line",
    }
    errors = [f"clean_role({k!r}) = {clean_role(k)!r}, want {v!r}" for k, v in roles.items() if clean_role(k) != v]
    errors += [f"clean_title({k!r}) = {clean_title(k)!r}, want {v!r}" for k, v in titles.items() if clean_title(k) != v]
    return errors


def test_split() -> list[str]:
    errors = []

    def parts(role, s, e):
        return [(clean_role(p["role"]), p["start_year"], p["end_year"]) for p in split_stint({"role": role, "start_year": s, "end_year": e})]

    want = {
        ("Defensive Line Coach (2017-18); Linebackers Coach (2019)", 2017, 2019):
            [("Defensive Line Coach", 2017, 2018), ("Linebackers Coach", 2019, 2019)],
        ("Offensive Line; Offensive Coordinator (2019)", 2018, 2019):
            [("Offensive Coordinator", 2019, 2019), ("Offensive Line", 2018, 2019)],
        ("Special Teams Coordinator / Defensive Line Coach (2023-); previously wide receivers and defensive backs", 2018, None):
            [("Special Teams Coordinator / Defensive Line Coach", 2023, None), ("Wide receivers and defensive backs", 2018, 2022)],
        ("Running Backs Coach; now Tight Ends / Snappers Coach", 2022, None):
            [("Running Backs Coach / Tight Ends / Snappers Coach", 2022, None)],
        ("Assistant Coach - Running Backs (Kickers 2012-2025); now Offensive Assistant", 2008, None):
            [("Assistant Coach - Running Backs / Offensive Assistant", 2008, None)],
    }
    for (role, s, e), w in want.items():
        got = parts(role, s, e)
        if got != w:
            errors.append(f"split_stint({role!r}) = {got}, want {w}")
    return errors


def test_years_explicit() -> list[str]:
    cases = [
        ({"years_explicit": True, "start_year": 2023, "evidence": "Joseph Federico enters his fourth season with the Falcons in 2026"}, False),
        ({"years_explicit": True, "start_year": 2001, "end_year": 2017, "evidence": "Prior to coming to University Hill, Ruzicka spent 17 years at Cedar Hill High School"}, False),
        ({"years_explicit": True, "start_year": 2019, "evidence": "He joined the staff in 2019 as the linebackers coach"}, True),
        ({"years_explicit": True, "start_year": 2019, "evidence": "linebackers coach ('19-20) after three seasons as a GA"}, True),
        ({"years_explicit": True, "start_year": 2015, "evidence": "Smith coached at Brown from 2015-17"}, True),
        ({"years_explicit": True, "start_year": 2022, "evidence": "Green was hired at Greensboro as the Quarterbacks Coach"}, True),  # not from a duration
        ({"years_explicit": False, "start_year": 2019, "evidence": "in 2019"}, False),
        # the fall-year rule moved a stated end year: '2024-26' stored as 2024-2025 is not as stated
        ({"years_explicit": True, "start_year": 2024, "end_year": 2025, "evidence": "2024-26: Tampa Catholic"}, False),
        ({"years_explicit": True, "start_year": 2003, "end_year": 2006, "evidence": "Boston College (2003-2007)"}, False),
        ({"years_explicit": True, "start_year": 2019, "end_year": 2019, "evidence": "Brown (2019-20)"}, True),
        ({"years_explicit": True, "start_year": 2016, "end_year": 2020, "evidence": "Marshall (2016-20)"}, True),
    ]
    return [f"years_explicit({s}) != {w}" for s, w in cases if years_explicit(s) != w]


def _t(pid, org, rg, s, e, cur=False, sport="football", player=False):
    return {"personId": pid, "orgId": org, "roleGroup": rg, "startYear": s, "endYear": e, "isCurrent": cur,
            "sport": sport, "asPlayer": player}


def test_spans_and_edges() -> list[str]:
    errors = []
    if span(_t("a", "o", "position_coach", None, None, cur=True)) != (CURRENT_SEASON, CURRENT_SEASON):
        errors.append("undated current stint covers the current season")
    if span(_t("a", "o", "position_coach", None, 2012)) != (2012, 2012):
        errors.append("end-only stint covers its one season")
    if span(_t("a", "o", "position_coach", 2015, None, cur=True)) != (2015, CURRENT_SEASON):
        errors.append("current stint runs to the current season")
    if span(_t("a", "o", "position_coach", None, None)) is not None:
        errors.append("undated past stint has no span")

    def rows(ts, no_edge=frozenset()):
        return sorted((e["kind"], e["mentorId"], e["menteeId"], e["orgId"], e["startYear"], e["endYear"]) for e in build_edges(ts, set(no_edge)))

    # F10: separate head-coach stints give one row per contiguous overlap (Franklin: Leonard / Rock)
    got = rows([_t("leonard", "fr", "head_coach", 2003, 2019), _t("leonard", "fr", "head_coach", 2025, None, cur=True),
                _t("rock", "fr", "position_coach", 2007, None, cur=True)])
    if got != [("worked_under", "leonard", "rock", "fr", 2007, 2019), ("worked_under", "leonard", "rock", "fr", 2025, CURRENT_SEASON)]:
        errors.append(f"split worked_under intervals: {got}")
    # gap in the mentee's stints (Hendrix: Simmons 2015 and 2023-)
    got = rows([_t("hc", "h", "head_coach", 2010, None, cur=True), _t("s", "h", "position_coach", 2015, 2015),
                _t("s", "h", "position_coach", 2023, None, cur=True)])
    if got != [("worked_under", "hc", "s", "h", 2015, 2015), ("worked_under", "hc", "s", "h", 2023, CURRENT_SEASON)]:
        errors.append(f"mentee gap: {got}")
    # F2: undated current assistant under a dated current head coach
    got = rows([_t("etter", "cuw", "head_coach", 2008, None, cur=True), _t("dewindt", "cuw", "position_coach", None, None, cur=True)])
    if got != [("worked_under", "etter", "dewindt", "cuw", CURRENT_SEASON, CURRENT_SEASON)]:
        errors.append(f"undated current assistant: {got}")
    # interim head coach for one season: worked_under that season, worked_alongside around it, never both
    got = rows([_t("mc", "f", "coordinator", 2018, 2023), _t("mc", "f", "head_coach", 2019, 2019), _t("rock", "f", "position_coach", 2018, 2023)])
    if got != [("worked_alongside", "mc", "rock", "f", 2018, 2018), ("worked_alongside", "mc", "rock", "f", 2020, 2023),
               ("worked_under", "mc", "rock", "f", 2019, 2019)]:
        errors.append(f"interim head coach: {got}")
    # no self edges, nothing from players, non-football or 'other' stints, nothing at no-edge orgs
    got = rows([_t("a", "o", "head_coach", 2010, 2012), _t("a", "o", "position_coach", 2008, 2012)])
    if got:
        errors.append(f"self edge: {got}")
    got = rows([_t("hc", "o", "head_coach", 2010, 2012), _t("x", "o", "position_coach", 2010, 2012, sport="softball"),
                _t("y", "o", "player", 2010, 2012, player=True), _t("z", "o", "other", 2010, 2012)])
    if got:
        errors.append(f"non-football/player/other edges: {got}")
    got = rows([_t("hc", "amb", "head_coach", 2010, 2012), _t("x", "amb", "position_coach", 2010, 2012)], {"amb"})
    if got:
        errors.append(f"edges at a no-edge org: {got}")
    # two head coaches in the same season (co-head coaches) are not mentor and mentee
    got = rows([_t("a", "o", "head_coach", 2020, 2021), _t("b", "o", "head_coach", 2020, 2021)])
    if got:
        errors.append(f"co-head coaches: {got}")
    return errors


def _row(role, s, e, org="prog", rg=None, unit=None, evidence=None, split_from=None, title_note=None):
    """A tenure row as main() builds it before choose_current."""
    g, u = classify(role) if rg is None else (rg, unit)
    return {"personId": "p", "orgId": org, "role": clean_role(role) or "Coach", "roleGroup": g, "unit": u, "sport": "football",
            "startYear": s, "endYear": e, "isCurrent": False, "asPlayer": False, "yearsExplicit": True, "evidence": evidence,
            "sourceUrl": None, "verified": False, "_fromBio": True, "_splitFrom": split_from, "_titleNote": title_note}


def test_superseded_stints() -> list[str]:
    """Item 1: a stint superseded by the current role keeps the source's end; without one, the end is
    unknown (None), never max(start, current start - 1); its span is only its known season."""
    errors = []
    rb, dl = _row("Running Backs Coach", 2015, None), _row("Assistant Defensive Line Coach", 2023, None)
    turf = _row("Athletic Fields & Turf Manager", None, None)
    current, staff_only = choose_current([rb, dl, turf], "prog", "Assistant Defensive Line Coach", "p", None)
    if current is not dl or staff_only or not dl["isCurrent"] or dl["endYear"] is not None:
        errors.append(f"current stint: {current}")
    if rb["endYear"] is not None or rb["isCurrent"]:
        errors.append(f"superseded open stint must keep an unknown end, got endYear={rb['endYear']} (invented continuous tenure)")
    if span(rb) != (2015, 2015):
        errors.append(f"superseded stint spans only its known season: {span(rb)}")
    # a stated end year is kept as stated
    old, new = _row("Linebackers Coach", 2012, CURRENT_SEASON), _row("Defensive Coordinator", 2020, None)
    choose_current([old, new], "prog", "Defensive Coordinator", "p", None)
    if old["endYear"] != CURRENT_SEASON or not new["isCurrent"]:
        errors.append(f"a source-stated end is kept: {old['endYear']}")
    # a concurrent role the staff-page title still names stays open through the current season
    dc, lb = _row("Defensive Coordinator", 2020, None), _row("Linebackers Coach", 2018, None)
    choose_current([dc, lb], "prog", "Defensive Coordinator / Linebackers Coach", "p", None)
    if lb["endYear"] != CURRENT_SEASON or lb["isCurrent"]:
        errors.append(f"concurrent role named by the title: {lb['endYear']}")
    # another part of the current stint's own open-ended source role is still held
    src = "Wide Receivers / Tight Ends; Recruiting Coordinator (since 2023)"
    parts = split_stint({"role": src, "start_year": 2019, "end_year": None, "evidence": "ev"})
    rows = [_row(p["role"], p["start_year"], p["end_year"], evidence="ev", split_from=p.get("split_from")) for p in parts]
    cur, _ = choose_current(rows, "prog", "Recruiting Coordinator/Wide Receivers", "p", None)
    other = [r for r in rows if r is not cur]
    if cur["startYear"] != 2023 or [r["endYear"] for r in other] != [CURRENT_SEASON]:
        errors.append(f"split parts of the current source stint: {[(r['role'], r['startYear'], r['endYear'], r['isCurrent']) for r in rows]}")
    # only stints at the person's program are touched
    away = _row("Running Backs Coach", 2010, None, org="elsewhere")
    choose_current([away, _row("Head Coach", 2015, None)], "prog", "Head Coach", "p", None)
    if away["endYear"] is not None or away["isCurrent"]:
        errors.append("stints at other programs keep their years")
    return errors


def test_f10_hendrix() -> list[str]:
    """Item 2 / audit F10: Buchanan (head coach since 2013) -> Simmons (2015, end not stated; 2023-current)
    is two rows, 2015 and 2023-current. The merge came from the invented 2022 end year, which made
    the two stints contiguous; build_edges' per-season sets then had no gap to split on."""
    errors = []
    hc = _row("Head Coach", 2013, None, org="ncaa-1124")
    hc["personId"] = "buchanan"
    choose_current([hc], "ncaa-1124", "Head Coach", "buchanan", None)
    simmons = [_row("Assistant Defensive Line Coach", 2023, None, org="ncaa-1124"), _row("Running Backs Coach", 2015, None, org="ncaa-1124"),
               _row("Cornerbacks Coach", 2014, 2014, org="lyon")]
    for r in simmons:
        r["personId"] = "simmons"
    choose_current(simmons, "ncaa-1124", "Assistant Defensive Line Coach", "simmons", None)
    peer = _row("Outside Linebackers Coach", 2020, 2021, org="ncaa-1124")
    peer["personId"] = "packard"
    got = sorted((e["kind"], e["mentorId"], e["menteeId"], e["startYear"], e["endYear"]) for e in build_edges([hc, *simmons, peer]))
    want = sorted([
        ("worked_under", "buchanan", "simmons", 2015, 2015), ("worked_under", "buchanan", "simmons", 2023, CURRENT_SEASON),
        ("worked_under", "buchanan", "packard", 2020, 2021),
    ])
    if got != want:
        errors.append(f"Hendrix edges {got}, want {want} (no worked_alongside: Simmons was not there in 2020-2021)")
    # two tenure pairs whose overlaps touch are one contiguous interval; a gap splits them
    got = sorted((e["startYear"], e["endYear"]) for e in build_edges([
        _t("hc", "o", "head_coach", 2000, None, cur=True), _t("a", "o", "position_coach", 2005, 2007),
        _t("a", "o", "coordinator", 2008, 2010), _t("a", "o", "coordinator", 2013, 2014)]))
    if got != [(2005, 2010), (2013, 2014)]:
        errors.append(f"contiguous vs gapped tenure pairs: {got}")
    return errors


def test_staff_title() -> list[str]:
    """The current stint takes the staff-page title when the bio names no job for it (a placeholder stays
    'other' otherwise), when the extractor noted a different current title, or on a head-coach conflict."""
    errors = []
    cur = _row("Coach (role not stated)", 2021, None)
    if cur["roleGroup"] != "other":
        errors.append(f"placeholder current role is 'other' before the staff page: {cur['roleGroup']}")
    if apply_staff_title(cur, "Defensive Backs Coach") != ["placeholder"] or (cur["role"], cur["roleGroup"], cur["unit"]) != (
            "Defensive Backs Coach", "position_coach", "defense"):
        errors.append(f"placeholder current role takes the staff title: {cur}")
    cur = _row("Staff", None, None)
    if apply_staff_title(cur, "") or cur["roleGroup"] != "other":
        errors.append("no staff title: the placeholder stays 'other'")
    cur = _row("Running Backs Coach (second stint, current title Co-Offensive Coordinator)", 2022, None,
               title_note=current_title_note("Running Backs Coach (second stint, current title Co-Offensive Coordinator)"))
    if cur["role"] != "Running Backs Coach" or cur["roleGroup"] != "position_coach":
        errors.append(f"the note is not part of the role: {cur}")
    if apply_staff_title(cur, "Co-Offensive Coordinator") != ["noted"] or (cur["role"], cur["roleGroup"]) != ("Co-Offensive Coordinator", "coordinator"):
        errors.append(f"noted current title: {cur}")
    note = current_title_note("Defensive Line Coach (header title: Defensive Assistant Coach)")
    cur = _row("Defensive Line Coach (header title: Defensive Assistant Coach)", None, None, title_note=note)
    if note != "Defensive Assistant Coach" or apply_staff_title(cur, "Assistant Football Coach / Defensive Assistant Coach") or cur["role"] != "Defensive Line Coach":
        errors.append(f"a noted title with the same group and unit keeps the bio's more specific role: {note!r} {cur['role']!r}")
    if current_title_note("Assistant Coach (Tight Ends Coach per title; bio says he leads the quarterback room)") != "Tight Ends Coach":
        errors.append("'X per title' is a title note")
    if strip_annotations("Assistant Coach (Tight Ends Coach per title; bio says he leads the quarterback room)") != "Assistant Coach":
        errors.append("strip_annotations drops every annotation segment")
    return errors


def test_slugs() -> list[str]:
    """Item 5: every namesake gets a program suffix, independent of order; unique names stay bare;
    the demo account's slug is pinned."""
    errors = []
    people = [("liam-murphy", "", "nichols", "ncaa-484"), ("liam-murphy", "", "hobart", "ncaa-282"), ("ian-falconer", "", "pacific-or", "ncaa-2751")]
    got = assign_slugs(people)
    if got != ["liam-murphy-nichols", "liam-murphy-hobart", "ian-falconer"]:
        errors.append(f"namesakes all suffixed, unique bare: {got}")
    if assign_slugs(people[::-1]) != got[::-1]:
        errors.append("slugs do not depend on the order people are processed in")
    # adding a namesake later never hands the bare slug to someone else: the old bare slug disappears
    if "liam-murphy" in assign_slugs(people + [("liam-murphy", "", "brockport", "ncaa-1")]):
        errors.append("a colliding name never keeps a bare slug")
    # namesakes at one program: the name suffix tells them apart
    got = assign_slugs([("mike-smith", "", "hobart", "h"), ("mike-smith", "jr", "hobart", "h")])
    if got != ["mike-smith-hobart", "mike-smith-jr-hobart"]:
        errors.append(f"same-program namesakes: {got}")
    # a bare slug never takes a namesake's program-suffixed slug
    got = assign_slugs([("liam-murphy-nichols", "", "x", "x"), ("liam-murphy", "", "nichols", "n"), ("liam-murphy", "", "hobart", "hb")])
    if got[1] != "liam-murphy-nichols" or len(set(got)) != 3:
        errors.append(f"suffixed slugs are reserved first: {got}")
    # the demo account (web/scripts/seed.ts DEMO_COACH_ID p-justin-leatherman) keeps its slug, even with a namesake
    if PINNED_SLUGS.get("justin-leatherman") != "ncaa-2751" or parse_name("Justin Leatherman")["slug"] != "justin-leatherman":
        errors.append("justin-leatherman is pinned to Pacific (OR)")
    got = assign_slugs([("justin-leatherman", "", "pacific-or", "ncaa-2751"), ("justin-leatherman", "", "hobart", "h")])
    if got != ["justin-leatherman", "justin-leatherman-hobart"]:
        errors.append(f"pinned demo slug: {got}")
    if assign_slugs([("justin-leatherman", "", "hobart", "h")]) != ["justin-leatherman"]:
        errors.append("a pinned name without its pinned person is an ordinary name")
    return errors


_IDX = None


def idx():
    global _IDX
    if _IDX is None:
        _IDX = R.OrgIndex(json.loads((R.WORK / "registry.json").read_text()), json.loads((R.ROOT / "ncaa_members.json").read_text()),
                          json.loads((R.ROOT / "ncaa_mfb.json").read_text()))
    return _IDX


def test_org_matching() -> list[str]:
    errors = []
    i = idx()

    def name(raw, level, hint=None):
        oid, how = i.match(raw, level, hint)
        return (i.orgs[oid]["name"] if oid else None), how

    # F1: no unguarded fuzzy matches to a different school
    wrong = {
        ("Southern Illinois University", "NCAA D-I FCS"): "Northern Illinois University",
        ("Becker College", "NCAA D-III"): "Eckerd College",
        ("Clarion University of Pennsylvania", "NCAA D-II"): "Lincoln University (Pennsylvania)",
        ("Wesley College", "NCAA D-III"): "Wellesley College",
        ("Taylor University", "NAIA"): "Baylor University",
        ("Iowa Wesleyan University", "unknown"): "Ohio Wesleyan University",
        ("Allegany College", "unknown"): "Allegheny College",
        ("Southeastern University", "NAIA"): "Southwestern University (Texas)",
        ("Tennessee Tech University", "NCAA D-I FCS"): "Tennessee State University",
        ("Mississippi College", "NCAA D-II"): "University of Mississippi",
        ("Notre Dame College", "NCAA D-II"): "University of Notre Dame",
        ("Southwestern College", "NAIA"): "Southwestern University (Texas)",
        ("Liberty High School (Bedford, VA)", "high school"): "Liberty University",
        ("Wooster High School", "high school"): "The College of Wooster",
        ("Saint Joseph's College", "NCAA D-II"): "Saint Joseph's College (Maine)",
    }
    for (raw, level), bad in wrong.items():
        got, how = name(raw, level)
        if got == bad:
            errors.append(f"{raw!r} ({level}) matched the wrong school {bad}")
    # ties without a level or state to break them are unmatched, never ids[0]
    for raw, level in (("Westminster College", "NCAA D-III"), ("University of Nevada", "NCAA D-I FBS")):
        got, how = name(raw, level)
        if got is not None or how != "ambiguous":
            errors.append(f"{raw!r} tie -> {got} ({how}), want unmatched/ambiguous")
    # a state hint or the level breaks the tie
    if name("Westminster College (Pa.)", "NCAA D-III")[0] != "Westminster College (Pennsylvania)":
        errors.append("Westminster College (Pa.) -> Westminster (PA)")
    if name("Westminster College", "NCAA D-III", "mo")[0] != "Westminster College (Missouri)":
        errors.append("Westminster College + evidence hint MO -> Westminster (MO)")
    # F8: query-side normalization mirrors the alias rules: renamed schools merge
    renamed = {
        ("Utica College", "NCAA D-III"): "Utica University",
        ("St. John Fisher College", "NCAA D-III"): "St. John Fisher University",
        ("Elmhurst College", "NCAA D-III"): "Elmhurst University",
        ("Delaware Valley College", "NCAA D-III"): "Delaware Valley University",
        ("SUNY Buffalo State", "NCAA D-III"): "Buffalo State, State University of New York",
        ("Claremont-Mudd-Scripps Colleges", "NCAA D-III"): "Claremont McKenna-Harvey Mudd-Scripps Colleges",
        ("College of Mount St. Joseph", "NCAA D-III"): "Mount St. Joseph University",
        ("United States Military Academy (Army West Point)", "NCAA D-I FBS"): "U.S. Military Academy",
        ("Clarion University of Pennsylvania", "NCAA D-II"): "Pennsylvania Western University, Clarion",
        ("Castleton University", "NCAA D-III"): "Vermont State University Castleton",
    }
    for (raw, level), want in renamed.items():
        got, how = name(raw, level)
        if got != want:
            errors.append(f"{raw!r} -> {got} ({how}), want {want}")
    # an unconfirmed suffix variant stays unmatched (level unknown)
    if name("Utica College", "unknown")[0] is not None:
        errors.append("Utica College with unknown level must not be guessed")
    # synthetic tie: same name in two states, broken only by level
    members = [
        {"orgId": 1, "nameOfficial": "Alpha College (Ohio)", "division": 3, "memberOrgAddress": {"state": "OH"}},
        {"orgId": 2, "nameOfficial": "Alpha College (Iowa)", "division": 2, "memberOrgAddress": {"state": "IA"}},
    ]
    j = R.OrgIndex([], members, [])
    if j.match("Alpha College", "NCAA D-II")[0] != "ncaa-2":
        errors.append("level breaks a tie")
    if j.match("Alpha College", "NAIA") != (None, "unconfirmed"):
        errors.append(f"no level match -> unmatched, got {j.match('Alpha College', 'NAIA')}")
    if j.match("Alpha College (Ohio)", "NAIA")[0] != "ncaa-1":
        errors.append("strong name with state matches regardless of level")
    return errors


def test_unmatched_keys() -> list[str]:
    errors = []

    def info(raw, level, hint=None, how="none"):
        q = org_query(raw)
        return {"q": q, "level": level, "hint": q["hint"] or hint, "how": how}

    # Portsmouth (Ohio) vs an unhinted Portsmouth: never one org; the unhinted one is ambiguous
    a, b = info("Portsmouth High School", "high school", "oh"), info("Portsmouth High School", "high school")
    assign_unmatched("portsmouth high school", [a, b])
    if a["key"][0] == b["key"][0] or a["key"][1] != "oh" or not b.get("ambiguous"):
        errors.append(f"Portsmouth keys {a['key']} {b['key']} {b.get('ambiguous')}")
    # one college name with a single hinted state: unhinted stints of the same level join it
    a, b = info("St. Ambrose University", "NAIA", "ia"), info("St. Ambrose University", "NAIA")
    assign_unmatched(a["q"]["n_key"], [a, b])
    if a["key"] != b["key"] or b.get("ambiguous"):
        errors.append(f"St. Ambrose keys {a['key']} {b['key']}")
    # Southwestern College: KS (NAIA) and an unhinted NJCAA school stay apart
    a, b, c = info("Southwestern College (Kansas)", "NAIA"), info("Southwestern College", "NAIA"), info("Southwestern College", "NJCAA/JUCO")
    assign_unmatched("southwestern college", [a, b, c])
    if not (a["key"] == b["key"] != c["key"]):
        errors.append(f"Southwestern keys {a['key']} {b['key']} {c['key']}")
    # league tags and 'of Pennsylvania' do not split a name
    if org_query("Houston Gamblers (USFL)")["n_key"] != org_query("Houston Gamblers")["n_key"]:
        errors.append("league tag splits a pro team")
    q = org_query("Cheyney University of Pennsylvania")
    if q["n_key"] != norm_org("Cheyney University") or q["hint"] != "pa":
        errors.append(f"'of Pennsylvania' -> {q['n_key']} {q['hint']}")
    if org_query("Indiana University of Pennsylvania")["n_key"] != norm_org("Indiana University of Pennsylvania"):
        errors.append("'Indiana University of Pennsylvania' must keep its state words")
    # state hints from names, roles and evidence
    for text, want in (("Portsmouth (Ohio) High School", "oh"), ("Liberty High School in Bethlehem, Pa.", "pa"),
                       ("Central High School (Independence, Ore.)", "or"), ("Holy Cross High School (Flushing, NY)", "ny"),
                       ("Oak Hills High School in Cincinnati", None), ("served in 2019, IN his first year", None)):
        if state_hint_in(text) != want:
            errors.append(f"state_hint_in({text!r}) = {state_hint_in(text)}, want {want}")
    if org_query("Westminster College (Pa.)")["hint"] != "pa":
        errors.append("'(Pa.)' is a state hint")
    return errors


def test_org_kinds() -> list[str]:
    cases = [
        ("Franklin Junior High School", ["other"], "other"),
        ("North Ridge Middle School", ["high school"], "other"),
        ("Michigan High School Athletic Association", ["other"], "other"),
        ("National High School Recruiting Prospects (NHR Prospects)", ["high school"], "other"),
        ("Fast Twitch Sports Performance", ["other"], "other"),
        ("Hargrave Military Academy", ["high school"], "high_school"),
        ("Becker College", ["NCAA D-III"], "college"),
        ("Lehigh Valley IronPigs", ["pro/semi-pro"], "pro"),
        ("Lodz Wolves (Polish League of American Football)", ["pro/semi-pro"], "pro"),
        ("Phillips Academy", [], "high_school"),
    ]
    errors = [f"org_kind({n!r}) = {org_kind(n, l)}, want {w}" for n, l, w in cases if org_kind(n, l) != w]
    reg = [{"id": "x-nd", "ncaa_org_id": None, "name": "Notre Dame Test", "short_name": "ND Test", "nickname": None, "conference": "Independent",
            "conference_abbr": "Independent", "state": "IN", "division": "NJCAA/JUCO", "athletics_url": None, "slug": "nd-test"}]
    o = R.OrgIndex(reg, [], []).orgs["x-nd"]
    if (o["conferenceAbbr"], o["conference"]) != ("JUCO Independent", "JUCO Independent"):
        errors.append(f"independents are grouped per level: {o['conferenceAbbr']}")
    if clean_conference_abbr("Mississippi Association of Community & Junior Colleges") != "MACJC" or clean_conference_abbr("Independent") != "Independent":
        errors.append("NAIA/JUCO conferences get their short name")
    if clean_conference_abbr("NACC[g]") != "NACC" or clean_conference_abbr("SAA[m]") != "SAA" or crawl.clean_conference_abbr("NJAC[r]") != "NJAC":
        errors.append("conference footnotes are removed")
    i = idx()
    if any(o["conferenceAbbr"] and "[" in o["conferenceAbbr"] for o in i.orgs.values()):
        errors.append("registry conference abbreviations carry footnotes")
    lvl = {o["ncaaOrgId"]: o["level"] for o in i.orgs.values()}
    if lvl.get(30146) != "NCAA D-III" or lvl.get(600) != "NCAA D-III" or lvl.get(493) != "NCAA D-I FBS":
        errors.append("NCAA levels come from the football list (Azusa Pacific, Saint Francis, NDSU)")
    if i.orgs["ncaa-600"]["name"] != "Saint Francis University":
        errors.append("org names are trimmed")
    return errors


def test_bio_excerpt() -> list[str]:
    errors = []
    with tempfile.TemporaryDirectory() as d:
        f = Path(d) / "bio.txt"
        f.write_text("PROGRAM_ID: x\nNAME: Bill Culpepper\n---\nSpecial Teams Coordinator\nBill Culpepper\n"
                     "joined the Cal Lutheran football staff in the fall of 2015 and is the Special Teams Coordinator for the Kingsmen.\n")
        got = bio_excerpt(f, "Bill", "Culpepper")
        if not got or not got.startswith("Bill Culpepper joined the Cal Lutheran"):
            errors.append(f"wrapped lines are joined: {got!r}")
        f.write_text("PROGRAM_ID: x\n---\nFavorite Verse: \"Have I not commanded you? Be strong and courageous. Do not be afraid; do not be discouraged.\" - Joshua 1:9\n"
                     "The 2024 Tigers led Division III in rushing defense by allowing just 32.9 rushing yards per game and were third in total defense.\n"
                     "Larry Harmon was promoted to Head Football Coach in January 2022 after spending the previous 20 seasons as defensive coordinator.\n")
        got = bio_excerpt(f, "Larry", "Harmon")
        if not got or not got.startswith("Larry Harmon was promoted"):
            errors.append(f"'Label:' lines and paragraphs without the name are skipped: {got!r}")
        f.write_text("---\nThe 2025 Scots were once again of the premier offenses in DIII football with seven all-conference selections and more.\n")
        if bio_excerpt(f, "Zach", "Riepma") is not None:
            errors.append("an excerpt must mention the person")
    return errors


def test_crawl_politeness() -> list[str]:
    errors = []
    import urllib.robotparser
    rp = urllib.robotparser.RobotFileParser()
    rp.parse(["User-agent: CoachGraphResearch", "Disallow: /"])
    if crawl.robots_allows(rp, "https://x.edu/sports/football/coaches"):
        errors.append("a group for our product token applies")
    rp2 = urllib.robotparser.RobotFileParser()
    rp2.parse(["User-agent: Mozilla", "Disallow: /"])
    if not crawl.robots_allows(rp2, "https://x.edu/sports/football/coaches"):
        errors.append("a 'Mozilla' group does not apply to our product token")
    if crawl.robots_allows(("unreachable", 0.0), "https://x.edu/"):
        errors.append("unreachable robots.txt (5xx / network error) means disallow")
    if not crawl.robots_allows(None, "https://x.edu/"):
        errors.append("no robots.txt (4xx) means allow")
    rp3 = urllib.robotparser.RobotFileParser()
    rp3.parse(["User-agent: *", "Crawl-delay: 30"])
    if crawl._interval_for(rp3, 1.0) != 30.0:
        errors.append("Crawl-delay is honoured")
    if crawl.retry_after_seconds("120") != 120.0 or crawl.retry_after_seconds(None) is not None:
        errors.append("Retry-After seconds")
    if crawl.retry_after_seconds("Wed, 21 Oct 2026 07:28:00 GMT", now=1792567660.0) != 20.0:
        errors.append("Retry-After HTTP date")
    return errors


def test_parse_staff() -> list[str]:
    errors = []
    html = """<table><thead><tr><th>Name</th><th>Alma Mater</th><th>Title</th><th>Email Address</th></tr></thead><tbody>
      <tr><td><a href="/sports/football/roster/coaches/eric-treske/936">Eric Treske</a></td><td>Wisconsin Lutheran College 2008</td><td>Head Coach</td><td>e@x.edu</td></tr>
      <tr><td><a href="/sports/football/roster/coaches/kyle-kubacki/946">Kyle Kubacki</a></td><td>Wisconsin Lutheran College 2024</td><td>Defensive Line Coach</td><td></td></tr>
    </tbody></table>"""
    got = {s["name"]: s["title"] for s in crawl.parse_staff(html, "https://wlcsports.com/sports/football/coaches")}
    if got != {"Eric Treske": "Head Coach", "Kyle Kubacki": "Defensive Line Coach"}:
        errors.append(f"title comes from the Title column: {got}")
    html = """<div><li><a href="/sports/football/roster/coaches/calvin-ruzicka/1086">Calvin Ruzicka</a><span class="title">Head Coach</span></li>
      <li><a href="/sports/football/roster/coaches/calvin-ruzicka/508">Head Coach</a></li></div>"""
    got = crawl.parse_staff(html, "https://goetbutigers.com/sports/football/coaches")
    if [(s["name"], s["title"], s["url"].rsplit("/", 1)[-1]) for s in got] != [("Calvin Ruzicka", "Head Coach", "1086")]:
        errors.append(f"title-like link text is not a person; one entry per slug: {got}")
    html = """<table><tr><th>Name</th><th>Title</th></tr>
      <tr class="sidearm-staff-category"><td>Softball</td></tr>
      <tr><td><a href="/staff-directory/jane-doe/1">Jane Doe</a></td><td>Head Coach</td></tr>
      <tr class="sidearm-staff-category"><td>Football</td></tr>
      <tr><td><a href="/staff-directory/john-roe/2">John Roe</a></td><td>Head Coach</td></tr></table>"""
    old = crawl.COACH_LINK
    try:
        crawl.COACH_LINK = __import__("re").compile(r"/(coaches|staff-directory|roster/staff|staff)/[^/?#]+/\d+")
        got = [s["name"] for s in crawl.parse_staff(html, "https://x.edu/sports/football/staff")]
    finally:
        crawl.COACH_LINK = old
    if got != ["John Roe"]:
        errors.append(f"directory pages keep only the Football section: {got}")
    return errors


def _obs(name, prog, year, title="ASSISTANT COACH", basis="calendar", football=False, state="IA"):
    return {"source_id": "test", "state": state, "employer": prog.upper(), "program_id": prog, "name": name,
            "title": title, "year": year, "year_basis": basis, "football": football, "source_url": f"https://pay.example/{prog}"}


def _ten(pid, org, rg, s, e, cur=False, role="Coach", sport="football", player=False, sources=None):
    return {"personId": pid, "orgId": org, "roleGroup": rg, "role": role, "startYear": s, "endYear": e, "isCurrent": cur,
            "sport": sport, "asPlayer": player, "sources": list(sources or [{"type": "bio", "url": f"https://bio/{pid}"}])}


def test_salary_matching() -> list[str]:
    errors = []
    # names: tokens, surnames, first-name modes
    if name_tokens("Patrick J. O'Brien Jr.") != ["patrick", "j", "obrien"]:
        errors.append("name_tokens drops punctuation and suffixes")
    if split_payroll_name(["joe", "mc", "donald"], ["mcdonald"]) != ["joe"]:
        errors.append("'Mc Donald' is the surname McDonald")
    if split_payroll_name(["joe", "smith"], ["smyth"]) is not None:
        errors.append("a different surname never matches")
    for first, given, want in [
        ("Pat", ["patrick", "j"], "nickname"), ("Patrick", ["patrick"], "exact"), ("Mike", ["michael", "a"], "nickname"),
        ("Zach", ["joseph", "zachary"], "middle"), ("J.T.", ["john", "thomas"], "initials"), ("Jim", ["j"], "initial"),
        ("Michael", ["michaela"], None),  # a longer name is not a nickname of a shorter one
        ("Matt", ["mark"], None), ("Jim", ["k"], None), ("Al", ["albert"], "nickname"),
    ]:
        got = first_name_match(first, given)
        if got != want:
            errors.append(f"first_name_match({first!r}, {given}) = {got}, want {want}")
    # seasons: fiscal year Y is season Y-1; calendar pay and snapshots are season Y
    if payroll_season({"year": 2024, "year_basis": "fiscal"}) != 2023 or payroll_season({"year": 2024, "year_basis": "calendar"}) != 2024:
        errors.append("payroll_season")
    # titles
    pc = _ten("p", "o", "position_coach", 2020, 2022)
    for title, want in [("ASSISTANT COACH", True), ("SUCoach4", True), ("Athletic Officials", False),
                        ("Assistant Coach - Womens Basketball", False), ("ATHLETICS PROFESSIONAL", False),
                        ("ASSISTANT ATHLETIC TRAINER", False), ("Assistant Coach - Football", True)]:
        if title_compatible(pc, {"title": title}) != want:
            errors.append(f"title_compatible(position coach, {title!r}) != {want}")
    if not title_compatible(_ten("p", "o", "ga_analyst", 2020, 2020), {"title": "ATHLETICS PROFESSIONAL"}):
        errors.append("an analyst can be 'ATHLETICS PROFESSIONAL'")
    if title_compatible(_ten("p", "o", "player", 2010, 2013, player=True), {"title": "ASSISTANT COACH"}):
        errors.append("a playing stint is never confirmed by payroll")
    if not title_compatible(_ten("p", "o", "other", 2010, 2011, sport="basketball"), {"title": "Basketball Asst Coach Men"}):
        errors.append("a basketball stint is confirmed by a basketball coaching title")
    # corroboration levels
    for srcs, want in [([{"type": "bio"}], "single_source"), ([{"type": "bio"}, {"type": "bio"}], "single_source"),
                       ([{"type": "bio"}, {"type": "staff_page"}], "multi_source"),
                       ([{"type": "bio"}, {"type": "public_salary_record"}], "public_record"), ([], "single_source")]:
        if corroboration_level(srcs) != want:
            errors.append(f"corroboration_level({[x['type'] for x in srcs]}) != {want}")
    # end to end
    people = [
        {"id": "p-pat", "fullName": "Pat Ruley", "firstName": "Pat", "lastName": "Ruley"},
        {"id": "p-ann", "fullName": "Ann Lee", "firstName": "Ann", "lastName": "Lee"},
        {"id": "p-bo", "fullName": "Bo Smith", "firstName": "Bo", "lastName": "Smith"},
        {"id": "p-joe", "fullName": "Joe Hart", "firstName": "Joe", "lastName": "Hart"},
        {"id": "p-joe2", "fullName": "Joe Hart", "firstName": "Joe", "lastName": "Hart"},
        {"id": "p-kim", "fullName": "Kim Cho", "firstName": "Kim", "lastName": "Cho"},
    ]
    t_pat = _ten("p-pat", "ncaa-1", "position_coach", 2016, 2017)
    t_pat_player = _ten("p-pat", "ncaa-1", "player", 2010, 2013, player=True)
    t_ann = _ten("p-ann", "ncaa-1", "position_coach", 2015, 2015)
    t_bo = _ten("p-bo", "ncaa-1", "position_coach", 2019, 2020)
    t_kim = _ten("p-kim", "ncaa-1", "position_coach", None, None)
    tenures = [t_pat, t_pat_player, t_ann, t_bo, t_kim,
               _ten("p-joe", "ncaa-9", "head_coach", 2020, None, cur=True), _ten("p-joe2", "ncaa-8", "head_coach", 2021, None, cur=True)]
    obs = [
        _obs("Patrick J Ruley", "ncaa-1", 2017, basis="fiscal"),   # season 2016: confirms
        _obs("Patrick J Ruley", "ncaa-1", 2018, basis="fiscal"),   # season 2017: confirms
        _obs("Patrick J Ruley", "ncaa-1", 2019, basis="fiscal"),   # season 2018: adjacent, confirms
        _obs("Patrick J Ruley", "ncaa-1", 2021, basis="fiscal"),   # season 2020: the bio omits it -> candidate
        _obs("Patrick J Ruley", "ncaa-1", 2022, basis="fiscal"),   # season 2021 -> same candidate run
        _obs("Ann Lee", "ncaa-1", 2015, title="Athletic Officials"),  # not a coaching job: no confirmation
        _obs("Bo A Smith", "ncaa-1", 2019), _obs("Bo B Smith", "ncaa-1", 2020),  # two payroll identities: ambiguous
        _obs("Kim Cho", "ncaa-1", 2014), _obs("Kim Cho", "ncaa-1", 2015),  # undated stint: dates go to review
        _obs("Joseph Hart", "ncaa-5", 2012, title="ASST FOOTBALL COACH", football=True),  # two Joe Harts: no candidate
        _obs("Pat Ruley", "ncaa-7", 2012, title="ASST FOOTBALL COACH", football=True, state="NJ"),  # no bio stint there
        _obs("Pat Ruley", "ncaa-6", 2011, title="ASSISTANT COACH", football=False),  # not football-flagged: ignored
    ]
    cands, stats = match_salaries(people, tenures, obs, {})
    seasons = sorted(s["season"] for s in t_pat["sources"] if s["type"] == "public_salary_record")
    if seasons != [2016, 2017, 2018] or corroboration_level(t_pat["sources"]) != "public_record":
        errors.append(f"Ruley's 2016-17 stint is confirmed by seasons 2016-18, got {seasons}")
    if any(s["type"] == "public_salary_record" for s in t_pat_player["sources"]):
        errors.append("the playing stint got a payroll source")
    if any(s["type"] == "public_salary_record" for t in (t_ann, t_bo, t_kim) for s in t["sources"]):
        errors.append("officials title, ambiguous identity or undated stint must not confirm")
    got = sorted((c["personId"], c["orgId"], c["startYear"], c["endYear"], c["basis"]) for c in cands)
    want = sorted([("p-pat", "ncaa-1", 2020, 2021, "extends_known_stint"),
                   ("p-kim", "ncaa-1", 2014, 2015, "dates_for_undated_stint"),
                   ("p-pat", "ncaa-7", 2012, 2012, "no_bio_stint_at_employer")])
    if got != want:
        errors.append(f"candidates {got} != {want}")
    if any(c["flag"] != "from_public_record" or not c["sources"] for c in cands):
        errors.append("every candidate is flagged from_public_record and lists its payroll rows")
    if stats["people_with_public_record"] != 1 or stats["ambiguous_payroll_identity"] != 1:
        errors.append(f"stats {dict(stats)}")
    if t_pat["startYear"] != 2016 or t_pat["endYear"] != 2017 or len(tenures) != 7:
        errors.append("payroll rows never change or add displayed stints")
    # a JUCO payroll program maps to the org built from bios with the same name
    orgs = {"org-georgia-military-college-ga": {"id": "org-georgia-military-college-ga", "name": "Georgia Military College",
                                                "kind": "college", "state": "GA"},
            "org-georgia-military-college-tx": {"id": "org-georgia-military-college-tx", "name": "Georgia Military College",
                                                "kind": "college", "state": "TX"}}
    reg = {"juco-georgia-military": {"name": "Georgia Military College", "short_name": "Georgia Military", "state": "GA"}}
    m = R.salary_org_ids([{"program_id": "juco-georgia-military"}], reg, orgs)
    if m != {"juco-georgia-military": {"juco-georgia-military", "org-georgia-military-college-ga"}}:
        errors.append(f"salary_org_ids: {m}")
    return errors


# ------------------------------------------------------------------ head-coach selection fixes
HC_TITLES = [  # (title, is the varsity head coach)
    ("Moon Family Head Football Coach", True), ("Fish Family Head Coach of Football", True),
    ("George A. Munger Head Coach", True), ("Thurmond Family ODU Head Football Coach", True),
    ("Angelo M. Mazzone III UCLA Head Football Coach", True), ("Fred M. Kirby II '42 Head Football Coach", True),
    ("Director of Athletics, Head Coach", True), ("Head Fooball Coach", True), ("Founding Head Coach", True),
    ("Interim Head Coach", True), ("Head Football Coach (7th)", True),
    ("Director of Head Football Coach Operations", False), ("Administrative Assistant / Head Coach", False),
    ("Head Coach of Athletic Performance - Football", False), ("Head Coach Assistant / Recruiting Assistant", False),
    ("Special Asst. to the HC / Video Coordinator", False), ("Director of Internal Operations & Head Coach Logistics", False),
    ("Executive Director of Acquisition & Retention, Special Assistant to the Head Coach", False),
    ("Head Coach of Defense/LB", False), ("Head Coach for Sports Performance", False),
    ("Associate HC / Co-Defensive Coordinator / Defensive Line Coach", False), ("Specialist Head Coach", False),
    ("Camp Head Coach", False), ("track and field head coach", False), ("Executive Assistant to the Head Coach", False),
]


def test_head_coach_titles() -> list[str]:
    """Fix 1a: named and endowed head coach titles count, titles that only mention the head coach's
    office do not; 'Associate HC' is a coordinator; 'Director of Football (head coach)' is the head coach."""
    errors = [f"is_head_coach({t!r}) should be {w}" for t, w in HC_TITLES if R.is_head_coach(t) != w]
    if classify("Associate HC / Co-Defensive Coordinator / Defensive Line Coach") != ("coordinator", "defense"):
        errors.append(f"Associate HC is a coordinator: {classify('Associate HC / Co-Defensive Coordinator / Defensive Line Coach')}")
    if classify("Bradford M. Freeman Director of Football (head coach)")[0] != "head_coach":
        errors.append("a program's 'Director of Football' glossed as head coach is the head coach")
    if classify("Director of Football Operations (head coach)")[0] == "head_coach":
        errors.append("only 'Director of Football' itself takes the head-coach gloss")
    # a title that names no job never overrides the bio's head-coach role
    for t in ("E. Bronson Ingram Chair in Football", "Bradford M. Freeman Director of Football"):
        cur = _row("Head Coach (E. Bronson Ingram Chair in Football)", 2021, None)
        if R.title_names_job(t) or apply_staff_title(cur, t) or cur["roleGroup"] != "head_coach":
            errors.append(f"{t!r} names no job; the bio's head coach role stands: {cur['role']!r} {cur['roleGroup']}")
    if not R.title_names_job("Wide Receivers Coach") or not R.title_names_job("Director of Football Operations"):
        errors.append("ordinary titles name a job")
    hc, dc = _row("Head Coach", 2023, None), _row("Defensive Coordinator", 2021, None)
    if choose_current([hc, dc], "prog", "E. Bronson Ingram Chair in Football", "p", None)[0] is not hc:
        errors.append("a chair title does not steer the current stint away from the head coach role")
    return errors


def test_staff_title_fallback() -> list[str]:
    """Fix 1b: roster-style staff pages put the name in the title cell; that is no title, so the extract's
    current title (or the bio's current stint) gives it. A head coach whose bio was not extracted enters
    from the staff page alone; nobody the page does not title head coach is added."""
    errors = []
    for t, n, w in [("Kirk Ferentz", "Kirk Ferentz", True), ("Alex Golesh Alex Golesh Twitter Opens in a new window", "Alex Golesh", True),
                    ("Mark  Carney", "Mark Carney", True), ("Head Coach", "Mark Carney", False), ("", "Mark Carney", False),
                    ("Carney Family Head Coach", "Mark Carney", False)]:
        if R.title_is_name(t, n) != w:
            errors.append(f"title_is_name({t!r}, {n!r}) should be {w}")
    staff = [{"program_id": "ncaa-1", "url": "https://x/coaches", "staff": [
        {"name": "Tony Trisciani", "title": "Head Coach", "url": "https://x/tony"},             # bio 403, no extract: added
        {"name": "Ann Aide", "title": "Executive Assistant to the Head Coach", "url": "https://x/ann"},
        {"name": "Kirk Ferentz", "title": "Kirk Ferentz", "url": "https://x/kirk"},             # no title on the page
        {"name": "Pat Known", "title": "Head Coach", "url": "https://x/pat-2"}]},               # extract under another url
        {"program_id": "ncaa-2", "url": "https://y/coaches", "staff": [
            {"name": "Lee Elsewhere", "title": "Head Coach", "url": "https://y/lee"}]}]          # program without extracts
    coaches = [{"name": "Pat Known", "program_id": "ncaa-1", "bio_url": "https://x/pat", "stints": []}]
    reg = {"ncaa-1": {}, "ncaa-2": {}}
    out = R.staff_only_head_coaches(staff, coaches, {"ncaa-1"}, reg, {"https://x/tony": {"status": 403, "program_id": "ncaa-1"}})
    if [(c["name"], c["current_title"], c["_bio_status"], c["stints"]) for c in out] != [("Tony Trisciani", "Head Coach", 403, [])]:
        errors.append(f"staff-page-only head coaches: {out}")
    cur, staff_only = choose_current([], "ncaa-1", "Head Coach", "p-tony-trisciani", "https://x/tony")
    if not staff_only or cur["roleGroup"] != "head_coach" or cur["startYear"] is not None or "staff page" not in (cur["evidence"] or ""):
        errors.append(f"a staff-page-only head coach has an undated current stint from the page: {cur}")
    return errors


def test_interim_beside_head_coach() -> list[str]:
    """Fix 1c: a staff page with a head coach and an interim head coach: the head coach counts; the
    interim coach keeps the bio's job there, else the rest of the title, else 'other'."""
    errors = []

    def person(pid, title, role, rg, bio=None):
        t = {"personId": pid, "orgId": "o", "role": role, "roleGroup": rg, "unit": None, "isCurrent": True, "_bio": bio}
        return {"id": pid, "currentOrgId": "o", "currentTitle": title, "roleGroup": rg, "unit": None}, t
    hc, t_hc = person("hc", "Head Football Coach", "Head Football Coach", "head_coach")
    ellis, t_e = person("ellis", "Interim Head Football Coach", "Interim Head Football Coach", "head_coach",
                        bio=("Defensive Coordinator / Defensive Backs", "coordinator", "defense"))
    lb, t_lb = person("lb", "Interim Head Coach / Linebackers", "Interim Head Coach / Linebackers", "head_coach")
    bare, t_b = person("bare", "Interim Head Coach", "Interim Head Coach", "head_coach")
    changed = R.resolve_interim_head_coaches([hc, ellis, lb, bare], [t_hc, t_e, t_lb, t_b])
    got = {p["id"]: (p["roleGroup"], p["unit"]) for p in (hc, ellis, lb, bare)}
    want = {"hc": ("head_coach", None), "ellis": ("coordinator", "defense"), "lb": ("position_coach", "defense"), "bare": ("other", None)}
    if got != want or t_e["role"] != "Defensive Coordinator / Defensive Backs" or ellis["currentTitle"] != "Interim Head Football Coach":
        errors.append(f"interim beside head coach: {got} role={t_e['role']!r}")
    if sorted(c["personId"] for c in changed) != ["bare", "ellis", "lb"] or {c["headCoach"] for c in changed} != {"hc"}:
        errors.append(f"changes reported: {changed}")
    # an interim head coach alone is the head coach; two permanent head coaches stay an exception
    solo, t_s = person("solo", "Interim Head Coach", "Interim Head Coach", "head_coach")
    a, t_a = person("a", "Head Coach", "Head Coach", "head_coach")
    b, t_b2 = person("b", "Head Coach", "Head Coach", "head_coach")
    for p, t in ((solo, t_s), (a, t_a), (b, t_b2)):
        p["currentOrgId"] = t["orgId"] = "solo" if p is solo else "two"
    if R.resolve_interim_head_coaches([solo, a, b], [t_s, t_a, t_b2]) or {solo["roleGroup"], a["roleGroup"], b["roleGroup"]} != {"head_coach"}:
        errors.append("an interim head coach alone, or two head coaches, are left as they are")
    return errors


def test_next_season_starts() -> list[str]:
    """Fix 2: a December hire for next season keeps its start (CURRENT_SEASON + 1) only when the evidence
    states that year; it can be the current stint and covers no season yet (no edges)."""
    errors = []
    nxt = CURRENT_SEASON + 1
    stated = {"role": "Offensive coordinator", "start_year": nxt, "end_year": None, "years_explicit": True,
              "evidence": f"{nxt} Georgia Tech Offensive coordinator"}
    if R.drop_unstated_future_start(stated) is not stated:
        errors.append("a next-season start the evidence states is kept")
    for ev, y in (("is entering his 1st season as the Head Coach", nxt), ("as the next head coach of the program", nxt),
                  (f"named head coach for the {nxt + 1} season", nxt + 1)):
        got = R.drop_unstated_future_start({"role": "Head Coach", "start_year": y, "end_year": None, "years_explicit": True, "evidence": ev})
        if got["start_year"] is not None or got["years_explicit"]:
            errors.append(f"an unstated or far-future start becomes unknown: {ev!r} -> {got['start_year']}")
    prev = _row("Offensive coordinator/quarterbacks", CURRENT_SEASON, CURRENT_SEASON, org="toledo")
    oc = _row("Offensive coordinator", nxt, None, evidence=stated["evidence"])
    cur, staff_only = choose_current([prev, oc], "prog", "Offensive Coordinator", "p", None)
    if cur is not oc or staff_only or oc["startYear"] != nxt:
        errors.append(f"the next-season stint at the program is current: {cur}")
    if span(oc) is not None:
        errors.append(f"a stint starting next season covers no season yet: {span(oc)}")
    hc = _t("hc", "prog", "head_coach", 2015, None, cur=True)
    if [e for e in build_edges([hc, oc]) if "p" in (e["mentorId"], e["menteeId"])]:
        errors.append("no edges before a next-season start")
    return errors


def test_role_artifacts() -> list[str]:
    """Fix 3: 'player/coach' is a player-coach; 'X/Coach' is two jobs; a role that names no job is the
    placeholder 'Coach' in group 'other' unless the source gives a side of the ball."""
    errors = []
    for raw, want in [("player/coach", "Player-coach"), ("graduate student player/coach", "Graduate student player-coach"),
                      ("Player/Coach (secondary)", "Player-Coach (secondary)"), ("Event Coordinator/Coach", "Event Coordinator and Coach"),
                      ("intern / coach", "Intern and coach"), ("Head Football Coach / coach", "Head Football Coach")]:
        got = clean_role(raw)
        if got != want:
            errors.append(f"clean_role({raw!r}) = {got!r}, want {want!r}")
    for raw in ("unspecified coaching role", "unknown coaching position", "coaching role"):
        if classify(raw) != ("other", None):
            errors.append(f"{raw!r} names no job: {classify(raw)}")
    for raw, want in [("unspecified coaching role", ("Coach", "other", None)),
                      ("not stated (defensive line)", ("Coach (defense)", "position_coach", "defense")),
                      ("unspecified (offensive staff)", ("Coach (offense)", "position_coach", "offense"))]:
        if clean_role(raw):
            errors.append(f"{raw!r} cleans to a placeholder")
        got = R.placeholder_role(raw, *classify(raw))
        if got != want:
            errors.append(f"placeholder_role({raw!r}) = {got}, want {want}")
    return errors


def test_alllevels_audit_rows() -> list[str]:
    """All-levels data audit: '(2014-present)' is still held; a job split into back-to-back rows is one
    row; an undated row repeating a dated job is dropped; a staff title naming a coordinator job makes
    the person a coordinator; a sentence shared by two rows at one org stays only with the row it names;
    one school's duplicate org records merge; a name several registry schools share never joins a state."""
    errors = []
    held = _row("Director of strength and conditioning", 2014, None, evidence="Director of strength and conditioning - Middlebury College (2014-present)")
    if not R.evidence_says_held(held):
        errors.append("'(2014-present)' is still held")
    if R.evidence_says_held(_row("Defensive Backs", 2014, None, evidence="He coached defensive backs from 2014 to 2016")):
        errors.append("a closed range is not held")
    a = _row("Head Coach", 2010, 2025, evidence="Head Coach (2010-2025)")
    b = _row("Head Coach", 2026, None, evidence="enters his 17th season in 2026")
    u = _row("Head Coach", None, None, evidence="the Red Flash head coach")
    oc = _row("Offensive Coordinator", 2009, 2009)
    for r in (a, b, u, oc):
        r["sources"] = [{"type": "bio", "url": "x"}]
    rows = [b, oc, u, a]
    done = R.merge_duplicate_rows(rows)
    if len(rows) != 2 or a not in rows or a["endYear"] is not None or a["startYear"] != 2010 or done["back_to_back_rows_merged"] != 1 \
            or done["undated_duplicates_dropped"] != 1:
        errors.append(f"merge_duplicate_rows: {[(r['role'], r['startYear'], r['endYear']) for r in rows]} {done}")
    ol = _row("Offensive Line Coach", 2022, None)
    cur, _ = choose_current([ol], "prog", "Offensive Coordinator / Offensive Line", "p", None)
    if apply_staff_title(cur, "Offensive Coordinator / Offensive Line") != ["coordinator"] or (cur["roleGroup"], cur["unit"]) != ("coordinator", "offense"):
        errors.append(f"a coordinator staff title makes a coordinator: {cur}")
    ol, oc2 = _row("Offensive Line Coach", 2025, None), _row("Offensive Coordinator", 2024, None)
    cur, _ = choose_current([ol, oc2], "prog", "Offensive Coordinator / Offensive Line / Pro Liaison", "p", None)
    if cur is not oc2 or ol["endYear"] != CURRENT_SEASON:
        errors.append(f"the coordinator row is current, the position row concurrent: {cur['role']} {ol['endYear']}")
    if R.names_coordinator_job("Assistant to the Defensive Coordinator") or R.names_coordinator_job("JV Offensive Coordinator"):
        errors.append("assistant-to and JV coordinator titles are not coordinator jobs")
    ev = "Ruley arrived at Susquehanna in 2017 as defensive coordinator and inside linebackers coach"
    ahc, dc = _row("Associate Head Coach", 2023, 2023, evidence=ev), _row("Defensive Coordinator / Inside Linebackers", 2017, 2023, evidence=ev)
    other = _row("Assistant Coach", None, None, org="elsewhere", evidence=ev)
    if R.drop_borrowed_evidence([ahc, dc, other]) != 1 or ahc["evidence"] is not None or dc["evidence"] != ev or other["evidence"] != ev:
        errors.append("a shared sentence stays only with the row it names")
    orgs, flags = {"org-iowa-wesleyan-college": {"id": "org-iowa-wesleyan-college", "slug": "iowa-wesleyan-college", "name": "Iowa Wesleyan College",
                                                 "state": None, "level": None, "kind": "college"}}, {"org-iowa-wesleyan-university": {"ambiguous"}}
    tgt = R.merge_orgs("org-iowa-wesleyan-college", orgs, flags)
    if tgt != "org-iowa-wesleyan-university" or orgs[tgt]["state"] != "IA" or tgt in flags or R.merge_orgs("ncaa-1", orgs, flags) != "ncaa-1":
        errors.append(f"merge_orgs: {tgt} {orgs.get(tgt)}")
    orgs["ncaa-518"] = {"id": "ncaa-518", "name": "The Ohio State University"}
    if R.merge_orgs("org-ohio-state-university-athletics", orgs, flags) != "ncaa-518":
        errors.append("Ohio State athletics department records are Ohio State")
    q1, q2 = org_query("Lincoln University (Calif.)"), org_query("Lincoln University")
    i1 = {"q": q1, "level": "NJCAA/JUCO", "hint": q1["hint"], "how": "none"}
    i2 = {"q": q2, "level": None, "hint": None, "how": "unconfirmed"}
    assign_unmatched("lincoln university", [i1, i2], shared=True)
    if i1["key"] == i2["key"] or not i2.get("ambiguous"):
        errors.append(f"an unhinted shared name stays apart and ambiguous: {i1['key']} {i2['key']} {i2.get('ambiguous')}")
    return errors


# ------------------------------------------------------------------ past season staff lists
def _season(prog, season, staff):
    return {"program_id": prog, "season": season, "url": f"https://{prog}.example/roster/{season}",
            "staff": [{"name": n, "title": t, "bio_url": None} for n, t in staff]}


def _sten(pid, org, rg, s, e, role, cur=False, explicit=True, player=False, sources=None):
    t = _ten(pid, org, rg, s, e, cur=cur, role=role, player=player, sources=sources)
    t["yearsExplicit"] = explicit
    return t


def _season_kinds(t):
    return sorted(x["season"] for x in t["sources"] if x["type"] == R.SEASON_SOURCE)


def test_season_staff_corroboration() -> list[str]:
    errors = []
    # levels: the school's season list is a second kind next to a bio, the same kind as its current staff page
    for srcs, want in [([{"type": "bio"}, {"type": "season_staff_page"}], "multi_source"),
                       ([{"type": "staff_page"}, {"type": "season_staff_page"}], "single_source"),
                       ([{"type": "season_staff_page"}], "single_source"),
                       ([{"type": "bio"}, {"type": "season_staff_page"}, {"type": "public_salary_record"}], "public_record")]:
        if corroboration_level(srcs) != want:
            errors.append(f"corroboration_level({[x['type'] for x in srcs]}) != {want}")
    # does a season list title name the stint's job
    for role, rg, title, want in [
        ("Outside Linebackers", "position_coach", "Assistant Football Coach, Outside Linebackers", True),
        ("Defensive Line", "position_coach", "Offensive Line", False),
        ("Assistant Defensive Line Coach", "position_coach", "Student Manager", False),
        ("Assistant Head Coach, Offensive Coordinator and Quarterbacks Coach", "coordinator", "Offensive Coordinator", True),
        ("Running Backs Coach", "position_coach", "Offensive Assistant", False),
        ("Linebackers", "position_coach", "Assistant Coach", True),       # a title naming no job fits
        ("Assistant coach", "position_coach", "Wide Receivers", True),    # a role naming no job fits a coaching title
        ("Assistant coach", "position_coach", "Graduate Assistant Coach", False),
        ("Linebackers", "position_coach", "Head Coach", False),           # the head coach is the head coach's stint
        ("Head Coach", "head_coach", "Head Football Coach", True),
        ("Head Coach", "head_coach", "Defensive Coordinator", False),
        ("Linebackers", "position_coach", "Assistant Coach - Women's Basketball", False),
        ("Linebackers", "position_coach", None, True),
    ]:
        got = R.season_role_fits(_sten("p", "o", rg, 2014, 2015, role), title)
        if got != want:
            errors.append(f"season_role_fits({role!r}, {title!r}) = {got}, want {want}")
    if R.season_role_fits(_sten("p", "o", "player", 2010, 2013, "Linebacker", player=True), "Student Assistant"):
        errors.append("a playing stint is never confirmed by a staff list")
    # end to end
    people = [
        {"id": "p-pat-ruley", "fullName": "Pat Ruley", "firstName": "Pat", "lastName": "Ruley"},
        {"id": "p-ann", "fullName": "Ann Lee", "firstName": "Ann", "lastName": "Lee"},
        {"id": "p-bo", "fullName": "Bo Smith", "firstName": "Bo", "lastName": "Smith"},
        {"id": "p-joe", "fullName": "Joe Hart", "firstName": "Joe", "lastName": "Hart"},
        {"id": "p-joe2", "fullName": "Joe Hart", "firstName": "Joe", "lastName": "Hart"},
        {"id": "p-kim", "fullName": "Kim Cho", "firstName": "Kim", "lastName": "Cho"},
        {"id": "p-tom", "fullName": "Tom Perk", "firstName": "Tom", "lastName": "Perk"},
    ]
    t_mu = _sten("p-pat-ruley", "ncaa-453", "position_coach", 2014, 2015, "Outside Linebackers")
    t_pl = _sten("p-pat-ruley", "ncaa-453", "player", 2009, 2012, "Linebacker", player=True)
    t_ann = _sten("p-ann", "ncaa-453", "position_coach", 2016, 2017, "Defensive Line")
    t_bo = _sten("p-bo", "ncaa-453", "position_coach", 2014, 2015, "Wide Receivers")
    t_joe = _sten("p-joe", "ncaa-453", "position_coach", 2014, 2014, "Tight Ends")
    t_joe2 = _sten("p-joe2", "ncaa-453", "position_coach", 2018, 2018, "Tight Ends")
    t_kim = _sten("p-kim", "ncaa-453", "position_coach", 2016, 2016, "Quarterbacks", explicit=False)
    t_tom = _sten("p-tom", "ncaa-685", "head_coach", 2015, None, "Head Coach", cur=True)
    tenures = [t_mu, t_pl, t_ann, t_bo, t_joe, t_joe2, t_kim, t_tom]
    rows = [
        _season("ncaa-453", 2012, [("Patrick Ruley", "Student Assistant")]),       # playing years: nothing
        _season("ncaa-453", 2014, [("Patrick Ruley", "Assistant Football Coach, Outside Linebackers"),
                                   ("Bo A Smith", "Wide Receivers"), ("Joe Hart", "Tight Ends")]),
        _season("ncaa-453", 2015, [("Patrick Ruley", "Assistant Football Coach, Outside Linebackers"),
                                   ("Bo B Smith", "Wide Receivers"), ("Kim Cho", "Quarterbacks")]),
        _season("ncaa-453", 2016, [("Patrick Ruley", "Assistant Football Coach, Outside Linebackers"),  # next to an explicit span
                                   ("Ann Lee", "Offensive Line")]),                                      # another job
        _season("ncaa-453", 2019, [("Pat Ruley", "Defensive Coordinator")]),                              # the bio omits it
        _season("ncaa-685", 2017, [("Patrick Ruley", "Defensive Coordinator")]),                         # no stint there at all
        _season("ncaa-685", 2016, [("Tom Perk", "Head Coach")]),
    ]
    cands, stats = R.match_season_staffs(people, tenures, rows, {})
    if _season_kinds(t_mu) != [2014, 2015] or corroboration_level(t_mu["sources"]) != "multi_source":
        errors.append(f"Ruley's Muhlenberg 2014-2015 is confirmed by the 2014 and 2015 lists only: {_season_kinds(t_mu)}")
    if _season_kinds(t_pl):
        errors.append("a playing stint got a season staff source")
    if _season_kinds(t_kim) != [2015]:
        errors.append(f"a stint whose years are not explicit is confirmed by the season next to it: {_season_kinds(t_kim)}")
    if _season_kinds(t_tom) != [2016]:
        errors.append(f"the head coach is confirmed by a head coach listing: {_season_kinds(t_tom)}")
    if any(_season_kinds(t) for t in (t_ann, t_bo, t_joe, t_joe2)):
        errors.append("another job, two listed identities, or a name two people share at the program must not confirm")
    got = sorted((c["personId"], c["orgId"], c["startYear"], c["endYear"], c["basis"]) for c in cands)
    want = sorted([("p-pat-ruley", "ncaa-453", 2019, 2019, "extends_known_stint"),
                   ("p-pat-ruley", "ncaa-685", 2017, 2017, "no_bio_stint_at_employer")])
    if got != want:
        errors.append(f"season candidates {got} != {want}")
    if any(c["flag"] != "from_season_staff_page" or not c["sources"] for c in cands):
        errors.append("every season candidate is flagged and lists its season pages")
    if stats["ambiguous_list_identity"] != 1 or stats["name_shared_at_program"] < 1:
        errors.append(f"season stats {dict(stats)}")
    if len(tenures) != 8 or (t_mu["startYear"], t_mu["endYear"], t_mu["yearsExplicit"]) != (2014, 2015, True):
        errors.append("season lists never add stints or change dated ones")
    return errors


def test_season_staff_dating() -> list[str]:
    errors = []
    people = [
        {"id": "p-hc", "fullName": "Hal Coach", "firstName": "Hal", "lastName": "Coach"},
        {"id": "p-rb", "fullName": "Eli Back", "firstName": "Eli", "lastName": "Back"},
        {"id": "p-dl", "fullName": "Dan Line", "firstName": "Dan", "lastName": "Line"},
        {"id": "p-new", "fullName": "Ned First", "firstName": "Ned", "lastName": "First"},
        {"id": "p-ini", "fullName": "Jim Init", "firstName": "Jim", "lastName": "Init"},
        {"id": "p-two", "fullName": "Sam Twin", "firstName": "Sam", "lastName": "Twin"},
        {"id": "p-two2", "fullName": "Sam Twin", "firstName": "Sam", "lastName": "Twin"},
        {"id": "p-far", "fullName": "Al Away", "firstName": "Al", "lastName": "Away"},
    ]
    org = "ncaa-1"
    t_hc = _sten("p-hc", org, "head_coach", 2018, None, "Head Coach", cur=True)
    t_rb = _sten("p-rb", org, "position_coach", None, None, "Running Backs Coach", cur=True, explicit=False)
    t_dl = _sten("p-dl", org, "position_coach", None, None, "Defensive Line", explicit=False)
    t_dl_now = _sten("p-dl", "ncaa-2", "coordinator", 2024, None, "Defensive Coordinator", cur=True)
    t_new = _sten("p-new", org, "position_coach", None, None, "Linebackers", cur=True, explicit=False)
    t_ini = _sten("p-ini", org, "position_coach", None, None, "Tight Ends", cur=True, explicit=False)
    t_two = _sten("p-two", org, "position_coach", None, None, "Quarterbacks", cur=True, explicit=False)
    t_two2 = _sten("p-two2", org, "position_coach", 2012, 2013, "Quarterbacks")
    t_far = _sten("p-far", org, "position_coach", None, None, "Safeties", explicit=False)
    t_far_then = _sten("p-far", "ncaa-3", "coordinator", 2019, 2022, "Defensive Coordinator")
    tenures = [t_hc, t_rb, t_dl, t_dl_now, t_new, t_ini, t_two, t_two2, t_far, t_far_then]
    staff = {
        2019: [("Ned First", "Linebackers")],
        2020: [("Hal Coach", "Head Coach"), ("Dan Line", "Defensive Line"), ("Al Away", "Safeties"), ("Ned First", "Linebackers")],
        2021: [("Hal Coach", "Head Coach"), ("Eli Back", "Offensive Assistant"), ("Dan Line", "Defensive Line"),
               ("Al Away", "Safeties"), ("Ned First", "Linebackers")],
        2022: [("Hal Coach", "Head Coach"), ("Eli Back", "Running Backs Coach"), ("Ned First", "Linebackers"),
               ("J Init", "Tight Ends"), ("Sam Twin", "Quarterbacks")],
        2023: [("Hal Coach", "Head Coach"), ("Eli Back", "Running Backs Coach"), ("Ned First", "Linebackers"),
               ("J Init", "Tight Ends"), ("Sam Twin", "Quarterbacks")],
        2024: [("Hal Coach", "Head Coach"), ("Eli Back", "Running Backs"), ("Ned First", "Linebackers"),
               ("J Init", "Tight Ends"), ("Sam Twin", "Quarterbacks")],
        2025: [("Hal Coach", "Head Coach"), ("Eli Back", "Running Backs Coach"), ("Ned First", "Linebackers"),
               ("J Init", "Tight Ends"), ("Sam Twin", "Quarterbacks")],
    }
    staff[2019].append(("Hal Coach", "Head Coach"))
    rows = [_season(org, y, st) for y, st in staff.items()]
    before = build_edges([dict(t) for t in tenures])
    cands, stats = R.match_season_staffs(people, tenures, rows, {})
    # a current stint: the run of seasons with this job, after a season in another job
    if (t_rb["startYear"], t_rb["endYear"], t_rb["yearsExplicit"]) != (2022, None, False):
        errors.append(f"Running backs coach dated {t_rb['startYear']}-{t_rb['endYear']}, want 2022-current")
    dating = sorted(x["season"] for x in t_rb["sources"] if x.get("dates"))
    if dating != [2022, 2023, 2024, 2025]:
        errors.append(f"the season pages that dated the stint carry 'dates': {dating}")
    # a past stint bounded by lists on both sides
    if (t_dl["startYear"], t_dl["endYear"], t_dl["yearsExplicit"]) != (2020, 2021, False):
        errors.append(f"Defensive line dated {t_dl['startYear']}-{t_dl['endYear']}, want 2020-2021")
    # listed from the program's first list: the start is not observed
    if t_new["startYear"] is not None:
        errors.append("a run that starts at the first list is not dated")
    # an initial-only listing, a name two people share at the program, a run overlapping a stint elsewhere
    if t_ini["startYear"] is not None or t_two["startYear"] is not None or t_far["startYear"] is not None:
        errors.append(f"initials, shared names and overlaps elsewhere are not dated: {t_ini['startYear']} {t_two['startYear']} {t_far['startYear']}")
    if stats["tenures_dated"] != 2 or stats["dating_skipped_start_not_bounded"] != 1 or stats["dating_skipped_name_match_not_exact"] != 1 \
            or stats["dating_skipped_overlaps_stint_elsewhere"] != 1:
        errors.append(f"dating stats {dict(stats)}")
    skipped = {(c["personId"], c.get("datingSkipped")) for c in cands if c["basis"] == "dates_for_undated_stint"}
    if not {("p-new", "start_not_bounded"), ("p-far", "overlaps_stint_elsewhere")} <= skipped:
        errors.append(f"undated stints that could not be dated go to review with the reason: {skipped}")
    if len(tenures) != 10:
        errors.append("dating never adds a stint")
    # edges recompute from the dated stints, and none come from the lists alone
    after = build_edges(tenures)
    under = sorted((e["startYear"], e["endYear"]) for e in after if e["kind"] == "worked_under" and e["menteeId"] == "p-rb")
    if under != [(2022, CURRENT_SEASON)]:
        errors.append(f"Eli Back worked under Hal Coach 2022-{CURRENT_SEASON}: {under}")
    if sorted((e["startYear"], e["endYear"]) for e in before if e["menteeId"] == "p-rb" and e["kind"] == "worked_under") != [(CURRENT_SEASON, CURRENT_SEASON)]:
        errors.append("before dating the edge covered only the current season")
    if any(e["menteeId"] == "p-new" and e["startYear"] < CURRENT_SEASON for e in after):
        errors.append("no edge from season lists alone")
    return errors


TESTS = [test_classify, test_sport, test_names, test_roles_and_titles, test_split, test_years_explicit, test_spans_and_edges,
         test_superseded_stints, test_f10_hendrix, test_staff_title, test_slugs,
         test_org_matching, test_unmatched_keys, test_org_kinds, test_bio_excerpt, test_crawl_politeness, test_parse_staff,
         test_salary_matching, test_head_coach_titles, test_staff_title_fallback, test_interim_beside_head_coach,
         test_next_season_starts, test_role_artifacts, test_alllevels_audit_rows,
         test_season_staff_corroboration, test_season_staff_dating]


def main() -> int:
    failed = 0
    for t in TESTS:
        try:
            errors = t()
        except Exception:  # noqa: BLE001 - report and keep going
            errors = [traceback.format_exc()]
        status = "ok  " if not errors else "FAIL"
        print(f"{status} {t.__name__}" + (f" ({len(CASES)} classify cases)" if t is test_classify else ""))
        for e in errors:
            print(f"     {e}")
        failed += bool(errors)
    print(f"{len(TESTS) - failed}/{len(TESTS)} test groups pass")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
