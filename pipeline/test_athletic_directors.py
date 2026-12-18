"""Tests for pipeline/athletic_directors.py (directory parsing, AD and sport-administrator titles) and
pipeline/ad_merge.py (linking directory ADs to existing people, AD tenures, administration edges).

Run: python3 -I pipeline/test_athletic_directors.py   (also collected by pytest)
Covers: which titles name the head of athletics (and the support jobs that only look like it), football sport
administrator titles (stated, sport lists, service jobs that list the sports they serve), SIDEARM directory tables
(including the broken "Staff Photo" header), payroll corroboration by name, the linker (same bio URL, same program's
current staff, never a same-name person at another school), the hired_by / worked_alongside edges and their
date rule, extract stints for administrators, and that a merge can be rerun on its own output. AD career history goes
through resolve's normalisation (role cleaning, 'other' for non-football sports, one current stint: the directory job,
with a concurrent role the title names running to the current season), a linked coach's bio repeats are dropped, and
the hired_by gate uses check_dataset's AD-title test.
"""
import json
import sys
import tempfile
import traceback
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import ad_merge as M  # noqa: E402
import athletic_directors as A  # noqa: E402

AD_TITLES = [
    "Director of Athletics", "Athletics Director", "Athletic Director", "Interim Director of Athletics",
    "Vice President for Intercollegiate Athletics", "Vice President Athletics & Recreation",
    "Vice President/Intercollegiate Athletics", "Executive Director of Intercollegiate Athletics",
    "Vice President and Director of Athletics", "Director of Athletics and Recreation/Head Men's Soccer Coach",
    "AD & Head Women's Basketball Coach", "Interim Co-Athletics Director / Senior Woman Administrator",
    "Associate Vice Provost for Student Affairs, Director of Athletics & Recreation",
    "Director of Athletics Sport Administrator: Football, Softball", "Director of Athletics (Sport Admin for FB)",
    "Chief Operating Officer and Director of Athletics", "Director of Intercollegiate Athletics",
    "Henry B. and Patricia B. Tippie Director of Athletics Chair", "Jaquish & Kenninger Director and Chair of Athletics",
    "University Vice President & James E. Rohr Director of Athletics",
    "Vice President for Intercollegiate Athletics (Football, Men's Basketball)",
    "Director, Athletics", "Director, Intercollegiate Athletics", "Vice President, Athletic Programs/Director, Intercollegiate Athletics",
]
NOT_AD_TITLES = [
    "Deputy Director of Athletics", "Senior Associate Director of Athletics/Development", "Associate Athletic Director",
    "Director of Athletics Communications", "Director of Athletics Development / Sr. Associate AD",
    "Director of Athletics Photography", "Director of Athletic Bands", "Athletic Director Emeritus - Active",
    "Adaptive Athletics Director", "Faculty Athletic Director", "Executive Assistant to the Director of Athletics",
    "Executive Assistant Office of the COO and Athletics Director", "Administrative Assistant for AVC/AD",
    "Special Projects Coordinator (Office of the Athletic Director)", "Assistant to the Vice President & Director of Athletics",
    "Psychiatrist and Director of Athletics Mental Health", "Interim Executive Athletic Director, Development",
    "Senior Woman Administrator / Director of Athletic & Alumni Relations",
    "Associate Athletics Director for Communications (Media Contact for FB, Director of Athletics, Website)",
    "Associate Vice President/Intercollegiate Athletics & Senior Woman Administrator",
    "Special Advisor to the Director and Chair of Athletics", "Associate Director and Chair of Athletics",
    "Director of Athletics Chair Fund Development",
    "Director, Athletics Communications", "Associate Director, Athletics", "Assistant Director, Intercollegiate Athletics",
]


def test_ad_titles():
    errors = [f"should be AD: {t}" for t in AD_TITLES if not A.is_ad_title(t)]
    errors += [f"should not be AD: {t}" for t in NOT_AD_TITLES if A.is_ad_title(t)]
    return errors


