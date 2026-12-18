import "server-only";
import { cache } from "react";
import { and, eq, inArray, or } from "drizzle-orm";
import { db } from "@/db";
import { adminEdges, organizations, people, programAdmins } from "@/db/schema";
import type { Path } from "@/components/connections/graph";
import { introPaths, nearestRoute, pathOrder } from "@/components/connections/intro";
import type { Degree, PersonView, RouteView, WayIn } from "@/components/connections/types";
import { HIRING_ROLE_LABEL, adSourceKind, hiringRoles, type AdminSource, type HiringRole, type HiringStaff } from "@/lib/hiring";
import { fetchPersonViews, getFarReach, getReach, getWayIn, routeViews } from "./connections";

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

// ---------------------------------------------------------------------------------------------------
// Your way to the hiring manager (job and program pages)

/** One person who hires (or is involved), with the viewer's introduction paths to them. */
export type IntroTarget = {
  person: PersonView;
  role: HiringRole;
  title: string | null;
  /** The viewer's degree to them (1–3), or null beyond three steps. */
  degree: Degree | null;
  /** Up to three routes of at most three steps, strongest first (components/connections/intro.ts). */
  paths: RouteView[];
  /** Beyond three steps: the shortest route there is (4–6 steps), so the card can say how far and through whom. */
  nearest: RouteView | null;
};

/** Someone at the school the viewer has shared a staff (or athletics department) with: the best overlap. */
export type KnownPerson = { person: PersonView; label: string | null; route: RouteView };

export type HiringPaths = {
  manager: IntroTarget | null;
  also: IntroTarget[];
  /** Other people at the school (staff and athletics administrators, not the people above) the viewer has a
   *  direct link with: administrators and the head coach first, then the strongest link. */
  known: KnownPerson[];
  /** The viewer's other ways in at the school (lib/queries/connections.ts getWayIn): staff within three steps,
   *  or people who coached there before, and the viewer's own ties. Only when the hiring manager is out of reach. */
  wayIn: WayIn | null;
  /** When no one at the school is within three steps: the nearest people there (4–6 steps), not the people above. */
  nearest: { person: PersonView; label: string | null; route: RouteView }[];
};

/** People at a program: its current staff (not demo) and its athletics administrators, with a label for admins. */
async function schoolPeople(orgId: string): Promise<{ id: string; label: string | null; roleGroup: string | null }[]> {
  const [staff, admins] = await Promise.all([
    db
      .select({ id: people.id, roleGroup: people.roleGroup })
      .from(people)
      .where(and(eq(people.currentOrgId, orgId), eq(people.isDemo, false))),
    db
      .select({ id: programAdmins.personId, kind: programAdmins.kind })
      .from(programAdmins)
      .where(eq(programAdmins.orgId, orgId))
      .catch(() => []),
  ]);
  const out = new Map<string, { id: string; label: string | null; roleGroup: string | null }>();
  for (const s of staff) out.set(s.id, { id: s.id, label: s.roleGroup === "head_coach" ? HIRING_ROLE_LABEL.head_coach : null, roleGroup: s.roleGroup });
  for (const a of admins) if (!out.has(a.id)) out.set(a.id, { id: a.id, label: HIRING_ROLE_LABEL[a.kind], roleGroup: "administration" });
  return [...out.values()];
}

const KNOWN_RANK: Record<string, number> = { administration: 0, head_coach: 1, coordinator: 2, position_coach: 3, ga_analyst: 4, support: 5 };

/**
 * "Your way to the hiring manager" for one opening (roleGroup: the job's; null on a program page, where the
 * head coach hires the staff and the athletic director is also involved): who hires, up to three introduction
 * paths to the hiring manager and the best one to each other person involved, every step a real overlap with
 * where and when; the people at the school the viewer already shares a staff with; and, when the hiring
 * manager is beyond three steps, the shortest route there is plus the viewer's other ways in at the school.
 * One reach (cached per viewer) and one person/route query for everything.
 */
