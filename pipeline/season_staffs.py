"""Past football coaching staffs from the live athletics sites' season roster pages.

Most athletics sites keep every season's roster online, with that season's coaching
staff on it:
  - SIDEARM:  /sports/football/roster/<year> (or /roster/<year>-<yy>); the same site also
    serves /sports/football/coaches/<year>, which lists only that season's staff and is
    a fraction of the size, so it is tried first and the roster page is the fallback;
  - WMT:      /sports/m-footbl/roster/season/<year>/ (or season/<year>-<yy>/);
  - Presto:   /sports/fball/<year>-<yy>/coaches (or .../roster).
The seasons a program actually has are read from the season dropdown on its live roster
page (and the live staff page), never guessed: only URLs the site itself links to (or the
coaches twin of one, on SIDEARM) are requested.

Each season page is parsed with crawl.parse_staff (bio-link pattern widened the way
crawl_pass2 widens it), then filtered so only coaching-staff rows remain: rows whose link
is a player roster link, or whose "title" is a player position/class/height, are dropped.
A page is kept for season Y only if it says it is the Y page (the season label in its
title or headings, or in its final URL); a program whose every season parses to the same
staff as the live page is dropped as "season ignored".

Output: data/season_staffs.json
  [{program_id, season, url, staff: [{name, title, bio_url}]}]
which is the shape of data/archive_staffs.json with `url` in place of
`snapshot_url`/`snapshot_date`.

Politeness (every request goes through crawl.fetch, unchanged: robots.txt, at least one
second between requests to a host, Retry-After, disk cache):
  - programs whose live site answered 403 or disallowed us in robots.txt (staff.json) are
    skipped;
  - a 403, 429, robots refusal or long back-off on any request stops that program/host
    for the rest of the run (it is recorded as "blocked" and never retried around);
  - a small thread pool works on different programs (= different hosts) at once; within a
    program requests are sequential.

Progress is kept per program in pipeline/work/season_staffs/progress.json, so a run can be
stopped at any time and resumed.

Usage:
  python3 -I pipeline/season_staffs.py pilot [--n 20]
  python3 -I pipeline/season_staffs.py run [--budget 14400] [--workers 6]
  python3 -I pipeline/season_staffs.py report
  python3 -I pipeline/season_staffs.py write
"""
import argparse
import concurrent.futures as cf
import json
import re
import sys
import threading
import time
from collections import Counter, defaultdict
from pathlib import Path
from urllib.parse import urljoin, urlparse

sys.path.insert(0, str(Path(__file__).resolve().parent))
import crawl  # noqa: E402

from bs4 import BeautifulSoup  # noqa: E402

ROOT = Path(__file__).resolve().parent
WORK = ROOT / "work"
SS_WORK = WORK / "season_staffs"
PROGRESS = SS_WORK / "progress.json"
OUT = ROOT.parent / "data" / "season_staffs.json"

FIRST_SEASON = 2010
LAST_SEASON = 2025
MAX_CONSECUTIVE_MISSES = 3  # seasons in a row without staff: stop walking back
SPORT_SLUGS = ["football", "fball", "m-footbl", "fb"]

# Fetch outcomes that mean the site does not want us: stop the program (its host).
STOP_STATUSES = {"robots-disallowed", "robots-unreachable", "host-backoff", 403, 429}
BLOCKED_LIVE = {403, "robots-disallowed"}

# Bio links: crawl.COACH_LINK (SIDEARM /coaches/<slug>/<id>, WMT /roster/season/<s>/staff/<slug>)
# widened like crawl_pass2 does (SIDEARM Nextgen /roster/staff/<slug>/<id>, staff directory).
COACH_LINK = re.compile(r"/(coaches|staff-directory|roster/staff|staff)/[^/?#]+/\d+|/roster/season/[^/]+/staff/[^/?#]+")
# Presto coach bios: /sports/fball/2019-20/coaches/john_smith?view=bio
PRESTO_COACH_LINK = re.compile(r"/sports/[^/]+/\d{4}-\d{2}/coaches/[^/?#]+")
# Player links, never staff: SIDEARM /roster/<slug>/<id>, WMT /roster/season/<s>/player/<slug>,
# Presto /<season>/roster/<slug>.
PLAYER_LINK = re.compile(r"/roster/(?!coaches/|staff/|season/)[^/?#]+/\d+/?$|/player/|/\d{4}-\d{2}/roster/[^/?#]+")
# Player-only cell values (height, weight, class year). Position abbreviations are NOT used:
# small-college staff pages list position coaches as "OL" or "DB".
PLAYER_TITLE = re.compile(
    r"^(\d-\d{1,2}|\d{3}( lbs\.?)?|(R-|RS\s*)?(Fr|So|Jr|Sr|Gr)\.?|Freshman|Sophomore|Junior|Senior|Graduate|Redshirt.*)$", re.I)

