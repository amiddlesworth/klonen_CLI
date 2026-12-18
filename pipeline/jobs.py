"""Collect open football staff job postings from schools' official job sites.

Input: pipeline/work/jobs/platforms_*.json (one row per school per discovery
pass: id, platform, listing_url, feed_url, robots_ok, terms_ok, notes).
Output: data/jobs_public.json, one row per football posting:
  org_id, title, role_group, unit, employment_type, location, salary_min,
  salary_max, salary_unit, posted_at, closes_at, posting_id, source_url,
  platform, fetched_at, plus program_id (the registry id) and org_name /
  org_short_name / org_state / org_level (from the registry). org_id is the
  data/organizations.json id when the program resolves to one (identity.Orgs),
  else null, so the app can add the employer as a new organization.
and pipeline/work/jobs/coverage.json (per school: connector, status, reason).

Only facts are kept (title, department, location, pay range if posted, dates,
posting ID) plus the official posting URL. Description text is never stored:
pay figures are read out of it and the text is dropped.

Polite by design (same rules as crawl.py):
  - robots.txt is read for every host and matched for our product token with
    wildcard support (* and $, longest match wins); a robots.txt that cannot be
    read because of a server or network error, or that comes back as a bot
    challenge, means "disallow everything" for that host (RFC 9309);
  - at most one request per host per second, or the site's Crawl-delay when
    it asks for more, counting the robots.txt and terms requests;
  - 429/5xx honour Retry-After, otherwise back off; a host that asks for a
    longer pause than MAX_WAIT is left alone for the rest of the run;
  - a bot challenge (CAPTCHA / "Security Check" / JS challenge page), a 403 or
    a login wall marks the host blocked for the run: it is never retried or
    worked around;
  - before a school's postings are kept, the terms/legal pages linked from its
    listing page are fetched and scanned for a ban on automated access
    (keyword scan, not a legal review); a school whose terms forbid it is
    skipped, as are the platforms whose vendor terms are known to (NEOGOV);
  - schools that discovery marked robots_ok=false or terms_ok=false are skipped
    without any request.

Usage: python3 -I pipeline/jobs.py [--cache-only] [--only ID[,ID...]]
"""
from __future__ import annotations

import concurrent.futures as cf
import datetime as dt
import glob
import hashlib
import html as htmllib
import json
import re
import sys
import threading
import time
from pathlib import Path
from urllib.parse import parse_qs, quote, urljoin, urlparse

import requests
from bs4 import BeautifulSoup

ROOT = Path(__file__).resolve().parent
REPO = ROOT.parent
JOBS_WORK = ROOT / "work" / "jobs"
CACHE_DIR = JOBS_WORK / "cache"
OUT = REPO / "data" / "jobs_public.json"
COVERAGE = JOBS_WORK / "coverage.json"
STATUS_OUT = REPO / "data" / "jobs_sources.json"  # per-school status (tracked)
# Federal service academies hire through USAJOBS, which is out of scope.
SERVICE_ACADEMIES = {"ncaa-721", "ncaa-722", "ncaa-724", "ncaa-725", "ncaa-726"}

sys.path.insert(0, str(ROOT))
from crawl import BOT_TOKEN, UA, retry_after_seconds  # noqa: E402  (shared identity and Retry-After parsing)

MIN_INTERVAL = 1.0
MAX_ATTEMPTS = 3
BACKOFF_BASE = 2.0
MAX_WAIT = 120.0
MAX_PAGES = 40  # listing pages per school
CACHE_ONLY = False
TODAY = dt.date.today()

# ---------------------------------------------------------------------------
# robots.txt (wildcard-aware; urllib.robotparser ignores * and $ in paths)


class Robots:
    """Rules for our product token from one robots.txt (RFC 9309 matching)."""

    def __init__(self, text: str, agent: str = BOT_TOKEN):
        groups: list[tuple[list[str], list[tuple[bool, str]], float | None]] = []
        agents: list[str] = []
        rules: list[tuple[bool, str]] = []
        delay: float | None = None
        last_was_agent = False
        self.sitemaps: list[str] = []
        for raw in text.splitlines():
            line = raw.split("#", 1)[0].strip()
            if ":" not in line:
                continue
            key, val = (x.strip() for x in line.split(":", 1))
            key = key.lower().lstrip("﻿")
            if key == "sitemap":  # not part of any group (RFC 9309 2.2.4)
                if val.startswith("http"):
                    self.sitemaps.append(val)
                continue
            if key == "user-agent":
                if not last_was_agent and agents:
                    groups.append((agents, rules, delay))
                    agents, rules, delay = [], [], None
                agents.append(val.lower())
                last_was_agent = True
                continue
            last_was_agent = False
            if not agents:
                continue
            if key in ("allow", "disallow"):
                if val or key == "allow":
                    rules.append((key == "allow", val))
            elif key == "crawl-delay":
                try:
                    delay = float(val)
                except ValueError:
                    pass
        if agents:
            groups.append((agents, rules, delay))
        a = agent.lower()
        mine = [g for g in groups if any(x != "*" and x in a for x in g[0])]
        if not mine:
            mine = [g for g in groups if "*" in g[0]]
        self.rules = [r for g in mine for r in g[1]]
        delays = [g[2] for g in mine if g[2]]
        self.crawl_delay = max(delays) if delays else None

    @staticmethod
    def _match_len(pattern: str, path: str) -> int:
        """Length of pattern if it matches path from the start, else -1."""
        anchored = pattern.endswith("$")
        p = pattern[:-1] if anchored else pattern
        rx = "".join(".*" if c == "*" else re.escape(c) for c in p)
        rx = "^" + rx + ("$" if anchored else "")
        return len(pattern) if re.match(rx, path) else -1

    def allows(self, url: str) -> bool:
        u = urlparse(url)
        path = (u.path or "/") + (("?" + u.query) if u.query else "")
        best_len, best_allow = -1, True
        for allow, pat in self.rules:
            if not pat:
                continue
            n = self._match_len(pat, path)
            if n > best_len or (n == best_len and allow and not best_allow):
                best_len, best_allow = n, allow
        return best_allow


# ---------------------------------------------------------------------------
# polite fetcher


class Resp:
    def __init__(self, status, url: str, text: str = ""):
        self.status = status  # int HTTP status or a string reason ("robots-disallowed", "blocked-challenge", ...)
        self.url = url
        self.text = text

    @property
    def ok(self) -> bool:
        return self.status == 200

    def json(self):
        return json.loads(self.text)


_host_locks: dict[str, threading.Lock] = {}
_host_last: dict[str, float] = {}
_host_next: dict[str, float] = {}
_host_blocked: dict[str, str] = {}
_host_blocked_at: dict[str, float] = {}  # epoch seconds of the host's first block today
_robots: dict[str, object] = {}
_meta_lock = threading.Lock()
_session = requests.Session()
HEADERS = {"User-Agent": UA, "Accept-Language": "en-US,en;q=0.9"}

CHALLENGE_RX = re.compile(
    r"captcha|security check|cf-chl|challenge-platform|just a moment\.\.\.|attention required|"
    r"verify you are (a )?human|are you a robot|access denied|request unsuccessful\. incapsula|_incapsula_|"
    r"px-captcha|perimeterx|ddos protection",
    re.I,
)


def is_challenge(status: int, text: str, headers: dict | None = None) -> bool:
    """A bot wall rather than content: challenge pages come back as 202/403/429/503 or a tiny 200 shell."""
    if headers and any(k.lower() in ("x-amzn-waf-action", "cf-mitigated") for k in headers):
        return True
    if status == 202 and not text.strip():  # an empty 202 is a WAF challenge (AWS WAF, Akamai)
        return True
    head = text[:20000]
    if status in (202, 403, 429, 503) and CHALLENGE_RX.search(head):
        return True
    return status == 200 and len(text) < 8000 and bool(re.search(r"captcha|cf-chl|verify you are (a )?human", head, re.I))


def _host(url: str) -> str:
    return urlparse(url).netloc.lower()


# Multi-tenant job platforms serve many schools from one service under per-tenant host names. The one
# request per second budget applies to the whole service, not to each tenant subdomain.
SHARED_SERVICES = ("myworkdayjobs.com", "myworkdaysite.com", "oraclecloud.com", "oraclegovcloud2.com", "taleo.net",
                   "pageuppeople.com", "interviewexchange.com", "csod.com", "icims.com", "paycomonline.net")


def rate_key(host: str) -> str:
    """The key requests are spaced by: the vendor domain for multi-tenant platforms, else the host."""
    for d in SHARED_SERVICES:
        if host == d or host.endswith("." + d):
            return d
    return host


def _lock_for(host: str) -> threading.Lock:
    with _meta_lock:
        return _host_locks.setdefault(host, threading.Lock())


def _wait_turn(host: str, interval: float) -> None:
    ready = max(_host_next.get(host, 0.0), _host_last.get(host, 0.0) + interval)
    wait = ready - time.time()
    if wait > 0:
        time.sleep(wait)


def _send(method: str, url: str, host: str, headers: dict, body) -> requests.Response:
    try:
        return _session.request(method, url, headers=headers, json=body, timeout=30, allow_redirects=True)
    finally:
        _host_last[host] = time.time()


def _back_off(host: str, r: requests.Response | None, attempt: int) -> float:
    delay = retry_after_seconds(r.headers.get("Retry-After")) if r is not None else None
    if delay is None:
        delay = BACKOFF_BASE * (2 ** attempt)
    _host_next[host] = max(_host_next.get(host, 0.0), time.time() + delay)
    return delay


