"""Tests for pipeline/identity.py (cross-source person matching).

Run: python3 -I pipeline/test_identity.py   (also collected by pytest)
Covers: name parsing and first-name equivalence (nicknames, prefixes, initials, suffixes, middle
initials), URL canonicalization and slugs, the never-on-name-alone gate, the tricky cases (two
Mike Smiths at different schools; a coach who moved from FCS to FBS; nickname variants; father
and son on one staff with and without a suffix; two careers that run at different schools in the
same seasons), ambiguity, deterministic ids and order independence, prior-id reuse, and the
loaders (staff, archive, salary, half-written extract files).
"""
import json
import random
import sys
import tempfile
import traceback
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import identity as I  # noqa: E402
from identity import Matcher, Mention, canon_url, first_kind, name_kind, parse, url_slug  # noqa: E402

HOBART, UNION, FCS_X, FBS_Y, AVERETT, CNU = "ncaa-1", "ncaa-2", "ncaa-3", "ncaa-4", "ncaa-44", "ncaa-139"


def person(ref, name, seasons, url=None, roles=None, alma=None, schools=()):
    os_ = {(o, y) for o, ys in seasons.items() for y in ys}
    r = {(o, y): {(roles or {}).get(o, "position_coach")} for o, y in os_}
    sch = set(schools) | ({alma} if alma else set())
    return Mention("people", ref, parse(name), canon_url(url), frozenset(os_), frozenset(seasons), frozenset(sch),
                   alma, r, None, ref, None)


def staff(program, season, name, url=None, role="position_coach", source="staff"):
    return Mention(source, f"{program}|{season}|{canon_url(url) or name}", parse(name), canon_url(url),
                   frozenset({(program, season)}), frozenset({program}), frozenset(), None,
                   {(program, season): {role}}, (source, program, season), None, program)


def extract(ref, name, seasons, url=None, alma=None, roles=None):
    os_ = {(o, y) for o, ys in seasons.items() for y in ys}
    r = {(o, y): {(roles or {}).get(o, "position_coach")} for o, y in os_}
    return Mention("extract", ref, parse(name), canon_url(url), frozenset(os_), frozenset(seasons),
                   frozenset({alma} if alma else ()), alma, r, None, None, None)


def run(mentions, prior=None):
    mt = Matcher()
    mt.run(mentions, prior)
    return mt


def same(mt, a, b):
    return mt.person_of(a.key) == mt.person_of(b.key)


# ------------------------------------------------------------------ names and urls
def test_names():
    errors = []
    cases = [("mike", "michael", "nickname"), ("bill", "william", "nickname"), ("tom", "thomas", "nickname"),
             ("tommy", "thomas", "nickname"), ("matt", "matthew", "nickname"), ("zach", "zachary", "nickname"),
             ("j", "john", "initial"), ("mike", "mike", "exact"), ("mike", "mark", None), ("tj", "cj", None),
             ("bill", "robert", None), ("al", "alexander", "nickname"), ("liam", "william", "nickname")]
    for a, b, want in cases:
        if first_kind(a, b) != want:
            errors.append(f"first_kind({a}, {b}) = {first_kind(a, b)}, want {want}")
    n = parse("Mike Smith Jr.")
    if (n.first, n.last, n.suffix) != ("mike", "smith", "jr"):
        errors.append(f"suffix parse: {n}")
    n = parse("Chris Rutledge, III")
    if n.suffix != "iii":
        errors.append(f"comma suffix: {n}")
    n = parse("Terry M. Smith")
    if (n.first, n.middle, n.last) != ("terry", "m", "smith"):
        errors.append(f"middle initial: {n}")
    n = parse("Ryan DiVergilis '24")
    if (n.first, n.last) != ("ryan", "divergilis"):
        errors.append(f"class year: {n}")
    n = parse("Robert \"Bobby\" Jones")
    if "bobby" not in n.alts:
        errors.append(f"quoted nickname kept as alt: {n}")
    n = parse("J. Michael Smith")
    if "michael" not in n.alts:
        errors.append(f"second given name kept when first is an initial: {n}")
    n = parse("Tristan Simpson-King")
    if n.blocks != {"simpsonking", "king"}:
        errors.append(f"hyphenated blocks: {n.blocks}")
    pairs = [("Mike Smith", "Michael Smith", "nickname"), ("Mike Smith", "Mike Smith Jr.", "exact"),
             ("Mike Smith Jr.", "Mike Smith Sr.", None), ("Mike Smith II", "Mike Smith III", None),
             ("Terry M. Smith", "Terry L. Smith", None), ("Terry M. Smith", "Terry Smith", "exact"),
             ("Bobby Jones", "Robert \"Bobby\" Jones", "exact"), ("J. Michael Smith", "Mike Smith", "nickname"),
             ("Mike Smith", "Mike Smyth", None), ("Tristan Simpson-King", "Tristan King", "exact"),
             ("Mike O'Brien", "Michael OBrien", "nickname")]
    for a, b, want in pairs:
        got = name_kind(parse(a), parse(b))
        if got != want:
            errors.append(f"name_kind({a!r}, {b!r}) = {got}, want {want}")
    if canon_url("https://www.X.com/sports/football/roster/coaches/greg-etter/788/?x=1#a") != "x.com/sports/football/roster/coaches/greg-etter/788":
        errors.append(f"canon_url: {canon_url('https://www.X.com/sports/football/roster/coaches/greg-etter/788/?x=1#a')}")
    if canon_url("http://x.com/a") != canon_url("https://www.x.com/a/"):
        errors.append("canon_url ignores scheme, www and trailing slash")
    if url_slug("https://cuwfalcons.com/sports/football/roster/coaches/greg-etter/788") != ("cuwfalcons.com", "greg-etter"):
        errors.append(f"url_slug sidearm: {url_slug('https://cuwfalcons.com/sports/football/roster/coaches/greg-etter/788')}")
    if url_slug("https://gopsusports.com/sports/football/roster/season/2026/staff/terry-m-smith") != ("gopsusports.com", "terry-m-smith"):
        errors.append("url_slug season path")
    return errors


