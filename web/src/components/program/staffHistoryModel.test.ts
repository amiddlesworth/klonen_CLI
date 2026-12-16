import { describe, expect, it } from "vitest";
import { CURRENT_SEASON } from "@/lib/brand";
import type { PersonSummary } from "@/lib/queries/people";
import { buildStaffHistory, cellsFor, isProgression, lastName, spansFor, type HistoryPersonInput, type HistoryStint } from "./staffHistoryModel";

const person = (id: string, fullName: string): PersonSummary => ({ id, slug: id, fullName, currentTitle: null, roleGroup: null, claimed: false, isDemo: false, org: null });
const stint = (s: Partial<HistoryStint>): HistoryStint => ({ role: "Linebackers", roleGroup: "position_coach", startYear: null, endYear: null, isCurrent: false, yearsExplicit: true, evidence: null, ...s });
const input = (p: Partial<HistoryPersonInput> & { person: PersonSummary; stints: HistoryStint[] }): HistoryPersonInput => ({ now: null, onStaff: false, next: null, ...p });

describe("staff history model", () => {
  it("keeps the highest role per season and splits runs at gaps", () => {
    const cells = cellsFor([
      stint({ startYear: 2015, endYear: 2016 }),
      stint({ role: "Defensive Coordinator", roleGroup: "coordinator", startYear: 2016, endYear: 2017 }),
      stint({ startYear: 2020, endYear: 2020, yearsExplicit: false }),
    ]);
    expect(cells.map((c) => [c.year, c.level])).toEqual([
      [2015, "pos"],
      [2016, "coord"],
      [2017, "coord"],
      [2020, "pos"],
    ]);
    const spans = spansFor(cells, false);
    expect(spans.map((s) => [s.start, s.end])).toEqual([
      [2015, 2017],
      [2020, 2020],
    ]);
    expect(spans[0].label).toBe("Linebackers (2015), then Defensive Coordinator (2016–2017), 2015–2017, 3 seasons");
    expect(spans[1].inferred).toBe(true);
  });

  it("draws an undated current role as this season only and never places an undated past stint", () => {
    const h = buildStaffHistory([
      input({ person: person("a", "Ann Able"), stints: [stint({ isCurrent: true }), stint({ startYear: 2019, endYear: 2020 })], onStaff: true }),
      input({ person: person("b", "Bo Bell"), stints: [stint({})] }),
    ]);
    expect(h.groups[0].rows[0].spans[1]).toMatchObject({ start: CURRENT_SEASON, end: CURRENT_SEASON, undated: true });
    expect(h.undatedPast.map((p) => p.id)).toEqual(["b"]);
    expect(h.hasUndated).toBe(true);
    expect(h.chartHasUndated).toBe(true);
  });

  it("lists current staff known only by an undated role in one line, not as chart rows", () => {
    const h = buildStaffHistory([
      input({ person: person("a", "Ann Able"), stints: [stint({ isCurrent: true })], onStaff: true }),
      input({ person: person("c", "Cy Cole"), stints: [stint({ startYear: 2020, endYear: 2021 })] }),
    ]);
    expect(h.undatedNow.map((p) => p.id)).toEqual(["a"]);
    expect(h.groups.flatMap((g) => g.rows).map((r) => r.person.id)).toEqual(["c"]);
    expect(h.people).toBe(2);
    expect(h.chartHasUndated).toBe(false);
    expect(h.seasons[0].entries.map((e) => e.person.id)).toEqual(["a"]);
  });

  it("keeps a start-year-only past stint open: no departure, only a later stop", () => {
    const h = buildStaffHistory([
      input({
        person: person("d", "Ron Dee"),
        stints: [stint({ role: "Offensive Coordinator", roleGroup: "coordinator", startYear: 2012 })],
        next: { slug: "cwru", shortName: "Case Western", name: "Case Western Reserve University", startYear: 2014 },
      }),
      input({ person: person("e", "Eve Eck"), stints: [stint({ startYear: 2013 })] }),
    ]);
    const dee = h.groups.find((g) => g.group === "coord")!.rows[0];
    expect(dee.spans[0]).toMatchObject({ start: 2012, end: 2012, openEnd: true });
    expect(dee.spans[0].label).toBe("Offensive Coordinator, from 2012, end year not in source");
    expect(dee.went).toMatchObject({ openEnd: true, next: { slug: "cwru" } });
    expect(h.hasOpenEnd).toBe(true);
  });

  it("does not claim the top title for every season of a progression listed as one stint", () => {
    expect(isProgression("Graduate Assistant / Quarterbacks and Receivers Coach / Offensive Coordinator")).toBe(true);
    expect(isProgression("Offensive Coordinator / Quarterbacks Coach")).toBe(false);
    expect(isProgression("Student Assistant Coach (defensive quality control / defensive line)")).toBe(false);
    const h = buildStaffHistory([
      input({
        person: person("g", "Greg Gee"),
        stints: [stint({ role: "Graduate Assistant / Head Coach", roleGroup: "head_coach", startYear: 1988, endYear: 2000 })],
      }),
    ]);
    const row = h.groups[0].rows[0];
    expect(row.spans[0].segments).toEqual([expect.objectContaining({ mixed: true, start: 1988, end: 2000 })]);
    expect(row.spans[0].label).toContain("not split by season");
    expect(h.eras).toEqual([]);
    expect(h.headsFrom).toBeNull();
    expect(h.hasMixed).toBe(true);
  });

  it("builds head-coach eras, where-they-went and the season list", () => {
    const h = buildStaffHistory([
      input({ person: person("h", "Pat Ruley"), stints: [stint({ role: "Head Coach", roleGroup: "head_coach", startYear: 2024, isCurrent: true })], onStaff: true }),
      input({
        person: person("x", "Joe Smith Jr."),
        stints: [stint({ startYear: 2017, endYear: 2021 })],
        next: { slug: "albany", shortName: "Albany", name: "University at Albany", startYear: 2022 },
        now: { slug: "albany", shortName: "Albany", name: "University at Albany" },
      }),
    ]);
    expect(h.eras).toEqual([expect.objectContaining({ shortName: "Ruley", start: 2024, end: CURRENT_SEASON, isCurrent: true })]);
    const assistant = h.groups.find((g) => g.group === "pos")!.rows[0];
    expect(assistant.went?.next?.slug).toBe("albany");
    expect(h.groups.find((g) => g.group === "head")!.rows[0].went).toBeNull();
    expect(h.seasons[0].year).toBe(CURRENT_SEASON);
    expect(h.from).toBe(Math.min(2017, CURRENT_SEASON - 14));
    expect(h.windowStart).toBe(Math.max(h.from, CURRENT_SEASON - 14));
    expect(h.headsFrom).toBe(2024);
    expect(lastName("Joe Smith Jr.")).toBe("Smith");
  });
});
