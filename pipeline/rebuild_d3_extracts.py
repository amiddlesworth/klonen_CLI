"""Rebuild per-program extract files for the D-III programs from the committed dataset.

The original D-III extraction outputs lived in pipeline/work/extract (gitignored) on a
machine that no longer exists. The committed data/people.json + tenures.json +
organizations.json were produced from them by resolve.py and still carry every stint's
role, years, flags and verbatim evidence quote, so they can be turned back into the
extract format resolve.py reads. Programs that already have a fresh extract file are
left alone.

Usage: python3 -I pipeline/rebuild_d3_extracts.py [--dry-run]
"""
import json
import sys
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parent
DATA = ROOT.parent / "data"
OUT = ROOT / "work" / "extract"


def rebuild(people, tenures, orgs):
    org = {o["id"]: o for o in orgs}
    by_person = defaultdict(list)
    for t in tenures:
        by_person[t["personId"]].append(t)
    programs = defaultdict(list)
    for p in people:
        if p.get("isDemo") or not p.get("currentOrgId"):
            continue
        stints = []
        for t in sorted(by_person[p["id"]], key=lambda t: t.get("sortOrder", 0)):
            o = org.get(t["orgId"], {})
            stints.append({
                "org": o.get("name") or t["orgId"],
                "level": o.get("level") or "unknown",
                "role": t["role"],
                "sport": t.get("sport") or "football",
                "start_year": t.get("startYear"),
                "end_year": None if t.get("isCurrent") else t.get("endYear"),
                "as_player": bool(t.get("asPlayer")),
                "years_explicit": bool(t.get("yearsExplicit")),
                "evidence": t.get("evidence") or "",
            })
        programs[p["currentOrgId"]].append({
            "name": p["fullName"],
            "program_id": p["currentOrgId"],
            "current_title": p.get("currentTitle"),
            "bio_url": p.get("sourceUrl"),
            "exclude": False,
            "bio_quality": p.get("bioQuality") or "unknown",
            "alma_mater": p.get("almaMater"),
            "stints": stints,
            "rebuilt_from": "data/tenures.json",
        })
    return programs


def main(dry=False):
    load = lambda n: json.loads((DATA / f"{n}.json").read_text())
    programs = rebuild(load("people"), load("tenures"), load("organizations"))
    wrote = skipped = 0
    for pid, coaches in sorted(programs.items()):
        f = OUT / f"{pid}.json"
        if f.exists():
            skipped += 1
            continue
        wrote += 1
        if not dry:
            f.write_text(json.dumps(coaches, indent=1))
    print(f"programs={len(programs)} wrote={wrote} kept_existing={skipped} coaches={sum(map(len, programs.values()))}")


if __name__ == "__main__":
    main("--dry-run" in sys.argv)
