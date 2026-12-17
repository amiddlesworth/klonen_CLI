import { describe, expect, it } from "vitest";
import { toPayrollRows, type SalaryObservation } from "./payroll-rows";

const obs = (o: Partial<SalaryObservation>): SalaryObservation => ({
  source_id: "id-transparent",
  program_id: "ncaa-295",
  name: "Someone Else",
  title: "Assistant Football Coach",
  year: 2026,
  year_basis: "fiscal",
  pay: 60_008,
  pay_type: "budgeted_salary",
  football: true,
  source_url: "https://example.org/payroll",
  ...o,
});

const tenure = (personId: string, title = "Assistant Football Coach", year = 2026) => ({
  personId,
  orgId: "ncaa-295",
  sources: [{ type: "public_salary_record", sourceId: "id-transparent", year, title }],
});

describe("toPayrollRows", () => {
  it("keeps football rows at a known program, without names", () => {
    const { rows } = toPayrollRows(
      [obs({}), obs({ football: false }), obs({ program_id: null }), obs({ pay: null }), obs({ title: null })],
      [],
      [],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toEqual({
      orgId: "ncaa-295",
      title: "Assistant Football Coach",
      year: 2026,
      yearBasis: "fiscal",
      pay: 60_008,
      payType: "budgeted_salary",
      sourceId: "id-transparent",
      sourceUrl: "https://example.org/payroll",
      personId: null,
    });
    expect(JSON.stringify(rows)).not.toContain("Someone");
  });

  it("ties a row to the coach resolve.py matched, only when the payroll name carries the last name", () => {
    const people = [
      { id: "p-a", lastName: "Dennison", fullName: "Court Dennison" },
      { id: "p-b", lastName: "Roberts", fullName: "Avery Roberts" },
    ];
    const { rows, linked } = toPayrollRows(
      [obs({ name: "Courtney M. Dennison", pay: 120_016 }), obs({ name: "Avery A. Roberts" }), obs({ name: "Lance M. Dunbar", pay: 55_016 })],
      [tenure("p-a"), tenure("p-b")],
      people,
    );
    expect(rows.map((r) => r.personId)).toEqual(["p-a", "p-b", null]);
    expect(linked).toBe(2);
  });

  it("leaves a row unlinked when the stint source is for another year or title", () => {
    const { rows } = toPayrollRows([obs({ name: "Avery Roberts", year: 2025 })], [tenure("p-b", "Assistant Football Coach", 2026)], [
      { id: "p-b", lastName: "Roberts", fullName: "Avery Roberts" },
    ]);
    expect(rows[0].personId).toBeNull();
  });
});
