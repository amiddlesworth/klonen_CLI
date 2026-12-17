import "server-only";
import { and, count, eq, isNotNull, isNull, lt } from "drizzle-orm";
import { db } from "@/db";
import { organizations, programLogos, users } from "@/db/schema";
import { processLogoUpload } from "@/lib/logo-upload";
import { canManageProgramLogo, programLogoUrl } from "@/lib/queries/programLogo";

/*
 * Stores and removes program logo uploads. Called by the server actions in lib/actions/programLogo.ts
 * (which take the user from the session and the scope from lib/demo-scope.ts) and by tests. Not a
 * "use server" module: nothing here can be called from the browser directly.
 */

const DAY_MS = 86_400_000;
/** Demo uploads are deleted this long after they were made. */
export const DEMO_LOGO_TTL_MS = 30 * DAY_MS;
/** Demo uploads all browsers together may hold (a client that drops its cookie gets a fresh scope). */
export const DEMO_LOGO_LIMIT = 500;

export type LogoUploadResult = { ok: true; url: string; tile: string; scoped: boolean } | { ok: false; error: string };
type Uploader = Pick<typeof users.$inferSelect, "id" | "kind" | "orgId" | "isDemo">;

export const NOT_ALLOWED = "Only the program's own account can change its logo.";
const FULL = "The demo is full right now. Try again later.";
const FAILED = "We couldn't save that. Try again.";

export async function purgeExpiredDemoLogos(now = new Date()) {
  await db.delete(programLogos).where(and(isNotNull(programLogos.demoScope), lt(programLogos.createdAt, new Date(now.getTime() - DEMO_LOGO_TTL_MS))));
}

async function registryProgram(orgId: string) {
  const [org] = await db
    .select({ id: organizations.id, slug: organizations.slug, logoUrl: organizations.logoUrl, logoTile: organizations.logoTile, logoSource: organizations.logoSource })
    .from(organizations)
    .where(and(eq(organizations.id, orgId), eq(organizations.inRegistry, true)))
    .limit(1);
  return org ?? null;
}

/**
 * Saves an uploaded logo for a program. `scope` is the uploading browser's demo scope for a demo
 * account (the upload is shown only there) and null for the program's own real account (the upload
 * becomes the program's logo everywhere, source "user_upload", replacing the school-site or Commons logo,
 * which is kept on the row to restore on removal).
 */
export async function storeProgramLogo(input: { user: Uploader; orgId: string; bytes: Uint8Array; fileName?: string | null; scope: string | null }): Promise<LogoUploadResult & { slug?: string }> {
  const { user, orgId, bytes, scope } = input;
  if (!canManageProgramLogo(user, orgId)) return { ok: false, error: NOT_ALLOWED };
  if (user.isDemo && !scope) return { ok: false, error: FAILED }; // a demo upload is always browser-scoped
  const org = await registryProgram(orgId);
  if (!org) return { ok: false, error: "That program wasn't found." };
  const processed = await processLogoUpload(bytes);
  if ("error" in processed) return { ok: false, error: processed.error };
  const fileName = (input.fileName ?? "").replace(/[^\w .()-]+/g, "").slice(0, 120) || null;
  const values = {
    orgId,
    demoScope: scope,
    source: "user_upload",
    uploadedByUserId: user.id,
    kind: processed.kind,
    contentType: processed.contentType,
    data: processed.data.toString("base64"),
    bytes: processed.data.length,
    tile: processed.tile,
    fileName,
  };
  try {
    if (scope) {
      await purgeExpiredDemoLogos();
      const [live] = await db.select({ n: count() }).from(programLogos).where(isNotNull(programLogos.demoScope));
      const [mine] = await db.select({ id: programLogos.id }).from(programLogos).where(and(eq(programLogos.orgId, orgId), eq(programLogos.demoScope, scope))).limit(1);
      if (!mine && (live?.n ?? 0) >= DEMO_LOGO_LIMIT) return { ok: false, error: FULL };
      const row = await db.transaction(async (tx) => {
        await tx.delete(programLogos).where(and(eq(programLogos.orgId, orgId), eq(programLogos.demoScope, scope)));
        const [r] = await tx.insert(programLogos).values(values).returning({ id: programLogos.id });
        return r;
      });
      return { ok: true, url: programLogoUrl(row.id), tile: processed.tile, scoped: true, slug: org.slug };
    }
    const row = await db.transaction(async (tx) => {
      const [prev] = await tx.select().from(programLogos).where(and(eq(programLogos.orgId, orgId), isNull(programLogos.demoScope))).limit(1);
      // What the upload replaces: the pipeline's logo, kept from the first upload on.
      const previous = prev
        ? { previousLogoUrl: prev.previousLogoUrl, previousLogoTile: prev.previousLogoTile, previousLogoSource: prev.previousLogoSource }
        : { previousLogoUrl: org.logoUrl, previousLogoTile: org.logoTile, previousLogoSource: org.logoSource };
      await tx.delete(programLogos).where(and(eq(programLogos.orgId, orgId), isNull(programLogos.demoScope)));
      const [r] = await tx.insert(programLogos).values({ ...values, ...previous }).returning({ id: programLogos.id });
      await tx.update(organizations).set({ logoUrl: programLogoUrl(r.id), logoTile: processed.tile, logoSource: "user_upload" }).where(eq(organizations.id, orgId));
      return r;
    });
    return { ok: true, url: programLogoUrl(row.id), tile: processed.tile, scoped: false, slug: org.slug };
  } catch (e) {
    console.error("programLogo:", e instanceof Error ? e.message : e);
    return { ok: false, error: FAILED };
  }
}

/** Removes the upload (this browser's demo one, or the program's public one, restoring the logo it replaced). */
export async function deleteProgramLogo(input: { user: Uploader; orgId: string; scope: string | null }): Promise<{ ok: true; slug: string } | { ok: false; error: string }> {
  const { user, orgId, scope } = input;
  if (!canManageProgramLogo(user, orgId)) return { ok: false, error: NOT_ALLOWED };
  const org = await registryProgram(orgId);
  if (!org) return { ok: false, error: "That program wasn't found." };
  if (user.isDemo) {
    if (scope) await db.delete(programLogos).where(and(eq(programLogos.orgId, orgId), eq(programLogos.demoScope, scope)));
    return { ok: true, slug: org.slug };
  }
  await db.transaction(async (tx) => {
    const [prev] = await tx.select().from(programLogos).where(and(eq(programLogos.orgId, orgId), isNull(programLogos.demoScope))).limit(1);
    if (!prev) return;
    await tx.delete(programLogos).where(eq(programLogos.id, prev.id));
    await tx
      .update(organizations)
      .set({ logoUrl: prev.previousLogoUrl, logoTile: prev.previousLogoTile, logoSource: prev.previousLogoSource })
      .where(eq(organizations.id, orgId));
  });
  return { ok: true, slug: org.slug };
}