# Trailing post-nominals on support staff: "Bill Murphy, MA, ATC, LAT", "Olivia Shapiro MS, LAT, ATC".
CREDENTIALS = re.compile(r"(,?\s+(?!(?:JR|SR|II|III|IV)\b)(?:[A-Z]{2,5}|Ph\.?D\.?|M\.?D\.?|M\.?S\.?|M\.?A\.?|Ed\.?D\.?)\.?)+$")

# Link text that names a page or a unit rather than a person ("About the AD", "Football Department").
NOT_A_PERSON = re.compile(r"\b(about|department|staff|directory|athletics|football|coaches|roster|the ad)\b", re.I)

_coach_link_lock = threading.Lock()


class Blocked(Exception):
    """The site refused a request (403, 429, robots, long back-off): stop the program."""


def _fetch(url: str) -> tuple:
    status, final, html = crawl.fetch(url)
    if status in STOP_STATUSES:
        raise Blocked(f"{status} for {url}")
    return status, final, html


def _strip_port(url: str) -> str:
    p = urlparse(url)
    if p.port in (80, 443):
        url = url.replace(f"{p.hostname}:{p.port}", p.hostname, 1)
    return url


# ---------------------------------------------------------------- parsing
def parse_season_staff(html: str, base: str) -> list[dict]:
    """crawl.parse_staff with the widened bio-link pattern, coaching-staff rows only."""
    with _coach_link_lock:  # parse_staff reads crawl.COACH_LINK at call time
        saved = crawl.COACH_LINK
        crawl.COACH_LINK = re.compile(f"{COACH_LINK.pattern}|{PRESTO_COACH_LINK.pattern}")
        try:
            parsed = crawl.parse_staff(html, base)
        finally:
            crawl.COACH_LINK = saved
    _fix_titles(html, base, parsed)
    players = _player_names(html)
    out, seen = [], set()
    for s in parsed:
        url = s["url"]
        name = re.sub(r"\s+", " ", s["name"] or "").strip()
        title = re.sub(r"\s+", " ", s.get("title") or "").strip()
        if title and name != title and name.startswith(title):  # WMT: "Name, ATC Associate AD" / "Name, ATC"
            name, title = title, name[len(title):].strip()
        m = CREDENTIALS.search(name)
        if m and "," in m.group(0) and len(name[:m.start()].split()) >= 2:
            name = name[:m.start()].strip()
        if PLAYER_LINK.search(urlparse(url).path):
            continue
        if title and PLAYER_TITLE.match(title):
            continue
        if not name or len(name) > 60 or re.search(r"\d", name) or NOT_A_PERSON.search(name):
            continue
        if name.lower() in players and not STAFF_WORD.search(title):
            continue  # a player of the same name, listed under staff with only a position ("DE")
        if "/staff-directory/" in url and not title:
            continue  # site chrome ("About the AD"), not a row of the staff list
        key = (name.lower(), title.lower())
        if key in seen:
            continue
        seen.add(key)
        out.append({"name": name, "title": title, "bio_url": url})
    return out


ANCHOR = re.compile(r"<a\b[^>]*\bhref=[\"']([^\"']+)[\"'][^>]*>(.*?)</a>", re.S | re.I)
# A staff title names a job, not only a position group.
STAFF_WORD = re.compile(r"coach|coord|director|assistant|asst|analyst|manager|operations|specialist|trainer|intern|"
                        r"consultant|quality|recruit|strength|video|personnel|chief|staff|graduate|\bGA\b|advisor|"
                        r"administrator|media|physician|equipment|nutrition|chaplain", re.I)


