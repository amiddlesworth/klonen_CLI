import type { ReactNode } from "react";
import { Lock, Target } from "lucide-react";
import { ButtonLink } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { FilterChip } from "@/components/ui/FilterChip";
import { Icon } from "@/components/ui/Icon";
import { TextLink } from "@/components/ui/TextLink";
import type { RecommendedOpening, Recommendations } from "@/lib/queries/recommend";
import { applyFilters } from "@/lib/recommend/score";
import { REC_TOGGLES, hasRecFilters, recHref, type RecQuery } from "./params";
import { RecCard } from "./RecCard";

/** Worth-a-look openings shown under the good fits before "Show all". */
const WORTH_SHOWN = 3;

type Props = {
  recs: Recommendations;
  query: RecQuery;
  /** The page URL the toggles keep (with its other query parameters). */
  base: string;
  /** "you" on the coach's own /jobs; a name on the labelled demo preview. */
  subject: { kind: "you" } | { kind: "named"; name: string };
  /** Where the full jobs list is, for the empty state ("#jobs-results-title" on /jobs). */
  allJobsHref?: string;
};

function plural(n: number, one: string, many: string) {
  return `${n} ${n === 1 ? one : many}`;
}

function List({ items, headingLevel = "h3" }: { items: RecommendedOpening[]; headingLevel?: "h3" | "h4" }) {
  return (
    <ul className="divide-y divide-divider">
      {items.map((it) => (
        <li key={String(it.rec.jobId)}>
          <RecCard item={it} headingLevel={headingLevel} className="md:px-6" />
        </li>
      ))}
    </ul>
  );
}

/**
 * Recommended openings (the coach's own /jobs, and the demo preview): every open posting scored against
 * the coach's record (lib/recommend), good fits first, then a few worth a look, with toggles for the same
 * side of the ball, a step up, and pay on file. Visible only to the coach: a recommendation implies the
 * coach may be looking, so it never appears on a profile. Honest when nothing fits: few public postings
 * are open at once, and most name no position.
 */
