"""Athletic directors (and football sport administrators) at the 883 registry programs.

Athletic directors hire head coaches and approve assistant hires, so the network needs them.

Sources, best first (docs/STATUS.md has the per-source decisions):
  1. Official member directories. NCAA (web3.ncaa.org): every request, robots.txt included, answers
     403 Access Denied to our crawler, so it is skipped. NAIA (naia.org): answers 429 rate limited to
     every request from this machine; crawl.fetch honours Retry-After and leaves the host alone. NJCAA
     (njcaa.org): the member directory is rendered in the browser from a third-party GraphQL API (an
     AWS AppSync host with a key embedded in the page); we do not call undocumented third-party APIs,
     so it is skipped. CCCAA (cccaasports.org): CloudFront 403 for every request, skipped.
  2. Each school's own athletics staff directory (SIDEARM and WMT /staff-directory, older /staff.aspx,
     PrestoSports /information/directory/index). Fetched with crawl.fetch: robots.txt for our product
     token, one request per second per host, disk cache. A program whose site refused our football
     staff crawl (HTTP 403 in work/staff.json) is left alone: we do not knock on another page of a
     site that has blocked us, and never use mirrors, archives, CDNs or other user agents.
  3. Public payroll rows (data/salary_observations.json): corroboration only, never a source on their
     own.

What is stored (data/athletic_directors.json, one row per registry program):
  status, the directory URL, and for each athletic director: the name and the title exactly as the
  directory publishes it, the official bio URL when the directory links one, and payroll rows that
  corroborate it. Football sport administrators are recorded only when a page states it: a directory
  title naming football ("Senior Associate AD/Football Administrator") or a staff bio saying the person
  is the sport administrator for football. Emails and phone numbers are never stored.

Bios (phase 2): the official staff-directory bio of every athletic director (and football sport
administrator) is fetched into work/ad_bios/ with an index work/ad_bios_index.json in the coach bio
format, so `bundle.py --ad` and the extract workflow (args.admin) work on them unchanged.

merge (run by resolve.py after it writes data/): folds the directory rows and any AD career extracts
(pipeline/extracts_ad/*.json, the coach extract format) into people.json, tenures.json and
tree_edges.json. See merge() for the identity and edge rules.

Usage: python3 -I pipeline/athletic_directors.py crawl [--cache-only] [--only <program_id,...>]
       python3 -I pipeline/athletic_directors.py bios [--cache-only]
       python3 -I pipeline/athletic_directors.py merge [--data <dir>]
       python3 -I pipeline/athletic_directors.py report
"""
from __future__ import annotations

import concurrent.futures as cf
import hashlib
import json
import re
import sys
from collections import Counter, defaultdict
from pathlib import Path
from urllib.parse import urljoin, urlparse

from bs4 import BeautifulSoup

ROOT = Path(__file__).resolve().parent
WORK = ROOT / "work"
DATA = ROOT.parent / "data"
OUT = DATA / "athletic_directors.json"
AD_BIOS = WORK / "ad_bios"
AD_BIOS_INDEX = WORK / "ad_bios_index.json"
AD_EXTRACTS = ROOT / "extracts_ad"

sys.path.insert(0, str(ROOT))

LEVEL_ORDER = ["NCAA D-I FBS", "NCAA D-I FCS", "NCAA D-II", "NCAA D-III", "NAIA", "NJCAA/JUCO"]

# Paths tried in order on the program's athletics host; the first page with a parsed staff list wins.
DIRECTORY_PATHS = [
    "/staff-directory",                     # SIDEARM, WMT
    "/staff.aspx",                          # older SIDEARM
    "/information/directory/index",         # PrestoSports
    "/information/staff_directory/index",   # PrestoSports
    "/staff-directory/index",
    "/sports/staff-directory",
]

SKIPPED_DIRECTORIES = {
    "ncaa": {"url": "https://web3.ncaa.org/directory/", "why": "403 Access Denied for every request, robots.txt included"},
    "naia": {"url": "https://www.naia.org/explore/schools", "why": "429 Too Many Requests for every request from this machine"},
    "njcaa": {"url": "https://www.njcaa.org/member_colleges/directory/members",
              "why": "rendered in the browser from a third-party GraphQL API with an embedded key; not called"},
    "cccaa": {"url": "https://www.cccaasports.org/", "why": "CloudFront 403 for every request, robots.txt included"},
}

# ------------------------------------------------------------------ titles
_AD_CORE = (r"(?:(?:director|dean|vice\s+president|vice\s+chancellor)\s+(?:of|for)\s+(?:intercollegiate\s+)?athletics\b"
            r"|athletics?\s+director\b|\bdir(?:ector)?\.?\s+(?:of\s+)?athletics\b|\bAD\b|chief\s+athletics?\s+officer\b)")
