import Link from "next/link";
import { Network } from "lucide-react";
import { ContextLine } from "@/components/data/ContextLine";
import { InferredFootnote } from "@/components/data/InferredYear";
import { networkHref } from "@/components/tree/network/url";
import { Avatar } from "@/components/ui/Avatar";
import { Card, CardFooter, CardHeader } from "@/components/ui/Card";
import { Chip } from "@/components/ui/Chip";
import { Disclosure } from "@/components/ui/Disclosure";
import { TextLink } from "@/components/ui/TextLink";
import { HIRING_ROLE_LABEL } from "@/lib/hiring";
import type { HiringPaths, IntroTarget, KnownPerson } from "@/lib/queries/hiring";
import { getDemoAccounts } from "@/lib/queries/shell";
import { CONNECTIONS_NOTE, anyInferredHop, askLine, pathHeading, stepsWords, throughWords } from "./copy";
import { DemoInvite } from "./DemoInvite";
import { DirectHop, PathRoute } from "./PathRoute";
import type { RouteView } from "./types";
import { DegreeChip, TargetRow, TieLine } from "./WayInCard";

const KNOWN_SHOWN = 5;
const NEAREST_SHOWN = 3;

/** Why these people: one plain sentence for a job (by its kind) or a program page (no job). */
export function hiringRuleWords(context: "job" | "program", roleGroup: string | null | undefined): string {
  if (context === "program") return "The head coach hires the staff. The athletic director hires the head coach and approves staff hires.";
  return roleGroup === "head_coach"
    ? "The athletic director hires the head coach."
    : "The head coach hires the staff; the athletic director approves the hire.";
}

type Props = {
  data: HiringPaths;
  org: { slug: string; shortName: string };
  /** The signed-in coach (null: a visitor, who gets the demo invitation). */
  viewer: { id: string; slug: string } | null;
  context: "job" | "program";
  roleGroup: string | null;
};

/**
 * "Your way to the hiring manager" (job and program pages, main column): who hires (lib/hiring.ts), the
 * best introduction paths to them, up to three steps, each step saying where and when the two worked
 * together (real overlaps only: tree edges, playing for a head coach, and athletics department overlaps
 * with the AD), strongest first; the people at the school the viewer already shares a staff with; and,
 * when the hiring manager is out of reach, a plain "no path" with the nearest people the viewer can reach
 * there. Visitors see who hires and an invitation to try the coach demo.
 */
