"""Fold athletic directors into the resolved dataset (people, tenures, tree edges, program admins).

Inputs (all optional except data/people.json, tenures.json, tree_edges.json, organizations.json):
  data/athletic_directors.json      directory rows (pipeline/athletic_directors.py crawl/bios)
  pipeline/extracts_ad/*.json       AD career extracts: the coach extract format, from work/bundles_ad/
                                    (bundle.py --ad) through pipeline/workflows/extract.js with args.admin
  pipeline/work/ad_bios_index.json  which bio file belongs to which AD (bio excerpt, bio quality)

Identity (never on name alone): a directory AD joins an existing person only when the names agree
(exact or nickname; a prefix or an initial is not enough) AND the person is on the same program's current
staff page this season (a shared organization and season, identity.py's gate) or carries the same bio URL.
Nobody is on two schools' current staffs at once, so a same-name coach currently at another school is never
linked; such pairs are only reported (possible_same_person_elsewhere). Everyone else becomes a new person.

Tenures added
  - the current AD / football sport administrator job: role = the title as published, roleGroup
    "administration", sport "athletics", sources = the staff directory (+ the AD's bio when an extract
    confirms the job, + public payroll rows naming the AD at that employer); start year only from the bio.
  - AD career history from extracts: administrative jobs as "administration"/"athletics"; coaching jobs go
    through resolve.classify like any coach stint (football coaching stints then form coaching tree edges).

Edges (tree_edges.json; every row added here carries "context": "administration" or, for coaching runs
built from AD bios, "addedBy": "athletic_directors"):
  - worked_alongside: an administration stint and a football coaching stint at the same org overlap
    (seasons by resolve.span; an undated stint never forms an edge); one row per contiguous run of shared seasons.
  - hired_by: the AD (an AD-titled stint, ad_titled(), with a known start year, from an extract or a sentence in the AD's own
    bio) started before the season a head coach's stint there started and was still AD then. Inferred from overlapping dates, never a stated fact ("basis": "inferred_from_dates");
    the app labels it "AD when hired". It replaces worked_alongside for that pair and org. A hire the AD's own
    bio states ("He hired Jay Hill as Cincinnati's head football coach") is hired_by with "basis": "stated_in_bio",
    its evidence and the bio URL, over the seasons the two have in common on record.
"""
from __future__ import annotations

import json
import re
import sys
from collections import Counter, defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parent
WORK = ROOT / "work"
DATA = ROOT.parent / "data"
sys.path.insert(0, str(ROOT))

import athletic_directors as A  # noqa: E402
import check_dataset as CD  # noqa: E402
import identity as I  # noqa: E402
import resolve as R  # noqa: E402

CURRENT_SEASON = R.CURRENT_SEASON
TAG = "athletic_directors"
STRONG_NAME = {"exact", "nickname"}

_ADMIN_ROLE = re.compile(
    r"\b(?:athletics?\s+director|director\s+of\s+(?:intercollegiate\s+)?athletics|\bA\.?D\.?\b|athletic\s+administration|"
    r"compliance|sport\s+administrator|senior\s+woman|swa\b|business\s+manager|chief\s+(?:operating|financial|of\s+staff)|"
    r"vice\s+president|vice\s+chancellor|dean\b|commissioner|(?:athletics?|donor|annual|external)\s+development|"
    r"development\s+(?:director|officer|office|staff)|director\s+of\s+(?:athletics?\s+)?development|fundraising|advancement|external\s+(?:relations|affairs)|"
    r"internal\s+operations|marketing|ticket|facilit|event|communications|sports\s+information|media\s+relations|"
    r"academic\s+(?:advis|support|coordinator)|student-athlete\s+(?:services|development|welfare)|life\s+skills|"
    r"intramural|recreation|administrator|administration)\b", re.I)
_COACH_ROLE = re.compile(r"\bcoach|coordinator\s+(?:of\s+)?(?:offense|defense|special)|\b(?:offensive|defensive|special\s+teams|recruiting)\s+coordinator|"
                         r"graduate\s+assistant|\bGA\b|analyst|quality\s+control|player|letter(?:ed|man|winner)|quarterback|linebacker", re.I)


def is_admin_role(role: str | None, sport: str | None = None) -> bool:
    """An athletics administration job ("Deputy Athletic Director", "Senior Associate AD for Compliance",
    "Director of Athletics") rather than a coaching job. A combined "AD/Head Baseball Coach" is administration."""
    r = role or ""
    if A.is_ad_title(r) or A.admin_rank(r) > 0:
        return True
    if (sport or "").lower() in ("athletics administration", "athletics", "administration"):
        return not _COACH_ROLE.search(r)
    return bool(_ADMIN_ROLE.search(r)) and not _COACH_ROLE.search(r)


_MONTH = r"(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?"
_WHEN = (r"(?:in|on|effective|since|during)\s+(?:the\s+)?(?:(?:spring|summer|fall|winter)\s+(?:of\s+)?|" + _MONTH +
         r"\s+(?:of\s+)?(?:\d{1,2}(?:st|nd|rd|th)?,?\s+)?)?((?:19|20)\d{2})\b")
