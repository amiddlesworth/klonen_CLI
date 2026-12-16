import { and, eq, sql, type SQL } from "drizzle-orm";
import { jobs } from "@/db/schema";

/**
 * A listing that still takes applications: status "open" and, when it has a closing date, that date
 * is today or later. Aggregated postings carry the school's own closing date and are reloaded only
 * when the pipeline runs, so a posting whose date has passed drops off the lists on its own (its page
 * stays up, marked closed: components/jobs/labels.ts isOpenJob applies the same rule).
 */
export const jobOpenNow: SQL = and(eq(jobs.status, "open"), sql`(${jobs.closesAt} is null or ${jobs.closesAt}::date >= current_date)`)!;