# ------------------------------------------------------------------ tricky cases
def test_two_mike_smiths():
    """Two Mike Smiths at different schools in the same seasons never merge; a third mention
    joins the right one by its (org, season)."""
    errors = []
    a = person("p-mike-smith-hobart", "Mike Smith", {HOBART: range(2018, 2027)})
    b = person("p-mike-smith-union", "Mike Smith", {UNION: range(2020, 2027)})
    s1 = staff(HOBART, 2026, "Mike Smith", "https://hobart.edu/coaches/mike-smith/1")
    s2 = staff(UNION, 2026, "Michael Smith", "https://union.edu/coaches/michael-smith/9")
    s3 = staff(FBS_Y, 2026, "Mike Smith", "https://big.edu/coaches/mike-smith/5")
    mt = run([a, b, s1, s2, s3])
    if mt.person_of(s1.key) != "p-mike-smith-hobart":
        errors.append(f"Hobart staff row went to {mt.person_of(s1.key)}")
    if mt.person_of(s2.key) != "p-mike-smith-union":
        errors.append(f"Union 'Michael Smith' went to {mt.person_of(s2.key)}")
    if mt.person_of(s3.key) in ("p-mike-smith-hobart", "p-mike-smith-union"):
        errors.append("a third school's Mike Smith was merged on name alone")
    if not mt.person_of(s3.key).startswith("pi-mike-smith-"):
        errors.append(f"minted id: {mt.person_of(s3.key)}")
    return errors


def test_fcs_to_fbs_mover():
    """people.json still has him at the FCS school (current); this year he is on the FBS staff.
    The FBS bio lists the FCS years, so the extract joins him by shared seasons and the FBS staff
    row joins through the identical bio URL. Without the bio, the staff row alone stays apart."""
    errors = []
    url = "https://big.edu/sports/football/roster/season/2026/staff/tom-jones"
    p = person("p-tom-jones", "Tom Jones", {FCS_X: range(2019, 2027)}, alma="ncaa-90")
    e = extract(canon_url(url), "Thomas Jones", {FBS_Y: [2026], FCS_X: range(2019, 2026)}, url, alma="ncaa-90")
    s = staff(FBS_Y, 2026, "Thomas Jones", url)
    mt = run([p, e, s])
    if mt.person_of(e.key) != "p-tom-jones" or mt.person_of(s.key) != "p-tom-jones":
        errors.append(f"mover not joined: extract={mt.person_of(e.key)} staff={mt.person_of(s.key)}")
    ev = mt.link[e.key][2]
    if ev.get("name") != "nickname" or "shared_org_seasons" not in ev or ev.get("alma") != "match":
        errors.append(f"extract evidence: {ev}")
    if ev.get("concurrent_conflict"):
        errors.append("the one job-change season must not count as a concurrent conflict")
    if mt.link[s.key][2].get("url") != "identical":
        errors.append(f"staff evidence: {mt.link[s.key][2]}")
    mt2 = run([p, s])
    if mt2.person_of(s.key) == "p-tom-jones":
        errors.append("staff row at a new school joined on name alone")
    return errors