def _robots_for(scheme: str, host: str):
    """Robots, None (no robots.txt: allow all) or "unreachable". Caller holds the host lock."""
    if host in _robots:
        return _robots[host]
    cache = _cache_path("GET", f"{scheme}://{host}/robots.txt", None)
    if cache.exists():
        c = json.loads(cache.read_text())
        rp = Robots(c["text"]) if c["status"] == 200 else None
        _robots[host] = rp
        return rp
    if CACHE_ONLY:
        _robots[host] = "unreachable"
        return "unreachable"
    key = rate_key(host)
    _wait_turn(key, MIN_INTERVAL)
    try:
        r = _send("GET", f"{scheme}://{host}/robots.txt", key, HEADERS, None)
    except requests.RequestException:
        rp = "unreachable"
    else:
        if r.status_code == 200 and not is_challenge(200, r.text) and "<html" not in r.text[:500].lower():
            rp = Robots(r.text)
            cache.write_text(json.dumps({"status": 200, "url": r.url, "text": r.text}))
        elif r.status_code == 200:  # an HTML page served for /robots.txt: no robots rules published
            rp = None
            cache.write_text(json.dumps({"status": 404, "url": r.url, "text": ""}))
        elif is_challenge(r.status_code, r.text, r.headers):
            rp = "unreachable"
            _block(host, "blocked-challenge")
        elif r.status_code == 429 or r.status_code >= 500:
            _back_off(key, r, 0)
            rp = "unreachable"
        elif r.status_code in (401, 403):
            rp = "unreachable"
            _block(host, f"blocked-{r.status_code}")
        else:  # other 4xx: unavailable, no restrictions (RFC 9309 2.3.1.3)
            rp = None
            cache.write_text(json.dumps({"status": r.status_code, "url": r.url, "text": ""}))
    _robots[host] = rp
    return rp


def _block(host: str, reason: str) -> None:
    """Mark a host blocked for the rest of the day (first block time kept)."""
    _host_blocked.setdefault(host, reason)
    _host_blocked_at.setdefault(host, time.time())


def _blocked_file() -> Path:
    return JOBS_WORK / f"blocked_hosts_{TODAY.isoformat()}.json"


def _blocked_times_file() -> Path:
    return JOBS_WORK / f"blocked_hosts_{TODAY.isoformat()}.times.json"


def load_blocked() -> None:
    """Hosts that blocked us earlier today stay blocked for the day: a rerun does not knock again."""
    f, t = _blocked_file(), _blocked_times_file()
    if f.exists():
        for h, why in json.loads(f.read_text()).items():
            _host_blocked.setdefault(h, why)
    if t.exists():
        for h, at in json.loads(t.read_text()).items():
            _host_blocked_at.setdefault(h, at)


def save_blocked() -> None:
    """Merge this run's blocks into the day's files (never drop a block another run recorded today)."""
    f, t = _blocked_file(), _blocked_times_file()
    merged = json.loads(f.read_text()) if f.exists() else {}
    for h, why in _host_blocked.items():
        merged.setdefault(h, why)
    f.write_text(json.dumps(dict(sorted(merged.items())), indent=1))
    times = json.loads(t.read_text()) if t.exists() else {}
    for h, at in _host_blocked_at.items():
        times[h] = min(at, times.get(h, at))
    t.write_text(json.dumps(dict(sorted(times.items())), indent=1))


def cached_before_block(host: str, cache: Path) -> bool:
    """A response cached before the host first blocked us today was read fairly and may be reused;
    one cached after it (a later run that knocked again) may not. No recorded time: not reusable."""
    at = _host_blocked_at.get(host)
    return at is not None and cache.exists() and cache.stat().st_mtime <= at


def _cache_path(method: str, url: str, body) -> Path:
    key = hashlib.sha1(f"{method} {url} {json.dumps(body, sort_keys=True) if body else ''}".encode()).hexdigest()
    d = CACHE_DIR / TODAY.isoformat()
    d.mkdir(parents=True, exist_ok=True)
    return d / f"{key}.json"


def fetch(url: str, *, method: str = "GET", body=None, accept: str | None = None, extra_headers: dict | None = None) -> Resp:
    """Polite request. Successful responses are cached for the day so reruns do not refetch. A host
    that blocked us today is refused, from the cache too, unless the response was cached before the
    block: what a host served after blocking us (to a rerun that knocked again) is not used."""
    cache = _cache_path(method, url, body)
    if _host(url) in _host_blocked and not cached_before_block(_host(url), cache):
        return Resp(_host_blocked[_host(url)], url)
    if cache.exists():
        c = json.loads(cache.read_text())
        return Resp(c["status"], c["url"], c["text"])
    if CACHE_ONLY:
        return Resp("not-cached", url)
    u = urlparse(url)
    host = u.netloc.lower()
    if host in _host_blocked:
        return Resp(_host_blocked[host], url)
    key = rate_key(host)
    with _lock_for(key):
        if host in _host_blocked:
            return Resp(_host_blocked[host], url)
        if _host_next.get(key, 0.0) - time.time() > MAX_WAIT:
            return Resp("host-backoff", url)
        rp = _robots_for(u.scheme or "https", host)
        if host in _host_blocked:
            return Resp(_host_blocked[host], url)
        if rp == "unreachable":
            return Resp("robots-unreachable", url)
        if rp is not None and not rp.allows(url):
            return Resp("robots-disallowed", url)
        interval = MIN_INTERVAL
        if isinstance(rp, Robots) and rp.crawl_delay:
            interval = max(interval, rp.crawl_delay)
        headers = dict(HEADERS)
        if accept:
            headers["Accept"] = accept
        if extra_headers:
            headers.update(extra_headers)
        out = Resp("error", url)
        for attempt in range(MAX_ATTEMPTS):
            if _host_next.get(key, 0.0) - time.time() > MAX_WAIT:
                out = Resp("host-backoff", url)
                break
            _wait_turn(key, interval)
            try:
                r = _send(method, url, key, headers, body)
            except requests.RequestException as e:
                out = Resp(f"error: {type(e).__name__}", url)
                _back_off(key, None, attempt)
                continue
            if is_challenge(r.status_code, r.text, r.headers):
                _block(host, "blocked-challenge")
                return Resp("blocked-challenge", r.url)
            if r.status_code in (401, 403):
                _block(host, f"blocked-{r.status_code}")
                return Resp(f"blocked-{r.status_code}", r.url)
            out = Resp(r.status_code, r.url, r.text)
            if r.status_code == 429 or r.status_code >= 500:
                _back_off(key, r, attempt)
                continue
            if _host(r.url) != host and re.search(r"login|signin|sso|auth", r.url, re.I):
                _block(host, "blocked-login")
                return Resp("blocked-login", r.url)
            break
    if out.status == 200:
        cache.write_text(json.dumps({"status": 200, "url": out.url, "text": out.text}))
    return out


# ---------------------------------------------------------------------------
# terms of use scan

TERMS_LINK_RX = re.compile(r"terms|conditions of use|legal|acceptable use|site policies|website policy", re.I)
AUTOMATION_RX = re.compile(
    r"scrap(e|es|er|ers|ing)\b|screen[- ]scrap|spider|\brobots?\b|crawl(er|ers|ing)?\b|data[- ]mining|harvest|"
    r"automated (means|access|systems?|tools?|queries|devices?|software|process(es)?)|bots?\b",
    re.I,
)
PROHIBIT_RX = re.compile(
    r"prohibit|forbid|not (permitted|allowed|authori[sz]ed)|may not|shall not|must not|will not|agree not|"
    r"you (may|will|shall) not|without (our |the )?(express |prior )?(written )?(consent|permission|authori[sz]ation)|"
    r"refrain|no one may|restricted from|do not use",
    re.I,
)
VENDOR_TERMS_FORBID = {
    "neogov": "NEOGOV terms of use (schooljobs.com/governmentjobs.com) prohibit robots, spiders and scrapers",
}


def terms_forbids_automation(text: str) -> str | None:
    """The first sentence that both names automated access and prohibits it, or None."""
    for sent in re.split(r"(?<=[.;:!?])\s+|\n+", text):
        if len(sent) > 1500:
            continue
        if AUTOMATION_RX.search(sent) and PROHIBIT_RX.search(sent):
            # "robots.txt" or "robot" in a privacy note about cookies is not a ban on access
            if re.search(r"robots\.txt|cookie", sent, re.I) and not re.search(r"scrap|spider|crawl", sent, re.I):
                continue
            return sent.strip()[:300]
    return None


def terms_links(html: str, base: str) -> list[str]:
    soup = BeautifulSoup(html, "html.parser")
    out = []
    for a in soup.find_all("a", href=True):
        label = a.get_text(" ", strip=True) + " " + (a.get("title") or "")
        href = a["href"]
        if href.startswith(("mailto:", "javascript:", "#")):
            continue
        if TERMS_LINK_RX.search(label) and not re.search(r"privacy|accessib|title ix|cookie", label, re.I):
            u = urljoin(base, href)
            if u not in out:
                out.append(u)
    return out[:2]


_terms_cache: dict[str, tuple[str, str | None]] = {}


def check_terms(listing_html: str, base: str) -> tuple[str, str | None]:
    """('ok'|'forbids'|'no-terms-linked'|'unreadable', evidence) for the terms pages linked from a listing page."""
    links = terms_links(listing_html, base)
    if not links:
        return "no-terms-linked", None
    seen_any = False
    for link in links:
        if link in _terms_cache:
            verdict = _terms_cache[link]
        else:
            r = fetch(link)
            if not r.ok:
                verdict = ("unreadable", f"{link}: {r.status}")
            else:
                text = BeautifulSoup(r.text, "html.parser").get_text(" ", strip=True) if "<" in r.text[:2000] else r.text
                hit = terms_forbids_automation(text)
                verdict = ("forbids", f"{link}: {hit}") if hit else ("ok", link)
            _terms_cache[link] = verdict
        if verdict[0] == "forbids":
            return verdict
        seen_any = seen_any or verdict[0] == "ok"
    return ("ok", links[0]) if seen_any else ("unreadable", ", ".join(links))


