"""Match the same coach across sources and give every coach one stable person id.

Sources (each optional except people.json; a missing or half-written file is skipped with a warning)
  data/people.json + data/tenures.json  resolved people: their ids are kept and they are the anchors
  work/extract/*.json                    extracted coach objects (bio pages): careers with years
  work/staff.json                        current staff pages (season CURRENT_SEASON)
  data/archive_staffs.json               archived staff pages, one per program season
  data/salary_observations.json          salary rows (name, org, season), see load_salary

Output
  data/identity_links.json   [{person_id, source, source_ref, score, evidence}] sorted by person id
  work/identity/report.json  counts, ambiguous mentions, possible duplicate people in people.json,
                             and same-name/same-org neighbours that the rules kept apart

How a mention joins a person (deterministic: no randomness, fixed processing order)
  1. Blocking: normalized last name (accents, punctuation, hyphens and Jr./III removed; a hyphenated
     name is also blocked under its last part). Inside a block the first names must be compatible:
     equal, a known nickname (Mike/Michael, Bill/William, Tom/Thomas ...), one a prefix of the
     other ("Matt"/"Matthew"), or an initial ("J."/"John"). Different suffixes (Jr. vs Sr., II vs
     III) and different middle initials are incompatible. A mention must be compatible with every
     name the person already carries, so "M. Smith" cannot chain Mike and Mark together.
  2. Gate: never on name alone. A join needs an identical bio URL (scheme, www, query and trailing
     slash ignored) or at least one shared (organization, season) pair of coaching (not playing) years.
  3. Evidence score (points):
       name     exact +1, nickname/prefix +0.5, initial +0
       url      identical +5; same host and same name slug in the path +1.5
       seasons  first shared (org, season) +2, each further +0.5 (at most +2 more)
       orgs     same org but no shared season +0.5
       alma     same alma mater or playing school +1; two different stated alma maters -1.5
       roles    same role group in a shared season +0.5; head coach vs GA/support/player in the
                same org season -1.5 (a father and son with one name on one staff)
       apart    at different orgs in two or more of the same seasons -2 (one staff a season; the
                single year someone changes jobs is allowed)
     A join needs the gate and score >= ACCEPT. When two people both qualify and the best leads by
     less than MARGIN, the mention joins neither (it is minted as its own person and reported).
  4. Cannot-link: two entries on one staff page (same source, program and season) are two people;
     two people.json people are never merged here (possible duplicates are only reported).

Ids: people.json ids are kept. A new person reuses the id a previous run of this file gave any of
its source records (read back from data/identity_links.json); otherwise it is minted as
"pi-<name slug>-<6 hex of sha1(source|ref)>" from its first record, a namespace resolve.py never uses.

Usage: python3 -I pipeline/identity.py [--out data/identity_links.json] [--no-prior]
"""
from __future__ import annotations

import hashlib
import heapq
import json
import re
import sys
import unicodedata
from collections import Counter, defaultdict
from dataclasses import dataclass, field
from pathlib import Path
from urllib.parse import urlparse

ROOT = Path(__file__).resolve().parent
WORK = ROOT / "work"
DATA = ROOT.parent / "data"
OUT = DATA / "identity_links.json"
REPORT = WORK / "identity" / "report.json"

sys.path.insert(0, str(ROOT))
import resolve as R  # noqa: E402  (read-only use: name parsing, org matching, role classes)

CURRENT_SEASON = R.CURRENT_SEASON
ACCEPT = 2.5
MARGIN = 1.0
SOURCE_ORDER = {"people": 0, "extract": 1, "staff": 2, "archive": 3, "salary": 4}

