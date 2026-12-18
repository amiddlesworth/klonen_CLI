import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { cleanLocation, employmentType, pay, toAggregatedJobs, unitFromTitle, type AggregatedPosting } from "./aggregated-jobs";

const base: AggregatedPosting = {
  org_id: "ncaa-1",
  program_id: "ncaa-1",
  org_name: "One University",
  org_short_name: "One",
  org_state: "TX",
  org_level: "NCAA D-II",
  title: "Assistant Football Coach",
  role_group: "assistant_coach",
  unit: "President's Office",
  employment_type: "FULL_TIME",
  location: null,
  salary_min: null,
  salary_max: null,
  salary_unit: null,
  posted_at: "2026-12-11",
  closes_at: "2026-12-25",
  posting_id: "REQ-1",
  source_url: "https://example.edu/jobs/1",
  platform: "workday",
  fetched_at: "2026-12-16T08:27:15+00:00",
};
const orgs = [{ id: "ncaa-1", slug: "one-university", name: "One University", shortName: "One", kind: "college" as const }];

describe("aggregated jobs", () => {
  it("maps a posting to a real, non-demo job with the official link and dates", () => {
    const { jobs, newOrgs, skipped } = toAggregatedJobs([base], orgs);
    expect(skipped).toEqual([]);
    expect(newOrgs).toEqual([]);
    expect(jobs[0]).toMatchObject({
      orgId: "ncaa-1",
      roleGroup: "position_coach",
      source: "aggregated",
      isDemo: false,
      description: "",
      employmentType: "Full-time",
      sourceUrl: "https://example.edu/jobs/1",
      postingId: "REQ-1",
      platform: "workday",
      postedAtKnown: true,
    });
    expect(jobs[0].postedAt).toEqual(new Date("2026-12-11T00:00:00Z"));
    expect(jobs[0].closesAt).toEqual(new Date("2026-12-25T00:00:00Z"));
  });

  it("orders by fetch time but marks the date unknown when the site lists none", () => {
    const { jobs } = toAggregatedJobs([{ ...base, posted_at: null, closes_at: null }], orgs);
    expect(jobs[0].postedAtKnown).toBe(false);
    expect(jobs[0].postedAt).toEqual(new Date("2026-12-16T08:27:15Z"));
    expect(jobs[0].closesAt).toBeNull();
  });

  it("adds an employer missing from organizations, outside the registry", () => {
    const { jobs, newOrgs } = toAggregatedJobs([{ ...base, org_id: null, program_id: "juco-hinds", org_name: "Hinds Community College", org_short_name: "Hinds", org_state: "MS", org_level: "NJCAA/JUCO" }], orgs);
    expect(newOrgs).toHaveLength(1);
    expect(newOrgs[0]).toMatchObject({ id: "org-hinds-community-college", slug: "hinds-community-college", shortName: "Hinds", state: "MS", inRegistry: false });
    expect(jobs[0].orgId).toBe("org-hinds-community-college");
  });

  it("falls back to the registry program id when the organizations id is stale", () => {
    const { jobs, newOrgs } = toAggregatedJobs([{ ...base, org_id: "org-gone", program_id: "ncaa-1" }], orgs);
    expect(newOrgs).toEqual([]);
    expect(jobs[0].orgId).toBe("ncaa-1");
  });

  it("skips postings it cannot show honestly", () => {
    const { jobs, skipped } = toAggregatedJobs([{ ...base, source_url: "" }, { ...base, role_group: "volleyball" }, { ...base, org_id: null, program_id: "juco-x", org_name: null }], orgs);
    expect(jobs).toHaveLength(0);
    expect(skipped).toHaveLength(3);
  });

  it("reads employment types and leaves pay classifications unlisted", () => {
    expect(employmentType("Full time")).toBe("Full-time");
    expect(employmentType("FULL_TIME")).toBe("Full-time");
    expect(employmentType("Part-Time")).toBe("Part-time");
    expect(employmentType("Exempt")).toBe("");
    expect(employmentType(null)).toBe("");
  });

  it("keeps pay with its unit and never rounds an hourly rate", () => {
    expect(pay({ salary_min: 57508.0, salary_max: 57508.0, salary_unit: "year" })).toEqual({ salaryMin: 57508, salaryMax: 57508, salaryUnit: "year" });
    expect(pay({ salary_min: 18.5, salary_max: null, salary_unit: "hour" })).toEqual({ salaryMin: null, salaryMax: null, salaryUnit: null });
    expect(pay({ salary_min: 20, salary_max: 25, salary_unit: "hour" })).toEqual({ salaryMin: 20, salaryMax: 25, salaryUnit: "hour" });
    expect(pay({ salary_min: null, salary_max: null, salary_unit: null })).toEqual({ salaryMin: null, salaryMax: null, salaryUnit: null });
  });

  it("drops the country from a posted place", () => {
    expect(cleanLocation("Memphis, TN, United States")).toBe("Memphis, TN");
    expect(cleanLocation("Raymond, MS")).toBe("Raymond, MS");
    expect(cleanLocation(null)).toBeNull();
  });

  it("maps every real posting in data/jobs_public.json: facts and an official link only", () => {
    const postings = JSON.parse(readFileSync(new URL("../../data/jobs_public.json", import.meta.url), "utf8")) as (AggregatedPosting & Record<string, unknown>)[];
    expect(postings.length).toBeGreaterThan(0);
    const allowed = new Set(Object.keys(base));
    for (const p of postings) {
      expect(Object.keys(p).filter((k) => !allowed.has(k))).toEqual([]); // no description or other copied text
      expect(p.source_url).toMatch(/^https?:\/\//);
      expect(p.program_id).toBeTruthy();
    }
    const known = postings.map((p) => ({ id: (p.org_id ?? p.program_id) as string, slug: String(p.program_id), name: p.org_name ?? "", shortName: p.org_short_name ?? "", kind: "college" as const }));
    const { jobs, skipped } = toAggregatedJobs(postings, known);
    expect(skipped).toEqual([]);
    expect(jobs).toHaveLength(postings.length);
    for (const j of jobs) expect(j.source === "aggregated" && j.isDemo === false && j.description === "").toBe(true);
  });

  it("sets the football unit only from the title", () => {
    expect(unitFromTitle("Assistant Football Coach - Offensive Coordinator", "coordinator")).toBe("offense");
    expect(unitFromTitle("Assistant Football Coach", "position_coach")).toBeNull();
    expect(unitFromTitle("Associate Director of Football Athletic Performance", "support")).toBe("staff");
  });
});