export async function getHiringPaths(orgId: string, roleGroup: string | null, viewerId: string | null): Promise<HiringPaths> {
  const staff = (await getHiringStaff([orgId])).get(orgId);
  const plan = hiringRoles(roleGroup, staff);
  const refs = [plan.manager, ...plan.also].filter((x): x is NonNullable<typeof x> => !!x);
  if (!viewerId) {
    const views = await fetchPersonViews(refs.map((r) => r.personId));
    const target = (r: (typeof refs)[number] | null): IntroTarget | null => {
      const v = r && views.get(r.personId);
      if (!r || !v || v.isDemo) return null;
      const { isDemo, ...person } = v;
      void isDemo;
      return { person, role: r.role, title: r.title ?? person.title, degree: null, paths: [], nearest: null };
    };
    return { manager: target(plan.manager), also: plan.also.map(target).filter((x): x is IntroTarget => !!x), known: [], wayIn: null, nearest: [] };
  }

  const [{ graph, reach }, school] = await Promise.all([getReach(viewerId), schoolPeople(orgId)]);
  const isRef = (id: string) => refs.some((r) => r.personId === id);
  const pathsTo = new Map<string, Path[]>();
  refs.forEach((r, i) => {
    if (r.personId === viewerId) return;
    // Three routes to the hiring manager, the best one to each other person involved.
    const found = introPaths(graph, reach, r.personId, { max: i === 0 && plan.manager ? 3 : 1 });
    if (found.length) pathsTo.set(r.personId, found);
  });
  // People at the school the viewer is linked with directly: administrators and the head coach first.
  const known = school
    .filter((s) => s.id !== viewerId && reach.dist.get(s.id) === 1 && !isRef(s.id))
    .map((s) => ({ ...s, path: introPaths(graph, reach, s.id, { max: 1 })[0] }))
    .filter((s) => !!s.path)
    .sort((a, b) => (KNOWN_RANK[a.roleGroup ?? ""] ?? 6) - (KNOWN_RANK[b.roleGroup ?? ""] ?? 6) || b.path.strength - a.path.strength || a.id.localeCompare(b.id));
  const managerReached = !!plan.manager && pathsTo.has(plan.manager.personId);
  const anyoneReached = school.some((s) => s.id !== viewerId && reach.dist.has(s.id));
  // Beyond three steps: the shortest route there is (cached wide reach), for the people involved and, when no
  // one at the school is within three steps, the nearest few others there.
  const far = refs.some((r) => r.personId !== viewerId && !pathsTo.has(r.personId)) || !anyoneReached ? await getFarReach(viewerId) : null;
  const nearestTo = new Map<string, Path>();
  for (const r of refs) {
    const near = far && !pathsTo.has(r.personId) ? nearestRoute(far, r.personId) : null;
    if (near) nearestTo.set(r.personId, near);
  }
  const nearestOthers =
    far && !anyoneReached
      ? school
          .filter((s) => s.id !== viewerId && !isRef(s.id))
          .map((s) => ({ ...s, path: nearestRoute(far, s.id) }))
          .filter((s): s is typeof s & { path: Path } => !!s.path)
          .sort((a, b) => pathOrder(a.path, b.path) || (KNOWN_RANK[a.roleGroup ?? ""] ?? 6) - (KNOWN_RANK[b.roleGroup ?? ""] ?? 6))
          .slice(0, 3)
      : [];
  const [views, wayIn] = await Promise.all([
    routeViews([...[...pathsTo.values()].flat(), ...nearestTo.values(), ...known.map((k) => k.path), ...nearestOthers.map((n) => n.path)], refs.map((r) => r.personId)),
    // Other ways in at the school only matter when the hiring manager is out of reach (same arguments as the
    // program page's rail card, so the two share one request-cached result).
    managerReached ? Promise.resolve(null) : getWayIn(viewerId, orgId),
  ]);
  const key = (nodes: string[]) => nodes.join(">");
  const byKey = new Map(views.map((v) => [key(v.people.map((p) => p.id)), v]));
  const routes = (ps: Path[] | undefined) => (ps ?? []).map((p) => byKey.get(key(p.nodes))).filter((r): r is RouteView => !!r);
  const people = await fetchPersonViews(refs.map((r) => r.personId));
  const target = (r: (typeof refs)[number] | null): IntroTarget | null => {
    const v = r && people.get(r.personId);
    if (!r || !v || v.isDemo) return null;
    const { isDemo, ...person } = v;
    void isDemo;
    const paths = routes(pathsTo.get(r.personId));
    const near = nearestTo.get(r.personId);
    return {
      person,
      role: r.role,
      title: r.title ?? person.title,
      degree: (reach.dist.get(r.personId) as Degree | undefined) ?? null,
      paths,
      nearest: near ? (byKey.get(key(near.nodes)) ?? null) : null,
    };
  };
  return {
    manager: target(plan.manager),
    also: plan.also.map(target).filter((x): x is IntroTarget => !!x),
    known: known
      .map((k) => {
        const route = byKey.get(key(k.path.nodes));
        return route ? { person: route.people[route.people.length - 1], label: k.label, route } : null;
      })
      .filter((x): x is KnownPerson => !!x),
    wayIn,
    nearest: nearestOthers
      .map((n) => {
        const route = byKey.get(key(n.path.nodes));
        return route ? { person: route.people[route.people.length - 1], label: n.label, route } : null;
      })
      .filter((x): x is HiringPaths["nearest"][number] => !!x),
  };
}
