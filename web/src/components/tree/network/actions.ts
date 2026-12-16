"use server";
import { getNetworkRoutes } from "@/lib/queries/connections";
import type { RouteView } from "@/components/connections/types";
import { readNetworkOptions, type NetworkOptions } from "./url";

const ID = /^[A-Za-z0-9_-]{1,160}$/;

/**
 * The strongest shortest routes from the explorer's centre to a coach (up to three, through different
 * people where possible), with the same filters as the drawing. Read-only: every link comes from public
 * staff data, and the explorer is public. The panel lists the routes the drawing doesn't show.
 */
export async function networkRoutes(centerId: string, targetId: string, options: NetworkOptions): Promise<RouteView[]> {
  if (!ID.test(centerId) || !ID.test(targetId) || centerId === targetId) return [];
  const o = readNetworkOptions({
    from: options?.from ? String(options.from) : undefined,
    to: options?.to ? String(options.to) : undefined,
    school: options?.school ?? undefined,
  });
  return getNetworkRoutes(centerId, targetId, { ...o, path: null }).catch(() => []);
}