def test_football_admin_titles():
    yes = ["Senior Associate AD / Football Sport Administrator", "Deputy AD (Football)",
           "Deputy AD/MAF Executive Director - Sport Administrator for Football and Baseball",
           "Senior Associate Athletic Director for Facilities and Operations (Sport administrator: field hockey, football, soccer)",
           "Deputy Athletic Director, Revenue Generation (Football, Men's Golf)", "Deputy Director of Athletics (FB, MBB)",
           "Senior Associate AD for Welfare & Compliance [Sport Admin: FB, BASE, T&F, XC]"]
    no = ["Assistant AD for Sports Medicine (Football)", "Associate AD / Communications (Football, Swim & Dive)",
          "Senior Associate AD - Event & Facility Operations (Football)", "Assistant AD - Equipment Operations (Football)",
          "Football Administrator", "Director of Football Operations", "Assistant Director of Athletic Communications (Football)",
          "Offensive Coordinator / Football Sport Administrator Liaison Coach", "Director of Athletics"]
    errors = [f"should be football administrator: {t}" for t in yes if not A.football_admin_title(t)]
    errors += [f"should not be football administrator: {t}" for t in no if A.football_admin_title(t)]
    # an AD whose own title lists football among the sports the AD oversees
    if not A.oversees_football_in_list("Director of Athletics & Recreation (Football, M/W Basketball, Wrestling)"):
        errors.append("AD title with a sport list naming football")
    if A.oversees_football_in_list("Associate Athletics Director for Communications (Media Contact for FB, WTEN)"):
        errors.append("a media contact list is not oversight")
    return errors


def test_bio_states_football_admin():
    errors = []
    if not A.bio_states_football_admin("Lee serves as the sport administrator for football and baseball."):
        errors.append("stated sport administrator for football")
    if A.bio_states_football_admin("Lee played football at Rowan and coached baseball."):
        errors.append("playing football is not administration")
    return errors


DIRECTORY = """
<table class="sidearm-table"><thead><tr>
 <th id="col-fullname"><span>Staff Photo</span></th><th id="col-staff_title"><span>Staff Photo</span></th>
 <th id="col-staff_email"><span>Staff Photo</span></th></tr></thead>
<tbody>
 <tr><th colspan="3">Administration</th></tr>
 <tr><td><a href="/staff-directory/pat-doe/12">Pat Doe</a></td><td>Director of Athletics</td><td>x@y.edu</td></tr>
 <tr><td><a href="/staff-directory/sam-roe/13">Sam Roe</a></td><td>Deputy AD (Football)</td><td></td></tr>
 <tr><td><a href="/staff-directory/full-bio/14">Full Bio for Pat Doe</a></td><td>Director of Athletics</td><td></td></tr>
 <tr><td>Kim Poe</td><td>Executive Assistant to the Director of Athletics</td><td></td></tr>
</tbody></table>
"""


def test_parse_directory():
    errors = []
    es = A.parse_directory(DIRECTORY, "https://example.edu/staff-directory")
    names = [e["name"] for e in es]
    if "Pat Doe" not in names or "Sam Roe" not in names:
        errors.append(f"names from a table with 'Staff Photo' headers: {names}")
    if any("Full Bio" in n for n in names):
        errors.append("a 'Full Bio for' link is not a person")
    ads = A.pick_ads(es)
    if [a["name"] for a in ads] != ["Pat Doe"]:
        errors.append(f"pick_ads: {[a['name'] for a in ads]}")
    pat = next((e for e in es if e["name"] == "Pat Doe"), {})
    if pat.get("url") != "https://example.edu/staff-directory/pat-doe/12":
        errors.append(f"bio URL resolved against the page: {pat.get('url')}")
    row = {"programId": "x", "athleticDirectors": [], "footballAdministrators": [], "topAdministrators": []}
    A.classify_entries(row, es)
    if [f["name"] for f in row["footballAdministrators"]] != ["Sam Roe"]:
        errors.append(f"football administrator from the directory title: {row['footballAdministrators']}")
    return errors


