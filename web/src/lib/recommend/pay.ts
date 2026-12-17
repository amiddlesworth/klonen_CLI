/*
 * Public payroll read for recommended openings. Pure; lib/queries/recommend.ts passes database rows.
 *
 * - A comparable is the latest payroll year, not older than PAYROLL_MAX_AGE seasons, with rows at the job's
 *   program whose title sits on the same rung of the ladder (classifyTitle), or, for a staff job, names the
 *   same kind of staff work. Rows under MIN_PAY are stipends or partial-year pay and are left out.
 * - A coach's own figure is the latest row tied to that coach (payroll_rows.person_id), same limits.
 */
import { CURRENT_SEASON } from "@/lib/brand";
import { FIELD_GROUPS, classifyTitle } from "./classify";
import type { OwnPay, PayrollComparable } from "./score";

export const PAYROLL_MAX_AGE = 4;
export const MIN_PAY = 10_000;

export type PayrollRowInput = { orgId: string; title: string; year: number; pay: number };

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
}

function staffKinds(title: string): string[] {
  return classifyTitle(title).groups.filter((g) => !FIELD_GROUPS.includes(g) && g !== "ga" && g !== "analyst");
}

/** Payroll for a role like `jobTitle` at the job's program, or null when there is none recent enough. */
export function payrollComparable(rows: PayrollRowInput[], jobTitle: string, jobUnit: string | null = null, season = CURRENT_SEASON): PayrollComparable | null {
  const job = classifyTitle(jobTitle, jobUnit);
  const kinds = job.tier === null ? staffKinds(jobTitle) : [];
  if (job.tier === null && !kinds.length) return null;
  const like = rows.filter((r) => {
    if (r.pay < MIN_PAY || r.year < season - PAYROLL_MAX_AGE) return false;
    const c = classifyTitle(r.title);
    if (job.tier !== null) return c.tier === job.tier;
    return c.tier === null && staffKinds(r.title).some((k) => kinds.includes(k));
  });
  if (!like.length) return null;
  const year = Math.max(...like.map((r) => r.year));
  const pays = like.filter((r) => r.year === year).map((r) => r.pay);
  return { year, n: pays.length, min: Math.min(...pays), max: Math.max(...pays), median: median(pays), tier: job.tier };
}

/** The coach's own latest public payroll figure (the highest row in the latest year), or null. */
export function ownPay(rows: { year: number; pay: number }[], season = CURRENT_SEASON): OwnPay | null {
  const ok = rows.filter((r) => r.pay >= MIN_PAY && r.year >= season - PAYROLL_MAX_AGE);
  if (!ok.length) return null;
  const year = Math.max(...ok.map((r) => r.year));
  return { year, pay: Math.max(...ok.filter((r) => r.year === year).map((r) => r.pay)) };
}
