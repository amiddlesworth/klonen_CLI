import { describe, expect, it } from "vitest";
import { careersSiteLabel, closesLabel, hasRealPostedAt, isOpenJob, jobSalary, postedLabel, shortDate } from "./labels";

const now = new Date("2026-12-16T12:00:00Z");

describe("careers-site postings", () => {
  it("shows a posted date only when it is real", () => {
    const d = new Date("2026-12-11T00:00:00Z");
    expect(hasRealPostedAt({ source: "aggregated", postedAt: d, postedAtKnown: true })).toBe(true);
    expect(hasRealPostedAt({ source: "aggregated", postedAt: d, postedAtKnown: false })).toBe(false);
    expect(hasRealPostedAt({ source: "native", postedAt: d })).toBe(true);
    expect(hasRealPostedAt({ source: "sample", postedAt: d })).toBe(false);
    expect(postedLabel(d, now, "aggregated")).toBe("Posted Dec 11");
  });

  it("closes after its closing day, not during it", () => {
    const closes = new Date("2026-12-16T00:00:00Z");
    expect(isOpenJob({ status: "open", closesAt: closes }, now)).toBe(true);
    expect(isOpenJob({ status: "open", closesAt: closes }, new Date("2026-12-17T00:00:01Z"))).toBe(false);
    expect(isOpenJob({ status: "open", closesAt: null }, now)).toBe(true);
    expect(isOpenJob({ status: "closed" }, now)).toBe(false);
    expect(closesLabel(new Date("2026-12-25T00:00:00Z"), now)).toBe("Closes Dec 25");
    expect(closesLabel(new Date("2026-12-15T00:00:00Z"), now)).toBe("Closed Dec 15");
    expect(shortDate(new Date("2027-03-16T00:00:00Z"), now)).toBe("Mar 16, 2027");
  });

  it("names the source", () => {
    expect(careersSiteLabel({ name: "Hinds Community College", shortName: "Hinds" })).toBe("From Hinds Community College careers site");
  });

  it("states pay with its period", () => {
    expect(jobSalary(36879, 105000, "year")).toBe("$37K–$105K");
    expect(jobSalary(57508, 57508, "year")).toBe("$58K");
    expect(jobSalary(20, 25, "hour")).toBe("$20–$25/hr");
    expect(jobSalary(1500, null, "month")).toBe("$1,500/mo");
    expect(jobSalary(null, null, null)).toBeNull();
  });
});
