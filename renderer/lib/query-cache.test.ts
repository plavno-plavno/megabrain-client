import { describe, expect, it, vi } from "vitest";
import { mapWithConcurrency, QueryCache } from "./query-cache";

describe("QueryCache & mapWithConcurrency", () => {
  it("deduplicates concurrent in-flight requests and serves fresh TTL hits with 0 extra calls", async () => {
    let now = 1_000;
    const cache = new QueryCache({ now: () => now });
    let resolveFetch!: (v: string) => void;
    const fetcher = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          resolveFetch = resolve;
        }),
    );

    const p1 = cache.getOrFetch("contexts:list:personal:own", fetcher, { ttlMs: 15_000 });
    const p2 = cache.getOrFetch("contexts:list:personal:own", fetcher, { ttlMs: 15_000 });
    expect(fetcher).toHaveBeenCalledTimes(1);

    resolveFetch("v1");
    expect(await Promise.all([p1, p2])).toEqual(["v1", "v1"]);

    // Within 15s TTL -> 0 extra fetcher calls.
    now += 5_000;
    expect(await cache.getOrFetch("contexts:list:personal:own", fetcher, { ttlMs: 15_000 })).toBe("v1");
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("supports stale-while-revalidate, prefix invalidation, and full clear on logout", async () => {
    let now = 10_000;
    const cache = new QueryCache({ now: () => now });
    let version = 1;
    const fetcher = vi.fn(async () => `v${version++}`);

    expect(await cache.getOrFetch("contexts:active:p", fetcher, { ttlMs: 10_000, staleWhileRevalidateMs: 30_000 })).toBe("v1");
    expect(await cache.getOrFetch("spaces:list", async () => ["s1"], { ttlMs: 15_000 })).toEqual(["s1"]);

    // Advance past fresh TTL (10s) but within stale window (30s): returns stale v1 immediately and refreshes in background.
    now += 12_000;
    const onRevalidate = vi.fn();
    const staleVal = await cache.getOrFetch("contexts:active:p", fetcher, {
      ttlMs: 10_000,
      staleWhileRevalidateMs: 30_000,
      onRevalidate,
    });
    expect(staleVal).toBe("v1");
    await vi.waitFor(() => expect(onRevalidate).toHaveBeenCalledWith("v2"));
    expect(fetcher).toHaveBeenCalledTimes(2);

    // Prefix invalidation removes only `contexts:*` keys and leaves `spaces:list` intact.
    cache.invalidate("contexts:");
    expect(cache.size).toBe(1);
    expect(await cache.getOrFetch("contexts:active:p", fetcher, { ttlMs: 10_000 })).toBe("v3");
    expect(fetcher).toHaveBeenCalledTimes(3);

    // Full clear (logout) wipes all keys.
    cache.clear();
    expect(cache.size).toBe(0);
  });

  it("mapWithConcurrency caps in-flight tasks at limit (4) and preserves result order", async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const items = Array.from({ length: 20 }, (_, i) => i);

    const out = await mapWithConcurrency(items, 4, async (item) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((r) => setTimeout(r, (item % 3) + 1));
      inFlight -= 1;
      return item * 2;
    });

    expect(maxInFlight).toBeLessThanOrEqual(4);
    expect(maxInFlight).toBeGreaterThan(1);
    expect(out).toEqual(items.map((x) => x * 2));
  });
});
