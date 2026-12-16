"use client";
import Link from "next/link";
import { useState } from "react";
import { ChevronRight } from "lucide-react";
import { InferredYear } from "@/components/data/InferredYear";
import { Icon } from "@/components/ui/Icon";
import { cn } from "@/lib/cn";
import { seasonRange } from "@/lib/format";
import type { HistoryLevel } from "./staffHistoryModel";
import { peopleCount } from "./text";

/**
 * The phone season list's data, compacted on the server (StaffHistoryTab → compactSeasons): each
 * person and role string once, entries by index. A big program lists ~900 person-seasons; rendered
 * as markup for every season (and repeated in the RSC payload) that was ~0.9 MB of HTML on a page
 * desktop users never see it on. Now a season's rows are drawn when it is opened.
 */
export type CompactSeasons = {
  people: { slug: string; name: string }[];
  roles: string[];
  /** Tooltip reasons for inferred years. */
  reasons: string[];
  /** Newest first. e: [person, role, level, flags, reason (-1 none)]; flags: 1 inferred, 2 undated, 4 open end, 8 mixed. */
  seasons: { year: number; head: string | null; e: [number, number, HistoryLevel, number, number][] }[];
  windowStart: number;
  from: number;
  to: number;
};

export const SEASON_FLAG = { inferred: 1, undated: 2, openEnd: 4, mixed: 8 } as const;

const FILL: Record<HistoryLevel, string> = { head: "bg-lvl-head", coord: "bg-lvl-coord", pos: "bg-lvl-pos", support: "bg-border-strong" };
const OUTLINE: Record<HistoryLevel, string> = { head: "border-lvl-head", coord: "border-lvl-coord", pos: "border-lvl-pos", support: "border-border-strong" };

function markClass(level: HistoryLevel, flags: number) {
  if (flags & SEASON_FLAG.undated) return "border border-dashed border-control";
  if (flags & SEASON_FLAG.mixed) return cn("border-[1.5px] bg-surface", OUTLINE[level]);
  return FILL[level];
}

type Season = CompactSeasons["seasons"][number];
type Gap = { gap: [number, number] };

/** Seasons newest first from `top` down to `bottom`, with a marker for each stretch where nobody is listed. */
function withGaps(seasons: Season[], top: number, bottom: number): (Season | Gap)[] {
  const out: (Season | Gap)[] = [];
  let expect = top;
  for (const s of seasons) {
    if (s.year < expect) out.push({ gap: [s.year + 1, expect] });
    out.push(s);
    expect = s.year - 1;
  }
  if (expect >= bottom && out.length) out.push({ gap: [bottom, expect] });
  return out;
}

function GapRow({ gap: [a, b] }: { gap: [number, number] }) {
  return (
    <li className="flex min-h-9 items-center border-t border-divider pl-[22px] text-caption text-fg-3">
      No one listed for <span className="num ml-1 whitespace-nowrap">{seasonRange(a, b, false).range}</span>
    </li>
  );
}

function SeasonRows({ data, season }: { data: CompactSeasons; season: Season }) {
  return (
    <ul className="pb-2 pl-[22px]">
      {season.e.map(([pi, ri, level, flags, reason]) => {
        const p = data.people[pi];
        return (
          <li key={p.slug}>
            <Link href={`/in/${p.slug}`} className="group/row flex min-h-11 items-center gap-2.5 py-1">
              <i aria-hidden="true" className={cn("h-3 w-1.5 shrink-0 rounded-[2px]", markClass(level, flags))} />
              <span className="min-w-0">
                <span className="block text-body font-semibold text-fg-1 underline-offset-2 group-hover/row:underline">{p.name}</span>
                <span className="block text-small text-fg-2">
                  {data.roles[ri]}
                  {flags & SEASON_FLAG.inferred ? (
                    <>
                      {" "}
                      <span className="whitespace-nowrap">
                        ·{" "}
                        <InferredYear reason={reason >= 0 ? data.reasons[reason] : null}>
                          <span className="num">{season.year}</span>
                        </InferredYear>
                      </span>
                    </>
                  ) : null}
                  {flags & SEASON_FLAG.undated ? (
                    <span className="text-fg-3">
                      {" "}
                      <span className="whitespace-nowrap">· start</span> year not in source
                    </span>
                  ) : null}
                  {flags & SEASON_FLAG.openEnd ? (
                    <span className="text-fg-3">
                      {" "}
                      <span className="whitespace-nowrap">· end</span> year not in source
                    </span>
                  ) : null}
                  {flags & SEASON_FLAG.mixed ? (
                    <span className="text-fg-3">
                      {" "}
                      <span className="whitespace-nowrap">· titles</span> not split by season
                    </span>
                  ) : null}
                </span>
              </span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * Phone (below md): a vertical list of seasons, newest first, each listing who was on staff. The
 * recent seasons are the chart's opening view (windowStart–to, calendar seasons); earlier ones sit
 * behind "Show earlier seasons", so both widths mean the same thing by "recent". The newest season
 * is open and server-rendered; the others draw their rows when opened.
 */
export function SeasonList({ data }: { data: CompactSeasons }) {
  const { windowStart, from, to } = data;
  const recent = data.seasons.filter((s) => s.year >= windowStart);
  const earlier = data.seasons.filter((s) => s.year < windowStart);
  // The newest season opens when it is the current one (a gap row on top means nobody is listed now).
  const [open, setOpen] = useState<ReadonlySet<number>>(() => new Set(recent[0]?.year === to ? [to] : []));
  const toggle = (year: number, isOpen: boolean) =>
    setOpen((prev) => {
      if (prev.has(year) === isOpen) return prev;
      const next = new Set(prev);
      if (isOpen) next.add(year);
      else next.delete(year);
      return next;
    });

  const season = (s: Season) => (
    <li key={s.year}>
      <details
        open={open.has(s.year)}
        onToggle={(e) => toggle(s.year, e.currentTarget.open)}
        className="group/season border-t border-divider first:border-t-0"
      >
        <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 py-2 [&::-webkit-details-marker]:hidden">
          <Icon icon={ChevronRight} size={14} className="shrink-0 text-fg-3 transition-transform group-open/season:rotate-90 motion-reduce:transition-none" />
          <span className="num text-body font-semibold text-fg-1">{s.year}</span>
          <span className="min-w-0 flex-1 truncate text-small text-fg-2">{s.head ? `Head coach ${s.head}` : null}</span>
          <span className="num shrink-0 text-caption text-fg-3">{peopleCount(s.e.length)}</span>
        </summary>
        {open.has(s.year) && <SeasonRows data={data} season={s} />}
      </details>
    </li>
  );
  const row = (s: Season | Gap) => ("gap" in s ? <GapRow key={`gap-${s.gap[0]}`} gap={s.gap} /> : season(s));

  return (
    <div>
      <ul>{withGaps(recent, to, windowStart).map(row)}</ul>
      {earlier.length > 0 && (
        <details className="group/more border-t border-divider">
          <summary className="flex min-h-11 cursor-pointer list-none items-center text-small font-medium text-fg-2 group-open/more:hidden [&::-webkit-details-marker]:hidden">
            Show earlier seasons (<span className="num whitespace-nowrap">{seasonRange(from, windowStart - 1, false).range}</span>)
            <span className="sr-only">, {windowStart - from} seasons</span>
          </summary>
          <ul>{withGaps(earlier, windowStart - 1, from).map(row)}</ul>
        </details>
      )}
    </div>
  );
}
