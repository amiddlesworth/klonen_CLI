import Link from "next/link";
import type { CSSProperties } from "react";
import { ArrowRight, ChevronRight, History, Info } from "lucide-react";
import { InferredYear } from "@/components/data/InferredYear";
import { Card, CardHeader } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { Icon } from "@/components/ui/Icon";
import { cn } from "@/lib/cn";
import { seasonRange, seasonRangeCompact } from "@/lib/format";
import type { ProgramOrg } from "@/lib/queries/program";
import { getStaffHistory } from "@/lib/queries/staffHistory";
import { HistoryReadout } from "./HistoryReadout";
import {
  HISTORY_GROUP_LABEL,
  HISTORY_LEVEL_LABEL,
  HISTORY_WINDOW,
  type HistoryEra,
  type HistoryLevel,
  type HistoryRow,
  type HistorySpan,
  type StaffHistory,
} from "./staffHistoryModel";
import { evidenceReason, peopleCount } from "./text";

const FILL: Record<HistoryLevel, string> = { head: "bg-lvl-head", coord: "bg-lvl-coord", pos: "bg-lvl-pos", support: "bg-border-strong" };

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

/** Where a departed coach went: the next stop in their bio, then the current program when it differs. */
function WentMarker({ row }: { row: HistoryRow }) {
  const went = row.went;
  if (!went) return null;
  const { next, now } = went;
  const shown = next ?? now;
  const title = [next && `Next: ${next.name}`, now && `Now at ${now.name}`].filter(Boolean).join(" · ") || "Next stop not in the source";
  if (!shown) return <span className="truncate text-caption text-fg-3">Not in source</span>;
  return (
    <span className="min-w-0 truncate text-caption text-fg-2" title={title}>
      <span className="sr-only">{next ? `${row.person.fullName} went next to ` : `${row.person.fullName} is now at `}</span>
      <Link href={`/programs/${shown.slug}`} className="font-medium text-fg-1 underline-offset-2 hover:underline">
        {shown.shortName}
      </Link>
      {next && now && now.slug !== next.slug && (
        <span className="text-fg-3">
          {" "}
          · now{" "}
          <Link href={`/programs/${now.slug}`} className="underline-offset-2 hover:underline">
            {now.shortName}
          </Link>
        </span>
      )}
    </span>
  );
}

