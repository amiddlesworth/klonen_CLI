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

/** Years as a card shows them (tree/TreeRange RangeText reads this). */
export type YearsView = {
  kind: "range" | "current" | "none";
  /** Full pieces, the staff list's words: "2018" "–" "2019", "2025" "–" "Present"; inferred pieces carry the dotted mark. */
  parts: RangePart[];
  /** In words for screen readers and labels: "2018–2019, 2 seasons (2018 inferred)". */
  label: string;
  /** Why a dotted year is dotted, quoting the bio. */
  reasons: string[];
};

/** Where and when two people were on the same staff, or one played for the other (one hop of a route). */
export type HopView = {
  org: { id: string; slug: string; shortName: string; name: string; inRegistry: boolean };
  kind: EdgeKind;
  /** Who was the head coach, for "worked_under" and "played_for" runs. */
  headId: string | null;
  /** What the years can honestly show (lib/queries/connections.ts reads both people's stints). */
  years: YearsView;
  /** Other runs the same two people share (another program, or another stint). */
  moreRuns: number;
};

/** A route from the viewer: people[0] is the viewer, hops[i] joins people[i] and people[i + 1]. */
export type RouteView = { people: PersonView[]; hops: HopView[]; strength: number };

export type Degree = 1 | 2 | 3;

/** One person on a program's current staff and the best ways to reach them. */
export type WayInTarget = { person: PersonView; degree: Degree; routes: RouteView[] };

/** The viewer's own tie to the program, separate from staff overlaps: "You played at George Fox 2014". */
export type WayInTie = { kind: "played" | "coached"; years: YearsView };

/** Someone who coached at the program before (not on the staff now) and the best ways to reach them. */
export type FormerTarget = WayInTarget & { there: YearsView };

export type WayIn = {
  /** Staff listed at the program now (the program page's count). */
  staffCount: number;
  /** Everyone on that staff the viewer can reach in three steps, best first. */
  targets: WayInTarget[];
  byDegree: Record<Degree, number>;
  /** The viewer is on this staff. */
  viewerOnStaff: boolean;
  /** The viewer played or coached at the program. */
  ties: WayInTie[];
  /**
   * When no one on the current staff can be reached (or the staff isn't listed): people who coached there
   * before, within three steps, nearest and most recent first. They worked there and can tell the viewer
   * about the program; they are weaker routes than anyone on the current staff.
   */
  former: FormerTarget[];
  /** How many former coaches there are, and how many of them the viewer can reach (0 when not computed). */
  formerCount: number;
  formerReached: number;
  /**
   * When neither the staff nor anyone who coached there before is within reach: up to three other programs
   * whose current staff the viewer can reach, closest first, so the empty state points somewhere real.
   */
  elsewhere: WayInElsewhere[];
};

/** A program whose current staff the viewer can reach: how many on it, and the nearest degree. */
export type WayInElsewhere = { slug: string; shortName: string; reached: number; nearest: Degree };

/** For an athletic director vetting a candidate: who on their staff has worked with the candidate. */
export type StaffReferences = {
  /** The director's program staff listed now. */
  staffCount: number;
  /** Staff who shared a staff with the candidate (or coached them as players): staff member first, candidate last. */
  direct: RouteView[];
  /** Staff one person away: staff member, the person between, candidate. Strongest first (up to 3). */
  second: RouteView[];
  secondCount: number;
  /** The candidate is on the director's staff now (the card says nothing then). */
  candidateOnStaff: boolean;
};

export type HowConnected = {
  degree: Degree | null;
  /** The strongest shortest routes (each through a different person where possible). */
  routes: RouteView[];
  /** People both have shared a staff with, the strongest first (up to 3), and how many in all. */
  mutuals: RouteView[];
  mutualCount: number;
};
