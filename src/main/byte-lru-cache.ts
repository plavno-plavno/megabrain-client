/**
 * Pure in-memory byte-budgeted LRU cache for downloaded workspace buffers (`SpaceActions`).
 * Never writes anything to disk; cleared immediately on logout / session invalidation.
 */
export const DEFAULT_BYTE_LRU_MAX_BYTES = 48 * 1024 * 1024; // 48 MiB (within 32–64 MiB spec budget)
export const DEFAULT_BYTE_LRU_MAX_ENTRY_BYTES = 16 * 1024 * 1024; // 16 MiB single-entry cap
export const DEFAULT_BYTE_LRU_TTL_MS = 5 * 60_000; // 5 minutes

export interface ByteLruCacheOptions {
  readonly maxBytes?: number;
  readonly maxEntryBytes?: number;
  readonly ttlMs?: number;
  readonly now?: () => number;
}

interface CacheEntry {
  readonly bytes: Uint8Array;
  readonly expiresAt: number;
}

export class ByteLruCache {
  private readonly entries = new Map<string, CacheEntry>();
  private readonly maxBytes: number;
  private readonly maxEntryBytes: number;
  private readonly ttlMs: number;
  private readonly now: () => number;
  private usedBytes = 0;

  constructor(opts: ByteLruCacheOptions = {}) {
    this.maxBytes = opts.maxBytes ?? DEFAULT_BYTE_LRU_MAX_BYTES;
    this.maxEntryBytes = opts.maxEntryBytes ?? Math.min(DEFAULT_BYTE_LRU_MAX_ENTRY_BYTES, this.maxBytes);
    this.ttlMs = opts.ttlMs ?? DEFAULT_BYTE_LRU_TTL_MS;
    this.now = opts.now ?? (() => Date.now());
  }

  get totalBytes(): number {
    return this.usedBytes;
  }

  get size(): number {
    return this.entries.size;
  }

  get(key: string): Uint8Array | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt <= this.now()) {
      this.delete(key);
      return undefined;
    }
    // Refresh LRU recency and return a defensive copy so callers wiping buffers (e.g. PagePreviewManager.fill(0))
    // cannot corrupt the cached entry in place.
    this.entries.delete(key);
    this.entries.set(key, entry);
    return new Uint8Array(entry.bytes);
  }

  set(key: string, bytes: Uint8Array): void {
    const len = bytes.byteLength;
    if (len > this.maxEntryBytes || len > this.maxBytes) {
      this.delete(key);
      return;
    }
    this.delete(key);
    this.evictExpired();
    while (this.usedBytes + len > this.maxBytes && this.entries.size > 0) {
      const oldestKey = this.entries.keys().next().value as string | undefined;
      if (oldestKey === undefined) break;
      this.delete(oldestKey);
    }
    this.entries.set(key, { bytes: new Uint8Array(bytes), expiresAt: this.now() + this.ttlMs });
    this.usedBytes += len;
  }

  delete(key: string): boolean {
    const existing = this.entries.get(key);
    if (!existing) return false;
    this.entries.delete(key);
    this.usedBytes = Math.max(0, this.usedBytes - existing.bytes.byteLength);
    existing.bytes.fill(0);
    return true;
  }

  deleteByPrefix(prefix: string): void {
    for (const key of [...this.entries.keys()]) {
      if (key.startsWith(prefix)) {
        this.delete(key);
      }
    }
  }

  clear(): void {
    for (const entry of this.entries.values()) {
      entry.bytes.fill(0);
    }
    this.entries.clear();
    this.usedBytes = 0;
  }

  private evictExpired(): void {
    const ts = this.now();
    for (const [key, entry] of [...this.entries.entries()]) {
      if (entry.expiresAt <= ts) {
        this.delete(key);
      }
    }
  }
}
