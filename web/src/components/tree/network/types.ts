/*
 * The network explorer's data (/in/[slug]/tree?view=network): computed on the server
 * (lib/queries/connections.ts getNetworkExplorer), laid out and explored on the client. Kept compact:
 * an FBS coach's three degrees can hold several hundred people.
 */
import type { RangePart } from "@/components/tree/years";
import type { NetworkOptions } from "./url";

/** A program, in the explorer's table. */
export type NetOrg = { slug: string; short: string; name: string; inRegistry: boolean };

/** The link between a person and the one they hang from: where (org index), when and how. */
export type NetHop = {
  org: number;
  /** Compact range pieces ("2018" "–" "19"; "Current"); empty when the source pins no years. */
  years: RangePart[];
  /** The years in words ("2018–2019, 2 seasons (2018 inferred)"). */
  yearsLabel: string;
  /** Why a dotted year is dotted. */
  reasons: string[];
  /** "Ian was head coach", "same staff", "you were head coach". */
  relation: string;
  /** Other runs the two share. */
  more: number;
};

/** Which side of the centre a 1st-degree person sits on: worked under (up), alongside, coached under (down). */
export type NetSide = "up" | "side" | "down";

export type NetNode = {
  id: string;
  slug: string;
  name: string;
  first: string;
  title: string | null;
  /** Current program (org index), for path mode by school. */
  org: number | null;
  roleGroup: string | null;
  degree: 0 | 1 | 2 | 3;
  parent: string | null;
  hop: NetHop | null;
  side: NetSide | null;
  /** Children drawn when this person is expanded, strongest first. */
  children: string[];
  /** Children left out by the caps. */
  hidden: number;
  /** Strength of the route from the centre (orders school targets like "Your way in"). */
  strength: number;
};

export type NetworkData = {
  centerId: string;
  /** The signed-in coach, when they appear in this network (their node gets the Iris ring). */
  viewerId: string | null;
  /** The signed-in coach's degree from the centre (null: not within three steps, or no coach signed in). */
  viewerDegree: 1 | 2 | 3 | null;
  /** The centre is the signed-in coach: path mode runs here. */
  centerIsViewer: boolean;
  nodes: NetNode[];
  orgs: NetOrg[];
  /** Everyone within reach at each degree, before the caps ([1st, 2nd, 3rd]). */
  totals: [number, number, number];
  /** Programs for the school filter (with links in this network), most links first. */
  schools: NetOrg[];
  /** Seasons the era filter offers. */
  seasons: { min: number; max: number };
  options: NetworkOptions;
  /** The path target from the URL, resolved to a person in `nodes` (null when unreachable). */
  pathTarget: string | null;
  /** The URL named a path target that isn't within three steps. */
  pathMissing: string | null;
  /** Any dotted year in the data (the page explains the mark once). */
  anyInferred: boolean;
};
