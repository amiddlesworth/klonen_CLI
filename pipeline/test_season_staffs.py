"""Unit tests for season_staffs.py (no network: crawl.fetch is replaced by a fake).

Run: python3 -I pipeline/test_season_staffs.py
Covers: season discovery from SIDEARM / WMT / Presto dropdowns, the SIDEARM coaches twin
and the fallback to the roster page, player rows never kept as staff, the season check,
the stop on 403/429/robots, the "season ignored" guard, skipping sites that refused the
live crawl, the season window, resumability and the output shape.
"""
import json
import sys
import tempfile
import traceback
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import crawl  # noqa: E402
import season_staffs as S  # noqa: E402

PROGRAM = {"id": "ncaa-1", "division": "NCAA D-III", "athletics_url": "https://goteam.com"}
LIVE = {"program_id": "ncaa-1", "status": 200, "url": "https://goteam.com/sports/football/coaches",
        "staff": [{"name": "Now Coach", "title": "Head Coach", "url": "https://goteam.com/sports/football/coaches/now-coach/9"}]}

DROPDOWN = """<select><option value="/sports/football/roster/2026">2026</option>
<option value="/sports/football/roster/2019">2019</option>
<option value="/sports/football/roster/2009">2009</option></select>"""


def sidearm_roster(year, coaches, players):
    """A SIDEARM season roster page: players (with height/class cells) then the coaching staff."""
    prow = "".join(f"""<li class="sidearm-roster-player"><a href="/sports/football/roster/{n.lower().replace(' ', '-')}/{i}">{n}</a>
        <span class="sidearm-roster-player-position">QB</span><span class="sidearm-roster-player-height">6-2</span>
        <span class="sidearm-roster-player-academic-year">Sr.</span></li>""" for i, n in enumerate(players, 100))
    crow = "".join(f"""<tr><th><a href="/sports/football/roster/coaches/{n.lower().replace(' ', '-')}/{i}">{n}</a></th><td>{t}</td></tr>"""
                   for i, (n, t) in enumerate(coaches, 1))
    return f"""<html><head><title>{year} Football Roster - Go Team</title></head><body><h2>{year} Football Roster</h2>
    {DROPDOWN}<ul>{prow}</ul><h2>{year} Coaching Staff</h2><table><thead><tr><th>Name</th><th>Title</th></tr></thead>{crow}</table></body></html>"""


def sidearm_coaches(year, coaches):
    crow = "".join(f"""<tr><th><a href="/sports/football/roster/coaches/{n.lower().replace(' ', '-')}/{i}">{n}</a></th><td>{t}</td></tr>"""
                   for i, (n, t) in enumerate(coaches, 1))
    return f"""<html><head><title>Football Coaches</title></head><body><h2>{year} Football Coaching Staff</h2>
    <table><thead><tr><th>Name</th><th>Title</th></tr></thead>{crow}</table></body></html>"""


class FakeFetch:
    def __init__(self, routes):
        self.routes, self.calls = routes, []

    def __call__(self, url, min_interval=1.0):
        self.calls.append(url)
        if url in self.routes:
            r = self.routes[url]
            return r if isinstance(r, tuple) else (200, url, r)
        return 404, url, ""


def with_fetch(routes, fn):
    real = crawl.fetch
    fake = FakeFetch(routes)
    crawl.fetch = fake
    try:
        return fn(fake)
    finally:
        crawl.fetch = real


# ---------------------------------------------------------------- parsing
def test_players_never_staff():
    html = sidearm_roster("2019", [("Jane Doe", "Head Coach"), ("John Roe", "Offensive Line")],
                          ["Joe Player", "Sam Senior", "Max Kicker"])
    rows = S.parse_season_staff(html, "https://goteam.com/sports/football/roster/2019")
    names = [r["name"] for r in rows]
    assert names == ["Jane Doe", "John Roe"], names
    assert rows[0] == {"name": "Jane Doe", "title": "Head Coach",
                       "bio_url": "https://goteam.com/sports/football/roster/coaches/jane-doe/1"}, rows[0]


