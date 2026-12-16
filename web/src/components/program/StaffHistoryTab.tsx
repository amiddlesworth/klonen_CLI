import Link from "next/link";
import type { CSSProperties } from "react";
import { ArrowLeft, ArrowRight, ChevronRight, History, Info } from "lucide-react";
import { InferredYear } from "@/components/data/InferredYear";
import { Card, CardHeader } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { Icon } from "@/components/ui/Icon";
import { cn } from "@/lib/cn";
import { seasonRange, seasonRangeCompact, seasonRangeLabel } from "@/lib/format";
import type { ProgramOrg } from "@/lib/queries/program";
import { getStaffHistory } from "@/lib/queries/staffHistory";
import { HistoryReadout } from "./HistoryReadout";
import {
  HISTORY_GROUP_LABEL,
  HISTORY_LEVEL_LABEL,
  type HistoryEra,
  type HistoryLevel,
  type HistoryRow,
  type HistorySpan,
  type StaffHistory,
} from "./staffHistoryModel";
import { evidenceReason, peopleCount } from "./text";

const FILL: Record<HistoryLevel, string> = { head: "bg-lvl-head", coord: "bg-lvl-coord", pos: "bg-lvl-pos", support: "bg-border-strong" };
/** A listing of several titles not split by season: an outline in its top title's shade. */
const OUTLINE: Record<HistoryLevel, string> = { head: "border-lvl-head", coord: "border-lvl-coord", pos: "border-lvl-pos", support: "border-border-strong" };

/** Head-coach era band and its legend key (a visible fill and edges in both themes). */
const ERA = "border-x border-border-strong bg-hover";

/** Season mark: solid in the level's shade, outlined for a listing not split by season, dashed when undated. */
function markClass(e: { level: HistoryLevel; undated: boolean; mixed: boolean }) {
  if (e.undated) return "border border-dashed border-control";
  if (e.mixed) return cn("border-[1.5px] bg-surface", OUTLINE[e.level]);
  return FILL[e.level];
}

/** Chart geometry (px): name column, one column per season, and the "Where they went" gutter. */
const NAME_W = 160;
const COL_W = 28;
const GUTTER_W = 176;

/** The one line that explains why history thins out going back (most rows come from current bios). */
const THIN_NOTE = "Built from current coaches' bios, so earlier seasons show only people who are still coaching.";

function eraLabel(e: HistoryEra) {
  const { range, count } = seasonRange(e.start, e.isCurrent ? null : e.end, e.isCurrent);
  return `${e.fullName}, head coach, ${range}${count ? `, ${count}` : ""}${e.inferred ? ", some years inferred from the bio" : ""}`;
}

/** The sentence a "where they went" cell prints in the readout (and its tooltip). */
function wentSentence(row: HistoryRow): string {
  const went = row.went!;
  const { next, now, openEnd } = went;
  const parts = [
    next && `${openEnd ? "Later" : "Next"}: ${next.name}`,
    now && (!next || now.slug !== next.slug) && `Now at ${now.name}`,
    openEnd && `Last season here not in the source`,
  ].filter(Boolean);
  return `${row.person.fullName}: ${parts.length ? parts.join(". ") : "Next stop not in the source"}.`;
}

/** Lines a "where they went" cell takes: the next stop, then "now X" when it differs. */
function wentLines(row: HistoryRow): number {
  const went = row.went;
  if (!went) return 0;
  const nowLine = went.now && (!went.next || went.now.slug !== went.next.slug);
  return went.next && nowLine ? 2 : 1;
}

/**
 * Where a departed coach went: the next stop in their bio, then the current program when it differs,
 * on two lines so the second never truncates away. An open-ended last run here names only a later stop
 * ("Later"), never a departure. The full sentence is in the readout on hover, focus or tap.
 */
