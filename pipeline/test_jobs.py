"""Unit tests for pipeline/jobs.py: football role filter, connector parsers, robots and terms handling.

Run: python3 -I pipeline/test_jobs.py
No network access: parsers run on the small saved fixtures in pipeline/fixtures/jobs/.
"""
import datetime as dt
import json
import sys
import traceback
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import jobs as J  # noqa: E402

FIX = Path(__file__).resolve().parent / "fixtures" / "jobs"


def fx(name: str) -> str:
    return (FIX / name).read_text()


# --- role filter -----------------------------------------------------------

INCLUDED = [
    ("Director of Football Operations", None, "football_operations"),
    ("Head Football Coach", None, "head_coach"),
    ("Assistant Football Coach - Wide Receivers", None, "assistant_coach"),
    ("Assistant Coach, Football (Defensive Line)", None, "assistant_coach"),
    ("Offensive Coordinator", None, "coordinator"),
    ("Defensive Coordinator/Linebackers Coach", None, "coordinator"),
    ("Quarterbacks Coach", None, "assistant_coach"),
    ("Special Teams Coordinator", None, "coordinator"),
    ("Football Graduate Assistant Coach", None, "graduate_assistant"),
    ("Graduate Assistant - Football (Offense)", None, "graduate_assistant"),
    ("Football Analyst", None, "analyst_quality_control"),
    ("Defensive Quality Control Coach", None, "analyst_quality_control"),
    ("Offensive Analyst", None, "analyst_quality_control"),
    ("Assistant Director of Football Recruiting", None, "recruiting"),
    ("Director of Player Personnel", None, "recruiting"),
    ("Assistant Strength and Conditioning Coach - Football", None, "strength_conditioning"),
    ("Director of Sports Performance", "Athletics - Football", "strength_conditioning"),
    ("Football Video Coordinator", None, "football_operations"),
    ("Football Equipment Manager", None, "football_operations"),
    ("Assistant Coach", "Intercollegiate Athletics - Football", "assistant_coach"),
    ("Sprint Football Head Coach", None, "head_coach"),
    ("ASSISTANT FOOTBALL COACH - STRENGTH AND CONDITIONING", None, "strength_conditioning"),
    ("Associate Director of Football Athletic Performance", None, "strength_conditioning"),
]

EXCLUDED = [
    ("Assistant Women's Soccer Coach", None),
    ("Soccer-Women's Asst Coach", None),
    ("Assistant Men's Basketball Coach", None),
    ("Head Baseball Coach", None),
    ("Assistant Coach", None),  # sport unknown
    ("Assistant Strength and Conditioning Coach", None),  # not tied to football
    ("Assistant Strength and Conditioning Coach - Olympic Sports", "Athletics"),
    ("Graduate Assistant - Volleyball", None),
    ("Head Coach, Women's Flag Football", None),
    ("Football Athletic Trainer", None),
    ("Football Ticket Sales Manager", None),
    ("Assistant Director of Communications (Football)", None),
    ("Assistant Professor of Biology", None),
    ("Associate Vice President, Athletics Strategic Sourcing & Business Operation", None),
    ("Program Manager II", None),
    ("Football & Baseball Video Coordinator", None),
    ("Track and Field Assistant Coach", "Athletics - Football"),
    ("Custodian II", None),
    ("Hourly Pooled - Football Video Student Assistant", "Mens Football"),
]


def test_role_filter_includes_football_roles():
    for title, unit, group in INCLUDED:
        got = J.role_group(title, unit)
        assert got == group, f"{title!r} ({unit!r}): expected {group}, got {got}"


def test_role_filter_excludes_other_sports_and_non_staff_roles():
    for title, unit in EXCLUDED:
        got = J.role_group(title, unit)
        assert got is None, f"{title!r} ({unit!r}) should be excluded, got {got}"


def test_required_cases():
    assert J.role_group("Assistant Women's Soccer Coach") is None
    assert J.role_group("Director of Football Operations") == "football_operations"


# --- helpers ---------------------------------------------------------------

