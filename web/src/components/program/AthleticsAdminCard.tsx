import Link from "next/link";
import { DEGREE_SHORT, DEGREE_TITLE } from "@/components/connections/copy";
import { Avatar } from "@/components/ui/Avatar";
import { Card, CardFooter, CardHeader } from "@/components/ui/Card";
import { Chip } from "@/components/ui/Chip";
import { TextLink } from "@/components/ui/TextLink";
import { getReach } from "@/lib/queries/connections";
import { adSourcePhrase } from "@/lib/hiring";
import { getProgramAdmins, type HiringPerson } from "@/lib/queries/hiring";

/**
 * Rail: who runs athletics at the program, from the school's own staff directory (pipeline/athletic_directors.py) or,
 * when that site could not be read, the university's own leadership page or hire announcement (ad_university.py):
 * the athletic director (hires the head coach, approves assistant hires) and, only when a page names one, the
 * football sport administrator. Titles exactly as the school publishes them. A coach viewer sees their degree
 * to each (real links only). Nothing shows when the directory could not be read.
 */
export async function AthleticsAdminCard({ orgId, shortName, viewerId }: { orgId: string; shortName: string; viewerId: string | null }) {
  const admins = await getProgramAdmins(orgId).catch(() => null);
  if (!admins || (!admins.athleticDirectors.length && !admins.footballAdministrators.length)) return null;
  const reach = viewerId ? (await getReach(viewerId).catch(() => null))?.reach ?? null : null;
  const degree = (p: HiringPerson) => {
    const d = reach?.dist.get(p.person.id);
    return d && d >= 1 && d <= 3 && p.person.id !== viewerId ? (d as 1 | 2 | 3) : null;
  };
  const rows: { label: string; p: HiringPerson }[] = [
    ...admins.athleticDirectors.map((p) => ({ label: "Athletic director", p })),
    ...admins.footballAdministrators
      .filter((p) => !admins.athleticDirectors.some((a) => a.person.id === p.person.id))
      .map((p) => ({ label: "Football sport administrator", p })),
  ];
  const adIsFsa = admins.athleticDirectors.some((a) => admins.footballAdministrators.some((f) => f.person.id === a.person.id));
  return (
    <Card padding="rail" aria-labelledby="athletics-admin-title">
      <CardHeader id="athletics-admin-title" size="rail" title="Athletics administration" subtitle={`Who hires at ${shortName}`} />
      <ul className="mt-1 divide-y divide-divider">
        {rows.map(({ label, p }) => {
          const d = degree(p);
          return (
            <li key={`${label}-${p.person.id}`} className="flex items-start gap-3 py-2.5">
              <Avatar name={p.person.name} tintKey={p.person.slug} size={32} />
              <div className="min-w-0 flex-1">
                <p className="text-caption font-medium text-fg-2">{label}</p>
                <p className="flex flex-wrap items-center gap-x-1.5">
                  <Link href={`/in/${p.person.slug}`} className="target-24 text-small font-semibold text-fg-1 underline-offset-2 hover:underline">
                    {p.person.name}
                  </Link>
                  {d && (
                    <Chip kind="outline" title={DEGREE_TITLE[d]} className="align-[2px]">
                      {DEGREE_SHORT[d]}
                    </Chip>
                  )}
                </p>
                {p.title && <p className="text-caption text-fg-3">{p.title}</p>}
                {label === "Athletic director" && adIsFsa && <p className="text-caption text-fg-3">Also football&apos;s sport administrator</p>}
              </div>
            </li>
          );
        })}
      </ul>
      <CardFooter>
        <p className="text-caption text-fg-3">
          The athletic director hires the head coach and approves assistant hires. From{" "}
          {admins.adSource?.url ? (
            <a href={admins.adSource.url} rel="noopener noreferrer" target="_blank" className="underline underline-offset-2 hover:text-fg-2">
              {adSourcePhrase(shortName, admins.adSource)}
            </a>
          ) : (
            adSourcePhrase(shortName, admins.adSource)
          )}
          ; not a claimed account. The AD&apos;s office is who would hold {shortName}&apos;s employer account.
        </p>
        {viewerId && (
          <TextLink href="/jobs" arrow target24 className="mt-1 text-small">
            Openings and their hiring managers
          </TextLink>
        )}
      </CardFooter>
    </Card>
  );
}