function WentMarker({ row }: { row: HistoryRow }) {
  const went = row.went;
  if (!went) return null;
  const { next, now, openEnd } = went;
  const nowLine = now && (!next || now.slug !== next.slug) ? now : null;
  const sentence = wentSentence(row);
  const link = (o: { slug: string; shortName: string }, strong: boolean) => (
    <Link href={`/programs/${o.slug}`} className={cn("underline-offset-2 hover:underline", strong && "font-medium text-fg-1")}>
      {o.shortName}
    </Link>
  );
  return (
    <div data-readout={sentence} title={sentence} className="flex min-w-0 flex-col justify-center text-caption leading-4 text-fg-2">
      {next ? (
        <span className="truncate">
          <span className={openEnd ? "text-fg-3" : "sr-only"}>{openEnd ? "Later " : `${row.person.fullName} went next to `}</span>
          {link(next, true)}
        </span>
      ) : !nowLine ? (
        <span className="truncate text-fg-3">{openEnd ? "End year not in source" : "Not in source"}</span>
      ) : null}
      {nowLine && (
        <span className="truncate text-fg-3">
          {next ? "now " : "Now "}
          {link(nowLine, !next)}
        </span>
      )}
    </div>
  );
}

function Bar({ span, name, from, row, rowKey, tabStop }: { span: HistorySpan; name: string; from: number; row: number; rowKey: string; tabStop: boolean }) {
  const style: CSSProperties = { gridColumn: `${span.start - from + 2} / ${span.end - from + 3}`, gridRow: row };
  const label = `${name}: ${span.label}`;
  return (
    <button
      type="button"
      data-bar={label}
      data-row={rowKey}
      data-start={span.start}
      aria-label={label}
      title={label}
      tabIndex={tabStop ? 0 : -1}
      style={style}
      className="relative z-[1] flex h-7 cursor-default items-center self-center rounded-xs px-px focus-visible:outline-offset-1"
    >
      {span.segments.map((seg, i) => {
        const last = i === span.segments.length - 1;
        return (
          <span
            key={seg.start}
            style={{ flexGrow: seg.end - seg.start + 1, flexBasis: 0 }}
            className={cn(
              "relative block h-3",
              markClass(seg),
              i === 0 && "rounded-l-[3px]",
              // An open end has no cap: the source gives no last season.
              last && !span.openEnd && "rounded-r-[3px]",
              // A level change inside one run gets a 1px notch, so two roles never read as one block.
              i > 0 && span.segments[i - 1].level !== seg.level && "ml-px",
            )}
          >
            {seg.inferred && <i aria-hidden="true" className="absolute inset-x-0 -bottom-[5px] border-b-[1.5px] border-dotted border-fg-3" />}
          </span>
        );
      })}
      {span.openEnd && <OpenEnd />}
    </button>
  );
}

/** The open end of a stint with no end year: a dashed lead-out past the bar, not a stop. */
function OpenEnd({ className }: { className?: string }) {
  return <i aria-hidden="true" className={cn("absolute left-full top-1/2 w-5 -translate-y-1/2 border-t-[1.5px] border-dashed border-control", className)} />;
}

/** A run that starts before the axis, cut to the axis (its label keeps the full range). */
function clip(span: HistorySpan, from: number): HistorySpan {
  if (span.start >= from) return span;
  const segments = span.segments.filter((g) => g.end >= from).map((g) => ({ ...g, start: Math.max(g.start, from) }));
  return { ...span, start: from, segments };
}