_AD_RE = re.compile(_AD_CORE, re.I)
# What may follow the AD phrase: nothing, punctuation, "and ..."/"& ..." (split off below), "at <school>", or a
# sport-administration note. Any other word makes it another job: "Director of Athletics Communications",
# "Director of Athletics Photography", "Athletics Director Emeritus", "Director of Athletics Mental Health".
# "Interim Executive Athletic Director, Development": a function after a comma makes it that department's director
_AD_AFTER_FUNCTION = re.compile(r"^\s*[,\-–:]\s*(?:development|communications?|operations|compliance|external|internal|business|"
                                r"marketing|facilities|events?|revenue|finance|advancement|ticketing|media|fundraising)\b", re.I)
# "Henry B. and Patricia B. Tippie Director of Athletics Chair": an endowed chair's name ends with "Chair"
_AD_AFTER_OK = re.compile(r"^(?:\s*$|\s*[/&,;(|:•\-–]|\s+(?:and|at|&)\b|\s+sports?\s+admin|\s+chair\s*$)", re.I)
# modifiers that make it a lower or support job when they come before the AD phrase
_SUB_RE = re.compile(r"\b(?:assistant|asst\.?|associate|assoc\.?|deputy|senior\s+associate|sr\.?\s+associate|executive\s+associate|"
                     r"executive\s+assistant|administrative\s+assistant|admin\.?\s+assistant|special\s+assistant|assistant\s+to|"
                     r"secretary|coordinator\s+to|office\s+manager|associate\s+to|vice\s+director|intern|graduate|student|"
                     r"aide|chief\s+of\s+staff|liaison|faculty|adaptive|esports|e-sports|club|intramural|youth|emeritus|former)\b", re.I)


_VP_ATHLETICS = re.compile(r"^(?:(?:interim|acting)\s+)?(?:senior\s+)?(?:vice\s+president|vice\s+chancellor|vp)\s*(?:/|,|-|–|of|for)?\s*"
                           r"(?:intercollegiate\s+)?athletics?(?:\s*(?:&|and)\s*recreation)?$", re.I)


# the inverted directory form "Director, Athletics", "Director, Intercollegiate Athletics", "Vice President, Athletic
# Programs/Director, Intercollegiate Athletics" (nothing may follow: "Director, Athletics Communications" is another job)
_DIRECTOR_COMMA_ATHLETICS = re.compile(r"(?:^|/\s*)(?:(?:interim|acting)\s+)?director,\s+(?:intercollegiate\s+)?athletics\s*$", re.I)
_DIRECTOR_AND_CHAIR = re.compile(r"\bdirector\s+and\s+chair\s+of\s+(?:intercollegiate\s+)?athletics\s*$", re.I)


def is_ad_title(title: str | None) -> bool:
    """True when the title names the head of athletics: "Director of Athletics", "Vice President and Director of
    Intercollegiate Athletics", "Athletic Director/Head Men's Basketball Coach", "Interim Director of Athletics".
    Deputy, associate, assistant and support titles are not ("Executive Assistant to the Athletic Director")."""
    t = re.sub(r"\s+", " ", (title or "")).strip()
    if not t or re.match(r"^(?:(?:executive|special|administrative|admin\.?)\s+)?(?:assistant|asst\.?|secretary|coordinator)\s+to\b", t, re.I):
        return False
    if re.match(r"^(?:executive|special|administrative|admin\.?)\s+assistant\b", t, re.I) or re.search(r"\bemeritus\b", t, re.I):
        return False
    # "Vice President Athletics & Recreation", "Vice President/Intercollegiate Athletics" (the split below would cut it)
    if _VP_ATHLETICS.match(t):
        return True
    if _DIRECTOR_COMMA_ATHLETICS.search(t) and not _SUB_RE.search(t.split("/")[-1]):
        return True
    # a named (endowed) directorship: "Jaquish & Kenninger Director and Chair of Athletics" (the split below would cut it)
    m = _DIRECTOR_AND_CHAIR.search(t)
    if m and not _SUB_RE.search(t[:m.start()]) and not re.search(r"\b(?:to|for|of)\s+(?:the\s+)?$", t[:m.start()], re.I):
        return True
    t = re.sub(r"\s+", " ", re.sub(r"\([^()]*\)|\[[^\[\]]*\]", " ", t)).strip()  # a parenthetical lists sports or contacts
    for part in re.split(r"\s*(?:/|;|\||&|\band\b|,\s*(?=head|(?:interim\s+|acting\s+)?(?:director|dean|vice|athletics?\s+director|chief))|\s[-–]\s)\s*", t, flags=re.I):
        m = _AD_RE.search(part)
        if not m:
            continue
        after = part[m.end():]
        if not _AD_AFTER_OK.match(after) or _AD_AFTER_FUNCTION.match(after):
            continue
        before = part[:m.start()]
        if re.search(r"\boffice\s+of\s+(?:the\s+)?$", before, re.I):
            continue  # "Special Projects Coordinator (Office of the Athletic Director)"
        if _SUB_RE.search(before) or re.search(r"\bto\s+(?:the\s+)?$", before, re.I):
            continue
        if re.search(r"\b(?:to|for)\s+the\s*$", before, re.I):
            continue
        # "AD" alone needs to be the whole title or next to a vice-president style title
        if m.group(0).upper() == "AD" and not re.fullmatch(r"(?:(?:interim|acting)\s+)?AD|.*\b(?:vice president|vp|vice chancellor)\b.*", part, re.I):
            continue
        return True
    return False


