/*
 * The connection graph behind "Your way in", "How you're connected" and the network explorer. Pure: no
 * data access, so it is unit-tested and shared by the server queries (lib/queries/connections.ts).
 *
 * Nodes are coaches; an edge is one overlap on the same staff from tree_edges ("worked_under": one of the
 * two was the head coach; "worked_alongside": two assistants). Edges are walked in both directions. A pair
 * can share several runs (two programs, or two stints at one); the strongest run stands for the pair.
 *
 * Paths are shortest first (a 1st-degree link always beats a 2nd-degree one), and among paths of the same
 * length, the strongest: the product of each hop's strength, where a hop is stronger when the overlap was
 * longer, more recent, and a head coach relationship. Nothing here says two people know each other well;
 * it says where and when they were on the same staff.
 */

/**
 * "worked_under" and "worked_alongside" are stored tree edges; "played_for" is derived from playing stints
 * (lib/queries/connections.ts): one played at a program while the other was its head coach.
 * "admin_alongside" and "hired_by" are administrator-coach links (admin_edges; the mentor is the athletic
 * administrator): at one school in the same seasons, and, inferred from dates, "AD when the head coach was hired".
 */
export type EdgeKind = "worked_under" | "worked_alongside" | "played_for" | "admin_alongside" | "hired_by";

/** An administrator-coach link (not a coaching-staff overlap). */
export const isAdminKind = (k: EdgeKind) => k === "admin_alongside" || k === "hired_by";

/** One overlap: for "worked_under" and "played_for" the mentor is the head coach (the mentee played, for "played_for"). */
export type RawEdge = {
  kind: EdgeKind;
  mentorId: string;
  menteeId: string;
  orgId: string;
  startYear: number | null;
  endYear: number | null;
};

export type EdgeFilter = (e: RawEdge) => boolean;

/** Every run a pair shares, strongest first, and the pair's strength (its strongest run). */
export type PairLink = { to: string; edges: RawEdge[]; strength: number };

export type Graph = {
  /** person id → neighbour id → the runs they share. */
  adj: Map<string, Map<string, PairLink>>;
  current: number;
};

export const MAX_HOPS = 3;

/**
 * How strong one shared run is, in [0.35, 1]: a floor (they were on one staff), plus up to 0.25 for length
 * (six seasons or more is full), up to 0.2 for recency (now is full, twenty years ago is nothing) and 0.2
 * when one was the other's head coach (0.15 when one played for the other). A run whose years the source doesn't pin counts as one season,
 * long ago.
 */
export function hopStrength(e: RawEdge, current: number): number {
  const lo = e.startYear ?? e.endYear;
  const hi = e.endYear ?? e.startYear;
  const len = lo !== null && hi !== null ? Math.max(1, Math.min(hi, current) - lo + 1) : 1;
  const age = hi !== null ? Math.max(0, current - hi) : 20;
  const lenScore = Math.min(len, 6) / 6;
  const recScore = Math.max(0, 1 - age / 20);
  return 0.35 + 0.25 * lenScore + 0.2 * recScore + (e.kind === "worked_under" ? 0.2 : e.kind === "played_for" ? 0.15 : e.kind === "hired_by" ? 0.1 : 0);
}

/** A pair that shares several runs is a little stronger than its strongest run alone (capped at 1). */
function pairStrength(edges: RawEdge[], current: number): number {
  const s = edges.map((e) => hopStrength(e, current)).sort((a, b) => b - a);
  return Math.min(1, s[0] + 0.05 * (s.length - 1));
}

/** Most recent run first, then the stronger. */
function runOrder(current: number) {
  return (a: RawEdge, b: RawEdge) => (b.endYear ?? b.startYear ?? 0) - (a.endYear ?? a.startYear ?? 0) || hopStrength(b, current) - hopStrength(a, current);
}

