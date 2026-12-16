"""Past football coaching staffs from the Internet Archive's Wayback Machine.

For each program in pipeline/work/registry.json we look up archived copies of its
football staff page (the URL pipeline/work/staff.json found, plus crawl.STAFF_PATHS
on the athletics site), pick ONE snapshot per football season (closest to mid
October, back to 2010), fetch the raw capture (the id_ URL, no Wayback rewriting)
and parse it with crawl.parse_staff.

Output: data/archive_staffs.json
  [{program_id, season, snapshot_url, snapshot_date, staff: [{name, title, bio_url}]}]

Politeness (all requests go through crawl.fetch, unchanged):
  - web.archive.org/robots.txt is honoured for our product token, and an unreadable
    robots.txt means "disallow everything" (RFC 9309), exactly as for any site;
  - one request at a time (single thread) and at least ARCHIVE_INTERVAL seconds between
    requests to web.archive.org, which is the only archive host we contact;
  - 429/5xx honour Retry-After; every 200 response is cached on disk, so reruns and
    resumed runs never refetch;
  - a sign that the archive does not want us (robots disallow/unreachable, 403, 429 or a
    long back-off) STOPS the run instead of retrying around it.

Programs whose live site turned our crawler away (staff.json status 403 or a robots
refusal) are skipped by default: reading their pages through the archive would be a way
around that refusal. --include-blocked opts in.

Progress is kept per program in pipeline/work/archive/progress.json, so a run can be
stopped at any time and resumed: programs already done are skipped.

Usage:
  python3 -I pipeline/archive_history.py pilot [--n 20]          # 20 programs across levels
  python3 -I pipeline/archive_history.py run [--budget 10800]    # everything, resumable
  python3 -I pipeline/archive_history.py report                  # coverage of what is done
  python3 -I pipeline/archive_history.py write                   # rebuild data/archive_staffs.json
"""
import argparse
import json
import sys
import time
from collections import Counter, defaultdict
from datetime import datetime
from pathlib import Path
from urllib.parse import urlencode, urlparse

sys.path.insert(0, str(Path(__file__).resolve().parent))
import crawl  # noqa: E402

ROOT = Path(__file__).resolve().parent
WORK = ROOT / "work"
ARCHIVE_WORK = WORK / "archive"
PROGRESS = ARCHIVE_WORK / "progress.json"
OUT = ROOT.parent / "data" / "archive_staffs.json"

CDX = "https://web.archive.org/cdx/search/cdx"
SNAPSHOT = "https://web.archive.org/web/{ts}id_/{url}"
ARCHIVE_INTERVAL = 1.0  # seconds between requests to the archive (crawl.fetch enforces it per host)
FIRST_SEASON = 2010
LAST_SEASON = 2026
MAX_TRIES_PER_SEASON = 2  # snapshots tried for one season when the first does not parse
TARGET_MONTH = 10
# Months that count for season Y: the staff page from March (spring ball, new hires in)
# through December of Y describes the Y staff; January-February of Y+1 is the coaching
# carousel and is not used. Closer to October wins.
SEASON_MONTHS = range(3, 13)

# Fetch outcomes that mean the archive is refusing us: stop, never retry around them.
STOP_STATUSES = {"robots-disallowed", "robots-unreachable", "host-backoff", 403, 429}
BLOCKED_LIVE = {403, "robots-disallowed", "robots-unreachable"}


class ArchiveRefused(Exception):
    """The archive declined a request (robots, 403, 429 or a long back-off)."""


class SiteExcluded(Exception):
    """The site's owner had it excluded from the Wayback Machine: skip the program."""


EXCLUDED = ("AdministrativeAccessControlException", "Blocked Site Error", "RobotAccessControlException")


def _fetch(url: str) -> tuple[int | str, str, str]:
    status, final, html = crawl.fetch(url, min_interval=ARCHIVE_INTERVAL)
    if status == 403 and any(m in (html or "") for m in EXCLUDED):
        raise SiteExcluded(url)
    if status in STOP_STATUSES:
        raise ArchiveRefused(f"{status} for {url}")
    return status, final, html


# ---------------------------------------------------------------- candidates
def candidate_urls(program: dict, staff_row: dict | None) -> list[str]:
    """Staff page URLs to look up: the one the live crawl found, then the standard paths."""
    out: list[str] = []
    if staff_row and staff_row.get("url"):
        out.append(_strip_default_port(staff_row["url"]))
    base = (program.get("athletics_url") or "").rstrip("/")
    if base:
        out += [base + p for p in crawl.STAFF_PATHS]
    seen, uniq = set(), []
    for u in out:
        k = _url_key(u)
        if k not in seen:
            seen.add(k)
            uniq.append(u)
    return uniq


def _strip_default_port(url: str) -> str:
    p = urlparse(url)
    if p.port in (80, 443):
        url = url.replace(f"{p.hostname}:{p.port}", p.hostname, 1)
    return url