def test_parse_date_formats():
    today = dt.date(2026, 12, 16)
    assert J.parse_date("Dec 22 2026 - 22:55 CST") == "2026-12-22"
    assert J.parse_date("2026-12-15T22:37:40Z") == "2026-12-15"
    assert J.parse_date("Tue, 15 Dec 2026 14:29:23 EST") == "2026-12-15"
    assert J.parse_date("12/01/2026") == "2026-12-01"
    assert J.parse_date("Posted 3 Days Ago", today) == "2026-12-13"
    assert J.parse_date("Posted Today", today) == "2026-12-16"
    assert J.parse_date("Posted 30+ Days Ago", today) is None
    assert J.parse_date("") is None


def test_salary_from_text():
    assert J.salary_from_text("Pay Grade/Pay Range: Minimum: $57,200 - Midpoint: $71,500 - Maximum: $85,800") == (57200.0, 85800.0, "year")
    assert J.salary_from_text("Hiring range: $18.50 - $22.00 per hour") == (18.5, 22.0, "hour")
    assert J.salary_from_text("Salary: $1,500 per month") == (1500.0, 1500.0, "month")
    assert J.salary_from_text("Salary is commensurate with experience.") == (None, None, None)
    assert J.salary_from_text("The salary for this position is $45,108 per year. Benefits worth $12,000 are included.") == (45108.0, 45108.0, "year")
    assert J.salary_from_text("Raised $2,000,000 in donations") == (None, None, None)


# --- connector parsers ------------------------------------------------------

def test_pageup_new_parser():
    rows, nxt = J.parse_pageup_new(fx("pageup_new.html"), "https://careers.example.edu/jobs/search")
    assert len(rows) == 2
    r = rows[0]
    assert r["title"] == "Assistant Football Coach - Wide Receivers"
    assert r["posting_id"] == "531500"
    assert r["unit"] == "Athletics - Football"
    assert r["employment_type"] == "Regular Full-time (Benefits eligible)"
    assert r["location"] == "Tuscaloosa"
    assert r["closes_at"] == "2026-12-22"
    assert r["source_url"].startswith("https://careers.example.edu/jobs/assistant-football-coach")
    assert nxt == "https://careers.example.edu/jobs/search?page=2"
    assert rows[1]["closes_at"] is None


def test_pageup_card_layout_parser():
    rows, nxt = J.parse_pageup_new(fx("pageup_cards.html"), "https://jobs.example.edu/jobs/search")
    assert len(rows) == 1
    r = rows[0]
    assert (r["title"], r["posting_id"], r["unit"], r["location"], r["employment_type"]) == (
        "Football Recruiting Coordinator", "20002600", "Athletics", "Harrisonburg, Virginia", "Full-time")
    assert J.role_group(r["title"], r["unit"]) == "recruiting"
    assert nxt == "https://jobs.example.edu/jobs/search?page=2"


def test_pageup_classic_parser():
    rows, nxt = J.parse_pageup_classic(fx("pageup_classic.html"), "https://careers.example.edu/en-us/listing/")
    assert [r["title"] for r in rows] == ["Soccer-Women's Asst Coach", "Football Graduate Assistant Coach"]
    assert rows[1]["posting_id"] == "564777"
    assert rows[1]["closes_at"] == "2027-01-15"
    assert rows[1]["location"] == "Fresno"
    assert rows[1]["source_url"] == "https://careers.example.edu/en-us/job/564777/football-graduate-assistant-coach"
    assert nxt == "https://careers.example.edu/en-us/listing/?page=2&page-items=20"
    assert all("Summary text" not in json.dumps(r) for r in rows)


def test_workday_parsers():
    base, tenant, site = J.workday_endpoint("https://adams.wd1.myworkdayjobs.com/en-US/ASU")
    assert (base, tenant, site) == ("https://adams.wd1.myworkdayjobs.com", "adams", "ASU")
    assert J.workday_endpoint("https://wd5.myworkdaysite.com/recruiting/uw/UWHires") == ("https://wd5.myworkdaysite.com", "uw", "UWHires")
    total, rows = J.parse_workday_list(json.loads(fx("workday_list.json")), base, site)
    assert total == 2 and len(rows) == 2
    assert rows[0]["title"] == "Director of Football Operations"
    assert rows[0]["posting_id"] == "R0001234"
    assert rows[0]["source_url"] == "https://adams.wd1.myworkdayjobs.com/ASU/job/Alamosa-CO/Director-of-Football-Operations_R0001234"
    d = J.parse_workday_detail(json.loads(fx("workday_detail.json")))
    assert d["posted_at"] == "2026-12-10" and d["closes_at"] == "2027-01-09"
    assert d["employment_type"] == "Full time" and d["posting_id"] == "R0001234"
    assert (d["salary_min"], d["salary_max"], d["salary_unit"]) == (55000.0, 62000.0, "year")
    assert "Duties text" not in json.dumps(d)


