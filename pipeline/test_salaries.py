"""Unit tests for pipeline/salaries.py: employer matching, title filtering and row normalisation.

Run: python3 -I pipeline/test_salaries.py
No network access: every test runs on fixtures or on pipeline/work/registry.json when it exists.
"""
import json
import sys
import tempfile
import traceback
import zipfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import salaries as S  # noqa: E402

REG = [
    {"id": "ncaa-257", "name": "University of Georgia", "short_name": "Georgia", "state": "GA", "private": False},
    {"id": "ncaa-254", "name": "Georgia State University", "short_name": "Georgia State", "state": "GA", "private": False},
    {"id": "ncaa-253", "name": "Georgia Southern University", "short_name": "Georgia Southern", "state": "GA", "private": False},
    {"id": "ncaa-255", "name": "Georgia Institute of Technology", "short_name": "Georgia Tech", "state": "GA", "private": False},
    {"id": "ncaa-13", "name": "Albany State University (Georgia)", "short_name": "Albany State (GA)", "state": "GA", "private": False},
    {"id": "ncaa-400", "name": "University of Massachusetts, Amherst", "short_name": "UMass", "state": "MA", "private": False},
    {"id": "ncaa-656", "name": "University of Massachusetts, Dartmouth", "short_name": "UMass Dartmouth", "state": "MA", "private": False},
    {"id": "ncaa-76", "name": "Bridgewater State University", "short_name": "Bridgewater State", "state": "MA", "private": False},
    {"id": "ncaa-127", "name": "Central Connecticut State University", "short_name": "Central Conn. St.", "state": "CT", "private": False},
    {"id": "ncaa-658", "name": "Southern Connecticut State University", "short_name": "Southern Conn. St.", "state": "CT", "private": False},
    {"id": "ncaa-164", "name": "University of Connecticut", "short_name": "UConn", "state": "CT", "private": False},
    {"id": "ncaa-312", "name": "University of Iowa", "short_name": "Iowa", "state": "IA", "private": False},
    {"id": "ncaa-311", "name": "Iowa State University", "short_name": "Iowa State", "state": "IA", "private": False},
    {"id": "ncaa-463", "name": "University of Nebraska-Lincoln", "short_name": "Nebraska", "state": "NE", "private": False},
    {"id": "ncaa-1156", "name": "University of Nebraska at Kearney", "short_name": "Nebraska Kearney", "state": "NE", "private": False},
    {"id": "ncaa-518", "name": "The Ohio State University", "short_name": "Ohio St.", "state": "OH", "private": False},
    {"id": "ncaa-207", "name": "Eastern Washington University", "short_name": "Eastern Wash.", "state": "WA", "private": False},
    {"id": "ncaa-x-private", "name": "Mercer University", "short_name": "Mercer", "state": "GA", "private": True},
]


def matcher():
    return S.EmployerMatcher(REG)


def test_exact_names_match_case_and_punctuation_insensitively():
    m = matcher()
    assert m.match("UNIVERSITY OF GEORGIA", "GA") == "ncaa-257"
    assert m.match("GEORGIA STATE UNIVERSITY", "GA") == "ncaa-254"
    assert m.match("GEORGIA SOUTHERN UNIVERSITY", "GA") == "ncaa-253"
    assert m.match("GEORGIA INSTITUTE OF TECHNOLOGY", "GA") == "ncaa-255"
    assert m.match("University of Massachusetts Amherst", "MA") == "ncaa-400"
    assert m.match("IOWA STATE UNIVERSITY", "IA") == "ncaa-311"
    assert m.match("UNIVERSITY OF IOWA", "IA") == "ncaa-312"
    assert m.match("Eastern Washington University", "WA") == "ncaa-207"


def test_parenthetical_qualifiers_and_agency_codes():
    m = matcher()
    assert m.match("ALBANY STATE UNIVERSITY", "GA") == "ncaa-13"
    assert m.match("BRIDGEWATER STATE UNIVERSITY (BSC)", "MA") == "ncaa-76"
    assert m.match("BRIDGEWATER STATE COLLEGE (BSC)", "MA") == "ncaa-76"  # alias for the pre-2010 name


def test_aliases():
    m = matcher()
    assert m.match("U Mass Amherst", "MA") == "ncaa-400"
    assert m.match("U Mass Dartmouth", "MA") == "ncaa-656"
    assert m.match("CSU - Central", "CT") == "ncaa-127"
    assert m.match("Southern CSU", "CT") == "ncaa-658"
    assert m.match("UNL", "NE") == "ncaa-463"
    assert m.match("UNK", "NE") == "ncaa-1156"
    assert m.match("The Ohio State University", "OH") == "ncaa-518"


def test_no_false_positives():
    m = matcher()
    assert m.match("GEORGIA COLLEGE & STATE UNIVERSITY", "GA") is None
    assert m.match("GEORGIA SOUTHWESTERN STATE UNIVERSITY", "GA") is None
    assert m.match("U Mass Boston", "MA") is None
    assert m.match("U Mass Lowell", "MA") is None
    assert m.match("UNIVERSITY OF NORTHERN IOWA", "IA") is None  # not in this fixture registry
    assert m.match("Eastern CSU", "CT") is None
    assert m.match("UNO", "NE") is None
    assert m.match("Connecticut State Universities", "CT") is None  # system agency: campus unknown
    assert m.match("", "GA") is None and m.match(None, "GA") is None


def test_state_scoped_and_private_excluded():
    m = matcher()
    assert m.match("University of Georgia", "FL") is None
    assert m.match("Mercer University", "GA") is None  # private schools never match payroll employers