# ------------------------------------------------------------------ names
_NICK_GROUPS = [
    "michael mike mikey mick mickey", "william bill billy will willie liam", "thomas tom tommy",
    "robert rob bob bobby robbie bert", "richard rich rick ricky dick", "james jim jimmy jamie",
    "john jack johnny jon", "jonathan jon jonny", "joseph joe joey", "anthony tony", "andrew andy drew",
    "daniel dan danny", "david dave davey", "steven stephen steve stevie", "christopher chris kit topher",
    "matthew matt matty", "nicholas nick nicky nico", "alexander alex al xander", "benjamin ben benny",
    "timothy tim timmy", "ronald ron ronnie", "donald don donnie", "kenneth ken kenny",
    "lawrence larry", "laurence larry", "gerald jerry gerry", "jerome jerry", "terrence terry",
    "terence terry", "edward ed eddie ted ned", "edwin ed eddie", "charles charlie chuck chas",
    "henry hank harry", "harold harry hal", "jacob jake jakob", "joshua josh", "zachary zach zack zak",
    "zachariah zach zack", "samuel sam sammy", "patrick pat patty", "peter pete", "gregory greg",
    "jeffrey jeff geoff jeffery", "geoffrey geoff jeff", "nathan nate", "nathaniel nate nat",
    "gabriel gabe", "mitchell mitch", "cameron cam", "frederick fred freddie", "albert al bert",
    "alan al", "allen al", "raymond ray", "douglas doug", "phillip phil", "philip phil",
    "kevin kev", "bradley brad", "bradford brad", "gary gar", "leonard leo len lenny",
    "vincent vince vinny", "eugene gene", "walter walt wally", "theodore ted teddy theo",
    "frank frankie", "francis frank fran", "louis lou louie", "russell russ", "stanley stan",
    "randall randy", "randolph randy", "jeremy jerry", "jeremiah jerry", "abraham abe",
    "isaac ike", "maximilian max", "maxwell max", "dominic dom", "dominick dom", "jerald jerry",
    "kristopher kris chris", "sebastian seb", "tobias toby", "wesley wes", "clifford cliff",
    "curtis curt", "dwight ike", "elijah eli", "ezekiel zeke", "montgomery monty", "oliver ollie",
    "reginald reggie reg", "roderick rod", "rodney rod", "solomon sol", "spencer spence",
    "sylvester sly", "thaddeus thad", "tyler ty", "tyrone ty", "zebulon zeb", "fredrick fred",
    "johnathan jon john johnny", "jonathon jon", "joshuah josh", "austin aus", "dennis denny",
]
NICK: dict[str, set[str]] = defaultdict(set)
for _g in _NICK_GROUPS:
    _ws = _g.split()
    for _w in _ws:
        NICK[_w] |= set(_ws)
SUFFIXES = {"jr": "jr", "sr": "sr", "ii": "ii", "iii": "iii", "iv": "iv", "v": "v", "2nd": "ii", "3rd": "iii"}


def fold(s: str | None) -> str:
    s = unicodedata.normalize("NFKD", s or "").encode("ascii", "ignore").decode()
    return re.sub(r"[^a-z0-9 ]+", "", s.lower().replace("-", " ").replace(".", " ")).strip()


@dataclass(frozen=True)
class Name:
    raw: str
    first: str            # folded first name ("mike"); "" when only a last name is known
    alts: frozenset       # quoted nicknames and a second given name ("Robert 'Bobby'", "J. Michael")
    middle: str           # middle initial or ""
    last: str             # folded last name with spaces removed ("simpsonking", "vanburen")
    blocks: frozenset     # blocking keys
    suffix: str           # jr/sr/ii/iii/iv or ""

    @property
    def slug(self) -> str:
        return R.slugify(R.parse_name(self.raw)["fullName"]) or "coach"


def parse(raw: str) -> Name:
    """Name parts for matching. Uses resolve.parse_name for the clean-up rules (class years,
    credentials, honorifics, particles) and keeps what it drops that matters here: the
    suffix, quoted nicknames and the middle initial."""
    raw = re.sub(r"\s+", " ", (raw or "").replace("\xa0", " ")).strip()
    quoted = [fold(q) for q in re.findall(r"[\"“”‘’(]([A-Za-z][A-Za-z.\- ]{0,20})[\"“”‘’)]", raw)]
    pn = R.parse_name(raw)
    full = pn["fullName"] or raw
    toks = full.replace(",", " ").split()
    suffix = ""
    core = []
    for t in toks:
        k = fold(t).replace(" ", "")
        if k in SUFFIXES and core:
            suffix = SUFFIXES[k]
            continue
        if re.match(r"^[\"“”‘’(].*[\"“”‘’)]$", t):
            continue
        core.append(t)
    last_raw = pn["lastName"] or (core[-1] if len(core) > 1 else "")
    last = fold(last_raw).replace(" ", "")
    first_tok = core[0] if core else ""
    first = fold(first_tok).replace(" ", "")
    n_last = len(last_raw.split()) if last_raw else 0
    middle_toks = core[1: len(core) - n_last] if n_last else core[1:]
    alts = set(q.replace(" ", "") for q in quoted if q)
    middle = ""
    if middle_toks:
        m0 = fold(middle_toks[0]).replace(" ", "")
        if len(m0) == 1:
            middle = m0
        elif m0:
            middle = m0[0]
            if len(first) == 1:
                alts.add(m0)  # "J. Michael Smith": goes by Michael
    blocks = {last}
    if last_raw and "-" in last_raw:
        blocks.add(fold(last_raw.split("-")[-1]).replace(" ", ""))
    return Name(raw, first, frozenset(alts - {first}), middle, last, frozenset(b for b in blocks if b), suffix)


def first_kind(a: str, b: str) -> str | None:
    """'exact' | 'nickname' | 'initial' | None for two folded first names."""
    if not a or not b:
        return None
    if a == b:
        return "exact"
    if len(a) == 1 or len(b) == 1:
        return "initial" if a[0] == b[0] else None
    if len(a) == 2 and len(b) == 2:
        return None  # "TJ" vs "CJ"
    if b in NICK.get(a, ()) or a in NICK.get(b, ()):
        return "nickname"
    short, long_ = sorted((a, b), key=len)
    if len(short) >= 3 and long_.startswith(short):
        return "nickname"  # Matt/Matthew, Nick/Nicholas, Zach/Zachary, Chris/Christopher
    return None


