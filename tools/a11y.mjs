// Accessibility audit: loads every main route as signed-out, coach and employer and runs axe-core.
// Usage: node tools/a11y.mjs [baseUrl=http://localhost:3000] [--json out.json] [--theme=dark] [--width=1440] [--only=route-name]
// Exit code 1 when any serious or critical violation is found (minor/moderate are reported, not failing).
import { chromium } from 'playwright';
import { AxeBuilder } from '@axe-core/playwright';
import { launchChromium } from './chromium.mjs';
import { existsSync, readdirSync, writeFileSync } from 'node:fs';

const args = process.argv.slice(2);
const flag = (name, dflt) => {
  const a = args.find((x) => x.startsWith(`--${name}=`));
  return a ? a.split('=').slice(1).join('=') : dflt;
};
const base = (args.find((a) => /^https?:/.test(a)) ?? 'http://localhost:3000').replace(/\/$/, '');
const jsonIdx = args.indexOf('--json');
const jsonOut = jsonIdx >= 0 ? args[jsonIdx + 1] : null;
const theme = flag('theme', 'light');
const width = +flag('width', '1440');
const only = flag('only', null);

// Fixed fixtures: the example profile (Pat Ruley) and program (Rowan), the coach demo account
// (justin-leatherman), the biggest tree (allen-gaudet), an FBS program with a long staff history
// (texas-a-m), a junior college (hinds), an NAIA program, and seeded job 1.
const ROUTES = [
  { name: 'landing', path: '/', roles: ['out'] },
  { name: 'feed', path: '/feed', roles: ['coach', 'employer'] },
  { name: 'profile', path: '/in/pat-ruley' },
  { name: 'demo-openings', path: '/demo/openings' },
  { name: 'jobs-recs-all', path: '/jobs?recs=all&fit=up', roles: ['coach'] },
  { name: 'profile-demo', path: '/in/justin-leatherman' },
  { name: 'profile-big', path: '/in/allen-gaudet' },
  { name: 'tree', path: '/in/allen-gaudet/tree' },
  { name: 'program', path: '/programs/rowan' },
  { name: 'program-history', path: '/programs/texas-a-m?tab=history' },
  { name: 'program-alumni', path: '/programs/rowan?tab=alumni' },
  { name: 'program-jobs', path: '/programs/rowan?tab=jobs' },
  { name: 'program-juco', path: '/programs/hinds' },
  { name: 'program-naia', path: '/programs/kansas-wesleyan' },
  { name: 'search', path: '/search?q=coordinator' },
  { name: 'search-programs', path: '/search?type=programs&division=d3' },
  { name: 'jobs', path: '/jobs' },
  { name: 'job', path: '/jobs/1' },
  // Athletic directors: an AD profile, a head coach job with its hiring manager, the AD search facet
  { name: 'ad-profile', path: '/in/shawn-tucker' },
  { name: 'ad-hired-by', path: '/in/phil-kleckler' },
  { name: 'job-head-coach', path: '/jobs/9' },
  { name: 'job-hiring-paths', path: '/jobs/11' },
  { name: 'search-ads', path: '/search?type=people&role=athletic_director' },
  { name: 'network', path: '/network', roles: ['coach', 'employer'] },
  { name: 'claim', path: '/claim/justin-leatherman' },
  { name: 'availability', path: '/settings/availability', roles: ['coach'] },
  { name: 'settings', path: '/settings', roles: ['coach', 'employer'] },
  { name: 'post-job', path: '/employers/jobs/new', roles: ['employer'] },
  { name: 'pipeline', path: '/employers/pipeline', roles: ['employer'] },
  { name: 'messaging', path: '/messaging', roles: ['coach', 'employer'] },
  { name: 'notifications', path: '/notifications', roles: ['coach', 'employer'] },
  { name: 'profile-edit', path: '/in/justin-leatherman/edit', roles: ['coach'] },
  { name: 'about', path: '/about', roles: ['out'] },
  { name: 'not-found', path: '/in/no-such-coach-xyz', roles: ['out'] },
];
const ALL_ROLES = ['out', 'coach', 'employer'];

const browser = await launchChromium(chromium);
const host = new URL(base).hostname;

const results = [];
let failing = 0;
for (const role of ALL_ROLES) {
  const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: theme === 'dark' ? 'dark' : 'light' });
  if (role !== 'out') await context.addCookies([{ name: 'cn_demo_session', value: role, domain: host, path: '/' }]);
  const page = await context.newPage();
  for (const r of ROUTES) {
    if (r.roles && !r.roles.includes(role)) continue;
    if (only && r.name !== only) continue;
    const url = base + r.path;
    let status = 0;
    try {
      const res = await page.goto(url, { waitUntil: 'networkidle', timeout: 60000 });
      status = res?.status() ?? 0;
    } catch (e) {
      results.push({ role, route: r.name, url, error: String(e) });
      failing++;
      console.log(`ERR  ${role.padEnd(8)} ${r.name}: ${e}`);
      continue;
    }
    const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice']).analyze();
    const v = axe.violations.map((x) => ({
      id: x.id,
      impact: x.impact,
      help: x.help,
      nodes: x.nodes.slice(0, 6).map((n) => ({ target: n.target.join(' '), summary: n.failureSummary?.split('\n').slice(0, 3).join(' | ') })),
      count: x.nodes.length,
    }));
    const serious = v.filter((x) => x.impact === 'serious' || x.impact === 'critical');
    failing += serious.length;
    results.push({ role, route: r.name, url, status, violations: v });
    const tag = serious.length ? 'FAIL' : v.length ? 'warn' : 'ok  ';
    console.log(`${tag} ${role.padEnd(8)} ${r.name.padEnd(16)} ${status} ${v.map((x) => `${x.id}(${x.impact},${x.count})`).join(' ')}`);
    for (const s of serious) for (const n of s.nodes) console.log(`       ${s.id}: ${n.target} :: ${n.summary ?? ''}`.slice(0, 400));
  }
  await context.close();
}
await browser.close();
if (jsonOut) writeFileSync(jsonOut, JSON.stringify(results, null, 2));
console.log(`\n${results.length} page loads, ${failing} serious/critical violation groups (theme ${theme}, width ${width})`);
process.exit(failing ? 1 : 0);
