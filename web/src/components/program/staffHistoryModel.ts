import { CURRENT_SEASON } from "@/lib/brand";
import { seasonRange } from "@/lib/format";
import type { PersonSummary } from "@/lib/queries/people";

/*
 * Pure model for the Staff history tab (program page, ?tab=history): turns every football coaching stint
 * at one program into rows of season bars, head-coach eras and a season-by-season list. No database
 * access here, so it is unit-tested directly (staffHistoryModel.test.ts); lib/queries/staffHistory.ts
 * loads the stints and calls buildStaffHistory().
 *
 * What a stint claims (same rules as lib/format seasonSpans, so the chart never shows more than the
 * ledger): a dated stint covers its start through its end (through CURRENT_SEASON when current, its
 * start alone when the end is missing); a stint with only an end year covers that season; an undated
 * current role covers this season only and is drawn as "start year not in source"; an undated past
 * stint covers nothing and is listed under the chart instead.
 *
 * Two things the source often leaves open, which the chart must not close for it:
 * - A past stint with a start year and no end year ("Offensive Coordinator, 2001") is drawn as that
 *   season with an open end ("end year not in source"), never as "left after 2001": no departure
 *   arrow, and "where they went" only names a later stop the person's own bio lists.
 * - One listing that runs several titles together over several seasons ("Graduate Assistant /
 *   Quarterbacks Coach / Offensive Coordinator, 1988–2000") does not say which title went with which
 *   season. When its titles cannot all be held at once (a graduate assistant title next to a staff
 *   title, an assistant title next to "Head Coach") it is drawn as an outline in its top title's
 *   shade ("titles not split by season"), not as the top title for every season, and it never makes
 *   a head-coach era.
 */

export type HistoryLevel = "head" | "coord" | "pos" | "support";

export const HISTORY_LEVELS: HistoryLevel[] = ["head", "coord", "pos", "support"];

/** Row groups, in page order. */
export const HISTORY_GROUP_LABEL: Record<HistoryLevel, string> = {
  head: "Head coaches",
  coord: "Coordinators",
  pos: "Assistant coaches",
  support: "Support staff",
};

/** Bar key (the same words in the legend at every width). */
export const HISTORY_LEVEL_LABEL: Record<HistoryLevel, string> = {
  head: "Head coach",
  coord: "Coordinator",
  pos: "Position coach or GA",
  support: "Support staff",
};

const LEVEL_RANK: Record<HistoryLevel, number> = { head: 0, coord: 1, pos: 2, support: 3 };

export function levelOf(roleGroup: string | null | undefined): HistoryLevel {
  switch (roleGroup) {
    case "head_coach":
      return "head";
    case "coordinator":
      return "coord";
    case "support":
      return "support";
    default:
      // position_coach, ga_analyst and the generic "Coach" / "Assistant Coach" titles the pipeline files as other.
      return "pos";
  }
}

export type HistoryStint = {
  role: string;
  roleGroup: string;
  startYear: number | null;
  endYear: number | null;
  isCurrent: boolean;
  yearsExplicit: boolean;
  evidence: string | null;
};

/** A program a coach went to, or is at now. */
export type HistoryOrgRef = { slug: string; shortName: string; name: string };

export type HistoryPersonInput = {
  person: PersonSummary;
  /** Every football coaching stint at this program. */
  stints: HistoryStint[];
  /** Current program from the person's record (null when the record names none). */
  now: HistoryOrgRef | null;
  /** True when the person's current job is at this program. */
  onStaff: boolean;
  /**
   * The first stint elsewhere that starts in or after the season this person's last run here ends,
   * from their own bio; null when none is listed.
   */
  next: (HistoryOrgRef & { startYear: number }) | null;
};

/** One season of a person at the program: the main role that season. */
export type HistoryCell = {
  year: number;
  level: HistoryLevel;
  role: string;
  /** The stint behind this season states no years (§6.2: drawn dotted). */
  inferred: boolean;
  evidence: string | null;
  /** An undated current role, standing for this season only ("Start year not in source"). */
  undated: boolean;
  /** The stint has a start year and no end year: this is its first season, and the source stops there. */
  openEnd: boolean;
  /** One listing of several titles over several seasons, not split by season (shade = top title). */
  mixed: boolean;
};

