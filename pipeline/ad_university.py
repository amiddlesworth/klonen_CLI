"""Athletic directors from the university's own (non-athletics) pages, for programs whose athletics staff directory
gave us no AD (the athletics site blocked us, or it lists none).

A university leadership page ("President's Cabinet", "University Leadership", "Senior Leadership Team") usually
lists the athletic director by name and title, because the AD reports to the president. This script looks only at
the university's main website (registry `school_url`, never the athletics host), with crawl.fetch: robots.txt for our
product token, one request per second per host, the disk cache. A host that answers 403/429, has an unreadable
robots.txt or asks us to back off is left alone for the rest of the run; a redirect to another host is not used.
A page is read only for directory-level facts: a person's name next to a title that is_ad_title accepts (the head of
athletics). No bios, no inference.

Candidates go to work/ad_university.json. They are only proposals: endowed titles ("J. Reid Parker Director of
Athletics") read like names, so every AD was checked by hand against the page and written to
pipeline/ad_university_reviewed.json (name and title exactly as the page prints them). `apply` re-checks each reviewed
entry against the cached page (name and title together on it; a press release from 2025 on) and writes the supported
ones into data/athletic_directors.json with source "university_page" or "university_press_release" and the page URL.

Pages are found two ways: a list of common leadership paths on the main host (`crawl`), or URLs found by a web
search restricted to the university's own domain (`urls <file>`, pipeline/ad_university_urls.json: the search only
names pages; every fact comes from the page itself, fetched here). Either way only the university's own domain is
fetched (other hosts of it, such as president.<domain>, included; never the athletics host).

Start years: pages from a university's own domain that announce an AD hire (its news site, a press release) or state
it on a leadership page ("was named the 23rd Director of Athletics at Marshall in July 2025") are fetched with `fetch`
(crawl.fetch; a host that blocks goes into work/ad_university_blocked.json and is never asked again) and reviewed by
hand into pipeline/ad_start_years.json: {programId, name as the page prints it, startYear, url, quote, kind, basis}.
`apply` re-checks each (start_year_supported: the quote is on the page, names the AD, the name is the directory AD's
name or a nickname of it, it says the job was taken; the year is in the quote, or with basis "published" it is the
hire release's own year, i.e. the year the hire was announced) and sets startYear, startYearSourceUrl,
startYearSource and startYearEvidence on the AD. ad_merge then dates the AD's current stint, which lets it infer
hired_by edges to head coaches whose first season came later.

Usage: python3 -I pipeline/ad_university.py crawl [--levels FBS,FCS] [--only id,...] [--cache-only]
       python3 -I pipeline/ad_university.py urls pipeline/ad_university_urls.json
       python3 -I pipeline/ad_university.py fetch URL ...   (single pages, e.g. start-year announcements)
       python3 -I pipeline/ad_university.py apply      (cache only)
       python3 -I pipeline/ad_university.py report
"""
from __future__ import annotations

import concurrent.futures as cf
import hashlib
import json
import re
import sys
from collections import Counter
from pathlib import Path
from urllib.parse import urlparse

from bs4 import BeautifulSoup

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))

import athletic_directors as A  # noqa: E402

OUT = A.WORK / "ad_university.json"
LEVELS = {"FBS": "NCAA D-I FBS", "FCS": "NCAA D-I FCS", "DII": "NCAA D-II", "DIII": "NCAA D-III", "NAIA": "NAIA",
          "JUCO": "NJCAA/JUCO"}

# Leadership pages on the university's main host, most common first. The first page that names an AD wins.
PATHS = [
    "/president/cabinet", "/president/leadership", "/president/presidents-cabinet", "/president/leadership-team",
    "/president/senior-leadership", "/president/about/cabinet", "/president/administration",
    "/office-of-the-president/cabinet", "/office-of-the-president/leadership", "/presidents-office/cabinet",
    "/about/leadership", "/about/university-leadership", "/about/administration", "/about/leadership-team",
    "/about/presidents-cabinet", "/leadership", "/leadership/cabinet", "/university-leadership", "/administration",
    "/cabinet",
]
STOP = {403, 429, "robots-unreachable", "host-backoff"}

