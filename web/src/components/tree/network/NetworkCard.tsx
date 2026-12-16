import { Network } from "lucide-react";
import { CONNECTIONS_NOTE } from "@/components/connections/copy";
import { DemoInvite } from "@/components/connections/DemoInvite";
import { InferredKey } from "@/components/data/InferredYear";
import { Card, CardHeader } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { TextLink } from "@/components/ui/TextLink";
import { cn } from "@/lib/cn";
import type { DemoAccount } from "@/lib/queries/shell";
import { NetworkExplorer } from "./NetworkExplorer";
import { NetworkFilters } from "./NetworkFilters";
import type { NetworkData } from "./types";
import { networkHref } from "./url";

const DEGREE = { 1: "1st", 2: "2nd", 3: "3rd" } as const;

type NetworkCardProps = {
  data: NetworkData;
  center: { slug: string; name: string; firstName: string };
  /** The signed-in coach (null for visitors and athletic directors). */
  viewer: { slug: string; name: string } | null;
  /** Visitors: the coach demo account, for the invitation. */
  signedOut: boolean;
  coachDemo: DemoAccount | null;
  className?: string;
};

/**
 * The network view of the tree page: degree rings around the coach (1st, 2nd and 3rd degree), with era
 * and school filters, and, in the signed-in coach's own network, path mode. Visitors see the network
 * without "you" routes and an invitation to try the demo; a coach looking at someone else's network
 * gets a line saying how far away they are and a link to their own route.
 */
export function NetworkCard({ data, center, viewer, signedOut, coachDemo, className }: NetworkCardProps) {
  const people = data.totals[0] + data.totals[1] + data.totals[2];
  const filtered = data.options.from !== null || data.options.to !== null || data.options.school !== null;
  const empty = data.nodes.length <= 1;
  const filters = <NetworkFilters slug={center.slug} options={data.options} schools={data.schools} seasons={data.seasons} />;
  const school = data.options.school ? data.schools.find((s) => s.slug === data.options.school)?.short : null;
  return (
    <Card padding="main" aria-labelledby="network-title" className={className}>
      <CardHeader
        id="network-title"
        title={data.centerIsViewer ? "Your network" : `${center.firstName}'s network`}
        meta={`${people.toLocaleString("en-US")} ${people === 1 ? "person" : "people"} within three steps`}
      />

      {signedOut && (
        <div className="mb-4 flex flex-col gap-3 rounded-sm bg-surface-2 p-3 md:flex-row md:items-center md:justify-between">
          <p className="text-small text-fg-2">
            <span className="font-medium text-fg-1">Find your way in.</span> Signed in, the network shows your route to any coach or school: who could introduce
            you, and where and when each pair worked together.
          </p>
          <DemoInvite coach={coachDemo} className="shrink-0" />
        </div>
      )}
      {viewer && !data.centerIsViewer && (
        <p className="mb-4 rounded-sm bg-surface-2 p-3 text-small text-fg-2">
          {data.viewerDegree ? (
            <>
              You&apos;re {DEGREE[data.viewerDegree]} degree from {center.firstName}.{" "}
              <TextLink
                href={networkHref(viewer.slug, {
                  path: `coach:${center.slug}`,
                })}
                arrow
                className="inline-flex"
              >
                See your route
              </TextLink>
            </>
          ) : (
            <>
              {center.name} isn&apos;t within three steps of you yet.{" "}
              <TextLink href={networkHref(viewer.slug)} arrow className="inline-flex">
                Your network
              </TextLink>
            </>
          )}
        </p>
      )}
      {data.pathMissing && (
        <p role="status" className="mb-4 rounded-sm bg-surface-2 p-3 text-small text-fg-2">
          No one at {data.pathMissing} is within three steps of you
          {filtered ? " with these filters" : ""}, so there is no route to draw.
        </p>
      )}

      <div>
        {empty ? (
          <>
            <div className="flex flex-wrap items-end gap-x-2 gap-y-3">{filters}</div>
            <EmptyState
              icon={Network}
              title={filtered ? "No links with these filters." : "No links yet."}
              description={
                filtered
                  ? `${center.firstName} shared no staff ${school ? `at ${school} ` : ""}${data.options.from || data.options.to ? "in those seasons " : ""}with anyone on the network. Clear a filter to see more.`
                  : `${center.firstName} hasn't shared a staff with anyone on the network yet.`
              }
              spacing="lg"
            />
          </>
        ) : (
          <NetworkExplorer data={data} viewerSlug={viewer?.slug ?? null} filters={filters} />
        )}
      </div>

      <div className={cn("mt-4 border-t border-divider pt-3")}>
        <ul className="flex flex-wrap items-center gap-x-5 gap-y-2 text-caption text-fg-2" aria-label="Legend">
          <li className="inline-flex items-center gap-1.5">
            <svg width="16" height="16" aria-hidden="true" className="shrink-0">
              <circle cx="8" cy="8" r="7" fill="none" strokeDasharray="2 3" className="stroke-border-strong" />
            </svg>
            Rings: 1st, 2nd and 3rd degree
          </li>
          <li className="inline-flex items-center gap-1.5">
            <svg width="24" height="12" aria-hidden="true" className="shrink-0">
              <path d="M1 6h22" strokeWidth={2.25} className="stroke-fg-1" />
            </svg>
            Route in focus, labeled with program and seasons
          </li>
          {data.viewerId && (
            <li className="inline-flex items-center gap-1.5">
              <span aria-hidden="true" className="size-3.5 rounded-full border-2 border-accent" />
              You
            </li>
          )}
          <li className="num">+12 · people reached through that coach</li>
          {data.anyInferred && (
            <li>
              <InferredKey />
            </li>
          )}
        </ul>
        <p className="mt-2 text-caption text-fg-3">{CONNECTIONS_NOTE}</p>
      </div>
    </Card>
  );
}
