import { isCollegeLevel, levelFromAlias, levelProse, levelShort } from "@/lib/format";

/*
 * The feed's scope (§8.5 "Showing Division III ▾"): one college level, one conference, or every
 * level. Carried in the URL (?level=D-III, ?level=D-III&conference=NWC, ?level=all) so a scoped
 * feed can be linked and paged; with no parameter the feed shows the viewer's own level. Plain
 * module: safe on the server and in client components.
 */

export type FeedFilterParam = "all" | "moves" | "jobs" | "milestones";
export type FeedKindParam = "hires" | "promotions" | "other";

export type FeedScope = {
  /** Stored level ("NCAA D-III"); null for every college level. */
  level: string | null;
  /** Conference abbreviation ("NWC"); null for the whole level. */
  conference: string | null;
  /** True when the URL named no scope and the viewer's level applies (the URL then stays clean). */
  isDefault: boolean;
  /** The ?level= text when it named no college level (the viewer's level applies instead, and the page says so). */
  unknownLevel?: string;
};

/** The viewer's own level when it is a college level; every level otherwise (no program, a high school). */
export function defaultScope(viewerLevel: string | null | undefined): FeedScope {
  return { level: isCollegeLevel(viewerLevel) ? viewerLevel : null, conference: null, isDefault: true };
}

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.trim() || null;

/**
 * Reads ?level= and ?conference=. A level is read however it is written ("FBS", "fbs", "d3",
 * "Division III", "juco": the same aliases search accepts, via divisionKey()). Unknown levels fall
 * back to the viewer's default and set `unknownLevel`, so the page can say so; a conference is kept
 * as written (abbreviations are upper case) and only applies with a level or alone.
 */
export function parseScope(sp: Record<string, string | string[] | undefined>, viewerLevel: string | null | undefined): FeedScope {
  const rawLevel = one(sp.level);
  const conference = one(sp.conference)?.toUpperCase() ?? null;
  const fallback = defaultScope(viewerLevel);
  if (!rawLevel && !conference) return fallback;
  if (rawLevel?.toLowerCase() === "all") return { level: null, conference, isDefault: false };
  const level = rawLevel ? levelFromAlias(rawLevel) : fallback.level;
  if (rawLevel && !isCollegeLevel(level)) return conference ? { ...fallback, conference, isDefault: false, unknownLevel: rawLevel } : { ...fallback, unknownLevel: rawLevel };
  return { level, conference, isDefault: false };
}

export function sameScope(a: FeedScope, b: FeedScope): boolean {
  return a.level === b.level && a.conference === b.conference;
}

/** Whether an organization falls inside the scope. */
export function inScope(org: { level: string | null; conferenceAbbr: string | null }, scope: FeedScope): boolean {
  if (scope.level && org.level !== scope.level) return false;
  if (!scope.level && !isCollegeLevel(org.level)) return false;
  if (scope.conference && org.conferenceAbbr !== scope.conference) return false;
  return true;
}

/** Menu and tracker label: "Division III", "NWC", "All levels". */
export function scopeLabel(scope: FeedScope): string {
  if (scope.conference) return scope.conference;
  return scope.level ? (levelProse(scope.level) ?? "All levels").replace(/^junior college$/, "Junior college") : "All levels";
}

/** The scope inside a sentence: "in Division III", "in the NWC", "in college football". */
export function scopeProse(scope: FeedScope): string {
  if (scope.conference) return `the ${scope.conference}`;
  return scope.level ? (levelProse(scope.level) ?? "college football") : "college football";
}

/** URL parameters for a scope (none for the default scope). */
export function scopeQuery(scope: FeedScope): [string, string][] {
  if (scope.isDefault) return [];
  const out: [string, string][] = [["level", scope.level ? levelShort(scope.level)! : "all"]];
  if (scope.conference) out.push(["conference", scope.conference]);
  return out;
}

/** A feed URL: filter, move kind, page and scope. */
export function feedHref(filter: FeedFilterParam = "all", opts: { page?: number; kind?: FeedKindParam | null; scope?: FeedScope | null } = {}): string {
  const q = new URLSearchParams();
  if (filter !== "all") q.set("filter", filter);
  if (opts.kind) q.set("kind", opts.kind);
  for (const [k, v] of opts.scope ? scopeQuery(opts.scope) : []) q.set(k, v);
  if (opts.page && opts.page > 1) q.set("page", String(opts.page));
  const s = q.toString();
  return s ? `/feed?${s}` : "/feed";
}
