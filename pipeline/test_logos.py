"""Unit tests for logos.py (no network).

Run: python3 -I pipeline/test_logos.py
Covers: candidate rules (SIDEARM site logo, WMT/JSON-LD organization logo vs sponsor
"logo" keys, header images, sponsor/conference images ignored, og:image only when it is
the logo and on the school's own site), SVG sanitising, raster checks (tracking pixel,
photo, banner, white logos get a dark tile), same-site rule (no SIDEARM CDN), and that a
robots.txt Disallow of a path moves on to the next candidate while a 403 stops the site.
"""
import io
import sys
import traceback
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import logos as L  # noqa: E402

BASE = "https://goteam.com/sports/football/coaches"


def png(w, h, colour=(200, 30, 30, 255), bg=(0, 0, 0, 0), noise=False):
    from PIL import Image
    import random

    im = Image.new("RGBA", (w, h), bg)
    for x in range(w // 4, 3 * w // 4):
        for y in range(h // 4, 3 * h // 4):
            im.putpixel((x, y), tuple(random.randrange(256) for _ in range(3)) + (255,) if noise else colour)
    buf = io.BytesIO()
    if noise:  # a photo: every pixel opaque and many colours
        im = Image.new("RGB", (w, h))
        im.putdata([tuple(random.randrange(256) for _ in range(3)) for _ in range(w * h)])
        im.save(buf, "JPEG")
    else:
        im.save(buf, "PNG")
    return buf.getvalue()


def test_sidearm_site_logo_first():
    html = '<html><head><link rel="apple-touch-icon" href="/images/logos/site/site.png"></head><body>' \
           '<img src="/images/logos/Opponent_U.png" alt="Opponent"></body></html>'
    c = L.find_candidates(html, BASE)
    assert c[0] == ("sidearm-site", "https://goteam.com/images/logos/site/site.png")
    assert not any("Opponent" in u for _, u in c), "opponent/conference logos are never candidates"


def test_jsonld_org_logo_not_sponsor():
    html = '<header></header><script>{"sponsor_block":[{"logo":"https://goteam.com/files/ford.png"}]}' \
           '{"@type":"SportsOrganization","name":"Go Team","logo":"https://goteam.com/files/team-mark.png"}</script>'
    c = L.find_candidates(html, BASE)
    assert c[0] == ("jsonld-logo", "https://goteam.com/files/team-mark.png")
    assert all("ford" not in u for _, u in c)


def test_header_image_and_sponsors():
    html = '<header><a href="/"><img src="/assets/brand.svg" alt="Go Team Athletics"></a>' \
           '<div class="sponsor"><img src="/assets/bank-logo.png" alt="Bank logo"></div>' \
           '<img src="/assets/ncaa-logo.png" alt="NCAA logo"></header>'
    c = L.find_candidates(html, BASE)
    urls = [u for _, u in c]
    assert urls[0] == "https://goteam.com/assets/brand.svg"
    assert all("bank" not in u and "ncaa" not in u for u in urls)


def test_og_image_only_when_logo_on_own_site():
    news = '<meta property="og:image" content="https://goteam.com/files/game-photo.jpg">'
    assert not [r for r, _ in L.find_candidates(news, BASE) if r == "og-logo"]
    labelled = '<meta property="og:image" content="https://goteam.com/files/a.png"><meta property="og:image:alt" content="Go Team Logo">'
    assert ("og-logo", "https://goteam.com/files/a.png") in L.find_candidates(labelled, BASE)
    service = '<meta property="og:image" content="https://images.example-cdn.com/convert?url=x%2flogo.png">' \
              '<meta property="og:image:alt" content="Go Team Logo">'
    assert not [r for r, _ in L.find_candidates(service, BASE) if r == "og-logo"]


def test_same_site():
    assert L._same_site("https://athletics.x.edu/a.svg", "https://www.x.edu/athletics/")
    assert L._same_site("https://storage.googleapis.com/goteam-prod/logo.png", BASE)
    assert not L._same_site("https://dxbhsrqyrr690.cloudfront.net/sidearm.nextgen.sites/goteam.com/images/logos/site/site.png", BASE)
    assert not L._same_site("https://images.sidearmdev.com/convert?url=x", BASE)
    assert not L._same_site("https://upload.wikimedia.org/x.svg", BASE)


def test_sanitize_svg():
    svg = b'''<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="100" height="80" onload="alert(1)">
      <script>alert(1)</script><foreignObject><div>x</div></foreignObject>
      <a xlink:href="javascript:alert(1)"><path d="M0 0L10 10" fill="#003366" onclick="x()"/></a>
      <image xlink:href="https://evil.example/x.png"/><use xlink:href="#p"/>
      <style>@import url(https://evil.example/a.css); .a{fill:url(https://evil.example/#g)}</style></svg>'''
    out = L.sanitize_svg(svg)
    assert out is not None
    for bad in (b"script", b"foreignObject", b"onload", b"onclick", b"javascript", b"evil.example", b"@import"):
        assert bad not in out, bad
    assert b'viewBox="0 0 100 80"' in out and b"<path" in out and b'href="#p"' in out
    assert L.sanitize_svg(b"<html/>") is None
    assert L.sanitize_svg(b'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 50"><path d="M0 0"/></svg>') is None, "banner"
    assert L.svg_tile(b'<svg><path fill="#FFFFFF"/><path fill="#F47B20"/></svg>') == "dark"
    assert L.svg_tile(b'<svg><path fill="#FFFFFF"/><path fill="#002D62"/></svg>') == "light"


def test_raster_checks():
    assert L.raster(png(1, 1)) is None, "tracking pixel"
    assert L.raster(png(600, 60)) is None, "banner"
    assert L.raster(png(400, 400, noise=True)) is None, "photo"
    webp, tile, info = L.raster(png(400, 300))
    assert webp[:4] == b"RIFF" and tile == "light" and info["w"] == 400
    _, tile, _ = L.raster(png(300, 300, colour=(255, 255, 255, 255)))
    assert tile == "dark", "a white mark on transparency needs the dark tile"
    # a mark flattened on white: the white around it becomes transparent, so it is trimmed
    from PIL import Image
    out, _, _ = L.raster(png(400, 400, bg=(255, 255, 255, 255)))
    im = Image.open(io.BytesIO(out))
    assert im.size == (200, 200)


def test_robots_path_moves_on_but_403_stops():
    org = {"id": "ncaa-1", "name": "Go Team U", "athleticsUrl": "https://goteam.com"}
    page = '<link rel="apple-touch-icon" href="/images/logos/site/site.png"><header><a href="/"><img src="/brand/mark.png" alt="Go Team"></a></header>'
    orig_pages, orig_fetch = L.pages_for, L.fetch_bytes
    try:
        L.pages_for = lambda o, idx: [("x", BASE, page)]
        L.fetch_bytes = lambda u: ("robots-disallowed", b"", "") if "/images/" in u else (200, png(200, 200), "image/png")
        log = {}
        got = L.pick(org, {}, True, log)
        assert got and got[1] == "https://goteam.com/brand/mark.png" and not log.get("blocked")
        L.fetch_bytes = lambda u: (403, b"", "")
        log = {}
        assert L.pick(org, {}, True, log) is None and log["blocked"].startswith("image: 403")
    finally:
        L.pages_for, L.fetch_bytes = orig_pages, orig_fetch


def test_drop_own_keeps_commons_rows():
    m = {"a": {"org_id": "a"}, "b": {"org_id": "b", "source": "wikimedia_commons"}, "c": {"org_id": "c", "source": "school_site"}}
    for k in ("a", "b", "c"):
        L.drop_own(m, k)
    assert list(m) == ["b"]


if __name__ == "__main__":
    failed = 0
    tests = [(k, v) for k, v in list(globals().items()) if k.startswith("test_")]
    for name, fn in tests:
        try:
            fn()
            print("ok  ", name)
        except Exception:
            failed += 1
            print("FAIL", name)
            traceback.print_exc()
    print(f"{len(tests) - failed}/{len(tests)} passed")
    sys.exit(1 if failed else 0)
