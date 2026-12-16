"""Public-payroll salary observations for coaches and athletics staff at registry programs.

Downloads state and university payroll datasets that are published as open public
records, keeps only rows whose employer maps to a public program in
pipeline/work/registry.json and whose title (or department) is athletics or football
related, and writes:

  data/salary_observations.json  one record per person, employer, title and year
  data/salary_sources.json       every candidate source: publisher, url, years, terms,
                                 attribution text, and whether it was used (and why not)

Each observation is
  {source_id, state, employer, program_id, name, title, department, year, year_basis,
   pay, pay_type, annual_rate, football, source_url}
where pay is optional (null when the source gives none) and football says whether the
title or department names football. These are payroll records, not verified coaching
history: a name here has not been matched to a coach profile.

Polite by design: robots.txt is read for every host before the first request (a
robots.txt that cannot be read for a server or network error means "do not fetch"),
Crawl-delay is honoured with a floor of one request per second per host, a descriptive
user agent is sent, and every raw response is cached under pipeline/work/salaries/
(gitignored) so reruns never refetch. Pass --refresh to refetch, --cache-only to never
touch the network.

Usage: python3 -I pipeline/salaries.py [--refresh | --cache-only] [--only CT,IA,...]
"""
from __future__ import annotations

import csv
import hashlib
import io
import json
import re
import sys
import time
import urllib.robotparser
import zipfile
from collections import Counter, defaultdict
from pathlib import Path
from urllib.parse import quote, urlencode, urlparse

import requests

ROOT = Path(__file__).resolve().parent
REPO = ROOT.parent
WORK = ROOT / "work"
RAW = WORK / "salaries"  # raw downloads, gitignored with the rest of pipeline/work/
REGISTRY = WORK / "registry.json"
OUT_OBS = REPO / "data" / "salary_observations.json"
OUT_SOURCES = REPO / "data" / "salary_sources.json"

BOT_TOKEN = "CoachGraphResearch"
UA = f"Mozilla/5.0 (compatible; {BOT_TOKEN}/0.1; public payroll research)"
MIN_INTERVAL = 1.0
SODA_PAGE = 50000

csv.field_size_limit(10_000_000)


# --------------------------------------------------------------------------- fetching

class Fetcher:
    """Robots-aware, rate-limited, disk-cached HTTP GET."""

    def __init__(self, cache: Path, *, refresh: bool = False, cache_only: bool = False):
        self.cache = cache
        self.refresh = refresh
        self.cache_only = cache_only
        self.session = requests.Session()
        self.session.headers.update({"User-Agent": UA})
        self._robots: dict[str, urllib.robotparser.RobotFileParser | None | str] = {}
        self._last: dict[str, float] = {}

    def _robots_for(self, scheme: str, host: str):
        if host in self._robots:
            return self._robots[host]
        url = f"{scheme}://{host}/robots.txt"
        self._wait(host, MIN_INTERVAL)
        try:
            r = self.session.get(url, timeout=30)
        except requests.RequestException:
            self._robots[host] = "unreachable"
            return "unreachable"
        finally:
            self._last[host] = time.time()
        if r.status_code >= 500:
            rp = "unreachable"
        elif r.status_code >= 400:
            rp = None  # no robots.txt: everything allowed
        else:
            text = r.text
            if "<html" in text[:2000].lower():
                rp = None  # an HTML soft-404 in place of robots.txt
            else:
                rp = urllib.robotparser.RobotFileParser()
                rp.parse(text.splitlines())
        self._robots[host] = rp
        return rp

    def allowed(self, url: str) -> bool:
        u = urlparse(url)
        rp = self._robots_for(u.scheme, u.netloc.lower())
        if rp == "unreachable":
            return False
        return rp is None or rp.can_fetch(BOT_TOKEN, url)

    def _interval(self, host: str) -> float:
        rp = self._robots.get(host)
        delay = None
        if isinstance(rp, urllib.robotparser.RobotFileParser):
            delay = rp.crawl_delay(BOT_TOKEN)
        return max(MIN_INTERVAL, float(delay or 0))

    def _wait(self, host: str, interval: float) -> None:
        wait = self._last.get(host, 0.0) + interval - time.time()
        if wait > 0:
            time.sleep(wait)

    def path_for(self, key: str, suffix: str) -> Path:
        return self.cache / f"{key}{suffix}"

    def get(self, url: str, dest: Path, *, timeout: int = 600) -> Path | None:
        """Download url to dest (streamed) unless cached. None when blocked or failed."""
        if dest.exists() and dest.stat().st_size > 0 and not self.refresh:
            return dest
        if self.cache_only:
            print(f"  not cached: {url}", file=sys.stderr)
            return None
        if not self.allowed(url):
            print(f"  robots.txt disallows (or is unreachable for) {url}", file=sys.stderr)
            return None
        host = urlparse(url).netloc.lower()
        for attempt in range(3):
            self._wait(host, self._interval(host))
            try:
                with self.session.get(url, timeout=timeout, stream=True) as r:
                    if r.status_code == 429 or r.status_code >= 500:
                        retry = r.headers.get("Retry-After", "")
                        delay = float(retry) if retry.isdigit() else 5.0 * (2 ** attempt)
                        if delay > 120:
                            break
                        self._last[host] = time.time()
                        time.sleep(delay)
                        continue
                    if r.status_code != 200:
                        print(f"  HTTP {r.status_code} for {url}", file=sys.stderr)
                        return None
                    dest.parent.mkdir(parents=True, exist_ok=True)
                    tmp = dest.with_suffix(dest.suffix + ".part")
                    with open(tmp, "wb") as fh:
                        for chunk in r.iter_content(1 << 20):
                            fh.write(chunk)
                    tmp.replace(dest)
                    return dest
            except requests.RequestException as e:
                print(f"  {type(e).__name__} for {url}", file=sys.stderr)
            finally:
                self._last[host] = time.time()
        return None

    def request(self, method: str, url: str, dest: Path, *, data=None, json_body=None, headers=None,
                timeout: int = 600, ok=(200,)) -> Path | None:
        """Like get(), for a form or JSON POST (or a GET that must not be streamed). Robots-checked,
        rate-limited and cached at dest; the session keeps cookies, so a form token fetched first is sent back."""
        if dest.exists() and dest.stat().st_size > 0 and not self.refresh:
            return dest
        if self.cache_only:
            print(f"  not cached: {method} {url}", file=sys.stderr)
            return None
        if not self.allowed(url):
            print(f"  robots.txt disallows (or is unreachable for) {url}", file=sys.stderr)
            return None
        host = urlparse(url).netloc.lower()
        for attempt in range(3):
            self._wait(host, self._interval(host))
            try:
                r = self.session.request(method, url, data=data, json=json_body, headers=headers, timeout=timeout)
                if r.status_code == 429 or r.status_code >= 500:
                    retry = r.headers.get("Retry-After", "")
                    delay = float(retry) if retry.isdigit() else 5.0 * (2 ** attempt)
                    if delay > 120:
                        break
                    self._last[host] = time.time()
                    time.sleep(delay)
                    continue
                if r.status_code not in ok:
                    print(f"  HTTP {r.status_code} for {method} {url}", file=sys.stderr)
                    return None
                dest.parent.mkdir(parents=True, exist_ok=True)
                tmp = dest.with_suffix(dest.suffix + ".part")
                tmp.write_bytes(r.content)
                tmp.replace(dest)
                return dest
            except requests.RequestException as e:
                print(f"  {type(e).__name__} for {url}", file=sys.stderr)
            finally:
                self._last[host] = time.time()
        return None

    def text(self, url: str, key: str, suffix: str = ".html", **kw) -> str | None:
        """GET url (cached under key) and return its text, or None."""
        p = self.get(url, self.path_for(key, suffix), **kw)
        return p.read_text(errors="replace") if p else None

    def soda(self, base: str, params: dict, key: str) -> list[dict] | None:
        """All pages of a Socrata SoQL query, cached page by page."""
        rows: list[dict] = []
        offset = 0
        while True:
            q = dict(params, **{"$limit": SODA_PAGE, "$offset": offset})
            url = f"{base}?{urlencode(q, quote_via=quote)}"
            h = hashlib.sha1(url.encode()).hexdigest()[:12]
            path = self.get(url, self.path_for(f"{key}-{offset}-{h}", ".json"), timeout=900)
            if path is None:
                return None if not rows else rows
            page = json.loads(path.read_text())
            if isinstance(page, dict):  # a SoQL error object
                print(f"  SoQL error: {str(page)[:300]}", file=sys.stderr)
                return None
            rows.extend(page)
            if len(page) < SODA_PAGE:
                return rows
            offset += SODA_PAGE


# --------------------------------------------------------------------------- matching

