import "server-only";
import { and, eq, inArray, max, count } from "drizzle-orm";
import { db } from "@/db";
import { organizations, people, tenures, treeEdges } from "@/db/schema";
import { CURRENT_SEASON } from "@/lib/brand";
import type { YearStint } from "@/components/profile/linkYears";
import { compactParts, treeEdgeYears, yearsDisplay, yearsInWords } from "@/components/tree/years";
import {
  allFilters,
  bestRun,
  buildGraph,
  eraFilter,
  reachFrom,
  spanningTree,
  type EdgeFilter,
  type Graph,
  type PairLink,
  type Path,
  type RawEdge,
  type Reach,
} from "@/components/connections/graph";
import type { Degree, HopView, HowConnected, PersonView, RouteView, WayIn, WayInTarget } from "@/components/connections/types";
import { hopRelation } from "@/components/connections/copy";
import type { NetHop, NetNode, NetOrg, NetSide, NetworkData } from "@/components/tree/network/types";
import type { NetworkOptions } from "@/components/tree/network/url";

/*
 * Connections between coaches over the tree edges (worked under / worked alongside, both directions), up
 * to three steps: "Your way in" on program and job pages, "How you're connected" on profiles and the
 * network explorer at /in/[slug]/tree?view=network.
 *
 * Speed: the whole edge list is small (one row per overlap), so it is read once into memory and kept for
 * ten minutes (and re-read sooner when the table's size or newest row changes, checked at most once a
 * minute). Each viewer's reach (everyone within three steps and their best paths) is computed once per
 * graph and kept in a small LRU, so a 60-person FBS staff costs one map lookup per staff member.
 *
 * Honesty: a hop says where and when two people were on the same staff, with the years both people's
 * stints can honestly show (the tree explorer's rules: undated current stints pin no start; inferred
 * years are flagged with the bio's words). It never says they know each other.
 */

const TTL_MS = 10 * 60 * 1000;
const CHECK_MS = 60 * 1000;
const LRU_SIZE = 64;

type Base = { edges: RawEdge[]; version: string; at: number; checkedAt: number };
type Store = {
  base?: Promise<Base>;
  graphs: Map<string, Graph>;
  reaches: Map<string, Reach>;
};

const globalStore = globalThis as unknown as { __coachConnections?: Store };
const store: Store = (globalStore.__coachConnections ??= { graphs: new Map(), reaches: new Map() });

async function edgeVersion(): Promise<string> {
  const [row] = await db.select({ n: count(), top: max(treeEdges.id) }).from(treeEdges);
  return `${row?.n ?? 0}:${row?.top ?? 0}`;
}

async function loadBase(): Promise<Base> {
  const [version, rows, demo] = await Promise.all([
    edgeVersion(),
    db
      .select({
        kind: treeEdges.kind,
        mentorId: treeEdges.mentorId,
        menteeId: treeEdges.menteeId,
        orgId: treeEdges.orgId,
        startYear: treeEdges.startYear,
        endYear: treeEdges.endYear,
      })
      .from(treeEdges),
    db.select({ id: people.id }).from(people).where(eq(people.isDemo, true)),
  ]);
  // A fictional demo candidate is in no real coach's network.
  const fictional = new Set(demo.map((d) => d.id));
  const edges = rows.filter((r) => !fictional.has(r.mentorId) && !fictional.has(r.menteeId));
  const now = Date.now();
  return { edges, version, at: now, checkedAt: now };
}

/** The edge list, cached; rebuilt after the TTL or when the table changed. */
async function getBase(): Promise<Base> {
  const cached = store.base;
  if (cached) {
    const base = await cached.catch(() => null);
    if (base) {
      const now = Date.now();
      if (now - base.at < TTL_MS && now - base.checkedAt < CHECK_MS) return base;
      if (now - base.at < TTL_MS) {
        base.checkedAt = now;
        if ((await edgeVersion()) === base.version) return base;
      }
    }
  }
  const next = loadBase();
  store.base = next;
  store.graphs.clear();
  store.reaches.clear();
  next.catch(() => {
    if (store.base === next) store.base = undefined;
  });
  return next;
}

