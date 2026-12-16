import { Suspense } from "react";
import { Network } from "lucide-react";
import { ContextLine } from "@/components/data/ContextLine";
import { InferredFootnote } from "@/components/data/InferredYear";
import { networkHref } from "@/components/tree/network/url";
import { Avatar } from "@/components/ui/Avatar";
import { Card, CardFooter, CardHeader } from "@/components/ui/Card";
import { Chip } from "@/components/ui/Chip";
import { Disclosure } from "@/components/ui/Disclosure";
import { Icon } from "@/components/ui/Icon";
import { SkeletonRegion, SkeletonRows } from "@/components/ui/Skeleton";
import { TextLink } from "@/components/ui/TextLink";
import { getWayIn } from "@/lib/queries/connections";
import { getDemoAccounts } from "@/lib/queries/shell";
import type { Session } from "@/lib/session";
import { CONNECTIONS_NOTE, DEGREE_SHORT, DEGREE_TITLE, anyInferredHop, askLine, throughWords } from "./copy";
import { DemoInvite } from "./DemoInvite";
import { DirectHop, PathRoute } from "./PathRoute";
import type { Degree, WayInTarget } from "./types";
import Link from "next/link";

const SHOWN = 3;

type WayInCardProps = {
  org: { id: string; slug: string; shortName: string };
  session: Session;
  /** Words for where the card sits ("staff" on a program page, "this job's staff" on a job page). */
  context?: "program" | "job";
};

/**
 * "Your way in" (rail card on program and job pages): for the program's current staff, the best routes
 * from the viewer, up to three steps, each hop saying where and when the two were on the same staff.
 * Grouped by the staff member reached, nearest and most senior first. Says plainly when there is no
 * route. Visitors get an invitation to try the coach demo; athletic directors and the program's own
 * staff see nothing (the card is about getting in).
 */
export function WayInCard(props: WayInCardProps) {
  const { session } = props;
  if (session?.user.kind === "employer") return null;
  if (session && !session.person) return null;
  if (session?.person?.currentOrgId === props.org.id) return null;
  return (
    <Suspense fallback={<WayInSkeleton />}>
      <WayInBody {...props} />
    </Suspense>
  );
}

function WayInSkeleton() {
  return (
    <Card padding="rail" aria-labelledby="wayin-title">
      <CardHeader id="wayin-title" size="rail" title="Your way in" />
      <SkeletonRegion label="Loading your way in">
        <SkeletonRows rows={2} avatar={32} />
      </SkeletonRegion>
    </Card>
  );
}

async function WayInBody({ org, session, context = "program" }: WayInCardProps) {
  const staffWords = context === "job" ? `the ${org.shortName} staff` : `${org.shortName}'s staff`;
  if (!session?.person) {
    const accounts = await getDemoAccounts().catch(() => []);
    const coach = accounts.find((a) => a.role === "coach") ?? null;
    return (
      <Card padding="rail" aria-labelledby="wayin-title">
        <CardHeader id="wayin-title" size="rail" title="Your way in" />
        <p className="text-small text-fg-2">See who could introduce you to {staffWords}, and where and when each of you worked together.</p>
        <DemoInvite coach={coach} className="mt-3" />
      </Card>
    );
  }
  const viewer = session.person;
  const way = await getWayIn(viewer.id, org.id, { routesPerTarget: 2 });
  const reached = way.byDegree[1] + way.byDegree[2] + way.byDegree[3];
  const shown = way.targets.slice(0, SHOWN);
  const rest = way.targets.slice(SHOWN);
  const inferred = anyInferredHop(shown.flatMap((t) => t.routes.slice(0, 1)));

  return (
    <Card padding="rail" aria-labelledby="wayin-title">
      <CardHeader
        id="wayin-title"
        size="rail"
        title="Your way in"
        meta={way.staffCount ? `${reached} of ${way.staffCount} staff` : undefined}
        subtitle={`Who can introduce you to ${staffWords}`}
      />
      {way.staffCount === 0 ? (
        <Empty title={`${org.shortName}'s staff isn't listed yet.`} line="Ways in show up once the staff page has been read." />
      ) : reached === 0 ? (
        <Empty
          title={`No one on ${staffWords} is within three steps of you.`}
          line={`Nobody you've shared a staff with, or anyone they have, is on it now. Links grow as more staffs are read.`}
        />
      ) : (
        <>
          <DegreeCounts byDegree={way.byDegree} />
          <ul className="mt-1 divide-y divide-divider">
            {shown.map((t) => (
              <TargetRow key={t.person.id} target={t} viewerId={viewer.id} />
            ))}
          </ul>
          {rest.length > 0 && (
            <Disclosure summary={`${rest.length} more on the staff you can reach`} className="mt-2" contentClassName="pt-2">
              <ul className="space-y-2">
                {rest.map((t) => (
                  <li key={t.person.id} className="flex items-start gap-2">
                    <Avatar name={t.person.name} tintKey={t.person.slug} size={24} className="mt-0.5" />
                    <span className="min-w-0 flex-1">
                      <Link href={`/in/${t.person.slug}`} className="target-24 text-small font-semibold text-fg-1 underline-offset-2 hover:underline">
                        {t.person.name}
                      </Link>{" "}
                      <DegreeChip degree={t.degree} />
                      <span className="block text-caption text-fg-3">
                        {throughWords(t.routes[0]) ? capitalize(throughWords(t.routes[0])) : "You've shared a staff"}
                      </span>
                    </span>
                  </li>
                ))}
              </ul>
            </Disclosure>
          )}
        </>
      )}
      <CardFooter className="space-y-2">
        {reached > 0 && (
          <TextLink href={networkHref(viewer.slug, { path: `school:${org.slug}` })} arrow target24 className="text-small">
            See the routes in your network
          </TextLink>
        )}
        {inferred && <InferredFootnote />}
        <p className="text-caption text-fg-3">{CONNECTIONS_NOTE}</p>
      </CardFooter>
    </Card>
  );
}

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

