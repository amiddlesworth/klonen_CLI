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
 */

export type HistoryLevel = "head" | "coord" | "pos" | "support";

export const HISTORY_LEVELS: HistoryLevel[] = ["head", "coord", "pos", "support"];

/** Row groups, in page order. */
export const HISTORY_GROUP_LABEL: Record<HistoryLevel, string> = {
  head: "Head coaches",
  coord: "Coordinators",
  pos: "Position coaches and assistants",
  support: "Support staff",
};

/** Bar key (the same words in the legend at every width). */
export const HISTORY_LEVEL_LABEL: Record<HistoryLevel, string> = {
  head: "Head coach",
  coord: "Coordinator",
  pos: "Position coach or assistant",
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
};

/** Consecutive cells with the same look, drawn as one piece of a bar. */
export type HistorySegment = { start: number; end: number; level: HistoryLevel; inferred: boolean; undated: boolean };

/** A role held through consecutive seasons inside a run ("Linebackers 2015–2016"). */
export type HistoryRoleRun = { role: string; start: number; end: number; inferred: boolean; undated: boolean };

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
  /** "Head Coach / Defensive Coordinator, 2024–Present, 3 seasons" (the readout and the button's name). */
  label: string;
};

export type HistoryRow = {
  person: PersonSummary;
  group: HistoryLevel;
  spans: HistorySpan[];
  first: number;
  last: number;
  /** Where they went after the last run here; null for current staff. */
  went: { next: HistoryOrgRef | null; now: HistoryOrgRef | null } | null;
};

export type HistoryEra = { personSlug: string; fullName: string; shortName: string; start: number; end: number; isCurrent: boolean; inferred: boolean };

export type HistorySeasonEntry = { person: PersonSummary; level: HistoryLevel; role: string; inferred: boolean; evidence: string | null; undated: boolean };

export type StaffHistory = {
  /** First and last season on the axis (last is always CURRENT_SEASON). */
  from: number;
  to: number;
  groups: { group: HistoryLevel; rows: HistoryRow[] }[];
  eras: HistoryEra[];
  /** Newest first: each season with the people on staff that season, by level then name. */
  seasons: { year: number; entries: HistorySeasonEntry[] }[];
  /** People whose stints here have no years at all (listed under the chart, never placed on it). */
  undatedPast: PersonSummary[];
  people: number;
  hasInferred: boolean;
  hasUndated: boolean;
  levels: HistoryLevel[];
  /** Seasons before this one in which anyone is shown; small numbers mean thin history. */
  pastSeasonsWithStaff: number;
};

/** Seasons shown without scrolling. */
export const HISTORY_WINDOW = 15;
/** The axis never reaches back further than this many seasons, however old a stint is. */
export const HISTORY_MAX_SEASONS = 40;

/** Seasons a stint covers (see the header comment); undated past stints cover none. */
export function stintSeasons(s: HistoryStint): { start: number; end: number; undated: boolean } | null {
  if (s.startYear) return { start: s.startYear, end: s.isCurrent ? CURRENT_SEASON : Math.max(s.startYear, s.endYear ?? s.startYear), undated: false };
  if (s.isCurrent) return { start: CURRENT_SEASON, end: CURRENT_SEASON, undated: true };
  if (s.endYear) return { start: s.endYear, end: s.endYear, undated: false };
  return null;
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
  if (LEVEL_RANK[a.level] !== LEVEL_RANK[b.level]) return LEVEL_RANK[a.level] < LEVEL_RANK[b.level] ? a : b;
  if (a.undated !== b.undated) return a.undated ? b : a;
  if (a.inferred !== b.inferred) return a.inferred ? b : a;
  return a;
}

/** The person's main role in each season they are here, oldest first. */
export function cellsFor(stints: HistoryStint[]): HistoryCell[] {
  const byYear = new Map<number, HistoryCell>();
  for (const s of stints) {
    const sp = stintSeasons(s);
    if (!sp) continue;
    for (let y = sp.start; y <= sp.end; y++) {
      const cell: HistoryCell = { year: y, level: levelOf(s.roleGroup), role: s.role.trim(), inferred: !sp.undated && !s.yearsExplicit, evidence: s.evidence, undated: sp.undated };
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
      (c) => `${c.level}|${c.inferred}|${c.undated}`,
      (a, b): HistorySegment => ({ start: a.year, end: b.year, level: a.level, inferred: a.inferred, undated: a.undated }),
    );
    const roles = runsOf(
      inRun,
      (c) => `${c.role.toLowerCase()}|${c.undated}`,
      (a, b): HistoryRoleRun => ({ role: a.role, start: a.year, end: b.year, inferred: inRun.some((c) => c.year >= a.year && c.year <= b.year && c.inferred), undated: a.undated }),
    );
    const inferred = inRun.some((c) => c.inferred);
    const undated = inRun.every((c) => c.undated);
    let label: string;
    if (undated) label = `${roles.map((r) => r.role).join(", ")}, current role, start year not in source`;
    else {
      const { range, count } = rangeText(start, end, isCurrent);
      const roleText =
        roles.length === 1
          ? roles[0].role
          : roles.map((r) => `${r.role} (${r.undated ? "start year not in source" : rangeText(r.start, r.end, isCurrent && r.end === CURRENT_SEASON).range})`).join(", then ");
      label = [roleText, range, count, inferred ? "some years inferred from the bio" : null].filter(Boolean).join(", ");
    }
    return { start, end, isCurrent, segments, roles, inferred, undated, label };
  });
}

export function buildStaffHistory(input: HistoryPersonInput[]): StaffHistory {
  const rows: HistoryRow[] = [];
  const undatedPast: PersonSummary[] = [];
  const seasonMap = new Map<number, HistorySeasonEntry[]>();
  const eras: HistoryEra[] = [];

  for (const p of input) {
    const cells = cellsFor(p.stints);
    if (!cells.length) {
      if (p.stints.length) undatedPast.push(p.person);
      continue;
    }
    const spans = spansFor(cells, p.onStaff);
    const group = cells.reduce<HistoryLevel>((g, c) => (LEVEL_RANK[c.level] < LEVEL_RANK[g] ? c.level : g), "support");
    const last = cells[cells.length - 1].year;
    // Current staff need no "where they went" marker, even when the source dates their current role oddly.
    const stillHere = p.onStaff;
    rows.push({
      person: p.person,
      group,
      spans,
      first: cells[0].year,
      last,
      went: stillHere ? null : { next: p.next ? { slug: p.next.slug, shortName: p.next.shortName, name: p.next.name } : null, now: p.now },
    });
    for (const c of cells) {
      const list = seasonMap.get(c.year) ?? [];
      list.push({ person: p.person, level: c.level, role: c.role, inferred: c.inferred, evidence: c.evidence, undated: c.undated });
      seasonMap.set(c.year, list);
    }
    // Head-coach eras: unbroken runs of dated head-coach seasons.
    const headCells = cells.filter((c) => c.level === "head" && !c.undated);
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
  return {
    from,
    to,
    groups,
    eras: eras.filter((e) => e.end >= from).sort((a, b) => a.start - b.start),
    seasons,
    undatedPast: undatedPast.sort((a, b) => a.fullName.localeCompare(b.fullName)),
    people: rows.length,
    hasInferred: allCells.some((s) => s.inferred),
    hasUndated: allCells.some((s) => s.undated),
    levels: HISTORY_LEVELS.filter((l) => allCells.some((s) => s.level === l && !s.undated)),
    pastSeasonsWithStaff: seasons.filter((s) => s.year < to).length,
  };
}
