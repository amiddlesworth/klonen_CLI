"""Unit tests for logos_commons.py (no network).

Run: python3 -I pipeline/test_logos_commons.py
Covers: Wikidata matching (website + name, the state/conference rule, a name alone never matches, a
wrong state drops a candidate, two equal candidates are ambiguous), the logo order (deprecated and ended
logos skipped, program before institution), the licence rule (PD/CC0/CC BY/CC BY-SA only; fair use,
NC/ND, GFDL-only and missing licences rejected), file-name checks, thumbnail URLs on upload.wikimedia.org,
the attribution line, and that the polite client honours Retry-After and caches.
"""
import json
import re
import sys
import tempfile
import traceback
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import logos_commons as C  # noqa: E402


def item(q, label, sites=(), states=(), logos=(), parents=(), leagues=(), aliases=()):
    return {"qid": q, "kind": "athletic_program", "label": label, "aliases": list(aliases), "sites": list(sites),
            "logos": [{"title": t, "rank": "normal", "start": None, "end": None} if isinstance(t, str) else t for t in logos],
            "parents": list(parents), "states": list(states), "leagues": list(leagues), "desc": ""}


ROWAN = {"id": "ncaa-259", "name": "Rowan University", "shortName": "Rowan", "nickname": "Profs", "state": "NJ",
         "level": "NCAA D-III", "inRegistry": True, "conference": "New Jersey Athletic Conference", "conferenceAbbr": "NJAC",
         "athleticsUrl": "https://www.rowanathletics.com"}


def run_match(org, items, kind="program"):
    return C.match_kind(org, items, kind, *C.build_indexes(items))


def test_website_and_name_match():
    items = {"Q1": item("Q1", "Rowan Profs", sites=["http://rowanathletics.com/"])}
    r = run_match(ROWAN, items)
    assert r["status"] == "matched" and r["qid"] == "Q1" and r["evidence"] == ["website", "name"], r


def test_name_alone_never_matches():
    items = {"Q1": item("Q1", "Rowan Profs", sites=["https://elsewhere.com/"])}
    r = run_match(ROWAN, items)
    assert r["status"] == "none" and r["name_only"][0]["qid"] == "Q1", r
    # ... but name + state does, and name + conference does
    items["Q1"]["states"] = ["NJ"]
    assert run_match(ROWAN, items)["status"] == "matched"
    items["Q1"]["states"] = []
    items["Q1"]["leagues"] = ["New Jersey Athletic Conference"]
    assert run_match(ROWAN, items)["evidence"] == ["name", "conference"]


def test_wrong_state_drops_candidate():
    items = {"Q1": item("Q1", "Rowan Profs", sites=["https://rowanathletics.com"], states=["TX"])}
    assert run_match(ROWAN, items)["status"] == "none"


def test_website_only_needs_a_shared_word_or_state():
    items = {"Q1": item("Q1", "Generic Owls", sites=["https://www.rowanathletics.com/"])}
    assert run_match(ROWAN, items)["status"] == "none"
    items["Q1"]["label"] = "Rowan athletics"
    assert run_match(ROWAN, items)["status"] == "matched"


def test_two_candidates_are_ambiguous():
    items = {"Q1": item("Q1", "Rowan Profs", states=["NJ"]), "Q2": item("Q2", "Rowan Profs", states=["NJ"], aliases=["x"])}
    r = run_match(ROWAN, items)
    assert r["status"] == "ambiguous" and {c["qid"] for c in r["candidates"]} == {"Q1", "Q2"}
    # one with website AND name beats a name+state one
    items["Q2"]["sites"] = ["https://rowanathletics.com"]
    assert run_match(ROWAN, items)["qid"] == "Q2"


def test_edu_domain_key():
    assert "edu:rowan.edu" in C.site_keys("https://athletics.rowan.edu/sports")
    assert C.site_keys("https://www.goteam.com/x") == {"host:goteam.com"}


def test_current_logos_order():
    it = item("Q1", "X", logos=[
        {"title": "File:Old.svg", "rank": "normal", "start": "1990-01-01", "end": "2010-01-01"},
        {"title": "File:Dep.svg", "rank": "deprecated", "start": None, "end": None},
        {"title": "File:A.svg", "rank": "normal", "start": "2012-01-01", "end": None},
        {"title": "File:B.svg", "rank": "normal", "start": "2020-01-01", "end": None},
        {"title": "File:P.svg", "rank": "preferred", "start": None, "end": None},
    ])
    assert C.current_logos(it, "2026-12-17") == ["File:P.svg", "File:B.svg", "File:A.svg"]