_BLOCK_TAGS = ["p", "div", "span", "li", "h1", "h2", "h3", "h4", "h5", "h6", "td", "dd", "dt", "strong", "em", "a", "figcaption"]
_SPLIT_NAME_TITLE = re.compile(r"^(?P<name>[^,–—|:]{4,60}?)\s*(?:,|\s[–—-]\s|\|)\s*(?P<title>.{6,150})$")


def _text(el) -> str:
    return A._clean(el.get_text(" "))


# Words of a job title, never of a person's name: "Sam Sample Deputy" or "Vice President and" is not a name.
_TITLE_WORD = re.compile(r"\b(?:vice|president|director|deputy|associate|assistant|senior|executive|interim|acting|"
                         r"chancellor|provost|dean|chief|officer|athletics?|administrator|and|for|of)\b", re.I)


def _name_ok(n: str) -> bool:
    return A.plausible_name(n) and not _TITLE_WORD.search(n)


def _name_near(el) -> str | None:
    """The person a title element belongs to: the closest short text before it (or right after it) in the same card
    that reads as a name. Looks at the element's own siblings, then its parent's, up to three levels."""
    node = el
    for _ in range(3):
        sibs_before = [s for s in node.find_previous_siblings() if _text(s)][:2]
        sibs_after = [s for s in node.find_next_siblings() if _text(s)][:1]
        for s in sibs_before + sibs_after:
            t = _text(s)
            if len(t) <= 60 and _name_ok(t):
                return A.tidy_name(t)
            # a heading or link inside the sibling ("<div><h3>Name</h3></div>")
            for inner in s.find_all(["h2", "h3", "h4", "h5", "strong", "a", "b"], limit=3):
                ti = _text(inner)
                if len(ti) <= 60 and _name_ok(ti):
                    return A.tidy_name(ti)
        node = node.parent
        if node is None or len(_text(node)) > 600:
            break
    return None


_TITLE_START = re.compile(r"^(?:vice|senior|sr\.|executive|interim|acting|director|athletics?|dean|chief|AD|university|"
                          r"special|deputy|associate|assistant|the)\b", re.I)


def split_name_title(t: str) -> tuple[str, str] | None:
    """'Nina E. King Vice President and Director of Athletics' -> (name, title): a name of 2-5 words, then a title
    that is_ad_title accepts, starting with a capitalised word."""
    words = t.split()
    for i in range(2, min(5, len(words) - 1) + 1):
        name, title = " ".join(words[:i]), " ".join(words[i:])
        if _TITLE_START.match(title) and _name_ok(name) and A.is_ad_title(title) and not A.plausible_name(title):
            return A.tidy_name(name).rstrip(","), title
    return None


def _domain(host: str) -> str:
    """Registrable domain for a US university host: the last two labels ("president.osu.edu" -> "osu.edu")."""
    return ".".join(host.lower().split(":")[0].split(".")[-2:])


def extract_ads(html: str) -> list[dict]:
    """[{name, title, snippet}] for every head-of-athletics title on a page with a name beside it."""
    soup = BeautifulSoup(html, "html.parser")
    for t in soup(["script", "style", "noscript", "nav", "header", "footer", "form", "select", "button"]):
        t.decompose()
    out: list[dict] = []
    seen: set[tuple[str, str]] = set()
    for el in soup.find_all(_BLOCK_TAGS):
        t = _text(el)
        if not t or len(t) > 160:
            continue
        # skip a wrapper when a child holds the same text (the innermost element is read)
        if any(_text(c) == t for c in el.find_all(_BLOCK_TAGS)):
            continue
        name = title = None
        m = _SPLIT_NAME_TITLE.match(t)
        joined = split_name_title(t)
        if m and _name_ok(m.group("name")) and A.is_ad_title(m.group("title")):
            name, title = A.tidy_name(m.group("name")), A._clean(m.group("title"))
        elif m and A.is_ad_title(m.group("name")) and _name_ok(m.group("title")):
            # "Interim Director of Athletics – Mr. Trey Frazier": the title first
            name, title = A.tidy_name(m.group("title")), A._clean(m.group("name"))
        elif joined:
            name, title = joined
        elif A.is_ad_title(t) and not A.plausible_name(t):
            title = t
            name = _name_near(el)
        if name and title and (name.lower(), title.lower()) not in seen:
            seen.add((name.lower(), title.lower()))
            snippet = t
            node = el
            while node is not None and name.lower() not in snippet.lower():
                node = node.parent
                snippet = _text(node) if node is not None else snippet
            if name.lower() not in snippet.lower() or len(snippet) > 400:
                continue  # the name and the title must sit together in one small block (one person's card)
            out.append({"name": name, "title": title, "snippet": snippet})
    return out


