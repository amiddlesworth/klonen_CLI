import { describe, expect, it } from "vitest";
import { adjacent, classifyTitle, primarySide, staffKindOf, type Group, type Side, type Tier } from "@/lib/recommend/classify";
import { MIN_PAY, ownPay, payrollComparable } from "@/lib/recommend/pay";
import { SAMPLE_OPENINGS } from "@/lib/recommend/samples";
import {
  applyFilters,
  coachProfile,
  coordinatorSides,
  payText,
  profileSummary,
  rankRecommendations,
  recencyWeight,
  scoreOpening,
  type CoachProfile,
  type JobInput,
  type StintInput,
} from "@/lib/recommend/score";

/*
 * Titles below are real strings from data/tenures.json (coaches' records) and data/jobs_public.json (the
 * open postings), so the classifier is tested on what it reads in production.
 */
type Want = { side: Side | null; groups?: Group[]; tier: Tier | null; generic?: boolean };
const REAL_TITLES: [string, Want][] = [
  ["Head Coach", { side: null, tier: 5 }],
  ["Head Football Coach", { side: null, tier: 5 }],
  ["Head Coach / Defensive Coordinator", { side: "defense", tier: 5 }],
  ["Assistant Coach", { side: null, tier: 2, generic: true }],
  ["Coach", { side: null, tier: 2, generic: true }],
  ["Assistant Football Coach", { side: null, tier: 2, generic: true }],
  ["Assistant Football Coach for 2026-2027 season", { side: null, tier: 2, generic: true }],
  ["Defensive Coordinator", { side: "defense", groups: [], tier: 4 }],
  ["Offensive Coordinator / Quarterbacks", { side: "offense", groups: ["qb"], tier: 4 }],
  ["Defensive Coordinator / Linebackers", { side: "defense", groups: ["lb"], tier: 4 }],
  ["Offensive Coordinator / Offensive Line Coach / Academic Coordinator", { side: "offense", groups: ["ol", "operations"], tier: 4 }],
  ["Assistant Football Coach - Offensive Coordinator", { side: "offense", tier: 4 }],
  ["Assistant Coach, Football Offensive Coordinator", { side: "offense", tier: 4 }],
  ["Co-Offensive Coordinator / Wide Receiver Coach", { side: "offense", groups: ["wr"], tier: 3 }],
  ["Co-offensive coordinator and inside receivers coach", { side: "offense", groups: ["wr"], tier: 3 }],
  ["Associate Head Coach / Offensive Line Coach", { side: "offense", groups: ["ol"], tier: 3 }],
  ["Chief of Staff / Associate Head Coach (Defense) / Defensive Backs", { side: "defense", tier: 3 }],
  ["Special Teams Coordinator", { side: "special_teams", groups: ["st"], tier: 3 }],
  ["Special Teams Coordinator / Safeties Coach", { side: "defense", groups: ["db", "st"], tier: 3 }],
  ["Pass Game Coordinator, Wide Receivers", { side: "offense", groups: ["wr"], tier: 3 }],
  ["Assistant Defensive Coordinator / Linebackers", { side: "defense", groups: ["lb"], tier: 2 }],
  ["Defensive Line", { side: "defense", groups: ["dl"], tier: 2 }],
  ["Wide Receivers Coach", { side: "offense", groups: ["wr"], tier: 2 }],
  ["Defensive Backs Coach", { side: "defense", groups: ["db"], tier: 2 }],
  ["Linebackers Coach", { side: "defense", groups: ["lb"], tier: 2 }],
  ["Outside Linebackers", { side: "defense", groups: ["lb"], tier: 2 }],
  ["Cornerbacks Coach", { side: "defense", groups: ["db"], tier: 2 }],
  ["Safeties Coach", { side: "defense", groups: ["db"], tier: 2 }],
  ["Secondary Coach", { side: "defense", groups: ["db"], tier: 2 }],
  ["Assistant DL Coach", { side: "defense", groups: ["dl"], tier: 2 }],
  ["Assistant Offensive Line Coach", { side: "offense", groups: ["ol"], tier: 2 }],
  ["Assistant Coach (QB)", { side: "offense", groups: ["qb"], tier: 2 }],
  ["Running Backs / Linebackers", { side: "offense", groups: ["rb", "lb"], tier: 2 }],
  ["Graduate Assistant", { side: null, groups: ["ga"], tier: 1 }],
  ["Student Assistant", { side: null, groups: ["ga"], tier: 1 }],
  ["Graduate assistant (defensive ends)", { side: "defense", groups: ["dl", "ga"], tier: 1 }],
  ["Defensive Graduate Assistant", { side: "defense", groups: ["ga"], tier: 1 }],
  ["Offensive Analyst", { side: "offense", groups: ["analyst"], tier: 1 }],
  ["Defensive Quality Control / Special Teams Assistant", { side: "defense", tier: 1 }],
  ["Director of Football Operations", { side: "staff", groups: ["operations"], tier: null }],
  ["Football Strength and Conditioning Coach", { side: "staff", groups: ["strength"], tier: null }],
  ["Head Strength and Conditioning Coach", { side: "staff", groups: ["strength"], tier: null }],
  ["Associate Director of Football Athletic Performance", { side: "staff", tier: null }],
  ["Assistant Director, Athletics Equipment Operations Football", { side: "staff", groups: ["operations"], tier: null }],
  ["Recruiting Personnel", { side: "staff", groups: ["recruiting"], tier: null }],
  ["Executive Assistant to the Head Football Coach", { side: "staff", tier: null }],
];