def _player_names(html: str) -> set[str]:
    """Lower-cased names of the players the page links to."""
    out = set()
    for href, inner in ANCHOR.findall(html):
        if PLAYER_LINK.search(href.split("?")[0].split("#")[0]):
            text = re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", inner)).strip().lower()
            if text:
                out.add(text)
    return out


def _fix_titles(html: str, base: str, parsed: list[dict]) -> None:
    """WMT card view: parse_staff takes the card's "__title" element, which is the name link,
    as the title. Read the card's position field instead; a title equal to the name is dropped."""
    need = [s for s in parsed if not s.get("title") or s["title"].strip().lower() == (s["name"] or "").strip().lower()]
    if not need:
        return
    soup = BeautifulSoup(html, "html.parser")
    anchors: dict[str, list] = defaultdict(list)
    for a in soup.select("a[href]"):
        anchors[urljoin(base, a["href"]).split("?")[0]].append(a)
    for s in need:
        title = ""
        for a in anchors.get(s["url"], []):
            node = a
            for _ in range(6):
                node = node.find_parent(["li", "div", "article", "tr"])
                if node is None:
                    break
                el = node.select_one('[class*="position"]')
                text = el.get_text(" ", strip=True) if el else ""
                if text and text.lower() != (s["name"] or "").strip().lower():
                    title = text
                    break
            if title:
                break
        s["title"] = title


def page_says_season(html: str, final: str, label: str) -> bool:
    """The page presents itself as the `label` season (title, headings, selected option, URL)."""
    if label in urlparse(final).path:
        head = html[:400000]
        soup = BeautifulSoup(head, "html.parser")
        texts = [t.get_text(" ", strip=True) for t in soup.select("title, h1, h2, h3, option[selected], [aria-selected=true]")]
        year = label[:4]
        if any(year in t for t in texts):
            return True
        # Some templates print the season nowhere but the URL; accept when no other season is claimed.
        claimed = {m for t in texts for m in re.findall(r"\b(20\d{2})\b", t)}
        return not (claimed - {year})
    return False


# ---------------------------------------------------------------- discovery
SIDEARM_SEASON = r"/roster/(\d{4}(?:-\d{2,4})?)(?=[/?#\"']|$)"
WMT_SEASON = r"/roster/season/(\d{4}(?:-\d{2,4})?)/?(?=[?#\"']|$)"
PRESTO_SEASON = r"/(\d{4}-\d{2})/(?:roster|coaches)(?=[/?#\"']|$)"
DATA_VALUE = re.compile(r"data-value=[\"'](\d{4}(?:-\d{2,4})?)[\"']")


def sport_prefixes(program: dict, staff_row: dict | None) -> list[str]:
    """https://host/sports/<sport> for the live staff page's sport, else the usual slugs."""
    out = []
    url = _strip_port((staff_row or {}).get("url") or "")
    m = re.match(r"(https?://[^/]+(?:/athletics)?/sports/[^/]+)", url)
    if m:
        out.append(m.group(1))
    base = (program.get("athletics_url") or "").rstrip("/")
    if base and not out:
        out += [f"{base}/sports/{s}" for s in SPORT_SLUGS]
    return out


def seasons_in(html: str, prefix: str) -> dict[str, dict]:
    """label -> {kind, url} for every season page of this sport that the page links to."""
    path = re.escape(urlparse(prefix).path)
    found: dict[str, dict] = {}
    for m in re.finditer(path + WMT_SEASON, html):
        found.setdefault(m.group(1), {"kind": "wmt", "url": f"{prefix}/roster/season/{m.group(1)}/"})
    if "/roster/season/" in html:  # WMT dropdown options carry only the label
        for lab in DATA_VALUE.findall(html):
            found.setdefault(lab, {"kind": "wmt", "url": f"{prefix}/roster/season/{lab}/"})
    for m in re.finditer(path + SIDEARM_SEASON, html):
        found.setdefault(m.group(1), {"kind": "sidearm", "url": f"{prefix}/roster/{m.group(1)}"})
    for m in re.finditer(path + PRESTO_SEASON, html):
        found.setdefault(m.group(1), {"kind": "presto", "url": f"{prefix}/{m.group(1)}/coaches"})
    return found