export function RecommendedOpenings({ recs, query, base, subject, allJobsHref }: Props) {
  const you = subject.kind === "you";
  const filtered = recs.items.filter((i) => applyFilters([i.rec], query).length > 0);
  const good = filtered.filter((i) => i.rec.good);
  const worth = filtered.filter((i) => i.rec.shown && !i.rec.good);
  const filters = hasRecFilters(query);
  const record = you ? "your record" : `${subject.name}'s record`;
  const samples = recs.items.some((i) => i.sample);
  const real = recs.openCount;

  const toggles = (
    <div role="group" aria-label="Narrow the recommendations" className="flex flex-wrap gap-2">
      {REC_TOGGLES.map((t) => (
        <FilterChip key={t.key} selected={!!query[t.key]} href={recHref(base, query, { [t.key]: !query[t.key] })}>
          {t.label}
        </FilterChip>
      ))}
      <FilterChip selected={query.all} href={recHref(base, query, { all: !query.all })}>
        All openings, ranked
      </FilterChip>
    </div>
  );

  let body: ReactNode;
  if (query.all) {
    body = filtered.length ? (
      <>
        <p className="px-4 pb-2 text-small text-fg-2 md:px-6">
          Every open posting{samples ? " (and sample)" : ""}, best fit first. Postings below the line for a recommendation keep their reasons, so you can see why.
        </p>
        <List items={filtered} />
      </>
    ) : (
      <NoneForFilters base={base} query={query} />
    );
  } else if (good.length || worth.length) {
    body = (
      <>
        {good.length > 0 ? (
          <section aria-labelledby="rec-good-title">
            <h3 id="rec-good-title" className="px-4 text-small font-semibold text-fg-1 md:px-6">
              Good fits <span className="num font-normal text-fg-3">{good.length}</span>
            </h3>
            <List items={good} headingLevel="h4" />
          </section>
        ) : (
          <NoClose recs={recs} record={record} base={base} query={query} filters={filters} allJobsHref={allJobsHref} />
        )}
        {worth.length > 0 && (
          <section aria-labelledby="rec-worth-title" className="border-t border-divider pt-3">
            <h3 id="rec-worth-title" className="px-4 text-small font-semibold text-fg-1 md:px-6">
              Worth a look <span className="num font-normal text-fg-3">{worth.length}</span>
            </h3>
            <p className="px-4 text-caption text-fg-3 md:px-6">Partly matches {record}: the posting names no position, or it is a bigger step.</p>
            <List items={worth.slice(0, WORTH_SHOWN)} headingLevel="h4" />
            {worth.length > WORTH_SHOWN && (
              <div className="border-t border-divider px-4 py-3 md:px-6">
                <TextLink href={recHref(base, query, { all: true })} scroll={false} arrow target24>
                  {`Show all ${filtered.length} ranked`}
                </TextLink>
              </div>
            )}
          </section>
        )}
      </>
    );
  } else if (filters) {
    body = <NoneForFilters base={base} query={query} />;
  } else {
    body = <NoClose recs={recs} record={record} base={base} query={query} filters={false} allJobsHref={allJobsHref} />;
  }

  return (
    <Card id="recommended" aria-labelledby="rec-title" className="scroll-mt-20 pb-1">
      <div className="px-4 pt-4 md:px-6 md:pt-5">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          <h2 id="rec-title" className="flex items-center gap-1.5 text-title">
            <Icon icon={Target} size={16} className="self-center text-fg-2" />
            {you ? "Recommended openings" : `Openings that would fit ${subject.name}'s background`}
          </h2>
          {you ? (
            <p className="inline-flex items-center gap-1 text-caption text-fg-3">
              <Icon icon={Lock} size={12} />
              Only you see this. It is never shown on your profile.
            </p>
          ) : null}
        </div>
        <p className="mt-1 text-small text-fg-2">
          Matched to {record} ({recs.summary || "no coaching record yet"}) from {plural(real, "open posting", "open postings")} on public colleges&apos; own careers sites
          {samples ? `, plus ${plural(recs.items.filter((i) => i.sample).length, "sample posting", "sample postings")} labelled Sample` : ""}. Reasons come only from the record, the posting and public payroll.
        </p>
        <div className="mt-3 mb-3">{toggles}</div>
      </div>
      {body}
    </Card>
  );
}

function NoneForFilters({ base, query }: { base: string; query: RecQuery }) {
  return (
    <EmptyState
      title="No openings match these toggles."
      description="Turn one off to see more."
      action={
        <ButtonLink href={recHref(base, { ...query, sameSide: false, stepUp: false, hasPay: false })} scroll={false}>
          Clear toggles
        </ButtonLink>
      }
      spacing="sm"
      className="border-t border-divider"
    />
  );
}

/**
 * The honest empty state: few postings are open (public colleges only, read from their own careers
 * sites), and most name no position, so most coaches see no close match. Offers every opening, ranked.
 */
function NoClose({ recs, record, base, query, filters, allJobsHref }: { recs: Recommendations; record: string; base: string; query: RecQuery; filters: boolean; allJobsHref?: string }) {
  const n = recs.openCount;
  const unnamed = recs.items.filter((i) => !i.sample && i.rec.reasons[0]?.text.startsWith("Assistant coach · position not listed")).length;
  return (
    <div className="mx-4 mb-3 rounded-sm bg-surface-2 px-4 py-4 md:mx-6">
      <p className="text-body font-medium text-fg-1">{filters ? "No close match with these toggles." : `No close match in today's ${plural(n, "posting", "postings")}.`}</p>
      <p className="mt-1 max-w-prose text-small text-fg-2">
        We list only openings posted on public colleges&apos; own careers sites, so few are open at once: {n} today
        {unnamed > 0 ? `, and ${unnamed} of them name no position` : ""}. None lines up with {record} on side of the ball, position group and level. New postings are matched as soon as they are read.
      </p>
      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2">
        <ButtonLink href={recHref(base, query, { all: true })} scroll={false} phone="large">
          Show all openings, ranked
        </ButtonLink>
        {allJobsHref && (
          <TextLink href={allJobsHref} target24 arrow>
            Browse the full list
          </TextLink>
        )}
      </div>
    </div>
  );
}