describe("classifyTitle on real titles", () => {
  it.each(REAL_TITLES)("%s", (title, want) => {
    const c = classifyTitle(title);
    expect(primarySide(c)).toBe(want.side);
    expect(c.tier).toBe(want.tier);
    if (want.groups) expect(c.groups).toEqual(want.groups);
    expect(c.generic).toBe(want.generic ?? false);
  });

  it("uses the stored unit only when the title names no side", () => {
    expect(primarySide(classifyTitle("Assistant Coach", "defense"))).toBe("defense");
    expect(primarySide(classifyTitle("Wide Receivers Coach", "defense"))).toBe("offense");
    expect(classifyTitle("Assistant Coach", "defense").generic).toBe(false);
  });

  it("reads abbreviations only in capitals", () => {
    expect(classifyTitle("DBs / Recruiting Coordinator").groups).toContain("db");
    expect(classifyTitle("TE Coach").groups).toEqual(["te"]);
    expect(classifyTitle("Director of the Football Office").groups).not.toContain("te");
  });

  it("knows adjacent groups both ways", () => {
    expect(adjacent("lb", "dl")).toBe(true);
    expect(adjacent("dl", "lb")).toBe(true);
    expect(adjacent("db", "lb")).toBe(true);
    expect(adjacent("ol", "te")).toBe(true);
    expect(adjacent("db", "dl")).toBe(false);
    expect(adjacent("qb", "lb")).toBe(false);
  });
});

/* ------------------------------------------------------------------ the coach */

const stint = (title: string, level: string | null, start: number | null, end: number | null, isCurrent = false, extra: Partial<StintInput> = {}): StintInput => ({
  title,
  level,
  orgId: `org-${title}-${start}`,
  startYear: start,
  endYear: end,
  isCurrent,
  ...extra,
});

const D3 = "NCAA D-III";
const D2 = "NCAA D-II";
const FCS = "NCAA D-I FCS";
const FBS = "NCAA D-I FBS";
const JUCO = "NJCAA/JUCO";
const NAIA = "NAIA";

function dbCoachD3(): CoachProfile {
  return coachProfile(
    [
      stint("Defensive Backs Coach", D3, 2023, null, true),
      stint("Defensive Graduate Assistant", D2, 2021, 2022),
      stint("Cornerback", D3, 2016, 2019, false, { asPlayer: true }),
    ],
    { orgId: "here", level: D3 },
    2026,
  );
}