STOP = {"the"}
ABBREV = {
    "univ": "university", "u": "university", "st": "state", "coll": "college",
    "cc": "community college", "ctc": "community and technical college", "inst": "institute",
    "tech": "technology", "&": "and",
}


def norm_employer(s: str | None) -> str:
    """Lowercase, drop agency codes and punctuation, expand common abbreviations."""
    if not s:
        return ""
    s = s.lower().replace("&", " and ")
    s = re.sub(r"\(([a-z]{2,5})\)\s*$", " ", s)  # trailing agency code: "(BSC)"
    s = re.sub(r"[.'’]", "", s)
    s = re.sub(r"[^a-z0-9]+", " ", s)
    words = [ABBREV.get(w, w) for w in s.split()]
    words = [w for w in " ".join(words).split() if w not in STOP]
    return " ".join(words)


def name_variants(rec: dict) -> set[str]:
    out = set()
    for n in (rec.get("name"), rec.get("short_name")):
        if not n:
            continue
        out.add(norm_employer(n))
        bare = re.sub(r"\s*\([^)]*\)", "", n)  # "Albany State University (Georgia)"
        out.add(norm_employer(bare))
    out.discard("")
    return out


# Employer spellings that differ from the registry name, keyed by state. Values are registry ids.
# Keys are written as raw text and normalised when the matcher is built.
ALIASES: dict[str, dict[str, str]] = {
    "CT": {
        "Central CSU": "ncaa-127", "CSU - Central": "ncaa-127", "CSU Central": "ncaa-127",
        "Southern CSU": "ncaa-658", "CSU - Southern": "ncaa-658",
        "Western CSU": "ncaa-770", "CSU - Western": "ncaa-770",
        "UCONN": "ncaa-164",
    },
    "GA": {
        "Georgia Tech": "ncaa-255",
    },
    "MA": {
        "UMass Amherst": "ncaa-400", "U Mass Amherst": "ncaa-400",
        "UMass Dartmouth": "ncaa-656", "U Mass Dartmouth": "ncaa-656",
        "Bridgewater State College": "ncaa-76",
        "Fitchburg State College": "ncaa-227",
        "Framingham State College": "ncaa-238",
        "Westfield State College": "ncaa-777",
        "Worcester State College": "ncaa-809",
    },
    "NE": {"UNL": "ncaa-463", "UNK": "ncaa-1156"},
    "OH": {"Ohio State University": "ncaa-518"},
    "SC": {"University of South Carolina": "ncaa-648"},
    "AR": {"University of Arkansas, Fayetteville": "ncaa-31", "University of Arkansas at Pine Bluff": "ncaa-2678",
           "University of Arkansas at Monticello": "ncaa-8411"},
    "UT": {"Utah Tech University": "ncaa-30095", "Dixie State University": "ncaa-30095"},
    "NC": {  # UNC System campus codes
        "ASU": "ncaa-27", "ECU": "ncaa-196", "ECSU": "ncaa-210", "FSU": "ncaa-223", "NCA&T": "ncaa-488",
        "NCCU": "ncaa-489", "NCSU": "ncaa-490", "UNC-CH": "ncaa-457", "UNCC": "ncaa-458", "UNCP": "ncaa-537",
        "WCU": "ncaa-769", "WSSU": "ncaa-791",
    },
}


class EmployerMatcher:
    """Maps a payroll employer string (plus state) to a public registry program id.

    Exact matching only, on normalised names, short names and a reviewed alias table:
    payroll employers are few and stable, and a fuzzy match would happily join
    "Georgia State" to "Georgia Southern" or UMass Boston to UMass Amherst.
    """

    def __init__(self, registry: list[dict], aliases: dict[str, dict[str, str]] | None = None):
        self.by_id = {r["id"]: r for r in registry}
        self.index: dict[tuple[str, str], set[str]] = defaultdict(set)
        for r in registry:
            if r.get("private") or r.get("control") == "private" or not r.get("state"):
                continue
            for v in name_variants(r):
                self.index[(r["state"], v)].add(r["id"])
        for state, table in (ALIASES if aliases is None else aliases).items():
            for raw, rid in table.items():
                if rid in self.by_id and not self.by_id[rid].get("private"):
                    self.index[(state, norm_employer(raw))] = {rid}

    def match(self, employer: str | None, state: str) -> str | None:
        ids = self.index.get((state, norm_employer(employer)))
        if ids and len(ids) == 1:
            return next(iter(ids))
        return None


# --------------------------------------------------------------------------- titles

_NON_ATHLETIC_COACH = re.compile(
    r"\b(life|academic|success|career|wellness|health|instructional|instruction|literacy|math|reading|"
    r"data|peer|graduation|job|technology|retention|transfer|financial|finance|leadership|"
    r"completion|enrollment|loan|writing|language|language arts|science|teacher|teaching|learning|"
    r"curriculum|behavior|behaviour|recovery|employment|benefits?|navigation|apprenticeship|nutrition|fitness|"
    r"wellbeing|well-being|advising|tutoring|parent|family|housing|residence|support|it)\s+coach",
    re.I,
)
_ATHLETIC = re.compile(
    r"coach|athlet|\bathl\b|football|ftbl|strength (and|&) cond|strgth|str & cond|\bsports? (perform|info)",
    re.I,
)
_FOOTBALL = re.compile(r"football|ftbl|\bfb\b", re.I)


def athletic_title(title: str | None, department: str | None = None) -> bool:
    """True for athletics or football staff titles, or any title in a football department."""
    t = title or ""
    if department and _FOOTBALL.search(department):
        return True
    if not _ATHLETIC.search(t):
        return False
    if re.match(r"\s*student\b", t, re.I):  # student-worker jobs ("Student Athl Fac Monitor")
        return False
    if _NON_ATHLETIC_COACH.search(t) and not re.search(r"athlet|football|sport", t, re.I):
        return False
    if re.search(r"coach(es|ing)?\s+(driver|operator|bus)|motor ?coach|bus coach", t, re.I):
        return False
    return True


def football_related(title: str | None, department: str | None = None) -> bool:
    return bool(_FOOTBALL.search(title or "") or _FOOTBALL.search(department or ""))


# --------------------------------------------------------------------------- roster names
# Some payrolls give only a generic coach title ('ATHLETICS COACH', 'COACH AST 2'), only a name, or no
# campus (PennWATCH pools the PASSHE universities). Those rows are tied to football through the program's
# own staff lists: the season roster/coaches pages (data/season_staffs.json and the in-progress crawl
# under pipeline/work/season_staffs/), archived staff pages (data/archive_staffs.json), the live staff
# page (pipeline/work/staff.json) and the stints already resolved from bios (data/tenures.json).

def person_tokens(s: str | None) -> list[str]:
    import unicodedata
    s = unicodedata.normalize("NFKD", s or "").encode("ascii", "ignore").decode().lower()
    s = re.sub(r"[.'’`]", "", s)
    toks = [t for t in re.split(r"[^a-z]+", s) if t]
    while len(toks) > 2 and toks[-1] in {"jr", "sr", "ii", "iii", "iv", "v"}:
        toks.pop()
    return toks


def _first_ok(a: str, b: str) -> bool:
    """Same first name: equal, an initial of the other, or a 3+ letter prefix (Chris / Christopher)."""
    if a == b:
        return True
    if len(a) == 1 or len(b) == 1:
        return a[0] == b[0]
    short, long_ = sorted((a, b), key=len)
    return len(short) >= 3 and long_.startswith(short)


class RosterIndex:
    """Football staff names per program, from season rosters, archives, live staff pages and tenures."""

    def __init__(self, names_by_program: dict[str, set[str]] | None = None):
        self.by_last: dict[str, dict[str, list[list[str]]]] = defaultdict(lambda: defaultdict(list))
        for pid, names in (names_by_program or {}).items():
            for n in names:
                self.add(pid, n)

    def add(self, pid: str, name: str) -> None:
        toks = person_tokens(name)
        if len(toks) < 2:
            return
        self.by_last[toks[-1]][pid].append(toks[:-1])
        if len(toks) >= 3:  # compound surname: 'Van Horn', 'De La Cruz'
            self.by_last["".join(toks[-2:])][pid].append(toks[:-2])

    def programs_for(self, name: str, candidates: set[str] | None = None) -> set[str]:
        """Programs whose staff lists hold this payroll name (surname exact, first name compatible)."""
        toks = person_tokens(name)
        if len(toks) < 2:
            return set()
        out = set()
        for k in (1, 2):
            if len(toks) <= k:
                break
            last = "".join(toks[-k:])
            given = toks[:-k]
            for pid, firsts in self.by_last.get(last, {}).items():
                if candidates is not None and pid not in candidates:
                    continue
                if any(f and _first_ok(f[0], given[0]) for f in firsts):
                    out.add(pid)
        return out

    def has(self, pid: str, name: str) -> bool:
        return bool(self.programs_for(name, {pid}))


