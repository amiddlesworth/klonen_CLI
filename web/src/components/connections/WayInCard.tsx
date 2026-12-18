import { Suspense } from "react";
import { Building2, GraduationCap, Network } from "lucide-react";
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
import { RangeText } from "@/components/tree/TreeRange";
import { STAFF_NOT_READ } from "@/components/program/ProgramRail";
import { getWayIn } from "@/lib/queries/connections";
import { getDemoAccounts } from "@/lib/queries/shell";
import type { Session } from "@/lib/session";
import { CONNECTIONS_NOTE, DEGREE_SHORT, DEGREE_TITLE, anyInferredHop, askLine, throughWords } from "./copy";
import { DemoInvite } from "./DemoInvite";
import { DirectHop, PathRoute } from "./PathRoute";
import type { Degree, FormerTarget, WayInTarget, WayInTie } from "./types";
import Link from "next/link";

const SHOWN = 3;

type WayInCardProps = {
  org: { id: string; slug: string; shortName: string };
  session: Session;
  /** Visitors (signed out) get an invitation to try the coach demo, unless the page already shows one. */
  visitorPrompt?: boolean;
};

/**
 * "Your way in" (rail card on program and job pages): for the program's current staff, the best routes
 * from the viewer, up to three steps, each hop saying where and when the two were on the same staff.
 * Grouped by the staff member reached, nearest and most senior first. The viewer's own ties to the program
 * (played or coached there) lead, apart from staff overlaps. When no one on the current staff can be
 * reached (or the staff isn't listed), the people who coached there before, marked as such: they can
 * vouch for the viewer there. Says plainly when there is no route. Visitors get an invitation to try the coach demo; athletic directors and the program's own
 * staff see nothing (the card is about getting in).
 */