def test_alias_to_private_or_missing_id_is_ignored():
    m = S.EmployerMatcher(REG, aliases={"GA": {"Mercer": "ncaa-x-private", "Ghost U": "ncaa-missing"}})
    assert m.match("Mercer", "GA") is None
    assert m.match("Ghost U", "GA") is None


def test_ambiguous_normalised_names_do_not_match():
    reg = [{"id": "a", "name": "Union College", "state": "KY", "private": False},
           {"id": "b", "name": "Union College", "state": "KY", "private": False}]
    assert S.EmployerMatcher(reg, aliases={}).match("UNION COLLEGE", "KY") is None


def test_ct_campus_from_system_agency():
    assert S.ct_employer("Connecticut State Universities", None, "CSU84000") == "Central CSU"
    assert S.ct_employer("Connecticut Board of Regents", "Southern CSU", "BOR85000") == "Southern CSU"
    assert S.ct_employer("Connecticut Board of Regents", None, "BOR85500") == "Eastern CSU"
    assert S.ct_employer("University of Connecticut", "Athletics MI Football", "UCO1") == "University of Connecticut"
    m = matcher()
    assert m.match(S.ct_employer("Connecticut State Universities", None, "CSU84000"), "CT") == "ncaa-127"


def test_real_registry_matches_payroll_spellings():
    if not S.REGISTRY.exists():
        print("  (skipped: no pipeline/work/registry.json)")
        return
    m = S.EmployerMatcher(json.loads(S.REGISTRY.read_text()))
    cases = {
        ("UNIVERSITY OF GEORGIA", "GA"): "ncaa-257",
        ("KENNESAW STATE UNIVERSITY", "GA"): "ncaa-1157",
        ("UNIVERSITY OF WEST GEORGIA", "GA"): "ncaa-766",
        ("GEORGIA MILITARY COLLEGE", "GA"): "juco-georgia-military",
        ("UNIVERSITY OF NORTHERN IOWA", "IA"): "ncaa-504",
        ("University of Connecticut", "CT"): "ncaa-164",
        ("CSU - Western", "CT"): "ncaa-770",
        ("WORCESTER STATE UNIVERSITY (WOR)", "MA"): "ncaa-809",
        ("MASSACHUSETTS MARITIME ACADEMY (MMA)", "MA"): "ncaa-399",
        ("U Mass Amherst", "MA"): "ncaa-400",
        ("Central Washington University", "WA"): "ncaa-1010",
        ("University of Washington", "WA"): "ncaa-756",
        ("Washington State University", "WA"): "ncaa-754",
        ("UNL", "NE"): "ncaa-463",
        ("The Ohio State University", "OH"): "ncaa-518",
    }
    for (emp, st), want in cases.items():
        got = m.match(emp, st)
        assert got == want, (emp, st, got, want)
    for emp, st in [("COLUMBUS STATE UNIVERSITY", "GA"), ("U Mass Lowell", "MA"), ("AUGUSTA UNIVERSITY", "GA"),
                    ("The Evergreen State College", "WA"), ("IOWA SCHOOL FOR THE DEAF", "IA")]:
        assert m.match(emp, st) is None, emp


def test_athletic_titles():
    yes = ["HEAD COACH", "Asst Coach (Specialist IA)", "SUCoach2", "CCAstCoachMa", "ASST FOOTBALL COACH",
           "ASST STRGTH COACH", "Director of Athletics", "ATHLETIC COACH", "GRADUATE STUDENT COACH",
           "Assistant Coach - Football", "Strength and Conditioning Coach", "ASSOC HEAD COACH OFFEN"]
    no = ["LIFE COACH", "Academic Success Coach", "LITERACY COACH", "Instructional Coach", "Career Coach",
          "PROFESSOR", "CUSTODIAL ASSISTANT", "Bus Coach Operator", "Apprenticeship Coach - CEI",
          "Student Athl Fac Monitor Asst", "Fitness Coach", "", None]
    for t in yes:
        assert S.athletic_title(t), t
    for t in no:
        assert not S.athletic_title(t), t
    # any title in a football department counts; an athletics department alone does not
    assert S.athletic_title("Director of Player Personnel", "Athletics | Football")
    assert not S.athletic_title("Ticket Office Manager", "Athletics | Ticket Office")


def test_placeholder_names():
    assert S.PLACEHOLDER_NAME.search("Undisclosed Undisclosed Undisclosed")
    assert S.PLACEHOLDER_NAME.search("REDACTED")
    assert not S.PLACEHOLDER_NAME.search("Pat Ruley")


def test_xlsx_header_must_match_a_cell_exactly():
    import openpyxl
    with tempfile.TemporaryDirectory() as d:
        p = Path(d) / "ne.xlsx"
        wb = openpyxl.Workbook()
        ws = wb.active
        ws.append(["University of Nebraska\nBudgeted Employees\nFY 2026 - 2027"])
        ws.append([])
        ws.append(["Employee", "Position", "Campus", "Department", "Budgeted \nAnnual\nSalary"])
        ws.append(["Doe, John A", "Assistant Coach-Football", "UNL", "Athletics", 250000])
        wb.save(p)
        rows = list(S._xlsx_rows(p, "Employee"))
    assert rows == [{"Employee": "Doe, John A", "Position": "Assistant Coach-Football", "Campus": "UNL",
                     "Department": "Athletics", "Budgeted  Annual Salary": 250000}], rows


