import "server-only";
import { and, asc, eq, ilike, isNull, or, sql, desc } from "drizzle-orm";
import { db } from "@/db";
import { coachStints, organizations, profileEdits, tenures } from "@/db/schema";
import { editsAreDemoScoped, sameYears, sourceSays, stintOrg, unchangedFromSource, type CoachStint, type ProfileEdits, type SourcedStint } from "@/components/profile/edits";
import { inferredReason } from "@/components/profile/model";
import { currentDemoScope } from "@/lib/demo-scope";
import type { OrgSummary } from "./people";

/*
 * Coach-provided profile data (components/profile/edits.ts). Who sees which edits:
 * - a claimed coach's own edits (demo_scope null) are the profile, for everyone;
 * - edits made from the shared coach demo account belong to the browser that made them and show only in
 *   that browser's owner view (the demo coach is a real person whose public record stays unclaimed).
 */

const orgCols = {
  id: organizations.id,
  slug: organizations.slug,
  name: organizations.name,
  shortName: organizations.shortName,
  logoUrl: organizations.logoUrl,
  logoTile: organizations.logoTile,
  nickname: organizations.nickname,
  level: organizations.level,
  conference: organizations.conference,
  conferenceAbbr: organizations.conferenceAbbr,
  state: organizations.state,
  inRegistry: organizations.inRegistry,
  kind: organizations.kind,
};

const scopeIs = (scope: string | null) => (scope ? eq(profileEdits.demoScope, scope) : isNull(profileEdits.demoScope));
const stintScopeIs = (scope: string | null) => (scope ? eq(coachStints.demoScope, scope) : isNull(coachStints.demoScope));

/** A person's edits in one scope (null = the claimed coach's own), with every coach stint; null when there are none. */
export async function getProfileEdits(personId: string, scope: string | null): Promise<ProfileEdits | null> {
  const [row] = await db
    .select()
    .from(profileEdits)
    .where(and(eq(profileEdits.personId, personId), scopeIs(scope)))
    .limit(1);
  if (!row) return null;
  const stints = row.experienceEdited ? await getCoachStints(personId, scope) : [];
  return { about: row.about, headline: row.headline, experienceEdited: row.experienceEdited, stints, updatedAt: row.updatedAt };
}

/** Every coach stint of a person in one scope, hidden ones included, in the coach's order. */
export async function getCoachStints(personId: string, scope: string | null): Promise<CoachStint[]> {
  const rows = await db
    .select({
      id: coachStints.id,
      orgId: coachStints.orgId,
      orgName: coachStints.orgName,
      role: coachStints.role,
      roleGroup: coachStints.roleGroup,
      unit: coachStints.unit,
      sport: coachStints.sport,
      startYear: coachStints.startYear,
      endYear: coachStints.endYear,
      isCurrent: coachStints.isCurrent,
      hidden: coachStints.hidden,
      position: coachStints.position,
      fromTenureId: coachStints.fromTenureId,
      org: orgCols,
    })
    .from(coachStints)
    .leftJoin(organizations, eq(organizations.id, coachStints.orgId))
    .where(and(eq(coachStints.personId, personId), stintScopeIs(scope)))
    .orderBy(asc(coachStints.position), asc(coachStints.id));
  return rows.map((r) => ({ ...r, org: r.org?.id ? (r.org as OrgSummary) : null }));
}

/**
 * The edits a viewer sees on a profile, or null for the sourced profile. An owner whose edits are
 * browser-scoped (editsAreDemoScoped: a demo account, or a coach whose record is unclaimed) sees this
 * browser's edits; everyone sees a claimed coach's own edits. `owner` is the signed-in user when they own
 * the profile, else null.
 */
export async function getVisibleProfileEdits(person: { id: string; claimed: boolean }, owner: { isDemo: boolean } | null): Promise<ProfileEdits | null> {
  if (owner && editsAreDemoScoped(owner, person)) {
    const scope = await currentDemoScope();
    return scope ? getProfileEdits(person.id, scope) : null;
  }
  return person.claimed ? getProfileEdits(person.id, null) : null;
}

/** A person's sourced coaching stints (never playing), by id, as edits.ts compares them. */
export async function getSourcedStints(personId: string): Promise<Map<number, SourcedStint>> {
  const rows = await db
    .select({
      id: tenures.id,
      orgId: tenures.orgId,
      orgName: organizations.name,
      role: tenures.role,
      startYear: tenures.startYear,
      endYear: tenures.endYear,
      isCurrent: tenures.isCurrent,
      yearsExplicit: tenures.yearsExplicit,
      evidence: tenures.evidence,
      sourceUrl: tenures.sourceUrl,
      verified: tenures.verified,
    })
    .from(tenures)
    .leftJoin(organizations, eq(organizations.id, tenures.orgId))
    .where(and(eq(tenures.personId, personId), eq(tenures.asPlayer, false), sql`${tenures.roleGroup} <> 'player'`));
  return new Map(rows.map((r) => [r.id, r]));
}

