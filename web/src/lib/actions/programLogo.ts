"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { LOGO_MAX_BYTES } from "@/lib/logo-upload";
import { ensureDemoScope, readDemoScope } from "@/lib/demo-scope";
import { canManageProgramLogo } from "@/lib/queries/programLogo";
import { deleteProgramLogo, NOT_ALLOWED, storeProgramLogo, type LogoUploadResult } from "@/lib/programLogoStore";
import { getSession } from "@/lib/session";

/*
 * Program logo upload (the program page's Logo dialog). Only the program's own account may upload: an
 * employer account tied to the program (the demo athletic director for Pacific (OR)) or an admin. As with
 * profile edits, an upload from a demo account is scoped to the browser that made it and shown only there,
 * so no real program's public logo changes from the demo (lib/demo-scope.ts).
 */

const OrgId = z.string().min(1).max(64);

export async function uploadProgramLogo(form: FormData): Promise<LogoUploadResult> {
  const session = await getSession();
  if (!session) return { ok: false, error: "Pick a demo account in the Me menu first." };
  const orgId = OrgId.safeParse(form.get("orgId"));
  if (!orgId.success) return { ok: false, error: "That program wasn't found." };
  if (!canManageProgramLogo(session.user, orgId.data)) return { ok: false, error: NOT_ALLOWED };
  const file = form.get("file");
  if (!(file instanceof File) || file.size === 0) return { ok: false, error: "Choose an image file." };
  if (file.size > LOGO_MAX_BYTES) return { ok: false, error: "That file is over 1 MB. Use a smaller PNG, SVG or WebP." };
  const bytes = new Uint8Array(await file.arrayBuffer());
  const scope = session.user.isDemo ? await ensureDemoScope() : null;
  const res = await storeProgramLogo({ user: session.user, orgId: orgId.data, bytes, fileName: file.name, scope });
  if (res.ok && res.slug) revalidatePath(`/programs/${res.slug}`);
  if (!res.ok) return res;
  return { ok: true, url: res.url, tile: res.tile, scoped: res.scoped };
}

export async function removeProgramLogo(rawOrgId: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const session = await getSession();
  if (!session) return { ok: false, error: "Pick a demo account in the Me menu first." };
  const orgId = OrgId.safeParse(rawOrgId);
  if (!orgId.success) return { ok: false, error: "That program wasn't found." };
  const scope = session.user.isDemo ? await readDemoScope() : null;
  const res = await deleteProgramLogo({ user: session.user, orgId: orgId.data, scope });
  if (!res.ok) return res;
  revalidatePath(`/programs/${res.slug}`);
  return { ok: true };
}
