import type { ReactNode } from "react";
import Link from "next/link";
import { Network } from "lucide-react";
import { LevelBadge } from "@/components/data/Badges";
import { DEGREE_SHORT, DEGREE_TITLE } from "@/components/connections/copy";
import { Chip, SampleChip } from "@/components/ui/Chip";
import { Icon } from "@/components/ui/Icon";
import { SchoolLogo } from "@/components/ui/SchoolLogo";
import { TextLink } from "@/components/ui/TextLink";
import { cn } from "@/lib/cn";
import { conferenceShort } from "@/lib/format";
import type { RecommendedOpening, WayLine } from "@/lib/queries/recommend";
import type { Reason } from "@/lib/recommend/score";
import { closesLabel, jobPlace, postedTitle, programName } from "../labels";
import { HiringLine } from "../HiringManager";
import { PlaceLine } from "../PlaceLine";

/** "Defense · same position group (DBs)": one fact per chip; chips wrap inside long text on phones. */
export function ReasonChips({ reasons, max, className }: { reasons: Reason[]; max?: number; className?: string }) {
  const shown = max ? reasons.slice(0, max) : reasons;
  return (
    <ul aria-label="Why it fits" className={cn("flex flex-wrap gap-1.5", className)}>
      {shown.map((r, i) => (
        <li key={i} className="min-w-0">
          <Chip
            kind={r.tone === "plus" ? "neutral" : "outline"}
            className={cn("h-auto min-h-5 whitespace-normal py-0.5 leading-4", r.tone === "plus" ? "text-fg-1" : "text-fg-2")}
          >
            {r.text}
          </Chip>
        </li>
      ))}
    </ul>
  );
}

/** "Way in: Brant McAdams, head coach · 2nd degree · through Ian Falconer": the best route to the staff, from real tree links. */
export function WayInLine({ way, jobId, className }: { way: WayLine | null; jobId: number | null; className?: string }) {
  if (!way) return null;
  let body: ReactNode;
  if (way.lead) {
    const role = way.lead.headCoach ? "head coach" : null;
    body = (
      <>
        <Link href={`/in/${way.lead.slug}`} className="target-24 font-medium text-fg-1 underline-offset-2 hover:underline">
          {way.lead.name}
        </Link>
        {role ? `, ${role}` : ""}
        {" · "}
        <abbr title={DEGREE_TITLE[way.lead.degree]} className="no-underline">
          {DEGREE_SHORT[way.lead.degree]} degree
        </abbr>
        {way.lead.through ? ` · ${way.lead.through}` : ""}
      </>
    );
  } else if (way.tie) {
    body = way.tie === "played" ? "played here, no one on the current staff within three steps" : "coached here before, no one on the current staff within three steps";
  } else {
    body = way.staffCount === 0 ? "this program's staff page hasn't been read yet" : "no one on this staff within three steps";
  }
  return (
    <p className={cn("flex items-start gap-1.5 text-small text-fg-2", className)}>
      <Icon icon={Network} size={14} className="mt-[3px] shrink-0 text-fg-3" />
      <span className="min-w-0">
        <span className="font-medium text-fg-1">Way in:</span> {body}
        {jobId && way.reached > 0 && (
          <>
            {" "}
            <TextLink href={`/jobs/${jobId}#wayin-title`} target24 className="text-small whitespace-nowrap">
              See routes
            </TextLink>
          </>
        )}
      </span>
    </p>
  );
}

type RecCardProps = {
  item: RecommendedOpening;
  headingLevel?: "h3" | "h4";
  /** The feed card: fewer reasons, no way-in sentence (the job page has it). */
  compact?: boolean;
  className?: string;
};

/**
 * One recommended opening: the job's facts (logo, title, program, place, level, closing date), the
 * reasons it fits as chips, a link to the official posting and the way in. A sample posting (demo
 * preview only) is labelled Sample, names a made-up program and links nowhere.
 */
export function RecCard({ item, headingLevel = "h3", compact, className }: RecCardProps) {
  const H = headingLevel;
  const { rec } = item;
  const sample = item.sample;
  const job = item.job;
  const org = item.sample
    ? { shortName: item.job.org.shortName, name: item.job.org.name, level: item.job.org.level, logoUrl: null, logoTile: null, conferenceAbbr: null, conference: null, city: null, state: item.job.org.state }
    : item.job.org;
  const place = item.sample ? null : jobPlace(item.job);
  const conf = conferenceShort(org.conferenceAbbr);
  const parts = [org.shortName, ...(place ? [place] : []), ...(conf ? [conf] : []), ...(job.employmentType ? [job.employmentType] : [])];
  const closes = !item.sample && item.job.closesAt ? item.job.closesAt : null;
  const href = item.sample ? null : `/jobs/${item.job.id}`;
  const label = `${job.title} at ${org.shortName}`;

  return (
    <article aria-label={sample ? `Sample posting: ${label}` : label} className={cn("@container relative p-4", className)}>
      <div className="grid grid-cols-[40px_minmax(0,1fr)] items-start gap-x-3">
        <SchoolLogo logo={org.logoUrl} tile={org.logoTile} shortName={org.shortName} name={org.name} size={40} />
        <div className="min-w-0">
          <H className="text-subtitle font-semibold leading-5 text-fg-1">
            {href ? (
              <Link href={href} className="target-24 underline-offset-2 hover:underline">
                {job.title}
              </Link>
            ) : (
              job.title
            )}
          </H>
          <p className="mt-0.5 text-small text-fg-2">
            <PlaceLine parts={parts} />
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            {sample && <SampleChip label="Sample" />}
            {rec.good && (
              <Chip kind="outline" className="text-fg-1" title="Same side of the ball and position group as the record (or a head coaching job), a strong score, and no more than one level down">
                Good fit
              </Chip>
            )}
            <LevelBadge level={org.level} />
            {closes && (
              <span className="text-caption text-fg-3">
                <time dateTime={closes.toISOString().slice(0, 10)} title={postedTitle(closes)}>
                  {closesLabel(closes)}
                </time>
              </span>
            )}
          </div>
          <ReasonChips reasons={rec.reasons} max={compact ? 3 : undefined} className="mt-2.5" />
          {!sample && <HiringLine team={item.hiring} />}
          {!compact && !sample && <WayInLine way={item.way} jobId={item.job.id} className="mt-2.5" />}
          <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-small">
            {item.sample ? (
              <span className="text-caption text-fg-3">Sample posting for the demo: a made-up program, not a real opening.</span>
            ) : (
              <>
                {item.job.sourceUrl && (
                  <TextLink href={item.job.sourceUrl} external target24 aria-label={`Official posting for ${label} on the ${programName(org)} careers site (opens in a new tab)`}>
                    Official posting
                  </TextLink>
                )}
                {!compact && (
                  <TextLink href={href!} target24 arrow>
                    Job details
                  </TextLink>
                )}
              </>
            )}
          </div>
        </div>
      </div>
    </article>
  );
}
