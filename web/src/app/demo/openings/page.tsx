import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { eq } from "drizzle-orm";
import { FlaskConical } from "lucide-react";
import { RecCard } from "@/components/jobs/recommended/RecCard";
import { parseRecQuery } from "@/components/jobs/recommended/params";
import { RecommendedOpenings } from "@/components/jobs/recommended/RecommendedOpenings";
import { SingleColumnLayout } from "@/components/shell/Layouts";
import { Card } from "@/components/ui/Card";
import { SampleChip } from "@/components/ui/Chip";
import { Icon } from "@/components/ui/Icon";
import { TextLink } from "@/components/ui/TextLink";
import { db } from "@/db";
import { people } from "@/db/schema";
import { EXAMPLE_PROFILE_SLUG } from "@/lib/brand";
import { getRecommendedOpenings } from "@/lib/queries/recommend";

export const metadata: Metadata = {
  title: "Demo: recommended openings preview",
  description: "A labelled demo of recommended openings, read from one public coaching record and today's open postings.",
  robots: { index: false, follow: false },
};

type PageProps = { searchParams: Promise<Record<string, string | string[] | undefined>> };

/**
 * Demo preview of recommended openings for the example profile (EXAMPLE_PROFILE_SLUG, Pat Ruley). Pat Ruley is
 * a real coach who has not claimed the profile: nobody signs in as Pat Ruley and the profile is never marked
 * claimed. The page is labelled Demo, reads only the public record and today's open postings, says nothing
 * about whether Pat Ruley is looking, and leaves out the coach's own pay. Sample postings sit in their own
 * section, every one labelled Sample, with made-up program names.
 */
export default async function DemoOpeningsPage({ searchParams }: PageProps) {
  const query = parseRecQuery(await searchParams);
  const [person] = await db.select({ id: people.id, fullName: people.fullName, slug: people.slug }).from(people).where(eq(people.slug, EXAMPLE_PROFILE_SLUG)).limit(1);
  if (!person) notFound();
  const recs = await getRecommendedOpenings(person.id, { voice: "named", samples: true });
  if (!recs) notFound();
  const real = { ...recs, items: recs.items.filter((i) => !i.sample) };
  const samples = recs.items.filter((i) => i.sample && i.rec.shown);
  const name = person.fullName;

  return (
    <SingleColumnLayout>
      <div className="flex flex-col gap-2 md:gap-3">
        <Card padding="main" aria-labelledby="demo-title">
          <div className="flex flex-wrap items-center gap-2">
            <SampleChip label="Demo" />
            <span className="text-caption text-fg-3">Preview for the demo. Not visible on any profile.</span>
          </div>
          <h1 id="demo-title" className="mt-2 text-display-sm">
            Preview: openings that would fit {name}&apos;s background
          </h1>
          <p className="mt-1 max-w-prose text-small text-fg-2">
            {name} is a real coach who has not claimed this profile. This preview reads only the public record on{" "}
            <TextLink href={`/in/${person.slug}`} variant="inline">
              {name}&apos;s profile
            </TextLink>{" "}
            and today&apos;s open postings. It says nothing about whether {name} is looking for a job. A signed-in coach sees the same section for
            their own record on Jobs, and nobody else sees it.
          </p>
        </Card>

        <RecommendedOpenings recs={real} query={query} base="/demo/openings" subject={{ kind: "named", name }} allJobsHref="/jobs" />

        <Card aria-labelledby="demo-samples-title" className="pb-1">
          <div className="px-4 pt-4 md:px-6 md:pt-5">
            <div className="flex flex-wrap items-center gap-2">
              <SampleChip label="Sample" />
              <span className="text-caption text-fg-3">Made-up programs. Not real openings.</span>
            </div>
            <h2 id="demo-samples-title" className="mt-2 flex items-center gap-1.5 text-title">
              <Icon icon={FlaskConical} size={16} className="self-center text-fg-2" />
              How matching reads with more postings
            </h2>
            <p className="mt-1 max-w-prose text-small text-fg-2">
              With only {recs.openCount} real postings open, few records find a close match. These sample postings, at programs that do not exist,
              show how the same rules read {name}&apos;s record when more defensive and head coaching jobs are open. They never appear on Jobs or
              in anyone&apos;s feed.
            </p>
          </div>
          {samples.length ? (
            <ul className="mt-2 divide-y divide-divider border-t border-divider">
              {samples.map((it) => (
                <li key={String(it.rec.jobId)}>
                  <RecCard item={it} className="md:px-6" />
                </li>
              ))}
            </ul>
          ) : (
            <p className="px-4 py-4 text-small text-fg-2 md:px-6">No sample posting fits this record.</p>
          )}
        </Card>
      </div>
    </SingleColumnLayout>
  );
}
