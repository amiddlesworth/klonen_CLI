"""School logos, taken only from each school's own official athletics website.

Every logo is a school trademark. We keep one small display copy per school (for the
app's avatars) and a manifest saying exactly where it came from; nothing is taken from
third-party logo sites, CDNs or encyclopedias, and nothing is generated or guessed.

How a logo is found (per organization with a known athletics site):
  1. Pages of that site already in the crawl cache (pipeline/work/cache, the staff and
     bio pages we fetched earlier) are mined for the site's own header/brand logo:
       - SIDEARM:  /images/logos/site/site.png (the site logo; /images/logos/<x>.png on the
                   same pages are opponents' and conference logos and are never used);
       - WMT:      the "logo" entry of the Nuxt payload / header__logo image, or the
                   WordPress custom-logo image in the header;
       - Presto and others: the image inside the header's home link / an <img> whose
                   class, id or alt says logo, inside <header> or the site's top bar;
       - then rel=apple-touch-icon / rel=icon (>= 120 px), and og:image only when the
                   page labels it the logo or the file is named a logo (never a news photo).
  2. Only orgs with no cached page get their home page fetched, through crawl.fetch
     unchanged (robots.txt, 1 request/s per host, Retry-After, disk cache).
  3. The image itself is downloaded with the same politeness rules (crawl's robots and
     per-host rate limit; raw bytes cached in pipeline/work/logo_cache).
Sites that blocked us (403 / robots on the staff crawl or the season-staff crawl, or a
403/429 or unreadable robots.txt on any request here) are skipped entirely: no further
page or image request goes to them. A robots.txt Disallow of a path is honoured for that
path and the next candidate is tried. Most SIDEARM sites disallow /images/ for every
crawler, so their site logo (/images/logos/site/site.png) is not fetched, and the same
file is not taken from SIDEARM's CDN or image service either: those schools keep the
initials.

Each candidate is checked (real image, at least 48 px, not a tracking pixel, not too
wide/tall, not a sponsor / conference / NCAA / platform logo by name) and stored:
  web/public/logos/<org-id>.svg  sanitised SVG (no scripts, foreignObject, event
                                 handlers, external references), or
  web/public/logos/<org-id>.webp raster resized to at most 256 px.
Manifest data/logos.json: [{org_id, file, source: "school_site", source_url, image_url, fetched_at, kind, tile}]
(rows with source "wikimedia_commons" come from pipeline/logos_commons.py and are left alone, unless the
school's own site now gives a logo, which replaces them)
where tile is "light" (show on a light tile) or "dark" (a white/light logo that needs a
dark tile to be visible).

Usage:
  python3 -I pipeline/logos.py scan           # candidates from the cache only (no network)
  python3 -I pipeline/logos.py build [--no-fetch] [--only id,id]
  python3 -I pipeline/logos.py sheet OUT.html [--sample 40] [--seed 7]
"""
from __future__ import annotations

import base64
import concurrent.futures as cf
import datetime as dt
import hashlib
import io
import json
import random
import re
import sys
import time
from pathlib import Path
from urllib.parse import urljoin, urlparse, unquote

import requests
from bs4 import BeautifulSoup

sys.path.insert(0, str(Path(__file__).resolve().parent))
import crawl  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
WORK = ROOT / "pipeline" / "work"
CACHE = WORK / "cache"
LOGO_CACHE = WORK / "logo_cache"
STATE = WORK / "logos_state.json"
OUT_DIR = ROOT / "web" / "public" / "logos"
MANIFEST = DATA / "logos.json"

MAX_PX = 256
MIN_PX = 48
MAX_ASPECT = 4.5
MAX_SVG_BYTES = 400_000
MAX_IMG_BYTES = 8_000_000
PAGES_PER_HOST = 4

