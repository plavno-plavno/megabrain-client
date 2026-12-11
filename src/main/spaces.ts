import { randomUUID } from "node:crypto";
import {
  ArtifactPinnedReply,
  SpaceAccessNotice,
  SpacesUnreadSnapshot,
  ThreadActivityEvent,
  ThreadNotifyModeUpdated,
  ThreadReadersResult,
  ThreadReadWatermarkEvent,
  ThreadsReply,
  resolveSpaceMember,
  type ArtifactPinnedReply as ArtifactPinnedReplyType,
  type SpaceDetails,
  type SpaceDirectory,
  type SpaceRole,
  type SpaceRoster,
  type SpaceSummary,
  type SpaceUnreadSummary,
  type ThreadActivityEvent as ThreadActivityEventType,
  type ThreadNotifyMode,
  type ThreadReaderView,
  type ThreadReadWatermarkEvent as ThreadReadWatermarkEventType,
  type ThreadSummary,
} from "../shared/spaces.js";
import type { CortexApi } from "./session/cortex-api.js";

export class SpacesError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "SpacesError";
  }
}

export interface SpacesServiceOptions {
  readonly cortex: Pick<
    CortexApi,
    "listSpaces" | "getSpace" | "createSpace" | "addSpaceMember" | "updateSpaceMemberRole" | "removeSpaceMember" | "getSpaceDirectory"
  >;
  readonly token: () => string | undefined;
  readonly send: (m: Record<string, unknown>) => boolean;
  readonly onSpaceRevoked?: (notice: { spaceId: string; reason: "member_removed" | "role_changed" | "archived"; role?: SpaceRole }) => void;
  readonly onThreadActivity?: (event: ThreadActivityEventType) => void;
  readonly onThreadReadWatermark?: (event: ThreadReadWatermarkEventType) => void;
  readonly onThreadDeletedActivity?: (event: { spaceId: string; threadId: string }) => void;
  readonly timeoutMs?: number;
}

type PendingReply = {
  resolve: (
    r:
      | ThreadsReply
      | ArtifactPinnedReplyType
      | import("../shared/spaces.js").SpacesUnreadSnapshot
      | import("../shared/spaces.js").ThreadReadersResult
      | import("../shared/spaces.js").ThreadNotifyModeUpdated,
  ) => void;
  reject: (e: Error) => void;
  timer: NodeJS.Timeout;
};

/**
 * Shared spaces and threads service: combines the Cortex REST API (spaces, members, roster)
 * with gateway requests (`threads.*`, `artifacts.pin`), and handles permission revocation events.
 */
export class SpacesService {
  private readonly pending = new Map<string, PendingReply>();
  private readonly spaceCache = new Map<string, { title: string; role: SpaceRole; details?: SpaceDetails }>();
  private readonly threadTitles = new Map<string, string>();

  constructor(private readonly o: SpacesServiceOptions) {}

  roleOf(spaceId: string): SpaceRole | undefined {
    return this.spaceCache.get(spaceId)?.role;
  }

  titleOf(spaceId: string): string | undefined {
    return this.spaceCache.get(spaceId)?.title;
  }

  threadTitleOf(spaceId: string, threadId: string): string | undefined {
    return this.threadTitles.get(`${spaceId}:${threadId}`);
  }

  /** Cached space member profile (name and role for local message rendering). */
  memberOf(spaceId: string, userId: string): SpaceDetails["members"][number] | undefined {
    return resolveSpaceMember(this.spaceCache.get(spaceId)?.details?.members, userId);
  }