WMT_DIRECTORY = """<table>
<tr><th>Name</th><th>Title</th><th>Phone</th><th>Email</th></tr>
<tr><td class="staff-directory-table-cell staff-directory-table-department__title">Administration</td></tr>
<tr><td class="staff-directory-table-cell staff-directory-table-member-position__photo"></td>
 <td class="staff-directory-table-cell staff-directory-table-member-position__name"><a href="/staff/pat-doe">Pat Doe ʼ93</a></td>
 <td class="staff-directory-table-cell staff-directory-table-member-position__position">Vice President for Intercollegiate Athletics</td>
 <td class="staff-directory-table-cell staff-directory-table-member-position__phone">(555) 555-5555</td>
 <td class="staff-directory-table-cell staff-directory-table-member-position__email">pd@example.edu</td></tr>
<tr><td class="staff-directory-table-cell staff-directory-table-member-position__photo"></td>
 <td class="staff-directory-table-cell staff-directory-table-member-position__name"><a href="/staff/sam-roe">Sam Roe</a></td>
 <td class="staff-directory-table-cell staff-directory-table-member-position__position">Deputy Athletics Director</td>
 <td></td><td></td></tr>
</table>"""


def test_parse_directory_photo_cell_and_class_year():
    es = A.parse_directory(WMT_DIRECTORY, "https://example.edu/staff-directory")
    got = [(e["name"], e["title"], e["section"]) for e in es]
    want = [("Pat Doe", "Vice President for Intercollegiate Athletics", "Administration"),
            ("Sam Roe", "Deputy Athletics Director", "Administration")]
    errors = [] if got == want else [f"photo-cell rows read by cell class, class year dropped: {got}"]
    if [a["name"] for a in A.pick_ads(es)] != ["Pat Doe"]:
        errors.append("the VP for intercollegiate athletics is the AD")
    if A.tidy_name("Pete Smith '93") != "Pete Smith" or A.tidy_name("Pete Smith") != "Pete Smith":
        errors.append("class year suffix")
    return errors


def test_payroll():
    rows = [{"programId": "ncaa-1", "athleticDirectors": [{"name": "Patricia Doe", "title": "Director of Athletics"}]}]
    obs = {"ncaa-1": [
        {"name": "DOE, PATRICIA A", "title": "DIRECTOR OF ATHLETICS", "year": 2024, "source_id": "s", "source_url": "u"},
        {"name": "DOE, PATRICIA A", "title": "ASSOC ATHLETIC DIRECTOR", "year": 2019, "source_id": "s", "source_url": "u"},
        {"name": "DOE, PATRICK", "title": "DIRECTOR OF ATHLETICS", "year": 2023, "source_id": "s", "source_url": "u"},
    ]}
    A.payroll_corroboration(rows, obs)
    got = [p["year"] for p in rows[0]["athleticDirectors"][0].get("payroll") or []]
    return [] if got == [2024] else [f"payroll rows: {got}"]


# ---------------------------------------------------------------- ad_merge
def person(pid, name, org, role="head_coach", title="Head Coach", url=None):
    first, last = name.split(" ", 1)
    return {"id": pid, "slug": pid[2:], "fullName": name, "firstName": first, "lastName": last, "currentOrgId": org,
            "currentTitle": title, "roleGroup": role, "unit": None, "almaMater": None, "hometown": None, "about": None,
            "bioExcerpt": None, "bioQuality": "none", "sourceUrl": url, "claimed": False, "isDemo": False}


def tenure(pid, org, role, group, start, end=None, current=False, sport="football"):
    return {"personId": pid, "orgId": org, "role": role, "roleGroup": group, "unit": None, "sport": sport,
            "startYear": start, "endYear": end, "isCurrent": current, "asPlayer": False, "yearsExplicit": True,
            "evidence": role, "sourceUrl": None, "verified": False, "sortOrder": 0, "sources": [{"type": "bio", "url": "b"}]}


def org(oid, name):
    return {"id": oid, "slug": name.lower(), "name": name, "shortName": name, "nickname": None, "kind": "college",
            "level": "NCAA D-III", "conference": None, "conferenceAbbr": None, "state": None, "athleticsUrl": None,
            "ncaaOrgId": None, "inRegistry": True}