function lruGet<T>(map: Map<string, T>, key: string): T | undefined {
  const v = map.get(key);
  if (v !== undefined) {
    map.delete(key);
    map.set(key, v);
  }
  return v;
}
function lruSet<T>(map: Map<string, T>, key: string, value: T) {
  map.set(key, value);
  while (map.size > LRU_SIZE) map.delete(map.keys().next().value as string);
}

/** A filter and the key it is cached under ("" = every run). */
export type GraphFilter = { key: string; fn?: EdgeFilter };
const NO_FILTER: GraphFilter = { key: "" };

export async function getGraph(filter: GraphFilter = NO_FILTER): Promise<Graph> {
  const base = await getBase();
  const key = `${base.version}|${filter.key}`;
  const hit = lruGet(store.graphs, key);
  if (hit) return hit;
  const graph = buildGraph(base.edges, CURRENT_SEASON, filter.fn);
  lruSet(store.graphs, key, graph);
  return graph;
}

/** Everyone within three steps of a person and the three strongest routes to each, cached per graph. */
export async function getReach(personId: string, filter: GraphFilter = NO_FILTER): Promise<{ graph: Graph; reach: Reach }> {
  const graph = await getGraph(filter);
  const base = await getBase();
  const key = `${base.version}|${filter.key}|${personId}`;
  let reach = lruGet(store.reaches, key);
  if (!reach) {
    reach = reachFrom(graph, personId, { k: 3 });
    lruSet(store.reaches, key, reach);
  }
  return { graph, reach };
}

// ---------------------------------------------------------------------------------------------------
// Views: people, hops and routes, with honest years.

type PersonRow = PersonView & { isDemo: boolean };

export async function fetchPersonViews(ids: string[]): Promise<Map<string, PersonRow>> {
  if (!ids.length) return new Map();
  const rows = await db
    .select({
      id: people.id,
      slug: people.slug,
      fullName: people.fullName,
      firstName: people.firstName,
      currentTitle: people.currentTitle,
      roleGroup: people.roleGroup,
      claimed: people.claimed,
      isDemo: people.isDemo,
      orgSlug: organizations.slug,
      orgShortName: organizations.shortName,
      orgInRegistry: organizations.inRegistry,
    })
    .from(people)
    .leftJoin(organizations, eq(organizations.id, people.currentOrgId))
    .where(inArray(people.id, [...new Set(ids)]));
  return new Map(
    rows.map((r) => [
      r.id,
      {
        id: r.id,
        slug: r.slug,
        name: r.fullName,
        firstName: r.firstName?.trim() || r.fullName.split(/\s+/)[0],
        title: r.currentTitle,
        roleGroup: r.roleGroup,
        org: r.orgSlug && r.orgShortName ? { slug: r.orgSlug, shortName: r.orgShortName, inRegistry: !!r.orgInRegistry } : null,
        claimed: r.claimed,
        isDemo: r.isDemo,
      },
    ]),
  );
}

async function fetchStints(personIds: string[], orgIds: string[]): Promise<YearStint[]> {
  if (!personIds.length || !orgIds.length) return [];
  return db
    .select({
      personId: tenures.personId,
      orgId: tenures.orgId,
      roleGroup: tenures.roleGroup,
      sport: tenures.sport,
      startYear: tenures.startYear,
      endYear: tenures.endYear,
      isCurrent: tenures.isCurrent,
      asPlayer: tenures.asPlayer,
      yearsExplicit: tenures.yearsExplicit,
      evidence: tenures.evidence,
    })
    .from(tenures)
    .where(and(inArray(tenures.personId, [...new Set(personIds)]), inArray(tenures.orgId, [...new Set(orgIds)])));
}

async function fetchOrgs(ids: string[]): Promise<Map<string, HopView["org"]>> {
  if (!ids.length) return new Map();
  const rows = await db
    .select({
      id: organizations.id,
      slug: organizations.slug,
      shortName: organizations.shortName,
      name: organizations.name,
      inRegistry: organizations.inRegistry,
    })
    .from(organizations)
    .where(inArray(organizations.id, [...new Set(ids)]));
  return new Map(rows.map((r) => [r.id, r]));
}

