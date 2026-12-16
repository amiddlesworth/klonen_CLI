import { describe, expect, it } from "vitest";
import { defaultScope, feedHref, inScope, parseScope, scopeLabel, scopeProse } from "@/components/feed/scope";
import { divisionKey, divisionLabel, divisionProse, divisionRank } from "@/components/search/params";
import { coverageSentence } from "@/app/about/coverage";
import { COLLEGE_LEVELS, isCollegeLevel, levelFromAlias, levelFromShort, levelFull, levelProse, levelRank, levelShort, levelsPhrase } from "@/lib/format";

describe("level helpers", () => {
  it("badges every college level", () => {
    expect(COLLEGE_LEVELS.map(levelShort)).toEqual(["FBS", "FCS", "D-II", "D-III", "NAIA", "JUCO"]);
    expect(levelShort("high school")).toBe("High school");
    expect(levelShort("pro/semi-pro")).toBe("Pro");
    expect(levelShort("NCAA D-I")).toBe("D-I");
  });
  it("round-trips badge values and orders levels", () => {
    for (const l of COLLEGE_LEVELS) expect(levelFromShort(levelShort(l))).toBe(l);
    expect(levelFromShort("XYZ")).toBeNull();
    expect([...COLLEGE_LEVELS].reverse().sort((a, b) => levelRank(a) - levelRank(b))).toEqual([...COLLEGE_LEVELS]);
    expect(levelRank("high school")).toBeGreaterThan(levelRank("NJCAA/JUCO"));
    expect(isCollegeLevel("NAIA")).toBe(true);
    expect(isCollegeLevel("high school")).toBe(false);
  });
  it("names levels in titles and sentences", () => {
    expect(levelFull("NCAA D-I FBS")).toBe("NCAA Division I FBS");
    expect(levelFull("NJCAA/JUCO")).toBe("Junior college (NJCAA, CCCAA)");
    expect(levelProse("NCAA D-III")).toBe("Division III");
    expect(levelsPhrase(["NCAA D-III"])).toBe("Division III");
    expect(levelsPhrase(["NCAA D-III", "NCAA D-I FBS"])).toBe("FBS and Division III");
    expect(levelsPhrase(["NAIA", "NCAA D-II", "NCAA D-I FCS"])).toBe("FCS, Division II and NAIA");
    expect(levelsPhrase([...COLLEGE_LEVELS])).toBe("college");
    expect(levelsPhrase([])).toBe("college");
  });
});

describe("search level facet", () => {
  it("resolves aliases to one key", () => {
    expect(divisionKey("NCAA D-III")).toBe("d3");
    expect(divisionKey("d3")).toBe("d3");
    expect(divisionKey("Division II")).toBe("d2");
    expect(divisionKey("FBS")).toBe(divisionKey("NCAA D-I FBS"));
    expect(divisionKey("fcs")).toBe("fcs");
    expect(divisionKey("NJCAA")).toBe("juco");
    expect(divisionKey("JUCO")).toBe("juco");
    expect(divisionKey("naia")).toBe("naia");
  });
  it("labels and orders values", () => {
    expect(divisionLabel("FBS")).toBe("Division I FBS");
    expect(divisionLabel("D-III")).toBe("Division III");
    expect(divisionProse("JUCO")).toBe("junior college");
    expect(["JUCO", "D-III", "FBS", "NAIA"].sort((a, b) => divisionRank(a) - divisionRank(b))).toEqual(["FBS", "D-III", "NAIA", "JUCO"]);
  });
});