/** One row of the edit page's Experience list: a coach stint, or a sourced stint before the first edit. */
export type EditableStint = {
  ref: { kind: "coach" | "tenure"; id: number };
  org: OrgSummary;
  /** The organization's id when it is a known organization (null for free text). */
  orgId: string | null;
  role: string;
  startYear: number | null;
  endYear: number | null;
  isCurrent: boolean;
  hidden: boolean;
  /** "source": says what the staff bio says (with its evidence); "coach": added or corrected by the coach. */
  provenance: "source" | "coach";
  /** A coach-added stint (no sourced stint behind it) can be deleted; the rest can be hidden. */
  added: boolean;
  /** False when the years are the source's and inferred (§6.2): the row dots them, with this reason. */
  yearsExplicit: boolean;
  inferredReason: string | null;
  /** The sourced stint's quote and link: on a sourced row, and on a coach's correction of one (§11 rule 5). */
  evidence: string | null;
  sourceUrl: string | null;
  /** On a corrected copy: what the source says where it differs ("Source says 2015–2022"). */
  sourceSays: string | null;
};

/** The edit page's Experience list: the coach's stints when the edits have them, else the sourced stints. */
export async function getEditableStints(personId: string, edits: ProfileEdits | null): Promise<{ edited: boolean; stints: EditableStint[] }> {
  const sourced = edits?.experienceEdited ? await getSourcedStints(personId) : new Map<number, SourcedStint>();
  if (edits?.experienceEdited) {
    return {
      edited: true,
      stints: edits.stints.map((s) => {
        const src = s.fromTenureId != null ? sourced.get(s.fromTenureId) : undefined;
        const same = unchangedFromSource(s, src);
        const yearsExplicit = src && sameYears(s, src) ? src.yearsExplicit : true;
        return {
          ref: { kind: "coach", id: s.id },
          org: stintOrg(s),
          orgId: s.orgId,
          role: s.role,
          startYear: s.startYear,
          endYear: s.endYear,
          isCurrent: s.isCurrent,
          hidden: s.hidden,
          provenance: same ? "source" : "coach",
          added: s.fromTenureId == null,
          yearsExplicit,
          inferredReason: yearsExplicit ? null : inferredReason(src?.evidence ?? null),
          evidence: src?.evidence ?? null,
          sourceUrl: src?.sourceUrl ?? null,
          sourceSays: src && !same ? sourceSays(s, src) : null,
        };
      }),
    };
  }
  const rows = await db
    .select({
      id: tenures.id,
      role: tenures.role,
      startYear: tenures.startYear,
      endYear: tenures.endYear,
      isCurrent: tenures.isCurrent,
      yearsExplicit: tenures.yearsExplicit,
      evidence: tenures.evidence,
      sourceUrl: tenures.sourceUrl,
      org: orgCols,
    })
    .from(tenures)
    .innerJoin(organizations, eq(organizations.id, tenures.orgId))
    .where(and(eq(tenures.personId, personId), eq(tenures.asPlayer, false), sql`${tenures.roleGroup} <> 'player'`))
    .orderBy(asc(tenures.sortOrder));
  return {
    edited: false,
    stints: rows.map((r) => ({
      ref: { kind: "tenure", id: r.id },
      org: r.org as OrgSummary,
      orgId: r.org.id,
      role: r.role,
      startYear: r.startYear,
      endYear: r.endYear,
      isCurrent: r.isCurrent,
      hidden: false,
      provenance: "source",
      added: false,
      yearsExplicit: r.yearsExplicit,
      inferredReason: r.yearsExplicit ? null : inferredReason(r.evidence),
      evidence: r.evidence,
      sourceUrl: r.sourceUrl,
      sourceSays: null,
    })),
  };
}

/** An organization the stint form's picker offers. */
export type OrgOption = Pick<OrgSummary, "id" | "name" | "shortName" | "level" | "conferenceAbbr" | "conference" | "state" | "inRegistry" | "logoUrl" | "logoTile">;

/** Organizations whose name or short name matches, programs with pages first. */
export async function searchOrganizations(q: string, limit = 8): Promise<OrgOption[]> {
  const text = q.trim().replace(/[%_\\]/g, "").slice(0, 80);
  if (text.length < 2) return [];
  const starts = `${text}%`;
  const anywhere = `%${text}%`;
  return db
    .select({
      id: organizations.id,
      name: organizations.name,
      shortName: organizations.shortName,
      logoUrl: organizations.logoUrl,
      logoTile: organizations.logoTile,
      level: organizations.level,
      conferenceAbbr: organizations.conferenceAbbr,
      conference: organizations.conference,
      state: organizations.state,
      inRegistry: organizations.inRegistry,
    })
    .from(organizations)
    .where(or(ilike(organizations.name, anywhere), ilike(organizations.shortName, anywhere)))
    .orderBy(
      desc(sql`(${organizations.name} ilike ${starts} or ${organizations.shortName} ilike ${starts})`),
      desc(organizations.inRegistry),
      asc(organizations.name),
    )
    .limit(limit);
}

/**
 * The one organization whose name or short name is exactly this (ignoring case and extra spaces), or null when none or
 * several are: a name typed without picking from the list still links to the program it names.
 */
export async function findOrganizationByExactName(name: string): Promise<{ id: string; name: string } | null> {
  const clean = name.trim().replace(/\s+/g, " ");
  if (clean.length < 2) return null;
  const rows = await db
    .select({ id: organizations.id, name: organizations.name })
    .from(organizations)
    .where(sql`lower(${organizations.name}) = lower(${clean}) or lower(${organizations.shortName}) = lower(${clean})`)
    .limit(2);
  return rows.length === 1 ? rows[0] : null;
}

/** An organization by id, for validating a picked organization. */
export async function getOrganizationRef(id: string): Promise<{ id: string } | null> {
  const [row] = await db.select({ id: organizations.id }).from(organizations).where(eq(organizations.id, id)).limit(1);
  return row ?? null;
}
