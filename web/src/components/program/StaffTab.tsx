import { ChevronDown, ExternalLink, Users } from "lucide-react";
import type { ReactNode } from "react";
import { ContextLine } from "@/components/data/ContextLine";
import { InferredFootnote, InferredYear } from "@/components/data/InferredYear";
import { ButtonLink } from "@/components/ui/Button";
import { Card, CardHeader } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { Icon } from "@/components/ui/Icon";
import { sourceDomain } from "@/lib/format";
import { PROGRAM_STAFF_UNIT_LABEL, getProgramStaff, getStaffStints, staffLedger, type RangeYear, type StaffLedger, type ProgramOrg } from "@/lib/queries/program";
import { LedgerPersonRow, LedgerUndated } from "./LedgerPersonRow";
import { LedgerRange, RangeRuns } from "./LedgerRange";
import { displayTitle, evidenceReason, peopleCount } from "./text";

function Year({ year }: { year: RangeYear }) {
  return (
    <span className="num whitespace-nowrap">
      {year.inferred ? <InferredYear reason={evidenceReason(year.evidence)}>{year.text}</InferredYear> : year.text}
    </span>
  );
}

/** Rows shown per unit before "Show N more" (FBS and FCS staffs list 40–90 people). */
export const UNIT_ROW_LIMIT = 12;
/** A staff this size gets the "Jump to" unit links above the cards. */
const BIG_STAFF = 40;

/**
 * The first UNIT_ROW_LIMIT rows (the viewer's own row is always among them), then the rest behind a
 * native <details> "Show N more", so the page renders small and still expands without JavaScript.
 */
function UnitRows({ rows }: { rows: { key: string; node: ReactNode; isViewer: boolean }[] }) {
  let head = rows.slice(0, UNIT_ROW_LIMIT);
  let tail = rows.slice(UNIT_ROW_LIMIT);
  const viewer = tail.find((r) => r.isViewer);
  if (viewer) {
    head = [...head.slice(0, UNIT_ROW_LIMIT - 1), viewer];
    tail = [...rows.slice(UNIT_ROW_LIMIT - 1, UNIT_ROW_LIMIT), ...tail.filter((r) => r !== viewer)];
  }
  const list = (items: typeof rows, cls?: string) => (
    <ul className={cls ?? "divide-y divide-divider"}>
      {items.map((r) => (
        <li key={r.key} className="py-3 first:pt-0 last:pb-0">
          {r.node}
        </li>
      ))}
    </ul>
  );
  if (!tail.length) return list(head);
  return (
    <>
      {list(head)}
      <details className="group/more mt-3 border-t border-divider pt-3">
        <summary className="relative inline-flex h-8 cursor-pointer list-none items-center gap-1 rounded-xs text-small font-medium text-fg-2 transition-colors hover:text-fg-1 group-open/more:hidden max-md:h-11 [&::-webkit-details-marker]:hidden">
          Show {tail.length} more
          <Icon icon={ChevronDown} size={14} />
        </summary>
        {list(tail)}
      </details>
    </>
  );
}

const earlierRoles = (n: number) => `${n} earlier ${n === 1 ? "role" : "roles"} here`;

/**
 * The second line of a staff row (12/16 --fg-3), only when time at the program says more than the
 * current role's range in the ledger: "At Pacific (OR) since 2010 · 1 earlier role here",
 * "At Allegheny 2017–2018, 2023–Present · 1 earlier role here", "First at Marietta in 2017 · 1 earlier
 * role here", or "Also held 2 earlier roles here". The "·" is glued to the word before it, so a wrapped
 * line never starts with punctuation; years never break.
 */
function TenureLine({ ledger, shortName }: { ledger: StaffLedger; shortName: string }) {
  const { tenure, earlierRoles: n } = ledger;
  if (!tenure && !n) return null;
  if (!tenure) return <ContextLine>Also held {earlierRoles(n)}</ContextLine>;
  return (
    <ContextLine>
      {tenure.kind === "since" ? (
        <>
          At {shortName} since <Year year={tenure.year} />
        </>
      ) : tenure.kind === "first" ? (
        <>
          First at {shortName} in <Year year={tenure.year} />
        </>
      ) : (
        <>
          At {shortName}{" "}
          <span className="tabular-nums">
            <RangeRuns pieces={tenure.pieces} />
          </span>
        </>
      )}
      {n > 0 && (
        <>
          {" ·"} <span className="whitespace-nowrap">{earlierRoles(n)}</span>
        </>
      )}
    </ContextLine>
  );
}

/**
 * The staff page we read lists fewer on-field coaches (coordinators and position coaches) than a staff
 * at this level has: FBS and FCS staffs have about ten, other levels at least four. The list then says
 * it is partial instead of reading as the whole staff (Ohio State listed 32, 21 of them support staff).
 */
export function partialStaff(level: string | null | undefined, roleGroups: (string | null)[]): { onField: number } | null {
  const onField = roleGroups.filter((g) => g === "coordinator" || g === "position_coach").length;
  const expected = level === "NCAA D-I FBS" || level === "NCAA D-I FCS" ? 8 : 4;
  return roleGroups.includes("head_coach") && onField < expected ? { onField } : null;
}

