import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { PageContainer } from "@/components/shell/Layouts";
import { peopleCount, possessive } from "@/components/tree/copy";
import { TreeDiagramCard, TreeEmptyCard, TreeListCard } from "@/components/tree/TreeCards";
import { TreeBreadcrumb, TreeHeader } from "@/components/tree/TreeHeader";
import { BRAND } from "@/lib/brand";
import { NetworkCard } from "@/components/tree/network/NetworkCard";
import { readNetworkOptions, type NetworkOptions } from "@/components/tree/network/url";
import type { TreeView } from "@/components/tree/copy";
import { getNetworkExplorer } from "@/lib/queries/connections";
import { getDemoAccounts } from "@/lib/queries/shell";
import { getTreeExplorer, treePersonId } from "@/lib/queries/tree";
import { getSession } from "@/lib/session";
import { absoluteUrl } from "@/lib/site";

type Params = Promise<{ slug: string }>;
type SearchParams = Promise<Record<string, string | string[] | undefined>>;

type Options = { view: TreeView | null; depth: 1 | 2; all: boolean; network: NetworkOptions };

function readOptions(sp: Record<string, string | string[] | undefined>): Options {
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  const view = one(sp.view);
  return {
    view: view === "list" || view === "diagram" || view === "network" ? view : null,
    depth: one(sp.depth) === "2" ? 2 : 1,
    all: one(sp.all) === "1",
    network: readNetworkOptions(sp),
  };
}

/** Phones (not tablets) get the list by default (DESIGN.md §8.8), so they don't download the hidden diagrams. */
function isPhone(userAgent: string | null): boolean {
  return !!userAgent && /iPhone|iPod|Android.+Mobile|Windows Phone|Mobile.+Firefox/i.test(userAgent);
}

export async function generateMetadata({ params, searchParams }: { params: Params; searchParams: SearchParams }): Promise<Metadata> {
  const { slug } = await params;
  const { depth } = readOptions(await searchParams);
  const data = await getTreeExplorer(slug, depth);
  if (!data) return { title: "Coach not found", robots: { index: false } };
  const { focal } = data;
  const title = `${possessive(focal.fullName)} coaching tree`;
  const role = [focal.currentTitle, focal.currentOrg?.name].filter(Boolean).join(" at ");
  const description =
    data.uniqueCount > 0
      ? `${peopleCount(data.uniqueCount)} in the coaching tree of ${focal.fullName}${role ? `, ${role}` : ""}: who ${focal.firstName} worked under, worked alongside and coached. Derived from overlapping seasons on the same staff.`
      : `The coaching tree of ${focal.fullName}${role ? `, ${role}` : ""}, derived from overlapping seasons on the same staff.`;
  return {
    title,
    description,
    alternates: { canonical: `/in/${slug}/tree` },
    openGraph: { title: `${title} · ${BRAND.name}`, description, type: "profile" },
  };
}

/**
 * An "Invite a colleague" email that links to the coach's profile (no backend: a mailto link). The
 * link uses the configured site origin (lib/site.ts), never the request's Host headers.
 */
function inviteHref(slug: string, name: string): string {
  const url = absoluteUrl(`/in/${slug}`);
  const subject = `${name} on ${BRAND.name}`;
  const body = `Have you worked on a staff with ${name}? Coaching trees on ${BRAND.name} are built from overlapping seasons on the same staff. See the profile: ${url}`;
  return `mailto:?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}

/** Coaching tree explorer /in/[slug]/tree (DESIGN.md §8.8). The route layout 404s an unknown slug. */
export default async function TreePage({ params, searchParams }: { params: Params; searchParams: SearchParams }) {
  const { slug } = await params;
  const options = readOptions(await searchParams);
  const [session, h] = await Promise.all([getSession().catch(() => null), headers()]);
  // The signed-in coach's own node is marked "you" (from the session, never hard-coded).
  const viewerId = session?.person?.id ?? null;
  // The view: what the URL says, at every width (?view=diagram on a phone scrolls and zooms the diagram).
  // Without one, phones get the list and skip the network's markup; other devices get the network (the
  // degree rings) from md up and the list at phone widths.
  const mode = options.view !== null ? "explicit" : isPhone(h.get("user-agent")) ? "phone" : "default";
  const view: TreeView = options.view ?? (mode === "phone" ? "list" : "network");
  // The network starts alongside the tree, not after it (it only needs the coach's id): ~25 ms off a
  // big tree. The no-op catch keeps an early notFound() from leaving a rejection unhandled.
  const networkLoad =
    view === "network"
      ? treePersonId(slug).then((id) =>
          id
            ? Promise.all([
                getNetworkExplorer(id, session?.user.kind === "coach" ? viewerId : null, options.network),
                session ? Promise.resolve(null) : getDemoAccounts().then((a) => a.find((x) => x.role === "coach") ?? null).catch(() => null),
              ])
            : null,
        )
      : null;
  networkLoad?.catch(() => undefined);
  const data = await getTreeExplorer(slug, options.depth);
  if (!data) notFound();
  const empty = data.uniqueCount === 0;
  const network = networkLoad && !empty ? await networkLoad : null;
  const coachViewer = session?.user.kind === "coach" && session.person ? { slug: session.person.slug, name: session.person.fullName } : null;

  return (
    <PageContainer breadcrumb={<TreeBreadcrumb data={data} />}>
      <TreeHeader data={data} view={view} depth={options.depth} mode={mode} />
      {empty ? (
        <TreeEmptyCard data={data} inviteHref={inviteHref(slug, data.focal.fullName)} />
      ) : (
        <>
          {network && (
            <NetworkCard
              data={network[0]}
              center={{ slug: data.focal.slug, name: data.focal.fullName, firstName: data.focal.firstName }}
              viewer={coachViewer}
              signedOut={!session}
              coachDemo={network[1]}
              className={mode === "default" ? "max-md:hidden" : undefined}
            />
          )}
          {view === "diagram" && <TreeDiagramCard data={data} depth={options.depth} viewerId={viewerId} />}
          {(view === "list" || mode === "default") && (
            <TreeListCard data={data} viewerId={viewerId} depth={options.depth} view={view} showAll={options.all} className={view !== "list" ? "md:hidden" : undefined} />
          )}
        </>
      )}
    </PageContainer>
  );
}