# Names that mark an image as somebody else's logo (sponsor, conference, governing
# body, site platform) rather than the school's own.
NOT_SCHOOL = re.compile(
    r"sponsor|partner|ncaa|naia|njcaa|cccaa|conference|playfly|learfield|sidearm|wmt[_-]?logo|"
    r"presto|nike|adidas|under.?armou?r|coca|pepsi|wells.?fargo|ticketmaster|seatgeek|"
    r"twitter|facebook|instagram|youtube|tiktok|apple-app|google-play|app-?store|"
    r"amrivers|american.?rivers|footer-logo-association|placeholder|avatar|headshot",
    re.I,
)
# Conference abbreviations: checked against image file names only (a school's alt text
# can legitimately contain e.g. "Sac State").
CONF_FILE = re.compile(
    r"(^|[^a-z])(sec|acc|bigten|big-?ten|big-?12|pac-?12|mac|cusa|sunbelt|mwc|aac|caa|swac|meac|"
    r"gliac|psac|gac|nsic|riac|miaa|lsc|siac|ciaa|sac|gsc|nescac|odac|cac|iiac|wiac|ciac|uaa|"
    r"nwc|scac|usasouth|hcac|oac|centennial)([^a-z]|$)",
    re.I,
)
LOGO_WORD = re.compile(r"logo|brand|wordmark|primary|mark\b|athletics", re.I)


# --------------------------------------------------------------------------- inputs
def norm_host(url: str | None) -> str:
    h = urlparse(url or "").netloc.lower().split(":")[0]
    return h[4:] if h.startswith("www.") else h


def load_targets() -> list[dict]:
    """Organizations with a known official athletics site."""
    orgs = json.loads((DATA / "organizations.json").read_text())
    return [o for o in orgs if o.get("athleticsUrl")]


def blocked_ids() -> dict[str, str]:
    """Programs whose site refused us on an earlier crawl: never contacted again."""
    out: dict[str, str] = {}
    staff = WORK / "staff.json"
    if staff.exists():
        for s in json.loads(staff.read_text()):
            st = str(s.get("status"))
            if st in ("403", "202") or st.startswith("robots"):
                out[s["program_id"]] = f"staff crawl: {st}"
    # Sites that refused a request of this script on an earlier run: never contacted again.
    mine = WORK / "logos_blocked.json"
    if mine.exists():
        for pid, why in json.loads(mine.read_text()).items():
            out.setdefault(pid, why)
    prog = WORK / "season_staffs" / "progress.json"
    if prog.exists():
        for pid, p in json.loads(prog.read_text()).items():
            if str(p.get("status", "")).startswith("blocked") and pid not in out:
                out[pid] = f"season crawl: {(p.get('blocked') or '')[:60]}"
    return out


def cache_index() -> dict[str, list[tuple[int, str]]]:
    """host -> [(size, cache file)] for successful pages, built once and kept in work/."""
    path = WORK / "logos_cache_index.json"
    if path.exists():
        return {k: [tuple(x) for x in v] for k, v in json.loads(path.read_text()).items()}
    idx: dict[str, list] = {}
    for f in CACHE.iterdir():
        try:
            d = json.loads(f.read_text())
        except (OSError, ValueError):
            continue
        if str(d.get("status")) != "200" or not d.get("html"):
            continue
        idx.setdefault(norm_host(d.get("final_url")), []).append((len(d["html"]), f.name))
    path.write_text(json.dumps(idx))
    return idx


# --------------------------------------------------------------------------- candidates
def _imgproxy_original(u: str) -> str | None:
    """WMT image proxy URLs carry the original file URL base64-encoded in the last segment."""
    m = re.search(r"/imgproxy/.*/([A-Za-z0-9_-]{16,})(?:\.\w+)?$", u)
    if not m:
        return None
    s = m.group(1)
    try:
        return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4)).decode()
    except (ValueError, UnicodeDecodeError):
        return None


def _name_of(u: str) -> str:
    orig = _imgproxy_original(u) or u
    return unquote(urlparse(orig).path.rsplit("/", 1)[-1])


def _img_src(img) -> str | None:
    for attr in ("src", "data-src", "data-lazy-src", "data-original"):
        v = img.get(attr)
        if v and not v.startswith("data:"):
            return v.strip()
    ss = img.get("srcset") or img.get("data-srcset")
    if ss:
        parts = [p.strip().split(" ")[0] for p in ss.split(",") if p.strip()]
        if parts:
            return parts[-1]
    return None


def _bad(text: str) -> bool:
    return bool(NOT_SCHOOL.search(text or ""))


