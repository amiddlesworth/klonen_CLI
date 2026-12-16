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