def fixture(tmp: Path, extracts: list[dict] | None = None, ad_title: str = "Director of Athletics",
            ad_name: str = "Pat Doe", ad_url: str = "https://r.edu/staff-directory/pat-doe/1") -> tuple[Path, Path, Path]:
    data = tmp / "data"
    data.mkdir()
    people = [
        person("p-chris-hale", "Chris Hale", "ncaa-1"),  # head coach at Rowan since 2019
        person("p-jo-park", "Jo Park", "ncaa-1", "support", "Sports Information", url="https://r.edu/staff-directory/jo-park/9"),
        person("p-pat-doe-x", "Pat Doe", "ncaa-2", "position_coach", "Linebackers"),  # same name, other school
    ]
    tenures = [tenure("p-chris-hale", "ncaa-1", "Head Coach", "head_coach", 2019, current=True),
               tenure("p-jo-park", "ncaa-1", "Sports Information", "support", 2020, current=True),
               tenure("p-pat-doe-x", "ncaa-2", "Linebackers", "position_coach", 2022, current=True)]
    (data / "people.json").write_text(json.dumps(people))
    (data / "tenures.json").write_text(json.dumps(tenures))
    (data / "tree_edges.json").write_text("[]")
    (data / "organizations.json").write_text(json.dumps([org("ncaa-1", "Rowan"), org("ncaa-2", "Hobart")]))
    ad = [{"programId": "ncaa-1", "program": "Rowan", "level": "NCAA D-III", "status": "ok",
           "directoryUrl": "https://r.edu/staff-directory", "tried": [],
           "athleticDirectors": [{"name": ad_name, "title": ad_title, "url": ad_url,
                                  "source": "staff_directory", "basis": "ad_title"}],
           "footballAdministrators": [{"name": "Jo Park", "title": "Senior Associate AD (Football)",
                                       "url": "https://r.edu/staff-directory/jo-park/9", "statedBy": "directory_title",
                                       "evidence": "Senior Associate AD (Football)"}],
           "topAdministrators": []}]
    ad_file = tmp / "athletic_directors.json"
    ad_file.write_text(json.dumps(ad))
    ex = tmp / "extracts_ad"
    ex.mkdir()
    if extracts:
        (ex / "ncaa-1.json").write_text(json.dumps(extracts))
    return data, ad_file, ex


def load(data: Path, name: str):
    return json.loads((data / f"{name}.json").read_text())


def test_merge_linking():
    errors = []
    with tempfile.TemporaryDirectory() as d:
        data, ad_file, ex = fixture(Path(d))
        M.merge(data, ad_file, ex)
        people = {p["id"]: p for p in load(data, "people")}
        admins = load(data, "program_admins")
        ad = next((a for a in admins if a["kind"] == "athletic_director"), None)
        if not ad or ad["personId"] == "p-pat-doe-x":
            errors.append("a same-name coach at another school must not become the AD")
        elif people[ad["personId"]]["roleGroup"] != "administration" or people[ad["personId"]].get("addedBy") != M.TAG:
            errors.append(f"new AD person: {people[ad['personId']]}")
        fsa = next((a for a in admins if a["kind"] == "football_administrator"), None)
        if not fsa or fsa["personId"] != "p-jo-park" or not fsa["linkedToExistingPerson"]:
            errors.append(f"football administrator linked by bio URL: {fsa}")
        if people["p-jo-park"]["roleGroup"] != "support" or people["p-jo-park"]["currentTitle"] != "Sports Information":
            errors.append("a linked person keeps the coaching record's role group and title")
        t = [t for t in load(data, "tenures") if t.get("addedBy") == M.TAG and t["roleGroup"] == "administration"]
        if {x["sport"] for x in t} != {"athletics"} or any(x["startYear"] is not None for x in t):
            errors.append(f"directory tenures: sport athletics, no start year without a bio: {t}")
        if any(t2["sources"][0]["type"] != "staff_directory" for t2 in t):
            errors.append("directory tenures cite the staff directory")
    return errors


