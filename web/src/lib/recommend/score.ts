/*
 * Recommended openings: how well each open job fits one coach's record. Pure (no database), so every
 * rule is unit tested (lib/__tests__/recommend.test.ts). lib/queries/recommend.ts feeds it real rows.
 *
 * A score is 0..100 from five parts, each 0..1:
 *   fit      40%  side of the ball and position group (the job reads like work the coach has done)
 *   level    25%  same level or one or two steps up scores highest; a step down scores low unless the
 *                 title steps up
 *   title    20%  one step up the title ladder scores highest, then the same rung
 *   pay       5%  posted pay or public payroll for a similar role there, compared with the coach's own
 *                 public payroll figure when there is one; no data is neutral and gives no reason
 *   network  10%  the hiring manager first (the athletic director for a head coach job, else the head coach,
 *                 lib/hiring.ts): a 1st- or 2nd-degree link to them outweighs everyone else; then people the
 *                 coach has shared a staff with on the current staff, played or coached there, reach (real
 *                 links only: tree edges and administrator-coach links)
 * Every reason shown is built from those same facts; nothing is guessed.
 *
 * "Good fit" also needs the experience the job asks for (goodCap): a coordinator opening, for anyone below
 * coordinator, needs coordinator history on that side, or five seasons as a position coach there and a
 * move across or down a level; a head coaching opening, for a coordinator, needs one coordinator stint of
 * two seasons. Staff openings match only the same kind of staff work, current or within four seasons.
 */
import { CURRENT_SEASON } from "@/lib/brand";
import { isCollegeLevel, levelRank, levelShort } from "@/lib/format";
import {
  FIELD_GROUPS,
  FIELD_SIDES,
  GROUP_LABEL,
  SIDE_LABEL,
  STAFF_KIND_LABEL,
  TIER_LABEL,
  adjacent,
  classifyTitle,
  primarySide,
  staffKindOf,
  type Group,
  type Side,
  type StaffKind,
  type Tier,
  type TitleClass,
} from "./classify";

export type FieldSide = (typeof FIELD_SIDES)[number];

/* ------------------------------------------------------------------ the coach */

export type StintInput = {
  title: string;
  unit?: string | null;
  /** The program's stored level ("NCAA D-III"); null or a non-college level for high school, pro, other. */
  level: string | null;
  orgId: string;
  startYear: number | null;
  endYear: number | null;
  isCurrent: boolean;
  asPlayer?: boolean;
  sport?: string;
};

export type CoachProfile = {
  /** Recency-weighted share of on-field coaching per side (sums to 1 when there is any). */
  sideShare: Record<FieldSide, number>;
  /** Recency-weighted share per position group or staff kind (field groups sum to 1 among themselves). */
  groupShare: Partial<Record<Group, number>>;
  /** Share of all weight in staff roles (operations, strength, recruiting staff). */
  staffShare: number;
  primarySide: FieldSide | null;
  /** Position groups with a real share (at least 20%), largest first. */
  topGroups: Group[];
  /** Title rung of the current role (the most senior current college role; else the latest role). */
  tier: Tier | null;
  /** Current college level, null when the current job is not at a college program. */
  level: string | null;
  orgId: string | null;
  headCoach: boolean;
  /**
   * Sides with coordinator history: a coordinator or co-coordinator title on that side (pass game, run
   * game, special teams and recruiting coordinator titles count), or a head coaching job (both sides).
   */
  coordSides: FieldSide[];
  /** Distinct dated seasons as a position coach (or co-coordinator) on each side. */
  positionSeasons: Record<FieldSide, number>;
  /** Longest run of consecutive dated seasons as a coordinator or head coach at one program. */
  coordRun: number;
  /** Latest season in each kind of staff role (the current season for a current role); null when undated. */
  staffLast: Partial<Record<StaffKind, number | null>>;
};

/** How recent staff history must be for a staff opening to be a match: current, or within four seasons. */
export const STAFF_RECENT = 4;
/** Seasons as a position coach on a side that make a coordinator opening a good fit without coordinator history. */
export const POSITION_SEASONS_FOR_COORD = 5;
/** Seasons in one coordinator stint that make a head coaching opening a good fit for a coordinator. */
export const COORD_SEASONS_FOR_HEAD = 2;

