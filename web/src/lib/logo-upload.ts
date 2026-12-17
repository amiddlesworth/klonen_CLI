import sharp from "sharp";

/*
 * Program logo uploads (the program page's Logo dialog): checked and processed the way the pipeline
 * processes school logos (pipeline/logos.py): an SVG is sanitised to drawing elements only and kept as
 * vector; a PNG or WebP is trimmed of transparent margins and resized to at most 256 px WebP. White marks
 * (drawn for a dark header) get the dark tile. Pure apart from sharp: no database, no session.
 */

export const LOGO_MAX_BYTES = 1_000_000;
export const LOGO_MAX_PX = 256;
const LOGO_MIN_PX = 48;
const MAX_ASPECT = 4.5;
/** Decoded pixels sharp may allocate for one upload (a 1 MB PNG can still claim a huge canvas). */
const MAX_INPUT_PIXELS = 25_000_000;

export type LogoKind = "svg" | "webp";
export type ProcessedLogo = { kind: LogoKind; contentType: string; data: Buffer; tile: "light" | "dark" };
export type LogoError = { error: string };

/** The file's real type from its first bytes; the declared type and the file name are not trusted. */
export function sniffLogo(bytes: Uint8Array): "png" | "webp" | "svg" | null {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) return "png";
  if (bytes.length >= 12 && ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 12) === "WEBP") return "webp";
  const head = new TextDecoder("utf-8", { fatal: false }).decode(bytes.subarray(0, 1024)).replace(/^\uFEFF/, "").trimStart();
  if (/^(<\?xml[^>]*\?>\s*)?(<!--[\s\S]*?-->\s*)*<svg[\s>]/i.test(head)) return "svg";
  return null;
}

function ascii(b: Uint8Array, from: number, to: number) {
  return String.fromCharCode(...b.subarray(from, to));
}

/* ------------------------------------------------------------------ SVG */

/** Drawing elements kept; everything else (script, foreignObject, image, iframe, animation, …) is dropped with its content. */
const SVG_ELEMENTS = new Set(
  [
    "svg", "g", "defs", "symbol", "use", "title", "desc", "path", "rect", "circle", "ellipse", "line", "polyline", "polygon",
    "text", "tspan", "textPath", "lineargradient", "radialgradient", "stop", "clippath", "mask", "pattern", "style", "switch",
  ].map((n) => n.toLowerCase()),
);
/** Attributes kept (lower case); on*, href to anything but "#…", and unknown attributes are dropped. */
const SVG_ATTRS = new Set(
  [
    "id", "class", "style", "viewbox", "width", "height", "x", "y", "x1", "y1", "x2", "y2", "cx", "cy", "r", "rx", "ry", "d", "points",
    "fill", "fill-opacity", "fill-rule", "stroke", "stroke-width", "stroke-opacity", "stroke-linecap", "stroke-linejoin",
    "stroke-miterlimit", "stroke-dasharray", "stroke-dashoffset", "opacity", "transform", "clip-path", "clip-rule", "mask",
    "offset", "stop-color", "stop-opacity", "gradientunits", "gradienttransform", "spreadmethod", "fx", "fy", "fr",
    "patternunits", "patterncontentunits", "patterntransform", "clippathunits", "maskunits", "maskcontentunits",
    "preserveaspectratio", "font-family", "font-size", "font-weight", "font-style", "text-anchor", "dominant-baseline",
    "letter-spacing", "dx", "dy", "xmlns", "xmlns:xlink", "version", "href", "xlink:href", "display", "visibility", "color",
    "enable-background", "xml:space", "data-name", "startoffset", "lengthadjust", "textlength", "paint-order", "vector-effect",
    "shape-rendering", "isolation", "mix-blend-mode",
  ].map((n) => n.toLowerCase()),
);

const TOKEN = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[[\s\S]*?\]\]>|<![\s\S]*?>|<\/?[A-Za-z][^>]*>|[^<]+|</g;
const TAG = /^<(\/?)([A-Za-z][\w:.-]*)([\s\S]*?)(\/?)>$/;
const ATTR = /([^\s=/]+)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s"'>]+))?/g;