def test_merge_edges_and_rerun():
    errors = []
    extract = [{"name": "Pat Doe", "program_id": "ncaa-1", "current_title": "Director of Athletics",
                "bio_url": "https://r.edu/staff-directory/pat-doe/1", "bio_quality": "full", "alma_mater": None,
                "stints": [
                    {"org": "Rowan", "level": "NCAA D-III", "role": "Director of Athletics", "sport": "athletics administration",
                     "start_year": 2017, "end_year": None, "as_player": False, "years_explicit": True, "evidence": "named AD in 2017"},
                    {"org": "Hobart", "level": "NCAA D-III", "role": "Associate Athletic Director", "sport": "athletics administration",
                     "start_year": 2012, "end_year": 2016, "as_player": False, "years_explicit": True, "evidence": "associate AD"},
                ]}]
    with tempfile.TemporaryDirectory() as d:
        data, ad_file, ex = fixture(Path(d), extract)
        first = M.merge(data, ad_file, ex)
        edges = [e for e in load(data, "tree_edges") if e.get("context") == "administration"]
        hired = [e for e in edges if e["kind"] == "hired_by"]
        if len(hired) != 1 or hired[0]["menteeId"] != "p-chris-hale" or hired[0]["basis"] != "inferred_from_dates":
            errors.append(f"hired_by: AD since 2017, head coach since 2019: {hired}")
        if any(e["kind"] == "worked_alongside" and e["menteeId"] == "p-chris-hale" and e["mentorId"] == hired[0]["mentorId"] for e in edges):
            errors.append("hired_by replaces worked_alongside for the pair")
        ten = load(data, "tenures")
        cur = next(t for t in ten if t.get("addedBy") == M.TAG and t["role"] == "Director of Athletics")
        if cur["startYear"] != 2017 or not cur["verified"] or not any(s["type"] == "bio" for s in cur["sources"]):
            errors.append(f"the extract dates the current AD job: {cur}")
        hob = [t for t in ten if t.get("addedBy") == M.TAG and t["orgId"] == "ncaa-2"]
        if len(hob) != 1 or hob[0]["roleGroup"] != "administration" or hob[0]["isCurrent"]:
            errors.append(f"earlier admin stint: {hob}")
        # Hobart associate AD 2012-16 never overlaps the Hobart coach (2022-): no edge there
        if any(e["orgId"] == "ncaa-2" for e in edges):
            errors.append("no edge without overlapping seasons")
        # rerun on its own output: same result
        before = {n: load(data, n) for n in ("people", "tenures", "tree_edges", "program_admins")}
        second = M.merge(data, ad_file, ex)
        after = {n: load(data, n) for n in ("people", "tenures", "tree_edges", "program_admins")}
        if before != after or first != second:
            errors.append("a second merge changes the output")
    with tempfile.TemporaryDirectory() as d:
        # a head coach who started before the AD did: worked alongside, not hired by
        extract[0]["stints"][0]["start_year"] = 2021
        data, ad_file, ex = fixture(Path(d), extract)
        M.merge(data, ad_file, ex)
        edges = [e for e in load(data, "tree_edges") if e.get("context") == "administration" and e["menteeId"] == "p-chris-hale"
                 and e["mentorId"] != "p-jo-park"]
        if [e["kind"] for e in edges] != ["worked_alongside"] or edges[0]["startYear"] != 2021:
            errors.append(f"AD from 2021, head coach from 2019: {edges}")
    return errors


def test_is_admin_role():
    yes = [("Deputy Athletic Director", None), ("Senior Associate AD for Compliance", None), ("Director of Athletics", None),
           ("Director of Compliance", "athletics administration")]
    yes += [("Director of Athletic Development", None), ("Development Officer", None)]
    no = [("Head Football Coach", "football"), ("Defensive Coordinator", "football"), ("Assistant Coach", "athletics administration"),
          ("Pro staff skill development trainer", "basketball"), ("Player Development Coach", "football")]
    errors = [f"admin: {r}" for r, s in yes if not M.is_admin_role(r, s)]
    errors += [f"not admin: {r}" for r, s in no if M.is_admin_role(r, s)]
    return errors


