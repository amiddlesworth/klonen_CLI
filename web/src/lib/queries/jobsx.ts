import "server-only";
import { cache } from "react";
import { and, asc, count, eq, gte, inArray, ne, or, sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { jobs, organizations, people, shortlists, tenures, treeEdges } from "@/db/schema";
import { JOB_ROLE_GROUPS, hasRealPostedAt, type JobRoleGroup } from "@/components/jobs/labels";
import { conferenceKey, escapeLike } from "./orgs";
import { personSummaryCols, toSummary, type PersonSummary } from "./people";
import { getProgramAlumni, getProgramPlayers, type AlumniEntry } from "./program";
import { visibleJobs, visibleShortlists } from "@/lib/demo-scope";
import { jobOpenNow } from "./jobs-open";

/** Header and tab counts of the program page, reused for the job rail so both show the same numbers. */
export { getProgramCounts, type ProgramCounts } from "./program";

/*
 * Jobs feature queries (/jobs, /jobs/[id], /employers/jobs/new). Server-only and typed; pages
 * never touch the database directly (ARCHITECTURE "App conventions").
 */

export { JOB_ROLE_GROUPS, type JobRoleGroup };

export const JOBS_PAGE_SIZE = 20;

export type JobOrg = {
  /** The school's own logo (/logos/<id>.svg|webp) and its tile, when we have one. */
  logoUrl?: string | null;
  logoTile?: string | null;
  id: string;
  slug: string;
  name: string;
  shortName: string;
  nickname: string | null;
  level: string | null;
  conference: string | null;
  conferenceAbbr: string | null;
  city: string | null;
  state: string | null;
  athleticsUrl: string | null;
  inRegistry: boolean;
};

export type JobListItem = {
  id: number;
  title: string;
  roleGroup: string;
  unit: string | null;
  employmentType: string;
  salaryMin: number | null;
  salaryMax: number | null;
  /** Real for native listings and for aggregated ones with postedAtKnown; otherwise only an ordering key. */
  postedAt: Date;
  /** False when an aggregated posting's site lists no posted date. */
  postedAtKnown: boolean;
  /** The school's closing date (aggregated) or the listing's end (native); null when none is posted. */
  closesAt: Date | null;
  source: "sample" | "native" | "aggregated";
  isDemo: boolean;
  /** "City, ST" as posted; null when unknown. */
  location: string | null;
  /** Pay period of salaryMin/Max: "year", "month" or "hour" (null: yearly or no pay posted). */
  salaryUnit: string | null;
  /** The demo account that posted it (null for seeded listings): decides the owner view. */
  createdByUserId: string | null;
  org: JobOrg;
};

export type JobDetail = JobListItem & {
  /** Empty for aggregated postings: their description stays on the school's site. */
  description: string;
  /** The official posting (aggregated): Apply opens it. */
  sourceUrl: string | null;
  status: string;
  /** Aggregated postings: the school's posting ID, the careers platform and when it was read. */
  postingId: string | null;
  platform: string | null;
  fetchedAt: Date | null;
};

/** Filters from the URL. Each list is OR'ed inside the group; groups are AND'ed. */
export type JobsFilter = {
  roles: string[];
  states: string[];
  conferences: string[];
  q: string;
};

/**
 * The conference's full name, from one source: the abbreviation. Registry rows carry the football
 * conference as the abbreviation but sometimes the school's all-sports conference as the name
 * (Rochester: "Liberty" next to "University Athletic Association"), so the name is the one most
 * registry programs with that abbreviation use, as search does (lib/queries/searchx.ts). Abbreviations
 * compare cleaned of footnote markers (orgs.ts conferenceKey). The outer column is qualified by hand
 * inside the subquery: drizzle drops table names in a single-table select (getEmployerOrg), and an
 * unqualified "conference_abbr" would bind to the subquery's own row.
 */
const conferenceName = sql<string | null>`case
  when ${conferenceKey} is null then ${organizations.conference}
  when lower(${conferenceKey}) like '%independent' then ${conferenceKey}
  else coalesce((select mode() within group (order by c.conference) from organizations c where c.in_registry
    and nullif(btrim(regexp_replace(c.conference_abbr, '\\[[^]]*\\]', '', 'g')), '') = nullif(btrim(regexp_replace("organizations"."conference_abbr", '\\[[^]]*\\]', '', 'g')), '')), ${organizations.conference})
end`;

const orgCols = {
  id: organizations.id,
  slug: organizations.slug,
  name: organizations.name,
  shortName: organizations.shortName,
  logoUrl: organizations.logoUrl,
  logoTile: organizations.logoTile,
  nickname: organizations.nickname,
  level: organizations.level,
  conference: conferenceName,
  conferenceAbbr: organizations.conferenceAbbr,
  city: organizations.city,
  state: organizations.state,
  athleticsUrl: organizations.athleticsUrl,
  inRegistry: organizations.inRegistry,
};

const listCols = {
  id: jobs.id,
  title: jobs.title,
  roleGroup: jobs.roleGroup,
  unit: jobs.unit,
  employmentType: jobs.employmentType,
  salaryMin: jobs.salaryMin,
  salaryMax: jobs.salaryMax,
  postedAt: jobs.postedAt,
  postedAtKnown: jobs.postedAtKnown,
  closesAt: jobs.closesAt,
  source: jobs.source,
  isDemo: jobs.isDemo,
  location: jobs.location,
  salaryUnit: jobs.salaryUnit,
  createdByUserId: jobs.createdByUserId,
  org: orgCols,
};

/** Conference abbreviation without footnote markers ("NJAC[r]" -> "NJAC"): the one cleaned expression (orgs.ts conferenceKey). */
const confClean = conferenceKey;

function whereFor(f: JobsFilter, skip?: "roles" | "states" | "conferences"): SQL | undefined {
  const where: SQL[] = [jobOpenNow];
  const roles = f.roles.filter((r): r is JobRoleGroup => (JOB_ROLE_GROUPS as readonly string[]).includes(r));
  if (skip !== "roles" && roles.length) where.push(inArray(jobs.roleGroup, roles));
  if (skip !== "states" && f.states.length) where.push(inArray(organizations.state, f.states));
  if (skip !== "conferences" && f.conferences.length) where.push(sql`${confClean} in (${sql.join(f.conferences.map((c) => sql`${c}`), sql`, `)})`);
  const q = f.q.trim();
  if (q) {
    const like = `%${escapeLike(q)}%`;
    where.push(
      or(
        sql`${jobs.title} ilike ${like}`,
        sql`${organizations.shortName} ilike ${like}`,
        sql`${organizations.name} ilike ${like}`,
        sql`${organizations.nickname} ilike ${like}`,
        sql`${organizations.conferenceAbbr} ilike ${like}`,
      )!,
    );
  }
  return and(...where);
}

/**
 * Listings with a real posted date (posted on the network, or a careers-site posting that lists its
 * date) newest first. The rest (a posting whose site lists no date) follow in a stable order, most
 * senior role group first, then program and title: their posted_at is only the time it was read.
 */
const realPosted = sql`(${jobs.source} = 'native' or (${jobs.source} = 'aggregated' and ${jobs.postedAtKnown}))`;
const listOrder = [
  sql`case when ${realPosted} then 0 else 1 end`,
  sql`case when ${realPosted} then ${jobs.postedAt} end desc nulls last`,
  sql`case ${jobs.roleGroup} when 'head_coach' then 0 when 'coordinator' then 1 when 'position_coach' then 2 when 'ga_analyst' then 3 else 4 end`,
  asc(organizations.shortName),
  asc(jobs.title),
  asc(jobs.id),
];

/**
 * One page of open jobs matching the filters (dated listings newest first), with the total and how
 * many were posted from the demo accounts (each labeled "Demo listing" on its record).
 */
export async function searchJobs(f: JobsFilter, page = 1): Promise<{ jobs: JobListItem[]; total: number; demos: number; page: number; totalPages: number }> {
  const where = and(whereFor(f), await visibleJobs());
  const [totals] = await db
    .select({
      total: count(),
      demos: sql<number>`count(*) filter (where ${jobs.isDemo})::int`,
    })
    .from(jobs)
    .innerJoin(organizations, eq(organizations.id, jobs.orgId))
    .where(where);
  const total = totals?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / JOBS_PAGE_SIZE));
  const p = Math.min(Math.max(1, page), totalPages);
  const rows = await db
    .select(listCols)
    .from(jobs)
    .innerJoin(organizations, eq(organizations.id, jobs.orgId))
    .where(where)
    .orderBy(...listOrder)
    .limit(JOBS_PAGE_SIZE)
    .offset((p - 1) * JOBS_PAGE_SIZE);
  return { jobs: rows, total, demos: totals?.demos ?? 0, page: p, totalPages };
}