_DEPUTY_RE = re.compile(r"\b(?:deputy|senior\s+associate|sr\.?\s+assoc(?:iate)?\.?|executive\s+(?:senior\s+)?associate|"
                        r"associate|assoc\.?|assistant|asst\.?)\s+(?:athletics?\s+director|director\s+of\s+athletics|AD|athletic\s+dir\.?)\b", re.I)
# a title that says the person administers football: "Football Sport Administrator", "Sport Admin: Football, MBB",
# "Sport Administrator for Football and Baseball", "(Sport AD: M. Basketball, Football)", "Sport Supervisor for Football"
_FB = r"(?:football|FB)"
_FB_ADMIN_RE = re.compile(r"\b(?:football\s+sport\s+(?:administrator|admin|supervisor)|"
                          r"sports?\s+(?:administrator|admin|AD|supervisor|supervision|oversight)s?\b[^.;\n()]{0,70}?\b" + _FB + r"\b|"
                          r"(?:sport\s+)?(?:administrator|liaison|supervisor)\s+(?:for|of|to)\s+football)", re.I)
# a function in the title's head that makes a trailing sport list the sports the person *serves* (media contact,
# athletic trainer, equipment, tickets), not the sports the person oversees
_SERVICE_HEAD = re.compile(r"\b(?:communications?|media|public\s+relations|PR|sports?\s+information|SID|broadcast|"
                           r"sports?\s+medicine|athletic\s+(?:trainer|training|health)|trainer|health|wellness|nutrition|"
                           r"performance|strength|equipment|apparel|ticket(?:ing|s)?|event|events|facilit(?:y|ies)|game\s+day|"
                           r"fan|marketing|creative|video|photo|graphic|digital|compliance|academic|operations)\b", re.I)
_SPORT_LIST = re.compile(r"\(([^()]*\b" + _FB + r"\b[^()]*)\)\s*$", re.I)


def oversees_football_in_list(title: str | None) -> bool:
    """A senior administrator's title ending in the sports the person oversees, football among them, as SIDEARM
    directories list them: "Director of Athletics & Recreation (Football, M/W Basketball)", "Deputy AD, Revenue
    Generation (Football, Golf)". Only for the AD and deputy / senior associate titles, and not when the head names a
    service job (communications, sports medicine, equipment, tickets), whose list is the sports the person serves."""
    t = re.sub(r"\s+", " ", title or "").strip()
    m = _SPORT_LIST.search(t)
    if not m or re.search(r"\b(?:contact|credentials?)\b", m.group(1), re.I):
        return False
    head = t[:m.start()]
    if is_ad_title(head):
        return True
    return admin_rank(head) >= 3 and not _SERVICE_HEAD.search(head)


def football_admin_title(title: str | None) -> bool:
    """A directory title that itself names the person as football's sport administrator: "Senior Associate AD /
    Football Sport Administrator", "Deputy AD (Football)", "Sport Administrator for Football and Baseball", a
    deputy's sport list with football in it. A football operations, coaching, communications or sports medicine
    title is not, nor a bare "Football Administrator" (a football staff job)."""
    t = re.sub(r"\s+", " ", title or "").strip()
    if not t or not re.search(r"\b" + _FB + r"\b", t, re.I) or is_ad_title(t):
        return False
    if re.search(r"\bcoach\b", t, re.I):
        return False
    if _FB_ADMIN_RE.search(t):
        return True
    if oversees_football_in_list(t):
        return True
    # "Deputy AD - Football" / "Senior Associate AD (Football)": a senior AD-family title whose remainder is just football
    m = _DEPUTY_RE.search(t)
    if m and admin_rank(t) >= 2:
        rest = re.sub(r"[()\-–:,/|]", " ", t[m.end():]).strip().lower()
        rest = re.sub(r"\b(?:sport|sports|administration|administrator|oversight|and|&)\b", " ", rest)
        if re.sub(r"\s+", " ", rest).strip() == "football":
            return True
    return False


