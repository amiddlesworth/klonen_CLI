"use client";

import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/cn";
import { OrgMark, ORG_MARK_SIZE, type OrgMarkProps, type OrgMarkSize } from "./OrgMark";

/** Inner padding so a logo never touches the tile's rounded edge. */
const PAD: Record<OrgMarkSize, string> = {
  24: "p-[2px]",
  32: "p-[3px]",
  40: "p-1",
  48: "p-[5px]",
  56: "p-1.5",
};

export type LogoTile = "light" | "dark";

export type SchoolLogoProps = OrgMarkProps & {
  /** /logos/<org-id>.svg|webp or /api/program-logo/<id> from the organizations table; null or missing shows the initials. */
  logo?: string | null;
  /** "dark" for white logos drawn for a dark header (data/logos.json `tile`). */
  tile?: string | null;
  /** Above-the-fold marks (program and job headers) load eagerly; everything else is lazy. */
  eager?: boolean;
};

/**
 * A program's logo (from its official athletics site, pipeline/logos.py; a freely licensed Wikimedia
 * Commons file, pipeline/logos_commons.py, credited on /credits; or the program account's own upload) on a fixed
 * square neutral tile, object-fit contain; the OrgMark initials when there is no logo or the
 * image fails to load. The box is the same size as the OrgMark, so swapping never shifts layout.
 */
export function SchoolLogo({ logo, tile, eager, ...mark }: SchoolLogoProps) {
  // The logo that failed to load (not a flag: a new logo, e.g. after an upload, gets its own try).
  const [failed, setFailed] = useState<string | null>(null);
  const img = useRef<HTMLImageElement>(null);
  // An image that failed before hydration never fires onError on the client.
  useEffect(() => {
    const el = img.current;
    if (el && logo && el.complete && el.naturalWidth === 0 && el.getAttribute("src") === logo) setFailed(logo);
  }, [logo]);

  if (!logo || failed === logo) return <OrgMark {...mark} />;
  const size = mark.size ?? 40;
  const label = `${mark.name ?? mark.shortName} logo`;
  return (
    <span
      className={cn(
        "inline-grid shrink-0 select-none place-items-center overflow-hidden shadow-[inset_0_0_0_1px_var(--border)]",
        ORG_MARK_SIZE[size],
        tile === "dark" ? "bg-logo-tile-dark" : "bg-logo-tile",
        PAD[size],
        mark.className,
      )}
    >
      {/* eslint-disable-next-line @next/next/no-img-element -- small static files in /public, sized box; SVGs stay vector */}
      <img
        ref={img}
        src={logo}
        alt={label}
        width={size}
        height={size}
        loading={eager ? "eager" : "lazy"}
        decoding="async"
        draggable={false}
        onError={() => setFailed(logo)}
        className="size-full object-contain"
      />
    </span>
  );
}
