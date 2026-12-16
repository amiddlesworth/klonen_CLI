import { describe, expect, it } from "vitest";
import { defaultScope, feedHref, inScope, parseScope, scopeLabel, scopeProse } from "@/components/feed/scope";
import { divisionKey, divisionLabel, divisionProse, divisionRank } from "@/components/search/params";
import { COLLEGE_LEVELS, isCollegeLevel, levelFromShort, levelFull, levelProse, levelRank, levelShort, levelsPhrase } from "@/lib/format";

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
    expect(levelFull("NJCAA/JUCO")).toBe("NJCAA junior college");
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
