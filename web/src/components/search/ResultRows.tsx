import Link from "next/link";
import { ProgramBadges, DemoLabel } from "@/components/data/Badges";
import { PersonRow } from "@/components/data/PersonRow";
import { PersonRowAction } from "@/components/data/PersonRowAction";
import { keepParen } from "@/components/data/TitleOrg";
import { AddToPipelineButton } from "@/components/employer/AddToPipelineButton";
import { SchoolLogo } from "@/components/ui/SchoolLogo";
import type { PersonResult, ProgramResult, TreeContext } from "@/lib/queries/searchx";
import { FollowButton } from "./FollowButton";
import { plural, stateName } from "./params";
import { TreeContextLine } from "./TreeContextLine";

/**
 * Person result (§8.7): avatar 48, name 15/600, "{Title} at {Program}" 13 --fg-2, division and
 * conference chips, one ContextLine of tree context, Connect icon button, and "Add to pipeline" under
 * the text for the athletic director (AddToPipelineButton renders nothing for anyone else). The title
 * is printed as published at every width (§6.3, rule 11) and wraps; the program never breaks.
 * Chips (audit X17): the Unclaimed chip lives in the profile header only, not on every row (every
 * seeded profile is unclaimed, so it said nothing here); a Demo chip sits inline after the name.
 */
export function PersonResultRow({
  person: p,
  context,
  conferenceNames,
  isViewer,
  mentorNamed,
  orgNamed,
}: {
  person: PersonResult;
  context?: TreeContext;
  conferenceNames: Record<string, string>;
  isViewer: boolean;
  /** The page heading names the "Worked under" coach, so context lines use the first name. */
  mentorNamed?: boolean;
  /** The page heading names the "Worked at" program, so context lines leave it out. */
  orgNamed?: boolean;
}) {
  const program = p.org ? (
    p.org.inRegistry ? (
      // 24px target outside a sentence (§8.1 Link, rule 7): padding-block 4px over the 16px line box.
      <Link href={`/programs/${p.org.slug}`} className="-my-1 whitespace-nowrap py-1 font-medium text-fg-1 underline-offset-2 hover:underline">
        {keepParen(p.org.shortName)}
      </Link>
    ) : (
      <span className="whitespace-nowrap font-medium text-fg-1">{keepParen(p.org.shortName)}</span>
    )
  ) : null;
  const title =
    p.currentTitle && program ? (
      <>
        {p.currentTitle} at {program}
      </>
    ) : (
      (p.currentTitle ?? program)
    );
  return (
    <li className="p-4 [&_a.target-24]:text-subtitle">
      <PersonRow
        name={p.fullName}
        href={`/in/${p.slug}`}
        tintKey={p.slug}
        avatarSize={48}
        title={title}
        truncate={false}
        chips={
          <>
            {p.isDemo && <DemoLabel />}
            {isViewer && <span className="text-caption text-fg-3">You</span>}
          </>
        }
        context={
          <>
            {p.org && (p.org.level || p.org.conference) && (
              <ProgramBadges level={p.org.level} conferenceAbbr={p.org.conference} conference={p.org.conference ? conferenceNames[p.org.conference] : null} className="mt-1.5" />
            )}
            <TreeContextLine ctx={context} firstName={p.firstName} mentorNamed={mentorNamed} orgNamed={orgNamed} />
          </>
        }
        action={isViewer ? undefined : <PersonRowAction person={p} size="md" />}
        footer={isViewer ? undefined : <AddToPipelineButton personId={p.id} name={p.fullName} size="sm" phone="large" />}
      />
    </li>
  );
}

/**
 * Program result (§8.7): OrgMark 48, name 15/600, "{Nickname} · {State}", chips,
 * "12 staff · 3 alumni coaches" 12 --fg-3, Follow icon button.
 */
export function ProgramResultRow({ program: o, conferenceNames }: { program: ProgramResult; conferenceNames: Record<string, string> }) {
  const place = o.city && o.state ? `${o.city}, ${o.state}` : o.state ? stateName(o.state) : null;
  const sub = [o.nickname, place].filter(Boolean).join(" · ");
  return (
    <li className="flex min-w-0 items-start gap-3 p-4">
      <SchoolLogo logo={o.logoUrl} tile={o.logoTile} shortName={o.shortName} name={o.name} size={48} />
      <div className="min-w-0 flex-1">
        <Link href={`/programs/${o.slug}`} className="target-24 block truncate text-subtitle font-semibold text-fg-1 underline-offset-2 hover:underline">
          {o.name}
        </Link>
        {sub && <p className="truncate text-small text-fg-2">{sub}</p>}
        <ProgramBadges level={o.level} conferenceAbbr={o.conference} conference={o.conference ? conferenceNames[o.conference] : null} className="mt-1.5" />
        {/* The same words as the program page: "Staff not listed yet" when its staff page hasn't been read. */}
        <p className="mt-1 text-caption text-fg-3">
          {o.staff > 0 ? <span className="num">{o.staff.toLocaleString("en-US")} staff</span> : "Staff not listed yet"} ·{" "}
          {o.alumni > 0 ? <span className="num">{plural(o.alumni, "coach alum", "alumni coaches")}</span> : "no alumni coaches yet"}
        </p>
      </div>
      <FollowButton name={o.shortName} />
    </li>
  );
}