_HIRE_VERB = r"(?i:(?:is\s+)?(?:named|selected|appointed|hired|introduced|tapped|announced)(?:\s+(?:as|to\s+lead))?)"
_PR_HEADLINE = re.compile(r"^(?P<name>[A-Z][\w.'’\- ]{3,45}?)\s+" + _HIRE_VERB + r"\b(?P<rest>.{0,120})$")
_PR_AD_PHRASE = re.compile(r"(?:(?:vice\s+president\s+(?:and|&)\s+)?director\s+of\s+(?:intercollegiate\s+)?athletics|"
                           r"athletics?\s+director|\bAD\b)", re.I)
_PR_NOT = re.compile(r"\b(?:interim|acting|associate|assistant|deputy|senior\s+associate|search|finalists?|candidates?)\b", re.I)
PRESS_RELEASE_MIN_YEAR = 2025


def press_release_year(url: str, html: str) -> int | None:
    """The release's year: the article's published-time meta tag, else a /YYYY/ in its URL."""
    m = re.search(r'<meta[^>]+(?:article:published_time|datePublished|pubdate)[^>]+content="(\d{4})', html, re.I) or \
        re.search(r'"datePublished"\s*:\s*"(\d{4})', html)
    if m:
        return int(m.group(1))
    m = re.search(r"/(20\d{2})/", url)
    return int(m.group(1)) if m else None


def release_year(entry: dict, url: str, html: str) -> int | None:
    """A reviewed release's year: press_release_year, else the date line the page prints (entry["published"], e.g.
    "Fri, July 24, 2026", for a release without a date tag), when that line is on the page."""
    y = press_release_year(url, html)
    if y is None and entry.get("published"):
        d = A._clean(entry["published"]).casefold()
        m = re.search(r"\b(20\d{2})\b", d)
        if m and d in page_text(html):
            y = int(m.group(1))
    return y


def extract_press_release(html: str, url: str) -> list[dict]:
    """An official release announcing an AD hire: its headline names the person and the AD job ("Jordan Skolnick
    Named Director of Athletics and Campus Recreation", "Dan Bartholomae introduced as Michigan State's 22nd athletic
    director"). Only releases from PRESS_RELEASE_MIN_YEAR on (older hires may have moved on); never interim or
    deputy roles, searches or finalists. The title kept is the AD phrase as the headline words it."""
    soup = BeautifulSoup(html, "html.parser")
    heads = [_text(h) for h in soup.find_all("h1")][:3]
    if soup.title:
        heads.append(_text(soup.title).split(" | ")[0].split(" - ")[0])
    year = press_release_year(url, html)
    if year is None or year < PRESS_RELEASE_MIN_YEAR:
        return []
    for h in heads:
        m = _PR_HEADLINE.match(h)
        if not m or _PR_NOT.search(h):
            continue
        ad = _PR_AD_PHRASE.search(m.group("rest"))
        name = A.tidy_name(m.group("name"))
        if ad and _name_ok(name):
            title = ad.group(0)
            title = "Athletic director" if title.upper() == "AD" else title[0].upper() + title[1:]
            return [{"name": name, "title": title, "snippet": h, "kind": "press_release", "year": year}]
    return []


