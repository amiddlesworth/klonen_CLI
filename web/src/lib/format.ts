import { CURRENT_SEASON } from "./brand";

export type RoleGroup = "head_coach" | "coordinator" | "position_coach" | "ga_analyst" | "support" | "player" | "other" | "administration";

export const ROLE_GROUP_LABEL: Record<RoleGroup, string> = {
  head_coach: "Head coach",
  coordinator: "Coordinator",
  position_coach: "Position coach",
  ga_analyst: "GA / analyst",
  support: "Support staff",
  player: "Player",
  other: "Other",
  administration: "Athletics administration",
};

/** Number of seasons in a span; null when the start is unknown. */
export function seasonCount(start: number | null, end: number | null, isCurrent: boolean): number | null {
  if (!start) return null;
  const last = isCurrent ? CURRENT_SEASON : (end ?? start);
  return Math.max(1, last - start + 1);
}

/**
 * "2019–2022 · 4 seasons", "2024–Present · 3 seasons", "2021 · 1 season".
 * Uses an en dash; callers render it with tabular numerals.
 */
export function seasonRange(start: number | null, end: number | null, isCurrent: boolean): { range: string; count: string | null } {
  if (!start) return { range: YEARS_NOT_IN_SOURCE, count: null };
  const last = isCurrent ? "Present" : String(end ?? start);
  const range = last === String(start) ? String(start) : `${start}–${last}`;
  const n = seasonCount(start, end, isCurrent)!;
  return { range, count: `${n} ${n === 1 ? "season" : "seasons"}` };
}

/** Leading honorifics and military ranks: "Dr. Karl Liedtka", "LCDR Paul Puddington", "Lt. Col William Atwell". */
const NAME_PREFIX = /^(?:dr|mr|mrs|ms|rev|prof|coach|lt|ltc|lcdr|cdr|capt|cpt|col|maj|gen|sgt)\.?$/i;
/**
 * Trailing tokens that are not a surname: generational suffixes (Jr., III), class years ("'87", "'23M",
 * "'10/'16") and degrees or credentials ("DPT", "MS").
 */
const NAME_SUFFIX = /^(?:jr|sr|ii|iii|iv|v|phd|ph\.d|md|ms|ma|mba|med|m\.ed|edd|dpt|atc|cscs)\.?$|^['’‘]\d{2}[a-z]*(?:\/['’‘]?\d{2}[a-z]*)*$/i;

/**
 * Avatar initials: first letter of the first and last name ("Gerald Harrison Jr." -> "GH",
 * "Dan Galante '87" -> "DG", "Dr. Karl Liedtka '91" -> "KL"). Ignores parenthesized or quoted
 * nicknames, anything after a comma ("Chris Rutledge, Jr."), honorifics and suffixes.
 */
export function initials(name: string): string {
  const base = name
    .replace(/\(.*?\)/g, " ")
    .replace(/"[^"]*"|“[^”]*”/g, " ")
    .split(",")[0];
  const parts = base.trim().split(/\s+/).filter(Boolean);
  while (parts.length > 1 && NAME_PREFIX.test(parts[0])) parts.shift();
  while (parts.length > 1 && NAME_SUFFIX.test(parts[parts.length - 1])) parts.pop();
  // First letter or digit (Latin, with accents), skipping leading apostrophes or periods.
  const first = (s: string | undefined) => s?.match(/[A-Za-z0-9À-ɏ]/)?.[0] ?? "";
  return (first(parts[0]) + (parts.length > 1 ? first(parts[parts.length - 1]) : "")).toUpperCase();
}

/** @deprecated Use tintFor(): avatars use the six people tints (DESIGN.md §2.3). */
export function hueFor(key: string): number {
  let h = 0;
  for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) % 360;
  return h;
}

/* ---------- Levels (one helper for every badge, facet, scope menu and sentence) ---------- */

/**
 * The college levels the product covers, as stored in organizations.level, in the fixed order every
 * list uses (search facet, feed scope menu, coverage lines): top of Division I down to junior college.
 */
export const COLLEGE_LEVELS = ["NCAA D-I FBS", "NCAA D-I FCS", "NCAA D-II", "NCAA D-III", "NAIA", "NJCAA/JUCO"] as const;
export type CollegeLevel = (typeof COLLEGE_LEVELS)[number];