NAME_POINTS = {"exact": 1.0, "nickname": 0.5, "initial": 0.0}


def name_kind(a: Name, b: Name) -> str | None:
    """How two names agree, or None when they cannot be one person."""
    if not a.last or not b.last:
        return None
    if a.last != b.last and not (a.blocks & b.blocks and (len(a.blocks) > 1 or len(b.blocks) > 1)):
        return None  # equal, or one is the last part of the other's hyphenated name
    if a.suffix and b.suffix and a.suffix != b.suffix:
        return None
    if a.middle and b.middle and a.middle != b.middle:
        return None
    best = None
    for x in {a.first} | set(a.alts):
        for y in {b.first} | set(b.alts):
            k = first_kind(x, y)
            if k and (best is None or NAME_POINTS[k] > NAME_POINTS[best]):
                best = k
    return best


# ------------------------------------------------------------------ urls
def canon_url(url: str | None) -> str | None:
    if not url or not isinstance(url, str):
        return None
    u = urlparse(url.strip())
    host = (u.netloc or "").lower().split(":")[0]
    host = host[4:] if host.startswith("www.") else host
    if not host:
        return None
    path = re.sub(r"/+$", "", u.path or "").lower()
    return f"{host}{path}"


def url_slug(url: str | None) -> tuple[str, str] | None:
    """(host, name slug) from a bio URL: '/roster/coaches/greg-etter/788' -> ('cuwfalcons.com', 'greg-etter')."""
    c = canon_url(url)
    if not c:
        return None
    host, _, path = c.partition("/")
    segs = [s for s in path.split("/") if re.fullmatch(r"[a-z][a-z'.]*(?:-[a-z'.]+)+", s)]
    return (host, segs[-1]) if segs else None


# ------------------------------------------------------------------ mentions and people
@dataclass
class Mention:
    source: str
    ref: str
    name: Name
    url: str | None = None                 # canonical bio URL
    org_seasons: frozenset = frozenset()   # {(org key, season)} coaching seasons
    orgs: frozenset = frozenset()          # every coaching org key, dated or not
    schools: frozenset = frozenset()       # alma mater and playing org keys
    alma: str | None = None                # stated alma mater key
    roles: dict = field(default_factory=dict)  # (org, season) -> set of role groups
    snapshot: tuple | None = None          # one staff page: entries on it are different people
    person_id: str | None = None           # set for people.json anchors
    home: str | None = None                # current/program org key (reporting only)

    @property
    def key(self) -> tuple[str, str]:
        return (self.source, self.ref)

    @property
    def slug(self) -> tuple[str, str] | None:
        return url_slug("https://" + self.url) if self.url else None


@dataclass
class Person:
    pid: str | None
    mentions: list = field(default_factory=list)
    names: dict = field(default_factory=dict)  # (first, middle, last, suffix, alts) -> Name
    org_seasons: set = field(default_factory=set)
    orgs: set = field(default_factory=set)
    schools: set = field(default_factory=set)
    almas: set = field(default_factory=set)
    urls: set = field(default_factory=set)
    slugs: set = field(default_factory=set)
    roles: dict = field(default_factory=lambda: defaultdict(set))
    snapshots: set = field(default_factory=set)
    anchored: bool = False

    def add(self, m: Mention) -> None:
        self.mentions.append(m)
        self.names[(m.name.first, m.name.middle, m.name.last, m.name.suffix, m.name.alts)] = m.name
        self.org_seasons |= m.org_seasons
        self.orgs |= m.orgs
        self.schools |= m.schools
        if m.alma:
            self.almas.add(m.alma)
        if m.url:
            self.urls.add(m.url)
            if m.slug:
                self.slugs.add(m.slug)
        for k, v in m.roles.items():
            self.roles[k] |= v
        if m.snapshot:
            self.snapshots.add(m.snapshot)
        if m.source == "people":
            self.anchored = True

    @property
    def blocks(self) -> set:
        return {b for n in self.names.values() for b in n.blocks}


NON_COACH = {"ga_analyst", "support", "player"}