export function buildGraph(edges: RawEdge[], current: number, filter?: EdgeFilter): Graph {
  const runs = new Map<string, Map<string, RawEdge[]>>();
  const add = (a: string, b: string, e: RawEdge) => {
    let m = runs.get(a);
    if (!m) runs.set(a, (m = new Map()));
    const list = m.get(b);
    if (list) list.push(e);
    else m.set(b, [e]);
  };
  for (const e of edges) {
    if (e.mentorId === e.menteeId) continue;
    if (filter && !filter(e)) continue;
    add(e.mentorId, e.menteeId, e);
    add(e.menteeId, e.mentorId, e);
  }
  const adj: Graph["adj"] = new Map();
  const order = runOrder(current);
  for (const [a, m] of runs) {
    const out = new Map<string, PairLink>();
    for (const [b, list] of m) {
      // The same run can be stored twice (both directions of "alongside"): keep one.
      const seen = new Set<string>();
      const unique = list.filter((e) => {
        const k = `${e.kind}|${e.orgId}|${e.startYear}|${e.endYear}`;
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      });
      unique.sort(order);
      out.set(b, { to: b, edges: unique, strength: pairStrength(unique, current) });
    }
    adj.set(a, out);
  }
  return { adj, current };
}

/** The run shown for a hop: the strongest one (ties: the most recent). */
export function bestRun(link: PairLink, current: number): RawEdge {
  return [...link.edges].sort((a, b) => hopStrength(b, current) - hopStrength(a, current) || runOrder(current)(a, b))[0];
}

/** A route from the source: `nodes[0]` is the source; `links[i]` joins nodes[i] and nodes[i + 1]. */
export type Path = { nodes: string[]; links: PairLink[]; strength: number };

export type Reach = {
  source: string;
  /** Degree (1–3) of every person within reach; the source is 0. */
  dist: Map<string, number>;
  /** Up to `k` strongest shortest paths per person, each through a different first person where possible. */
  paths: Map<string, Path[]>;
};

/**
 * Keep the `k` strongest paths, preferring a different first person (the one you would ask) for each:
 * the strongest path through each first person, then the rest by strength.
 */
function pickDiverse(cands: Path[], k: number): Path[] {
  cands.sort((a, b) => b.strength - a.strength || a.nodes.join().localeCompare(b.nodes.join()));
  const out: Path[] = [];
  const firsts = new Set<string>();
  for (const p of cands) {
    if (out.length >= k) break;
    const f = p.nodes[1] ?? "";
    if (firsts.has(f)) continue;
    firsts.add(f);
    out.push(p);
  }
  for (const p of cands) {
    if (out.length >= k) break;
    if (!out.includes(p)) out.push(p);
  }
  return out;
}

/**
 * Everyone within `maxHops` of the source, by breadth-first layers, and their strongest shortest paths
 * (layered: a person's paths extend the paths of their neighbours one layer in). Linear in the edges
 * reached times `k`, so it is computed once per viewer and cached by the caller.
 */
export function reachFrom(graph: Graph, source: string, opts: { maxHops?: number; k?: number } = {}): Reach {
  const maxHops = opts.maxHops ?? MAX_HOPS;
  const k = opts.k ?? 3;
  const dist = new Map<string, number>([[source, 0]]);
  const layers: string[][] = [[source]];
  for (let d = 1; d <= maxHops; d++) {
    const next: string[] = [];
    for (const u of layers[d - 1]) {
      for (const v of graph.adj.get(u)?.keys() ?? []) {
        if (dist.has(v)) continue;
        dist.set(v, d);
        next.push(v);
      }
    }
    if (!next.length) break;
    layers.push(next);
  }
  const paths = new Map<string, Path[]>([[source, [{ nodes: [source], links: [], strength: 1 }]]]);
  for (let d = 1; d < layers.length; d++) {
    for (const v of layers[d]) {
      const cands: Path[] = [];
      for (const [u, link] of graph.adj.get(v) ?? []) {
        if (dist.get(u) !== d - 1) continue;
        for (const p of paths.get(u) ?? []) {
          cands.push({ nodes: [...p.nodes, v], links: [...p.links, graph.adj.get(u)!.get(v) ?? link], strength: p.strength * link.strength });
        }
      }
      paths.set(v, pickDiverse(cands, k));
    }
  }
  return { source, dist, paths };
}

/** A person reached from the explorer's centre: their degree, the neighbour they hang from, and that link. */
export type TreeNode = {
  id: string;
  degree: number;
  parent: string | null;
  link: PairLink | null;
  /** Strength of the best path from the centre (orders siblings). */
  strength: number;
  children: string[];
  /** Children left out by the caps (the explorer says how many). */
  hiddenChildren: number;
};

export type TreeCaps = { perDegree: number[]; perParent: number[] };

