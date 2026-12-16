"use client";
import { useRef, useState, type KeyboardEvent, type ReactNode, type SyntheticEvent } from "react";
import { ArrowLeft, ArrowRight } from "lucide-react";
import { Icon } from "@/components/ui/Icon";
import { buttonClasses } from "@/components/ui/Button";

const HINT = "Hover over or select a bar to see the role and seasons. Arrow keys move between bars.";

/**
 * The Staff history chart's controller (program page, ?tab=history). The chart itself is server-rendered
 * HTML; this wrapper only listens (event delegation):
 * - a pointer or focus on a bar (`data-bar`) or on a "where they went" cell (`data-readout`) prints its
 *   full sentence in one polite live line under the chart, so touch and keyboard users get what a hover
 *   tooltip would show;
 * - the bars are one tab stop (roving tabindex, like Tabs §8.1): Left/Right move along a row, Up/Down to
 *   the nearest bar in the row above or below, Home/End to the first or last bar;
 * - an edge cue (`data-reveal`, "← 2008–09" on a row whose bars sit before the visible seasons) and the
 *   Earlier/Latest buttons scroll the chart sideways.
 */
export function HistoryReadout({
  children,
  earlierFrom,
}: {
  children: ReactNode;
  /** First season of the opening view when earlier seasons sit to the left (shows Earlier/Later buttons). */
  earlierFrom?: number;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [text, setText] = useState<string | null>(null);
  const [atLatest, setAtLatest] = useState(true);
  const [atEarliest, setAtEarliest] = useState(false);

  const scroller = () => ref.current?.querySelector<HTMLElement>("[data-history-scroller]") ?? null;
  const bars = () => Array.from(ref.current?.querySelectorAll<HTMLElement>("[data-bar]") ?? []);

  const pick = (e: SyntheticEvent) => {
    const el = (e.target as HTMLElement).closest<HTMLElement>("[data-bar],[data-readout]");
    const t = el?.dataset.bar ?? el?.dataset.readout;
    if (t) setText(t);
    if (el?.dataset.bar && e.type !== "pointerover") makeStop(el);
  };

  function makeStop(bar: HTMLElement) {
    for (const b of bars()) b.tabIndex = b === bar ? 0 : -1;
  }

  function move(to: HTMLElement | undefined) {
    if (!to) return;
    makeStop(to);
    to.focus();
    to.scrollIntoView({ block: "nearest", inline: "nearest" });
  }

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    const bar = (e.target as HTMLElement).closest<HTMLElement>("[data-bar]");
    if (!bar) return;
    const all = bars();
    const i = all.indexOf(bar);
    const row = bar.dataset.row;
    const rows = [...new Set(all.map((b) => b.dataset.row))];
    const nearestIn = (r: string | undefined) => {
      const inRow = all.filter((b) => b.dataset.row === r);
      const x = Number(bar.dataset.start);
      return inRow.reduce<HTMLElement | undefined>((best, b) => (!best || Math.abs(Number(b.dataset.start) - x) < Math.abs(Number(best.dataset.start) - x) ? b : best), undefined);
    };
    let to: HTMLElement | undefined;
    if (e.key === "ArrowRight") to = all[i + 1]?.dataset.row === row ? all[i + 1] : undefined;
    else if (e.key === "ArrowLeft") to = all[i - 1]?.dataset.row === row ? all[i - 1] : undefined;
    else if (e.key === "ArrowDown") to = nearestIn(rows[rows.indexOf(row) + 1]);
    else if (e.key === "ArrowUp") to = nearestIn(rows[rows.indexOf(row) - 1]);
    else if (e.key === "Home") to = all[0];
    else if (e.key === "End") to = all[all.length - 1];
    else return;
    e.preventDefault();
    move(to);
  }

  const onClick = (e: SyntheticEvent) => {
    const cue = (e.target as HTMLElement).closest<HTMLElement>("[data-reveal]");
    if (cue) {
      const target = bars().filter((b) => b.dataset.row === cue.dataset.reveal).pop();
      if (target) {
        target.scrollIntoView({ block: "nearest", inline: "center", behavior: "smooth" });
        setText(target.dataset.bar ?? null);
        makeStop(target);
      }
      return;
    }
    pick(e);
  };

  function scrollBy(dir: -1 | 1) {
    const s = scroller();
    if (!s) return;
    // The scroller runs right to left ([direction:rtl]) so it opens on the latest seasons; scrollLeft is 0 there and negative going back.
    s.scrollBy({ left: dir * Math.max(200, s.clientWidth - 360), behavior: "smooth" });
  }

  const onScroll = (e: SyntheticEvent) => {
    const s = e.target as HTMLElement;
    if (!s.matches?.("[data-history-scroller]")) return;
    setAtLatest(Math.abs(s.scrollLeft) < 4);
    setAtEarliest(Math.abs(s.scrollLeft) > s.scrollWidth - s.clientWidth - 4);
  };

  return (
    <div ref={ref} onPointerOver={pick} onFocus={pick} onClick={onClick} onKeyDown={onKeyDown} onScrollCapture={onScroll}>
      {children}
      <div className="mt-3 flex items-start gap-3 border-t border-divider pt-3">
        <p aria-live="polite" className="min-h-5 min-w-0 flex-1 text-small text-fg-2 [text-wrap:pretty]">
          {text ?? (
            <span className="text-fg-3">
              {HINT}
              {earlierFrom ? ` Seasons before ${earlierFrom} are to the left.` : null}
            </span>
          )}
        </p>
        {earlierFrom ? (
          <div className="flex shrink-0 gap-1.5">
            <button type="button" className={buttonClasses({ size: "sm" })} disabled={atEarliest} onClick={() => scrollBy(-1)}>
              <Icon icon={ArrowLeft} size={14} />
              Earlier
            </button>
            <button type="button" className={buttonClasses({ size: "sm" })} disabled={atLatest} onClick={() => scrollBy(1)}>
              Later
              <Icon icon={ArrowRight} size={14} />
            </button>
          </div>
        ) : null}
      </div>
    </div>
  );
}