/** An open job with its official posting link: what recommended openings score (lib/queries/recommend.ts). */
export type OpenJob = JobListItem & { sourceUrl: string | null };

/**
 * Every open job this browser may see, in the list order, with the posting link. Recommended openings
 * score all of them; the cap only bounds the work if postings grow far past today's handful.
 */
export async function getOpenJobs(cap = 500): Promise<OpenJob[]> {
  return db
    .select({ ...listCols, sourceUrl: jobs.sourceUrl })
    .from(jobs)
    .innerJoin(organizations, eq(organizations.id, jobs.orgId))
    .where(and(jobOpenNow, await visibleJobs()))
    .orderBy(...listOrder)
    .limit(cap);
}

export type FacetOption = { value: string; label: string; count: number };
export type JobFacets = { roles: FacetOption[]; states: FacetOption[]; conferences: FacetOption[] };

/**
 * Options for the three filter menus, counted against the other active filters (a facet never
 * narrows itself), so every option shows how many jobs choosing it would add.
 */
export async function getJobFacets(f: JobsFilter, roleLabel: (v: string) => string): Promise<JobFacets> {
  const jobScope = await visibleJobs();
  const base = (skip: "roles" | "states" | "conferences") => and(whereFor(f, skip), jobScope);
  const [roles, states, confs] = await Promise.all([
    db
      .select({ value: jobs.roleGroup, n: count() })
      .from(jobs)
      .innerJoin(organizations, eq(organizations.id, jobs.orgId))
      .where(base("roles"))
      .groupBy(jobs.roleGroup),
    db
      .select({ value: organizations.state, n: count() })
      .from(jobs)
      .innerJoin(organizations, eq(organizations.id, jobs.orgId))
      .where(base("states"))
      .groupBy(organizations.state)
      .orderBy(asc(organizations.state)),
    db
      .select({ value: confClean, n: count() })
      .from(jobs)
      .innerJoin(organizations, eq(organizations.id, jobs.orgId))
      .where(base("conferences"))
      .groupBy(confClean)
      .orderBy(confClean),
  ]);
  const roleCounts = new Map(roles.map((r) => [r.value as string, r.n]));
  return {
    roles: JOB_ROLE_GROUPS.map((v) => ({ value: v, label: roleLabel(v), count: roleCounts.get(v) ?? 0 })),
    states: states.filter((s) => s.value).map((s) => ({ value: s.value!, label: s.value!, count: s.n })),
    conferences: confs.flatMap((c) => (c.value ? [{ value: c.value, label: c.value, count: c.n }] : [])),
  };
}

