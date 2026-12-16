"""Unit tests for archive_history.py (no network: crawl.fetch is replaced by a fake).

Run: python3 -I pipeline/test_archive_history.py
Covers: candidate URLs (live URL first, standard paths, :443 stripped, duplicates), CDX
parsing, the season window and the October pick, snapshot URLs and dates, one program
end to end (fallback to the next snapshot when one does not parse), the stop on an
archive refusal, the per-site exclusion, skipping sites that refused the live crawl,
resumability and the output shape.
"""
import json
import sys
import tempfile
import traceback
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import archive_history as A  # noqa: E402
import crawl  # noqa: E402

PROGRAM = {"id": "ncaa-1", "division": "NCAA D-III", "athletics_url": "https://goteam.com"}
STAFF_HTML = """<html><body><table><thead><tr><th>Name</th><th>Title</th></tr></thead>
<tr><td><a href="/sports/football/coaches/jane-doe/12">Jane Doe</a></td><td>Head Coach</td></tr>
<tr><td><a href="/sports/football/coaches/john-roe/13">John Roe</a></td><td>Defensive Coordinator</td></tr>
</table></body></html>"""


def cdx_json(*timestamps, original="https://goteam.com/sports/football/coaches"):
    return json.dumps([["timestamp", "original", "statuscode", "mimetype"]]
                      + [[t, original, "200", "text/html"] for t in timestamps])


class FakeFetch:
    def __init__(self, routes):
        self.routes, self.calls = routes, []

    def __call__(self, url, min_interval=1.0):
        self.calls.append((url, min_interval))
        for key, resp in self.routes.items():
            if key in url:
                return resp
        return 404, url, ""


def with_fetch(routes, fn):
    real = crawl.fetch
    fake = FakeFetch(routes)
    crawl.fetch = fake
    try:
        return fn(fake)
    finally:
        crawl.fetch = real


def test_candidates():
    row = {"url": "https://goteam.com:443/sports/football/coaches"}
    c = A.candidate_urls(PROGRAM, row)
    assert c[0] == "https://goteam.com/sports/football/coaches", c
    assert len(c) == len(crawl.STAFF_PATHS), "live URL equal to a standard path is not repeated"
    assert all(u.startswith("https://goteam.com/") for u in c)
    c2 = A.candidate_urls(PROGRAM, {"url": "https://goteam.com/sports/football/staff-list"})
    assert c2[0].endswith("/staff-list") and len(c2) == len(crawl.STAFF_PATHS) + 1
    assert A.candidate_urls({"id": "x", "athletics_url": None}, None) == []


def test_parse_cdx():
    rows = A.parse_cdx(cdx_json("20151012000000", "20160301120000"))
    assert [r["timestamp"] for r in rows] == ["20151012000000", "20160301120000"]
    assert A.parse_cdx("") == [] and A.parse_cdx("[]") == []
    bad = json.dumps([["timestamp", "original", "statuscode"], ["2015", "u", "200"], ["20150101000000", "u", "301"]])
    assert A.parse_cdx(bad) == []


def test_season_window():
    assert A.season_of("20151015000000") == 2015
    assert A.season_of("20150301000000") == 2015
    assert A.season_of("20151231000000") == 2015
    assert A.season_of("20160115000000") is None, "January is the carousel, not a season"
    assert A.season_of("20090915000000") is None, "before 2010"


def test_pick_prefers_october_then_live_url():
    caps = [(1, {"timestamp": "20150401000000", "original": "b"}),
            (1, {"timestamp": "20151020000000", "original": "b"}),
            (0, {"timestamp": "20151010000000", "original": "a"}),
            (0, {"timestamp": "20160801000000", "original": "a"})]
    picked = A.pick_by_season(caps)
    assert list(picked) == [2015, 2016]
    # Oct 10 and Oct 20 are both 5 days off; the live URL (rank 0) wins the tie
    assert picked[2015][0]["original"] == "a" and picked[2015][-1]["timestamp"] == "20150401000000"


def test_snapshot_url_and_date():
    assert A.snapshot_url("20151015000000", "https://x.com/a") == "https://web.archive.org/web/20151015000000id_/https://x.com/a"
    assert A.snapshot_date("20151015123456") == "2015-10-15"