def test_nickname_and_initials():
    errors = []
    p = person("p-bill-west", "Bill West", {HOBART: range(2015, 2027)}, roles={HOBART: "coordinator"})
    s = staff(HOBART, 2026, "William West", "https://hobart.edu/c/william-west/3", role="coordinator")
    mt = run([p, s])
    if mt.person_of(s.key) != "p-bill-west":
        errors.append(f"William/Bill not joined: {mt.link[s.key]}")
    # an initial is weak: one shared season is not enough on its own ...
    q = person("p-john-doe", "John Doe", {UNION: range(2020, 2027)}, roles={UNION: "head_coach"})
    i1 = staff(UNION, 2026, "J. Doe", None, role="position_coach")
    mt = run([q, i1])
    if mt.person_of(i1.key) == "p-john-doe":
        errors.append("an initial with one shared season and no other evidence was joined")
    # ... but with role continuity and a second shared season it is
    i2 = extract("x-1", "J. Doe", {UNION: [2025, 2026]}, roles={UNION: "head_coach"})
    mt = run([q, i2])
    if mt.person_of(i2.key) != "p-john-doe":
        errors.append(f"initial with two shared seasons and same role not joined: {mt.candidates(i2)}")
    # middle initials that differ are two people even with a shared season
    t1 = person("p-terry-m-smith", "Terry M. Smith", {FBS_Y: range(2014, 2027)})
    t2 = staff(FBS_Y, 2026, "Terry L. Smith", None)
    mt = run([t1, t2])
    if mt.person_of(t2.key) == "p-terry-m-smith":
        errors.append("different middle initials joined")
    return errors


def test_father_and_son():
    errors = []
    # with suffixes, on one staff page
    a = staff(HOBART, 2026, "Tyrone Young", "https://h.edu/c/tyrone-young/1", role="head_coach")
    b = staff(HOBART, 2026, "Tyrone Young Sr.", "https://h.edu/c/tyrone-young-sr/2", role="support")
    mt = run([a, b])
    if same(mt, a, b):
        errors.append("two entries of one staff page merged")
    # without a suffix: head coach in people.json, a GA of the same name on the staff page
    p = person("p-sam-lee", "Sam Lee", {UNION: range(2010, 2027)}, roles={UNION: "head_coach"})
    ga = staff(UNION, 2026, "Sam Lee", "https://u.edu/c/sam-lee-2/77", role="ga_analyst")
    mt = run([p, ga])
    if mt.person_of(ga.key) == "p-sam-lee":
        errors.append(f"head coach and same-name GA merged: {mt.link[ga.key]}")
    # the head coach's own staff row (same URL) still joins
    hc = staff(UNION, 2025, "Sam Lee", "https://u.edu/c/sam-lee/12", role="head_coach", source="archive")
    p2 = person("p-sam-lee", "Sam Lee", {UNION: range(2010, 2027)}, url="https://u.edu/c/sam-lee/12", roles={UNION: "head_coach"})
    mt = run([p2, hc, ga])
    if mt.person_of(hc.key) != "p-sam-lee" or mt.person_of(ga.key) == "p-sam-lee":
        errors.append(f"hc={mt.person_of(hc.key)} ga={mt.person_of(ga.key)}")
    return errors


def test_concurrent_careers():
    """Al Smith (Averett since 2000) and Alex Smith (Averett 2018-20, CNU since 2021) share
    Averett seasons and compatible names, but were at different schools 2021-2026."""
    errors = []
    al = person("p-al-smith", "Al Smith", {AVERETT: range(2000, 2027)}, alma="ncaa-averett")
    alex = extract("x-alex", "Alex Smith", {CNU: range(2021, 2027), AVERETT: range(2018, 2021)}, alma="ncaa-bridgewater")
    mt = run([al, alex])
    if mt.person_of(alex.key) == "p-al-smith":
        errors.append("concurrent careers merged")
    r = I.score(alex, mt.people[0])
    if not r or "concurrent_conflict" not in r[1]:
        errors.append(f"concurrent conflict not reported: {r}")
    return errors


