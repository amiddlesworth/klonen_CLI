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
 * Names are horizontal and sit outside each circle: to the right on the right of the rings, to the left
 * on the left, above at the top and below at the bottom (alternating two rows there, so neighbours can sit
 * closer). Each person's slice is as wide as their name needs at that angle, so names on a ring don't
 * collide; where they still would (a crowded ring, or a small zoom), placeLabels() keeps the more
 * important name and leaves the other for hover, focus or a closer zoom. Links start at the circles and
 * run under the names, which carry a halo in the canvas colour.
 */
import type { NetNode, NetSide } from "./types";

/** Circle radius by degree (centre, 1st, 2nd, 3rd). */
export const NODE_R = [26, 16, 12, 10] as const;
/** Minimum distance between neighbouring centres along a ring, by degree. */
const ARC = [0, 38, 28, 24] as const;
const LABEL_GAP = 6;
/** A name's line box (12px text) and the gap between it and its circle, in screen pixels. */
export const LABEL_H = 16;
const LABEL_OFF = 4;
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
  /** Which side of the circle the (horizontal) name sits on, and its row (top and bottom names alternate two rows). */
  side: LabelSide;
  row: 0 | 1;
  expanded: boolean;
};

export type LabelSide = "right" | "left" | "top" | "bottom" | "below";

/** A link: its path, and its curve's points (to place the where-and-when pill along it). */
export type PlacedNetEdge = { from: string; to: string; d: string; curve: [Pt, Pt, Pt, Pt] };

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

/** The side a name sits on at an angle: right and left of the rings, else above (top) or below. */
export function labelSideAt(angle: number): LabelSide {
  const c = Math.cos(angle);
  if (c >= 0.38) return "right";
  if (c <= -0.38) return "left";
  return Math.sin(angle) < 0 ? "top" : "bottom";
}

/**
 * How far along its ring a person at this angle needs from the next, for horizontal names of width `w` not
 * to touch: names side by side need the width (half of it where names alternate two rows), names one above
 * the other need a line. Whichever the angle allows first.
 */
