import "server-only";
import { cache } from "react";
import { sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { organizations, people } from "@/db/schema";
import { LEVEL_SHORT, levelRank } from "@/lib/format";

/*
 * Level coverage: which college levels have programs in the registry, and how many have staff data.
 * Every sentence that names the levels we cover ("244 Division III football programs") reads this,
 * so copy follows the data as FBS, FCS, D-II, NAIA and junior-college programs are added.
 */

/** organizations.level as its badge text ("NCAA D-III" -> "D-III", "NCAA D-I FBS" -> "FBS"), in SQL; the same map as levelShort(). */
export function levelLabelSql(col: SQL | typeof organizations.level = organizations.level): SQL<string> {
  // Literals, not parameters: the same expression appears in SELECT and GROUP BY, and Postgres only
  // matches the two when they are textually identical (bound parameters get new numbers each time).
  const lit = (v: string) => `'${v.replace(/'/g, "''")}'`;
  const whens = Object.entries(LEVEL_SHORT)
    .map(([level, short]) => `when ${lit(level)} then ${lit(short)}`)
    .join(" ");
  return sql<string>`(case ${col} ${sql.raw(whens)} else replace(${col}, 'NCAA ', '') end)`;
}

export type LevelCoverage = {
  /** Stored level ("NCAA D-III"). */
  level: string;
  /** Registry programs at this level. */
  programs: number;
  /** Of those, programs with at least one real coach listed (a staff page read). */
  withStaff: number;
};

/** Registry programs per level, in COLLEGE_LEVELS order; levels with no registry programs are left out. */
export const getLevelCoverage = cache(async (): Promise<LevelCoverage[]> => {
  const r = await db.execute<{ level: string; programs: number; withStaff: number }>(sql`
    SELECT o.level AS "level",
      count(*)::int AS "programs",
      count(*) FILTER (WHERE EXISTS (
        SELECT 1 FROM ${people} p WHERE p.current_org_id = o.id AND p.is_demo = false
      ))::int AS "withStaff"
    FROM ${organizations} o
    WHERE o.in_registry = true AND o.level IS NOT NULL
    GROUP BY o.level`);
  return r.rows
    .sort((a, b) => levelRank(a.level) - levelRank(b.level))
    .map((row) => ({ level: row.level, programs: Number(row.programs), withStaff: Number(row.withStaff) }));
});

/** Just the covered levels, in order (for levelsPhrase()). Empty when the registry is empty. */
export async function coveredLevels(): Promise<string[]> {
  return (await getLevelCoverage()).map((c) => c.level);
}