def test_oracle_parsers():
    ep = J.oracle_endpoint("https://fa-ewlq-saasfaprod1.fa.ocs.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1/jobs?selectedLocationsFacet=300000010467990")
    assert ep == ("https://fa-ewlq-saasfaprod1.fa.ocs.oraclecloud.com", "CX_1", "300000010467990")
    total, rows = J.parse_oracle_list(json.loads(fx("oracle_list.json")), "https://jobs.example.edu", "USF")
    assert total == 2
    assert rows[0]["posting_id"] == "44990" and rows[0]["posted_at"] == "2026-12-09"
    assert rows[0]["source_url"] == "https://jobs.example.edu/hcmUI/CandidateExperience/en/sites/USF/job/44990"
    d = J.parse_oracle_detail(json.loads(fx("oracle_detail.json")))
    assert d["closes_at"] == "2027-01-08" and d["unit"] == "Intercollegiate Athletics - Football"
    assert (d["salary_min"], d["salary_max"]) == (90000.0, 120000.0)
    assert "Description text" not in json.dumps(d)


def test_rss_parser_and_taleo_feed_url():
    rows = J.parse_rss(fx("taleo.rss"))
    assert len(rows) == 2
    assert rows[0]["posting_id"] == "T241700" and rows[0]["posted_at"] == "2026-12-15"
    assert rows[0]["source_url"] == "http://uab.taleo.net/careersection/ext/jobdetail.ftl?lang=en&job=T241700"
    assert "Description text" not in json.dumps(rows)
    url = J.taleo_feed_url("var x = {portalNo: '8100108034', portalCode: 'ext'}", "https://uab.taleo.net/careersection/ext/jobsearch.ftl?lang=en")
    assert url.startswith("https://uab.taleo.net/careersection/feed/joblist.rss?lang=en&portal=8100108034")


def test_html_links_parser():
    n, rows = J.parse_html_links(fx("html_links.html"), "https://www.example.edu/hr/jobs/")
    titles = [r["title"] for r in rows]
    assert n == 4 and "Jobs" not in titles  # nav link dropped
    head = rows[titles.index("Head Football Coach")]
    assert head["posting_id"] == "12345"
    kept = [t for t in titles if J.role_group(t)]
    assert kept == ["Head Football Coach"]


def test_detail_facts():
    d = J.detail_facts(fx("detail_jsonld.html"))
    # validThrough "2027-03-16T07:53:23Z" is PageUp's request time + 90 days, not a deadline
    assert d["posted_at"] == "2026-12-15" and "closes_at" not in d
    assert d["employment_type"] == "FULL_TIME"
    assert (d["salary_min"], d["salary_max"], d["salary_unit"]) == (57200.0, 85800.0, "year")
    c = J.detail_facts(fx("detail_classic.html"))
    assert c["posted_at"] == "2026-12-07" and c["closes_at"] == "2027-01-15"
    assert (c["salary_min"], c["salary_unit"]) == (1500.0, "month")


# --- politeness: robots, challenges, terms -------------------------------------

def test_generated_valid_through_and_opening_closing_labels():
    assert J.generated_valid_through("2027-03-16T07:53:23Z")
    assert not J.generated_valid_through("2027-01-15")
    assert not J.generated_valid_through("2027-01-15T23:59:59-05:00")
    assert not J.generated_valid_through("2027-01-15T00:00:00Z")
    assert not J.generated_valid_through("2027-01-15T17:00:00Z")
    html = ('<html><head><script type="application/ld+json">{"@type":"JobPosting","datePosted":"2026-12-15T22:37:40Z",'
            '"validThrough":"2027-03-16T08:24:19Z"}</script></head><body><p>Moscow, Idaho Staff Opening on: Dec 15 2026 '
            'Closing on: Dec 18 2026 Appointment Information</p></body></html>')
    d = J.detail_facts(html)
    assert d["posted_at"] == "2026-12-15" and d["closes_at"] == "2026-12-18"


