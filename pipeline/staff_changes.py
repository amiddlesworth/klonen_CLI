"""Week-over-week staff change detection.

Compares two staff snapshots (the shape of work/staff.json: one row per program with
its parsed staff list) and reports, per program, who arrived, who left and whose
title changed. Title changes are labelled promotion, demotion or lateral by comparing
resolve.classify() role groups (imported read-only).

People are matched within a program, in this order:
  1. the bio URL slug ('/coaches/levi-gallas/2572' -> 'levi-gallas'), which survives
     SIDEARM renumbering the bio id between seasons;
  2. the normalized name (resolve.parse_name: honorifics, class years, credentials and
     suffixes removed, accents folded).
Whatever is left unmatched on the new side is 'hired', on the old side 'departed'.

A program is only compared when BOTH snapshots parsed staff for it. A page that 403'd,
moved or failed to parse this week is listed under 'skipped' with both statuses, never
reported as everybody departing. A program whose staff shrank by more than half is
compared but flagged in 'suspect' (more often a parser or page change than a purge).

Commands
  snapshot [--source PATH] [--date YYYY-MM-DD] [--force]
      copy work/staff.json (or PATH) to work/snapshots/<date>.json (date defaults to today).
  diff [--prev DATE|PATH] [--cur DATE|PATH] [--date YYYY-MM-DD] [--out DIR]
      compare two snapshots and write <out>/<date>.json (out defaults to data/staff_changes).
      --cur defaults to today's snapshot, else work/staff.json; --prev defaults to the latest
      snapshot dated before the current one.
  refresh [--date YYYY-MM-DD] [--write-staff] [--workers N]
      re-crawl every program's staff page, bypassing the disk cache for staff pages only
      (see 'Refresh' below), then retry the empty ones the way crawl_pass2.py does. Writes
      work/recrawl/<date>/staff.json; --write-staff also replaces work/staff.json with it.

Refresh (cache bypass without editing crawl.py)
  crawl.fetch caches every 200 response under crawl.CACHE forever, so a normal rerun of
  `crawl.py staff` re-parses last month's pages. refresh points crawl.CACHE at a fresh
  per-run directory (work/cache_refresh/<date>/) while it fetches staff pages, so every
  staff URL is fetched from the network once per run, and restores it afterwards. All of
  crawl.fetch's politeness is unchanged because it IS crawl.fetch: robots.txt (re-read
  every run, it is only held in memory), one request per second per host or the site's
  Crawl-delay, Retry-After/backoff on 429 and 5xx, and the same user agent. Bios are not
  refetched: new hires' bio URLs are not in the main cache, so the next `crawl.py bios`
  fetches only those. Rerunning refresh on the same date reuses that date's directory, so
  an interrupted run resumes instead of hitting the sites again.

Output: data/staff_changes/<date>.json
  {"detected_on", "previous": {date, source}, "current": {date, source},
   "summary": {programs_compared, hired, departed, title_change, promotion, lateral, demotion},
   "skipped": [{program_id, previous_status, current_status}],
   "suspect": [{program_id, previous_count, current_count}],
   "changes": [{program_id, kind: hired|departed|title_change, name, old_title, new_title,
                detected_on, url, change?: promotion|lateral|demotion,
                old_role_group?, new_role_group?, matched_by?: slug|name}]}

Usage: python3 -I pipeline/staff_changes.py snapshot|diff|refresh [options]
"""
from __future__ import annotations

import argparse
import concurrent.futures as cf
import contextlib
import datetime as dt
import json
import re
import shutil
import sys
import unicodedata
from collections import defaultdict
from pathlib import Path
from urllib.parse import urlparse

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))

from resolve import classify, parse_name  # noqa: E402  (read-only use)

WORK = ROOT / "work"
SNAPSHOTS = WORK / "snapshots"
RECRAWL = WORK / "recrawl"
REFRESH_CACHE = WORK / "cache_refresh"
DATA_OUT = ROOT.parent / "data" / "staff_changes"
DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")

# Seniority of resolve.classify role groups. Equal rank = lateral.
RANK = {"head_coach": 5, "coordinator": 4, "position_coach": 3, "ga_analyst": 2, "support": 2, "other": 1, "player": 0}
SUSPECT_SHRINK = 0.5  # compared but flagged when the staff list shrinks by more than this fraction


