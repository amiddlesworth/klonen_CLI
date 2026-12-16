import "server-only";
import { cache } from "react";
import { and, eq, gt, isNull, sql } from "drizzle-orm";
import type { AvailabilityAudience } from "@/lib/format";
import { db } from "@/db";
import { availability, messages, notifications, organizations, people, users } from "@/db/schema";
import { currentDemoScope, messageVisibleTo } from "@/lib/demo-scope";
import { DEMO_USER_ID, type DemoRole } from "@/lib/session";

/**
 * Unread counts for the nav badges. Messages count only when this browser may see them (seeded, or
 * written in this browser's demo scope), so another visitor's private demo messages never move it.
 * Notifications count when unread and newer than this browser's last visit to /notifications
 * (`notificationsSeenAt`, lib/notifications-seen.ts): visiting the page clears the badge.
 */
export async function getShellCounts(userId: string, notificationsSeenAt: Date | null = null): Promise<{ unreadMessages: number; newNotifications: number }> {
  const scope = await currentDemoScope();
  const [[m], [n]] = await Promise.all([
    db
      .select({ n: sql<number>`count(*)::int` })
      .from(messages)
      .where(and(eq(messages.toUserId, userId), isNull(messages.readAt), messageVisibleTo(scope))),
    db
      .select({ n: sql<number>`count(*)::int` })
      .from(notifications)
      .where(and(eq(notifications.userId, userId), isNull(notifications.readAt), notificationsSeenAt ? gt(notifications.createdAt, notificationsSeenAt) : undefined)),
  ]);
  return { unreadMessages: m?.n ?? 0, newNotifications: n?.n ?? 0 };
}

export type DemoAccount = { role: DemoRole; name: string; detail: string | null; org: string | null };

/**
 * The demo accounts offered by the demo switcher, with a one-line description each. Cached per
 * request: the shell and the page both ask.
 */
export const getDemoAccounts = cache(async function getDemoAccounts(): Promise<DemoAccount[]> {
  const rows = await db
    .select({
      id: users.id,
      name: users.name,
      personTitle: people.currentTitle,
      orgShortName: organizations.shortName,
    })
    .from(users)
    .leftJoin(people, eq(people.id, users.personId))
    .leftJoin(organizations, sql`${organizations.id} = coalesce(${users.orgId}, ${people.currentOrgId})`)
    .where(eq(users.isDemo, true));
  const byId = new Map(rows.map((r) => [r.id, r]));
  return (Object.keys(DEMO_USER_ID) as DemoRole[]).flatMap((role) => {
    const r = byId.get(DEMO_USER_ID[role]);
    if (!r) return [];
    const detail = role === "coach" ? [r.personTitle, r.orgShortName].filter(Boolean).join(" · ") : r.orgShortName ? `Athletic director · ${r.orgShortName}` : null;
    return [{ role, name: r.name, detail: detail || null, org: r.orgShortName ?? null }];
  });
});

/** The coach's private "Open to opportunities" setting (null when never set: treated as off). */
export async function getAvailabilitySummary(personId: string): Promise<{ open: boolean; audience: AvailabilityAudience } | null> {
  const [row] = await db.select({ open: availability.open, audience: availability.audience }).from(availability).where(eq(availability.personId, personId)).limit(1);
  return row ?? null;
}
