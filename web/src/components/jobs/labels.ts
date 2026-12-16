import { ROLE_GROUP_LABEL, conferenceShort, parsePlace, placeLong, salaryRange, timeAgo, type RoleGroup } from "@/lib/format";

/* Plain helpers shared by the jobs pages and components (safe on server and client). */

/** Role groups a job can have, most senior first (the jobs filters and the list order). */
export const JOB_ROLE_GROUPS = ["head_coach", "coordinator", "position_coach", "ga_analyst", "support"] as const;
export type JobRoleGroup = (typeof JOB_ROLE_GROUPS)[number];

export function isJobRoleGroup(v: string): v is JobRoleGroup {
  return (JOB_ROLE_GROUPS as readonly string[]).includes(v);
}

export const UNIT_LABEL: Record<string, string> = {
  offense: "Offense",
  defense: "Defense",
  special_teams: "Special teams",
  staff: "Staff and operations",
};

export const EMPLOYMENT_TYPES = ["Full-time", "Part-time", "Graduate assistantship"] as const;
export type EmploymentType = (typeof EMPLOYMENT_TYPES)[number];

export function roleGroupLabel(v: string | null | undefined): string {
  return (v && ROLE_GROUP_LABEL[v as RoleGroup]) || "Other";
}

/** "2026-12-18" for a stored date (UTC), so a closing date compares by calendar day. */
function dayKey(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/**
 * The listing still takes applications: status open and its closing date, if any, not yet past (the
 * same rule as lib/queries/jobs-open.ts). A closed listing keeps its page, marked closed.
 */
export function isOpenJob(j: { status?: string | null; closesAt?: Date | null }, now = new Date()): boolean {
  if ((j.status ?? "open") !== "open") return false;
  return !j.closesAt || dayKey(j.closesAt) >= dayKey(now);
}

export type ListingKind = "demo";

/** "demo": posted from the athletic director demo account (§6.4 "Demo listing"); null: a real listing. */
export function listingKind(j: { isDemo: boolean; source: string }): ListingKind | null {
  return j.isDemo ? "demo" : null;
}

export const LISTING_LABEL: Record<ListingKind, string> = { demo: "Demo listing" };

/**
 * A posting read from the school's own careers site (pipeline/jobs.py): a real opening shown with its
 * facts only. Apply opens the official posting; the description stays on the school's site.
 */
export function isAggregatedJob(j: { source: string }): boolean {
  return j.source === "aggregated";
}

/** "From Hinds Community College careers site": where an aggregated posting comes from. */
export function careersSiteLabel(org: { name?: string | null; shortName: string }): string {
  return `From ${programName(org)} careers site`;
}

/** "Dec 11" in the current year, "Mar 16, 2027" otherwise (dates stored at UTC midnight). */
export function shortDate(d: Date, now = new Date()): string {
  const sameYear = d.getUTCFullYear() === now.getUTCFullYear();
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", ...(sameYear ? {} : { year: "numeric" }), timeZone: "UTC" });
}

/** "Closes Dec 18", or "Closed Dec 18" once the date has passed. */
export function closesLabel(d: Date, now = new Date()): string {
  return `${dayKey(d) < dayKey(now) ? "Closed" : "Closes"} ${shortDate(d, now)}`;
}

/**
 * Pay as posted, with its period: "$37K–$105K" a year, "$1,500/mo", "$20–$25/hr". Null when none
 * is posted.
 */
export function jobSalary(min: number | null | undefined, max: number | null | undefined, unit?: string | null): string | null {
  const lo = min ?? null;
  const hi = max ?? null;
  if (!lo && !hi) return null;
  if (unit === "hour" || unit === "month") {
    const f = (n: number) => `$${n.toLocaleString("en-US")}`;
    const range = lo && hi && lo !== hi ? `${f(lo)}–${f(hi)}` : f((lo ?? hi)!);
    return `${range}/${unit === "hour" ? "hr" : "mo"}`;
  }
  return lo && hi && lo === hi ? salaryRange(lo, null) : salaryRange(lo, hi);
}

type SublineJob = {
  employmentType: string;
  location?: string | null;
  org: { shortName: string; name?: string | null; city: string | null; state: string | null; conferenceAbbr: string | null };
};

/**
 * Where the job is (lib/format placeLong): the posted "City, ST" when there is one, else the
 * program's city and state; the state alone when no city is known ("TX"). Never a city we don't have.
 */
export function jobPlace(j: Pick<SublineJob, "location" | "org">): string | null {
  const posted = parsePlace(j.location);
  return placeLong(posted.city ?? j.org.city, posted.state ?? j.org.state);
}

/**
 * The program's full name, for page headers only ("Austin College"). Meta lines use the short name
 * next to an explicit place ("Austin · TX · SCAC · Full-time"), so it never reads as the city.
 */
export function programName(org: { name?: string | null; shortName: string }): string {
  return org.name?.trim() || org.shortName;
}

/**
 * The segments of a job's meta line, in order: short name, place, conference, employment type.
 * "Pacific (OR) · Forest Grove, OR · NWC · Full-time", "Austin · TX · SCAC · Full-time" (audit X10).
 */
export function jobSublineParts(j: SublineJob, opts: { org?: boolean; type?: boolean } = {}): string[] {
  const { org = true, type = true } = opts;
  return [org ? j.org.shortName : null, jobPlace(j), conferenceShort(j.org.conferenceAbbr), type ? j.employmentType : null].filter((s): s is string => !!s);
}

/** The place line as one string (titles, metadata). Rendered lines use PlaceLine, which keeps each segment whole. */
export function jobSubline(j: SublineJob, opts: { org?: boolean; type?: boolean } = {}): string {
  return jobSublineParts(j, opts).join(" · ");
}

/**
 * A segment short enough to keep on one line in the narrowest column it appears in (the 360px
 * post-job preview, the phone header, the rail): lines then break only at the dots. A longer name
 * ("State University of New York at Morrisville") may still wrap at its own spaces.
 */
export function keepWhole(segment: string): boolean {
  return segment.length <= 34;
}

/**
 * A real posted time: a listing posted on the network (source "native"), or a careers-site posting
 * whose site lists the date (postedAtKnown). For a posting without one, posted_at is only the time it
 * was read and is never shown as a posted date (§6.3, §11 rule 6).
 */
export function hasRealPostedAt<T extends { source: string; postedAt?: Date | null; postedAtKnown?: boolean | null }>(j: T): j is T & { postedAt: Date } {
  if (!j.postedAt) return false;
  return j.source === "native" || (j.source === "aggregated" && j.postedAtKnown !== false);
}

/**
 * "Posted 3d ago" from a network listing's timestamp; "Posted Dec 11" for a careers-site posting,
 * whose site gives the day only. The full date goes in the <time> title.
 */
export function postedLabel(d: Date, now = new Date(), source = "native"): string {
  return source === "aggregated" ? `Posted ${shortDate(d, now)}` : `Posted ${timeAgo(d, now)} ago`;
}

export function postedTitle(d: Date): string {
  return d.toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" });
}

/** "an Offensive Line Coach", "a Defensive Coordinator", "a coach". */
export function withArticle(phrase: string): string {
  const p = phrase.trim();
  const an = /^[aeiou]/i.test(p) && !/^(uni|use|usu|one|once|eu)/i.test(p);
  return `${an ? "an" : "a"} ${p}`;
}

/* ---------- URL filters ---------- */

export type JobsQuery = {
  roles: string[];
  states: string[];
  conferences: string[];
  q: string;
  page: number;
  id: number | null;
};

type Params = Record<string, string | string[] | undefined>;

function list(v: string | string[] | undefined): string[] {
  const raw = Array.isArray(v) ? v.join(",") : (v ?? "");
  return [...new Set(raw.split(",").map((s) => s.trim()).filter(Boolean))].slice(0, 20);
}

/** Reads `?role=&state=&conf=&q=&page=&id=` (comma-separated lists). */
export function parseJobsQuery(p: Params): JobsQuery {
  const one = (k: string) => (Array.isArray(p[k]) ? p[k]![0] : (p[k] as string | undefined)) ?? "";
  const page = Number.parseInt(one("page"), 10);
  const id = Number.parseInt(one("id"), 10);
  return {
    // Unknown values are dropped here, so a bogus ?role= neither filters nor counts as a filter.
    roles: list(p.role).filter(isJobRoleGroup),
    states: list(p.state)
      .map((s) => s.toUpperCase())
      .filter((s) => /^[A-Z]{2}$/.test(s)),
    conferences: list(p.conf),
    q: one("q").slice(0, 80),
    page: Number.isFinite(page) && page > 0 ? page : 1,
    id: Number.isFinite(id) && id > 0 ? id : null,
  };
}

/** Builds a /jobs URL from a query, dropping empty values. `page` resets unless given. */
export function jobsHref(q: Partial<JobsQuery>, patch: Partial<JobsQuery> = {}): string {
  const m = { ...q, ...patch };
  const sp = new URLSearchParams();
  if (m.q) sp.set("q", m.q);
  if (m.roles?.length) sp.set("role", m.roles.join(","));
  if (m.states?.length) sp.set("state", m.states.join(","));
  if (m.conferences?.length) sp.set("conf", m.conferences.join(","));
  if (m.page && m.page > 1) sp.set("page", String(m.page));
  if (m.id) sp.set("id", String(m.id));
  const s = sp.toString();
  return s ? `/jobs?${s}` : "/jobs";
}

export function hasFilters(q: Pick<JobsQuery, "roles" | "states" | "conferences" | "q">): boolean {
  return q.roles.length + q.states.length + q.conferences.length > 0 || !!q.q.trim();
}
