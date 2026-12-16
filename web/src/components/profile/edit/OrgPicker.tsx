"use client";
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { CircleAlert, PenLine, Search } from "lucide-react";
import { ProgramBadges } from "@/components/data/Badges";
import { CONTROL_CLASSES } from "@/components/ui/Field";
import { Icon } from "@/components/ui/Icon";
import { SchoolLogo } from "@/components/ui/SchoolLogo";
import { findOrganizations } from "@/lib/actions/profileEdits";
import { cn } from "@/lib/cn";
import type { OrgOption } from "@/lib/queries/profileEdits";

/** The picked organization: a known one (id) or a name typed in free text (id null). */
export type OrgValue = { id: string | null; name: string };

type OrgPickerProps = {
  id: string;
  value: OrgValue;
  onChange: (value: OrgValue) => void;
  error?: string | null;
};

/**
 * Program combobox for a stint (§8.11 "program combobox"): type a name, pick a program or other
 * organization from the list, or keep what you typed ("Use 'Lincoln High School' as written"), which
 * is saved as a free-text organization. ↑ ↓ Enter Esc; role="combobox" with a listbox.
 */
export function OrgPicker({ id, value, onChange, error }: OrgPickerProps) {
  const listId = useId();
  const helpId = `${id}-help`;
  const errorId = `${id}-error`;
  const [query, setQuery] = useState(value.name);
  const [results, setResults] = useState<OrgOption[]>([]);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [loading, setLoading] = useState(false);
  const seq = useRef(0);

  useEffect(() => {
    const q = query.trim();
    if (!open || q.length < 2) {
      setResults([]);
      return;
    }
    const n = ++seq.current;
    setLoading(true);
    const t = setTimeout(async () => {
      const found = await findOrganizations(q).catch(() => []);
      if (n !== seq.current) return;
      setResults(found);
      setActive(0);
      setLoading(false);
    }, 180);
    return () => clearTimeout(t);
  }, [query, open]);

  const typed = query.trim();
  const norm = (v: string | null) => (v ?? "").trim().replace(/\s+/g, " ").toLowerCase();
  // Listed organizations whose name or short name is exactly what was typed (ignoring case).
  const exactMatches = typed ? results.filter((r) => norm(r.name) === norm(typed) || norm(r.shortName) === norm(typed)) : [];
  const exact = exactMatches.length > 0;
  const options: ({ kind: "org"; org: OrgOption } | { kind: "text" })[] = [
    ...results.map((org) => ({ kind: "org" as const, org })),
    ...(typed.length >= 2 && !exact ? [{ kind: "text" as const }] : []),
  ];

  function choose(i: number) {
    const o = options[i];
    if (!o) return;
    if (o.kind === "org") {
      onChange({ id: o.org.id, name: o.org.name });
      setQuery(o.org.name);
    } else {
      onChange({ id: null, name: typed });
    }
    setOpen(false);
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setOpen(true);
      setActive((a) => Math.min(a + 1, options.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((a) => Math.max(a - 1, 0));
    } else if (e.key === "Enter" && open && options.length) {
      e.preventDefault();
      choose(active);
    } else if (e.key === "Escape" && open) {
      e.preventDefault();
      setOpen(false);
    }
  }

  const expanded = open && typed.length >= 2;
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <label htmlFor={id} className="text-small font-medium text-fg-1">
        Program or organization <span className="font-normal text-fg-3">(required)</span>
      </label>
      <div className="relative">
        <Icon icon={Search} size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-fg-3" />
        <input
          id={id}
          role="combobox"
          aria-expanded={expanded}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={expanded && options.length ? `${listId}-${active}` : undefined}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : helpId}
          autoComplete="off"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setOpen(true);
            // Typing changes the choice to free text until a listed organization is picked.
            onChange({ id: null, name: e.target.value.trim() });
          }}
          onFocus={() => setOpen(true)}
          onBlur={() => {
            // A name typed exactly as one listed organization's, without picking the row, picks it (the
            // server does the same on Save), so it isn't saved as free text.
            if (!value.id && exactMatches.length === 1) {
              const [org] = exactMatches;
              onChange({ id: org.id, name: org.name });
              setQuery(org.name);
            }
            setTimeout(() => setOpen(false), 120);
          }}
          onKeyDown={onKeyDown}
          placeholder="Search programs, schools and teams"
          className={cn(CONTROL_CLASSES, "h-9 pl-9 max-md:h-11")}
        />
        {expanded && (
          <ul
            id={listId}
            role="listbox"
            aria-label="Organizations"
            className="absolute inset-x-0 top-full z-30 mt-1 max-h-80 overflow-y-auto rounded-md border border-border bg-surface p-1 shadow-pop"
          >
            {loading && !results.length && <li className="px-3 py-2.5 text-small text-fg-3">Searching…</li>}
            {options.map((o, i) => (
              <li
                key={o.kind === "org" ? o.org.id : "text"}
                id={`${listId}-${i}`}
                role="option"
                aria-selected={i === active}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => choose(i)}
                onMouseEnter={() => setActive(i)}
                className={cn("flex min-h-11 cursor-pointer items-center gap-2.5 rounded-sm px-2 py-1.5 text-small", i === active && "bg-accent-subtle")}
              >
                {o.kind === "org" ? (
                  <>
                    <SchoolLogo logo={o.org.logoUrl} tile={o.org.logoTile} shortName={o.org.shortName} name={o.org.name} size={24} />
                    <span className="min-w-0 flex-1 truncate font-medium text-fg-1">{o.org.name}</span>
                    <ProgramBadges level={o.org.level} conferenceAbbr={o.org.conferenceAbbr} conference={o.org.conference} />
                  </>
                ) : (
                  <>
                    <span className="grid size-6 shrink-0 place-items-center text-fg-2">
                      <Icon icon={PenLine} size={16} />
                    </span>
                    <span className="min-w-0 flex-1 text-fg-1">
                      Use “<span className="font-medium">{typed}</span>” as written
                    </span>
                  </>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
      {error ? (
        <p id={errorId} className="flex items-start gap-1 text-caption text-danger">
          <Icon icon={CircleAlert} size={12} className="mt-0.5" />
          <span>{error}</span>
        </p>
      ) : (
        <p id={helpId} className="text-caption text-fg-3">
          {value.id
            ? "Picked from the list."
            : exactMatches.length > 1
              ? "Several organizations have this name: pick yours from the list."
              : value.name
                ? "Not in our list yet: saved as you typed it."
                : "Pick from the list, or type a name that isn't listed."}
        </p>
      )}
    </div>
  );
}