const possessive = (name: string) => (/s$/i.test(name) ? `${name}'` : `${name}'s`);

/** The reason under a dotted year (§6.2): whose bio it comes from, quoting the source phrase. */
function inferredReason(evidence: string | null, whose: string | undefined): string {
  const bio = whose ? `${possessive(whose)} staff bio` : "the staff bio";
  if (!evidence) return `from ${bio}, not stated in it`;
  const q = evidence.trim().replace(/^["“]|["”]$/g, "");
  return `from ${bio}, which says “${q.length > 160 ? `${q.slice(0, 157).trimEnd()}…` : q}”`;
}

/** A hop to view: one pair, the run shown for it, and how many more runs they share. */
export type HopRef = { a: string; b: string; link: PairLink };

/** Hop views for many hops at once (one stint query and one org query for the lot). */
export async function hopViews(hops: HopRef[], names: Map<string, string>): Promise<HopView[]> {
  const runs = hops.map((h) => bestRun(h.link, CURRENT_SEASON));
  const [stints, orgs] = await Promise.all([
    fetchStints(
      hops.flatMap((h) => [h.a, h.b]),
      runs.map((r) => r.orgId),
    ),
    fetchOrgs(runs.map((r) => r.orgId)),
  ]);
  const byOrg = new Map<string, YearStint[]>();
  for (const t of stints) byOrg.set(t.orgId, [...(byOrg.get(t.orgId) ?? []), t]);
  return hops.map((h, i) => {
    const run = runs[i];
    const pair = (byOrg.get(run.orgId) ?? []).filter((t) => t.personId === run.mentorId || t.personId === run.menteeId);
    const y = treeEdgeYears(run, pair);
    const display = yearsDisplay(y);
    const org = orgs.get(run.orgId) ?? { id: run.orgId, slug: run.orgId, shortName: run.orgId, name: run.orgId, inRegistry: false };
    return {
      org,
      kind: run.kind,
      headId: run.kind === "worked_under" ? run.mentorId : null,
      years: {
        kind: display,
        parts: compactParts(y),
        label: yearsInWords(y),
        reasons: [...new Set(y.inferredFrom.map((f) => inferredReason(f.evidence, names.get(f.personId))))],
      },
      moreRuns: h.link.edges.length - 1,
    };
  });
}

/** Route views for paths (all from the same viewer). People who can't be shown (missing, fictional) drop the route. */
export async function routeViews(paths: Path[], extraPeople: string[] = []): Promise<RouteView[]> {
  if (!paths.length) return [];
  const ids = [...new Set([...paths.flatMap((p) => p.nodes), ...extraPeople])];
  const peopleById = await fetchPersonViews(ids);
  const names = new Map([...peopleById.values()].map((p) => [p.id, p.name]));
  const refs = paths.flatMap((p) => p.links.map((link, i) => ({ a: p.nodes[i], b: p.nodes[i + 1], link })));
  const views = await hopViews(refs, names);
  let at = 0;
  const out: RouteView[] = [];
  for (const p of paths) {
    const hops = views.slice(at, at + p.links.length);
    at += p.links.length;
    const ppl = p.nodes.map((id) => peopleById.get(id));
    if (ppl.some((x) => !x || (x.isDemo && x.id !== p.nodes[0]))) continue;
    out.push({ people: ppl.map((x) => strip(x!)), hops, strength: p.strength });
  }
  return out;
}

function strip(p: PersonRow): PersonView {
  const { isDemo, ...view } = p;
  void isDemo;
  return view;
}

// ---------------------------------------------------------------------------------------------------
// Your way in (program and job pages)

const ROLE_RANK: Record<string, number> = { head_coach: 0, coordinator: 1, position_coach: 2, ga_analyst: 3, support: 4 };

/**
 * The best ways from the viewer to a program's current staff: everyone on it within three steps, each
 * with up to three routes (through different people where possible). The head coach first, then by
 * degree, coordinators before position coaches, then route strength.
 */