def test_same_name_player_listed_as_staff():
    """A site that lists a player under staff with only his position is not a coach; a coach who
    shares a name with a player (father and son) is kept."""
    html = """<a href="/sports/football/roster/season/2012-13/player/mike-moore">Mike Moore</a>
    <a href="/sports/football/roster/season/2012-13/player/sean-beckton">Sean Beckton</a>
    <table><thead><tr><th>Name</th><th>Title</th></tr></thead>
    <tr><td><a href="/sports/football/roster/season/2012-13/staff/mike-moore-coach">Mike Moore</a></td><td>DE</td></tr>
    <tr><td><a href="/sports/football/roster/season/2012-13/staff/sean-beckton">Sean Beckton</a></td><td>Wide Receivers Coach</td></tr>
    <tr><td><a href="/sports/football/roster/season/2012-13/staff/ann-lee">Ann Lee</a></td><td>DE</td></tr></table>"""
    rows = S.parse_season_staff(html, "https://goteam.com/sports/football/roster/season/2012-13/")
    assert [r["name"] for r in rows] == ["Sean Beckton", "Ann Lee"], rows


def test_players_with_coach_like_markup_dropped():
    """Even if a player row were linked like staff, height/class "titles" and player links are dropped."""
    html = """<div><a href="/sports/football/roster/season/2019/player/joe-player">Joe Player</a></div>
    <div class="card"><a href="/sports/football/coaches/odd-row/5">Odd Row</a><span class="title">6-3</span></div>
    <div class="card"><a href="/sports/football/coaches/fresh-man/6">Fresh Man</a><span class="title">Fr.</span></div>
    <div class="card"><a href="/sports/football/coaches/real-coach/7">Real Coach</a><span class="title">Sr. Director of Football Operations</span></div>
    <div class="card"><a href="/sports/football/coaches/line-coach/8">Line Coach</a><span class="title">OL</span></div>"""
    rows = S.parse_season_staff(html, "https://goteam.com/sports/football/roster/2019")
    assert [r["name"] for r in rows] == ["Real Coach", "Line Coach"], rows


def test_site_chrome_not_staff():
    html = """<header><a href="/staff-directory/dr-wendy-snodgrass/64">About the AD</a></header>
    <div class="card"><a href="/staff-directory/football-department/13">Football Department</a><span class="title">Coaches</span></div>
    <div class="card"><a href="/sports/football/roster/coaches/jay-foster/3">Jay  Foster</a><span class="title">Head  Coach</span></div>"""
    rows = S.parse_season_staff(html, "https://goteam.com/sports/football/coaches/2014")
    assert [(r["name"], r["title"]) for r in rows] == [("Jay Foster", "Head Coach")], rows


def test_wmt_card_title_is_position_not_name():
    html = """<ul><li class="roster-list-item"><a href="/sports/football/roster/season/2017/staff/luke-fickell"><img alt="Luke Fickell"></a>
    <div class="roster-list-item__info"><h3><a href="/sports/football/roster/season/2017/staff/luke-fickell" class="roster-list-item__title">Luke Fickell</a></h3>
    <div class="roster-list-item__profile-fields"><strong class="roster-list-item__profile-field--position">Head Coach</strong></div></div></li>
    <li class="roster-list-item"><div><h3><a href="/sports/football/roster/season/2017/staff/no-title" class="roster-list-item__title">No Title</a></h3></div></li></ul>"""
    rows = S.parse_season_staff(html, "https://goteam.com/sports/football/roster/season/2017")
    assert [(r["name"], r["title"]) for r in rows] == [("Luke Fickell", "Head Coach"), ("No Title", "")], rows


def test_credentials_and_swapped_name():
    html = """<div class="c"><a href="/sports/football/roster/staff/bill-murphy/7">Bill Murphy, MA, ATC, LAT</a><span class="title">Athletic Trainer</span></div>
    <div class="c"><a href="/sports/football/roster/staff/kevin-may/8">Kevin MAY</a><span class="title">Linebackers</span></div>
    <div class="c"><a href="/sports/football/roster/staff/john-smith/9">John Smith, Jr.</a><span class="title">Tight Ends</span></div>
    <li><a href="/sports/football/roster/season/2023/staff/mike-goforth">Mike Goforth, MS, LAT, ATC Associate AD of Sports Medicine</a>
      <span class="position">Mike Goforth, MS, LAT, ATC</span></li>"""
    rows = S.parse_season_staff(html, "https://goteam.com/sports/football/roster/2023")
    assert [(r["name"], r["title"]) for r in rows] == [
        ("Bill Murphy", "Athletic Trainer"), ("Kevin MAY", "Linebackers"), ("John Smith, Jr.", "Tight Ends"),
        ("Mike Goforth", "Associate AD of Sports Medicine")], rows