def find_candidates(html: str, base: str) -> list[tuple[str, str]]:
    """Ordered (rule, absolute image URL) candidates for the site's own logo."""
    out: list[tuple[str, str]] = []

    def add(rule: str, u: str | None, ctx: str = "") -> None:
        if not u or u.startswith("data:"):
            return
        u = urljoin(base, u.replace("&amp;", "&"))
        name = _name_of(u)
        if rule != "sidearm-site" and (_bad(name) or _bad(ctx) or CONF_FILE.search(name.rsplit(".", 1)[0])):
            return
        if u not in [x[1] for x in out]:
            out.append((rule, u))

    # SIDEARM site logo (svg variant first when the page links one)
    for m in re.finditer(r"""["'(]([^"'()\s]*/images/logos/site/site\.(?:svg|png))""", html):
        add("sidearm-site", m.group(1))
    out.sort(key=lambda x: 0 if x[1].endswith(".svg") else 1)

    soup = BeautifulSoup(html, "lxml")
    for t in soup(["footer"]):
        t.decompose()

    # Structured data: the site's own Organization / SportsOrganization "logo" (WMT puts
    # its header logo here; its header <img> is lazy-loaded). Sponsor blocks also carry a
    # "logo" key, so only a logo attached to an organization @type is used.
    for m in re.finditer(
        r'"@type"\s*:\s*"(?:SportsOrganization|SportsTeam|Organization|CollegeOrUniversity|EducationalOrganization)"'
        r'[^{}]{0,400}?"logo"\s*:\s*(?:\{[^{}]*?"url"\s*:\s*)?"([^"]+)"', html):
        add("jsonld-logo", json.loads('"' + m.group(1) + '"'))

    # Header image inside the home link, or whose class/id/alt says logo
    headers = soup.find_all(["header"]) + soup.select(
        "[class*=header], [id*=header], [class*=masthead], [class*=navbar-brand], [class*=site-logo], [class*=brand]"
    )
    seen = set()
    for hd in headers[:12]:
        for img in hd.find_all("img"):
            if id(img) in seen:
                continue
            seen.add(id(img))
            meta = " ".join(
                [img.get("alt") or "", " ".join(img.get("class") or []), img.get("id") or ""]
            )
            parent_cls = " ".join(
                " ".join(p.get("class") or []) for p in img.parents if getattr(p, "get", None)
            )[:400]
            if _bad(meta) or re.search(r"sponsor|partner|ad-|banner", parent_cls, re.I):
                continue
            a = img.find_parent("a")
            home = a is not None and urlparse(urljoin(base, a.get("href") or "")).path in ("", "/")
            src = _img_src(img)
            if not src:
                continue
            if re.search(r"logo|brand|wordmark", meta + " " + src + " " + parent_cls, re.I) or home:
                add("header-img", src, meta)
    # Inline <img class=...logo...> anywhere before the main content
    for img in soup.find_all("img", limit=60):
        meta = " ".join([img.get("alt") or "", " ".join(img.get("class") or []), img.get("id") or ""])
        src = _img_src(img) or ""
        if re.search(r"(^|[\s_-])(main|site|header|custom|primary)[\s_-]?logo", meta + " " + src, re.I):
            add("logo-img", src, meta)

    # Touch icons (square brand marks), largest first
    icons = []
    for link in soup.find_all("link", rel=True):
        rel = " ".join(link.get("rel")).lower()
        if "apple-touch-icon" in rel or rel in ("icon", "shortcut icon"):
            href = link.get("href")
            if not href or href.endswith(".ico"):
                continue
            size = 0
            m2 = re.search(r"(\d+)x\d+", link.get("sizes") or "")
            if m2:
                size = int(m2.group(1))
            elif "apple-touch-icon" in rel:
                size = 180
            if size >= 120 or "apple-touch-icon" in rel:
                icons.append((size, href))
    for _, href in sorted(icons, reverse=True):
        add("touch-icon", href)

    # og:image only when the page says it is the logo (og:image:alt) or the file is
    # named a logo, and only when it is on the school's own site (an og:image on a
    # platform image service is not used).
    metas = {}
    for meta in soup.find_all("meta"):
        k = (meta.get("property") or meta.get("name") or "").lower()
        if k in ("og:image", "og:image:alt") and k not in metas:
            metas[k] = meta.get("content") or ""
    og = metas.get("og:image", "")
    if og and "?" not in og and norm_host(urljoin(base, og)).split(".")[-2:] == norm_host(base).split(".")[-2:]:
        if re.search(r"logo", _name_of(og), re.I) or re.search(r"\blogo\b", metas.get("og:image:alt", ""), re.I):
            add("og-logo", og)
    return out