export async function getWayIn(viewerId: string, orgId: string, opts: { routesPerTarget?: number; targets?: number } = {}): Promise<WayIn> {
  const staff = await db
    .select({ id: people.id, roleGroup: people.roleGroup })
    .from(people)
    .where(and(eq(people.currentOrgId, orgId), eq(people.isDemo, false)));
  const viewerOnStaff = staff.some((s) => s.id === viewerId);
  const byDegree: Record<Degree, number> = { 1: 0, 2: 0, 3: 0 };
  if (!staff.length) return { staffCount: 0, targets: [], byDegree, viewerOnStaff };
  const { reach } = await getReach(viewerId);
  const reached = staff
    .filter((s) => s.id !== viewerId && reach.dist.has(s.id))
    .map((s) => ({ ...s, degree: reach.dist.get(s.id)! as Degree, paths: reach.paths.get(s.id) ?? [] }))
    .filter((s) => s.paths.length > 0);
  for (const s of reached) byDegree[s.degree]++;
  // The head coach (who hires) leads whenever reachable; then nearest first, coordinators before
  // position coaches, then the strongest route.
  const head = (r: string | null) => (r === "head_coach" ? 0 : 1);
  reached.sort(
    (a, b) =>
      head(a.roleGroup) - head(b.roleGroup) ||
      a.degree - b.degree ||
      (ROLE_RANK[a.roleGroup ?? ""] ?? 5) - (ROLE_RANK[b.roleGroup ?? ""] ?? 5) ||
      b.paths[0].strength - a.paths[0].strength ||
      a.id.localeCompare(b.id),
  );
  const limit = opts.targets ?? reached.length;
  const per = opts.routesPerTarget ?? 2;
  const chosen = reached.slice(0, limit);
  const paths = chosen.flatMap((s) => s.paths.slice(0, per));
  const views = await routeViews(paths);
  // routeViews keeps order and drops routes it can't show; regroup by target.
  const byTarget = new Map<string, RouteView[]>();
  for (const v of views) {
    const t = v.people[v.people.length - 1].id;
    byTarget.set(t, [...(byTarget.get(t) ?? []), v]);
  }
  const targets: WayInTarget[] = chosen
    .map((s) => {
      const routes = byTarget.get(s.id) ?? [];
      return routes.length ? { person: routes[0].people[routes[0].people.length - 1], degree: s.degree, routes } : null;
    })
    .filter((t): t is WayInTarget => !!t);
  return { staffCount: staff.length, targets, byDegree, viewerOnStaff };
}

// ---------------------------------------------------------------------------------------------------
// How you're connected (profiles)

/**
 * How the viewer reaches a coach: the degree, the strongest shortest routes, and the people both have
 * shared a staff with (each with where and when on both sides), strongest first.
 */
export async function getHowConnected(viewerId: string, personId: string): Promise<HowConnected> {
  if (viewerId === personId) return { degree: null, routes: [], mutuals: [], mutualCount: 0 };
  const { graph, reach } = await getReach(viewerId);
  const degree = (reach.dist.get(personId) ?? null) as Degree | null;
  const mine = graph.adj.get(viewerId) ?? new Map<string, PairLink>();
  const theirs = graph.adj.get(personId) ?? new Map<string, PairLink>();
  const mutualPaths: Path[] = [];
  for (const [m, a] of mine) {
    const b = theirs.get(m);
    if (!b || m === personId) continue;
    mutualPaths.push({ nodes: [viewerId, m, personId], links: [a, b], strength: a.strength * b.strength });
  }
  mutualPaths.sort((x, y) => y.strength - x.strength || x.nodes[1].localeCompare(y.nodes[1]));
  const shortest = degree === 3 ? (reach.paths.get(personId) ?? []).slice(0, 2) : degree === 1 ? (reach.paths.get(personId) ?? []).slice(0, 1) : [];
  const [routes, mutuals] = await Promise.all([routeViews(shortest), routeViews(mutualPaths.slice(0, 3))]);
  return { degree, routes: degree === 2 ? mutuals : routes, mutuals, mutualCount: mutualPaths.length };
}