/** The seasons a stint covers, when it is dated. A current stint runs to this season. */
function stintSeasons(s: Pick<StintInput, "startYear" | "endYear" | "isCurrent">, season: number): number[] {
  const end = s.isCurrent ? season : (s.endYear ?? s.startYear);
  const start = s.startYear ?? (s.isCurrent ? season : s.endYear);
  if (start == null || end == null || end < start || end - start > 60) return [];
  const out: number[] = [];
  for (let y = start; y <= end; y++) out.push(y);
  return out;
}

/**
 * The sides a title shows coordinator experience on. Only coordinator phrases count, each with its own side:
 * offensive or defensive coordinator (co- and assistant included, and OC/DC), pass or run game coordinator
 * (offense unless the phrase or the title's positions say defense) and special teams coordinator. Recruiting
 * coordinator runs recruiting, not a unit, so it does not count; nor do video, academic, strength, camp, equipment, scout team and
 * quality control coordinators are staff work, not coordinator history. JV roles never count.
 */
export function coordinatorSides(title: string, c: TitleClass): FieldSide[] {
  if (/\b(jv|junior varsity|freshman)\b/i.test(title)) return [];
  const out = new Set<FieldSide>();
  const lower = title.toLowerCase();
  if (/\boffensive coordinator\b|\bco-?\s*offensive coordinator\b/.test(lower) || /\b(co-?)?OC\b/.test(title)) out.add("offense");
  if (/\bdefensive coordinator\b|\bco-?\s*defensive coordinator\b/.test(lower) || /\b(co-?)?DC\b/.test(title)) out.add("defense");
  const defensivePositions = c.groups.some((g) => g === "dl" || g === "lb" || g === "db") && !c.groups.some((g) => ["qb", "rb", "wr", "te", "ol"].includes(g));
  for (const m of lower.matchAll(/(defensive\s+)?(pass(ing)?|run(ning)?)[- ]game coordinator/g)) out.add(m[1] || defensivePositions ? "defense" : "offense");
  if (/special teams coordinator|\bSTC\b/i.test(title)) out.add("special_teams");
  return FIELD_SIDES.filter((f) => out.has(f));
}

/** How much a stint counts: the current one fully, then half every four seasons; undated stints a little. */
export function recencyWeight(s: Pick<StintInput, "startYear" | "endYear" | "isCurrent">, season = CURRENT_SEASON): number {
  if (s.isCurrent) return 1;
  const last = s.endYear ?? s.startYear;
  if (last == null) return 0.25;
  const age = Math.max(0, season - last);
  return Math.pow(0.5, age / 4);
}

