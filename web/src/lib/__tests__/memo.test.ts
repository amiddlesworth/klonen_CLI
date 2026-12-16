import { afterEach, describe, expect, it, vi } from "vitest";
import { clearMemo, memoize } from "../memo";

afterEach(() => {
  clearMemo("test:");
  vi.useRealTimers();
});

describe("memoize", () => {
  it("derives once within the ttl", async () => {
    const derive = vi.fn(async () => 42);
    const get = memoize("test:once", 60, derive);
    expect(await get()).toBe(42);
    expect(await get()).toBe(42);
    expect(derive).toHaveBeenCalledTimes(1);
  });

  it("shares one in-flight derivation between concurrent callers", async () => {
    let resolve!: (n: number) => void;
    const derive = vi.fn(() => new Promise<number>((r) => (resolve = r)));
    const get = memoize("test:inflight", 60, derive);
    const a = get();
    const b = get();
    resolve(7);
    expect(await Promise.all([a, b])).toEqual([7, 7]);
    expect(derive).toHaveBeenCalledTimes(1);
  });

  it("drops a failed derivation so the next call retries", async () => {
    const derive = vi.fn().mockRejectedValueOnce(new Error("db down")).mockResolvedValue(3);
    const get = memoize("test:retry", 60, derive);
    await expect(get()).rejects.toThrow("db down");
    expect(await get()).toBe(3);
    expect(derive).toHaveBeenCalledTimes(2);
  });

  it("serves the stale value while one refresh runs, then the fresh one", async () => {
    vi.useFakeTimers();
    let n = 0;
    const derive = vi.fn(async () => ++n);
    const get = memoize("test:stale", 10, derive);
    expect(await get()).toBe(1);
    vi.advanceTimersByTime(11_000);
    expect(await get()).toBe(1); // stale, refresh started
    await Promise.resolve();
    expect(await get()).toBe(2);
    expect(derive).toHaveBeenCalledTimes(2);
  });
});