/**
 * One job with its organization (any status, so a closed listing still resolves). Cached per
 * request: the [id] layout checks existence (a real 404 before streaming) and the page reads it again.
 */
export const getJobDetail = cache(async (id: number): Promise<JobDetail | null> => {
  if (!Number.isSafeInteger(id) || id < 1) return null;
  const [row] = await db
    .select({
      ...listCols,
      description: jobs.description,
      sourceUrl: jobs.sourceUrl,
      status: jobs.status,
      postingId: jobs.postingId,
      platform: jobs.platform,
      fetchedAt: jobs.fetchedAt,
    })
    .from(jobs)
    .innerJoin(organizations, eq(organizations.id, jobs.orgId))
    .where(and(eq(jobs.id, id), await visibleJobs()))
    .limit(1);
  return row ?? null;
});

/**
 * Current staff of a program on the network (head coach and coordinators first), plus the total.
 * `excludePersonId` leaves the viewer out of both (a coach's own program).
 */
export async function getProgramPeople(orgId: string, limit = 6, excludePersonId?: string | null): Promise<{ people: PersonSummary[]; total: number }> {
  const order = sql`case ${people.roleGroup} when 'head_coach' then 0 when 'coordinator' then 1 when 'position_coach' then 2 when 'ga_analyst' then 3 else 4 end`;
  const where = and(eq(people.currentOrgId, orgId), eq(people.isDemo, false), excludePersonId ? ne(people.id, excludePersonId) : undefined);
  const [rows, [{ n }]] = await Promise.all([
    db
      .select(personSummaryCols)
      .from(people)
      .leftJoin(organizations, eq(organizations.id, people.currentOrgId))
      .where(where)
      .orderBy(order, asc(people.fullName))
      .limit(limit),
    db.select({ n: count() }).from(people).where(where),
  ]);
  return { people: rows.map(toSummary), total: n };
}

