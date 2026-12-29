/**
 * Lightweight in-memory SWR/TTL query cache for renderer IPC calls (`contexts.active`, `contexts.list`, `spaces.list`).
 * Deduplicates in-flight requests, bounds fan-out concurrency (`mapWithConcurrency`), supports prefix invalidation
 * after mutations, and clears completely on logout / session change. Never persists anything to disk.
 */
export const CONTEXTS_CACHE_PREFIX = "contexts:";
export const SPACES_CACHE_PREFIX = "spaces:";
export const SPACES_LIST_KEY = "spaces:list";

export const DEFAULT_ACTIVE_CONTEXTS_TTL_MS = 10_000;
export const DEFAULT_CONTEXTS_LIST_TTL_MS = 15_000;
export const DEFAULT_SPACES_LIST_TTL_MS = 15_000;
export const DEFAULT_STALE_WINDOW_MS = 60_000;
export const DEFAULT_CONCURRENCY_LIMIT = 4;

export function contextsListKey(spaceId?: string, includeShared?: boolean): string {
  return `contexts:list:${spaceId ?? "personal"}:${includeShared ? "shared" : "own"}`;
}

export function activeContextsKey(opts?: {
  readonly spaceId?: string;
  readonly threadId?: string;
  readonly conversationId?: string;
}): string {
  return `contexts:active:${opts?.spaceId ?? "personal"}:${opts?.threadId ?? ""}:${opts?.conversationId ?? ""}`;
}

export interface QueryFetchOptions<T> {
  readonly ttlMs: number;
  readonly staleWhileRevalidateMs?: number;
  readonly onRevalidate?: (fresh: T) => void;
}

interface CacheRecord<T> {
  readonly value: T;
  readonly freshUntil: number;
  readonly staleUntil: number;
  readonly generation: number;
}

export class QueryCache {
  private readonly entries = new Map<string, CacheRecord<unknown>>();
  private readonly inFlight = new Map<string, Promise<unknown>>();
  private readonly now: () => number;
  private generation = 0;
  private apiScope: object | undefined;

  constructor(opts: { readonly now?: () => number } = {}) {
    this.now = opts.now ?? (() => Date.now());
  }

  /** Automatically resets cache if a test harness replaces `window.megabrain` with a new mock object. */
  syncApiScope(scope: object | undefined): void {
    if (scope && this.apiScope && this.apiScope !== scope) {
      this.clear();
    }
    this.apiScope = scope;
  }

  get size(): number {
    return this.entries.size;
  }

  getOrFetch<T>(key: string, fetcher: () => Promise<T>, opts: QueryFetchOptions<T>): Promise<T> {
    const ts = this.now();
    const hit = this.entries.get(key) as CacheRecord<T> | undefined;
    if (hit && ts < hit.freshUntil) {
      return Promise.resolve(hit.value);
    }

    const swrMs = opts.staleWhileRevalidateMs ?? DEFAULT_STALE_WINDOW_MS;
    if (hit && ts < hit.staleUntil) {
      // Stale-while-revalidate: return stale value immediately, trigger deduplicated background refresh.
      void this.runFetch(key, fetcher, opts.ttlMs, swrMs).then(
        (fresh) => {
          opts.onRevalidate?.(fresh);
        },
        () => undefined,
      );
      return Promise.resolve(hit.value);
    }

    return this.runFetch(key, fetcher, opts.ttlMs, swrMs);
  }

  private runFetch<T>(key: string, fetcher: () => Promise<T>, ttlMs: number, swrMs: number): Promise<T> {
    const existing = this.inFlight.get(key) as Promise<T> | undefined;
    if (existing) return existing;

    const startGen = this.generation;
    let raw: Promise<T>;
    try {
      raw = Promise.resolve(fetcher());
    } catch (err) {
      return Promise.reject(err);
    }
    const promise = raw
      .then((value) => {
        // Only commit if not invalidated while in flight.
        if (this.generation === startGen) {
          const doneAt = this.now();
          this.entries.set(key, {
            value,
            freshUntil: doneAt + ttlMs,
            staleUntil: doneAt + ttlMs + swrMs,
            generation: startGen,
          });
        }
        return value;
      })
      .finally(() => {
        if (this.inFlight.get(key) === promise) {
          this.inFlight.delete(key);
        }
      });

    this.inFlight.set(key, promise);
    return promise;
  }

  invalidate(prefix?: string): void {
    this.generation += 1;
    if (!prefix) {
      this.entries.clear();
      this.inFlight.clear();
      return;
    }
    for (const key of [...this.entries.keys()]) {
      if (key.startsWith(prefix)) this.entries.delete(key);
    }
    for (const key of [...this.inFlight.keys()]) {
      if (key.startsWith(prefix)) this.inFlight.delete(key);
    }
  }

  clear(): void {
    this.invalidate();
  }
}

/**
 * Maps over `items` with a bounded concurrency worker pool (default limit = 4), preserving input order.
 */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return [];
  const concurrency = Math.max(1, Math.min(Math.trunc(limit) || DEFAULT_CONCURRENCY_LIMIT, items.length));
  const results = new Array<R>(items.length);
  let nextIdx = 0;

  const runWorker = async () => {
    while (true) {
      const idx = nextIdx++;
      if (idx >= items.length) return;
      results[idx] = await worker(items[idx]!, idx);
    }
  };

  await Promise.all(Array.from({ length: concurrency }, () => runWorker()));
  return results;
}

export const queryCache = new QueryCache();
