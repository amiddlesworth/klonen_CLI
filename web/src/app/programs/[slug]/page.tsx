import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { Briefcase } from "lucide-react";
import { ALUMNI_PAGE_SIZE } from "@/components/program/AlumniList";
import { AlumniTab } from "@/components/program/AlumniTab";
import { FollowButton } from "@/components/program/FollowButton";
import { JobsTab } from "@/components/program/JobsTab";
import { AthleticsAdminCard } from "@/components/program/AthleticsAdminCard";
import { LogoUploadButton } from "@/components/program/LogoUploadButton";
import { LightOrgPage } from "@/components/program/LightOrgPage";
import { ProgramHeader } from "@/components/program/ProgramHeader";
import { ProgramJsonLd } from "@/components/program/ProgramJsonLd";
import { ProgramMoreMenu } from "@/components/program/ProgramMoreMenu";
import {
  COACHES_FROM_HERE_LIMIT,
  CoachesFromHereCard,
  ConferencePeersCard,
  HiringCard,
  STAFF_NOT_READ,
  YourHiringCard,
} from "@/components/program/ProgramRail";
import { ProgramListSkeleton } from "@/components/program/ProgramSkeleton";
import { isCanonicalSlug, redirectToCanonicalSlug, resolveProgramSlug } from "@/components/program/resolve";
import { rangeHasInferred } from "@/components/program/LedgerRange";
import { StaffHistoryTab } from "@/components/program/StaffHistoryTab";
import { StaffTab } from "@/components/program/StaffTab";
import { WayInCard } from "@/components/connections/WayInCard";
import { HiringPathsCard } from "@/components/connections/HiringPathsCard";
import { ButtonLink } from "@/components/ui/Button";
import { SampleChip } from "@/components/ui/Chip";
import { TwoColumnLayout } from "@/components/shell/Layouts";
import type { Stat } from "@/components/data/StatGroup";
import { BRAND } from "@/lib/brand";
import { levelFull } from "@/lib/format";
import {
  getConferencePeers,
  getFollowedOrgIds,
  getProgramCounts,
  getProgramPlayers,
  getProgramStaff,
  getStaffStints,
  staffLedger,
  type ProgramCounts,
  type ProgramOrg,
} from "@/lib/queries/program";
import { canManageProgramLogo, getPublicProgramLogo, getScopedProgramLogo } from "@/lib/queries/programLogo";
import { getHiringPaths } from "@/lib/queries/hiring";
import { getStaffHistory } from "@/lib/queries/staffHistory";
import { getSession } from "@/lib/session";
import { SITE_URL } from "@/lib/site";

type Tab = "staff" | "history" | "alumni" | "jobs";
const TABS: Tab[] = ["staff", "history", "alumni", "jobs"];