describe("coachProfile", () => {
  it("weights recent stints more", () => {
    expect(recencyWeight({ startYear: 2020, endYear: null, isCurrent: true }, 2026)).toBe(1);
    expect(recencyWeight({ startYear: 2018, endYear: 2022, isCurrent: false }, 2026)).toBeCloseTo(0.5);
    expect(recencyWeight({ startYear: 2010, endYear: 2014, isCurrent: false }, 2026)).toBeCloseTo(0.125);
    expect(recencyWeight({ startYear: null, endYear: null, isCurrent: false }, 2026)).toBe(0.25);
  });

  it("reads a defensive backs coach and ignores the playing career", () => {
    const p = dbCoachD3();
    expect(p.primarySide).toBe("defense");
    expect(p.topGroups).toEqual(["db"]);
    expect(p.tier).toBe(2);
    expect(p.level).toBe(D3);
    expect(profileSummary(p)).toBe("defense, DBs, position coach, D-III");
  });

  it("lets the current role decide the rung, and recent history the side", () => {
    const p = coachProfile(
      [stint("Offensive Coordinator / Quarterbacks", D2, 2024, null, true), stint("Linebackers Coach", D2, 2012, 2015)],
      { orgId: "x", level: D2 },
      2026,
    );
    expect(p.tier).toBe(4);
    expect(p.primarySide).toBe("offense");
    expect(p.sideShare.offense).toBeGreaterThan(0.8);
  });

  it("has no level for a coach not at a college program now", () => {
    const p = coachProfile([stint("Defensive Coordinator", "high school", 2020, null, true)], { orgId: "hs", level: "high school" });
    expect(p.level).toBeNull();
  });
});

/* ------------------------------------------------------------------ scoring */

const job = (id: number, title: string, level: string | null, extra: Partial<JobInput> = {}): JobInput => ({
  id,
  title,
  level,
  orgId: `job-org-${id}`,
  salaryMin: null,
  salaryMax: null,
  salaryUnit: null,
  ...extra,
});

describe("level ladder", () => {
  const p = dbCoachD3();
  const lv = (level: string) => scoreOpening(p, job(1, "Defensive Backs Coach", level))!;
  it("scores one or two steps up above the same level, above a big jump, above a step down", () => {
    expect(lv(D2).parts.level).toBeGreaterThan(lv(D3).parts.level);
    expect(lv(FCS).parts.level).toBeGreaterThan(lv(D3).parts.level);
    expect(lv(D3).parts.level).toBeGreaterThan(lv(FBS).parts.level);
    expect(lv(FBS).parts.level).toBeGreaterThan(lv(NAIA).parts.level);
    expect(lv(NAIA).parts.level).toBeGreaterThan(lv(JUCO).parts.level);
  });
  it("words the step", () => {
    expect(lv(FCS).reasons.map((r) => r.text)).toContain("Step up: D-III → FCS");
    expect(lv(FBS).reasons.map((r) => r.text)).toContain("Big jump: D-III → FBS");
    expect(lv(D3).reasons.map((r) => r.text)).toContain("Same level (D-III)");
    expect(lv(NAIA).reasons.map((r) => r.text)).toContain("Step down: D-III → NAIA");
    expect(lv(FCS).stepUp).toBe(true);
  });
  it("forgives a step down that is a title step up (D-I position coach to D-II coordinator)", () => {
    const fcsDl = coachProfile([stint("Defensive Line Coach", FCS, 2022, null, true)], { orgId: "a", level: FCS });
    const sameRung = scoreOpening(fcsDl, job(1, "Defensive Line Coach", D2))!;
    const titleUp = scoreOpening(fcsDl, job(2, "Defensive Coordinator", D2))!;
    expect(titleUp.parts.level).toBeGreaterThan(sameRung.parts.level);
    expect(titleUp.reasons.map((r) => r.text)).toContain("Level: FCS → D-II");
    expect(titleUp.reasons.map((r) => r.text)).toContain("Title step up: position coach → coordinator");
    expect(titleUp.good).toBe(true);
  });
  it("never calls a move two levels down a good fit", () => {
    const fcsDl = coachProfile([stint("Defensive Line Coach", FCS, 2022, null, true)], { orgId: "a", level: FCS });
    expect(scoreOpening(fcsDl, job(1, "Defensive Coordinator", D3))!.good).toBe(false);
  });
});