def score(m: Mention, p: Person) -> tuple[float, dict, bool] | None:
    """(points, evidence, gate passed) for mention m joining person p, or None when they cannot
    be one person (names incompatible or two entries of one staff page)."""
    if m.snapshot and m.snapshot in p.snapshots:
        return None
    kinds = [name_kind(m.name, n) for n in p.names.values()]
    if not kinds or any(k is None for k in kinds):
        return None
    kind = max(kinds, key=lambda k: NAME_POINTS[k])
    pts = NAME_POINTS[kind]
    ev: dict = {"name": kind}
    gate = False
    if m.url and m.url in p.urls:
        pts += 5
        ev["url"] = "identical"
        gate = True
    elif m.slug and m.slug in p.slugs:
        pts += 1.5
        ev["url"] = "same_host_slug"
    shared = sorted(m.org_seasons & p.org_seasons)
    if shared:
        pts += 2 + 0.5 * min(len(shared) - 1, 4)
        ev["shared_org_seasons"] = [list(x) for x in shared[:8]] + ([["...", len(shared)]] if len(shared) > 8 else [])
        gate = True
    elif m.orgs & p.orgs:
        pts += 0.5
        ev["shared_orgs"] = sorted(m.orgs & p.orgs)[:5]
    if m.schools & p.schools:
        pts += 1
        ev["alma"] = "match"
    elif m.alma and p.almas and m.alma not in p.almas and not (m.alma in p.schools or p.almas & m.schools):
        pts -= 1.5
        ev["alma"] = "conflict"
    # one coach is on one staff a season: two careers at different orgs in the same seasons are two
    # people (a single overlapping season is allowed: the year someone changes jobs)
    m_by, p_by = defaultdict(set), defaultdict(set)
    for org, y in m.org_seasons:
        m_by[y].add(org)
    for org, y in p.org_seasons:
        p_by[y].add(org)
    apart = sorted(y for y in m_by.keys() & p_by.keys() if not m_by[y] & p_by[y])
    if len(apart) >= 2:
        pts -= 2
        ev["concurrent_conflict"] = apart[:6]
    same_role = conflict = False
    for os_ in shared:
        a, b = m.roles.get(os_, set()), p.roles.get(os_, set())
        if a & b - {"other"}:
            same_role = True
        if ("head_coach" in a and b and b <= NON_COACH) or ("head_coach" in b and a and a <= NON_COACH):
            conflict = True
    if conflict:
        pts -= 1.5
        ev["role"] = "conflict"
    elif same_role:
        pts += 0.5
        ev["role"] = "continuous"
    return round(pts, 2), ev, gate


# ------------------------------------------------------------------ org keys
class Orgs:
    """Canonical org keys shared by every source: data/organizations.json ids where a name
    resolves (resolve.OrgIndex rules for NCAA schools, unique exact names for the rest),
    otherwise 'n:<normalized name>'."""

    def __init__(self, organizations: list[dict], registry: list[dict], index=None):
        self.index = index
        names: dict[str, set[str]] = defaultdict(set)
        for o in organizations:
            for n in {o.get("name"), o.get("shortName")}:
                if n:
                    names[R.norm_org(n)].add(o["id"])
        self.by_name = {k: next(iter(v)) for k, v in names.items() if len(v) == 1 and len(k) > 3}
        self.ids = {o["id"] for o in organizations}
        self.program: dict[str, str] = {}
        for p in registry:
            pid = p["id"]
            if pid in self.ids:
                self.program[pid] = pid
                continue
            hit = None
            for n in (p.get("name"), p.get("short_name")):
                hit = hit or (self.by_name.get(R.norm_org(n)) if n else None)
            if not hit and index is not None:
                oid, _ = index.match(p.get("name") or "", p.get("division"), (p.get("state") or "").lower() or None)
                hit = oid
            self.program[pid] = hit or f"n:{R.norm_org(p.get('name') or pid)}"
            reg_key = R.norm_org(p.get("name") or "")
            if reg_key and reg_key not in self.by_name:
                self.by_name[reg_key] = self.program[pid]

    def of_program(self, program_id: str | None) -> str | None:
        if not program_id:
            return None
        return self.program.get(program_id) or (program_id if program_id in self.ids else f"prog:{program_id}")

    def of_name(self, raw: str | None, level: str | None = None, evidence: str | None = None) -> str | None:
        if not raw or not raw.strip():
            return None
        if self.index is not None:
            hint = R.evidence_state_hint(raw, evidence)
            oid, _ = self.index.match(raw, level, hint)
            if oid:
                return oid
        q = R.org_query(raw)
        for k in (q["n_full"], q["n_key"], q["n_base"]):
            if k in self.by_name:
                return self.by_name[k]
        return f"n:{q['n_key'] or q['n_full']}" if (q["n_key"] or q["n_full"]) else None


def build_orgs() -> Orgs:
    registry = json.loads((WORK / "registry.json").read_text())
    for p in registry:
        p["conference_abbr"] = R.clean_conference_abbr(p.get("conference_abbr"))
    members = json.loads((ROOT / "ncaa_members.json").read_text())
    mfb = json.loads((ROOT / "ncaa_mfb.json").read_text())
    idx = R.OrgIndex(registry, members, mfb)
    organizations = json.loads((DATA / "organizations.json").read_text())
    return Orgs(organizations, registry, idx)