def load_roster_index(data_dir: Path | None = None, work: Path | None = None) -> RosterIndex:
    data_dir = data_dir or REPO / "data"
    work = work or WORK
    names: dict[str, set[str]] = defaultdict(set)

    def read(p: Path):
        try:
            return json.loads(p.read_text()) if p.exists() else None
        except (json.JSONDecodeError, OSError):
            return None

    for p in (data_dir / "season_staffs.json", data_dir / "archive_staffs.json"):
        for page in read(p) or []:
            for s in page.get("staff") or []:
                if s.get("name"):
                    names[page["program_id"]].add(s["name"])
    prog = read(work / "season_staffs" / "progress.json") or {}
    for rec in prog.values():
        for page in rec.get("seasons") or []:
            for s in page.get("staff") or []:
                if s.get("name"):
                    names[page.get("program_id") or rec["program_id"]].add(s["name"])
    for rec in read(work / "staff.json") or []:
        for s in rec.get("staff") or []:
            if s.get("name"):
                names[rec["program_id"]].add(s["name"])
    people = {p["id"]: p.get("fullName") for p in read(data_dir / "people.json") or []}
    for t in read(data_dir / "tenures.json") or []:
        if t.get("asPlayer") or t.get("sport", "football") != "football":
            continue
        n = people.get(t.get("personId"))
        if n:
            names[t["orgId"]].add(n)
    return RosterIndex(names)


# --------------------------------------------------------------------------- helpers

def display_name(raw: str | None) -> str:
    """'LAST,FIRST M' / 'Last, First' / 'FIRST LAST' -> 'First M Last'."""
    if not raw:
        return ""
    s = re.sub(r"\s+", " ", raw.strip())
    if "," in s:
        last, first = s.split(",", 1)
        s = f"{first.strip()} {last.strip()}".strip()
    if s.isupper() or s.islower():
        s = " ".join(_cap(w) for w in s.split(" "))
    return s


def _cap(w: str) -> str:
    parts = re.split(r"([-'])", w.lower())
    out = "".join(p.capitalize() if p not in "-'" else p for p in parts)
    if re.fullmatch(r"(ii|iii|iv)", w.lower()):
        return w.upper()
    if out.startswith("Mc") and len(out) > 2:
        out = "Mc" + out[2].upper() + out[3:]
    return out


def money(v) -> float | None:
    if v is None:
        return None
    if isinstance(v, (int, float)):
        return round(float(v), 2)
    s = str(v).strip().strip("'\"")
    m = re.search(r"-?[\d,]+(\.\d+)?", s)
    if not m:
        return None
    try:
        return round(float(m.group(0).replace(",", "")), 2)
    except ValueError:
        return None


def to_int(v) -> int | None:
    try:
        return int(str(v).strip().strip("'\"")[:4])
    except (TypeError, ValueError):
        return None


# --------------------------------------------------------------------------- sources

CT_CAMPUS_BY_DEPTID = {"84000": "Central CSU", "84500": "Western CSU", "85000": "Southern CSU", "85500": "Eastern CSU"}
SYSTEM_AGENCIES_CT = {"connecticut state universities", "connecticut board of regents"}


def ct_employer(agency: str, department: str | None, deptid: str | None = None) -> str:
    """CT reports the state-university campuses under a system agency; name the campus instead."""
    if (agency or "").strip().lower() in SYSTEM_AGENCIES_CT:
        if department and re.search(r"\bcsu\b", department, re.I):
            return department
        if deptid and deptid[-5:] in CT_CAMPUS_BY_DEPTID:
            return CT_CAMPUS_BY_DEPTID[deptid[-5:]]
    return agency


def src_ct_openpayroll(f: Fetcher) -> list[dict]:
    base = "https://data.ct.gov/resource/9m78-yc88.json"
    where = ("upper(job_cd_descr) like '%COACH%' or upper(job_cd_descr) like '%ATHL%' "
             "or upper(job_cd_descr) like '%FOOTBALL%' or upper(department) like '%FOOTBALL%'")
    params = {
        "$select": "calendar_year,agency,department,deptid,emplid_empl_rcd,first_name,middle_initial,last_name,"
                   "job_cd_descr,sum(tot_gross) as gross,max(annual_rate) as rate",
        "$where": where,
        "$group": "calendar_year,agency,department,deptid,emplid_empl_rcd,first_name,middle_initial,last_name,job_cd_descr",
        "$order": "calendar_year,agency,last_name,first_name",
    }
    rows = f.soda(base, params, "ct-9m78") or []
    out = []
    for r in rows:
        name = " ".join(x for x in (r.get("first_name"), r.get("middle_initial"), r.get("last_name")) if x)
        out.append(dict(
            employer=ct_employer(r.get("agency", ""), r.get("department"), r.get("deptid")),
            name=display_name(name), title=r.get("job_cd_descr"), department=r.get("department"),
            year=to_int(r.get("calendar_year")), year_basis="calendar",
            pay=money(r.get("gross")), pay_type="gross_paid", annual_rate=money(r.get("rate")),
        ))
    return out


def src_ct_fy2010(f: Fetcher) -> list[dict]:
    base = "https://data.ct.gov/resource/ajs4-6pgz.json"
    params = {
        "$select": "fiscal_year,agency_description,dept_description,name,job_description,sum(earnings_amt) as gross",
        "$where": "upper(job_description) like '%COACH%' or upper(job_description) like '%ATHL%' "
                  "or upper(job_description) like '%FOOTBALL%'",
        "$group": "fiscal_year,agency_description,dept_description,name,job_description",
        "$order": "fiscal_year,name",
    }
    rows = f.soda(base, params, "ct-ajs4") or []
    return [dict(
        employer=ct_employer(r.get("agency_description", ""), r.get("dept_description")),
        name=display_name(r.get("name")), title=r.get("job_description"), department=r.get("dept_description"),
        year=to_int(r.get("fiscal_year")), year_basis="fiscal", pay=money(r.get("gross")), pay_type="gross_paid",
        annual_rate=None,
    ) for r in rows]


def src_ia(f: Fetcher) -> list[dict]:
    url = "https://idh-be.iowa.gov/api/v1/datasets/1001/rows.csv"
    path = f.get(url, f.path_for("ia-1001", ".zip"))
    if not path:
        return []
    out = []
    with zipfile.ZipFile(path) as z:
        member = next(n for n in z.namelist() if n.lower().endswith(".csv"))
        with z.open(member) as fh:
            for r in csv.DictReader(io.TextIOWrapper(fh, encoding="utf-8", errors="replace")):
                title = r.get("employee_position")
                if not athletic_title(title):
                    continue
                out.append(dict(
                    employer=r.get("department_name"), name=display_name(r.get("employee_name")), title=title,
                    department=r.get("sub_organization_name") or None, year=to_int(r.get("fiscal_year")),
                    year_basis="fiscal", pay=money(r.get("employee_salary")), pay_type="total_paid",
                    annual_rate=money(r.get("employee_base_salary")) if "YR" in (r.get("employee_base_salary") or "") else None,
                ))
    return out


def src_ga(f: Fetcher) -> list[dict]:
    url = "https://open.ga.gov/export/SalaryTravelDataExportAllYears.zip"
    path = f.get(url, f.path_for("ga-all-years", ".zip"), timeout=1800)
    if not path:
        return []
    out = []
    with zipfile.ZipFile(path) as z:
        member = next(n for n in z.namelist() if n.lower().endswith((".txt", ".csv")))
        with z.open(member) as fh:
            for r in csv.DictReader(io.TextIOWrapper(fh, encoding="latin-1")):
                title = r.get("TITLE")
                if not athletic_title(title):
                    continue
                org = r.get("ORGANIZATION") or ""
                if re.search(r"board of education|school|r\.e\.s\.a", org, re.I):
                    continue
                out.append(dict(
                    employer=org, name=display_name(r.get("NAME")), title=title, department=None,
                    year=to_int(r.get("FISCAL_YEAR")), year_basis="fiscal", pay=money(r.get("SALARY")),
                    pay_type="total_paid", annual_rate=None,
                ))
    return out


def src_ma(f: Fetcher) -> list[dict]:
    base = "https://cthru.data.socrata.com/resource/9ttk-7vz6.json"
    params = {
        "$select": "year,name_first,name_last,department_division,department_code,department_location_zip_code,"
                   "position_title,pay_total_actual,annual_rate",
        "$where": "(upper(position_title) like '%COACH%' or upper(position_title) like '%ATHLET%' "
                  "or upper(position_title) like '%FOOTBALL%')",
        "$order": "year,name_last,name_first",
    }
    rows = f.soda(base, params, "ma-9ttk") or []
    out = []
    for r in rows:
        emp = r.get("department_division") or ""
        if r.get("department_code") == "UMS":  # the UMass system names the campus in the location field
            emp = r.get("department_location_zip_code") or emp
        out.append(dict(
            employer=emp, name=display_name(f"{r.get('name_last', '')}, {r.get('name_first', '')}"),
            title=r.get("position_title"), department=None, year=to_int(r.get("year")), year_basis="calendar",
            pay=money(r.get("pay_total_actual")), pay_type="gross_paid", annual_rate=money(r.get("annual_rate")),
        ))
    return out