def test_football_flag():
    assert S.football_related("ASST FOOTBALL COACH")
    assert S.football_related("Head Coach (Specialist IVA)", "Athletics MI Football")
    assert S.football_related("Asst Coach FB")
    assert not S.football_related("HEAD COACH", "Athletics WI Soccer")
    assert not S.football_related("Head Coach - Flag Football", "Athletics")
    assert not S.football_related("W Flag Football Coach & Asst Athl Oper")
    assert S.other_sport("Head Flag Football Coach") and not S.other_sport("Asst Football Coach")


def test_display_name():
    assert S.display_name("BLEDSOE,DAPHNE L") == "Daphne L Bledsoe"
    assert S.display_name("Adams, Alison R") == "Alison R Adams"
    assert S.display_name("AARON M ILVESS") == "Aaron M Ilvess"
    assert S.display_name("MCDONALD,RYAN") == "Ryan McDonald"
    assert S.display_name("O'BRIEN,PAT") == "Pat O'Brien"
    assert S.display_name("SMITH-JONES,KIM") == "Kim Smith-Jones"
    assert S.display_name("JONES,ROBERT III") == "Robert III Jones"
    assert S.display_name("Pat Ruley") == "Pat Ruley"
    assert S.display_name(None) == ""
    assert S.display_name("T.D. PRUITT") == "T.D. Pruitt"
    assert S.display_name("Sudho\ufb00, Corey Robert") == "Corey Robert Sudhoff"


def test_money_and_year_parsing():
    assert S.money("'79469.22'") == 79469.22
    assert S.money("$108,388.80 YR") == 108388.8
    assert S.money("$21.87 HR") == 21.87
    assert S.money("") is None and S.money(None) is None and S.money("n/a") is None
    assert S.money(1000) == 1000.0
    assert S.to_int("'2023'") == 2023
    assert S.to_int("2026-07-10") == 2026
    assert S.to_int(None) is None


def test_ga_parser_on_fixture():
    text = ('NAME,TITLE,SALARY,TRAVEL,ORGANIZATION,FISCAL_YEAR\n'
            '"SMART,KIRBY","COACH",\'1047496.00\',\'0\',"UNIVERSITY OF GEORGIA",\'2025\'\n'
            '"DOE,JANE","LITERACY COACH",\'50000\',\'0\',"UNIVERSITY OF GEORGIA",\'2025\'\n'
            '"ROE,RICK","HEAD COACH",\'60000\',\'0\',"GWINNETT COUNTY BOARD OF EDUCATION",\'2025\'\n'
            '"POE,AL","ACCOUNTANT",\'60000\',\'0\',"GEORGIA STATE UNIVERSITY",\'2025\'\n')
    with tempfile.TemporaryDirectory() as d:
        f = S.Fetcher(Path(d), cache_only=True)
        with zipfile.ZipFile(Path(d) / "ga-all-years.zip", "w") as z:
            z.writestr("SalaryTravelDataExportAllYears.txt", text)
        rows = S.src_ga(f)
    assert len(rows) == 1, rows
    r = rows[0]
    assert r["name"] == "Kirby Smart" and r["year"] == 2025 and r["pay"] == 1047496.0
    assert matcher().match(r["employer"], "GA") == "ncaa-257"


def test_ia_parser_on_fixture():
    text = ("record_id,fiscal_year_name,fiscal_year,department_name,sub_organization_name,employee_name,employee_gender,"
            "county,employee_position,employee_base_salary,employee_salary,employee_travel_subsistence\n"
            '1,FY 2025,2025,UNIVERSITY OF IOWA,,KIRK FERENTZ,M,JOHNSON,HEAD FOOTBALL COACH,"$7,000,000.00 YR",7100000.5,0\n'
            '2,FY 2025,2025,UNIVERSITY OF IOWA,,ANN LEE,F,JOHNSON,PROFESSOR,"$100,000.00 YR",100000,0\n')
    with tempfile.TemporaryDirectory() as d:
        f = S.Fetcher(Path(d), cache_only=True)
        with zipfile.ZipFile(Path(d) / "ia-1001.zip", "w") as z:
            z.writestr("rows.csv", text)
        rows = S.src_ia(f)
    assert len(rows) == 1
    r = rows[0]
    assert r["name"] == "Kirk Ferentz" and r["pay"] == 7100000.5 and r["annual_rate"] == 7000000.0
    assert S.football_related(r["title"])


def test_cache_only_never_fetches():
    with tempfile.TemporaryDirectory() as d:
        f = S.Fetcher(Path(d), cache_only=True)
        assert f.get("https://example.invalid/x.csv", Path(d) / "x.csv") is None
        assert S.src_ga(f) == [] and S.src_ia(f) == []


def test_robots_unreachable_means_disallow():
    f = S.Fetcher(Path(tempfile.gettempdir()))
    f._robots["blocked.example"] = "unreachable"
    f._robots["open.example"] = None
    assert not f.allowed("https://blocked.example/data.csv")
    assert f.allowed("https://open.example/data.csv")
    import urllib.robotparser
    rp = urllib.robotparser.RobotFileParser()
    rp.parse(["User-agent: *", "Disallow: /salary-book/"])
    f._robots["unm.example"] = rp
    assert not f.allowed("https://unm.example/salary-book/x.json")
    assert f.allowed("https://unm.example/other")


def test_sources_have_required_metadata():
    ids = set()
    for s in S.SOURCES:
        assert s["id"] not in ids, s["id"]
        ids.add(s["id"])
        for k in ("state", "publisher", "url", "terms"):
            assert s.get(k), (s["id"], k)
        assert ("fetch" in s) != ("skipped" in s), s["id"]
        if "fetch" in s:
            assert s.get("attribution"), s["id"]


