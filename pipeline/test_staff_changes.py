"""Tests for staff_changes.py (week-over-week staff change detection).

Run: python3 -I pipeline/test_staff_changes.py
Covers: bio-slug and name matching, title-change classification, programs that failed
on one side, the snapshot/diff commands end to end on the real work/staff.json against a
synthetic modified copy (when work/staff.json exists), and the --refresh cache bypass
(with the network call stubbed out). Writes only to a temp directory.
"""
import copy
import json
import sys
import tempfile
import traceback
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import crawl  # noqa: E402
import staff_changes as SC  # noqa: E402

D = "2026-12-16"


def person(name, title, url=None):
    return {"name": name, "title": title, "url": url}


def prog(pid, staff, status=200):
    return {"program_id": pid, "status": status, "url": None, "staff": staff, "platform": None}


def test_bio_slug():
    assert SC.bio_slug("https://x.com/sports/football/roster/coaches/levi-gallas/2572") == "levi-gallas"
    assert SC.bio_slug("https://x.com/sports/football/coaches/levi-gallas/9999/") == "levi-gallas"
    assert SC.bio_slug("https://x.com/sports/m-footbl/roster/season/2025-26/staff/jane-doe") == "jane-doe"
    assert SC.bio_slug("https://x.com/staff-directory/12") is None
    assert SC.bio_slug(None) is None


def test_norm_name():
    assert SC.norm_name("Dr. Mike Smith '09") == SC.norm_name("Mike Smith")
    assert SC.norm_name("José Núñez") == SC.norm_name("Jose Nunez")
    assert SC.norm_name("Chris Rutledge, Jr.") == SC.norm_name("Chris Rutledge Jr.")


def test_slug_beats_renumbered_bio_id():
    old = [person("Levi Gallas", "Head Coach", "https://a.edu/sports/football/roster/coaches/levi-gallas/1")]
    new = [person("Levi  Gallas", "Head Coach", "https://a.edu/sports/football/roster/coaches/levi-gallas/2")]
    pairs, gone, came = SC.match_people(old, new)
    assert len(pairs) == 1 and pairs[0][2] == "slug" and not gone and not came


def test_name_fallback_when_url_changes():
    old = [person("Sam Lee", "WR", "https://a.edu/sports/football/roster/coaches/sam-lee/1")]
    new = [person("Coach Sam Lee", "WR", "https://a.edu/staff-directory/sam-lee-x/77")]
    pairs, gone, came = SC.match_people(old, new)
    assert len(pairs) == 1 and pairs[0][2] == "name", pairs


def test_title_change_kinds():
    assert SC.title_change_kind("Linebackers Coach", "Defensive Coordinator/Linebackers")[0] == "promotion"
    assert SC.title_change_kind("Offensive Coordinator", "Head Football Coach")[0] == "promotion"
    assert SC.title_change_kind("Wide Receivers Coach", "Tight Ends Coach")[0] == "lateral"
    assert SC.title_change_kind("Defensive Coordinator", "Defensive Line Coach")[0] == "demotion"
    assert SC.title_change_kind("Graduate Assistant", "Running Backs Coach")[0] == "promotion"


def test_cosmetic_title_is_not_a_change():
    p = [prog("x", [person("A B", "Assistant Coach / Defensive Line", "u/a-b/1")])]
    c = [prog("x", [person("A B", "Assistant Coach/Defensive Line.", "u/a-b/1")])]
    assert SC.diff_snapshots(p, c, D)["changes"] == []


def test_failed_page_is_skipped_not_departed():
    p = [prog("x", [person("A B", "Head Coach")]), prog("y", [person("C D", "QB")])]
    c = [prog("x", [], status=403), prog("y", [person("C D", "QB")])]
    out = SC.diff_snapshots(p, c, D)
    assert out["changes"] == [] and out["summary"]["programs_compared"] == 1
    assert out["skipped"] == [{"program_id": "x", "previous_status": 200, "current_status": 403}]


def test_suspect_shrink_flagged():
    p = [prog("x", [person(f"P{i} Q", "Coach") for i in range(10)])]
    c = [prog("x", [person("P1 Q", "Coach")])]
    out = SC.diff_snapshots(p, c, D)
    assert out["suspect"] == [{"program_id": "x", "previous_count": 10, "current_count": 1}]
    assert out["summary"]["departed"] == 9


def test_namesakes_each_match_once():
    old = [person("Tom Smith", "QB"), person("Tom Smith", "OL")]
    new = [person("Tom Smith", "QB")]
    pairs, gone, came = SC.match_people(old, new)
    assert len(pairs) == 1 and len(gone) == 1 and not came


