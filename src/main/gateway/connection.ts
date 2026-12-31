import {ReactionEvent} from "../../shared/interactions.js";
import WebSocket from "ws";
import { ServerMessage, type ClientHello, type ClientMessage } from "@megabrain/contracts";
import { PageProgressEvent } from "../../shared/page-agent.js";
import { QuotaErrorMessage, QuotaExceededEvent } from "../../shared/quotas.js";
import { withExtensions } from "../../shared/space-files.js";
import { parseSpaceStreamKey, PERSONAL_STREAM_KEY, spaceStreamKey, ThreadMessageEvent } from "../../shared/spaces.js";
import { backoffDelay } from "./backoff.js";
import { asMultiCursorStore, type CursorStore, type MultiCursorStore } from "./cursor-store.js";

export type ConnectionState = "idle" | "connecting" | "online" | "offline" | "cert_error" | "unauthorized";
export interface ConnectionStatus {
  readonly state: ConnectionState;
  readonly attempt: number;
  readonly retryInMs?: number;
  readonly error?: string;
}
export type SessionInvalidReason = "expired" | "revoked" | "unauthorized";

export type GatewayMessage = ReactionEvent | ServerMessage | ThreadMessageEvent | PageProgressEvent | QuotaExceededEvent | QuotaErrorMessage;

export interface GatewayThreadSubscription {
  readonly resume?: boolean;
  readonly spaceId: string;
  readonly threadId: string;
  readonly streamKey: string;
}

export interface GatewayConnectionOptions {
  readonly url: string;
  /** Token is fetched at connection time; connection is not opened without a token. */
  readonly token: () => string | undefined;
  /** `client.hello` is assembled at send time with up-to-date folders and tools. */
  readonly hello: () => ClientHello;
  readonly cursor: CursorStore | MultiCursorStore;
  /** Active space thread subscriptions to restore when the connection opens. */
  readonly subscriptions?: () => readonly GatewayThreadSubscription[];
  /** Handle a gateway message. The event cursor is persisted after successful processing. */
  readonly onMessage: (m: GatewayMessage, streamKey: string) => void | false | Promise<void | false>;
  /** Out-of-band message (`files.*`, `threads.*` responses): true if handled and should not propagate further. */
  readonly onRaw?: (raw: unknown) => boolean;
  readonly onStatus?: (s: ConnectionStatus) => void;
  /** Gateway rejected the token: reconnection stopped (spec "Reaction to invalid session"). */
  readonly onSessionInvalid?: (reason: SessionInvalidReason) => void;
  /** Trusted certificate (only for tests and pilot deployments with a custom CA). */
  readonly ca?: string;
  readonly backoff?: { readonly baseMs?: number; readonly maxMs?: number };
}

const CERT_ERRORS = /CERT|SELF_SIGNED|UNABLE_TO_VERIFY|ALTNAME|UNABLE_TO_GET_ISSUER/;
/** Discriminants of `StreamEvent` already validated by `ServerMessage.parse(raw)` on ingress. */
const STREAM_EVENT_TYPES = new Set([
  "message.reactions",
  "assistant.delta",
  "assistant.reset",
  "assistant.message",
  "tool.started",
  "tool.finished",
  "approval.request",
  "approval.resolved",
  "task.update",
  "notification",
]);
/** Events that represent durable checkpoints where debounced cursors MUST be flushed immediately. */
const FLUSH_CHECKPOINT_TYPES = new Set([
  "stream.snapshot",
  "assistant.message",
  "run.finished",
  "run.failed",
  "quota.exceeded",
  "thread.message",
]);

function resolveStreamKey(m: { streamKey?: unknown; spaceId?: unknown; threadId?: unknown }): string {
  if (typeof m.streamKey === "string") {
    if (m.streamKey === PERSONAL_STREAM_KEY) return PERSONAL_STREAM_KEY;
    const p = parseSpaceStreamKey(m.streamKey);
    if (p) return spaceStreamKey(p.spaceId, p.threadId);
  }
  if (typeof m.spaceId === "string" && typeof m.threadId === "string") {
    return spaceStreamKey(m.spaceId, m.threadId);
  }
  return PERSONAL_STREAM_KEY;
}

/**
 * Single main-to-gateway connection: outbound wss, `client.hello` -> `stream.resume { cursor }` +
 * restoration of active `space.subscribe { spaceId, threadId, cursor }`, exponential backoff reconnection,
 * and per-stream deduplication of redelivered events.
 * The client accepts no inbound connections (spec `gateway-connection`).
 */
export class GatewayConnection {
  private ws: WebSocket | undefined;
  private attempt = 0;
  private timer: NodeJS.Timeout | undefined;
  private running = false;
  private status: ConnectionStatus = { state: "idle", attempt: 0 };
  private queue: Promise<void> = Promise.resolve();
  /** Last processed cursors keyed by `streamKey`: redeliveries after reconnect are not shown twice. */
  private readonly seenByStream = new Map<string, Set<string>>();
  private readonly cursorStore: MultiCursorStore;