def test_write_json_lines_is_valid_json():
    with tempfile.TemporaryDirectory() as d:
        p = Path(d) / "o.json"
        S.write_json_lines(p, [{"a": 1}, {"b": "é"}])
        assert json.loads(p.read_text()) == [{"a": 1}, {"b": "é"}]
        S.write_json_lines(p, [])
        assert json.loads(p.read_text()) == []


# ----------------------------------------------------------------- sources added 2026-12-16 (no network)

def test_roster_index_matches_surname_and_compatible_first_name():
    R = S.RosterIndex({"ncaa-65": {"Christopher Weibel", "Joe Van Horn"}, "ncaa-339": {"Jon Smith"},
                       "ncaa-143": {"Jonathan Smith"}})
    assert R.programs_for("Chris Weibel") == {"ncaa-65"}
    assert R.programs_for("C Weibel") == {"ncaa-65"}
    assert R.programs_for("Mark Weibel") == set()
    assert R.programs_for("Joseph Van Horn") == {"ncaa-65"}
    assert R.programs_for("Jon Smith") == {"ncaa-339", "ncaa-143"}  # ambiguous: caller must reject
    assert R.programs_for("Jon Smith", {"ncaa-339"}) == {"ncaa-339"}
    assert R.has("ncaa-65", "Christopher Weibel") and not R.has("ncaa-339", "Christopher Weibel")


def test_load_roster_index_reads_every_staff_list():
    with tempfile.TemporaryDirectory() as d:
        data, work = Path(d) / "data", Path(d) / "work"
        (work / "season_staffs").mkdir(parents=True)
        data.mkdir()
        (data / "season_staffs.json").write_text(json.dumps([{"program_id": "p1", "season": 2019, "staff": [{"name": "Ann Season"}]}]))
        (work / "season_staffs" / "progress.json").write_text(json.dumps(
            {"p2": {"program_id": "p2", "seasons": [{"program_id": "p2", "staff": [{"name": "Bob Crawl"}]}]}}))
        (work / "staff.json").write_text(json.dumps([{"program_id": "p3", "staff": [{"name": "Cy Live"}]}]))
        (data / "people.json").write_text(json.dumps([{"id": "x", "fullName": "Dee Bio"}, {"id": "y", "fullName": "Ed Player"}]))
        (data / "tenures.json").write_text(json.dumps([{"personId": "x", "orgId": "p4", "sport": "football", "asPlayer": False},
                                                        {"personId": "y", "orgId": "p4", "sport": "football", "asPlayer": True}]))
        R = S.load_roster_index(data, work)
    assert R.has("p1", "Ann Season") and R.has("p2", "Bob Crawl") and R.has("p3", "Cy Live") and R.has("p4", "Dee Bio")
    assert not R.has("p4", "Ed Player")


def _build_with(src: dict, rows: list[dict], registry: list[dict], roster: dict) -> tuple[list, list]:
    saved = (S.SOURCES, S.REGISTRY, S.load_roster_index)
    with tempfile.TemporaryDirectory() as d:
        reg = Path(d) / "registry.json"
        reg.write_text(json.dumps(registry))
        try:
            S.SOURCES = [dict(src, fetch=lambda f: [dict(r) for r in rows])]
            S.REGISTRY = reg
            S.load_roster_index = lambda *a, **k: S.RosterIndex(roster)
            return S.build(None, S.Fetcher(Path(d), cache_only=True))
        finally:
            S.SOURCES, S.REGISTRY, S.load_roster_index = saved


PA_REG = [{"id": "ncaa-65", "name": "Bloomsburg University of Pennsylvania", "state": "PA", "private": False},
          {"id": "ncaa-339", "name": "Kutztown University of Pennsylvania", "state": "PA", "private": False}]


def test_build_assigns_pooled_rows_by_roster_and_skips_ambiguous():
    rows = [dict(employer=None, name="Joseph Battaglia", title="Head Coach Football", department=None, year=2024,
                 year_basis="snapshot", pay=89060.0, pay_type="annual_salary", annual_rate=89060.0),
            dict(employer=None, name="Jon Smith", title="Asst Football Coach", department=None, year=2024,
                 year_basis="snapshot", pay=1.0, pay_type="annual_salary", annual_rate=None),
            dict(employer=None, name="Nobody Known", title="Asst Football Coach", department=None, year=2024,
                 year_basis="snapshot", pay=1.0, pay_type="annual_salary", annual_rate=None)]
    src = dict(id="t-pa", state="PA", publisher="p", url="u", terms="t", attribution="a", roster="assign",
               assign_programs=["ncaa-65", "ncaa-339"])
    obs, meta = _build_with(src, rows, PA_REG, {"ncaa-65": {"Joe Battaglia", "Jon Smith"}, "ncaa-339": {"Jon Smith"}})
    assert [(o["program_id"], o["name"], o["roster_match"], o["football"]) for o in obs] == [
        ("ncaa-65", "Joseph Battaglia", True, True)], obs
    assert "assign_programs" not in meta[0]
    assert set(meta[0]["unmatched_employers_top"]) == {"(no single roster match)", "(several roster matches)"}