/** The coach's record read for matching: coaching stints only (no playing career, no other sports). */
export function coachProfile(stints: StintInput[], current: { orgId: string | null; level: string | null }, season = CURRENT_SEASON): CoachProfile {
  const coaching = stints.filter((s) => !s.asPlayer && (s.sport ?? "football") === "football");
  const side: Record<FieldSide, number> = { offense: 0, defense: 0, special_teams: 0 };
  const group: Partial<Record<Group, number>> = {};
  let staff = 0;
  let total = 0;
  const classes = coaching.map((s) => ({ s, c: classifyTitle(s.title, s.unit), w: recencyWeight(s, season) }));
  for (const { c, w } of classes) {
    total += w;
    const field = c.sides.filter((x): x is FieldSide => x !== "staff");
    // A title naming two sides ("Special Teams Coordinator / Safeties") splits its weight between them.
    for (const f of field) side[f] += w / field.length;
    if (!field.length && c.sides.includes("staff")) staff += w;
    const fg = c.groups.filter((g) => FIELD_GROUPS.includes(g));
    for (const g of fg) group[g] = (group[g] ?? 0) + w / fg.length;
    for (const g of c.groups.filter((g) => !FIELD_GROUPS.includes(g))) group[g] = (group[g] ?? 0) + w;
  }
  const sideTotal = side.offense + side.defense + side.special_teams;
  const sideShare: Record<FieldSide, number> = sideTotal
    ? { offense: side.offense / sideTotal, defense: side.defense / sideTotal, special_teams: side.special_teams / sideTotal }
    : { offense: 0, defense: 0, special_teams: 0 };
  const fieldGroupTotal = FIELD_GROUPS.reduce((n, g) => n + (group[g] ?? 0), 0);
  const groupShare: Partial<Record<Group, number>> = {};
  for (const [g, v] of Object.entries(group) as [Group, number][]) {
    groupShare[g] = FIELD_GROUPS.includes(g) ? (fieldGroupTotal ? v / fieldGroupTotal : 0) : total ? v / total : 0;
  }
  const primary = sideTotal ? (Object.entries(sideShare) as [FieldSide, number][]).sort((a, b) => b[1] - a[1])[0][0] : null;
  const topGroups = FIELD_GROUPS.filter((g) => (groupShare[g] ?? 0) >= 0.2).sort((a, b) => (groupShare[b] ?? 0) - (groupShare[a] ?? 0));

  // The current rung: the most senior current role at a college program, else any current role, else the latest.
  const cur = classes.filter((x) => x.s.isCurrent);
  const college = cur.filter((x) => isCollegeLevel(x.s.level));
  const pool = college.length ? college : cur.length ? cur : [...classes].sort((a, b) => (b.s.endYear ?? b.s.startYear ?? 0) - (a.s.endYear ?? a.s.startYear ?? 0)).slice(0, 1);
  const tiers = pool.map((x) => x.c.tier).filter((t): t is Tier => t !== null);
  const tier = tiers.length ? (Math.max(...tiers) as Tier) : null;

  // Coordinator history, position-coach seasons and staff history, read from the same stints.
  const coordSides = new Set<FieldSide>();
  const posYears: Record<FieldSide, Set<number>> = { offense: new Set(), defense: new Set(), special_teams: new Set() };
  const coordYears = new Map<string, Set<number>>();
  const staffLast: Partial<Record<StaffKind, number | null>> = {};
  for (const { s, c } of classes) {
    const field = c.sides.filter((x): x is FieldSide => x !== "staff");
    const years = stintSeasons(s, season);
    if (c.tier === 5) for (const f of FIELD_SIDES) coordSides.add(f);
    else if (c.tier !== null && c.tier >= 2) for (const f of coordinatorSides(s.title, c)) coordSides.add(f);
    if (c.tier === 2 || c.tier === 3) for (const f of field) for (const y of years) posYears[f].add(y);
    if (c.tier !== null && c.tier >= 4) {
      const set = coordYears.get(s.orgId) ?? new Set<number>();
      for (const y of years) set.add(y);
      coordYears.set(s.orgId, set);
    }
    const kind = staffKindOf(s.title);
    if (kind) {
      const last = years.length ? years[years.length - 1] : null;
      const prev = staffLast[kind];
      staffLast[kind] = prev == null ? last : last == null ? prev : Math.max(prev, last);
    }
  }
  let coordRun = 0;
  for (const set of coordYears.values()) {
    const ys = [...set].sort((a, b) => a - b);
    let run = 0;
    for (let i = 0; i < ys.length; i++) {
      run = i > 0 && ys[i] === ys[i - 1] + 1 ? run + 1 : 1;
      coordRun = Math.max(coordRun, run);
    }
  }

  return {
    sideShare,
    groupShare,
    staffShare: total ? staff / total : 0,
    primarySide: primary,
    topGroups,
    tier,
    level: isCollegeLevel(current.level) ? current.level : null,
    orgId: current.orgId,
    headCoach: tier === 5,
    coordSides: FIELD_SIDES.filter((f) => coordSides.has(f)),
    positionSeasons: { offense: posYears.offense.size, defense: posYears.defense.size, special_teams: posYears.special_teams.size },
    coordRun,
    staffLast,
  };
}

/* ------------------------------------------------------------------ the job */

export type JobInput = {
  id: number | string;
  title: string;
  unit?: string | null;
  level: string | null;
  orgId: string;
  salaryMin: number | null;
  salaryMax: number | null;
  /** "year" | "month" | "hour"; null with figures means yearly. */
  salaryUnit: string | null;
};