def test_wmt_and_nextgen_links():
    html = """<div><a href="/sports/m-footbl/roster/season/2019-20/staff/jane-doe">Jane Doe</a><span class="position">Head Coach</span></div>
    <div><a href="/sports/m-footbl/roster/season/2019-20/player/joe-player">Joe Player</a><span class="position">QB</span></div>
    <div><a href="/sports/football/roster/staff/john-roe/44">John Roe</a><span class="title">Defensive Coordinator</span></div>"""
    rows = S.parse_season_staff(html, "https://goteam.com/sports/m-footbl/roster/season/2019-20/")
    assert [r["name"] for r in rows] == ["Jane Doe", "John Roe"], rows
    assert crawl.COACH_LINK.pattern != S.COACH_LINK.pattern, "crawl.COACH_LINK is restored after parsing"


# ---------------------------------------------------------------- discovery
def test_seasons_in_kinds():
    p = "https://goteam.com/sports/football"
    f = S.seasons_in(DROPDOWN + '<a href="/sports/football/roster/2018-19">x</a>', p)
    assert set(f) == {"2026", "2019", "2009", "2018-19"}, f
    assert f["2019"] == {"kind": "sidearm", "url": p + "/roster/2019"}
    w = "https://goteam.com/sports/m-footbl"
    html = """<a href="/sports/m-footbl/roster/season/2026-27/staff/x">x</a>
    <li class="dropdown-option" data-value="2015">2015</li><li data-value="2019-20">2019-20</li>"""
    f = S.seasons_in(html, w)
    assert f["2015"] == {"kind": "wmt", "url": w + "/roster/season/2015/"}, f
    assert "2019-20" in f and "2026-27" not in f  # the staff link is not a season page link
    pr = "https://goteam.com/sports/fball"
    f = S.seasons_in('<a href="/sports/fball/2017-18/roster">2017-18</a>', pr)
    assert f["2017-18"] == {"kind": "presto", "url": pr + "/2017-18/coaches"}
    assert S.season_of("2019-20") == 2019


def test_sport_prefix_from_live_url():
    row = {"url": "https://goteam.com:443/sports/fball/coaches/index"}
    assert S.sport_prefixes(PROGRAM, row) == ["https://goteam.com/sports/fball"]
    assert S.sport_prefixes(PROGRAM, None)[0] == "https://goteam.com/sports/football"


# ---------------------------------------------------------------- one program
def routes_sidearm():
    base = "https://goteam.com/sports/football"
    return {
        LIVE["url"]: "<html>current staff only</html>",
        base + "/roster": sidearm_roster("2026", [("Now Coach", "Head Coach")], ["A Player"]),
        base + "/coaches/2019": sidearm_coaches("2019", [("Old Coach", "Head Coach"), ("Pat Assistant", "Linebackers")]),
        base + "/roster/2019": sidearm_roster("2019", [("Old Coach", "Head Coach")], ["B Player"]),
    }


def test_program_sidearm_twin():
    res = with_fetch(routes_sidearm(), lambda f: (S.crawl_program(PROGRAM, LIVE), f.calls))
    res, calls = res
    assert res["status"] == "done", res
    assert [s["season"] for s in res["seasons"]] == [2019], "2026 and 2009 are outside 2010-2025"
    s = res["seasons"][0]
    assert s["url"].endswith("/coaches/2019") and [x["name"] for x in s["staff"]] == ["Old Coach", "Pat Assistant"]
    assert not any(c.endswith("/roster/2019") for c in calls), "roster page not needed when the twin parses"


def test_program_falls_back_to_roster():
    r = routes_sidearm()
    del r["https://goteam.com/sports/football/coaches/2019"]
    res = with_fetch(r, lambda f: S.crawl_program(PROGRAM, LIVE))
    s = res["seasons"][0]
    assert s["url"].endswith("/roster/2019") and [x["name"] for x in s["staff"]] == ["Old Coach"], s


