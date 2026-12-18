import "server-only";
import { cache } from "react";
import { and, eq, inArray, or } from "drizzle-orm";
import { db } from "@/db";
import { adminEdges, organizations, people, programAdmins } from "@/db/schema";
import type { Degree, PersonView, RouteView } from "@/components/connections/types";
import { adSourceKind, hiringRoles, type AdminSource, type HiringRole, type HiringStaff } from "@/lib/hiring";
import { fetchPersonViews, getReach, routeViews } from "./connections";

/*
 * Who hires for an opening (lib/hiring.ts has the rule): the athletic director for a head coach job, the
 * program's head coach for every other job with the AD also involved, plus the football sport administrator
 * when a page names one. People come from program_admins (pipeline/athletic_directors.py) and the current
 * staff page; routes from the viewer come from the connection graph (lib/queries/connections.ts), so a route
 * is always made of real links.
 */

export type HiringPerson = {
  person: PersonView;
  role: HiringRole;
  /** The title as the school publishes it (staff directory or staff page). */
  title: string | null;
  /** The viewer's way in: degree and the strongest route, or null when out of reach (or no viewer). */
  degree: Degree | null;
  route: RouteView | null;
};

export type HiringTeam = { manager: HiringPerson | null; also: HiringPerson[] };

/** Every program's athletic director(s), football administrator(s) and current head coach. */
export const getHiringStaff = cache(async (orgIds: string[]): Promise<Map<string, HiringStaff>> => {
  const ids = [...new Set(orgIds)].filter(Boolean);
  const out = new Map<string, HiringStaff>();
  if (!ids.length) return out;
  const [admins, heads] = await Promise.all([
    db
      .select({ orgId: programAdmins.orgId, personId: programAdmins.personId, kind: programAdmins.kind, title: programAdmins.title })
      .from(programAdmins)
      .where(inArray(programAdmins.orgId, ids))
      .catch(() => []),
    db
      .select({ orgId: people.currentOrgId, personId: people.id, title: people.currentTitle })
      .from(people)
      .where(and(inArray(people.currentOrgId, ids), eq(people.roleGroup, "head_coach"), eq(people.isDemo, false))),
  ]);
  const get = (id: string) => {
    let s = out.get(id);
    if (!s) out.set(id, (s = { athleticDirectors: [], footballAdministrators: [], headCoaches: [] }));
    return s;
  };
  for (const a of admins) {
    const s = get(a.orgId);
    (a.kind === "athletic_director" ? s.athleticDirectors : s.footballAdministrators).push({ personId: a.personId, title: a.title });
  }
  for (const h of heads) if (h.orgId) get(h.orgId).headCoaches.push({ personId: h.personId, title: h.title });
  for (const s of out.values()) for (const list of [s.athleticDirectors, s.footballAdministrators, s.headCoaches]) list.sort((a, b) => a.personId.localeCompare(b.personId));
  return out;
});

/**
 * The hiring manager and the others involved for each opening ({ key, orgId, roleGroup }), with the viewer's
 * way in to each person when there is a viewer (a coach). One reach computation and one route query for all.
 */
export async function getHiringTeams(
  openings: { key: string; orgId: string; roleGroup: string | null }[],
  viewerId: string | null,
): Promise<Map<string, HiringTeam>> {
  const staff = await getHiringStaff(openings.map((o) => o.orgId));
  const plans = openings.map((o) => ({ key: o.key, plan: hiringRoles(o.roleGroup, staff.get(o.orgId)) }));
  const ids = [...new Set(plans.flatMap((p) => [p.plan.manager, ...p.plan.also].filter((x): x is NonNullable<typeof x> => !!x).map((x) => x.personId)))];
  const out = new Map<string, HiringTeam>();
  if (!ids.length) {
    for (const p of plans) out.set(p.key, { manager: null, also: [] });
    return out;
  }
  const views = await fetchPersonViews(ids);
  const routes = new Map<string, { degree: Degree; route: RouteView | null }>();
  if (viewerId) {
    const { reach } = await getReach(viewerId);
    const reachable = ids.filter((id) => id !== viewerId && reach.dist.has(id) && (reach.paths.get(id)?.length ?? 0) > 0);
    const rv = await routeViews(reachable.map((id) => reach.paths.get(id)![0]));
    const byTarget = new Map(rv.map((r) => [r.people[r.people.length - 1].id, r]));
    for (const id of reachable) routes.set(id, { degree: reach.dist.get(id)! as Degree, route: byTarget.get(id) ?? null });
  }
  const person = (x: { personId: string; title: string | null; role: HiringRole } | null): HiringPerson | null => {
    if (!x) return null;
    const v = views.get(x.personId);
    if (!v || v.isDemo) return null;
    const { isDemo, ...view } = v;
    void isDemo;
    const r = routes.get(x.personId);
    return { person: view, role: x.role, title: x.title ?? view.title, degree: r?.degree ?? null, route: r?.route ?? null };
  };
  for (const p of plans) {
    out.set(p.key, {
      manager: person(p.plan.manager),
      also: p.plan.also.map(person).filter((x): x is HiringPerson => !!x),
    });
  }
  return out;
}

