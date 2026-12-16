"use server";
import { revalidatePath } from "next/cache";
import { and, asc, count, eq, isNotNull, isNull, lt, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { coachStints, profileEdits, tenures } from "@/db/schema";
import { editsAreDemoScoped, roleGroupFor, unitFor } from "@/components/profile/edits";
import { CURRENT_SEASON } from "@/lib/brand";
import { ensureDemoScope } from "@/lib/demo-scope";
import { findOrganizationByExactName, getOrganizationRef, searchOrganizations as searchOrgs, type OrgOption } from "@/lib/queries/profileEdits";
import { getSession } from "@/lib/session";

/*
 * Edit profile (/in/[slug]/edit). Only the coach session edits, and only its own profile. Edits never touch
 * the sourced record (people, tenures): they go to profile_edits and coach_stints (source "coach").
 *
 * The coach demo is a real coach whose public record stays unclaimed, so edits made from a demo account are
 * scoped to the browser that made them (lib/demo-scope.ts) and shown only in its owner view. A claimed,
 * non-demo coach's edits (demo_scope null) are the public profile.
 */

export type EditResult = { ok: true } | { ok: false; error: string; field?: string };

const DAY_MS = 86_400_000;
/** Demo edits are deleted this long after their last write. */
const DEMO_EDIT_TTL_MS = 30 * DAY_MS;
/** Demo edit sets all browsers together may hold (a client that drops its cookie gets a fresh scope). */
const DEMO_EDIT_LIMIT = 2_000;
/** Stints one profile may hold. */
const STINT_LIMIT = 80;

type Owner = { personId: string; slug: string; userId: string; scope: string | null };

async function owner(): Promise<Owner | { error: string }> {
  const session = await getSession();
  if (session?.user.kind !== "coach" || !session.person) return { error: "Switch to the coach demo account to edit this profile." };
  const { person, user } = session;
  const scope = editsAreDemoScoped(user, person) ? await ensureDemoScope() : null;
  return { personId: person.id, slug: person.slug, userId: user.id, scope };
}

const scopeIs = (scope: string | null) => (scope ? eq(profileEdits.demoScope, scope) : isNull(profileEdits.demoScope));
const stintScopeIs = (scope: string | null) => (scope ? eq(coachStints.demoScope, scope) : isNull(coachStints.demoScope));

async function purgeExpiredDemoEdits(now = new Date()) {
  const cutoff = new Date(now.getTime() - DEMO_EDIT_TTL_MS);
  await db.delete(profileEdits).where(and(isNotNull(profileEdits.demoScope), lt(profileEdits.updatedAt, cutoff)));
  await db.execute(sql`
    delete from ${coachStints} s where s.demo_scope is not null and not exists (
      select 1 from ${profileEdits} e where e.person_id = s.person_id and e.demo_scope = s.demo_scope)`);
}

/** This owner's edit row, made on the first edit. Null when the demo is full. */
async function editRow(o: Owner): Promise<{ id: number; experienceEdited: boolean } | null> {
  const find = async () =>
    (
      await db
        .select({ id: profileEdits.id, experienceEdited: profileEdits.experienceEdited })
        .from(profileEdits)
        .where(and(eq(profileEdits.personId, o.personId), scopeIs(o.scope)))
        .limit(1)
    )[0] ?? null;
  const existing = await find();
  if (existing) return existing;
  if (o.scope) {
    await purgeExpiredDemoEdits();
    const [live] = await db.select({ n: count() }).from(profileEdits).where(isNotNull(profileEdits.demoScope));
    if ((live?.n ?? 0) >= DEMO_EDIT_LIMIT) return null;
  }
  await db.insert(profileEdits).values({ personId: o.personId, demoScope: o.scope, editedByUserId: o.userId }).onConflictDoNothing();
  return find();
}

async function touch(rowId: number, o: Owner, patch: Partial<typeof profileEdits.$inferInsert> = {}) {
  await db
    .update(profileEdits)
    .set({ ...patch, editedByUserId: o.userId, updatedAt: new Date() })
    .where(eq(profileEdits.id, rowId));
}

function done(o: Owner): EditResult {
  revalidatePath(`/in/${o.slug}`);
  revalidatePath(`/in/${o.slug}/edit`);
  return { ok: true };
}

const FULL = "The demo is full right now. Try again later.";
const FAILED = "We couldn't save that. Try again.";

/* ------------------------------------------------------------ About, headline */

const IntroInput = z.object({
  about: z.string().max(2600),
  headline: z.string().max(120),
});

/** Saves the coach's About (replaces the quoted staff bio) and headline. Empty clears either. */
export async function saveIntro(input: z.input<typeof IntroInput>): Promise<EditResult> {
  const o = await owner();
  if ("error" in o) return { ok: false, error: o.error };
  const parsed = IntroInput.safeParse(input);
  if (!parsed.success) {
    const field = String(parsed.error.issues[0]?.path[0] ?? "");
    return { ok: false, field, error: field === "headline" ? "Keep the headline under 120 characters." : "Keep the About under 2,600 characters." };
  }
  const about = parsed.data.about.trim().replace(/\r\n/g, "\n").replace(/\n{3,}/g, "\n\n") || null;
  const headline = parsed.data.headline.trim().replace(/\s+/g, " ") || null;
  try {
    const row = await editRow(o);
    if (!row) return { ok: false, error: FULL };
    await touch(row.id, o, { about, headline });
  } catch (e) {
    console.error("profileEdits:", e instanceof Error ? e.message : e);
    return { ok: false, error: FAILED };
  }
  return done(o);
}

/* ------------------------------------------------------------------ Stints */

/**
 * On the first Experience edit, copies the sourced coaching stints into coach_stints (in the profile's
 * order), so every later edit changes the coach's copy and never the sourced record.
 */
async function ensureCopied(o: Owner): Promise<number | null> {
  const row = await editRow(o);
  if (!row) return null;
  if (row.experienceEdited) return row.id;
  await db.transaction(async (tx) => {
    // Re-check inside the transaction: two first edits racing copy once.
    const [fresh] = await tx.select({ e: profileEdits.experienceEdited }).from(profileEdits).where(eq(profileEdits.id, row.id)).for("update");
    if (fresh?.e) return;
    // Named columns only: a column another change adds to tenures may not be pushed yet.
    const rows = await tx
      .select({
        id: tenures.id,
        orgId: tenures.orgId,
        role: tenures.role,
        roleGroup: tenures.roleGroup,
        unit: tenures.unit,
        sport: tenures.sport,
        startYear: tenures.startYear,
        endYear: tenures.endYear,
        isCurrent: tenures.isCurrent,
      })
      .from(tenures)
      .where(and(eq(tenures.personId, o.personId), eq(tenures.asPlayer, false), sql`${tenures.roleGroup} <> 'player'`))
      .orderBy(asc(tenures.sortOrder));
    await tx.delete(coachStints).where(and(eq(coachStints.personId, o.personId), stintScopeIs(o.scope)));
    if (rows.length) {
      await tx.insert(coachStints).values(
        rows.map((t, i) => ({
          personId: o.personId,
          demoScope: o.scope,
          orgId: t.orgId,
          role: t.role,
          roleGroup: t.roleGroup === "player" ? "other" : t.roleGroup,
          unit: t.unit,
          sport: t.sport,
          startYear: t.startYear,
          endYear: t.endYear,
          isCurrent: t.isCurrent,
          position: (i + 1) * 10,
          fromTenureId: t.id,
        })),
      );
    }
    await tx.update(profileEdits).set({ experienceEdited: true, updatedAt: new Date(), editedByUserId: o.userId }).where(eq(profileEdits.id, row.id));
  });
  return row.id;
}

const Ref = z.object({ kind: z.enum(["coach", "tenure"]), id: z.number().int().positive() });
type StintRef = z.infer<typeof Ref>;

/** The coach stint a ref names, in this owner's scope (a sourced stint's ref names its copy). */
async function resolve(o: Owner, ref: StintRef) {
  const where =
    ref.kind === "coach"
      ? and(eq(coachStints.id, ref.id), eq(coachStints.personId, o.personId), stintScopeIs(o.scope))
      : and(eq(coachStints.fromTenureId, ref.id), eq(coachStints.personId, o.personId), stintScopeIs(o.scope));
  const [row] = await db.select().from(coachStints).where(where).limit(1);
  return row ?? null;
}

/** Positions 10, 20, 30… in the given order. */
async function renumber(o: Owner, ids: number[]) {
  await db.transaction(async (tx) => {
    for (const [i, id] of ids.entries()) {
      await tx.update(coachStints).set({ position: (i + 1) * 10 }).where(and(eq(coachStints.id, id), eq(coachStints.personId, o.personId)));
    }
  });
}

async function orderedIds(o: Owner): Promise<{ id: number; startYear: number | null; isCurrent: boolean }[]> {
  return db
    .select({ id: coachStints.id, startYear: coachStints.startYear, isCurrent: coachStints.isCurrent })
    .from(coachStints)
    .where(and(eq(coachStints.personId, o.personId), stintScopeIs(o.scope)))
    .orderBy(asc(coachStints.position), asc(coachStints.id));
}

const year = z.number().int().min(1950).max(CURRENT_SEASON);

const StintInput = z
  .object({
    ref: Ref.nullable(),
    orgId: z.string().min(1).max(64).nullable(),
    orgName: z.string().trim().max(120),
    role: z.string().trim().min(2, "Add a title.").max(120, "Keep the title under 120 characters."),
    startYear: year.nullable(),
    endYear: year.nullable(),
    isCurrent: z.boolean(),
  })
  .superRefine((v, ctx) => {
    if (!v.orgId && v.orgName.length < 2) ctx.addIssue({ code: "custom", path: ["org"], message: "Choose a program or type its name." });
    if (v.startYear == null && !v.ref) ctx.addIssue({ code: "custom", path: ["startYear"], message: "Choose the first season." });
    if (!v.isCurrent && v.endYear == null && v.startYear != null) ctx.addIssue({ code: "custom", path: ["endYear"], message: "Choose the last season, or mark it as your current role." });
    if (v.startYear != null && v.endYear != null && !v.isCurrent && v.endYear < v.startYear)
      ctx.addIssue({ code: "custom", path: ["endYear"], message: "The last season can't be before the first." });
  });

/** Adds a stint (ref null) or changes one. The stint becomes coach-provided unless it still matches its source. */
export async function saveStint(input: z.input<typeof StintInput>): Promise<EditResult> {
  const o = await owner();
  if ("error" in o) return { ok: false, error: o.error };
  const parsed = StintInput.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return { ok: false, field: String(issue?.path[0] ?? ""), error: issue?.message ?? "Check the stint and try again." };
  }
  const v = parsed.data;
  if (v.orgId && !(await getOrganizationRef(v.orgId))) return { ok: false, field: "org", error: "That program couldn't be found. Choose another or type its name." };
  // A name typed exactly as a listed program's, without picking it from the list, links to that program
  // (its page, badges and grouping) rather than being saved as free text.
  if (!v.orgId) {
    const match = await findOrganizationByExactName(v.orgName).catch(() => null);
    if (match) v.orgId = match.id;
  }
  const values = {
    orgId: v.orgId,
    orgName: v.orgId ? null : v.orgName.replace(/\s+/g, " "),
    role: v.role.replace(/\s+/g, " "),
    roleGroup: roleGroupFor(v.role),
    unit: unitFor(v.role),
    startYear: v.startYear,
    endYear: v.isCurrent ? null : v.endYear,
    isCurrent: v.isCurrent,
    updatedAt: new Date(),
  };
  try {
    const rowId = await ensureCopied(o);
    if (rowId == null) return { ok: false, error: FULL };
    if (v.ref) {
      const stint = await resolve(o, v.ref);
      if (!stint) return { ok: false, error: "That stint couldn't be found. Reload the page and try again." };
      // An unchanged title keeps the role group and unit it had (from the source, for a copied stint).
      const same = stint.role.trim() === values.role;
      await db
        .update(coachStints)
        .set(same ? { ...values, roleGroup: stint.roleGroup, unit: stint.unit } : values)
        .where(eq(coachStints.id, stint.id));
    } else {
      const list = await orderedIds(o);
      if (list.length >= STINT_LIMIT) return { ok: false, error: `A profile can list up to ${STINT_LIMIT} stints.` };
      const [made] = await db
        .insert(coachStints)
        .values({ personId: o.personId, demoScope: o.scope, ...values, position: 0 })
        .returning({ id: coachStints.id });
      // Newest first: before the first stint that started earlier (a current role goes to the top).
      const at = values.isCurrent ? 0 : list.findIndex((s) => !s.isCurrent && s.startYear != null && values.startYear != null && s.startYear < values.startYear);
      const ids = list.map((s) => s.id);
      ids.splice(at < 0 ? ids.length : at, 0, made.id);
      await renumber(o, ids);
    }
    await touch(rowId, o);
  } catch (e) {
    console.error("profileEdits:", e instanceof Error ? e.message : e);
    return { ok: false, error: FAILED };
  }
  return done(o);
}

