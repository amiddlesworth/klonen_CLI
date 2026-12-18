"""School logos from Wikimedia Commons, matched through Wikidata: fills the gaps the
schools' own sites left (pipeline/logos.py). The 44 school-site logos are kept as they are.

Matching (data/organizations.json -> Wikidata), registry programs first (FBS .. JUCO),
then the other colleges:
  1. Athletic-program items ("Rowan Profs", P31 Q2367225) and college football-team items
     ("Rowan Profs football", P31 Q18558301 + P641 American football), from two batched
     SPARQL queries, plus the US higher-education items that have a logo (one query) and
     the programs' parent institutions (one query).
  2. A candidate item matches an org on
       - its official website (P856): same host as the org's athletics site, or the same
         .edu domain; and/or
       - its English label or alias = "<short name> <nickname>" (programs), the same plus
         " football" (football teams), or the school's full name (institutions);
     and never on the name alone: a name match must also agree on the state (P131 chain to
     a US state), and a website match must agree on the state or share a name word.
     A candidate whose state disagrees with the org's is dropped. More than one surviving
     item of the same kind is ambiguous: nothing is used and the org is listed.
  3. The logo (P154) is taken from the football-team item, else the athletic-program item,
     else (only when the program has none) the institution item: either the program's
     parent (P361/P127/P749) or an institution matched as above. Which one was used is
     recorded (wikidata_kind). Deprecated statements and logos with an end date (P582) are
     skipped; a preferred one goes first, then the newest start date (P580).

Licences (the hard rule), from the Commons API extmetadata of each file:
  accepted: public domain (PD-textlogo, PD-ineligible, PD-simple, PD-US, ...), CC0,
            CC BY, CC BY-SA (any version);
  rejected: anything else (non-free, fair use, NC/ND, GFDL-only, unclear or missing),
            files not on Commons itself.
  Stored per logo in data/logos.json (source "wikimedia_commons"): licence, short name,
  licence URL, author, credit, usage terms, attribution-required flag, the file page URL
  and a ready attribution line. Trademark rights still apply whatever the copyright status.

Files go through the same checks and processing as logos.py (sanitised SVG, or WebP at
most 256 px, dark tile for white marks) plus Commons-specific ones: the file name or its
categories must name the school (or its nickname), and conference / old / historic /
seal / mascot-photo / uniform / helmet / stadium files are skipped.

Etiquette: one request at a time, at least REQUEST_GAP seconds apart over all hosts;
SPARQL on query.wikidata.org, the Action API on commons.wikimedia.org (maxlag=5, 50 titles
per request), files from upload.wikimedia.org (thumbnails or the SVG original). 429/503 and
maxlag answers are retried after Retry-After (with backoff). Every response is cached in
pipeline/work/cache/wikimedia. A refusal by the network proxy, or a Wikimedia answer that our requests
do not comply with its robot policy (https://w.wiki/4wJS, which asks for contact details in the
User-Agent), stops the run; it is not worked around.

Usage:
  python3 -I pipeline/logos_commons.py match          # SPARQL + matching -> work/commons_match.json
  python3 -I pipeline/logos_commons.py build [--budget SECONDS] [--cache-only]   # licences, files, data/logos.json
                                                     # (resumable: every response is cached)
  python3 -I pipeline/logos_commons.py report         # coverage / licence / ambiguous summary
  python3 -I pipeline/logos_commons.py sheet OUT.html [--sample N] [--seed S]
"""
from __future__ import annotations

import datetime as dt
import hashlib
import html as htmllib
import json
import os
import random
import re
import sys
import time
from collections import Counter
from pathlib import Path
from urllib.parse import quote, unquote, urlparse

import requests

sys.path.insert(0, str(Path(__file__).resolve().parent))
import logos as L  # noqa: E402

ROOT = L.ROOT
DATA = L.DATA
WORK = L.WORK
WM_CACHE = WORK / "cache" / "wikimedia"
MATCH = WORK / "commons_match.json"
BUILD_LOG = WORK / "commons_build.json"
OUT_DIR = L.OUT_DIR
MANIFEST = L.MANIFEST
EXCLUDE = Path(__file__).resolve().parent / "logos_commons_exclude.json"

# Wikimedia's robot policy wants contact details in the User-Agent; they come from the
# environment so no address is committed to the repo.
_CONTACT = os.environ.get("LOGO_FETCH_CONTACT", "").strip()
UA = f"coach-network-logo-fetch/0.1 (private research prototype; {_CONTACT})" if _CONTACT else "coach-network-logo-fetch/0.1 (private research prototype)"
HEADERS = {"User-Agent": UA, "Api-User-Agent": UA}
SPARQL = "https://query.wikidata.org/sparql"
COMMONS_API = "https://commons.wikimedia.org/w/api.php"
UPLOAD = "upload.wikimedia.org"
REQUEST_GAP = float(os.environ.get("LOGO_FETCH_GAP", "1.1"))  # seconds between requests; raise it if Wikimedia asks us to slow down
MAX_SVG_ORIGINAL = 400_000
THUMB_WIDTH = 250

COLLEGE_LEVELS = ("NCAA D-I FBS", "NCAA D-I FCS", "NCAA D-II", "NCAA D-III", "NAIA", "NJCAA/JUCO", "NCAA D-I")
LEVEL_ORDER = {lv: i for i, lv in enumerate(COLLEGE_LEVELS)}

TRADEMARK_NOTE = ("School logos are trademarks of their schools. A free copyright licence or public-domain "
                  "status on Wikimedia Commons does not grant trademark rights.")


class ProxyBlocked(RuntimeError):
    pass


class PolicyRefused(RuntimeError):
    """Wikimedia answered that our requests do not comply with its robot policy: stop, don't work around it."""


# --cache-only: answer from pipeline/work/cache/wikimedia only, no network request
CACHE_ONLY = False


# --------------------------------------------------------------------------- polite client
_last = 0.0


def _cache_path(key: str) -> Path:
    return WM_CACHE / f"{hashlib.sha1(key.encode()).hexdigest()}"


