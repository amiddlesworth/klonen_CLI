/*
 * Reading a coaching title for recommended openings: which side of the ball it is on, which position
 * groups it names, and where it sits on the title ladder. Pure, safe on server and client.
 *
 * The seniority ladder reuses the feed's roleRank (components/feed/text.ts), so a title ranks the same
 * here as in feed sentences; this module adds sides and position groups, which nothing else reads.
 */
import { cleanTitle, roleRank } from "@/components/feed/text";

export type Side = "offense" | "defense" | "special_teams" | "staff";
export const FIELD_SIDES = ["offense", "defense", "special_teams"] as const;

/** Position groups and staff kinds. qb..st are on the field; the rest are staff or entry roles. */
export type Group = "qb" | "rb" | "wr" | "te" | "ol" | "dl" | "lb" | "db" | "st" | "recruiting" | "strength" | "operations" | "analyst" | "ga";
export const FIELD_GROUPS: readonly Group[] = ["qb", "rb", "wr", "te", "ol", "dl", "lb", "db", "st"];
const STAFF_GROUPS: readonly Group[] = ["recruiting", "strength", "operations"];

export const GROUP_SIDE: Partial<Record<Group, Side>> = {
  qb: "offense",
  rb: "offense",
  wr: "offense",
  te: "offense",
  ol: "offense",
  dl: "defense",
  lb: "defense",
  db: "defense",
  st: "special_teams",
  recruiting: "staff",
  strength: "staff",
  operations: "staff",
};

/** Plural words for reasons: "same position group (DBs)". */
export const GROUP_LABEL: Record<Group, string> = {
  qb: "QBs",
  rb: "RBs",
  wr: "WRs",
  te: "TEs",
  ol: "OL",
  dl: "DL",
  lb: "LBs",
  db: "DBs",
  st: "special teams",
  recruiting: "recruiting",
  strength: "strength and conditioning",
  operations: "football operations",
  analyst: "analyst",
  ga: "graduate assistant",
};

export const SIDE_LABEL: Record<Side, string> = {
  offense: "Offense",
  defense: "Defense",
  special_teams: "Special teams",
  staff: "Staff",
};

/**
 * Groups that share most of the job: linebackers with the defensive line and with the secondary, the
 * offensive line with tight ends, tight ends with receivers. Symmetric.
 */
const ADJACENT: [Group, Group][] = [
  ["lb", "dl"],
  ["db", "lb"],
  ["ol", "te"],
  ["te", "wr"],
];

export function adjacent(a: Group, b: Group): boolean {
  return ADJACENT.some(([x, y]) => (x === a && y === b) || (x === b && y === a));
}

/**
 * The title ladder: 1 GA, analyst or quality control; 2 position coach; 3 co-coordinator, special teams
 * or pass/run game coordinator, associate or assistant head coach; 4 offensive or defensive coordinator;
 * 5 head coach. Null for staff roles off the ladder (operations, strength, recruiting staff).
 */
export type Tier = 1 | 2 | 3 | 4 | 5;
export const TIER_LABEL: Record<Tier, string> = {
  1: "GA / analyst",
  2: "position coach",
  3: "co-coordinator",
  4: "coordinator",
  5: "head coach",
};

export type TitleClass = {
  /** Sides the title names (empty: none named, such as "Assistant Football Coach"). */
  sides: Side[];
  /** Position groups and staff kinds it names, in the order they appear. */
  groups: Group[];
  tier: Tier | null;
  /** An on-field coaching role that names no side or position ("Assistant Coach", "Coach"). */
  generic: boolean;
};

/** Abbreviations matched case-sensitively on the original title ("TE", "DL"), so "the" or "de" never count. */
const ABBR: [RegExp, Group][] = [
  [/\bQBs?\b/, "qb"],
  [/\bRBs?\b/, "rb"],
  [/\bWRs?\b/, "wr"],
  [/\bTEs?\b/, "te"],
  [/\bOL\b|\bO-Line\b/, "ol"],
  [/\bDL\b|\bD-Line\b|\bDEs?\b|\bDTs?\b/, "dl"],
  [/\b[OI]?LBs?\b/, "lb"],
  [/\bDBs?\b|\bCBs?\b/, "db"],
  [/\bSTC?\b/, "st"],
  [/\bS&C\b/, "strength"],
  [/\bGAs?\b/, "ga"],
  [/\bQC\b/, "analyst"],
];

