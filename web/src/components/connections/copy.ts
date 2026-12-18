/*
 * Words for connections. No pronouns for coaches: people are named (first names in labels, §3.5).
 */
import type { Degree, HopView, PersonView, RouteView } from "./types";

export const DEGREE_SHORT: Record<Degree, string> = { 1: "1st", 2: "2nd", 3: "3rd" };
export const DEGREE_TITLE: Record<Degree, string> = {
  1: "1st degree: you shared a staff",
  2: "2nd degree: one person between you",
  3: "3rd degree: two people between you",
};

/** The honest footnote under every connections card. */
export const CONNECTIONS_NOTE =
  "Links come from overlapping seasons on the same staff or in the same athletics department, or seasons a coach played for a head coach. \"AD when hired\" is inferred from dates, not stated by a source. They show where and when people worked together, not how well they know each other.";

/** How the two were on that staff: "Ian was head coach", "same staff", "Justin played for Ian". */
export function hopRelation(hop: HopView, a: PersonView, b: PersonView, viewerId: string | null): string {
  if (hop.kind === "played_for" && hop.headId) {
    const head = hop.headId === a.id ? a : hop.headId === b.id ? b : null;
    const player = head ? (head.id === a.id ? b : a) : null;
    if (head && player) {
      if (player.id === viewerId) return `you played for ${head.firstName}`;
      if (head.id === viewerId) return `${player.firstName} played for you`;
      return `${player.firstName} played for ${head.firstName}`;
    }
  }
  if (hop.kind === "hired_by" || hop.kind === "admin_alongside") {
    // The administrator is the run's mentor (hop.headId); "AD when hired" is inferred from overlapping dates.
    const ad = hop.headId === a.id ? a : hop.headId === b.id ? b : null;
    const coach = ad ? (ad.id === a.id ? b : a) : null;
    if (ad && coach && hop.kind === "hired_by") {
      const who = ad.id === viewerId ? "you were" : `${ad.firstName} was`;
      return `${who} AD when ${coach.id === viewerId ? "you were" : `${coach.firstName} was`} hired`;
    }
    if (ad) return ad.id === viewerId ? "you were in athletics administration" : `${ad.firstName} was in athletics administration`;
    return "same athletics department";
  }
  if (hop.kind === "worked_under" && hop.headId) {
    const head = hop.headId === a.id ? a : hop.headId === b.id ? b : null;
    if (head) return head.id === viewerId ? "you were head coach" : `${head.firstName} was head coach`;
  }
  return "same staff";
}

/** The years of a hop in words for sentences: "2018–2019, 2 seasons", "on the staff now", "years not in source". */
export function hopYearsWords(hop: HopView): string {
  if (hop.years.kind === "current") return "on the staff now (start year not in source)";
  if (hop.years.kind === "none") return "years not in source";
  return hop.years.label;
}

/** Where and when two people overlapped: "Pacific (OR), 2024–2026, 3 seasons". */
export function whereWhen(hop: HopView): string {
  return `${hop.org.name}, ${hopYearsWords(hop)}`;
}

/** A hop in one sentence for screen readers: "Ian Falconer and you: Pacific (OR), 2024–2026, 3 seasons, Ian was head coach". */
export function hopSentence(hop: HopView, a: PersonView, b: PersonView, viewerId: string | null): string {
  const pair = `${a.id === viewerId ? "You" : a.name} and ${b.id === viewerId ? "you" : b.name}`;
  const more = hop.moreRuns > 0 ? `, and ${hop.moreRuns} more ${hop.moreRuns === 1 ? "overlap" : "overlaps"}` : "";
  return `${pair}: ${whereWhen(hop)}, ${hopRelation(hop, a, b, viewerId)}${more}`;
}

/** How long a route is, in words: "Direct", "2 steps", "4 steps". */
export function stepsWords(route: RouteView): string {
  const n = route.hops.length;
  return n <= 1 ? "Direct" : `${n} steps`;
}

/**
 * A route's heading in an introduction list: "Direct, no introduction needed", "2 steps, through Ian
 * Falconer", "3 steps, through Ian Falconer and Kit Taura".
 */
export function pathHeading(route: RouteView): string {
  const through = throughWords(route);
  return through ? `${stepsWords(route)}, ${through}` : "Direct, no introduction needed";
}

/** "through Ian Falconer and Kit Taura" (the people between), or "" for a direct link. */
export function throughWords(route: RouteView): string {
  const mid = route.people.slice(1, -1).map((p) => p.name);
  if (!mid.length) return "";
  return `through ${mid.length === 1 ? mid[0] : `${mid.slice(0, -1).join(", ")} and ${mid[mid.length - 1]}`}`;
}

export function routeLabel(route: RouteView): string {
  const target = route.people[route.people.length - 1];
  const through = throughWords(route);
  return `Route to ${target.name}${through ? `, ${through}` : ", directly"}`;
}

/** "Ask Ian for an introduction" for a route with someone in between. */
export function askLine(route: RouteView): string | null {
  if (route.people.length < 3) return null;
  return `Ask ${route.people[1].firstName} for an introduction`;
}

export function anyInferredHop(routes: RouteView[]): boolean {
  return routes.some((r) => r.hops.some((h) => h.years.parts.some((p) => p.inferred)));
}
