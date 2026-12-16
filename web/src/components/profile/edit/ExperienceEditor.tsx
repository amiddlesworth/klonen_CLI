"use client";
import { useState, useTransition, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { ArrowDown, ArrowUp, BriefcaseBusiness, Ellipsis, Eye, EyeOff, PenLine, Plus, RotateCcw, Trash2 } from "lucide-react";
import { ProgramBadges } from "@/components/data/Badges";
import { InferredKey, InferredYear } from "@/components/data/InferredYear";
import { SourceDisclosure } from "@/components/data/SourceDisclosure";
import { Button, buttonClasses } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Checkbox";
import { Dialog } from "@/components/ui/Dialog";
import { EmptyState } from "@/components/ui/EmptyState";
import { Icon } from "@/components/ui/Icon";
import { Input } from "@/components/ui/Input";
import { Menu } from "@/components/ui/Menu";
import { MenuDivider, MenuItem } from "@/components/ui/MenuItems";
import { SchoolLogo } from "@/components/ui/SchoolLogo";
import { Select } from "@/components/ui/Select";
import { useToast } from "@/components/ui/Toast";
import { deleteStint, moveStint, resetExperience, saveStint, setStintHidden } from "@/lib/actions/profileEdits";
import { CURRENT_SEASON } from "@/lib/brand";
import { cn } from "@/lib/cn";
import { seasonRange } from "@/lib/format";
import type { EditableStint } from "@/lib/queries/profileEdits";
import { seasonOptions } from "../edits";
import { OrgPicker, type OrgValue } from "./OrgPicker";

type ExperienceEditorProps = {
  stints: EditableStint[];
  /** The list already comes from the coach's edits (Reset is offered). */
  edited: boolean;
  /** "Justin Leatherman bio", for each Source disclosure. */
  sourceDetail: string;
  /**
   * The profile shows the current role at this organization with the staff directory's title (the
   * header's) while its title is the source's: the row says so, so the list and the profile don't seem to
   * disagree. Null when the profile shows the row's own title.
   */
  directory?: { orgId: string; title: string } | null;
};

const keyOf = (s: EditableStint) => `${s.ref.kind}-${s.ref.id}`;
const YEARS = seasonOptions(CURRENT_SEASON).map((y) => ({ value: String(y), label: String(y) }));

/**
 * Edit profile · Experience: every coaching stint in the profile's order, each with Edit and a More menu
 * (Move up, Move down, Hide from profile or Show on profile, Delete for a stint the coach added), then
 * "Add a stint" and "Reset to the sourced record". The first change copies the sourced stints into the
 * coach's own list (lib/actions/profileEdits.ts); the sourced record never changes.
 */
export function ExperienceEditor({ stints, edited, sourceDetail, directory = null }: ExperienceEditorProps) {
  const router = useRouter();
  const toast = useToast();
  const [editing, setEditing] = useState<string | null>(null);
  const [resetOpen, setResetOpen] = useState(false);
  const [deleting, setDeleting] = useState<EditableStint | null>(null);
  const [pending, start] = useTransition();

  const run = (fn: () => Promise<{ ok: true } | { ok: false; error: string }>, message: string) =>
    start(async () => {
      const res = await fn();
      if (!res.ok) {
        toast.show(res.error);
        return;
      }
      toast.show(message);
      router.refresh();
    });

  const shown = stints.filter((s) => !s.hidden).length;
  const hidden = stints.length - shown;
  // §6.2: the list dots years that are still the source's inferred ones, and the footer explains the mark
  // once, with the first dotted year as its sample.
  const keyYear = stints.find((s) => !s.yearsExplicit && s.startYear != null)?.startYear ?? null;
  // The row the profile titles with the directory's title: the first shown current role there (model.ts currentStint).
  const directoryRow = directory ? stints.find((s) => !s.hidden && s.isCurrent && s.orgId === directory.orgId) : undefined;
  const directoryKey = directoryRow && directory && directoryRow.role.trim() !== directory.title.trim() ? keyOf(directoryRow) : null;

  return (
    <div aria-busy={pending || undefined}>
      {stints.length ? (
        <ol className="-mt-1">
          {stints.map((s, i) => {
            const key = keyOf(s);
            if (editing === key) {
              return (
                <li key={key} className="border-t border-divider py-4 first:border-t-0">
                  <StintForm
                    stint={s}
                    onCancel={() => setEditing(null)}
                    onSaved={() => {
                      setEditing(null);
                      toast.show("Stint saved");
                      router.refresh();
                    }}
                  />
                </li>
              );
            }
            const { range, count } = seasonRange(s.startYear, s.endYear, s.isCurrent);
            return (
              <li key={key} className="flex gap-3 border-t border-divider py-4 first:border-t-0">
                {s.hidden ? (
                  // A hidden row reads as hidden at a glance: a dashed tile instead of the program mark, and every line in --fg-3.
                  <span aria-hidden="true" className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-md border border-dashed border-control text-fg-3">
                    <Icon icon={EyeOff} size={16} />
                  </span>
                ) : (
                  <SchoolLogo logo={s.org.logoUrl} tile={s.org.logoTile} shortName={s.org.shortName} name={s.org.name} size={32} className="mt-0.5" />
                )}
                <div className="min-w-0 flex-1">
                  <div className="flex items-start gap-3">
                    <div className="min-w-0 flex-1">
                      <p className={cn("text-body font-medium", s.hidden && "text-fg-3")}>
                        {s.role}
                        {s.isCurrent && <span className="sr-only"> (current role)</span>}
                      </p>
                      <p className={cn("mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-small", s.hidden ? "text-fg-3" : "text-fg-2")}>
                        <span>{s.org.name}</span>
                        {!s.hidden && <ProgramBadges level={s.org.level} conferenceAbbr={s.org.conferenceAbbr} conference={s.org.conference} />}
                      </p>
                      <p className={cn("num mt-0.5 whitespace-nowrap text-small", s.hidden ? "text-fg-3" : "text-fg-2")}>
                        {s.yearsExplicit || !s.startYear ? range : <InferredRange range={range} reason={s.inferredReason} />}
                        {count && <span className="text-fg-3"> · {count}</span>}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <Button size="sm" icon={PenLine} disabled={pending} onClick={() => setEditing(key)} aria-label={`Edit ${s.role}, ${s.org.name}`}>
                        Edit
                      </Button>
                      <Menu
                        trigger={<Icon icon={Ellipsis} size={14} />}
                        triggerLabel={`More for ${s.role}, ${s.org.name}`}
                        tooltip
                        triggerClassName={buttonClasses({ variant: "secondary", size: "sm", iconOnly: true })}
                        sheetOnPhone
                        minWidth={220}
                      >
                        <MenuItem icon={ArrowUp} disabled={i === 0 || pending} onClick={() => run(() => moveStint({ ref: s.ref, direction: "up" }), "Moved up")}>
                          Move up
                        </MenuItem>
                        <MenuItem
                          icon={ArrowDown}
                          disabled={i === stints.length - 1 || pending}
                          onClick={() => run(() => moveStint({ ref: s.ref, direction: "down" }), "Moved down")}
                        >
                          Move down
                        </MenuItem>
                        <MenuDivider />
                        {s.hidden ? (
                          <MenuItem icon={Eye} onClick={() => run(() => setStintHidden({ ref: s.ref, hidden: false }), "Shown on your profile")}>
                            Show on profile
                          </MenuItem>
                        ) : (
                          <MenuItem
                            icon={EyeOff}
                            description="Kept here, so you can show it again"
                            onClick={() => run(() => setStintHidden({ ref: s.ref, hidden: true }), "Hidden from your profile")}
                          >
                            Hide from profile
                          </MenuItem>
                        )}
                        {s.added && (
                          <MenuItem icon={Trash2} destructive onClick={() => setDeleting(s)}>
                            Delete stint…
                          </MenuItem>
                        )}
                      </Menu>
                    </div>
                  </div>
                  {key === directoryKey && directory && (
                    <p className="mt-1 text-caption text-fg-3">Shown on your profile with the staff directory&apos;s title: {directory.title}</p>
                  )}
                  {s.hidden && (
                    <p className="mt-1.5 inline-flex items-center gap-1.5 text-caption text-fg-2">
                      <Icon icon={EyeOff} size={12} />
                      Hidden from your profile
                    </p>
                  )}
                  {s.provenance === "coach" ? (
                    <>
                      <p className="mt-1 text-caption text-fg-3">
                        {s.added ? "Coach-provided · added by you" : `Coach-provided · changed from the source${s.sourceSays ? ` · ${s.sourceSays}` : ""}`}
                      </p>
                      {!s.added && <SourceDisclosure evidence={s.evidence} sourceUrl={s.sourceUrl} sourceDetail={sourceDetail} className="mt-0.5" />}
                    </>
                  ) : (
                    <SourceDisclosure evidence={s.evidence} sourceUrl={s.sourceUrl} sourceDetail={sourceDetail} className="mt-1" />
                  )}
                </div>
              </li>
            );
          })}
        </ol>
      ) : (
        <EmptyState icon={BriefcaseBusiness} title="No stints yet." description="Add your coaching career, newest first." />
      )}

      {editing === "new" ? (
        <div className="border-t border-divider py-4">
          <StintForm
            stint={null}
            onCancel={() => setEditing(null)}
            onSaved={() => {
              setEditing(null);
              toast.show("Stint added");
              router.refresh();
            }}
          />
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-divider pt-3">
          <Button icon={Plus} disabled={pending || editing !== null} onClick={() => setEditing("new")}>
            Add a stint
          </Button>
          <p className="num text-caption text-fg-3">
            {shown} shown{hidden > 0 && ` · ${hidden} hidden`}
          </p>
          {keyYear != null && <InferredKey year={keyYear} className="text-caption text-fg-3" />}
          {edited && (
            <Button variant="ghost" icon={RotateCcw} className="ml-auto" disabled={pending} onClick={() => setResetOpen(true)}>
              Reset to sources
            </Button>
          )}
        </div>
      )}

      <Dialog
        open={resetOpen}
        onOpenChange={setResetOpen}
        title="Reset Experience to the sources?"
        description="Your added, changed and hidden stints are removed, and the list goes back to what the staff bios say. Your About and headline stay; to go back to the sources there, use “Use the sources” above and save."
        dismissible={false}
        footer={(close) => (
          <>
            <Button onClick={close}>Cancel</Button>
            <Button
              variant="danger"
              loading={pending}
              onClick={() => {
                close();
                run(() => resetExperience(), "Experience reset to the sources");
              }}
            >
              Reset
            </Button>
          </>
        )}
      />

      <Dialog
        open={deleting != null}
        onOpenChange={(open) => !open && setDeleting(null)}
        title="Delete this stint?"
        description={
          deleting
            ? `${deleting.role}, ${deleting.org.name} (${seasonRange(deleting.startYear, deleting.endYear, deleting.isCurrent).range}) is removed from your list. You added it, so it can't be shown again; to keep it off your profile but in your list, hide it instead.`
            : undefined
        }
        dismissible={false}
        footer={(close) => (
          <>
            <Button onClick={close}>Cancel</Button>
            <Button
              variant="danger"
              loading={pending}
              onClick={() => {
                const target = deleting;
                close();
                if (target) run(() => deleteStint({ ref: target.ref }), "Stint deleted");
              }}
            >
              Delete stint
            </Button>
          </>
        )}
      />
    </div>
  );
}

/**
 * A range whose years are the source's inferred ones (§6.2), dotted as the profile's ledger dots them:
 * on a current range only the start year ("2023–Present"), else the whole range.
 */
function InferredRange({ range, reason }: { range: string; reason: string | null }) {
  const current = range.match(/^(\d{4})(–Present)$/);
  if (current) {
    return (
      <>
        <InferredYear reason={reason}>{current[1]}</InferredYear>
        {current[2]}
      </>
    );
  }
  return <InferredYear reason={reason}>{range}</InferredYear>;
}

type Draft = { org: OrgValue; role: string; startYear: string; endYear: string; isCurrent: boolean };
type Errors = Partial<Record<"org" | "role" | "startYear" | "endYear" | "form", string>>;

/** The inline stint form (§8.11 step 2's Edit): program, title, first and last season, Current role. */
function StintForm({ stint, onCancel, onSaved }: { stint: EditableStint | null; onCancel: () => void; onSaved: () => void }) {
  const base = stint ? `stint-${stint.ref.kind}-${stint.ref.id}` : "stint-new";
  const [draft, setDraft] = useState<Draft>({
    org: stint ? { id: stint.orgId, name: stint.org.name } : { id: null, name: "" },
    role: stint?.role ?? "",
    startYear: stint?.startYear ? String(stint.startYear) : "",
    endYear: stint?.endYear ? String(stint.endYear) : "",
    isCurrent: stint?.isCurrent ?? false,
  });
  const [errors, setErrors] = useState<Errors>({});
  const [pending, start] = useTransition();
  const set = (patch: Partial<Draft>) => {
    setDraft((d) => ({ ...d, ...patch }));
    setErrors({});
  };

  function submit(e: FormEvent) {
    e.preventDefault();
    const local: Errors = {};
    if (draft.org.name.trim().length < 2) local.org = "Choose a program or type its name.";
    if (draft.role.trim().length < 2) local.role = "Add a title.";
    if (!stint && !draft.startYear) local.startYear = "Choose the first season.";
    if (draft.startYear && !draft.isCurrent && !draft.endYear) local.endYear = "Choose the last season, or mark it as your current role.";
    if (draft.startYear && draft.endYear && !draft.isCurrent && Number(draft.endYear) < Number(draft.startYear)) local.endYear = "The last season can't be before the first.";
    if (Object.keys(local).length) {
      setErrors(local);
      document.getElementById(`${base}-${Object.keys(local)[0]}`)?.focus();
      return;
    }
    start(async () => {
      const res = await saveStint({
        ref: stint?.ref ?? null,
        orgId: draft.org.id,
        orgName: draft.org.name,
        role: draft.role,
        startYear: draft.startYear ? Number(draft.startYear) : null,
        endYear: draft.isCurrent || !draft.endYear ? null : Number(draft.endYear),
        isCurrent: draft.isCurrent,
      });
      if (res.ok) onSaved();
      else setErrors({ [res.field && ["org", "role", "startYear", "endYear"].includes(res.field) ? res.field : "form"]: res.error });
    });
  }

  return (
    <form onSubmit={submit} noValidate aria-labelledby={`${base}-title`} className="flex flex-col gap-4">
      <h3 id={`${base}-title`} className="text-body font-semibold">
        {stint ? `Edit ${stint.role}` : "Add a stint"}
      </h3>
      <OrgPicker id={`${base}-org`} value={draft.org} onChange={(org) => set({ org })} error={errors.org} />
      <Input
        id={`${base}-role`}
        label="Title"
        required
        value={draft.role}
        maxLength={120}
        onChange={(e) => set({ role: e.target.value })}
        error={errors.role}
        help="As you'd write it on a staff page: Defensive Coordinator and Linebackers."
      />
      <div className="grid grid-cols-2 gap-3">
        <Select
          id={`${base}-startYear`}
          label="First season"
          required={!stint}
          placeholder="Choose"
          options={YEARS}
          value={draft.startYear}
          onChange={(e) => set({ startYear: e.target.value })}
          error={errors.startYear}
        />
        <Select
          id={`${base}-endYear`}
          label="Last season"
          placeholder={draft.isCurrent ? "Present" : "Choose"}
          options={YEARS}
          value={draft.isCurrent ? "" : draft.endYear}
          disabled={draft.isCurrent}
          onChange={(e) => set({ endYear: e.target.value })}
          error={errors.endYear}
        />
      </div>
      <Checkbox label="This is a current role" checked={draft.isCurrent} onChange={(e) => set({ isCurrent: e.target.checked })} />
      {errors.form && (
        <p role="alert" className="text-caption text-danger">
          {errors.form}
        </p>
      )}
      <p className="text-caption text-fg-3">Saved as coach-provided. What the sources say is kept separately.</p>
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" onClick={onCancel} disabled={pending}>
          Cancel
        </Button>
        <Button type="submit" loading={pending}>
          {stint ? "Save stint" : "Add stint"}
        </Button>
      </div>
    </form>
  );
}
