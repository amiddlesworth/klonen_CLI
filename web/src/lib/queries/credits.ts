import "server-only";
import { cache } from "react";
import { count, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { organizations, type LogoCredit } from "@/db/schema";
import { levelRank } from "@/lib/format";

export type LogoCreditRow = {
  orgId: string;
  slug: string;
  name: string;
  shortName: string;
  level: string | null;
  inRegistry: boolean;
  logoUrl: string | null;
  logoTile: string | null;
  credit: LogoCredit;
};

/** Every logo taken from Wikimedia Commons, with its licence and author (the /credits page), by level then name. */
export const getCommonsLogoCredits = cache(async (): Promise<LogoCreditRow[]> => {
  const rows = await db
    .select({
      orgId: organizations.id,
      slug: organizations.slug,
      name: organizations.name,
      shortName: organizations.shortName,
      level: organizations.level,
      inRegistry: organizations.inRegistry,
      logoUrl: organizations.logoUrl,
      logoTile: organizations.logoTile,
      credit: organizations.logoCredit,
    })
    .from(organizations)
    .where(eq(organizations.logoSource, "wikimedia_commons"));
  return rows
    .filter((r): r is LogoCreditRow => !!r.credit)
    .sort((a, b) => levelRank(a.level) - levelRank(b.level) || a.name.localeCompare(b.name));
});

/** How many programs show a logo from each source ("school_site", "wikimedia_commons", "user_upload"). */
export const getLogoSourceCounts = cache(async (): Promise<Record<string, number>> => {
  const rows = await db
    .select({ source: organizations.logoSource, n: count() })
    .from(organizations)
    .where(sql`${organizations.logoSource} is not null`)
    .groupBy(organizations.logoSource);
  return Object.fromEntries(rows.map((r) => [r.source ?? "", r.n]));
});
