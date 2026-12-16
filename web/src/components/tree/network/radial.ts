/*
 * Degree-ring layout for the network explorer. Pure and deterministic (no physics): the same nodes and
 * the same expanded set always give the same picture, so it runs on the client after every expand.
 *
 *   centre (the coach) · ring 1: 1st degree · ring 2: 2nd degree · ring 3: 3rd degree
 *
 * Ring 1 is always drawn: worked under at the top, worked alongside on the sides, coached under at the
 * bottom. Ring 2 and ring 3 people are drawn under the person they hang from when that person is
 * expanded, inside that person's sector, so a branch opens in place. Every drawn person gets a slice of
 * angle at least as wide as its circle needs at its ring's radius (and as wide as its drawn children need);
 * the rings grow until the slices fit in a full turn, and the spare angle is shared out in proportion.
 *
 * Names run along the radius (outward), so neighbours never overlap however many there are. An expanded
 * person's links to its children start at the end of its name, so the name sits on the branch.
 */
import type { NetNode, NetSide } from "./types";

/** Circle radius by degree (centre, 1st, 2nd, 3rd). */
export const NODE_R = [26, 16, 12, 10] as const;
/** Minimum distance between neighbouring centres along a ring, by degree. */
const ARC = [0, 38, 28, 24] as const;
const LABEL_GAP = 6;
const RING_PAD = 22;
const MIN_R1 = 132;

export type Pt = { x: number; y: number };

export type PlacedNetNode = {
  id: string;
  degree: number;
  angle: number;
  radius: number;
  x: number;
  y: number;
  r: number;
  /** Where the name starts (outside the circle, along the radius) and how it is turned. */
  label: { x: number; y: number; rotate: number; anchor: "start" | "end" | "middle" };
  /** End of the name, along the radius: an expanded person's links start here. */
  labelEnd: Pt;
  expanded: boolean;
};

export type PlacedNetEdge = { from: string; to: string; d: string; mid: Pt };

export type NetLayout = {
  nodes: Map<string, PlacedNetNode>;
  edges: PlacedNetEdge[];
  rings: [number, number, number];
  /** Angle (radians) of the widest empty gap on each ring, for its "1st" / "2nd" / "3rd" label. */
  ringLabelAngle: [number, number, number];
  box: { minX: number; minY: number; maxX: number; maxY: number };
};

/** Ring 1 in display order, clockwise from the top: worked under, alongside (right), coached under, alongside (left). */
export function ringOneOrder(center: NetNode, byId: Map<string, NetNode>): string[] {
  const kids = center.children.map((id) => byId.get(id)).filter((n): n is NetNode => !!n);
  const of = (s: NetSide) => kids.filter((n) => (n.side ?? "side") === s).map((n) => n.id);
  const up = of("up");
  const side = of("side");
  const down = of("down");
  const right = side.slice(0, Math.ceil(side.length / 2));
  const left = side.slice(Math.ceil(side.length / 2));
  return [...up, ...right, ...down, ...left.reverse()];
}

export function visibleIds(center: string, byId: Map<string, NetNode>, expanded: Set<string>): string[] {
  const out: string[] = [];
  const walk = (id: string) => {
    out.push(id);
    const n = byId.get(id);
    if (!n) return;
    if (id === center || expanded.has(id)) for (const c of n.children) if (byId.has(c)) walk(c);
  };
  walk(center);
  return out;
}

function bezier(a: Pt, b: Pt, c: Pt, d: Pt, t: number): Pt {
  const u = 1 - t;
  const w = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t];
  return { x: w[0] * a.x + w[1] * b.x + w[2] * c.x + w[3] * d.x, y: w[0] * a.y + w[1] * b.y + w[2] * c.y + w[3] * d.y };
}

const polar = (angle: number, radius: number): Pt => ({ x: Math.cos(angle) * radius, y: Math.sin(angle) * radius });