export async function HiringPathsCard({ data, org, viewer, context, roleGroup }: Props) {
  const id = "hiring-paths-title";
  const team = [data.manager, ...data.also].filter((p): p is IntroTarget => !!p);
  const header = (
    <CardHeader id={id} title="Your way to the hiring manager" subtitle={hiringRuleWords(context, roleGroup)} />
  );

  if (!viewer) {
    const accounts = await getDemoAccounts().catch(() => []);
    const coach = accounts.find((a) => a.role === "coach") ?? null;
    return (
      <Card padding="main" aria-labelledby={id}>
        {header}
        {team.length > 0 ? (
          <ul className="space-y-3">
            {team.map((p) => (
              <li key={p.person.id}>
                <PersonHead p={p} as="p" lead={p === data.manager && team.length > 1} />
              </li>
            ))}
          </ul>
        ) : (
          <NotOnRecord context={context} roleGroup={roleGroup} shortName={org.shortName} />
        )}
        <p className="mt-3 text-small text-fg-2">
          Coaches see who could introduce them{data.manager ? ` to ${data.manager.person.name}` : ""}, and where and when each pair worked together.
        </p>
        <DemoInvite coach={coach} className="mt-3" />
      </Card>
    );
  }

  const way = data.wayIn;
  const reachable = (way?.targets ?? []).filter((t) => !team.some((p) => p.person.id === t.person.id) && t.degree > 1).slice(0, NEAREST_SHOWN);
  const former = reachable.length ? [] : (way?.former ?? []).slice(0, NEAREST_SHOWN);
  const managerOut = !!data.manager && !data.manager.paths.length;
  const shownRoutes: RouteView[] = [
    ...team.flatMap((p) => [...p.paths, ...(p.nearest ? [p.nearest] : [])]),
    ...data.known.slice(0, KNOWN_SHOWN).map((k) => k.route),
    ...reachable.map((t) => t.routes[0]),
    ...former.map((t) => t.routes[0]),
    ...data.nearest.map((n) => n.route),
  ];
  const inferred =
    anyInferredHop(shownRoutes) || (way?.ties ?? []).some((t) => t.years.parts.some((p) => p.inferred)) || former.some((t) => t.there.parts.some((p) => p.inferred));
  const pathTarget = data.manager?.paths.length ? `coach:${data.manager.person.slug}` : `school:${org.slug}`;

  return (
    <Card padding="main" aria-labelledby={id}>
      {header}
      {way && way.ties.length > 0 && (
        <ul aria-label={`Your ties to ${org.shortName}`} className="mb-3 space-y-0.5">
          {way.ties.map((t) => (
            <TieLine key={t.kind} tie={t} org={org.shortName} />
          ))}
        </ul>
      )}

      {data.manager ? (
        <section aria-labelledby="hiring-paths-manager">
          <PersonHead p={data.manager} id="hiring-paths-manager" as="h3" lead={data.also.length > 0} />
          <Routes p={data.manager} viewerId={viewer.id} />
        </section>
      ) : (
        <NotOnRecord context={context} roleGroup={roleGroup} shortName={org.shortName} />
      )}

      {data.also.length > 0 && (
        <section aria-labelledby="hiring-paths-also" className="mt-4 border-t border-divider pt-3">
          <h3 id="hiring-paths-also" className="text-small font-semibold text-fg-1">
            Also involved
          </h3>
          <ul className="mt-2 space-y-4">
            {data.also.map((p) => (
              <li key={p.person.id}>
                <PersonHead p={p} as="p" />
                <Routes p={p} viewerId={viewer.id} />
              </li>
            ))}
          </ul>
        </section>
      )}

      <section aria-labelledby="hiring-paths-known" className="mt-4 border-t border-divider pt-3">
        <h3 id="hiring-paths-known" className="text-small font-semibold text-fg-1">
          People you know at {org.shortName}
        </h3>
        {data.known.length ? (
          <>
            <KnownList known={data.known.slice(0, KNOWN_SHOWN)} viewerId={viewer.id} />
            {data.known.length > KNOWN_SHOWN && (
              <Disclosure summary={`${data.known.length - KNOWN_SHOWN} more you've worked with there`} className="mt-2" contentClassName="pt-2">
                <KnownList known={data.known.slice(KNOWN_SHOWN)} viewerId={viewer.id} />
              </Disclosure>
            )}
          </>
        ) : (
          <p className="mt-1 text-small text-fg-2">
            {team.some((p) => p.degree === 1)
              ? `No one else on the ${org.shortName} staff or in its athletics office has shared a staff with you.`
              : `No one on the ${org.shortName} staff or in its athletics office has shared a staff with you.`}
          </p>
        )}
      </section>

      {managerOut && (reachable.length > 0 || former.length > 0 || data.nearest.length > 0) && (
        <section aria-labelledby="hiring-paths-nearest" className="mt-4 border-t border-divider pt-3">
          <h3 id="hiring-paths-nearest" className="text-small font-semibold text-fg-1">
            {reachable.length
              ? `Nearest you can reach on the ${org.shortName} staff`
              : former.length
                ? `On the ${org.shortName} staff before, within three steps of you`
                : `Nearest at ${org.shortName}, beyond three steps`}
          </h3>
          <p className="mt-0.5 text-caption text-fg-3">
            {reachable.length
              ? "They are not the hiring manager, but they work there now."
              : former.length
                ? "Not on the staff now. They could tell you about the program and its people."
                : "No one there is within three steps of you. These are the shortest routes in the data."}
          </p>
          {reachable.length > 0 || former.length > 0 ? (
            <ul className="mt-1 divide-y divide-divider">
              {(reachable.length ? reachable : former).map((t) => (
                <TargetRow key={t.person.id} target={t} viewerId={viewer.id} />
              ))}
            </ul>
          ) : (
            <ul className="mt-2 space-y-3">
              {data.nearest.map((n) => (
                <li key={n.person.id}>
                  <PersonHead p={{ person: n.person, role: null, title: n.person.title, degree: null }} as="p" size={24} label={n.label} />
                  <div className="pl-9">
                    <Far route={n.route} viewerId={viewer.id} name={n.person.name} />
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      <CardFooter className="space-y-2">
        <div className="flex flex-wrap gap-x-4 gap-y-1">
          <TextLink href={networkHref(viewer.slug, { path: pathTarget })} arrow target24 className="text-small">
            See the routes in your network
          </TextLink>
          {context === "job" && (
            <TextLink href={`/programs/${org.slug}`} arrow target24 className="text-small">
              Everyone at {org.shortName}
            </TextLink>
          )}
        </div>
        {inferred && <InferredFootnote />}
        <p className="text-caption text-fg-3">{CONNECTIONS_NOTE}</p>
      </CardFooter>
    </Card>
  );
}

function NotOnRecord({ context, roleGroup, shortName }: { context: "job" | "program"; roleGroup: string | null; shortName: string }) {
  return (
    <p className="text-small text-fg-2">
      {context === "job" && roleGroup === "head_coach"
        ? `${shortName}'s athletic director is not on record yet: the school's staff directory was not readable to us.`
        : `${shortName}'s head coach and athletic director are not on record yet.`}
    </p>
  );
}

type HeadPerson = Pick<IntroTarget, "person" | "title" | "degree"> & { role: IntroTarget["role"] | null };

/** Avatar, name (linked), role, degree and title. The hiring manager's line is the section's h3. */
function PersonHead({
  p,
  as: Tag,
  id,
  lead,
  size = 32,
  label,
}: {
  p: HeadPerson;
  as: "h3" | "p";
  id?: string;
  /** Mark the hiring manager when others are listed too. */
  lead?: boolean;
  size?: 32 | 24;
  /** A role label for people who aren't hiring (an athletics administrator). */
  label?: string | null;
}) {
  const role = p.role ? HIRING_ROLE_LABEL[p.role] : label;
  return (
    <div className="flex items-start gap-3">
      <Avatar name={p.person.name} tintKey={p.person.slug} size={size} />
      <div className="min-w-0 flex-1">
        {lead && <p className="text-caption font-medium text-fg-2">Hiring manager</p>}
        <Tag id={id} className="flex flex-wrap items-center gap-x-1.5 text-small font-semibold">
          <Link href={`/in/${p.person.slug}`} className="target-24 text-fg-1 underline-offset-2 hover:underline">
            {p.person.name}
          </Link>
          {role && <Chip>{role}</Chip>}
          {p.degree && <DegreeChip degree={p.degree} />}
        </Tag>
        {p.title && <p className="text-caption text-fg-3">{p.title}</p>}
      </div>
    </div>
  );
}

/**
 * The introduction paths to one person, strongest first ("Direct, no introduction needed", "2 steps, through
 * Ian Falconer", ...), each a ledger of who, where and when. Out of reach: says so, then the shortest route.
 */
function Routes({ p, viewerId }: { p: IntroTarget; viewerId: string }) {
  if (p.person.id === viewerId) return <p className="mt-1 pl-11 text-small text-fg-2">That&apos;s you.</p>;
  if (!p.paths.length) {
    return (
      <div className="mt-1 pl-11">
        <p className="text-small text-fg-2">No path to {p.person.name} within three steps of you.</p>
        {p.nearest ? <Far route={p.nearest} viewerId={viewerId} name={p.person.name} /> : <p className="text-caption text-fg-3">No route in the data within six steps.</p>}
      </div>
    );
  }
  const many = p.paths.length > 1;
  return (
    <ol aria-label={`Introduction paths to ${p.person.name}, strongest first`} className="mt-2 space-y-3 pl-11 max-sm:pl-0">
      {p.paths.map((r, i) => {
        const ask = askLine(r);
        return (
          <li key={r.people.map((x) => x.id).join(">")}>
            <p className="text-caption font-medium text-fg-2">
              {many && <span className="num text-fg-3">{i + 1}. </span>}
              {pathHeading(r)}
            </p>
            {r.hops.length === 1 ? (
              <DirectHop route={r} viewerId={viewerId} className="mt-0.5" />
            ) : (
              <PathRoute route={r} viewerId={viewerId} hideLast className="mt-1 ml-1" />
            )}
            {ask && (
              <ContextLine icon={Network} className="mt-1 ml-1">
                {ask}
              </ContextLine>
            )}
          </li>
        );
      })}
    </ol>
  );
}

/** A route beyond three steps: how far and through whom, the full ledger behind a disclosure. */
function Far({ route, viewerId, name }: { route: RouteView; viewerId: string; name: string }) {
  return (
    <>
      <p className="mt-0.5 text-caption text-fg-3">
        Nearest route: {stepsWords(route).toLowerCase()}, {throughWords(route)}.
      </p>
      <Disclosure summary={`Show the route to ${name}`} className="mt-1" contentClassName="pt-1">
        <PathRoute route={route} viewerId={viewerId} hideLast className="ml-1" />
      </Disclosure>
    </>
  );
}

/** People at the school the viewer has shared a staff (or athletics department) with: where and when. */
function KnownList({ known, viewerId }: { known: KnownPerson[]; viewerId: string }) {
  return (
    <ul className="mt-2 space-y-3">
      {known.map((k) => (
        <li key={k.person.id}>
          <PersonHead p={{ person: k.person, role: null, title: k.person.title, degree: 1 }} as="p" size={24} label={k.label} />
          <DirectHop route={k.route} viewerId={viewerId} className="mt-0.5 pl-9" />
        </li>
      ))}
    </ul>
  );
}