# ------------------------------------------------------------------ identity
GENERIC_SEGMENT = {"staff-directory", "staff", "coaches", "roster", "bio", "bios", "index"}


def bio_slug(url: str | None) -> str | None:
    """Person slug from a bio URL: SIDEARM '/coaches/<slug>/<id>', WMT '/staff/<slug>'."""
    if not url:
        return None
    path = urlparse(url).path.rstrip("/")
    for pat in (r"/([^/?#]+)/\d+$", r"/staff/([^/?#]+)$"):
        m = re.search(pat, path)
        if m and not m.group(1).isdigit() and m.group(1).lower() not in GENERIC_SEGMENT:
            return m.group(1).lower()
    return None


def norm_name(name: str | None) -> str:
    """Name key: resolve.parse_name's cleaned core name, accents folded, letters only."""
    if not name:
        return ""
    slug = parse_name(name)["slug"] or ""
    slug = unicodedata.normalize("NFKD", slug).encode("ascii", "ignore").decode()
    return re.sub(r"[^a-z0-9]+", "-", slug.lower()).strip("-")


def norm_title(title: str | None) -> str:
    t = unicodedata.normalize("NFKC", (title or "").replace("\xa0", " ")).lower()
    t = re.sub(r"\s*([/,&|–-])\s*", r"\1", t)
    return re.sub(r"\s+", " ", t).strip(" .")


def title_change_kind(old: str | None, new: str | None) -> tuple[str, str, str]:
    """(change, old_role_group, new_role_group); change is promotion, demotion or lateral."""
    og, _ = classify(old or "")
    ng, _ = classify(new or "")
    ro, rn = RANK.get(og, 1), RANK.get(ng, 1)
    change = "promotion" if rn > ro else "demotion" if rn < ro else "lateral"
    return change, og, ng


def match_people(old: list[dict], new: list[dict]) -> tuple[list[tuple[dict, dict, str]], list[dict], list[dict]]:
    """Pair old and new staff entries: bio slug first, then normalized name.
    Returns (pairs [(old, new, matched_by)], unmatched_old, unmatched_new). Each entry is used once."""
    left_old = list(range(len(old)))
    left_new = list(range(len(new)))
    pairs: list[tuple[dict, dict, str]] = []
    for label, key in (("slug", lambda s: bio_slug(s.get("url"))), ("name", lambda s: norm_name(s.get("name")) or None)):
        by_key: dict[str, list[int]] = defaultdict(list)
        for j in left_new:
            k = key(new[j])
            if k:
                by_key[k].append(j)
        still_old = []
        for i in left_old:
            k = key(old[i])
            if k and by_key.get(k):
                j = by_key[k].pop(0)
                left_new.remove(j)
                pairs.append((old[i], new[j], label))
            else:
                still_old.append(i)
        left_old = still_old
    return pairs, [old[i] for i in left_old], [new[j] for j in left_new]


