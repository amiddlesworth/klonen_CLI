import Link from "next/link";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import type { FeedFilter, MoveFilterKind } from "@/lib/queries/feedx";
import { cn } from "@/lib/cn";
import { feedHref, scopeLabel, scopeProse, type FeedScope } from "./scope";
import { ScopeMenu, type ScopeMenuProps } from "./ScopeMenu";

const OPTIONS: { value: FeedFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "moves", label: "Moves" },
  { value: "jobs", label: "Jobs" },
  { value: "milestones", label: "Milestones" },
];

/**
 * Feed toolbar (§8.5): segmented filter All · Moves · Jobs · Milestones (links, ?filter=) and the
 * ghost "Showing Division III ▾" scope menu on the right. Phone: four equal segments full width with a
 * 16px gutter, the scope under them (there is no filter sheet yet, so it stays in view). Every link
 * keeps the scope.
 */
export function FeedToolbar({ filter, scope, scopeMenu }: { filter: FeedFilter; scope: FeedScope; scopeMenu?: ScopeMenuProps }) {
  const options = OPTIONS.map((o) => ({ ...o, href: feedHref(o.value, { scope }) }));
  // While the feed loads (the skeleton), the scope reads as text in the trigger's place.
  const scopeEl = (className: string) =>
    scopeMenu ? (
      <ScopeMenu {...scopeMenu} className={className} />
    ) : (
      <span className={cn("inline-flex h-8 items-center pl-2.5 pr-2 text-small text-fg-2 max-md:h-11", className)}>
        Showing&nbsp;<b className="font-medium text-fg-1">{scopeLabel(scope)}</b>
      </span>
    );
  return (
    <div className="max-md:px-4 max-md:pt-3">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <SegmentedControl label="Filter feed" value={filter} options={options} className="max-md:flex-1" />
        {scopeEl("max-md:hidden")}
      </div>
      {scopeEl("-ml-2.5 mt-1 md:hidden")}
    </div>
  );
}

const KIND_LABEL: Record<MoveFilterKind, string> = { hires: "hires", promotions: "promotions", other: "other role changes" };

/** The Moves filter narrowed to one tracker KPI: what is showing, and the way back to every move. */
export function FeedKindNote({ kind, scope }: { kind: MoveFilterKind; scope: FeedScope }) {
  return (
    <p className="flex flex-wrap items-center gap-x-2 text-small text-fg-2 max-md:px-4">
      <span>Showing {KIND_LABEL[kind]} only</span>
      <span aria-hidden="true">·</span>
      <Link href={feedHref("moves", { scope })} className="target-24 font-medium text-link underline-offset-2 hover:underline">
        Show all moves
      </Link>
    </p>
  );
}

/** ?level= named no college level: the viewer's level shows instead, and the page says so (search does the same for ?division=). */
export function FeedUnknownLevelNote({ value, scope }: { value: string; scope: FeedScope }) {
  return (
    <p role="note" className="flex flex-wrap items-center gap-x-2 text-small text-fg-2 max-md:px-4">
      <span>
        No level matches ‘{value}’, so the feed shows {scope.level ? scopeProse(scope) : "every college level"}.
      </span>
      <span aria-hidden="true">·</span>
      <Link href={feedHref("all", { scope: { level: null, conference: null, isDefault: false } })} className="target-24 font-medium text-link underline-offset-2 hover:underline">
        Show all levels
      </Link>
    </p>
  );
}

/** Pages after the first: where you are, and a way back to the top of the feed. */
export function FeedPageNote({ page, totalPages, topHref }: { page: number; totalPages: number; topHref: string }) {
  return (
    <p className="flex flex-wrap items-center gap-x-2 text-small text-fg-2 max-md:px-4">
      <span className="num">
        Page {page} of {totalPages}
      </span>
      <span aria-hidden="true">·</span>
      <Link href={topHref} className="target-24 font-medium text-link underline-offset-2 hover:underline">
        Back to the top of your feed
      </Link>
    </p>
  );
}