def test_robots_wildcards_and_groups():
    r = J.Robots("User-agent: *\nDisallow: /ci\nDisallow: /*/ci/\nDisallow: /jobs/search?query=\nCrawl-delay: 5\n")
    assert not r.allows("https://careers.pageuppeople.com/968/ci/en-us/listing")
    assert r.allows("https://careers.example.edu/en-us/listing/")
    assert r.allows("https://careers.example.edu/jobs/search?page=2")
    assert not r.allows("https://careers.example.edu/jobs/search?query=football")
    assert r.crawl_delay == 5
    pa = J.Robots("User-agent: Googlebot\nAllow: /\n\nUser-agent: *\nDisallow: /\n")
    assert not pa.allows("https://x.peopleadmin.com/postings/search")
    wd = J.Robots("User-agent: *\nAllow: /ASU/\nDisallow: /refreshFacet/\n")
    assert wd.allows("https://adams.wd1.myworkdayjobs.com/wday/cxs/adams/ASU/jobs")
    assert not wd.allows("https://adams.wd1.myworkdayjobs.com/refreshFacet/x")
    mine = J.Robots("User-agent: *\nAllow: /\n\nUser-agent: CoachGraphResearch\nDisallow: /private\n")
    assert not mine.allows("https://x.edu/private/a") and mine.allows("https://x.edu/jobs")
    longest = J.Robots("User-agent: *\nDisallow: /jobs\nAllow: /jobs/search\n")
    assert longest.allows("https://x.edu/jobs/search") and not longest.allows("https://x.edu/jobs/123")


def test_rate_key_groups_multi_tenant_platforms():
    assert J.rate_key("adams.wd1.myworkdayjobs.com") == J.rate_key("hindscc.wd1.myworkdayjobs.com") == "myworkdayjobs.com"
    assert J.rate_key("eeik.fa.us2.oraclecloud.com") == "oraclecloud.com"
    assert J.rate_key("careers.ua.edu") == "careers.ua.edu"


def test_challenge_detection():
    assert J.is_challenge(429, "<html><title>Security Check</title><div class='captcha-box'></div></html>")
    assert J.is_challenge(202, "<html>Just a moment...</html>")
    assert not J.is_challenge(200, "<html>" + "x" * 20000 + "</html>")
    assert not J.is_challenge(429, "Too many requests")
    assert J.is_challenge(202, "", {"x-amzn-waf-action": "challenge"})
    assert J.is_challenge(202, "")


def test_terms_scan():
    neogov = "You agree not to use any robot, spider, scraper or other automated means to access the Site for any purpose."
    assert J.terms_forbids_automation(neogov)
    ok = "Our website uses cookies. Search engines read robots.txt. Contact HR with questions."
    assert J.terms_forbids_automation(ok) is None
    assert J.terms_links(fx("html_links.html"), "https://www.example.edu/hr/jobs/") == ["https://www.example.edu/legal/terms-of-use"]


def test_plan_merges_discovery_passes():
    plan = J.load_plan()
    if not plan:
        return  # discovery files are gitignored work files; nothing to check without them
    ids = [s["id"] for s in plan]
    assert len(ids) == len(set(ids))
    for s in plan:
        if s["platform"] == "peopleadmin":
            assert s["robots_ok"] is False or J.connector_for(s["platform"], s) is None


