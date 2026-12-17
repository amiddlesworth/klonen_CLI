/**
 * Public payroll rows (data/salary_observations.json) as rows for the payroll_rows table: football rows
 * at a known program only, without the payroll name. A row gets a person_id only when resolve.py already
 * tied a payroll record to that coach's stint (a tenure source of type public_salary_record with the same
 * dataset, year, title and program) and the payroll name carries the coach's last name, so a figure is
 * never pinned on the wrong person. Pure (no database), unit tested in payroll-rows.test.ts.
 */
import type { schema } from "../src/db";

type PayrollRow = typeof schema.payrollRows.$inferInsert;

export type SalaryObservation = {
  source_id: string;
  program_id: string | null;
  name: string;
  title: string | null;
  year: number;
  year_basis?: string | null;
  pay: number | null;
  pay_type?: string | null;
  football: boolean;
  source_url?: string | null;
};

export type TenureWithSources = {
  personId: string;
  orgId: string;
  sources?: { type: string; sourceId?: string; year?: number; title?: string | null }[];
};

export type PersonName = { id: string; lastName?: string | null; fullName: string };

const key = (sourceId: string, year: number, title: string, orgId: string) => `${sourceId}|${year}|${title.trim().toLowerCase()}|${orgId}`;

/** Lowercase letters only: "O'Brien-Smith" -> "obriensmith". */
const letters = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[^a-z]/g, "");

function lastNameOf(p: PersonName): string {
  const raw = p.lastName || p.fullName.replace(/,.*$/, "").trim().split(/\s+/).filter((w) => !/^(jr|sr|ii|iii|iv)\.?$/i.test(w)).pop() || "";
  return letters(raw);
}

export function toPayrollRows(obs: SalaryObservation[], tenures: TenureWithSources[], people: PersonName[]): { rows: PayrollRow[]; linked: number } {
  const byId = new Map(people.map((p) => [p.id, p]));
  // Stints resolve.py confirmed from payroll: which person each (dataset, year, title, program) belongs to.
  const claimants = new Map<string, Set<string>>();
  for (const t of tenures) {
    for (const s of t.sources ?? []) {
      if (s.type !== "public_salary_record" || !s.sourceId || s.year == null || !s.title) continue;
      const k = key(s.sourceId, s.year, s.title, t.orgId);
      claimants.set(k, (claimants.get(k) ?? new Set()).add(t.personId));
    }
  }
  const rows: PayrollRow[] = [];
  let linked = 0;
  for (const o of obs) {
    if (!o.football || !o.program_id || !o.title || o.pay == null || !Number.isFinite(o.pay) || o.pay <= 0) continue;
    let personId: string | null = null;
    const who = claimants.get(key(o.source_id, o.year, o.title, o.program_id));
    if (who) {
      const name = letters(o.name);
      const match = [...who].filter((id) => {
        const p = byId.get(id);
        const last = p ? lastNameOf(p) : "";
        return last.length >= 2 && name.includes(last);
      });
      if (match.length === 1) personId = match[0];
    }
    if (personId) linked++;
    rows.push({
      orgId: o.program_id,
      title: o.title.trim(),
      year: o.year,
      yearBasis: o.year_basis ?? null,
      pay: Math.round(o.pay),
      payType: o.pay_type ?? null,
      sourceId: o.source_id,
      sourceUrl: o.source_url ?? null,
      personId,
    });
  }
  return { rows, linked };
}
