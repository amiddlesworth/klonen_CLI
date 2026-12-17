import "server-only";
import { cache } from "react";
import { and, desc, eq, gte, inArray, isNotNull } from "drizzle-orm";
import { db } from "@/db";
import { organizations, payrollRows, people, tenures } from "@/db/schema";
import { CURRENT_SEASON } from "@/lib/brand";
import { PAYROLL_MAX_AGE, ownPay, payrollComparable, type PayrollRowInput } from "@/lib/recommend/pay";
import { SAMPLE_OPENINGS, type SampleOpening } from "@/lib/recommend/samples";
import {
  SHOW_MIN,
  coachProfile,
  profileSummary,
  rankRecommendations,
  scoreOpening,
  type CoachProfile,
  type JobInput,
  type NetworkFacts,
  type Recommendation,
  type Voice,
} from "@/lib/recommend/score";
import { throughWords } from "@/components/connections/copy";
import { getWayIn } from "./connections";
import { getHiringTeams, type HiringTeam } from "./hiring";
import { getOpenJobs, type OpenJob } from "./jobsx";

/*
 * Recommended openings for one coach: every open job scored against the coach's record (lib/recommend),
 * with public payroll for a similar role at the program and the coach's way in from the coaching tree.
 * Only ever loaded for the signed-in coach's own record, or for the labelled demo preview.
 */

/** Who the coach could go through: the lead person reached on the job's current staff and the 1st-degree names. */
export type WayLine = {
  staffCount: number;
  reached: number;
  /** Current staff the coach has shared a staff with (real tree links), up to three. */
  direct: { name: string; slug: string }[];
  directCount: number;
  /** The best person to reach on the staff (head coach first), with the people between. */
  lead: { name: string; slug: string; title: string | null; headCoach: boolean; degree: 1 | 2 | 3; through: string } | null;
  tie: "played" | "coached" | null;
};

export type RecommendedOpening =
  | { sample: false; job: OpenJob; rec: Recommendation; way: WayLine | null; hiring: HiringTeam | null }
  | { sample: true; job: SampleOpening; rec: Recommendation; way: null };

export type Recommendations = {
  profile: CoachProfile;
  /** "defense, DBs, coordinator, D-III": what the record reads as, for the empty state. */
  summary: string;
  /** Real open jobs scored. */
  openCount: number;
  /** Every scored job, best first (sample postings only when asked for). */
  items: RecommendedOpening[];
};

/** Jobs looked up for a way in: the best few by everything but the network, so the graph work stays small. */
const WAY_IN_LIMIT = 24;

function toInput(j: OpenJob): JobInput {
  return { id: j.id, title: j.title, unit: j.unit, level: j.org.level, orgId: j.org.id, salaryMin: j.salaryMin, salaryMax: j.salaryMax, salaryUnit: j.salaryUnit };
}

/** The coach's coaching record with each program's level, and the current program. */
const loadRecord = cache(async (personId: string) => {
  const [person] = await db
    .select({ id: people.id, fullName: people.fullName, currentOrgId: people.currentOrgId, level: organizations.level })
    .from(people)
    .leftJoin(organizations, eq(organizations.id, people.currentOrgId))
    .where(eq(people.id, personId))
    .limit(1);
  if (!person) return null;
  const stints = await db
    .select({
      title: tenures.role,
      unit: tenures.unit,
      level: organizations.level,
      orgId: tenures.orgId,
      startYear: tenures.startYear,
      endYear: tenures.endYear,
      isCurrent: tenures.isCurrent,
      asPlayer: tenures.asPlayer,
      sport: tenures.sport,
    })
    .from(tenures)
    .innerJoin(organizations, eq(organizations.id, tenures.orgId))
    .where(eq(tenures.personId, personId));
  return { person, stints };
});

async function wayLine(personId: string, orgId: string): Promise<WayLine> {
  const way = await getWayIn(personId, orgId);
  const reached = way.byDegree[1] + way.byDegree[2] + way.byDegree[3];
  const direct = way.targets.filter((t) => t.degree === 1);
  const lead = way.targets[0];
  return {
    staffCount: way.staffCount,
    reached,
    direct: direct.slice(0, 3).map((t) => ({ name: t.person.name, slug: t.person.slug })),
    directCount: way.byDegree[1],
    lead: lead
      ? {
          name: lead.person.name,
          slug: lead.person.slug,
          title: lead.person.title,
          headCoach: lead.person.roleGroup === "head_coach",
          degree: lead.degree,
          through: throughWords(lead.routes[0]),
        }
      : null,
    tie: way.ties.find((t) => t.kind === "played")?.kind ?? way.ties[0]?.kind ?? null,
  };
}