def test_stated_ad_start():
    names = ["Rowan", "Rowan University", "Profs"]
    cases = [
        ("Pat Doe was named Director of Athletics at Rowan University on July 1, 2019.", (2019, True)),
        ("Pat Doe\nwas named Rowan University's director of athletics in the Spring of 2025 and began in June.", (2025, True)),
        ("Doe has served as Rowan's Director of Athletics since May of 2016.", (2016, True)),
        ("Pat Doe enters a 10th year as Director of Athletics in 2026-27.", (2017, False)),
        ("Before Rowan, Doe was named athletic director at Ripon College in 2015.", None),  # another school
        ("Pat Doe was named Associate Director of Athletics in 2012.", None),  # not the head of athletics
        ("Doe was named NJAC Athletic Director of the Year in 2021.", None),  # an award
        ("Lee Roe, who was named Director of Athletics in 1990, retired.", None),  # someone else
    ]
    errors = []
    for text, want in cases:
        got = M.stated_ad_start("X\n---\n" + text, names, "Pat Doe", season=2026)
        if (got[:2] if got else None) != want:
            errors.append(f"{text!r}: {got}")
    return errors


def test_stated_hires():
    text = ("X\n---\nPat Doe hired Chris Hale as Rowan's head football coach in December 2018. "
            "Lee Poe was named head football coach in 2010. Doe also oversaw the hire of Head Football Coach Sam Roe.")
    got = [n for n, _ in M.stated_hires(text, "Pat Doe")]
    return [] if got == ["Chris Hale", "Sam Roe"] else [f"stated hires: {got}"]


def stint(org, role, start, end=None, sport="football", player=False, evidence=None):
    return {"org": org, "level": "NCAA D-III", "role": role, "sport": sport, "start_year": start, "end_year": end,
            "as_player": player, "years_explicit": start is not None, "evidence": evidence or f"{role} {start or ''}".strip()}


def ad_extract(stints, name="Pat Doe", url="https://r.edu/staff-directory/pat-doe/1", title="Director of Athletics"):
    return [{"name": name, "program_id": "ncaa-1", "current_title": title, "bio_url": url, "bio_quality": "full",
             "alma_mater": None, "stints": stints}]


def invariant_errors(data: Path) -> list[str]:
    """The check_dataset invariants this merge used to break, on the merged fixture."""
    import re
    errors = []
    people, ten = load(data, "people"), load(data, "tenures")
    for p in people:
        cs = [t for t in ten if t["personId"] == p["id"] and t["isCurrent"]
              and (p["roleGroup"] == "administration" or t["roleGroup"] != "administration")]
        if len(cs) != 1:
            errors.append(f"one current stint: {p['id']} has {[(t['role'], t['orgId']) for t in cs]}")
    for t in ten:
        if t.get("sport", "football") != "football" and t["roleGroup"] not in ("other", "player", "administration"):
            errors.append(f"non-football stint with a football role group: {t['role']} ({t['sport']}) {t['roleGroup']}")
        if t["roleGroup"] == "administration":
            continue
        if re.search(r"\b(19|20)\d{2}\b", t["role"]) or ";" in t["role"] or re.search(r"[/|]\s*coach\.?\s*$", t["role"], re.I):
            errors.append(f"role not cleaned: {t['role']!r}")
    return errors


