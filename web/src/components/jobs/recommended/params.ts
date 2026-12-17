/* Recommended openings toggles in the URL (safe on server and client): `?fit=side,up,pay&recs=all`. */
import type { RecFilters } from "@/lib/recommend/score";

export type RecQuery = RecFilters & { all: boolean };

type Params = Record<string, string | string[] | undefined>;

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";

export function parseRecQuery(p: Params): RecQuery {
  const fit = new Set(one(p.fit).split(",").map((s) => s.trim()));
  return { sameSide: fit.has("side"), stepUp: fit.has("up"), hasPay: fit.has("pay"), all: one(p.recs) === "all" };
}

export function hasRecFilters(q: RecQuery): boolean {
  return !!(q.sameSide || q.stepUp || q.hasPay);
}

/** `base` ("/jobs?state=TX" or "/demo/openings") with the toggles applied, anchored on the section. */
export function recHref(base: string, q: RecQuery, patch: Partial<RecQuery> = {}): string {
  const m = { ...q, ...patch };
  const [path, search = ""] = base.split("?");
  const sp = new URLSearchParams(search);
  sp.delete("fit");
  sp.delete("recs");
  const fit = [m.sameSide && "side", m.stepUp && "up", m.hasPay && "pay"].filter(Boolean).join(",");
  if (fit) sp.set("fit", fit);
  if (m.all) sp.set("recs", "all");
  const s = sp.toString();
  return `${path}${s ? `?${s}` : ""}#recommended`;
}

export const REC_TOGGLES: { key: "sameSide" | "stepUp" | "hasPay"; label: string }[] = [
  { key: "sameSide", label: "Same side of ball" },
  { key: "stepUp", label: "Step up only" },
  { key: "hasPay", label: "Has pay info" },
];
