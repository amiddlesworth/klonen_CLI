import Link from "next/link";
import { Network } from "lucide-react";
import { ContextLine } from "@/components/data/ContextLine";
import { InferredFootnote } from "@/components/data/InferredYear";
import { CONNECTIONS_NOTE, DEGREE_SHORT, DEGREE_TITLE, anyInferredHop, askLine } from "@/components/connections/copy";
import { DirectHop, PathRoute } from "@/components/connections/PathRoute";
import { Avatar } from "@/components/ui/Avatar";
import { Card, CardFooter, CardHeader } from "@/components/ui/Card";
import { Chip } from "@/components/ui/Chip";
import { cn } from "@/lib/cn";
import { HIRING_ROLE_LABEL } from "@/lib/hiring";
import type { HiringPerson, HiringTeam } from "@/lib/queries/hiring";

/** Why this person: one plain sentence per opening kind. */
export function hiringRule(roleGroup: string | null | undefined): string {
  return roleGroup === "head_coach"
    ? "The athletic director hires the head coach."
    : "The head coach hires the staff; the athletic director approves the hire.";
}

function DegreeChip({ degree }: { degree: 1 | 2 | 3 }) {
  return (
    <Chip kind="outline" title={DEGREE_TITLE[degree]} className="align-[2px]">
      {DEGREE_SHORT[degree]}
    </Chip>
  );
}

function PersonLine({ p, size }: { p: HiringPerson; size: 32 | 24 }) {
  return (
    <div className="flex items-start gap-3">
      <Avatar name={p.person.name} tintKey={p.person.slug} size={size} />
      <div className="min-w-0 flex-1">
        <p className="flex flex-wrap items-center gap-x-1.5">
          <Link href={`/in/${p.person.slug}`} className="target-24 text-small font-semibold text-fg-1 underline-offset-2 hover:underline">
            {p.person.name}
          </Link>
          <Chip>{HIRING_ROLE_LABEL[p.role]}</Chip>
          {p.degree && <DegreeChip degree={p.degree} />}
        </p>
        {p.title && <p className="text-caption text-fg-3">{p.title}</p>}
      </div>
    </div>
  );
}

/** The viewer's way in to one person: the route (real links only), or a plain "not within reach". */
function WayInTo({ p, viewerId, indent }: { p: HiringPerson; viewerId: string | null; indent: boolean }) {
  if (!viewerId) return null;
  if (!p.route || !p.degree) {
    return <p className={cn("mt-1 text-caption text-fg-3", indent && "pl-11")}>Not within three steps of you yet.</p>;
  }
  const ask = askLine(p.route);
  return (
    <>
      {p.degree === 1 ? (
        <DirectHop route={p.route} viewerId={viewerId} className={cn("mt-1", indent && "pl-11")} />
      ) : (
        <PathRoute route={p.route} viewerId={viewerId} hideLast className="mt-2 ml-1" />
      )}
      {ask && (
        <ContextLine icon={Network} className="mt-1 ml-1">
          {ask}
        </ContextLine>
      )}
    </>
  );
}

/**
 * "Hiring manager" on the job page: who hires for this opening (lib/hiring.ts), linked to their profile, with
 * the viewer's way in to each (the same routes as "Your way in"), and "Also involved" below. Says plainly when
 * the school's directory gave us nobody.
 */
export function HiringManagerCard({
  team,
  roleGroup,
  orgShortName,
  viewerId,
  frame = "page",
}: {
  team: HiringTeam;
  roleGroup: string | null;
  orgShortName: string;
  viewerId: string | null;
  frame?: "page" | "pane";
}) {
  const id = `${frame}-hiring-title`;
  const inferred = anyInferredHop([team.manager, ...team.also].flatMap((p) => (p?.route ? [p.route] : [])));
  const body = (
    <>
      <CardHeader id={id} as={frame === "pane" ? "h3" : "h2"} title="Hiring manager" subtitle={hiringRule(roleGroup)} />
      {team.manager ? (
        <div>
          <PersonLine p={team.manager} size={32} />
          <WayInTo p={team.manager} viewerId={viewerId} indent />
        </div>
      ) : (
        <p className="text-small text-fg-2">
          {roleGroup === "head_coach"
            ? `${orgShortName}'s athletic director is not on record yet: the school's staff directory was not readable to us.`
            : `${orgShortName}'s head coach and athletic director are not on record yet.`}
        </p>
      )}
      {team.also.length > 0 && (
        <section aria-labelledby={`${id}-also`} className="mt-4 border-t border-divider pt-3">
          <h3 id={`${id}-also`} className="text-caption font-medium text-fg-2">
            Also involved
          </h3>
          <ul className="mt-2 space-y-3">
            {team.also.map((p) => (
              <li key={p.person.id}>
                <PersonLine p={p} size={24} />
                <WayInTo p={p} viewerId={viewerId} indent={false} />
              </li>
            ))}
          </ul>
        </section>
      )}
      {viewerId && (team.manager || team.also.length > 0) && (
        <CardFooter className="space-y-2">
          {inferred && <InferredFootnote />}
          <p className="text-caption text-fg-3">{CONNECTIONS_NOTE}</p>
        </CardFooter>
      )}
    </>
  );
  if (frame === "pane") {
    return (
      <section aria-labelledby={id} className="border-t border-divider px-6 py-5">
        {body}
      </section>
    );
  }
  return (
    <Card padding="main" aria-labelledby={id}>
      {body}
    </Card>
  );
}

/** One line for a job card: "Hiring manager: Shawn Tucker · Athletic director · 2nd". */
export function HiringLine({ team, className }: { team: HiringTeam | null | undefined; className?: string }) {
  const m = team?.manager;
  if (!m) return null;
  return (
    <p className={cn("mt-2 flex flex-wrap items-center gap-x-1.5 text-caption text-fg-2", className)}>
      <span className="text-fg-3">Hiring manager:</span>
      <Link href={`/in/${m.person.slug}`} className="target-24 relative z-10 font-medium text-fg-1 underline-offset-2 hover:underline">
        {m.person.name}
      </Link>
      <span aria-hidden="true">·</span>
      <span>{HIRING_ROLE_LABEL[m.role]}</span>
      {m.degree && (
        <>
          <span aria-hidden="true">·</span>
          <span title={DEGREE_TITLE[m.degree]}>{DEGREE_SHORT[m.degree]} degree to you</span>
        </>
      )}
    </p>
  );
}