def http_get(url: str, params: dict | None = None, *, binary: bool = False, attempts: int = 14,
             headers: dict | None = None) -> tuple[int, bytes, dict]:
    """GET with the global pace, Retry-After/maxlag handling and the on-disk cache.
    Returns (status, body, {content-type, final_url}). Only 200 (and 404) answers are cached."""
    global _last
    WM_CACHE.mkdir(parents=True, exist_ok=True)
    key = url + "?" + json.dumps(params or {}, sort_keys=True)
    meta_p = _cache_path(key).with_suffix(".json")
    body_p = _cache_path(key).with_suffix(".bin")
    if meta_p.exists():
        m = json.loads(meta_p.read_text())
        return m["status"], body_p.read_bytes() if body_p.exists() else b"", m
    host = urlparse(url).netloc
    if CACHE_ONLY:
        return 0, b"", {"type": "", "final_url": url, "url": url, "not_fetched": True}
    backoff = 5.0
    for attempt in range(attempts):
        wait = REQUEST_GAP - (time.time() - _last)
        if wait > 0:
            time.sleep(wait)
        try:
            r = requests.get(url, params=params, headers={**HEADERS, **(headers or {})}, timeout=90)
        except requests.exceptions.ProxyError as e:
            raise ProxyBlocked(f"{host}: proxy refused the connection: {e}") from e
        except requests.RequestException as e:
            _last = time.time()
            print(f"  {host}: {type(e).__name__}, retry in {backoff:.0f}s", flush=True)
            time.sleep(backoff)
            backoff = min(backoff * 2, 300)
            continue
        finally:
            _last = time.time()
        if r.status_code in (407,) or (r.status_code in (403, 405) and "agent-proxy" in r.text[:2000].lower()):
            raise ProxyBlocked(f"{host}: HTTP {r.status_code} from the proxy: {r.text[:300]!r}")
        retry_after = r.headers.get("Retry-After")
        lag = r.headers.get("X-Database-Lag")
        is_maxlag = r.status_code == 200 and b'"code":"maxlag"' in r.content[:400]
        if r.status_code == 429 and b"robot policy" in r.content:
            m = re.search(rb"Your request does not comply[^<(]*", r.content)
            raise PolicyRefused(f"{host}: HTTP 429: {(m.group(0) if m else r.content[:200]).decode(errors='replace').strip()}")
        if r.status_code in (429, 503) or is_maxlag:
            try:
                ra = float(retry_after) if retry_after else backoff
            except ValueError:
                ra = backoff
            sleep = max(ra, backoff if attempt else ra)
            print(f"  {host}: {r.status_code}{' maxlag ' + str(lag) if is_maxlag else ''}, "
                  f"waiting {sleep:.0f}s (Retry-After {retry_after})", flush=True)
            time.sleep(sleep)
            backoff = min(backoff * 2, 300)
            continue
        meta = {"status": r.status_code, "type": r.headers.get("Content-Type", ""), "final_url": r.url, "url": url}
        if r.status_code in (200, 404):
            body_p.write_bytes(r.content)
            meta_p.write_text(json.dumps(meta))
        return r.status_code, r.content, meta
    return 429, b"", {"type": "", "final_url": url, "url": url, "gave_up": True}


def sparql(query: str) -> list[dict]:
    status, body, _ = http_get(SPARQL, {"query": query, "format": "json"},
                               headers={"Accept": "application/sparql-results+json"})
    if status != 200:
        raise RuntimeError(f"SPARQL failed: HTTP {status} {body[:300]!r}")
    out = []
    for b in json.loads(body)["results"]["bindings"]:
        out.append({k: v["value"] for k, v in b.items()})
    return out


# --------------------------------------------------------------------------- queries
Q_PROGRAMS = """
SELECT ?item ?label ?alias ?site ?logo ?rank ?start ?end ?parent ?iso ?league ?desc WHERE {
  ?item wdt:P31 wd:Q2367225 .
  OPTIONAL { ?item rdfs:label ?label FILTER(LANG(?label)="en") }
  OPTIONAL { ?item skos:altLabel ?alias FILTER(LANG(?alias)="en") }
  OPTIONAL { ?item wdt:P856 ?site }
  OPTIONAL { ?item p:P154 ?st . ?st ps:P154 ?logo ; wikibase:rank ?rank .
             OPTIONAL { ?st pq:P580 ?start } OPTIONAL { ?st pq:P582 ?end } }
  OPTIONAL { ?item wdt:P361|wdt:P127|wdt:P749 ?parent }
  OPTIONAL { ?item (wdt:P131|wdt:P159|wdt:P115/wdt:P131)/wdt:P131* ?s . ?s wdt:P300 ?iso . FILTER(STRSTARTS(?iso, "US-")) }
  OPTIONAL { ?item wdt:P118 ?lg . ?lg rdfs:label ?league FILTER(LANG(?league)="en") }
  OPTIONAL { ?item schema:description ?desc FILTER(LANG(?desc)="en") }
}"""

Q_FOOTBALL = """
SELECT ?item ?label ?alias ?site ?logo ?rank ?start ?end ?parent ?iso ?league ?desc WHERE {
  ?item wdt:P31 wd:Q18558301 ; wdt:P641 wd:Q41323 .
  OPTIONAL { ?item rdfs:label ?label FILTER(LANG(?label)="en") }
  OPTIONAL { ?item skos:altLabel ?alias FILTER(LANG(?alias)="en") }
  OPTIONAL { ?item wdt:P856 ?site }
  OPTIONAL { ?item p:P154 ?st . ?st ps:P154 ?logo ; wikibase:rank ?rank .
             OPTIONAL { ?st pq:P580 ?start } OPTIONAL { ?st pq:P582 ?end } }
  OPTIONAL { ?item wdt:P361|wdt:P127|wdt:P749 ?parent }
  OPTIONAL { ?item (wdt:P131|wdt:P159|wdt:P115/wdt:P131)/wdt:P131* ?s . ?s wdt:P300 ?iso . FILTER(STRSTARTS(?iso, "US-")) }
  OPTIONAL { ?item wdt:P118 ?lg . ?lg rdfs:label ?league FILTER(LANG(?league)="en") }
  OPTIONAL { ?item schema:description ?desc FILTER(LANG(?desc)="en") }
}"""