# ------------------------------------------------------------------ loaders
def _read_json(path: Path, warnings: list[str]):
    if not path.exists():
        return None
    try:
        return json.loads(path.read_text())
    except (json.JSONDecodeError, UnicodeDecodeError) as e:  # a file another job is still writing
        warnings.append(f"skipped {path.name}: {e}")
        return None


def _seasons(start, end, current: bool) -> list[int]:
    if not isinstance(start, int):
        return [CURRENT_SEASON] if current else []
    if not isinstance(end, int):
        end = CURRENT_SEASON if current else start
    if end < start or end - start > 45 or start < 1950 or start > CURRENT_SEASON + 1:
        return [start] if 1950 <= start <= CURRENT_SEASON + 1 else []
    return list(range(start, min(end, CURRENT_SEASON) + 1))


def role_group(role: str | None) -> str:
    try:
        return R.classify(role or "")[0]
    except Exception:  # noqa: BLE001 (resolve is edited by another job; never fail on a role string)
        return "other"


def _career(stints, org_of, home: str | None) -> tuple[set, set, set, dict]:
    """org_seasons, orgs, playing schools, roles from (org key, start, end, role group, is player,
    is current, sport) tuples."""
    os_, orgs, schools, roles = set(), set(), set(), defaultdict(set)
    for org, start, end, group, player, current, sport in stints:
        if not org:
            continue
        if player:
            schools.add(org)
            continue
        if sport and sport != "football":
            continue
        orgs.add(org)
        for y in _seasons(start, end, current):
            os_.add((org, y))
            roles[(org, y)].add(group)
    return os_, orgs, schools, dict(roles)


def load_people(people: list[dict], tenures: list[dict], orgs: Orgs) -> list[Mention]:
    by_person = defaultdict(list)
    for t in tenures:
        by_person[t["personId"]].append(t)
    out = []
    for p in people:
        rows = [(t["orgId"], t.get("startYear"), t.get("endYear"), t.get("roleGroup") or role_group(t.get("role")),
                 bool(t.get("asPlayer")), bool(t.get("isCurrent")), t.get("sport") or "football")
                for t in by_person.get(p["id"], [])]
        os_, og, schools, roles = _career(rows, None, p.get("currentOrgId"))
        alma = orgs.of_name(p["almaMater"]) if p.get("almaMater") else None
        if alma:
            schools.add(alma)
        out.append(Mention("people", p["id"], parse(p["fullName"]), canon_url(p.get("sourceUrl")), frozenset(os_),
                           frozenset(og), frozenset(schools), alma, roles, None, p["id"], p.get("currentOrgId")))
    return out


def load_extract(files: list[Path], orgs: Orgs, warnings: list[str]) -> list[Mention]:
    out, seen = [], set()
    for f in sorted(files):
        data = _read_json(f, warnings)
        if not isinstance(data, list):
            continue
        for i, c in enumerate(data):
            if not isinstance(c, dict) or not c.get("name") or c.get("exclude"):
                continue
            url = canon_url(c.get("bio_url"))
            ref = url or f"{f.name}#{i}"
            if ref in seen:
                continue
            seen.add(ref)
            home = orgs.of_program(c.get("program_id"))
            rows = []
            for s in c.get("stints") or []:
                org = orgs.of_name(s.get("org"), s.get("level"), s.get("evidence"))
                player = bool(s.get("as_player")) or role_group(s.get("role")) == "player"
                current = org == home and s.get("end_year") is None and not player
                rows.append((org, s.get("start_year"), s.get("end_year"), role_group(s.get("role")), player, current,
                             R.normalize_sport(s.get("sport"))))
            if home and c.get("current_title") is not None:
                rows.append((home, CURRENT_SEASON, CURRENT_SEASON, role_group(c.get("current_title")), False, True, "football"))
            os_, og, schools, roles = _career(rows, orgs, home)
            alma = orgs.of_name(c["alma_mater"]) if c.get("alma_mater") else None
            if alma:
                schools.add(alma)
            out.append(Mention("extract", ref, parse(c["name"]), url, frozenset(os_), frozenset(og), frozenset(schools),
                               alma, roles, None, None, home))
    return out


def _staff_mention(source: str, program_id: str, season: int, entry: dict, orgs: Orgs, snapshot: tuple,
                   ref_prefix: str) -> Mention | None:
    name = entry.get("name")
    if not name:
        return None
    url = canon_url(entry.get("url") or entry.get("bio_url"))
    org = orgs.of_program(program_id)
    group = role_group(entry.get("title"))
    ref = f"{ref_prefix}|{url or R.slugify(name)}"
    return Mention(source, ref, parse(name), url, frozenset({(org, season)}), frozenset({org}), frozenset(), None,
                   {(org, season): {group}}, snapshot, None, org)