/** Badge text per stored level: the chip, the search facet value and the feed scope all use it. */
export const LEVEL_SHORT: Record<string, string> = {
  "NCAA D-I FBS": "FBS",
  "NCAA D-I FCS": "FCS",
  "NCAA D-I": "D-I",
  "NCAA D-II": "D-II",
  "NCAA D-III": "D-III",
  NAIA: "NAIA",
  "NJCAA/JUCO": "JUCO",
  "high school": "High school",
  "pro/semi-pro": "Pro",
};

const LEVEL_FULL: Record<string, string> = {
  "NCAA D-I FBS": "NCAA Division I FBS",
  "NCAA D-I FCS": "NCAA Division I FCS",
  "NCAA D-I": "NCAA Division I",
  "NCAA D-II": "NCAA Division II",
  "NCAA D-III": "NCAA Division III",
  NAIA: "NAIA",
  "NJCAA/JUCO": "Junior college (NJCAA, CCCAA)",
  "high school": "High school",
  "pro/semi-pro": "Professional or semi-pro",
};

/** How a level reads inside a sentence ("at 244 Division III programs", "FBS staffs"). */
const LEVEL_PROSE: Record<string, string> = {
  "NCAA D-I FBS": "FBS",
  "NCAA D-I FCS": "FCS",
  "NCAA D-I": "Division I",
  "NCAA D-II": "Division II",
  "NCAA D-III": "Division III",
  NAIA: "NAIA",
  "NJCAA/JUCO": "junior college",
};

export function isCollegeLevel(level: string | null | undefined): level is CollegeLevel {
  return !!level && (COLLEGE_LEVELS as readonly string[]).includes(level);
}

/** Position in COLLEGE_LEVELS (other levels sort after, in a stable order). */
export function levelRank(level: string | null | undefined): number {
  const i = level ? (COLLEGE_LEVELS as readonly string[]).indexOf(level) : -1;
  return i >= 0 ? i : COLLEGE_LEVELS.length + (level ? 0 : 1);
}

/** Level badge text: "FBS", "FCS", "D-II", "D-III", "NAIA", "JUCO", "High school", "Pro". */
export function levelShort(level: string | null | undefined): string | null {
  if (!level) return null;
  return LEVEL_SHORT[level] ?? level.replace("NCAA ", "");
}

/** The stored level for a badge value ("FBS" -> "NCAA D-I FBS"); null when unknown. */
export function levelFromShort(short: string | null | undefined): string | null {
  if (!short) return null;
  return Object.keys(LEVEL_SHORT).find((k) => LEVEL_SHORT[k] === short) ?? null;
}

/**
 * "d3", "DIII", "Division III", "NCAA D-III", "3" → "d3"; "D-I FBS", "fbs" → "fbs"; "NJCAA", "JUCO",
 * "junior college" → "juco": one key per division, however it is written. Search (?division=) and
 * the feed (?level=) both read URLs through it, so the two accept the same spellings.
 */
export function divisionKey(v: string): string {
  const t = v
    .replace(/ncaa/gi, "")
    .replace(/division/gi, "d")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
  if (/fbs/.test(t)) return "fbs";
  if (/fcs/.test(t)) return "fcs";
  if (/naia/.test(t)) return "naia";
  if (/juco|njcaa|juniorcollege/.test(t)) return "juco";
  return t.replace(/^d?(iii|3)$/, "d3").replace(/^d?(ii|2)$/, "d2").replace(/^d?(i|1)$/, "d1");
}

/** The college level a URL value names, however it is written ("fbs", "d3", "Division III", "juco"); null when it names none. */
export function levelFromAlias(v: string | null | undefined): CollegeLevel | null {
  if (!v) return null;
  const key = divisionKey(v);
  return COLLEGE_LEVELS.find((l) => divisionKey(l) === key) ?? null;
}

/** A level inside a sentence: "Division III", "FBS", "NAIA", "junior college". */
export function levelProse(level: string | null | undefined): string | null {
  if (!level) return null;
  return LEVEL_PROSE[level] ?? levelFull(level);
}

/**
 * The levels a set of programs covers, for a sentence ("244 Division III football programs",
 * "FBS and FCS football programs"): one or two or three levels are named in COLLEGE_LEVELS order;
 * four or more read "college". Empty reads "college" too.
 */