# US higher-education institutions that have a logo statement.
Q_INSTITUTIONS = """
SELECT ?item ?label ?alias ?site ?logo ?rank ?start ?end ?iso WHERE {
  ?item wdt:P17 wd:Q30 ; wdt:P31/wdt:P279* wd:Q38723 .
  ?item p:P154 ?st . ?st ps:P154 ?logo ; wikibase:rank ?rank .
  OPTIONAL { ?st pq:P580 ?start } OPTIONAL { ?st pq:P582 ?end }
  OPTIONAL { ?item rdfs:label ?label FILTER(LANG(?label)="en") }
  OPTIONAL { ?item skos:altLabel ?alias FILTER(LANG(?alias)="en") }
  OPTIONAL { ?item wdt:P856 ?site }
  OPTIONAL { ?item wdt:P131/wdt:P131* ?s . ?s wdt:P300 ?iso . FILTER(STRSTARTS(?iso, "US-")) }
}"""

# The programs' parent institutions (state and website, for checking a program match).
Q_PARENTS = """
SELECT ?item ?label ?site ?iso WHERE {
  ?prog wdt:P31 wd:Q2367225 ; wdt:P361|wdt:P127|wdt:P749 ?item .
  OPTIONAL { ?item rdfs:label ?label FILTER(LANG(?label)="en") }
  OPTIONAL { ?item wdt:P856 ?site }
  OPTIONAL { ?item wdt:P131/wdt:P131* ?s . ?s wdt:P300 ?iso . FILTER(STRSTARTS(?iso, "US-")) }
}"""


US_STATES = {
    "Alabama": "AL", "Alaska": "AK", "Arizona": "AZ", "Arkansas": "AR", "California": "CA", "Colorado": "CO",
    "Connecticut": "CT", "Delaware": "DE", "Florida": "FL", "Georgia": "GA", "Hawaii": "HI", "Idaho": "ID",
    "Illinois": "IL", "Indiana": "IN", "Iowa": "IA", "Kansas": "KS", "Kentucky": "KY", "Louisiana": "LA",
    "Maine": "ME", "Maryland": "MD", "Massachusetts": "MA", "Michigan": "MI", "Minnesota": "MN",
    "Mississippi": "MS", "Missouri": "MO", "Montana": "MT", "Nebraska": "NE", "Nevada": "NV",
    "New Hampshire": "NH", "New Jersey": "NJ", "New Mexico": "NM", "New York": "NY", "North Carolina": "NC",
    "North Dakota": "ND", "Ohio": "OH", "Oklahoma": "OK", "Oregon": "OR", "Pennsylvania": "PA",
    "Rhode Island": "RI", "South Carolina": "SC", "South Dakota": "SD", "Tennessee": "TN", "Texas": "TX",
    "Utah": "UT", "Vermont": "VT", "Virginia": "VA", "Washington": "WA", "West Virginia": "WV",
    "Wisconsin": "WI", "Wyoming": "WY", "District of Columbia": "DC",
}


def qid(uri: str) -> str:
    return uri.rsplit("/", 1)[-1]


def commons_title(file_uri: str) -> str:
    """http://commons.wikimedia.org/wiki/Special:FilePath/Foo%20bar.svg -> 'File:Foo bar.svg'"""
    return "File:" + unquote(file_uri.rsplit("/", 1)[-1]).replace("_", " ")


def fold_items(rows: list[dict], kind: str) -> dict[str, dict]:
    """SPARQL rows (one per combination) -> {qid: item}."""
    items: dict[str, dict] = {}
    for r in rows:
        q = qid(r["item"])
        it = items.setdefault(q, {"qid": q, "kind": kind, "label": "", "aliases": set(), "sites": set(),
                                  "logos": {}, "parents": set(), "states": set(),
                                  "leagues": set(), "desc": ""})
        if r.get("label"):
            it["label"] = r["label"]
        if r.get("alias"):
            it["aliases"].add(r["alias"])
        if r.get("site"):
            it["sites"].add(r["site"])
        if r.get("parent"):
            it["parents"].add(qid(r["parent"]))
        if r.get("iso"):
            it["states"].add(r["iso"][3:])
        if r.get("league"):
            it["leagues"].add(r["league"])
        if r.get("desc"):
            it["desc"] = r["desc"]
            # "athletic program of X University in Town, Pennsylvania": the state named in the description
            for name, code in US_STATES.items():
                if re.search(rf",\s*{name}\b", r["desc"]):
                    it["states"].add(code)
        if r.get("logo"):
            t = commons_title(r["logo"])
            lg = it["logos"].setdefault(t, {"title": t, "rank": "normal", "start": None, "end": None})
            rank = (r.get("rank") or "").rsplit("#", 1)[-1].replace("Rank", "").lower() or "normal"
            lg["rank"] = rank
            if r.get("start"):
                lg["start"] = max(lg["start"] or "", r["start"][:10])
            if r.get("end"):
                lg["end"] = r["end"][:10]
    for it in items.values():
        for k in ("aliases", "sites", "parents", "states", "leagues"):
            it[k] = sorted(it[k])
        it["logos"] = list(it["logos"].values())
    return items


# --------------------------------------------------------------------------- matching
_STOP = {"the", "of", "at", "and", "university", "college", "state", "community", "football", "athletics"}


def norm(s: str | None) -> str:
    s = (s or "").lower().replace("&", " and ").replace("’", "'")
    s = re.sub(r"\bst\.?\s", "saint ", s)
    s = re.sub(r"[^a-z0-9]+", " ", s)
    return re.sub(r"\s+", " ", s).strip()


def words(s: str | None) -> set[str]:
    return {w for w in norm(s).split() if len(w) > 2 and w not in _STOP}


