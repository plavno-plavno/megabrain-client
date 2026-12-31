import { expect, it, vi } from "vitest";
import type { MegabrainApi } from "./api";
import { SpaceStartup } from "./space-startup";

it("reuses just one pending preview for one opening, without opening any thread",async () => {
  const client = {getSpace:vi.fn(async () => ({ok:true})),listThreads:vi.fn(async () => ({ok:true})),openThread:vi.fn()};
  const cache = new SpaceStartup();
  cache.prime(client as unknown as MegabrainApi,"a");
  cache.prime(client as unknown as MegabrainApi,"a");
  expect(cache.take("b")).toBeUndefined();
  expect(await cache.take("a")?.threads).toMatchObject({ok:true});
  expect(cache.take("a")).toBeUndefined();
  expect(client.getSpace).toHaveBeenCalledOnce();
  expect(client.listThreads).toHaveBeenCalledOnce();
  expect(client.openThread).not.toHaveBeenCalled();
});
it("drops expired requests and bounds hints by session",async () => {
  vi.useFakeTimers();
  try {
    const cache = new SpaceStartup();
    cache.prime({getSpace:async()=>({ok:true}),listThreads:async()=>({ok:true})} as unknown as MegabrainApi,"s");
    await vi.advanceTimersByTimeAsync(2001);
    expect(cache.take("s")).toBeUndefined();
    for(let i=0;i<11;i++) cache.remember(String(i),"t");
    expect(cache.hint("0")).toBeUndefined();
    expect(cache.hint("10")).toBe("t");
    expect(new SpaceStartup().hint("10")).toBeUndefined();
  } finally { vi.useRealTimers(); }
});
