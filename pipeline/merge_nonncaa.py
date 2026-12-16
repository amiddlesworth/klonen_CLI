"""Add NAIA, NJCAA and California community college programs to work/registry.json.

Inputs: work/nonncaa_input.json (school lists) and work/lookup/batch_*.json (agent lookup:
official name, public/private, athletics site, football staff page, HR jobs page).
Usage: python3 -I pipeline/merge_nonncaa.py
"""
import glob
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from crawl import WORK, slugify  # noqa: E402

LEVEL = {"NAIA": "NAIA", "NJCAA": "NJCAA/JUCO", "CCCAA": "NJCAA/JUCO"}
STATE_ABBR = {"Alabama": "AL", "Arizona": "AZ", "Arkansas": "AR", "California": "CA", "Florida": "FL", "Georgia": "GA",
              "Idaho": "ID", "Illinois": "IL", "Indiana": "IN", "Iowa": "IA", "Kansas": "KS", "Kentucky": "KY",
              "Louisiana": "LA", "Michigan": "MI", "Minnesota": "MN", "Mississippi": "MS", "Missouri": "MO",
              "Montana": "MT", "Nebraska": "NE", "New Jersey": "NJ", "New Mexico": "NM", "New York": "NY",
              "North Carolina": "NC", "North Dakota": "ND", "Ohio": "OH", "Oklahoma": "OK", "Oregon": "OR",
              "South Dakota": "SD", "Tennessee": "TN", "Texas": "TX", "Utah": "UT", "Virginia": "VA"}


def main() -> None:
    reg = [p for p in json.loads((WORK / "registry.json").read_text()) if not p["id"].startswith(("naia-", "juco-"))]
    lists = {r["key"]: r for r in json.loads((WORK / "nonncaa_input.json").read_text())}
    look = {r["key"]: r for f in sorted(glob.glob(str(WORK / "lookup" / "batch_*.json"))) for r in json.loads(Path(f).read_text())}
    slugs = {p["slug"] for p in reg}
    added = 0
    for key, src in lists.items():
        lk = look.get(key, {})
        short = src["school"].replace(" CC", "").replace(" JC", "") if src["association"] != "NAIA" else src["school"]
        short = short.replace("University of ", "").replace(" University", "").replace(" College", "") if src["association"] == "NAIA" else short
        slug = slugify(short)
        if slug in slugs:
            slug = f"{slug}-{STATE_ABBR.get(src['state'], src['state']).lower()}"
        slugs.add(slug)
        prefix = "naia" if src["association"] == "NAIA" else "juco"
        reg.append({
            "id": f"{prefix}-{slug}", "ncaa_org_id": None, "name": lk.get("official_name") or src["school"],
            "short_name": short, "nickname": src["nickname"], "conference": src["conference"], "conference_abbr": src["conference"],
            "state": STATE_ABBR.get(src["state"], src["state"]), "city": src["city"],
            "private": lk.get("control") == "private", "control": lk.get("control", "unknown"),
            "division": LEVEL[src["association"]], "association": src["association"],
            "athletics_url": (lk.get("athletics_url") or "").rstrip("/") or None,
            "staff_url_hint": lk.get("football_staff_url"), "hr_jobs_url": lk.get("hr_jobs_url"),
            "school_url": None, "slug": slug,
        })
        added += 1
    (WORK / "registry.json").write_text(json.dumps(reg, indent=1))
    print(f"registry: {len(reg)} programs ({added} NAIA/JUCO)")


if __name__ == "__main__":
    main()
