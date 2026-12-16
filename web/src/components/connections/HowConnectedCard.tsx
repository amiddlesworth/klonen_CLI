import Link from "next/link";
import { Suspense } from "react";
import { Network } from "lucide-react";
import { ContextLine } from "@/components/data/ContextLine";
import { InferredFootnote } from "@/components/data/InferredYear";
import { networkHref } from "@/components/tree/network/url";
import { Avatar } from "@/components/ui/Avatar";
import { Card, CardFooter, CardHeader } from "@/components/ui/Card";
import { Icon } from "@/components/ui/Icon";
import { SkeletonRegion, SkeletonRows } from "@/components/ui/Skeleton";
import { TextLink } from "@/components/ui/TextLink";
import { getHowConnected, getStaffReferences } from "@/lib/queries/connections";
import type { Session } from "@/lib/session";
import { CONNECTIONS_NOTE, DEGREE_SHORT, anyInferredHop, askLine } from "./copy";
import { HopLine, PathRoute } from "./PathRoute";
import type { RouteView } from "./types";

type HowConnectedProps = {
  person: {
    id: string;
    slug: string;
    fullName: string;
    firstName: string;
    isDemo: boolean;
  };
  session: Session;
};

/**
 * "How you're connected" (profile, right under the header): for a signed-in coach looking at another
 * coach, the degree, the people both have shared a staff with (where and when on each side), and for a
 * 3rd-degree coach the strongest full routes. Says plainly when there is no route within three steps.
 * Hidden for visitors, the coach's own profile and fictional demo candidates. An athletic director gets
 * the same data the other way round: who on their staff has worked with this coach, where and when.
 */
export function HowConnectedCard({ person, session }: HowConnectedProps) {
  if (session?.user.kind === "employer") {
    if (!session.org || person.isDemo) return null;
    return (
      <Suspense
        fallback={
          <Card padding="main" aria-labelledby="references-title">
            <CardHeader id="references-title" title={`Your staff and ${person.firstName}`} />
            <SkeletonRegion label="Loading who on your staff has worked with this coach">
              <SkeletonRows rows={2} avatar={32} />
            </SkeletonRegion>
          </Card>
        }
      >
        <StaffReferencesBody person={person} org={{ id: session.org.id, shortName: session.org.shortName }} />
      </Suspense>
    );
  }
  const viewer = session?.person;
  if (!viewer || session?.user.kind !== "coach" || viewer.id === person.id || person.isDemo) return null;
  return (
    <Suspense
      fallback={
        <Card padding="main" aria-labelledby="connected-title">
          <CardHeader id="connected-title" title="How you're connected" />
          <SkeletonRegion label="Loading how you're connected">
            <SkeletonRows rows={2} avatar={32} />
          </SkeletonRegion>
        </Card>
      }
    >
      <HowConnectedBody person={person} viewer={{ id: viewer.id, slug: viewer.slug }} />
    </Suspense>
  );
}