# --------------------------------------------------------------------------- polite image fetch
_blocked_hosts: set[str] = set()


def fetch_bytes(url: str) -> tuple[int | str, bytes, str]:
    """GET an image with crawl's robots.txt and per-host rate rules; cached on disk."""
    LOGO_CACHE.mkdir(parents=True, exist_ok=True)
    key = hashlib.sha1(url.encode()).hexdigest()
    meta_p, body_p = LOGO_CACHE / f"{key}.json", LOGO_CACHE / f"{key}.bin"
    if meta_p.exists():
        m = json.loads(meta_p.read_text())
        return m["status"], body_p.read_bytes() if body_p.exists() else b"", m.get("type", "")
    host = crawl._host(url)
    if host in _blocked_hosts:
        return "host-blocked", b"", ""
    with crawl._lock_for(host):
        rp = crawl._robots_for(host)
        if isinstance(rp, tuple):
            _blocked_hosts.add(host)
            return "robots-unreachable", b"", ""
        if not crawl.robots_allows(rp, url):
            return "robots-disallowed", b"", ""
        crawl._wait_turn(host, crawl._interval_for(rp, crawl.MIN_INTERVAL))
        try:
            r = requests.get(url, headers=crawl.HEADERS, timeout=30, stream=True)
            body = r.raw.read(MAX_IMG_BYTES + 1, decode_content=True)
        except requests.RequestException as e:
            return f"error: {type(e).__name__}", b"", ""
        finally:
            crawl._host_last[host] = time.time()
    status, ctype = r.status_code, r.headers.get("Content-Type", "")
    if status in (401, 403, 429):
        _blocked_hosts.add(host)
    if status == 200 and len(body) <= MAX_IMG_BYTES:
        body_p.write_bytes(body)
        meta_p.write_text(json.dumps({"status": status, "type": ctype, "url": url, "final_url": r.url}))
    return status, body, ctype


# --------------------------------------------------------------------------- image checks
SVG_NS = "http://www.w3.org/2000/svg"
XLINK = "{http://www.w3.org/1999/xlink}href"


def sanitize_svg(data: bytes) -> bytes | None:
    """Keep drawing elements only: drop scripts, foreignObject, event handlers, external refs."""
    from lxml import etree

    parser = etree.XMLParser(resolve_entities=False, no_network=True, remove_comments=True,
                             remove_pis=True, huge_tree=False, load_dtd=False)
    try:
        root = etree.fromstring(data, parser)
    except etree.XMLSyntaxError:
        return None
    if etree.QName(root).localname != "svg":
        return None
    for el in list(root.iter()):
        if not isinstance(el.tag, str):
            el.getparent().remove(el)
            continue
        name = etree.QName(el).localname.lower()
        if name in ("script", "foreignobject", "iframe", "embed", "object", "audio", "video",
                    "animate", "set", "animatemotion", "animatetransform", "handler", "metadata"):
            el.getparent().remove(el)
            continue
        for attr in list(el.attrib):
            local = etree.QName(attr).localname.lower()
            val = el.attrib[attr]
            if local.startswith("on"):
                del el.attrib[attr]
            elif local == "href":
                if not (val.startswith("#") or re.match(r"data:image/(png|jpeg|gif|webp);base64,", val)):
                    del el.attrib[attr]
            elif re.search(r"url\(\s*['\"]?(?!#)", val) or "javascript:" in val.lower():
                del el.attrib[attr]
        if name == "style" and el.text and re.search(r"@import|url\(\s*['\"]?(?!#)", el.text):
            el.text = re.sub(r"@import[^;]+;|url\(\s*['\"]?(?!#)[^)]*\)", "none", el.text)
        if name == "a":  # unwrap links: keep children
            parent = el.getparent()
            i = parent.index(el)
            for child in list(el):
                parent.insert(i, child)
                i += 1
            parent.remove(el)
    if "viewBox" not in root.attrib:
        w = re.match(r"[\d.]+", root.get("width", "") or "")
        h = re.match(r"[\d.]+", root.get("height", "") or "")
        if not (w and h):
            return None
        root.set("viewBox", f"0 0 {w.group(0)} {h.group(0)}")
    vb = [float(x) for x in re.split(r"[\s,]+", root.get("viewBox").strip())[:4]]
    if len(vb) < 4 or vb[2] <= 0 or vb[3] <= 0:
        return None
    aspect = max(vb[2] / vb[3], vb[3] / vb[2])
    if aspect > MAX_ASPECT:
        return None
    for a in ("width", "height"):
        root.attrib.pop(a, None)
    root.set("preserveAspectRatio", "xMidYMid meet")
    out = etree.tostring(root, xml_declaration=False, encoding="utf-8")
    if not re.search(rb"<(path|polygon|rect|circle|ellipse|polyline|line|text|image|use)\b", out):
        return None
    return out


