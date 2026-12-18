import { describe, expect, it } from "vitest";
import { fullParts, yearsDisplay, yearsInWords, type RunBounds } from "@/components/tree/years";
import { hopRelation, hopSentence, pathHeading, stepsWords, whereWhen } from "./copy";
import { buildGraph, reachFrom, type EdgeKind, type RawEdge } from "./graph";
import { farReach, introPaths, nearestRoute } from "./intro";
import type { HopView, PersonView, RouteView } from "./types";

const NOW = 2026;
const edge = (kind: EdgeKind, mentor: string, mentee: string, org: string, s: number | null, e: number | null): RawEdge => ({
  kind,
  mentorId: mentor,
  menteeId: mentee,
  orgId: org,
  startYear: s,
  endYear: e,
});
const under = (head: string, staff: string, org: string, s: number, e: number) => edge("worked_under", head, staff, org, s, e);
const along = (a: string, b: string, org: string, s: number, e: number) => edge("worked_alongside", a, b, org, s, e);

describe("introPaths", () => {
  // you — ian (your head coach) — ad (ian's AD when ian was hired)
  // you — amy (brief overlap long ago) — ad
  // you — ad directly (one season together in the same athletics department)
  // you — kit — lee — ad (a 3-step route)
  const edges = [
    under("ian", "you", "pac", 2019, 2026),
    edge("hired_by", "ad", "ian", "slu", 2015, 2015),
    along("amy", "you", "old", 2001, 2001),
    along("amy", "ad", "old", 2001, 2001),
    edge("admin_alongside", "ad", "you", "wsu", 2012, 2012),
    along("you", "kit", "pac", 2024, 2026),
    under("lee", "kit", "zed", 2020, 2023),
    under("ad", "lee", "slu", 2018, 2022),
  ];
  const g = buildGraph(edges, NOW);
  const reach = reachFrom(g, "you");

  it("puts a direct link first, then 2-step routes, then 3-step routes", () => {
    const paths = introPaths(g, reach, "ad", { max: 5 });
    const lengths = paths.map((p) => p.links.length);
    expect(lengths).toEqual([...lengths].sort((a, b) => a - b));
    expect(paths[0].nodes).toEqual(["you", "ad"]);
    expect(paths.some((p) => p.links.length === 3)).toBe(true);
    expect(paths.every((p) => p.links.length <= 3)).toBe(true);
  });

  it("prefers a long, recent head-coach link over a brief old overlap at the same length", () => {
    const two = introPaths(g, reach, "ad", { max: 5 }).filter((p) => p.links.length === 2);
    expect(two.map((p) => p.nodes[1])).toEqual(["ian", "amy"]);
    expect(two[0].strength).toBeGreaterThan(two[1].strength);
  });

  it("keeps at most `max` routes and goes through different first people first", () => {
    const three = introPaths(g, reach, "ad");
    expect(three).toHaveLength(3);
    expect(new Set(three.map((p) => p.nodes[1])).size).toBe(3);
    expect(three.map((p) => p.links.length)).toEqual([1, 2, 2]);
  });

  it("links every step with a real overlap and never revisits a person", () => {
    for (const p of introPaths(g, reach, "ad", { max: 10 })) {
      expect(new Set(p.nodes).size).toBe(p.nodes.length);
      p.links.forEach((l, i) => expect(g.adj.get(p.nodes[i])?.get(p.nodes[i + 1])).toBe(l));
    }
  });

  it("returns nothing for the viewer or someone out of reach", () => {
    expect(introPaths(g, reach, "you")).toEqual([]);
    expect(introPaths(g, reach, "nobody")).toEqual([]);
  });
});

describe("nearestRoute", () => {
  /** A chain of overlaps: you — a — b — … */
  const line = (ids: string[]) => buildGraph(ids.slice(1).map((id, i) => along(ids[i], id, "o", 2020, 2021)), NOW);
  // f is six steps away.
  const chain = line(["you", "a", "b", "c", "d", "e", "f"]);
  const reach = reachFrom(chain, "you");

  it("finds the shortest route beyond three steps, up to six", () => {
    expect(introPaths(chain, reach, "e")).toEqual([]);
    const far = farReach(chain, "you");
    expect(nearestRoute(far, "e")?.nodes).toEqual(["you", "a", "b", "c", "d", "e"]);
    expect(nearestRoute(far, "f")?.links).toHaveLength(6);
    expect(nearestRoute(far, "you")).toBeNull();
  });

  it("gives up past six steps", () => {
    const longer = line(["you", "a", "b", "c", "d", "e", "f", "g"]);
    expect(nearestRoute(farReach(longer, "you"), "g")).toBeNull();
  });

  it("picks the stronger of two equally short routes", () => {
    const g = buildGraph(
      [
        along("you", "a", "o", 2020, 2021),
        along("a", "b", "o", 2020, 2021),
        along("b", "c", "o", 2020, 2021),
        along("c", "t", "o", 1990, 1990),
        under("x", "you", "p", 2018, 2026),
        under("x", "y", "p", 2018, 2026),
        under("y", "z", "q", 2018, 2026),
        under("t", "z", "q", 2018, 2026),
      ],
      NOW,
    );
    const r = nearestRoute(farReach(g, "you"), "t");
    expect(r?.nodes).toEqual(["you", "x", "y", "z", "t"]);
  });
});