async function HowConnectedBody({ person, viewer }: { person: HowConnectedProps["person"]; viewer: { id: string; slug: string } }) {
  const how = await getHowConnected(viewer.id, person.id);
  const first = person.firstName;
  const direct = how.degree === 1 ? how.routes[0] : null;
  const inferred = anyInferredHop([...how.routes, ...how.mutuals]);
  const meta = how.degree ? `${DEGREE_SHORT[how.degree]} degree` : undefined;

  return (
    <Card padding="main" aria-labelledby="connected-title">
      <CardHeader id="connected-title" title="How you're connected" meta={meta} />
      {!how.degree ? (
        <div className="flex items-start gap-3">
          <Icon icon={Network} size={20} className="mt-0.5 text-fg-3" />
          <div>
            <p className="text-body font-medium text-fg-1">No connection within three steps.</p>
            <p className="text-small text-fg-2">No chain of up to three shared staffs links you to {first} yet: not someone you&apos;ve worked with, someone they have, or someone one step beyond.</p>
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          {direct && (
            <section aria-label={`Where you worked with ${first}`}>
              <p className="text-small font-medium text-fg-1">You&apos;ve worked with {first}</p>
              <HopLine hop={direct.hops[0]} a={direct.people[0]} b={direct.people[1]} viewerId={viewer.id} lead="At" className="mt-0.5" />
            </section>
          )}
          {how.degree === 3 && (
            <section aria-label="Shortest routes">
              <p className="text-small font-medium text-fg-1">Two people between you</p>
              <ul className="mt-2 grid gap-4 md:grid-cols-2">
                {how.routes.map((r) => (
                  <li key={r.people.map((p) => p.id).join("-")}>
                    <PathRoute route={r} viewerId={viewer.id} detail />
                    {askLine(r) && (
                      <ContextLine icon={Network} className="mt-1">
                        {askLine(r)}
                      </ContextLine>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          )}
          {how.mutualCount > 0 && (
            <section aria-labelledby="mutual-title">
              <p id="mutual-title" className="text-small font-medium text-fg-1">
                {how.mutualCount === 1 ? "1 mutual connection" : `${how.mutualCount} mutual connections`}
                <span className="font-normal text-fg-3"> · shared a staff with you and with {first}</span>
              </p>
              <ul className="mt-1 divide-y divide-divider">
                {how.mutuals.map((m) => (
                  <MutualRow key={m.people[1].id} route={m} viewerId={viewer.id} targetFirst={first} />
                ))}
              </ul>
              {how.mutualCount > how.mutuals.length && (
                <p className="mt-1 text-caption text-fg-3">
                  The {how.mutuals.length} strongest of {how.mutualCount}, by length and recency of the overlap.
                </p>
              )}
            </section>
          )}
        </div>
      )}
      <CardFooter className="space-y-1">
        {how.degree && (
          <TextLink href={networkHref(viewer.slug, { path: `coach:${person.slug}` })} arrow target24 className="text-small">
            See the route in your network
          </TextLink>
        )}
        {inferred && <InferredFootnote />}
        <p className="text-caption text-fg-3">{CONNECTIONS_NOTE}</p>
      </CardFooter>
    </Card>
  );
}

/**
 * For an athletic director: who on their staff shared a staff with the candidate (or coached them as a
 * player), where and when; then who on the staff is one person away, through whom. A reference check
 * starts here. Says nothing when the candidate is on the director's own staff.
 */
async function StaffReferencesBody({ person, org }: { person: HowConnectedProps["person"]; org: { id: string; shortName: string } }) {
  const refs = await getStaffReferences(org.id, person.id);
  if (refs.candidateOnStaff) return null;
  const first = person.firstName;
  const inferred = anyInferredHop([...refs.direct, ...refs.second]);
  const none = !refs.direct.length && !refs.second.length;
  return (
    <Card padding="main" aria-labelledby="references-title">
      <CardHeader
        id="references-title"
        title={`Your staff and ${first}`}
        meta={refs.direct.length ? `${refs.direct.length} worked with ${first}` : undefined}
        subtitle={`Who on the ${org.shortName} staff has worked with ${first}, where and when`}
      />
      {refs.staffCount === 0 ? (
        <p className="text-small text-fg-2">Your staff isn&apos;t listed yet, so there&apos;s no one to check against.</p>
      ) : none ? (
        <div className="flex items-start gap-3">
          <Icon icon={Network} size={20} className="mt-0.5 text-fg-3" />
          <div>
            <p className="text-body font-medium text-fg-1">No one on your staff has worked with {first}.</p>
            <p className="text-small text-fg-2">Nobody on it has shared a staff with {first}, or with anyone who has.</p>
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          {refs.direct.length > 0 && (
            <ul aria-label={`Your staff who worked with ${first}`} className="divide-y divide-divider">
              {refs.direct.map((r) => {
                const [staffer, cand] = r.people;
                return (
                  <li key={staffer.id} className="flex items-start gap-3 py-2.5 first:pt-0">
                    <Avatar name={staffer.name} tintKey={staffer.slug} size={32} />
                    <div className="min-w-0 flex-1">
                      <Link href={`/in/${staffer.slug}`} className="target-24 text-small font-semibold text-fg-1 underline-offset-2 hover:underline">
                        {staffer.name}
                      </Link>
                      {staffer.title && <p className="truncate text-caption text-fg-3">{staffer.title}</p>}
                      <HopLine hop={r.hops[0]} a={staffer} b={cand} viewerId={null} lead={`With ${first} at`} className="mt-1" />
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
          {refs.second.length > 0 && (
            <section aria-labelledby="references-second">
              <p id="references-second" className="text-small font-medium text-fg-1">
                One person between
                <span className="font-normal text-fg-3">
                  {" "}
                  · <span className="num">{refs.secondCount}</span> on your staff
                  {refs.secondCount > refs.second.length ? `, the ${refs.second.length} strongest shown` : ""}
                </span>
              </p>
              <ul className="mt-2 grid gap-4 md:grid-cols-2">
                {refs.second.map((r) => (
                  <li key={r.people.map((p) => p.id).join("-")}>
                    <PathRoute route={r} viewerId={null} detail />
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      )}
      <CardFooter className="space-y-1">
        {inferred && <InferredFootnote />}
        <p className="text-caption text-fg-3">{CONNECTIONS_NOTE}</p>
      </CardFooter>
    </Card>
  );
}

/** A mutual connection: the person, then where and when they overlapped with you and with the coach. */
function MutualRow({ route, viewerId, targetFirst }: { route: RouteView; viewerId: string; targetFirst: string }) {
  const [you, mid, target] = route.people;
  const ask = askLine(route);
  return (
    <li className="flex items-start gap-3 py-2.5">
      <Avatar name={mid.name} tintKey={mid.slug} size={32} />
      <div className="min-w-0 flex-1">
        <Link href={`/in/${mid.slug}`} className="target-24 text-small font-semibold text-fg-1 underline-offset-2 hover:underline">
          {mid.name}
        </Link>
        {mid.title && (
          <p className="truncate text-caption text-fg-3">
            {mid.title}
            {mid.org ? ` · ${mid.org.shortName}` : ""}
          </p>
        )}
        <HopLine hop={route.hops[0]} a={you} b={mid} viewerId={viewerId} lead="With you at" className="mt-1" />
        <HopLine hop={route.hops[1]} a={mid} b={target} viewerId={viewerId} lead={`With ${targetFirst} at`} />
        {ask && <span className="sr-only">{ask}</span>}
      </div>
    </li>
  );
}