/** One opening's hiring team (the job page). */
export async function getHiringTeam(orgId: string, roleGroup: string | null, viewerId: string | null): Promise<HiringTeam> {
  return (await getHiringTeams([{ key: "one", orgId, roleGroup }], viewerId)).get("one") ?? { manager: null, also: [] };
}

/** The athletic director(s) and football administrator(s) of one program (program page), and where the AD is listed. */
export async function getProgramAdmins(
  orgId: string,
): Promise<{ athleticDirectors: HiringPerson[]; footballAdministrators: HiringPerson[]; adSource: AdminSource | null }> {
  const staff = (await getHiringStaff([orgId])).get(orgId);
  if (!staff) return { athleticDirectors: [], footballAdministrators: [], adSource: null };
  const src = await db
    .select({ statedBy: programAdmins.statedBy, url: programAdmins.directoryUrl })
    .from(programAdmins)
    .where(and(eq(programAdmins.orgId, orgId), eq(programAdmins.kind, "athletic_director")))
    .limit(1)
    .catch(() => []);
  const adSource: AdminSource | null = src[0] ? { kind: adSourceKind(src[0].statedBy), url: src[0].url } : null;
  const views = await fetchPersonViews([...staff.athleticDirectors, ...staff.footballAdministrators].map((a) => a.personId));
  const view = (a: { personId: string; title: string | null }, role: HiringRole): HiringPerson | null => {
    const v = views.get(a.personId);
    if (!v || v.isDemo) return null;
    const { isDemo, ...p } = v;
    void isDemo;
    return { person: p, role, title: a.title, degree: null, route: null };
  };
  return {
    athleticDirectors: staff.athleticDirectors.map((a) => view(a, "athletic_director")).filter((x): x is HiringPerson => !!x),
    footballAdministrators: staff.footballAdministrators.map((a) => view(a, "football_administrator")).filter((x): x is HiringPerson => !!x),
    adSource,
  };
}

/** One administrator-coach link for a profile card, seen from the profile's person. */
export type AdminLinkRow = {
  kind: "worked_alongside" | "hired_by";
  other: { slug: string; name: string; title: string | null };
  /** "admin": the profile's person was the administrator; "coach": the profile's person was the coach. */
  side: "admin" | "coach";
  org: { slug: string; shortName: string; inRegistry: boolean };
  startYear: number | null;
  endYear: number | null;
  /** hired_by only: "stated_in_bio" (the AD's bio says so, with the sentence) or "inferred_from_dates". */
  basis: string | null;
  evidence: string | null;
  sourceUrl: string | null;
};

/** Administrator-coach links of one person (admin_edges), "AD when hired" first, then most recent. */
export async function getAdminLinks(personId: string, limit = 12): Promise<{ rows: AdminLinkRow[]; total: number }> {
  const rows = await db
    .select({ kind: adminEdges.kind, adminId: adminEdges.adminId, coachId: adminEdges.coachId, orgId: adminEdges.orgId, startYear: adminEdges.startYear, endYear: adminEdges.endYear, basis: adminEdges.basis, evidence: adminEdges.evidence, sourceUrl: adminEdges.sourceUrl })
    .from(adminEdges)
    .where(or(eq(adminEdges.adminId, personId), eq(adminEdges.coachId, personId)))
    .catch(() => []);
  if (!rows.length) return { rows: [], total: 0 };
  const others = [...new Set(rows.map((r) => (r.adminId === personId ? r.coachId : r.adminId)))];
  const [ppl, orgs] = await Promise.all([
    db.select({ id: people.id, slug: people.slug, name: people.fullName, title: people.currentTitle, roleGroup: people.roleGroup, isDemo: people.isDemo }).from(people).where(inArray(people.id, others)),
    db
      .select({ id: organizations.id, slug: organizations.slug, shortName: organizations.shortName, inRegistry: organizations.inRegistry })
      .from(organizations)
      .where(inArray(organizations.id, [...new Set(rows.map((r) => r.orgId))])),
  ]);
  const pById = new Map(ppl.filter((p) => !p.isDemo).map((p) => [p.id, p]));
  const oById = new Map(orgs.map((o) => [o.id, o]));
  const out: AdminLinkRow[] = [];
  const isHc = new Map<AdminLinkRow, boolean>();
  for (const r of rows) {
    const side = r.adminId === personId ? "admin" : "coach";
    const o = pById.get(side === "admin" ? r.coachId : r.adminId);
    const org = oById.get(r.orgId);
    if (!o || !org) continue;
    out.push({ kind: r.kind, other: { slug: o.slug, name: o.name, title: o.title }, side, org: { slug: org.slug, shortName: org.shortName, inRegistry: org.inRegistry }, startYear: r.startYear, endYear: r.endYear, basis: r.basis, evidence: r.evidence, sourceUrl: r.sourceUrl });
    isHc.set(out[out.length - 1], o.roleGroup === "head_coach");
  }
  // "AD when hired" first, then head coaches, then the most recent seasons
  out.sort(
    (a, b) =>
      (a.kind === b.kind ? 0 : a.kind === "hired_by" ? -1 : 1) ||
      Number(isHc.get(b)) - Number(isHc.get(a)) ||
      (b.endYear ?? 0) - (a.endYear ?? 0) ||
      (a.startYear ?? 0) - (b.startYear ?? 0) ||
      a.other.name.localeCompare(b.other.name),
  );
  return { rows: out.slice(0, limit), total: out.length };
}