_AD_PHRASE = r"(?P<ad>(?:interim\s+)?(?:director\s+of\s+(?:intercollegiate\s+)?athletics|athletics?\s+director|AD)\b)"
_STATED_START = [
    # "was named Director of Athletics at the University of Central Arkansas on July 1, 2024"
    re.compile(r"\b(?:was|were|been)\s+(?:officially\s+)?(?:named|hired|appointed|selected|tabbed|promoted|introduced)\s+(?:as\s+|to\s+)?(?:the\s+)?"
               r"(?:[\w'’.&-]+\s+){0,5}?" + _AD_PHRASE + r"[^.;]{0,90}?\b" + _WHEN, re.I),
    # "has served as Christopher Newport University's Director of Athletics since May of 2016"
    re.compile(r"\b(?:has\s+served|has\s+been)\s+as\s+(?:the\s+)?(?:[\w'’.&-]+\s+){0,5}?" + _AD_PHRASE + r"[^.;]{0,60}?\bsince\s+(?:"
               + _MONTH + r"\s+(?:of\s+)?(?:\d{1,2},?\s+)?)?((?:19|20)\d{2})\b", re.I),
]
# "enters her 16th season as Director of Athletics in 2026-27"
_NTH = re.compile(r"\b(?:enters?|entering|is\s+in|begins?|beginning)\s+(?:his|her|their|the|a)?\s*(\d{1,2})(?:st|nd|rd|th)\s+(?:year|season)\s+as\s+"
                  r"(?:the\s+)?(?:[\w'’.&-]+\s+){0,5}?" + _AD_PHRASE + r"[^.;]{0,60}?\b(?:in\s+)?((?:19|20)\d{2})(?:\s*[-–]\s*\d{2,4})?", re.I)
_OTHER_SCHOOL = re.compile(r"\b(?:[A-Z][\w'’.&-]*\s+){0,4}(?:College|University|State|Institute|Academy|School|Conference)\b(?:\s+of(?:\s+[A-Z][\w'’.&-]*){1,3})?")


def _names_program(sentence: str, names: list[str]) -> bool:
    """True when the text (the matched clause) names no school, or names this one ("at the University of Central Arkansas")."""
    low = sentence.lower()
    if any(n and n.lower() in low for n in names):
        return True
    return not _OTHER_SCHOOL.search(sentence)


def _bio_body(text: str, person: str) -> str:
    """The bio text, with a name heading joined to the sentence it begins ("Shawn Tucker\nwas named ...")."""
    body = text.split("\n---\n", 1)[-1]
    if person:
        body = re.sub(r"^\s*" + re.escape(person) + r"\s*\n", person + " ", body, count=1)
    return body


def _start_ok(sent: str, m: re.Match, interim_now: bool) -> bool:
    """The matched job is the head of athletics (not "Deputy"/"Associate"/"assistant principal and", not an award
    "Athletic Director of the Year"), and an interim start counts only for an AD who is still interim."""
    lead = sent[max(0, m.start() - 40):m.end("ad")]
    if A._SUB_RE.search(sent[m.start():m.start("ad")]) or re.search(r"\bof\s+the\s+year\b", sent[m.end("ad"):m.end("ad") + 15], re.I):
        return False
    if re.search(r"\binterim\b", lead, re.I) and not interim_now:
        return False
    return True


def stated_ad_start(text: str, names: list[str], person: str = "", interim_now: bool = False,
                    season: int = CURRENT_SEASON) -> tuple[int, bool, str] | None:
    """(start year, year stated outright, evidence) for the current AD job, from the AD's own bio: "was named Director
    of Athletics at X on July 1, 2024", "has served as X's Director of Athletics since May of 2016", or "enters her 16th
    season as Director of Athletics in 2026-27" (2026 - 15, not stated outright). Only a clause that names this school
    or no school counts, so an earlier AD job elsewhere ("was named athletic director at Ripon College in 2015") never does.
    None when the bio says nothing of the kind."""
    body = _bio_body(text, person)
    last = (person.split() or [""])[-1].lower()
    for sent in re.split(r"(?<=[.!?])\s+|\n+", body)[:40]:
        # about the bio's own subject: the surname, or a sentence that starts with a pronoun
        if last and last not in sent.lower() and not re.match(r"\s*(?:he|she|they)\b", sent, re.I):
            continue
        for rx in _STATED_START:
            m = rx.search(sent)
            if m and _start_ok(sent, m, interim_now) and _names_program(m.group(0), names):
                y = int(m.group(m.lastindex))
                if 1950 <= y <= season:
                    return y, True, _evidence(sent, m)
        m = _NTH.search(sent)
        if m and _start_ok(sent, m, interim_now) and _names_program(m.group(0), names):
            n, y = int(m.group(1)), int(m.group(3))
            if 1 <= n <= 50 and 1990 <= y <= season + 1:
                return y - (n - 1), False, _evidence(sent, m)
    return None


def _evidence(sent: str, m: re.Match) -> str:
    """At most 20 words of the sentence, ending with the match."""
    words = sent[:m.end()].split()
    return " ".join(words[-20:])