  /** Incoming gateway message: `threads.*` / `artifact.pinned` responses and `space.*` notifications. */
  onRaw(raw: unknown): boolean {
    const type = (raw as { type?: unknown } | null)?.type;
    if (typeof type !== "string") return false;

    if (type.startsWith("space.")) {
      const notice = SpaceAccessNotice.safeParse(raw);
      if (!notice.success) return false;
      const n = notice.data;
      if (n.type === "space.member_removed") {
        this.spaceCache.delete(n.spaceId);
        this.o.onSpaceRevoked?.({ spaceId: n.spaceId, reason: "member_removed" });
      } else if (n.type === "space.archived") {
        this.spaceCache.delete(n.spaceId);
        this.o.onSpaceRevoked?.({ spaceId: n.spaceId, reason: "archived" });
      } else if (n.type === "space.member_role_changed") {
        const cached = this.spaceCache.get(n.spaceId);
        if (cached) {
          this.spaceCache.set(n.spaceId, { ...cached, role: n.role });
        }
        this.o.onSpaceRevoked?.({ spaceId: n.spaceId, reason: "role_changed", role: n.role });
      }
      return true;
    }

    if (type === "threads.listing" || type === "thread.created" || type === "thread.transcript" || type === "thread.deleted") {
      const parsed = ThreadsReply.safeParse(raw);
      if (!parsed.success) return true;
      const p = this.pending.get(parsed.data.requestId);
      if (p) {
        this.pending.delete(parsed.data.requestId);
        clearTimeout(p.timer);
        p.resolve(parsed.data);
      }
      return true;
    }

    if (type === "artifact.pinned") {
      const parsed = ArtifactPinnedReply.safeParse(raw);
      if (!parsed.success) return true;
      const p = this.pending.get(parsed.data.requestId);
      if (p) {
        this.pending.delete(parsed.data.requestId);
        clearTimeout(p.timer);
        p.resolve(parsed.data);
      }
      return true;
    }

    if (type === "spaces.unread.snapshot") {
      const parsed = SpacesUnreadSnapshot.safeParse(raw);
      if (!parsed.success) return true;
      const p = parsed.data.requestId ? this.pending.get(parsed.data.requestId) : undefined;
      if (p && parsed.data.requestId) {
        this.pending.delete(parsed.data.requestId);
        clearTimeout(p.timer);
        p.resolve(parsed.data);
      }
      return true;
    }

    if (type === "thread.readers.result") {
      const parsed = ThreadReadersResult.safeParse(raw);
      if (!parsed.success) return true;
      const p = this.pending.get(parsed.data.requestId);
      if (p) {
        this.pending.delete(parsed.data.requestId);
        clearTimeout(p.timer);
        p.resolve(parsed.data);
      }
      return true;
    }

    if (type === "thread.notify_mode.updated") {
      const parsed = ThreadNotifyModeUpdated.safeParse(raw);
      if (!parsed.success) return true;
      const p = this.pending.get(parsed.data.requestId);
      if (p) {
        this.pending.delete(parsed.data.requestId);
        clearTimeout(p.timer);
        p.resolve(parsed.data);
      }
      return true;
    }

    if (type === "thread.activity") {
      const parsed = ThreadActivityEvent.safeParse(raw);
      if (parsed.success) this.o.onThreadActivity?.(parsed.data);
      return true;
    }

    if (type === "thread.read_watermark") {
      const parsed = ThreadReadWatermarkEvent.safeParse(raw);
      if (parsed.success) this.o.onThreadReadWatermark?.(parsed.data);
      return true;
    }

    if (type === "thread.deleted_activity") {
      const msg = raw as { spaceId?: unknown; threadId?: unknown };
      if (typeof msg.spaceId === "string" && typeof msg.threadId === "string") {
        this.o.onThreadDeletedActivity?.({ spaceId: msg.spaceId, threadId: msg.threadId });
      }
      return true;
    }

    return false;
  }

  onError(e: { code: string; message: string; ref?: string }): boolean {
    const p = e.ref ? this.pending.get(e.ref) : undefined;
    if (!p || !e.ref) return false;
    this.pending.delete(e.ref);
    clearTimeout(p.timer);
    p.reject(new SpacesError(e.code, e.message));
    return true;
  }