/** Hides a stint from the profile, or shows it again. Hidden stints stay in the edit list. */
export async function setStintHidden(input: { ref: StintRef; hidden: boolean }): Promise<EditResult> {
  const o = await owner();
  if ("error" in o) return { ok: false, error: o.error };
  const parsed = z.object({ ref: Ref, hidden: z.boolean() }).safeParse(input);
  if (!parsed.success) return { ok: false, error: "That stint couldn't be found." };
  try {
    const rowId = await ensureCopied(o);
    if (rowId == null) return { ok: false, error: FULL };
    const stint = await resolve(o, parsed.data.ref);
    if (!stint) return { ok: false, error: "That stint couldn't be found. Reload the page and try again." };
    await db.update(coachStints).set({ hidden: parsed.data.hidden, updatedAt: new Date() }).where(eq(coachStints.id, stint.id));
    await touch(rowId, o);
  } catch (e) {
    console.error("profileEdits:", e instanceof Error ? e.message : e);
    return { ok: false, error: FAILED };
  }
  return done(o);
}

/** Moves a stint one place up or down in the list. */
export async function moveStint(input: { ref: StintRef; direction: "up" | "down" }): Promise<EditResult> {
  const o = await owner();
  if ("error" in o) return { ok: false, error: o.error };
  const parsed = z.object({ ref: Ref, direction: z.enum(["up", "down"]) }).safeParse(input);
  if (!parsed.success) return { ok: false, error: "That stint couldn't be found." };
  try {
    const rowId = await ensureCopied(o);
    if (rowId == null) return { ok: false, error: FULL };
    const stint = await resolve(o, parsed.data.ref);
    if (!stint) return { ok: false, error: "That stint couldn't be found. Reload the page and try again." };
    const ids = (await orderedIds(o)).map((s) => s.id);
    const i = ids.indexOf(stint.id);
    const j = parsed.data.direction === "up" ? i - 1 : i + 1;
    if (i < 0 || j < 0 || j >= ids.length) return { ok: true };
    [ids[i], ids[j]] = [ids[j], ids[i]];
    await renumber(o, ids);
    await touch(rowId, o);
  } catch (e) {
    console.error("profileEdits:", e instanceof Error ? e.message : e);
    return { ok: false, error: FAILED };
  }
  return done(o);
}