def fetch_on_domain(url: str, crawl, school_host: str, athletics_host: str) -> tuple:
    """crawl.fetch, keeping to the university's own domain: a redirect to another host of the same domain is fetched
    again by its final URL (so that host's robots.txt and rate are honoured); any other redirect is not used."""
    status, final, html = crawl.fetch(url)
    if status != 200:
        return status, final, html
    fhost = urlparse(final).netloc.lower().split(":")[0]
    if fhost == athletics_host or fhost.removeprefix("www.") == athletics_host.removeprefix("www."):
        return "redirected_to_athletics_site", final, ""
    if _domain(fhost) != _domain(school_host):
        return f"redirected_off_domain:{fhost}", final, ""
    if fhost != urlparse(url).netloc.lower().split(":")[0]:
        final = final.replace(":443", "")
        status, final2, html = crawl.fetch(final)
        if status == 200 and urlparse(final2).netloc.lower().split(":")[0] != urlparse(final).netloc.lower().split(":")[0]:
            return "redirect_loop", final2, ""
        return status, final2, html
    return status, final, html


def athletics_section(p: dict) -> tuple[str, str]:
    """(host, path prefix) of the program's athletics site. A site on its own host ("gomocs.com") has the prefix "";
    athletics kept under a path of the university's main site ("wofford.edu/athletics") has that path, so the rest of
    the main site (its leadership pages, its news) can still be read while the athletics section never is."""
    u = urlparse(p.get("athletics_url") or "")
    host = u.netloc.lower().split(":")[0]
    school_host = urlparse(p.get("school_url") or "").netloc.lower().split(":")[0]
    path = u.path.rstrip("/").lower()
    return host, (path if host.removeprefix("www.") == school_host.removeprefix("www.") else "")


def in_athletics_section(url: str, section: tuple[str, str]) -> bool:
    host, prefix = section
    u = urlparse(url)
    if u.netloc.lower().split(":")[0].removeprefix("www.") != host.removeprefix("www."):
        return False
    path = u.path.lower()
    return not prefix or path == prefix or path.startswith(prefix + "/")


BLOCK_LOG = A.WORK / "ad_university_blocked.json"  # {host: status} from `fetch` runs


def _host(url: str) -> str:
    return urlparse(url).netloc.lower().split(":")[0]


def blocked_hosts(rows: list[dict], log: dict | None = None) -> set[str]:
    """Hosts that answered 403/429, had an unreadable robots.txt or asked us to back off in any earlier run (the
    'tried' log in work/ad_university.json, and the block log of `fetch` runs). They are not asked again."""
    log = log if log is not None else A._load(BLOCK_LOG, {})
    return {_host(t["url"]) for r in rows for t in r.get("tried") or [] if t.get("status") in STOP} | set(log)


def fetch_pages(urls: list[str], crawl, blocked: set[str], log: dict) -> list[tuple]:
    """Fetch single pages (start-year announcements) politely, skipping blocked hosts and recording new blocks in
    `log` (host -> status) so that no later run asks them again. Returns (url, status) pairs."""
    out = []
    for u in urls:
        h = _host(u)
        if h in blocked and not is_cached(u, crawl):
            out.append((u, "host_blocked_earlier"))
            continue
        status, _final, _html = crawl.fetch(u)
        if status in STOP or status == "robots-disallowed":
            if status in STOP:
                blocked.add(h)
                log[h] = status
        out.append((u, status))
    return out


def is_cached(url: str, crawl) -> bool:
    return (crawl.CACHE / f"{hashlib.sha1(url.encode()).hexdigest()}.json").exists()


