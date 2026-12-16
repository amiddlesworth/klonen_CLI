// The installed Chromium for Playwright's fallback launch: CHROME_PATH, then the /opt/pw-browsers/chromium
// link, then a versioned build (chrome-linux64 in current builds, chrome-linux in older ones).
import { existsSync, readdirSync } from 'node:fs';

export function chromiumPath() {
  if (process.env.CHROME_PATH && existsSync(process.env.CHROME_PATH)) return process.env.CHROME_PATH;
  const b = '/opt/pw-browsers';
  if (!existsSync(b)) return undefined;
  if (existsSync(`${b}/chromium`)) return `${b}/chromium`;
  for (const d of readdirSync(b).filter((n) => /^chromium-\d+$/.test(n)).sort().reverse()) {
    for (const sub of ['chrome-linux64/chrome', 'chrome-linux/chrome']) if (existsSync(`${b}/${d}/${sub}`)) return `${b}/${d}/${sub}`;
  }
  return undefined;
}

/** Launch Playwright's Chromium, falling back to the installed build when the default launch fails. */
export async function launchChromium(chromium, opts = {}) {
  return chromium.launch(opts).catch(() => chromium.launch({ ...opts, executablePath: chromiumPath() }));
}