export function WayInCard(props: WayInCardProps) {
  const { session } = props;
  if (!session && props.visitorPrompt === false) return null;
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

async function WayInBody({ org, session }: WayInCardProps) {
  const staffWords = `the ${org.shortName} staff`;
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
  // Same arguments as getHiringPaths (lib/queries/hiring.ts), so the two share one request-cached result.
  const way = await getWayIn(viewer.id, org.id);
  const reached = way.byDegree[1] + way.byDegree[2] + way.byDegree[3];
  const shown = way.targets.slice(0, SHOWN);
  const rest = way.targets.slice(SHOWN);
  const formerShown = way.former.slice(0, SHOWN);
  const formerRest = way.former.slice(SHOWN);
  const inferred =
    anyInferredHop([...shown, ...formerShown].flatMap((t) => t.routes.slice(0, 1))) ||
    way.ties.some((t) => t.years.parts.some((p) => p.inferred)) ||
    formerShown.some((t) => t.there.parts.some((p) => p.inferred));
  const routeTo = reached > 0 ? `school:${org.slug}` : way.former[0] ? `coach:${way.former[0].person.slug}` : null;

  return (
    <Card padding="rail" aria-labelledby="wayin-title">
      <CardHeader
        id="wayin-title"
        size="rail"
        title="Your way in"
        subtitle={reached > 0 ? `You can reach ${reached} of ${way.staffCount} on ${staffWords}` : `Who can introduce you at ${org.shortName}`}
      />
      {way.ties.length > 0 && (
        <ul aria-label={`Your ties to ${org.shortName}`} className="mb-2 space-y-0.5">
          {way.ties.map((t) => (
            <TieLine key={t.kind} tie={t} org={org.shortName} />
          ))}
        </ul>
      )}
      {reached > 0 ? (
        <>
          <DegreeCounts byDegree={way.byDegree} />
          <ul className="mt-1 divide-y divide-divider">
            {shown.map((t) => (
              <TargetRow key={t.person.id} target={t} viewerId={viewer.id} />
            ))}
          </ul>
          {rest.length > 0 && (
            <Disclosure summary={`${rest.length} more on the staff you can reach`} className="mt-2" contentClassName="pt-2">
              <CompactList targets={rest} />
            </Disclosure>
          )}
        </>
      ) : (
        <>
          <Empty
            title={way.staffCount === 0 ? `${STAFF_NOT_READ}.` : `No one on ${staffWords} is within three steps of you.`}
            line={
              way.former.length
                ? `These coaches worked at ${org.shortName} before and are not on the staff now. They could tell you about the program and its people; a route to someone on the staff is stronger.`
                : way.formerCount > 0
                  ? `${way.formerCount === 1 ? "1 coach has" : `${way.formerCount} coaches have`} coached at ${org.shortName} before; none is within three steps of you.`
                  : way.staffCount === 0
                    ? `No one who coached at ${org.shortName} before is linked to you yet.`
                  : `Nobody you've shared a staff with, or anyone they have, is on it now. Links grow as more staffs are added.`
            }
          />
          {way.elsewhere.length > 0 && (
            <section aria-labelledby="wayin-elsewhere">
              <p id="wayin-elsewhere" className="border-t border-divider pt-2 text-caption font-medium text-fg-2">
                Staffs you can reach now
              </p>
              <ul className="mt-1 space-y-1">
                {way.elsewhere.map((e) => (
                  <li key={e.slug} className="text-small">
                    <TextLink href={`/programs/${e.slug}`} target24 className="text-small font-medium">
                      {e.shortName}
                    </TextLink>
                    <span className="text-fg-3">
                      {" "}
                      · <span className="num">{e.reached}</span> on the staff within reach, nearest {DEGREE_SHORT[e.nearest]} degree
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {way.former.length > 0 && (
            <section aria-labelledby="wayin-former">
              <p id="wayin-former" className="border-t border-divider pt-2 text-caption font-medium text-fg-2">
                Coached at {org.shortName} before
                <span className="font-normal text-fg-3">
                  {" "}
                  · you can reach <span className="num">{way.formerReached}</span> of <span className="num">{way.formerCount}</span>
                </span>
              </p>
              <ul className="divide-y divide-divider">
                {formerShown.map((t) => (
                  <TargetRow key={t.person.id} target={t} viewerId={viewer.id} />
                ))}
              </ul>
              {formerRest.length > 0 && (
                <Disclosure summary={`${formerRest.length} more who coached there`} className="mt-2" contentClassName="pt-2">
                  <CompactList targets={formerRest} />
                </Disclosure>
              )}
            </section>
          )}
        </>
      )}
      <CardFooter className="space-y-2">
        {routeTo && (
          <TextLink href={networkHref(viewer.slug, { path: routeTo })} arrow target24 className="text-small">
            See the routes in your network
          </TextLink>
        )}
        {inferred && <InferredFootnote />}
        <p className="text-caption text-fg-3">{CONNECTIONS_NOTE}</p>
      </CardFooter>
    </Card>
  );
}

/** "You played at George Fox 2014", "You coached at Springfield 2012–2013": the viewer's own tie, apart from staff links. */
export function TieLine({ tie, org }: { tie: WayInTie; org: string }) {
  return (
    <li>
      <ContextLine icon={tie.kind === "played" ? GraduationCap : Building2} className="text-small text-fg-1">
        <span className="font-medium">
          You {tie.kind === "played" ? "played" : "coached"} at {org}
        </span>{" "}
        <RangeText view={tie.years} className="text-small font-normal text-fg-2" />
      </ContextLine>
    </li>
  );
}

function CompactList({ targets }: { targets: (WayInTarget | FormerTarget)[] }) {
  return (
    <ul className="space-y-2">
      {targets.map((t) => (
        <li key={t.person.id} className="flex items-start gap-2">
          <Avatar name={t.person.name} tintKey={t.person.slug} size={24} className="mt-0.5" />
          <span className="min-w-0 flex-1">
            <Link href={`/in/${t.person.slug}`} className="target-24 text-small font-semibold text-fg-1 underline-offset-2 hover:underline">
              {t.person.name}
            </Link>{" "}
            <DegreeChip degree={t.degree} />
            {"there" in t && (
              <span className="block text-caption text-fg-3">
                On the staff there <RangeText view={t.there} className="font-normal text-fg-3" />
              </span>
            )}
            <span className="block text-caption text-fg-3">
              {throughWords(t.routes[0]) ? capitalize(throughWords(t.routes[0])) : "You've shared a staff"}
            </span>
          </span>
        </li>
      ))}
    </ul>
  );
}

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

function Empty({ title, line }: { title: string; line: string }) {
  return (
    <div className="flex flex-col items-start gap-1 pt-1 pb-2">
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

export function TargetRow({ target: t, viewerId }: { target: WayInTarget | FormerTarget; viewerId: string }) {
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
          {"there" in t ? (
            <>
              <p className="text-caption text-fg-2">
                On the staff there <RangeText view={t.there} className="font-normal text-fg-2" />
              </p>
              {t.person.title && t.person.title !== t.person.name && (
                <p className="truncate text-caption text-fg-3">
                  Now {t.person.title}
                  {t.person.org ? ` · ${t.person.org.shortName}` : ""}
                </p>
              )}
            </>
          ) : (
            t.person.title && <p className="truncate text-caption text-fg-3">{t.person.title}</p>
          )}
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