/** A person who coached or played at the program, with every stint there (for "2003, 2006–2009"). */
export type ProgramAlumnus = Pick<AlumniEntry, "person" | "role" | "stints" | "inferred" | "inferredEvidence">;

export type ProgramNetwork = {
  /** Current staff (without the viewer), up to the limit, and the total. */
  staff: PersonSummary[];
  staffTotal: number;
  /** True when the viewer is on this staff and was left out of the rows and the total. */
  viewerOnStaff: boolean;
  /** People who coached here before their current job (the program page's Former staff tab). */
  alumni: ProgramAlumnus[];
  alumniTotal: number;
  /** People who played here and now coach. */
  players: ProgramAlumnus[];
  playersTotal: number;
};

const toAlumnus = (e: AlumniEntry): ProgramAlumnus => ({ person: e.person, role: e.role, stints: e.stints, inferred: e.inferred, inferredEvidence: e.inferredEvidence });

/**
 * Everyone on the network with a tie to the hiring program: its current staff, its alumni coaches
 * and the former players who now coach. Alumni and players reuse the program page's grouping
 * (lib/queries/program.ts), so the totals equal that page's tab counts.
 */
export async function getProgramNetwork(
  orgId: string,
  { viewerPersonId = null, staffLimit = 6, alumniLimit = 4, playersLimit = 4 }: { viewerPersonId?: string | null; staffLimit?: number; alumniLimit?: number; playersLimit?: number } = {},
): Promise<ProgramNetwork> {
  const [staff, allStaff, alumni, players] = await Promise.all([
    getProgramPeople(orgId, staffLimit, viewerPersonId),
    viewerPersonId ? getProgramPeople(orgId, 0) : Promise.resolve(null),
    getProgramAlumni(orgId),
    getProgramPlayers(orgId),
  ]);
  const notViewer = (e: AlumniEntry) => e.person.id !== viewerPersonId;
  const alumniRows = alumni.filter(notViewer);
  const playerRows = players.filter(notViewer);
  return {
    staff: staff.people,
    staffTotal: staff.total,
    viewerOnStaff: !!allStaff && allStaff.total > staff.total,
    alumni: alumniRows.slice(0, alumniLimit).map(toAlumnus),
    alumniTotal: alumniRows.length,
    players: playerRows.slice(0, playersLimit).map(toAlumnus),
    playersTotal: playerRows.length,
  };
}