describe("title ladder", () => {
  const ga = coachProfile([stint("Defensive Graduate Assistant", D2, 2025, null, true)], { orgId: "g", level: D2 });
  const t = (title: string) => scoreOpening(ga, job(1, title, D2))!;
  it("climbs GA -> position coach -> co-coordinator -> coordinator -> head coach", () => {
    expect(t("Linebackers Coach").tierStep).toBe(1);
    expect(t("Co-Defensive Coordinator").tierStep).toBe(2);
    expect(t("Defensive Coordinator").tierStep).toBe(3);
    expect(t("Head Football Coach").tierStep).toBe(4);
    expect(t("Linebackers Coach").parts.title).toBeGreaterThan(t("Defensive Coordinator").parts.title);
    expect(t("Linebackers Coach").reasons.map((r) => r.text)).toContain("Title step up: GA / analyst → position coach");
  });
  it("lets head coaches fit coordinator jobs on their side", () => {
    const hc = coachProfile(
      [stint("Head Coach / Defensive Coordinator", D3, 2024, null, true), stint("Defensive Coordinator / Inside Linebackers", D3, 2017, 2023)],
      { orgId: "r", level: D3 },
    );
    const dc = scoreOpening(hc, job(1, "Defensive Coordinator", FCS))!;
    const oc = scoreOpening(hc, job(2, "Offensive Coordinator", FCS))!;
    const head = scoreOpening(hc, job(3, "Head Football Coach", FCS))!;
    expect(dc.shown).toBe(true);
    expect(dc.parts.title).toBeGreaterThanOrEqual(0.5);
    expect(oc.shown).toBe(false);
    expect(head.score).toBeGreaterThan(dc.score);
    expect(head.reasons[0].text).toBe("Head coach opening · your current role");
    // A head coach is not sent position coach or quality control jobs, however well the side matches.
    expect(scoreOpening(hc, job(4, "Linebackers Coach", FBS))!.shown).toBe(false);
    expect(scoreOpening(hc, job(5, "Defensive Quality Control", FBS))!.shown).toBe(false);
  });
});