function escapeAttr(v: string) {
  return v.replace(/&(?!(?:#\d+|#x[\da-f]+|[a-z]+);)/gi, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function decodeEntities(v: string) {
  return v
    .replace(/&#x([\da-f]+);?/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);?/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&colon;/gi, ":")
    .replace(/&tab;|&newline;/gi, "");
}

/** A url(...) to anything but a local "#id" fragment, an @import, a javascript: or expression(). */
const UNSAFE_CSS = /@import|expression\s*\(|javascript:|url\(\s*(?!['"]?#)|-moz-binding|behavior\s*:/i;

function safeAttr(name: string, raw: string): string | null {
  const n = name.toLowerCase();
  if (!SVG_ATTRS.has(n)) return null;
  const v = decodeEntities(raw);
  const compact = v.replace(/[\s\u0000-\u001f]+/g, "").toLowerCase();
  if (n === "href" || n === "xlink:href") return v.trim().startsWith("#") ? raw : null;
  if (compact.includes("javascript:") || compact.includes("data:") || compact.includes("vbscript:")) return null;
  if (UNSAFE_CSS.test(v)) return null;
  return raw;
}

/**
 * Keeps an SVG's drawing elements and presentation attributes only. Dropped: scripts, foreignObject,
 * images, iframes, animations and any other element (with everything inside it), event handlers,
 * links to anything but a local "#id", external CSS (url(...) to another file, @import), DOCTYPE and
 * entity declarations (refused outright). Returns null when what is left is not a drawable SVG.
 */
export function sanitizeSvg(input: string): string | null {
  const src = input.replace(/^\uFEFF/, "");
  if (/<!DOCTYPE|<!ENTITY/i.test(src)) return null;
  const out: string[] = [];
  const stack: string[] = []; // open kept elements
  let skipDepth = 0; // > 0 inside a dropped element
  let skipName = "";
  let rootSeen = false;
  let rootClosed = false;
  let drawable = false;
  let inStyle = false;
  for (const m of src.matchAll(TOKEN)) {
    const tok = m[0];
    if (tok.startsWith("<!--") || tok.startsWith("<?")) continue;
    if (tok.startsWith("<![CDATA[")) {
      if (skipDepth === 0 && inStyle) {
        const css = tok.slice(9, -3);
        if (UNSAFE_CSS.test(css) || /<\//.test(css)) return null;
        out.push(css.replace(/</g, "\\3c "));
      }
      continue;
    }
    if (tok.startsWith("<!")) return null;
    if (tok === "<") return null; // a stray "<": not well-formed
    if (!tok.startsWith("<")) {
      if (skipDepth > 0 || rootClosed) continue;
      if (inStyle) {
        if (UNSAFE_CSS.test(decodeEntities(tok))) return null;
        out.push(tok);
      } else if (stack.length) {
        out.push(tok.replace(/&(?!(?:#\d+|#x[\da-f]+|[a-z]+);)/gi, "&amp;").replace(/>/g, "&gt;"));
      }
      continue;
    }
    const t = TAG.exec(tok);
    if (!t) return null;
    const [, closing, rawName, rest, selfClosing] = t;
    const name = rawName.toLowerCase();
    if (closing) {
      if (skipDepth > 0) {
        if (name === skipName) skipDepth--;
        continue;
      }
      if (stack[stack.length - 1] !== name) return null; // mismatched tags
      stack.pop();
      if (name === "style") inStyle = false;
      out.push(`</${rawName}>`);
      if (stack.length === 0) rootClosed = true;
      continue;
    }
    if (skipDepth > 0) {
      if (name === skipName && !selfClosing) skipDepth++;
      continue;
    }
    if (rootClosed) continue;
    if (!rootSeen) {
      if (name !== "svg") return null;
      rootSeen = true;
    }
    if (!SVG_ELEMENTS.has(name) || inStyle) {
      if (!selfClosing) {
        skipDepth = 1;
        skipName = name;
      }
      continue;
    }
    const isRoot = stack.length === 0;
    const attrs: string[] = [];
    let width = "";
    let height = "";
    let viewBox = "";
    for (const a of rest.matchAll(ATTR)) {
      const aName = a[1];
      const rawVal = a[2] === undefined ? "" : a[2].replace(/^["']|["']$/g, "");
      if (aName.toLowerCase().startsWith("on")) continue;
      const kept = safeAttr(aName, rawVal);
      if (kept === null) continue;
      if (isRoot) {
        // The root scales to its tile: width/height go, a viewBox (made from them when missing) stays.
        const lower = aName.toLowerCase();
        if (lower === "width") width = kept;
        if (lower === "height") height = kept;
        if (lower === "viewbox") viewBox = kept;
        if (lower === "width" || lower === "height" || lower === "viewbox" || lower === "preserveaspectratio") continue;
      }
      attrs.push(`${aName}="${escapeAttr(kept)}"`);
    }
    if (isRoot) {
      if (!viewBox) {
        const w = parseFloat(width);
        const h = parseFloat(height);
        if (!(w > 0 && h > 0)) return null;
        viewBox = `0 0 ${w} ${h}`;
      }
      const vb = viewBox.trim().split(/[\s,]+/).map(Number);
      if (vb.length !== 4 || vb.some((x) => !Number.isFinite(x)) || vb[2] <= 0 || vb[3] <= 0) return null;
      if (Math.max(vb[2] / vb[3], vb[3] / vb[2]) > MAX_ASPECT) return null;
      attrs.push(`viewBox="${escapeAttr(viewBox)}"`, `preserveAspectRatio="xMidYMid meet"`);
      if (!attrs.some((a) => a.startsWith("xmlns="))) attrs.push(`xmlns="http://www.w3.org/2000/svg"`);
    }
    if (/^(path|rect|circle|ellipse|line|polyline|polygon|text|use)$/.test(name)) drawable = true;
    out.push(`<${rawName}${attrs.length ? " " + attrs.join(" ") : ""}${selfClosing ? "/" : ""}>`);
    if (!selfClosing) {
      stack.push(name);
      if (name === "style") inStyle = true;
    } else if (stack.length === 0) {
      rootClosed = true;
    }
  }
  if (!rootSeen || stack.length || skipDepth || !drawable) return null;
  return out.join("");
}

/* ---------------------------------------------------------------- process */

/** "dark" when the visible pixels are almost all white: a mark drawn for a dark header (as pipeline/logos.py raster()). */
async function tileFor(img: sharp.Sharp): Promise<"light" | "dark"> {
  const { data, info } = await img.clone().ensureAlpha().resize(64, 64, { fit: "inside" }).raw().toBuffer({ resolveWithObject: true });
  let n = 0;
  let lum = 0;
  let transparent = false;
  for (let i = 0; i < data.length; i += info.channels) {
    const a = data[i + 3];
    if (a < 250) transparent = true;
    if (a <= 128) continue;
    n++;
    lum += (0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]) / 255;
  }
  return n > 0 && transparent && lum / n > 0.86 ? "dark" : "light";
}

function checkShape(w: number, h: number): string | null {
  if (!w || !h) return "We couldn't read that image.";
  if (Math.max(w, h) < LOGO_MIN_PX) return `Use an image at least ${LOGO_MIN_PX} px wide or tall.`;
  if (Math.max(w / h, h / w) > MAX_ASPECT) return "That image is too wide or too tall for a logo tile. Use a square or near-square mark.";
  return null;
}

/**
 * Checks and processes one uploaded logo. PNG, SVG or WebP (by content, not by name), at most 1 MB.
 * Returns the stored file or a message for the uploader.
 */
export async function processLogoUpload(bytes: Uint8Array): Promise<ProcessedLogo | LogoError> {
  if (bytes.length === 0) return { error: "Choose an image file." };
  if (bytes.length > LOGO_MAX_BYTES) return { error: "That file is over 1 MB. Use a smaller PNG, SVG or WebP." };
  const type = sniffLogo(bytes);
  if (!type) return { error: "Use a PNG, SVG or WebP file." };
  try {
    if (type === "svg") {
      const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
      const clean = sanitizeSvg(text);
      if (!clean) return { error: "We couldn't use that SVG. Export it again as a plain SVG or a PNG." };
      // Render it once (librsvg, no scripts, no network) to check it draws and to pick the tile.
      const img = sharp(Buffer.from(clean), { limitInputPixels: MAX_INPUT_PIXELS, density: 72 });
      const meta = await img.metadata();
      // A small SVG canvas is fine (it is vector); the aspect ratio was checked on its viewBox.
      if (!meta.width || !meta.height) return { error: "We couldn't read that SVG." };
      return { kind: "svg", contentType: "image/svg+xml", data: Buffer.from(clean), tile: await tileFor(img) };
    }
    const img = sharp(Buffer.from(bytes), { limitInputPixels: MAX_INPUT_PIXELS, animated: false }).rotate();
    const meta = await img.metadata();
    if (meta.format !== type) return { error: "Use a PNG, SVG or WebP file." };
    // Trim transparent (or uniform) margins, then fit inside 256 px.
    const trimmed = await img.trim({ threshold: 8 }).toBuffer({ resolveWithObject: true }).catch(() => null);
    const base = trimmed ? sharp(trimmed.data) : img;
    const w = trimmed?.info.width ?? meta.width ?? 0;
    const h = trimmed?.info.height ?? meta.height ?? 0;
    const shape = checkShape(w, h);
    if (shape) return { error: shape };
    const resized = base.resize(LOGO_MAX_PX, LOGO_MAX_PX, { fit: "inside", withoutEnlargement: true });
    const data = await resized.clone().webp({ quality: 90, effort: 6 }).toBuffer();
    return { kind: "webp", contentType: "image/webp", data, tile: await tileFor(resized) };
  } catch {
    return { error: "We couldn't read that image." };
  }
}