/** Words that say nothing about the role ("Coach", "Assistant"), left out when comparing titles. */
const TITLE_STOP = new Set(["coach", "coaches", "assistant", "asst", "and", "the", "of", "for", "a", "an", "to"]);

function titleTokens(title: string): Set<string> {
  return new Set(
    title
      .toLowerCase()
      .split(/[^a-z]+/)
      .filter((w) => w.length > 1 && !TITLE_STOP.has(w)),
  );
}

/**
 * Up to `limit` other open jobs like this one: the same role group and unit first, then the same
 * role group, then the same unit; within a tier, more title words in common first ("Linebackers
 * Coach / Recruiting Coordinator" finds its twins), then listings by their real posted date, then a
 * stable order (a posting whose site lists no date never ranks by the time it was read).
 */
export async function getSimilarJobs(job: Pick<JobDetail, "id" | "roleGroup" | "unit" | "title">, limit = 3): Promise<JobListItem[]> {
  const rows = await db
    .select(listCols)
    .from(jobs)
    .innerJoin(organizations, eq(organizations.id, jobs.orgId))
    .where(and(jobOpenNow, ne(jobs.id, job.id), or(sql`${jobs.roleGroup} = ${job.roleGroup}`, job.unit ? sql`${jobs.unit} = ${job.unit}` : sql`false`), await visibleJobs()))
    .limit(200);
  const mine = titleTokens(job.title);
  const scored = rows.map((j) => {
    const sameRole = j.roleGroup === job.roleGroup;
    const sameUnit = !!job.unit && j.unit === job.unit;
    const tier = sameRole && sameUnit ? 0 : sameRole ? 1 : 2;
    let overlap = 0;
    for (const w of titleTokens(j.title)) if (mine.has(w)) overlap++;
    return { j, tier, overlap, posted: hasRealPostedAt(j) ? j.postedAt.getTime() : -1 };
  });
  scored.sort(
    (a, b) =>
      a.tier - b.tier ||
      b.overlap - a.overlap ||
      b.posted - a.posted ||
      a.j.org.shortName.localeCompare(b.j.org.shortName) ||
      a.j.title.localeCompare(b.j.title) ||
      a.j.id - b.j.id,
  );
  return scored.slice(0, limit).map((s) => s.j);
}

export type NetworkProofPerson = PersonSummary & {
  /** Every stint of theirs at this organization was as a player. */
  asPlayer: boolean;
  /** How they relate to the viewer: worked under (mentor), coached under the viewer (mentee), or alongside (peer). */
  relation: "mentor" | "mentee" | "peer";
  /** They are this organization's current head coach. */
  headCoachHere: boolean;
};
/** The closest `limit` people, how many there are in all, and how many of those only played here. */
export type NetworkProof = { people: NetworkProofPerson[]; total: number; playersOnly: number };

const RELATION_RANK = { mentor: 0, mentee: 1, peer: 2 } as const;

/**
 * People in the viewer's coaching tree (worked under, alongside, or under them) who coached or
 * played at each of these organizations: the "your network here" line on a job, for one job or a
 * whole page of the list in one query. Ordered by how close the tie is (people the viewer worked
 * under first, then people who coached under the viewer, then peers), then by the most recent
 * season they overlapped, then by name. The viewer is never listed. Organizations with nobody are
 * left out of the map.
 */
