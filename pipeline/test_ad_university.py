"""Tests for pipeline/ad_university.py (ADs from a university's own leadership pages and AD-hire press releases)
and the listing helpers in pipeline/ad_merge.py that carry their source into the merged data.

Run: python3 -I pipeline/test_ad_university.py   (also collected by pytest)
Covers: splitting "Name Title" text, reading a leadership page (endowed titles and deputies are not ADs), press
release headlines and the year cutoff, the page check behind `apply` (name and title together), `apply` itself on
fixtures (only programs without a directory AD, unsupported entries skipped, rerunnable), staying on the university's
own domain while crawling (a 403 stops that host, redirects to the athletics site or another domain are not used),
and the source / URL a merged AD records.
"""
import sys
import traceback
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import ad_merge as M  # noqa: E402
import ad_university as U  # noqa: E402
import crawl as C  # noqa: E402

LEADERSHIP = """<html><body><nav><a>Director of Athletics</a></nav><main>
<div class="card"><h3>Pat Example</h3><p>Vice President and Director of Athletics</p></div>
<div class="card"><h3>Sam Sample</h3><p>Deputy Director of Athletics</p></div>
<div class="card"><h3>Lee Person</h3><p>Vice President for Student Affairs</p></div>
<ul><li>Jordan Tester Director of Athletics</li></ul>
</main></body></html>"""

RELEASE = """<html><head><title>Alex Newhire Named Director of Athletics | Example University</title>
<meta property="article:published_time" content="{year}-03-02T10:00:00Z"></head>
<body><h1>Alex Newhire Named Director of Athletics</h1><p>Example University today named Alex Newhire ...</p></body></html>"""


def test_split_name_title():
    errs = []
    cases = {"Nina E. King Vice President and Director of Athletics": ("Nina E. King", "Vice President and Director of Athletics"),
             "Jordan Tester Director of Athletics": ("Jordan Tester", "Director of Athletics"),
             "Sam Sample Deputy Director of Athletics": None,
             "Lee Person Vice President for Student Affairs": None}
    for t, want in cases.items():
        got = U.split_name_title(t)
        if got != want:
            errs.append(f"{t!r}: {got} != {want}")
    return errs


def test_extract_ads():
    got = {(c["name"], c["title"]) for c in U.extract_ads(LEADERSHIP)}
    want = {("Pat Example", "Vice President and Director of Athletics"), ("Jordan Tester", "Director of Athletics")}
    return [] if got == want else [f"{got} != {want}"]


def test_extract_press_release_and_year_cutoff():
    errs = []
    got = U.extract_press_release(RELEASE.format(year=2025), "https://news.example.edu/a")
    if [(c["name"], c["title"], c["kind"]) for c in got] != [("Alex Newhire", "Director of Athletics", "press_release")]:
        errs.append(f"2025 release: {got}")
    if U.extract_press_release(RELEASE.format(year=2021), "https://news.example.edu/a"):
        errs.append("a release before PRESS_RELEASE_MIN_YEAR must not count")
    undated = RELEASE.replace('<meta property="article:published_time" content="{year}-03-02T10:00:00Z">', "")
    if U.extract_press_release(undated, "https://news.example.edu/a"):
        errs.append("an undated release must not count")
    if not U.extract_press_release(undated, "https://news.example.edu/2026/01/a"):
        errs.append("the year may come from the URL")
    for h in ("Alex Newhire Named Interim Director of Athletics", "Finalists Named for Director of Athletics Search",
              "Alex Newhire Named Associate Athletic Director"):
        if U.extract_press_release(RELEASE.format(year=2025).replace("Alex Newhire Named Director of Athletics", h),
                                   "https://news.example.edu/a"):
            errs.append(f"not an AD hire: {h}")
    return errs


def test_supported():
    errs = []
    ok = {"name": "Pat Example", "title": "Vice President and Director of Athletics"}
    if U.supported(ok, LEADERSHIP, "u") is not None:
        errs.append(f"supported entry rejected: {U.supported(ok, LEADERSHIP, 'u')}")
    for e, why in (({"name": "Pat Other", "title": "Director of Athletics"}, "name not on the page"),
                   ({"name": "Sam Sample", "title": "Executive Director of Athletics"}, "title not on the page")):
        if U.supported(e, LEADERSHIP, "u") != why:
            errs.append(f"{e}: {U.supported(e, LEADERSHIP, 'u')} != {why}")
    far = "<p>Pat Example</p>" + "<p>filler text</p>" * 60 + "<p>Director of Athletics</p>"
    if U.supported({"name": "Pat Example", "title": "Director of Athletics"}, far, "u") != "name and title not together":
        errs.append("name and title far apart must not count")
    pr = {"name": "Alex Newhire", "title": "Director of Athletics", "kind": "press_release"}
    if U.supported(pr, RELEASE.format(year=2025), "u") is not None or U.supported(pr, RELEASE.format(year=2020), "u") is None:
        errs.append("press release year cutoff not applied")
    return errs


def _with_fake_fetch(pages, fn):
    real, real_cache = C.fetch, C.CACHE_ONLY
    C.fetch = lambda url: pages.get(url, (404, url, ""))
    try:
        return fn()
    finally:
        C.fetch, C.CACHE_ONLY = real, real_cache


