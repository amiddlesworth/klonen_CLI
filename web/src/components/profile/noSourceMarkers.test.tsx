import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PlayingCard } from "./CareerEntries";
import { ExperienceCard } from "./ExperienceCard";
import { buildLedger, type SportRow } from "./model";

// Vitest compiles the components' JSX with the classic runtime (React.createElement).
Object.assign(globalThis, { React });

/*
 * Founder decision (docs/STATUS.md): no per-stint source or confidence markers on the public profile.
 * The evidence sentence stays in the record (edit view, claim review); the header links the bio once.
 */

const EVIDENCE = "Ruley arrived at Susquehanna in 2017 as defensive coordinator and inside linebackers coach.";
const org = { id: "susq", slug: "susquehanna", name: "Susquehanna University", shortName: "Susquehanna", nickname: null, level: "NCAA D-III", conference: null, conferenceAbbr: null, state: "PA", inRegistry: true, kind: "college" };
let id = 1;
const row = (o: Partial<SportRow>): SportRow =>
  ({
    id: id++,
    role: "Defensive Coordinator",
    roleGroup: "coordinator",
    unit: null,
    startYear: 2017,
    endYear: 2022,
    isCurrent: false,
    asPlayer: false,
    yearsExplicit: true,
    evidence: EVIDENCE,
    sourceUrl: "https://susquehannasports.com/staff/ruley",
    verified: true,
    sport: "football",
    org,
    ...o,
  }) as SportRow;

const props = { strip: [], seasons: 6, undatedRoles: 0, personName: "Pat Ruley", firstName: "Pat", slug: "pat-ruley", inferredKeyYear: null };

describe("public profile shows no per-stint source markers", () => {
  const rows = [row({ role: "Associate Head Coach", startYear: 2023, endYear: null, isCurrent: true }), row({})];
  const groups = buildLedger(rows, { orgId: "susq", directoryTitle: "Associate Head Coach / Defensive Coordinator" });

  it("Experience has no Source toggle, evidence sentence, bio title note or source link", () => {
    for (const owner of [false, true]) {
      const html = renderToStaticMarkup(<ExperienceCard groups={groups} owner={owner} {...props} />);
      expect(html).toContain("Defensive Coordinator");
      expect(html).not.toContain(EVIDENCE);
      expect(html).not.toMatch(/>\s*Source\s*</);
      expect(html).not.toContain("<details");
      expect(html).not.toContain("susquehannasports.com");
      expect(html).not.toContain("Title in the bio");
    }
  });

  it("coach edits are noted once for the list, never per stint", () => {
    const html = renderToStaticMarkup(<ExperienceCard groups={groups} owner {...props} editedBy="Pat" />);
    expect(html).not.toContain("Coach-provided");
    expect(html).not.toContain("Source says");
    expect(html.match(/Edited by Pat/g)).toHaveLength(1);
  });

  it("Playing career has no Source toggle or evidence sentence", () => {
    const html = renderToStaticMarkup(<PlayingCard rows={[row({ asPlayer: true, role: "Player (linebacker)" })]} explainInferred={false} />);
    expect(html).not.toContain(EVIDENCE);
    expect(html).not.toContain("susquehannasports.com");
  });
});
