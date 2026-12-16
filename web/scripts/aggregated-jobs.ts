/**
 * Open football postings read from schools' own careers sites (pipeline/jobs.py writes
 * data/jobs_public.json) as rows for the jobs table, source "aggregated".
 *
 * Only facts are kept: title, place, employment type, posted pay, dates, the school's posting ID and
 * the official posting URL, which the job page's Apply opens. No description text exists for them.
 * Pure (no database), so the mapping is unit tested (aggregated-jobs.test.ts).
 */
import type { schema } from "../src/db";

type Org = typeof schema.organizations.$inferInsert;
type Job = typeof schema.jobs.$inferInsert;

export type AggregatedPosting = {
  /** data/organizations.json id, or null when the program is not there (some NJCAA schools). */
  org_id: string | null;
  /** The registry program id (always set). */
  program_id?: string;
  org_name?: string | null;
  org_short_name?: string | null;
  org_state?: string | null;
  org_level?: string | null;
  title: string;
  /** pipeline/jobs.py role_group(): head_coach, coordinator, assistant_coach, graduate_assistant, analyst_quality_control, recruiting, strength_conditioning, football_operations. */
  role_group: string;
  /** The school's department or business unit as posted (not a football unit). */
  unit: string | null;
  employment_type: string | null;
  location: string | null;
  salary_min: number | null;
  salary_max: number | null;
  salary_unit: string | null;
  posted_at: string | null;
  closes_at: string | null;
  posting_id: string | null;
  source_url: string;
  platform: string;
  fetched_at: string;
};

const ROLE_GROUP: Record<string, Job["roleGroup"]> = {
  head_coach: "head_coach",
  coordinator: "coordinator",
  assistant_coach: "position_coach",
  graduate_assistant: "ga_analyst",
  analyst_quality_control: "ga_analyst",
  recruiting: "support",
  strength_conditioning: "support",
  football_operations: "support",
};

/** The football unit, only when the title says it ("Offensive Coordinator"); support roles are staff. */
export function unitFromTitle(title: string, roleGroup: Job["roleGroup"]): Job["unit"] {
  const t = title.toLowerCase();
  if (/special teams/.test(t)) return "special_teams";
  if (/\boffens/.test(t) && !/\bdefens/.test(t)) return "offense";
  if (/\bdefens/.test(t) && !/\boffens/.test(t)) return "defense";
  return roleGroup === "support" ? "staff" : null;
}

/**
 * "Full-time" / "Part-time" from the many ways sites say it ("Full time", "FULL_TIME"). Anything else
 * ("Exempt" is a pay classification, not a schedule) or nothing becomes "" and the UI says Not listed.
 */
export function employmentType(raw: string | null): string {
  const t = (raw ?? "").toLowerCase().replace(/[_-]/g, " ");
  if (/\bfull ?time\b/.test(t)) return "Full-time";
  if (/\bpart ?time\b/.test(t)) return "Part-time";
  if (/\btemporary\b|\bseasonal\b/.test(t)) return "Temporary";
  return "";
}

/** A posted date "YYYY-MM-DD" as UTC midnight; null for anything else. */
export function utcDate(d: string | null): Date | null {
  if (!d || !/^\d{4}-\d{2}-\d{2}$/.test(d)) return null;
  const out = new Date(`${d}T00:00:00Z`);
  return Number.isNaN(out.getTime()) ? null : out;
}

/**
 * Pay as posted, in whole dollars. Yearly and monthly figures round to the dollar; an hourly rate
 * with cents would lose them in the integer columns, so it is left out rather than shown wrong.
 */