function Empty({ title, line }: { title: string; line: string }) {
  return (
    <div className="flex flex-col items-start gap-1 py-2">
      <Icon icon={Network} size={20} className="mb-1 text-fg-3" />
      <p className="text-body font-medium text-fg-1">{title}</p>
      <p className="text-small text-fg-2">{line}</p>
    </div>
  );
}

export function DegreeChip({ degree }: { degree: Degree }) {
  return (
    <Chip kind="outline" title={DEGREE_TITLE[degree]} className="align-[2px]">
      {DEGREE_SHORT[degree]}
    </Chip>
  );
}

/** Three columns: how many on the staff are 1st, 2nd and 3rd degree (the StatBand pattern, rail size). */
function DegreeCounts({ byDegree }: { byDegree: Record<Degree, number> }) {
  const cols: Degree[] = [1, 2, 3];
  return (
    <dl className="grid grid-cols-3 divide-x divide-divider border-y border-divider py-2">
      {cols.map((d) => (
        <div key={d} className="flex flex-col-reverse px-3 first:pl-0" title={DEGREE_TITLE[d]}>
          <dt className="text-caption text-fg-2">{DEGREE_SHORT[d]} degree</dt>
          <dd className="num text-stat-sm text-fg-1">{byDegree[d]}</dd>
        </div>
      ))}
    </dl>
  );
}

function TargetRow({ target: t, viewerId }: { target: WayInTarget; viewerId: string }) {
  const best = t.routes[0];
  const ask = askLine(best);
  const alt = t.routes[1] && t.routes[1].people[1]?.id !== best.people[1]?.id ? t.routes[1] : null;
  return (
    <li className="py-3 last:pb-1">
      <div className="flex items-start gap-3">
        <Avatar name={t.person.name} tintKey={t.person.slug} size={32} />
        <div className="min-w-0 flex-1">
          <p className="flex flex-wrap items-center gap-x-1.5">
            <Link href={`/in/${t.person.slug}`} className="target-24 text-small font-semibold text-fg-1 underline-offset-2 hover:underline">
              {t.person.name}
            </Link>
            <DegreeChip degree={t.degree} />
          </p>
          {t.person.title && <p className="truncate text-caption text-fg-3">{t.person.title}</p>}
        </div>
      </div>
      {t.degree === 1 ? (
        <DirectHop route={best} viewerId={viewerId} className="mt-1 pl-11" />
      ) : (
        <PathRoute route={best} viewerId={viewerId} hideLast className="mt-2 ml-1" />
      )}
      {ask && (
        <ContextLine icon={Network} className="mt-1 ml-1">
          {ask}
          {alt ? `, or ${alt.people[1].firstName}` : ""}
        </ContextLine>
      )}
    </li>
  );
}
