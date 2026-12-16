"use client";
import { useState, type ReactNode, type SyntheticEvent } from "react";

const HINT = "Hover over or select a bar to see the role and seasons.";

/**
 * The Staff history chart's readout (program page, ?tab=history). The chart itself is server-rendered
 * HTML; this wrapper only listens (event delegation) for a pointer or focus on a bar (`data-bar`, whose
 * value is the full sentence also used as the button's accessible name and title) and prints it in one
 * polite live line under the chart, so touch and keyboard users get what a hover tooltip would show.
 */
export function HistoryReadout({ children, hint }: { children: ReactNode; /** Shown after the default hint (e.g. how to reach earlier seasons). */ hint?: string }) {
  const [text, setText] = useState<string | null>(null);
  const pick = (e: SyntheticEvent) => {
    const bar = (e.target as HTMLElement).closest<HTMLElement>("[data-bar]");
    if (bar?.dataset.bar) setText(bar.dataset.bar);
  };
  return (
    <div onPointerOver={pick} onFocus={pick} onClick={pick}>
      {children}
      <p aria-live="polite" className="mt-3 min-h-5 border-t border-divider pt-3 text-small text-fg-2 [text-wrap:pretty]">
        {text ?? <span className="text-fg-3">{hint ? `${HINT} ${hint}` : HINT}</span>}
      </p>
    </div>
  );
}
