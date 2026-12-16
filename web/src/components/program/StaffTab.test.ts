import * as React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { PersonSummary } from "@/lib/queries/people";
import type { ProgramOrg, ProgramStaffUnit, StaffStint } from "@/lib/queries/program";

// Components compile to React.createElement (classic JSX in tests) and Link needs no router here.
(globalThis as unknown as { React: typeof React }).React = React;
vi.mock("next/link", () => ({ default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => React.createElement("a", { href, ...rest }, children) }));

/*
 * The big-staff layout of the Staff tab (§8.6) at its real limits, with a fixture instead of a real
 * program (every Division III staff we have today is under 40): 12 rows per unit, the rest behind a
 * native <details> "Show N more" (no JavaScript needed), the viewer's own row always among the first
 * 12, and the "Jump to" unit links once the staff reaches 40.
 */

const fixture = vi.hoisted(() => ({ units: [] as { unit: ProgramStaffUnit; people: PersonSummary[] }[], stints: new Map<string, StaffStint[]>() }));

vi.mock("@/lib/queries/program", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/queries/program")>()),
  getProgramStaff: async () => fixture.units,
  getStaffStints: async () => fixture.stints,
}));

const { StaffTab, UNIT_ROW_LIMIT } = await import("./StaffTab");

const org = { id: "org-big", slug: "big-state", name: "Big State University", shortName: "Big State", inRegistry: true, athleticsUrl: null } as unknown as ProgramOrg;

function person(unit: string, i: number): PersonSummary {
  const n = String(i + 1).padStart(2, "0");
  return {
    id: `${unit}-${n}`,
    slug: `${unit}-coach-${n}`,
    fullName: `${unit} Coach ${n}`,
    currentTitle: "Assistant Coach",
    roleGroup: "position_coach",
    claimed: false,
    isDemo: false,
    org: { slug: "big-state", shortName: "Big State", nickname: null, conferenceAbbr: null, level: "NCAA D-I FBS" },
  };
}

function staff(sizes: Partial<Record<ProgramStaffUnit, number>>) {
  fixture.units = (Object.entries(sizes) as [ProgramStaffUnit, number][]).map(([unit, n]) => ({ unit, people: Array.from({ length: n }, (_, i) => person(unit, i)) }));
  fixture.stints = new Map(
    fixture.units.flatMap((u) => u.people.map((p) => [p.id, [{ role: "Assistant Coach", startYear: 2022, endYear: null, isCurrent: true, yearsExplicit: true, evidence: null }] as unknown as StaffStint[]] as const)),
  );
}

async function render(viewerPersonId: string | null = null): Promise<string> {
  return renderToStaticMarkup(await StaffTab({ org, viewerPersonId }));
}

/** The markup of one unit's card, from its id to the next card. */
function unitCard(html: string, unit: string): string {
  const start = html.indexOf(`id="staff-${unit}"`);
  const next = html.indexOf('id="staff-', start + 1);
  return html.slice(start, next < 0 ? undefined : next);
}

/** Names in a stretch of markup, in order. */
const names = (html: string) => [...html.matchAll(/(\w+) Coach (\d\d)/g)].map((m) => `${m[1]}-${m[2]}`).filter((v, i, a) => a.indexOf(v) === i);

describe("StaffTab big-staff layout", () => {
  beforeEach(() => staff({}));

  it("uses the documented limit of 12 rows per unit", () => {
    expect(UNIT_ROW_LIMIT).toBe(12);
  });

  it("shows 12 rows per unit and puts the rest behind a native <details> Show N more", async () => {
    staff({ head: 1, offense: 20, defense: 12, special_teams: 3, support: 4 }); // 40 people
    const html = await render();
    const offense = unitCard(html, "offense");
    const [head, tail] = offense.split("<details");
    expect(names(head)).toHaveLength(12);
    expect(tail).toBeDefined();
    expect(tail).toContain("Show 8 more");
    expect(names(tail)).toHaveLength(8);
    // Without JavaScript the rows are in the page already: <details> opens natively, no button handler.
    expect(tail).toMatch(/^[^>]*>\s*<summary/);
    // Exactly 12 in a unit: no "Show more".
    expect(unitCard(html, "defense")).not.toContain("<details");
  });

  it("keeps the viewer's own row among the first 12 when it would sit behind Show more", async () => {
    staff({ head: 1, offense: 30, defense: 9 });
    const html = await render("offense-25");
    const [head, tail] = unitCard(html, "offense").split("<details");
    const shown = names(head);
    expect(shown).toHaveLength(12);
    expect(shown).toContain("offense-25");
    expect(shown.slice(0, 11)).toEqual(Array.from({ length: 11 }, (_, i) => `offense-${String(i + 1).padStart(2, "0")}`));
    // The row it displaced moves to the top of the hidden list; nobody is lost or listed twice.
    const hidden = names(tail);
    expect(hidden[0]).toBe("offense-12");
    expect(hidden).not.toContain("offense-25");
    expect(shown.length + hidden.length).toBe(30);
  });

  it("shows the Jump to row at 40 or more staff, with each unit's count", async () => {
    staff({ head: 1, offense: 15, defense: 15, special_teams: 4, support: 5 }); // 40
    const html = await render();
    expect(html).toContain('aria-label="Staff units"');
    expect(html).toContain("Jump to");
    for (const unit of ["head", "offense", "defense", "special_teams", "support"]) expect(html).toContain(`href="#staff-${unit}"`);
  });

  it("leaves the Jump to row out at 39 staff", async () => {
    staff({ head: 1, offense: 15, defense: 15, special_teams: 4, support: 4 }); // 39
    const html = await render();
    expect(html).not.toContain("Jump to");
    expect(html).not.toContain('aria-label="Staff units"');
  });
});

describe("partialStaff", () => {
  it("flags an FBS staff page that lists a head coach but few on-field coaches (Ohio State: 7 of 32)", async () => {
    const { partialStaff } = await import("./StaffTab");
    const ohioState = ["head_coach", ...Array(5).fill("position_coach"), "coordinator", "coordinator", ...Array(21).fill("support"), "ga_analyst", "ga_analyst", "other"];
    expect(partialStaff("NCAA D-I FBS", ohioState)).toEqual({ onField: 7 });
    expect(partialStaff("NCAA D-I FBS", ["head_coach", ...Array(10).fill("position_coach")])).toBeNull();
    expect(partialStaff("NCAA D-III", ["head_coach", "coordinator", "coordinator", "position_coach", "position_coach"])).toBeNull();
    expect(partialStaff("NCAA D-III", ["head_coach", "coordinator"])).toEqual({ onField: 1 });
    expect(partialStaff("NCAA D-III", ["coordinator"])).toBeNull(); // no head coach: the head-coach caveat covers it
  });
});
