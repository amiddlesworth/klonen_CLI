"use client";
import { useRouter } from "next/navigation";
import { useTransition, type ChangeEvent } from "react";
import { ChevronDown } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { TextLink } from "@/components/ui/TextLink";
import { cn } from "@/lib/cn";
import type { NetOrg } from "./types";
import { networkHref, type NetworkOptions } from "./url";

const SELECT = "h-8 w-full min-w-0 appearance-none rounded-sm border border-control bg-surface pr-8 pl-2.5 text-small text-fg-1 max-md:h-11 max-md:text-[16px]";

function Field({ id, label, children, className }: { id: string; label: string; children: React.ReactNode; className?: string }) {
  return (
    <div className={cn("flex min-w-0 flex-col gap-1", className)}>
      <label htmlFor={id} className="text-caption font-medium text-fg-2">
        {label}
      </label>
      <span className="relative flex">
        {children}
        <Icon icon={ChevronDown} size={14} className="pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 text-fg-2" />
      </span>
    </div>
  );
}

/**
 * Era and school filters for the network (a GET form, so it works without script; with script a change
 * applies at once). Seasons keep links whose shared seasons overlap the range; a school keeps links formed
 * on that program's staff.
 */
export function NetworkFilters({
  slug,
  options,
  schools,
  seasons,
}: {
  slug: string;
  options: NetworkOptions;
  schools: NetOrg[];
  seasons: { min: number; max: number };
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const years: number[] = [];
  for (let y = seasons.max; y >= seasons.min; y--) years.push(y);
  const any = options.from !== null || options.to !== null || options.school !== null;

  const onChange = (e: ChangeEvent<HTMLSelectElement>) => {
    const form = e.currentTarget.form;
    if (!form) return;
    const fd = new FormData(form);
    const val = (k: string) => {
      const v = fd.get(k);
      return typeof v === "string" && v ? v : null;
    };
    const href = networkHref(slug, {
      from: val("from") ? Number(val("from")) : null,
      to: val("to") ? Number(val("to")) : null,
      school: val("school"),
      path: options.path,
    });
    start(() => router.replace(href, { scroll: false }));
  };

  return (
    <form method="get" action={`/in/${slug}/tree`} aria-label="Filter the network" aria-busy={pending || undefined} className="contents">
      <input type="hidden" name="view" value="network" />
      {options.path && <input type="hidden" name="path" value={options.path} />}
      <Field id="net-from" label="Seasons from" className="w-28 max-md:w-[calc(50%-4px)]">
        <select id="net-from" name="from" defaultValue={options.from ?? ""} onChange={onChange} className={SELECT}>
          <option value="">Any</option>
          {years.map((y) => (
            <option key={y} value={y}>
              {y}
            </option>
          ))}
        </select>
      </Field>
      <Field id="net-to" label="to" className="w-28 max-md:w-[calc(50%-4px)]">
        <select id="net-to" name="to" defaultValue={options.to ?? ""} onChange={onChange} className={SELECT}>
          <option value="">Any</option>
          {years.map((y) => (
            <option key={y} value={y}>
              {y}
            </option>
          ))}
        </select>
      </Field>
      <Field id="net-school" label="Links formed at" className="w-56 max-md:w-full">
        <select id="net-school" name="school" defaultValue={options.school ?? ""} onChange={onChange} className={SELECT}>
          <option value="">Any school</option>
          {schools.map((o) => (
            <option key={o.slug} value={o.slug}>
              {o.short}
            </option>
          ))}
        </select>
      </Field>
      <noscript>
        <Button type="submit" size="sm">
          Apply
        </Button>
      </noscript>
      {any && (
        <TextLink href={networkHref(slug, { path: options.path })} target24 className="mb-1.5 text-small max-md:mb-2.5">
          Clear filters
        </TextLink>
      )}
    </form>
  );
}