def synthetic_week(rows):
    """Modify a copy of staff.json the way a real week would; return it and the expected changes."""
    cur = copy.deepcopy(rows)
    staffed = [r for r in cur if len(r["staff"]) >= 4]
    assert len(staffed) >= 4, "need staffed programs"
    exp = {"hired": set(), "departed": set(), "promotion": set(), "lateral": set()}
    a, b, c, d = staffed[:4]
    gone = a["staff"].pop()  # departure
    exp["departed"].add((a["program_id"], gone["name"]))
    a["staff"].append({"url": "https://example.edu/sports/football/roster/coaches/zed-newman/1",
                       "name": "Zed Newman", "title": "Linebackers Coach"})  # hire
    exp["hired"].add((a["program_id"], "Zed Newman"))
    pos = next(s for s in b["staff"] if SC.classify(s["title"])[0] in ("position_coach", "ga_analyst"))
    pos["title"] = "Defensive Coordinator"  # promotion
    exp["promotion"].add((b["program_id"], pos["name"]))
    for s in c["staff"]:  # renumbered bio ids and spacing changes: no change at all
        if s.get("url"):
            s["url"] = s["url"].rstrip("/").rsplit("/", 1)[0] + "/99999"
        s["name"] = s["name"].replace(" ", "  ")
    t = d["staff"][-1]
    t["title"] = "Tight Ends Coach" if "tight end" not in (t["title"] or "").lower() else "Wide Receivers Coach"
    kind = SC.title_change_kind(rows[cur.index(d)]["staff"][-1]["title"], t["title"])[0]
    exp[kind] = exp.get(kind, set()) | {(d["program_id"], t["name"])}
    failed = next(r for r in cur if r["staff"] and r not in (a, b, c, d))
    failed["staff"], failed["status"] = [], 403  # page blocked this week: must be skipped
    return cur, exp, failed["program_id"]


def test_end_to_end_on_real_staff_json():
    src = SC.WORK / "staff.json"
    rows = json.loads(src.read_text()) if src.exists() else [
        prog(f"p{i}", [person(f"N{i}{j} Last", t, f"https://s{i}.edu/sports/football/roster/coaches/n{i}{j}-last/{j}")
                       for j, t in enumerate(["Head Coach", "Wide Receivers", "Defensive Line", "Graduate Assistant"])])
        for i in range(6)]
    cur, exp, failed_pid = synthetic_week(rows)
    with tempfile.TemporaryDirectory() as tmp:
        tmp = Path(tmp)
        snaps, out_dir = tmp / "snapshots", tmp / "out"
        base = tmp / "base.json"
        base.write_text(json.dumps(rows))
        modified = tmp / "modified.json"
        modified.write_text(json.dumps(cur))
        SC.take_snapshot(base, "2026-12-09", snaps)
        SC.take_snapshot(modified, D, snaps)
        try:
            SC.take_snapshot(modified, D, snaps)
            raise AssertionError("snapshot must refuse to overwrite")
        except SystemExit:
            pass
        dest, out = SC.run_diff(None, D, None, out_dir, snap_dir=snaps)  # prev = latest earlier snapshot
        assert dest == out_dir / f"{D}.json" and json.loads(dest.read_text()) == out
        assert out["previous"]["date"] == "2026-12-09" and out["current"]["date"] == D
        got = {k: set() for k in exp}
        for ch in out["changes"]:
            assert set(ch) >= {"program_id", "kind", "name", "old_title", "new_title", "detected_on"}
            assert ch["detected_on"] == D
            key = ch["kind"] if ch["kind"] != "title_change" else ch["change"]
            got.setdefault(key, set()).add((ch["program_id"], ch["name"]))
        for k, v in exp.items():
            assert got.get(k, set()) == v, (k, got.get(k), v)
        assert [s["program_id"] for s in out["skipped"]] == [failed_pid]
        # identical snapshots: nothing changes
        _, same = SC.run_diff(str(base), str(base), D, out_dir)
        assert same["changes"] == [] and same["skipped"] == []


def test_refresh_bypasses_cache_with_politeness_intact():
    url = "https://refresh-test.example/sports/football/coaches"
    calls = []

    class R:
        status_code, text, headers = 200, "<html>fresh</html>", {}
    R.url = url

    saved = (crawl.CACHE, crawl._get, dict(crawl._robots))
    with tempfile.TemporaryDirectory() as tmp:
        main_cache, fresh = Path(tmp) / "main", Path(tmp) / "fresh"
        main_cache.mkdir()
        try:
            crawl.CACHE = main_cache
            crawl._get = lambda u, h: (calls.append(u), R())[1]
            crawl._robots["refresh-test.example"] = None  # robots.txt: allow all (no network)
            key = crawl.hashlib.sha1(url.encode()).hexdigest()
            (main_cache / f"{key}.json").write_text(json.dumps({"status": 200, "final_url": url, "html": "stale"}))
            assert crawl.fetch(url)[2] == "stale" and calls == []
            with SC.fresh_cache(crawl, fresh):
                assert crawl.fetch(url)[2] == "<html>fresh</html>" and calls == [url]
                assert crawl.fetch(url)[2] == "<html>fresh</html>" and calls == [url]  # cached within the run
            assert crawl.CACHE == main_cache and (fresh / f"{key}.json").exists()
            assert json.loads((main_cache / f"{key}.json").read_text())["html"] == "stale"  # main cache untouched
            # robots.txt is still honoured inside the refresh
            import urllib.robotparser
            rp = urllib.robotparser.RobotFileParser()
            rp.parse(["User-agent: *", "Disallow: /"])
            crawl._robots["refresh-test.example"] = rp
            with SC.fresh_cache(crawl, Path(tmp) / "fresh2"):
                assert crawl.fetch(url)[0] == "robots-disallowed"
        finally:
            crawl.CACHE, crawl._get = saved[0], saved[1]
            crawl._robots.clear()
            crawl._robots.update(saved[2])


if __name__ == "__main__":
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
    sys.exit(1 if failed else 0)