describe("feed scope", () => {
  const d3 = { level: "NCAA D-III", conferenceAbbr: "NWC" };
  const fbs = { level: "NCAA D-I FBS", conferenceAbbr: "SEC" };
  it("defaults to the viewer's level", () => {
    expect(parseScope({}, "NCAA D-III")).toEqual({ level: "NCAA D-III", conference: null, isDefault: true });
    expect(parseScope({}, "high school").level).toBeNull();
    expect(parseScope({ level: "bogus" }, "NCAA D-III").isDefault).toBe(true);
  });
  it("reads a level, a conference or every level", () => {
    expect(parseScope({ level: "FBS" }, "NCAA D-III")).toEqual({ level: "NCAA D-I FBS", conference: null, isDefault: false });
    expect(parseScope({ level: "D-III", conference: "nwc" }, null)).toEqual({ level: "NCAA D-III", conference: "NWC", isDefault: false });
    expect(parseScope({ level: "all" }, "NCAA D-III").level).toBeNull();
  });
  it("filters organizations", () => {
    const all = { level: null, conference: null, isDefault: false };
    expect(inScope(d3, defaultScope("NCAA D-III"))).toBe(true);
    expect(inScope(fbs, defaultScope("NCAA D-III"))).toBe(false);
    expect(inScope(fbs, all)).toBe(true);
    expect(inScope({ level: "high school", conferenceAbbr: null }, all)).toBe(false);
    expect(inScope(d3, { level: "NCAA D-III", conference: "MIAC", isDefault: false })).toBe(false);
  });
  it("labels and links", () => {
    expect(scopeLabel(defaultScope("NCAA D-III"))).toBe("Division III");
    expect(scopeLabel({ level: null, conference: null, isDefault: false })).toBe("All levels");
    expect(scopeLabel({ level: "NJCAA/JUCO", conference: null, isDefault: false })).toBe("Junior college");
    expect(scopeProse({ level: "NCAA D-III", conference: "NWC", isDefault: false })).toBe("the NWC");
    expect(feedHref("moves", { scope: defaultScope("NCAA D-III") })).toBe("/feed?filter=moves");
    expect(feedHref("moves", { kind: "hires", page: 2, scope: { level: "NCAA D-I FBS", conference: "SEC", isDefault: false } })).toBe("/feed?filter=moves&kind=hires&level=FBS&conference=SEC&page=2");
  });
});

describe("feed ?level= aliases (the same spellings search accepts)", () => {
  it("reads a level however it is written", () => {
    for (const [raw, level] of [
      ["fbs", "NCAA D-I FBS"],
      ["FBS", "NCAA D-I FBS"],
      ["fcs", "NCAA D-I FCS"],
      ["d2", "NCAA D-II"],
      ["d3", "NCAA D-III"],
      ["Division III", "NCAA D-III"],
      ["d-iii", "NCAA D-III"],
      ["naia", "NAIA"],
      ["juco", "NJCAA/JUCO"],
      ["NJCAA", "NJCAA/JUCO"],
    ] as const) {
      expect(levelFromAlias(raw), raw).toBe(level);
      const s = parseScope({ level: raw }, "NCAA D-III");
      expect(s.level, raw).toBe(level);
      expect(s.isDefault).toBe(false);
      expect(s.unknownLevel).toBeUndefined();
    }
    expect(parseScope({ level: "ALL" }, "NCAA D-III").level).toBeNull();
  });
  it("flags a level it can't read instead of falling back silently", () => {
    const s = parseScope({ level: "d9" }, "NCAA D-III");
    expect(s.level).toBe("NCAA D-III");
    expect(s.unknownLevel).toBe("d9");
    expect(levelFromAlias("high school")).toBeNull();
    expect(levelFromAlias("d1")).toBeNull();
  });
});

describe("About coverage sentence", () => {
  it("names only the levels with a registry, with staff counts", () => {
    const text = coverageSentence([{ level: "NCAA D-III", programs: 244, withStaff: 196 }]);
    expect(text).toContain("public directory of Division III football programs");
    expect(text).toContain("244 Division III programs (196 of them with staff listed)");
    expect(text).toContain("FBS, FCS, Division II, NAIA and junior college programs are added as their staff pages are read.");
    expect(text).not.toMatch(/every level|NJCAA \(junior college\)/);
  });
  it("makes no directory claim without registry data", () => {
    expect(coverageSentence(null)).not.toMatch(/director/);
    expect(coverageSentence([])).not.toMatch(/director/);
  });
});