_NAME = r"(?P<name>[A-Z][\w'’.-]+(?:\s+[A-Z][\w'’.-]+){1,2})"
_STATED_HIRE = [
    # "He hired Jay Hill as Cincinnati's head football coach in December 2026"
    re.compile(r"\b(?:hired|named|tabbed|selected|appointed)\s+" + _NAME + r"\s+(?:as\s+)?(?:the\s+)?[^.;]{0,45}?\bhead\s+football\s+coach"),
    # "the high-profile hire of Head Football Coach Michael Vick"
    re.compile(r"\bhir(?:e|ing)\s+of\s+(?:new\s+)?(?:head\s+football\s+coach|football\s+head\s+coach)\s+" + _NAME, re.I),
]


def stated_hires(text: str, person: str) -> list[tuple[str, str]]:
    """(name, evidence) for each head football coach the AD's own bio says the AD hired. The sentence has to be about
    the AD (the AD's surname, or a pronoun at its start), so "X was named head football coach" in a bio never counts."""
    body = _bio_body(text, person)
    last = (person.split() or [""])[-1].lower()
    out = []
    for sent in re.split(r"(?<=[.!?])\s+|\n+", body):
        if not re.match(r"\s*(?:he|she|they)\b", sent, re.I) and (not last or last not in sent.lower()):
            continue
        for rx in _STATED_HIRE:
            for m in rx.finditer(sent):
                name = re.sub(r"\s+(?:As|To|In|On|For)$", "", m.group("name")).rstrip(".,")
                if last and last in name.lower():
                    continue
                words = sent[:m.end()].split()
                out.append((name, " ".join(words[-20:])))
    return out


def ad_titled(role: str | None) -> bool:
    """An AD-titled stint, for the hired_by gate: athletic_directors.is_ad_title (the head of athletics) and the
    same coarse title test check_dataset.py applies to every inferred hired_by edge, so the merge never draws an
    edge the invariant rejects ("VP for Athletics" passes is_ad_title but not the check's spelled-out "vice
    president": such an AD keeps worked_alongside)."""
    return bool(role) and A.is_ad_title(role) and bool(CD.AD_TITLE.search(role))


def listing_url(r: dict, e: dict) -> str | None:
    """The page that lists the person in the job: the athletics staff directory, or for an AD taken from the
    university's own pages (ad_university.py) that page or press release."""
    return e.get("sourceUrl") or r.get("directoryUrl")


def listing_kind(e: dict) -> str:
    """The tenure source type: 'staff_directory' | 'university_page' | 'university_press_release'."""
    return e["source"] if e.get("source") in ("university_page", "university_press_release") else "staff_directory"


def same_admin_job(role: str, title: str) -> bool:
    """An extracted administration role is the job the directory lists now: the same rank (athletic director,
    deputy, senior associate, associate, assistant AD), or for other titles most of the role's words.
    "Athletic director" is the directory's "VP for Athletics and Recreation"; the bio's earlier "equipment
    room" job at the same school is not (its 1993 start is not the AD's start)."""
    ra, rt = A.admin_rank(role), A.admin_rank(title)
    if ra or rt:
        return ra == rt
    return R._title_overlap(role, title) >= 0.5


def duplicates(h: dict, t: dict) -> bool:
    """A history row from an AD's bio repeats a stint already on record (a linked coach's own bio, which is the
    record for that coach): same org, playing flag and sport, and either is undated or their seasons overlap.
    The role group is not compared: the AD bio's "Coach" or "Staff (under Charlie Weis)" for a season the coach's
    own bio calls "Special Teams Coordinator" is the same job told less exactly."""
    if (h["orgId"], h["asPlayer"], h["sport"]) != (t["orgId"], t["asPlayer"], t.get("sport", "football")):
        return False
    if h["startYear"] is None or t["startYear"] is None:
        return True
    a, b = R.span(h), R.span(t)
    return bool(a and b and max(a[0], b[0]) <= min(a[1], b[1]))


def admin_title_names_row(r: dict, title: str) -> bool:
    """resolve.title_names_row, except that an administration role has to match one part of the title at the same
    rank: "Assistant Athletics Director" is not named by "Director of Athletics" (resolve's title words ignore
    "assistant"), "Assistant Vice President for Athletics" is named by "Assistant Vice President for Athletics |
    Director of Athletics"."""
    if r["roleGroup"] != "administration":
        return R.title_names_row(r, title)
    rank = A.admin_rank(r["role"])
    return any(A.admin_rank(part) == rank and R._title_overlap(r["role"], part) >= 0.6
               for part in re.split(r"\s*(?:/|\||;|&|,)\s*", title or "") if part)


