import type { OrgSummary } from "@/lib/queries/people";
import { seasonRange } from "@/lib/format";
import { currentStint, type SportRow } from "./model";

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
  /** The sourced organization's name, for "Source says …" when the coach changed the program. */
  orgName: string | null;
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
 * Whether a coach's edits are kept to the browser that made them (lib/demo-scope.ts) rather than being
 * the coach's public profile: edits from a demo account, or from a coach whose public record is still
 * unclaimed. The one rule the edit page, the profile page and the edit actions all apply.
 */
export function editsAreDemoScoped(user: { isDemo: boolean }, person: { claimed: boolean }): boolean {
  return user.isDemo || !person.claimed;
}

/** Same first and last season (and current or not) as the sourced stint. */
export function sameYears(s: Pick<CoachStint, "startYear" | "endYear" | "isCurrent">, src: Pick<SourcedStint, "startYear" | "endYear" | "isCurrent">): boolean {
  return s.startYear === src.startYear && (s.isCurrent ? src.isCurrent : !src.isCurrent && s.endYear === src.endYear);
}

/**
 * Whether a coach stint still says exactly what its sourced stint says (same organization, title and
 * years): such a row is shown as sourced; anything else is coach-provided.
 */
export function unchangedFromSource(s: CoachStint, src: SourcedStint | undefined): src is SourcedStint {
  return !!src && s.orgId === src.orgId && s.role.trim() === src.role.trim() && sameYears(s, src);
}

/**
 * What the source says where a corrected copy differs from it, next to the coach's value:
 * "Source says 2015–2022", "Source says Linebackers Coach · 2015–2022". Null when nothing differs.
 */
export function sourceSays(s: CoachStint, src: SourcedStint): string | null {
  const parts: string[] = [];
  if (s.orgId !== src.orgId) parts.push(src.orgName ?? "another program");
  if (s.role.trim() !== src.role.trim()) parts.push(src.role.trim());
  if (!sameYears(s, src)) parts.push(seasonRange(src.startYear, src.endYear, src.isCurrent).range);
  return parts.length ? `Source says ${parts.join(" · ")}` : null;
}

/** A profile row for a coach stint. Ids are negative so they never collide with sourced (playing) rows. */
export type EditedRow = SportRow & {
  sport: string;
  /** Added or changed by the coach (labelled "Coach-provided"). */
  coachProvided: boolean;
  /** The title is the coach's own (an added stint, or a changed title), not the source's. */
  ownTitle: boolean;
  /** On a corrected copy of a sourced stint: what the source says where it differs. */
  sourceSays: string | null;
};

/**
 * The Experience rows a coach's edits show: the visible coach stints in the coach's order. An unchanged
 * copy of a sourced stint is shown as sourced. A corrected copy is coach-provided but keeps its receipt
 * (§11 rule 5): the evidence and source link, plus what the source says where it differs; its years stay
 * marked inferred while they are still the source's. An added stint is coach-provided with no source.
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
        yearsExplicit: src && sameYears(s, src) ? src.yearsExplicit : true,
        evidence: src?.evidence ?? null,
        sourceUrl: src?.sourceUrl ?? null,
        verified: same ? src.verified : false,
        org: stintOrg(s),
        coachProvided: !same,
        ownTitle: !src || s.role.trim() !== src.role.trim(),
        sourceSays: src && !same ? sourceSays(s, src) : null,
      };
    });
}

/**
 * The title the profile shows for the current role (header and Experience row) when it isn't the coach's
 * own headline: the staff directory's title, as on the sourced profile, unless the coach rewrote the
 * current role's title in Experience (then that row's title). An unchanged copy, a years-only correction
 * or a hidden current role keeps the directory's title.
 */
export function profileDirectoryTitle(coachRows: EditedRow[] | null, currentOrgId: string | null, directoryTitle: string | null): string | null {
  if (!coachRows) return directoryTitle;
  const current = currentStint(coachRows, currentOrgId);
  return current?.ownTitle ? null : directoryTitle;
}

/**
 * Whether the coach's Experience list no longer shows the role the header describes (the current role at
 * the sourced current program): hidden, moved to the past or to another organization. The header, the
 * Current program card and Same tree still follow the sources, so the edit page says so.
 */
export function currentRoleMissing(coachRows: EditedRow[] | null, currentOrgId: string | null): boolean {
  return !!coachRows && !!currentOrgId && currentStint(coachRows, currentOrgId) == null;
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
