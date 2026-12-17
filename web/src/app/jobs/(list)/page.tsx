import type { Metadata } from "next";
import { Briefcase, Plus, SearchX } from "lucide-react";
import { PageContainer } from "@/components/shell/Layouts";
import { ButtonLink } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { Pagination } from "@/components/ui/Pagination";
import { JobCard } from "@/components/jobs/JobCard";
import { JobDetailBody } from "@/components/jobs/JobDetailBody";
import { JobFilters } from "@/components/jobs/JobFilters";
import { parseRecQuery } from "@/components/jobs/recommended/params";
import { RecommendedOpenings } from "@/components/jobs/recommended/RecommendedOpenings";
import { hasFilters, jobsHref, parseJobsQuery, roleGroupLabel } from "@/components/jobs/labels";
import { proofFor } from "@/components/jobs/ProgramPeople";
import { isJobOwner, viewerContext } from "@/components/jobs/viewer";
import { BRAND } from "@/lib/brand";
import { getJobDetail, getJobFacets, getListingPipelineId, getNetworkProofs, getProgramNetwork, searchJobs, type JobsFilter } from "@/lib/queries/jobsx";
import { getHiringTeams } from "@/lib/queries/hiring";
import { getRecommendedOpenings } from "@/lib/queries/recommend";
import { getSession } from "@/lib/session";

type PageProps = { searchParams: Promise<Record<string, string | string[] | undefined>> };

export async function generateMetadata({ searchParams }: PageProps): Promise<Metadata> {
  const q = parseJobsQuery(await searchParams);
  const title = q.q ? `Jobs matching "${q.q}"` : "Jobs";
  return {
    title,
    description: `Open coaching and staff jobs at college football programs on ${BRAND.name}.`,
  };
}

function plural(n: number, one: string, many: string) {
  return `${n} ${n === 1 ? one : many}`;
}

/**
 * Jobs (§8.9): h1 and filters, then the list. At lg and up the list sits left and the selected
 * job right: `?id=` when that job is on this page of results, else the first, so the pane never
 * shows a job the list doesn't contain. Below lg it is the list only and each job opens its page.
 */
