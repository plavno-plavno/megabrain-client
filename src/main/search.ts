import { randomUUID } from "node:crypto";
import {
  SearchContextInput,
  SearchContextReply,
  SearchQueryInput,
  SearchResultsReply,
  type SearchContextResult,
  type SearchResults,
} from "../shared/search.js";
import type { RequestChannel } from "./core.js";

/** Search operation error for the UI: protocol code (`offline`, `timeout`, `unavailable`, `invalid_response`, server code) and message. */
export class WorkspaceSearchError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "WorkspaceSearchError";
  }
}

export interface WorkspaceSearchOptions {
  /** Send a gateway frame; returns false when disconnected. */
  readonly send: (m: Record<string, unknown>) => boolean;
  readonly timeoutMs?: number;
}

type SearchReply = SearchResultsReply | SearchContextReply;
type Pending = {
  readonly expect: SearchReply["type"];
  readonly resolve: (r: SearchReply) => void;
  readonly reject: (e: Error) => void;
  readonly timer: NodeJS.Timeout;
};

const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_LIMIT = 20;
const DEFAULT_OFFSET = 0;
const DEFAULT_RADIUS = 25;

/**
 * Out-of-band gateway channel for workspace search (`search.query` / `search.context`).
 * Purely in-memory correlation with zero on-disk caching of queries, snippets, or message context.
 */
export class WorkspaceSearch implements RequestChannel {
  private readonly pending = new Map<string, Pending>();

  constructor(private readonly o: WorkspaceSearchOptions) {}

  get pendingCount(): number {
    return this.pending.size;
  }

  onRaw(raw: unknown): boolean {
    const obj = raw as { type?: unknown; requestId?: unknown } | null;
    const type = obj?.type;
    if (type !== "search.results" && type !== "search.context.result") return false;

    const rawId = typeof obj?.requestId === "string" ? obj.requestId : undefined;
    const parsed = type === "search.results" ? SearchResultsReply.safeParse(raw) : SearchContextReply.safeParse(raw);
    if (!parsed.success) {
      if (rawId) {
        const p = this.pending.get(rawId);
        if (p) {
          this.pending.delete(rawId);
          clearTimeout(p.timer);
          p.reject(new WorkspaceSearchError("invalid_response", `invalid ${type} payload`));
        }
      }
      return true;
    }

    const p = this.pending.get(parsed.data.requestId);
    if (p) {
      this.pending.delete(parsed.data.requestId);
      clearTimeout(p.timer);
      if (parsed.data.type === p.expect) {
        p.resolve(parsed.data);
      } else {
        p.reject(new WorkspaceSearchError("invalid_response", `unexpected ${parsed.data.type}`));
      }
    }
    return true;
  }

  onError(e: { code: string; message: string; ref?: string }): boolean {
    const p = e.ref ? this.pending.get(e.ref) : undefined;
    if (!p || !e.ref) return false;
    this.pending.delete(e.ref);
    clearTimeout(p.timer);
    p.reject(new WorkspaceSearchError(e.code, e.message));
    return true;
  }

  abortAll(reason: string): void {
    for (const [id, p] of this.pending) {
      clearTimeout(p.timer);
      this.pending.delete(id);
      p.reject(new WorkspaceSearchError("unavailable", reason));
    }
  }

  async query(input: SearchQueryInput): Promise<SearchResults> {
    const parsed = SearchQueryInput.parse(input);
    const reply = await this.request(
      {
        type: "search.query",
        query: parsed.query,
        ...(parsed.types ? { types: parsed.types } : {}),
        ...(parsed.spaceId ? { spaceId: parsed.spaceId } : {}),
        limit: parsed.limit ?? DEFAULT_LIMIT,
        offset: parsed.offset ?? DEFAULT_OFFSET,
      },
      "search.results",
    );
    return {
      query: reply.query,
      totalByCategory: reply.totalByCategory,
      hits: reply.hits,
      hasMore: reply.hasMore,
    };
  }

  async context(input: SearchContextInput): Promise<SearchContextResult> {
    const parsed = SearchContextInput.parse(input);
    const reply = await this.request(
      {
        type: "search.context",
        scope: parsed.scope,
        ...(parsed.spaceId ? { spaceId: parsed.spaceId } : {}),
        ...(parsed.conversationId ? { conversationId: parsed.conversationId } : {}),
        ...(parsed.threadId ? { threadId: parsed.threadId } : {}),
        messageId: parsed.messageId,
        ...(parsed.seq !== undefined ? { seq: parsed.seq } : {}),
        radius: parsed.radius ?? DEFAULT_RADIUS,
      },
      "search.context.result",
    );
    return {
      scope: reply.scope,
      ...(reply.spaceId ? { spaceId: reply.spaceId } : {}),
      ...(reply.conversationId ? { conversationId: reply.conversationId } : {}),
      ...(reply.threadId ? { threadId: reply.threadId } : {}),
      focusMessageId: reply.focusMessageId,
      messages: reply.messages,
      hasOlder: reply.hasOlder,
      hasNewer: reply.hasNewer,
    };
  }

  private request<T extends SearchReply["type"]>(
    m: { type: string } & Record<string, unknown>,
    expect: T,
  ): Promise<Extract<SearchReply, { type: T }>> {
    const requestId = `s-${randomUUID()}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        reject(new WorkspaceSearchError("timeout", "no response from the server"));
      }, this.o.timeoutMs ?? DEFAULT_TIMEOUT_MS);

      this.pending.set(requestId, {
        expect,
        resolve: (r) => resolve(r as Extract<SearchReply, { type: T }>),
        reject,
        timer,
      });

      if (!this.o.send({ ...m, requestId })) {
        clearTimeout(timer);
        this.pending.delete(requestId);
        reject(new WorkspaceSearchError("offline", "no connection to the server"));
      }
    });
  }
}