/** Consecutive cells with the same look, drawn as one piece of a bar. */
export type HistorySegment = { start: number; end: number; level: HistoryLevel; inferred: boolean; undated: boolean; mixed: boolean };

/** A role held through consecutive seasons inside a run ("Linebackers 2015–2016"). */
export type HistoryRoleRun = { role: string; start: number; end: number; inferred: boolean; undated: boolean; mixed: boolean };

/** One bar: an unbroken run of seasons at the program. */
export type HistorySpan = {
  start: number;
  end: number;
  /** Runs through the current season on a current role. */
  isCurrent: boolean;
  segments: HistorySegment[];
  roles: HistoryRoleRun[];
  inferred: boolean;
  undated: boolean;
  /** The run ends on a stint whose end year the source doesn't give (drawn with an open end). */
  openEnd: boolean;
  /** "Head Coach / Defensive Coordinator, 2024–Present, 3 seasons" (the readout and the button's name). */
  label: string;
};

export type HistoryRow = {
  person: PersonSummary;
  group: HistoryLevel;
  spans: HistorySpan[];
  first: number;
  last: number;
  /**
   * Where they went after the last run here; null for current staff. `openEnd`: the last run here has
   * no end year in the source, so `next` is only a later stop, not a departure.
   */
  went: { next: HistoryOrgRef | null; now: HistoryOrgRef | null; openEnd: boolean } | null;
};

export type HistoryEra = { personSlug: string; fullName: string; shortName: string; start: number; end: number; isCurrent: boolean; inferred: boolean };

export type HistorySeasonEntry = {
  person: PersonSummary;
  level: HistoryLevel;
  role: string;
  inferred: boolean;
  evidence: string | null;
  undated: boolean;
  openEnd: boolean;
  mixed: boolean;
};

export type StaffHistory = {
  /** First and last season on the axis (last is always CURRENT_SEASON). */
  from: number;
  to: number;
  /**
   * First of the recent seasons, the same at every width: the desktop chart opens on windowStart–to
   * (earlier seasons by scrolling), the phone list opens them (earlier ones behind "Show earlier").
   */
  windowStart: number;
  /** Chart rows (people with at least one dated season here), by group. */
  groups: { group: HistoryLevel; rows: HistoryRow[] }[];
  /**
   * Current staff whose only seasons here are undated current roles: one line above the chart instead
   * of a row each ("On staff now, start year not in source: …"). Still in the season list.
   */
  undatedNow: PersonSummary[];
  eras: HistoryEra[];
  /** Newest first: each season with the people on staff that season, by level then name. */
  seasons: { year: number; entries: HistorySeasonEntry[] }[];
  /** People whose stints here have no years at all (listed under the chart, never placed on it). */
  undatedPast: PersonSummary[];
  people: number;
  hasInferred: boolean;
  /** Any undated current role, in the season list (phone). */
  hasUndated: boolean;
  /** Any undated current role drawn as a chart bar (desktop). */
  chartHasUndated: boolean;
  hasOpenEnd: boolean;
  hasMixed: boolean;
  /** Any season shaded from a listing of several titles held together ("Offensive Line / Run Game Coordinator"). */
  hasMultiTitle: boolean;
  /** First dated head-coach season in the data, or null when no head coach here has dated seasons. */
  headsFrom: number | null;
  levels: HistoryLevel[];
  /** Seasons before this one in which anyone is shown; small numbers mean thin history. */
  pastSeasonsWithStaff: number;
};

/** Seasons shown without scrolling. */
export const HISTORY_WINDOW = 15;
/** The axis never reaches back further than this many seasons, however old a stint is. */
export const HISTORY_MAX_SEASONS = 40;

/**
 * Seasons a stint covers (see the header comment); undated past stints cover none. `openEnd`: a past
 * stint with a start year and no end year, which covers its start season and says nothing after it.
 */
