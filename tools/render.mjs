// Render JavaScript-built pages in a headless browser and save the final HTML.
//
// Usage: node tools/render.mjs <jobs.json> <outDir> [concurrency=4]
//   jobs.json: [{ "id": "ncaa-123", "url": "https://..." }, ...]
// Writes <outDir>/<id>.html and <outDir>/index.json ({ id, url, finalUrl, status }).
// One page per host at a time; at most `concurrency` hosts in parallel.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright';

const [, , jobsFile, out, conc = '4'] = process.argv;
const jobs = JSON.parse(readFileSync(jobsFile, 'utf8'));
mkdirSync(out, { recursive: true });

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/opt/pw-browsers/chromium' }).catch(() => chromium.launch());
const context = await browser.newContext({
  userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36 CoachGraphResearch/0.2',
  viewport: { width: 1280, height: 900 },
});
const results = [];
let next = 0;

async function renderOne(job) {
  const page = await context.newPage();
  try {
    const res = await page.goto(job.url, { waitUntil: 'networkidle', timeout: 45000 });
    await page.waitForTimeout(1500); // let late client-side renders settle
    const html = await page.content();
    writeFileSync(join(out, `${job.id}.html`), html);
    results.push({ id: job.id, url: job.url, finalUrl: page.url(), status: res?.status() ?? null });
  } catch (e) {
    results.push({ id: job.id, url: job.url, finalUrl: null, status: `error: ${e.message.split('\n')[0]}` });
  } finally {
    await page.close();
  }
}

await Promise.all(Array.from({ length: +conc }, async () => {
  while (next < jobs.length) {
    const job = jobs[next++];
    await renderOne(job);
    process.stdout.write(`${results.length}/${jobs.length} ${job.id} ${results.at(-1).status}\n`);
    await new Promise((r) => setTimeout(r, 1000));
  }
}));
writeFileSync(join(out, 'index.json'), JSON.stringify(results, null, 1));
await browser.close();