/** Public payroll for a role like this one at the job's program, latest year on file. */
export type PayrollComparable = { year: number; n: number; min: number; max: number; median: number; tier: Tier | null };
/** The coach's own latest public payroll figure. */
export type OwnPay = { year: number; pay: number };
/** Who hires for the job (lib/hiring.ts) and how near the coach is to them on real links. */
export type HiringFacts = { role: "athletic_director" | "football_administrator" | "head_coach"; degree: 1 | 2 | 3 | null };
/** Who the coach knows on the program's current staff, from real tree links (lib/queries/connections.ts getWayIn). */
export type NetworkFacts = {
  firstDegree: number;
  reached: number;
  tie: "played" | "coached" | null;
  /** The hiring manager (and, for an assistant job, the AD who approves), when the school's records name them. */
  hiringManager?: HiringFacts | null;
  approver?: HiringFacts | null;
};

/**
 * Whose record the reasons talk about: the signed-in coach ("you"), or, on the clearly labelled demo
 * preview, a named coach in the third person (no pronouns: the name is repeated).
 */
export type Voice = { kind: "you" } | { kind: "named"; name: string };

export type ScoreContext = {
  payroll?: PayrollComparable | null;
  own?: OwnPay | null;
  network?: NetworkFacts | null;
  voice?: Voice;
  /** The season "recent" is measured from; defaults to the current one. */
  season?: number;
};

type Words = { your: string; yourRecord: string; youVerb: (you: string, they: string) => string; subject: string };

function words(v: Voice = { kind: "you" }): Words {
  if (v.kind === "you") return { your: "your", yourRecord: "your record", youVerb: (you) => `you ${you}`, subject: "You" };
  const poss = v.name.endsWith("s") ? `${v.name}'` : `${v.name}'s`;
  return { your: poss, yourRecord: `${poss} record`, youVerb: (_you, they) => `${v.name} ${they}`, subject: v.name };
}

export type ReasonKind = "fit" | "level" | "title" | "pay" | "network";
export type Reason = { kind: ReasonKind; text: string; tone: "plus" | "neutral" | "minus" };

export type Recommendation = {
  jobId: number | string;
  score: number;
  parts: Record<ReasonKind, number>;
  reasons: Reason[];
  /** For the filters. */
  sameSide: boolean;
  stepUp: boolean;
  hasPay: boolean;
  /** Above the line to show at all, and above the "good fit" line. */
  shown: boolean;
  good: boolean;
  /** Level steps up (positive) or down; null when either level is unknown. */
  levelStep: number | null;
  tierStep: number | null;
};

export const WEIGHTS: Record<ReasonKind, number> = { fit: 0.4, level: 0.25, title: 0.2, pay: 0.05, network: 0.1 };
/** Shown: the job reads like the coach's kind of work at all, and the whole adds up. */
export const SHOW_MIN = { fit: 0.3, score: 45 };
/** A good fit: the coach's side and group (or a head coaching job), a strong score, at most one level down. */
export const GOOD_MIN = { fit: 0.6, score: 65 };

const NEUTRAL_PAY = 0.4;

function fmtK(n: number): string {
  return `$${Math.round(n / 1000)}K`;
}

/** "$57K", "$37K–$105K", "$4K a month", "$25 an hour". */
export function payText(min: number | null, max: number | null, unit: string | null): string | null {
  const lo = min ?? max;
  const hi = max ?? min;
  if (lo == null || hi == null) return null;
  if (unit === "hour") return lo === hi ? `$${lo} an hour` : `$${lo}–$${hi} an hour`;
  const range = lo === hi ? fmtK(lo) : `${fmtK(lo)}–${fmtK(hi)}`;
  return unit === "month" ? `${range} a month` : range;
}

/** Yearly figure for a comparison, or null (hourly pay is not compared). */
function yearly(min: number | null, max: number | null, unit: string | null): number | null {
  const v = max ?? min;
  if (v == null) return null;
  if (unit === "month") return v * 12;
  if (unit === "hour") return null;
  return v;
}

/* ------------------------------------------------------------------ parts */