def test_history_normalised_like_coach_extracts():
    errors = []
    ex = ad_extract([
        stint("Rowan", "Director of Athletics", 2017, sport="athletics administration"),
        stint("Rowan", "equipment room", 2005, sport="athletics administration", evidence="Doe started in 2005 in the equipment room."),
        stint("Rowan", "Head Men's Basketball Coach", 2018, sport="basketball"),
        stint("Hobart", "assistant football coach; offensive coordinator", 2008, 2010),
        stint("Hobart", "player, men's basketball (team captain 2005-2006)", 2003, 2006, sport="basketball", player=True),
        stint("Hobart", "player/coach", 2007, 2007, player=True),
    ])
    with tempfile.TemporaryDirectory() as d:
        data, ad_file, exd = fixture(Path(d), ex)
        M.merge(data, ad_file, exd)
        errors += invariant_errors(data)
        ten = [t for t in load(data, "tenures") if t.get("addedBy") == M.TAG]
        ad = next(t for t in ten if t["role"] == "Director of Athletics")
        if ad["startYear"] != 2017 or not ad["isCurrent"]:
            errors.append(f"the AD job starts 2017, not with the 2005 equipment-room job: {ad}")
        eq = next((t for t in ten if t["role"].lower() == "equipment room"), None)
        if not eq or eq["isCurrent"] or eq["endYear"] is not None or eq["roleGroup"] != "administration":
            errors.append(f"an earlier job at the school is not current and its end stays unknown: {eq}")
        bb = next((t for t in ten if "Basketball Coach" in t["role"] and not t["asPlayer"]), None)
        if not bb or bb["roleGroup"] != "other" or bb["isCurrent"] or bb["endYear"] is not None:
            errors.append(f"basketball coaching: roleGroup other, not current, not named by the title: {bb}")
        oc = next((t for t in ten if t["orgId"] == "ncaa-2" and not t["asPlayer"]), None)
        if not oc or oc["role"] != "Assistant football coach / offensive coordinator" or oc["roleGroup"] != "coordinator":
            errors.append(f"';'-joined role cleaned and classified as resolve does: {oc}")
        if any(k.startswith("_") for t in ten for k in t):
            errors.append("resolve's private keys are not written")
        # no coaching edge from an old open-ended coaching stint (it is not the AD's current job)
        if any(e.get("addedBy") == M.TAG for e in load(data, "tree_edges")):
            errors.append("no coaching edge for an AD's no-longer-held coaching stint")
    return errors


def test_concurrent_role_named_by_title():
    errors = []
    ex = ad_extract([
        stint("Rowan", "Director of Athletics", 2016, sport="athletics administration"),
        stint("Rowan", "head coach", 2010, sport="baseball"),
        stint("Rowan", "Assistant Athletics Director", 2012, sport="athletics administration"),
        stint("Rowan", "head coach", 2014, sport="softball"),
    ], title="Director of Athletics/Head Baseball Coach")
    with tempfile.TemporaryDirectory() as d:
        data, ad_file, exd = fixture(Path(d), ex, ad_title="Director of Athletics/Head Baseball Coach")
        M.merge(data, ad_file, exd)
        errors += invariant_errors(data)
        ten = [t for t in load(data, "tenures") if t.get("addedBy") == M.TAG]
        cur = [t for t in ten if t["isCurrent"] and t["personId"] != "p-jo-park"]
        if [t["role"] for t in cur] != ["Director of Athletics/Head Baseball Coach"]:
            errors.append(f"the AD job is the one current stint: {[t['role'] for t in cur]}")
        base = next(t for t in ten if t["sport"] == "baseball")
        if base["endYear"] != M.CURRENT_SEASON or base["isCurrent"]:
            errors.append(f"the baseball job the title names is a concurrent role to {M.CURRENT_SEASON}: {base}")
        soft = next(t for t in ten if t["sport"] == "softball")
        if soft["endYear"] is not None:
            errors.append(f"softball is not named by the title: end unknown: {soft}")
        asst = next(t for t in ten if t["role"] == "Assistant Athletics Director")
        if asst["endYear"] is not None:
            errors.append(f"'Assistant Athletics Director' is not named by 'Director of Athletics': {asst}")
    return errors


def test_linked_coach_keeps_one_current_stint():
    errors = []
    # the Rowan head coach is also listed as AD; the AD bio repeats the head coaching job, undated
    ex = ad_extract([stint("Rowan", "Head Football Coach", None), stint("Rowan", "Director of Athletics", 2023, sport="athletics administration"),
                     stint("Hobart", "Defensive Coordinator", 2015, 2018)],
                    name="Chris Hale", url="https://r.edu/staff-directory/chris-hale/2", title="Director of Athletics/Head Football Coach")
    with tempfile.TemporaryDirectory() as d:
        data, ad_file, exd = fixture(Path(d), ex, ad_title="Director of Athletics/Head Football Coach", ad_name="Chris Hale",
                                     ad_url="https://r.edu/staff-directory/chris-hale/2")
        M.merge(data, ad_file, exd)
        errors += invariant_errors(data)
        mine = [t for t in load(data, "tenures") if t["personId"] == "p-chris-hale"]
        if sum(t["roleGroup"] == "head_coach" and t["orgId"] == "ncaa-1" for t in mine) != 1:
            errors.append(f"the AD bio's head coaching job is already on record: {[(t['role'], t['startYear']) for t in mine]}")
        if not any(t["orgId"] == "ncaa-2" and t["roleGroup"] == "coordinator" and not t["isCurrent"] for t in mine):
            errors.append("a job the coach's record lacks is added from the AD bio")
    return errors