def site_keys(url: str | None) -> set[str]:
    """Comparable keys of a website: host without www, and the registrable .edu domain."""
    h = L.norm_host(url)
    if not h:
        return set()
    keys = {"host:" + h}
    parts = h.split(".")
    if len(parts) >= 2 and parts[-1] == "edu":
        keys.add("edu:" + ".".join(parts[-2:]))
    return keys


def org_names(org: dict, kind: str) -> set[str]:
    short, nick, full = org.get("shortName") or "", org.get("nickname") or "", org.get("name") or ""
    if kind == "institution":
        return {norm(full)} - {""}
    base = {norm(f"{short} {nick}"), norm(f"{full} {nick}")} if nick else set()
    if kind == "football":
        return {n + " football" for n in base}
    return base


def item_names(it: dict) -> set[str]:
    return {norm(x) for x in [it.get("label"), *it.get("aliases", [])] if x}


def match_kind(org: dict, items: dict[str, dict], kind: str, site_index: dict[str, set[str]],
               name_index: dict[str, set[str]], parents: dict[str, dict] | None = None) -> dict:
    """{'status': 'matched'|'ambiguous'|'none', 'qid', 'evidence', 'candidates'} for one item kind."""
    parents = parents or {}
    by_site: set[str] = set()
    for k in site_keys(org.get("athleticsUrl")):
        by_site |= site_index.get(k, set())
    by_name: set[str] = set()
    for n in org_names(org, kind):
        by_name |= name_index.get(n, set())
    st = org.get("state")
    accepted: dict[str, list[str]] = {}
    name_only: list[str] = []
    for q in sorted(by_site | by_name):
        it = items[q]
        states = set(it["states"])
        for p in it.get("parents", []):
            states |= set(parents.get(p, {}).get("states", []))
        if st and states and st not in states:
            continue  # wrong state: a different school with the same name or a shared host
        ev = []
        if q in by_site:
            ev.append("website")
        if q in by_name:
            ev.append("name")
        state_ok = bool(st and st in states)
        if state_ok:
            ev.append("state")
        conf = {norm(org.get("conference")), norm(org.get("conferenceAbbr"))} - {""}
        conf_ok = bool(conf & {norm(x) for x in it.get("leagues", [])})
        if conf_ok:
            ev.append("conference")
        if "website" not in ev and not (state_ok or conf_ok):
            name_only.append(q)
            continue  # a name alone is never enough
        if "website" in ev and "name" not in ev and not (state_ok or conf_ok):
            # a website match must also share a name word or agree on the state
            if not (words(org.get("name")) | words(org.get("nickname"))) & words(it.get("label")):
                continue
        accepted[q] = ev
    if not accepted:
        if name_only:
            return {"status": "none", "name_only": [{"qid": q, "label": items[q]["label"]} for q in name_only]}
        return {"status": "none"}
    if len(accepted) > 1:
        # one item that matched on website AND name beats name-only/website-only ones
        strong = {q: ev for q, ev in accepted.items() if "website" in ev and "name" in ev}
        if len(strong) == 1:
            accepted = strong
        else:
            return {"status": "ambiguous", "candidates": [
                {"qid": q, "label": items[q]["label"], "evidence": ev} for q, ev in accepted.items()]}
    q, ev = next(iter(accepted.items()))
    return {"status": "matched", "qid": q, "label": items[q]["label"], "evidence": ev}


def build_indexes(items: dict[str, dict]) -> tuple[dict, dict]:
    site_index: dict[str, set[str]] = {}
    name_index: dict[str, set[str]] = {}
    for q, it in items.items():
        for s in it["sites"]:
            for k in site_keys(s):
                site_index.setdefault(k, set()).add(q)
        for n in item_names(it):
            name_index.setdefault(n, set()).add(q)
    return site_index, name_index


def current_logos(it: dict, today: str | None = None) -> list[str]:
    """Logo file titles in preference order: no deprecated ones, none with an end date that has passed."""
    today = today or dt.date.today().isoformat()
    ok = [lg for lg in it.get("logos", []) if lg["rank"] != "deprecated" and not (lg.get("end") and lg["end"] <= today)]
    ok.sort(key=lambda lg: (0 if lg["rank"] == "preferred" else 1, -(int((lg.get("start") or "0")[:4] or 0))))
    return [lg["title"] for lg in ok]


def target_orgs(orgs: list[dict]) -> list[dict]:
    """Registry programs first (FBS .. JUCO), then the other colleges."""
    cols = [o for o in orgs if o.get("level") in LEVEL_ORDER]
    return sorted(cols, key=lambda o: (0 if o.get("inRegistry") else 1, LEVEL_ORDER[o["level"]], o["id"]))


def match_all(orgs: list[dict], programs: dict, football: dict, institutions: dict, parents: dict) -> dict:
    p_idx = build_indexes(programs)
    f_idx = build_indexes(football)
    i_idx = build_indexes(institutions)
    out = {}
    for org in target_orgs(orgs):
        rec: dict = {"org_id": org["id"], "name": org["name"], "level": org.get("level"),
                     "in_registry": bool(org.get("inRegistry")), "state": org.get("state")}
        prog = match_kind(org, programs, "program", *p_idx, parents=parents)
        foot = match_kind(org, football, "football", *f_idx, parents=parents)
        rec["program"], rec["football"] = prog, foot
        chain: list[tuple[str, str, list[str]]] = []  # (kind, qid, logo titles)
        if foot["status"] == "matched":
            chain.append(("football_team", foot["qid"], current_logos(football[foot["qid"]])))
        if prog["status"] == "matched":
            chain.append(("athletic_program", prog["qid"], current_logos(programs[prog["qid"]])))
        has_program_logo = any(t for _, _, t in chain)
        inst = {"status": "none"}
        if not has_program_logo:
            # the institution only when the program has no logo: the program's own parent
            # first, else an institution matched on website/name + state
            par = [p for p in (programs[prog["qid"]]["parents"] if prog["status"] == "matched" else [])
                   if p in institutions]
            if len(par) == 1:
                inst = {"status": "matched", "qid": par[0], "label": institutions[par[0]]["label"],
                        "evidence": ["parent_of_program"]}
            else:
                inst = match_kind(org, institutions, "institution", *i_idx)
            if inst["status"] == "matched":
                chain.append(("institution", inst["qid"], current_logos(institutions[inst["qid"]])))
        rec["institution"] = inst
        rec["chain"] = [{"kind": k, "qid": q, "logos": t} for k, q, t in chain if t]
        if any(x["status"] == "ambiguous" for x in (prog, foot, inst)) and not rec["chain"]:
            rec["result"] = "ambiguous"
        elif not rec["chain"] and any(x.get("name_only") for x in (prog, foot, inst)):
            rec["result"] = "name-only"  # a same-name item without website/state/conference support: not used
        elif rec["chain"]:
            rec["result"] = "matched"
        elif prog["status"] == "matched" or foot["status"] == "matched" or inst["status"] == "matched":
            rec["result"] = "matched-no-logo"
        else:
            rec["result"] = "unmatched"
        out[org["id"]] = rec
    return out