def load_staff(rows: list[dict], orgs: Orgs) -> list[Mention]:
    out = []
    for r in rows:
        pid = r.get("program_id")
        season = r.get("season") or CURRENT_SEASON
        for e in r.get("staff") or []:
            m = _staff_mention("staff", pid, season, e, orgs, ("staff", pid, season), f"{pid}|{season}")
            if m:
                out.append(m)
    return out


def load_archive(rows: list[dict], orgs: Orgs) -> list[Mention]:
    out = []
    for r in rows:
        pid, season = r.get("program_id"), r.get("season")
        if not pid or not isinstance(season, int):
            continue
        for e in r.get("staff") or []:
            m = _staff_mention("archive", pid, season, e, orgs, ("archive", pid, season), f"{pid}|{season}")
            if m:
                out.append(m)
    return out


def load_salary(rows: list[dict], orgs: Orgs) -> list[Mention]:
    """Salary rows. The schema is owned by the salary job; the fields read here are the ones any
    such row needs: a name (name/coach/person_name/fullName), an org (org_id/orgId/program_id, or an
    org name in org/school/institution), a season (season/year/fiscal_year) and optionally a
    title and a source_url. Rows lacking a name or an org are skipped. The ref is the row's own id
    when it has one, else a hash of name, org, season and source."""
    out = []
    for r in rows if isinstance(rows, list) else []:
        if not isinstance(r, dict):
            continue
        name = r.get("name") or r.get("coach") or r.get("person_name") or r.get("fullName")
        oid = r.get("org_id") or r.get("orgId") or r.get("program_id")
        org = orgs.of_program(oid) if oid else orgs.of_name(r.get("org") or r.get("school") or r.get("institution"))
        season = r.get("season") or r.get("year") or r.get("fiscal_year")
        if not name or not org:
            continue
        season = int(season) if isinstance(season, (int, str)) and str(season).isdigit() else None
        ref = str(r.get("id") or hashlib.sha1(json.dumps([name, org, season, r.get("source_url")]).encode()).hexdigest()[:16])
        group = role_group(r.get("title") or r.get("role"))
        os_ = frozenset({(org, season)}) if season else frozenset()
        out.append(Mention("salary", ref, parse(name), None, os_, frozenset({org}), frozenset(), None,
                           {(org, season): {group}} if season else {}, None, None, org))
    return out


# ------------------------------------------------------------------ matching
def mint_id(m: Mention) -> str:
    return f"pi-{m.name.slug}-{hashlib.sha1(f'{m.source}|{m.ref}'.encode()).hexdigest()[:6]}"