def test_hired_by_gate_uses_check_title_test():
    import check_dataset as CD
    errors = []
    for t in ("Director of Athletics", "Vice President and Director of Athletics", "Athletic Director/Head Baseball Coach",
              "VP for Athletics and Recreation", "VP of Athletics", "Vice President/Intercollegiate Athletics",
              "VP for Intercollegiate Athletics", "Senior VP/Athletics"):
        if not M.ad_titled(t):
            errors.append(f"AD-titled: {t}")
    for t in ("Associate Athletic Director", "Executive Director of Facilities", "Associate VP for Athletics",
              "Assistant VP of Athletics", "Deputy VP for Athletics", "Asst. VP Athletics", "VP for Student Affairs"):
        if M.ad_titled(t):
            errors.append(f"not AD-titled for the gate: {t}")
    # the invariant's own coarse test: VP forms of the head of athletics, not associate/assistant/deputy VPs
    for t in ("VP of Athletics", "VP for Athletics and Recreation", "VP/Intercollegiate Athletics", "Interim VP for Athletics"):
        if not CD.AD_TITLE.search(t):
            errors.append(f"check AD_TITLE accepts: {t}")
    for t in ("Associate VP for Athletics", "Assistant VP of Athletics", "Deputy VP for Athletics", "Assoc. VP Athletics",
              "VP for Student Affairs", "MVP Athletics Award"):
        if CD.AD_TITLE.search(t):
            errors.append(f"check AD_TITLE rejects: {t}")
    if any(M.ad_titled(t) and not CD.AD_TITLE.search(t) for t in AD_TITLES + NOT_AD_TITLES):
        errors.append("the gate never accepts a title the invariant rejects")
    # an AD titled 'VP for Athletics' since 2017, head coach since 2019: the hire is inferred from dates
    ex = ad_extract([stint("Rowan", "Athletic director", 2017, sport="athletics administration")], title="VP for Athletics")
    with tempfile.TemporaryDirectory() as d:
        data, ad_file, exd = fixture(Path(d), ex, ad_title="VP for Athletics")
        M.merge(data, ad_file, exd)
        edges = [e for e in load(data, "tree_edges") if e.get("context") == "administration" and e["menteeId"] == "p-chris-hale"
                 and e["mentorId"] != "p-jo-park"]
        if [e["kind"] for e in edges] != ["hired_by"]:
            errors.append(f"a 'VP for Athletics' AD gets an inferred hired_by: {edges}")
    return errors


TESTS = [test_stated_hires, test_stated_ad_start, test_ad_titles, test_football_admin_titles, test_bio_states_football_admin, test_parse_directory, test_parse_directory_photo_cell_and_class_year, test_payroll,
         test_merge_linking, test_merge_edges_and_rerun, test_is_admin_role, test_history_normalised_like_coach_extracts,
         test_concurrent_role_named_by_title, test_linked_coach_keeps_one_current_stint, test_hired_by_gate_uses_check_title_test]


def test_all():
    for t in TESTS:
        assert not t(), t.__name__


def main() -> int:
    failed = 0
    for t in TESTS:
        try:
            errors = t()
        except Exception:  # noqa: BLE001 - report and keep going
            errors = [traceback.format_exc()]
        print(f"{'ok  ' if not errors else 'FAIL'} {t.__name__}")
        for e in errors:
            print(f"     {e}")
        failed += bool(errors)
    print(f"{len(TESTS) - failed}/{len(TESTS)} test groups pass")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