def cmd_match() -> dict:
    orgs = json.loads((DATA / "organizations.json").read_text())
    print("SPARQL: athletic programs", flush=True)
    programs = fold_items(sparql(Q_PROGRAMS), "athletic_program")
    print("SPARQL: football teams", flush=True)
    football = fold_items(sparql(Q_FOOTBALL), "football_team")
    print("SPARQL: institutions with a logo", flush=True)
    institutions = fold_items(sparql(Q_INSTITUTIONS), "institution")
    print("SPARQL: parent institutions", flush=True)
    parents = fold_items(sparql(Q_PARENTS), "institution")
    print(f"items: {len(programs)} programs, {len(football)} football teams, "
          f"{len(institutions)} institutions with logos, {len(parents)} parents", flush=True)
    res = match_all(orgs, programs, football, institutions, parents)
    MATCH.write_text(json.dumps({"generated_at": now(), "matches": res,
                                 "items": {"programs": programs, "football": football,
                                           "institutions": institutions}}, indent=1))
    print(Counter((r["in_registry"], r["result"]) for r in res.values()))
    return res


# --------------------------------------------------------------------------- licences
PD_HINT = re.compile(r"^(pd|public domain)", re.I)


def strip_html(s: str | None) -> str:
    s = re.sub(r"<span[^>]*display:\s*none[^>]*>.*?</span>", "", s or "", flags=re.S)
    s = re.sub(r"<[^>]+>", " ", s)
    return re.sub(r"\s+", " ", htmllib.unescape(s)).strip()


def classify_license(ext: dict) -> tuple[str | None, str]:
    """(licence family or None, reason). Families: public_domain, cc0, cc-by, cc-by-sa."""
    v = lambda k: str((ext.get(k) or {}).get("value") or "").strip()  # noqa: E731
    lic, short, terms = v("License").lower(), v("LicenseShortName"), v("UsageTerms")
    text = f"{lic} {short} {terms}".lower()
    if v("NonFree").lower() == "true" or re.search(r"fair.?use|non-?free", text):
        return None, f"non-free: {short or lic}"
    if not lic and not short:
        return None, "no licence"
    if re.search(r"\b(nc|nd)\b|noncommercial|no ?deriv", text):
        return None, f"not free: {short or lic}"
    if lic in ("cc0",) or re.fullmatch(r"cc0(-1\.0)?", lic) or short.upper().startswith("CC0"):
        return "cc0", short or "CC0"
    if lic == "pd" or (lic.startswith("pd") and not lic.startswith("pdm-")) or PD_HINT.match(short):
        return "public_domain", short or "Public domain"
    if re.fullmatch(r"cc-by-sa-[\d.]+(-[a-z]+)?", lic):
        return "cc-by-sa", short or lic
    if re.fullmatch(r"cc-by-[\d.]+(-[a-z]+)?", lic):
        return "cc-by", short or lic
    return None, f"unaccepted licence: {short or lic}"


def pd_kind(ext: dict) -> str | None:
    """PD-textlogo / PD-ineligible / ... from the file's categories, when given."""
    cats = str((ext.get("Categories") or {}).get("value") or "")
    for c in cats.split("|"):
        c2 = c.strip()
        if re.match(r"PD[ -]", c2) or c2.lower().startswith("pd "):
            return c2
    return None


def attribution(school: str, info: dict) -> str:
    title = info["commons_file"].removeprefix("File:")
    lic = info["license_short"]
    if info["license"] == "public_domain":
        return f"{school} logo: \u201c{title}\u201d, public domain ({info.get('pd_kind') or lic}), via Wikimedia Commons."
    if info["license"] == "cc0":
        return f"{school} logo: \u201c{title}\u201d, CC0, via Wikimedia Commons."
    by = info.get("artist") or "unknown author"
    return f"{school} logo: \u201c{title}\u201d by {by}, {lic}, via Wikimedia Commons ({info['file_page']})."


def commons_info(titles: list[str]) -> dict[str, dict]:
    """extmetadata + urls for up to 50 titles per request; {title: imageinfo-ish dict or {'missing':...}}."""
    out: dict[str, dict] = {}
    for i in range(0, len(titles), 50):
        chunk = titles[i:i + 50]
        params = {"action": "query", "format": "json", "formatversion": "2", "maxlag": "5",
                  "prop": "imageinfo", "iiprop": "url|size|mime|extmetadata", "iiurlwidth": "256",  # (thumburl is not used: see upload_urls)
                  "iiextmetadatafilter": "License|LicenseShortName|LicenseUrl|Artist|Credit|UsageTerms|"
                                         "AttributionRequired|NonFree|Categories|Restrictions|ImageDescription|DateTimeOriginal",
                  "titles": "|".join(chunk), "redirects": "1"}
        status, body, _ = http_get(COMMONS_API, params)
        if status != 200:
            raise RuntimeError(f"Commons API: HTTP {status}")
        q = json.loads(body).get("query", {})
        alias = {}
        for n in q.get("normalized", []) + q.get("redirects", []):
            alias[n["to"]] = alias.get(n["from"], n["from"])
        for p in q.get("pages", []):
            t = p["title"]
            keys = {t, alias.get(t, t)}
            for k in list(keys):
                keys.add(alias.get(k, k))
            rec = {"title": t, "missing": bool(p.get("missing")), "repository": p.get("imagerepository")}
            if p.get("imageinfo"):
                rec.update(p["imageinfo"][0])
            for k in keys:
                out[k] = rec
        print(f"  commons metadata {min(i + 50, len(titles))}/{len(titles)}", flush=True)
    return out