export function layoutNetwork(centerId: string, byId: Map<string, NetNode>, expanded: Set<string>, labelWidth: (id: string) => number): NetLayout {
  const center = byId.get(centerId)!;
  const ring1 = ringOneOrder(center, byId);
  const kids = (id: string): string[] => (expanded.has(id) ? (byId.get(id)?.children ?? []).filter((c) => byId.has(c)) : []);
  const visible = new Set<string>([centerId]);
  const markVisible = (id: string) => {
    visible.add(id);
    for (const c of kids(id)) markVisible(c);
  };
  for (const id of ring1) markVisible(id);

  const labelMax = [0, 0, 0, 0];
  for (const id of visible) {
    const d = byId.get(id)!.degree;
    labelMax[d] = Math.max(labelMax[d], labelWidth(id));
  }
  const radiiFor = (r1: number): [number, number, number] => {
    const r2 = r1 + NODE_R[1] + LABEL_GAP + Math.max(64, labelMax[1]) + RING_PAD + NODE_R[2];
    const r3 = r2 + NODE_R[2] + LABEL_GAP + Math.max(64, labelMax[2]) + RING_PAD + NODE_R[3];
    return [r1, r2, r3];
  };
  const needFor = (rings: [number, number, number]) => {
    const need = new Map<string, number>();
    const walk = (id: string): number => {
      const d = byId.get(id)!.degree;
      const own = ARC[d] / rings[d - 1];
      const sum = kids(id).reduce((s, c) => s + walk(c), 0);
      const v = Math.max(own, sum);
      need.set(id, v);
      return v;
    };
    const total = ring1.reduce((s, id) => s + walk(id), 0);
    return { need, total };
  };

  let r1 = Math.max(MIN_R1, NODE_R[0] + 60);
  let rings = radiiFor(r1);
  let { need, total } = needFor(rings);
  for (let i = 0; i < 400 && total > Math.PI * 2; i++) {
    r1 += 12;
    rings = radiiFor(r1);
    ({ need, total } = needFor(rings));
  }

  const nodes = new Map<string, PlacedNetNode>();
  const place = (id: string, a0: number, a1: number) => {
    const n = byId.get(id)!;
    const angle = (a0 + a1) / 2;
    const radius = rings[n.degree - 1];
    const r = NODE_R[n.degree];
    const p = polar(angle, radius);
    const right = Math.cos(angle) >= -1e-9;
    const lp = polar(angle, radius + r + LABEL_GAP);
    const w = labelWidth(id);
    nodes.set(id, {
      id,
      degree: n.degree,
      angle,
      radius,
      x: p.x,
      y: p.y,
      r,
      label: { x: lp.x, y: lp.y, rotate: ((right ? angle : angle + Math.PI) * 180) / Math.PI, anchor: right ? "start" : "end" },
      labelEnd: polar(angle, radius + r + LABEL_GAP + w + 6),
      expanded: expanded.has(id) && kids(id).length > 0,
    });
    const children = kids(id);
    if (!children.length) return;
    const sum = children.reduce((s, c) => s + need.get(c)!, 0);
    // Children share the parent's slice in proportion to their needs, centred on the parent.
    const span = Math.min(a1 - a0, Math.max(sum, 0));
    let a = angle - span / 2;
    for (const c of children) {
      const w2 = (need.get(c)! / sum) * span;
      place(c, a, a + w2);
      a += w2;
    }
  };

  // Ring 1 shares the full turn; spare angle in proportion to each slice. The "up" group is centred on 12 o'clock.
  const scale = (Math.PI * 2) / Math.max(total, 1e-9);
  const slices = ring1.map((id) => need.get(id)! * scale);
  const up = ring1.filter((id) => byId.get(id)!.side === "up");
  const upSpan = up.reduce((s, id) => s + need.get(id)! * scale, 0);
  let a = -Math.PI / 2 - (up.length ? upSpan / 2 : slices[0] / 2);
  ring1.forEach((id, i) => {
    place(id, a, a + slices[i]);
    a += slices[i];
  });

  // The centre.
  nodes.set(centerId, {
    id: centerId,
    degree: 0,
    angle: Math.PI / 2,
    radius: 0,
    x: 0,
    y: 0,
    r: NODE_R[0],
    label: { x: 0, y: NODE_R[0] + 16, rotate: 0, anchor: "middle" },
    labelEnd: { x: 0, y: 0 },
    expanded: true,
  });

  const edges: PlacedNetEdge[] = [];
  for (const id of visible) {
    if (id === centerId) continue;
    const n = byId.get(id)!;
    const parent = n.parent ? nodes.get(n.parent) : null;
    const child = nodes.get(id)!;
    if (!parent) continue;
    const sp = parent.degree === 0 ? polar(child.angle, parent.r) : parent.labelEnd;
    const ep = polar(child.angle, child.radius - child.r);
    const rs = Math.hypot(sp.x, sp.y);
    const re = child.radius - child.r;
    const mid = (rs + re) / 2;
    const c1 = parent.degree === 0 ? polar(child.angle, mid) : polar(parent.angle, mid);
    const c2 = polar(child.angle, mid);
    const f = (v: number) => Math.round(v * 10) / 10;
    edges.push({
      from: parent.id,
      to: id,
      d: `M${f(sp.x)} ${f(sp.y)}C${f(c1.x)} ${f(c1.y)} ${f(c2.x)} ${f(c2.y)} ${f(ep.x)} ${f(ep.y)}`,
      // Label point on the curve: the middle, or further out on links from the centre (clear of its name).
      mid: bezier(sp, c1, c2, ep, parent.degree === 0 ? 0.74 : 0.66),
    });
  }

  // Ring labels go in each ring's widest gap.
  const gapAngle = (d: number): number => {
    const angles = [...nodes.values()]
      .filter((p) => p.degree === d)
      .map((p) => ((p.angle % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI))
      .sort((x, y) => x - y);
    if (!angles.length) return -Math.PI / 4;
    let best = { gap: -1, at: 0 };
    for (let i = 0; i < angles.length; i++) {
      const cur = angles[i];
      const next = i + 1 < angles.length ? angles[i + 1] : angles[0] + 2 * Math.PI;
      if (next - cur > best.gap) best = { gap: next - cur, at: (cur + next) / 2 };
    }
    return best.at;
  };

  let minX = -NODE_R[0] - 40;
  let maxX = NODE_R[0] + 40;
  let minY = -NODE_R[0] - 8;
  let maxY = NODE_R[0] + 28;
  for (const p of nodes.values()) {
    const pts = [
      { x: p.x - p.r, y: p.y - p.r },
      { x: p.x + p.r, y: p.y + p.r },
      p.degree ? polar(p.angle, p.radius + p.r + LABEL_GAP + labelWidth(p.id) + 4) : { x: 0, y: 0 },
    ];
    for (const q of pts) {
      minX = Math.min(minX, q.x);
      maxX = Math.max(maxX, q.x);
      minY = Math.min(minY, q.y);
      maxY = Math.max(maxY, q.y);
    }
  }
  return { nodes, edges, rings, ringLabelAngle: [gapAngle(1), gapAngle(2), gapAngle(3)], box: { minX, minY, maxX, maxY } };
}

/** Neighbours for arrow keys: the previous and next drawn person on the same ring, by angle. */
export function ringNeighbour(layout: NetLayout, id: string, dir: 1 | -1): string | null {
  const me = layout.nodes.get(id);
  if (!me || me.degree === 0) return null;
  const ring = [...layout.nodes.values()].filter((p) => p.degree === me.degree).sort((a, b) => a.angle - b.angle);
  if (ring.length < 2) return null;
  const i = ring.findIndex((p) => p.id === id);
  return ring[(i + dir + ring.length) % ring.length].id;
}

/** The route from the centre to a person, centre first. */
export function chainTo(byId: Map<string, NetNode>, id: string): string[] {
  const out: string[] = [];
  let cur = byId.get(id);
  while (cur) {
    out.unshift(cur.id);
    cur = cur.parent ? byId.get(cur.parent) : undefined;
  }
  return out;
}