def test_build_roster_flag_and_require():
    reg = [{"id": "ncaa-90", "name": "California Polytechnic State University", "state": "CA", "private": False}]
    rows = [dict(employer="California Polytechnic State University", name="Paul Louis Wulff", title=None, department=None,
                 year=2025, year_basis="fiscal", pay=385872.0, pay_type="gross_paid", annual_rate=None),
            dict(employer="California Polytechnic State University", name="Jane Chemist", title=None, department=None,
                 year=2025, year_basis="fiscal", pay=90000.0, pay_type="gross_paid", annual_rate=None)]
    src = dict(id="t-ca", state="CA", publisher="p", url="u", terms="t", attribution="a", roster="require")
    obs, _ = _build_with(src, rows, reg, {"ncaa-90": {"Paul Wulff"}})
    assert [(o["name"], o["football"], o["roster_match"]) for o in obs] == [("Paul Louis Wulff", True, True)]
    rows = [dict(employer="California Polytechnic State University", name=n, title="COACH AST 2", department=None, year=2024,
                 year_basis="calendar", pay=1.0, pay_type="gross_paid", annual_rate=None) for n in ("Paul Wulff", "Amy Swim")]
    obs, _ = _build_with(dict(src, roster="flag"), rows, reg, {"ncaa-90": {"Paul Wulff"}})
    assert sorted((o["name"], o["football"], o["roster_match"]) for o in obs) == [
        ("Amy Swim", False, False), ("Paul Wulff", True, True)]
    # a name match never makes a row in another sport football
    rows = [dict(employer="California Polytechnic State University", name="Paul Wulff", title="Asst Track & Field Coach",
                 department=None, year=2024, year_basis="calendar", pay=1.0, pay_type="gross_paid", annual_rate=None)]
    obs, _ = _build_with(dict(src, roster="flag"), rows, reg, {"ncaa-90": {"Paul Wulff"}})
    assert [(o["football"], o["roster_match"]) for o in obs] == [(False, True)], obs


def test_pennwatch_table():
    html = ("<table id='tblEmpSal'><tr><th>Last Name</th><th>First Name</th><th>Position</th><th>Annual Salary</th><th>Wage</th>"
            "<th>Business Area</th></tr><tr><td>Battaglia</td><td>Joseph</td><td>Head Coach Football</td><td>$89,060</td>"
            "<td></td><td>System of Higher Education</td></tr><tr><td>Abbas</td><td>Hauwa</td><td>NCL - MACS</td><td></td>"
            "<td>$7 / Hour</td><td>System of Higher Education</td></tr><tr><td>Andrews</td><td>Brady</td>"
            "<td>W Flag Football Coach &amp; Asst Athl Oper</td><td>$50,000</td><td></td><td>x</td></tr></table>")
    rows = S.parse_pennwatch(html)
    assert rows[0] == {"name": "Joseph Battaglia", "title": "Head Coach Football", "annual": 89060.0, "hourly": False}
    assert rows[1]["hourly"] and rows[1]["annual"] is None
    assert rows[2]["title"] == "W Flag Football Coach & Asst Athl Oper"


def test_unc_json_and_snapshot_year():
    d = {"totalRecords": 1, "names": ["campus", "first", "last", "department", "position", "salary"],
         "data": [["ECU", "William", "Harrell", "Football", "Head Coach Football", "901250"]]}
    assert S.parse_unc_json(json.dumps(d)) == [{"campus": "ECU", "first": "William", "last": "Harrell",
                                                "department": "Football", "position": "Head Coach Football", "salary": "901250"}]
    assert S.nc_snapshot_year("(as of September 30, 2026; data are updated quarterly)") == 2026
    m = S.EmployerMatcher([{"id": "ncaa-196", "name": "East Carolina University", "state": "NC", "private": False},
                           {"id": "ncaa-458", "name": "The University of North Carolina at Charlotte", "state": "NC", "private": False}])
    assert m.match("ECU", "NC") == "ncaa-196" and m.match("UNCC", "NC") == "ncaa-458" and m.match("UNCW", "NC") is None


def test_sc_page():
    html = ("<p>Last Updated: <span>October 31, 2026</span></p><table><tr><th>Last Name</th><th>First Name</th><th>Agency</th>"
            "<th>Job Title</th><th>Total Compensation Sort ascending</th><th>Bonuses</th></tr><tr><td>BEAMER</td><td>SHANE</td>"
            "<td>UNIVERSITY OF SOUTH CAROLINA</td><td>ATHLETICS COACH</td><td>$2,700,000</td><td></td></tr></table>")
    rows, year = S.parse_sc_page(html)
    assert year == 2026
    assert rows == [{"last": "BEAMER", "first": "SHANE", "agency": "UNIVERSITY OF SOUTH CAROLINA", "title": "ATHLETICS COACH",
                     "pay": 2700000.0, "bonus": None}]


