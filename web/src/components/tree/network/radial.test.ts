import { describe, expect, it } from "vitest";
import { chainTo, layoutNetwork, ringNeighbour } from "./radial";
import type { NetNode, NetSide } from "./types";
import { networkHref, readNetworkOptions } from "./url";

function node(id: string, degree: 0 | 1 | 2 | 3, parent: string | null, children: string[] = [], side: NetSide | null = null): NetNode {
  return { id, slug: id, name: id, first: id, title: null, org: null, roleGroup: null, degree, parent, hop: null, side, children, hidden: 0, strength: 1 };
}

function sample(ring1 = 12, per = 6) {
  const nodes: NetNode[] = [];
  const kids: string[] = [];
  for (let i = 0; i < ring1; i++) {
    const id = `a${i}`;
    kids.push(id);
    const c: string[] = [];
    for (let j = 0; j < per; j++) {
      c.push(`${id}-b${j}`);
      nodes.push(node(`${id}-b${j}`, 2, id));
    }
    nodes.push(node(id, 1, "root", c, i === 0 ? "up" : i % 3 === 0 ? "down" : "side"));
  }
  nodes.push(node("root", 0, null, kids));
  return new Map(nodes.map((n) => [n.id, n]));
}

const width = () => 80;

describe("layoutNetwork", () => {
  it("is deterministic and draws only open branches", () => {
    const byId = sample();
    const a = layoutNetwork("root", byId, new Set(["a1"]), width);
    const b = layoutNetwork("root", byId, new Set(["a1"]), width);
    expect([...a.nodes.values()]).toEqual([...b.nodes.values()]);
    expect(a.nodes.has("a1-b0")).toBe(true);
    expect(a.nodes.has("a2-b0")).toBe(false);
    expect(a.edges).toHaveLength(12 + 6);
  });

  it("keeps neighbours on a ring at least a node apart and children inside their parent's reach", () => {
    const byId = sample(40, 8);
    const open = new Set(["a0", "a5", "a6"]);
    const l = layoutNetwork("root", byId, open, width);
    for (const d of [1, 2]) {
      const ring = [...l.nodes.values()].filter((p) => p.degree === d).sort((x, y) => x.angle - y.angle);
      for (let i = 1; i < ring.length; i++) {
        const gap = Math.hypot(ring[i].x - ring[i - 1].x, ring[i].y - ring[i - 1].y);
        expect(gap).toBeGreaterThanOrEqual(2 * ring[i].r - 0.5);
      }
    }
    expect(l.rings[0]).toBeLessThan(l.rings[1]);
    expect(l.rings[1]).toBeLessThan(l.rings[2]);
  });

  it("puts the people the coach worked under at the top", () => {
    const l = layoutNetwork("root", sample(), new Set(), width);
    const up = l.nodes.get("a0")!;
    expect(up.y).toBeLessThan(0);
    expect(Math.abs(up.x)).toBeLessThan(Math.abs(up.y));
  });

  it("moves along a ring and finds a route back to the centre", () => {
    const byId = sample(4, 2);
    const l = layoutNetwork("root", byId, new Set(), width);
    const next = ringNeighbour(l, "a0", 1);
    expect(next).not.toBe("a0");
    expect(chainTo(byId, "a2-b1")).toEqual(["root", "a2", "a2-b1"]);
  });
});

describe("network URL options", () => {
  it("reads and writes filters and path targets safely", () => {
    const o = readNetworkOptions({ view: "network", from: "2020", to: "2010", school: "george-fox", path: "school:george-fox" });
    expect(o).toEqual({ from: 2010, to: 2020, school: "george-fox", path: "school:george-fox" });
    expect(readNetworkOptions({ from: "abc", school: "../x", path: "evil:x" })).toEqual({ from: null, to: null, school: null, path: null });
    expect(networkHref("ian-falconer", { path: "coach:kit-taura" })).toBe("/in/ian-falconer/tree?view=network&path=coach%3Akit-taura");
  });
});

describe("names", () => {
  it("are horizontal and outside each circle, and the kept names never overlap", async () => {
    const { labelBox, labelSideAt, placeLabels, overlaps } = await import("./radial");
    expect(labelSideAt(0)).toBe("right");
    expect(labelSideAt(Math.PI)).toBe("left");
    expect(labelSideAt(-Math.PI / 2)).toBe("top");
    expect(labelSideAt(Math.PI / 2)).toBe("bottom");
    const byId = sample(30, 8);
    const l = layoutNetwork("root", byId, new Set(["a0", "a7", "a15"]), width);
    for (const p of l.nodes.values()) {
      const b = labelBox(p, 80, 1);
      // Outside the circle.
      expect(overlaps(b, { x0: p.x - p.r + 1, y0: p.y - p.r + 1, x1: p.x + p.r - 1, y1: p.y + p.r - 1 })).toBe(false);
    }
    for (const scale of [1, 1.6, 3]) {
      const { labels } = placeLabels(l, [...l.nodes.keys()], width, scale, new Set(["root"]));
      const list = [...labels.values()];
      for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) expect(overlaps(list[i], list[j])).toBe(false);
      // At full size most first-ring names fit.
      if (scale === 1) expect([...labels.keys()].filter((id) => byId.get(id)!.degree === 1).length).toBeGreaterThanOrEqual(25);
    }
  });
});