// ---------------------------------------------------------------------------------------------------
// Overlap wording

const person = (id: string, name: string): PersonView => ({
  id,
  slug: id,
  name,
  firstName: name.split(" ")[0],
  title: null,
  roleGroup: null,
  org: null,
  claimed: false,
});
const yearsOf = (y: RunBounds) => ({ kind: yearsDisplay(y), parts: fullParts(y), label: yearsInWords(y), reasons: [] });
const hop = (kind: EdgeKind, headId: string | null, y: RunBounds, moreRuns = 0): HopView => ({
  org: { id: "slu", slug: "southeastern-louisiana", shortName: "SE Louisiana", name: "Southeastern Louisiana", inRegistry: true },
  kind,
  headId,
  years: yearsOf(y),
  moreRuns,
});
const run = (startYear: number | null, endYear: number | null, ongoing = false): RunBounds => ({
  ongoing,
  startYear,
  endYear,
  startInferred: false,
  endInferred: false,
});

const you = person("you", "Justin Leatherman");
const ian = person("ian", "Ian Falconer");
const jay = person("jay", "Jay Artigues");
const kit = person("kit", "Kit Taura");

describe("overlap wording", () => {
  it("names where and when, with the season count", () => {
    expect(whereWhen(hop("worked_alongside", null, run(2018, 2020)))).toBe("Southeastern Louisiana, 2018–2020, 3 seasons");
    expect(whereWhen(hop("worked_alongside", null, run(2024, null, true)))).toMatch(/^Southeastern Louisiana, 2024–Present, \d+ seasons?$/);
    expect(whereWhen(hop("worked_alongside", null, run(null, null)))).toBe("Southeastern Louisiana, years not in source");
  });

  it("says who was head coach or AD, by first name, never with pronouns", () => {
    expect(hopRelation(hop("worked_under", "ian", run(2019, 2026)), you, ian, "you")).toBe("Ian was head coach");
    expect(hopRelation(hop("worked_under", "you", run(2019, 2026)), you, kit, "you")).toBe("you were head coach");
    expect(hopRelation(hop("hired_by", "jay", run(2015, 2015)), ian, jay, "you")).toBe("Jay was AD when Ian was hired");
    expect(hopRelation(hop("admin_alongside", "jay", run(2012, 2014)), you, jay, "you")).toBe("Jay was in athletics administration");
    expect(hopRelation(hop("played_for", "ian", run(2010, 2013)), you, ian, "you")).toBe("you played for Ian");
    expect(hopRelation(hop("worked_alongside", null, run(2010, 2013)), ian, kit, "you")).toBe("same staff");
    for (const k of ["worked_under", "hired_by", "admin_alongside", "played_for"] as EdgeKind[]) {
      expect(hopRelation(hop(k, "jay", run(2010, 2011)), ian, jay, "you")).not.toMatch(/\b(he|she|his|her|him)\b/i);
    }
  });

  it("reads a whole link as one sentence for screen readers", () => {
    expect(hopSentence(hop("worked_under", "ian", run(2019, 2021), 1), you, ian, "you")).toBe(
      "You and Ian Falconer: Southeastern Louisiana, 2019–2021, 3 seasons, Ian was head coach, and 1 more overlap",
    );
    expect(hopSentence(hop("hired_by", "jay", run(2015, 2015)), ian, jay, "you")).toBe(
      "Ian Falconer and Jay Artigues: Southeastern Louisiana, 2015, 1 season, Jay was AD when Ian was hired",
    );
  });

  it("heads each route by its length and the people in between", () => {
    const route = (people: PersonView[]): RouteView => ({ people, hops: people.slice(1).map(() => hop("worked_alongside", null, run(2020, 2021))), strength: 1 });
    expect(pathHeading(route([you, jay]))).toBe("Direct, no introduction needed");
    expect(pathHeading(route([you, ian, jay]))).toBe("2 steps, through Ian Falconer");
    expect(pathHeading(route([you, ian, kit, jay]))).toBe("3 steps, through Ian Falconer and Kit Taura");
    expect(stepsWords(route([you, ian, kit, ian, kit, jay]))).toBe("5 steps");
  });
});