export function levelsPhrase(levels: readonly (string | null | undefined)[]): string {
  const list = [...new Set(levels.filter((l): l is string => !!l))].sort((a, b) => levelRank(a) - levelRank(b));
  if (!list.length || list.length > 3) return "college";
  const words = list.map((l) => levelProse(l)!);
  return words.length === 1 ? words[0] : `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;
}

export function salaryRange(min: number | null, max: number | null): string | null {
  if (!min && !max) return null;
  const k = (n: number) => `$${Math.round(n / 1000)}K`;
  if (min && max) return `${k(min)}–${k(max)}`;
  return k((min ?? max)!);
}

export function timeAgo(d: Date, now = new Date()): string {
  const s = Math.max(1, Math.floor((now.getTime() - d.getTime()) / 1000));
  if (s < 3600) return `${Math.floor(s / 60) || 1}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  if (s < 86400 * 7) return `${Math.floor(s / 86400)}d`;
  return `${Math.floor(s / (86400 * 7))}w`;
}

/* ---------- DESIGN.md §2.3, §6 additions ---------- */

/** Shown in place of a range when the source gives no start year (DESIGN.md §6.1). */
export const YEARS_NOT_IN_SOURCE = "Years not in source";

export type Tint = 1 | 2 | 3 | 4 | 5 | 6;