def test_never_name_alone():
    errors = []
    # same exact name, same program, different seasons, no bio URL: no shared (org, season) -> apart
    a = staff(HOBART, 2019, "Pat Kane", None, source="archive")
    b = staff(HOBART, 2020, "Pat Kane", None, source="archive")
    mt = run([a, b])
    if same(mt, a, b):
        errors.append("merged on name and org without a shared season or URL")
    # ... and joined when the archived pages link the same bio
    a2 = staff(HOBART, 2019, "Pat Kane", "https://h.edu/c/pat-kane/4", source="archive")
    b2 = staff(HOBART, 2020, "Pat Kane", "http://www.h.edu/c/pat-kane/4/", source="archive")
    mt = run([a2, b2])
    if not same(mt, a2, b2):
        errors.append("identical bio URL across seasons not joined")
    # a same host+slug URL alone is evidence but not the gate
    c = staff(HOBART, 2019, "Pat Kane", "https://h.edu/c/pat-kane/4", source="archive")
    d = staff(HOBART, 2021, "Pat Kane", "https://h.edu/roster/season/2021/staff/pat-kane", source="archive")
    mt = run([c, d])
    if same(mt, c, d):
        errors.append("joined on a URL slug alone")
    return errors


def test_ambiguous():
    errors = []
    a = person("p-dan-ray-a", "Dan Ray", {HOBART: range(2024, 2027)})
    b = person("p-dan-ray-b", "Dan Ray", {HOBART: range(2024, 2027)})
    s = staff(HOBART, 2026, "Daniel Ray", None)
    mt = run([a, b, s])
    pid = mt.person_of(s.key)
    if pid in ("p-dan-ray-a", "p-dan-ray-b"):
        errors.append("ambiguous mention attached to one of two equal candidates")
    if not mt.link[s.key][2].get("ambiguous_with"):
        errors.append(f"ambiguity not recorded: {mt.link[s.key]}")
    if not mt.dup_people:
        errors.append("two people.json records that pass the rules are not reported as possible duplicates")
    return errors


def test_ids_deterministic():
    errors = []
    ms = [person("p-mike-smith-hobart", "Mike Smith", {HOBART: range(2018, 2027)}),
          staff(HOBART, 2026, "Mike Smith", "https://h.edu/c/mike-smith/1"),
          staff(UNION, 2026, "Mike Smith", "https://u.edu/c/mike-smith/2"),
          staff(UNION, 2025, "Mike Smith", "https://u.edu/c/mike-smith/2", source="archive"),
          staff(FBS_Y, 2026, "Bill West", None), staff(FBS_Y, 2026, "Al Smith", None)]
    base = run(ms).links()
    for seed in range(5):
        shuffled = ms[:]
        random.Random(seed).shuffle(shuffled)
        if run(shuffled).links() != base:
            errors.append(f"links depend on input order (seed {seed})")
            break
    # prior ids are reused, existing people.json ids are kept
    prior = {(r["source"], r["source_ref"]): r["person_id"] for r in base}
    union_key = ms[2].key
    prior[union_key] = prior[ms[3].key] = "pi-mike-smith-oldid1"  # what an earlier run called this person
    again = {(r["source"], r["source_ref"]): r["person_id"] for r in run(ms, prior).links()}
    if again[union_key] != "pi-mike-smith-oldid1" or again[ms[3].key] != "pi-mike-smith-oldid1":
        errors.append(f"prior id not reused: {again[union_key]}")
    if again[ms[0].key] != "p-mike-smith-hobart":
        errors.append("people.json id changed")
    if any(not pid.startswith(("p-", "pi-")) for pid in again.values()):
        errors.append("unexpected id namespace")
    return errors