# --------------------------------------------------------------------------- file checks
BAD_FILE = re.compile(
    r"conference|\bconf\b|ncaa[ _]division|seal\b|\bold\b|histor|former|retired|vintage|throwback|"
    r"helmet|uniform|jersey|stadium|\bfield\b|arena|mascot[ _]?(photo|costume)|\bphoto\b|"
    r"\b(18|19)\d\d\b",
    re.I,
)


def file_names_school(title: str, info: dict, org: dict, item: dict) -> bool:
    """The file's name or its Commons categories must name the school, its nickname or its
    Wikidata label: a guard against another school's file on the item."""
    hay = words(title.removeprefix("File:").rsplit(".", 1)[0])
    hay |= words(str(((info.get("extmetadata") or {}).get("Categories") or {}).get("value") or "").replace("|", " "))
    want = words(org.get("shortName")) | words(org.get("name")) | words(org.get("nickname")) | words(item.get("label"))
    # abbreviations: "UNA", "UCF" style short names
    short = norm(org.get("shortName")).replace(" ", "")
    if short and len(short) <= 6:
        want.add(short)
    return bool(hay & want)


def thumb_path(orig_path: str, width: int) -> str | None:
    """/wikipedia/commons/a/ab/Name.svg -> /wikipedia/commons/thumb/a/ab/Name.svg/250px-Name.svg.png"""
    m = re.match(r"^/wikipedia/commons/([0-9a-f])/([0-9a-f]{2})/([^/]+)$", orig_path)
    if not m:
        return None
    name = m.group(3)
    suffix = ".png" if name.lower().endswith(".svg") else ""
    return f"/wikipedia/commons/thumb/{m.group(1)}/{m.group(2)}/{name}/{width}px-{name}{suffix}"


def upload_urls(info: dict) -> list[str]:
    """Files to try on upload.wikimedia.org, in order: the SVG original when small; else a thumbnail at
    the standard 250 px width (the size Wikipedia pages already use, so it is usually cached and costs
    the servers nothing); the original only when it is itself small."""
    mime = info.get("mime") or ""
    p = urlparse(info.get("url") or "")
    if p.netloc != UPLOAD or not p.path:
        return []
    orig = f"https://{UPLOAD}{p.path}"
    out: list[str] = []
    if mime == "image/svg+xml" and (info.get("size") or 0) <= MAX_SVG_ORIGINAL:
        out.append(orig)
    width = info.get("width") or 0
    tp = thumb_path(p.path, THUMB_WIDTH)
    if tp and width > THUMB_WIDTH:
        out.append(f"https://{UPLOAD}{tp}")
    if mime != "image/svg+xml" and (width <= THUMB_WIDTH or (info.get("size") or 0) <= 300_000) and orig not in out:
        out.append(orig)
    return out


def upload_url(info: dict) -> str | None:
    u = upload_urls(info)
    return u[0] if u else None


def process(body: bytes, mime: str) -> tuple[str, bytes, str, dict] | None:
    if mime == "image/svg+xml" or body.lstrip()[:5] in (b"<?xml", b"<svg ") or b"<svg" in body.lstrip()[:300]:
        clean = L.sanitize_svg(body) if len(body) <= L.MAX_SVG_BYTES else None
        return ("svg", clean, L.svg_tile(clean), {}) if clean else None
    res = L.raster(body)
    if not res:
        return None
    webp, tile, info = res
    return "webp", webp, tile, info


def now() -> str:
    return dt.datetime.now(dt.timezone.utc).replace(microsecond=0).isoformat()


