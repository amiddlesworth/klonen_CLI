"use client";
import { useState, useTransition, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Textarea } from "@/components/ui/Textarea";
import { useToast } from "@/components/ui/Toast";
import { saveIntro } from "@/lib/actions/profileEdits";

type IntroFormProps = {
  initial: { about: string; headline: string };
  /** "at Pacific (OR)": what follows the headline in the header. */
  programSuffix: string | null;
  /**
   * What the header shows when the field is empty, worked out as the profile does: the staff directory's
   * title, or (when the coach rewrote the current role's title in Experience) that title; null for none.
   */
  fallback: { title: string | null; from: "directory" | "experience" | null };
  /** The profile shows a quote from the staff bio until an About is written. */
  hasBioQuote: boolean;
};

const ABOUT_MAX = 2600;

/** Edit profile · Headline and About: one form, Save (the page's one primary) and Cancel, both off until something changes. */
export function IntroForm({ initial, programSuffix, fallback, hasBioQuote }: IntroFormProps) {
  const router = useRouter();
  const toast = useToast();
  const [draft, setDraft] = useState(initial);
  const [saved, setSaved] = useState(initial);
  const [error, setError] = useState<{ field: "about" | "headline" | "form"; message: string } | null>(null);
  const [pending, start] = useTransition();
  const dirty = draft.about !== saved.about || draft.headline !== saved.headline;
  const emptyHelp =
    fallback.from === "directory"
      ? "Leave it empty to use the staff directory's title."
      : fallback.from === "experience"
        ? "Leave it empty to use your current role's title from Experience."
        : "Leave it empty to show no title.";
  const shown = draft.headline.trim() || fallback.title;

  function submit(e: FormEvent) {
    e.preventDefault();
    start(async () => {
      const res = await saveIntro(draft);
      if (!res.ok) {
        setError({ field: res.field === "about" || res.field === "headline" ? res.field : "form", message: res.error });
        return;
      }
      setSaved(draft);
      setError(null);
      toast.show("Profile saved");
      router.refresh();
    });
  }

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-4">
      <Input
        id="edit-headline"
        label="Headline"
        value={draft.headline}
        maxLength={120}
        placeholder={fallback.title ?? "Your title"}
        onChange={(e) => {
          setDraft((d) => ({ ...d, headline: e.target.value }));
          setError(null);
        }}
        error={error?.field === "headline" ? error.message : undefined}
        help={programSuffix && shown ? `Shown in your header as “${shown} ${programSuffix}”. ${emptyHelp}` : emptyHelp}
      />
      <Textarea
        id="about"
        label="About"
        rows={6}
        value={draft.about}
        maxLength={ABOUT_MAX}
        onChange={(e) => {
          setDraft((d) => ({ ...d, about: e.target.value }));
          setError(null);
        }}
        error={error?.field === "about" ? error.message : undefined}
        help={
          <>
            {hasBioQuote ? "Replaces the quote from your staff bio; empty it to show the quote again. " : ""}
            <span className="num">
              {draft.about.length.toLocaleString("en-US")} / {ABOUT_MAX.toLocaleString("en-US")}
            </span>
          </>
        }
      />
      {error?.field === "form" && (
        <p role="alert" className="text-caption text-danger">
          {error.message}
        </p>
      )}
      <div className="flex flex-wrap items-center justify-end gap-2">
        {(draft.about || draft.headline) && (
          // Back to the sources in one step: both fields empty, then Save.
          <Button
            type="button"
            variant="ghost"
            icon={RotateCcw}
            className="mr-auto"
            disabled={pending}
            onClick={() => {
              setDraft({ about: "", headline: "" });
              setError(null);
            }}
          >
            Use the sources
          </Button>
        )}
        <Button
          type="button"
          disabled={!dirty || pending}
          onClick={() => {
            setDraft(saved);
            setError(null);
          }}
        >
          Cancel
        </Button>
        <Button type="submit" variant="primary" disabled={!dirty} loading={pending}>
          Save
        </Button>
      </div>
    </form>
  );
}