def _url_key(url: str) -> str:
    """Comparable form: no scheme, no www., no trailing slash, lower-case host."""
    p = urlparse(_strip_default_port(url))
    host = (p.hostname or "").lower().removeprefix("www.")
    return host + p.path.rstrip("/") + (("?" + p.query) if p.query else "")


def cdx_url(url: str) -> str:
    q = [
        ("url", url),
        ("output", "json"),
        ("fl", "timestamp,original,statuscode,mimetype"),
        ("filter", "statuscode:200"),
        ("filter", "mimetype:text/html"),
        ("from", str(FIRST_SEASON)),
        ("collapse", "timestamp:6"),  # one capture per month; the season pick needs the month
    ]
    return CDX + "?" + urlencode(q)


def parse_cdx(text: str) -> list[dict]:
    """CDX JSON output -> [{timestamp, original}] (the first row is the field names)."""
    text = (text or "").strip()
    if not text:
        return []
    rows = json.loads(text)
    if not rows:
        return []
    fields, out = rows[0], []
    for r in rows[1:]:
        d = dict(zip(fields, r))
        ts = d.get("timestamp", "")
        if len(ts) >= 8 and ts.isdigit() and d.get("statuscode", "200") == "200":
            out.append({"timestamp": ts, "original": d.get("original", "")})
    return out


def season_of(ts: str) -> int | None:
    year, month = int(ts[:4]), int(ts[4:6])
    if month in SEASON_MONTHS and FIRST_SEASON <= year <= LAST_SEASON:
        return year
    return None


def _distance(ts: str) -> tuple:
    month, day = int(ts[4:6]), int(ts[6:8])
    # distance in days from October 15, months counted as 30 days
    return (abs((month - TARGET_MONTH) * 30 + (day - 15)),)


def pick_by_season(captures: list[tuple[int, dict]]) -> dict[int, list[dict]]:
    """captures: [(candidate_rank, {timestamp, original})] -> season -> captures, best first.

    Best = closest to mid October; ties go to the earlier candidate URL (the page the live
    crawl found comes first)."""
    by: dict[int, list[tuple]] = defaultdict(list)
    for rank, c in captures:
        s = season_of(c["timestamp"])
        if s is not None:
            by[s].append((_distance(c["timestamp"]), rank, c["timestamp"], c))
    return {s: [x[3] for x in sorted(v, key=lambda x: x[:3])] for s, v in sorted(by.items())}


def snapshot_url(ts: str, original: str) -> str:
    return SNAPSHOT.format(ts=ts, url=original)


def snapshot_date(ts: str) -> str:
    return datetime.strptime(ts[:8], "%Y%m%d").date().isoformat()


def staff_rows(parsed: list[dict]) -> list[dict]:
    return [{"name": s["name"], "title": s.get("title") or "", "bio_url": s.get("url")} for s in parsed]


# ---------------------------------------------------------------- one program
def archive_program(program: dict, staff_row: dict | None) -> dict:
    """Look up, pick and parse one program's archived staff pages. Raises ArchiveRefused."""
    res = {"program_id": program["id"], "level": program.get("division"), "status": "done",
           "cdx": {}, "seasons": [], "failed_seasons": {}}
    cands = candidate_urls(program, staff_row)
    if not cands:
        res["status"] = "no-url"
        return res
    captures: list[tuple[int, dict]] = []
    for rank, u in enumerate(cands):
        try:
            status, _, text = _fetch(cdx_url(u))
        except SiteExcluded:
            res["status"] = "excluded-from-archive"
            return res
        if status != 200:
            res["cdx"][u] = str(status)
            continue
        try:
            rows = parse_cdx(text)
        except ValueError:
            res["cdx"][u] = "bad-json"
            continue
        res["cdx"][u] = len(rows)
        captures += [(rank, r) for r in rows]
    for season, options in pick_by_season(captures).items():
        reasons = []
        for c in options[:MAX_TRIES_PER_SEASON]:
            snap = snapshot_url(c["timestamp"], c["original"])
            try:
                status, _, html = _fetch(snap)
            except SiteExcluded:
                status, html = "excluded", ""
            if status != 200 or not html:
                reasons.append(f"{c['timestamp']}:{status}")
                continue
            parsed = crawl.parse_staff(html, c["original"])  # links in an id_ capture are the site's own
            if not parsed:
                reasons.append(f"{c['timestamp']}:no-staff-parsed")
                continue
            res["seasons"].append({"program_id": program["id"], "season": season, "snapshot_url": snap,
                                   "snapshot_date": snapshot_date(c["timestamp"]), "staff": staff_rows(parsed)})
            break
        else:
            res["failed_seasons"][str(season)] = reasons
    return res


# ---------------------------------------------------------------- driver
def load_inputs() -> tuple[list[dict], dict]:
    registry = json.loads((WORK / "registry.json").read_text())
    staff = {r["program_id"]: r for r in json.loads((WORK / "staff.json").read_text())}
    return registry, staff


def load_progress() -> dict:
    return json.loads(PROGRESS.read_text()) if PROGRESS.exists() else {}