// ---------------------------------------------------------------------------------------------------
// Network explorer (/in/[slug]/tree?view=network)

/** The best person to reach at a program, the "Your way in" order: head coach first, then nearest, then strongest. */
function bestStaffTarget(staff: { id: string; roleGroup: string | null }[], reach: Reach): string | null {
  const head = (r: string | null) => (r === "head_coach" ? 0 : 1);
  const reached = staff.filter((s) => s.id !== reach.source && reach.dist.has(s.id) && (reach.paths.get(s.id)?.length ?? 0) > 0);
  reached.sort(
    (a, b) =>
      head(a.roleGroup) - head(b.roleGroup) ||
      reach.dist.get(a.id)! - reach.dist.get(b.id)! ||
      reach.paths.get(b.id)![0].strength - reach.paths.get(a.id)![0].strength ||
      a.id.localeCompare(b.id),
  );
  return reached[0]?.id ?? null;
}

async function orgBySlug(slug: string): Promise<{ id: string; slug: string; shortName: string } | null> {
  const [row] = await db
    .select({ id: organizations.id, slug: organizations.slug, shortName: organizations.shortName })
    .from(organizations)
    .where(eq(organizations.slug, slug))
    .limit(1);
  return row ?? null;
}

/**
 * The network around a coach: everyone within three steps once, hanging from the neighbour on their
 * strongest route (the rule "Your way in" uses), with where and when each link was formed. Filters keep
 * only runs in an era or on one program's staff. When the centre is the signed-in coach, a path target
 * from the URL (a coach, or a school's best way in) is resolved and kept in the drawing past the caps.
 */