def season_of(label: str) -> int:
    return int(label[:4])


def discover(program: dict, staff_row: dict | None, log: list) -> tuple[str | None, dict[str, dict]]:
    """Find the sport prefix and the season pages it links to. Raises Blocked."""
    for prefix in sport_prefixes(program, staff_row):
        pages = []
        live = (staff_row or {}).get("url")
        if live and live.startswith(("http://", "https://")) and _strip_port(live).startswith(prefix):
            pages.append(live)  # cached by the live crawl
        pages += [u for u in (prefix + "/roster", prefix + "/roster/") if _strip_port(u) not in map(_strip_port, pages)]
        found: dict[str, dict] = {}
        for u in pages:
            status, final, html = _fetch(u)
            log.append(f"seed {u} -> {status}")
            if status != 200 or not html:
                continue
            final_prefix = prefix
            fm = re.match(r"(https?://[^/]+(?:/athletics)?/sports/[^/]+)", _strip_port(final))
            if fm:
                final_prefix = fm.group(1)
            for lab, v in seasons_in(html, final_prefix).items():
                found.setdefault(lab, v)
            if found:
                break
        if found:
            return prefix, found
    return None, {}


def candidates_for(prefix: str, label: str, info: dict, coaches_twin: bool) -> list[str]:
    if info["kind"] == "sidearm":
        twin = f"{prefix}/coaches/{label}"
        return ([twin] if coaches_twin else []) + [info["url"]]
    if info["kind"] == "presto":
        return [f"{prefix}/{label}/coaches", f"{prefix}/{label}/roster"]
    return [info["url"]]


# ---------------------------------------------------------------- one program
def crawl_program(program: dict, staff_row: dict | None) -> dict:
    res = {"program_id": program["id"], "level": program.get("division"), "status": "done",
           "prefix": None, "labels": [], "seasons": [], "failed_seasons": {}, "log": []}
    try:
        prefix, found = discover(program, staff_row, res["log"])
    except Blocked as e:
        res["status"], res["blocked"] = "blocked", str(e)
        return res
    res["prefix"] = prefix
    res["labels"] = sorted(found)
    if not found:
        res["status"] = "no-season-links"
        return res
    by_season: dict[int, tuple[str, dict]] = {}
    for lab, info in sorted(found.items()):  # one label per season, "2019" before "2019-20"
        s = season_of(lab)
        if FIRST_SEASON <= s <= LAST_SEASON and s not in by_season:
            by_season[s] = (lab, info)
    coaches_twin = True
    twin_failures = 0  # consecutive
    misses = 0  # consecutive seasons with no staff, walking back from the newest
    try:
        for season in sorted(by_season, reverse=True):
            if misses >= MAX_CONSECUTIVE_MISSES:
                res["stopped_at"] = season  # older seasons of this site list no staff either
                break
            lab, info = by_season[season]
            reasons = []
            for url in candidates_for(prefix, lab, info, coaches_twin):
                status, final, html = _fetch(url)
                if status != 200 or not html:
                    reasons.append(f"{url}:{status}")
                    ok = False
                else:
                    staff = parse_season_staff(html, final)
                    ok = bool(staff) and page_says_season(html, final, lab)
                    if not ok:
                        reasons.append(f"{url}:{'no-staff-parsed' if not staff else 'not-season-page'}")
                if info["kind"] == "sidearm" and "/coaches/" in url:
                    twin_failures = 0 if ok else twin_failures + 1
                    if twin_failures >= 2:
                        coaches_twin = False  # no /coaches/<year> here (any more): roster pages only
                if ok:
                    res["seasons"].append({"program_id": program["id"], "season": season, "url": final,
                                           "fetched": url, "staff": staff})
                    misses = 0
                    break
            else:
                res["failed_seasons"][str(season)] = reasons
                misses += 1
    except Blocked as e:
        res["status"], res["blocked"] = "blocked-midway", str(e)
    flag_ignored_season(res, staff_row)
    return res


def _names(staff: list[dict]) -> frozenset:
    return frozenset(re.sub(r"\W", "", s["name"].lower()) for s in staff)