# ------------------------------------------------------------------ loaders
def test_loaders():
    errors = []
    orgs = I.Orgs([{"id": "ncaa-1", "name": "Hobart College", "shortName": "Hobart"},
                   {"id": "org-andrew", "name": "Andrew College", "shortName": "Andrew College"}],
                  [{"id": "ncaa-1", "name": "Hobart College", "short_name": "Hobart"},
                   {"id": "naia-andrew", "name": "Andrew College", "short_name": "Andrew"}], index=None)
    if orgs.of_program("naia-andrew") != "org-andrew":
        errors.append(f"registry id not mapped to organizations id: {orgs.of_program('naia-andrew')}")
    if orgs.of_name("Andrew College") != "org-andrew" or orgs.of_name("Nowhere Tech") != "n:nowhere tech":
        errors.append(f"of_name: {orgs.of_name('Andrew College')} {orgs.of_name('Nowhere Tech')}")
    st = I.load_staff([{"program_id": "ncaa-1", "staff": [{"name": "Mike Smith", "title": "Head Coach", "url": "https://h.edu/a/"}]}], orgs)
    if st[0].ref != "ncaa-1|2026|h.edu/a" or st[0].org_seasons != {("ncaa-1", 2026)} or st[0].roles[("ncaa-1", 2026)] != {"head_coach"}:
        errors.append(f"staff mention: {st[0]}")
    ar = I.load_archive([{"program_id": "naia-andrew", "season": 2015, "snapshot_url": "x",
                          "staff": [{"name": "Al Roe", "title": "Defensive Line", "bio_url": None}]}], orgs)
    if ar[0].org_seasons != {("org-andrew", 2015)} or ar[0].snapshot != ("archive", "naia-andrew", 2015):
        errors.append(f"archive mention: {ar[0]}")
    sal = I.load_salary([{"name": "Mike Smith", "org_id": "ncaa-1", "season": 2024, "title": "Head Coach"},
                         {"name": "No Org"}, {"coach": "Al Roe", "school": "Andrew College", "year": "2019"}], orgs)
    if len(sal) != 2 or sal[1].org_seasons != {("org-andrew", 2019)}:
        errors.append(f"salary mentions: {sal}")
    if I.load_salary([{"name": "Mike Smith", "org_id": "ncaa-1", "season": 2024}], orgs)[0].ref != sal[0].ref:
        errors.append("salary ref is not stable")
    with tempfile.TemporaryDirectory() as d:
        good = Path(d) / "a.json"
        good.write_text(json.dumps([{"name": "Tom Jones", "program_id": "ncaa-1", "bio_url": "https://h.edu/tj",
                                      "current_title": "Head Coach", "alma_mater": "Andrew College",
                                      "stints": [{"org": "Andrew College", "level": "NAIA", "role": "Linebackers",
                                                  "start_year": 2010, "end_year": 2012, "as_player": False},
                                                 {"org": "Andrew College", "role": "Linebacker", "start_year": 2004,
                                                  "end_year": 2007, "as_player": True}]}]))
        half = Path(d) / "b.json"
        half.write_text('[{"name": "Half Writ')
        warnings = []
        ex = I.load_extract([good, half], orgs, warnings)
        if len(ex) != 1 or not warnings:
            errors.append(f"extract loader: {ex} {warnings}")
        else:
            m = ex[0]
            want = {("org-andrew", y) for y in (2010, 2011, 2012)} | {("ncaa-1", 2026)}
            if set(m.org_seasons) != want:
                errors.append(f"extract seasons: {sorted(m.org_seasons)}")
            if m.alma != "org-andrew" or "org-andrew" not in m.schools:
                errors.append(f"extract alma/playing school: {m.alma} {m.schools}")
    return errors


def test_incremental_matches_full_rescoring():
    """run() keeps each unresolved mention's candidates current and skips mentions whose candidates did not change;
    on a crowded name block (many Smiths across programs, seasons, sources, nicknames and initials) the links,
    ambiguous mentions and minted ids are exactly those of re-scoring every candidate every time."""
    rng = random.Random(7)
    firsts = ["Mike", "Michael", "Matt", "Matthew", "M.", "John", "Jon", "J.", "Chris", "Bill", "William", "Tom"]
    orgs = [HOBART, UNION, FCS_X, FBS_Y, AVERETT, CNU]
    ms = [person(f"p-smith-{k}", f"{rng.choice(firsts)} Smith", {rng.choice(orgs): range(2018 + k % 5, 2027)}) for k in range(8)]
    seen = set()
    for _ in range(400):
        m = staff(rng.choice(orgs), rng.randint(2016, 2026), f"{rng.choice(firsts)} {rng.choice(['Smith', 'Smith-Jones', 'Smyth'])}",
                  rng.choice([None, None, "https://h.edu/c/smith/1", "https://u.edu/c/smith/2"]),
                  role=rng.choice(["position_coach", "head_coach", "ga_analyst"]), source=rng.choice(["staff", "archive", "salary"]))
        if m.key not in seen:
            seen.add(m.key)
            ms.append(m)
    fast, slow = Matcher(), Matcher(incremental=False)
    fast.run(ms)
    slow.run(ms)
    if (fast.links(), fast.ambiguous, fast.dup_people) != (slow.links(), slow.ambiguous, slow.dup_people):
        return ["incremental matching differs from full re-scoring"]
    if len({r["person_id"] for r in fast.links()}) < 5:
        return ["fixture too easy: expected several people"]
    return []


TESTS = [test_names, test_two_mike_smiths, test_fcs_to_fbs_mover, test_nickname_and_initials, test_father_and_son,
         test_concurrent_careers, test_never_name_alone, test_ambiguous, test_ids_deterministic, test_loaders,
         test_incremental_matches_full_rescoring]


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