def test_program_end_to_end_with_fallback():
    routes = {
        "cdx/search/cdx?url=https%3A%2F%2Fgoteam.com%2Fsports%2Ffootball%2Fcoaches&": (200, "", cdx_json("20151015000000", "20150915000000", "20161015000000")),
        "web/20151015000000id_/": (200, "", "<html>empty</html>"),  # does not parse: next snapshot is tried
        "web/20150915000000id_/": (200, "", STAFF_HTML),
        "web/20161015000000id_/": (200, "", STAFF_HTML),
    }

    def go(fake):
        res = A.archive_program(PROGRAM, None)
        assert all(mi == A.ARCHIVE_INTERVAL for _, mi in fake.calls)
        return res
    res = with_fetch(routes, go)
    assert [s["season"] for s in res["seasons"]] == [2015, 2016], res
    s15 = res["seasons"][0]
    assert s15["snapshot_date"] == "2015-09-15" and "20150915000000id_" in s15["snapshot_url"]
    assert s15["staff"][0] == {"name": "Jane Doe", "title": "Head Coach",
                              "bio_url": "https://goteam.com/sports/football/coaches/jane-doe/12"}
    assert set(s15) == {"program_id", "season", "snapshot_url", "snapshot_date", "staff"}
    assert res["cdx"]["https://goteam.com/sports/football/coaches"] == 3


def test_refusal_stops():
    for status in ("robots-unreachable", "robots-disallowed", 429, 403, "host-backoff"):
        try:
            with_fetch({"cdx": (status, "", "")}, lambda f: A.archive_program(PROGRAM, None))
        except A.ArchiveRefused:
            continue
        raise AssertionError(f"{status} did not stop the run")


def test_site_exclusion_skips_program():
    body = "org.archive.wayback.exception.AdministrativeAccessControlException: Blocked Site Error"
    res = with_fetch({"cdx": (403, "", body)}, lambda f: A.archive_program(PROGRAM, None))
    assert res["status"] == "excluded-from-archive" and not res["seasons"]


def test_eligible_skips_live_refusals():
    reg = [PROGRAM, {"id": "ncaa-2", "athletics_url": "https://b.com"}, {"id": "ncaa-3", "athletics_url": "https://c.com"}]
    staff = {"ncaa-2": {"status": 403, "url": None}, "ncaa-3": {"status": "robots-disallowed", "url": None}}
    keep, skipped = A.eligible(reg, staff, include_blocked=False)
    assert [p["id"] for p in keep] == ["ncaa-1"] and skipped == ["ncaa-2", "ncaa-3"]
    keep, _ = A.eligible(reg, staff, include_blocked=True)
    assert len(keep) == 3


def test_resume_and_output():
    with tempfile.TemporaryDirectory() as d:
        old = A.PROGRESS, A.ARCHIVE_WORK, A.OUT
        A.ARCHIVE_WORK = Path(d)
        A.PROGRESS = Path(d) / "progress.json"
        A.OUT = Path(d) / "archive_staffs.json"
        try:
            done = {"program_id": "ncaa-9", "level": "NAIA", "status": "done", "cdx": {}, "failed_seasons": {},
                    "seasons": [{"program_id": "ncaa-9", "season": 2012, "snapshot_url": "u", "snapshot_date": "2012-10-01",
                                 "staff": [{"name": "A", "title": "HC", "bio_url": None}]}]}
            progress = {"ncaa-9": done}
            routes = {"cdx": (200, "", "[]")}
            out = with_fetch(routes, lambda f: (A.run([{"id": "ncaa-9", "athletics_url": "https://z.com"}, PROGRAM],
                                                      {}, 60, progress), f.calls))
            outcome, calls = out
            assert outcome == "complete"
            assert not any("z.com" in u for u, _ in calls), "a program already done is skipped"
            assert json.loads(A.PROGRESS.read_text()).keys() == {"ncaa-9", "ncaa-1"}
            rows = A.write_output(progress)
            assert rows == json.loads(A.OUT.read_text()) and rows[0]["season"] == 2012
            rep = A.report(progress)
            assert rep["programs_with_any_season"] == 1 and rep["staff_rows"] == 1
        finally:
            A.PROGRESS, A.ARCHIVE_WORK, A.OUT = old


def test_pilot_spreads_levels():
    progs = [{"id": f"p{i}", "division": lv} for i, lv in enumerate(["A", "B", "C"] * 10)]
    pick = A.pilot_sample(progs, {}, 9)
    assert len(pick) == 9 and {p["division"] for p in pick} == {"A", "B", "C"}
    assert len({p["id"] for p in pick}) == 9


def main() -> int:
    tests = [v for k, v in globals().items() if k.startswith("test_")]
    failed = 0
    for t in tests:
        try:
            t()
        except Exception:
            failed += 1
            print(f"FAIL {t.__name__}")
            traceback.print_exc()
    print(f"{len(tests) - failed}/{len(tests)} passed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
