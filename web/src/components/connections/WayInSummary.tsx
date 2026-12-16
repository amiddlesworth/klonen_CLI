import { Suspense, type ReactNode } from "react";
import { Network } from "lucide-react";
import { Card } from "@/components/ui/Card";
import { Icon } from "@/components/ui/Icon";
import { TextLink } from "@/components/ui/TextLink";
import { RangeText } from "@/components/tree/TreeRange";
import { STAFF_NOT_READ } from "@/components/program/ProgramRail";
import { getWayIn } from "@/lib/queries/connections";
import type { Session } from "@/lib/session";
import { cn } from "@/lib/cn";
import { DEGREE_SHORT } from "./copy";

/**
 * "Your way in" in one line, for phones and narrow windows, where the rail (and the full card) sits after
 * the whole staff list: "You can reach 20 of 20 · Head coach Brant McAdams, 2nd degree · See routes".
 * The link jumps to the full card. The same viewers as WayInCard (coaches not on this staff).
 */
export function WayInSummary({ org, session, className }: { org: { id: string; slug: string; shortName: string }; session: Session; className?: string }) {
  const viewer = session?.person;
  if (!viewer || session?.user.kind !== "coach" || viewer.currentOrgId === org.id) return null;
  return (
    <Suspense fallback={null}>
      <SummaryBody org={org} viewerId={viewer.id} className={className} />
    </Suspense>
  );
}

async function SummaryBody({ org, viewerId, className }: { org: { id: string; shortName: string }; viewerId: string; className?: string }) {
  const way = await getWayIn(viewerId, org.id);
  const reached = way.byDegree[1] + way.byDegree[2] + way.byDegree[3];
  const lead = way.targets[0];
  const pieces: ReactNode[] = [];
  for (const t of way.ties)
    pieces.push(
      <>
        You {t.kind === "played" ? "played" : "coached"} here <RangeText view={t.years} className="text-small font-normal" />
      </>,
    );
  if (reached > 0) {
    pieces.push(
      <>
        You can reach <span className="num">{reached}</span> of <span className="num">{way.staffCount}</span> on the staff
      </>,
    );
    if (lead)
      pieces.push(
        <>
          {lead.person.roleGroup === "head_coach" ? "Head coach" : lead.person.firstName} {DEGREE_SHORT[lead.degree]} degree
        </>,
      );
  } else {
    pieces.push(way.staffCount === 0 ? STAFF_NOT_READ : "No one on the staff within three steps");
    if (way.former.length)
      pieces.push(
        <>
          <span className="num">{way.formerReached}</span> who coached here before can vouch for you
        </>,
      );
  }
  const linkWords = reached > 0 ? "See routes" : way.former.length ? "See who" : "Details";
  return (
    <Card padding="rail" aria-labelledby="wayin-summary-title" className={cn("py-3", className)}>
      <p className="flex flex-wrap items-baseline gap-x-1.5 gap-y-1 text-small text-fg-2">
        <Icon icon={Network} size={14} className="self-center text-fg-2" />
        <span id="wayin-summary-title" className="font-semibold text-fg-1">
          Your way in
        </span>
        {pieces.map((p, i) => (
          <span key={i} className="whitespace-nowrap">
            {p}
            <span className="text-fg-3"> ·</span>
          </span>
        ))}
        <TextLink href="#wayin-title" arrow target24 className="text-small">
          {linkWords}
        </TextLink>
      </p>
    </Card>
  );
}