function levelPart(coachLevel: string | null, jobLevel: string | null, tierStep: number | null): { score: number; step: number | null; reason: Reason | null } {
  if (!coachLevel || !isCollegeLevel(jobLevel)) return { score: 0.5, step: null, reason: null };
  // COLLEGE_LEVELS runs FBS first, junior college last: a lower rank is a higher level.
  const step = levelRank(coachLevel) - levelRank(jobLevel);
  const from = levelShort(coachLevel);
  const to = levelShort(jobLevel);
  if (step === 0) return { score: 0.8, step, reason: { kind: "level", text: `Same level (${to})`, tone: "neutral" } };
  if (step > 0) {
    const score = [0.8, 1, 0.95, 0.7, 0.55, 0.45][Math.min(step, 5)];
    return { score, step, reason: { kind: "level", text: `${step >= 3 ? "Big jump" : "Step up"}: ${from} → ${to}`, tone: "plus" } };
  }
  // A step down: low, unless the title steps up (a D-I position coach to a D-II coordinator).
  const titleUp = (tierStep ?? 0) > 0;
  const score = titleUp ? (step === -1 ? 0.65 : step === -2 ? 0.5 : 0.3) : step === -1 ? 0.35 : step === -2 ? 0.2 : 0.1;
  return { score, step, reason: { kind: "level", text: `${titleUp ? "Level" : "Step down"}: ${from} → ${to}`, tone: titleUp ? "neutral" : "minus" } };
}

function titlePart(coach: CoachProfile, job: TitleClass): { score: number; step: number | null; reason: Reason | null } {
  const ct = coach.tier;
  const jt = job.tier;
  if (ct === null || jt === null) return { score: 0.5, step: null, reason: null };
  const step = jt - ct;
  const from = TIER_LABEL[ct];
  const to = TIER_LABEL[jt];
  // A generic "Assistant Coach" posting names no rung above position coach; say so rather than guess.
  if (step === 0) return { score: 0.75, step, reason: { kind: "title", text: `Same title level (${to})`, tone: "neutral" } };
  if (step > 0) {
    const score = step === 1 ? 1 : step === 2 ? 0.75 : 0.45;
    return { score, step, reason: { kind: "title", text: `${step >= 3 ? "Big title jump" : "Title step up"}: ${from} → ${to}`, tone: "plus" } };
  }
  // Head coaches fit coordinator jobs (often a level up); other steps down score low.
  const score = ct === 5 && jt === 4 ? 0.55 : step === -1 ? 0.35 : 0.1;
  return { score, step, reason: { kind: "title", text: `Title: ${from} → ${to}`, tone: score >= 0.5 ? "neutral" : "minus" } };
}