def test_attach_orgs_maps_program_ids():
    class FakeOrgs:
        def of_program(self, pid):
            return {"ncaa-1": "ncaa-1", "juco-a": "org-a-college", "juco-b": "n:b community college"}[pid]
    reg = [{"id": "ncaa-1", "name": "One U", "short_name": "One", "state": "TX", "division": "NCAA D-II"},
           {"id": "juco-a", "name": "A College", "short_name": "A", "state": "MS", "division": "NJCAA/JUCO"},
           {"id": "juco-b", "name": "B Community College", "short_name": "B", "state": "MS", "division": "NJCAA/JUCO"}]
    rows = J.attach_orgs([{"org_id": "ncaa-1"}, {"org_id": "juco-a"}, {"org_id": "juco-b"}], reg, FakeOrgs())
    assert [r["org_id"] for r in rows] == ["ncaa-1", "org-a-college", None]
    assert [r["program_id"] for r in rows] == ["ncaa-1", "juco-a", "juco-b"]
    assert rows[2]["org_name"] == "B Community College" and rows[2]["org_state"] == "MS"
    assert J.attach_orgs(rows, reg, FakeOrgs()) == rows  # idempotent


def test_robots_keeps_sitemaps():
    r = J.Robots("Sitemap: https://jobs.x.edu/sitemap.xml\nUser-agent: *\nDisallow: /api/\nSitemap: https://jobs.x.edu/s2.xml\n")
    assert r.sitemaps == ["https://jobs.x.edu/sitemap.xml", "https://jobs.x.edu/s2.xml"]
    assert not r.allows("https://jobs.x.edu/api/jobs") and r.allows("https://jobs.x.edu/jobs/a")


def test_sitemap_helpers():
    idx = '<?xml version="1.0"?><sitemapindex><sitemap><loc>https://jobs.x.edu/sitemaps/jobs_1.xml</loc></sitemap></sitemapindex>'
    assert J.sitemap_locs(idx) == (["https://jobs.x.edu/sitemaps/jobs_1.xml"], [])
    us = "<urlset><url><loc> https://jobs.x.edu/jobs/a-b?x=1&amp;y=2 </loc></url></urlset>"
    assert J.sitemap_locs(us) == ([], ["https://jobs.x.edu/jobs/a-b?x=1&y=2"])
    assert J.sitemap_host_ok("jobs.okstate.edu") and J.sitemap_host_ok("careers.uidaho.edu")
    assert J.sitemap_host_ok("www.employment.mtu.edu") and J.sitemap_host_ok("explore.jobs.ufl.edu")
    assert not J.sitemap_host_ok("www.jobs.virginia.gov") and not J.sitemap_host_ok("msutexas.edu")
    assert not J.sitemap_host_ok("hindscc.wd1.myworkdayjobs.com")
    assert J.slug_is_football("https://jobs.okstate.edu/jobs/assistant-football-coach-ns9795-miami-oklahoma-united-states")
    assert J.slug_is_football("https://x.edu/jobs/linebackers-coach-moscow-idaho")
    assert not J.slug_is_football("https://x.edu/jobs/assistant-women-s-volleyball-coach-moscow-idaho")
    assert not J.slug_is_football("https://x.edu/jobs/head-coach-archery-warner-oklahoma")
    u = "https://jobs.okstate.edu/jobs/assistant-football-coach-ns9795-miami-oklahoma-united-states"
    assert J.slug_matches_city(u, "Miami") and not J.slug_matches_city(u, "Stillwater") and not J.slug_matches_city(u, None)
    assert J.strip_req_suffix("ASSISTANT FOOTBALL COACH NS9795") == ("ASSISTANT FOOTBALL COACH", "NS9795")
    assert J.strip_req_suffix("Head Football Coach") == ("Head Football Coach", None)
    assert J.strip_req_suffix("Head Coach 2027") == ("Head Coach 2027", None)