describe("scoring order", () => {
  it("ranks defensive jobs for a defensive coach: same group and the defensive coordinator job, then adjacent, then unnamed, offense last", () => {
    const p = dbCoachD3();
    const recs = rankRecommendations(
      [
        job(1, "Wide Receivers Coach", FCS),
        job(2, "Linebackers Coach", FCS),
        job(3, "Defensive Coordinator", D3),
        job(4, "Safeties Coach", FCS),
        job(5, "Assistant Football Coach", FCS),
        job(6, "Director of Football Operations", FCS),
      ].map((j) => scoreOpening(p, j)!),
    );
    expect(recs.map((r) => r.jobId)).toEqual([4, 3, 2, 5, 1, 6]);
    expect(recs[0].reasons[0].text).toBe("Defense · same position group (DBs)");
    expect(recs[1].reasons[0].text).toBe("Defense · your side of the ball");
    expect(recs[2].reasons[0].text).toBe("Defense · related position group (DBs → LBs)");
    expect(recs[0].good).toBe(true);
    expect(recs.find((r) => r.jobId === 1)!.shown).toBe(false);
    expect(recs.find((r) => r.jobId === 6)!.shown).toBe(false);
  });

  it("says when a posting names no position, and never calls it a good fit", () => {
    const r = scoreOpening(dbCoachD3(), job(1, "Assistant Football Coach", FCS))!;
    expect(r.reasons[0].text).toBe("Assistant coach · position not listed in the posting");
    expect(r.good).toBe(false);
  });

  it("skips the coach's own program", () => {
    expect(scoreOpening(dbCoachD3(), job(1, "Safeties Coach", D3, { orgId: "here" }))).toBeNull();
  });

  it("marks a long climb (two levels and two rungs) below a one-step move", () => {
    const p = dbCoachD3();
    const near = scoreOpening(p, job(1, "Defensive Coordinator", D2))!;
    const far = scoreOpening(p, job(2, "Defensive Coordinator", FBS))!;
    expect(near.score).toBeGreaterThan(far.score);
  });

  it("adds the network bonus from real links, worded without pronouns", () => {
    const p = dbCoachD3();
    const base = scoreOpening(p, job(1, "Safeties Coach", FCS))!;
    const known = scoreOpening(p, job(1, "Safeties Coach", FCS), { network: { firstDegree: 2, reached: 5, tie: null } })!;
    expect(known.score).toBeGreaterThan(base.score);
    expect(known.reasons.map((r) => r.text)).toContain("2 coaches you've worked with are on this staff");
    const named = scoreOpening(p, job(1, "Safeties Coach", FCS), { network: { firstDegree: 1, reached: 1, tie: null }, voice: { kind: "named", name: "Pat Ruley" } })!;
    expect(named.reasons.map((r) => r.text)).toContain("1 coach Pat Ruley has worked with is on this staff");
    for (const r of named.reasons) expect(r.text).not.toMatch(/\b(he|him|his|she|her|hers)\b/i);
  });

  it("weighs a link to the hiring manager above other connections", () => {
    const p = dbCoachD3();
    const staffOnly = scoreOpening(p, job(1, "Head Football Coach", D2), { network: { firstDegree: 2, reached: 5, tie: null } })!;
    const adFirst = scoreOpening(p, job(1, "Head Football Coach", D2), {
      network: { firstDegree: 0, reached: 1, tie: null, hiringManager: { role: "athletic_director", degree: 1 } },
    })!;
    const adSecond = scoreOpening(p, job(1, "Head Football Coach", D2), {
      network: { firstDegree: 0, reached: 3, tie: null, hiringManager: { role: "athletic_director", degree: 2 } },
    })!;
    expect(adFirst.parts.network).toBeGreaterThan(staffOnly.parts.network);
    expect(adSecond.parts.network).toBeGreaterThan(staffOnly.parts.network);
    expect(adFirst.reasons.map((r) => r.text)).toContain("You've worked with the AD");
    expect(adSecond.reasons.map((r) => r.text)).toContain("2nd degree to the hiring manager (the AD)");
    const named = scoreOpening(p, job(1, "Head Football Coach", D2), {
      network: { firstDegree: 0, reached: 1, tie: null, hiringManager: { role: "athletic_director", degree: 1 } },
      voice: { kind: "named", name: "Pat Ruley" },
    })!;
    expect(named.reasons.map((r) => r.text)).toContain("Pat Ruley has worked with the AD");
  });

  it("counts the approving AD on an assistant job, and says nothing without a real link", () => {
    const p = dbCoachD3();
    const withAd = scoreOpening(p, job(1, "Safeties Coach", FCS), {
      network: { firstDegree: 0, reached: 0, tie: null, hiringManager: { role: "head_coach", degree: null }, approver: { role: "athletic_director", degree: 1 } },
    })!;
    expect(withAd.parts.network).toBe(0.8);
    const none = scoreOpening(p, job(1, "Safeties Coach", FCS), {
      network: { firstDegree: 0, reached: 0, tie: null, hiringManager: { role: "head_coach", degree: null } },
    })!;
    expect(none.parts.network).toBe(0);
    expect(none.reasons.filter((r) => r.kind === "network")).toEqual([]);
  });

  it("filters: same side, step up only, has pay", () => {
    const p = dbCoachD3();
    const recs = [
      scoreOpening(p, job(1, "Safeties Coach", FCS, { salaryMin: 50_000, salaryMax: 60_000, salaryUnit: "year" }))!,
      scoreOpening(p, job(2, "Linebackers Coach", D3))!,
      scoreOpening(p, job(3, "Assistant Football Coach", FCS))!,
    ];
    expect(applyFilters(recs, { sameSide: true }).map((r) => r.jobId)).toEqual([1, 2]);
    expect(applyFilters(recs, { stepUp: true }).map((r) => r.jobId)).toEqual([1, 3]);
    expect(applyFilters(recs, { hasPay: true }).map((r) => r.jobId)).toEqual([1]);
  });
});

/* ------------------------------------------------------------------ good-fit gates */