function fitPart(coach: CoachProfile, job: TitleClass, jobTitle: string, w: Words, season: number): { score: number; sameSide: boolean; hide?: boolean; reason: Reason } {
  const jSide = primarySide(job);
  // Head coaching jobs (both sides): head coaches and coordinators first; a co-coordinator or position
  // coach is a long way from it.
  if (job.tier === 5) {
    const t = coach.tier ?? 0;
    const score = t === 5 ? 1 : t === 4 ? 0.8 : t === 3 ? 0.5 : t === 2 ? 0.3 : 0.1;
    return { score, sameSide: t >= 3, reason: { kind: "fit", text: coach.headCoach ? `Head coach opening · ${w.your} current role` : "Head coach opening", tone: score >= 0.6 ? "plus" : "neutral" } };
  }
  // Staff roles match only the same kind of staff work (equipment, strength and conditioning, video,
  // recruiting, operations), done now or within four seasons. Coaches with no such history get none.
  if (jSide === "staff" || (job.sides.includes("staff") && !job.sides.some((s) => s !== "staff"))) {
    const kind = staffKindOf(jobTitle) ?? "operations";
    const label = STAFF_KIND_LABEL[kind];
    const last = coach.staffLast[kind];
    if (last != null && last >= season - STAFF_RECENT) {
      const when = last >= season ? "current role" : `through ${last}`;
      return { score: 1, sameSide: true, hide: false, reason: { kind: "fit", text: `Staff role · ${label}, as in ${w.yourRecord} (${when})`, tone: "plus" } };
    }
    if (kind in coach.staffLast) {
      const text = last == null ? `Staff role · ${label}, undated in ${w.yourRecord}` : `Staff role · ${label}, last in ${w.yourRecord} in ${last}`;
      return { score: 0.3, sameSide: false, hide: false, reason: { kind: "fit", text, tone: "neutral" } };
    }
    return { score: 0.05, sameSide: false, hide: true, reason: { kind: "fit", text: `Staff role (${label}), not in ${w.yourRecord}`, tone: "minus" } };
  }
  // A coaching job that names no side or position ("Assistant Football Coach").
  if (!jSide) {
    const onField = coach.primarySide !== null || (coach.tier !== null && coach.tier <= 4);
    const score = coach.headCoach ? 0.3 : onField ? 0.5 : 0.2;
    return { score, sameSide: false, reason: { kind: "fit", text: "Assistant coach · position not listed in the posting", tone: "neutral" } };
  }
  const side = jSide;
  const share = coach.sideShare[side] ?? 0;
  const sideWord = SIDE_LABEL[side];
  const jobGroups = job.groups.filter((g) => FIELD_GROUPS.includes(g));
  const sameSide = coach.primarySide === side;
  if (jobGroups.length) {
    const same = jobGroups.find((g) => coach.topGroups.includes(g));
    if (same) return { score: 1, sameSide, reason: { kind: "fit", text: `${sideWord} · same position group (${GROUP_LABEL[same]})`, tone: "plus" } };
    for (const g of jobGroups) {
      const near = coach.topGroups.find((cg) => adjacent(cg, g));
      if (near) return { score: 0.75, sameSide, reason: { kind: "fit", text: `${sideWord} · related position group (${GROUP_LABEL[near]} → ${GROUP_LABEL[g]})`, tone: "plus" } };
    }
  }
  let score = share >= 0.5 ? (jobGroups.length ? 0.55 : 0.6 + 0.4 * share) : share * 0.6;
  // Head coaches fit coordinator jobs on a side they have coached (or when the record names no side).
  if (coach.headCoach && job.tier === 4 && (share >= 0.2 || coach.primarySide === null)) score = Math.max(score, 0.6);
  const text = share >= 0.5 ? `${sideWord} · ${w.your} side of the ball` : share >= 0.2 ? `${sideWord} · part of ${w.yourRecord}` : `${sideWord} · not ${w.your} usual side of the ball`;
  return { score, sameSide, reason: { kind: "fit", text, tone: share >= 0.5 ? "plus" : share >= 0.2 ? "neutral" : "minus" } };
}

function payPart(job: JobInput, ctx: ScoreContext, w: Words): { score: number; has: boolean; reasons: Reason[] } {
  const posted = payText(job.salaryMin, job.salaryMax, job.salaryUnit);
  const reasons: Reason[] = [];
  let figure: number | null = null;
  if (posted) {
    reasons.push({ kind: "pay", text: `Listed pay ${posted}`, tone: "neutral" });
    figure = yearly(job.salaryMin, job.salaryMax, job.salaryUnit);
  } else if (ctx.payroll && ctx.payroll.n > 0) {
    const p = ctx.payroll;
    const amount = p.n === 1 || p.min === p.max ? fmtK(p.median) : `${fmtK(p.min)}–${fmtK(p.max)}`;
    reasons.push({ kind: "pay", text: `Public payroll: similar ${p.n === 1 ? "role" : "roles"} here paid ${amount} in ${p.year}`, tone: "neutral" });
    figure = p.median;
  }
  if (!reasons.length) return { score: NEUTRAL_PAY, has: false, reasons };
  let score = 0.5;
  if (ctx.own && figure) {
    const ratio = figure / ctx.own.pay;
    if (ratio >= 1.1) {
      score = 1;
      reasons.push({ kind: "pay", text: `Above ${w.your} ${ctx.own.year} payroll figure (${fmtK(ctx.own.pay)})`, tone: "plus" });
    } else if (ratio <= 0.9) {
      score = 0.2;
      reasons.push({ kind: "pay", text: `Below ${w.your} ${ctx.own.year} payroll figure (${fmtK(ctx.own.pay)})`, tone: "minus" });
    } else {
      score = 0.6;
      reasons.push({ kind: "pay", text: `Close to ${w.your} ${ctx.own.year} payroll figure (${fmtK(ctx.own.pay)})`, tone: "neutral" });
    }
  }
  return { score, has: true, reasons };
}