# ---------------------------------------------------------------------------
# football role filter

OTHER_SPORTS = (
    r"soccer|basketball|baseball|softball|volleyball|\btrack\b|cross[- ]country|\bxc\b|swim|diving|tennis|golf|lacrosse|"
    r"hockey|wrestling|rowing|crew\b|gymnastic|bowling|equestrian|cheer|dance|spirit squad|rifle|water polo|triathlon|"
    r"e-?sports|fencing|ski(ing)?\b|rodeo|beach|sand volleyball|acrobatics|tumbling|stunt|flag football|"
    r"women'?s\b|womens\b|w\. |\bwbb\b|\bmbb\b|\bwvb\b|\bwsoc\b|\bmsoc\b|olympic sports?"
)
OTHER_SPORTS_RX = re.compile(OTHER_SPORTS, re.I)
FOOTBALL_RX = re.compile(r"\bfootball\b|\bfb\b", re.I)
# Titles that only exist in football; enough on their own when no other sport is named.
FOOTBALL_ONLY_RX = re.compile(
    r"quarterbacks?\b|\bqbs?\b|running backs?|wide receivers?|tight ends?|offensive line|o-line|defensive line|d-line|"
    r"linebackers?|defensive backs?|cornerbacks?|safeties|special teams|offensive coordinator|defensive coordinator|"
    r"\boffensive (assistant|analyst|quality control)|\bdefensive (assistant|analyst|quality control)|"
    r"(offensive|defensive) (ends?|tackles?)|kickers?|punters?|outside linebackers?|inside linebackers?|"
    r"run game|pass game|director of player personnel|player personnel",
    re.I,
)
ROLE_RULES: list[tuple[str, re.Pattern]] = [
    ("graduate_assistant", re.compile(r"graduate assistant|\bgrad(uate)? asst\b|\bga\b|graduate (student )?coach", re.I)),
    ("strength_conditioning", re.compile(r"strength|conditioning|\bs&c\b|(sports|athletic) performance|performance coach", re.I)),
    ("analyst_quality_control", re.compile(r"analyst|quality control|\bqc\b|\bquality\b", re.I)),
    ("recruiting", re.compile(r"recruit|player personnel|personnel|scouting|on[- ]campus recruiting", re.I)),
    ("coordinator", re.compile(r"\b(offensive|defensive|special teams|run game|pass game) coordinator|\bco-?ordinator\b(?=.*coach)", re.I)),
    ("head_coach", re.compile(r"\bhead (football )?coach\b", re.I)),
    ("football_operations", re.compile(
        r"operations|\bops\b|general manager|chief of staff|director of football|football director|equipment|video|"
        r"player (development|engagement|welfare)|administrative (assistant|coordinator)|football (administrator|administration)|"
        r"creative|on-campus|director, football|football,? director|\binterns?(hip)?\b", re.I)),
    ("assistant_coach", re.compile(
        r"coach|\bassistant\b(?!.*(professor|director|dean|registrar))|\bcoordinator\b|position coach|\bcoaching\b", re.I)),
]
EXCLUDE_RX = re.compile(
    r"athletic trainer|athletic training|sports medicine|physical therap|nutrition|dietitian|ticket|marketing|"
    r"communications|media relations|sports information|\bsid\b|fundrais|development officer|major gifts|donor|"
    r"custodian|groundskeeper|grounds|facilit|event staff|concession|band\b|marching|professor|instructor|lecturer|"
    r"faculty|student (worker|assistant|employee|manager)|work[- ]study|camp counselor|referee|official|youth|high school|"
    r"club sports|intramural|compliance|academic (advisor|coordinator|counselor)|learning specialist|tutor|"
    r"psycholog|counselor|chaplain|police|security|bus driver|nurse|physician",
    re.I,
)


def role_group(title: str, unit: str | None = None) -> str | None:
    """Football staff role group for a posting title, or None when it is not a football staff role.

    Football context comes from the title or the department (unit). Any other sport in the title or
    department rules the posting out, as do non-staff roles (trainers, marketing, faculty, ...).
    """
    t = re.sub(r"\s+", " ", (title or "")).strip()
    u = re.sub(r"\s+", " ", (unit or "")).strip()
    if not t:
        return None
    ctx = f"{t} | {u}"
    if OTHER_SPORTS_RX.search(ctx) and not FOOTBALL_RX.search(t):
        return None
    if OTHER_SPORTS_RX.search(t):  # "Football & Basketball Video Coordinator", "Women's Flag Football"
        return None
    if not (FOOTBALL_RX.search(ctx) or FOOTBALL_ONLY_RX.search(t)):
        return None
    if re.search(r"sprint football", ctx, re.I):
        pass  # sprint football is football
    if EXCLUDE_RX.search(t):
        return None
    for group, rx in ROLE_RULES:
        if rx.search(t):
            if group == "strength_conditioning" and not (FOOTBALL_RX.search(ctx)):
                return None
            return group
    return None


# ---------------------------------------------------------------------------
# small parsing helpers

MONTHS = {m: i for i, m in enumerate(["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"], 1)}


def parse_date(s: str | None, today: dt.date | None = None) -> str | None:
    """ISO date (YYYY-MM-DD) from the date formats job sites use; None when there is no date."""
    if not s:
        return None
    s = htmllib.unescape(str(s)).strip()
    today = today or TODAY
    m = re.search(r"(\d{4})-(\d{2})-(\d{2})", s)
    if m:
        return f"{m.group(1)}-{m.group(2)}-{m.group(3)}"
    m = re.search(r"\b(\d{1,2})/(\d{1,2})/(\d{4}|\d{2})\b", s)
    if m:
        y = int(m.group(3))
        y = y + 2000 if y < 100 else y
        try:
            return dt.date(y, int(m.group(1)), int(m.group(2))).isoformat()
        except ValueError:
            return None
    m = re.search(r"\b([A-Za-z]{3,9})\.? (\d{1,2}),? (\d{4})\b", s)  # Dec 22 2026, December 22, 2026
    if m and m.group(1)[:3].lower() in MONTHS:
        try:
            return dt.date(int(m.group(3)), MONTHS[m.group(1)[:3].lower()], int(m.group(2))).isoformat()
        except ValueError:
            return None
    m = re.search(r"\b(\d{1,2}) ([A-Za-z]{3,9})\.?,? (\d{4})\b", s)  # 07 Dec 2026, Tue, 15 Dec 2026 14:29:23
    if m and m.group(2)[:3].lower() in MONTHS:
        try:
            return dt.date(int(m.group(3)), MONTHS[m.group(2)[:3].lower()], int(m.group(1))).isoformat()
        except ValueError:
            return None
    low = s.lower()
    if "today" in low:
        return today.isoformat()
    if "yesterday" in low:
        return (today - dt.timedelta(days=1)).isoformat()
    m = re.search(r"posted (\d+) days? ago", low)
    if m:
        return (today - dt.timedelta(days=int(m.group(1)))).isoformat()
    return None  # "30+ Days Ago" and the like carry no date


MONEY_RX = re.compile(r"\$\s?(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{2}))?\s*(k\b|K\b)?")
SALARY_LABEL_RX = re.compile(
    r"salary|pay (range|rate|grade|band)|hiring range|compensation|annual(ly)?|hourly rate|starting (pay|rate)|wage|stipend",
    re.I,
)


def salary_from_text(text: str) -> tuple[float | None, float | None, str | None]:
    """(min, max, unit) for the first pay figures near a pay label; unit is 'year', 'hour', 'month' or None."""
    if not text:
        return None, None, None
    text = re.sub(r"\s+", " ", text)
    for lab in SALARY_LABEL_RX.finditer(text):
        window = text[lab.start(): lab.end() + 220]
        first = MONEY_RX.search(window)
        if first:  # stay within the sentence that states the pay
            stop = window.find(". ", first.end())
            if stop != -1:
                window = window[:stop]
        amounts = []
        for m in MONEY_RX.finditer(window):
            v = float(m.group(1).replace(",", "")) + (float("0." + m.group(2)) if m.group(2) else 0.0)
            if m.group(3):
                v *= 1000
            if v > 0:
                amounts.append((m.start(), v))
        if not amounts:
            continue
        last = amounts[-1][0]
        tail = window[last: last + 40].lower()
        whole = window.lower()
        unit = None
        if re.search(r"/\s*h(ou)?r|per hour|hourly|an hour", tail) or (re.search(r"hourly", whole) and max(v for _, v in amounts) < 200):
            unit = "hour"
        elif re.search(r"/\s*mo|per month|monthly", tail + whole[:60]):
            unit = "month"
        elif max(v for _, v in amounts) >= 10000:
            unit = "year"
        vals = [v for _, v in amounts]
        return min(vals), max(vals), unit
    return None, None, None


def jsonld_postings(html: str) -> list[dict]:
    soup = BeautifulSoup(html, "html.parser")
    out = []
    for sc in soup.find_all("script", type="application/ld+json"):
        try:
            d = json.loads(sc.string or sc.get_text() or "")
        except (json.JSONDecodeError, TypeError):
            continue
        for x in (d if isinstance(d, list) else d.get("@graph", [d]) if isinstance(d, dict) else []):
            if isinstance(x, dict) and x.get("@type") == "JobPosting":
                out.append(x)
    return out


def _jsonld_salary(js: dict) -> tuple[float | None, float | None, str | None]:
    bs = js.get("baseSalary")
    if not isinstance(bs, dict):
        return None, None, None
    v = bs.get("value", {})
    unit = None
    if isinstance(v, dict):
        lo, hi = v.get("minValue"), v.get("maxValue")
        if lo is None and hi is None:
            lo = hi = v.get("value")
        unit = (v.get("unitText") or "").lower() or None
    else:
        lo = hi = v
    try:
        lo = float(lo) if lo not in (None, "") else None
        hi = float(hi) if hi not in (None, "") else None
    except (TypeError, ValueError):
        return None, None, None
    unit = {"year": "year", "hour": "hour", "month": "month", "week": "week"}.get(unit or "", unit)
    return lo, hi, unit


