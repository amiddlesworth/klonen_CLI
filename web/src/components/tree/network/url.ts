/** Network explorer options, read from and written to the tree page's URL (`?view=network`). */
export type NetworkOptions = {
  /** Era filter: only links in seasons that overlap from–to. */
  from: number | null;
  to: number | null;
  /** School filter: only links formed on that program's staff (org slug). */
  school: string | null;
  /** Path mode target: "coach:<slug>" or "school:<slug>". */
  path: string | null;
};

export const NO_NETWORK_OPTIONS: NetworkOptions = { from: null, to: null, school: null, path: null };

const YEAR = /^(19[5-9]\d|20\d\d)$/;
const SLUG = /^[a-z0-9][a-z0-9-]{0,120}$/;

export function readNetworkOptions(sp: Record<string, string | string[] | undefined>): NetworkOptions {
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";
  const year = (v: string) => (YEAR.test(v) ? Number(v) : null);
  let from = year(one(sp.from));
  let to = year(one(sp.to));
  if (from !== null && to !== null && from > to) [from, to] = [to, from];
  const school = one(sp.school);
  const path = one(sp.path);
  const m = /^(coach|school):(.+)$/.exec(path);
  return {
    from,
    to,
    school: SLUG.test(school) ? school : null,
    path: m && SLUG.test(m[2]) ? `${m[1]}:${m[2]}` : null,
  };
}

/** The tree page in network view with these options. */
export function networkHref(slug: string, opts: Partial<NetworkOptions> = {}): string {
  const q = new URLSearchParams({ view: "network" });
  if (opts.from) q.set("from", String(opts.from));
  if (opts.to) q.set("to", String(opts.to));
  if (opts.school) q.set("school", opts.school);
  if (opts.path) q.set("path", opts.path);
  return `/in/${slug}/tree?${q.toString()}`;
}