_BIO_FB_ADMIN = [
    re.compile(r"\b(?:serves?|serving|is)\s+as\s+(?:the\s+)?(?:primary\s+)?sport\s+(?:administrator|supervisor)\s+(?:for|of|to)\s+(?:the\s+)?(?:[A-Z][\w.'&’]*\s+)?football\b", re.I),
    re.compile(r"\b(?:is|as)\s+(?:the\s+)?(?:primary\s+)?sport\s+(?:administrator|supervisor)\s+(?:for|of|to)\s+(?:the\s+)?(?:[A-Z][\w.'&’]*\s+)?football\b", re.I),
    re.compile(r"\bfootball(?:'s|’s)?\s+sport\s+(?:administrator|supervisor)\b", re.I),
    re.compile(r"\bsports?\s+(?:supervised|oversight|supervision|administered|administration)\s*:\s*[^\n]{0,80}\bfootball\b", re.I),
]
# a sentence about another time or another job: "previously served as", "In that role, she served", "Prior to joining"
_BIO_NOT_NOW = re.compile(r"\b(?:served|worked|acted|was|were|provided|oversaw|managed|handled|held|spent|previously|prior|before|formerly|former|while\s+at|secondary|"
                          r"until|from\s+(?:19|20)\d{2})\b", re.I)


def bio_states_football_admin(text: str, person: str = "") -> str | None:
    """The sentence of the person's own staff bio that states the person is now football's sport administrator, or
    None. Only explicit present-tense wording counts ("serves as the sport administrator for football", "Sport
    Oversight: Football"); a past role ("served as the sport administrator for football at Georgetown"), a secondary
    sport administrator, another person's sentence ("Short serves as ..." in someone else's bio) and "oversees the
    football budget" do not."""
    body = (text or "").split("\n---\n", 1)[-1]
    last = (person.split() or [""])[-1].lower()
    for sent in re.split(r"(?<=[.!?])\s+|\n+", body):
        if not any(rx.search(sent) for rx in _BIO_FB_ADMIN):
            continue
        if _BIO_NOT_NOW.search(sent):
            continue
        if last and last not in sent.lower() and not re.match(r"\s*(?:he|she|they|in\s+(?:addition|this|that|the)\b|additionally|also)", sent, re.I) \
                and not re.match(r"\s*sports?\s+(?:supervised|oversight|supervision)", sent, re.I):
            continue
        return re.sub(r"\s+", " ", sent).strip()[:300]
    return None


def admin_rank(title: str | None) -> int:
    """Rough seniority for administrative titles: 5 athletic director, 4 deputy / executive senior associate,
    3 senior associate, 2 associate, 1 assistant AD, 0 other."""
    t = title or ""
    if is_ad_title(t):
        return 5
    if re.search(r"\bdeputy\b|executive\s+senior\s+associate|\bCOO\b|chief\s+operating", t, re.I) and re.search(r"\b(?:AD|athletic|athletics)\b", t, re.I):
        return 4
    if re.search(r"\b(?:senior|sr\.?)\s+assoc", t, re.I):
        return 3
    if re.search(r"\b(?:executive\s+)?assoc(?:iate|\.)?\s+(?:AD|athletics?\s+director|director\s+of\s+athletics)", t, re.I):
        return 2
    if re.search(r"\b(?:assistant|asst\.?)\s+(?:AD|athletics?\s+director|director\s+of\s+athletics)", t, re.I):
        return 1
    return 0


# ------------------------------------------------------------------ directory parsing
_BIO_HREF = re.compile(r"/(?:staff-directory|staff|directory|information/directory/bios?|coaches)/[^/?#]+(?:/\d+)?/?$|/bios?/[^/?#]+", re.I)
_NAME_OK = re.compile(r"^[A-Z][A-Za-z.'’\- ]+(?:,? (?:Jr|Sr|II|III|IV)\.?)?$")
_NOT_PERSON = re.compile(r"\b(?:fax|office|main line|hotline|ticket|general|department|staff|email|phone|athletics|line|desk|center|"
                         r"room|hall|arena|stadium|complex|facility)\b", re.I)


def _clean(s: str | None) -> str:
    return re.sub(r"\s+", " ", (s or "").replace("\xa0", " ")).strip()