function networkFacts(w: WayLine | null, h: HiringTeam | null): NetworkFacts | null {
  if (!w && !h) return null;
  const ad = h?.also.find((p) => p.role === "athletic_director") ?? null;
  return {
    firstDegree: w?.directCount ?? 0,
    reached: w?.reached ?? 0,
    tie: w?.tie ?? null,
    hiringManager: h?.manager ? { role: h.manager.role, degree: h.manager.degree } : null,
    approver: ad ? { role: ad.role, degree: ad.degree } : null,
  };
}

/**
 * Every open job scored for this coach, best first. `voice` words the reasons for the coach ("you") or,
 * on the demo preview, in the third person by name; the preview leaves out the coach's own pay.
 */
export const getRecommendedOpenings = cache(async function getRecommendedOpenings(
  personId: string,
  opts: { voice?: "you" | "named"; samples?: boolean } = {},
): Promise<Recommendations | null> {
  const record = await loadRecord(personId);
  if (!record) return null;
  const profile = coachProfile(record.stints, { orgId: record.person.currentOrgId, level: record.person.level });
  const voice: Voice = opts.voice === "named" ? { kind: "named", name: record.person.fullName } : { kind: "you" };

  const jobs = await getOpenJobs();
  const orgIds = [...new Set(jobs.map((j) => j.org.id))];
  const minYear = CURRENT_SEASON - PAYROLL_MAX_AGE;
  const [payroll, mine] = await Promise.all([
    orgIds.length
      ? db
          .select({ orgId: payrollRows.orgId, title: payrollRows.title, year: payrollRows.year, pay: payrollRows.pay })
          .from(payrollRows)
          .where(and(inArray(payrollRows.orgId, orgIds), gte(payrollRows.year, minYear)))
      : Promise.resolve([] as PayrollRowInput[]),
    voice.kind === "you"
      ? db
          .select({ year: payrollRows.year, pay: payrollRows.pay })
          .from(payrollRows)
          .where(and(isNotNull(payrollRows.personId), eq(payrollRows.personId, personId)))
          .orderBy(desc(payrollRows.year))
          .limit(20)
      : Promise.resolve([] as { year: number; pay: number }[]),
  ]);
  const own = ownPay(mine);
  const byOrg = new Map<string, PayrollRowInput[]>();
  for (const r of payroll) byOrg.set(r.orgId, [...(byOrg.get(r.orgId) ?? []), r]);
  const comparable = (j: OpenJob) => payrollComparable(byOrg.get(j.org.id) ?? [], j.title, j.unit);

  // First pass without the network; the way in is looked up for the jobs that could be shown.
  const first = jobs
    .map((j) => ({ j, rec: scoreOpening(profile, toInput(j), { payroll: comparable(j), own, voice }) }))
    .filter((x): x is { j: OpenJob; rec: Recommendation } => !!x.rec);
  const candidates = rankRecommendations(first.map((x) => ({ ...x.rec, j: x.j })))
    .filter((r) => r.parts.fit >= SHOW_MIN.fit)
    .slice(0, WAY_IN_LIMIT);
  const ways = new Map<string, WayLine>();
  // Who hires for each candidate job and how near this coach is to them (the voice decides nothing here:
  // routes are from the coach's own record either way).
  const hiringP = getHiringTeams(
    candidates.map((c) => ({ key: String(c.j.id), orgId: c.j.org.id, roleGroup: c.j.roleGroup })),
    personId,
  ).catch(() => new Map<string, HiringTeam>());
  await Promise.all(
    [...new Set(candidates.map((c) => c.j.org.id))].map(async (orgId) => {
      ways.set(orgId, await wayLine(personId, orgId).catch(() => ({ staffCount: 0, reached: 0, direct: [], directCount: 0, lead: null, tie: null })));
    }),
  );

  const hiring = await hiringP;
  const items: RecommendedOpening[] = first.map(({ j }) => {
    const way = ways.get(j.org.id) ?? null;
    const team = hiring.get(String(j.id)) ?? null;
    const rec = scoreOpening(profile, toInput(j), { payroll: comparable(j), own, voice, network: networkFacts(way, team) })!;
    return { sample: false as const, job: j, rec, way, hiring: team };
  });
  if (opts.samples) {
    for (const s of SAMPLE_OPENINGS) {
      const rec = scoreOpening(profile, s, { voice });
      if (rec) items.push({ sample: true, job: s, rec, way: null });
    }
  }
  const order = new Map(rankRecommendations(items.map((i) => i.rec)).map((r, i) => [`${r.jobId}`, i]));
  items.sort((a, b) => order.get(`${a.rec.jobId}`)! - order.get(`${b.rec.jobId}`)!);
  return { profile, summary: profileSummary(profile), openCount: jobs.length, items };
});