const WHO: Record<HiringFacts["role"], string> = { athletic_director: "the AD", football_administrator: "the football administrator", head_coach: "the head coach" };

/**
 * The network part (0..1) and its reasons. A link to the hiring manager outweighs every other connection:
 * 1st degree 1.0, 2nd degree 0.9, against at most 0.75 for coaches the coach has worked with on the staff.
 * For an assistant job, a 1st-degree link to the approving AD counts 0.8. Every reason names a real link.
 */
function networkPart(n: NetworkFacts | null | undefined, w: Words): { score: number; reasons: Reason[] } {
  if (!n) return { score: 0, reasons: [] };
  const reasons: Reason[] = [];
  let score = 0;
  const hm = n.hiringManager;
  if (hm?.degree === 1) {
    score = 1;
    reasons.push({ kind: "network", text: `${w.youVerb("'ve worked with", "has worked with").replace(" '", "'").replace(/^./, (c) => c.toUpperCase())} ${WHO[hm.role]}`, tone: "plus" });
  } else if (hm?.degree === 2) {
    score = 0.9;
    reasons.push({ kind: "network", text: `2nd degree to the hiring manager (${WHO[hm.role]})`, tone: "plus" });
  }
  const ap = n.approver;
  if (ap?.degree === 1 && score < 0.8) {
    score = 0.8;
    reasons.push({ kind: "network", text: `${w.youVerb("'ve worked with", "has worked with").replace(" '", "'").replace(/^./, (c) => c.toUpperCase())} ${WHO[ap.role]}`, tone: "plus" });
  }
  if (n.firstDegree > 0) {
    const worked = w.youVerb("'ve worked with", "has worked with").replace(" '", "'");
    const text = n.firstDegree === 1 ? `1 coach ${worked} is on this staff` : `${n.firstDegree} coaches ${worked} are on this staff`;
    score = Math.max(score, n.firstDegree >= 2 ? 0.75 : 0.7);
    if (!(hm?.degree === 1 && hm.role === "head_coach" && n.firstDegree === 1)) reasons.push({ kind: "network", text, tone: "plus" });
  } else if (n.tie) {
    score = Math.max(score, 0.6);
    reasons.push({ kind: "network", text: `${w.subject} ${n.tie === "played" ? "played here" : "coached here before"}`, tone: "plus" });
  } else if (hm?.degree === 3) {
    score = Math.max(score, 0.45);
    reasons.push({ kind: "network", text: `3rd degree to the hiring manager (${WHO[hm.role]})`, tone: "neutral" });
  } else if (n.reached > 0) {
    score = Math.max(score, 0.35);
    reasons.push({ kind: "network", text: `${w.subject} can reach ${n.reached} on this staff within three steps`, tone: "neutral" });
  }
  return { score, reasons: reasons.slice(0, 2) };
}

/**
 * Experience a "good fit" needs on top of the score, as the reason it is held at "worth a look" (null
 * when nothing is missing):
 *   - a coordinator opening, for anyone below coordinator: coordinator history on that side, or a move
 *     across or down a level with at least five seasons as a position coach on that side;
 *   - a head coaching opening, for a coordinator: one coordinator stint of at least two seasons.
 */
function goodCap(coach: CoachProfile, job: TitleClass, levelStep: number | null, w: Words): Reason | null {
  const ct = coach.tier ?? 0;
  if (job.tier === 4 && ct < 4) {
    const side = primarySide(job);
    if (!side || side === "staff") return null;
    if (coach.coordSides.includes(side)) return null;
    const seasons = coach.positionSeasons[side];
    if (levelStep !== null && levelStep <= 0 && seasons >= POSITION_SEASONS_FOR_COORD) return null;
    const sideWord = SIDE_LABEL[side].toLowerCase();
    return { kind: "title", text: `No coordinator role on ${sideWord} in ${w.yourRecord} yet`, tone: "neutral" };
  }
  if (job.tier === 5 && (ct === 4 || ct === 3) && coach.coordRun < COORD_SEASONS_FOR_HEAD) {
    return { kind: "title", text: `${w.subject === "You" ? "Your" : w.your.charAt(0).toUpperCase() + w.your.slice(1)} record shows under ${COORD_SEASONS_FOR_HEAD} seasons in one coordinator role`, tone: "neutral" };
  }
  return null;
}