def current_rules(rows: list[dict], pid: str, new_tenures: list[dict], current_of: dict[str, dict],
                  person_by_id: dict[str, dict]) -> Counter:
    """resolve's current-stint rules for one person's history rows: one current stint per person. For an
    administrator added from the directory it is the directory job (the AD job is primary); for a coach the
    directory also lists it stays the coaching record's current stint. Another open role at that school is a
    concurrent role (runs to the current season, not isCurrent) when the current title still names it ('Director
    of Athletics/Head Baseball Coach'), or when its evidence says it is still held ('2014-present'); otherwise it is
    no longer held and keeps the end year its source gives (unknown stays unknown)."""
    p = person_by_id[pid]
    if p.get("addedBy") == TAG:
        current = next(t for t in new_tenures if t["personId"] == pid and t["isCurrent"])
        title = current["role"]
    else:
        current = current_of.get(pid)
        title = p.get("currentTitle") or (current or {}).get("role") or ""
    done = Counter()
    if current is None:
        for r in rows:
            r["isCurrent"] = False
        return done
    done.update(R.concurrent_or_ended(rows, current, title, names=admin_title_names_row))
    done["open_rows_held_per_evidence"] += R.mark_held_per_evidence(rows, current)
    return done


def _load(path: Path, default):
    return json.loads(path.read_text()) if path.exists() else default


def _strip_previous(people: list[dict], tenures: list[dict], edges: list[dict]) -> tuple[list, list, list]:
    """Undo an earlier merge in these files (so the command can be rerun on its own output)."""
    keep_people = []
    for p in people:
        if p.get("addedBy") == TAG:
            continue
        prev = p.pop("adPrev", None)
        if prev:
            p.update(prev)
        keep_people.append(p)
    ids = {p["id"] for p in keep_people}
    tenures = [t for t in tenures if t.get("addedBy") != TAG and t["personId"] in ids]
    edges = [e for e in edges if e.get("addedBy") != TAG and e.get("context") != "administration"]
    return keep_people, tenures, edges


def bio_quality(chars: int | None) -> str:
    if not chars:
        return "none"
    return "thin" if chars < 300 else "full"


def unique_slug(base: str, taken: set[str], program_slug: str) -> str:
    """The person's slug; a namesake of someone already in the data gets '<slug>-<program>-athletics' (not the coaches'
    '<slug>-<program>' namesake form, which would require renaming the other person too)."""
    slug = R.slugify(base)
    if slug not in taken:
        return slug
    for cand in (f"{slug}-{program_slug}-athletics",):
        if cand not in taken:
            return cand
    i = 2
    while f"{slug}-{i}" in taken:
        i += 1
    return f"{slug}-{i}"


class Linker:
    """Finds the existing person a directory entry is, under the rules in the module docstring."""

    def __init__(self, people: list[dict]):
        self.by_block: dict[str, list[tuple[dict, I.Name]]] = defaultdict(list)
        self.by_url: dict[str, dict] = {}
        for p in people:
            n = I.parse(p["fullName"])
            for b in n.blocks:
                self.by_block[b].append((p, n))
            if p.get("sourceUrl"):
                self.by_url[I.canon_url(p["sourceUrl"])] = p

    def candidates(self, name: str) -> list[tuple[dict, str]]:
        n = I.parse(name)
        out, seen = [], set()
        for b in n.blocks:
            for p, pn in self.by_block.get(b, []):
                k = I.name_kind(n, pn)
                if k and p["id"] not in seen:
                    seen.add(p["id"])
                    out.append((p, k))
        return out

    def link(self, name: str, org_id: str, bio_url: str | None) -> tuple[dict | None, dict]:
        """(person or None, evidence). Same bio URL, or a strong name match on the same program's current staff."""
        cands = self.candidates(name)
        if bio_url:
            p = self.by_url.get(I.canon_url(bio_url))
            if p and any(c[0]["id"] == p["id"] for c in cands):
                return p, {"rule": "same_bio_url"}
        here = [(p, k) for p, k in cands if p.get("currentOrgId") == org_id and k in STRONG_NAME]
        if len(here) == 1:
            p, k = here[0]
            return p, {"rule": "same_program_current_staff", "name": k, "season": CURRENT_SEASON}
        if len(here) > 1:
            return None, {"rule": "ambiguous_same_program", "candidates": [p["id"] for p, _ in here]}
        elsewhere = [p["id"] for p, k in cands if k in STRONG_NAME]
        return None, ({"rule": "possible_same_person_elsewhere", "candidates": elsewhere[:5]} if elsewhere else {"rule": "new"})


def _org_resolver(orgs: list[dict]):
    """Map an extracted org string to an organizations.json id (resolve.OrgIndex for NCAA members, then an exact
    normalized-name match), or create a new non-registry org row."""
    registry = json.loads((WORK / "registry.json").read_text()) if (WORK / "registry.json").exists() else []
    members = _load(ROOT / "ncaa_members.json", [])
    mfb = _load(ROOT / "ncaa_mfb.json", [])
    idx = R.OrgIndex(registry, members, mfb) if registry else None
    by_id = {o["id"]: o for o in orgs}
    by_name: dict[str, list[str]] = defaultdict(list)
    for o in orgs:
        for nm in {o["name"], o.get("shortName") or ""}:
            if nm:
                by_name[R.norm_org(nm)].append(o["id"])
    created: list[dict] = []

    def resolve_org(raw: str, level: str | None, evidence: str | None) -> str | None:
        raw = (raw or "").strip()
        if not raw:
            return None
        if idx:
            oid, _how = idx.match(raw, level if level not in (None, "unknown", "other") else None, evidence)
            if oid and oid in by_id:
                return oid
        ids = by_name.get(R.norm_org(raw)) or []
        if len(set(ids)) == 1:
            return ids[0]
        if len(set(ids)) > 1:
            return None  # ambiguous name: no org, no stint
        slug = R.slugify(raw)
        oid = f"org-{slug}"
        if oid not in by_id:
            kind = R.org_kind(raw, [level or ""])
            row = {"id": oid, "slug": slug, "name": raw, "shortName": raw, "nickname": None, "kind": kind,
                   "level": R.org_level(kind, [level or ""]), "conference": None, "conferenceAbbr": None, "state": None,
                   "athleticsUrl": None, "ncaaOrgId": None, "inRegistry": False, "addedBy": TAG}
            by_id[oid] = row
            by_name[R.norm_org(raw)].append(oid)
            created.append(row)
        return oid

    return resolve_org, created