function arcForLabel(angle: number, w: number): number {
  const c = Math.abs(Math.cos(angle));
  const s = Math.abs(Math.sin(angle));
  const rows = labelSideAt(angle) === "top" || labelSideAt(angle) === "bottom" ? 2 : 1;
  const across = s > 1e-3 ? (w + 8) / rows / s : Infinity;
  const stacked = c > 1e-3 ? (LABEL_H + 4) / c : Infinity;
  return Math.min(across, stacked);
}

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
  // Rings sit a name's width apart (names on the left and right of the rings run outward).
  const radiiFor = (r1: number): [number, number, number] => {
    const r2 = r1 + NODE_R[1] + LABEL_GAP + Math.max(64, labelMax[1]) + RING_PAD + NODE_R[2];
    const r3 = r2 + NODE_R[2] + LABEL_GAP + Math.max(64, labelMax[2]) + RING_PAD + NODE_R[3];
    return [r1, r2, r3];
  };
  const needFor = (rings: [number, number, number], angles: Map<string, number> | null) => {
    const need = new Map<string, number>();
    const walk = (id: string): number => {
      const d = byId.get(id)!.degree;
      const a = angles?.get(id);
      const arc = Math.max(ARC[d], a === undefined ? 0 : arcForLabel(a, labelWidth(id)));
      const own = arc / rings[d - 1];
      const sum = kids(id).reduce((s, c) => s + walk(c), 0);
      const v = Math.max(own, sum);
      need.set(id, v);
      return v;
    };
    const total = ring1.reduce((s, id) => s + walk(id), 0);
    return { need, total };
  };

  const solve = (angles: Map<string, number> | null) => {
    let r1 = Math.max(MIN_R1, NODE_R[0] + 60);
    let rings = radiiFor(r1);
    let { need, total } = needFor(rings, angles);
    for (let i = 0; i < 600 && total > Math.PI * 2; i++) {
      r1 += 12;
      rings = radiiFor(r1);
      ({ need, total } = needFor(rings, angles));
    }
    return { rings, need, total };
  };

  /** Angles of every drawn person for a set of needs (the slices share a full turn). */
  const anglesFor = (need: Map<string, number>, total: number) => {
    const out = new Map<string, [number, number]>();
    const place = (id: string, a0: number, a1: number) => {
      out.set(id, [a0, a1]);
      const children = kids(id);
      if (!children.length) return;
      const angle = (a0 + a1) / 2;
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
    let a = -Math.PI / 2 - (up.length ? upSpan / 2 : (slices[0] ?? 0) / 2);
    ring1.forEach((id, i) => {
      place(id, a, a + slices[i]);
      a += slices[i];
    });
    return out;
  };

  // Names need more room near the top and bottom, so the slices depend on where people land: settle in a
  // few rounds (the angles barely move after the second).
  let sol = solve(null);
  let slices = anglesFor(sol.need, sol.total);
  for (let round = 0; round < 3; round++) {
    const mid = new Map([...slices].map(([id, [a0, a1]]) => [id, (a0 + a1) / 2]));
    sol = solve(mid);
    slices = anglesFor(sol.need, sol.total);
  }
  const { rings } = sol;

  const nodes = new Map<string, PlacedNetNode>();
  const rowCount = new Map<number, number>();
  // Ring order (clockwise) decides the alternating rows at the top and bottom.
  const ordered = [...slices].sort((x, y) => x[1][0] + x[1][1] - (y[1][0] + y[1][1]));
  for (const [id, [a0, a1]] of ordered) {
    const n = byId.get(id)!;
    const angle = (a0 + a1) / 2;
    const radius = rings[n.degree - 1];
    const p = polar(angle, radius);
    const side = labelSideAt(angle);
    let row: 0 | 1 = 0;
    if (side === "top" || side === "bottom") {
      const k = rowCount.get(n.degree) ?? 0;
      row = (k % 2) as 0 | 1;
      rowCount.set(n.degree, k + 1);
    } else rowCount.set(n.degree, 0);
    nodes.set(id, {
      id,
      degree: n.degree,
      angle,
      radius,
      x: p.x,
      y: p.y,
      r: NODE_R[n.degree],
      side,
      row,
      expanded: expanded.has(id) && kids(id).length > 0,
    });
  }

  // The centre.
  nodes.set(centerId, {
    id: centerId,
    degree: 0,
    angle: Math.PI / 2,
    radius: 0,
    x: 0,
    y: 0,
    r: NODE_R[0],
    side: "below",
    row: 0,
    expanded: true,
  });

  const edges: PlacedNetEdge[] = [];
  for (const id of visible) {
    if (id === centerId) continue;
    const n = byId.get(id)!;
    const parent = n.parent ? nodes.get(n.parent) : null;
    const child = nodes.get(id)!;
    if (!parent) continue;
    const sp = parent.degree === 0 ? polar(child.angle, parent.r) : polar(parent.angle, parent.radius + parent.r);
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
      curve: [sp, c1, c2, ep],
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
    const box = labelBox(p, labelWidth(p.id), 1);
    minX = Math.min(minX, p.x - p.r, box.x0);
    maxX = Math.max(maxX, p.x + p.r, box.x1);
    minY = Math.min(minY, p.y - p.r, box.y0);
    maxY = Math.max(maxY, p.y + p.r, box.y1);
  }
  return { nodes, edges, rings, ringLabelAngle: [gapAngle(1), gapAngle(2), gapAngle(3)], box: { minX, minY, maxX, maxY } };
}

export type Rect = { x0: number; y0: number; x1: number; y1: number };

/** Where a name goes: the text's anchor point and alignment, and its box (world units). */
export type LabelBox = Rect & { x: number; y: number; anchor: "start" | "end" | "middle" };

/**
 * A person's name box: `w` is the name's width in screen pixels and `scale` world units per screen pixel
 * (names stay 12px on screen below full zoom). Horizontal, just outside the circle on its side.
 */