export async function getNetworkExplorer(centerId: string, viewerId: string | null, options: NetworkOptions): Promise<NetworkData> {
  const schoolOrg = options.school ? await orgBySlug(options.school) : null;
  const era = eraFilter(options.from, options.to, CURRENT_SEASON);
  const bySchool: EdgeFilter | undefined = schoolOrg ? (e) => e.orgId === schoolOrg.id : undefined;
  const filter: GraphFilter = { key: `${options.from ?? ""}-${options.to ?? ""}|${schoolOrg?.id ?? ""}`, fn: allFilters(era, bySchool) };
  const [{ graph, reach }, unfiltered] = await Promise.all([getReach(centerId, filter), getReach(centerId)]);
  const centerIsViewer = !!viewerId && viewerId === centerId;

  // Path target (path mode runs in the signed-in coach's own network).
  let pathTarget: string | null = null;
  let pathMissing: string | null = null;
  if (options.path && centerIsViewer) {
    const [kind, slug] = options.path.split(":");
    if (kind === "coach") {
      const [row] = await db.select({ id: people.id, name: people.fullName }).from(people).where(eq(people.slug, slug)).limit(1);
      if (row && reach.dist.has(row.id) && row.id !== centerId) pathTarget = row.id;
      else pathMissing = row?.name ?? null;
    } else {
      const org = await orgBySlug(slug);
      if (org) {
        const staff = await db
          .select({ id: people.id, roleGroup: people.roleGroup })
          .from(people)
          .where(and(eq(people.currentOrgId, org.id), eq(people.isDemo, false)));
        pathTarget = bestStaffTarget(staff, reach);
        if (!pathTarget) pathMissing = org.shortName;
      }
    }
  }

  const tree = spanningTree(graph, centerId, { reach, include: pathTarget ? [pathTarget] : [] });
  const ids = [...tree.keys()];
  const peopleById = await fetchPersonViews(ids);
  const names = new Map([...peopleById.values()].map((p) => [p.id, p.name]));
  const withParent = ids.filter((id) => tree.get(id)!.parent && peopleById.has(id) && peopleById.has(tree.get(id)!.parent!));
  const hops = await hopViews(
    withParent.map((id) => ({ a: tree.get(id)!.parent!, b: id, link: tree.get(id)!.link! })),
    names,
  );
  const hopOf = new Map(withParent.map((id, i) => [id, hops[i]]));

  // The org table: hop programs and current programs.
  const orgs: NetOrg[] = [];
  const orgIndex = new Map<string, number>();
  const addOrg = (o: NetOrg) => {
    const at = orgIndex.get(o.slug);
    if (at !== undefined) return at;
    orgIndex.set(o.slug, orgs.length);
    orgs.push(o);
    return orgs.length - 1;
  };
  let anyInferred = false;
  const nodes: NetNode[] = [];
  for (const id of ids) {
    const t = tree.get(id)!;
    const p = peopleById.get(id);
    if (!p) continue;
    const hv = hopOf.get(id) ?? null;
    let hop: NetHop | null = null;
    let side: NetSide | null = null;
    if (hv && t.parent) {
      const parent = peopleById.get(t.parent)!;
      if (hv.years.parts.some((x) => x.inferred)) anyInferred = true;
      hop = {
        org: addOrg({ slug: hv.org.slug, short: hv.org.shortName, name: hv.org.name, inRegistry: hv.org.inRegistry }),
        years: hv.years.kind === "current" ? [{ text: "Current", inferred: false }] : hv.years.parts,
        yearsLabel:
          hv.years.kind === "range" ? hv.years.label : hv.years.kind === "current" ? "on the staff now, start year not in source" : "years not in source",
        reasons: hv.years.reasons,
        relation: hopRelation(hv, parent, p, viewerId),
        more: hv.moreRuns,
      };
      if (t.degree === 1) side = hv.kind === "worked_alongside" ? "side" : hv.headId === centerId ? "down" : "up";
    }
    nodes.push({
      id,
      slug: p.slug,
      name: p.name,
      first: p.firstName,
      title: p.title,
      org: p.org ? addOrg({ slug: p.org.slug, short: p.org.shortName, name: p.org.shortName, inRegistry: p.org.inRegistry }) : null,
      roleGroup: p.roleGroup,
      degree: t.degree as NetNode["degree"],
      parent: t.parent,
      hop,
      side,
      children: t.children.filter((c) => peopleById.has(c)),
      hidden: t.hiddenChildren,
      strength: Math.round(t.strength * 1000) / 1000,
    });
  }

  const totals: [number, number, number] = [0, 0, 0];
  for (const d of reach.dist.values()) if (d >= 1 && d <= 3) totals[d - 1]++;

  // School filter options: programs where the unfiltered network's links were formed, most links first.
  const orgCount = new Map<string, number>();
  let minSeason = CURRENT_SEASON;
  for (const id of unfiltered.reach.dist.keys()) {
    for (const link of unfiltered.graph.adj.get(id)?.values() ?? []) {
      if (!unfiltered.reach.dist.has(link.to)) continue;
      for (const e of link.edges) {
        orgCount.set(e.orgId, (orgCount.get(e.orgId) ?? 0) + 1);
        const y = e.startYear ?? e.endYear;
        if (y !== null && y < minSeason && y > 1940) minSeason = y;
      }
    }
  }
  const topOrgIds = [...orgCount.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 40)
    .map(([id]) => id);
  if (schoolOrg && !topOrgIds.includes(schoolOrg.id)) topOrgIds.push(schoolOrg.id);
  const orgMeta = await fetchOrgs(topOrgIds);
  const schools: NetOrg[] = topOrgIds
    .map((id) => orgMeta.get(id))
    .filter((o): o is HopView["org"] => !!o)
    .map((o) => ({ slug: o.slug, short: o.shortName, name: o.name, inRegistry: o.inRegistry }))
    .sort((a, b) => a.short.localeCompare(b.short));

  return {
    centerId,
    viewerId: viewerId && tree.has(viewerId) ? viewerId : null,
    viewerDegree: viewerId && !centerIsViewer ? ((unfiltered.reach.dist.get(viewerId) ?? null) as 1 | 2 | 3 | null) : null,
    centerIsViewer,
    nodes,
    orgs,
    totals,
    schools,
    seasons: { min: minSeason, max: CURRENT_SEASON },
    options: { ...options, school: schoolOrg ? schoolOrg.slug : null },
    pathTarget: pathTarget && tree.has(pathTarget) ? pathTarget : null,
    pathMissing,
    anyInferred,
  };
}