/** Deletes a stint the coach added. A stint from the source can only be hidden. */
export async function deleteStint(input: { ref: StintRef }): Promise<EditResult> {
  const o = await owner();
  if ("error" in o) return { ok: false, error: o.error };
  const parsed = z.object({ ref: Ref }).safeParse(input);
  if (!parsed.success || parsed.data.ref.kind !== "coach") return { ok: false, error: "Only stints you added can be deleted. Hide this one instead." };
  try {
    const stint = await resolve(o, parsed.data.ref);
    if (!stint) return { ok: false, error: "That stint couldn't be found. Reload the page and try again." };
    if (stint.fromTenureId != null) return { ok: false, error: "Only stints you added can be deleted. Hide this one instead." };
    await db.delete(coachStints).where(eq(coachStints.id, stint.id));
    const row = await editRow(o);
    if (row) await touch(row.id, o);
  } catch (e) {
    console.error("profileEdits:", e instanceof Error ? e.message : e);
    return { ok: false, error: FAILED };
  }
  return done(o);
}

/** Puts the Experience list back to what the sources say (About and headline stay). */
export async function resetExperience(): Promise<EditResult> {
  const o = await owner();
  if ("error" in o) return { ok: false, error: o.error };
  try {
    await db.transaction(async (tx) => {
      await tx.delete(coachStints).where(and(eq(coachStints.personId, o.personId), stintScopeIs(o.scope)));
      await tx
        .update(profileEdits)
        .set({ experienceEdited: false, updatedAt: new Date(), editedByUserId: o.userId })
        .where(and(eq(profileEdits.personId, o.personId), scopeIs(o.scope)));
    });
  } catch (e) {
    console.error("profileEdits:", e instanceof Error ? e.message : e);
    return { ok: false, error: FAILED };
  }
  return done(o);
}

/** Organizations for the stint form's picker. Coach session only. */
export async function findOrganizations(q: string): Promise<OrgOption[]> {
  const session = await getSession();
  if (session?.user.kind !== "coach") return [];
  const parsed = z.string().max(100).safeParse(q);
  if (!parsed.success) return [];
  try {
    return await searchOrgs(parsed.data);
  } catch {
    return [];
  }
}
