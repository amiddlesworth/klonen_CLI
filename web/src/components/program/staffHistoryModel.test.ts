import { describe, expect, it } from "vitest";
import { CURRENT_SEASON } from "@/lib/brand";
import type { PersonSummary } from "@/lib/queries/people";
import { buildStaffHistory, cellsFor, lastName, spansFor, type HistoryPersonInput, type HistoryStint } from "./staffHistoryModel";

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
      input({ person: person("a", "Ann Able"), stints: [stint({ isCurrent: true })], onStaff: true }),
      input({ person: person("b", "Bo Bell"), stints: [stint({})] }),
    ]);
    expect(h.groups[0].rows[0].spans[0]).toMatchObject({ start: CURRENT_SEASON, end: CURRENT_SEASON, undated: true });
    expect(h.undatedPast.map((p) => p.id)).toEqual(["b"]);
    expect(h.hasUndated).toBe(true);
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
    expect(lastName("Joe Smith Jr.")).toBe("Smith");
  });
});
