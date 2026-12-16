import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PenLine } from "lucide-react";
import { CoachOnlyNotice } from "@/components/claim/CoachOnlyNotice";
import { ExperienceEditor } from "@/components/profile/edit/ExperienceEditor";
import { IntroForm } from "@/components/profile/edit/IntroForm";
import { currentRoleMissing, editedRows, editsAreDemoScoped, profileDirectoryTitle } from "@/components/profile/edits";
import { currentHeadline } from "@/components/profile/model";
import { SingleColumnLayout } from "@/components/shell/Layouts";
import { Avatar } from "@/components/ui/Avatar";
import { Breadcrumb } from "@/components/ui/Breadcrumb";
import { ButtonLink } from "@/components/ui/Button";
import { Card, CardHeader } from "@/components/ui/Card";
import { SampleChip, UnclaimedChip } from "@/components/ui/Chip";
import { EmptyState } from "@/components/ui/EmptyState";
import { PAGE_TITLE } from "@/components/ui/PageHeader";
import { TextLink } from "@/components/ui/TextLink";
import { currentDemoScope } from "@/lib/demo-scope";
import { getProfileCached } from "@/lib/queries/profile";
import { getEditableStints, getProfileEdits, getSourcedStints } from "@/lib/queries/profileEdits";
import { getDemoAccounts } from "@/lib/queries/shell";
import { getSession } from "@/lib/session";

type Params = { params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const { slug } = await params;
  const profile = await getProfileCached(slug);
  return { title: profile ? `Edit profile · ${profile.person.fullName}` : "Coach not found", robots: { index: false, follow: false } };
}

/**
 * /in/[slug]/edit: the owner's Edit profile (headline, About, Experience). Only the coach session on its
 * own profile edits. Edits go to profile_edits and coach_stints and never change the sourced record; the
 * demo coach's edits are this browser's only (lib/actions/profileEdits.ts), and the page says so.
 */
export default async function EditProfilePage({ params }: Params) {
  const { slug } = await params;
  const [profile, session] = await Promise.all([getProfileCached(slug), getSession().catch(() => null)]);
  if (!profile) notFound();
  const { person, currentOrg } = profile;
  const first = person.firstName || person.fullName.split(" ")[0];
  const crumb = <Breadcrumb items={[{ label: person.fullName, href: `/in/${slug}` }]} current="Edit profile" phone="back" />;
  const isOwner = session?.user.kind === "coach" && session.person?.slug === slug;

  if (!isOwner) {
    if (session?.user.kind === "coach" && session.person) {
      return (
        <SingleColumnLayout breadcrumb={crumb}>
          <Card padding="main">
            <CardHeader as="h1" title="Edit profile" />
            <EmptyState
              icon={PenLine}
              title={`Only ${first} can edit this profile.`}
              description="Coaches edit their own profile after claiming it."
              action={<ButtonLink href={`/in/${session.person.slug}/edit`}>Edit your profile</ButtonLink>}
              spacing="lg"
            />
          </Card>
        </SingleColumnLayout>
      );
    }
    const coach = (await getDemoAccounts().catch(() => [])).find((a) => a.role === "coach") ?? null;
    return (
      <SingleColumnLayout breadcrumb={crumb}>
        <CoachOnlyNotice
          title="Edit profile"
          message="Only the coach can edit their own profile."
          description={`Coaches edit their own profile after claiming it. Switch to the coach demo to try it on ${coach?.name ?? "the demo coach"}'s profile.`}
          coach={coach}
        />
      </SingleColumnLayout>
    );
  }

  const demo = editsAreDemoScoped(session.user, person);
  const scope = demo ? await currentDemoScope() : null;
  // A demo browser with no scope cookie yet has made no edits.
  const edits = demo && !scope ? null : await getProfileEdits(person.id, scope);
  const [editable, sourced] = await Promise.all([
    getEditableStints(person.id, edits),
    edits?.experienceEdited ? getSourcedStints(person.id) : Promise.resolve(null),
  ]);
  // The headline an empty field falls back to, worked out exactly as the profile does (page.tsx).
  const coachRows = edits?.experienceEdited && sourced ? editedRows(edits.stints, sourced) : null;
  const orgId = currentOrg?.id ?? null;
  const directoryTitle = profileDirectoryTitle(coachRows, orgId, person.currentTitle);
  const fallbackTitle = currentHeadline(coachRows ?? profile.experience.flatMap((g) => g.roles), orgId, directoryTitle);
  const fallbackFrom = !fallbackTitle ? null : directoryTitle?.trim() ? "directory" : "experience";
  const headerStale = currentOrg && currentRoleMissing(coachRows, orgId) ? currentOrg : null;

  return (
    <SingleColumnLayout breadcrumb={crumb}>
      <div className="flex flex-col gap-2 md:gap-4">
        <Card padding="main" aria-labelledby="edit-title">
          <div className="flex items-start gap-3">
            <Avatar name={person.fullName} tintKey={person.slug} size={56} />
            <div className="min-w-0 flex-1">
              <h1 id="edit-title" className={PAGE_TITLE}>
                Edit profile
              </h1>
              <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-small">
                <TextLink href={`/in/${slug}`} variant="plain" target24 className="font-semibold text-fg-1">
                  {person.fullName}
                </TextLink>
                {!person.claimed && <UnclaimedChip />}
              </p>
            </div>
          </div>
          {demo && (
            <div role="note" className="-mx-4 -mb-4 mt-4 flex items-start gap-x-3 border-t border-divider bg-surface-2 px-4 py-3 text-small leading-5 text-fg-2 md:-mx-6 md:-mb-5 md:rounded-b-md md:px-6">
              <SampleChip label="Demo" className="mt-px shrink-0" />
              <p className="min-w-0 flex-1">
                Your edits show only in this browser, on your profile&apos;s owner view. Everyone else still sees the record built from public
                sources, and nothing here changes what the sources say.
              </p>
            </div>
          )}
        </Card>

        <Card padding="main" aria-labelledby="edit-intro">
          <CardHeader id="edit-intro" title="Headline and About" />
          <IntroForm
            initial={{ about: edits?.about ?? "", headline: edits?.headline ?? "" }}
            programSuffix={currentOrg ? `at ${currentOrg.name}` : null}
            fallback={{ title: fallbackTitle, from: fallbackFrom }}
            hasBioQuote={!!person.bioExcerpt}
          />
        </Card>

        <Card padding="main" id="experience" aria-labelledby="edit-experience">
          <CardHeader
            id="edit-experience"
            title="Experience"
            subtitle="Change a title or years, add a stint, hide one or change the order. Playing career and the coaching tree stay as the sources say."
          />
          {headerStale && (
            // The header, the Current program card and Same tree follow the sources, not this list.
            <p role="note" className="-mx-4 mb-3 border-y border-divider bg-surface-2 px-4 py-3 text-small leading-5 text-fg-2 md:-mx-6 md:px-6">
              Your header still shows {headerStale.shortName} from the sources, and so do the Current program card and Same tree. Your list
              below has no current role there. To match them, show that role again or mark it as a current role.
            </p>
          )}
          <ExperienceEditor
            stints={editable.stints}
            edited={editable.edited}
            sourceDetail={`${person.fullName} bio`}
            directory={orgId && directoryTitle?.trim() ? { orgId, title: directoryTitle.trim() } : null}
          />
        </Card>

        <p className="px-4 text-center text-caption text-fg-3 md:px-0">
          <TextLink href={`/in/${slug}`} target24 arrow>
            View your profile
          </TextLink>
        </p>
      </div>
    </SingleColumnLayout>
  );
}