def _years(start, end, current: bool) -> tuple[int, int] | None:
    return R.span({"startYear": start, "endYear": end, "isCurrent": current})


def _runs(years: set[int]) -> list[tuple[int, int]]:
    """Contiguous runs of seasons: {2016, 2020, 2021} -> [(2016, 2016), (2020, 2021)]."""
    out: list[tuple[int, int]] = []
    for y in sorted(years):
        if out and y == out[-1][1] + 1:
            out[-1] = (out[-1][0], y)
        else:
            out.append((y, y))
    return out


def build_admin_edges(tenures: list[dict], admin_person_ids: set[str]) -> list[dict]:
    """worked_alongside / hired_by between administration stints and football coaching stints (see docstring).
    worked_alongside: one row per contiguous run of shared seasons. hired_by: one row over the head coaching
    stint's shared seasons, in place of every worked_alongside row for that pair and org."""
    by_org: dict[str, list[dict]] = defaultdict(list)
    for t in tenures:
        by_org[t["orgId"]].append(t)
    shared: dict[tuple, set[int]] = defaultdict(set)
    hired: dict[tuple, dict] = {}
    for oid, rows in by_org.items():
        admins = [t for t in rows if t["roleGroup"] == "administration" and t["personId"] in admin_person_ids]
        if not admins:
            continue
        coaches = [t for t in rows if not t["asPlayer"] and t.get("sport", "football") == "football"
                   and t["roleGroup"] not in ("other", "player", "administration")]
        for a in admins:
            sa = R.span(a)
            if not sa:
                continue
            is_ad = ad_titled(a["role"])
            for c in coaches:
                if c["personId"] == a["personId"]:
                    continue
                sc = R.span(c)
                if not sc:
                    continue
                lo, hi = max(sa[0], sc[0]), min(sa[1], sc[1])
                if lo > hi:
                    continue
                key = (a["personId"], c["personId"], oid)
                shared[key] |= set(range(lo, hi + 1))
                # strictly earlier: an AD named in the same year as the head coach's first season may have started
                # after the hire (a December hire for next season), so that pair stays worked_alongside
                if (is_ad and c["roleGroup"] == "head_coach" and a.get("startYear") is not None
                        and c.get("startYear") is not None and a["startYear"] < c["startYear"] <= sa[1]):
                    prev = hired.get(key)
                    if not prev or c["startYear"] > prev["startYear"]:
                        hired[key] = {"kind": "hired_by", "mentorId": a["personId"], "menteeId": c["personId"], "orgId": oid,
                                      "startYear": c["startYear"], "endYear": hi, "context": "administration",
                                      "basis": "inferred_from_dates"}
    out = []
    for key, years in shared.items():
        if key in hired:
            out.append(hired[key])
            continue
        for lo, hi in _runs(years):
            out.append({"kind": "worked_alongside", "mentorId": key[0], "menteeId": key[1], "orgId": key[2],
                        "startYear": lo, "endYear": hi, "context": "administration"})
    return sorted(out, key=lambda e: (e["orgId"], e["mentorId"], e["menteeId"], e["startYear"]))


