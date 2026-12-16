"""Fold a partial re-extraction into the committed extracts.

work/extract_long/<program_id>.json holds coach objects re-extracted from full-length bios
(bundle.py --long). Each replaces the object with the same bio_url in pipeline/extracts/<program_id>.json;
the program's other coaches are untouched. Run resolve.py and check_dataset.py afterwards.

Usage: python3 -I pipeline/merge_reextract.py [work/extract_long]
"""
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent


def merge(src_dir: Path, dst_dir: Path) -> dict:
    replaced, missing = 0, []
    for f in sorted(src_dir.glob("*.json")):
        dst = dst_dir / f.name
        if not dst.exists():
            missing.append(f.name)
            continue
        new = {c["bio_url"]: c for c in json.loads(f.read_text())}
        rows = json.loads(dst.read_text())
        for i, c in enumerate(rows):
            if c.get("bio_url") in new:
                rows[i] = new[c["bio_url"]]
                replaced += 1
        dst.write_text(json.dumps(rows, indent=1, ensure_ascii=False) + "\n")
    return {"replaced": replaced, "programs_without_extract": missing}


if __name__ == "__main__":
    src = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / "work" / "extract_long"
    print(json.dumps(merge(src, ROOT / "extracts")))