def svg_tile(svg: bytes) -> str:
    """'dark' when every explicit fill/stroke colour is white-ish (a logo drawn for dark headers)."""
    cols = re.findall(rb"(?:fill|stroke|stop-color)\s*[:=]\s*[\"']?\s*(#[0-9a-fA-F]{3,6}|white|rgb\([^)]*\))", svg)
    if not cols:
        return "light"
    def lum(c: bytes) -> float:
        c = c.decode().lower()
        if c == "white":
            return 1.0
        if c.startswith("rgb"):
            r, g, b = [float(x) for x in re.findall(r"[\d.]+", c)[:3]]
        else:
            h = c[1:]
            if len(h) == 3:
                h = "".join(x * 2 for x in h)
            r, g, b = int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16)
        return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255
    ls = [lum(c) for c in cols]
    # White marks (all light), or white text with only a mid-tone accent (e.g. white
    # wordmark + orange icon): unreadable on a light tile.
    return "dark" if max(ls) > 0.85 and min(ls) > 0.45 else "light"


def _clear_white_border(im) -> None:
    """A logo flattened onto white: make the white around it transparent. Only white
    connected to the image edge is cleared, so white inside the mark stays."""
    from PIL import ImageDraw

    w, h = im.size
    if min(im.getchannel("A").getextrema()) < 250:
        return  # already has transparency
    corners = [(0, 0), (w - 1, 0), (0, h - 1), (w - 1, h - 1)]
    if not all(min(im.getpixel(c)[:3]) >= 238 for c in corners):
        return
    for c in corners:
        if im.getpixel(c)[3] != 0:
            ImageDraw.floodfill(im, c, (255, 255, 255, 0), thresh=24)


def _pixels(im) -> list:
    get = getattr(im, "get_flattened_data", None)
    return list(get() if get else im.getdata())


def raster(data: bytes) -> tuple[bytes, str, dict] | None:
    """Validate and shrink a raster logo -> (webp bytes, tile, info) or None."""
    from PIL import Image, ImageOps

    try:
        im = Image.open(io.BytesIO(data))
        im.load()
    except Exception:
        return None
    fmt = (im.format or "").upper()
    if getattr(im, "n_frames", 1) > 1:
        im.seek(0)
    im = ImageOps.exif_transpose(im).convert("RGBA")
    _clear_white_border(im)
    has_alpha = min(im.getchannel("A").getextrema()) < 250
    w, h = im.size
    info = {"w": w, "h": h, "fmt": fmt}
    if min(w, h) < MIN_PX // 2 or max(w, h) < MIN_PX:
        return None
    # trim transparent margins, then fully uniform margins
    bbox = im.getchannel("A").point(lambda a: 255 if a > 8 else 0).getbbox()
    if not bbox:
        return None
    im = im.crop(bbox)
    w, h = im.size
    if max(w / h, h / w) > MAX_ASPECT:
        return None
    alpha = im.getchannel("A")
    small = im.copy()
    small.thumbnail((64, 64))
    px = [p for p in _pixels(small) if p[3] > 128]
    if not px:
        return None
    sample = im.resize((128, 128), Image.NEAREST)
    colours = len({(r >> 3, g >> 3, b >> 3) for r, g, b, a in _pixels(sample) if a > 128})
    opaque_share = sum(1 for a in _pixels(alpha.resize((32, 32))) if a > 250) / 1024
    info.update(colours=colours, opaque=round(opaque_share, 2))
    # A full-bleed opaque image with many colours is a photo, not a logo
    if fmt == "JPEG" and opaque_share > 0.98 and colours > 2500:
        return None
    lum = sum(0.2126 * r + 0.7152 * g + 0.0722 * b for r, g, b, _ in px) / (255 * len(px))
    # A light mark drawn on transparency (for a dark header) is invisible on a light tile.
    tile = "dark" if lum > 0.86 and has_alpha else "light"
    info["lum"] = round(lum, 2)
    im.thumbnail((MAX_PX, MAX_PX), Image.LANCZOS)
    buf = io.BytesIO()
    im.save(buf, "WEBP", quality=90, method=6)
    return buf.getvalue(), tile, info