def test_sitemap_postings_attribute_shared_hosts_by_city():
    pages = {
        "https://jobs.sys.edu/robots.txt": "User-agent: *\nDisallow: /api/\nSitemap: https://jobs.sys.edu/sitemap.xml\n",
        "https://jobs.sys.edu/sitemap.xml": "<urlset>" + "".join(f"<url><loc>https://jobs.sys.edu/jobs/{s}</loc></url>" for s in (
            "assistant-football-coach-ns9795-miami-oklahoma-united-states", "head-football-coach-langston-oklahoma-united-states",
            "accountant-stillwater-oklahoma-united-states")) + "</urlset>",
        "https://jobs.sys.edu/jobs/assistant-football-coach-ns9795-miami-oklahoma-united-states":
            '<script type="application/ld+json">{"@type":"JobPosting","title":"ASSISTANT FOOTBALL COACH NS9795",'
            '"datePosted":"2026-11-11T23:47:34Z","validThrough":"2027-03-17T22:28:24Z","employmentType":"FULL_TIME",'
            '"jobLocation":[{"@type":"Place","address":{"addressLocality":"Miami","addressRegion":"Oklahoma"}}]}</script>',
        "https://jobs.sys.edu/jobs/head-football-coach-langston-oklahoma-united-states":
            '<script type="application/ld+json">{"@type":"JobPosting","title":"Head Football Coach"}</script>',
    }
    fetched = []

    def fake_fetch(url, **kw):
        fetched.append(url)
        return J.Resp(200, url, pages[url]) if url in pages else J.Resp(404, url)
    real = J.fetch
    J.fetch = fake_fetch
    try:
        neo = {"id": "juco-neo", "listing_url": "https://jobs.sys.edu/neo-home", "city": "Miami"}
        osu = {"id": "ncaa-osu", "listing_url": "https://jobs.sys.edu/jobs/search", "city": "Stillwater"}
        status, rows = J.collect_sitemap_postings(neo, [neo, osu])
        assert status == "ok" and len(rows) == 1
        r = rows[0]
        assert r["title"] == "ASSISTANT FOOTBALL COACH" and r["posting_id"] == "NS9795"
        assert r["location"] == "Miami, Oklahoma" and r["posted_at"] == "2026-11-11" and r["closes_at"] is None
        assert not any("accountant" in u for u in fetched)  # only football-looking slugs are fetched
        assert J.collect_sitemap_postings(osu, [neo, osu]) == ("ok", [])
        single = {"id": "x", "listing_url": "https://jobs.sys.edu/", "city": "Elsewhere"}
        assert len(J.collect_sitemap_postings(single, [single])[1]) == 2  # one school on the host: no city test
        assert J.collect_sitemap_postings({"id": "y", "listing_url": "https://www.sys.edu/hr"}, []) == ("not-a-job-host", [])
    finally:
        J.fetch = real


def test_bamboohr_parser():
    data = {"result": [{"id": "37", "jobOpeningName": "Assistant Football Coach", "departmentLabel": "Athletics",
                        "employmentStatusLabel": "Full-Time", "location": {"city": "Ada", "state": "Oklahoma"}}]}
    rows = J.parse_bamboohr_list(data, "https://ecokedu.bamboohr.com")
    assert rows[0]["title"] == "Assistant Football Coach" and rows[0]["location"] == "Ada, Oklahoma"
    assert rows[0]["source_url"] == "https://ecokedu.bamboohr.com/careers/37" and rows[0]["posting_id"] == "37"
    assert J.bamboohr_base("https://ecokedu.bamboohr.com/careers") == "https://ecokedu.bamboohr.com"
    assert J.bamboohr_base("https://example.edu/careers") is None
    assert J.connector_for("bamboohr", {"listing_url": "https://ecokedu.bamboohr.com/careers"}) == "bamboohr"


def test_taleo_business_feed_url():
    u = "https://phe.tbe.taleo.net/phe02/ats/careers/v2/jobSearch?act=redirectCwsV2&cws=40&org=ARKASTAT2"
    assert J.tbe_feed_url(u) == "https://phe.tbe.taleo.net/phe02/ats/servlet/Rss?org=ARKASTAT2&cws=40"
    assert J.tbe_feed_url("https://uab.taleo.net/careersection/ext/jobsearch.ftl") is None
    assert J.connector_for("taleo_business", {"listing_url": u}) == "taleo_business"


def test_tidy_title():
    assert J.tidy_title("ASSISTANT FOOTBALL COACH") == "Assistant Football Coach"
    assert J.tidy_title("DIRECTOR OF FOOTBALL OPERATIONS") == "Director of Football Operations"
    assert J.tidy_title("ASSISTANT COACH - QB") == "Assistant Coach - QB"
    assert J.tidy_title("Assistant Football Coach - Offensive Line") == "Assistant Football Coach - Offensive Line"
    assert J.tidy_title(None) is None


def test_football_intern_is_operations():
    assert J.role_group("Football Intern") == "football_operations"
    assert J.role_group("Student Campus Safety Intern") is None
    assert J.role_group("Hourly Pooled - Football Video Student Assistant") is None