def merge(data_dir: Path = DATA, ad_file: Path | None = None, extract_dir: Path | None = None) -> dict:
    ad_rows = _load(ad_file or (DATA / "athletic_directors.json"), [])
    people = json.loads((data_dir / "people.json").read_text())
    tenures = json.loads((data_dir / "tenures.json").read_text())
    edges = json.loads((data_dir / "tree_edges.json").read_text())
    orgs = json.loads((data_dir / "organizations.json").read_text())
    orgs = [o for o in orgs if o.get("addedBy") != TAG]
    people, tenures, edges = _strip_previous(people, tenures, edges)
    stats: Counter = Counter()
    if not ad_rows:
        _write(data_dir, people, tenures, edges, orgs, [])
        return {"athletic_director_rows": 0}

    org_by_id = {o["id"]: o for o in orgs}
    bios = {b["url"]: b for b in _load(WORK / "ad_bios_index.json", []) if b.get("status") == 200}
    extracts = {}
    for f in sorted((extract_dir or A.AD_EXTRACTS).glob("*.json")):
        for c in json.loads(f.read_text()):
            if c.get("bio_url") and not c.get("exclude"):
                extracts[c["bio_url"]] = c
    linker = Linker(people)
    taken = {p["slug"] for p in people}
    person_by_id = {p["id"]: p for p in people}
    resolve_org, created_orgs = _org_resolver(orgs)
    admins_out: list[dict] = []
    review: list[dict] = []
    new_tenures: list[dict] = []
    ad_person_ids: set[str] = set()
    placed: dict[tuple[str, str], str] = {}  # (program, folded name) -> person id, so one person per program

    def person_for(r: dict, e: dict, role_kind: str) -> tuple[str, bool]:
        key = (r["programId"], I.fold(e["name"]))
        if key in placed:
            return placed[key], False
        p, ev = linker.link(e["name"], r["programId"], e.get("url"))
        if p:
            stats[f"linked_{role_kind}"] += 1
            stats[f"linked_rule:{ev['rule']}"] += 1
            review.append({"programId": r["programId"], "name": e["name"], "title": e["title"], "personId": p["id"], **ev})
            placed[key] = p["id"]
            return p["id"], True
        if ev["rule"] != "new":
            review.append({"programId": r["programId"], "name": e["name"], "title": e["title"], "personId": None, **ev})
            stats[f"not_linked:{ev['rule']}"] += 1
        pn = R.parse_name(e["name"])
        prog = org_by_id.get(r["programId"], {"slug": r["programId"]})
        slug = unique_slug(pn["fullName"] or e["name"], taken, prog.get("slug") or r["programId"])
        taken.add(slug)
        b = bios.get(e.get("url"))
        bio_file = ROOT / b["file"] if b else None
        person = {"id": f"p-{slug}", "slug": slug, "fullName": pn["fullName"] or e["name"], "firstName": pn["firstName"],
                  "lastName": pn["lastName"], "currentOrgId": r["programId"], "currentTitle": e["title"],
                  "roleGroup": "administration", "unit": None, "almaMater": (extracts.get(e.get("url")) or {}).get("alma_mater"),
                  "hometown": None, "about": None,
                  "bioExcerpt": R.bio_excerpt(bio_file, pn["firstName"], pn["lastName"]) if bio_file and bio_file.exists() else None,
                  "bioQuality": bio_quality(b["chars"] if b else 0), "sourceUrl": e.get("url") or listing_url(r, e),
                  "claimed": False, "isDemo": False, "addedBy": TAG}
        people.append(person)
        person_by_id[person["id"]] = person
        placed[key] = person["id"]
        stats[f"new_{role_kind}"] += 1
        return person["id"], False

    for r in ad_rows:
        if not r.get("athleticDirectors") and not r.get("footballAdministrators"):
            continue
        if r["programId"] not in org_by_id:
            stats["program_not_in_organizations"] += 1
            continue
        for kind, key in (("athletic_director", "athleticDirectors"), ("football_administrator", "footballAdministrators")):
            for e in r.get(key) or []:
                pid, linked = person_for(r, e, kind)
                ad_person_ids.add(pid)
                admins_out.append({"orgId": r["programId"], "personId": pid, "kind": kind, "title": e["title"],
                                   "directoryUrl": listing_url(r, e), "bioUrl": e.get("url"), "linkedToExistingPerson": linked,
                                   "statedBy": e.get("statedBy") or (e["source"] if listing_kind(e) != "staff_directory" else "directory_title"), "evidence": e.get("evidence") or e["title"],
                                   "basis": e.get("basis")})
                if any(t["personId"] == pid and t["orgId"] == r["programId"] and t.get("addedBy") == TAG and t["role"] == e["title"]
                       for t in new_tenures):
                    continue  # the AD who is also named the football administrator: one stint
                if kind == "football_administrator" and any(t["personId"] == pid and t["orgId"] == r["programId"] and t.get("addedBy") == TAG
                                                            for t in new_tenures):
                    continue
                srcs = [{"type": listing_kind(e), "url": listing_url(r, e), "year": CURRENT_SEASON}] + list(e.get("payroll") or [])
                # the start year from the university's own announcement of the hire (ad_university.attach_start_years)
                sy = e.get("startYear") if kind == "athletic_director" else None
                if sy is not None:
                    if (e["startYearSource"], e["startYearSourceUrl"]) != (srcs[0]["type"], srcs[0]["url"]):
                        srcs.append({"type": e["startYearSource"], "url": e["startYearSourceUrl"]})
                    stats["ad_start_year_from_university"] += 1
                new_tenures.append({"personId": pid, "orgId": r["programId"], "role": e["title"], "roleGroup": "administration",
                                    "unit": None, "sport": "athletics", "startYear": sy, "endYear": None, "isCurrent": True,
                                    "asPlayer": False, "yearsExplicit": sy is not None,
                                    "evidence": e["startYearEvidence"] if sy is not None else e["title"], "sourceUrl": listing_url(r, e),
                                    "verified": len(srcs) > 1, "sortOrder": 0, "sources": srcs, "addedBy": TAG, "_bio": e.get("url")})
                # a linked person keeps the coaching record's role group and current stint: the AD job is shown from
                # program_admins, and a former coach's coaching history stays as it was

    # ---------------------------------------------------------------- AD career history (extracts)
    # Each extracted stint goes through resolve's own steps (stint_parts: unstated future starts, player roles,
    # ';'-joined roles split; tenure_row: role cleaning and role groups, 'other' for any sport but football), so
    # an AD's coaching history reads like any coach's. Administration jobs are then roleGroup 'administration',
    # sport 'athletics'. The current stint is the directory job (see current_rules).
    by_person_bio: dict[str, str] = {}
    for t in new_tenures:
        if t.get("_bio"):
            by_person_bio.setdefault(t["_bio"], t["personId"])
    history_by: dict[str, list[dict]] = defaultdict(list)
    for url, c in extracts.items():
        pid = by_person_bio.get(url)
        if not pid:
            stats["extract_without_directory_person"] += 1
            continue
        stats["people_with_extract"] += 1
        for s in c.get("stints") or []:
            if not s.get("org"):
                continue
            org_id = resolve_org(s.get("org"), s.get("level"), s.get("evidence"))
            if not org_id:
                stats["history_stint_org_unresolved"] += 1
                continue
            for part in R.stint_parts(s, stats):
                row = R.tenure_row(part, pid, org_id, url, stats)
                role = R.strip_annotations(part.get("role") or "") or (part.get("role") or "")
                admin = not row["asPlayer"] and is_admin_role(role, part.get("sport"))
                # the current directory job: the extract's dated version of the same job supplies the start year
                mine = next((t for t in new_tenures if t["personId"] == pid and t["orgId"] == org_id and t["isCurrent"]), None)
                if admin and mine and row["endYear"] in (None, CURRENT_SEASON) and same_admin_job(role, mine["role"]):
                    if row["startYear"] and (mine["startYear"] is None or row["startYear"] < mine["startYear"]):
                        mine["startYear"], mine["yearsExplicit"] = row["startYear"], row["yearsExplicit"]
                    R.add_source(mine, {"type": "bio", "url": url})
                    mine["verified"] = True
                    continue
                if admin:
                    row.update(role=R.clean_role(role) or role, roleGroup="administration", unit=None, sport="athletics")
                row.update(sortOrder=0, addedBy=TAG)
                history_by[pid].append(row)
                stats["history_stints_admin" if admin else "history_stints_coaching"] += 1
    history: list[dict] = []
    current_of = {t["personId"]: t for t in tenures if t["isCurrent"] and t["roleGroup"] != "administration"}
    existing_by: dict[str, list[dict]] = defaultdict(list)
    for t in tenures:
        existing_by[t["personId"]].append(t)
    for pid, rows in history_by.items():
        stats["borrowed_evidence_dropped"] += R.drop_borrowed_evidence(rows)
        stats.update(R.merge_duplicate_rows(rows))
        # a linked coach already has these coaching stints (the coach's own bio): keep only rows that add a job
        before = len(rows)
        rows[:] = [h for h in rows if not any(duplicates(h, t) for t in existing_by.get(pid, ()))]
        stats["history_rows_already_on_record"] += before - len(rows)
        stats.update(current_rules(rows, pid, new_tenures, current_of, person_by_id))
        for r in rows:
            for k in [k for k in r if k.startswith("_")]:
                del r[k]
        history += rows
    # no extract: the AD's own bio may still say when the job started ("was named Director of Athletics ... in 2019")
    for t in new_tenures:
        if t["startYear"] is not None or not t.get("_bio") or not A.is_ad_title(t["role"]):
            continue
        b = bios.get(t["_bio"])
        f = ROOT / b["file"] if b else None
        if not f or not f.exists():
            continue
        o = org_by_id.get(t["orgId"], {})
        got = stated_ad_start(f.read_text(), [o.get("shortName"), o.get("name"), o.get("nickname")],
                              person_by_id[t["personId"]]["fullName"], bool(re.search(r"\binterim\b", t["role"], re.I)))
        if got:
            t["startYear"], t["yearsExplicit"], t["evidence"] = got
            R.add_source(t, {"type": "bio", "url": t["_bio"]})
            t["verified"] = True
            stats["ad_start_year_from_bio_sentence"] += 1
    added = new_tenures + history
    for t in added:
        t["corroboration"] = R.corroboration_level(t["sources"])
    tenures += added
    # sort order per person: current first, then latest start (same rule as resolve)
    touched = {t["personId"] for t in added}
    mine_by: dict[str, list[dict]] = defaultdict(list)
    for t in tenures:
        if t["personId"] in touched:
            mine_by[t["personId"]].append(t)
    for rows in mine_by.values():
        rows.sort(key=lambda r: r["sortOrder"])
        rows.sort(key=lambda r: (not r["isCurrent"], -(r["startYear"] or 0)))
        for i, r in enumerate(rows):
            r["sortOrder"] = i

    # ---------------------------------------------------------------- edges
    admin_edges = build_admin_edges(tenures, ad_person_ids)
    # a hire the AD's own bio states ("He hired Jay Hill as Cincinnati's head football coach"): hired_by with that
    # evidence, for the one head coach at the school with that name, over the seasons both were there
    hc_by_org: dict[str, list[dict]] = defaultdict(list)
    for t in tenures:
        if t["roleGroup"] == "head_coach" and not t["asPlayer"] and t.get("sport", "football") == "football":
            hc_by_org[t["orgId"]].append(t)
    edge_at: dict[tuple, list[int]] = defaultdict(list)
    for i, e in enumerate(admin_edges):
        edge_at[(e["mentorId"], e["menteeId"], e["orgId"])].append(i)
    drop: set[int] = set()
    for t in new_tenures:
        b = bios.get(t.get("_bio") or "")
        if not b or not A.is_ad_title(t["role"]) or not (ROOT / b["file"]).exists():
            continue
        ad_name = person_by_id[t["personId"]]["fullName"]
        for name, ev in stated_hires((ROOT / b["file"]).read_text(), ad_name):
            n = I.parse(name)
            cands = {h["personId"] for h in hc_by_org[t["orgId"]]
                     if I.name_kind(n, I.parse(person_by_id[h["personId"]]["fullName"])) in STRONG_NAME}
            if len(cands) != 1:
                stats["stated_hire_unmatched"] += 1
                continue
            cid = cands.pop()
            idx = edge_at.get((t["personId"], cid, t["orgId"])) or []
            if not idx:
                stats["stated_hire_no_overlap"] += 1
                continue  # no seasons in common on record: nothing to draw
            # the latest run of shared seasons carries the stated hire; any earlier runs go
            idx = sorted(idx, key=lambda i: admin_edges[i]["startYear"])
            e = admin_edges[idx[-1]]
            admin_edges[idx[-1]] = dict(e, kind="hired_by", basis="stated_in_bio", evidence=ev, sourceUrl=t["_bio"])
            drop |= set(idx[:-1])
            stats["stated_hire"] += 1
    admin_edges = [e for i, e in enumerate(admin_edges) if i not in drop]
    # coaching runs from AD bios (a former coach's assistant years): the coaching tree rule, AD people only
    coach_orgs = {t["orgId"] for t in history if t["roleGroup"] not in ("administration",) and t["sport"] == "football"}
    # colleges, and any org where resolve already drew coaching edges (a pro team such as the Oakland Raiders):
    # resolve's placeholder, ambiguous and non-football orgs have none, so they stay without edges here too
    known_orgs = ({o["id"] for o in orgs if o.get("inRegistry") or o.get("kind") == "college"}
                  | {e["orgId"] for e in edges if e.get("context") != "administration"})
    coach_edges = []
    if coach_orgs:
        subset = [t for t in tenures if t["orgId"] in coach_orgs & known_orgs]
        have_edges = {(e["kind"], e["mentorId"], e["menteeId"], e["orgId"], e["startYear"]) for e in edges}
        for e in R.build_edges(subset):
            if (e["mentorId"] in ad_person_ids or e["menteeId"] in ad_person_ids) and \
                    (e["kind"], e["mentorId"], e["menteeId"], e["orgId"], e["startYear"]) not in have_edges:
                coach_edges.append(dict(e, addedBy=TAG))
    for t in added:
        t.pop("_bio", None)
    edges += admin_edges + coach_edges
    orgs += created_orgs
    _write(data_dir, people, tenures, edges, orgs, admins_out)
    if data_dir.resolve() == DATA.resolve():
        (WORK / "ad_identity_review.json").write_text(json.dumps(review, indent=1, ensure_ascii=False))
    out = {
        "programs_with_ad": len({a["orgId"] for a in admins_out if a["kind"] == "athletic_director"}),
        "programs_with_football_administrator": len({a["orgId"] for a in admins_out if a["kind"] == "football_administrator"}),
        "admin_people": len(ad_person_ids),
        "tenures_added": len(added),
        "edges_admin_worked_alongside": sum(1 for e in admin_edges if e["kind"] == "worked_alongside"),
        "edges_hired_by": sum(1 for e in admin_edges if e["kind"] == "hired_by"),
        "edges_hired_by_stated_in_bio": sum(1 for e in admin_edges if e.get("basis") == "stated_in_bio"),
        "edges_coaching_from_ad_bios": len(coach_edges),
        "orgs_created": len(created_orgs),
        **dict(stats),
    }
    return out


def _write(data_dir: Path, people, tenures, edges, orgs, admins) -> None:
    for name, rows in (("people", people), ("tenures", tenures), ("tree_edges", edges), ("organizations", orgs),
                       ("program_admins", admins)):
        (data_dir / f"{name}.json").write_text(json.dumps(rows, indent=1, ensure_ascii=False))


def merge_and_record(data_dir: Path = DATA) -> dict:
    """merge(), then the counts under "athletic_directors" in stats.json (as resolve.py records them), so a merge
    run on its own leaves the same stats as a full resolve."""
    out = merge(data_dir)
    sp = data_dir / "stats.json"
    if sp.exists():
        stats = json.loads(sp.read_text())
        stats["athletic_directors"] = out
        sp.write_text(json.dumps(stats, indent=1))
    return out


if __name__ == "__main__":
    a = sys.argv[1:]
    d = Path(a[a.index("--data") + 1]) if "--data" in a else DATA
    print(json.dumps(merge_and_record(d), indent=1))