# --------------------------------------------------------------------------- build
RULE_RANK = {"sidearm-site": 0, "jsonld-logo": 1, "header-img": 2, "logo-img": 3, "og-logo": 4, "touch-icon": 5}


def pages_for(org: dict, idx: dict) -> list[tuple[str, str, str]]:
    """Up to PAGES_PER_HOST cached pages of the org's site: (cache file, final url, html)."""
    host = norm_host(org["athleticsUrl"])
    rows = sorted(idx.get(host, []))
    out = []
    for _, name in rows[:PAGES_PER_HOST]:
        d = json.loads((CACHE / name).read_text())
        out.append((name, d["final_url"], d["html"]))
    return out


def candidates_for(org: dict, idx: dict, allow_fetch: bool, log: dict) -> tuple[str, list[tuple[str, str, str]]]:
    """(origin, [(rule, image_url, page_url)]) ; origin is 'cache' or 'fetched'."""
    cands: list[tuple[str, str, str]] = []
    origin = "cache"
    pages = pages_for(org, idx)
    if not pages:  # with --no-fetch crawl.CACHE_ONLY is set: only an already-cached home page
        url = org["athleticsUrl"].rstrip("/") + "/"
        status, final, html = crawl.fetch(url)
        log["home_status"] = str(status)
        if status == 200 and html:
            pages = [("", final, html)]
            origin = "fetched"
        elif str(status) in ("401", "403", "429") or str(status).startswith("robots"):
            log["blocked"] = f"home page: {status}"
            return origin, []
    for _, page_url, html in pages:
        for rule, u in find_candidates(html, page_url):
            if u not in [c[1] for c in cands]:
                cands.append((rule, u, page_url))
    cands.sort(key=lambda c: RULE_RANK.get(c[0], 9))
    return origin, cands


def pick(org: dict, idx: dict, allow_fetch: bool, log: dict) -> tuple | None:
    """Try the org's candidates in order; the first valid image wins."""
    origin, cands = candidates_for(org, idx, allow_fetch, log)
    log["origin"] = origin
    log["candidates"] = [c[:2] for c in cands[:8]]
    if log.get("blocked"):
        return None
    tried: list = []
    log["tried"] = tried
    for rule, url, page in cands[:6]:
        if not allow_fetch and not (LOGO_CACHE / f"{hashlib.sha1(url.encode()).hexdigest()}.json").exists():
            tried.append([url, "not-fetched"])
            continue
        if not _same_site(url, page):
            tried.append([url, "other-host"])
            continue
        status, body, ctype = fetch_bytes(url)
        if status != 200:
            tried.append([url, str(status)])
            # A robots.txt Disallow covers that path only: the file is not requested and the
            # next candidate is tried. A refusal of the request itself (401/403/429, an
            # unreadable robots.txt) stops the whole site.
            if str(status) in ("401", "403", "429", "robots-unreachable", "host-blocked"):
                log["blocked"] = f"image: {status}"
                return None
            continue
        is_svg = "svg" in ctype or url.lower().split("?")[0].endswith(".svg") or b"<svg" in body.lstrip()[:300]
        if is_svg:
            clean = sanitize_svg(body) if len(body) <= MAX_SVG_BYTES else None
            if clean:
                return (rule, url, page, "svg", clean, svg_tile(clean), {})
            tried.append([url, "bad-svg"])
            continue
        res = raster(body)
        if not res:
            tried.append([url, "rejected"])
            continue
        webp, tile, info = res
        return (rule, url, page, "webp", webp, tile, info)
    return None