describe("coordinator history", () => {
  const sides = (t: string) => coordinatorSides(t, classifyTitle(t));
  it("reads coordinator phrases on real titles, each with its own side", () => {
    expect(sides("Co-Offensive Coordinator / Quarterbacks")).toEqual(["offense"]);
    expect(sides("Offensive Line Coach - Run Game Coordinator / Strength & Conditioning")).toEqual(["offense"]);
    expect(sides("Defensive Pass Game Coordinator / Safeties")).toEqual(["defense"]);
    expect(sides("Pass Game Coordinator / Cornerbacks")).toEqual(["defense"]);
    expect(sides("Passing Game Coordinator / Wide Receivers")).toEqual(["offense"]);
    expect(sides("Recruiting Coordinator / Linebackers")).toEqual([]);
    expect(sides("Special Teams Coordinator / Running Backs")).toEqual(["special_teams"]);
    expect(sides("Defensive Coordinator / Special Teams")).toEqual(["defense"]);
  });
  it("does not count staff coordinators or JV roles", () => {
    for (const t of ["Video Coordinator", "Academic Coordinator / Wide Receivers", "Strength and Conditioning Coordinator", "Camp Coordinator", "Equipment Coordinator", "Scout Team Coordinator / Defensive Line", "JV Offensive Coordinator", "Offensive Quality Control Coordinator"])
      expect(sides(t), t).toEqual([]);
  });
  it("counts dated seasons once, and the longest coordinator run at one program", () => {
    const p = coachProfile(
      [
        stint("Offensive Coordinator", D2, 2024, 2024, false, { orgId: "x" }),
        stint("Offensive Coordinator / Quarterbacks", D2, 2025, null, true, { orgId: "x" }),
        stint("Wide Receivers Coach", D2, 2018, 2023, false, { orgId: "y" }),
        stint("Receivers Coach / Recruiting Coordinator", D2, 2020, 2021, false, { orgId: "y" }),
      ],
      { orgId: "x", level: D2 },
      2026,
    );
    expect(p.coordRun).toBe(3);
    expect(p.positionSeasons.offense).toBe(6);
    expect(p.coordSides).toEqual(["offense"]);
  });
});

describe("good fit for a coordinator opening, below coordinator", () => {
  const dbCoach = (start: number, level: string, extra: StintInput[] = []) =>
    coachProfile([stint("Defensive Backs Coach", level, start, null, true), ...extra], { orgId: "here", level }, 2026);
  it("needs coordinator history on that side for a step up", () => {
    const fresh = scoreOpening(dbCoach(2019, D3), job(1, "Defensive Coordinator", D2))!;
    expect(fresh.shown).toBe(true);
    expect(fresh.good).toBe(false);
    expect(fresh.reasons.map((r) => r.text)).toContain("No coordinator role on defense in your record yet");
    const withRc = scoreOpening(dbCoach(2025, D3, [stint("Defensive Pass Game Coordinator / Safeties", D3, 2022, 2024)]), job(1, "Defensive Coordinator", D2))!;
    const recruitingOnly = scoreOpening(dbCoach(2025, D3, [stint("Recruiting Coordinator / Safeties", D3, 2022, 2024)]), job(1, "Defensive Coordinator", D2))!;
    expect(recruitingOnly.good).toBe(false);
    expect(recruitingOnly.reasons.map((r) => r.text)).toContain("No coordinator role on defense in your record yet");
    expect(withRc.reasons.map((r) => r.text).join(" ")).not.toMatch(/No coordinator role/);
  });
  it("does not count coordinator history from the other side", () => {
    const p = dbCoach(2025, D3, [stint("Passing Game Coordinator / Wide Receivers", D3, 2020, 2024)]);
    expect(scoreOpening(p, job(1, "Defensive Coordinator", D2))!.good).toBe(false);
    expect(p.coordSides).toEqual(["offense"]);
  });
  it("allows five seasons as a position coach on that side for a move across or down a level", () => {
    expect(scoreOpening(dbCoach(2022, FCS), job(1, "Defensive Coordinator", D2))!.good).toBe(true);
    expect(scoreOpening(dbCoach(2023, FCS), job(1, "Defensive Coordinator", D2))!.good).toBe(false);
    // Position-coach seasons alone never make a step up a good fit, however many.
    expect(scoreOpening(dbCoach(2015, D3), job(1, "Defensive Coordinator", D2))!.good).toBe(false);
  });
  it("leaves current coordinators alone", () => {
    const dc = coachProfile([stint("Defensive Coordinator", D3, 2026, null, true)], { orgId: "here", level: D3 }, 2026);
    expect(scoreOpening(dc, job(1, "Defensive Coordinator", D2))!.good).toBe(true);
  });
});

