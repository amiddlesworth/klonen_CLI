import type { Metadata } from "next";
import Link from "next/link";
import { SingleColumnLayout } from "@/components/shell/Layouts";
import { Card } from "@/components/ui/Card";
import { SchoolLogo } from "@/components/ui/SchoolLogo";
import { TextLink } from "@/components/ui/TextLink";
import type { LogoCredit } from "@/db/schema";
import { levelShort } from "@/lib/format";
import { getCommonsLogoCredits, getLogoSourceCounts, type LogoCreditRow } from "@/lib/queries/credits";

export const metadata: Metadata = {
  title: "Credits",
  description: "Where the school logos come from: each school's own athletics site, or Wikimedia Commons with the file, author and licence.",
};

const LICENCE_LABEL: Record<LogoCredit["license"], string> = {
  public_domain: "Public domain",
  cc0: "CC0",
  "cc-by": "CC BY",
  "cc-by-sa": "CC BY-SA",
};

const KIND_LABEL: Record<LogoCredit["wikidataKind"], string> = {
  athletic_program: "athletics logo",
  football_team: "football logo",
  institution: "university logo",
};

function licence(c: LogoCredit): string {
  if (c.license === "public_domain") return c.pdKind && c.pdKind !== c.licenseShort ? `Public domain (${c.pdKind})` : "Public domain";
  return c.licenseShort || LICENCE_LABEL[c.license];
}

function programs(n: number) {
  return `${n.toLocaleString("en-US")} ${n === 1 ? "program" : "programs"}`;
}

function fileName(c: LogoCredit) {
  return c.commonsFile.replace(/^File:/, "");
}

function CreditRow({ r }: { r: LogoCreditRow }) {
  const c = r.credit;
  const level = levelShort(r.level);
  return (
    <li className="flex items-start gap-3 border-t border-divider py-3 first:border-t-0">
      <SchoolLogo logo={r.logoUrl} tile={r.logoTile} shortName={r.shortName} name={r.name} size={40} />
      <div className="min-w-0 flex-1 text-small">
        <p className="font-semibold text-fg-1">
          {r.inRegistry ? (
            <Link href={`/programs/${r.slug}`} className="underline-offset-2 hover:underline">
              {r.name}
            </Link>
          ) : (
            r.name
          )}
          {level && <span className="font-normal text-fg-2"> · {level}</span>}
        </p>
        <p className="mt-0.5 break-words text-fg-2">
          <TextLink href={c.filePage} external>
            {fileName(c)}
          </TextLink>
          {" · "}
          {c.artist ? `by ${c.artist}` : "author not stated"}
          {" · "}
          {c.licenseUrl ? (
            <TextLink href={c.licenseUrl} external>
              {licence(c)}
            </TextLink>
          ) : (
            licence(c)
          )}
          {" · "}
          {KIND_LABEL[c.wikidataKind]}
        </p>
      </div>
    </li>
  );
}

/**
 * Credits (linked from the footer): every logo from Wikimedia Commons with its file page, author and
 * licence. CC BY and CC BY-SA logos need this credit; public-domain ones are listed too, so every
 * borrowed file can be traced.
 */
export default async function CreditsPage() {
  const [rows, counts] = await Promise.all([getCommonsLogoCredits().catch(() => []), getLogoSourceCounts().catch(() => ({}) as Record<string, number>)]);
  const attribution = rows.filter((r) => r.credit.license === "cc-by" || r.credit.license === "cc-by-sa");
  const free = rows.filter((r) => !(r.credit.license === "cc-by" || r.credit.license === "cc-by-sa"));
  const schoolSite = counts.school_site ?? 0;
  return (
    <SingleColumnLayout>
      <Card padding="main">
        <h1 className="text-display-sm">Credits</h1>
        <section aria-labelledby="logos-title" className="mt-4">
          <h2 id="logos-title" className="text-title">
            School logos
          </h2>
          <p className="mt-2 max-w-prose text-prose text-fg-1">
            {programs(schoolSite)} show a logo taken from the school&apos;s own athletics website. Where the school&apos;s site gave us none, {programs(rows.length)}{" "}
            {rows.length === 1 ? "shows" : "show"} a logo from{" "}
            <TextLink href="https://commons.wikimedia.org/" external>
              Wikimedia Commons
            </TextLink>
            , found through Wikidata and used only when the file is in the public domain or under a CC0, CC BY or CC BY-SA licence. Every one is listed below with its file, author and licence. A program&apos;s own account can replace its logo with an upload.
          </p>
          <p className="mt-2 max-w-prose text-prose text-fg-2">
            Logos are trademarks of their schools. A free copyright licence or public-domain status does not grant trademark rights, and no school endorses this site.
          </p>
        </section>
        {attribution.length > 0 && (
          <section aria-labelledby="by-title" className="mt-6 border-t border-divider pt-5">
            <h2 id="by-title" className="text-title">
              Licensed with attribution ({attribution.length})
            </h2>
            <ul className="mt-2">
              {attribution.map((r) => (
                <CreditRow key={r.orgId} r={r} />
              ))}
            </ul>
          </section>
        )}
        <section aria-labelledby="pd-title" className="mt-6 border-t border-divider pt-5">
          <h2 id="pd-title" className="text-title">
            Public domain and CC0 ({free.length})
          </h2>
          {free.length ? (
            <ul className="mt-2">
              {free.map((r) => (
                <CreditRow key={r.orgId} r={r} />
              ))}
            </ul>
          ) : (
            <p className="mt-2 text-prose text-fg-2">None yet.</p>
          )}
        </section>
      </Card>
    </SingleColumnLayout>
  );
}