class Matcher:
    def __init__(self, accept: float = ACCEPT, margin: float = MARGIN, incremental: bool = True):
        self.accept, self.margin, self.incremental = accept, margin, incremental
        self.people: list[Person] = []
        self.block: dict[str, set[int]] = defaultdict(set)
        self.link: dict[tuple, tuple[int, float, dict]] = {}
        self.ambiguous: list[dict] = []
        self.dup_people: list[dict] = []
        # during run(): each evaluated unresolved mention's passing candidates {person index: (score, evidence)},
        # kept current as people change (_changed), and the mentions whose candidates changed since they were
        # last evaluated. A mention whose candidates did not change would decide exactly as before, so run()
        # skips it instead of re-scoring every person in its blocks (that made the run cubic in a block's size).
        self._cache: dict[tuple, dict[int, tuple[float, dict]]] | None = None
        self._affected: set[tuple] = set()
        self._unresolved: dict[tuple, Mention] = {}
        self._by_block: dict[str, set] = {}

    def _index(self, i: int) -> None:
        for b in self.people[i].blocks:
            self.block[b].add(i)

    def _new(self, m: Mention, pid: str | None, sc: float, ev: dict) -> int:
        p = Person(pid)
        p.add(m)
        self.people.append(p)
        i = len(self.people) - 1
        self._index(i)
        self.link[m.key] = (i, sc, ev)
        return i

    def _passing(self, m: Mention, i: int) -> tuple[float, dict] | None:
        r = score(m, self.people[i])
        return (r[0], r[1]) if r and r[2] and r[0] >= self.accept else None

    def candidates(self, m: Mention) -> list[tuple[float, int, dict]]:
        d = self._cache.get(m.key) if self._cache is not None else None
        if d is None:
            d = {}
            for i in {i for b in m.name.blocks for i in self.block.get(b, ())}:
                got = self._passing(m, i)
                if got:
                    d[i] = got
            if self._cache is not None and m.key in self._unresolved:
                self._cache[m.key] = d
        out = [(sc, i, ev) for i, (sc, ev) in d.items()]
        out.sort(key=lambda x: (-x[0], x[1]))
        return out

    def _changed(self, i: int) -> None:
        """Person i was created or gained a mention: re-score it for the evaluated unresolved mentions in its blocks."""
        if self._cache is None:
            return
        seen = set()
        for b in self.people[i].blocks:
            for k in self._by_block.get(b, ()):
                if k in seen or k not in self._unresolved:
                    continue
                seen.add(k)
                d = self._cache.get(k)
                if d is None:
                    continue
                new = self._passing(self._unresolved[k], i)
                if new != d.get(i):
                    if new:
                        d[i] = new
                    else:
                        del d[i]
                    self._affected.add(k)

    def try_attach(self, m: Mention) -> str:
        """'attached' | 'ambiguous' | 'none'"""
        cands = self.candidates(m)
        if not cands:
            return "none"
        if len(cands) > 1 and cands[0][0] - cands[1][0] < self.margin:
            return "ambiguous"
        sc, i, ev = cands[0]
        if len(cands) > 1:
            ev = dict(ev, also_matched=[self.people[j].pid or f"#{j}" for _, j, _ in cands[1:4]])
        self.people[i].add(m)
        self._index(i)
        self.link[m.key] = (i, sc, ev)
        return "attached"

    def run(self, mentions: list[Mention], prior: dict | None = None) -> None:
        prior = prior or {}
        anchors = sorted((m for m in mentions if m.source == "people"), key=lambda m: m.ref)
        for m in anchors:
            self._new(m, m.person_id, 10.0, {"anchor": True})
        # people.json pairs that would pass the rules: reported, never merged here
        for m in anchors:
            for sc, i, ev in self.candidates(m):
                if self.people[i].pid != m.person_id and m.person_id < (self.people[i].pid or ""):
                    self.dup_people.append({"a": m.person_id, "b": self.people[i].pid, "score": sc, "evidence": ev})
        rest = sorted((m for m in mentions if m.source != "people"), key=lambda m: (SOURCE_ORDER.get(m.source, 9), m.ref))
        order = {m.key: n for n, m in enumerate(rest)}
        unresolved = {m.key: m for m in rest}
        by_block: dict[str, set] = defaultdict(set)
        for m in rest:
            for b in m.name.blocks:
                by_block[b].add(m.key)
        state: dict[tuple, str] = {}
        # incremental=False re-scores every candidate on every evaluation (the reference the tests compare against)
        self._cache = {} if self.incremental else None
        self._affected, self._unresolved, self._by_block = set(), unresolved, by_block
        # the unresolved mentions in processing order, for "mint the first leftover": a heap of order numbers,
        # popped lazily past mentions that attached meanwhile (a min() over every unresolved mention for each
        # minted one made the run quadratic: over an hour on ~150k mentions)
        leftover = list(range(len(rest)))
        todo = list(rest)  # first pass: everything, in order
        while True:
            dirty: set[str] = set()
            for m in todo:
                if m.key not in unresolved:
                    continue
                if self._cache is not None and m.key in self._cache and m.key not in self._affected:
                    continue  # its candidates are as they were when it was last evaluated: same decision
                self._affected.discard(m.key)
                st = self.try_attach(m)
                state[m.key] = st
                if st == "attached":
                    del unresolved[m.key]
                    if self._cache is not None:
                        self._cache.pop(m.key, None)
                    i = self.link[m.key][0]
                    dirty |= self.people[i].blocks
                    self._changed(i)
            if dirty:  # a person changed: retry only the mentions that share its blocks
                keys = {k for b in dirty for k in by_block.get(b, ()) if k in unresolved}
                todo = [unresolved[k] for k in sorted(keys, key=order.get)]
                continue
            if not unresolved:
                break
            while rest[leftover[0]].key not in unresolved or order[rest[leftover[0]].key] != leftover[0]:
                heapq.heappop(leftover)
            m = unresolved.pop(rest[heapq.heappop(leftover)].key)  # mint the first leftover
            ev = {"minted": True}
            if state.get(m.key) == "ambiguous":
                amb = [self.people[i].pid or f"#{i}" for _, i, _ in self.candidates(m)[:4]]
                ev["ambiguous_with"] = amb
                self.ambiguous.append({"source": m.source, "ref": m.ref, "name": m.name.raw, "candidates": amb})
            if self._cache is not None:
                self._cache.pop(m.key, None)
            self._changed(self._new(m, None, 0.0, ev))
            keys = {k for b in m.name.blocks for k in by_block.get(b, ()) if k in unresolved}
            todo = [unresolved[k] for k in sorted(keys, key=order.get)]
        self._cache = None
        self._assign_ids(prior)

    def _assign_ids(self, prior: dict) -> None:
        taken = {p.pid for p in self.people if p.pid}
        for p in self.people:
            if p.pid:
                continue
            olds = Counter(prior.get(m.key) for m in p.mentions if prior.get(m.key, "").startswith("pi-"))
            reuse = sorted((pid for pid in olds if pid not in taken), key=lambda x: (-olds[x], x))
            first = min(p.mentions, key=lambda m: (SOURCE_ORDER.get(m.source, 9), m.ref))
            pid = reuse[0] if reuse else mint_id(first)
            while pid in taken:
                pid += "x"
            p.pid = pid
            taken.add(pid)

    def person_of(self, key: tuple) -> str | None:
        hit = self.link.get(key)
        return self.people[hit[0]].pid if hit else None

    def links(self) -> list[dict]:
        out = []
        for (source, ref), (i, sc, ev) in self.link.items():
            out.append({"person_id": self.people[i].pid, "source": source, "source_ref": ref, "score": sc, "evidence": ev})
        out.sort(key=lambda r: (r["person_id"], SOURCE_ORDER.get(r["source"], 9), r["source_ref"]))
        return out


