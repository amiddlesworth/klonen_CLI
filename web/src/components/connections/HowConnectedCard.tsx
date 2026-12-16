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
import { getHowConnected } from "@/lib/queries/connections";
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
 * Hidden for visitors, athletic directors, the coach's own profile and fictional demo candidates.
 */
export function HowConnectedCard({ person, session }: HowConnectedProps) {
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
            <p className="text-small text-fg-2">Nobody you&apos;ve shared a staff with, or anyone they have, has shared a staff with {first} yet.</p>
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