export function stintSeasons(s: HistoryStint): { start: number; end: number; undated: boolean; openEnd: boolean } | null {
  if (s.startYear) {
    const openEnd = !s.isCurrent && s.endYear == null;
    return { start: s.startYear, end: s.isCurrent ? CURRENT_SEASON : Math.max(s.startYear, s.endYear ?? s.startYear), undated: false, openEnd };
  }
  if (s.isCurrent) return { start: CURRENT_SEASON, end: CURRENT_SEASON, undated: true, openEnd: false };
  if (s.endYear) return { start: s.endYear, end: s.endYear, undated: false, openEnd: false };
  return null;
}

/** The titles in one listing: "Graduate Assistant / Quarterbacks Coach / Offensive Coordinator" -> 3. */
export function titlesOf(role: string): string[] {
  // A slash inside parentheses lists duties of one title ("Student Assistant (quality control / line)").
  return role
    .replace(/\([^)]*\)/g, "")
    .split(/\s*\/\s*|\s*;\s*/)
    .map((t) => t.trim())
    .filter(Boolean);
}

const GA_TITLE = /\b(graduate|student)\s+assistant|\bgraduate\s+(coach|intern)|^ga\b|\bintern\b/i;
const HEAD_TITLE = /^head\s+(football\s+)?coach$/i;
const ASSISTANT_TITLE = /^(assistant|associate)\s+(football\s+)?coach$/i;

/**
 * True when one listing names titles that cannot all have been held in the same season (a graduate or
 * student assistant title next to a staff title; "Assistant Coach / Head Coach"), so over several
 * seasons it describes a progression the source doesn't split by year. Titles commonly held together
 * ("Offensive Coordinator / Quarterbacks Coach", "Head Coach / Athletic Director") are not mixed.
 */
export function isProgression(role: string): boolean {
  const titles = titlesOf(role);
  if (titles.length < 2) return false;
  const ga = titles.filter((t) => GA_TITLE.test(t)).length;
  if (ga > 0 && ga < titles.length) return true;
  return titles.some((t) => HEAD_TITLE.test(t)) && titles.some((t) => ASSISTANT_TITLE.test(t));
}

/** "Ruley" from "Pat Ruley"; generational suffixes are skipped ("Smith" from "John Smith Jr."). */
export function lastName(fullName: string): string {
  const parts = fullName.trim().split(/\s+/);
  while (parts.length > 1 && /^(jr\.?|sr\.?|ii|iii|iv|v)$/i.test(parts[parts.length - 1].replace(/,$/, ""))) parts.pop();
  return parts[parts.length - 1]?.replace(/,$/, "") ?? fullName;
}

function rangeText(start: number, end: number, current: boolean): { range: string; count: string | null } {
  return seasonRange(start, current ? null : end, current);
}

function better(a: HistoryCell, b: HistoryCell): HistoryCell {
  // A listing dated to this season alone says more than a multi-season listing that isn't split.
  if (a.mixed !== b.mixed) return a.mixed ? b : a;
  if (LEVEL_RANK[a.level] !== LEVEL_RANK[b.level]) return LEVEL_RANK[a.level] < LEVEL_RANK[b.level] ? a : b;
  if (a.undated !== b.undated) return a.undated ? b : a;
  if (a.openEnd !== b.openEnd) return a.openEnd ? b : a;
  if (a.inferred !== b.inferred) return a.inferred ? b : a;
  return a;
}

/** The person's main role in each season they are here, oldest first. */
export function cellsFor(stints: HistoryStint[]): HistoryCell[] {
  const byYear = new Map<number, HistoryCell>();
  for (const s of stints) {
    const sp = stintSeasons(s);
    if (!sp) continue;
    const mixed = sp.end > sp.start && isProgression(s.role);
    for (let y = sp.start; y <= sp.end; y++) {
      const cell: HistoryCell = {
        year: y,
        level: levelOf(s.roleGroup),
        role: s.role.trim(),
        inferred: !sp.undated && !s.yearsExplicit,
        evidence: s.evidence,
        undated: sp.undated,
        openEnd: sp.openEnd,
        mixed,
      };
      const prev = byYear.get(y);
      byYear.set(y, prev ? better(prev, cell) : cell);
    }
  }
  return [...byYear.values()].sort((a, b) => a.year - b.year);
}

