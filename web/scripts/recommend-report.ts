/**
 * How recommended openings read across the whole dataset: how many coaches get at least one shown and
 * one "good fit" recommendation from the open jobs, and the top recommendations for named coaches.
 * Uses the same pure scoring as the app (src/lib/recommend). The network part counts only 1st-degree
 * links (current staff the coach shared a staff with), so scores here can sit a little under the app's,
 * which also credits 2nd and 3rd-degree reach.
 *
 * Usage: npx tsx scripts/recommend-report.ts [slug ...]
 */
import { sql } from "drizzle-orm";
import { db, pool } from "../src/db";
import { CURRENT_SEASON } from "../src/lib/brand";
import { isCollegeLevel } from "../src/lib/format";
import { PAYROLL_MAX_AGE, ownPay, payrollComparable, type PayrollRowInput } from "../src/lib/recommend/pay";
import { coachProfile, rankRecommendations, scoreOpening, type StintInput } from "../src/lib/recommend/score";

type Row = Record<string, unknown>;
const rows = async <T>(q: ReturnType<typeof sql>) => (await db.execute(q)).rows as T[];

async function main() {
  const slugs = process.argv.slice(2);
  const jobs = await rows<{ id: number; title: string; unit: string | null; level: string | null; org_id: string; short_name: string; salary_min: number | null; salary_max: number | null; salary_unit: string | null }>(sql`
    select j.id, j.title, j.unit, o.level, j.org_id, o.short_name, j.salary_min, j.salary_max, j.salary_unit
    from jobs j join organizations o on o.id = j.org_id
    where j.status = 'open' and (j.closes_at is null or j.closes_at::date >= current_date) and j.demo_scope is null`);
  const orgIds = jobs.map((j) => j.org_id);
  const payroll = await rows<PayrollRowInput & { org_id: string }>(sql`
    select org_id, org_id as "orgId", title, year, pay from payroll_rows where year >= ${CURRENT_SEASON - PAYROLL_MAX_AGE}`);
  const payByOrg = new Map<string, PayrollRowInput[]>();
  for (const p of payroll) payByOrg.set(p.org_id, [...(payByOrg.get(p.org_id) ?? []), p]);
  const own = new Map<string, { year: number; pay: number }[]>();
  for (const r of await rows<{ person_id: string; year: number; pay: number }>(sql`select person_id, year, pay from payroll_rows where person_id is not null`))
    own.set(r.person_id, [...(own.get(r.person_id) ?? []), r]);

  const ppl = await rows<{ id: string; slug: string; full_name: string; current_org_id: string | null; level: string | null }>(sql`
    select p.id, p.slug, p.full_name, p.current_org_id, o.level from people p left join organizations o on o.id = p.current_org_id
    where p.is_demo = false and p.current_org_id is not null`);
  const stints = new Map<string, StintInput[]>();
  for (const t of await rows<Row>(sql`
    select t.person_id, t.role as title, t.unit, o.level, t.org_id, t.start_year, t.end_year, t.is_current, t.as_player, t.sport
    from tenures t join organizations o on o.id = t.org_id`)) {
    const s: StintInput = {
      title: t.title as string,
      unit: t.unit as string | null,
      level: t.level as string | null,
      orgId: t.org_id as string,
      startYear: t.start_year as number | null,
      endYear: t.end_year as number | null,
      isCurrent: t.is_current as boolean,
      asPlayer: t.as_player as boolean,
      sport: t.sport as string,
    };
    const k = t.person_id as string;
    stints.set(k, [...(stints.get(k) ?? []), s]);
  }
  // 1st-degree links to each job program's current staff.
  const direct = new Map<string, number>();
  for (const r of await rows<{ viewer: string; org: string; n: number }>(sql`
    with staff as (select id, current_org_id as org from people where current_org_id in (${sql.join(orgIds.map((o) => sql`${o}`), sql`, `)}) and is_demo = false),
    links as (
      select e.mentor_id as viewer, s.org, s.id from tree_edges e join staff s on s.id = e.mentee_id
      union select e.mentee_id, s.org, s.id from tree_edges e join staff s on s.id = e.mentor_id)
    select viewer, org, count(distinct id)::int as n from links where viewer <> id group by viewer, org`))
    direct.set(`${r.viewer}|${r.org}`, r.n);

  let coaches = 0;
  let withShown = 0;
  let withGood = 0;
  const byLevel = new Map<string, { n: number; shown: number; good: number }>();
  const report = new Map<string, string[]>();
  const goodByJob = new Map<number | string, number>();
  for (const p of ppl) {
    if (!isCollegeLevel(p.level)) continue;
    const st = stints.get(p.id) ?? [];
    if (!st.some((s) => !s.asPlayer)) continue;
    coaches++;
    const profile = coachProfile(st, { orgId: p.current_org_id, level: p.level });
    const mine = ownPay(own.get(p.id) ?? []);
    const recs = rankRecommendations(
      jobs
        .map((j) => {
          const net = direct.get(`${p.id}|${j.org_id}`) ?? 0;
          return scoreOpening(
            profile,
            { id: j.id, title: j.title, unit: j.unit, level: j.level, orgId: j.org_id, salaryMin: j.salary_min, salaryMax: j.salary_max, salaryUnit: j.salary_unit },
            { payroll: payrollComparable(payByOrg.get(j.org_id) ?? [], j.title, j.unit), own: mine, network: { firstDegree: net, reached: net, tie: null } },
          );
        })
        .filter((r): r is NonNullable<typeof r> => !!r),
    );
    const lv = byLevel.get(p.level!) ?? { n: 0, shown: 0, good: 0 };
    lv.n++;
    if (recs.some((r) => r.shown)) {
      withShown++;
      lv.shown++;
    }
    for (const r of recs) if (r.good) goodByJob.set(r.jobId, (goodByJob.get(r.jobId) ?? 0) + 1);
    if (recs.some((r) => r.good)) {
      withGood++;
      lv.good++;
    }
    byLevel.set(p.level!, lv);
    if (slugs.includes(p.slug)) {
      const jobName = (id: number | string) => {
        const j = jobs.find((x) => x.id === id)!;
        return `${j.title} · ${j.short_name}`;
      };
      report.set(p.slug, [
        `${p.full_name} (${p.slug}): side ${profile.primarySide}, groups ${profile.topGroups.join("/")}, tier ${profile.tier}, level ${profile.level}${mine ? `, own pay ${mine.pay} (${mine.year})` : ""}`,
        ...recs.slice(0, 4).map((r) => `  ${r.score}${r.good ? " GOOD" : r.shown ? " shown" : " hidden"}  ${jobName(r.jobId)}\n      ${r.reasons.map((x) => x.text).join(" | ")}`),
      ]);
    }
  }
  console.log(`open jobs: ${jobs.length}`);
  console.log(`college coaches with a coaching record: ${coaches}`);
  console.log(`  at least one shown recommendation: ${withShown}`);
  console.log(`  at least one good fit: ${withGood}`);
  for (const [lvl, v] of byLevel) console.log(`  ${lvl}: ${v.n} coaches, ${v.shown} shown, ${v.good} good`);
  for (const j of jobs) console.log(`  good fits for ${j.title} · ${j.short_name}: ${goodByJob.get(j.id) ?? 0}`);
  for (const lines of report.values()) console.log(lines.join("\n"));
  await pool.end();
}

main().catch(async (e) => {
  console.error(e);
  await pool.end();
  process.exit(1);
});