def generated_valid_through(raw) -> bool:
    """True when a JSON-LD validThrough looks stamped by the site at request time rather than set
    as a deadline. PageUp, for one, emits validThrough = the moment of the request + 90 days
    (e.g. "2027-03-16T07:53:23Z" on a page fetched 2026-12-16 07:53:23) on every posting, including
    "open until filled" ones. A real deadline is a bare date or a round time (midnight, 23:59, :00 or
    :30); a time with odd minutes and seconds is a timestamp."""
    if not isinstance(raw, str):
        return False
    m = re.search(r"T(\d{2}):(\d{2}):(\d{2})", raw)
    if not m:
        return False
    h, mi, se = (int(x) for x in m.groups())
    if (h, mi, se) in ((0, 0, 0), (23, 59, 59)) or (se == 0 and mi in (0, 30, 59)):
        return False
    return True


def jsonld_location(js: dict) -> str | None:
    """'City, Region' from a JSON-LD JobPosting's first jobLocation."""
    loc = js.get("jobLocation")
    if isinstance(loc, list):
        loc = loc[0] if loc else None
    if not isinstance(loc, dict):
        return None
    a = loc.get("address")
    if not isinstance(a, dict):
        return None
    parts = [a.get("addressLocality"), a.get("addressRegion")]
    return ", ".join(str(x).strip() for x in parts if x and str(x).strip()) or None


def detail_facts(html: str) -> dict:
    """Facts from a posting's detail page: JSON-LD JobPosting first, then labelled text. No description text kept."""
    out: dict = {}
    js = jsonld_postings(html)
    text = BeautifulSoup(html, "html.parser").get_text(" ", strip=True)
    if js:
        j = js[0]
        out["title"] = _clean(j.get("title"))
        out["location"] = jsonld_location(j)
        out["posted_at"] = parse_date(j.get("datePosted"))
        if not generated_valid_through(j.get("validThrough")):
            out["closes_at"] = parse_date(j.get("validThrough"))
        et = j.get("employmentType")
        if isinstance(et, list):
            et = ", ".join(et)
        out["employment_type"] = et or None
        lo, hi, unit = _jsonld_salary(j)
        if lo is None:
            desc = BeautifulSoup(j.get("description") or "", "html.parser").get_text(" ", strip=True)
            lo, hi, unit = salary_from_text(desc)
        out.update(salary_min=lo, salary_max=hi, salary_unit=unit)
    if not out.get("posted_at"):
        m = re.search(r"(?:Advertised|Date Posted|Posted(?: on| Date)?|Posting Date|Open(?:ing)? (?:Date|on))\s*:?\s*([A-Za-z0-9 ,/\-]{6,30})", text)
        if m:
            out["posted_at"] = parse_date(m.group(1))
    if not out.get("closes_at"):
        m = re.search(r"(?:Applications close|Closing (?:Date|on)|Close Date|Closes(?: on)?|Deadline)\s*:?\s*([A-Za-z0-9 ,/\-]{6,30})", text)
        if m:
            out["closes_at"] = parse_date(m.group(1))
    if out.get("salary_min") is None:
        lo, hi, unit = salary_from_text(text)
        out.update(salary_min=lo, salary_max=hi, salary_unit=unit)
    return {k: v for k, v in out.items() if v is not None}


def _clean(s: str | None) -> str | None:
    if s is None:
        return None
    s = re.sub(r"\s+", " ", htmllib.unescape(str(s))).strip()
    return s or None


def posting(**kw) -> dict:
    keys = ("title", "unit", "employment_type", "location", "salary_min", "salary_max", "salary_unit",
            "posted_at", "closes_at", "posting_id", "source_url")
    return {k: (_clean(kw.get(k)) if isinstance(kw.get(k), str) else kw.get(k)) for k in keys}


# ---------------------------------------------------------------------------
# connectors: each has a parser (pure, tested on fixtures) and a collector (network)


class ConnectorResult:
    def __init__(self, status: str, postings: list[dict] | None = None, listed: int = 0, note: str = "", listing_html: str | None = None, listing_base: str | None = None):
        self.status = status  # "ok" or a reason the school could not be read
        self.postings = postings or []
        self.listed = listed  # how many postings the listing showed in all (all roles)
        self.note = note
        self.listing_html = listing_html
        self.listing_base = listing_base


# --- Workday (myworkdayjobs.com candidate site JSON) ---

def workday_endpoint(listing_url: str) -> tuple[str, str, str] | None:
    """(base, tenant, site) from https://<tenant>.<wdN>.myworkdayjobs.com/[en-US/]<site>."""
    u = urlparse(listing_url)
    if "myworkdaysite.com" in u.netloc:  # https://wd5.myworkdaysite.com/recruiting/<tenant>/<site>
        parts = [p for p in u.path.split("/") if p and not re.fullmatch(r"[a-z]{2}-[A-Z]{2}", p)]
        if len(parts) >= 3 and parts[0] == "recruiting":
            return f"{u.scheme}://{u.netloc}", parts[1], parts[2]
        return None
    if "myworkdayjobs.com" not in u.netloc:
        return None
    tenant = u.netloc.split(".")[0]
    parts = [p for p in u.path.split("/") if p and not re.fullmatch(r"[a-z]{2}-[A-Z]{2}", p)]
    if not parts:
        return None
    return f"{u.scheme}://{u.netloc}", tenant, parts[0]


def base_tenant(base: str, site: str) -> str:
    return _WD_TENANT.get((base, site), "")


_WD_TENANT: dict[tuple[str, str], str] = {}


def parse_workday_list(data: dict, base: str, site: str) -> tuple[int, list[dict]]:
    total = int(data.get("total") or 0)
    out = []
    for jp in data.get("jobPostings", []):
        path = jp.get("externalPath") or ""
        bullets = jp.get("bulletFields") or []
        out.append(posting(
            title=jp.get("title"), location=jp.get("locationsText"),
            posted_at=parse_date(jp.get("postedOn")),
            posting_id=bullets[0] if bullets else None,
            source_url=(f"{base}/recruiting/{base_tenant(base, site)}/{site}{path}" if "myworkdaysite" in base
                        else f"{base}/{site}{path}") if path else None,
        ) | {"_detail_path": path})
    return total, out


def parse_workday_detail(data: dict) -> dict:
    info = data.get("jobPostingInfo") or {}
    desc = BeautifulSoup(info.get("jobDescription") or "", "html.parser").get_text(" ", strip=True)
    lo, hi, unit = salary_from_text(desc)
    org = (data.get("hiringOrganization") or {}).get("name")
    return {k: v for k, v in {
        "title": info.get("title"),
        "employment_type": info.get("timeType"),
        "location": info.get("location"),
        "posted_at": parse_date(info.get("startDate")) or parse_date(info.get("postedOn")),
        "closes_at": parse_date(info.get("endDate")),
        "posting_id": info.get("jobReqId"),
        "source_url": info.get("externalUrl"),
        "unit": org,
        "salary_min": lo, "salary_max": hi, "salary_unit": unit,
    }.items() if v is not None}


def collect_workday(school: dict) -> ConnectorResult:
    ep = workday_endpoint(school["listing_url"])
    if not ep:
        return ConnectorResult("unsupported-url")
    base, tenant, site = ep
    _WD_TENANT[(base, site)] = tenant
    api = f"{base}/wday/cxs/{tenant}/{site}/jobs"
    found, offset, total = [], 0, None
    while True:
        r = fetch(api, method="POST", body={"appliedFacets": {}, "limit": 20, "offset": offset, "searchText": "football"},
                  accept="application/json", extra_headers={"Content-Type": "application/json"})
        if not r.ok:
            return ConnectorResult(str(r.status))
        t, rows = parse_workday_list(r.json(), base, site)
        total = t if total is None else total
        found += rows
        offset += 20
        if not rows or offset >= (total or 0) or offset >= 200:
            break
    return ConnectorResult("ok", found, listed=total or 0, note="keyword search 'football'")


def enrich_workday(p: dict, school: dict) -> dict:
    ep = workday_endpoint(school["listing_url"])
    if not ep or not p.get("_detail_path"):
        return p
    base, tenant, site = ep
    r = fetch(f"{base}/wday/cxs/{tenant}/{site}{p['_detail_path']}", accept="application/json")
    if r.ok:
        p.update(parse_workday_detail(r.json()))
    return p


# --- PageUp (new Rails career sites: /jobs/search) ---