/** Desktop chart (md and up): seasons across, coaches down, grouped by role group, head-coach eras as bands. */
function Chart({ history, shortName }: { history: StaffHistory; shortName: string }) {
  const { from, to, groups, eras } = history;
  const n = to - from + 1;
  // Rows: 1 era labels, 2 axis, then per group a header row and its people. A row whose "where they
  // went" cell needs two lines (next stop, then now) is taller so the two lines never crowd the next row.
  let r = 3;
  const heights: number[] = [];
  const layout = groups.map((g) => {
    const header = r++;
    heights.push(32);
    const rows = g.rows.map((row) => {
      heights.push(wentLines(row) > 1 ? 40 : 32);
      return { row, at: r++ };
    });
    return { ...g, header, rows };
  });
  const lastRow = r - 1;
  const years = Array.from({ length: n }, (_, i) => from + i);
  const ticks = years.filter((y) => y % 5 === 0 && to - y >= 3);
  const col = (y: number) => y - from + 2;
  const { windowStart } = history;
  // The bars are one tab stop (HistoryReadout moves focus with the arrow keys): the first bar drawn.
  let tabStopGiven = false;
  const takeTabStop = () => (tabStopGiven ? false : (tabStopGiven = true));

  return (
    <div data-history-scroller className="overflow-x-auto [direction:rtl]">
      <div
        role="group"
        aria-label={`${shortName} staff by season, ${from} to ${to}`}
        className="grid [direction:ltr]"
        style={{ gridTemplateColumns: `${NAME_W}px repeat(${n}, ${COL_W}px) ${GUTTER_W}px`, gridTemplateRows: `20px 24px ${heights.map((h) => `${h}px`).join(" ")}`, width: NAME_W + n * COL_W + GUTTER_W }}
      >
        {/* Head-coach eras: a shaded band behind every row, labelled above the axis. */}
        {eras.map((e) => {
          const a = col(Math.max(e.start, from));
          const b = col(e.end) + 1;
          return (
            <div key={`${e.personSlug}-${e.start}`} aria-hidden="true" style={{ gridColumn: `${a} / ${b}`, gridRow: `1 / ${lastRow + 1}` }} className={ERA} />
          );
        })}
        {eras.map((e, i) => {
          // The label ends at its band's right edge and may run left over seasons with no era, so a
          // one-season era still shows the name.
          const prevEnd = i > 0 ? eras[i - 1].end : from - 1;
          const a = col(Math.max(prevEnd + 1, from));
          const b = col(e.end) + 1;
          return (
            <Link
              key={`l-${e.personSlug}-${e.start}`}
              href={`/in/${e.personSlug}`}
              title={eraLabel(e)}
              aria-label={eraLabel(e)}
              style={{ gridColumn: `${a} / ${b}`, gridRow: 1 }}
              className="relative z-[1] min-w-0 justify-self-end truncate px-1.5 text-caption font-medium leading-5 text-fg-2 underline-offset-2 hover:text-fg-1 hover:underline"
            >
              {e.shortName}
            </Link>
          );
        })}
        {/* Five-season gridlines. */}
        {ticks.map((y) => (
          <div key={`t${y}`} aria-hidden="true" style={{ gridColumn: col(y), gridRow: `2 / ${lastRow + 1}` }} className="border-l border-divider" />
        ))}
        {/* Axis. */}
        <span style={{ gridColumn: 1, gridRow: "1 / 3" }} className="sticky left-0 z-[2] flex items-end bg-surface pb-1 text-caption text-fg-3">
          Season
        </span>
        {ticks.map((y) => (
          <span key={`a${y}`} aria-hidden="true" style={{ gridColumn: `${col(y)} / span 2`, gridRow: 2 }} className="num self-end pb-1 pl-1 text-caption text-fg-3">
            {y}
          </span>
        ))}
        <span aria-hidden="true" style={{ gridColumn: `${col(to) - 1} / ${col(to) + 1}`, gridRow: 2 }} className="num self-end justify-self-end pb-1 pr-1 text-caption font-medium text-fg-2">
          {to}
        </span>
        <span style={{ gridColumn: n + 2, gridRow: "1 / 3" }} className="sticky right-0 z-[2] flex items-end bg-surface pb-1 pl-3 text-caption text-fg-3">
          Where they went
        </span>

        {layout.map((g) => (
          <div key={g.group} className="contents">
            <h3 style={{ gridColumn: 1, gridRow: g.header }} className="sticky left-0 z-[2] flex items-end border-t border-divider bg-surface pb-1 text-caption font-semibold text-fg-2">
              {HISTORY_GROUP_LABEL[g.group]} <span className="num ml-1 font-normal text-fg-3">{g.rows.length}</span>
            </h3>
            <div aria-hidden="true" style={{ gridColumn: `2 / ${n + 3}`, gridRow: g.header }} className="border-t border-divider" />
            {g.rows.map(({ row, at }) => {
              const lastSpan = row.spans[row.spans.length - 1];
              // Bars entirely before the opening view: an edge cue at the left of the opening view's track,
              // so the row is never blank. Scrolling left to the bar moves the cue out to the right.
              const offLeft = from < windowStart && row.last < windowStart;
              const fullRange = row.spans.map((s) => seasonRangeLabel(s.start, s.end, false)).join("; ");
              const cue = row.spans.map((s) => seasonRangeCompact(s.start, s.end, false)).join(", ");
              return (
                <div key={row.person.id} className="contents">
                  <Link
                    href={`/in/${row.person.slug}`}
                    style={{ gridColumn: 1, gridRow: at }}
                    title={row.person.fullName}
                    className="sticky left-0 z-[2] flex min-w-0 items-center bg-surface pr-3 text-small font-semibold text-fg-1 underline-offset-2 hover:underline"
                  >
                    <span className="truncate">{row.person.fullName}</span>
                  </Link>
                  {row.spans
                    .filter((s) => s.end >= from)
                    .map((s) => (
                      <Bar key={s.start} span={clip(s, from)} name={row.person.fullName} from={from} row={at} rowKey={row.person.id} tabStop={takeTabStop()} />
                    ))}
                  {offLeft && (
                    <div aria-hidden="true" style={{ gridColumn: `${col(windowStart)} / ${col(to) + 1}`, gridRow: at }} className="relative z-[1] flex min-w-0 items-center">
                      <button
                        type="button"
                        tabIndex={-1}
                        data-reveal={row.person.id}
                        title={`${row.person.fullName}: ${fullRange}. Show on the chart`}
                        className="num inline-flex h-6 items-center gap-1 whitespace-nowrap rounded-xs pl-1 pr-1.5 text-caption text-fg-2 hover:bg-hover hover:text-fg-1"
                      >
                        <Icon icon={ArrowLeft} size={12} className="text-fg-3" />
                        {cue}
                      </button>
                    </div>
                  )}
                  {row.went && !row.went.openEnd && !offLeft && lastSpan.end < to && (
                    <span aria-hidden="true" style={{ gridColumn: col(lastSpan.end) + 1, gridRow: at }} className="relative z-[1] flex items-center pl-0.5 text-fg-3">
                      <Icon icon={ArrowRight} size={12} />
                    </span>
                  )}
                  <div style={{ gridColumn: n + 2, gridRow: at }} className="sticky right-0 z-[2] flex min-w-0 items-stretch bg-surface pl-3">
                    {row.went ? <WentMarker row={row} /> : null}
                  </div>
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}

function Legend({ history }: { history: StaffHistory }) {
  // The dashed "start year not in source" mark appears on the phone list whenever someone has one, and on
  // the chart only when such a role is part of a longer row (the rest are in the "On staff now" line).
  const undatedClass = history.chartHasUndated ? "" : "md:hidden";
  return (
    <ul id="history-legend" tabIndex={-1} className="mt-3 flex flex-wrap gap-x-5 gap-y-1.5 text-caption text-fg-2 outline-none">
      {history.levels.map((l) => (
        <li key={l} className="inline-flex items-center gap-1.5">
          <i aria-hidden="true" className={cn("h-3 w-4 shrink-0 rounded-[3px]", FILL[l])} />
          {HISTORY_LEVEL_LABEL[l]}
        </li>
      ))}
      {history.eras.length > 0 && (
        <li className="inline-flex items-center gap-1.5 max-md:hidden">
          <i aria-hidden="true" className={cn("h-4 w-4 shrink-0", ERA)} />
          Head coach&apos;s era (shaded column, name above)
        </li>
      )}
      {history.hasMixed && (
        <li className="inline-flex items-center gap-1.5">
          <i aria-hidden="true" className={cn("h-3 w-4 shrink-0 rounded-[3px]", markClass({ level: "coord", undated: false, mixed: true }))} />
          Several titles listed together, not split by season (outlined in the top title&apos;s shade)
        </li>
      )}
      {history.hasOpenEnd && (
        <li className="inline-flex items-center gap-1.5 max-md:hidden">
          <span aria-hidden="true" className="relative mr-5 inline-block h-3 w-3 shrink-0 rounded-l-[3px] bg-lvl-pos">
            <OpenEnd />
          </span>
          Open end: start year only, end year not in source
        </li>
      )}
      {history.hasUndated && (
        <li className={cn("inline-flex items-center gap-1.5", undatedClass)}>
          <i aria-hidden="true" className="h-3 w-4 shrink-0 rounded-[3px] border border-dashed border-control" />
          Current role, start year not in source
        </li>
      )}
      {history.hasInferred && (
        <li className="inline-flex items-center gap-1.5">
          <span aria-hidden="true" className="relative inline-block h-3 w-4 shrink-0 rounded-[3px] bg-lvl-pos max-md:hidden">
            <i className="absolute inset-x-0 -bottom-[5px] border-b-[1.5px] border-dotted border-fg-3" />
          </span>
          <span>
            <span className="inf cursor-default">Dotted</span> years are inferred from the staff bio, not stated in it.
          </span>
        </li>
      )}
      {history.hasMultiTitle && <li className="basis-full text-fg-3">A season with several titles held together is shaded by the top one.</li>}
    </ul>
  );
}

type SeasonItem = StaffHistory["seasons"][number];
type GapItem = { gap: [number, number] };

/**
 * Seasons newest first from `top` down to `bottom`, with a marker for each stretch where nobody is
 * listed ("No one listed for 2017–2022").
 */
function withGaps(seasons: SeasonItem[], top: number, bottom: number): (SeasonItem | GapItem)[] {
  const out: (SeasonItem | GapItem)[] = [];
  let expect = top;
  for (const s of seasons) {
    if (s.year < expect) out.push({ gap: [s.year + 1, expect] });
    out.push(s);
    expect = s.year - 1;
  }
  if (expect >= bottom && out.length) out.push({ gap: [bottom, expect] });
  return out;
}

function gapRow([a, b]: [number, number]) {
  return (
    <li key={`gap-${a}`} className="flex min-h-9 items-center border-t border-divider pl-[22px] text-caption text-fg-3">
      No one listed for <span className="num ml-1 whitespace-nowrap">{seasonRange(a, b, false).range}</span>
    </li>
  );
}

/**
 * Phone (below md): a vertical list of seasons, newest first, each listing who was on staff. The
 * recent seasons are the chart's opening view (windowStart–to, calendar seasons); earlier ones sit
 * behind "Show earlier seasons", so both widths mean the same thing by "recent".
 */
function SeasonList({ history }: { history: StaffHistory }) {
  const { windowStart, from, to } = history;
  const recent = history.seasons.filter((s) => s.year >= windowStart);
  const earlier = history.seasons.filter((s) => s.year < windowStart);
  const headFor = (year: number) => history.eras.filter((e) => e.start <= year && e.end >= year);
  const season = (s: SeasonItem, open: boolean) => {
    const heads = headFor(s.year);
    return (
      <li key={s.year}>
        <details open={open} className="group/season border-t border-divider first:border-t-0">
          <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 py-2 [&::-webkit-details-marker]:hidden">
            <Icon icon={ChevronRight} size={14} className="shrink-0 text-fg-3 transition-transform group-open/season:rotate-90 motion-reduce:transition-none" />
            <span className="num text-body font-semibold text-fg-1">{s.year}</span>
            <span className="min-w-0 flex-1 truncate text-small text-fg-2">{heads.length ? `Head coach ${heads.map((h) => h.fullName).join(", ")}` : null}</span>
            <span className="num shrink-0 text-caption text-fg-3">{peopleCount(s.entries.length)}</span>
          </summary>
          <ul className="pb-2 pl-[22px]">
            {s.entries.map((e) => (
              <li key={e.person.id}>
                <Link href={`/in/${e.person.slug}`} className="group/row flex min-h-11 items-center gap-2.5 py-1">
                  <i aria-hidden="true" className={cn("h-3 w-1.5 shrink-0 rounded-[2px]", markClass(e))} />
                  <span className="min-w-0">
                    <span className="block text-body font-semibold text-fg-1 underline-offset-2 group-hover/row:underline">{e.person.fullName}</span>
                    <span className="block text-small text-fg-2">
                      {e.role}
                      {e.inferred && (
                        <>
                          {" "}
                          <span className="whitespace-nowrap">
                            ·{" "}
                            <InferredYear reason={evidenceReason(e.evidence)}>
                              <span className="num">{s.year}</span>
                            </InferredYear>
                          </span>
                        </>
                      )}
                      {e.undated && <span className="text-fg-3"> <span className="whitespace-nowrap">· start</span> year not in source</span>}
                      {e.openEnd && <span className="text-fg-3"> <span className="whitespace-nowrap">· end</span> year not in source</span>}
                      {e.mixed && <span className="text-fg-3"> <span className="whitespace-nowrap">· titles</span> not split by season</span>}
                    </span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </details>
      </li>
    );
  };
  const earlierCount = windowStart - from;
  return (
    <div>
      <ul>{withGaps(recent, to, windowStart).map((s, i) => ("gap" in s ? gapRow(s.gap) : season(s, i === 0)))}</ul>
      {earlier.length > 0 && (
        <details className="group/more border-t border-divider">
          <summary className="flex min-h-11 cursor-pointer list-none items-center text-small font-medium text-fg-2 group-open/more:hidden [&::-webkit-details-marker]:hidden">
            Show earlier seasons (<span className="num whitespace-nowrap">{seasonRange(from, windowStart - 1, false).range}</span>)
            <span className="sr-only">, {earlierCount} seasons</span>
          </summary>
          <ul>{withGaps(earlier, windowStart - 1, from).map((s) => ("gap" in s ? gapRow(s.gap) : season(s, false)))}</ul>
        </details>
      )}
    </div>
  );
}

/** What the source says about head coaches here, when the era bands don't reach back to the axis start. */
function headLineageNote(history: StaffHistory, shortName: string): string | null {
  if (history.headsFrom == null) return `No head coach's seasons at ${shortName} are in the bios we have.`;
  if (history.headsFrom > history.from) return `Head coaches before ${history.headsFrom} aren't in current bios.`;
  return null;
}

/**
 * Staff history tab (program page, ?tab=history): who coached here, season by season. Desktop: seasons
 * across (the latest 15 in view, earlier ones by scrolling left), coaches down grouped by role group,
 * a bar per unbroken run here shaded by level (inferred years dotted, undated current roles dashed,
 * start-year-only stints with an open end, multi-title listings not split by season outlined),
 * head-coach eras as bands, and where each departed coach went at the end of their row. Hover, focus or
 * tap a bar for its role and seasons. Phone: the same data as a list of seasons, newest first. Most of
 * this is built from current coaches' bios, and the card says so in one line.
 */
export async function StaffHistoryTab({ org }: { org: ProgramOrg }) {
  const history = await getStaffHistory(org.id);

  if (!history.people) {
    return (
      <Card padding="main" aria-labelledby="history-title">
        <CardHeader id="history-title" title="Staff history" />
        <EmptyState
          icon={History}
          title={`No staff history for ${org.shortName} yet.`}
          description="Seasons fill in as coaches' bios list their years here."
          spacing="lg"
        />
        {history.undatedPast.length > 0 && <UndatedList people={history.undatedPast} lead={`Also coached at ${org.shortName}, years not in source:`} />}
      </Card>
    );
  }

  const range = seasonRangeCompact(history.from, history.to, false);
  const heads = headLineageNote(history, org.shortName);
  return (
    <Card padding="main" aria-labelledby="history-title">
      <CardHeader id="history-title" title="Staff history" meta={<span className="num">{`${peopleCount(history.people)} · ${range}`}</span>} />
      <p className="-mt-1 mb-4 flex items-start gap-1.5 text-small text-fg-2">
        <Icon icon={Info} size={14} className="mt-[3px] shrink-0 text-fg-3" />
        <span>
          {THIN_NOTE}
          {history.pastSeasonsWithStaff < 3 && ` ${org.shortName} has few dated seasons so far.`}
          {heads && ` ${heads}`}
        </span>
      </p>
      <div className="max-md:hidden">
        <a
          href="#history-legend"
          className="sr-only focus:not-sr-only focus:mb-2 focus:inline-block focus:rounded-sm focus:text-small focus:font-medium focus:text-link"
        >
          Skip past the chart
        </a>
        {history.undatedNow.length > 0 && (
          <UndatedList people={history.undatedNow} lead={`On staff now, start year not in source (${history.undatedNow.length}):`} className="mb-3 mt-0 text-small text-fg-2" />
        )}
        {history.groups.length > 0 && (
          <HistoryReadout earlierFrom={history.windowStart > history.from ? history.windowStart : undefined}>
            <Chart history={history} shortName={org.shortName} />
          </HistoryReadout>
        )}
      </div>
      <div className="md:hidden">
        <SeasonList history={history} />
      </div>
      <Legend history={history} />
      {history.undatedPast.length > 0 && <UndatedList people={history.undatedPast} lead={`Also coached at ${org.shortName}, years not in source:`} />}
    </Card>
  );
}

function UndatedList({ people, lead, className }: { people: StaffHistory["undatedPast"]; lead: string; className?: string }) {
  return (
    <p className={cn("mt-3 text-caption text-fg-3", className)}>
      {lead}{" "}
      {people.map((p, i) => (
        <span key={p.id}>
          {i > 0 && ", "}
          <Link href={`/in/${p.slug}`} className="font-medium text-fg-2 underline-offset-2 hover:underline">
            {p.fullName}
          </Link>
        </span>
      ))}
      {people[people.length - 1]?.fullName.endsWith(".") ? null : "."}
    </p>
  );
}
