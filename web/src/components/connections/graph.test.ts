import { describe, expect, it } from "vitest";
import { buildGraph, eraFilter, hopStrength, reachFrom, spanningTree, type RawEdge } from "./graph";

const NOW = 2026;
const under = (head: string, staff: string, org: string, s: number | null, e: number | null): RawEdge => ({
  kind: "worked_under",
  mentorId: head,
  menteeId: staff,
  orgId: org,
  startYear: s,
  endYear: e,
});
const along = (a: string, b: string, org: string, s: number | null, e: number | null): RawEdge => ({
  kind: "worked_alongside",
  mentorId: a,
  menteeId: b,
  orgId: org,
  startYear: s,
  endYear: e,
});

describe("hopStrength", () => {
  it("rewards length, recency and a head coach relationship", () => {
    const long = hopStrength(along("a", "b", "x", 2018, 2026), NOW);
    const short = hopStrength(along("a", "b", "x", 2026, 2026), NOW);
    const old = hopStrength(along("a", "b", "x", 1990, 1995), NOW);
    const head = hopStrength(under("a", "b", "x", 2018, 2026), NOW);
    expect(long).toBeGreaterThan(short);
    expect(long).toBeGreaterThan(old);
    expect(head).toBeGreaterThan(long);
    expect(head).toBeLessThanOrEqual(1);
    expect(hopStrength(along("a", "b", "x", null, null), NOW)).toBeGreaterThanOrEqual(0.35);
  });
});

describe("reachFrom", () => {
  // you — ian (head coach at pac) — kit (ian's assistant earlier) — target (kit's head coach elsewhere)
  //     \— amy (alongside at pac, short) — target2
  const edges = [
    under("ian", "you", "pac", 2024, 2026),
    under("ian", "kit", "pac", 2018, 2019),
    under("tgt", "kit", "xu", 2010, 2014),
    along("amy", "you", "pac", 2025, 2025),
    along("amy", "tgt", "yu", 2000, 2001),
    along("you", "zed", "pac", 2026, 2026),
  ];
  const g = buildGraph(edges, NOW);

  it("walks edges both ways and finds degrees", () => {
    const r = reachFrom(g, "you");
    expect(r.dist.get("ian")).toBe(1);
    expect(r.dist.get("kit")).toBe(2);
    expect(r.dist.get("tgt")).toBe(2);
    expect(r.dist.has("nobody")).toBe(false);
  });

  it("keeps shortest paths only, strongest first, through different first people", () => {
    const r = reachFrom(g, "you");
    const paths = r.paths.get("tgt")!;
    expect(paths.every((p) => p.nodes.length === 3)).toBe(true);
    expect(paths[0].nodes).toEqual(["you", "amy", "tgt"]);
    expect(paths[0].links[0].edges[0].orgId).toBe("pac");
    expect(paths[0].links[1].edges[0].orgId).toBe("yu");
  });

  it("stops at three hops", () => {
    const chain = buildGraph(
      [along("a", "b", "o", 2020, 2020), along("b", "c", "o", 2020, 2020), along("c", "d", "o", 2020, 2020), along("d", "e", "o", 2020, 2020)],
      NOW,
    );
    const r = reachFrom(chain, "a");
    expect(r.dist.get("d")).toBe(3);
    expect(r.dist.has("e")).toBe(false);
  });

  it("prefers the stronger of two equal-length paths", () => {
    const two = buildGraph(
      [along("s", "weak", "o", 1990, 1990), along("weak", "t", "o", 1990, 1990), under("s", "strong", "p", 2015, 2026), under("strong", "t", "q", 2016, 2026)],
      NOW,
    );
    expect(reachFrom(two, "s").paths.get("t")![0].nodes[1]).toBe("strong");
  });
});

describe("eraFilter", () => {
  it("keeps runs that overlap the seasons and drops runs without years", () => {
    const f = eraFilter(2010, 2015, NOW)!;
    expect(f(along("a", "b", "o", 2014, 2018))).toBe(true);
    expect(f(along("a", "b", "o", 2016, 2018))).toBe(false);
    expect(f(along("a", "b", "o", null, null))).toBe(false);
    expect(eraFilter(null, null, NOW)).toBeUndefined();
  });
});

describe("spanningTree", () => {
  it("places everyone once under their strongest neighbour and applies caps", () => {
    const edges: RawEdge[] = [];
    for (let i = 0; i < 10; i++) edges.push(along("root", `p${i}`, "o", 2020, 2020 + (i % 3)));
    for (let i = 0; i < 10; i++) edges.push(along("p0", `q${i}`, "o2", 2010, 2012));
    edges.push(along("p1", "q0", "o3", 2025, 2026));
    const t = spanningTree(buildGraph(edges, NOW), "root", { caps: { perDegree: [1, 5, 4, 0], perParent: [5, 4, 0, 0] } });
    const ring1 = [...t.values()].filter((n) => n.degree === 1);
    expect(ring1).toHaveLength(5);
    expect(t.get("root")!.hiddenChildren).toBe(5);
    const q0 = t.get("q0");
    if (q0) expect(t.get(q0.parent!)).toBeTruthy();
    for (const n of t.values()) if (n.parent) expect(t.get(n.parent)!.children).toContain(n.id);
  });

  it("keeps included people and their chain past the caps", () => {
    const edges: RawEdge[] = [];
    for (let i = 0; i < 10; i++) edges.push(along("root", `p${i}`, "o", 2020, 2020));
    edges.push(along("p9", "far", "o2", 1980, 1980));
    const t = spanningTree(buildGraph(edges, NOW), "root", { caps: { perDegree: [1, 3, 3, 0], perParent: [3, 3, 0, 0] }, include: ["far"] });
    expect(t.get("far")?.parent).toBe("p9");
    expect(t.get("root")!.children).toContain("p9");
  });
});

describe("played for", () => {
  const played = (head: string, player: string, org: string, s: number, e: number): RawEdge => ({
    kind: "played_for",
    mentorId: head,
    menteeId: player,
    orgId: org,
    startYear: s,
    endYear: e,
  });
  it("is a link between a staff overlap and a head coach relationship in strength", () => {
    const p = hopStrength(played("h", "p", "x", 2012, 2015), NOW);
    expect(p).toBeGreaterThan(hopStrength(along("a", "b", "x", 2012, 2015), NOW));
    expect(p).toBeLessThan(hopStrength(under("a", "b", "x", 2012, 2015), NOW));
  });
  it("reaches the head coach a coach played for", () => {
    const g = buildGraph([played("h", "me", "gf", 2012, 2015), under("h", "x", "plu", 2020, 2024)], NOW);
    const r = reachFrom(g, "me");
    expect(r.dist.get("h")).toBe(1);
    expect(r.dist.get("x")).toBe(2);
  });
});