def parse_pageup_new(html: str, base: str) -> tuple[list[dict], str | None]:
    soup = BeautifulSoup(html, "html.parser")
    out = []
    for tr in soup.select("tr[data-job-url], table tbody tr"):
        a = tr.select_one("td.job-search-results-title a") or tr.find("a", href=True)
        if not a:
            continue

        def cell(cls):
            td = tr.select_one(f"td.{cls}")
            if not td:
                return None
            items = [li.get_text(" ", strip=True) for li in td.find_all("li")]
            return ", ".join(items) if items else td.get_text(" ", strip=True)

        title = a.get_text(" ", strip=True)
        pid = cell("job-search-results-requisition-identifiers")
        if pid:
            title = re.sub(rf"\s*-\s*{re.escape(pid)}\s*$", "", title)
        else:  # "Assistant Football Coach - E99529": the requisition number is only in the title
            m = re.search(r"\s+-\s+([A-Z]{0,3}\d{4,})\s*$", title)
            if m:
                pid, title = m.group(1), title[: m.start()]
        out.append(posting(
            title=title, posting_id=pid,
            unit=cell("job-search-results-department"),
            employment_type=cell("job-search-results-employment-type"),
            location=cell("job-search-results-location"),
            closes_at=parse_date(cell("job-search-results-closing-at")),
            source_url=urljoin(base, tr.get("data-job-url") or a["href"]),
        ))
    for card in soup.select("article.job-search-results-card-col, div.job-search-results-card"):
        if card.find_parent("article", class_="job-search-results-card-col") and card.name != "article":
            continue
        a = card.select_one(".job-search-results-card-title a[href]") or card.find("a", href=True)
        if not a:
            continue

        def comp(cls):
            items = [li.get_text(" ", strip=True) for li in card.select(f"li.job-component-{cls}")]
            return ", ".join(x for x in items if x) or None

        out.append(posting(
            title=a.get_text(" ", strip=True), posting_id=comp("requisition-identifier"),
            unit=comp("department"), employment_type=comp("employment-type"), location=comp("location"),
            closes_at=parse_date(comp("closing-at") or comp("closing-date")),
            source_url=urljoin(base, a["href"]),
        ))
    nxt = None
    cur = re.search(r"[?&]page=(\d+)", base)
    cur_n = int(cur.group(1)) if cur else 1
    for a in soup.find_all("a", href=True):
        m = re.search(r"[?&]page=(\d+)", a["href"])
        if m and int(m.group(1)) == cur_n + 1:
            nxt = urljoin(base, a["href"])
            break
    return out, nxt


# --- PageUp (classic: /<locale>/listing/) ---

def parse_pageup_classic(html: str, base: str) -> tuple[list[dict], str | None]:
    soup = BeautifulSoup(html, "html.parser")
    out = []
    for a in soup.select("a.job-link"):
        tr = a.find_parent("tr")
        href = urljoin(base, a["href"])
        m = re.search(r"/job/(\d+)", href)
        loc = tr.select_one(".location") if tr else None
        close = tr.select_one(".closing-date") if tr else None
        close_val = None
        if close is not None:
            t = close.find("time")
            close_val = (t.get("datetime") if t else None) or close.get_text(" ", strip=True)
        out.append(posting(
            title=a.get_text(" ", strip=True), posting_id=m.group(1) if m else None,
            location=loc.get_text(" ", strip=True) if loc else None,
            closes_at=parse_date(close_val), source_url=href,
        ))
    nxt = None
    more = soup.select_one("a.more-link, a#more, a[class*=more]")
    if more and more.get("href") and "page=" in more["href"]:
        nxt = urljoin(base, more["href"])
    else:
        cur = re.search(r"[?&]page=(\d+)", base)
        cur_n = int(cur.group(1)) if cur else 1
        for a2 in soup.find_all("a", href=True):
            m2 = re.search(r"[?&]page=(\d+)", a2["href"])
            if m2 and int(m2.group(1)) == cur_n + 1 and "listing" in a2["href"]:
                nxt = urljoin(base, a2["href"])
                break
    return out, nxt


def collect_pageup(school: dict) -> ConnectorResult:
    url = school["listing_url"]
    rows, first_html = [], None
    pages, followed = 0, False
    while url and pages < MAX_PAGES:
        r = fetch(url)
        if not r.ok:
            if pages == 0:
                return ConnectorResult(str(r.status))
            break
        if first_html is None:
            first_html = r.text
        classic = "/listing" in r.url
        got, nxt = (parse_pageup_classic if classic else parse_pageup_new)(r.text, r.url)
        if not got and pages == 0:
            search = BeautifulSoup(r.text, "html.parser").find("a", href=re.compile(r"/jobs/search/?$|/en-us/listing/?$"))
            if search and urljoin(r.url, search["href"]) != r.url and not followed:
                url, followed = urljoin(r.url, search["href"]), True
                continue
            return ConnectorResult("no-parseable-listing", listing_html=first_html, listing_base=r.url)
        rows += got
        url = nxt if nxt and nxt != r.url else None
        pages += 1
    return ConnectorResult("ok", rows, listed=len(rows), note=f"{pages} listing page(s)", listing_html=first_html, listing_base=school["listing_url"])


# --- Oracle Recruiting Cloud (Candidate Experience REST) ---

def oracle_endpoint(listing_url: str) -> tuple[str, str, str | None] | None:
    u = urlparse(listing_url)
    m = re.search(r"/sites/([^/?#]+)", u.path)
    if not m:
        return None
    loc = parse_qs(u.query).get("selectedLocationsFacet", [None])[0]
    return f"https://{u.netloc}", m.group(1), loc


def parse_oracle_list(data: dict, base: str, site: str) -> tuple[int, list[dict]]:
    items = data.get("items") or [{}]
    it = items[0]
    out = []
    for r in it.get("requisitionList") or []:
        out.append(posting(
            title=r.get("Title"), location=r.get("PrimaryLocation"), posted_at=parse_date(r.get("PostedDate")),
            closes_at=parse_date(r.get("PostingEndDate")), posting_id=str(r.get("Id")) if r.get("Id") else None,
            employment_type=r.get("JobSchedule"), unit=r.get("Department") or r.get("Organization"),
            source_url=f"{base}/hcmUI/CandidateExperience/en/sites/{site}/job/{r.get('Id')}",
        ))
    return int(it.get("TotalJobsCount") or 0), out


def parse_oracle_detail(data: dict) -> dict:
    it = (data.get("items") or [{}])[0]
    text = " ".join(BeautifulSoup(it.get(k) or "", "html.parser").get_text(" ", strip=True)
                    for k in ("ExternalDescriptionStr", "ExternalResponsibilitiesStr", "ExternalQualificationsStr"))
    lo, hi, unit = salary_from_text(text)
    return {k: v for k, v in {
        "title": it.get("Title"), "employment_type": it.get("JobSchedule"),
        "unit": it.get("Department") or it.get("Organization") or it.get("Category"),
        "location": it.get("PrimaryLocation"),
        "posted_at": parse_date(it.get("ExternalPostedStartDate")),
        "closes_at": parse_date(it.get("ExternalPostedEndDate")),
        "salary_min": lo, "salary_max": hi, "salary_unit": unit,
    }.items() if v is not None}


def collect_oracle(school: dict) -> ConnectorResult:
    ep = oracle_endpoint(school["listing_url"]) or oracle_endpoint(school.get("feed_url") or "")
    if not ep:
        return ConnectorResult("unsupported-url")
    base, site, loc = ep
    found, offset, total = [], 0, None
    while True:
        finder = f"findReqs;siteNumber={site},facetsList=LOCATIONS,limit=25,offset={offset},keyword=%22football%22,sortBy=POSTING_DATES_DESC"
        if loc:
            finder += f",selectedLocationsFacet={loc}"
        r = fetch(f"{base}/hcmRestApi/resources/latest/recruitingCEJobRequisitions?onlyData=true&expand=requisitionList&finder={finder}",
                  accept="application/json")
        if not r.ok:
            return ConnectorResult(str(r.status))
        t, rows = parse_oracle_list(r.json(), base, site)
        total = t if total is None else total
        found += rows
        offset += 25
        if not rows or offset >= total or offset >= 200:
            break
    return ConnectorResult("ok", found, listed=total or 0, note="keyword search 'football'")


def enrich_oracle(p: dict, school: dict) -> dict:
    ep = oracle_endpoint(school["listing_url"]) or oracle_endpoint(school.get("feed_url") or "")
    if not ep or not p.get("posting_id"):
        return p
    base, site, _ = ep
    r = fetch(f"{base}/hcmRestApi/resources/latest/recruitingCEJobRequisitionDetails?expand=all&onlyData=true"
              f"&finder=ById;Id=%22{quote(p['posting_id'])}%22,siteNumber={site}", accept="application/json")
    if r.ok:
        p.update(parse_oracle_detail(r.json()))
    return p


# --- RSS (Taleo career-section feed, Avature feed) ---

def parse_rss(xml: str) -> list[dict]:
    soup = BeautifulSoup(xml, "xml")
    out = []
    for it in soup.find_all("item"):
        link = it.find("link").get_text(strip=True) if it.find("link") else None
        pid = None
        if link:
            q = parse_qs(urlparse(link).query)
            pid = (q.get("job") or q.get("id") or [None])[0]
            if not pid:
                m = re.search(r"/(\d{3,})(?:/|$)", urlparse(link).path)
                pid = m.group(1) if m else None
        out.append(posting(
            title=it.find("title").get_text(strip=True) if it.find("title") else None,
            posted_at=parse_date(it.find("pubDate").get_text(strip=True) if it.find("pubDate") else None),
            posting_id=pid, source_url=link,
        ))
    return out


def taleo_feed_url(listing_html: str, listing_url: str) -> str | None:
    m = re.search(r"portalNo:\s*'(\d+)'", listing_html) or re.search(r"portal=(\d+)", listing_html) or re.search(r"portal=(\d+)", listing_url)
    if not m:
        return None
    u = urlparse(listing_url)
    return (f"https://{u.netloc}/careersection/feed/joblist.rss?lang=en&portal={m.group(1)}"
            "&searchtype=3&f=null&s=3|D&a=null&multiline=true")


def collect_taleo(school: dict) -> ConnectorResult:
    r = fetch(school["listing_url"])
    if not r.ok:
        return ConnectorResult(str(r.status))
    feed = taleo_feed_url(r.text, school["listing_url"])
    if not feed:
        return ConnectorResult("no-feed-found", listing_html=r.text, listing_base=r.url)
    f = fetch(feed, accept="application/rss+xml")
    if not f.ok:
        return ConnectorResult(str(f.status), listing_html=r.text, listing_base=r.url)
    rows = parse_rss(f.text)
    return ConnectorResult("ok", rows, listed=len(rows), note="career-section RSS (recent postings only)",
                           listing_html=r.text, listing_base=r.url)


