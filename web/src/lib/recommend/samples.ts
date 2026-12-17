/*
 * Sample postings for the demo preview only (/demo/openings). They are NOT real openings: the programs
 * are made up (no real school has these names), every surface labels them "Sample", they are never stored
 * in the jobs table, and they never appear on /jobs, the feed or a program page. They exist because only
 * nine real postings are open, which makes a thin demo of how matching reads.
 */
import type { JobInput } from "./score";

export type SampleOpening = JobInput & {
  id: string;
  employmentType: string;
  org: { id: string; name: string; shortName: string; level: string; state: string | null };
};

const org = (id: string, name: string, level: string, state: string | null) => ({ id, name, shortName: name, level, state });

const ARDENVALE = org("sample-ardenvale", "Ardenvale State", "NCAA D-I FCS", null);
const CORWIN = org("sample-corwin-bay", "Corwin Bay College", "NCAA D-II", null);
const HALVERSON = org("sample-halverson", "Halverson Tech", "NCAA D-I FBS", null);
const QUILLON = org("sample-quillon", "Quillon College", "NCAA D-III", null);
const TAMSWORTH = org("sample-tamsworth", "Tamsworth State", "NAIA", null);

function sample(id: string, o: SampleOpening["org"], title: string, unit: string | null, pay: [number, number] | null): SampleOpening {
  return {
    id,
    title,
    unit,
    level: o.level,
    orgId: o.id,
    org: o,
    employmentType: "Full-time",
    salaryMin: pay?.[0] ?? null,
    salaryMax: pay?.[1] ?? null,
    salaryUnit: pay ? "year" : null,
  };
}

export const SAMPLE_OPENINGS: SampleOpening[] = [
  sample("sample-1", ARDENVALE, "Defensive Coordinator / Linebackers Coach", "defense", [88_000, 96_000]),
  sample("sample-2", CORWIN, "Defensive Backs Coach", "defense", [52_000, 58_000]),
  sample("sample-3", HALVERSON, "Outside Linebackers Coach", "defense", null),
  sample("sample-4", CORWIN, "Special Teams Coordinator / Safeties Coach", "special_teams", [56_000, 60_000]),
  sample("sample-5", ARDENVALE, "Offensive Line Coach", "offense", [70_000, 75_000]),
  sample("sample-6", QUILLON, "Head Football Coach", null, null),
  sample("sample-7", TAMSWORTH, "Quarterbacks Coach / Passing Game Coordinator", "offense", [44_000, 48_000]),
  sample("sample-8", HALVERSON, "Defensive Quality Control", "defense", null),
];

export const SAMPLE_LABEL = "Sample posting · not a real opening";
