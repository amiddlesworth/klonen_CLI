import type { Metadata } from "next";
import { SingleColumnLayout } from "@/components/shell/Layouts";
import { Card } from "@/components/ui/Card";
import { BRAND } from "@/lib/brand";
import { getLevelCoverage, type LevelCoverage } from "@/lib/queries/levels";
import { coverageSentence } from "./coverage";

export const metadata: Metadata = { title: "About" };

const sections = (coverage: LevelCoverage[] | null) => [
  {
    id: "data-sources",
    title: "Data sources",
    body: [
      coverageSentence(coverage),
      "Each profile links to the staff bio it was built from, and every stint keeps the sentence it came from for the coach to check when claiming. Years that a bio implies but does not state are marked as inferred. Profiles that a coach has not claimed say so, and coaches can claim and correct them.",
    ],
  },
  {
    id: "accessibility",
    title: "Accessibility",
    body: [
      "The product targets WCAG 2.1 AA: visible focus, labelled controls, text equivalents for charts, 44px touch targets on phones and color contrast checked in the light and dark themes.",
    ],
  },
  {
    id: "privacy",
    title: "Privacy",
    body: [
      "“Open to opportunities” is never shown on a public profile. Sign-in is a demo: you choose a demo account from the Me menu, and the choice is kept in a cookie on this device.",
    ],
  },
  {
    id: "terms",
    title: "Terms",
    body: [
      "This is a demo. Job listings are real postings from public colleges, shown as facts with a link to the official posting. Demo messages and demo accounts are labeled Demo where they appear and are not real. Coach information is shown as published by the programs, with a link to each source. No coach has claimed a profile yet.",
    ],
  },
];

export default async function AboutPage() {
  const coverage = await getLevelCoverage().catch(() => null);
  return (
    <SingleColumnLayout>
      <Card padding="main">
        <h1 className="text-display-sm">About {BRAND.name}</h1>
        <p className="mt-2 max-w-prose text-prose text-fg-2">{BRAND.description}</p>
        {sections(coverage).map((s) => (
          <section key={s.id} id={s.id} aria-labelledby={`${s.id}-title`} className="mt-6 scroll-mt-20 border-t border-divider pt-5">
            <h2 id={`${s.id}-title`} className="text-title">
              {s.title}
            </h2>
            {s.body.map((p, i) => (
              <p key={i} className="mt-2 max-w-prose text-prose text-fg-1">
                {p}
              </p>
            ))}
          </section>
        ))}
      </Card>
    </SingleColumnLayout>
  );
}