export default async function JobsPage({ searchParams }: PageProps) {
  const sp = await searchParams;
  const query = parseJobsQuery(sp);
  const recQuery = parseRecQuery(sp);
  const filter: JobsFilter = { roles: query.roles, states: query.states, conferences: query.conferences, q: query.q };
  const [result, facets, session] = await Promise.all([searchJobs(filter, query.page), getJobFacets(filter, roleGroupLabel), getSession().catch(() => null)]);

  const selectedId = (result.jobs.find((j) => j.id === query.id) ?? result.jobs[0])?.id;
  const selected = selectedId ? await getJobDetail(selectedId) : null;

  const { viewerPersonId, viewerOrgId } = viewerContext(session);
  const selectedOwner = !!selected && isJobOwner(session, selected);
  // Network proof for the coach viewer: one query for this page's programs (rows and the pane).
  // Recommended openings: the signed-in coach's own, never anyone else's (a recommendation implies looking).
  const [network, proofs, pipelineListId, recs, hiring] = await Promise.all([
    selected ? getProgramNetwork(selected.org.id, { viewerPersonId }) : Promise.resolve(null),
    viewerPersonId ? getNetworkProofs(viewerPersonId, result.jobs.map((j) => j.org.id)) : Promise.resolve(null),
    selected && selectedOwner && session ? getListingPipelineId(session.user.id, selected) : Promise.resolve(null),
    viewerPersonId ? getRecommendedOpenings(viewerPersonId).catch(() => null) : Promise.resolve(null),
    // Who hires for each listed job (and the selected one), with the coach viewer's way in to them.
    getHiringTeams(
      [...result.jobs, ...(selected ? [selected] : [])].map((j) => ({ key: String(j.id), orgId: j.org.id, roleGroup: j.roleGroup })),
      viewerPersonId,
    ).catch(() => null),
  ]);
  const proofOf = (org: { id: string; shortName: string }) => proofFor(proofs?.get(org.id) ?? null, org.shortName, { ownProgram: !!viewerPersonId && viewerOrgId === org.id });

  const filtered = hasFilters(query);
  const isEmployer = session?.user.kind === "employer";
  const countLine =
    result.total === 0
      ? null
      : [
          plural(result.total, "open job", "open jobs"),
          result.demos ? plural(result.demos, "demo listing", "demo listings") : null,
        ]
          .filter(Boolean)
          .join(" · ");

  return (
    <PageContainer>
      <Card padding="main" aria-labelledby="jobs-title">
        <div className="mb-4 flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 id="jobs-title" className="text-display-sm">
              Jobs
            </h1>
            <p className="mt-0.5 text-small text-fg-2">Open football staff jobs from programs&apos; own careers sites. Apply on the official posting.</p>
          </div>
          {isEmployer && (
            <ButtonLink href="/employers/jobs/new" icon={Plus} variant="secondary" className="max-md:hidden">
              Post a job
            </ButtonLink>
          )}
        </div>
        {isEmployer && (
          // Phone: the athletic director's way in, full width under the subtitle (44px).
          <ButtonLink href="/employers/jobs/new" icon={Plus} variant="secondary" phone="large" fullWidth className="-mt-1 mb-4 md:hidden">
            Post a job
          </ButtonLink>
        )}
        {/* With no results, the empty state below carries the one "Clear filters" (§8.0). */}
        <JobFilters query={query} facets={facets} showClear={result.total > 0} />
      </Card>

      {recs && <RecommendedOpenings recs={recs} query={recQuery} base={jobsHref(query)} subject={{ kind: "you" }} allJobsHref="#jobs-results-title" />}

      {result.total === 0 ? (
        <Card padding="main" aria-label="Job results">
          <EmptyState
            icon={filtered ? SearchX : Briefcase}
            title={filtered ? "No jobs match these filters." : "No open jobs yet."}
            description={filtered ? "Try fewer filters or a different keyword." : "New openings at college programs show up here first."}
            action={
              filtered ? (
                <ButtonLink href="/jobs" scroll={false}>
                  Clear filters
                </ButtonLink>
              ) : undefined
            }
            spacing="lg"
          />
        </Card>
      ) : (
        <div className="flex flex-col gap-2 md:gap-3 lg:grid lg:grid-cols-[minmax(0,440px)_minmax(0,1fr)] lg:items-start lg:gap-3">
          <Card as="section" aria-labelledby="jobs-results-title" className="overflow-hidden">
            <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 border-b border-divider px-4 py-3">
              <h2 id="jobs-results-title" className="text-body font-semibold">
                {filtered ? "Matching jobs" : "All open jobs"}
              </h2>
              {countLine && <p className="num text-small text-fg-3">{countLine}</p>}
            </div>
            <ul className="divide-y divide-divider">
              {result.jobs.map((j) => (
                <li key={j.id}>
                  <JobCard
                    layout="list"
                    job={j}
                    href={`/jobs/${j.id}`}
                    selectHref={jobsHref(query, { id: j.id })}
                    selected={selected?.id === j.id}
                    owner={isJobOwner(session, j)}
                    proof={proofOf(j.org)}
                    hiring={hiring?.get(String(j.id)) ?? null}
                    headingLevel="h3"
                  />
                </li>
              ))}
            </ul>
            {result.totalPages > 1 && (
              <div className="border-t border-divider px-4 py-3">
                <Pagination
                  page={result.page}
                  totalPages={result.totalPages}
                  prevHref={result.page > 1 ? jobsHref(query, { page: result.page - 1, id: null }) : null}
                  nextHref={result.page < result.totalPages ? jobsHref(query, { page: result.page + 1, id: null }) : null}
                />
              </div>
            )}
          </Card>
          {selected && network && (
            <JobDetailBody
              frame="pane"
              job={selected}
              network={network}
              owner={selectedOwner}
              employer={isEmployer}
              pipelineListId={pipelineListId}
              proof={proofOf(selected.org)}
              hiring={hiring?.get(String(selected.id)) ? { team: hiring.get(String(selected.id))!, viewerId: viewerPersonId } : null}
            />
          )}
        </div>
      )}
    </PageContainer>
  );
}