# ------------------------------------------------------------------ diff
def diff_snapshots(prev: list[dict], cur: list[dict], detected_on: str) -> dict:
    prev_by = {r["program_id"]: r for r in prev}
    cur_by = {r["program_id"]: r for r in cur}
    changes: list[dict] = []
    skipped, suspect = [], []
    compared = 0
    for pid in sorted(set(prev_by) | set(cur_by)):
        p, c = prev_by.get(pid), cur_by.get(pid)
        if not (p and p.get("staff")) or not (c and c.get("staff")):
            if (p and p.get("staff")) or (c and c.get("staff")):  # parsed on one side only
                skipped.append({"program_id": pid, "previous_status": p.get("status") if p else "absent",
                                "current_status": c.get("status") if c else "absent"})
            continue
        compared += 1
        if len(c["staff"]) < len(p["staff"]) * (1 - SUSPECT_SHRINK):
            suspect.append({"program_id": pid, "previous_count": len(p["staff"]), "current_count": len(c["staff"])})
        pairs, gone, came = match_people(p["staff"], c["staff"])
        for s in came:
            changes.append({"program_id": pid, "kind": "hired", "name": s.get("name"), "old_title": None,
                            "new_title": s.get("title"), "detected_on": detected_on, "url": s.get("url")})
        for s in gone:
            changes.append({"program_id": pid, "kind": "departed", "name": s.get("name"), "old_title": s.get("title"),
                            "new_title": None, "detected_on": detected_on, "url": s.get("url")})
        for o, n, how in pairs:
            if norm_title(o.get("title")) == norm_title(n.get("title")):
                continue
            if not norm_title(o.get("title")) or not norm_title(n.get("title")):
                continue  # a blank title is a parse gap on one side, not a real title change
            change, og, ng = title_change_kind(o.get("title"), n.get("title"))
            changes.append({"program_id": pid, "kind": "title_change", "name": n.get("name") or o.get("name"),
                            "old_title": o.get("title"), "new_title": n.get("title"), "detected_on": detected_on,
                            "url": n.get("url"), "change": change, "old_role_group": og, "new_role_group": ng,
                            "matched_by": how})
    order = {"hired": 0, "departed": 1, "title_change": 2}
    changes.sort(key=lambda x: (x["program_id"], order[x["kind"]], x["name"] or ""))
    tc = [x for x in changes if x["kind"] == "title_change"]
    summary = {"programs_compared": compared,
               "hired": sum(x["kind"] == "hired" for x in changes),
               "departed": sum(x["kind"] == "departed" for x in changes),
               "title_change": len(tc),
               **{k: sum(x["change"] == k for x in tc) for k in ("promotion", "lateral", "demotion")}}
    return {"detected_on": detected_on, "summary": summary, "skipped": skipped, "suspect": suspect, "changes": changes}


# ------------------------------------------------------------------ snapshots
def today() -> str:
    return dt.date.today().isoformat()


def list_snapshots(dir_: Path = SNAPSHOTS) -> list[str]:
    return sorted(p.stem for p in dir_.glob("*.json") if DATE_RE.match(p.stem)) if dir_.exists() else []


def take_snapshot(source: Path, date: str, dir_: Path = SNAPSHOTS, force: bool = False) -> Path:
    rows = json.loads(source.read_text())  # validate before copying
    if not isinstance(rows, list) or (rows and "program_id" not in rows[0]):
        raise SystemExit(f"{source} is not a staff.json list")
    dir_.mkdir(parents=True, exist_ok=True)
    dest = dir_ / f"{date}.json"
    if dest.exists() and not force:
        raise SystemExit(f"{dest} exists; pass --force to overwrite")
    shutil.copyfile(source, dest)
    return dest


def resolve_ref(ref: str | None, dir_: Path = SNAPSHOTS) -> tuple[str | None, Path | None]:
    """A --prev/--cur value: a snapshot date or a path. Returns (date or None, path)."""
    if ref is None:
        return None, None
    if DATE_RE.match(ref):
        return ref, dir_ / f"{ref}.json"
    p = Path(ref)
    return (p.stem if DATE_RE.match(p.stem) else None), p


def run_diff(prev_ref: str | None, cur_ref: str | None, date: str | None, out_dir: Path,
             snap_dir: Path = SNAPSHOTS, staff_path: Path = WORK / "staff.json") -> tuple[Path, dict]:
    cur_date, cur_path = resolve_ref(cur_ref, snap_dir)
    if cur_path is None:
        t = today()
        cur_date, cur_path = (t, snap_dir / f"{t}.json") if (snap_dir / f"{t}.json").exists() else (t, staff_path)
    cur_date = cur_date or date or today()  # a path not named by date: the run date stands in
    prev_date, prev_path = resolve_ref(prev_ref, snap_dir)
    if prev_path is None:
        earlier = [d for d in list_snapshots(snap_dir) if d < cur_date]
        if not earlier:
            raise SystemExit(f"no snapshot dated before {cur_date} in {snap_dir}; take one with 'snapshot' first")
        prev_date, prev_path = earlier[-1], snap_dir / f"{earlier[-1]}.json"
    detected_on = date or cur_date
    result = diff_snapshots(json.loads(prev_path.read_text()), json.loads(cur_path.read_text()), detected_on)
    out = {"detected_on": detected_on,
           "previous": {"date": prev_date, "source": _rel(prev_path)},
           "current": {"date": cur_date, "source": _rel(cur_path)},
           **{k: v for k, v in result.items() if k != "detected_on"}}
    out_dir.mkdir(parents=True, exist_ok=True)
    dest = out_dir / f"{detected_on}.json"
    dest.write_text(json.dumps(out, indent=1))
    return dest, out