def tbe_feed_url(listing_url: str) -> str | None:
    """Taleo Business Edition job feed for a career website: .../ats/servlet/Rss?org=<ORG>&cws=<N>."""
    u = urlparse(listing_url)
    q = parse_qs(u.query)
    m = re.match(r"(/[a-z0-9]+)/ats/", u.path)
    if "tbe.taleo.net" not in u.netloc or not m or not q.get("org") or not q.get("cws"):
        return None
    return f"https://{u.netloc}{m.group(1)}/ats/servlet/Rss?org={q['org'][0]}&cws={q['cws'][0]}"


def collect_tbe(school: dict) -> ConnectorResult:
    feed = tbe_feed_url(school["listing_url"])
    if not feed:
        return ConnectorResult("unsupported-url")
    f = fetch(feed, accept="application/rss+xml")
    if not f.ok:
        return ConnectorResult(str(f.status))
    rows = parse_rss(f.text)
    for r in rows:
        if r.get("source_url") and not r.get("posting_id"):
            r["posting_id"] = (parse_qs(urlparse(r["source_url"]).query).get("rid") or [None])[0]
    return ConnectorResult("ok", rows, listed=len(rows), note="Taleo Business job feed (RSS)")


def collect_rss(school: dict) -> ConnectorResult:
    feed = school.get("rss_url") or school.get("feed_url")
    r = fetch(school["listing_url"])
    if not r.ok:
        return ConnectorResult(str(r.status))
    f = fetch(feed, accept="application/rss+xml")
    if not f.ok:
        return ConnectorResult(str(f.status))
    rows = parse_rss(f.text)
    return ConnectorResult("ok", rows, listed=len(rows), note="RSS feed", listing_html=r.text, listing_base=r.url)


# --- generic server-rendered job list (school pages, small ATSs) ---

JOB_HREF_RX = re.compile(r"job|posting|position|career|opening|vacanc|requisition|employment|apply|jobdetail|/jobs?/", re.I)
NAV_TEXT_RX = re.compile(r"^(home|jobs?|careers?|search|apply|login|log in|sign in|benefits|faq|help|contact|next|previous|more|view all|employment)$", re.I)


def parse_html_links(html: str, base: str) -> tuple[int, list[dict]]:
    """(number of job-like links, postings for the links whose text reads like a job title)."""
    soup = BeautifulSoup(html, "html.parser")
    for bad in soup(["nav", "header", "footer", "script", "style"]):
        bad.decompose()
    seen, jobs, n = set(), [], 0
    for a in soup.find_all("a", href=True):
        text = a.get_text(" ", strip=True)
        href = urljoin(base, a["href"])
        if href in seen or not (4 <= len(text) <= 160) or NAV_TEXT_RX.match(text):
            continue
        if not JOB_HREF_RX.search(a["href"]):
            continue
        seen.add(href)
        n += 1
        q = parse_qs(urlparse(href).query)
        pid = next((q[k][0] for k in ("JobOpeningId", "jobId", "JOBID", "id", "job", "posting") if k in q), None)
        jobs.append(posting(title=text, posting_id=pid, source_url=href))
    return n, jobs


def collect_html_links(school: dict) -> ConnectorResult:
    url = school.get("feed_url") if (school.get("feed_url") or "").startswith("http") and "rss" not in (school.get("feed_type") or "") else school["listing_url"]
    r = fetch(url)
    if not r.ok:
        return ConnectorResult(str(r.status))
    n, rows = parse_html_links(r.text, r.url)
    if n < 3:
        return ConnectorResult("no-parseable-listing", listing_html=r.text, listing_base=r.url,
                               note="page is rendered by JavaScript or lists no postings as links")
    return ConnectorResult("ok", rows, listed=n, note="links on a server-rendered list page", listing_html=r.text, listing_base=r.url)


def enrich_html(p: dict, school: dict) -> dict:
    if not p.get("source_url"):
        return p
    r = fetch(p["source_url"])
    if r.ok:
        facts = detail_facts(r.text)
        for k, v in facts.items():
            if p.get(k) in (None, ""):
                p[k] = v
    return p


# --- BambooHR (public careers list JSON) ---

def bamboohr_base(listing_url: str) -> str | None:
    u = urlparse(listing_url)
    return f"https://{u.netloc}" if u.netloc.endswith(".bamboohr.com") else None


def parse_bamboohr_list(data: dict, base: str) -> list[dict]:
    out = []
    for r in data.get("result") or []:
        loc = r.get("location") or {}
        where = ", ".join(x for x in (loc.get("city"), loc.get("state")) if x) or None
        out.append(posting(
            title=r.get("jobOpeningName"), unit=r.get("departmentLabel"), employment_type=r.get("employmentStatusLabel"),
            location=where, posting_id=str(r["id"]) if r.get("id") is not None else None,
            source_url=f"{base}/careers/{r['id']}" if r.get("id") is not None else None,
        ))
    return out


def collect_bamboohr(school: dict) -> ConnectorResult:
    base = bamboohr_base(school["listing_url"])
    if not base:
        return ConnectorResult("unsupported-url")
    r = fetch(f"{base}/careers/list", accept="application/json")
    if not r.ok:
        return ConnectorResult(str(r.status))
    rows = parse_bamboohr_list(r.json(), base)
    return ConnectorResult("ok", rows, listed=len(rows), note="careers list JSON")


def enrich_bamboohr(p: dict, school: dict) -> dict:
    base = bamboohr_base(school["listing_url"])
    if not base or not p.get("posting_id"):
        return p
    r = fetch(f"{base}/careers/{p['posting_id']}/detail", accept="application/json")
    if r.ok:
        try:
            j = (r.json().get("result") or {}).get("jobOpening") or {}
        except (ValueError, AttributeError):
            return p
        p["posted_at"] = p.get("posted_at") or parse_date(j.get("datePosted"))
        lo, hi, unit = salary_from_text(BeautifulSoup(j.get("description") or "", "html.parser").get_text(" ", strip=True))
        if lo is not None and p.get("salary_min") is None:
            p.update(salary_min=lo, salary_max=hi, salary_unit=unit)
    return p


# --- sitemaps published in a job site's robots.txt (a supplementary pass) ---
# List pages show one page of results at a time (some sites challenge deeper pages) and some sites are
# JavaScript-only, but many job hosts publish every open posting in a sitemap for crawlers. Posting URLs
# carry the title as a slug, so only the football-looking ones are fetched.

JOB_HOST_RX = re.compile(r"^(www\.)?(jobs|careers|employment|explore\.jobs|hrjobs|jobslist)\.[a-z0-9.-]+\.edu$", re.I)
SITEMAP_SKIP_RX = re.compile(r"page|search|categor|blog|news|landing|location|department|team", re.I)
MAX_SITEMAP_FILES = 12


def sitemap_host_ok(host: str) -> bool:
    """Job hosts of a school (jobs.x.edu, careers.x.edu, ...). Workday/Oracle/Taleo tenants are read by
    their search APIs instead, and a school's main site map is the whole web site."""
    return bool(JOB_HOST_RX.match(host or ""))


def sitemap_locs(xml: str) -> tuple[list[str], list[str]]:
    """(child sitemaps, page URLs) from a sitemap index or url set."""
    locs = [htmllib.unescape(x).strip() for x in re.findall(r"<loc>\s*([^<]+?)\s*</loc>", xml)]
    if re.search(r"<sitemapindex", xml[:2000], re.I):
        return locs, []
    return [], locs


def slug_text(url: str) -> str:
    path = urlparse(url).path
    return re.sub(r"[-_/+]+", " ", re.sub(r"%[0-9A-Fa-f]{2}", " ", path)).strip()


def slug_is_football(url: str) -> bool:
    t = slug_text(url)
    if not (FOOTBALL_RX.search(t) or FOOTBALL_ONLY_RX.search(t)):
        return False
    return not re.search(r"flag football|women s|womens", t, re.I)


def slug_matches_city(url: str, city: str | None) -> bool:
    if not city:
        return False
    c = re.sub(r"[^a-z0-9]+", " ", city.lower()).strip()
    return f" {c} " in f" {slug_text(url).lower()} "


def sitemap_urls(host: str) -> tuple[str, list[str]]:
    """('ok'|reason, posting-like URLs) from the sitemaps the host's robots.txt lists."""
    probe = fetch(f"https://{host}/robots.txt")
    if not probe.ok:
        return str(probe.status), []
    rp = Robots(probe.text)
    if not rp.sitemaps:
        return "no-sitemap", []
    queue, seen, urls, files = list(rp.sitemaps[:4]), set(), [], 0
    while queue and files < MAX_SITEMAP_FILES:
        sm = queue.pop(0)
        if sm in seen or _host(sm) != host:
            continue
        seen.add(sm)
        r = fetch(sm, accept="application/xml")
        files += 1
        if not r.ok:
            continue
        kids, locs = sitemap_locs(r.text)
        queue += [k for k in kids if not SITEMAP_SKIP_RX.search(urlparse(k).path.rsplit("/", 1)[-1])]
        urls += locs
    return "ok", urls


def strip_req_suffix(title: str | None) -> tuple[str | None, str | None]:
    """'ASSISTANT FOOTBALL COACH NS9795' -> ('ASSISTANT FOOTBALL COACH', 'NS9795')."""
    if not title:
        return title, None
    m = re.search(r"\s*[-(]?\s*\b([A-Z]{1,4}-?\d{4,}|\d{5,})\)?\s*$", title)
    if m and m.start() > 5:
        return title[: m.start()].strip(" -"), m.group(1)
    return title, None