def cmd_build(budget: float | None = None) -> None:
    if not MATCH.exists():
        cmd_match()
    m = json.loads(MATCH.read_text())
    matches, items = m["matches"], m["items"]
    lookup = {**items["institutions"], **items["programs"], **items["football"]}
    orgs = {o["id"]: o for o in json.loads((DATA / "organizations.json").read_text())}
    exclude = json.loads(EXCLUDE.read_text()) if EXCLUDE.exists() else {"files": {}, "orgs": {}}
    manifest = {r["org_id"]: r for r in json.loads(MANIFEST.read_text())} if MANIFEST.exists() else {}
    # Gaps only: an org with a school-site or user-uploaded logo is never touched.
    keep_other = {k for k, r in manifest.items() if r.get("source", "school_site") != "wikimedia_commons"}
    todo = [r for r in matches.values() if r["chain"] and r["org_id"] not in keep_other
            and r["org_id"] not in exclude.get("orgs", {})]
    titles = sorted({t for r in todo for c in r["chain"] for t in c["logos"]})
    print(f"{len(todo)} orgs to fill, {len(titles)} candidate files", flush=True)
    meta = commons_info(titles)
    log: dict = json.loads(BUILD_LOG.read_text()) if BUILD_LOG.exists() else {}
    started = time.time()
    for n, r in enumerate(todo):
        oid = r["org_id"]
        if n and n % 10 == 0:
            save_manifest(manifest, log)
            print(f"  {n}/{len(todo)} orgs, {sum(1 for v in log.values() if v['result'] == 'ok')} logos", flush=True)
        if budget and time.time() - started > budget:
            print(f"  time budget reached after {n} orgs; run build again to continue (downloads are cached)", flush=True)
            break
        org = orgs[oid]
        tried = []
        chosen = None
        for c in r["chain"]:
            item = lookup[c["qid"]]
            for t in c["logos"]:
                info = meta.get(t) or {}
                why = None
                if t in exclude.get("files", {}):
                    why = "excluded after review: " + exclude["files"][t]
                elif not info or info.get("missing"):
                    why = "not on Commons"
                elif info.get("repository") not in ("local", None) and info.get("repository") != "local":
                    why = f"not on Commons ({info.get('repository')})"
                elif BAD_FILE.search(t.removeprefix("File:")):
                    why = "file name: old/historic/conference/seal/photo"
                elif not file_names_school(t, info, org, item):
                    why = "file does not name the school"
                if why:
                    tried.append([c["kind"], t, why])
                    continue
                ext = info.get("extmetadata") or {}
                fam, lic_reason = classify_license(ext)
                if not fam:
                    tried.append([c["kind"], t, "licence: " + lic_reason])
                    continue
                urls = upload_urls(info)
                if not urls:
                    tried.append([c["kind"], t, "no upload url"])
                    continue
                status, body, hdr, url = 0, b"", {}, urls[0]
                for url in urls:
                    status, body, hdr = http_get(url, binary=True)
                    if status == 200:
                        break
                if status != 200:
                    tried.append([c["kind"], t, "download not fetched (cache-only run)" if status == 0 else f"download {status}"])
                    continue
                mime = (hdr.get("type") or "").split(";")[0] or (info.get("mime") if "/thumb/" not in url else "image/png")
                res = process(body, mime or "")
                if not res:
                    tried.append([c["kind"], t, "image check failed (too wide/small, photo, bad svg)"])
                    continue
                chosen = (c, item, t, info, fam, lic_reason, url, res)
                break
            if chosen:
                break
        if not chosen:
            log[oid] = {"result": "no-usable-file", "tried": tried, "level": org.get("level"),
                        "in_registry": bool(org.get("inRegistry"))}
            if manifest.get(oid, {}).get("source") == "wikimedia_commons":
                manifest.pop(oid)
            continue
        c, item, t, info, fam, lic_short, url, (kind, blob, tile, iinfo) = chosen
        for ext_ in ("svg", "webp"):
            p = OUT_DIR / f"{oid}.{ext_}"
            if ext_ != kind and p.exists():
                p.unlink()
        (OUT_DIR / f"{oid}.{kind}").write_bytes(blob)
        ext = info.get("extmetadata") or {}
        g = lambda k: strip_html((ext.get(k) or {}).get("value"))  # noqa: E731
        rec = {
            "org_id": oid, "file": f"/logos/{oid}.{kind}", "source": "wikimedia_commons",
            "source_url": info.get("descriptionurl") or f"https://commons.wikimedia.org/wiki/{quote(t.replace(' ', '_'))}",
            "image_url": url, "fetched_at": (manifest.get(oid) or {}).get("fetched_at") if
            (manifest.get(oid) or {}).get("image_url") == url else now(),
            "kind": kind, "tile": tile,
            "commons_file": t, "file_page": info.get("descriptionurl"),
            "wikidata_item": c["qid"], "wikidata_label": item.get("label"), "wikidata_kind": c["kind"],
            "license": fam, "license_short": lic_short, "license_url": g("LicenseUrl") or None,
            "pd_kind": pd_kind(ext) if fam == "public_domain" else None,
            "artist": g("Artist") or None, "credit": g("Credit") or None, "usage_terms": g("UsageTerms") or None,
            "attribution_required": g("AttributionRequired").lower() == "true" or fam in ("cc-by", "cc-by-sa"),
            "restrictions": g("Restrictions") or None,
            "trademark_note": TRADEMARK_NOTE,
        }
        rec["attribution"] = attribution(org["shortName"], rec)
        manifest[oid] = rec
        log[oid] = {"result": "ok", "kind": c["kind"], "file": t, "license": fam, "tried": tried,
                    "level": org.get("level"), "in_registry": bool(org.get("inRegistry")), "info": iinfo}
    # Commons rows whose org is now excluded are dropped too
    for oid in list(manifest):
        if manifest[oid].get("source") == "wikimedia_commons" and oid in exclude.get("orgs", {}):
            manifest.pop(oid)
            for ext_ in ("svg", "webp"):
                (OUT_DIR / f"{oid}.{ext_}").unlink(missing_ok=True)
    save_manifest(manifest, log)
    cmd_report()


def save_manifest(manifest: dict, log: dict) -> None:
    for r in manifest.values():
        r.setdefault("source", "school_site")  # rows from pipeline/logos.py
    rows = sorted(manifest.values(), key=lambda x: x["org_id"])
    MANIFEST.write_text(json.dumps(rows, indent=1, ensure_ascii=False) + "\n")
    BUILD_LOG.write_text(json.dumps(log, indent=1))
    keep = {Path(x["file"]).name for x in rows}
    for p in OUT_DIR.iterdir():
        if p.name not in keep:
            p.unlink()


# --------------------------------------------------------------------------- report / sheet
def staffed_orgs() -> set[str]:
    people = json.loads((DATA / "people.json").read_text())
    return {p["currentOrgId"] for p in people if p.get("currentOrgId")}


def coverage(rows: list[dict], orgs: list[dict], staffed: set[str], source: str | None = None) -> dict:
    have = {r["org_id"] for r in rows if source is None or r.get("source", "school_site") == source}
    out = {}
    for lv in COLLEGE_LEVELS[:-1]:
        reg = [o for o in orgs if o.get("inRegistry") and o.get("level") == lv]
        st = [o for o in reg if o["id"] in staffed]
        out[lv] = {"staffed": [sum(o["id"] in have for o in st), len(st)],
                   "all": [sum(o["id"] in have for o in reg), len(reg)]}
    other = [o for o in orgs if not o.get("inRegistry") and o.get("level") in LEVEL_ORDER]
    out["other colleges"] = {"all": [sum(o["id"] in have for o in other), len(other)]}
    return out