def build(allow_fetch: bool, only: set[str] | None) -> None:
    crawl.CACHE_ONLY = not allow_fetch
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    idx = cache_index()
    blocked = blocked_ids()
    state = json.loads(STATE.read_text()) if STATE.exists() else {}
    old = {m["org_id"]: m for m in json.loads(MANIFEST.read_text())} if MANIFEST.exists() else {}
    targets = load_targets()
    if only:
        targets = [o for o in targets if o["id"] in only]
    manifest = {k: v for k, v in old.items() if not only or k not in only}
    def work(org: dict) -> tuple[dict, dict, tuple | None]:
        log: dict = {"name": org["name"], "level": org.get("level"), "in_registry": org.get("inRegistry")}
        if org["id"] in blocked:
            log.update(result="skipped-blocked", blocked=blocked[org["id"]])
            return org, log, None
        return org, log, pick(org, idx, allow_fetch, log)

    newly_blocked: dict[str, str] = {}
    with cf.ThreadPoolExecutor(max_workers=8) as pool:
        for n, (org, log, picked) in enumerate(pool.map(work, targets)):
            oid = org["id"]
            if log.get("result") == "skipped-blocked" or log.get("blocked"):
                log["result"] = "skipped-blocked"
                drop_own(manifest, oid)
                if oid not in blocked and allow_fetch:
                    newly_blocked[oid] = log["blocked"]
            elif picked:
                rule, url, page, kind, blob, tile, info = picked
                fname = f"{oid}.{kind}"
                for ext in ("svg", "webp"):
                    p = OUT_DIR / f"{oid}.{ext}"
                    if ext != kind and p.exists():
                        p.unlink()
                (OUT_DIR / fname).write_bytes(blob)
                prev = old.get(oid)
                fetched_at = prev["fetched_at"] if prev and prev.get("image_url") == url else \
                    dt.datetime.now(dt.timezone.utc).replace(microsecond=0).isoformat()
                # The school's own logo replaces a Wikimedia Commons one (pipeline/logos_commons.py).
                manifest[oid] = {"org_id": oid, "file": f"/logos/{fname}", "source": "school_site", "source_url": page,
                                 "image_url": url, "fetched_at": fetched_at, "kind": kind, "tile": tile}
                log.update(result="ok", rule=rule, kind=kind, tile=tile, info=info, bytes=len(blob))
            else:
                log["result"] = "no-logo"
                drop_own(manifest, oid)
            state[oid] = log
            if n % 25 == 0:
                print(f"{n}/{len(targets)} {oid} {log['result']}", flush=True)
                STATE.write_text(json.dumps(state, indent=1))
    STATE.write_text(json.dumps(state, indent=1))
    if newly_blocked:
        mine = WORK / "logos_blocked.json"
        known = json.loads(mine.read_text()) if mine.exists() else {}
        known.update(newly_blocked)
        mine.write_text(json.dumps(known, indent=1))
    rows = sorted(manifest.values(), key=lambda m: m["org_id"])
    MANIFEST.write_text(json.dumps(rows, indent=1) + "\n")
    # drop files no longer in the manifest
    keep = {Path(m["file"]).name for m in rows}
    for p in OUT_DIR.iterdir():
        if p.name not in keep:
            p.unlink()
    summary(state)


def drop_own(manifest: dict, oid: str) -> None:
    """Remove this script's (school-site) row only; a Wikimedia Commons row for the org stays."""
    if manifest.get(oid, {}).get("source", "school_site") == "school_site":
        manifest.pop(oid, None)