/** People tint 1..6: FNV-1a (32-bit) over the person's slug, mod 6, so a person keeps one color everywhere. */
export function tintFor(slug: string): Tint {
  let h = 0x811c9dc5;
  for (let i = 0; i < slug.length; i++) {
    h ^= slug.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return ((h % 6) + 1) as Tint;
}

/**
 * Compact range for tree rows, rails and the MoveRecord year column: "2010–19", "2020–", "2003".
 * Pair it with seasonRangeLabel() in aria-label.
 */
export function seasonRangeCompact(start: number | null, end: number | null, isCurrent: boolean): string {
  if (!start) return "–";
  if (isCurrent) return `${start}–`;
  const last = end ?? start;
  if (last === start) return String(start);
  const sameCentury = Math.floor(last / 100) === Math.floor(start / 100);
  return `${start}–${sameCentury ? String(last).slice(2) : last}`;
}

/** Full range and count in one string, for aria-labels and titles: "2010–2019, 10 seasons". */
export function seasonRangeLabel(start: number | null, end: number | null, isCurrent: boolean): string {
  const { range, count } = seasonRange(start, end, isCurrent);
  return count ? `${range}, ${count}` : range;
}

export type StintSpan = { startYear: number | null; endYear: number | null; isCurrent: boolean };

/**
 * A run of consecutive seasons covered by one or more stints. `undatedCurrent` marks a span made only
 * of current roles whose start the source doesn't give: it stands for this season alone and must not
 * be shown as a start year.
 */
export type SeasonSpan = { start: number; end: number; isCurrent: boolean; undatedCurrent: boolean };

/**
 * The seasons a set of stints accounts for, merged into runs, oldest first. Never claims more than the
 * source: a dated stint covers its start through its end (through CURRENT_SEASON when current, its start
 * alone when the end is missing); a stint with only an end year covers that season; an undated current
 * role covers CURRENT_SEASON only (one season, not a span back to some earlier year); an undated past
 * stint covers nothing. Overlapping or adjacent stints merge, so roles that connect read as one run.
 */
export function seasonSpans(stints: StintSpan[]): SeasonSpan[] {
  const spans: SeasonSpan[] = [];
  for (const s of stints) {
    if (s.startYear) spans.push({ start: s.startYear, end: s.isCurrent ? CURRENT_SEASON : Math.max(s.startYear, s.endYear ?? s.startYear), isCurrent: s.isCurrent, undatedCurrent: false });
    else if (s.isCurrent) spans.push({ start: CURRENT_SEASON, end: CURRENT_SEASON, isCurrent: true, undatedCurrent: true });
    else if (s.endYear) spans.push({ start: s.endYear, end: s.endYear, isCurrent: false, undatedCurrent: false });
  }
  // Dated spans first on ties, so a dated role starting this season keeps its start year.
  spans.sort((x, y) => x.start - y.start || Number(x.undatedCurrent) - Number(y.undatedCurrent));
  const merged: SeasonSpan[] = [];
  for (const s of spans) {
    const last = merged[merged.length - 1];
    if (last && s.start <= last.end + 1) {
      last.end = Math.max(last.end, s.end);
      last.isCurrent = last.isCurrent || s.isCurrent;
      last.undatedCurrent = last.undatedCurrent && s.undatedCurrent;
    } else merged.push({ ...s });
  }
  return merged;
}

/**
 * Distinct seasons the stints cover (see seasonSpans): gaps are not counted, concurrent roles count once,
 * an undated current role adds one season. Null when no stint has a start year (nothing to count from).
 */
export function seasonsCovered(stints: StintSpan[]): number | null {
  if (!stints.some((s) => s.startYear)) return null;
  return seasonSpans(stints).reduce((n, m) => n + (m.end - m.start + 1), 0);
}

/**
 * Several stints at one program: "2003, 2006–2009" / "5 seasons · 2 stints" (DESIGN.md §6.1).
 * Overlapping or adjacent stints merge into one span (seasonSpans). An undated current role that doesn't
 * connect to a dated one reads "Present" ("1984, 1993–1995, Present" / "5 seasons · 3 stints"), never an
 * old start year stretched to Present. "Years not in source" when no stint has a start year.
 */
export function seasonRangeMulti(stints: StintSpan[]): { range: string; count: string | null } {
  if (!stints.some((s) => s.startYear)) return { range: YEARS_NOT_IN_SOURCE, count: null };
  const merged = seasonSpans(stints);
  if (merged.length === 1) {
    const m = merged[0];
    return seasonRange(m.start, m.isCurrent ? null : m.end, m.isCurrent);
  }
  const range = merged
    .map((m) => (m.undatedCurrent ? "Present" : m.isCurrent ? `${m.start}–Present` : m.start === m.end ? String(m.start) : `${m.start}–${m.end}`))
    .join(", ");
  const n = merged.reduce((sum, m) => sum + (m.end - m.start + 1), 0);
  return { range, count: `${n} ${n === 1 ? "season" : "seasons"} · ${merged.length} stints` };
}

const TITLE_SHORT: [RegExp, string][] = [
  [/\bStrength (?:&|and) Conditioning\b/gi, "S&C"],
  [/\bSpecial Teams Coordinator\b/gi, "ST Coord."],
  [/\bOffensive Coordinator\b/gi, "OC"],
  [/\bDefensive Coordinator\b/gi, "DC"],
  [/\bAssociate\b/gi, "Assoc."],
  [/\bAssistant\b/gi, "Asst."],
  [/\b(Assoc\.|Asst\.) Head Coach\b/gi, "$1 HC"],
  [/\bQuarterbacks\b/gi, "QB"],
  [/\bLinebackers\b/gi, "LB"],
  [/\bDefensive Backs\b/gi, "DBs"],
];

/** Abbreviates titles over 40 characters for compact rows (DESIGN.md §6.3). Shorter titles pass through. */
export function titleShort(title: string, max = 40): string {
  if (title.length <= max) return title;
  let t = title;
  for (const [re, sub] of TITLE_SHORT) t = t.replace(re, sub);
  return t;
}

const ORG_STOP_WORDS = new Set(["of", "the", "at", "and", "&", "in", "-", "–"]);

/**
 * Two or three letters for an organization tile (OrgMark) and the season strip:
 * an acronym short name is kept ("MIT"), otherwise the first letters of the first two
 * significant words ("Lewis & Clark College" -> "LC", "Pacific University" -> "PU").
 */
export function orgInitials(shortName: string, name?: string | null): string {
  const short = shortName.replace(/\(.*?\)/g, "").trim();
  if (/^[A-Z][A-Z&.-]{1,4}$/.test(short)) return short.replace(/[&.-]/g, "").slice(0, 3);
  const words = (name || shortName)
    .replace(/\(.*?\)/g, " ")
    .split(/[\s/-]+/)
    .filter((w) => w && !ORG_STOP_WORDS.has(w.toLowerCase()));
  if (!words.length) return "?";
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (words[0][0] + words[1][0]).toUpperCase();
}

/** "https://www.goboxers.com/sports/..." -> "goboxers.com" (the label of a SourceLink). */
export function sourceDomain(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

/** Full level name for chip titles: "NCAA D-III" -> "NCAA Division III", "NJCAA/JUCO" -> "Junior college (NJCAA, CCCAA)". */
export function levelFull(level: string | null | undefined): string | null {
  if (!level) return null;
  if (LEVEL_FULL[level]) return LEVEL_FULL[level];
  if (/^high school$/i.test(level)) return "High school";
  if (/^pro/i.test(level)) return "Professional or semi-pro";
  return level.replace(/\bD-(I{1,3})\b/, "Division $1");
}

/** Conference abbreviation for display: drops footnote markers left over from source tables ("NACC[g]" -> "NACC"). */
export function conferenceShort(abbr: string | null | undefined): string | null {
  if (!abbr) return null;
  return abbr.replace(/\[[^\]]*\]/g, "").trim() || null;
}

/* ---------- Places (one formatter for every screen, audit X10) ---------- */

const STATE_NAME: Record<string, string> = {
  AL: "Alabama", AK: "Alaska", AZ: "Arizona", AR: "Arkansas", CA: "California", CO: "Colorado", CT: "Connecticut",
  DE: "Delaware", DC: "District of Columbia", FL: "Florida", GA: "Georgia", HI: "Hawaii", ID: "Idaho", IL: "Illinois",
  IN: "Indiana", IA: "Iowa", KS: "Kansas", KY: "Kentucky", LA: "Louisiana", ME: "Maine", MD: "Maryland",
  MA: "Massachusetts", MI: "Michigan", MN: "Minnesota", MS: "Mississippi", MO: "Missouri", MT: "Montana",
  NE: "Nebraska", NV: "Nevada", NH: "New Hampshire", NJ: "New Jersey", NM: "New Mexico", NY: "New York",
  NC: "North Carolina", ND: "North Dakota", OH: "Ohio", OK: "Oklahoma", OR: "Oregon", PA: "Pennsylvania",
  RI: "Rhode Island", SC: "South Carolina", SD: "South Dakota", TN: "Tennessee", TX: "Texas", UT: "Utah",
  VT: "Vermont", VA: "Virginia", WA: "Washington", WV: "West Virginia", WI: "Wisconsin", WY: "Wyoming",
  PR: "Puerto Rico",
};

/** "OR" -> "Oregon", for a title or aria-label next to the abbreviation; unknown codes pass through. */
export function stateName(code: string | null | undefined): string | null {
  const c = code?.trim();
  if (!c) return null;
  return STATE_NAME[c.toUpperCase()] ?? c;
}

/**
 * Where a program or job is, for headers, meta lines and rails: "Forest Grove, OR" when the city is
 * known, else the two-letter state alone ("OR"); null when neither is. States are always abbreviated
 * (spell them out only in a title, with stateName()); a city is never invented.
 */
export function placeLong(city: string | null | undefined, state: string | null | undefined): string | null {
  const c = city?.trim() || null;
  const s = state?.trim().toUpperCase() || null;
  if (c && s) return `${c}, ${s}`;
  return c ?? s;
}

/** The state alone ("OR"), for compact rows that never show a city (conference peers). */
export function placeShort(state: string | null | undefined): string | null {
  return state?.trim().toUpperCase() || null;
}

/**
 * A posted location as a city and state: "Forest Grove, OR" -> { city: "Forest Grove", state: "OR" },
 * "OR" -> { state: "OR" }, "Forest Grove" -> { city: "Forest Grove" }.
 */
export function parsePlace(text: string | null | undefined): { city: string | null; state: string | null } {
  const t = text?.trim();
  if (!t) return { city: null, state: null };
  const m = /^(.*?),\s*([A-Za-z]{2})$/.exec(t);
  if (m) return { city: m[1].trim() || null, state: m[2].toUpperCase() };
  if (/^[A-Za-z]{2}$/.test(t)) return { city: null, state: t.toUpperCase() };
  return { city: t, state: null };
}

export type AvailabilityAudience = "search_firms" | "selected_programs" | "all_except_current";

/**
 * The private "Open to opportunities" status line (§8.5 MiniProfile, Me menu, settings):
 * "Off · only you see this", or "On · visible to …" naming the audience. Never shown publicly.
 */
export function availabilityStatus(open: boolean, audience: AvailabilityAudience = "all_except_current", currentProgram?: string | null): string {
  if (!open) return "Off · only you see this";
  if (audience === "search_firms") return "On · visible to search firms";
  if (audience === "selected_programs") return "On · visible to programs you chose";
  return `On · visible to employers except ${currentProgram ?? "your program"}`;
}