/** Words in a lowercased title. Order matters only for the returned group order. */
const WORDS: [RegExp, Group][] = [
  [/quarterback/, "qb"],
  [/running ?backs?|\bfullbacks?\b|\bh-backs?\b|\btailbacks?\b/, "rb"],
  [/receivers?|\bslot\b|wideouts?/, "wr"],
  [/tight ?ends?/, "te"],
  [/offensive line|o-line|\bcenters?\b|\bguards?\b|offensive tackles?/, "ol"],
  [/defensive line|d-line|defensive ends?|defensive tackles?|\bnose\b|\bedge\b|pass rush|defensive front|interior defensive|\bdefensive interior\b/, "dl"],
  [/linebacker/, "lb"],
  [/defensive backs?|secondary|safet(y|ies)|corner|nickel|cornerbacks?/, "db"],
  [/special teams|\bkick|\bpunt|specialists?|long snap|returners?/, "st"],
  [/recruit|personnel|scouting|player acquisition/, "recruiting"],
  [/strength|conditioning|athletic performance|sports performance|\bspeed\b|performance coach/, "strength"],
  [/operations|equipment|\bvideo|creative|social media|chief of staff|academic|nutrition|athletic trainer|\bmanager\b|administrat|director of football|executive assistant|\bscheduling\b/, "operations"],
  [/analyst|quality control/, "analyst"],
  [/graduate assistant|student assistant|\bintern\b|volunteer/, "ga"],
];

const OFFENSE_WORD = /\boffens(e|ive)\b|\bOC\b|passing game|pass game|run game|running game/;
const DEFENSE_WORD = /\bdefens(e|ive)\b|\bDC\b/;
const ST_WORD = /special teams|\bSTC\b/;

function tierFromRank(rank: number, coCoordinator: boolean): Tier {
  if (rank <= 0) return 5;
  if (rank <= 1) return 3;
  if (rank <= 2) return coCoordinator ? 3 : 4;
  if (rank <= 3) return 3;
  if (rank < 5) return 2;
  return 1;
}

/** Pieces of a title, split where a title joins two roles ("Assistant Football Coach - Offensive Coordinator"). */
function pieces(title: string): string[] {
  return title
    .split(/\s*[/,;|()]\s*|\s+[-–—]\s+|\s+and\s+|\s*&\s*/i)
    .map((s) => s.trim())
    .filter(Boolean);
}

const isHeadCoachTitle = (lower: string) =>
  /\bhead (football )?coach\b/.test(lower) &&
  !/\b(assistant|associate|asst\.?|assoc\.?) head\b/.test(lower) &&
  !/\b(jv|junior varsity|freshman|flag|strength|youth|middle school)\b|\bto the head (football )?coach\b|\boffice of the head\b/.test(lower);

/**
 * Side, groups and tier of a published title. `unit` (the stint's or posting's stored unit) fills in the
 * side when the title names none ("Assistant Coach" on a defensive staff list).
 */