def _rel(p: Path) -> str:
    try:
        return str(p.resolve().relative_to(ROOT.parent))
    except ValueError:
        return str(p)


# ------------------------------------------------------------------ refresh
@contextlib.contextmanager
def fresh_cache(crawl_mod, cache_dir: Path):
    """Point crawl.fetch at a separate cache dir (so already-cached staff URLs are fetched again)."""
    cache_dir.mkdir(parents=True, exist_ok=True)
    saved_cache, saved_only = crawl_mod.CACHE, crawl_mod.CACHE_ONLY
    crawl_mod.CACHE, crawl_mod.CACHE_ONLY = cache_dir, False
    try:
        yield
    finally:
        crawl_mod.CACHE, crawl_mod.CACHE_ONLY = saved_cache, saved_only


def refresh(date: str, workers: int = 12, write_staff: bool = False) -> Path:
    import crawl  # network code only loads for this command

    registry = json.loads((WORK / "registry.json").read_text())
    prior_path = WORK / "staff.json"
    prior = {r["program_id"]: r for r in json.loads(prior_path.read_text())} if prior_path.exists() else {}
    reg_by = {p["id"]: p for p in registry}
    with fresh_cache(crawl, REFRESH_CACHE / date):
        # Stage 1: crawl.py staff, with the default bio-link pattern.
        with cf.ThreadPoolExecutor(max_workers=workers) as ex:
            rows = list(ex.map(lambda p: crawl.crawl_staff_one(p, prior.get(p["id"])), registry))
        print(f"refresh stage 1: {sum(1 for r in rows if r['staff'])}/{len(rows)} programs with staff")
        # Stage 2: crawl_pass2's retry for the empty ones (importing it widens crawl.COACH_LINK, as pass 2 does).
        import crawl_pass2
        todo = [i for i, r in enumerate(rows) if not r["staff"]]
        with cf.ThreadPoolExecutor(max_workers=workers) as ex:
            retried = list(ex.map(lambda i: crawl_pass2.retry(reg_by[rows[i]["program_id"]], rows[i]), todo))
        for i, r in zip(todo, retried):
            rows[i] = r
    ok = sum(1 for r in rows if r["staff"])
    print(f"refresh: {ok}/{len(rows)} programs with staff, {sum(len(r['staff']) for r in rows)} entries")
    dest_dir = RECRAWL / date
    dest_dir.mkdir(parents=True, exist_ok=True)
    dest = dest_dir / "staff.json"
    dest.write_text(json.dumps(rows, indent=1))
    if write_staff:
        prior_path.write_text(json.dumps(rows, indent=1))
    return dest


# ------------------------------------------------------------------ cli
def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    sub = ap.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("snapshot", help="copy staff.json to work/snapshots/<date>.json")
    s.add_argument("--source", type=Path, default=WORK / "staff.json")
    s.add_argument("--date", default=None)
    s.add_argument("--force", action="store_true")
    d = sub.add_parser("diff", help="compare two snapshots")
    d.add_argument("--prev")
    d.add_argument("--cur")
    d.add_argument("--date")
    d.add_argument("--out", type=Path, default=DATA_OUT)
    r = sub.add_parser("refresh", help="re-crawl staff pages, bypassing the cache for them")
    r.add_argument("--date", default=None)
    r.add_argument("--workers", type=int, default=12)
    r.add_argument("--write-staff", action="store_true")
    a = ap.parse_args(argv)
    for v in (getattr(a, "date", None),):
        if v and not DATE_RE.match(v):
            ap.error(f"--date must be YYYY-MM-DD, got {v}")
    if a.cmd == "snapshot":
        dest = take_snapshot(a.source, a.date or today(), force=a.force)
        print(f"snapshot: {_rel(dest)}")
    elif a.cmd == "diff":
        dest, out = run_diff(a.prev, a.cur, a.date, a.out)
        print(f"diff {out['previous']['date']} -> {out['current']['date']}: {json.dumps(out['summary'])}; "
              f"{len(out['skipped'])} skipped, {len(out['suspect'])} suspect; wrote {_rel(dest)}")
    else:
        dest = refresh(a.date or today(), a.workers, a.write_staff)
        print(f"refresh: wrote {_rel(dest)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