def flag_ignored_season(res: dict, staff_row: dict | None) -> None:
    """Drop the seasons when every one of them (3+) is the same staff as the live page: the
    site served its current staff whatever the season in the URL."""
    if len(res["seasons"]) < 3 or not staff_row or not staff_row.get("staff"):
        return
    live = _names(staff_row["staff"])
    if all(_names(s["staff"]) == live for s in res["seasons"]):
        res["dropped_seasons"] = [s["season"] for s in res["seasons"]]
        res["seasons"] = []
        res["status"] = "season-ignored"


# ---------------------------------------------------------------- driver
def load_inputs() -> tuple[list[dict], dict]:
    registry = json.loads((WORK / "registry.json").read_text())
    staff = {r["program_id"]: r for r in json.loads((WORK / "staff.json").read_text())}
    return registry, staff


def load_progress() -> dict:
    return json.loads(PROGRESS.read_text()) if PROGRESS.exists() else {}


_save_lock = threading.Lock()


def save_progress(progress: dict) -> None:
    with _save_lock:
        SS_WORK.mkdir(parents=True, exist_ok=True)
        tmp = PROGRESS.with_suffix(".tmp")
        tmp.write_text(json.dumps(progress, indent=1))
        tmp.replace(PROGRESS)


def eligible(registry: list[dict], staff: dict) -> tuple[list[dict], list[str]]:
    keep, skipped = [], []
    for p in registry:
        row = staff.get(p["id"])
        if row and row.get("status") in BLOCKED_LIVE and not row.get("staff"):
            skipped.append(p["id"])
            continue
        if not p.get("athletics_url") and not (row and row.get("url")):
            continue
        keep.append(p)
    return keep, skipped


def pilot_sample(programs: list[dict], staff: dict, n: int, must: tuple = ()) -> list[dict]:
    """n programs spread over the levels (live staff page first), plus `must`, deterministic."""
    by_id = {p["id"]: p for p in programs}
    out = [by_id[i] for i in must if i in by_id]
    by_level: dict[str, list[dict]] = defaultdict(list)
    for p in sorted(programs, key=lambda p: (not (staff.get(p["id"]) or {}).get("staff"), p["id"])):
        if p["id"] not in must:
            by_level[p.get("division") or "?"].append(p)
    levels = sorted(by_level)
    i = 0
    while len(out) < n and any(by_level.values()):
        lv = levels[i % len(levels)]
        if by_level[lv]:
            idx = (len(out) * 7) % len(by_level[lv])
            out.append(by_level[lv].pop(idx))
        i += 1
    return out


def run_order(programs: list[dict], staff: dict) -> list[dict]:
    """Programs whose live staff page parsed first, levels interleaved, so a run cut short by
    its budget still covers every level."""
    by_level: dict[tuple, list[dict]] = defaultdict(list)
    for p in sorted(programs, key=lambda p: p["id"]):
        has = bool((staff.get(p["id"]) or {}).get("staff"))
        by_level[(not has, p.get("division") or "?")].append(p)
    out = []
    for tier in (False, True):
        queues = [q for (t, _), q in sorted(by_level.items()) if t == tier]
        while any(queues):
            for q in queues:
                if q:
                    out.append(q.pop(0))
    return out


def run(programs: list[dict], staff: dict, budget: float, progress: dict, workers: int,
        retry_unreachable: bool = False) -> str:
    start = time.time()
    todo = [p for p in programs if p["id"] not in progress
            or (retry_unreachable and str(progress[p["id"]].get("blocked", "")).startswith("robots-unreachable"))]
    print(f"{len(todo)} programs to do ({len(programs) - len(todo)} already done)", flush=True)
    done = [0]
    stop = threading.Event()

    def one(p):
        if stop.is_set() or time.time() - start > budget:
            stop.set()
            return
        res = crawl_program(p, staff.get(p["id"]))
        progress[p["id"]] = res
        save_progress(progress)
        done[0] += 1
        rows = sum(len(s["staff"]) for s in res["seasons"])
        print(f"[{done[0]}/{len(todo)}] {p['id']} {p.get('division')}: {res['status']}, {len(res['seasons'])} seasons, "
              f"{rows} rows, {len(res['failed_seasons'])} unparsed ({time.time() - start:.0f}s)", flush=True)

    with cf.ThreadPoolExecutor(max_workers=workers) as ex:
        list(ex.map(one, todo))
    return "budget" if stop.is_set() else "complete"


