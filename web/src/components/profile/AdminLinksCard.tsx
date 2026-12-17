import Link from "next/link";
import { SectionCard } from "@/components/data/SectionCard";
import { Avatar } from "@/components/ui/Avatar";
import { Chip } from "@/components/ui/Chip";
import { seasonRange } from "@/lib/format";
import { getAdminLinks, type AdminLinkRow } from "@/lib/queries/hiring";

/** "2025–Present", "2019–2022", "2021": the shared seasons as stored. */
function years(r: AdminLinkRow): string | null {
  if (r.startYear === null && r.endYear === null) return null;
  return seasonRange(r.startYear ?? r.endYear, r.endYear, false).range;
}

/**
 * Athletics department links on a profile (admin_edges): for an athletic director, the football coaches at the
 * same school in the same seasons, head coaches who started while the person was AD first ("AD when hired",
 * inferred from dates); for a coach, the athletic directors and administrators they overlapped with. Kept apart
 * from the coaching tree. Nothing shows without a link.
 */
export async function AdminLinksCard({ personId, firstName }: { personId: string; firstName: string }) {
  const { rows, total } = await getAdminLinks(personId).catch(() => ({ rows: [], total: 0 }));
  if (!rows.length) return null;
  const asAdmin = rows.some((r) => r.side === "admin");
  return (
    <SectionCard
      id="athletics-links"
      title="Athletics department"
      meta={`${total} ${total === 1 ? "link" : "links"}`}
      subtitle={
        asAdmin
          ? `Football coaches at the same school in the same seasons as ${firstName}'s administration roles.`
          : `Athletic directors and administrators at the same school in the same seasons as ${firstName}.`
      }
    >
      <ul className="divide-y divide-divider">
        {rows.map((r, i) => {
          const y = years(r);
          return (
            <li key={`${r.other.slug}-${r.org.slug}-${i}`} className="flex items-start gap-3 py-2.5">
              <Avatar name={r.other.name} tintKey={r.other.slug} size={32} />
              <div className="min-w-0 flex-1">
                <p className="flex flex-wrap items-center gap-x-1.5">
                  <Link href={`/in/${r.other.slug}`} className="target-24 text-small font-semibold text-fg-1 underline-offset-2 hover:underline">
                    {r.other.name}
                  </Link>
                  {r.kind === "hired_by" && (
                    <Chip
                      kind="outline"
                      title={
                        r.basis === "stated_in_bio"
                          ? "The athletic director's bio says the AD made this hire."
                          : "Inferred from dates: the AD's stint started before the head coach's first season there. No source states who made the hire."
                      }
                    >
                      {r.side === "admin" ? "AD when hired" : `AD when ${firstName} was hired`}
                    </Chip>
                  )}
                </p>
                {r.other.title && <p className="truncate text-caption text-fg-3">Now {r.other.title}</p>}
                <p className="text-caption text-fg-2">
                  {r.org.inRegistry ? (
                    <Link href={`/programs/${r.org.slug}`} className="target-24 underline-offset-2 hover:underline">
                      {r.org.shortName}
                    </Link>
                  ) : (
                    r.org.shortName
                  )}
                  {y ? ` · ${y}` : ""}
                </p>
                {r.basis === "stated_in_bio" && r.evidence && (
                  <p className="mt-0.5 text-caption text-fg-3">
                    &ldquo;{r.evidence}&rdquo;
                    {r.sourceUrl && (
                      <>
                        {" "}
                        <a href={r.sourceUrl} target="_blank" rel="noopener noreferrer" className="target-24 underline underline-offset-2">
                          AD&rsquo;s bio
                        </a>
                      </>
                    )}
                  </p>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      {total > rows.length && (
        <p className="mt-2 text-caption text-fg-3">
          Showing {rows.length} of {total}, &ldquo;AD when hired&rdquo; first.
        </p>
      )}
      {rows.some((r) => r.kind === "hired_by" && r.basis !== "stated_in_bio") && (
        <p className="mt-2 text-caption text-fg-3">
          &ldquo;AD when hired&rdquo; is inferred from dates unless a quote from the AD&rsquo;s bio says so; no other source states who made the hire.
        </p>
      )}
    </SectionCard>
  );
}