def test_apply():
    errs = []
    pages = {"https://www.a.edu/leadership": (200, "https://www.a.edu/leadership", LEADERSHIP),
             "https://news.c.edu/r": (200, "https://news.c.edu/r", RELEASE.format(year=2025))}
    rows = [{"programId": "a", "level": "NCAA D-I FBS", "athleticDirectors": []},
            {"programId": "b", "level": "NCAA D-I FBS", "athleticDirectors": [{"name": "Dir Ector", "source": None}]},
            {"programId": "c", "level": "NCAA D-I FCS", "athleticDirectors": []},
            {"programId": "d", "level": "NCAA D-I FCS", "athleticDirectors": []}]
    reviewed = [{"programId": "a", "name": "Pat Example", "title": "Vice President and Director of Athletics",
                 "url": "https://www.a.edu/leadership", "kind": "page"},
                {"programId": "b", "name": "Pat Example", "title": "Director of Athletics",
                 "url": "https://www.a.edu/leadership", "kind": "page"},
                {"programId": "c", "name": "Alex Newhire", "title": "Director of Athletics",
                 "url": "https://news.c.edu/r", "kind": "press_release"},
                {"programId": "d", "name": "Nobody Here", "title": "Director of Athletics",
                 "url": "https://www.a.edu/leadership", "kind": "page"}]
    stats = _with_fake_fetch(pages, lambda: U.apply(reviewed, rows, write=False))
    by = {r["programId"]: r for r in rows}
    a = by["a"]["athleticDirectors"]
    if [(x["name"], x["source"], x["sourceUrl"]) for x in a] != [("Pat Example", "university_page", "https://www.a.edu/leadership")]:
        errs.append(f"a: {a}")
    if by["b"]["athleticDirectors"] != [{"name": "Dir Ector", "source": None}]:
        errs.append("a directory AD must be kept")
    if [x["source"] for x in by["c"]["athleticDirectors"]] != ["university_press_release"]:
        errs.append(f"c: {by['c']['athleticDirectors']}")
    if by["d"]["athleticDirectors"]:
        errs.append("an entry the page does not support must be skipped")
    if stats["added:NCAA D-I FBS"] != 1 or stats["added:NCAA D-I FCS"] != 1 or \
            stats["already_from_athletics_directory"] != 1 or stats["not_supported:name not on the page"] != 1:
        errs.append(f"stats {stats}")
    again = _with_fake_fetch(pages, lambda: U.apply(reviewed[:1], rows, write=False))
    if by["c"]["athleticDirectors"] or by["c"].get("universityPageUrl") or again["added:NCAA D-I FBS"] != 1:
        errs.append("a rerun must drop what an earlier apply added and re-add only what is reviewed now")
    return errs


def test_domain_and_crawl_one_stays_on_university_domain():
    errs = []
    if U._domain("president.osu.edu") != "osu.edu" or U._domain("WWW.Example.EDU:443") != "example.edu":
        errs.append("_domain")

    class FakeCrawl:
        def __init__(self, pages):
            self.pages, self.calls = pages, []

        def fetch(self, url):
            self.calls.append(url)
            return self.pages.get(url, (404, url, ""))

    p = {"id": "x", "short_name": "X", "division": "NCAA D-I FCS", "school_url": "https://www.x.edu",
         "athletics_url": "https://xathletics.com"}
    fc = FakeCrawl({"https://www.x.edu" + U.PATHS[0]: (403, "", "")})
    r = U.crawl_one(p, fc)
    if r["status"] != "blocked:403" or len(fc.calls) != 1:
        errs.append(f"a 403 must stop the host: {r['status']} {fc.calls}")
    fc = FakeCrawl({"https://www.x.edu/a": (200, "https://xathletics.com/staff", LEADERSHIP),
                    "https://www.x.edu/b": (200, "https://www.other.edu/b", LEADERSHIP),
                    "https://xathletics.com/c": (200, "https://xathletics.com/c", LEADERSHIP)})
    r = U.crawl_one(p, fc, ["https://www.x.edu/a", "https://www.x.edu/b", "https://xathletics.com/c"])
    sts = [t["status"] for t in r["tried"]]
    if r["candidates"] or sts[0] != "redirected_to_athletics_site" or not str(sts[1]).startswith("redirected_off_domain") \
            or sts[2] != "not_university_domain":
        errs.append(f"redirects off the university domain must not be used: {sts}")
    fc = FakeCrawl({"https://www.x.edu/a": (200, "https://president.x.edu/a", ""),
                    "https://president.x.edu/a": (200, "https://president.x.edu/a", LEADERSHIP)})
    r = U.crawl_one(p, fc, ["https://www.x.edu/a"])
    if r["status"] != "found" or r["pageUrl"] != "https://president.x.edu/a" or "https://president.x.edu/a" not in fc.calls:
        errs.append(f"a same-domain redirect is refetched through crawl.fetch: {r['status']} {fc.calls}")
    p2 = dict(p, school_url="https://xathletics.com")
    if U.crawl_one(p2, FakeCrawl({}))["status"] != "school_url_is_athletics_site":
        errs.append("the athletics host is never read")
    return errs


def test_merge_listing_source():
    errs = []
    row = {"directoryUrl": "https://xathletics.com/staff-directory"}
    d = {"name": "A", "source": None}
    u = {"name": "B", "source": "university_page", "sourceUrl": "https://www.x.edu/leadership"}
    pr = {"name": "C", "source": "university_press_release", "sourceUrl": "https://news.x.edu/r"}
    if (M.listing_kind(d), M.listing_url(row, d)) != ("staff_directory", row["directoryUrl"]):
        errs.append("directory AD")
    if (M.listing_kind(u), M.listing_url(row, u)) != ("university_page", u["sourceUrl"]):
        errs.append("university page AD")
    if (M.listing_kind(pr), M.listing_url(row, pr)) != ("university_press_release", pr["sourceUrl"]):
        errs.append("press release AD")
    return errs


TESTS = [test_split_name_title, test_extract_ads, test_extract_press_release_and_year_cutoff, test_supported,
         test_apply, test_domain_and_crawl_one_stays_on_university_domain, test_merge_listing_source]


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