def reparse(progress: dict) -> int:
    """Re-parse every kept season page from the disk cache (no network) with the current
    parser, so parser fixes reach pages fetched by an earlier run. Returns pages changed."""
    saved, crawl.CACHE_ONLY = crawl.CACHE_ONLY, True
    changed = 0
    try:
        for r in progress.values():
            for s in r["seasons"]:
                status, final, html = crawl.fetch(s.get("fetched") or s["url"])
                if status != 200 or not html:
                    continue
                staff = parse_season_staff(html, final)
                if staff and staff != s["staff"]:
                    s["staff"] = staff
                    changed += 1
    finally:
        crawl.CACHE_ONLY = saved
    return changed


def build_output(progress: dict) -> list[dict]:
    rows = [{"program_id": s["program_id"], "season": s["season"], "url": s["url"], "staff": s["staff"]}
            for r in progress.values() for s in r["seasons"]]
    return sorted(rows, key=lambda s: (s["program_id"], s["season"]))


def write_output(progress: dict) -> list[dict]:
    rows = build_output(progress)
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(rows, indent=1) + "\n")
    return rows


def report(progress: dict, ids: list[str] | None = None) -> dict:
    res = [progress[i] for i in (ids or progress) if i in progress]
    seasons = [s for r in res for s in r["seasons"]]
    by_level = defaultdict(Counter)
    for r in res:
        c = by_level[r.get("level") or "?"]
        c["programs"] += 1
        c["with_season"] += bool(r["seasons"])
        c["seasons"] += len(r["seasons"])
        c["staff_rows"] += sum(len(s["staff"]) for s in r["seasons"])
    return {
        "programs_done": len(res),
        "programs_with_any_season": sum(1 for r in res if r["seasons"]),
        "program_seasons": len(seasons),
        "staff_rows": sum(len(s["staff"]) for s in seasons),
        "seasons_linked_not_parsed": sum(len(r["failed_seasons"]) for r in res),
        "statuses": dict(Counter(r["status"] for r in res)),
        "page_kinds": dict(Counter("coaches" if "/coaches" in s["url"] else ("wmt" if "/season/" in s["url"] else "roster")
                                   for s in seasons)),
        "by_level": {k: dict(v) for k, v in sorted(by_level.items())},
        "seasons_per_program": {r["program_id"]: sorted(s["season"] for s in r["seasons"]) for r in res},
    }


PILOT_MUST = ("ncaa-685", "ncaa-259")  # Susquehanna, Rowan


def main(argv: list[str]) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("cmd", choices=["pilot", "run", "report", "write"])
    ap.add_argument("--n", type=int, default=20)
    ap.add_argument("--budget", type=float, default=4 * 3600)
    ap.add_argument("--workers", type=int, default=6)
    ap.add_argument("--retry-unreachable", action="store_true",
                    help="try again programs stopped because robots.txt could not be read (a server error, not a refusal)")
    a = ap.parse_args(argv)
    registry, staff = load_inputs()
    programs, skipped = eligible(registry, staff)
    progress = load_progress()
    ids = None
    if a.cmd in ("pilot", "run"):
        print(f"{len(programs)} eligible; skipping {len(skipped)} programs whose live site refused our crawler")
        chosen = pilot_sample(programs, staff, a.n, PILOT_MUST) if a.cmd == "pilot" else run_order(programs, staff)
        ids = [p["id"] for p in chosen] if a.cmd == "pilot" else None
        print("outcome:", run(chosen, staff, a.budget, progress, a.workers, a.retry_unreachable))
    if a.cmd == "write" and progress:
        print(f"re-parsed from cache: {reparse(progress)} season pages changed")
        save_progress(progress)
    if a.cmd != "report" and progress:
        rows = write_output(progress)
        print(f"wrote {OUT} ({len(rows)} program-seasons)")
    rep = report(progress, ids)
    detail = rep.pop("seasons_per_program")
    print(json.dumps(rep, indent=1))
    if a.cmd == "pilot" or (a.cmd == "report" and len(detail) <= 60):
        for pid, ss in detail.items():
            print(f"  {pid}: {len(ss)} seasons {ss}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