def test_ar_budget_layouts():
    asuj = ("            Department Name                           Football\n"
            "A00186     1 JONES, LYLE A.                     2443 HEAD FOOTBALL COACH                12.0    100%      255,265        263,434\n"
            "A00193     3. HILL, KENNETH                     2445 ASSISTANT HEAD COACH               12.0    100%      150,000        150,000\n"
            "            Department Name                           Chancellor's Office\n"
            "A00001     1 DOE, JANE                          1000 CHANCELLOR                         12.0    100%      300,000        300,000\n")
    rows = S.parse_ar_budget(asuj, "ASUJ", 2027)
    assert [(r["name"], r["title"], r["department"], r["pay"]) for r in rows] == [
        ("Lyle A. Jones", "Head Football Coach", "Football", 263434.0),
        ("Kenneth Hill", "Assistant Head Coach", "Football", 150000.0)], rows
    uaf = ("CCH5073 UAF | ATHL | Athletics   CC012873 UAF | FTBL | Football   P00014266 Assistant Football Coach - Chad Lunsford"
           "                     250,000.00                               186,183.00         63,817.00\n")
    r = S.parse_ar_budget(uaf, "UAF", 2027)[0]
    assert (r["name"], r["title"], r["department"], r["pay"]) == ("Chad Lunsford", "Assistant Football Coach", "Football", 250000.0)
    atu = (" 401011    Roy Thompson     Head Coach     110000   510000   DVVIPR   0.00   0.00   22,904.00\n"
           " 401011    Roy Thompson     Head Coach     150000   182010   ATFTBM   0.00   0.00   89,096.00\n")
    r = S.parse_ar_budget(atu, "ATU", 2027)
    assert [(x["name"], x["department"], x["pay"]) for x in r] == [("Roy Thompson", "Football", 112000.0)], r
    # UAM: one line per fund; the position's pay is the lone total that follows, not the first fund's share
    uam = ("020        12-MOS G. GOFF              M      NC      90     HEAD FOOTBALL COACH/              FD101            CC001275   50000    SC0849        29,000    29,000\n"
           "                                                             INSTRUCTOR                        FD104            CC001340   50000    SC0849        87,000\n"
           "                                                                                                                                                 116,000\n"
           "\n"
           "021        12-MOS D. SOLO              M      NC      90     HEAD FOOTBALL COACH               FD101            CC001275   50000    SC0849        40,000    40,000\n"
           "\n"
           "022        12-MOS T.D. PRUITT          M      NC      91     ASSISTANT FOOTBALL COACH/         FD101            CC001275   50000    SC0849        15,000    15,000\n")
    r = S.parse_ar_budget(uam, "UAM", 2027)
    assert [(x["name"], x["title"], x["pay"]) for x in r] == [("G. Goff", "Head Football Coach", 116000.0),
                                                              ("D. Solo", "Head Football Coach", 40000.0),
                                                              ("T.D. Pruitt", "Assistant Football Coach", 15000.0)], r


def test_utah_aggregates_pay_rows_and_keeps_benefits_out():
    rows = [{"employee_name": "Hunt, Ryan R.", "title": "Assistant Coach, Football", "org2": "Athletics", "org3": "", "org4": "",
             "cat1": "Salaries", "net_amount": 100000.0},
            {"employee_name": "Hunt, Ryan R.", "title": "Assistant Coach, Football", "org2": "Athletics", "org3": "", "org4": "",
             "cat1": "Wages", "net_amount": 5000.5},
            {"employee_name": "Hunt, Ryan R.", "title": "Assistant Coach, Football", "org2": "Athletics", "org3": "", "org4": "",
             "cat1": "Benefits", "net_amount": 35194.43},
            {"employee_name": "Doe, Jane", "title": "Accountant", "org2": "Finance", "cat1": "Salaries", "net_amount": 1.0}]
    out = S.aggregate_utah(rows, "Southern Utah University", 2025)
    assert out == [dict(employer="Southern Utah University", name="Ryan R. Hunt", title="Assistant Coach, Football",
                        department="Athletics", year=2025, year_basis="fiscal", pay=105000.5, pay_type="gross_paid",
                        annual_rate=None)], out


def test_utah_keeps_university_and_weber_benefits_out():
    base = {"employee_name": "DOE,JOHN", "title": "ASSISTANT COACH", "org2": "ATHLETICS DEPARTMENT"}
    rows = [dict(base, cat1="SALARIES AND WAGES", cat2="SALARIES AND WAGES", net_amount=1000.0),
            dict(base, cat1="EMPLOYER PAID BENEFITS", cat2="EMPLOYER PAID BENEFITS", net_amount=400.0),
            dict(base, cat1="REIMBURSEMENT", cat2="REIMBURSEMENT", net_amount=50.0),
            dict(base, cat1="Personnel Services", cat2="Employee Benefits", net_amount=300.0),
            dict(base, cat1="Personnel Services", cat2="Employee Salaries and Wages", net_amount=200.0)]
    out = S.aggregate_utah(rows, "University of Utah", 2024)
    assert [o["pay"] for o in out] == [1200.0], out


def test_mo_bbox_runs_and_columns():
    # overlapping glyph runs: a small gap is a space, a large overlap is the same word
    assert S.join_runs([(75, 85.3, "Aa"), (82, 88.1, "r"), (84, 98.8, "on,"), (100, 110.0, "Erika")]) == "Aaron, Erika"
    assert S.join_runs([(0, 10, "Nut"), (5.8, 10.0, "r"), (6.0, 10.0, "i"), (8.6, 15, "on")]) == "Nutrion"
    page = ('<page width="612" height="792">'
            '<word xMin="52" yMin="100.1" xMax="56" yMax="108">1</word>'
            '<word xMin="75" yMin="100.1" xMax="90" yMax="108">Batoon,</word>'
            '<word xMin="92" yMin="100.1" xMax="110" yMax="108">Corey</word>'
            '<word xMin="200" yMin="100.1" xMax="230" yMax="108">$994,175.59</word>'
            '<word xMin="235" yMin="100.1" xMax="260" yMax="108">COLUM</word>'
            '<word xMin="288" yMin="100.1" xMax="330" yMax="108">Intercollegiate</word>'
            '<word xMin="340" yMin="100.1" xMax="360" yMax="108">Athle cs</word>'
            '<word xMin="412" yMin="100.1" xMax="430" yMax="108">AST</word>'
            '<word xMin="435" yMin="100.1" xMax="460" yMax="108">COACH</word>'
            '<word xMin="543" yMin="100.1" xMax="580" yMax="108">$300,000.00</word></page>')
    rows = S.parse_mo_bbox(page)
    assert rows == [dict(name="Batoon, Corey", pay=994175.59, unit="COLUM", department="Intercollegiate Athle cs",
                         title="AST COACH", rate=300000.0)], rows
    # a seven-figure amount starts inside the name column: '$9,' then '378,891.35'
    page = ('<page width="612" height="792">'
            '<word xMin="52" yMin="100.1" xMax="56" yMax="108">2</word>'
            '<word xMin="75" yMin="100.1" xMax="110" yMax="108">Drinkwitz,</word>'
            '<word xMin="112" yMin="100.1" xMax="130" yMax="108">Eliah</word>'
            '<word xMin="185" yMin="100.1" xMax="194" yMax="108">$9,</word>'
            '<word xMin="196" yMin="100.1" xMax="230" yMax="108">378,891.35</word>'
            '<word xMin="235" yMin="100.1" xMax="260" yMax="108">COLUM</word>'
            '<word xMin="412" yMin="100.1" xMax="430" yMax="108">HEAD</word>'
            '<word xMin="435" yMin="100.1" xMax="460" yMax="108">COACH</word>'
            '<word xMin="543" yMin="100.1" xMax="580" yMax="108">$450,000.00</word></page>')
    rows = S.parse_mo_bbox(page)
    assert rows[0]["name"] == "Drinkwitz, Eliah" and rows[0]["pay"] == 9378891.35, rows


