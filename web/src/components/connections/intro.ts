/*
 * Introduction paths to one person (the hiring manager on job and program pages). Pure, unit-tested
 * (intro.test.ts), built on the connection graph (graph.ts) and the viewer's cached reach.
 *
 * - introPaths: up to `max` routes of at most three steps, strongest first: a direct link beats any
 *   2-step route, which beats any 3-step route; among routes of one length the stronger wins (hop strength
 *   weighs longer, more recent overlaps and head-coach / "AD when hired" links over brief overlaps). Unlike
 *   reachFrom, a route need not be a shortest one: a coach linked to the AD directly also sees the best
 *   2-step introductions. Routes go through different first people where possible (the person you'd ask).
 * - nearestRoute: when nothing reaches the person within three steps, the shortest (then strongest) route
 *   there is, up to six steps, so the card can say how far away they are and through whom instead of a
 *   bare "no path". It reads a wide reach (farReach) computed once per viewer and cached by the caller.
 */
import { MAX_HOPS, reachFrom, type Graph, type PairLink, type Path, type Reach } from "./graph";

/** The link between two neighbours, or null. */
function linkOf(graph: Graph, a: string, b: string): PairLink | null {
  return graph.adj.get(a)?.get(b) ?? null;
}

/** Shorter first, then stronger, then a stable order. */
export function pathOrder(a: Path, b: Path): number {
  return a.links.length - b.links.length || b.strength - a.strength || a.nodes.join().localeCompare(b.nodes.join());
}

/**
 * Up to `max` routes from the reach's source to `target`, each at most `maxHops` steps (default three),
 * strongest first (see the file note). Every route ends with a real link into the target: the best known
 * route to one of the target's neighbours, then that neighbour's link to the target.
 */
export function introPaths(graph: Graph, reach: Reach, target: string, opts: { max?: number; maxHops?: number } = {}): Path[] {
  const max = opts.max ?? 3;
  const maxHops = opts.maxHops ?? MAX_HOPS;
  const source = reach.source;
  if (target === source) return [];
  const cands: Path[] = [];
  const seen = new Set<string>();
  for (const [n, last] of graph.adj.get(target) ?? []) {
    const d = reach.dist.get(n);
    if (d === undefined || d + 1 > maxHops) continue;
    for (const p of reach.paths.get(n) ?? []) {
      if (p.nodes.includes(target)) continue;
      const nodes = [...p.nodes, target];
      const key = nodes.join(">");
      if (seen.has(key)) continue;
      seen.add(key);
      // The link read from the walker's side, as reachFrom stores it.
      const link = linkOf(graph, n, target) ?? last;
      cands.push({ nodes, links: [...p.links, link], strength: p.strength * link.strength });
    }
  }
  cands.sort(pathOrder);
  // Different first people where possible (the direct link's "first person" is the target itself).
  const out: Path[] = [];
  const firsts = new Set<string>();
  for (const p of cands) {
    if (out.length >= max) break;
    if (firsts.has(p.nodes[1])) continue;
    firsts.add(p.nodes[1]);
    out.push(p);
  }
  for (const p of cands) {
    if (out.length >= max) break;
    if (!out.includes(p)) out.push(p);
  }
  return out.sort(pathOrder);
}

/** How far "nearest" looks past the three-step network. */
export const NEAREST_HOPS = 6;

/** The viewer's wide reach for nearestRoute: everyone within six steps, one strongest shortest route each. */
export function farReach(graph: Graph, source: string): Reach {
  return reachFrom(graph, source, { maxHops: NEAREST_HOPS, k: 1 });
}

/**
 * The shortest (then strongest) route to `target` from a wide reach (farReach), for someone beyond three
 * steps: up to six. Null when the target is the source or further than that.
 */
export function nearestRoute(far: Reach, target: string): Path | null {
  if (target === far.source) return null;
  return far.paths.get(target)?.[0] ?? null;
}