export async function getNetworkProofs(viewerPersonId: string, orgIds: string[], limit = 3): Promise<Map<string, NetworkProof>> {
  const ids = [...new Set(orgIds)];
  if (!ids.length) return new Map();
  const related = db
    .select({
      rid: sql<string>`case when ${treeEdges.mentorId} = ${viewerPersonId} then ${treeEdges.menteeId} else ${treeEdges.mentorId} end`.as("rid"),
      relation: sql<"mentor" | "mentee" | "peer">`case when ${treeEdges.kind} = 'worked_alongside' then 'peer' when ${treeEdges.menteeId} = ${viewerPersonId} then 'mentor' else 'mentee' end`.as("relation"),
      lastYear: sql<number | null>`coalesce(${treeEdges.endYear}, ${treeEdges.startYear})`.as("last_year"),
    })
    .from(treeEdges)
    .where(or(eq(treeEdges.mentorId, viewerPersonId), eq(treeEdges.menteeId, viewerPersonId)))
    .as("related");
  const rows = await db
    .select({ ...personSummaryCols, orgId: tenures.orgId, currentOrgId: people.currentOrgId, asPlayer: tenures.asPlayer, relation: related.relation, lastYear: related.lastYear })
    .from(tenures)
    .innerJoin(related, eq(related.rid, tenures.personId))
    .innerJoin(people, eq(people.id, tenures.personId))
    .leftJoin(organizations, eq(organizations.id, people.currentOrgId))
    .where(and(inArray(tenures.orgId, ids), ne(tenures.personId, viewerPersonId), eq(people.isDemo, false)));

  const byOrg = new Map<string, Map<string, { person: NetworkProofPerson; rank: number; last: number }>>();
  for (const r of rows) {
    const byPerson = byOrg.get(r.orgId) ?? new Map<string, { person: NetworkProofPerson; rank: number; last: number }>();
    byOrg.set(r.orgId, byPerson);
    const rank = RELATION_RANK[r.relation];
    const last = r.lastYear ?? -1;
    const cur = byPerson.get(r.id);
    if (!cur) {
      const person = { ...toSummary(r), asPlayer: r.asPlayer, relation: r.relation, headCoachHere: r.roleGroup === "head_coach" && r.currentOrgId === r.orgId };
      byPerson.set(r.id, { person, rank, last });
      continue;
    }
    cur.person.asPlayer = cur.person.asPlayer && r.asPlayer;
    if (rank < cur.rank) {
      cur.rank = rank;
      cur.person.relation = r.relation;
    }
    cur.last = Math.max(cur.last, last);
  }
  const out = new Map<string, NetworkProof>();
  for (const [orgId, byPerson] of byOrg) {
    const ordered = [...byPerson.values()].sort((a, b) => a.rank - b.rank || b.last - a.last || a.person.fullName.localeCompare(b.person.fullName));
    out.set(orgId, { people: ordered.slice(0, limit).map((o) => o.person), total: ordered.length, playersOnly: ordered.filter((o) => o.person.asPlayer).length });
  }
  return out;
}

/** The network proof for one organization (the job page and the /jobs pane). */
export async function getNetworkProof(viewerPersonId: string, orgId: string, limit = 3): Promise<NetworkProof> {
  return (await getNetworkProofs(viewerPersonId, [orgId], limit)).get(orgId) ?? { people: [], total: 0, playersOnly: 0 };
}

/** The search a published listing opens in the hiring pipeline: "{title} search" (lib/actions/jobs.ts makes it). */
export function listingSearchName(title: string): string {
  return `${title} search`;
}

/**
 * The owner's hiring pipeline for one listing: the search createJob made with it, named after the
 * listing and created when it was posted (the first such search at or after that moment, so two
 * listings with the same title each find their own). Null for listings posted without one.
 */
export async function getListingPipelineId(userId: string, job: Pick<JobDetail, "title" | "postedAt" | "createdByUserId">): Promise<number | null> {
  if (job.createdByUserId !== userId) return null;
  const [row] = await db
    .select({ id: shortlists.id })
    .from(shortlists)
    .where(and(eq(shortlists.ownerUserId, userId), eq(shortlists.name, listingSearchName(job.title)), gte(shortlists.createdAt, job.postedAt), await visibleShortlists()))
    .orderBy(asc(shortlists.createdAt), asc(shortlists.id))
    .limit(1);
  return row?.id ?? null;
}

/** The organization a demo employer posts for (the program card in the post-job form). */
export async function getEmployerOrg(orgId: string): Promise<JobOrg | null> {
  const [row] = await db.select(orgCols).from(organizations).where(eq(organizations.id, orgId)).limit(1);
  return row ?? null;
}