type PageProps = {
  params: Promise<{ slug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

function first(v: string | string[] | undefined) {
  return Array.isArray(v) ? v[0] : v;
}

function parseTab(v: string | string[] | undefined): Tab {
  const t = first(v);
  return TABS.includes(t as Tab) ? (t as Tab) : "staff";
}

function parsePage(v: string | string[] | undefined): number {
  const n = Number.parseInt(first(v) ?? "", 10);
  return Number.isFinite(n) && n > 0 ? n : 1;
}

function tabHref(slug: string, tab: Tab) {
  return tab === "staff" ? `/programs/${slug}` : `/programs/${slug}?tab=${tab}`;
}

/** The configured site origin (lib/site.ts), never the request's Host / X-Forwarded-Host headers. */
async function siteOrigin() {
  return SITE_URL;
}

function describe(org: ProgramOrg, counts: ProgramCounts): string {
  if (!org.inRegistry) {
    const level = levelFull(org.level);
    const coached = `${counts.coached} ${counts.coached === 1 ? "coach" : "coaches"} on ${BRAND.name} worked at ${org.name}${level ? ` (${level})` : ""}`;
    return `${coached} and ${counts.played} played there. See where they coach now, from public staff pages and coach bios.`;
  }
  const team = [org.name, org.nickname, "football"].filter(Boolean).join(" ");
  const league = [levelFull(org.level), org.conference].filter(Boolean).join(", ");
  const staff = counts.staff ? `${counts.staff} staff listed` : "staff not listed yet";
  return `${team}${league ? ` (${league})` : ""}: ${staff}, ${counts.coached} alumni coaches and ${counts.jobs} open ${counts.jobs === 1 ? "job" : "jobs"}. Built from public staff pages and coach bios.`;
}

export async function generateMetadata({ params, searchParams }: PageProps): Promise<Metadata> {
  const { slug } = await params;
  const sp = await searchParams;
  const org = await resolveProgramSlug(slug);
  if (!org) notFound();
  // An uppercase slug (/programs/PACIFIC-OR) is redirected by the page, inside the streamed loading
  // boundary, so the response is a 200 with a refresh rather than a 308 (a real 308 needs a middleware
  // rule). Until then its head names the canonical URL and asks not to be indexed, so it is never a duplicate.
  const duplicate = !isCanonicalSlug(slug, org);
  const tab = org.inRegistry ? parseTab(sp.tab) : "staff";
  const [counts, origin] = await Promise.all([getProgramCounts(org.id), siteOrigin()]);
  const base = org.inRegistry ? `${org.name} football` : org.name;
  const title = tab === "history" ? `Staff history · ${base}` : tab === "alumni" ? `Former staff · ${base}` : tab === "jobs" ? `Jobs · ${base}` : org.inRegistry ? `${base} staff` : base;
  const description = describe(org, counts);
  // Paginated lists (Former staff tab, light pages) keep their page in the canonical URL.
  const pages = Math.max(1, Math.ceil(counts.coached / ALUMNI_PAGE_SIZE));
  const page = tab === "alumni" || !org.inRegistry ? Math.min(parsePage(sp.page), pages) : 1;
  const path = tabHref(org.slug, tab);
  const canonical = `${origin}${path}${page > 1 ? `${path.includes("?") ? "&" : "?"}page=${page}` : ""}`;
  return {
    title,
    description,
    alternates: { canonical },
    ...(duplicate ? { robots: { index: false, follow: true } } : {}),
    openGraph: { title: `${title} · ${BRAND.name}`, description, type: "website", url: canonical, siteName: BRAND.name },
    twitter: { card: "summary", title: `${title} · ${BRAND.name}`, description },
  };
}

/**
 * Program page (DESIGN.md §8.6) for any organization slug. Registry programs (college football, every covered level)
 * get the header card with Follow, tabs (?tab=staff|alumni|jobs) and a rail of conference peers,
 * coaches from here and a hiring card; every other organization gets the lighter page. A signed-in
 * viewer on their own program (session org) sees "your program" copy instead of Follow.
 */
export default async function ProgramPage({ params, searchParams }: PageProps) {
  const { slug } = await params;
  const sp = await searchParams;
  const org = await resolveProgramSlug(slug);
  if (!org) notFound();
  redirectToCanonicalSlug(slug, org, sp);

  const origin = await siteOrigin();
  const page = parsePage(sp.page);
  const counts = await getProgramCounts(org.id);

  if (!org.inRegistry) {
    return <LightOrgPage org={org} counts={counts} page={page} url={`${origin}/programs/${org.slug}`} origin={origin} />;
  }

  const tab = parseTab(sp.tab);
  const session = await getSession().catch(() => null);
  const [followed, peers, players, staff, staffStints] = await Promise.all([
    getFollowedOrgIds(session?.user.id),
    getConferencePeers(org.id, org.conferenceAbbr),
    getProgramPlayers(org.id),
    getProgramStaff(org.id),
    getStaffStints(org.id),
  ]);
  const isEmployer = session?.user.kind === "employer";
  // The viewer's own program, from the session: the coach's current program or the AD's program.
  const isOwnProgram = !!session && (session.org?.id === org.id || session.person?.currentOrgId === org.id);
  const isOwnEmployer = isOwnProgram && isEmployer;
  const isOwnCoach = isOwnProgram && !isEmployer;
  const headCoaches = staff.find((u) => u.unit === "head")?.people ?? [];
  // The program's own account may upload its logo; a demo upload shows only in this browser (lib/actions/programLogo.ts).
  const canEditLogo = canManageProgramLogo(session?.user, org.id);
  const scopedLogo = canEditLogo && session?.user.isDemo ? await getScopedProgramLogo(org.id) : null;
  const hasPublicUpload = canEditLogo && !session?.user.isDemo && !!(await getPublicProgramLogo(org.id));
  const headerOrg = scopedLogo ? { ...org, logoUrl: scopedLogo.url, logoTile: scopedLogo.tile } : org;
  const staffRead = counts.staff > 0;
  // "Your way to the hiring manager": a coach on another staff gets the paths, a visitor the demo invitation.
  const coachViewer = session?.user.kind === "coach" && session.person && !isOwnProgram ? session.person : null;
  const hiringPaths = !session || coachViewer ? await getHiringPaths(org.id, null, coachViewer?.id ?? null) : null;

  const stats: Stat[] = [
    // A registry program with no staff rows means its staff page wasn't read, not that it has no staff.
    staffRead ? { value: counts.staff, label: "Staff listed" } : { value: <span aria-hidden="true">–</span>, label: STAFF_NOT_READ },
    { value: counts.coached, label: "Former staff" },
    {
      // Sample or demo listings among them: the dashed chip right after the label, as in every KV row
      // and KPI (§8.3 KPIStrip, audit X04).
      value: counts.jobs,
      label: "Open jobs",
      adornment: counts.sampleJobs > 0 ? <SampleChip label="Sample" /> : undefined,
    },
    // The fourth column adds what the tabs don't count (§8.6 asks for a founded/restarted year, which the data lacks).
    // Same label as the list it links to (and the light org pages), so it never reads as a second count of
    // alumni coaches. Linked only when that "Played here" list exists.
    { value: counts.played, label: "Played here", href: counts.played ? `${tabHref(org.slug, "alumni")}#played` : undefined, hideOnPhone: true },
  ];
  const tabs = [
    { href: tabHref(org.slug, "staff"), label: "Staff", count: staffRead ? counts.staff : null, active: tab === "staff" },
    { href: tabHref(org.slug, "history"), label: "History", active: tab === "history" },
    { href: tabHref(org.slug, "alumni"), label: "Former staff", count: counts.coached, active: tab === "alumni" },
    { href: tabHref(org.slug, "jobs"), label: "Jobs", count: counts.jobs, active: tab === "jobs" },
  ];
  const tabLabel = tab === "history" ? "History" : tab === "alumni" ? "Former staff" : tab === "jobs" ? "Jobs" : "Staff";

  // Dotted years are explained once per page: by the staff list when it shows one, else by the rail card.
  const staffExplains = tab === "staff" && staff.some((u) => u.people.some((p) => staffLedger(staffStints.get(p.id) ?? []).inferred));
  // The Staff history legend explains the dotted mark whenever its chart shows one.
  const historyExplains = tab === "history" && (await getStaffHistory(org.id)).hasInferred;
  const railShowsInferred = players.slice(0, COACHES_FROM_HERE_LIMIT).some((e) => rangeHasInferred(e.stints, "compact"));

  const rail = (
    <>
      <WayInCard org={org} session={session} visitorPrompt={false} />
      <Suspense fallback={null}>
        <AthleticsAdminCard orgId={org.id} shortName={org.shortName} viewerId={session?.user.kind === "coach" ? (session.person?.id ?? null) : null} />
      </Suspense>
      {isOwnEmployer && (
        <YourHiringCard jobs={counts.jobs} sampleJobs={counts.sampleJobs} jobsHref={tabHref(org.slug, "jobs")} />
      )}
      <ConferencePeersCard peers={peers} conferenceAbbr={org.conferenceAbbr} conferenceName={org.conference} />
      {/* On the Former staff tab the main column already lists these people under "Played here". */}
      {tab !== "alumni" && (
        <CoachesFromHereCard
          players={players}
          shortName={org.shortName}
          allHref={`${tabHref(org.slug, "alumni")}#played`}
          explainInferred={railShowsInferred && !staffExplains && !historyExplains}
        />
      )}
      {!isOwnProgram && (!session || isEmployer) && <HiringCard />}
    </>
  );

  const actions = isOwnEmployer ? (
    <ButtonLink href="/employers/jobs/new" variant="primary" icon={Briefcase} phone="large" className="max-md:flex-1">
      Post a job
    </ButtonLink>
  ) : isOwnCoach && session?.person ? (
    <ButtonLink href={`/in/${session.person.slug}`} phone="large" className="max-md:flex-1">
      Your profile
    </ButtonLink>
  ) : (
    <FollowButton orgId={org.id} shortName={org.shortName} initialFollowing={followed.includes(org.id)} className="max-md:flex-1" />
  );

  return (
    <TwoColumnLayout railLabel={`More about ${org.shortName}`} rail={rail}>
      <ProgramJsonLd org={org} url={`${origin}${tabHref(org.slug, "staff")}`} origin={origin} headCoaches={headCoaches} />
      <ProgramHeader
        org={headerOrg}
        stats={stats}
        tabs={tabs}
        context={isOwnProgram ? "your program" : undefined}
        actions={
          <>
            {actions}
            {canEditLogo && (
              <LogoUploadButton
                orgId={org.id}
                shortName={org.shortName}
                name={org.name}
                logoUrl={headerOrg.logoUrl}
                logoTile={headerOrg.logoTile}
                hasUpload={!!scopedLogo || hasPublicUpload}
                demo={!!session?.user.isDemo}
                className="max-md:flex-1"
              />
            )}
            <ProgramMoreMenu path={tabHref(org.slug, "staff")} name={org.shortName} />
          </>
        }
      />
      {hiringPaths && (
        <HiringPathsCard
          data={hiringPaths}
          org={org}
          viewer={coachViewer ? { id: coachViewer.id, slug: coachViewer.slug } : null}
          context="program"
          roleGroup={null}
        />
      )}
      <div role="tabpanel" aria-label={`${tabLabel}, ${org.shortName}`} className="flex min-w-0 flex-col gap-2 md:gap-3">
        <Suspense key={`${tab}-${page}`} fallback={<ProgramListSkeleton shape={tab === "jobs" ? "tile" : "circle"} title={tab === "jobs" ? "Open jobs" : tab === "alumni" ? "Former staff" : tab === "history" ? "Staff history" : "Head coach"} />}>
          {tab === "staff" && <StaffTab org={org} viewerPersonId={isOwnCoach ? session?.person?.id : null} />}
          {tab === "history" && <StaffHistoryTab org={org} />}
          {tab === "alumni" && <AlumniTab org={org} page={page} />}
          {tab === "jobs" && <JobsTab org={org} canPost={isOwnEmployer} userId={session?.user.id} />}
        </Suspense>
      </div>
    </TwoColumnLayout>
  );
}
