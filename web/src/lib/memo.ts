import "server-only";

type Entry<T> = { at: number; value: Promise<T> };
const store = globalThis as unknown as { __cnMemo?: Map<string, Entry<unknown>> };
const entries = (store.__cnMemo ??= new Map());

/**
 * Process-wide memo for derived data that depends only on seeded rows (not on the viewer), kept for
 * `ttlSeconds`. Used where Next's data cache can't help: unstable_cache refuses entries over 2 MB
 * (the season's feed moves are about 4 MB), so it silently re-derived them on every request.
 * A failed derivation is dropped so the next request tries again; a stale entry keeps serving while
 * one refresh runs in the background.
 */
export function memoize<T>(key: string, ttlSeconds: number, derive: () => Promise<T>): () => Promise<T> {
  return () => {
    const hit = entries.get(key) as Entry<T> | undefined;
    const now = Date.now();
    if (hit && now - hit.at < ttlSeconds * 1000) return hit.value;
    const value = derive();
    const entry: Entry<T> = { at: now, value };
    value.catch(() => {
      if (entries.get(key) === entry) entries.delete(key);
    });
    if (hit) {
      // Serve the stale value until the refresh settles.
      value.then(
        () => entries.set(key, entry),
        () => undefined,
      );
      entries.set(key, { at: now, value: hit.value });
      return hit.value;
    }
    entries.set(key, entry);
    return value;
  };
}

/** Drop memoized values whose key starts with `prefix` (tests, seed scripts). */
export function clearMemo(prefix = ""): void {
  for (const k of [...entries.keys()]) if (k.startsWith(prefix)) entries.delete(k);
}