def collect_sitemap_postings(school: dict, host_schools: list[dict]) -> tuple[str, list[dict]]:
    """Football postings for a school from its job host's sitemap. On a host shared by several schools
    (a system job site), a URL goes to the school whose city is in its slug or posting location."""
    host = _host(school.get("listing_url") or "")
    if not sitemap_host_ok(host):
        return "not-a-job-host", []
    status, urls = sitemap_urls(host)
    if status != "ok":
        return status, []
    shared = len(host_schools) > 1
    out = []
    for u in dict.fromkeys(urls):
        if not slug_is_football(u):
            continue
        r = fetch(u)
        if not r.ok:
            continue
        facts = detail_facts(r.text)
        title, pid = strip_req_suffix(facts.pop("title", None))
        if not title:
            continue
        city = (school.get("city") or "").lower()
        if shared and not (slug_matches_city(u, city) or (city and city in (facts.get("location") or "").lower())):
            continue
        out.append(posting(title=title, posting_id=pid, source_url=r.url, **{k: v for k, v in facts.items() if k in (
            "location", "employment_type", "salary_min", "salary_max", "salary_unit", "posted_at", "closes_at")}))
    return "ok", out


CONNECTORS = {
    "workday": (collect_workday, enrich_workday),
    "pageup": (collect_pageup, enrich_html),
    "oracle_cloud": (collect_oracle, enrich_oracle),
    "taleo": (collect_taleo, enrich_html),
    "rss": (collect_rss, enrich_html),
    "html_links": (collect_html_links, enrich_html),
    "bamboohr": (collect_bamboohr, enrich_bamboohr),
    "taleo_business": (collect_tbe, enrich_html),
}

# ---------------------------------------------------------------------------
# school plan


def canonical_platform(row: dict) -> str:
    p = (row.get("platform") or "unknown").lower()
    url = (row.get("listing_url") or "").lower()
    feed = (row.get("feed_type") or "").lower()
    if "myworkdayjobs.com" in url:
        return "workday"
    if "peopleadmin" in p or "peopleadmin.com" in url:
        return "peopleadmin"
    if "neogov" in p or "schooljobs.com" in url or "governmentjobs.com" in url:
        return "neogov"
    if "pageup" in p:
        return "pageup"
    if "oraclecloud" in url or "oraclegovcloud" in url or p in ("oracle_cloud", "oracle_hcm") or "oracle recruiting" in p or "oracle hcm" in p:
        return "oracle_cloud"
    if "taleo.net/careersection" in url:
        return "taleo"
    if "tbe.taleo.net" in url:
        return "taleo_business"
    if "rss" in feed and (row.get("feed_url") or "").startswith("http"):
        return "rss"
    for key, name in (("peoplesoft", "peoplesoft"), ("cornerstone", "cornerstone"), ("csod", "cornerstone"),
                      ("successfactors", "successfactors"), ("icims", "icims"), ("interview", "interviewexchange"),
                      ("adp", "adp"), ("paycom", "paycom"), ("usajobs", "usajobs"), ("avature", "avature"),
                      ("workday", "workday"), ("custom", "custom"), ("unknown", "unknown")):
        if key in p:
            return name
    return re.sub(r"[^a-z0-9]+", "_", p.split("(")[0].strip()) or "unknown"


HTML_LIST_PLATFORMS = (
    "custom", "taleo_business", "jazzhr", "applicantpro", "easyhrweb", "clearcompany_hrmdirect", "hrmdirect",
    "greentree", "igreentree", "keldair_custom", "aps", "jobaps", "hiretouch", "interfolio_faculty_staff_eiu_hosted_list",
    "successfactors", "interviewexchange",
)


def connector_for(platform: str, row: dict) -> str | None:
    url = (row.get("listing_url") or "").lower()
    if platform == "workday":
        return "workday" if ("myworkdayjobs.com" in url or "myworkdaysite.com/recruiting/" in url) else None
    if platform == "oracle_cloud":
        return platform if ("/sites/" in url or "/sites/" in (row.get("feed_url") or "")) else None
    if platform in ("pageup", "taleo", "rss"):
        return platform if url else None
    if platform == "avature":
        return "rss" if row.get("rss_url") else None
    if platform == "taleo_business" and tbe_feed_url(row.get("listing_url") or ""):
        return "taleo_business"
    if platform == "bamboohr":
        return "bamboohr" if ".bamboohr.com" in url else None
    # PeopleSoft fluid candidate gateways, Cornerstone, iCIMS (Jibe), Paycom, ADP and UKG are JavaScript apps
    # with no public feed, so only plain list pages get the generic connector.
    if platform in HTML_LIST_PLATFORMS:
        return "html_links"
    if platform == "peoplesoft" and "hrs_cg_search" not in url and "/psc/" not in url and "/psp/" not in url:
        return "html_links"  # a school page that lists PeopleSoft postings as links (VCSU, Minot State)
    return None


NO_CONNECTOR_REASON = {
    "peoplesoft": "PeopleSoft fluid candidate gateway: stateful JavaScript/postback pages with no public feed",
    "cornerstone": "Cornerstone career site is a JavaScript app backed by an undocumented token-gated API",
    "icims": "iCIMS/Jibe career site is rendered by JavaScript",
    "adp": "ADP Workforce Now career center is a JavaScript app with an undocumented API",
    "paycom": "Paycom career page is a JavaScript app",
    "usajobs": "USAJOBS Search API requires a registered API key (not configured)",
    "interviewexchange": "Interview Exchange: robots/403 block or JavaScript listing",
    "avature": "Avature site without a confirmed feed URL",
    "unknown": "no job platform identified (blocked site or no employment link)",
    "phenom": "Phenom career site is rendered by JavaScript (its sitemap is read instead)",
    "kenexa_brassring": "BrassRing career site is a JavaScript app",
    "oracle_selectminds": "SelectMinds list has no keyword feed and its sitemap lists no postings",
    "ellucian": "Ellucian applicant site is a JavaScript app",
}


def load_plan() -> list[dict]:
    rows: dict[str, list[dict]] = {}
    for f in sorted(glob.glob(str(JOBS_WORK / "platforms_*.json"))):
        for r in json.loads(Path(f).read_text()):
            rows.setdefault(r["id"], []).append(r)
    plan = []
    for sid, rs in rows.items():
        ro = [r.get("robots_ok") for r in rs]
        te = [r.get("terms_ok") for r in rs]
        best = max(rs, key=lambda r: (bool(r.get("feed_url")), r.get("robots_ok") is True, r.get("terms_ok") is True,
                                      canonical_platform(r) not in ("unknown", "custom")))
        rss_url = None
        for r in rs:  # an RSS URL recorded in feed_type by a discovery pass
            ft = r.get("feed_type") or ""
            m = re.search(r"https?://[^\s)]+", ft)
            if m and "rss" in ft.lower() and "disallowed" not in ft:
                rss_url = m.group(0)
                break
        if rss_url is None and "rss" in (best.get("feed_type") or "").lower() and (best.get("feed_url") or "").startswith("http"):
            rss_url = best["feed_url"]
        platform = canonical_platform(best)
        plan.append({
            "id": sid, "platform": platform, "platform_label": best.get("platform"),
            "listing_url": best.get("listing_url"), "feed_url": best.get("feed_url"), "feed_type": best.get("feed_type"), "rss_url": rss_url,
            "robots_ok": False if False in ro else (True if True in ro else None),
            "terms_ok": False if False in te else (True if True in te else None),
        })
    return sorted(plan, key=lambda s: s["id"])


# ---------------------------------------------------------------------------
# run


KEEP_UPPER = {"QB", "QBS", "RB", "WR", "TE", "OL", "DL", "LB", "DB", "ST", "GA", "QC", "S&C", "II", "III", "IV", "NCAA", "FBS", "FCS", "A&M"}
SMALL_WORDS = {"of", "and", "for", "the", "in", "at", "to", "a", "an", "or", "with"}


def tidy_title(t: str | None) -> str | None:
    """A title posted in capitals ('ASSISTANT FOOTBALL COACH') in title case; mixed case is left alone."""
    if not t or not t.isupper():
        return t
    words = t.split()
    out = []
    for i, w in enumerate(words):
        if w in KEEP_UPPER:
            out.append(w)
        elif i and w.lower() in SMALL_WORDS:
            out.append(w.lower())
        else:
            out.append("-".join(x[:1].upper() + x[1:].lower() for x in w.split("-")))
    return " ".join(out)


def finalize(p: dict, school: dict, group: str, fetched_at: str) -> dict:
    return {
        "org_id": school["id"], "title": tidy_title(p.get("title")), "role_group": group, "unit": p.get("unit"),
        "employment_type": p.get("employment_type"), "location": p.get("location"),
        "salary_min": p.get("salary_min"), "salary_max": p.get("salary_max"), "salary_unit": p.get("salary_unit"),
        "posted_at": p.get("posted_at"), "closes_at": p.get("closes_at"), "posting_id": p.get("posting_id"),
        "source_url": p.get("source_url"), "platform": school["platform"], "fetched_at": fetched_at,
    }


HOST_SCHOOLS: dict[str, list[dict]] = {}  # listing host -> plan rows on it (set by main)


def norm_url(u: str | None) -> str:
    if not u:
        return ""
    x = urlparse(u)
    return f"{x.netloc.lower()}{x.path.rstrip('/').lower()}"


def is_expired(p: dict, today: dt.date | None = None) -> bool:
    """A posting whose stated closing date has passed. Postings without one stay (open until filled)."""
    c = p.get("closes_at")
    return bool(c) and c < (today or TODAY).isoformat()