def plausible_name(name: str) -> bool:
    n = re.sub(r"^(?:dr|mr|mrs|ms|coach)\.?\s+", "", tidy_name(name), flags=re.I)
    if re.match(r"^(?:full\s+)?bio\b|^(?:view|read|more)\b", n, re.I) or re.search(r"\bfor\b", n, re.I):
        return False
    return bool(n) and 2 <= len(n.split()) <= 5 and len(n) <= 45 and bool(_NAME_OK.match(n)) and not _NOT_PERSON.search(n)


def tidy_name(name: str) -> str:
    """'Dr. Samantha  Santos' -> 'Samantha Santos' (titles of address are not part of the name); an alumni class year
    after the name is not part of it either ("Pete Bevacqua ʼ93" -> "Pete Bevacqua")."""
    n = re.sub(r"^(?:dr|mr|mrs|ms)\.?\s+", "", _clean(name), flags=re.I)
    return re.sub(r"\s+[’'ʼ‘`]\d{2}$", "", n)


def _header_cols(table) -> tuple[int | None, int | None]:
    head = None
    for tr in table.find_all("tr"):
        ths = tr.find_all("th")
        if len(ths) >= 2:
            head = [_clean(th.get_text(" ")) .lower() for th in ths]
            break
    if not head:
        return None, None
    name_i = next((i for i, h in enumerate(head) if re.match(r"^(name|staff member|staff|person)$", h)), None)
    title_i = next((i for i, h in enumerate(head) if re.match(r"^(title|position|job title|role)", h)), None)
    if name_i is None or title_i is None:
        # SIDEARM tables whose visible header labels are all "Staff Photo": the column ids still say what they hold
        ids = [(th.get("id") or "").lower() for th in ths]
        name_i = next((i for i, h in enumerate(ids) if h == "col-fullname"), name_i)
        title_i = next((i for i, h in enumerate(ids) if h == "col-staff_title"), title_i)
    return name_i, title_i


def parse_directory(html: str, base: str) -> list[dict]:
    """Staff entries [{name, title, url, section}] from an athletics staff directory page (no emails or phones)."""
    soup = BeautifulSoup(html, "html.parser")
    out: list[dict] = []
    seen: set[tuple[str, str]] = set()

    def add(name: str, title: str, href: str | None, section: str | None) -> None:
        name, title = tidy_name(name), _clean(title)
        if not plausible_name(name) or not title or len(title) > 200:
            return
        key = (name.lower(), title.lower())
        if key in seen:
            return
        seen.add(key)
        url = urljoin(base, href) if href and not href.startswith(("mailto:", "tel:", "#", "javascript:")) else None
        out.append({"name": name, "title": title, "url": url, "section": section})

    for table in soup.find_all("table"):
        name_i, title_i = _header_cols(table)
        if title_i is None:
            continue
        section = None
        for tr in table.find_all("tr"):
            cells = tr.find_all(["td", "th"])
            if tr.find_all("th") and len(cells) == len(tr.find_all("th")) and len(cells) > 1:
                continue  # header row
            if len(cells) == 1 or (cells and all(not _clean(c.get_text(" ")) for c in cells[1:])):
                txt = _clean(cells[0].get_text(" ")) if cells else ""
                if txt and len(txt) < 80 and not tr.find("a", href=_BIO_HREF):
                    section = txt
                continue
            if title_i >= len(cells):
                continue
            ncell = cells[name_i if name_i is not None and name_i < len(cells) else 0]
            tcell = cells[title_i]
            # rows that carry a photo cell the header has no column for (WMT): the cells' own classes say what they hold
            by_cls = {k: next((c for c in cells if any(re.search(pat, x) for x in (c.get("class") or []))), None)
                      for k, pat in (("name", r"__name$"), ("title", r"__(?:position|title)$"))}
            if by_cls["name"] is not None and by_cls["title"] is not None:
                ncell, tcell = by_cls["name"], by_cls["title"]
            a = ncell.find("a", href=True)
            name = _clean(a.get_text(" ")) if a and _clean(a.get_text(" ")) else _clean(ncell.get_text(" "))
            add(name, tcell.get_text(" "), a["href"] if a else None, section)
    if out:
        return out
    # Card layouts (SIDEARM "s-person-card", PrestoSports lists): a bio link whose text is the name, the title in
    # the closest block that holds a title-like element.
    for a in soup.find_all("a", href=_BIO_HREF):
        name = _clean(a.get_text(" "))
        if not plausible_name(name):
            continue
        box = a
        title = None
        for _ in range(5):
            box = box.parent
            if box is None:
                break
            el = box.select_one('[class*="title"]:not(a), [class*="position"], [class*="Title"]')
            if el and _clean(el.get_text(" ")) and _clean(el.get_text(" ")) != name:
                title = el.get_text(" ")
                break
        if title:
            add(name, title, a["href"], None)
    return out