def test_layout_patterns():
    um = "UM_ANN-ARBOR         Campbell,Kirk             ASST FOOTBALL COACH                      Athletics                            950,000.00     12-Month      1.00              0.00\n"
    r = S.parse_layout(um, S.LAYOUT_SOURCES["mi-um"]["rx"])[0]
    assert (r["name"], r["title"], r["department"], r["pay"]) == ("Kirk Campbell", "ASST FOOTBALL COACH", "Athletics", 950000.0)
    tt = ("Orgn Type: (601000) Football\n"
          " 514060 Head Coach                       Alexander, Douglas D       M   60 1.00    100              30 10      10 20180102"
          "      20130202   AD 181,773 AD 185,863         4,090 185,863\n")
    r = S.parse_layout(tt, S.LAYOUT_SOURCES["tn-tntech"]["rx"], S.LAYOUT_SOURCES["tn-tntech"]["header_rx"])[0]
    assert (r["name"], r["title"], r["department"], r["pay"]) == ("Douglas D Alexander", "Head Coach", "Football", 185863.0)
    assert set(r) == {"name", "title", "department", "pay", "months", "line"}  # sex/ethnicity never captured as fields
    isu = "Beathard      Kurt            Asst Mens Football Coach                    12.00     1.00    8,670.00    8,843.00\n"
    r = S.parse_layout(isu, S.LAYOUT_SOURCES["il-isu"]["rx"])[0]
    assert (r["name"], r["title"], r["pay"], r["months"]) == ("Kurt Beathard", "Asst Mens Football Coach", 8843.0, 12.0)
    ui = ("     ATHL Men's Football\nEck, Jason W.               Head Football Coach                                       FY       175,011.20\n")
    sp = S.LAYOUT_SOURCES["id-uidaho"]
    r = S.parse_layout(ui, sp["rx"], sp["header_rx"])[0]
    assert (r["name"], r["department"], r["pay"]) == ("Jason W. Eck", "ATHL Men's Football", 175011.2)
    ms = ("FOOTBALL-MEN                        H02000   222016    62001    201   Beard, Ryan              P99651        $275,000.0    1.00\n"
          "                                    H02000   222014    62001    201   Peele, Randall           P99521        $42,000.00    1.00\n")
    rows = S.parse_layout(ms, S.LAYOUT_SOURCES["mo-missouristate"]["rx"])
    assert [(x["name"], x["pay"]) for x in rows] == [("Ryan Beard", 275000.0)]


def test_layout_source_annualizes_monthly_rates():
    with tempfile.TemporaryDirectory() as d:
        f = S.Fetcher(Path(d), cache_only=True)
        pdf = f.path_for("il-isu-2020", ".pdf")
        pdf.write_bytes(b"%PDF placeholder")
        pdf.with_suffix(".pdf.txt").write_text(
            "Beathard      Kurt            Asst Mens Football Coach                    12.00     1.00    8,670.00    8,843.00\n"
            "Spack         Brock           Head Mens Football Coach                    12.00     1.00   30,345.00   30,345.00\n"
            "Doe           Jane            Athletic Equipment Attendant                12.00     1.00       21.84       22.28\n")
        import os
        os.utime(pdf, (1, 1))  # the cached text is newer than the PDF: not re-extracted
        rows = [r for r in S.src_layout("il-isu")(f) if r["year"] == 2020]
    assert rows[0]["pay"] == 106116.0 and rows[0]["employer"] == "Illinois State University"
    assert rows[1]["pay"] == 364140.0  # a monthly rate above $25,000 is still monthly
    assert rows[2]["pay"] is None and rows[2]["annual_rate"] is None  # an hourly rate


def test_wtamu_budget_book():
    text = ("9:10:33 AM          Budget Book           Dept: 121790001\n"
            "                                                          Football\n"
            "                         2026 Original   2027 Original\n\n"
            "Salaries,PT,Seasonal           50,000         50,000\n"
            "TO BE FILLED                   50,000         50,000\n"
            "Exempt                        510,000        514,440\n"
            "LYNN DAVID J                  155,000        157,325\n"
            "BANE JUSTIN                    75,000              0\n"
            "FTE Calc                       8.0000         8.0000\n"
            "LYNN DAVID J                   1.0000         1.0000\n"
            "9:10:33 AM          Budget Book           Dept: 121790003\n"
            "                                                  Mens Basketball\n"
            "Exempt                        510,000        514,440\n"
            "HOOPS HARRY                   99,000         99,000\n")
    rows = S.parse_wtamu(text)
    assert [(r["name"], r["year"], r["pay"]) for r in rows] == [
        ("David J Lynn", 2026, 155000.0), ("David J Lynn", 2027, 157325.0), ("Justin Bane", 2026, 75000.0)], rows


