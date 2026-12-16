// Shrinks a snapshot made by tools/snapshot.mjs in place: renames every class used in
// the pages to a short name (rewriting app.css selectors to match), drops CSS rules
// for classes no page uses, and removes React's empty comment markers and social meta tags and canonical links (they point at the server the snapshot came from).
// Usage: node tools/snapshot-shrink.mjs <outDir>
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const dir = process.argv[2];
const files = readdirSync(dir).filter((f) => f.endsWith('.html'));
const pages = files.map((f) => [f, readFileSync(join(dir, f), 'utf8')]);

// Count class tokens so the most used get the shortest names.
const counts = new Map();
for (const [, html] of pages) {
  for (const m of html.matchAll(/ class="([^"]*)"/g)) {
    for (const t of m[1].split(/\s+/).filter(Boolean)) counts.set(t, (counts.get(t) ?? 0) + 1);
  }
}
const names = new Map();
let n = 0;
const short = () => { let s; do { s = 'c' + (n++).toString(36); } while (counts.has(s)); return s; };
for (const [t] of [...counts].sort((a, b) => b[1] - a[1])) names.set(t, short());

// CSS: rewrite class selectors in rule preludes only (never inside declarations).
const unescape = (s) => s.replace(/\\([0-9a-fA-F]{1,6}\s?|.)/g, (_m, e) => (/^[0-9a-fA-F]/.test(e) && e.trim().length > 1 ? String.fromCodePoint(parseInt(e, 16)) : e));
let css = readFileSync(join(dir, 'app.css'), 'utf8');
let outCss = '';
let i = 0;
while (i < css.length) {
  const open = css.indexOf('{', i);
  const close = css.indexOf('}', i);
  if (open === -1 || (close !== -1 && close < open)) {
    // Declarations end or stray closing brace.
    const end = close === -1 ? css.length : close + 1;
    outCss += css.slice(i, end);
    i = end;
    continue;
  }
  const prelude = css.slice(i, open);
  let rewritten = prelude;
  if (!prelude.trim().startsWith('@')) {
    // Drop selectors in a list that reference a class no page uses.
    const parts = splitSelectors(prelude);
    const kept = parts.filter((sel) => [...sel.matchAll(/\.((?:\\.|[\w-])+)/g)].every((m) => {
      const t = unescape(m[1]);
      return names.has(t) || /^\d/.test(t);
    }));
    rewritten = kept.map((sel) => sel.replace(/\.((?:\\.|[\w-])+)/g, (m, cls) => {
      const t = unescape(cls);
      return names.has(t) ? '.' + names.get(t) : m;
    })).join(',');
    if (!kept.length) {
      // Skip the whole rule body.
      let depth = 0, j = open;
      for (; j < css.length; j++) { if (css[j] === '{') depth++; else if (css[j] === '}' && --depth === 0) break; }
      i = j + 1;
      continue;
    }
  }
  // Find this rule's body end only for leaf rules; at-rule blocks continue scanning inside.
  outCss += rewritten + '{';
  i = open + 1;
}
function splitSelectors(s) {
  const out = []; let depth = 0, cur = '';
  for (const ch of s) {
    if (ch === '(' || ch === '[') depth++;
    if (ch === ')' || ch === ']') depth--;
    if (ch === ',' && depth === 0) { out.push(cur); cur = ''; } else cur += ch;
  }
  out.push(cur);
  return out;
}
// Remove at-rule blocks left empty (e.g. @media with every rule dropped).
for (let k = 0; k < 5; k++) outCss = outCss.replace(/@(media|supports|layer|container)[^{}]*\{\s*\}/g, '');
writeFileSync(join(dir, 'app.css'), outCss);

let before = 0, after = 0;
for (const [f, html] of pages) {
  before += html.length;
  const out = html
    .replace(/ class="([^"]*)"/g, (_m, v) => ` class="${v.split(/\s+/).filter(Boolean).map((t) => names.get(t)).join(' ')}"`)
    .replace(/<meta (?:property="og:|name="twitter:)[^>]*>/g, '')
    .replace(/<link rel="canonical"[^>]*>/g, '')
    .replace(/<!-- -->/g, '')
    .replace(/<!--\/?\$\??-->/g, '');
  after += out.length;
  writeFileSync(join(dir, f), out);
}
console.log(`classes ${names.size}; html ${(before / 1e6).toFixed(1)} MB -> ${(after / 1e6).toFixed(1)} MB; css ${(css.length / 1e3).toFixed(0)} KB -> ${(outCss.length / 1e3).toFixed(0)} KB`);