function runsOf<T>(cells: HistoryCell[], key: (c: HistoryCell) => string, make: (first: HistoryCell, last: HistoryCell) => T): T[] {
  const out: T[] = [];
  let i = 0;
  while (i < cells.length) {
    let j = i;
    while (j + 1 < cells.length && cells[j + 1].year === cells[j].year + 1 && key(cells[j + 1]) === key(cells[i])) j++;
    out.push(make(cells[i], cells[j]));
    i = j + 1;
  }
  return out;
}

/** Bars for one person: unbroken runs of seasons, each with its segments, role runs and readout label. */
export function spansFor(cells: HistoryCell[], isCurrentStaff: boolean): HistorySpan[] {
  const runs = runsOf(cells, () => "", (a, b) => ({ start: a.year, end: b.year }));
  return runs.map(({ start, end }) => {
    const inRun = cells.filter((c) => c.year >= start && c.year <= end);
    const isCurrent = isCurrentStaff && end === CURRENT_SEASON;
    const segments = runsOf(
      inRun,
      (c) => `${c.level}|${c.inferred}|${c.undated}|${c.mixed}`,
      (a, b): HistorySegment => ({ start: a.year, end: b.year, level: a.level, inferred: a.inferred, undated: a.undated, mixed: a.mixed }),
    );
    const roles = runsOf(
      inRun,
      (c) => `${c.role.toLowerCase()}|${c.undated}`,
      (a, b): HistoryRoleRun => ({
        role: a.role,
        start: a.year,
        end: b.year,
        inferred: inRun.some((c) => c.year >= a.year && c.year <= b.year && c.inferred),
        undated: a.undated,
        mixed: a.mixed,
      }),
    );
    const inferred = inRun.some((c) => c.inferred);
    const undated = inRun.every((c) => c.undated);
    const openEnd = !isCurrent && inRun[inRun.length - 1].openEnd;
    const mixed = roles.some((r) => r.mixed);
    let label: string;
    if (undated) label = `${roles.map((r) => r.role).join(", ")}, current role, start year not in source`;
    else {
      const { range, count } = rangeText(start, end, isCurrent);
      const roleText =
        roles.length === 1
          ? roles[0].role
          : roles.map((r) => `${r.role} (${r.undated ? "start year not in source" : rangeText(r.start, r.end, isCurrent && r.end === CURRENT_SEASON).range})`).join(", then ");
      label = [
        roleText,
        openEnd ? `from ${range}, end year not in source` : range,
        openEnd ? null : count,
        mixed ? "titles listed together, not split by season (shaded by the top title)" : null,
        inferred ? "some years inferred from the bio" : null,
      ]
        .filter(Boolean)
        .join(", ");
    }
    return { start, end, isCurrent, segments, roles, inferred, undated, openEnd, label };
  });
}