# ------------------------------------------------------------------ crawl
def _load(path: Path, default):
    return json.loads(path.read_text()) if path.exists() else default


def blocked_programs() -> dict[str, str]:
    """Programs whose athletics site refused our football staff crawl: left alone here too."""
    rows = _load(WORK / "staff.json", [])
    return {r["program_id"]: str(r["status"]) for r in rows if str(r["status"]) in ("403",)}


_HEAD_OF_ATHLETICS = re.compile(r"^(?:(?:interim|acting)\s+)?(?:senior\s+)?(?:vice\s+president|vice\s+chancellor|dean|executive\s+director)\b"
                                r"[^/|;]*\b(?:and|&)\s+(?:intercollegiate\s+)?athletics\s*$", re.I)


def is_head_of_athletics_title(title: str | None) -> bool:
    """A combined portfolio that puts the person over athletics, used only when a page lists no AD title:
    "Vice President for Student Life & Athletics"."""
    t = _clean(title)
    return bool(_HEAD_OF_ATHLETICS.match(t)) and not _SUB_RE.search(t.split(" for ")[0] if " for " in t else t)


def pick_ads(entries: list[dict]) -> list[dict]:
    """The athletic director(s) on one directory page. Usually one; a page listing two different people with an
    AD title (co-directors, or an interim beside a named successor) keeps both. With no AD title on the page, a
    single vice president or dean whose title ends in "... and Athletics" is taken (basis recorded)."""
    ads, names = [], set()
    for e in entries:
        if is_ad_title(e["title"]) and e["name"].lower() not in names:
            names.add(e["name"].lower())
            ads.append(dict(e, basis="ad_title"))
    if not ads:
        heads = {e["name"].lower(): e for e in entries if is_head_of_athletics_title(e["title"])}
        if len(heads) == 1:
            ads = [dict(next(iter(heads.values())), basis="head_of_athletics_title")]
    return ads


def classify_entries(row: dict, entries: list[dict]) -> None:
    """Fill a program row from the people on its directory page."""
    row["status"] = "ok"
    row["entries"] = len(entries)
    row["athleticDirectors"] = [dict(e, source="staff_directory") for e in pick_ads(entries)]
    row["footballAdministrators"] = [dict(e, statedBy="directory_title", evidence=e["title"])
                                     for e in entries if football_admin_title(e["title"])
                                     or (is_ad_title(e["title"]) and (_FB_ADMIN_RE.search(e["title"]) or oversees_football_in_list(e["title"])))]
    row["topAdministrators"] = [e for e in entries if 3 <= admin_rank(e["title"]) <= 4][:8]
    if not row["athleticDirectors"]:
        row["status"] = "no_ad_listed"


def reparse_cached(rows: list[dict]) -> list[dict]:
    """Re-read the directory pages already fetched (cache only, no network) with the current title rules, so a rule
    change doesn't need a new crawl. Rows whose page wasn't fetched keep their status."""
    import crawl
    crawl.CACHE_ONLY = True
    for row in rows:
        if row["status"] not in ("ok", "no_ad_listed", "no_directory_found"):
            continue
        for t in row["tried"]:
            if t["status"] != 200:
                continue
            status, final, html = crawl.fetch(t["url"])
            entries = parse_directory(html, final) if status == 200 else []
            if entries:
                row["directoryUrl"] = final
                classify_entries(row, entries)
                break
    obs = _load(DATA / "salary_observations.json", [])
    by_prog = defaultdict(list)
    for o in obs:
        if o.get("program_id"):
            by_prog[o["program_id"]].append(o)
    for row in rows:
        for a in row["athleticDirectors"]:
            a.pop("payroll", None)
    payroll_corroboration(rows, by_prog)
    OUT.write_text(json.dumps(rows, indent=1, ensure_ascii=False) + "\n")
    return rows