def crawl_one(p: dict, crawl, urls: list | None = None, blocked: set[str] | None = None) -> dict:
    row = {"programId": p["id"], "program": p["short_name"], "level": p["division"], "schoolUrl": p.get("school_url"),
           "status": None, "tried": [], "candidates": [], "pageUrl": None}
    base = (p.get("school_url") or "").rstrip("/")
    if not base:
        row["status"] = "no_school_url"
        return row
    host = urlparse(base).netloc.lower()
    section = athletics_section(p)
    athletics_host = section[0] if not section[1] else ""
    if in_athletics_section(base + "/", section) and section[1] == "":
        row["status"] = "school_url_is_athletics_site"
        return row
    stopped: set[str] = set(blocked or ())
    domains = {_domain(host)}
    for entry in (urls if urls is not None else [base + path for path in PATHS]):
        url, kind = (entry["url"], entry.get("kind", "page")) if isinstance(entry, dict) else (entry, "page")
        uhost = urlparse(url).netloc.lower().split(":")[0]
        if _domain(uhost) not in domains:
            # the university's own home page may send us to its current domain (iub.edu -> iu.edu)
            st, fin, _ = crawl.fetch(base + "/")
            if st == 200 and not in_athletics_section(fin, section):
                domains.add(_domain(urlparse(fin).netloc))
        if _domain(uhost) not in domains or in_athletics_section(url, section):
            row["tried"].append({"url": url, "status": "not_university_domain"})
            continue
        if uhost in stopped and not (blocked and uhost in blocked and is_cached(url, crawl)):
            if blocked and uhost in blocked:  # a page read before the host blocked us stays readable from the cache
                row["tried"].append({"url": url, "status": "host_blocked_earlier"})
            continue
        status, final, html = fetch_on_domain(url, crawl, uhost, athletics_host)
        if status == 200 and in_athletics_section(final, section):
            status, html = "redirected_to_athletics_site", ""
        row["tried"].append({"url": url, "status": status})
        if status in STOP:
            stopped.add(uhost)
            if urls is None:
                row["status"] = f"blocked:{status}"
                return row
            continue
        if status != 200:
            continue
        cands = extract_press_release(html, final) if kind == "press_release" else extract_ads(html)
        if cands:
            row["candidates"], row["pageUrl"] = cands, final
            row["status"] = "found"
            return row
    asked = {urlparse(t["url"]).netloc.lower().split(":")[0] for t in row["tried"]}
    row["status"] = "blocked:" + str(row["tried"][-1]["status"]) if asked and asked <= stopped else "none_found"
    return row


def crawl_all(levels: set[str], only: set[str] | None, url_map: dict[str, list[str]] | None = None) -> list[dict]:
    import crawl
    registry = json.loads((A.WORK / "registry.json").read_text())
    have = {r["programId"] for r in A._load(A.OUT, []) if r["athleticDirectors"] and
            all(a.get("source") not in ("university_page", "university_press_release") for a in r["athleticDirectors"])}
    if url_map is not None:
        only = set(url_map) if not only else only & set(url_map)
    todo = [p for p in registry if (only and p["id"] in only) or
            (not only and p["division"] in levels and p["id"] not in have)]
    prior = {r["programId"]: r for r in A._load(OUT, [])}
    blocked = blocked_hosts(list(prior.values()))
    with cf.ThreadPoolExecutor(max_workers=24) as ex:
        for r in ex.map(lambda p: crawl_one(p, crawl, (url_map or {}).get(p["id"]), blocked), todo):
            prior[r["programId"]] = r
    rows = sorted(prior.values(), key=lambda r: (A.LEVEL_ORDER.index(r["level"]), r["program"]))
    OUT.write_text(json.dumps(rows, indent=1, ensure_ascii=False) + "\n")
    return rows


REVIEWED = ROOT / "ad_university_reviewed.json"
NEAR = 300  # the name and the title must sit within this many characters of each other on the page


def page_text(html: str) -> str:
    """The page's visible text, whitespace collapsed, soft hyphens dropped, case-folded (for checking only)."""
    soup = BeautifulSoup(html, "html.parser")
    for t in soup(["script", "style", "noscript"]):
        t.decompose()
    return re.sub(r"\s+", " ", soup.get_text(" ").replace("\xad", "")).casefold()


def supported(entry: dict, html: str, url: str) -> str | None:
    """None when the fetched page supports the reviewed entry (the name and the title, as written, close together;
    a press release also from PRESS_RELEASE_MIN_YEAR on), else the reason it does not."""
    txt = page_text(html)
    name, title = A._clean(entry["name"]).casefold(), A._clean(entry["title"]).casefold()
    ns = [m.start() for m in re.finditer(re.escape(name), txt)]
    ts = [m.start() for m in re.finditer(re.escape(title), txt)]
    if not ns:
        return "name not on the page"
    if not ts:
        return "title not on the page"
    if not any(abs(a - b) <= NEAR for a in ns for b in ts):
        return "name and title not together"
    if entry.get("kind") == "press_release":
        y = release_year(entry, url, html)
        if y is None or y < PRESS_RELEASE_MIN_YEAR:
            return f"press release from {y}"
    return None