export function classifyTitle(raw: string | null | undefined, unit?: string | null): TitleClass {
  const title = cleanTitle(raw ?? "");
  const lower = title.toLowerCase();
  const groups: Group[] = [];
  const add = (g: Group) => {
    if (!groups.includes(g)) groups.push(g);
  };
  for (const [re, g] of WORDS) if (re.test(lower)) add(g);
  for (const [re, g] of ABBR) if (re.test(title)) add(g);

  // A strength coach "for the offensive line" is still a strength coach; "Defensive Analyst" keeps its side.
  const sides: Side[] = [];
  const addSide = (s: Side) => {
    if (!sides.includes(s)) sides.push(s);
  };
  if (OFFENSE_WORD.test(title) || OFFENSE_WORD.test(lower)) addSide("offense");
  if (DEFENSE_WORD.test(title) || DEFENSE_WORD.test(lower)) addSide("defense");
  if (ST_WORD.test(title) || ST_WORD.test(lower)) addSide("special_teams");
  for (const g of groups) {
    const s = GROUP_SIDE[g];
    if (s && s !== "staff") addSide(s);
  }
  const head = isHeadCoachTitle(lower);
  // Tier: the most senior part, read whole and piece by piece (a coordinator after a dash or comma).
  let rank = roleRank(title);
  for (const p of pieces(title)) {
    const r = roleRank(p);
    if (r !== null && (rank === null || r < rank)) rank = r;
  }
  if (head) rank = 0;
  else if (rank === 0) rank = null; // roleRank's head coach that isn't one here (JV, flag, strength)
  // "Co-Offensive Coordinator" is a step below the coordinator, unless the title also holds a full one.
  const withoutCo = title.replace(/\bco-?\s*(offensive|defensive)\s+coordinator\b/gi, "");
  const co = withoutCo !== title && !/\b(?<!assistant )(offensive|defensive) coordinator\b/i.test(withoutCo);
  let tier: Tier | null = rank === null ? null : tierFromRank(rank, co);

  const fieldGroups = groups.filter((g) => FIELD_GROUPS.includes(g));
  const fieldSide = sides.length > 0;
  const coachWord = /\bcoach(es)?\b/.test(lower);

  // Entry roles: GA, student assistant, analyst, quality control, intern, volunteer. A position named in
  // the title ("Graduate assistant (defensive ends)") keeps them entry level unless a separate part of the
  // title is a coaching job of its own ("Offensive Analyst / Tight Ends Coach").
  const entry = /graduate assistant|student assistant|analyst|quality control|\bintern\b|volunteer|\bGAs?\b|\bQC\b/i.test(title);
  if (entry && (tier === null || tier <= 2)) {
    const ownJob = pieces(title).some((p) => /\bcoach(es)?\b/i.test(p) && !/graduate|student|analyst|quality control|intern|volunteer|\bGA\b|\bQC\b/i.test(p));
    if (!ownJob) tier = 1;
  }
  if (tier === 1 && !groups.includes("analyst") && !groups.includes("ga")) add(/analyst|quality control|\bqc\b/.test(lower) ? "analyst" : "ga");

  // Staff roles keep their own kind and leave the ladder: operations, strength, equipment and recruiting
  // staff, unless the title also coaches a position or a side.
  const staffKind = groups.some((g) => STAFF_GROUPS.includes(g));
  if (staffKind && !fieldGroups.length && !fieldSide && tier !== 5) {
    if (tier !== 1 && !(coachWord && !/strength|conditioning|performance/.test(lower))) tier = null;
    addSide("staff");
  } else if (staffKind && tier === null) addSide("staff");

  // A coach title with no side or position: fall back on the stored unit.
  if (!sides.length && unit && (FIELD_SIDES as readonly string[]).includes(unit)) addSide(unit as Side);
  if (!sides.length && unit === "staff" && tier === null) addSide("staff");
  // "Coach", "Assistant Coach", "Assistant Football Coach": an on-field coaching role, position unnamed.
  if (tier === null && coachWord && !sides.includes("staff")) tier = 2;
  const generic = !fieldGroups.length && !sides.some((s) => s !== "staff") && !sides.includes("staff") && tier !== null && tier >= 2 && tier <= 3;

  return { sides, groups, tier, generic };
}

/**
 * The exact kind of a staff title, for matching staff openings: equipment, strength and conditioning,
 * video, recruiting, or operations (everything else off the field: ops, creative, academics, admin).
 * Null when the title names none of them. Checked in that order, so "Equipment Operations" is equipment.
 */
export type StaffKind = "equipment" | "strength" | "video" | "recruiting" | "operations";
export const STAFF_KIND_LABEL: Record<StaffKind, string> = {
  equipment: "equipment",
  strength: "strength and conditioning",
  video: "video",
  recruiting: "recruiting",
  operations: "football operations",
};
const STAFF_KINDS: [RegExp, StaffKind][] = [
  [/equipment/, "equipment"],
  [/\bvideo|\bfilm\b/, "video"],
  [/strength|conditioning|athletic performance|sports performance|\bspeed\b|performance coach|\bS&C\b/i, "strength"],
  [/recruit|personnel|scouting|player acquisition/, "recruiting"],
  [/operations|creative|social media|chief of staff|academic|nutrition|athletic trainer|\bmanager\b|administrat|director of football|executive assistant|\bscheduling\b/, "operations"],
];

export function staffKindOf(raw: string | null | undefined): StaffKind | null {
  const title = cleanTitle(raw ?? "");
  const lower = title.toLowerCase();
  for (const [re, k] of STAFF_KINDS) if (re.test(lower) || re.test(title)) return k;
  return null;
}

/** The side a title is mainly about: its first named side, "staff" for staff roles, null when none. */
export function primarySide(c: TitleClass): Side | null {
  const field = c.sides.filter((s) => s !== "staff");
  if (field.length === 1) return field[0];
  // "Defensive Coordinator / Special Teams": the unit side leads special teams.
  if (field.length > 1) return field.find((s) => s !== "special_teams") ?? field[0];
  return c.sides.includes("staff") ? "staff" : null;
}
