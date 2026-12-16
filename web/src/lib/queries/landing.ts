import "server-only";
import { cache } from "react";
import { asc, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { jobs, organizations, people, tenures, treeEdges } from "@/db/schema";
import { EXAMPLE_PROFILE_SLUG } from "@/lib/brand";
import { seasonsCovered } from "@/lib/format";
import { memoize } from "@/lib/memo";
import { coveredLevels } from "./levels";
import { conferenceKey } from "./orgs";

/* Queries for the signed-out landing page (DESIGN.md §8.10). */

export type LandingStats = {
  /** Programs with at least one real coach on staff (the search page's "196 of the 244"). */
  programs: number;
  /** All football programs in the registry, at every covered level. */
  registryPrograms: number;
  /** The college levels the registry covers, in COLLEGE_LEVELS order ("NCAA D-III"), for levelsPhrase(). */
  levels: string[];
  /**
   * Real (non-demo) people: coaches plus a few football staff (operations, equipment), so the
   * landing labels it "Coaches and staff". Same definition as the search page's sourced count.
   */
  coaches: number;
  /**
   * Of `coaches`, those whose sourced coaching stints span two or more programs. Many records list
   * only the current job, so the employer pitch says how many go deeper.
   */
  multiProgram: number;
  /** Open jobs that are not sample listings (seeded or posted through the demo). */
  realOpenJobs: number;
  /**
   * Distinct pairs of real people joined by a derived tree edge. tree_edges holds one row per pair,
   * program, overlap and kind, so a pair that overlapped at two programs, or both worked under and
   * alongside each other, is still one connection.
   */
  connections: number;
};

/** Dataset-wide proof points for the landing band (DESIGN.md §8.10), in one round trip. */
export async function getLandingStats(): Promise<LandingStats> {
  const [r, levels] = await Promise.all([
    db.execute<Omit<LandingStats, "levels">>(sql`SELECT
    (SELECT count(DISTINCT current_org_id) FROM ${people} WHERE is_demo = false)::int AS "programs",
    (SELECT count(*) FROM ${organizations} WHERE in_registry = true)::int AS "registryPrograms",
    (SELECT count(*) FROM ${people} WHERE is_demo = false)::int AS "coaches",
    (SELECT count(*) FROM (
      SELECT t.person_id
      FROM ${tenures} t
      JOIN ${people} p ON p.id = t.person_id
      WHERE p.is_demo = false AND t.as_player = false
      GROUP BY t.person_id
      HAVING count(DISTINCT t.org_id) > 1
    ) multi)::int AS "multiProgram",
    (SELECT count(*) FROM ${jobs} WHERE status = 'open' AND is_demo = false AND source <> 'sample')::int AS "realOpenJobs",
    (SELECT count(*) FROM (
      SELECT DISTINCT least(e.mentor_id, e.mentee_id), greatest(e.mentor_id, e.mentee_id)
      FROM ${treeEdges} e
      JOIN ${people} a ON a.id = e.mentor_id
      JOIN ${people} b ON b.id = e.mentee_id
      WHERE a.is_demo = false AND b.is_demo = false
    ) pairs)::int AS "connections"`),
    coveredLevels(),
  ]);
  const row = r.rows[0];
  return {
    programs: row?.programs ?? 0,
    registryPrograms: row?.registryPrograms ?? 0,
    levels,
    coaches: row?.coaches ?? 0,
    multiProgram: row?.multiProgram ?? 0,
    realOpenJobs: row?.realOpenJobs ?? 0,
    connections: row?.connections ?? 0,
  };
}

/**
 * Shared by generateMetadata and the page within one request, and across requests for two minutes:
 * the dataset-wide counts scan every tenure and tree edge (~150 ms) and only move when data is
 * reseeded or a job is posted. Used by the landing page and the search page's empty state.
 */
export const getLandingStatsCached = cache(memoize("landing-stats", 120, getLandingStats));

export type SampleProfile = {
  id: string;
  slug: string;
  fullName: string;
  currentTitle: string | null;
  claimed: boolean;
  org: { slug: string; shortName: string; level: string | null; conference: string | null; conferenceAbbr: string | null };
  /** Distinct seasons the coaching stints cover (same rule as the profile header stat). */
  seasons: number | null;
  /** Distinct organizations coached at (the profile's "Coaching stops"). */
  stops: number;
  /** Unique people in the coaching tree (the profile's "In coaching tree"). */
  treeSize: number;
  /** Earlier organizations, most recent first (short names), excluding the current program. */
  previous: string[];
};

/** One slot per conference ("SAA[m]" and "SAA" are the same conference); programs without one count alone. */
const conferenceSlot = sql<string>`coalesce(${conferenceKey}, ${organizations.id})`;

/**
 * Sample profiles: real, current head coaches at registry programs (every covered level) with the
 * richest sourced careers (most coaching stops, then the largest tree), at most one per conference so the row shows the breadth
 * of the dataset. Only careers whose stints are mostly dated (≥ 80 %), so the season count means
 * something. Deterministic: ties break on the slug.
 */
export async function getSampleProfiles(limit = 3): Promise<SampleProfile[]> {
  // The example profile leads (EXAMPLE_PROFILE_SLUG); the other cards are head coaches at other levels.
  const [example] = await db
    .select({ id: people.id, level: organizations.level })
    .from(people)
    .innerJoin(organizations, eq(organizations.id, people.currentOrgId))
    .where(sql`${people.slug} = ${EXAMPLE_PROFILE_SLUG} and ${people.isDemo} = false`)
    .limit(1);
  const stops = sql<number>`count(distinct ${tenures.orgId})::int`;
  const dated = sql<number>`count(*) filter (where ${tenures.startYear} is not null)::int`;
  const tree = sql<number>`(select count(distinct case when e.mentor_id = ${people.id} then e.mentee_id else e.mentor_id end)
    from ${treeEdges} e where e.mentor_id = ${people.id} or e.mentee_id = ${people.id})::int`;
  const candidates = await db
    .select({ id: people.id, conference: conferenceSlot, level: organizations.level, stops, tree })
    .from(people)
    .innerJoin(organizations, eq(organizations.id, people.currentOrgId))
    .innerJoin(tenures, sql`${tenures.personId} = ${people.id} and ${tenures.asPlayer} = false`)
    .where(sql`${people.isDemo} = false and ${people.roleGroup} = 'head_coach' and ${organizations.inRegistry} = true`)
    .groupBy(people.id, organizations.id)
    .having(sql`count(distinct ${tenures.orgId}) >= 4 and ${dated} >= 0.8 * count(*)`)
    .orderBy(sql`${stops} desc`, sql`${tree} desc`, asc(people.slug))
    .limit(80);

  const picked: { id: string; tree: number }[] = [];
  const seen = new Set<string>();
  const levels = new Set<string>();
  if (example) {
    const tree = await db
      .select({ n: sql<number>`count(distinct case when ${treeEdges.mentorId} = ${example.id} then ${treeEdges.menteeId} else ${treeEdges.mentorId} end)::int` })
      .from(treeEdges)
      .where(sql`${treeEdges.mentorId} = ${example.id} or ${treeEdges.menteeId} = ${example.id}`);
    picked.push({ id: example.id, tree: tree[0]?.n ?? 0 });
    if (example.level) levels.add(example.level);
  }
  // One card per level first (the row shows the breadth of the dataset), then one per conference.
  for (const pass of [true, false]) {
    for (const c of candidates) {
      if (picked.length === limit) break;
      if (picked.some((p) => p.id === c.id) || seen.has(c.conference) || (pass && c.level && levels.has(c.level))) continue;
      seen.add(c.conference);
      if (c.level) levels.add(c.level);
      picked.push(c);
    }
  }
  if (!picked.length) return [];
  const ids = picked.map((c) => c.id);

  const [rows, stints] = await Promise.all([
    db
      .select({
        id: people.id,
        slug: people.slug,
        fullName: people.fullName,
        currentTitle: people.currentTitle,
        claimed: people.claimed,
        currentOrgId: people.currentOrgId,
        orgSlug: organizations.slug,
        orgShortName: organizations.shortName,
        orgLevel: organizations.level,
        orgConference: organizations.conference,
        orgConferenceAbbr: organizations.conferenceAbbr,
      })
      .from(people)
      .innerJoin(organizations, eq(organizations.id, people.currentOrgId))
      .where(inArray(people.id, ids)),
    db
      .select({
        personId: tenures.personId,
        orgId: tenures.orgId,
        orgShortName: organizations.shortName,
        startYear: tenures.startYear,
        endYear: tenures.endYear,
        isCurrent: tenures.isCurrent,
      })
      .from(tenures)
      .innerJoin(organizations, eq(organizations.id, tenures.orgId))
      .where(sql`${inArray(tenures.personId, ids)} and ${tenures.asPlayer} = false`)
      // The profile orders stints by sortOrder (newest first).
      .orderBy(asc(tenures.personId), asc(tenures.sortOrder)),
  ]);

  const byId = new Map(rows.map((r) => [r.id, r]));
  return picked.flatMap((c) => {
    const r = byId.get(c.id);
    if (!r) return [];
    const mine = stints.filter((s) => s.personId === c.id);
    const previous: string[] = [];
    for (const s of mine) {
      if (s.orgId === r.currentOrgId || previous.includes(s.orgShortName)) continue;
      previous.push(s.orgShortName);
    }
    return [
      {
        id: r.id,
        slug: r.slug,
        fullName: r.fullName,
        currentTitle: r.currentTitle,
        claimed: r.claimed,
        org: { slug: r.orgSlug, shortName: r.orgShortName, level: r.orgLevel, conference: r.orgConference, conferenceAbbr: r.orgConferenceAbbr },
        seasons: seasonsCovered(mine),
        stops: new Set(mine.map((s) => s.orgId)).size,
        treeSize: c.tree,
        previous,
      },
    ];
  });
}

export type TreeSearchExample = { slug: string; fullName: string; firstName: string; orgShortName: string };

/**
 * A real coaching-tree search to show employers: the current head coach with the most people who
 * worked under them (ties break on the slug). Null when the tree is empty.
 */
export const getTreeSearchExample = memoize("landing:tree-example", 600, treeSearchExample);

async function treeSearchExample(): Promise<TreeSearchExample | null> {
  const mentees = sql<number>`count(distinct ${treeEdges.menteeId})`;
  const [row] = await db
    .select({ slug: people.slug, fullName: people.fullName, firstName: people.firstName, orgShortName: organizations.shortName })
    .from(treeEdges)
    .innerJoin(people, eq(people.id, treeEdges.mentorId))
    .innerJoin(organizations, eq(organizations.id, people.currentOrgId))
    .where(sql`${treeEdges.kind} = 'worked_under' and ${people.isDemo} = false and ${people.roleGroup} = 'head_coach'`)
    .groupBy(people.id, organizations.id)
    .orderBy(sql`${mentees} desc`, asc(people.slug))
    .limit(1);
  if (!row) return null;
  return { slug: row.slug, fullName: row.fullName, firstName: row.firstName || row.fullName.split(/\s+/)[0], orgShortName: row.orgShortName };
}
