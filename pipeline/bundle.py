"""Bundle each program's crawled bios into one trimmed text file for extraction.

Writes work/bundles/<program_id>.txt. Each bio is introduced by a header line
`=== BIO <n> | <name> | <title> | <url>` so the extractor can cite it. The title
comes from work/staff.json (re-parsed with the header-aware parse_staff), falling
back to the title recorded when the bio was fetched.

A bio is kept whole (the crawler already caps a page at 15,000 characters). An earlier
7,000-character cut dropped the career summary that long bios put after the season recaps
(all-levels data audit, finding 1: 273 bios, e.g. Pepe Pearson lost five stops).

Usage: python3 -I pipeline/bundle.py            all programs -> work/bundles/
       python3 -I pipeline/bundle.py --long     only bios longer than the old cut, for re-extraction
                                                -> work/bundles_long/ (then pipeline/merge_reextract.py)
       python3 -I pipeline/bundle.py --ad       athletic directors' and football sport administrators' bios
                                                (work/ad_bios_index.json from athletic_directors.py bios)
                                                -> work/bundles_ad/, same format; extracted by workflows/extract.js
                                                with args.admin, merged by ad_merge.py from pipeline/extracts_ad/
"""
import json
import re
import sys
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parent
WORK = ROOT / "work"
OLD_CUT = 7000  # the former per-bio limit; --long re-bundles the bios it cut
MAX_CHARS = 20000

NOISE = re.compile(
    r"^(phone|email|e-mail|title|twitter|x|instagram|facebook|linkedin|print|share|full bio|related|skip ad|ad blocker|"
    r"previous|next|close|opens in a new window|sidearm sports.*)\s*:?\s*$|^\(?\d{3}\)?[ .-]\d{3}[ .-]\d{4}|@\w+\.(edu|com|org)",
    re.I,
)


def clean(text: str) -> str:
    body = text.split("\n---\n", 1)[1] if "\n---\n" in text else text
    lines = [l.strip() for l in body.split("\n")]
    keep = [l for l in lines if l and not NOISE.search(l)]
    out = "\n".join(keep)
    return out[:MAX_CHARS]


def ad_bios() -> list[dict]:
    """The AD and football sport administrator bios from work/ad_bios_index.json, in the coach index format.
    A senior administrator counts as a football administrator when data/athletic_directors.json says so
    (a directory title or the person's own bio states it); other top administrators are left out."""
    index = json.loads((WORK / "ad_bios_index.json").read_text())
    rows_path = ROOT.parent / "data" / "athletic_directors.json"
    fsa = {e["url"] for r in json.loads(rows_path.read_text()) for e in r.get("footballAdministrators") or [] if e.get("url")} if rows_path.exists() else set()
    return [b for b in index if b["role"] in ("athletic_director", "football_administrator") or b["url"] in fsa]


def main(long_only: bool = False, admin: bool = False) -> None:
    out_dir = WORK / ("bundles_ad" if admin else "bundles_long" if long_only else "bundles")
    out_dir.mkdir(exist_ok=True)
    bios = ad_bios() if admin else json.loads((WORK / "bios_index.json").read_text())
    reg = {p["id"]: p for p in json.loads((WORK / "registry.json").read_text())}
    staff_path = WORK / "staff.json"
    titles = {s["url"]: s["title"] for r in json.loads(staff_path.read_text()) for s in r["staff"]} if staff_path.exists() else {}
    by_prog = defaultdict(list)
    for b in bios:
        if b["status"] == 200:
            by_prog[b["program_id"]].append(b)
    sizes = []
    for pid, rows in by_prog.items():
        p = reg[pid]
        parts = [f"PROGRAM_ID: {pid}\nPROGRAM: {p['name']} ({p['short_name']} {p['nickname'] or ''}), {p['state']}, {p['division']}\n"]
        n = 0
        for i, b in enumerate(rows, 1):
            txt = clean((ROOT / b["file"]).read_text())
            if long_only and len(txt) <= OLD_CUT:
                continue
            n += 1
            parts.append(f"=== BIO {i} | {b['name']} | {titles.get(b['url']) or b['title']} | {b['url']}\n{txt or '(no bio text on page)'}\n")
        if not n:
            continue
        body = "\n".join(parts)
        (out_dir / f"{pid}.txt").write_text(body)
        sizes.append((len(body), pid, n))
    sizes.sort()
    if not sizes:
        print("bundles: none")
        return
    total = sum(s[0] for s in sizes)
    print(f"bundles: {len(sizes)} programs, {sum(s[2] for s in sizes)} bios, {total/1e6:.1f}M chars; largest {sizes[-1]}")


if __name__ == "__main__":
    main("--long" in sys.argv[1:], "--ad" in sys.argv[1:])