def cmd_report() -> None:
    orgs = json.loads((DATA / "organizations.json").read_text())
    rows = json.loads(MANIFEST.read_text())
    staffed = staffed_orgs()
    print("coverage (registry with staff / all registry), all sources:")
    for lv, c in coverage(rows, orgs, staffed).items():
        print(f"  {lv:16} {c.get('staffed', '')}  {c['all']}")
    print("  of which Wikimedia Commons:")
    for lv, c in coverage(rows, orgs, staffed, "wikimedia_commons").items():
        print(f"  {lv:16} {c.get('staffed', '')}  {c['all']}")
    com = [r for r in rows if r.get("source") == "wikimedia_commons"]
    print("licences:", Counter(r["license"] for r in com))
    print("pd kinds:", Counter(r.get("pd_kind") for r in com if r["license"] == "public_domain"))
    print("item kind used:", Counter(r["wikidata_kind"] for r in com))
    print("by source:", Counter(r.get("source", "school_site") for r in rows))
    if MATCH.exists():
        mm = json.loads(MATCH.read_text())["matches"]
        print("match results (registry?, result):", Counter((r["in_registry"], r["result"]) for r in mm.values()))
    if BUILD_LOG.exists():
        bl = json.loads(BUILD_LOG.read_text())
        reasons = Counter(t[2].split(":")[0] for v in bl.values() if v["result"] != "ok" for t in v["tried"])
        print("rejections (files):", reasons)
    write_status()


STATUS = DATA / "logos_commons_status.json"


def write_status() -> None:
    """data/logos_commons_status.json: per org, what matching and the build found (for review and resuming):
    matched items, ambiguous and name-only candidates (never used), unmatched orgs, and for each matched
    org the file tried and why it was or was not used."""
    if not MATCH.exists():
        return
    mm = json.loads(MATCH.read_text())["matches"]
    bl = json.loads(BUILD_LOG.read_text()) if BUILD_LOG.exists() else {}
    out = []
    for oid, r in mm.items():
        row = {"org_id": oid, "name": r["name"], "level": r["level"], "in_registry": r["in_registry"], "result": r["result"]}
        for k in ("program", "football", "institution"):
            x = r[k]
            if x["status"] == "matched":
                row[k] = {"qid": x["qid"], "label": x["label"], "evidence": x["evidence"]}
            elif x["status"] == "ambiguous":
                row[k] = {"ambiguous": x["candidates"]}
            elif x.get("name_only"):
                row[k] = {"name_only_not_used": x["name_only"]}
        if oid in bl:
            row["build"] = {"result": bl[oid]["result"], "tried": bl[oid]["tried"]}
        out.append(row)
    STATUS.write_text(json.dumps({"generated_at": now(), "orgs": out}, indent=1, ensure_ascii=False) + "\n")


def cmd_sheet(out: str, sample: int | None, seed: int, only_source: str = "wikimedia_commons") -> None:
    rows = [r for r in json.loads(MANIFEST.read_text()) if r.get("source", "school_site") == only_source]
    orgs = {o["id"]: o for o in json.loads((DATA / "organizations.json").read_text())}
    rows.sort(key=lambda r: (LEVEL_ORDER.get(orgs[r["org_id"]].get("level"), 9), r["org_id"]))
    if sample and sample < len(rows):
        rng = random.Random(seed)
        by: dict[str, list] = {}
        for r in rows:
            by.setdefault(orgs[r["org_id"]].get("level") or "?", []).append(r)
        picked: list = []
        while len(picked) < sample and any(by.values()):
            for lv in sorted(by):
                if by[lv] and len(picked) < sample:
                    picked.append(by[lv].pop(rng.randrange(len(by[lv]))))
        rows = picked
    cells = []
    for r in rows:
        o = orgs[r["org_id"]]
        bg = "#1f2937" if r.get("tile") == "dark" else "#f4f4f5"
        src = (OUT_DIR / Path(r["file"]).name).resolve().as_uri()
        lic = {"public_domain": "PD", "cc0": "CC0"}.get(r.get("license"), r.get("license_short"))
        cells.append(
            f'<div class="c"><div class="t" style="background:{bg}"><img src="{src}"></div>'
            f'<div class="n"><b>{htmllib.escape(o["shortName"])}</b> {htmllib.escape(o.get("nickname") or "")}'
            f'<br><small>{htmllib.escape(o.get("level") or "")} · {o.get("state") or ""} · {lic} · '
            f'{r.get("wikidata_kind", "")[:4]}<br>{htmllib.escape(r.get("commons_file", "")[5:45])}</small></div></div>')
    page = ("<!doctype html><meta charset=utf-8><style>body{font:11px system-ui;margin:12px;background:#fff}"
            ".g{display:grid;grid-template-columns:repeat(10,1fr);gap:8px}.t{width:96px;height:96px;"
            "display:flex;align-items:center;justify-content:center;border-radius:12px;padding:8px;box-sizing:border-box}"
            ".t img{max-width:100%;max-height:100%;object-fit:contain}.n{margin-top:3px;line-height:1.25}"
            "small{color:#555;word-break:break-all}</style>"
            f'<div class="g">{"".join(cells)}</div>')
    Path(out).write_text(page)
    print("wrote", out, len(cells))


def main(argv: list[str]) -> int:
    cmd = argv[1] if len(argv) > 1 else "report"
    global CACHE_ONLY
    CACHE_ONLY = "--cache-only" in argv
    try:
        if cmd == "match":
            cmd_match()
        elif cmd == "build":
            cmd_build(float(argv[argv.index("--budget") + 1]) if "--budget" in argv else None)
        elif cmd == "report":
            cmd_report()
        elif cmd == "sheet":
            sample = int(argv[argv.index("--sample") + 1]) if "--sample" in argv else None
            seed = int(argv[argv.index("--seed") + 1]) if "--seed" in argv else 7
            cmd_sheet(argv[2], sample, seed)
        else:
            print(__doc__)
            return 2
    except (ProxyBlocked, PolicyRefused) as e:
        print(f"STOPPED: {e}", file=sys.stderr)
        return 3
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