export function labelBox(p: Pick<PlacedNetNode, "x" | "y" | "r" | "side" | "row">, w: number, scale: number): LabelBox {
  const W = w * scale;
  const H = LABEL_H * scale;
  const g = LABEL_OFF * scale;
  switch (p.side) {
    case "right": {
      const x0 = p.x + p.r + g;
      return { x: x0, y: p.y, anchor: "start", x0, y0: p.y - H / 2, x1: x0 + W, y1: p.y + H / 2 };
    }
    case "left": {
      const x1 = p.x - p.r - g;
      return { x: x1, y: p.y, anchor: "end", x0: x1 - W, y0: p.y - H / 2, x1, y1: p.y + H / 2 };
    }
    case "top": {
      const y1 = p.y - p.r - g - p.row * (H + 3 * scale);
      return { x: p.x, y: y1 - H / 2, anchor: "middle", x0: p.x - W / 2, y0: y1 - H, x1: p.x + W / 2, y1 };
    }
    default: {
      const y0 = p.y + p.r + g + (p.side === "bottom" ? p.row * (H + 3 * scale) : 0);
      return { x: p.x, y: y0 + H / 2, anchor: "middle", x0: p.x - W / 2, y0, x1: p.x + W / 2, y1: y0 + H };
    }
  }
}

export const overlaps = (a: Rect, b: Rect, pad = 0) => a.x0 < b.x1 + pad && b.x0 < a.x1 + pad && a.y0 < b.y1 + pad && b.y0 < a.y1 + pad;

const circleRect = (p: Pick<PlacedNetNode, "x" | "y" | "r">): Rect => ({ x0: p.x - p.r, y0: p.y - p.r, x1: p.x + p.r, y1: p.y + p.r });

/** A grid of rectangles for quick overlap checks. */
class RectGrid {
  private cells = new Map<string, Rect[]>();
  constructor(private size: number) {}
  private keys(r: Rect): string[] {
    const out: string[] = [];
    for (let i = Math.floor(r.x0 / this.size); i <= Math.floor(r.x1 / this.size); i++)
      for (let j = Math.floor(r.y0 / this.size); j <= Math.floor(r.y1 / this.size); j++) out.push(`${i},${j}`);
    return out;
  }
  add(r: Rect) {
    for (const k of this.keys(r)) {
      const list = this.cells.get(k);
      if (list) list.push(r);
      else this.cells.set(k, [r]);
    }
  }
  hits(r: Rect, pad = 0, except?: Rect): boolean {
    for (const k of this.keys(r)) for (const o of this.cells.get(k) ?? []) if (o !== except && overlaps(r, o, pad)) return true;
    return false;
  }
  area(r: Rect, except?: Rect): number {
    let a = 0;
    const seen = new Set<Rect>();
    for (const k of this.keys(r))
      for (const o of this.cells.get(k) ?? []) {
        if (o === except || seen.has(o) || !overlaps(r, o)) continue;
        seen.add(o);
        a += (Math.min(r.x1, o.x1) - Math.max(r.x0, o.x0)) * (Math.min(r.y1, o.y1) - Math.max(r.y0, o.y0));
      }
    return a;
  }
}

/**
 * Which names to draw at a zoom: in priority order, a name is kept when it touches no kept name and no
 * other person's circle. `forced` names (the centre, the route, the person in focus) are always kept.
 * Returns each kept name's box, plus the boxes of every circle (for placing link labels).
 */
export function placeLabels(
  layout: NetLayout,
  order: string[],
  widthOf: (id: string) => number,
  scale: number,
  forced: Set<string>,
): { labels: Map<string, LabelBox>; grid: { hits: (r: Rect) => boolean; area: (r: Rect) => number; add: (r: Rect) => void } } {
  const grid = new RectGrid(Math.max(24, 120 * scale));
  const circles = new Map<string, Rect>();
  for (const p of layout.nodes.values()) {
    const r = circleRect(p);
    circles.set(p.id, r);
    grid.add(r);
  }
  const labels = new Map<string, LabelBox>();
  const pad = 1 * scale;
  const ids = [...order.filter((id) => forced.has(id)), ...order.filter((id) => !forced.has(id))];
  for (const id of ids) {
    const p = layout.nodes.get(id);
    if (!p) continue;
    const box = labelBox(p, widthOf(id), scale);
    if (!forced.has(id) && grid.hits(box, pad, circles.get(id))) continue;
    labels.set(id, box);
    grid.add(box);
  }
  return { labels, grid: { hits: (r) => grid.hits(r, pad), area: (r) => grid.area(r), add: (r) => grid.add(r) } };
}

/** A point on a cubic Bézier curve. */
export function onCurve(c: [Pt, Pt, Pt, Pt], t: number): Pt {
  return bezier(c[0], c[1], c[2], c[3], t);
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