describe("good fit for a head coaching opening, for a coordinator", () => {
  const oc = (stints: StintInput[]) => coachProfile(stints, { orgId: "here", level: D2 }, 2026);
  it("needs one coordinator stint of at least two seasons", () => {
    const one = scoreOpening(oc([stint("Offensive Coordinator", D2, 2026, null, true)]), job(1, "Head Football Coach", FCS))!;
    expect(one.shown).toBe(true);
    expect(one.good).toBe(false);
    expect(one.reasons.map((r) => r.text)).toContain("Your record shows under 2 seasons in one coordinator role");
    const two = scoreOpening(oc([stint("Offensive Coordinator", D2, 2025, null, true)]), job(1, "Head Football Coach", FCS))!;
    expect(two.good).toBe(true);
  });
  it("joins season-by-season rows at one program, but not stints at different programs", () => {
    const split = [stint("Offensive Coordinator", D2, 2025, 2025, false, { orgId: "here" }), stint("Offensive Coordinator", D2, 2026, null, true, { orgId: "here" })];
    expect(scoreOpening(oc(split), job(1, "Head Football Coach", FCS))!.good).toBe(true);
    const apart = [stint("Offensive Coordinator", D3, 2025, 2025, false, { orgId: "there" }), stint("Offensive Coordinator", D2, 2026, null, true, { orgId: "here" })];
    expect(scoreOpening(oc(apart), job(1, "Head Football Coach", FCS))!.good).toBe(false);
  });
  it("names the coach in the preview voice", () => {
    const r = scoreOpening(oc([stint("Offensive Coordinator", D2, 2026, null, true)]), job(1, "Head Football Coach", FCS), { voice: { kind: "named", name: "Pat Ruley" } })!;
    expect(r.reasons.map((x) => x.text)).toContain("Pat Ruley's record shows under 2 seasons in one coordinator role");
  });
});

describe("staff openings", () => {
  const staffJobs = [
    job(1, "Assistant Director, Athletics Equipment Operations Football", FBS),
    job(2, "Associate Director of Football Athletic Performance", FCS),
    job(3, "Director of Football Operations", FCS),
    job(4, "Director of Recruiting", FCS),
    job(5, "Assistant Director of Football Video", FCS),
  ];
  it("reads the exact staff kind", () => {
    expect(staffJobs.map((j) => staffKindOf(j.title))).toEqual(["equipment", "strength", "operations", "recruiting", "video"]);
    expect(staffKindOf("Head Strength and Conditioning Coach")).toBe("strength");
    expect(staffKindOf("Linebackers Coach")).toBeNull();
  });
  it("never shows staff openings to a coach whose record is all on the field", () => {
    for (const j of staffJobs) expect(scoreOpening(dbCoachD3(), j)!.shown, j.title).toBe(false);
  });
  it("matches only the same kind, done now or within four seasons", () => {
    const eq = coachProfile([stint("Head Equipment Manager", D2, 2024, null, true)], { orgId: "here", level: D2 }, 2026);
    const [equip, strength, ops, recruiting, video] = staffJobs.map((j) => scoreOpening(eq, j)!);
    expect(equip.good).toBe(true);
    expect(equip.reasons[0].text).toBe("Staff role · equipment, as in your record (current role)");
    for (const r of [strength, ops, recruiting, video]) expect(r.shown).toBe(false);
    const past = coachProfile([stint("Linebackers Coach", D2, 2023, null, true), stint("Strength and Conditioning Coach", D2, 2016, 2019)], { orgId: "here", level: D2 }, 2026);
    const old = scoreOpening(past, staffJobs[1])!;
    expect(old.good).toBe(false);
    expect(old.reasons[0].text).toBe("Staff role · strength and conditioning, last in your record in 2019");
    const recent = coachProfile([stint("Linebackers Coach", D2, 2025, null, true), stint("Strength and Conditioning Coach", D2, 2020, 2022)], { orgId: "here", level: D2 }, 2026);
    expect(scoreOpening(recent, staffJobs[1])!.reasons[0].text).toBe("Staff role · strength and conditioning, as in your record (through 2022)");
  });
});

/* ------------------------------------------------------------------ pay */