def run_school(school: dict) -> tuple[dict, list[dict]]:
    cov = {k: school.get(k) for k in ("id", "platform", "platform_label", "listing_url", "robots_ok", "terms_ok")}
    if school["robots_ok"] is False:
        return cov | {"status": "skipped", "reason": "robots.txt disallows the listing (discovery)"}, []
    if school["platform"] in VENDOR_TERMS_FORBID:
        return cov | {"status": "skipped", "reason": VENDOR_TERMS_FORBID[school["platform"]]}, []
    if school["terms_ok"] is False:
        return cov | {"status": "skipped", "reason": "terms of use forbid automated access (discovery)"}, []
    conn = connector_for(school["platform"], school) if school.get("listing_url") else None
    postings, listed, notes = [], 0, []
    listing_html = listing_base = None
    fail_status, fail_reason = None, None
    if conn:
        cov["connector"] = conn
        collect, _ = CONNECTORS[conn]
        try:
            res = collect(school)
        except (ValueError, KeyError, TypeError) as e:  # unexpected payload shape
            res = ConnectorResult(f"parse error: {type(e).__name__}: {e}")
        if res.status == "ok":
            postings, listed = res.postings, res.listed
            notes.append(res.note)
            listing_html, listing_base = res.listing_html, res.listing_base
        else:
            fail_status = "error" if res.status.startswith("parse error") else "not-read"
            fail_reason = res.status + (f" ({res.note})" if res.note else "")
    else:
        fail_status = "no-connector"
        fail_reason = NO_CONNECTOR_REASON.get(school["platform"], f"no connector for platform '{school['platform']}'")
    sm_status, sm_posts = "not-a-job-host", []
    host = _host(school.get("listing_url") or "")
    if host and sitemap_host_ok(host):
        sm_status, sm_posts = collect_sitemap_postings(school, HOST_SCHOOLS.get(host, [school]))
        cov["sitemap"] = sm_status
        if sm_status == "ok":
            notes.append(f"sitemap: {len(sm_posts)} football-looking posting URL(s)")
    if fail_status and sm_status != "ok":
        return cov | {"status": fail_status, "reason": fail_reason}, []
    # terms of use linked from the listing page (API connectors fetch the page the user would visit)
    if listing_html is None:
        lr = fetch(school["listing_url"])
        listing_html, listing_base = (lr.text, lr.url) if lr.ok else ("", school["listing_url"])
    verdict, evidence = check_terms(listing_html, listing_base or school["listing_url"])
    cov["terms_scan"] = verdict
    if verdict == "forbids":
        return cov | {"status": "skipped", "reason": f"terms of use forbid automated access: {evidence}"}, []
    fetched_at = dt.datetime.now(dt.timezone.utc).replace(microsecond=0).isoformat()
    out, seen, expired = [], set(), 0
    enrich = CONNECTORS[conn][1] if conn else (lambda p, s: p)
    for p, from_sitemap in [(x, False) for x in postings] + [(x, True) for x in sm_posts]:
        g = role_group(p.get("title") or "", p.get("unit"))
        if not g:
            continue
        if not from_sitemap:
            p = enrich(dict(p), school)
            g = role_group(p.get("title") or "", p.get("unit")) or g
        keys = {k for k in (p.get("posting_id") and f"id:{p['posting_id']}", norm_url(p.get("source_url"))) if k}
        if keys & seen:
            continue
        seen |= keys
        if is_expired(p):
            expired += 1
            continue
        out.append(finalize(p, school, g, fetched_at))
    extra = {"listed": listed, "football_postings": len(out), "note": "; ".join(n for n in notes if n)}
    if expired:
        extra["expired_dropped"] = expired
    if fail_status:
        extra["connector_status"] = f"{fail_status}: {fail_reason}"
    return cov | {"status": "covered"} | extra, out


def attach_orgs(jobs: list[dict], registry: list[dict] | None = None, orgs=None) -> list[dict]:
    """Map each posting's registry program id to the app's organization id and carry the
    registry's name, state and level, so a program missing from data/organizations.json
    (some NJCAA schools) can still be shown under its own name. Idempotent."""
    if registry is None:
        registry = json.loads((ROOT / "work" / "registry.json").read_text())
    if orgs is None:
        import identity
        orgs = identity.build_orgs()
    reg = {r["id"]: r for r in registry}
    out = []
    for j in jobs:
        pid = j.get("program_id") or j["org_id"]
        r = reg.get(pid, {})
        oid = orgs.of_program(pid)
        out.append(j | {
            "program_id": pid,
            "org_id": None if not oid or oid.startswith(("n:", "prog:")) else oid,
            "org_name": r.get("name"), "org_short_name": r.get("short_name"),
            "org_state": r.get("state"), "org_level": r.get("division"),
        })
    return out


def main(argv: list[str]) -> None:
    global CACHE_ONLY
    CACHE_ONLY = "--cache-only" in argv
    only = None
    if "--only" in argv:
        only = set(argv[argv.index("--only") + 1].split(","))
    load_blocked()
    registry = json.loads((ROOT / "work" / "registry.json").read_text())
    reg = {r["id"]: r for r in registry}
    plan = []
    excluded = []
    for s in load_plan():
        s["city"] = reg.get(s["id"], {}).get("city")
        if s["id"] in SERVICE_ACADEMIES:
            excluded.append({k: s.get(k) for k in ("id", "platform", "platform_label", "listing_url")} | {
                "status": "excluded", "reason": "federal service academy (USAJOBS is out of scope)"})
        else:
            plan.append(s)
    HOST_SCHOOLS.clear()
    for s in plan:
        h = _host(s.get("listing_url") or "")
        if h:
            HOST_SCHOOLS.setdefault(h, []).append(s)
    if only:
        plan = [s for s in plan if s["id"] in only]
        excluded = []
    registry_ids = set(reg)
    coverage, jobs = list(excluded), []
    with cf.ThreadPoolExecutor(max_workers=12) as ex:
        futs = {ex.submit(run_school, s): s for s in plan}
        for i, fut in enumerate(cf.as_completed(futs), 1):
            s = futs[fut]
            try:
                cov, js = fut.result()
            except Exception as e:  # keep the run going; the school is reported as an error
                cov, js = {"id": s["id"], "platform": s["platform"], "status": "error", "reason": f"{type(e).__name__}: {e}"}, []
            cov["in_registry"] = s["id"] in registry_ids
            coverage.append(cov)
            jobs += js
            print(f"[{i}/{len(plan)}] {s['id']:<40} {s['platform']:<16} {cov['status']:<12} {cov.get('reason') or ''} "
                  f"{('jobs=' + str(len(js))) if js else ''}", flush=True)
    save_blocked()
    coverage.sort(key=lambda c: c["id"])
    if not only and OUT.exists():
        kept = carry_forward(json.loads(OUT.read_text()), coverage)
        if kept:
            print(f"carried forward {len(kept)} posting(s) from schools that could not be read today")
        jobs += kept
    jobs = attach_orgs(jobs, registry)
    jobs.sort(key=lambda j: (j["program_id"], j["title"] or ""))
    COVERAGE.write_text(json.dumps(coverage, indent=1))
    if not only:
        OUT.write_text(json.dumps(jobs, indent=1))
        STATUS_OUT.write_text(json.dumps(school_status(coverage, jobs, reg), indent=1) + "\n")
    else:
        (JOBS_WORK / "jobs_only.json").write_text(json.dumps(jobs, indent=1))
    summarize(coverage, jobs)


# Temporary failures: a posting read on an earlier day from one of these schools is kept while its
# stated closing date is still ahead. Nothing is retried or worked around; the earlier read stands.
TEMPORARY_FAILURE_RX = re.compile(r"blocked-challenge|blocked-4\d\d|host-backoff|robots-unreachable|error|^\d{3}\b")


def carry_forward(previous: list[dict], coverage: list[dict], today: dt.date | None = None) -> list[dict]:
    """Earlier postings of schools that were not read this run (bot challenge, outage), kept only when
    they state a closing date that has not passed. Open-until-filled postings are not carried: we
    cannot tell they are still open."""
    today = today or TODAY
    by_id = {c["id"]: c for c in coverage}
    out = []
    for j in previous:
        c = by_id.get(j.get("program_id") or j.get("org_id"))
        if not c or c["status"] == "covered" or not TEMPORARY_FAILURE_RX.search(c.get("reason") or ""):
            continue
        if not j.get("closes_at") or j["closes_at"] < today.isoformat():
            continue
        keep = {k: v for k, v in j.items() if k not in ("org_id", "org_name", "org_short_name", "org_state", "org_level")}
        keep["org_id"] = keep.get("program_id")
        out.append(keep)
    return out


def school_status(coverage: list[dict], jobs: list[dict], reg: dict) -> list[dict]:
    """The per-school status file: which job system each public school uses, what was read, what
    was found and anything that stopped us (robots.txt, terms, bot challenges, JavaScript-only sites)."""
    n = {}
    for j in jobs:
        n[j["program_id"]] = n.get(j["program_id"], 0) + 1
    out = []
    for c in coverage:
        r = reg.get(c["id"], {})
        row = {
            "id": c["id"], "school": r.get("name"), "level": r.get("division"), "state": r.get("state"),
            "system": c.get("platform"), "listing_url": c.get("listing_url"), "status": c["status"],
            "football_postings": n.get(c["id"], 0), "checked_on": TODAY.isoformat(),
        }
        if c.get("reason"):
            row["reason"] = re.sub(r"\s+", " ", c["reason"])[:300]
        for k in ("connector", "listed", "sitemap", "terms_scan", "note", "connector_status", "expired_dropped"):
            if c.get(k) not in (None, ""):
                row[k] = c[k]
        out.append(row)
    return out


def summarize(coverage: list[dict], jobs: list[dict]) -> None:
    from collections import Counter
    st = Counter(c["status"] for c in coverage)
    print("\nschools:", len(coverage), dict(st))
    print("covered by platform:", dict(Counter(c["platform"] for c in coverage if c["status"] == "covered")))
    print("postings by platform:", dict(Counter(j["platform"] for j in jobs)))
    print("postings by role:", dict(Counter(j["role_group"] for j in jobs)))
    reasons = Counter((c["status"], re.sub(r"https?://\S+", "<url>", c.get("reason") or "")[:90]) for c in coverage if c["status"] != "covered")
    for (s, r), n in reasons.most_common(40):
        print(f"  {n:>4} {s:<12} {r}")


if __name__ == "__main__":
    main(sys.argv[1:])