/**
 * Staff tab (§8.6): one card per unit in order Head coach · Offense · Defense · Special teams ·
 * Assistant coaches · Support staff; units without staff are hidden. Big staffs (FBS and FCS list
 * 40–90 people) show 12 rows per unit with the rest behind "Show N more", and a "Jump to" row of unit
 * links above the cards. The ledger shows the current
 * role's range ("2020–Present · 7 seasons", or "Start year not in source"); time at the program and
 * earlier roles here go in a second line when they differ. A registry program whose staff page we could
 * not read gets an honest empty state that links to the staff on its athletics site.
 */
export async function StaffTab({ org, viewerPersonId }: { org: ProgramOrg; viewerPersonId?: string | null }) {
  const [units, stints] = await Promise.all([getProgramStaff(org.id), getStaffStints(org.id)]);

  if (!units.length) {
    const domain = org.athleticsUrl ? sourceDomain(org.athleticsUrl) : null;
    return (
      <Card padding="main" aria-labelledby="staff-empty-title">
        <CardHeader id="staff-empty-title" title="Staff" />
        <EmptyState
          icon={Users}
          title={`No staff listed for ${org.shortName}.`}
          description={org.inRegistry ? "We couldn't read this program's staff page yet." : "Nobody on this page lists it as their current job."}
          action={
            org.athleticsUrl && domain ? (
              <ButtonLink href={org.athleticsUrl} iconRight={ExternalLink} phone="large">
                View staff on {domain}
                <span className="sr-only"> (opens in a new tab)</span>
              </ButtonLink>
            ) : undefined
          }
          spacing="lg"
        />
      </Card>
    );
  }

  const ledgers = new Map(units.flatMap((u) => u.people.map((p) => [p.id, staffLedger(stints.get(p.id) ?? [])] as const)));
  const firstInferredUnit = units.find((u) => u.people.some((p) => ledgers.get(p.id)?.inferred))?.unit;
  const total = units.reduce((n, u) => n + u.people.length, 0);
  const partial = org.inRegistry ? partialStaff(org.level, units.flatMap((u) => u.people.map((p) => p.roleGroup))) : null;
  const domain = org.athleticsUrl ? sourceDomain(org.athleticsUrl) : null;

  return (
    <>
      {partial && (
        <Card padding="main" aria-labelledby="staff-partial-title">
          <p id="staff-partial-title" className="text-small font-medium text-fg-1">
            Partial staff list
          </p>
          <p className="mt-0.5 text-small text-fg-2">
            The staff page we read lists <span className="num">{partial.onField}</span> on-field{" "}
            {partial.onField === 1 ? "coach" : "coaches"} besides the head coach, fewer than a staff at this level usually has, so some coaches
            are likely missing here.
            {org.athleticsUrl && domain && (
              <>
                {" "}
                <a href={org.athleticsUrl} className="target-24 font-medium text-link underline-offset-2 hover:underline">
                  See the staff on {domain}
                  <span className="sr-only"> (opens the program&apos;s site)</span>
                </a>
              </>
            )}
          </p>
        </Card>
      )}
      {total >= BIG_STAFF && units.length > 1 && (
        <nav aria-label="Staff units" className="flex flex-wrap items-center gap-x-4 gap-y-1 text-small max-md:px-4">
          <span className="text-fg-2">Jump to</span>
          {units.map(({ unit, people }) => (
            <a key={unit} href={`#staff-${unit}`} className="target-24 font-medium text-link underline-offset-2 hover:underline">
              {PROGRAM_STAFF_UNIT_LABEL[unit]} <span className="num font-normal text-fg-3">{people.length}</span>
            </a>
          ))}
        </nav>
      )}
      {units.map(({ unit, people }) => (
        <Card key={unit} id={`staff-${unit}`} padding="main" aria-labelledby={`unit-${unit}`} className="scroll-mt-16 md:scroll-mt-20">
          <CardHeader id={`unit-${unit}`} title={PROGRAM_STAFF_UNIT_LABEL[unit]} meta={peopleCount(people.length)} />
          <UnitRows
            rows={people.map((p) => {
              const ledger = ledgers.get(p.id)!;
              const dated = ledger.current.some((x) => x.startYear);
              const isViewer = !!viewerPersonId && p.id === viewerPersonId;
              return {
                key: p.id,
                isViewer,
                node: (
                  <LedgerPersonRow
                    person={p}
                    isViewer={isViewer}
                    line={displayTitle(p.currentTitle)}
                    context={<TenureLine ledger={ledger} shortName={org.shortName} />}
                    ledger={dated ? <LedgerRange stints={ledger.current} /> : <LedgerUndated />}
                  />
                ),
              };
            })}
          />
          {unit === firstInferredUnit && <InferredFootnote className="mt-3" />}
        </Card>
      ))}
    </>
  );
}