function Bar({ span, name, from, row }: { span: HistorySpan; name: string; from: number; row: number }) {
  const style: CSSProperties = { gridColumn: `${span.start - from + 2} / ${span.end - from + 3}`, gridRow: row };
  const label = `${name}: ${span.label}`;
  return (
    <button
      type="button"
      data-bar={label}
      aria-label={label}
      title={label}
      style={style}
      className="relative z-[1] flex h-7 cursor-default items-center self-center rounded-xs px-px focus-visible:outline-offset-1"
    >
      {span.segments.map((seg, i) => (
        <span
          key={seg.start}
          style={{ flexGrow: seg.end - seg.start + 1, flexBasis: 0 }}
          className={cn(
            "relative block h-3",
            seg.undated ? "border border-dashed border-control" : FILL[seg.level],
            i === 0 && "rounded-l-[3px]",
            i === span.segments.length - 1 && "rounded-r-[3px]",
            // A level change inside one run gets a 1px notch, so two roles never read as one block.
            i > 0 && span.segments[i - 1].level !== seg.level && "ml-px",
          )}
        >
          {seg.inferred && <i aria-hidden="true" className="absolute inset-x-0 -bottom-[5px] border-b-[1.5px] border-dotted border-fg-3" />}
        </span>
      ))}
    </button>
  );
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
  // Rows: 1 era labels, 2 axis, then per group a header row and its people.
  let r = 3;
  const layout = groups.map((g) => {
    const header = r++;
    const rows = g.rows.map((row) => ({ row, at: r++ }));
    return { ...g, header, rows };
  });
  const lastRow = r - 1;
  const years = Array.from({ length: n }, (_, i) => from + i);
  const ticks = years.filter((y) => y % 5 === 0 && to - y >= 3);
  const col = (y: number) => y - from + 2;

  return (
    <div className="overflow-x-auto [direction:rtl]" tabIndex={-1}>
      <div
        role="group"
        aria-label={`${shortName} staff by season, ${from} to ${to}`}
        className="grid [direction:ltr]"
        style={{ gridTemplateColumns: `${NAME_W}px repeat(${n}, ${COL_W}px) ${GUTTER_W}px`, gridTemplateRows: `20px 24px repeat(${lastRow - 2}, 32px)`, width: NAME_W + n * COL_W + GUTTER_W }}
      >
        {/* Head-coach eras: a shaded band behind every row, labelled above the axis. */}
        {eras.map((e) => {
          const a = col(Math.max(e.start, from));
          const b = col(e.end) + 1;
          return (
            <div key={`${e.personSlug}-${e.start}`} aria-hidden="true" style={{ gridColumn: `${a} / ${b}`, gridRow: `1 / ${lastRow + 1}` }} className="border-x border-divider bg-surface-2" />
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
                      <Bar key={s.start} span={clip(s, from)} name={row.person.fullName} from={from} row={at} />
                    ))}
                  {row.went && lastSpan.end < to && (
                    <span aria-hidden="true" style={{ gridColumn: col(lastSpan.end) + 1, gridRow: at }} className="relative z-[1] flex items-center pl-0.5 text-fg-3">
                      <Icon icon={ArrowRight} size={12} />
                    </span>
                  )}
                  <div style={{ gridColumn: n + 2, gridRow: at }} className="sticky right-0 z-[2] flex min-w-0 items-center bg-surface pl-3">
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
  return (
    <ul className="mt-3 flex flex-wrap gap-x-5 gap-y-1.5 text-caption text-fg-2">
      {history.levels.map((l) => (
        <li key={l} className="inline-flex items-center gap-1.5">
          <i aria-hidden="true" className={cn("h-3 w-4 shrink-0 rounded-[3px]", FILL[l])} />
          {HISTORY_LEVEL_LABEL[l]}
        </li>
      ))}
      {history.eras.length > 0 && (
        <li className="inline-flex items-center gap-1.5 max-md:hidden">
          <i aria-hidden="true" className="h-3 w-4 shrink-0 border-x border-divider bg-surface-2" />
          Head coach&apos;s era
        </li>
      )}
      {history.hasUndated && (
        <li className="inline-flex items-center gap-1.5">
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
    </ul>
  );
}

type SeasonItem = StaffHistory["seasons"][number];

/** Seasons newest first, with a marker for each stretch where nobody is listed ("No one listed 2017–2022"). */
function withGaps(seasons: SeasonItem[], top: number): (SeasonItem | { gap: [number, number] })[] {
  const out: (SeasonItem | { gap: [number, number] })[] = [];
  let expect = top;
  for (const s of seasons) {
    if (s.year < expect) out.push({ gap: [s.year + 1, expect] });
    out.push(s);
    expect = s.year - 1;
  }
  return out;
}

function gapRow([a, b]: [number, number]) {
  return (
    <li key={`gap-${a}`} className="flex min-h-9 items-center border-t border-divider pl-[22px] text-caption text-fg-3">
      No one listed for <span className="num ml-1">{a === b ? a : `${a}–${b}`}</span>
    </li>
  );
}

/** Phone (below md): a vertical list of seasons, newest first, each listing who was on staff. */
function SeasonList({ history }: { history: StaffHistory }) {
  const recent = history.seasons.slice(0, HISTORY_WINDOW);
  const earlier = history.seasons.slice(HISTORY_WINDOW);
  const headFor = (year: number) => history.eras.filter((e) => e.start <= year && e.end >= year);
  const season = (s: StaffHistory["seasons"][number], open: boolean) => {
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
                  <i aria-hidden="true" className={cn("h-3 w-1.5 shrink-0 rounded-[2px]", e.undated ? "border border-dashed border-control" : FILL[e.level])} />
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
  return (
    <div>
      <ul>{withGaps(recent, history.to).map((s, i) => ("gap" in s ? gapRow(s.gap) : season(s, i === 0)))}</ul>
      {earlier.length > 0 && (
        <details className="group/more border-t border-divider">
          <summary className="flex min-h-11 cursor-pointer list-none items-center text-small font-medium text-fg-2 group-open/more:hidden [&::-webkit-details-marker]:hidden">
            Show {earlier.length} earlier {earlier.length === 1 ? "season" : "seasons"}
          </summary>
          <ul>{withGaps(earlier, recent[recent.length - 1]?.year - 1).map((s) => ("gap" in s ? gapRow(s.gap) : season(s, false)))}</ul>
        </details>
      )}
    </div>
  );
}

/**
 * Staff history tab (program page, ?tab=history): who coached here, season by season. Desktop: seasons
 * across (the latest 15 in view, earlier ones by scrolling left), coaches down grouped by role group,
 * a bar per unbroken run here shaded by level (inferred years dotted, undated current roles dashed),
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
        {history.undatedPast.length > 0 && <UndatedList history={history} shortName={org.shortName} />}
      </Card>
    );
  }

  const range = seasonRangeCompact(history.from, history.to, false);
  return (
    <Card padding="main" aria-labelledby="history-title">
      <CardHeader id="history-title" title="Staff history" meta={<span className="num">{`${peopleCount(history.people)} · ${range}`}</span>} />
      <p className="-mt-1 mb-4 flex items-start gap-1.5 text-small text-fg-2">
        <Icon icon={Info} size={14} className="mt-[3px] shrink-0 text-fg-3" />
        <span>
          {THIN_NOTE}
          {history.pastSeasonsWithStaff < 3 && ` ${org.shortName} has few dated seasons so far.`}
        </span>
      </p>
      <div className="max-md:hidden">
        <HistoryReadout hint={history.from < history.to - HISTORY_WINDOW + 1 ? `Seasons before ${history.to - HISTORY_WINDOW + 1}: scroll the chart sideways.` : undefined}>
          <Chart history={history} shortName={org.shortName} />
        </HistoryReadout>
      </div>
      <div className="md:hidden">
        <SeasonList history={history} />
      </div>
      <Legend history={history} />
      {history.undatedPast.length > 0 && <UndatedList history={history} shortName={org.shortName} />}
    </Card>
  );
}

function UndatedList({ history, shortName }: { history: StaffHistory; shortName: string }) {
  return (
    <p className="mt-3 text-caption text-fg-3">
      Also coached at {shortName}, years not in source:{" "}
      {history.undatedPast.map((p, i) => (
        <span key={p.id}>
          {i > 0 && ", "}
          <Link href={`/in/${p.slug}`} className="font-medium text-fg-2 underline-offset-2 hover:underline">
            {p.fullName}
          </Link>
        </span>
      ))}
      .
    </p>
  );
}
