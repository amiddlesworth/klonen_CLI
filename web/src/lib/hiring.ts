/*
 * Who hires for a football opening. Pure: unit-tested (lib/__tests__/hiring.test.ts) and shared by the job
 * pages, job cards and recommended openings.
 *
 * - Head coach opening: the athletic director is the hiring manager. A football sport administrator named
 *   by the school (a deputy or senior associate AD) is also involved.
 * - Every other opening (assistants, coordinators, staff): the program's current head coach is the hiring
 *   manager, and the athletic director, who approves the hire, is also involved. With no head coach on the
 *   staff page, the AD is the hiring manager.
 * Several ADs at one school (co-directors) all count; the first (by id) leads, the rest are also involved.
 */

export type HiringRole = "athletic_director" | "football_administrator" | "head_coach";

export const HIRING_ROLE_LABEL: Record<HiringRole, string> = {
  athletic_director: "Athletic director",
  football_administrator: "Football sport administrator",
  head_coach: "Head coach",
};

export type HiringStaff = {
  athleticDirectors: { personId: string; title: string | null }[];
  footballAdministrators: { personId: string; title: string | null }[];
  headCoaches: { personId: string; title: string | null }[];
};

export type HiringRef = { personId: string; title: string | null; role: HiringRole };
export type HiringPlan = { manager: HiringRef | null; also: HiringRef[] };

export function hiringRoles(jobRoleGroup: string | null | undefined, staff: HiringStaff | undefined): HiringPlan {
  if (!staff) return { manager: null, also: [] };
  const ads = staff.athleticDirectors.map((a) => ({ ...a, role: "athletic_director" as const }));
  const fsas = staff.footballAdministrators.map((a) => ({ ...a, role: "football_administrator" as const }));
  const hcs = staff.headCoaches.map((a) => ({ ...a, role: "head_coach" as const }));
  const seen = new Set<string>();
  const uniq = (rows: HiringRef[]) =>
    rows.filter((r) => {
      if (seen.has(r.personId)) return false;
      seen.add(r.personId);
      return true;
    });
  if (jobRoleGroup === "head_coach" || !hcs.length) {
    const ordered = uniq([...ads, ...fsas]);
    const manager = ordered.find((r) => r.role === "athletic_director") ?? null;
    return { manager, also: ordered.filter((r) => r !== manager) };
  }
  const ordered = uniq([hcs[0], ...ads, ...fsas]);
  return { manager: ordered[0], also: ordered.slice(1) };
}
