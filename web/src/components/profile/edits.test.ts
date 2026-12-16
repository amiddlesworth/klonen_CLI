import { describe, expect, it } from "vitest";
import {
  currentRoleMissing,
  editedRows,
  editsAreDemoScoped,
  freeTextOrg,
  profileDirectoryTitle,
  roleGroupFor,
  unitFor,
  unchangedFromSource,
  type CoachStint,
  type SourcedStint,
} from "./edits";
import { buildLedger } from "./model";

const org = { ...freeTextOrg("x"), id: "ncaa-1", slug: "pacific", name: "Pacific University (Oregon)", shortName: "Pacific (OR)", inRegistry: true };

const stint = (over: Partial<CoachStint> = {}): CoachStint => ({
  id: 1,
  orgId: "ncaa-1",
  orgName: null,
  org,
  role: "Defensive Backs Coach",
  roleGroup: "position_coach",
  unit: "defense",
  sport: "football",
  startYear: 2023,
  endYear: null,
  isCurrent: true,
  hidden: false,
  position: 10,
  fromTenureId: 7,
  ...over,
});

const source: SourcedStint = {
  id: 7,
  orgId: "ncaa-1",
  orgName: "Pacific University (Oregon)",
  role: "Defensive Backs Coach",
  startYear: 2023,
  endYear: null,
  isCurrent: true,
  yearsExplicit: false,
  evidence: "joined the staff in 2023",
  sourceUrl: "https://example.edu/bio",
  verified: false,
};

describe("roleGroupFor", () => {
  it("reads the title the way the profile's level line does", () => {
    expect(roleGroupFor("Head Football Coach")).toBe("head_coach");
    expect(roleGroupFor("Defensive Coordinator / JV Head Coach")).toBe("coordinator");
    expect(roleGroupFor("JV Head Coach")).toBe("position_coach");
    expect(roleGroupFor("Assistant Head Coach / Linebackers")).toBe("position_coach");
    expect(roleGroupFor("Graduate Assistant")).toBe("ga_analyst");
    expect(roleGroupFor("Director of Football Operations")).toBe("support");
    expect(roleGroupFor("Linebackers Coach")).toBe("position_coach");
  });
  it("finds the unit", () => {
    expect(unitFor("Special Teams Coordinator / Safeties")).toBe("special_teams");
    expect(unitFor("Quarterbacks Coach")).toBe("offense");
    expect(unitFor("Linebackers Coach")).toBe("defense");
    expect(unitFor("Head Coach")).toBeNull();
  });
});

describe("editedRows", () => {
  it("keeps the source on an unchanged copy and marks a correction coach-provided", () => {
    const sourced = new Map([[7, source]]);
    expect(unchangedFromSource(stint(), source)).toBe(true);
    const [same] = editedRows([stint()], sourced);
    expect(same.coachProvided).toBe(false);
    expect(same.evidence).toBe(source.evidence);
    expect(same.yearsExplicit).toBe(false);

    const [changed] = editedRows([stint({ startYear: 2022 })], sourced);
    expect(changed.coachProvided).toBe(true);
    expect(changed.yearsExplicit).toBe(true);
    expect(changed.ownTitle).toBe(false);
  });

  it("keeps the receipt on a correction: the quote, the link and what the source says", () => {
    const sourced = new Map([[7, { ...source, isCurrent: false, startYear: 2015, endYear: 2022 }]]);
    const [years] = editedRows([stint({ isCurrent: false, startYear: 2016, endYear: 2022 })], sourced);
    expect(years.evidence).toBe(source.evidence);
    expect(years.sourceUrl).toBe(source.sourceUrl);
    expect(years.sourceSays).toBe("Source says 2015–2022");
    expect(years.verified).toBe(false);

    const [title] = editedRows([stint({ role: "Safeties Coach", isCurrent: false, startYear: 2015, endYear: 2022 })], sourced);
    expect(title.sourceSays).toBe("Source says Defensive Backs Coach");
    expect(title.ownTitle).toBe(true);
    // The years are still the source's, so they stay marked inferred.
    expect(title.yearsExplicit).toBe(false);
  });

  it("keeps the staff directory's title unless the coach rewrote the current role's title", () => {
    const sourced = new Map([[7, source]]);
    const dir = "Special Teams Coordinator / Defensive Backs Coach";
    // An edit elsewhere (another stint hidden) leaves the current role an unchanged copy.
    const other = stint({ id: 9, fromTenureId: null, orgId: null, org: null, orgName: "Sample Academy", isCurrent: false, startYear: 2010, endYear: 2011, hidden: true });
    expect(profileDirectoryTitle(editedRows([stint(), other], sourced), "ncaa-1", dir)).toBe(dir);
    // A years-only correction keeps it too.
    expect(profileDirectoryTitle(editedRows([stint({ startYear: 2022 })], sourced), "ncaa-1", dir)).toBe(dir);
    // A rewritten title is shown as written.
    expect(profileDirectoryTitle(editedRows([stint({ role: "Safeties Coach" })], sourced), "ncaa-1", dir)).toBeNull();
    expect(profileDirectoryTitle(null, "ncaa-1", dir)).toBe(dir);
  });

  it("notices when the list no longer shows the header's current role", () => {
    const sourced = new Map([[7, source]]);
    expect(currentRoleMissing(editedRows([stint()], sourced), "ncaa-1")).toBe(false);
    expect(currentRoleMissing(editedRows([stint({ hidden: true })], sourced), "ncaa-1")).toBe(true);
    expect(currentRoleMissing(editedRows([stint({ isCurrent: false, endYear: 2024 })], sourced), "ncaa-1")).toBe(true);
    expect(currentRoleMissing(null, "ncaa-1")).toBe(false);
  });

  it("leaves hidden stints out, follows the coach's order and never reuses a sourced id", () => {
    const rows = editedRows(
      [
        stint({ id: 3, position: 30, fromTenureId: null, role: "Linebackers Coach", orgId: null, org: null, orgName: "Sample Academy", startYear: 2013, endYear: 2014, isCurrent: false }),
        stint({ id: 2, position: 20, hidden: true }),
        stint({ id: 1, position: 10 }),
      ],
      new Map([[7, source]]),
    );
    expect(rows.map((r) => r.id)).toEqual([-1, -3]);
    expect(rows[1].org.name).toBe("Sample Academy");
    expect(rows[1].org.inRegistry).toBe(false);
    expect(rows[1].coachProvided).toBe(true);
  });

  it("groups free-text organizations by name in the ledger", () => {
    const rows = editedRows(
      [
        stint({ id: 1, orgId: null, org: null, orgName: "Sample Academy", fromTenureId: null, role: "Head Coach", isCurrent: false, startYear: 2015, endYear: 2016 }),
        stint({ id: 2, orgId: null, org: null, orgName: "sample  academy", fromTenureId: null, role: "Linebackers Coach", isCurrent: false, startYear: 2013, endYear: 2014, position: 20 }),
      ],
      new Map(),
    );
    const ledger = buildLedger(rows);
    expect(ledger).toHaveLength(1);
    expect(ledger[0].roleCount).toBe(2);
  });
});

describe("editsAreDemoScoped", () => {
  it("scopes edits from a demo account or an unclaimed record to the browser", () => {
    expect(editsAreDemoScoped({ isDemo: true }, { claimed: true })).toBe(true);
    expect(editsAreDemoScoped({ isDemo: false }, { claimed: false })).toBe(true);
    expect(editsAreDemoScoped({ isDemo: false }, { claimed: true })).toBe(false);
  });
});