  abortAll(reason: string): void {
    for (const [id, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(new SpacesError("unavailable", reason));
      this.pending.delete(id);
    }
  }

  private requireToken(): string {
    const t = this.o.token();
    if (!t) throw new SpacesError("signed_out", "Войдите в учётную запись");
    return t;
  }

  private rememberSummary(s: SpaceSummary): void {
    const prev = this.spaceCache.get(s.id);
    this.spaceCache.set(s.id, { title: s.title, role: s.role, ...(prev?.details ? { details: prev.details } : {}) });
  }

  private rememberDetails(d: SpaceDetails): SpaceDetails {
    this.spaceCache.set(d.id, { title: d.title, role: d.role, details: d });
    return d;
  }

  async listSpaces(): Promise<SpaceSummary[]> {
    const list = await this.o.cortex.listSpaces(this.requireToken());
    for (const s of list) this.rememberSummary(s);
    return list;
  }

  async getSpace(spaceId: string): Promise<SpaceDetails> {
    return this.rememberDetails(await this.o.cortex.getSpace(this.requireToken(), spaceId));
  }

  async createSpace(req: { title: string; description?: string }): Promise<SpaceDetails> {
    return this.rememberDetails(await this.o.cortex.createSpace(this.requireToken(), req));
  }

  async listMembers(spaceId: string) {
    return (await this.getSpace(spaceId)).members;
  }

  async addMember(spaceId: string, userId: string, role: SpaceRole): Promise<SpaceDetails> {
    return this.rememberDetails(await this.o.cortex.addSpaceMember(this.requireToken(), spaceId, { userId, role }));
  }

  async updateMemberRole(spaceId: string, userId: string, role: SpaceRole): Promise<SpaceDetails> {
    return this.rememberDetails(await this.o.cortex.updateSpaceMemberRole(this.requireToken(), spaceId, userId, role));
  }

  async removeMember(spaceId: string, userId: string): Promise<SpaceDetails> {
    return this.rememberDetails(await this.o.cortex.removeSpaceMember(this.requireToken(), spaceId, userId));
  }

  async getRoster(spaceId: string): Promise<SpaceRoster> {
    const d = await this.getSpace(spaceId);
    return { spaceId: d.id, agents: d.agents, connections: d.connections };
  }

  async getDirectory(req?: { q?: string; departmentId?: number }): Promise<SpaceDirectory> {
    return this.o.cortex.getSpaceDirectory(this.requireToken(), req);
  }

  async listThreads(spaceId: string): Promise<ThreadSummary[]> {
    const r = await this.request({ type: "threads.list", spaceId }, "threads.listing");
    for (const t of r.threads) this.threadTitles.set(`${spaceId}:${t.id}`, t.title);
    return r.threads;
  }

  async createThread(spaceId: string, title: string): Promise<ThreadSummary> {
    const r = await this.request({ type: "threads.create", spaceId, title }, "thread.created");
    this.threadTitles.set(`${spaceId}:${r.thread.id}`, r.thread.title);
    return r.thread;
  }

  async deleteThread(spaceId: string, threadId: string): Promise<void> {
    await this.request({ type: "threads.delete", spaceId, threadId }, "thread.deleted");
    this.threadTitles.delete(`${spaceId}:${threadId}`);
  }

  async syncUnread(): Promise<SpaceUnreadSummary[]> {
    const r = await this.requestAny<import("../shared/spaces.js").SpacesUnreadSnapshot>({ type: "spaces.unread.sync" }, "spaces.unread.snapshot");
    return r.spaces;
  }

  markThreadRead(spaceId: string, threadId: string, seq: number): void {
    this.o.send({ type: "thread.mark_read", spaceId, threadId, seq });
  }

  async listThreadReaders(spaceId: string, threadId: string, seq: number): Promise<ThreadReaderView[]> {
    const r = await this.requestAny<import("../shared/spaces.js").ThreadReadersResult>(
      { type: "thread.readers", spaceId, threadId, seq },
      "thread.readers.result",
    );
    return r.readers;
  }

  async setThreadNotifyMode(spaceId: string, threadId: string, mode: ThreadNotifyMode): Promise<void> {
    await this.requestAny<import("../shared/spaces.js").ThreadNotifyModeUpdated>(
      { type: "thread.notify_mode", spaceId, threadId, mode },
      "thread.notify_mode.updated",
    );
  }

  async pinArtifact(req: { spaceId: string; path: string; pinned: boolean; artifactId?: string; threadId?: string; tags?: string[] }): Promise<ArtifactPinnedReplyType> {
    return this.requestPin({
      type: "artifacts.pin",
      spaceId: req.spaceId,
      artifactId: req.artifactId ?? req.path,
      pinned: req.pinned,
      ...(req.tags ? { tags: req.tags } : {}),
    });
  }

  private requestAny<T extends { type: string }>(m: Record<string, unknown> & { type: string }, expectType: T["type"]): Promise<T> {
    const requestId = `sp-${randomUUID()}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        reject(new SpacesError("timeout", "no response from the server"));
      }, this.o.timeoutMs ?? 30_000);
      this.pending.set(requestId, {
        resolve: (r) =>
          r.type === expectType ? resolve(r as unknown as T) : reject(new SpacesError("internal", `unexpected ${r.type}`)),
        reject,
        timer,
      });
      if (!this.o.send({ ...m, requestId })) {
        clearTimeout(timer);
        this.pending.delete(requestId);
        reject(new SpacesError("offline", "no connection to the server"));
      }
    });
  }

  private request<T extends ThreadsReply["type"]>(m: Record<string, unknown> & { type: string }, expect: T): Promise<Extract<ThreadsReply, { type: T }>> {
    const requestId = `sp-${randomUUID()}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        reject(new SpacesError("timeout", "no response from the server"));
      }, this.o.timeoutMs ?? 30_000);
      this.pending.set(requestId, {
        resolve: (r) =>
          r.type === expect ? resolve(r as Extract<ThreadsReply, { type: T }>) : reject(new SpacesError("internal", `unexpected ${r.type}`)),
        reject,
        timer,
      });
      if (!this.o.send({ ...m, requestId })) {
        clearTimeout(timer);
        this.pending.delete(requestId);
        reject(new SpacesError("offline", "no connection to the server"));
      }
    });
  }

  private requestPin(m: Record<string, unknown> & { type: string }): Promise<ArtifactPinnedReplyType> {
    const requestId = `pin-${randomUUID()}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        reject(new SpacesError("timeout", "no response from the server"));
      }, this.o.timeoutMs ?? 30_000);
      this.pending.set(requestId, {
        resolve: (r) => (r.type === "artifact.pinned" ? resolve(r) : reject(new SpacesError("internal", `unexpected ${r.type}`))),
        reject,
        timer,
      });
      if (!this.o.send({ ...m, requestId })) {
        clearTimeout(timer);
        this.pending.delete(requestId);
        reject(new SpacesError("offline", "no connection to the server"));
      }
    });
  }
}