def apply(reviewed: list[dict] | None = None, ad_rows: list[dict] | None = None, write: bool = True,
          start_years: list[dict] | None | bool = None) -> Counter:
    """Fold the reviewed university-page ADs (pipeline/ad_university_reviewed.json) into data/athletic_directors.json
    for programs whose athletics staff directory gave no AD. Each entry is checked against the cached page again
    (cache only, no network): an entry the page does not support is skipped and counted. Then the reviewed start
    years (pipeline/ad_start_years.json) are attached to the ADs they belong to (start_years=False skips that)."""
    import crawl
    crawl.CACHE_ONLY = True
    reviewed = reviewed if reviewed is not None else A._load(REVIEWED, [])
    ad_rows = ad_rows if ad_rows is not None else A._load(A.OUT, [])
    by_id = {r["programId"]: r for r in ad_rows}
    for r in ad_rows:  # rerun: drop what an earlier apply added
        if any(a.get("source") in ("university_page", "university_press_release") for a in r["athleticDirectors"]):
            r["athleticDirectors"] = []
            r.pop("universityPageUrl", None)
    stats: Counter = Counter()
    for e in reviewed:
        tgt = by_id.get(e["programId"])
        if tgt is None:
            stats["unknown_program"] += 1
            continue
        if tgt["athleticDirectors"]:
            stats["already_from_athletics_directory"] += 1
            continue
        status, final, html = crawl.fetch(e["url"])
        why = supported(e, html, final) if status == 200 else f"page not cached ({status})"
        if why:
            stats[f"not_supported:{why}"] += 1
            print(f"  skipped {e['programId']} {e['name']}: {why}", file=sys.stderr)
            continue
        src = "university_press_release" if e.get("kind") == "press_release" else "university_page"
        tgt["universityPageUrl"] = e["url"]
        tgt["athleticDirectors"] = [{"name": e["name"], "title": e["title"], "url": None, "section": None,
                                     "basis": "ad_title", "source": src, "sourceUrl": e["url"]}]
        stats[f"added:{tgt['level']}"] += 1
    if start_years is not False:
        stats.update(attach_start_years(ad_rows, start_years))
    if write:
        A.OUT.write_text(json.dumps(ad_rows, indent=1, ensure_ascii=False) + "\n")
    return stats


START_YEARS = ROOT / "ad_start_years.json"
# What a start-year quote must say: the AD was hired, named, appointed or began the job
_HIRE_WORD = re.compile(r"\b(?:nam(?:ed|es)|hire[sd]?|select(?:ed|s)|appoint(?:ed|s|ment)|assum(?:ed|es)|took over|taking over|"
                        r"beg(?:an|in|ins|inning)|join(?:ed|s)|start(?:ed|s)|effective|introduc(?:ed|es)|announc(?:ed|es)|welcomes?|becomes|since)\b")


def page_text_cased(html: str) -> str:
    soup = BeautifulSoup(html, "html.parser")
    for t in soup(["script", "style", "noscript"]):
        t.decompose()
    return re.sub(r"\s+", " ", soup.get_text(" ").replace("\xad", "")).strip()


def start_year_supported(entry: dict, ad_name: str, html: str, url: str) -> str | None:
    """None when the page supports the reviewed start year, else the reason it does not. The quote must be on the
    page, name the AD (the name as the page prints it, which must be the directory's AD: the same name or a nickname
    of it) and say the job was taken ("named", "appointed", "began", ...). The year must be in the quote (basis
    "stated"), or, for the university's release announcing the hire (basis "published"), be the release's own year."""
    import identity as I
    txt, quote = page_text(html), A._clean(entry["quote"]).casefold()
    name = A._clean(entry["name"])
    if quote not in txt:
        return "quote not on the page"
    if I.name_kind(I.parse(name), I.parse(ad_name)) not in ("exact", "nickname"):
        return f"page name {name!r} is not the AD {ad_name!r}"
    if name.casefold() not in txt:
        return "name not on the page"
    if I.parse(name).last not in quote and name.split()[-1].casefold() not in quote:
        return "quote does not name the AD"
    if not _HIRE_WORD.search(quote):
        return "quote does not say the job was taken"
    y = int(entry["startYear"])
    if entry.get("basis") == "published":
        if release_year(entry, url, html) != y:
            return f"release not published in {y}"
    elif str(y) not in quote:
        return f"{y} not in the quote"
    return None