  constructor(private readonly o: GatewayConnectionOptions) {
    this.cursorStore = asMultiCursorStore(o.cursor);
  }

  get state(): ConnectionStatus {
    return this.status;
  }

  get online(): boolean {
    return this.status.state === "online";
  }

  /** Reset stream deduplication when re-fetching thread history into an empty local conversation. */
  forgetStream(streamKey: string): void {
    this.seenByStream.delete(streamKey);
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.attempt = 0;
    this.connect();
  }

  /** Close connection and stop reconnecting (sign-out, session revocation). */
  stop(): void {
    this.running = false;
    clearTimeout(this.timer);
    this.timer = undefined;
    const ws = this.ws;
    this.ws = undefined;
    if (ws && ws.readyState !== WebSocket.CLOSED) ws.close(1000, "client stop");
    this.setStatus({ state: "idle", attempt: 0 });
    this.queue = this.queue.then(() => this.cursorStore.flush?.()).catch(() => undefined);
  }

  /** Wait for queued incoming events and immediately flush debounced cursors to disk. */
  async flushCursors(): Promise<void> {
    await this.queue.catch(() => undefined);
    await this.cursorStore.flush?.();
  }

  /** Send a message; returns false if disconnected (message is marked unsent). */
  send(m: ClientMessage): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN || this.status.state !== "online") return false;
    this.ws.send(JSON.stringify(m));
    return true;
  }

  /** Send an extended protocol message (`space.subscribe`, `threads.*`, `user.message` in Space, etc.). */
  sendRaw(m: Record<string, unknown>): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN || this.status.state !== "online") return false;
    this.ws.send(JSON.stringify(m));
    return true;
  }

  /** Re-send `client.hello` when folders, policy, or the file access toggle changes. */
  sendHello(): boolean {
    return this.send(this.o.hello());
  }

  private setStatus(s: ConnectionStatus): void {
    this.status = s;
    this.o.onStatus?.(s);
  }

  private connect(): void {
    const token = this.o.token();
    if (!token) {
      this.running = false;
      this.setStatus({ state: "unauthorized", attempt: this.attempt });
      this.o.onSessionInvalid?.("unauthorized");
      return;
    }
    this.setStatus({ state: "connecting", attempt: this.attempt });
    const ws = new WebSocket(this.o.url, ["megabrain.v1"], {
      headers: { authorization: `Bearer ${token}` },
      handshakeTimeout: 15_000,
      ...(this.o.ca ? { ca: this.o.ca } : {}),
    });
    this.ws = ws;
    let invalid: SessionInvalidReason | undefined;
    let certError: string | undefined;

    ws.on("unexpected-response", (_req, res) => {
      if (res.statusCode === 401) invalid = "unauthorized";
      else if (res.statusCode === 403) invalid = "revoked";
      ws.terminate();
    });
    ws.on("open", () => {
      void (async () => {
        if (this.ws !== ws) return;
        this.attempt = 0;
        this.setStatus({ state: "online", attempt: 0 });
        ws.send(JSON.stringify(this.o.hello()));
        const personalCursor = await this.cursorStore.getFor(PERSONAL_STREAM_KEY);
        ws.send(JSON.stringify({ type: "stream.resume", approvalInbox:true, ...(personalCursor ? { cursor: personalCursor } : {}) }));
        for (const sub of this.o.subscriptions?.() ?? []) {
          const cur = sub.resume === false ? undefined : await this.cursorStore.getFor(sub.streamKey);
          ws.send(JSON.stringify({ type: "space.subscribe", pageSize: 50, spaceId: sub.spaceId, threadId: sub.threadId, ...(cur ? { cursor: cur } : {}) }));
        }
      })();
    });
    ws.on("message", (data) => {
      let parsed: GatewayMessage;
      let raw: unknown;
      try {
        raw = JSON.parse(data.toString());
        // `files.*`, `threads.*` responses and access events go to channel handlers.
        if (this.o.onRaw?.(raw)) return;
        if ((raw as {type?:unknown}|null)?.type==="message.reactions") {
          parsed=ReactionEvent.parse(raw);
        } else if ((raw as { type?: unknown } | null)?.type === "thread.message") {
          const tm = ThreadMessageEvent.safeParse(raw);
          if (!tm.success) return;
          parsed = withExtensions(tm.data, raw);
        } else if ((raw as { type?: unknown } | null)?.type === "page.progress") {
          const pp = PageProgressEvent.safeParse(raw);
          if (!pp.success) return;
          parsed = withExtensions(pp.data, raw);
        } else if ((raw as { type?: unknown } | null)?.type === "quota.exceeded") {
          const qe = QuotaExceededEvent.safeParse(raw);
          if (!qe.success) return;
          parsed = withExtensions(qe.data, raw);
        } else if (
          (raw as { type?: unknown; code?: unknown } | null)?.type === "error" &&
          (raw as { code?: unknown } | null)?.code === "quota_exceeded"
        ) {
          const qerr = QuotaErrorMessage.safeParse(raw);
          if (!qerr.success) return;
          parsed = withExtensions(qerr.data, raw);
        } else {
          parsed = withExtensions(ServerMessage.parse(raw), raw);
          if (parsed.type === "stream.snapshot" && typeof raw === "object" && raw) {
            const extra = raw as {historyTag?:unknown;historyUnchanged?:unknown};
            if (typeof extra.historyTag === "string" && /^[a-f0-9]{64}$/.test(extra.historyTag))
              Object.assign(parsed, { historyTag: extra.historyTag });
            if (extra.historyUnchanged === true) Object.assign(parsed, { historyUnchanged: true });
          }
        }
      } catch {
        // Out-of-contract messages are ignored. Exception: `device.call` with an unknown tool
        // (e.g., `fs.write`): the server gets an "unsupported tool" error instead of waiting for a timeout.
        const r = raw as { type?: unknown; callId?: unknown; tool?: unknown; spaceId?: unknown } | undefined;
        if (r?.type === "device.call" && typeof r.callId === "string" && r.callId.length > 0 && r.callId.length <= 200)
          this.send({
            type: "device.result",
            callId: r.callId,
            ok: false,
            error:
              r.spaceId !== undefined
                ? { code: "denied_by_policy", message: "device tools are isolated from collaborative spaces" }
                : { code: "unsupported", message: "tool is not supported on this device" },
          });
        return;
      }
      this.queue = this.queue.then(() => this.process(parsed)).catch(() => undefined);
    });
    ws.on("error", (e: Error & { code?: string }) => {
      if (CERT_ERRORS.test(e.code ?? "") || CERT_ERRORS.test(e.message)) certError = e.code ?? e.message;
    });
    ws.on("close", (code) => {
      if (this.ws !== ws) return;
      this.ws = undefined;
      if (code === 4401) invalid = "expired";
      if (code === 4403) invalid = "revoked";
      if (invalid) {
        this.running = false;
        this.setStatus({ state: "unauthorized", attempt: this.attempt, error: invalid });
        this.o.onSessionInvalid?.(invalid);
        return;
      }
      if (!this.running) return;
      const delay = backoffDelay(this.attempt, this.o.backoff ?? {});
      this.attempt += 1;
      this.setStatus({ state: certError ? "cert_error" : "offline", attempt: this.attempt, retryInMs: delay, ...(certError ? { error: certError } : {}) });
      this.timer = setTimeout(() => this.connect(), delay);
    });
  }

  private async process(m: GatewayMessage): Promise<void> {
    const streamKey = resolveStreamKey(m as { streamKey?: unknown; spaceId?: unknown; threadId?: unknown });
    if (m.type === "thread.message" || m.type === "quota.exceeded") {
      const seen = this.seenSet(streamKey);
      if (seen.has(m.cursor)) return;
      await this.o.onMessage(m, streamKey);
      this.remember(streamKey, m.cursor);
      await this.cursorStore.setFor(streamKey, m.cursor);
      await this.cursorStore.flush?.();
      return;
    }
    if (m.type === "page.progress") {
      if (m.cursor !== undefined) {
        const seen = this.seenSet(streamKey);
        if (seen.has(m.cursor)) return;
        await this.o.onMessage(m, streamKey);
        this.remember(streamKey, m.cursor);
        await this.cursorStore.setFor(streamKey, m.cursor);
      } else {
        await this.o.onMessage(m, streamKey);
      }
      return;
    }
    if (STREAM_EVENT_TYPES.has(m.type) && "cursor" in m && typeof m.cursor === "string") {
      const seen = this.seenSet(streamKey);
      if (seen.has(m.cursor)) return;
      await this.o.onMessage(m, streamKey);
      this.remember(streamKey, m.cursor);
      await this.cursorStore.setFor(streamKey, m.cursor);
      if (FLUSH_CHECKPOINT_TYPES.has(m.type)) {
        await this.cursorStore.flush?.();
      }
      return;
    }
    // Discarded conditional snapshots must not advance the persisted resume cursor.
    if (await this.o.onMessage(m, streamKey) === false) return;
    if (m.type === "stream.snapshot") {
      this.seenByStream.get(streamKey)?.clear();
      await this.cursorStore.setFor(streamKey, m.cursor);
      await this.cursorStore.flush?.();
    } else if (FLUSH_CHECKPOINT_TYPES.has((m as { type: string }).type)) {
      await this.cursorStore.flush?.();
    }
  }

  private seenSet(streamKey: string): Set<string> {
    let s = this.seenByStream.get(streamKey);
    if (!s) {
      s = new Set();
      this.seenByStream.set(streamKey, s);
    }
    return s;
  }

  private remember(streamKey: string, cursor: string): void {
    const s = this.seenSet(streamKey);
    s.add(cursor);
    if (s.size > 2000) s.delete(s.values().next().value as string);
  }
}