# ------------------------------------------------------------------ driver
def load_all(orgs: Orgs | None = None, warnings: list[str] | None = None) -> tuple[list[Mention], dict]:
    warnings = warnings if warnings is not None else []
    orgs = orgs or build_orgs()
    people = json.loads((DATA / "people.json").read_text())
    tenures = json.loads((DATA / "tenures.json").read_text())
    mentions = load_people(people, tenures, orgs)
    counts = {"people": len(mentions)}
    ext_dir = ROOT / "extracts" if (ROOT / "extracts").exists() else WORK / "extract"  # tracked resolve input
    files = sorted(ext_dir.glob("*.json")) if ext_dir.exists() else []
    ext = load_extract(files, orgs, warnings)
    counts["extract"] = len(ext)
    mentions += ext
    staff = _read_json(WORK / "staff.json", warnings) or []
    st = load_staff(staff, orgs)
    counts["staff"] = len(st)
    mentions += st
    arch = (_read_json(DATA / "archive_staffs.json", warnings) or []) + [
        {**r, "snapshot_url": r.get("url")} for r in (_read_json(DATA / "season_staffs.json", warnings) or [])]
    ar = load_archive(arch, orgs)
    counts["archive"] = len(ar)
    mentions += ar
    sal = _read_json(DATA / "salary_observations.json", warnings) or []
    sa = load_salary(sal, orgs)
    counts["salary"] = len(sa)
    mentions += sa
    return mentions, counts


def neighbours_kept_apart(matcher: Matcher, mentions: list[Mention]) -> list[dict]:
    """Same exact name at the same org in adjacent seasons, split into two people because the
    rules found no shared season or bio URL. These are the fragments a human (or the coach,
    once the profile is claimed) should look at."""
    by = defaultdict(list)
    for m in mentions:
        for org, season in m.org_seasons:
            by[(m.name.first, m.name.last, org)].append((season, matcher.person_of(m.key)))
    out = []
    for (first, last, org), rows in by.items():
        pids = sorted({p for _, p in rows if p})
        if len(pids) > 1:
            out.append({"name": f"{first} {last}", "org": org, "people": pids[:6]})
    return out


def main(argv: list[str]) -> int:
    out_path = OUT
    if "--out" in argv:
        out_path = Path(argv[argv.index("--out") + 1])
    warnings: list[str] = []
    mentions, counts = load_all(warnings=warnings)
    prior = {}
    if "--no-prior" not in argv and out_path.exists():
        try:
            prior = {(r["source"], r["source_ref"]): r["person_id"] for r in json.loads(out_path.read_text())}
        except (json.JSONDecodeError, KeyError):
            warnings.append(f"could not read prior links from {out_path}")
    mt = Matcher()
    mt.run(mentions, prior)
    links = mt.links()
    out_path.write_text(json.dumps(links, indent=1) + "\n")
    joined = Counter(r["source"] for r in links if not r["evidence"].get("minted") and not r["evidence"].get("anchor"))
    minted = Counter(r["source"] for r in links if r["evidence"].get("minted"))
    how = Counter()
    for r in links:
        e = r["evidence"]
        if e.get("anchor") or e.get("minted"):
            continue
        how["url_identical" if e.get("url") == "identical" else "org_season_only"] += 1
    kept_apart = neighbours_kept_apart(mt, mentions)
    report = {
        "inputs": counts, "warnings": warnings, "people_total": len(mt.people),
        "people_from_people_json": sum(1 for p in mt.people if p.anchored),
        "people_minted": sum(1 for p in mt.people if not p.anchored),
        "joined_by_source": dict(joined), "minted_by_source": dict(minted), "join_gate": dict(how),
        "ambiguous": len(mt.ambiguous), "ambiguous_sample": mt.ambiguous[:50],
        "possible_duplicates_in_people_json": mt.dup_people[:200],
        "same_name_same_org_kept_apart": len(kept_apart), "kept_apart_sample": kept_apart[:50],
    }
    REPORT.parent.mkdir(parents=True, exist_ok=True)
    REPORT.write_text(json.dumps(report, indent=1) + "\n")
    print(json.dumps({k: v for k, v in report.items() if not k.endswith("sample") and k != "possible_duplicates_in_people_json"}, indent=1))
    print(f"possible duplicates in people.json: {len(mt.dup_people)}; wrote {out_path} ({len(links)} links), {REPORT}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
