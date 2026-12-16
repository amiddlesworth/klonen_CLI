import type { OrgSummary } from "@/lib/queries/people";
import type { SportRow } from "./model";

/*
 * Coach-provided profile data (the owner's "Edit profile"), as the profile renders it. Pure: the queries
 * in lib/queries/profileEdits.ts load the rows, this turns them into the rows the profile model reads.
 * The sourced record (people, tenures) is never changed by an edit; these stand in for it on the page.
 */

export type RoleGroupValue = "head_coach" | "coordinator" | "position_coach" | "ga_analyst" | "support" | "other";
export type UnitValue = "offense" | "defense" | "special_teams" | "staff";

/** A coach stint as stored, with its organization (null for one typed in free text). */
export type CoachStint = {
  id: number;
  orgId: string | null;
  orgName: string | null;
  org: OrgSummary | null;
  role: string;
  roleGroup: string;
  unit: string | null;
  sport: string;
  startYear: number | null;
  endYear: number | null;
  isCurrent: boolean;
  hidden: boolean;
  position: number;
  fromTenureId: number | null;
};

/** The sourced stint a coach stint was copied from, to tell an unchanged copy from a correction. */
export type SourcedStint = {
  id: number;
  orgId: string;
  role: string;
  startYear: number | null;
  endYear: number | null;
  isCurrent: boolean;
  yearsExplicit: boolean;
  evidence: string | null;
  sourceUrl: string | null;
  verified: boolean;
};

export type ProfileEdits = {
  about: string | null;
  headline: string | null;
  experienceEdited: boolean;
  /** Every coach stint, hidden ones included, in the coach's order. */
  stints: CoachStint[];
  updatedAt: Date;
};

/**
 * The role group for a title the coach typed, in the profile's words (levelLine): head coach,
 * coordinator, graduate assistant or analyst, support staff, else position coach for a coaching title.
 */
export function roleGroupFor(title: string): RoleGroupValue {
  const t = title.toLowerCase().trim();
  if (/^head (football )?coach\b/.test(t)) return "head_coach";
  const coordinator = /coordinator|\bcoord\b/.test(t);
  if (/\b(assistant|associate|asst\.?|assoc\.?)\s+head coach\b/.test(t)) return coordinator ? "coordinator" : "position_coach";
  if (coordinator) return "coordinator";
  // A junior varsity or freshman head coach is a position on a staff, not the program's head coach.
  if (/\b(jv|junior varsity|freshman|frosh)\b[^/]*head coach/.test(t)) return "position_coach";
  if (/\bhead (football )?coach\b/.test(t)) return "head_coach";
  if (/graduate assistant|\bga\b|analyst|quality control|intern/.test(t)) return "ga_analyst";
  if (/strength|conditioning|director|operations|video|equipment|recruiting|trainer|manager/.test(t)) return "support";
  if (/coach/.test(t)) return "position_coach";
  return "other";
}

/** The unit a title names, or null. */
export function unitFor(title: string): UnitValue | null {
  const t = title.toLowerCase();
  if (/special teams/.test(t)) return "special_teams";
  if (/defens|linebacker|defensive back|secondary|cornerback|safet|defensive line/.test(t)) return "defense";
  if (/offens|quarterback|running back|wide receiver|offensive line|tight end|receivers/.test(t)) return "offense";
  return null;
}

/** A free-text organization as the profile's org model reads it: no page, grouped by its name. */
export function freeTextOrg(name: string): OrgSummary {
  const clean = name.trim().replace(/\s+/g, " ");
  return {
    id: `text:${clean.toLowerCase()}`,
    slug: "",
    name: clean,
    shortName: clean,
    nickname: null,
    level: null,
    conference: null,
    conferenceAbbr: null,
    state: null,
    inRegistry: false,
    kind: "other",
  };
}

/** The organization a stint shows. */
export function stintOrg(s: Pick<CoachStint, "org" | "orgName">): OrgSummary {
  return s.org ?? freeTextOrg(s.orgName ?? "Organization");
}

/**
 * Whether a coach stint still says exactly what its sourced stint says (same organization, title and
 * years): such a row keeps its Source disclosure; anything else is coach-provided.
 */
export function unchangedFromSource(s: CoachStint, src: SourcedStint | undefined): src is SourcedStint {
  return (
    !!src &&
    s.orgId === src.orgId &&
    s.role.trim() === src.role.trim() &&
    s.startYear === src.startYear &&
    (s.isCurrent ? src.isCurrent : !src.isCurrent && s.endYear === src.endYear)
  );
}

/** A profile row for a coach stint. Ids are negative so they never collide with sourced (playing) rows. */
export type EditedRow = SportRow & { sport: string; coachProvided: boolean };

/**
 * The Experience rows a coach's edits show: the visible coach stints in the coach's order. An unchanged
 * copy of a sourced stint keeps its evidence and source; a corrected or added one is coach-provided
 * (no evidence, no source, years as the coach gave them).
 */
export function editedRows(stints: CoachStint[], sourced: Map<number, SourcedStint>): EditedRow[] {
  return [...stints]
    .filter((s) => !s.hidden)
    .sort((a, b) => a.position - b.position || a.id - b.id)
    .map((s) => {
      const src = s.fromTenureId != null ? sourced.get(s.fromTenureId) : undefined;
      const same = unchangedFromSource(s, src);
      return {
        id: -s.id,
        role: s.role,
        roleGroup: s.roleGroup,
        unit: s.unit,
        sport: s.sport,
        startYear: s.startYear,
        endYear: s.isCurrent ? null : s.endYear,
        isCurrent: s.isCurrent,
        asPlayer: false,
        yearsExplicit: same ? src.yearsExplicit : true,
        evidence: same ? src.evidence : null,
        sourceUrl: same ? src.sourceUrl : null,
        verified: same ? src.verified : false,
        org: stintOrg(s),
        coachProvided: !same,
      };
    });
}

/** "Edited by Justin" for the Experience card's footer. */
export function editedByNote(firstName: string): string {
  return `Edited by ${firstName}`;
}

/** Seasons a coach may choose: the current season back to 1950, newest first. */
export function seasonOptions(current: number): number[] {
  const out: number[] = [];
  for (let y = current; y >= 1950; y--) out.push(y);
  return out;
}