def test_calpoly_tables():
    html = ("<h3>Wulff, Paul Louis</h3><table><tr><th>Payment Category</th><th>FY 23-24</th><th>FY 24-25</th><th>FY 25-26</th></tr>"
            "<tr><td>Regular Earnings</td><td>367,500.00</td><td>385,872.00</td><td>260,171.27</td></tr>"
            "<tr><td>Total:</td><td>367,500.00</td><td>385,872.00</td><td>260,171.27</td></tr></table>")
    rows = S.parse_calpoly(html)
    assert [(r["name"], r["year"], r["pay"]) for r in rows] == [
        ("Paul Louis Wulff", 2024, 367500.0), ("Paul Louis Wulff", 2025, 385872.0), ("Paul Louis Wulff", 2026, 260171.27)]


def test_mnsu_sections_join():
    a = ("Hevel, Graham                  Assistant Football Coach (Offens MF      135     4800 507/3891339                   02/15/21 02/15/21\n"
         "                               M - Football\n"
         "                   IFO Rank : Instructor                 Eff Date: 01/04/23\n")
    b = "Hevel, Graham               State University Faculty      04    FULL-TIME TEMPORARY 55,039.00\n"
    ra = S.parse_mnsu_a(a)
    assert ra == [{"name": "Hevel, Graham", "title": "Assistant Football Coach (Offens", "department": "M - Football"}], ra
    assert S.parse_mnsu_b(b) == {"Hevel, Graham": ("State University Faculty", 55039.0)}


def test_bor_ath3_form():
    text = ("     Form BOR-ATH-3                                         Completed By:     X\n"
            "     Intercollegiate Athletic Personnel   Fiscal Year 2024-2025 Actual             Telephone #:      (337) 482-6199\n"
            "     Barlow, George                       Assistant Football Coach                    I         12              165,000"
            "            10,635                      175,635\n"
            "     Form BOR-ATH-4                                         Completed By:     X\n"
            "     Smith, John                          Assistant Football Coach                    I         12              1,000\n")
    rows = S.parse_bor_ath3(text)
    assert rows == [dict(name="George Barlow", title="Assistant Football Coach", year=2025, pay=175635.0, kind="actual")], rows


def test_graybook_rows_and_extra_jobs():
    html = ("<table><tr><th>Employee Name</th><th>Job Title</th><th>Tenure</th><th>Empl Class</th><th>Present FTE</th>"
            "<th>Proposed FTE</th><th>Present Salary</th><th>Proposed Salary</th></tr>"
            "<tr><td>Bielema, Bret Arnold</td><td>HEAD VARSITY COACH FOOTBALL</td><td></td><td>BA</td><td>0.00</td><td>0.00</td>"
            "<td>$1,000,000.00</td><td>$1,540,000.00</td></tr>"
            "<tr><td>HEAD VAR COACH FTBALL (AUTO)</td><td></td><td>BA</td><td>0.00</td><td>0.00</td><td>$8,000.00</td><td>$8,000.00</td></tr>"
            "<tr><td>Employee Total for All Jobs</td><td></td><td></td><td>0.00</td><td>0.00</td><td>$1</td><td>$1</td></tr></table>")
    rows = S.parse_graybook(html)
    assert rows == [{"name": "Bret Arnold Bielema", "title": "HEAD VARSITY COACH FOOTBALL", "pay": 1540000.0},
                    {"name": "Bret Arnold Bielema", "title": "HEAD VAR COACH FTBALL (AUTO)", "pay": 8000.0}], rows
    assert S.football_related("HEAD VAR COACH FTBALL (AUTO)") and S.football_related("ASST COACH, FTBAL ANLYS")


def test_ibhe_results():
    t = ("<a href=\"javascript:__doPostBack(&#39;ctl00$ContentPlaceHolder1$gvwTitles&#39;,&#39;Button$18&#39;)\">Head Football Coach</a>"
         '<table id="ContentPlaceHolder1_gvwSalary"><tr><th>Institution/System Office</th><th>Name</th><th>Position</th>'
         "<th>Title</th><th>Base Salary</th><th>Additional Compensation</th></tr><tr><td>Chicago State University</td>"
         "<td><a>Bobby Rome</a></td><td>Other Administrator</td><td>Head Football Coach</td><td>$90,000.00</td><td>$0.00</td></tr>"
         "</table> <!--end divGridView-->")
    assert S.parse_ibhe_titles(t) == [("Button$18", "Head Football Coach")]
    rows, pages = S.parse_ibhe_salary(t)
    assert rows == [dict(institution="Chicago State University", name="Bobby Rome", category="Other Administrator",
                         title="Head Football Coach", base=90000.0, additional=0.0)] and pages == []


def test_softball_is_not_football():
    assert not S.football_related("Womens Asst Softbl Coach")
    assert not S.athletic_title("New Teacher Support Coach")


def main() -> int:
    tests = [(n, f) for n, f in sorted(globals().items()) if n.startswith("test_") and callable(f)]
    failed = 0
    for name, fn in tests:
        try:
            fn()
            print(f"ok   {name}")
        except Exception:
            failed += 1
            print(f"FAIL {name}")
            traceback.print_exc()
    print(f"{len(tests) - failed}/{len(tests)} passed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