describe("pay", () => {
  it("formats posted pay", () => {
    expect(payText(57_508, 57_508, "year")).toBe("$58K");
    expect(payText(36_879, 105_000, "year")).toBe("$37K–$105K");
    expect(payText(4000, null, "month")).toBe("$4K a month");
    expect(payText(null, null, null)).toBeNull();
  });

  it("uses the posting's pay first and leaves pay out when there is no data", () => {
    const p = dbCoachD3();
    const posted = scoreOpening(p, job(1, "Safeties Coach", FCS, { salaryMin: 90_000, salaryMax: 90_000, salaryUnit: "year" }), {
      payroll: { year: 2025, n: 3, min: 50_000, max: 70_000, median: 60_000, tier: 2 },
    })!;
    expect(posted.reasons.filter((r) => r.kind === "pay").map((r) => r.text)).toEqual(["Listed pay $90K"]);
    const none = scoreOpening(p, job(2, "Safeties Coach", FCS))!;
    expect(none.reasons.some((r) => r.kind === "pay")).toBe(false);
    expect(none.hasPay).toBe(false);
  });

  it("falls back on public payroll for a similar role, and compares with the coach's own figure only when it exists", () => {
    const p = dbCoachD3();
    const r = scoreOpening(p, job(1, "Safeties Coach", FCS), { payroll: { year: 2026, n: 9, min: 55_016, max: 120_016, median: 70_013, tier: 2 }, own: { year: 2025, pay: 48_000 } })!;
    expect(r.reasons.filter((x) => x.kind === "pay").map((x) => x.text)).toEqual([
      "Public payroll: similar roles here paid $55K–$120K in 2026",
      "Above your 2025 payroll figure ($48K)",
    ]);
    const one = scoreOpening(p, job(1, "Safeties Coach", FCS), { payroll: { year: 2025, n: 1, min: 61_000, max: 61_000, median: 61_000, tier: 2 } })!;
    expect(one.reasons.find((x) => x.kind === "pay")!.text).toBe("Public payroll: similar role here paid $61K in 2025");
  });

  it("finds the comparable payroll rows: same rung, latest recent year, no stipends", () => {
    const rows = [
      { orgId: "i", title: "Assistant Football Coach", year: 2026, pay: 60_008 },
      { orgId: "i", title: "Assistant Football Coach", year: 2026, pay: 120_016 },
      { orgId: "i", title: "Assistant Football Coach", year: 2026, pay: 75_005 },
      { orgId: "i", title: "Assistant Football Coach", year: 2025, pay: 58_000 },
      { orgId: "i", title: "Head Football Coach", year: 2026, pay: 175_011 },
      { orgId: "i", title: "Football Camp Coach", year: 2026, pay: MIN_PAY - 1 },
    ];
    expect(payrollComparable(rows, "Assistant Football Coach", null, 2026)).toEqual({ year: 2026, n: 3, min: 60_008, max: 120_016, median: 75_005, tier: 2 });
    expect(payrollComparable(rows, "Head Football Coach", null, 2026)).toMatchObject({ n: 1, median: 175_011 });
    // EWU's payroll on file ends in 2013: too old to stand for today's pay.
    expect(payrollComparable([{ orgId: "e", title: "ASST FOOTBALL COACH", year: 2013, pay: 55_309 }], "Assistant Football Coach", null, 2026)).toBeNull();
    expect(payrollComparable(rows, "Assistant Director, Athletics Equipment Operations Football", null, 2026)).toBeNull();
  });

  it("reads the coach's own latest figure", () => {
    expect(ownPay([{ year: 2024, pay: 40_000 }, { year: 2025, pay: 42_000 }, { year: 2025, pay: 3_000 }], 2026)).toEqual({ year: 2025, pay: 42_000 });
    expect(ownPay([{ year: 2015, pay: 40_000 }], 2026)).toBeNull();
    expect(ownPay([])).toBeNull();
  });
});

describe("sample postings", () => {
  it("are made-up programs, never real ids", () => {
    for (const s of SAMPLE_OPENINGS) {
      expect(s.orgId.startsWith("sample-")).toBe(true);
      expect(String(s.id).startsWith("sample-")).toBe(true);
    }
  });
});
