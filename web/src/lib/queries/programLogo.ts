import "server-only";
import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { programLogos, users } from "@/db/schema";
import { currentDemoScope } from "@/lib/demo-scope";

/*
 * Logos uploaded for a program by its own account (lib/actions/programLogo.ts). A non-demo upload is
 * also written to organizations.logo_url, so every list shows it; a demo upload belongs to one browser
 * and is shown only there, on the program page and in the Logo dialog.
 */

export type ProgramLogoRow = { id: number; orgId: string; demoScope: string | null; kind: string; contentType: string; data: string; tile: string };

/** Who may upload a logo for a program: its own program account (an employer account tied to it, the
 * demo athletic director included) or an admin account. */
export function canManageProgramLogo(user: Pick<typeof users.$inferSelect, "kind" | "orgId"> | null | undefined, orgId: string): boolean {
  if (!user) return false;
  if (user.kind === "admin") return true;
  return user.kind === "employer" && !!user.orgId && user.orgId === orgId;
}

/** The URL a stored upload is served from (the id changes on every upload, so caches never go stale). */
export function programLogoUrl(id: number): string {
  return `/api/program-logo/${id}`;
}

/** This browser's demo upload for the program, if any (shown in place of the public logo, only here). */
export async function getScopedProgramLogo(orgId: string): Promise<{ url: string; tile: string } | null> {
  const scope = await currentDemoScope();
  if (!scope) return null;
  const [row] = await db
    .select({ id: programLogos.id, tile: programLogos.tile })
    .from(programLogos)
    .where(and(eq(programLogos.orgId, orgId), eq(programLogos.demoScope, scope)))
    .limit(1);
  return row ? { url: programLogoUrl(row.id), tile: row.tile } : null;
}

/** The program's public (non-demo) upload, if any. */
export async function getPublicProgramLogo(orgId: string) {
  const [row] = await db.select().from(programLogos).where(and(eq(programLogos.orgId, orgId), isNull(programLogos.demoScope))).limit(1);
  return row ?? null;
}

/**
 * One stored upload for serving: public rows to everyone, a demo row only to the browser that made it.
 * Null otherwise (the route answers 404, so a demo upload's id reveals nothing to anyone else).
 */
export async function readProgramLogoForViewer(id: number, viewerScope: string | null): Promise<ProgramLogoRow | null> {
  const [row] = await db
    .select({
      id: programLogos.id,
      orgId: programLogos.orgId,
      demoScope: programLogos.demoScope,
      kind: programLogos.kind,
      contentType: programLogos.contentType,
      data: programLogos.data,
      tile: programLogos.tile,
    })
    .from(programLogos)
    .where(eq(programLogos.id, id))
    .limit(1);
  if (!row) return null;
  if (row.demoScope && row.demoScope !== viewerScope) return null;
  return row;
}