def test_program_logo_before_institution():
    orgs = [ROWAN]
    programs = {"Q1": item("Q1", "Rowan Profs", sites=["https://rowanathletics.com"], logos=["File:Rowan mark.svg"])}
    inst = {"Q9": dict(item("Q9", "Rowan University", states=["NJ"], logos=["File:Rowan seal.svg"]), kind="institution")}
    r = C.match_all(orgs, programs, {}, inst, {})["ncaa-259"]
    assert [c["kind"] for c in r["chain"]] == ["athletic_program"], r
    programs["Q1"]["logos"] = []
    r = C.match_all(orgs, programs, {}, inst, {})["ncaa-259"]
    assert [c["kind"] for c in r["chain"]] == ["institution"] and r["institution"]["evidence"] == ["name", "state"], r


def ext(**kw):
    return {k: {"value": v} for k, v in kw.items()}


def test_licences():
    ok = [
        (ext(License="pd", LicenseShortName="Public domain"), "public_domain"),
        (ext(License="cc0", LicenseShortName="CC0"), "cc0"),
        (ext(License="cc-by-sa-4.0", LicenseShortName="CC BY-SA 4.0"), "cc-by-sa"),
        (ext(License="cc-by-3.0", LicenseShortName="CC BY 3.0"), "cc-by"),
        (ext(License="cc-by-sa-3.0-us", LicenseShortName="CC BY-SA 3.0 us"), "cc-by-sa"),
    ]
    for e, fam in ok:
        assert C.classify_license(e)[0] == fam, e
    bad = [
        ext(License="", LicenseShortName=""),
        ext(License="cc-by-nc-sa-4.0", LicenseShortName="CC BY-NC-SA 4.0"),
        ext(License="cc-by-nd-4.0", LicenseShortName="CC BY-ND 4.0"),
        ext(License="gfdl", LicenseShortName="GFDL"),
        ext(License="", LicenseShortName="Fair use", NonFree="true"),
        ext(License="pd", LicenseShortName="Public domain", NonFree="true"),
        ext(License="arr", LicenseShortName="All rights reserved"),
    ]
    for e in bad:
        assert C.classify_license(e)[0] is None, e


def test_pd_kind_and_attribution():
    e = ext(Categories="Text logos|PD textlogo|Logos of Rowan University")
    assert C.pd_kind(e) == "PD textlogo"
    info = {"commons_file": "File:Rowan mark.svg", "license": "cc-by-sa", "license_short": "CC BY-SA 4.0",
            "artist": "Jane Doe", "file_page": "https://commons.wikimedia.org/wiki/File:Rowan_mark.svg"}
    a = C.attribution("Rowan", info)
    assert "Jane Doe" in a and "CC BY-SA 4.0" in a and "Wikimedia Commons" in a and info["file_page"] in a
    pd = dict(info, license="public_domain", license_short="Public domain", pd_kind="PD textlogo")
    assert "public domain (PD textlogo)" in C.attribution("Rowan", pd)


def test_strip_html():
    assert C.strip_html('<a href="x">Jane</a> Doe<span style="display: none;">Jane Doe</span>') == "Jane Doe"


def test_file_name_rules():
    for bad in ["File:Rowan old logo.png", "File:Rowan conference logo.svg", "File:Rowan seal.svg", "File:Rowan helmet.png",
                "File:Rowan logo 1998.svg", "File:Historic Rowan mark.svg"]:
        assert C.BAD_FILE.search(bad[5:]), bad
    for good in ["File:Rowan Profs logo.svg", "File:Springfield Pride wordmark.svg", "File:Una athletics wordmark 2022.png"]:
        assert not C.BAD_FILE.search(good[5:]), good
    assert C.file_names_school("File:Rowan Profs logo.svg", {}, ROWAN, {"label": "Rowan Profs"})
    assert not C.file_names_school("File:Glassboro Owls.svg", {}, ROWAN, {"label": "Rowan Profs"})
    assert C.file_names_school("File:Mark.svg", {"extmetadata": ext(Categories="Rowan Profs|Logos")}, ROWAN, {"label": "x"})