/* ------------------------------------------------------------------ score */

/** One open job scored for one coach. Jobs at the coach's own program are not recommended (null). */
export function scoreOpening(coach: CoachProfile, job: JobInput, ctx: ScoreContext = {}): Recommendation | null {
  if (coach.orgId && job.orgId === coach.orgId) return null;
  const jc = classifyTitle(job.title, job.unit);
  const title = titlePart(coach, jc);
  const level = levelPart(coach.level, job.level, title.step);
  const w = words(ctx.voice);
  const season = ctx.season ?? CURRENT_SEASON;
  const fit = fitPart(coach, jc, job.title, w, season);
  const pay = payPart(job, ctx, w);
  const net = networkPart(ctx.network, w);
  const parts: Record<ReasonKind, number> = { fit: fit.score, level: level.score, title: title.score, pay: pay.score, network: net.score };
  // Levels and rungs climbed together: three or more at once (D-III coordinator to FCS head coach) is a long
  // reach, so it still shows but below a one- or two-step move.
  const climb = Math.max(0, level.step ?? 0) + Math.max(0, title.step ?? 0);
  const stretch = climb >= 4 ? 0.65 : climb === 3 ? 0.8 : 1;
  const score = Math.round(100 * stretch * (Object.keys(WEIGHTS) as ReasonKind[]).reduce((s, k) => s + WEIGHTS[k] * parts[k], 0));
  const reasons = [fit.reason, level.reason, title.reason, ...pay.reasons, ...net.reasons].filter((r): r is Reason => !!r);
  // Three rungs down (a head coach to a position coach), or two without a level step up, is not a recommendation.
  const tooFarDown = title.step !== null && (title.step <= -3 || (title.step <= -2 && (level.step ?? 0) <= 0));
  const shown = fit.score >= SHOW_MIN.fit && score >= SHOW_MIN.score && !tooFarDown && !fit.hide;
  const cap = goodCap(coach, jc, level.step, w);
  if (shown && cap) reasons.push(cap);
  return {
    jobId: job.id,
    score,
    parts,
    reasons,
    sameSide: fit.sameSide,
    stepUp: (level.step ?? 0) > 0 || (title.step ?? 0) > 0,
    hasPay: pay.has,
    shown,
    // A good fit is never more than one level down, even with a title step up.
    good: shown && !cap && fit.score >= GOOD_MIN.fit && score >= GOOD_MIN.score && (level.step === null || level.step >= -1),
    levelStep: level.step,
    tierStep: title.step,
  };
}

/** Best first: score, then the stronger fit, then the job id for a stable order. */
export function rankRecommendations<T extends Recommendation>(recs: T[]): T[] {
  return [...recs].sort((a, b) => b.score - a.score || b.parts.fit - a.parts.fit || String(a.jobId).localeCompare(String(b.jobId)));
}

export type RecFilters = { sameSide?: boolean; stepUp?: boolean; hasPay?: boolean };

export function applyFilters<T extends Recommendation>(recs: T[], f: RecFilters): T[] {
  return recs.filter((r) => (!f.sameSide || r.sameSide) && (!f.stepUp || r.stepUp) && (!f.hasPay || r.hasPay));
}

/** Plain words for what the coach's record reads as, for the empty state: "defense, D-III, coordinator". */
export function profileSummary(c: CoachProfile): string {
  const parts: string[] = [];
  if (c.headCoach) parts.push("head coach");
  else {
    if (c.primarySide) parts.push(SIDE_LABEL[c.primarySide as Side].toLowerCase());
    if (c.topGroups[0]) parts.push(GROUP_LABEL[c.topGroups[0]]);
    if (c.tier) parts.push(TIER_LABEL[c.tier]);
  }
  if (c.level) parts.push(levelShort(c.level)!);
  return parts.join(", ");
}