def _same_site(url: str, page: str) -> bool:
    """The image lives on the school's own site or its own asset bucket / CDN path."""
    h, ph = norm_host(url), norm_host(page)
    if h == ph or h.endswith("." + ph) or ph.endswith("." + h):
        return True
    if h.split(".")[-2:] == ph.split(".")[-2:]:  # same registrable domain (athletics.x.edu / www.x.edu)
        return True
    # WMT serves each site's own uploads from the site's Cloud Storage bucket; accepted only
    # when the school's own page references the file as its logo. SIDEARM's asset hosts
    # (CloudFront, images.sidearmdev.com) are never used: they serve the site's /images/
    # files, which SIDEARM sites' robots.txt disallows for every crawler.
    return h == "storage.googleapis.com"


def summary(state: dict) -> None:
    from collections import Counter

    res = Counter((v.get("level"), v.get("result")) for v in state.values())
    for k, v in sorted(res.items(), key=lambda kv: (str(kv[0][0]), str(kv[0][1]))):
        print(f"{str(k[0]):16} {k[1]:16} {v}")
    print(Counter(v.get("origin") for v in state.values() if v.get("result") == "ok"))
    print(Counter(v.get("rule") for v in state.values() if v.get("result") == "ok"))


def scan() -> None:
    idx = cache_index()
    blocked = blocked_ids()
    from collections import Counter

    c = Counter()
    for org in load_targets():
        if org["id"] in blocked:
            c["blocked"] += 1
            continue
        _, cands = candidates_for(org, idx, False, {})
        c[cands[0][0] if cands else ("no-cache" if not pages_for(org, idx) else "none")] += 1
        if cands and cands[0][0] not in ("sidearm-site",):
            print(org["id"], org["name"], cands[:3])
    print(c)


def sheet(out: str, sample: int | None, seed: int) -> None:
    """Contact sheet HTML (render with tools/screenshot.mjs) of all logos or a sample stratified by level."""
    rows = json.loads(MANIFEST.read_text())
    orgs = {o["id"]: o for o in json.loads((DATA / "organizations.json").read_text())}
    if sample:
        rng = random.Random(seed)
        by: dict[str, list] = {}
        for m in rows:
            by.setdefault(orgs[m["org_id"]].get("level") or "?", []).append(m)
        picked = []
        levels = sorted(by)
        while len(picked) < sample and any(by.values()):
            for lv in levels:
                if by[lv] and len(picked) < sample:
                    picked.append(by[lv].pop(rng.randrange(len(by[lv]))))
        rows = picked
    cells = []
    for m in rows:
        o = orgs[m["org_id"]]
        bg = "#1f2937" if m.get("tile") == "dark" else "#f4f4f5"
        src = (OUT_DIR / Path(m["file"]).name).resolve().as_uri()
        cells.append(
            f'<div class="c"><div class="t" style="background:{bg}"><img src="{src}"></div>'
            f'<div class="n">{o["shortName"]}<br><small>{o.get("level") or ""} · {m["kind"]} · {m["org_id"]}</small></div></div>'
        )
    html = ("<!doctype html><meta charset=utf-8><style>body{font:12px system-ui;margin:12px;background:#fff}"
            ".g{display:grid;grid-template-columns:repeat(8,1fr);gap:10px}.t{width:96px;height:96px;"
            "display:flex;align-items:center;justify-content:center;border-radius:12px;padding:8px;box-sizing:border-box}"
            ".t img{max-width:100%;max-height:100%;object-fit:contain}.n{margin-top:4px}small{color:#666}</style>"
            f'<div class="g">{"".join(cells)}</div>')
    Path(out).write_text(html)
    print("wrote", out, len(cells))


def main(argv: list[str]) -> int:
    cmd = argv[1] if len(argv) > 1 else "scan"
    if cmd == "scan":
        scan()
    elif cmd == "build":
        only = None
        if "--only" in argv:
            only = set(argv[argv.index("--only") + 1].split(","))
        build(allow_fetch="--no-fetch" not in argv, only=only)
    elif cmd == "sheet":
        sample = int(argv[argv.index("--sample") + 1]) if "--sample" in argv else None
        seed = int(argv[argv.index("--seed") + 1]) if "--seed" in argv else 7
        sheet(argv[2], sample, seed)
    else:
        print(__doc__)
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
