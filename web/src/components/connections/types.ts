/*
 * What the connection queries hand to the cards and the network explorer: plain, serializable views, so a
 * client component can take them as props. Words live in copy.ts.
 */
import type { RangePart } from "@/components/tree/years";
import type { EdgeKind } from "./graph";

export type PersonView = {
  id: string;
  slug: string;
  name: string;
  firstName: string;
  /** Current title as the staff directory lists it. */
  title: string | null;
  roleGroup: string | null;
  org: { slug: string; shortName: string; inRegistry: boolean } | null;
  claimed: boolean;
};

/** Where and when two people were on the same staff (one hop of a route). */
export type HopView = {
  org: { id: string; slug: string; shortName: string; name: string; inRegistry: boolean };
  kind: EdgeKind;
  /** Who was the head coach, for "worked_under" runs. */
  headId: string | null;
  /** What the years can honestly show (lib/queries/connections.ts reads both people's stints). */
  years: {
    kind: "range" | "current" | "none";
    /** Compact pieces: "2018" "–" "19"; inferred pieces carry the dotted mark. */
    parts: RangePart[];
    /** In words for screen readers and labels: "2018–2019, 2 seasons (2018 inferred)". */
    label: string;
    /** Why a dotted year is dotted, quoting the bio. */
    reasons: string[];
  };
  /** Other runs the same two people share (another program, or another stint). */
  moreRuns: number;
};

/** A route from the viewer: people[0] is the viewer, hops[i] joins people[i] and people[i + 1]. */
export type RouteView = { people: PersonView[]; hops: HopView[]; strength: number };

export type Degree = 1 | 2 | 3;

/** One person on a program's current staff and the best ways to reach them. */
export type WayInTarget = { person: PersonView; degree: Degree; routes: RouteView[] };

export type WayIn = {
  /** Staff listed at the program now (the program page's count). */
  staffCount: number;
  /** Everyone on that staff the viewer can reach in three steps, best first. */
  targets: WayInTarget[];
  byDegree: Record<Degree, number>;
  /** The viewer is on this staff. */
  viewerOnStaff: boolean;
};

export type HowConnected = {
  degree: Degree | null;
  /** The strongest shortest routes (each through a different person where possible). */
  routes: RouteView[];
  /** People both have shared a staff with, the strongest first (up to 3), and how many in all. */
  mutuals: RouteView[];
  mutualCount: number;
};
