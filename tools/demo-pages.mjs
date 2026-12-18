// Builds the pages.json list for the demo snapshot (tools/snapshot.mjs): the hub's core
// screens (Pat Ruley first), then the profiles and programs those pages link to, capped.
// Usage: node tools/demo-pages.mjs <baseUrl> <out.json> _ [maxProfiles=260] [maxPrograms=85]
import { writeFileSync } from 'node:fs';
const base = process.argv[2], out = process.argv[3];
const core = [
  { path: '/', file: 'landing.html' },
  { path: '/in/pat-ruley' }, { path: '/in/pat-ruley/tree' },
  { path: '/programs/rowan' }, { path: '/programs/rowan?tab=history' }, { path: '/programs/rowan?tab=alumni' }, { path: '/programs/rowan?tab=jobs' },
  { path: '/in/tom-perkovich' }, { path: '/in/tom-perkovich/tree' },
  { path: '/programs/albany' }, { path: '/programs/albany?tab=history' }, { path: '/programs/albany?tab=alumni' },
  { path: '/programs/texas-a-m' }, { path: '/programs/texas-a-m?tab=history' }, { path: '/programs/texas-a-m?tab=alumni' },
  { path: '/programs/newberry' }, { path: '/programs/newberry?tab=history' },
  { path: '/programs/kansas-wesleyan' }, { path: '/programs/kansas-wesleyan?tab=history' },
  { path: '/programs/dupage' }, { path: '/programs/dupage?tab=history' }, { path: '/programs/hinds' }, { path: '/programs/hinds?tab=history' }, { path: '/programs/hinds?tab=jobs' },
  { path: '/programs/susquehanna' }, { path: '/programs/susquehanna?tab=history' },
  { path: '/search' }, { path: '/search?q=coordinator' }, { path: '/search?type=programs' },
  { path: '/search?division=fbs' }, { path: '/search?division=fcs' }, { path: '/search?division=d2' }, { path: '/search?division=d3' },
  { path: '/search?division=naia' }, { path: '/search?division=juco' }, { path: '/search?conference=NJAC' },
  { path: '/feed', as: 'coach' }, { path: '/feed?filter=jobs', as: 'coach' }, { path: '/feed?filter=moves', as: 'coach' },
  { path: '/jobs' }, ...[1,2,3,4,5,6,7,8,9].map((i) => ({ path: `/jobs/${i}` })),
  { path: '/about' }, { path: '/claim/pat-ruley' },
  // Recommended openings: the labelled preview for the example profile, and the coach demo's own section.
  { path: '/demo/openings' }, { path: '/jobs', as: 'coach', file: 'coach--jobs.html' },
  // Coach demo session views (viewing as the demo coach account).
  { path: '/programs/rowan', as: 'coach', file: 'coach--programs--rowan.html' },
  { path: '/in/pat-ruley', as: 'coach', file: 'coach--in--pat-ruley.html' },
  { path: '/in/pat-ruley/tree', as: 'coach', file: 'coach--in--pat-ruley--tree.html' },
  { path: '/network', as: 'coach' }, { path: '/in/justin-leatherman/tree', as: 'coach' },
  { path: '/messaging', as: 'coach' }, { path: '/notifications', as: 'coach' }, { path: '/settings/availability', as: 'coach' },
  { path: '/in/justin-leatherman/edit', as: 'coach' }, { path: '/in/mike-elko/tree' }, { path: '/in/andrew-kirkland/tree' },
  // Hiring-manager intro paths that resolve for the demo coach (two-step routes to George Fox's head coach).
  { path: '/programs/george-fox', as: 'coach', file: 'coach--programs--george-fox.html' },
  { path: '/employers/pipeline', as: 'employer' },
];
// Pages whose /in/ and /programs/ links we follow (one level).
const expand = ['/in/pat-ruley', '/in/pat-ruley/tree', '/programs/rowan', '/programs/rowan?tab=history', '/programs/rowan?tab=alumni',
  '/in/tom-perkovich', '/in/tom-perkovich/tree', '/programs/albany', '/programs/albany?tab=history', '/programs/susquehanna', '/programs/texas-a-m', '/programs/newberry',
  '/programs/kansas-wesleyan', '/programs/dupage', '/programs/hinds', ...[1,2,3,4,5,6,7,8,9].map((i) => `/jobs/${i}`), '/feed', '/jobs', '/search?q=coordinator', '/'];
const seen = new Set(core.map((p) => p.path));
const extra = [];
const status = async (p, as) => (await fetch(base + p, { redirect: 'manual', headers: as ? { cookie: `cn_demo_session=${as}` } : {} }));
for (const e of expand) {
  const as = core.find((c) => c.path === e)?.as;
  const html = await (await status(e, as)).text();
  const links = [...html.matchAll(/href="(\/(?:in|programs)\/[^"#?]+)(?:\?tab=(history|alumni))?"/g)].map((m) => m[1]);
  for (const l of links) {
    if (/\/(edit|tree)$/.test(l) && !l.endsWith('/tree')) continue;
    if (l.endsWith('/edit')) continue;
    if (!seen.has(l)) { seen.add(l); extra.push({ path: l }); }
  }
}
// Profiles (in discovery order, Ruley's circle first) and programs, each capped; no extra trees.
const MAXP = +(process.argv[5] || 260), MAXO = +(process.argv[6] || 85);
const list = [...core];
let np = 0, no = 0;
for (const p of extra) {
  if (p.path.endsWith('/tree')) continue;
  const isP = p.path.startsWith('/in/');
  if (isP ? np >= MAXP : no >= MAXO) continue;
  const r = await status(p.path);
  if (r.status === 200) { list.push(p); isP ? np++ : no++; }
}
writeFileSync(out, JSON.stringify(list, null, 1));
console.log('core', core.length, 'extra candidates', extra.length, 'total', list.length,
  'profiles', list.filter((p) => p.path.startsWith('/in/') && !p.path.includes('/tree') && !p.as).length,
  'programs', list.filter((p) => p.path.startsWith('/programs/') && !p.path.includes('?')).length);