def crawl_one(p: dict, crawl) -> dict:
    row = {"programId": p["id"], "program": p["short_name"], "level": p["division"], "status": None, "directoryUrl": None,
           "tried": [], "athleticDirectors": [], "footballAdministrators": [], "topAdministrators": []}
    base = (p.get("athletics_url") or "").rstrip("/")
    if not base:
        row["status"] = "no_athletics_url"
        return row
    for path in DIRECTORY_PATHS:
        url = base + path
        status, final, html = crawl.fetch(url)
        row["tried"].append({"url": url, "status": status})
        if status in ("robots-unreachable", "host-backoff") or status in (403, 429):
            row["status"] = f"blocked:{status}"
            break
        if status != 200:
            continue
        entries = parse_directory(html, final)
        if not entries:
            continue
        row["directoryUrl"] = final
        classify_entries(row, entries)
        break
    else:
        last = row["tried"][-1]["status"] if row["tried"] else None
        row["status"] = "robots-disallowed" if last == "robots-disallowed" else "no_directory_found"
    return row


def payroll_corroboration(rows: list[dict], obs_by_prog: dict[str, list[dict]]) -> None:
    """Attach public payroll rows naming the AD at the same employer with an AD-type payroll title."""
    import identity as I
    for r in rows:
        for ad in r["athleticDirectors"]:
            n = I.parse(ad["name"])
            hits = []
            for o in obs_by_prog.get(r["programId"], []):
                if not is_ad_title(o.get("title")) and not re.search(r"\bath(?:letic)?s?\.?\s+dir|\bdir(?:ector)?\.?\s+(?:of\s+)?(?:intercollegiate\s+)?ath", o.get("title") or "", re.I):
                    continue
                if re.search(r"\b(?:ast|asst|assistant|assoc|asoc|associate|deputy)\b", o.get("title") or "", re.I):
                    continue
                on = payroll_name(o["name"])
                if on and I.name_kind(n, on) in ("exact", "nickname"):
                    hits.append({"type": "public_salary_record", "url": o.get("source_url"), "year": o["year"],
                                 "sourceId": o["source_id"], "title": o.get("title"), "yearBasis": o.get("year_basis")})
            if hits:
                ad["payroll"] = sorted(hits, key=lambda h: -h["year"])[:3]


def payroll_name(raw: str):
    """Payroll names come as 'LAST, FIRST M' or 'First Last'."""
    import identity as I
    raw = _clean(raw)
    if "," in raw:
        last, _, first = raw.partition(",")
        raw = f"{first.strip()} {last.strip()}"
    try:
        return I.parse(raw.title())
    except Exception:  # noqa: BLE001 - a malformed payroll name is just not a match
        return None


def crawl_all(only: set[str] | None = None) -> list[dict]:
    import crawl
    registry = json.loads((WORK / "registry.json").read_text())
    blocked = blocked_programs()
    prior = {r["programId"]: r for r in _load(OUT, [])}
    todo, rows = [], []
    for p in registry:
        if only and p["id"] not in only:
            if p["id"] in prior:
                rows.append(prior[p["id"]])
            continue
        if p["id"] in blocked:
            rows.append({"programId": p["id"], "program": p["short_name"], "level": p["division"],
                         "status": "site_blocked_earlier", "directoryUrl": None, "tried": [],
                         "athleticDirectors": [], "footballAdministrators": [], "topAdministrators": [],
                         "note": f"the athletics site answered {blocked[p['id']]} to our football staff crawl; not contacted again"})
            continue
        todo.append(p)
    with cf.ThreadPoolExecutor(max_workers=24) as ex:
        rows += list(ex.map(lambda p: crawl_one(p, crawl), todo))
    order = {p["id"]: i for i, p in enumerate(registry)}
    rows.sort(key=lambda r: order.get(r["programId"], 1e9))
    obs = _load(DATA / "salary_observations.json", [])
    by_prog = defaultdict(list)
    for o in obs:
        if o.get("program_id"):
            by_prog[o["program_id"]].append(o)
    payroll_corroboration(rows, by_prog)
    OUT.write_text(json.dumps(rows, indent=1, ensure_ascii=False) + "\n")
    return rows


# ------------------------------------------------------------------ bios
def bio_targets(rows: list[dict]) -> list[tuple[dict, dict, str]]:
    """(program row, person entry, role) for every AD, football administrator and top administrator with a bio link."""
    out = []
    for r in rows:
        seen = set()
        for role, key in (("athletic_director", "athleticDirectors"), ("football_administrator", "footballAdministrators"),
                          ("top_administrator", "topAdministrators")):
            for e in r.get(key) or []:
                if e.get("url") and e["url"] not in seen and _BIO_HREF.search(urlparse(e["url"]).path):
                    seen.add(e["url"])
                    out.append((r, e, role))
    return out