export function buildStaffHistory(input: HistoryPersonInput[]): StaffHistory {
  const rows: HistoryRow[] = [];
  const undatedNow: PersonSummary[] = [];
  const undatedPast: PersonSummary[] = [];
  const seasonMap = new Map<number, HistorySeasonEntry[]>();
  const eras: HistoryEra[] = [];

  for (const p of input) {
    const cells = cellsFor(p.stints);
    if (!cells.length) {
      if (p.stints.length) undatedPast.push(p.person);
      continue;
    }
    for (const c of cells) {
      const list = seasonMap.get(c.year) ?? [];
      list.push({ person: p.person, level: c.level, role: c.role, inferred: c.inferred, evidence: c.evidence, undated: c.undated, openEnd: c.openEnd, mixed: c.mixed });
      seasonMap.set(c.year, list);
    }
    const spans = spansFor(cells, p.onStaff);
    // A current coach known only by an undated current role adds nothing a row could show beyond the
    // Staff tab; the chart lists them in one line instead.
    if (p.onStaff && spans.every((s) => s.undated)) {
      undatedNow.push(p.person);
      continue;
    }
    const group = cells.reduce<HistoryLevel>((g, c) => (LEVEL_RANK[c.level] < LEVEL_RANK[g] ? c.level : g), "support");
    const last = cells[cells.length - 1].year;
    const openEnd = spans[spans.length - 1].openEnd;
    // Current staff need no "where they went" marker, even when the source dates their current role oddly.
    // An open-ended last run says nothing about leaving: only a later stop from their own bio is named.
    const next = p.next ? { slug: p.next.slug, shortName: p.next.shortName, name: p.next.name } : null;
    rows.push({
      person: p.person,
      group,
      spans,
      first: cells[0].year,
      last,
      went: p.onStaff ? null : { next, now: p.now, openEnd },
    });
    // Head-coach eras: unbroken runs of dated head-coach seasons (never from a listing not split by season).
    const headCells = cells.filter((c) => c.level === "head" && !c.undated && !c.mixed);
    for (const era of runsOf(headCells, () => "", (a, b) => ({ start: a.year, end: b.year }))) {
      eras.push({
        personSlug: p.person.slug,
        fullName: p.person.fullName,
        shortName: lastName(p.person.fullName),
        start: era.start,
        end: era.end,
        isCurrent: p.onStaff && era.end === CURRENT_SEASON,
        inferred: headCells.some((c) => c.year >= era.start && c.year <= era.end && c.inferred),
      });
    }
  }

  const to = CURRENT_SEASON;
  const earliest = rows.length ? Math.min(...rows.map((r) => r.first)) : to;
  const from = Math.max(to - HISTORY_MAX_SEASONS + 1, Math.min(earliest, to - HISTORY_WINDOW + 1));

  // Most recent first inside each group: current staff on top, then by the last season here, then the first.
  rows.sort((a, b) => b.last - a.last || b.first - a.first || a.person.fullName.localeCompare(b.person.fullName));
  const groups = HISTORY_LEVELS.map((group) => ({ group, rows: rows.filter((r) => r.group === group) })).filter((g) => g.rows.length);

  const seasons = [...seasonMap.entries()]
    .filter(([year]) => year >= from)
    .sort((a, b) => b[0] - a[0])
    .map(([year, entries]) => ({
      year,
      entries: entries.sort((a, b) => LEVEL_RANK[a.level] - LEVEL_RANK[b.level] || a.person.fullName.localeCompare(b.person.fullName)),
    }));

  const allCells = rows.flatMap((r) => r.spans.flatMap((s) => s.segments));
  const allEntries = seasons.flatMap((s) => s.entries);
  const shownEras = eras.filter((e) => e.end >= from).sort((a, b) => a.start - b.start);
  const byName = (a: PersonSummary, b: PersonSummary) => a.fullName.localeCompare(b.fullName);
  return {
    from,
    to,
    windowStart: Math.max(from, to - HISTORY_WINDOW + 1),
    groups,
    undatedNow: undatedNow.sort(byName),
    eras: shownEras,
    seasons,
    undatedPast: undatedPast.sort(byName),
    people: rows.length + undatedNow.length,
    hasInferred: allEntries.some((e) => e.inferred),
    hasUndated: allEntries.some((e) => e.undated),
    chartHasUndated: allCells.some((s) => s.undated),
    hasOpenEnd: rows.some((r) => r.spans.some((s) => s.openEnd)),
    hasMixed: allEntries.some((e) => e.mixed),
    hasMultiTitle: allEntries.some((e) => !e.mixed && titlesOf(e.role).length > 1),
    headsFrom: shownEras.length ? shownEras[0].start : null,
    levels: HISTORY_LEVELS.filter((l) => allEntries.some((e) => e.level === l && !e.undated)),
    pastSeasonsWithStaff: seasons.filter((s) => s.year < to).length,
  };
}