def _xlsx_rows(path: Path, header_contains: str):
    import openpyxl
    wb = openpyxl.load_workbook(path, read_only=True, data_only=True)
    for ws in wb.worksheets:
        header = None
        for row in ws.iter_rows(values_only=True):
            if header is None:
                cells = [str(c or "").replace("\n", " ").strip() for c in row]
                if any(header_contains.lower() == c.lower() for c in cells):
                    header = cells
                continue
            if not any(row):
                continue
            yield dict(zip(header, row))
        if header:
            return


NE_FILES = [
    (2027, "https://docs.nebraska.edu/unop/docs/Business%20and%20Finance/budget-salary/2026-2027/"
           "Budgeted%20Employees%20as%20of%20July%201%202026.xlsx"),
    (2026, "https://docs.nebraska.edu/unop/docs/Business%20and%20Finance/budget-salary/2025-2026/"
           "3%20Budgeted%20Employees%20as%20of%20July%201%202025.xlsx"),
]


def src_ne(f: Fetcher) -> list[dict]:
    out = []
    for fy, url in NE_FILES:
        path = f.get(url, f.path_for(f"ne-budgeted-fy{fy}", ".xlsx"))
        if not path:
            continue
        for r in _xlsx_rows(path, "Employee"):
            title, dept = r.get("Position"), r.get("Department")
            if not athletic_title(title, dept):
                continue
            sal_key = next((k for k in r if k and k.lower().startswith("budgeted")), None)
            out.append(dict(
                employer=r.get("Campus"), name=display_name(r.get("Employee")), title=title, department=dept,
                year=fy, year_basis="fiscal", pay=money(r.get(sal_key)) if sal_key else None,
                pay_type="budgeted_salary", annual_rate=money(r.get(sal_key)) if sal_key else None,
                source_url=url,
            ))
    return out


OSU_BASE = "https://apps.hr.osu.edu/public/documents/salaries/"
OSU_SALARIES = {2026: "2026-Salaries-Combined.xlsx", 2025: "2025-Salaries-Combined-v3.xlsx",
                2024: "2024-Salaries-Combined.xlsx", 2023: "2023-Salaries-Combined.xlsx",
                2022: "2022-Salaries-Combined.xlsx"}
OSU_EARNINGS = {2025: "2025-Earnings-Combined.xlsx", 2024: "2024-Earnings-Combined.xlsx",
                2023: "2023-Earnings-Combined.xlsx", 2022: "2022-Earnings-Combined.xlsx",
                2021: "2021-Earnings-Combined.xlsx"}


def _osu_dept(cc: str | None) -> str | None:
    if not cc:
        return None
    return re.sub(r"^CC\d+\s+", "", str(cc)).strip()


def src_oh_osu(f: Fetcher) -> list[dict]:
    out = []
    for year, fn in OSU_SALARIES.items():
        url = OSU_BASE + fn
        path = f.get(url, f.path_for(f"osu-salaries-{year}", ".xlsx"))
        if not path:
            continue
        for r in _xlsx_rows(path, "Job Profile"):
            dept = _osu_dept(r.get("Cost Center"))
            title = r.get("Job Profile")
            if not (dept and dept.lower().startswith("athletics")) or not athletic_title(title, dept):
                continue
            hourly = str(r.get("Pay Rate Type") or "").lower().startswith("hour")
            out.append(dict(
                employer="The Ohio State University",
                name=display_name(f"{r.get('Preferred Last Name', '')}, {r.get('Preferred First Name', '')}"),
                title=title, department=dept, year=year, year_basis="snapshot",
                pay=None if hourly else money(r.get("Base Pay (Position)")), pay_type="base_salary",
                annual_rate=None if hourly else money(r.get("Base Pay (Position)")), source_url=url,
            ))
    for year, fn in OSU_EARNINGS.items():
        url = OSU_BASE + fn
        path = f.get(url, f.path_for(f"osu-earnings-{year}", ".xlsx"))
        if not path:
            continue
        for r in _xlsx_rows(path, "Gross Pay"):
            dept = _osu_dept(r.get("Cost Center"))
            title = r.get("Job Profile Name")
            if not (dept and dept.lower().startswith("athletics")) or not athletic_title(title, dept):
                continue
            out.append(dict(
                employer="The Ohio State University",
                name=display_name(f"{r.get('Last Name - Legal', '')}, {r.get('First Name - Preferred', '')}"),
                title=title, department=dept, year=year, year_basis="calendar",
                pay=money(r.get("Gross Pay")), pay_type="gross_paid", annual_rate=None, source_url=url,
            ))
    return out


def src_wa_2010(f: Fetcher) -> list[dict]:
    base = "https://data.wa.gov/resource/y3ds-rkew.json"
    params = {
        "$where": "upper(jobtitle) like '%COACH%' or upper(jobtitle) like '%ATHLET%' or upper(jobtitle) like '%FOOTBALL%'",
        "$order": "agencytitle,employeename",
    }
    rows = f.soda(base, params, "wa-y3ds") or []
    out = []
    for r in rows:
        for y in (2010, 2011, 2012, 2013):
            pay = money(r.get(f"salary{y}"))
            if not pay:
                continue
            out.append(dict(
                employer=r.get("agencytitle"), name=display_name(r.get("employeename")), title=r.get("jobtitle"),
                department=None, year=y, year_basis="calendar", pay=pay, pay_type="gross_paid", annual_rate=None,
            ))
    return out


# --------------------------------------------------------------------------- sources added 2026-12-16

