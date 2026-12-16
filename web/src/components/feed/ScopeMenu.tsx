"use client";
import { useRouter } from "next/navigation";
import { ChevronDown } from "lucide-react";
import { buttonClasses } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { Menu } from "@/components/ui/Menu";
import { MenuDivider, MenuGroup, MenuRadioItem } from "@/components/ui/MenuItems";
import { cn } from "@/lib/cn";

export type ScopeOption = { key: string; label: string; href: string; checked: boolean; disabled?: boolean; description?: string; title?: string };

export type ScopeMenuProps = {
  /** What the feed shows now: "Division III", "NWC", "All levels". */
  label: string;
  /** "All levels" then the six college levels in the fixed order; levels with no programs yet are disabled. */
  levels: ScopeOption[];
  /** Conferences of the chosen level (or the viewer's level), viewer's conference first. */
  conferences: ScopeOption[];
  /** "Conferences in Division III". */
  conferencesLabel: string;
};

/**
 * "Showing Division III ▾" (§8.5 FeedToolbar): a ghost menu trigger, the same words at every width
 * (the toolbar places one copy beside the segments and one under them on phone). The menu picks the
 * scope: every college level, one level, or one conference of a level; the default is the viewer's
 * own level. Choosing navigates (the scope lives in the URL); on phone the menu is a sheet.
 */
export function ScopeMenu({ label, levels, conferences, conferencesLabel, className }: ScopeMenuProps & { className?: string }) {
  const router = useRouter();
  const item = (o: ScopeOption) => (
    <MenuRadioItem key={o.key} checked={o.checked} disabled={o.disabled} description={o.description} title={o.title} onClick={() => router.push(o.href, { scroll: false })}>
      {o.label}
    </MenuRadioItem>
  );
  return (
    <Menu
      trigger={
        <>
          Showing <b className="font-medium text-fg-1">{label}</b>
          <Icon icon={ChevronDown} size={14} />
        </>
      }
      triggerLabel={`Showing ${label}. Change scope`}
      label="Feed scope"
      triggerClassName={cn(buttonClasses({ variant: "ghost", phone: "large" }), "inline-flex gap-1 pl-2.5 pr-2 font-normal", className)}
      panelClassName="md:max-h-[min(70vh,560px)]"
      sheetOnPhone
      focusChecked
      minWidth={260}
    >
      <MenuGroup label="Level">{levels.map(item)}</MenuGroup>
      {conferences.length > 0 && (
        <>
          <MenuDivider />
          <MenuGroup label={conferencesLabel}>{conferences.map(item)}</MenuGroup>
        </>
      )}
    </Menu>
  );
}
