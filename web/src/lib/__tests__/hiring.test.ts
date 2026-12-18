import { describe, expect, it } from "vitest";
import { adSourceKind, adSourcePhrase, hiringRoles, type HiringStaff } from "@/lib/hiring";

const staff = (over: Partial<HiringStaff> = {}): HiringStaff => ({
  athleticDirectors: [{ personId: "p-ad", title: "Director of Athletics" }],
  footballAdministrators: [{ personId: "p-fsa", title: "Senior Associate AD / Football Sport Administrator" }],
  headCoaches: [{ personId: "p-hc", title: "Head Football Coach" }],
  ...over,
});

describe("hiringRoles", () => {
  it("makes the athletic director the hiring manager for a head coach opening", () => {
    const plan = hiringRoles("head_coach", staff());
    expect(plan.manager).toMatchObject({ personId: "p-ad", role: "athletic_director" });
    expect(plan.also.map((r) => r.personId)).toEqual(["p-fsa"]);
  });

  it("makes the head coach the hiring manager for an assistant opening, with the AD also involved", () => {
    const plan = hiringRoles("position_coach", staff());
    expect(plan.manager).toMatchObject({ personId: "p-hc", role: "head_coach" });
    expect(plan.also.map((r) => r.role)).toEqual(["athletic_director", "football_administrator"]);
  });

  it("falls back to the AD when the staff page names no head coach", () => {
    const plan = hiringRoles("coordinator", staff({ headCoaches: [] }));
    expect(plan.manager?.personId).toBe("p-ad");
  });

  it("lists a person once when the AD is also the football administrator", () => {
    const plan = hiringRoles("head_coach", staff({ footballAdministrators: [{ personId: "p-ad", title: "Director of Athletics (Sport Administrator: Football)" }] }));
    expect(plan.manager?.personId).toBe("p-ad");
    expect(plan.also).toEqual([]);
  });

  it("knows nobody when the program has no hiring staff on record", () => {
    expect(hiringRoles("head_coach", undefined)).toEqual({ manager: null, also: [] });
    expect(hiringRoles("head_coach", staff({ athleticDirectors: [], footballAdministrators: [] })).manager).toBeNull();
  });

  it("keeps a dual-role head coach and AD as the hiring manager once", () => {
    const plan = hiringRoles("position_coach", staff({ athleticDirectors: [{ personId: "p-hc", title: "Athletic Director / Head Football Coach" }], footballAdministrators: [] }));
    expect(plan.manager?.personId).toBe("p-hc");
    expect(plan.also).toEqual([]);
  });
});

describe("adSourcePhrase", () => {
  it("names the page the AD listing comes from", () => {
    expect(adSourceKind("directory_title")).toBe("staff_directory");
    expect(adSourceKind(null)).toBe("staff_directory");
    expect(adSourceKind("university_page")).toBe("university_page");
    expect(adSourceKind("university_press_release")).toBe("university_press_release");
    expect(adSourcePhrase("Georgia", { kind: "university_page", url: "https://www.uga.edu/x" })).toBe("Georgia's university leadership page");
    expect(adSourcePhrase("Navy", { kind: "university_press_release", url: null })).toBe("an official Navy press release announcing the hire");
    expect(adSourcePhrase("Alabama", { kind: "staff_directory", url: null })).toBe("Alabama's athletics staff directory");
    expect(adSourcePhrase("Alabama", null)).toBe("Alabama's athletics staff directory");
  });
});