def _cells(row_html: str) -> list[str]:
    import html as _html
    return [_html.unescape(re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", c))).strip()
            for c in re.findall(r"<t[dh][^>]*>(.*?)</t[dh]>", row_html, re.S)]


def html_table_rows(text: str) -> list[list[str]]:
    return [_cells(r) for r in re.findall(r"<tr[^>]*>(.*?)</tr>", text, re.S)]


def pdf_text(path: Path, *args: str) -> str:
    """pdftotext -layout output (cached next to the PDF)."""
    import subprocess
    out = path.with_suffix(path.suffix + (".raw" if "-raw" in args else "") + ".txt")
    if not out.exists() or out.stat().st_mtime < path.stat().st_mtime:
        subprocess.run(["pdftotext", *(args or ("-layout",)), str(path), str(out)], check=True,
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    return out.read_text(errors="replace")


# PennWATCH: one plain form POST per as-of date returns every PASSHE row (agency 90). There is no campus
# column, so rows are assigned to a PASSHE football program by name against that program's staff lists.
PA_URL = "https://pennwatch.pa.gov/Employees/Salaries"
PASSHE_PROGRAMS = ["ncaa-65", "ncaa-106", "ncaa-143", "ncaa-197", "ncaa-209", "ncaa-307", "ncaa-339",
                   "ncaa-360", "ncaa-423", "ncaa-638", "ncaa-643", "ncaa-765"]


def parse_pennwatch(text: str) -> list[dict]:
    out = []
    for c in html_table_rows(text):
        if len(c) < 6 or c[0] == "Last Name":
            continue
        last, first, pos, annual, wage, _area = c[:6]
        out.append(dict(name=display_name(f"{last}, {first}"), title=pos, annual=money(annual) if annual else None,
                        hourly=bool(wage)))
    return out


def src_pa_pennwatch(f: Fetcher) -> list[dict]:
    form = f.request("GET", PA_URL, f.path_for("pa-pennwatch-form", ".html"))
    if not form:
        return []
    t = form.read_text(errors="replace")
    dates = re.findall(r'<option[^>]*value="(\d+/\d+/\d{4})"', t)
    fall = sorted({d for d in dates if d.startswith("11/15/")}, key=lambda d: d[-4:])
    token = None
    out = []
    for d in fall:
        year = int(d[-4:])
        dest = f.path_for(f"pa-pennwatch-90-{year}-11", ".html")
        if not dest.exists() or f.refresh:
            if token is None:  # a fresh token, with the session's antiforgery cookie
                live_path = f.path_for("pa-pennwatch-form-live", ".html")
                live_path.unlink(missing_ok=True)  # never a cached token
                live = f.request("GET", PA_URL, live_path)
                if live:
                    m = re.search(r'name="__RequestVerificationToken" type="hidden" value="([^"]+)"', live.read_text())
                    token = m.group(1) if m else None
                if not token:
                    break
            data = {"LastName": "", "FirstName": "", "SelectedAgency": "90", "SelectedMonthlyRange": "All",
                    "SelectedAsOfDate": d, "__RequestVerificationToken": token}
            if not f.request("POST", PA_URL + "?handler=ExecuteSearch", dest, data=data):
                continue
        for r in parse_pennwatch(dest.read_text(errors="replace")):
            if not athletic_title(r["title"]):
                continue
            out.append(dict(employer=None, name=r["name"], title=r["title"], department=None, year=year,
                            year_basis="snapshot", pay=None if r["hourly"] else r["annual"],
                            pay_type="annual_salary", annual_rate=None if r["hourly"] else r["annual"]))
    return out


# UNC System salary database: accept the notice (POST action=agree sets PHPSESSID), then ajax.php returns
# every row matching a filter as JSON. Current quarterly snapshot only.
NC_BASE = "https://uncdm.northcarolina.edu/salaries/"
NC_QUERIES = ["department=Football", "department=Athlet", "position=Coach", "position=Football", "position=Strength"]


def nc_snapshot_year(index_html: str) -> int:
    m = re.search(r"as of \w+ \d{1,2}, (\d{4})", index_html)
    return int(m.group(1)) if m else int(time.strftime("%Y"))


def parse_unc_json(text: str) -> list[dict]:
    d = json.loads(text)
    names = d.get("names") or ["campus", "first", "last", "department", "position", "salary"]
    return [dict(zip(names, r)) for r in d.get("data") or []]


def src_nc_unc(f: Fetcher) -> list[dict]:
    stamp = time.strftime("%Y-%m")
    agree = f.request("POST", NC_BASE + "index.php", f.path_for(f"nc-unc-agree-{stamp}", ".html"), data={"action": "agree"})
    if not agree:
        return []
    year = nc_snapshot_year(agree.read_text(errors="replace"))
    out, seen = [], set()
    for q in NC_QUERIES:
        p = f.request("GET", f"{NC_BASE}ajax.php?type=json&{q}", f.path_for(f"nc-unc-{year}-{stamp}-{q.replace('=', '-')}", ".json"))
        if not p:
            continue
        for r in parse_unc_json(p.read_text(errors="replace")):
            key = (r.get("campus"), r.get("first"), r.get("last"), r.get("position"), r.get("department"))
            if key in seen:
                continue
            seen.add(key)
            out.append(dict(employer=r.get("campus"), name=display_name(f"{r.get('last', '')}, {r.get('first', '')}"),
                            title=r.get("position"), department=(r.get("department") or "").strip() or None, year=year,
                            year_basis="snapshot", pay=money(r.get("salary")), pay_type="base_salary",
                            annual_rate=money(r.get("salary"))))
    return out


# Transparent Utah (State Auditor): one JSON per entity and fiscal year; several rows per person (one per
# fund and pay category), so pay is the sum of the non-benefit rows. Large entities are static files in a
# public bucket; the others come from the site's query service (a plain GET).
UT_QUERY = "https://tu-query-handler-prod-778714388561.us-west3.run.app/"
UT_BUCKET = "https://storage.googleapis.com/tu-large-entity-data-response-bucket/entity_compensation/"
UT_LARGE = {1, 3, 5, 17, 35, 45, 57, 73, 207, 259, 263, 331}
UT_ENTITIES = {3: "University of Utah", 5: "Weber State University", 7: "Utah State University",
               15: "Utah Tech University", 19: "Southern Utah University", 11: "Snow College"}


def aggregate_utah(rows: list[dict], employer: str, fy: int) -> list[dict]:
    pay: dict[tuple, float] = defaultdict(float)
    dept: dict[tuple, str] = {}
    for r in rows:
        title = (r.get("title") or "").strip()
        orgs = " / ".join(x for x in (r.get("org2"), r.get("org3"), r.get("org4")) if x and x != "AVAILABLE")
        if not athletic_title(title, orgs):
            continue
        key = (r.get("employee_name") or "", title)
        dept.setdefault(key, orgs or None)
        if (r.get("cat1") or "").lower() != "benefits":
            pay[key] += float(r.get("net_amount") or 0)
        else:
            pay.setdefault(key, 0.0)
    return [dict(employer=employer, name=display_name(n), title=t, department=dept[(n, t)], year=fy, year_basis="fiscal",
                 pay=round(v, 2) or None, pay_type="gross_paid", annual_rate=None) for (n, t), v in pay.items()]


def src_ut(f: Fetcher) -> list[dict]:
    ent = f.request("GET", UT_QUERY + "?function=getAvailableEntitiesByYearPY&parameter=[]",
                    f.path_for(f"ut-entities-{time.strftime('%Y-%m')}", ".json"))
    if not ent:
        return []
    years = defaultdict(set)
    for e in json.loads(ent.read_text()):
        years[e["entity_id"]].add(e["fiscal_year"])
    out = []
    for eid, employer in UT_ENTITIES.items():
        for fy in sorted(years.get(eid, ())):
            if eid in UT_LARGE:
                url = f"{UT_BUCKET}{eid}/{fy}.json"
            else:
                url = UT_QUERY + "?function=getEntityCompensation&parameter=" + quote(
                    json.dumps({"entity_name": str(eid), "fiscal_year": str(fy)}, separators=(",", ":")))
            p = f.get(url, f.path_for(f"ut-{eid}-{fy}", ".json"), timeout=1800)
            if not p:
                continue
            try:
                rows = json.loads(p.read_text())
            except json.JSONDecodeError:
                print(f"  bad JSON for Utah entity {eid} FY{fy}", file=sys.stderr)
                continue
            out.extend(aggregate_utah(rows if isinstance(rows, list) else [], employer, fy))
    return out


# South Carolina state salaries ($50,000 and up): a Drupal view, paged plain GETs per agency and state job class.
SC_URL = "https://admin.sc.gov/transparency/state-salaries"
SC_AGENCIES = {"42091": "CLEMSON UNIVERSITY", "42681": "COASTAL CAROLINA UNIVERSITY", "41876": "THE CITADEL",
               "42806": "UNIVERSITY OF SOUTH CAROLINA"}
SC_JOBS = {"41911": "ATHLETICS COACH", "42251": "ASSISTANT COACH", "42086": "ATHLETICS DIRECTOR",
           "42011": "ATHLETICS ADMINISTRATOR", "42501": "ATHLETIC TRAINER"}


def parse_sc_page(text: str) -> tuple[list[dict], int | None]:
    rows = []
    for c in html_table_rows(text):
        if len(c) < 5 or c[0].startswith("Last Name"):
            continue
        rows.append(dict(last=c[0], first=c[1], agency=c[2], title=c[3], pay=money(c[4]), bonus=money(c[5]) if len(c) > 5 else None))
    m = re.search(r"Last Updated:\s*(?:<[^>]+>\s*)*([A-Z][a-z]+ \d{1,2}, (\d{4}))", text)
    return rows, int(m.group(2)) if m else None


def src_sc(f: Fetcher) -> list[dict]:
    stamp = time.strftime("%Y-%m")
    out = []
    for aid, agency in SC_AGENCIES.items():
        for jid in SC_JOBS:
            page = 0
            while page < 50:
                url = f"{SC_URL}?firstname=&lastname=&agency={aid}&job={jid}&page={page}"
                t = f.text(url, f"sc-{stamp}-{aid}-{jid}-{page}")
                if not t:
                    break
                rows, year = parse_sc_page(t)
                for r in rows:
                    out.append(dict(employer=r["agency"] or agency, name=display_name(f"{r['last']}, {r['first']}"),
                                    title=r["title"], department=None, year=year or int(stamp[:4]), year_basis="snapshot",
                                    pay=r["pay"], pay_type="total_compensation", annual_rate=None))
                if not rows or f"page={page + 1}" not in t:
                    break
                page += 1
    return out


# Arkansas: each public university files its operating (position) budget with the Division of Higher
# Education (Ark. Code 25-1-118), posted as https://adhe.edu/File/<INST>%20FY<yy>.pdf. Budgeted positions,
# not paid earnings. Every institution lays its PDF out differently, so each has its own line pattern;
# the sport comes from the department header or the fund/org code where the title does not name it.
AR_FILE = "https://adhe.edu/File/{inst}%20FY{yy}.pdf"
AR_YEARS = range(22, 28)
_N = r"[A-Z][A-Za-z'\-. ]*?"
AR_LAYOUTS: dict[str, dict] = {
    # P00014266 Assistant Football Coach - Chad Lunsford      250,000.00
    "UAF": dict(employer="University of Arkansas, Fayetteville", name="first_last",
                rx=r"P\d{8}\s+(?P<title>.+?) - (?P<name>[A-Z][A-Za-z'\-. ]+?)\s{2,}(?:[A-Za-z\- ]+Salaries\s+)?(?P<pay>[\d,]+(?:\.\d\d)?)\b",
                dept_rx=r"CC\d+ UAF \| \w+ \| (?P<dept>.+?)\s{2,}"),
    # A00186     1 JONES, LYLE A.     2443 HEAD FOOTBALL COACH    12.0    100%      255,265        263,434
    "ASUJ": dict(employer="Arkansas State University", name="last_first",
                 rx=r"^\s*A\d{5}\s+\d+\.?\s+(?P<name>[A-Z][A-Z'\-. ]+,\s*[A-Z][A-Z'\-. ]*?)\s+\d{4}\s+(?P<title>[A-Z].+?)\s+\d+(?:\.\d+)?\s+[\d.]+%\s+[\d,]+\s+(?P<pay>[\d,]+)\s*$",
                 header_rx=r"^\s*Department Name\s{2,}(?P<dept>\S.*?)\s*$"),
    #          NATHAN BROWN          HEAD COACH FOOTBALL          620100      40,055 228,888
    "UCA": dict(employer="University of Central Arkansas", name="first_last",
                rx=r"^\s{8,}(?P<name>[A-Z][A-Z'\-.]+(?: [A-Z][A-Z'\-.]+)+)\s{2,}(?P<title>[A-Z][A-Z0-9/&'\-., ]+?)\s{2,}\d{6}\s+(?:[\d,]+\s+)*(?P<pay>[\d,]+)\s*$"),
    #  401011    Roy Thompson    Head Coach    150000 182010 ATFTBM  0.00 ... 89,096.00
    "ATU": dict(employer="Arkansas Tech University", name="first_last", sum_lines=True,
                rx=[r"^\s*\d{6}\s+(?P<name>[A-Z][A-Za-z'\-.]+(?: [A-Za-z'\-.]+)+?)\s{2,}(?P<title>\S.*?)\s{2,}\d{6}\s+\d{6}\s+(?P<code>[A-Z0-9]{6})\s+.*?(?P<pay>[\d,]+\.\d\d)\s*$",
                    # FY24 layout: position, name, title, program code, fund, org, then the amount columns
                    r"^\s*\d{6}\s+(?P<name>[A-Z][A-Za-z'\-.]+(?: [A-Za-z'\-.]+)+?)\s{2,}(?P<title>\S.*?)\s{2,}[A-Z]{2}\d{4}\s+\d{6}\s+\d{6}\s+(?P<pay>[\d,]+\.\d\d)"],
                code_dept={"ATFTBM": "Football"}),
    # 1   HAMPTON, ALONZO    HEAD COACH    120_91_91060000_50117     A   165,711   165,711
    "UAPB": dict(employer="University of Arkansas at Pine Bluff", name="last_first",
                 rx=r"^\s*\d+\s+(?P<name>[A-Z][A-Z'\-. ]+,\s*[A-Z][A-Z'\-. ]*?)\s{2,}(?P<title>\S.*?)\s{2,}(?:\d{3}_\d{2}_\d{8}_\d{5}|CC\d{6})\s+\w\s+[\d,]+\s+(?P<pay>[\d,]+)\s*$",
                 header_rx=r"^ACCOUNT NAME\s*:\s*(?P<dept>.+?)\s*(?:\(|$)"),
    # 020   12-MOS G. GOFF   M   NC   90   HEAD FOOTBALL COACH/   FD101  CC001275  50000  SC0849   29,000  29,000
    "UAM": dict(employer="University of Arkansas at Monticello", name="first_last",
                rx=r"^\s*\d{3}\s+\d+-MOS\s+(?P<name>[A-Z]\.(?:\s?[A-Z]\.)*\s+[A-Z][A-Z'\-]+(?: [A-Z][A-Z'\-]+)?)\s+\w\s+\w+\s+\w+\s+(?P<title>\S.*?)\s{2,}FD\d+\s+.*?(?P<pay>[\d,]+)\s*$"),
    # 310000-610000-3020   Fitzgerald, Pat    U00009    Coach    22%    14,995
    "HSU": dict(employer="Henderson State University", name="last_first",
                rx=[r"^(?P<code>\d{6}-\d{6})-\d{4}\s+(?P<name>[A-Z][A-Za-z'\-]+(?: [A-Za-z'\-]+)*, [A-Z][A-Za-z'\-. ]*?)\s{2,}U\d{5}\s+(?P<title>\S.*?)\s{2,}.*?(?P<pay>[\d,]+)\s*$",
                    # FY22 layout: org, account, account name, NAME,FIRST, title, prior and current salary
                    r"^\s*\d{5}\s+\d{4}\s+.+?SALARIES\s+(?P<name>[A-Z][A-Z'\-]+(?: [A-Z'\-]+)*,\s*[A-Z][A-Z'\-. ]*?)\s{2,}(?P<title>\S.*?)\s{2,}[\d,]+\s+(?P<pay>[\d,]+)\s*$"],
                code_dept={"310000-610000": "Football"}),
}


def parse_ar_budget(text: str, inst: str, fy: int) -> list[dict]:
    lay = AR_LAYOUTS[inst]
    rxs = [re.compile(x) for x in (lay["rx"] if isinstance(lay["rx"], list) else [lay["rx"]])]
    hdr = re.compile(lay["header_rx"]) if lay.get("header_rx") else None
    drx = re.compile(lay["dept_rx"]) if lay.get("dept_rx") else None
    dept = None
    acc: dict[tuple, dict] = {}
    for line in text.splitlines():
        if hdr:
            h = hdr.search(line)
            if h:
                dept = h.group("dept").strip()
                continue
        m = next((mm for mm in (x.search(line) for x in rxs) if mm), None)
        if not m:
            continue
        name = re.sub(r"\s+", " ", m.group("name")).strip(" ,")
        name = re.sub(r"^(?:Mr|Ms|Mrs|Dr)\.?\s+", "", name)
        title = re.sub(r"\s+", " ", m.group("title")).strip(" /")
        if re.search(r"\bvacant\b|\bTBD\b|new position", name + " " + title, re.I):
            continue
        d = dept
        if drx:
            dm = drx.search(line)
            d = dm.group("dept").strip() if dm else None
        if lay.get("code_dept") and "code" in m.groupdict():
            d = lay["code_dept"].get(m.group("code"), d if hdr else None)
        if not athletic_title(title, d):
            continue
        pay = money(m.group("pay"))
        key = (name, title)
        if key in acc and lay.get("sum_lines"):
            acc[key]["pay"] = round((acc[key]["pay"] or 0) + (pay or 0), 2)
            if d and not acc[key]["department"]:
                acc[key]["department"] = d
            continue
        if key in acc and (acc[key]["pay"] or 0) >= (pay or 0):
            continue
        acc[key] = dict(employer=lay["employer"], name=display_name(name), title=title.title() if title.isupper() else title,
                        department=d, year=fy, year_basis="fiscal", pay=pay or None, pay_type="budgeted_salary",
                        annual_rate=None)
    return list(acc.values())


def src_ar_adhe(f: Fetcher) -> list[dict]:
    out = []
    for inst in AR_LAYOUTS:
        for yy in AR_YEARS:
            url = AR_FILE.format(inst=inst, yy=yy)
            p = f.get(url, f.path_for(f"ar-{inst.lower()}-fy{yy}", ".pdf"))
            if not p:
                continue
            text = pdf_text(p)
            if len(text.strip()) < 1000:  # a scanned PDF with no text layer
                continue
            for r in parse_ar_budget(text, inst, 2000 + yy):  # ADHE files each budget under its fiscal year
                r["source_url"] = url
                out.append(r)
    return out


# Every candidate source that was evaluated. "fetch" is set for the ones this script downloads;
# the others carry the reason they are not used, so the decision is visible in salary_sources.json.
SOURCES: list[dict] = [
    dict(id="ct-openpayroll", state="CT", fetch=src_ct_openpayroll,
         publisher="Connecticut Office of the State Comptroller (OpenPayroll), data.ct.gov",
         url="https://data.ct.gov/d/9m78-yc88", terms="Public Domain (license shown on the dataset)",
         attribution="Source: Connecticut Office of the State Comptroller, OpenPayroll (data.ct.gov dataset 9m78-yc88)."),
    dict(id="ct-payroll-fy2010", state="CT", fetch=src_ct_fy2010,
         publisher="Connecticut Office of the State Comptroller, data.ct.gov",
         url="https://data.ct.gov/d/ajs4-6pgz", terms="Public Domain (license shown on the dataset)",
         attribution="Source: Connecticut Office of the State Comptroller payroll FY2010-FY2014 (data.ct.gov dataset ajs4-6pgz)."),
    dict(id="ia-salary-book", state="IA", fetch=src_ia,
         publisher="Iowa Department of Administrative Services, Iowa Data Hub",
         url="https://data.iowa.gov/catalog/dataset/1001", terms="CC BY 4.0 (attribution required)",
         attribution="Source: State of Iowa Salary Book, Iowa Department of Administrative Services, Iowa Data Hub, licensed CC BY 4.0."),
    dict(id="ga-open-georgia", state="GA", fetch=src_ga,
         publisher="Georgia Department of Audits and Accounts, Open.Georgia.gov",
         url="https://open.ga.gov/download.html",
         terms="Public record compiled under O.C.G.A. 50-6-27; no explicit reuse license; files provided 'at your own risk'.",
         attribution="Source: Georgia Department of Audits and Accounts, Open Georgia salary and travel data."),
    dict(id="ma-cthru", state="MA", fetch=src_ma,
         publisher="Office of the Comptroller of the Commonwealth of Massachusetts (CTHRU Statewide Payroll)",
         url="https://cthru.data.socrata.com/d/9ttk-7vz6",
         terms="Public record under the Massachusetts public records law, published as open data; no reuse restriction.",
         attribution="Source: Office of the Comptroller of the Commonwealth of Massachusetts, CTHRU Statewide Payroll."),
    dict(id="ne-budgeted-employees", state="NE", fetch=src_ne,
         publisher="University of Nebraska System, Budget & Planning",
         url="https://nebraska.edu/offices/business-finance/budget-and-planning/budgeted-employees-as-of-july-1",
         terms="Public record published by the university; no restriction stated.",
         attribution="Source: University of Nebraska System, Budgeted Employees as of July 1."),
    dict(id="oh-osu-hr", state="OH", fetch=src_oh_osu,
         publisher="The Ohio State University, Office of Human Resources",
         url="https://apps.hr.osu.edu/salaries/",
         terms="Public record published by the university; no restriction stated.",
         attribution="Source: The Ohio State University Office of Human Resources, salary and earnings files."),
    dict(id="wa-salaries-2010", state="WA", fetch=src_wa_2010,
         publisher="State of Washington Open Data (data.wa.gov)", url="https://data.wa.gov/d/y3ds-rkew",
         terms="Public Domain (license shown on the dataset)",
         attribution="Source: State of Washington, State Employee Salaries by Calendar Year (data.wa.gov dataset y3ds-rkew)."),
    dict(id="pa-pennwatch-passhe", state="PA", fetch=src_pa_pennwatch, roster="assign", assign_programs=PASSHE_PROGRAMS,
         publisher="Commonwealth of Pennsylvania, PennWATCH (Employee Salaries), agency 90 'System of Higher Education' (PASSHE)",
         url="https://pennwatch.pa.gov/Employees/Salaries",
         terms="Public record under Act 18 of 2012; site footer 'Copyright Commonwealth of Pennsylvania. All rights reserved', "
               "no explicit data license. The salaries themselves are a statutory public record.",
         attribution="Source: Commonwealth of Pennsylvania, PennWATCH employee salaries (System of Higher Education).",
         notes="One snapshot per year (the 11/15 as-of date). No campus column: athletics rows are assigned to a PASSHE "
               "football program only when the name appears on exactly one PASSHE program's football staff lists "
               "(season roster pages, archives, live staff page, resolved stints)."),
    dict(id="nc-unc-salaries", state="NC", fetch=src_nc_unc, roster="flag",
         publisher="UNC System Office, UNC Salary Information Database", url="https://uncdm.northcarolina.edu/salaries/index.php",
         terms="The site states 'Employee salaries are public'; no license or reuse restriction stated.",
         attribution="Source: The University of North Carolina System Office, UNC Salary Information Database.",
         notes="Current quarterly snapshot only (base salary); each rerun in a new month adds that quarter's snapshot."),
    dict(id="ut-transparent-utah-v2", state="UT", fetch=src_ut, roster="flag",
         publisher="Utah Office of the State Auditor, Transparent Utah (entity compensation)", url="https://transparent.utah.gov/",
         terms="CC BY 4.0 (site footer: 'Certain rights reserved, data may be used (CC BY 4.0)')",
         attribution="Source: Utah Office of the State Auditor, Transparent Utah, licensed CC BY 4.0.",
         notes="Replaces the earlier HTTP 500 skip: the new site's GET endpoints work. Pay is the fiscal-year sum of "
               "salary and wage rows (benefits excluded). Utah, USU and Weber titles carry no sport, so football is set "
               "from the program's staff lists (roster_match)."),
    dict(id="sc-state-salaries", state="SC", fetch=src_sc, roster="flag",
         publisher="South Carolina Department of Administration, Division of State Human Resources, State Salaries",
         url="https://admin.sc.gov/transparency/state-salaries",
         terms="Published under the SC Freedom of Information Act (compensation of $50,000 or more); no reuse restriction stated. "
               "The page cautions against using the data for comparisons.",
         attribution="Source: South Carolina Department of Administration, State Salaries.",
         notes="Current snapshot only; employees paid $50,000 or more. Titles are generic state classes with no sport, so "
               "football is set from the program's staff lists (roster_match). University totals exclude foundation-paid "
               "compensation (e.g. Clemson's head coach shows only the state-paid portion). South Carolina State is not listed."),
    dict(id="ar-adhe-budgets", state="AR", fetch=src_ar_adhe, roster="flag",
         publisher="Arkansas Division of Higher Education (ADHE), institutional operating/position budgets (Ark. Code 25-1-118)",
         url="https://adhe.edu/File/UAF%20FY27.pdf",
         terms="Public budget documents posted by a state agency; no license or reuse restriction stated.",
         attribution="Source: Arkansas Division of Higher Education, institutional operating budgets.",
         notes="Budgeted positions, not paid earnings; pay is the line's budgeted salary (ATU: summed over its fund lines). "
               "Parsed: UAF, ASUJ, UCA, ATU, UAPB, UAM (first initials only), HSU (text PDFs only; FY23-FY24 are scans). "
               "SAUM (Southern Arkansas) budgets have no named coach lines. Generic titles ('Head Coach', 'Coach') are tied to "
               "football by department header, fund code or the program's staff lists (roster_match)."),
    dict(id="ar-transparency", state="AR", publisher="Arkansas Transparency (transparency.arkansas.gov), Employee Salaries",
         url="https://transparency.arkansas.gov/employee_compensation.php?tab=byagency", terms="Not reached",
         skipped="CSV export answers with an AWS WAF bot challenge (x-amzn-waf-action: challenge) and robots.txt disallows "
                 "/ajax.php, which the table uses. Blocked; not worked around."),
    dict(id="ar-budgetua", state="AR", publisher="University of Arkansas BudgetUA", url="https://budgetua.uark.edu/",
         terms="Public record", skipped="ASP.NET postback search, data as of 2023-08-31; the same UAF positions are in the ADHE "
                                       "budget PDFs, which cover more years."),
    # Evaluated and not used.
    dict(id="mn-transparency", state="MN", publisher="Minnesota Management & Budget (Transparency MN)",
         url="https://mn.gov/mmb/transparency-mn/payrolldata.jsp", terms="Public data under the MN Government Data Practices Act",
         skipped="Checked FY2025: Minnesota State coaches are classified under faculty titles (e.g. 'State University Faculty'); "
                 "no coach or football title exists, so athletics staff cannot be identified. University of Minnesota is not included."),
    dict(id="ut-transparent-utah", state="UT", publisher="Utah State Auditor, Transparent Utah",
         url="https://old.transparent.utah.gov/entity_comp.php", terms="CC BY 4.0 (site footer)",
         skipped="The downloader's query service returned HTTP 500 for compensation requests on 2026-12-16; retry later."),
    dict(id="ri-transparency", state="RI", publisher="RI Department of Administration, State Employee Payroll Search",
         url="https://transparency.ri.gov/payroll/", terms="Official state public record",
         skipped="robots.txt disallows all paths for general user agents."),
    dict(id="nm-unm-sunshine", state="NM", publisher="University of New Mexico, Sunshine Portal Salary Book",
         url="https://sunshine.unm.edu/salary-book/salary-by-employee-name.html", terms="Public record (NMSA 10-16D)",
         skipped="robots.txt disallows /salary-book/ and /cache/ for all user agents."),
    dict(id="ca-transparent-california", state="CA", publisher="Transparent California (Nevada Policy Research Institute)",
         url="https://transparentcalifornia.com/", terms="Not confirmed",
         skipped="Third-party aggregator; reuse terms could not be confirmed and downloads may need an account."),
    dict(id="nv-transparent-nevada", state="NV", publisher="Transparent Nevada (Nevada Policy Research Institute)",
         url="https://transparentnevada.com/salaries/university-nevada-reno/", terms="No reuse license found (disclaimer page only)",
         skipped="Third-party aggregator with no stated reuse license; NSHE data also stops in 2021."),
    dict(id="fl-college-salaries", state="FL", publisher="Florida DMS, State of Florida College Salaries",
         url="https://college-salaries.myflorida.com/", terms="Florida Public Records Law (Ch. 119)",
         skipped="Covers Florida College System only (no registry football programs); export is client-side. "
                 "The State University System feed (Board of Governors) was unreachable."),
    dict(id="in-gateway", state="IN", publisher="Indiana Gateway, Public Employee Compensation",
         url="https://gateway.ifionline.org/report_builder/Default2.aspx?rptType=employComp&rptVer=a",
         terms="Public record under the Indiana Access to Public Records Act",
         skipped="No bulk file; per-unit export needs ASP.NET postbacks or a headless browser. Not automated yet."),
    dict(id="ok-omes-payroll", state="OK", publisher="Oklahoma OMES, data.ok.gov", url="https://data.ok.gov/dataset/state-of-oklahoma-payroll-fiscal-year-2026",
         terms="CC BY (2010-FY2024); blank license for FY2025+",
         skipped="First initial only and no job title, so coaches cannot be identified."),
    dict(id="pa-pennwatch", state="PA", publisher="Commonwealth of Pennsylvania, PennWATCH", url="https://pennwatch.pa.gov/Employees/Salaries",
         terms="Public record (Act 18 of 2012)", skipped="Query-based export only; not automated yet. Penn State, Pitt and Temple are not included."),
    dict(id="wa-fiscal-leap", state="WA", publisher="Washington OFM via LEAP (fiscal.wa.gov)", url="https://fiscal.wa.gov/Staffing/Salaries",
         terms="Public record", skipped="Bulk file is only sent on request by email (leap@leg.wa.gov)."),
    dict(id="nh-transparentnh", state="NH", publisher="TransparentNH", url="https://www.nh.gov/transparentnh/search/",
         terms="Public record (RSA 9-F:1)", skipped="State agencies only; UNH and Plymouth State are not included."),
    dict(id="nj-yourmoney", state="NJ", publisher="NJ OMB, YourMoney Agency Payroll", url="https://data.nj.gov/Government-Finance/YourMoney-Agency-Payroll/iqwc-r2w7",
         terms="Public record (OPRA)", skipped="No state universities or colleges in the agency list."),
    dict(id="tx-tribune", state="TX", publisher="Texas Tribune Government Salaries Explorer", url="https://salaries.texastribune.org/",
         terms="Republishing guidelines (attribution)", skipped="University employees removed since May 2020."),
    dict(id="vt-dhr", state="VT", publisher="State of Vermont DHR (data.vermont.gov)", url="https://data.vermont.gov/d/jgqy-2smf",
         terms="Public record", skipped="State employees only; no registry programs."),
]


# --------------------------------------------------------------------------- build

PLACEHOLDER_NAME = re.compile(r"\b(undisclosed|redacted|withheld|confidential|not disclosed)\b", re.I)

def build(only: set[str] | None, f: Fetcher) -> tuple[list[dict], list[dict]]:
    registry = json.loads(REGISTRY.read_text())
    matcher = EmployerMatcher(registry)
    roster = load_roster_index()
    observations: list[dict] = []
    source_meta: list[dict] = []
    for src in SOURCES:
        meta = {k: v for k, v in src.items() if k not in ("fetch", "assign_programs")}
        if "fetch" not in src:
            meta["used"] = False
            source_meta.append(meta)
            continue
        if only and src["state"] not in only and src["id"] not in only:
            continue
        print(f"{src['id']}: fetching", file=sys.stderr)
        raw = src["fetch"](f)
        unmatched: Counter = Counter()
        kept = []
        seen = set()
        for r in raw:
            if not r.get("year") or not r.get("name") or PLACEHOLDER_NAME.search(r["name"]):
                continue
            mode = r.get("roster") or src.get("roster")  # None | "flag" | "require" | "assign"
            if mode not in ("require", "assign") and not athletic_title(r.get("title"), r.get("department")):
                continue
            if mode == "assign":  # no campus in the source: the program is the one whose staff lists hold the name
                cands = {pid for pid in src["assign_programs"] if pid in matcher.by_id}
                hits = roster.programs_for(r["name"], cands)
                if len(hits) != 1:
                    unmatched["(no single roster match)" if not hits else "(several roster matches)"] += 1
                    continue
                pid = next(iter(hits))
                r["employer"] = r.get("employer") or matcher.by_id[pid]["name"]
            else:
                pid = matcher.match(r.get("employer"), src["state"])
            if not pid:
                unmatched[r.get("employer")] += 1
                continue
            on_roster = None
            if mode in ("flag", "require"):
                on_roster = roster.has(pid, r["name"])
                if mode == "require" and not on_roster:
                    unmatched["(not on the program's football staff lists)"] += 1
                    continue
            elif mode == "assign":
                on_roster = True
            if not r.get("annual_rate"):
                r["annual_rate"] = None
            obs = {
                "source_id": src["id"], "state": src["state"], "employer": r["employer"], "program_id": pid,
                "name": r["name"], "title": r.get("title"), "department": r.get("department"),
                "year": r["year"], "year_basis": r.get("year_basis"), "pay": r.get("pay"),
                "pay_type": r.get("pay_type"), "annual_rate": r.get("annual_rate"),
                "football": football_related(r.get("title"), r.get("department")) or bool(on_roster),
                "source_url": r.get("source_url") or src["url"],
            }
            if on_roster is not None:
                obs["roster_match"] = on_roster  # name found on the program's football staff lists
            key = tuple(obs[k] for k in ("source_id", "program_id", "name", "title", "department", "year", "pay_type", "pay"))
            if key in seen:
                continue
            seen.add(key)
            kept.append(obs)
        years = sorted({o["year"] for o in kept})
        meta.update(
            used=bool(kept), raw_athletics_rows=len(raw), rows=len(kept),
            programs=sorted({o["program_id"] for o in kept}),
            years_covered=f"{years[0]}-{years[-1]}" if years else None,
            unmatched_employers_top=[e for e, _ in unmatched.most_common(8)],
            fetched=time.strftime("%Y-%m-%d"),
        )
        if not raw:
            meta["used"] = False
            meta["skipped"] = "Download failed or was blocked on this run; see pipeline log."
        print(f"  {len(raw)} athletics rows, {len(kept)} kept at {len(meta['programs'])} programs, years {meta['years_covered']}",
              file=sys.stderr)
        observations.extend(kept)
        source_meta.append(meta)
    observations.sort(key=lambda o: (o["program_id"], o["name"], o["year"], o["source_id"]))
    return observations, source_meta


def write_json_lines(path: Path, rows: list[dict]) -> None:
    """A JSON array with one record per line: valid JSON that still diffs well."""
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "w") as fh:
        fh.write("[\n")
        for i, r in enumerate(rows):
            fh.write(json.dumps(r, ensure_ascii=False, separators=(",", ":")))
            fh.write(",\n" if i < len(rows) - 1 else "\n")
        fh.write("]\n")


def main(argv: list[str]) -> int:
    refresh = "--refresh" in argv
    cache_only = "--cache-only" in argv
    only = None
    if "--only" in argv:
        only = {s.strip() for s in argv[argv.index("--only") + 1].split(",") if s.strip()}
    RAW.mkdir(parents=True, exist_ok=True)
    f = Fetcher(RAW, refresh=refresh, cache_only=cache_only)
    obs, meta = build(only, f)
    if only and OUT_OBS.exists():  # partial run: keep the other sources' rows
        keep_ids = {m["id"] for m in meta if "rows" in m}
        prior = [o for o in json.loads(OUT_OBS.read_text()) if o["source_id"] not in keep_ids]
        obs = sorted(prior + obs, key=lambda o: (o["program_id"], o["name"], o["year"], o["source_id"]))
        prior_meta = {m["id"]: m for m in json.loads(OUT_SOURCES.read_text())} if OUT_SOURCES.exists() else {}
        meta = [m if "rows" in m or m["id"] not in prior_meta else prior_meta[m["id"]] for m in meta] + [
            m for i, m in prior_meta.items() if i not in {x["id"] for x in meta}]
    write_json_lines(OUT_OBS, obs)
    OUT_SOURCES.write_text(json.dumps(meta, indent=1, ensure_ascii=False) + "\n")
    programs = {o["program_id"] for o in obs}
    years = sorted({o["year"] for o in obs})
    print(f"wrote {len(obs)} observations at {len(programs)} programs, years {years[0] if years else '-'}-"
          f"{years[-1] if years else '-'} -> {OUT_OBS.relative_to(REPO)}", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
