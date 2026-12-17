"use client";
import { useId, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { CircleAlert, ImageUp } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Icon } from "@/components/ui/Icon";
import { SchoolLogo } from "@/components/ui/SchoolLogo";
import { useToast } from "@/components/ui/Toast";
import { removeProgramLogo, uploadProgramLogo } from "@/lib/actions/programLogo";

type LogoUploadButtonProps = {
  orgId: string;
  shortName: string;
  name: string;
  /** The logo the header shows now (this browser's demo upload, an upload, the school-site or Commons logo, or none). */
  logoUrl: string | null;
  logoTile: string | null;
  /** An uploaded logo is showing (Remove is offered). */
  hasUpload: boolean;
  /** Demo account: the upload is seen only in this browser. */
  demo: boolean;
  className?: string;
};

const MAX_BYTES = 1_000_000;
const ACCEPT = ".png,.svg,.webp,image/png,image/svg+xml,image/webp";

/**
 * The program page's Logo action for the program's own account (the athletic director): upload a PNG,
 * SVG or WebP up to 1 MB, which replaces the logo on the program (lib/actions/programLogo.ts), or remove
 * an uploaded one. From a demo account the change is shown only in this browser.
 */
export function LogoUploadButton({ orgId, shortName, name, logoUrl, logoTile, hasUpload, demo, className }: LogoUploadButtonProps) {
  const [open, setOpen] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const input = useRef<HTMLInputElement>(null);
  const router = useRouter();
  const toast = useToast();
  const inputId = useId();
  const helpId = useId();

  function clearChoice() {
    if (preview) URL.revokeObjectURL(preview);
    setFile(null);
    setPreview(null);
    setError(null);
  }

  function reset() {
    clearChoice();
    if (input.current) input.current.value = "";
  }

  function choose(f: File | null) {
    clearChoice();
    if (!f) return;
    if (f.size > MAX_BYTES) {
      setError("That file is over 1 MB. Use a smaller PNG, SVG or WebP.");
      return;
    }
    if (!/\.(png|svg|webp)$/i.test(f.name) && !["image/png", "image/svg+xml", "image/webp"].includes(f.type)) {
      setError("Use a PNG, SVG or WebP file.");
      return;
    }
    setFile(f);
    setPreview(URL.createObjectURL(f));
  }

  function upload() {
    if (!file) {
      setError("Choose an image file.");
      return;
    }
    const form = new FormData();
    form.set("orgId", orgId);
    form.set("file", file);
    startTransition(async () => {
      const r = await uploadProgramLogo(form).catch(() => ({ ok: false as const, error: "We couldn't save that. Try again." }));
      if (!r.ok) {
        setError(r.error);
        return;
      }
      reset();
      setOpen(false);
      toast.show(r.scoped ? `Logo updated for ${shortName}. Demo: only this browser sees it.` : `Logo updated for ${shortName}.`);
      router.refresh();
    });
  }

  function remove() {
    startTransition(async () => {
      const r = await removeProgramLogo(orgId).catch(() => ({ ok: false as const, error: "We couldn't remove it. Try again." }));
      if (!r.ok) {
        setError(r.error);
        return;
      }
      reset();
      setOpen(false);
      toast.show(`Removed the uploaded logo for ${shortName}.`);
      router.refresh();
    });
  }

  return (
    <>
      <Button variant="secondary" icon={ImageUp} phone="large" onClick={() => setOpen(true)} aria-haspopup="dialog" className={className}>
        Logo
      </Button>
      <Dialog
        open={open}
        onOpenChange={(v) => {
          if (pending) return;
          if (!v) reset();
          setOpen(v);
        }}
        title={`${shortName} logo`}
        description={
          demo
            ? "Upload your program's logo. It replaces the logo on your program page. Demo: only this browser sees the change."
            : "Upload your program's logo. It replaces the logo everywhere your program appears."
        }
        footer={(dismiss) => (
          <>
            {hasUpload && (
              <Button variant="ghost" onClick={remove} disabled={pending} className="mr-auto max-md:order-last">
                Remove uploaded logo
              </Button>
            )}
            <Button variant="secondary" onClick={dismiss} disabled={pending}>
              Cancel
            </Button>
            <Button variant="primary" onClick={upload} loading={pending} disabled={!file}>
              Upload
            </Button>
          </>
        )}
      >
        <div className="flex items-center gap-4">
          <SchoolLogo logo={preview ?? logoUrl} tile={preview ? "light" : logoTile} shortName={shortName} name={name} size={56} />
          <div className="min-w-0 flex-1">
            <label htmlFor={inputId} className="text-small font-semibold text-fg-1">
              {preview ? "New logo" : "Choose a file"}
            </label>
            <input
              ref={input}
              id={inputId}
              type="file"
              accept={ACCEPT}
              aria-describedby={helpId}
              onChange={(e) => choose(e.currentTarget.files?.[0] ?? null)}
              className="mt-1 block w-full text-small text-fg-2 file:mr-3 file:min-h-9 file:rounded-md file:border file:border-border file:bg-surface file:px-3 file:text-small file:font-semibold file:text-fg-1 hover:file:bg-surface-2"
            />
          </div>
        </div>
        <p id={helpId} className="mt-3 text-small text-fg-2">
          PNG, SVG or WebP, up to 1 MB. A square mark on a transparent background works best. SVGs are cleaned (scripts and links removed) and images are resized to 256 px.
        </p>
        {error && (
          <p role="alert" className="mt-3 flex items-start gap-2 text-small text-fg-1">
            <Icon icon={CircleAlert} size={16} className="mt-0.5 text-danger" />
            <span>{error}</span>
          </p>
        )}
      </Dialog>
    </>
  );
}
