import Link from "next/link";
import { Building2 } from "lucide-react";
import { Icon } from "@/components/ui/Icon";
import { RangeText } from "@/components/tree/TreeRange";
import { cn } from "@/lib/cn";
import { hopRelation, hopSentence, routeLabel } from "./copy";
import type { HopView, PersonView, RouteView } from "./types";

/**
 * One route from the viewer, as a short ledger (the MoveRecord pattern, §8.3): people on a 1px rail with
 * 7px dots, and between each pair the hop that joins them: where (program) and when (seasons, compact,
 * inferred years dotted) and how ("Ian was head coach", "same staff"). The viewer reads "You"; the last
 * person is the one being reached (filled dot). `detail` adds each person's current title (main column).
 */
export function PathRoute({
  route,
  viewerId,
  detail = false,
  hideLast = false,
  className,
}: {
  route: RouteView;
  viewerId: string | null;
  /** Show each person's current title and program under the name. */
  detail?: boolean;
  /** The card already names the person being reached (rail rows): end on the last hop. */
  hideLast?: boolean;
  className?: string;
}) {
  const n = route.people.length;
  return (
    <ol aria-label={routeLabel(route)} className={cn("relative", className)}>
      {route.people.map((p, i) => {
        const last = i === n - 1;
        return (
          <li key={`${p.id}-${i}`} className="contents">
            {!(hideLast && last) && <PersonStep person={p} viewerId={viewerId} last={last} first={i === 0} detail={detail} />}
            {!last && <HopStep hop={route.hops[i]} a={p} b={route.people[i + 1]} viewerId={viewerId} end={hideLast && i === n - 2} />}
          </li>
        );
      })}
    </ol>
  );
}

const RAIL = "relative pl-5 before:absolute before:left-[3px] before:w-px before:bg-border-strong";

function PersonStep({
  person: p,
  viewerId,
  first,
  last,
  detail,
}: {
  person: PersonView;
  viewerId: string | null;
  first: boolean;
  last: boolean;
  detail: boolean;
}) {
  const you = p.id === viewerId;
  return (
    <div className={cn(RAIL, "py-0.5", first ? "before:top-3 before:bottom-0" : last ? "before:top-0 before:h-3" : "before:inset-y-0")}>
      <span
        aria-hidden="true"
        className={cn("absolute left-0 top-[7px] size-[7px] rounded-full", last ? "bg-fg-1" : "bg-surface shadow-[inset_0_0_0_1.5px_var(--control)]")}
      />
      {you ? (
        <span className="text-small font-semibold text-fg-1">You</span>
      ) : (
        <Link href={`/in/${p.slug}`} className="target-24 text-small font-semibold text-fg-1 underline-offset-2 hover:underline">
          {p.name}
        </Link>
      )}
      {detail && !you && p.title && (
        <span className="block truncate text-caption text-fg-3">
          {p.title}
          {p.org ? ` · ${p.org.shortName}` : ""}
        </span>
      )}
    </div>
  );
}

function HopStep({ hop, a, b, viewerId, end }: { hop: HopView; a: PersonView; b: PersonView; viewerId: string | null; end: boolean }) {
  return (
    <div className={cn(RAIL, "pb-1 text-caption text-fg-2", end ? "before:top-0 before:h-2" : "before:inset-y-0")}>
      <span className="sr-only">{hopSentence(hop, a, b, viewerId)}</span>
      <HopSegments hop={hop} a={a} b={b} viewerId={viewerId} />
    </div>
  );
}

/**
 * Where, when and how, as pieces that wrap whole, each ending with its " ·" so a wrapped line never
 * starts with punctuation: "Pacific (OR) ·" "2023–24 ·" "same staff".
 */
function HopSegments({ hop, a, b, viewerId, lead }: { hop: HopView; a: PersonView; b: PersonView; viewerId: string | null; lead?: string }) {
  const sep = <span className="text-fg-3"> ·</span>;
  const pieces = [
    <span key="org" className="inline-flex items-center gap-1">
      <Icon icon={Building2} size={12} className="text-fg-3" />
      {lead && <span className="text-fg-3">{lead}</span>}
      <span className="font-medium">{hop.org.shortName}</span>
    </span>,
    ...(hop.years.kind !== "none" ? [<RangeText key="years" view={hop.years} className="font-medium text-fg-2" />] : []),
    <span key="rel" className="text-fg-3">
      {hopRelation(hop, a, b, viewerId)}
    </span>,
    ...(hop.moreRuns > 0
      ? [
          <span key="more" className="text-fg-3">
            +{hop.moreRuns} more
          </span>,
        ]
      : []),
  ];
  return (
    <span aria-hidden="true" className="flex flex-wrap items-center gap-x-1">
      {pieces.map((p, i) => (
        <span key={i} className="whitespace-nowrap">
          {p}
          {i < pieces.length - 1 && sep}
        </span>
      ))}
    </span>
  );
}

/**
 * One hop in one line, led by who it is with: "With you at Pacific (OR) · 2023–24 · same staff". For rows
 * that already name the person (a 1st-degree link, or each side of a mutual connection).
 */
export function HopLine({
  hop,
  a,
  b,
  viewerId,
  lead,
  className,
}: {
  hop: HopView;
  a: PersonView;
  b: PersonView;
  viewerId: string | null;
  lead: string;
  className?: string;
}) {
  return (
    <div className={cn("text-caption text-fg-2", className)}>
      <span className="sr-only">{hopSentence(hop, a, b, viewerId)}</span>
      <HopSegments hop={hop} a={a} b={b} viewerId={viewerId} lead={lead} />
    </div>
  );
}

/** A 1st-degree link in one line, for rows that already name the person (the viewer is the other side). */
export function DirectHop({ route, viewerId, className }: { route: RouteView; viewerId: string | null; className?: string }) {
  return <HopLine hop={route.hops[0]} a={route.people[0]} b={route.people[1]} viewerId={viewerId} lead="With you at" className={className} />;
}