def fetch_bios(rows: list[dict]) -> list[dict]:
    import crawl
    AD_BIOS.mkdir(parents=True, exist_ok=True)
    targets = bio_targets(rows)
    # round-robin across programs so the pool works on different hosts at once
    by_prog = defaultdict(list)
    for t in targets:
        by_prog[t[0]["programId"]].append(t)
    queues = list(by_prog.values())
    jobs = []
    while any(queues):
        for q in queues:
            if q:
                jobs.append(q.pop(0))

    def one(t):
        r, e, role = t
        status, final, html = crawl.fetch(e["url"])
        txt = crawl.bio_text(html)[0] if status == 200 else ""
        fid = hashlib.sha1(e["url"].encode()).hexdigest()[:12]
        path = AD_BIOS / f"{r['programId']}__{fid}.txt"
        path.write_text(f"PROGRAM_ID: {r['programId']}\nNAME: {e['name']}\nTITLE: {e['title']}\nURL: {e['url']}\n---\n{txt[:15000]}")
        return {"program_id": r["programId"], "name": e["name"], "title": e["title"], "url": e["url"], "role": role,
                "status": status, "chars": len(txt), "file": str(path.relative_to(ROOT))}

    with cf.ThreadPoolExecutor(max_workers=24) as ex:
        index = list(ex.map(one, jobs))
    AD_BIOS_INDEX.write_text(json.dumps(index, indent=1))
    bio_football_admins(rows, index)
    return index


def bio_football_admins(rows: list[dict], index: list[dict]) -> None:
    """Football sport administrators the person's own staff bio names (replacing any found by an earlier run)."""
    by_url = {b["url"]: b for b in index if b["status"] == 200}
    for r in rows:
        r["footballAdministrators"] = [f for f in r.get("footballAdministrators") or [] if f.get("statedBy") != "bio"]
        have = {f["name"].lower() for f in r["footballAdministrators"]}
        for e in (r.get("topAdministrators") or []) + (r.get("athleticDirectors") or []):
            b = by_url.get(e.get("url"))
            if not b or e["name"].lower() in have:
                continue
            said = bio_states_football_admin((ROOT / b["file"]).read_text(), e["name"])
            if said:
                have.add(e["name"].lower())
                r["footballAdministrators"].append(dict(e, statedBy="bio", evidence=said))
    OUT.write_text(json.dumps(rows, indent=1, ensure_ascii=False) + "\n")


# ------------------------------------------------------------------ report
def coverage(rows: list[dict]) -> dict:
    by = defaultdict(Counter)
    for r in rows:
        c = by[r["level"]]
        c["programs"] += 1
        c["with_ad"] += bool(r["athleticDirectors"])
        c["with_football_admin"] += bool(r.get("footballAdministrators"))
        c["ad_with_payroll"] += any(a.get("payroll") for a in r["athleticDirectors"])
        c[f"status:{r['status']}"] += 1
    return {lv: dict(by[lv]) for lv in LEVEL_ORDER if lv in by}


def print_report(rows: list[dict]) -> None:
    cov = coverage(rows)
    print(f"{'level':<14} {'programs':>8} {'with AD':>8} {'FB admin':>8} {'payroll':>8}  statuses")
    tot = Counter()
    for lv, c in cov.items():
        st = {k[7:]: v for k, v in c.items() if k.startswith("status:")}
        print(f"{lv:<14} {c['programs']:>8} {c.get('with_ad', 0):>8} {c.get('with_football_admin', 0):>8} {c.get('ad_with_payroll', 0):>8}  {st}")
        tot.update({k: v for k, v in c.items() if not k.startswith("status:")})
    print(f"{'all':<14} {tot['programs']:>8} {tot['with_ad']:>8} {tot['with_football_admin']:>8} {tot['ad_with_payroll']:>8}")


if __name__ == "__main__":
    args = sys.argv[1:]
    cmd = args[0] if args else "report"
    if "--cache-only" in args:
        import crawl as _c
        _c.CACHE_ONLY = True
    only = set(args[args.index("--only") + 1].split(",")) if "--only" in args else None
    if cmd == "crawl":
        print_report(crawl_all(only))
    elif cmd == "reparse":
        rows = reparse_cached(_load(OUT, []))
        bio_football_admins(rows, _load(AD_BIOS_INDEX, []))
        print_report(rows)
    elif cmd == "bios":
        idx = fetch_bios(_load(OUT, []))
        print(f"bios: {sum(1 for b in idx if b['status'] == 200)}/{len(idx)} fetched; by role {dict(Counter(b['role'] for b in idx if b['status'] == 200))}")
        print_report(_load(OUT, []))
    elif cmd == "merge":
        from ad_merge import merge_and_record
        d = Path(args[args.index("--data") + 1]) if "--data" in args else DATA
        print(json.dumps(merge_and_record(d), indent=1))
    else:
        print_report(_load(OUT, []))