export function pay(p: Pick<AggregatedPosting, "salary_min" | "salary_max" | "salary_unit">): Pick<Job, "salaryMin" | "salaryMax" | "salaryUnit"> {
  const unit = p.salary_unit ?? (p.salary_min != null || p.salary_max != null ? "year" : null);
  if (unit !== "year" && unit !== "month" && unit !== "hour") return { salaryMin: null, salaryMax: null, salaryUnit: null };
  const vals = [p.salary_min, p.salary_max];
  if (unit === "hour" && vals.some((v) => v != null && !Number.isInteger(v))) return { salaryMin: null, salaryMax: null, salaryUnit: null };
  const r = (v: number | null) => (v == null || !Number.isFinite(v) || v <= 0 ? null : Math.round(v));
  const min = r(p.salary_min);
  const max = r(p.salary_max);
  if (min == null && max == null) return { salaryMin: null, salaryMax: null, salaryUnit: null };
  return { salaryMin: min, salaryMax: max, salaryUnit: unit };
}

/** "Memphis, TN, United States" -> "Memphis, TN": the country adds nothing and breaks "City, ST" parsing. */
export function cleanLocation(raw: string | null): string | null {
  const s = (raw ?? "").replace(/,\s*(United States( of America)?|USA|US)\s*$/i, "").trim();
  return s || null;
}

function slugify(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

/**
 * Job rows for the postings, and an organization row for each employer the dataset does not have
 * (named from the program registry, kept out of the registry and search: inRegistry false). A
 * posting without a usable URL, title or role group is skipped and named in `skipped`.
 */
export function toAggregatedJobs(postings: AggregatedPosting[], orgs: Org[]): { jobs: Job[]; newOrgs: Org[]; skipped: string[] } {
  const orgIds = new Set(orgs.map((o) => o.id));
  const slugs = new Set(orgs.map((o) => o.slug));
  const added = new Map<string, Org>();
  const jobs: Job[] = [];
  const skipped: string[] = [];
  for (const p of postings) {
    const roleGroup = ROLE_GROUP[p.role_group];
    const label = `${p.program_id ?? p.org_id}: ${p.title}`;
    if (!roleGroup || !p.title?.trim() || !/^https?:\/\//.test(p.source_url ?? "")) {
      skipped.push(`${label} (incomplete)`);
      continue;
    }
    // The pipeline's organizations id, else the registry program id (the dataset uses registry ids for most programs).
    let orgId = [p.org_id, p.program_id].find((id): id is string => !!id && orgIds.has(id)) ?? null;
    if (!orgId) {
      if (!p.org_name) {
        skipped.push(`${label} (unknown program)`);
        continue;
      }
      let slug = slugify(p.org_name);
      orgId = `org-${slug}`;
      if (!orgIds.has(orgId) && !added.has(orgId)) {
        while (slugs.has(slug)) slug = `${slug}-${slugify(p.org_state ?? "x")}`;
        slugs.add(slug);
        added.set(orgId, {
          id: orgId,
          slug,
          name: p.org_name,
          shortName: p.org_short_name || p.org_name,
          nickname: null,
          kind: "college",
          level: p.org_level ?? null,
          conference: null,
          conferenceAbbr: null,
          state: p.org_state ?? null,
          athleticsUrl: null,
          ncaaOrgId: null,
          inRegistry: false,
        });
      }
    }
    const fetchedAt = new Date(p.fetched_at);
    const posted = utcDate(p.posted_at);
    jobs.push({
      orgId,
      title: p.title.trim(),
      roleGroup,
      unit: unitFromTitle(p.title, roleGroup),
      description: "",
      location: cleanLocation(p.location),
      employmentType: employmentType(p.employment_type),
      ...pay(p),
      postedAt: posted ?? fetchedAt,
      postedAtKnown: !!posted,
      closesAt: utcDate(p.closes_at),
      status: "open",
      source: "aggregated",
      sourceUrl: p.source_url,
      postingId: p.posting_id,
      platform: p.platform,
      fetchedAt,
      isDemo: false,
      createdByUserId: null,
      demoScope: null,
    });
  }
  return { jobs, newOrgs: [...added.values()], skipped };
}