def test_expired_postings_and_carry_forward():
    today = dt.date(2026, 12, 18)
    assert J.is_expired({"closes_at": "2026-12-17"}, today)
    assert not J.is_expired({"closes_at": "2026-12-18"}, today) and not J.is_expired({"closes_at": None}, today)
    prev = [
        {"org_id": "ncaa-1", "program_id": "ncaa-1", "title": "A", "closes_at": "2026-12-25", "org_name": "One"},
        {"org_id": "ncaa-1", "program_id": "ncaa-1", "title": "B", "closes_at": None},
        {"org_id": "ncaa-1", "program_id": "ncaa-1", "title": "C", "closes_at": "2026-12-01"},
        {"org_id": "ncaa-2", "program_id": "ncaa-2", "title": "D", "closes_at": "2026-12-25"},
        {"org_id": "ncaa-3", "program_id": "ncaa-3", "title": "E", "closes_at": "2026-12-25"},
    ]
    cov = [{"id": "ncaa-1", "status": "not-read", "reason": "blocked-challenge"},
           {"id": "ncaa-2", "status": "covered"},
           {"id": "ncaa-3", "status": "skipped", "reason": "robots.txt disallows the listing (discovery)"}]
    kept = J.carry_forward(prev, cov, today)
    assert [k["title"] for k in kept] == ["A"]  # open-until-filled, expired, re-read and now-disallowed schools are not carried
    assert kept[0]["org_id"] == "ncaa-1" and "org_name" not in kept[0]


def test_school_status_rows():
    cov = [{"id": "ncaa-1", "platform": "pageup", "listing_url": "https://jobs.x.edu", "status": "covered", "listed": 30,
            "sitemap": "ok", "note": "1 listing page(s)"},
           {"id": "ncaa-2", "platform": "workday", "listing_url": "https://x.wd1.myworkdayjobs.com/X", "status": "not-read",
            "reason": "blocked-challenge"}]
    reg = {"ncaa-1": {"name": "One U", "division": "NCAA D-II", "state": "TX"}}
    rows = J.school_status(cov, [{"program_id": "ncaa-1"}, {"program_id": "ncaa-1"}], reg)
    assert rows[0]["school"] == "One U" and rows[0]["football_postings"] == 2 and rows[0]["system"] == "pageup"
    assert rows[0]["sitemap"] == "ok" and "reason" not in rows[0]
    assert rows[1]["reason"] == "blocked-challenge" and rows[1]["football_postings"] == 0 and rows[1]["school"] is None


def test_detail_facts_title_and_location():
    html = ('<script type="application/ld+json">{"@type":"JobPosting","title":"Assistant Football Coach",'
            '"jobLocation":{"address":{"addressLocality":"Moscow","addressRegion":"Idaho"}}}</script>')
    d = J.detail_facts(html)
    assert d["title"] == "Assistant Football Coach" and d["location"] == "Moscow, Idaho"


def test_blocked_hosts_refuse_responses_cached_after_the_block():
    import os
    import tempfile
    with tempfile.TemporaryDirectory() as d:
        before, after = Path(d) / "a.json", Path(d) / "b.json"
        before.write_text("{}")
        after.write_text("{}")
        os.utime(before, (1000, 1000))
        os.utime(after, (3000, 3000))
        J._host_blocked_at["blocked.example.edu"] = 2000.0
        try:
            assert J.cached_before_block("blocked.example.edu", before)
            assert not J.cached_before_block("blocked.example.edu", after)
            assert not J.cached_before_block("other.example.edu", before)  # no recorded time: not reusable
            assert not J.cached_before_block("blocked.example.edu", Path(d) / "missing.json")
        finally:
            del J._host_blocked_at["blocked.example.edu"]


def main() -> int:
    tests = [(k, v) for k, v in globals().items() if k.startswith("test_") and callable(v)]
    failed = 0
    for name, fn in tests:
        try:
            fn()
            print(f"ok   {name}")
        except Exception:  # report every failure, then exit non-zero
            failed += 1
            print(f"FAIL {name}")
            traceback.print_exc()
    print(f"\n{len(tests) - failed}/{len(tests)} passed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
