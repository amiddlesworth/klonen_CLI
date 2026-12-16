"""Precision of the identity matcher on a hand-labelled sample of candidate pairs.

pipeline/identity_labels.json holds 50 labelled pairs (plus any marked "unsure", which are
reported but not scored). Each pair names two source records by (source, ref) exactly as
identity.py refers to them, a label ("same" / "different") and the reason, written from the
bio pages, staff pages and people.json careers.

How the sample was drawn (deterministically, sha1 order of the pair keys inside each stratum),
from every pair of records in one last-name block whose names are compatible:
  same_url         8  joined by an identical bio URL
  same_other      14  joined without an identical URL (shared org season, URL slug)
  diff_shared_org  7  kept apart although they share an org (Jr./Sr., one staff page, ...);
                      one is "unsure" (pair 28), and pair 51 (Al Smith / Alex Smith, two
                      people.json records with shared Averett seasons) was added by hand
  diff_exact      14  same exact name, kept apart
  diff_nickname    8  nickname-compatible names, kept apart
The positives are easy by construction (the matcher only joins on strong evidence), so the
number that matters is precision; recall here is recall among the sampled pairs only.

Metrics: precision = labelled-same among pairs the matcher joined; recall = joined among
labelled-same; per-stratum agreement. A pair whose record is no longer in the sources is
reported as missing.

Usage: python3 -I pipeline/eval_identity.py [--links data/identity_links.json]
  default: run the matcher on the current sources (no prior ids) and score that
  --links: score an identity_links.json file instead
"""
import json
import sys
from collections import Counter, defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))
LABELS = ROOT / "identity_labels.json"


def person_map_from_matcher() -> dict:
    import identity as I
    mentions, _ = I.load_all()
    mt = I.Matcher()
    mt.run(mentions)
    return {m.key: mt.person_of(m.key) for m in mentions}


def person_map_from_links(path: Path) -> dict:
    return {(r["source"], r["source_ref"]): r["person_id"] for r in json.loads(path.read_text())}


def evaluate(labels: list[dict], pid: dict) -> dict:
    tp = fp = fn = tn = 0
    missing, wrong, unsure = [], [], []
    by_stratum: dict[str, Counter] = defaultdict(Counter)
    for p in labels:
        a, b = (p["a"]["source"], p["a"]["ref"]), (p["b"]["source"], p["b"]["ref"])
        if p["label"] == "unsure":
            unsure.append(p["id"])
            continue
        if a not in pid or b not in pid:
            missing.append(p["id"])
            continue
        pred = pid[a] == pid[b]
        truth = p["label"] == "same"
        tp += pred and truth
        fp += pred and not truth
        fn += (not pred) and truth
        tn += (not pred) and not truth
        by_stratum[p.get("stratum", "?")]["agree" if pred == truth else "disagree"] += 1
        if pred != truth:
            wrong.append({"id": p["id"], "a": p["a"]["name"], "b": p["b"]["name"], "label": p["label"],
                          "predicted": "same" if pred else "different", "reason": p["reason"]})
    scored = tp + fp + fn + tn
    return {
        "pairs_scored": scored, "unsure_excluded": unsure, "missing": missing,
        "confusion": {"tp": tp, "fp": fp, "fn": fn, "tn": tn},
        "precision": round(tp / (tp + fp), 4) if tp + fp else None,
        "recall": round(tp / (tp + fn), 4) if tp + fn else None,
        "accuracy": round((tp + tn) / scored, 4) if scored else None,
        "by_stratum": {k: dict(v) for k, v in sorted(by_stratum.items())},
        "errors": wrong,
    }


def main(argv: list[str]) -> int:
    labels = json.loads(LABELS.read_text())
    if "--links" in argv:
        pid = person_map_from_links(Path(argv[argv.index("--links") + 1]))
    else:
        pid = person_map_from_matcher()
    res = evaluate(labels, pid)
    print(json.dumps(res, indent=1))
    return 0 if not res["errors"] else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