/** Ring 1: up to 60 people; ring 2: 10 per ring-1 coach, 240 in all; ring 3: 6 per ring-2 coach, 360 in all. */
export const DEFAULT_CAPS: TreeCaps = { perDegree: [1, 60, 240, 360], perParent: [60, 10, 6, 0] };

/**
 * The explorer's tree: every person within reach of the centre once, hanging from the neighbour on their
 * strongest shortest path, siblings strongest first, trimmed by the caps (the strongest links stay). The
 * same rule as reachFrom with k = 1, so a route read off this tree is the route "Your way in" shows.
 */
export function spanningTree(
  graph: Graph,
  root: string,
  opts: { maxHops?: number; caps?: TreeCaps; reach?: Reach; include?: string[] } = {},
): Map<string, TreeNode> {
  const caps = opts.caps ?? DEFAULT_CAPS;
  const reach = opts.reach?.source === root ? opts.reach : reachFrom(graph, root, { maxHops: opts.maxHops ?? MAX_HOPS, k: 1 });
  const all = new Map<string, TreeNode>();
  for (const [id, d] of reach.dist) {
    const p = reach.paths.get(id)?.[0];
    if (!p) continue;
    all.set(id, {
      id,
      degree: d,
      parent: d ? p.nodes[d - 1] : null,
      link: d ? p.links[d - 1] : null,
      strength: p.strength,
      children: [],
      hiddenChildren: 0,
    });
  }
  for (const n of all.values()) if (n.parent) all.get(n.parent)?.children.push(n.id);
  const byStrength = (a: string, b: string) => all.get(b)!.strength - all.get(a)!.strength || a.localeCompare(b);
  // Keep the strongest children of each kept parent, ring by ring, within each ring's total.
  const kept = new Map<string, TreeNode>();
  const rootNode = all.get(root);
  if (!rootNode) return kept;
  kept.set(root, rootNode);
  let frontier = [root];
  for (let d = 1; d < caps.perDegree.length && frontier.length; d++) {
    const ringCap = caps.perDegree[d];
    const perParent = caps.perParent[d - 1];
    // Round-robin over parents (strongest parent first), so one big staff can't take a whole ring.
    const queues = frontier.map((pid) => all.get(pid)!.children.slice().sort(byStrength).slice(0, perParent));
    const next: string[] = [];
    for (let i = 0; next.length < ringCap; i++) {
      let any = false;
      for (const q of queues) {
        if (i < q.length && next.length < ringCap) {
          next.push(q[i]);
          any = true;
        }
      }
      if (!any) break;
    }
    // People the caller must show (a route's target and the people on the way) stay, past the caps.
    for (const id of opts.include ?? []) {
      let cur = all.get(id);
      while (cur && cur.degree > d) cur = cur.parent ? all.get(cur.parent) : undefined;
      if (cur && cur.degree === d && !next.includes(cur.id) && frontier.includes(cur.parent ?? "")) next.push(cur.id);
    }
    const keep = new Set(next);
    for (const pid of frontier) {
      const node = all.get(pid)!;
      const shown = node.children.filter((c) => keep.has(c)).sort(byStrength);
      kept.set(pid, { ...node, children: shown, hiddenChildren: node.children.length - shown.length });
    }
    for (const id of next) kept.set(id, { ...all.get(id)!, children: all.get(id)!.children });
    frontier = next.sort(byStrength);
  }
  // The outermost kept ring: its children were never placed.
  for (const id of frontier) {
    const n = kept.get(id)!;
    kept.set(id, { ...n, children: [], hiddenChildren: n.children.length });
  }
  return kept;
}

/** An era filter: keep runs that overlap the seasons from–to (runs without years are left out). */
export function eraFilter(from: number | null, to: number | null, current: number): EdgeFilter | undefined {
  if (from === null && to === null) return undefined;
  const lo = from ?? -Infinity;
  const hi = to ?? Infinity;
  return (e) => {
    const s = e.startYear ?? e.endYear;
    const t = e.endYear ?? e.startYear;
    if (s === null || t === null) return false;
    return s <= hi && Math.min(t, current) >= lo;
  };
}

export function allFilters(...fs: (EdgeFilter | undefined)[]): EdgeFilter | undefined {
  const list = fs.filter((f): f is EdgeFilter => !!f);
  if (!list.length) return undefined;
  return (e) => list.every((f) => f(e));
}