def test_upload_urls():
    svg = {"mime": "image/svg+xml", "size": 5000, "url": "https://upload.wikimedia.org/wikipedia/commons/a/ab/X.svg?utm_source=x",
           "thumburl": "https://thumb.wikimedia.org/wikipedia/commons/thumb/a/ab/X.svg/330px-X.svg.png", "width": 800}
    assert C.upload_urls(svg) == ["https://upload.wikimedia.org/wikipedia/commons/a/ab/X.svg",
                                  "https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/X.svg/250px-X.svg.png"]
    big_svg = dict(svg, size=2_000_000)
    assert C.upload_urls(big_svg) == ["https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/X.svg/250px-X.svg.png"]
    png = {"mime": "image/png", "size": 900000, "url": "https://upload.wikimedia.org/wikipedia/commons/c/cd/Y.png", "width": 2000}
    assert C.upload_urls(png) == ["https://upload.wikimedia.org/wikipedia/commons/thumb/c/cd/Y.png/250px-Y.png"]
    small = dict(png, width=200, size=20000)
    assert C.upload_urls(small) == ["https://upload.wikimedia.org/wikipedia/commons/c/cd/Y.png"]
    assert C.upload_urls(dict(png, url="https://evil.example/Y.png")) == []


class FakeResp:
    def __init__(self, status, body=b"{}", headers=None):
        self.status_code, self.content, self.headers = status, body, headers or {}
        self.text, self.url = body.decode(errors="replace"), "https://x"


def test_retry_after_and_cache():
    calls, sleeps = [], []
    seq = [FakeResp(429, b"too many", {"Retry-After": "7"}), FakeResp(200, b'{"error":{"code":"maxlag"}}', {"Retry-After": "3"}),
           FakeResp(200, b'{"ok":1}', {"Content-Type": "application/json"})]
    orig_get, orig_sleep, orig_cache, orig_gap = C.requests.get, C.time.sleep, C.WM_CACHE, C.REQUEST_GAP
    with tempfile.TemporaryDirectory() as d:
        try:
            C.WM_CACHE = Path(d)
            C.REQUEST_GAP = 0
            C.requests.get = lambda url, params=None, headers=None, timeout=None: (calls.append(headers), seq.pop(0))[1]
            C.time.sleep = lambda s: sleeps.append(s)
            st, body, _ = C.http_get("https://commons.wikimedia.org/w/api.php", {"a": 1})
            assert st == 200 and json.loads(body) == {"ok": 1}
            assert sleeps[0] == 7 and len(calls) == 3, sleeps
            assert all(h["User-Agent"] == C.UA for h in calls)
            # The contact comes only from the environment, never from the source file.
            assert "@" not in C.UA or C._CONTACT and C._CONTACT in C.UA
            src = (Path(C.__file__)).read_text()
            assert not re.search(r"[\w.+-]+@[\w-]+\.[\w.]+", src), "no address committed in logos_commons.py"
            st2, body2, _ = C.http_get("https://commons.wikimedia.org/w/api.php", {"a": 1})  # from the cache
            assert st2 == 200 and body2 == body and len(calls) == 3
        finally:
            C.requests.get, C.time.sleep, C.WM_CACHE, C.REQUEST_GAP = orig_get, orig_sleep, orig_cache, orig_gap


def test_proxy_refusal_stops():
    orig_get, orig_cache = C.requests.get, C.WM_CACHE
    with tempfile.TemporaryDirectory() as d:
        try:
            C.WM_CACHE = Path(d)

            def refuse(*a, **k):
                raise C.requests.exceptions.ProxyError("403 Forbidden")
            C.requests.get = refuse
            try:
                C.http_get("https://upload.wikimedia.org/x.png")
                assert False, "should stop"
            except C.ProxyBlocked as e:
                assert "upload.wikimedia.org" in str(e)
        finally:
            C.requests.get, C.WM_CACHE = orig_get, orig_cache


def test_robot_policy_refusal_stops():
    orig_get, orig_cache, orig_gap = C.requests.get, C.WM_CACHE, C.REQUEST_GAP
    with tempfile.TemporaryDirectory() as d:
        try:
            C.WM_CACHE, C.REQUEST_GAP = Path(d), 0
            body = b"<p>Error: 429, Your request does not comply with our robot policy, https://w.wiki/4wJS. Please contact</p>"
            C.requests.get = lambda *a, **k: FakeResp(429, body, {"Retry-After": "10"})
            try:
                C.http_get("https://upload.wikimedia.org/x.png")
                assert False, "should stop"
            except C.PolicyRefused as e:
                assert "upload.wikimedia.org" in str(e) and "robot policy" in str(e)
        finally:
            C.requests.get, C.WM_CACHE, C.REQUEST_GAP = orig_get, orig_cache, orig_gap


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