def _cased_quote(html: str, quote: str) -> str:
    """The quote as the page prints it (case kept), for the evidence shown on the site."""
    cased = page_text_cased(html)
    i = cased.casefold().find(quote.casefold())
    return cased[i:i + len(quote)] if i >= 0 and len(cased) == len(cased.casefold()) else quote


def attach_start_years(ad_rows: list[dict], entries: list[dict] | None = None) -> Counter:
    """Start years of current ADs from the university's own announcement of the hire or a dated statement on its
    leadership page (pipeline/ad_start_years.json, reviewed by hand). Each entry is checked against the cached page
    again; a supported one sets startYear, startYearSourceUrl, startYearSource and startYearEvidence on the AD."""
    import crawl
    crawl.CACHE_ONLY = True
    entries = entries if entries is not None else A._load(START_YEARS, [])
    by_id = {r["programId"]: r for r in ad_rows}
    for r in ad_rows:
        for a in r["athleticDirectors"]:
            for k in ("startYear", "startYearSourceUrl", "startYearSource", "startYearEvidence"):
                a.pop(k, None)
    stats: Counter = Counter()
    for e in entries:
        r = by_id.get(e["programId"])
        ads = r["athleticDirectors"] if r else []
        status, final, html = crawl.fetch(e["url"])
        if status != 200:
            stats["page_not_cached"] += 1
            continue
        why = "no current AD"
        for a in ads:
            why = start_year_supported(e, a["name"], html, final)
            if why is None:
                a["startYear"] = int(e["startYear"])
                a["startYearSourceUrl"] = e["url"]
                a["startYearSource"] = "university_page" if e.get("kind") == "page" else "university_press_release"
                a["startYearEvidence"] = _cased_quote(html, A._clean(e["quote"]))
                stats[f"start_year:{r['level']}"] += 1
                break
        if why:
            stats[f"not_supported:{why.split(chr(39))[0].strip()}"] += 1
            print(f"  start year skipped {e['programId']} {e['name']}: {why}", file=sys.stderr)
    return stats


def report(rows: list[dict]) -> None:
    by = Counter((r["level"], r["status"].split(":")[0] if r["status"] else None) for r in rows)
    for (lv, st), n in sorted(by.items(), key=lambda x: (A.LEVEL_ORDER.index(x[0][0]), str(x[0][1]))):
        print(f"{lv:<14} {st:<30} {n}")
    for r in rows:
        if r["status"] == "found":
            print(f"  {r['program']:<22} {'; '.join(c['name'] + ' | ' + c['title'] for c in r['candidates'])}  <{r['pageUrl']}>")


if __name__ == "__main__":
    args = sys.argv[1:]
    cmd = args[0] if args else "report"
    if "--cache-only" in args:
        import crawl as _c
        _c.CACHE_ONLY = True
    levels = {LEVELS[x] for x in args[args.index("--levels") + 1].split(",")} if "--levels" in args else {LEVELS["FBS"], LEVELS["FCS"]}
    only = set(args[args.index("--only") + 1].split(",")) if "--only" in args else None
    if cmd == "crawl":
        report(crawl_all(levels, only))
    elif cmd == "urls":  # pages found by searching the university's own domain: {programId: [url, ...]}
        report(crawl_all(levels, only, json.loads(Path(args[1]).read_text())))
    elif cmd == "apply":
        print(dict(apply()))
    elif cmd == "fetch":  # single pages (start-year announcements): python3 -I pipeline/ad_university.py fetch URL ...
        import crawl as _c
        log = A._load(BLOCK_LOG, {})
        for u, st in fetch_pages(args[1:], _c, blocked_hosts(A._load(OUT, []), log), log):
            print(st, u)
        BLOCK_LOG.write_text(json.dumps(log, indent=1, sort_keys=True) + "\n")
    else:
        report(A._load(OUT, []))