def save_progress(progress: dict) -> None:
    ARCHIVE_WORK.mkdir(parents=True, exist_ok=True)
    tmp = PROGRESS.with_suffix(".tmp")
    tmp.write_text(json.dumps(progress, indent=1))
    tmp.replace(PROGRESS)


def eligible(registry: list[dict], staff: dict, include_blocked: bool) -> tuple[list[dict], list[str]]:
    keep, skipped = [], []
    for p in registry:
        row = staff.get(p["id"])
        if not include_blocked and row and row.get("status") in BLOCKED_LIVE and not row.get("url"):
            skipped.append(p["id"])
            continue
        if not p.get("athletics_url") and not (row and row.get("url")):
            continue
        keep.append(p)
    return keep, skipped


def pilot_sample(programs: list[dict], staff: dict, n: int) -> list[dict]:
    """n programs spread over the levels, those with a live staff page first, deterministic."""
    by_level: dict[str, list[dict]] = defaultdict(list)
    for p in sorted(programs, key=lambda p: (not (staff.get(p["id"]) or {}).get("staff"), p["id"])):
        by_level[p.get("division") or "?"].append(p)
    levels = sorted(by_level)
    out, i = [], 0
    while len(out) < n and any(by_level.values()):
        lv = levels[i % len(levels)]
        if by_level[lv]:
            # take every 7th to spread across the list rather than the first ids
            idx = (len(out) * 7) % len(by_level[lv])
            out.append(by_level[lv].pop(idx))
        i += 1
    return out


def run(programs: list[dict], staff: dict, budget: float, progress: dict) -> str:
    start = time.time()
    todo = [p for p in programs if p["id"] not in progress]
    print(f"{len(todo)} programs to do ({len(programs) - len(todo)} already done)", flush=True)
    for k, p in enumerate(todo, 1):
        if time.time() - start > budget:
            return "budget"
        try:
            res = archive_program(p, staff.get(p["id"]))
        except ArchiveRefused as e:
            print(f"STOP: the archive refused a request ({e}); progress saved", flush=True)
            return f"refused: {e}"
        progress[p["id"]] = res
        save_progress(progress)
        rows = sum(len(s["staff"]) for s in res["seasons"])
        print(f"[{k}/{len(todo)}] {p['id']} {p.get('division')}: {len(res['seasons'])} seasons, "
              f"{rows} staff rows, {len(res['failed_seasons'])} seasons unparsed "
              f"({time.time() - start:.0f}s)", flush=True)
    return "complete"


def build_output(progress: dict) -> list[dict]:
    rows = [s for r in progress.values() for s in r["seasons"]]
    return sorted(rows, key=lambda s: (s["program_id"], s["season"]))


def write_output(progress: dict) -> list[dict]:
    rows = build_output(progress)
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(rows, indent=1) + "\n")
    return rows


def report(progress: dict, ids: list[str] | None = None) -> dict:
    res = [progress[i] for i in (ids or progress) if i in progress]
    seasons = [s for r in res for s in r["seasons"]]
    tried = sum(len(r["seasons"]) + len(r["failed_seasons"]) for r in res)
    by_level = defaultdict(lambda: Counter())
    for r in res:
        c = by_level[r.get("level") or "?"]
        c["programs"] += 1
        c["with_season"] += bool(r["seasons"])
        c["seasons"] += len(r["seasons"])
    out = {
        "programs_done": len(res),
        "programs_with_any_season": sum(1 for r in res if r["seasons"]),
        "programs_with_any_capture": sum(1 for r in res if any(isinstance(v, int) and v for v in r["cdx"].values())),
        "program_seasons": len(seasons),
        "staff_rows": sum(len(s["staff"]) for s in seasons),
        "seasons_with_capture": tried,
        "parse_success_rate": round(len(seasons) / tried, 3) if tried else None,
        "seasons_per_program": {r["program_id"]: sorted(s["season"] for s in r["seasons"]) for r in res},
        "by_level": {k: dict(v) for k, v in sorted(by_level.items())},
    }
    return out


def main(argv: list[str]) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("cmd", choices=["pilot", "run", "report", "write"])
    ap.add_argument("--n", type=int, default=20)
    ap.add_argument("--budget", type=float, default=3 * 3600)
    ap.add_argument("--include-blocked", action="store_true")
    a = ap.parse_args(argv)
    registry, staff = load_inputs()
    programs, skipped = eligible(registry, staff, a.include_blocked)
    progress = load_progress()
    ids = None
    if a.cmd in ("pilot", "run"):
        if skipped:
            print(f"skipping {len(skipped)} programs whose live site refused our crawler (--include-blocked to opt in)")
        chosen = pilot_sample(programs, staff, a.n) if a.cmd == "pilot" else programs
        ids = [p["id"] for p in chosen] if a.cmd == "pilot" else None
        outcome = run(chosen, staff, a.budget, progress)
        print("outcome:", outcome)
    if a.cmd != "report" and progress:  # never write an empty file over nothing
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