def test_not_season_page_rejected():
    r = routes_sidearm()
    # the site serves the current staff page for /coaches/2019 and /roster/2019
    r["https://goteam.com/sports/football/coaches/2019"] = sidearm_coaches("2026", [("Now Coach", "Head Coach")])
    r["https://goteam.com/sports/football/roster/2019"] = (200, "https://goteam.com/sports/football/roster",
                                                            sidearm_roster("2026", [("Now Coach", "Head Coach")], []))
    res = with_fetch(r, lambda f: S.crawl_program(PROGRAM, LIVE))
    assert res["seasons"] == [] and "2019" in res["failed_seasons"], res


def test_stops_after_consecutive_empty_seasons():
    base = "https://goteam.com/sports/football"
    drop = "".join(f'<option value="/sports/football/roster/{y}">{y}</option>' for y in range(2010, 2026))
    r = {LIVE["url"]: "<html></html>", base + "/roster": f"<html><select>{drop}</select></html>",
         base + "/coaches/2025": sidearm_coaches("2025", [("New Coach", "Head Coach")])}
    res = with_fetch(r, lambda f: (S.crawl_program(PROGRAM, LIVE), f.calls))
    res, calls = res
    assert [s["season"] for s in res["seasons"]] == [2025]
    assert sorted(res["failed_seasons"]) == ["2022", "2023", "2024"] and res["stopped_at"] == 2021, res
    assert sum(1 for c in calls if "/coaches/20" in c) == 3, "twin dropped after two misses in a row"


def test_blocked_stops_program():
    r = routes_sidearm()
    r["https://goteam.com/sports/football/coaches/2019"] = (429, "", "")
    res = with_fetch(r, lambda f: (S.crawl_program(PROGRAM, LIVE), f.calls))
    res, calls = res
    assert res["status"] == "blocked-midway" and res["seasons"] == []
    assert calls[-1].endswith("/coaches/2019"), "no request after the 429"
    r2 = {LIVE["url"]: (403, "", "")}
    res2 = with_fetch(r2, lambda f: S.crawl_program(PROGRAM, LIVE))
    assert res2["status"] == "blocked"
    r3 = {LIVE["url"]: ("robots-disallowed", "", "")}
    assert with_fetch(r3, lambda f: S.crawl_program(PROGRAM, LIVE))["status"] == "blocked"


def test_season_ignored_guard():
    res = {"seasons": [{"season": y, "staff": [{"name": "Now Coach"}]} for y in (2017, 2018, 2019)],
           "status": "done"}
    S.flag_ignored_season(res, LIVE)
    assert res["status"] == "season-ignored" and res["seasons"] == []


def test_eligible_skips_refusals():
    reg = [{"id": "a", "athletics_url": "https://a.com"}, {"id": "b", "athletics_url": "https://b.com"},
           {"id": "c", "athletics_url": "https://c.com"}, {"id": "d", "athletics_url": None}]
    staff = {"a": {"status": 403, "staff": []}, "b": {"status": "robots-disallowed", "staff": []},
             "c": {"status": 200, "staff": [{}]}, "d": {"status": "no-url", "staff": []}}
    keep, skipped = S.eligible(reg, staff)
    assert [p["id"] for p in keep] == ["c"] and skipped == ["a", "b"]


def test_resume_and_output_shape():
    with tempfile.TemporaryDirectory() as d:
        S.SS_WORK, S.PROGRESS, S.OUT = Path(d), Path(d) / "progress.json", Path(d) / "out.json"
        progress = {}
        with_fetch(routes_sidearm(), lambda f: S.run([PROGRAM], {"ncaa-1": LIVE}, 100, progress, 2))
        assert "ncaa-1" in json.loads(S.PROGRESS.read_text())
        calls = with_fetch(routes_sidearm(), lambda f: (S.run([PROGRAM], {"ncaa-1": LIVE}, 100, progress, 2), f.calls)[1])
        assert calls == [], "a resumed run skips programs already done"
        rows = S.write_output(progress)
        assert rows == json.loads(S.OUT.read_text())
        assert set(rows[0]) == {"program_id", "season", "url", "staff"}
        assert set(rows[0]["staff"][0]) == {"name", "title", "bio_url"}


if __name__ == "__main__":
    failed = 0
    tests = [(k, v) for k, v in list(globals().items()) if k.startswith("test_")]
    for name, fn in tests:
        try:
            fn()
            print("ok  ", name)
        except Exception:
            failed += 1
            print("FAIL", name)
            traceback.print_exc()
    print(f"{len(tests) - failed}/{len(tests)} passed")
    sys.exit(1 if failed else 0)
