import "server-only";
import { cache } from "react";
import { aliasedTable, and, asc, eq, inArray, isNotNull, ne } from "drizzle-orm";
import { db } from "@/db";
import { organizations, people, tenures } from "@/db/schema";
import { buildStaffHistory, stintSeasons, type HistoryOrgRef, type HistoryPersonInput, type HistoryStint, type StaffHistory } from "@/components/program/staffHistoryModel";
import { personSummaryCols, toSummary } from "./people";
import { isPlaceholderOrg } from "./program";

/*
 * Staff history for a program page (?tab=history): every football coaching stint at the program, per
 * person, with where each departed coach went next (the first later stint elsewhere in their own bio)
 * and their current program. Same policy as lib/queries/program.ts: fictional demo people are never
 * listed, only football stints place a person at a football program. Most of this comes from current
 * coaches' bios, so earlier seasons show only people who are still coaching; the tab says so.
 */

const currentOrg = aliasedTable(organizations, "current_org");

export const getStaffHistory = cache(async (orgId: string): Promise<StaffHistory> => {
  const rows = await db
    .select({
      ...personSummaryCols,
      currentOrgId: people.currentOrgId,
      currentOrgName: organizations.name,
      role: tenures.role,
      roleGroup: tenures.roleGroup,
      startYear: tenures.startYear,
      endYear: tenures.endYear,
      isCurrent: tenures.isCurrent,
      yearsExplicit: tenures.yearsExplicit,
      evidence: tenures.evidence,
    })
    .from(tenures)
    .innerJoin(people, eq(people.id, tenures.personId))
    .leftJoin(organizations, eq(organizations.id, people.currentOrgId))
    .where(and(eq(tenures.orgId, orgId), eq(tenures.asPlayer, false), eq(tenures.sport, "football"), eq(people.isDemo, false)))
    .orderBy(asc(people.id), asc(tenures.sortOrder));

  const byPerson = new Map<string, { row: (typeof rows)[number]; stints: HistoryStint[] }>();
  for (const r of rows) {
    const entry = byPerson.get(r.id) ?? { row: r, stints: [] };
    entry.stints.push({ role: r.role, roleGroup: r.roleGroup, startYear: r.startYear, endYear: r.endYear, isCurrent: r.isCurrent, yearsExplicit: r.yearsExplicit, evidence: r.evidence });
    byPerson.set(r.id, entry);
  }

  // Last season here per person who has left, to find the next stop in their own record.
  const lastHere = new Map<string, number>();
  for (const [id, { row, stints }] of byPerson) {
    if (row.currentOrgId === orgId) continue;
    const ends = stints.map(stintSeasons).filter((s) => s && !s.undated).map((s) => s!.end);
    if (ends.length) lastHere.set(id, Math.max(...ends));
  }

  const nextStop = new Map<string, HistoryOrgRef & { startYear: number }>();
  if (lastHere.size) {
    const later = await db
      .select({
        personId: tenures.personId,
        startYear: tenures.startYear,
        sortOrder: tenures.sortOrder,
        id: currentOrg.id,
        slug: currentOrg.slug,
        shortName: currentOrg.shortName,
        name: currentOrg.name,
      })
      .from(tenures)
      .innerJoin(currentOrg, eq(currentOrg.id, tenures.orgId))
      .where(and(inArray(tenures.personId, [...lastHere.keys()]), ne(tenures.orgId, orgId), eq(tenures.asPlayer, false), isNotNull(tenures.startYear)))
      .orderBy(asc(tenures.startYear), asc(tenures.sortOrder));
    for (const t of later) {
      if (nextStop.has(t.personId) || isPlaceholderOrg(t)) continue;
      if (t.startYear! >= lastHere.get(t.personId)!) nextStop.set(t.personId, { slug: t.slug, shortName: t.shortName, name: t.name, startYear: t.startYear! });
    }
  }

  const input: HistoryPersonInput[] = [...byPerson.entries()].map(([id, { row, stints }]) => {
    const summary = toSummary(row);
    const now =
      summary.org && row.currentOrgId && row.currentOrgId !== orgId && !isPlaceholderOrg({ id: row.currentOrgId, slug: summary.org.slug, name: row.currentOrgName ?? "" })
        ? { slug: summary.org.slug, shortName: summary.org.shortName, name: row.currentOrgName ?? summary.org.shortName }
        : null;
    return { person: summary, stints, now, onStaff: row.currentOrgId === orgId, next: nextStop.get(id) ?? null };
  });
  return buildStaffHistory(input);
});
