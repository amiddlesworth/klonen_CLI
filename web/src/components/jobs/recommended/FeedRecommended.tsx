import { Lock, Target } from "lucide-react";
import { Card, CardFooter } from "@/components/ui/Card";
import { Icon } from "@/components/ui/Icon";
import { TextLink } from "@/components/ui/TextLink";
import type { Recommendations } from "@/lib/queries/recommend";
import { RecCard } from "./RecCard";

const SHOWN = 2;

/**
 * The coach's own home feed: the best one or two recommended openings, compact, with a link to the full
 * section on /jobs. Only the signed-in coach sees it (the feed is the coach's own page). When nothing
 * fits, it says so in one line rather than padding the feed.
 */
export function FeedRecommended({ recs }: { recs: Recommendations }) {
  const good = recs.items.filter((i) => i.rec.good);
  const worth = recs.items.filter((i) => i.rec.shown && !i.rec.good);
  const top = (good.length ? good : worth).slice(0, SHOWN);
  const n = recs.openCount;
  return (
    <Card aria-labelledby="feed-rec-title">
      <div className="px-4 pt-4">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
          <h2 id="feed-rec-title" className="flex items-center gap-1.5 text-body font-semibold text-fg-1">
            <Icon icon={Target} size={14} className="self-center text-fg-2" />
            Recommended openings
          </h2>
          <p className="inline-flex items-center gap-1 text-caption text-fg-3">
            <Icon icon={Lock} size={12} />
            Only you see this
          </p>
        </div>
        <p className="mt-0.5 text-caption text-fg-3">
          {good.length
            ? `${good.length} good ${good.length === 1 ? "fit" : "fits"} for your record among ${n} open postings`
            : top.length
              ? `No close match among ${n} open postings yet; ${top.length === 1 ? "this one partly matches" : "these partly match"} your record`
              : `No close match among ${n} open postings. Few public-college postings are open at once.`}
        </p>
      </div>
      {top.length > 0 && (
        <ul className="divide-y divide-divider">
          {top.map((it) => (
            <li key={String(it.rec.jobId)}>
              <RecCard item={it} compact />
            </li>
          ))}
        </ul>
      )}
      <CardFooter className="mx-4 mb-3">
        <TextLink href={top.length ? "/jobs#recommended" : "/jobs?recs=all#recommended"} arrow target24 className="text-small">
          {top.length ? "All recommended openings" : "See every opening, ranked for you"}
        </TextLink>
      </CardFooter>
    </Card>
  );
}
