import "server-only";
import { createHash } from "node:crypto";
import { cache } from "react";
import { and, eq, inArray, isNull, max, count, ne, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { adminEdges, coachStints, organizations, people, programAdmins, tenures, treeEdges } from "@/db/schema";
import { CURRENT_SEASON } from "@/lib/brand";
import { currentDemoScope } from "@/lib/demo-scope";
import { coverage, edgeEligible, type YearStint } from "@/components/profile/linkYears";
import { fullParts, treeEdgeYears, yearsDisplay, yearsInWords, type RunBounds } from "@/components/tree/years";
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
import type {
  Degree,
  FormerTarget,
  WayInElsewhere,
  HopView,
  HowConnected,
  PersonView,
  RouteView,
  StaffReferences,
  WayIn,
  WayInTarget,
  WayInTie,
  YearsView,
} from "@/components/connections/types";
import { hopRelation } from "@/components/connections/copy";
import { farReach } from "@/components/connections/intro";
import type { NetHop, NetNode, NetOrg, NetSide, NetworkData } from "@/components/tree/network/types";
import type { NetworkOptions } from "@/components/tree/network/url";

/*
 * Connections between coaches over the tree edges (worked under / worked alongside, both directions) and
 * playing ties (one played at a program while the other was its head coach), up to three steps: "Your way in" and "Your way to the hiring manager" (lib/queries/hiring.ts) on program and job pages, "How you're connected" on profiles and the
 * network explorer at /in/[slug]/tree?view=network.
 *
 * Speed: the whole edge list is small (one row per overlap), so it is read once into memory and kept while
 * the tables are unchanged (their size and newest row, checked at most once a minute; re-read when they
 * change). Each viewer's reach (everyone within three steps and their best paths) is computed once per
 * graph and kept in a small LRU, so a 60-person FBS staff costs one map lookup per staff member.
 *
 * Hidden stints: a stint a coach hides on their profile (coach_stints.hidden) forms no links. Hides by a
 * claimed coach apply for everyone; hides made from the shared demo account apply in that browser only
 * (the same rule as the profile). The graph and reach caches are keyed by the set of hides.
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
  const [[row], [ten], [adm]] = await Promise.all([
    db.select({ n: count(), top: max(treeEdges.id) }).from(treeEdges),
    db.select({ n: count(), top: max(tenures.id) }).from(tenures),
    db.select({ n: count(), top: max(adminEdges.id) }).from(adminEdges).catch(() => [{ n: 0, top: 0 }]),
  ]);
  return `${row?.n ?? 0}:${row?.top ?? 0}:${ten?.n ?? 0}:${ten?.top ?? 0}:${adm?.n ?? 0}:${adm?.top ?? 0}`;
}

/** Administrator-coach links (admin_edges) as graph runs: the administrator is the mentor. */
async function adminRuns(): Promise<RawEdge[]> {
  const rows = await db
    .select({ kind: adminEdges.kind, mentorId: adminEdges.adminId, menteeId: adminEdges.coachId, orgId: adminEdges.orgId, startYear: adminEdges.startYear, endYear: adminEdges.endYear })
    .from(adminEdges)
    .catch(() => []);
  return rows.map((r) => ({ ...r, kind: r.kind === "hired_by" ? ("hired_by" as const) : ("admin_alongside" as const) }));
}

const STINT_COLS = {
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
};

/** Contiguous runs of a sorted list of seasons: [2014, 2015, 2017] → [[2014, 2015], [2017, 2017]]. */
function runsOf(years: number[]): [number, number][] {
  const out: [number, number][] = [];
  for (const y of years) {
    const last = out[out.length - 1];
    if (last && y === last[1] + 1) last[1] = y;
    else out.push([y, y]);
  }
  return out;
}

/**
 * "Played for" runs: a football playing stint at a program overlapping someone's head-coach stint there
 * (the profile tree's playedUnder rule, linkYears.ts), one edge per contiguous run of shared seasons.
 */
async function playedForEdges(skip: Set<string>): Promise<RawEdge[]> {
  const rows = await db
    .select(STINT_COLS)
    .from(tenures)
    .where(or(eq(tenures.asPlayer, true), eq(tenures.roleGroup, "head_coach")));
  const byOrg = new Map<string, { players: Map<string, Set<number>>; heads: Map<string, Set<number>> }>();
  const add = (m: Map<string, Set<number>>, id: string, c: [number, number]) => {
    let set = m.get(id);
    if (!set) m.set(id, (set = new Set()));
    for (let y = c[0]; y <= c[1]; y++) set.add(y);
  };
  for (const r of rows as YearStint[]) {
    if (skip.has(r.personId)) continue;
    const c = coverage(r);
    // A playing career is a handful of seasons; anything longer is not a playing stint we can trust.
    if (!c || (r.asPlayer && c[1] - c[0] > 6)) continue;
    let o = byOrg.get(r.orgId);
    if (!o) byOrg.set(r.orgId, (o = { players: new Map(), heads: new Map() }));
    if (r.asPlayer && r.sport === "football") add(o.players, r.personId, c);
    else if (!r.asPlayer && edgeEligible(r) && r.roleGroup === "head_coach") add(o.heads, r.personId, c);
  }
  const out: RawEdge[] = [];
  for (const [orgId, o] of byOrg) {
    if (!o.players.size || !o.heads.size) continue;
    for (const [player, py] of o.players) {
      for (const [head, hy] of o.heads) {
        if (player === head) continue;
        const shared = [...py].filter((y) => hy.has(y)).sort((a, b) => a - b);
        for (const [lo, hi] of runsOf(shared)) out.push({ kind: "played_for", mentorId: head, menteeId: player, orgId, startYear: lo, endYear: hi });
      }
    }
  }
  return out;
}

async function loadBase(): Promise<Base> {
  const [version, rows, demo, admin] = await Promise.all([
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
    adminRuns(),
  ]);
  // A fictional demo candidate is in no real coach's network.
  const fictional = new Set(demo.map((d) => d.id));
  const played = await playedForEdges(fictional);
  const real = (r: RawEdge) => !fictional.has(r.mentorId) && !fictional.has(r.menteeId);
  const edges = [...rows.filter(real), ...played, ...admin.filter(real)];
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
      base.checkedAt = now;
      // Unchanged tables: keep the edges (and the graphs and reaches built on them) for another TTL, so
      // a page never pays the full reload just because ten minutes went by.
      if ((await edgeVersion()) === base.version) {
        if (now - base.at >= TTL_MS) base.at = now;
        return base;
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

/** One hidden stint: its person, program and the seasons it covered (null: every season there). */
type HiddenRule = { personId: string; orgId: string; lo: number | null; hi: number | null };
type Hidden = { key: string; byPerson: Map<string, HiddenRule[]> };

/**
 * The stints hidden for this request: a claimed coach's own hides (no demo scope) and this browser's demo
 * hides. Read once per request; the key changes whenever a coach hides, shows or edits a hidden stint.
 */
const hiddenStints = cache(async (): Promise<Hidden> => {
  const scope = await currentDemoScope();
  const rows = await db
    .select({
      id: coachStints.id,
      personId: coachStints.personId,
      orgId: coachStints.orgId,
      startYear: coachStints.startYear,
      endYear: coachStints.endYear,
      isCurrent: coachStints.isCurrent,
      updatedAt: coachStints.updatedAt,
      tStart: tenures.startYear,
      tEnd: tenures.endYear,
      tCurrent: tenures.isCurrent,
      tOrg: tenures.orgId,
    })
    .from(coachStints)
    .leftJoin(tenures, eq(tenures.id, coachStints.fromTenureId))
    .where(and(eq(coachStints.hidden, true), scope ? or(isNull(coachStints.demoScope), eq(coachStints.demoScope, scope)) : isNull(coachStints.demoScope)))
    .catch(() => []);
  const byPerson = new Map<string, HiddenRule[]>();
  for (const r of rows) {
    const orgId = r.orgId ?? r.tOrg;
    if (!orgId) continue;
    // The seasons the stint covered as the coach shows it and as the source had it (whichever is wider).
    const own = coverage({ startYear: r.startYear, endYear: r.endYear, isCurrent: r.isCurrent });
    const src = r.tOrg ? coverage({ startYear: r.tStart, endYear: r.tEnd, isCurrent: !!r.tCurrent }) : null;
    const both = [own, src].filter((c): c is [number, number] => !!c);
    const rule: HiddenRule = both.length
      ? { personId: r.personId, orgId, lo: Math.min(...both.map((c) => c[0])), hi: Math.max(...both.map((c) => c[1])) }
      : { personId: r.personId, orgId, lo: null, hi: null };
    byPerson.set(r.personId, [...(byPerson.get(r.personId) ?? []), rule]);
  }
  const key = rows.length
    ? createHash("sha1")
        .update(rows.map((r) => `${r.id}:${r.updatedAt?.getTime?.() ?? 0}`).sort().join(","))
        .digest("hex")
        .slice(0, 12)
    : "";
  return { key, byPerson };
});

/** True when a run falls in a stint one of its two people has hidden. */
function hiddenBy(hidden: Hidden, personId: string, orgId: string, lo: number | null, hi: number | null): boolean {
  for (const r of hidden.byPerson.get(personId) ?? []) {
    if (r.orgId !== orgId) continue;
    if (r.lo === null || r.hi === null || lo === null || hi === null) return true;
    if (lo <= r.hi && hi >= r.lo) return true;
  }
  return false;
}

function hiddenFilter(hidden: Hidden): EdgeFilter | undefined {
  if (!hidden.byPerson.size) return undefined;
  return (e) => {
    const lo = e.startYear ?? e.endYear;
    const hi = e.endYear ?? e.startYear;
    return !hiddenBy(hidden, e.mentorId, e.orgId, lo, hi) && !hiddenBy(hidden, e.menteeId, e.orgId, lo, hi);
  };
}

/** A stint row is hidden by its own person. */
function stintHidden(hidden: Hidden, t: Pick<YearStint, "personId" | "orgId" | "startYear" | "endYear" | "isCurrent">): boolean {
  const c = coverage(t);
  return hiddenBy(hidden, t.personId, t.orgId, c?.[0] ?? null, c?.[1] ?? null);
}

export async function getGraph(filter: GraphFilter = NO_FILTER): Promise<Graph> {
  const [base, hidden] = await Promise.all([getBase(), hiddenStints()]);
  const key = `${base.version}|h${hidden.key}|${filter.key}`;
  const hit = lruGet(store.graphs, key);
  if (hit) return hit;
  const graph = buildGraph(base.edges, CURRENT_SEASON, allFilters(filter.fn, hiddenFilter(hidden)));
  lruSet(store.graphs, key, graph);
  return graph;
}

/** Everyone within three steps of a person and the three strongest routes to each, cached per graph. */
export async function getReach(personId: string, filter: GraphFilter = NO_FILTER): Promise<{ graph: Graph; reach: Reach }> {
  const graph = await getGraph(filter);
  const [base, hidden] = await Promise.all([getBase(), hiddenStints()]);
  const key = `${base.version}|h${hidden.key}|${filter.key}|${personId}`;
  let reach = lruGet(store.reaches, key);
  if (!reach) {
    reach = reachFrom(graph, personId, { k: 3 });
    lruSet(store.reaches, key, reach);
  }
  return { graph, reach };
}

/**
 * Everyone within six steps of a person, one strongest shortest route each (intro.ts farReach), cached per
 * graph like getReach: "nearest" routes for people beyond the three-step network.
 */
export async function getFarReach(personId: string): Promise<Reach> {
  const graph = await getGraph();
  const [base, hidden] = await Promise.all([getBase(), hiddenStints()]);
  const key = `far|${base.version}|h${hidden.key}|${personId}`;
  let far = lruGet(store.reaches, key);
  if (!far) {
    far = farReach(graph, personId);
    lruSet(store.reaches, key, far);
  }
  return far;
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
    // An athletic director is on no football staff (current_org_id null): the school comes from program_admins.
    .leftJoin(programAdmins, and(isNull(people.currentOrgId), eq(programAdmins.personId, people.id)))
    .leftJoin(organizations, eq(organizations.id, sql`coalesce(${people.currentOrgId}, ${programAdmins.orgId})`))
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
    .select(STINT_COLS)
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
      logoUrl: organizations.logoUrl,
      logoTile: organizations.logoTile,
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

/** A run's years for a card: full pieces ("2025–Present", the staff list's words), in words, and why any is dotted. */
function yearsView(y: RunBounds, reasons: string[]): YearsView {
  return { kind: yearsDisplay(y), parts: fullParts(y), label: yearsInWords(y), reasons };
}

/** One stint's own years as a card shows them (an undated current stint reads "Current"). */
function stintYearsView(t: YearStint, whose: string | undefined): YearsView {
  const ongoing = t.isCurrent;
  const start = t.startYear ?? (ongoing ? null : t.endYear);
  const end = ongoing ? null : (t.endYear ?? t.startYear);
  const inferred = !t.yearsExplicit;
  const y: RunBounds = { ongoing, startYear: start, endYear: end, startInferred: inferred && start !== null, endInferred: inferred && end !== null };
  return yearsView(y, inferred && (start !== null || end !== null) ? [inferredReason(t.evidence, whose)] : []);
}

/** The latest stint first (by the last season it covers). */
const latestFirst = (a: YearStint, b: YearStint) => (coverage(b)?.[1] ?? 0) - (coverage(a)?.[1] ?? 0);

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
    const org = orgs.get(run.orgId) ?? { id: run.orgId, slug: run.orgId, shortName: run.orgId, name: run.orgId, inRegistry: false };
    return {
      org,
      kind: run.kind,
      // worked_under / played_for: the head coach; admin_alongside / hired_by: the athletics administrator.
      headId: run.kind === "worked_alongside" ? null : run.mentorId,
      years: yearsView(y, [...new Set(y.inferredFrom.map((f) => inferredReason(f.evidence, names.get(f.personId))))]),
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

/** Regroup route views (in order) by the person they reach. */
function byTarget(views: RouteView[]): Map<string, RouteView[]> {
  const out = new Map<string, RouteView[]>();
  for (const v of views) {
    const t = v.people[v.people.length - 1].id;
    out.set(t, [...(out.get(t) ?? []), v]);
  }
  return out;
}

/**
 * The best ways from the viewer to a program's current staff: everyone on it within three steps, each
 * with up to three routes (through different people where possible). The head coach first, then by
 * degree, coordinators before position coaches, then route strength. Also the viewer's own ties to the
 * program (played or coached there), and, when no one on the current staff can be reached, the people
 * who coached there before (who can tell the viewer about the program), else other programs within reach.
 */
export const getWayIn = cache(async function getWayIn(
  viewerId: string,
  orgId: string,
  opts: { routesPerTarget?: number; targets?: number; former?: number } = {},
): Promise<WayIn> {
  const [staff, own, hidden, viewerRow] = await Promise.all([
    db
      .select({ id: people.id, roleGroup: people.roleGroup })
      .from(people)
      .where(and(eq(people.currentOrgId, orgId), eq(people.isDemo, false))),
    db
      .select(STINT_COLS)
      .from(tenures)
      .where(and(eq(tenures.personId, viewerId), eq(tenures.orgId, orgId))),
    hiddenStints(),
    db.select({ name: people.fullName, orgId: people.currentOrgId }).from(people).where(eq(people.id, viewerId)).limit(1),
  ]);
  const viewerOnStaff = staff.some((s) => s.id === viewerId);
  const byDegree: Record<Degree, number> = { 1: 0, 2: 0, 3: 0 };

  // The viewer's own ties: played there; coached there before (not on the staff now).
  const mine = own.filter((t) => !stintHidden(hidden, t)).sort(latestFirst);
  const played = mine.find((t) => t.asPlayer && t.sport === "football");
  const coached = viewerOnStaff ? undefined : mine.find((t) => !t.asPlayer && edgeEligible(t) && !t.isCurrent);
  const whose = viewerRow[0]?.name;
  const ties: WayInTie[] = [
    ...(played ? [{ kind: "played" as const, years: stintYearsView(played, whose) }] : []),
    ...(coached ? [{ kind: "coached" as const, years: stintYearsView(coached, whose) }] : []),
  ];

  const { reach } = await getReach(viewerId);
  const per = opts.routesPerTarget ?? 2;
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
  const chosen = reached.slice(0, opts.targets ?? reached.length);

  // Fallback: people who coached there before, when the current staff gives no way in.
  let formerChosen: { id: string; degree: Degree; paths: Path[]; stint: YearStint }[] = [];
  let formerCount = 0;
  let formerReached = 0;
  if (!chosen.length) {
    const rows = await db
      .select(STINT_COLS)
      .from(tenures)
      .innerJoin(people, eq(people.id, tenures.personId))
      .where(
        and(
          eq(tenures.orgId, orgId),
          eq(tenures.asPlayer, false),
          eq(people.isDemo, false),
          or(isNull(people.currentOrgId), ne(people.currentOrgId, orgId)),
        ),
      );
    // The count is the program page's "Former staff" (every football coaching stint here, by anyone not on
    // the staff now), so the two numbers match; the list leaves out the viewer and hidden stints.
    const football = rows.filter((t) => t.sport === "football");
    formerCount = new Set(football.map((t) => t.personId)).size;
    const latest = new Map<string, YearStint>();
    for (const t of football) {
      if (t.personId === viewerId || t.isCurrent || stintHidden(hidden, t)) continue;
      const cur = latest.get(t.personId);
      if (!cur || latestFirst(t, cur) < 0) latest.set(t.personId, t);
    }
    const list = [...latest.values()]
      .filter((t) => reach.dist.has(t.personId) && (reach.paths.get(t.personId)?.length ?? 0) > 0)
      .map((t) => ({ id: t.personId, degree: reach.dist.get(t.personId)! as Degree, paths: reach.paths.get(t.personId)!, stint: t }));
    formerReached = list.length;
    list.sort(
      (a, b) =>
        a.degree - b.degree ||
        (coverage(b.stint)?.[1] ?? 0) - (coverage(a.stint)?.[1] ?? 0) ||
        b.paths[0].strength - a.paths[0].strength ||
        a.id.localeCompare(b.id),
    );
    formerChosen = list.slice(0, opts.former ?? 5);
  }

  const views = byTarget(await routeViews([...chosen, ...formerChosen].flatMap((s) => s.paths.slice(0, per))));
  const targets: WayInTarget[] = chosen
    .map((s) => {
      const routes = views.get(s.id) ?? [];
      return routes.length ? { person: routes[0].people[routes[0].people.length - 1], degree: s.degree, routes } : null;
    })
    .filter((t): t is WayInTarget => !!t);
  const former: FormerTarget[] = formerChosen
    .map((s) => {
      const routes = views.get(s.id) ?? [];
      if (!routes.length) return null;
      const person = routes[0].people[routes[0].people.length - 1];
      return { person, degree: s.degree, routes, there: stintYearsView(s.stint, person.name) };
    })
    .filter((t): t is FormerTarget => !!t);
  const elsewhere = !targets.length && !former.length ? await reachablePrograms(reach, viewerId, [orgId, viewerRow[0]?.orgId ?? ""]) : [];
  return { staffCount: staff.length, targets, byDegree, viewerOnStaff, ties, former, formerCount, formerReached, elsewhere };
});

/**
 * Up to `limit` programs (not `exceptOrgIds`: the page's program and the viewer's own) whose current staff the viewer reaches, the ones with a 1st- or
 * 2nd-degree person first, then by how many on the staff are within reach.
 */
async function reachablePrograms(reach: Reach, viewerId: string, exceptOrgIds: string[], limit = 3): Promise<WayInElsewhere[]> {
  const ids = [...reach.dist.keys()].filter((id) => id !== viewerId && (reach.paths.get(id)?.length ?? 0) > 0);
  if (!ids.length) return [];
  const rows = await db
    .select({ id: people.id, orgId: people.currentOrgId, slug: organizations.slug, shortName: organizations.shortName })
    .from(people)
    .innerJoin(organizations, eq(organizations.id, people.currentOrgId))
    .where(and(inArray(people.id, ids), eq(people.isDemo, false), eq(organizations.kind, "college"), eq(organizations.inRegistry, true)));
  const by = new Map<string, WayInElsewhere>();
  for (const r of rows) {
    if (!r.orgId || exceptOrgIds.includes(r.orgId)) continue;
    const d = reach.dist.get(r.id)! as Degree;
    const cur = by.get(r.orgId) ?? { slug: r.slug, shortName: r.shortName, reached: 0, nearest: 3 as Degree };
    cur.reached++;
    if (d < cur.nearest) cur.nearest = d;
    by.set(r.orgId, cur);
  }
  return [...by.values()]
    .sort((a, b) => Math.min(a.nearest, 3) - Math.min(b.nearest, 3) || b.reached - a.reached || a.shortName.localeCompare(b.shortName))
    .slice(0, limit);
}

/** A route read the other way round (the last person first). */
function reverseRoute(r: RouteView): RouteView {
  return { people: [...r.people].reverse(), hops: [...r.hops].reverse(), strength: r.strength };
}

/**
 * For an athletic director looking at a candidate: who on the director's staff shared a staff with the
 * candidate (where and when), and who is one person away. Routes read staff member first.
 */
export async function getStaffReferences(orgId: string, candidateId: string): Promise<StaffReferences> {
  const staff = await db
    .select({ id: people.id })
    .from(people)
    .where(and(eq(people.currentOrgId, orgId), eq(people.isDemo, false)));
  const ids = staff.map((s) => s.id).filter((id) => id !== candidateId);
  const candidateOnStaff = ids.length < staff.length;
  if (!ids.length || candidateOnStaff) return { staffCount: staff.length, direct: [], second: [], secondCount: 0, candidateOnStaff };
  const { reach } = await getReach(candidateId);
  const strongest = (id: string) => reach.paths.get(id)?.[0];
  const at = (d: number) =>
    ids
      .filter((id) => reach.dist.get(id) === d && strongest(id))
      .map((id) => strongest(id)!)
      .sort((a, b) => b.strength - a.strength || a.nodes.join().localeCompare(b.nodes.join()));
  const direct = at(1);
  const second = at(2);
  const [d, s] = await Promise.all([routeViews(direct.slice(0, 8)), routeViews(second.slice(0, 3))]);
  return { staffCount: staff.length, direct: d.map(reverseRoute), second: s.map(reverseRoute), secondCount: second.length, candidateOnStaff };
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
async function networkFilter(options: NetworkOptions): Promise<{ filter: GraphFilter; schoolOrg: Awaited<ReturnType<typeof orgBySlug>> }> {
  const schoolOrg = options.school ? await orgBySlug(options.school) : null;
  const era = eraFilter(options.from, options.to, CURRENT_SEASON);
  const bySchool: EdgeFilter | undefined = schoolOrg ? (e) => e.orgId === schoolOrg.id : undefined;
  return { filter: { key: `${options.from ?? ""}-${options.to ?? ""}|${schoolOrg?.id ?? ""}`, fn: allFilters(era, bySchool) }, schoolOrg };
}

/**
 * Every strongest shortest route from a coach to another in the explorer's network (up to three, through
 * different people where possible): the panel lists the ones the drawing doesn't show.
 */
export async function getNetworkRoutes(centerId: string, targetId: string, options: NetworkOptions): Promise<RouteView[]> {
  const { filter } = await networkFilter(options);
  const { reach } = await getReach(centerId, filter);
  return routeViews(reach.paths.get(targetId) ?? []);
}

export async function getNetworkExplorer(centerId: string, viewerId: string | null, options: NetworkOptions): Promise<NetworkData> {
  const { filter, schoolOrg } = await networkFilter(options);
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
      // Worked under or played for the centre: below; the centre worked under or played for them: above.
      // Administrator links sit beside the centre (an athletics department, not a coaching line).
      if (t.degree === 1) side = hv.kind === "worked_alongside" || hv.kind === "admin_alongside" || hv.kind === "hired_by" ? "side" : hv.headId === centerId ? "down" : "up";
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
