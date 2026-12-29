/**
 * Mock megabrain-core gateway (task 3.1): client↔gateway protocol per `@megabrain/contracts` 0.1.0 schemas.
 * wss with self-signed certificate, token from `Authorization: Bearer`, `megabrain.v1` subprotocol,
 * event stream with cursors and snapshot, targeted `device.call`, session revocation and expiration, on-demand disconnect.
 * Logs received client messages.
 */
import { createHash } from "node:crypto";
import { createServer as createHttpServer, type Server as HttpServer } from "node:http";
import { createServer, type Server } from "node:https";
import type { AddressInfo } from "node:net";
import { generate } from "selfsigned";
import { WebSocketServer, type WebSocket } from "ws";
import { parseClientMessage, ServerMessage, type ClientMessage, type DeviceCall, type StreamEvent, type StreamEventDraft, type StreamSnapshot } from "@megabrain/contracts";
import type { ShownMessage } from "../../src/shared/conversations.js";
import { QuotaErrorMessage, QuotaExceededEvent, type QuotaExceededDetail } from "../../src/shared/quotas.js";
import type { SearchContextMessage, SearchHit, SearchHitKind, SearchTotalByCategory } from "../../src/shared/search.js";
import type { SpaceFile } from "../../src/shared/space-files.js";

export interface MockSession {
  readonly userId: string;
  readonly deviceId?: string;
}

export interface Received {
  readonly at: number;
  readonly userId: string;
  readonly connectionId: number;
  readonly message: ClientMessage;
}

interface Conn {
  readonly id: number;
  readonly ws: WebSocket;
  readonly token: string;
  readonly session: MockSession;
  deviceId?: string;
  resumed: boolean;
  readonly subscriptions: Set<string>;
}

export interface MockSearchContextEntry {
  readonly scope: "personal" | "space";
  readonly spaceId?: string;
  readonly conversationId?: string;
  readonly threadId?: string;
  readonly focusMessageId: string;
  readonly messages: readonly SearchContextMessage[];
  readonly hasOlder: boolean;
  readonly hasNewer: boolean;
}

export interface MockSearchConfig {
  hits?: readonly SearchHit[];
  contexts?: readonly MockSearchContextEntry[];
  delayMs?: number | ((req: Record<string, unknown>) => number);
  error?: { code: string; message: string } | ((req: Record<string, unknown>) => { code: string; message: string } | undefined);
}

export interface MockConversationsConfig {
  currentId?: string;
  conversations?: ReadonlyArray<{ id: string; title: string; updatedAt: string; messageCount: number; messages: readonly ShownMessage[] }>;
  switchConflict?: boolean | ((conversationId?: string) => boolean);
}

export interface MockStoredFile {
  readonly path: string;
  readonly spaceId?: string;
  readonly bytes: Uint8Array;
  readonly sha256: string;
  readonly mediaType: string;
  readonly createdAt: string;
  readonly author: { readonly user: string; readonly agent?: string; readonly runId?: string };
}

export interface MockFilesConfig {
  readonly enabled: boolean;
  /** Space IDs where writes are rejected with `forbidden` (e.g., viewer role). */
  readonly readonlySpaceIds?: readonly string[];
}

export interface MockGateway {
  readonly url: string;
  /** Server certificate (PEM) — trusted by the client in tests. */
  readonly ca: string;
  readonly received: Received[];
  readonly connections: () => number;
  /** Active token. */
  addToken(token: string, session: MockSession): void;
  /** Revoke session: open connections close with 4403, new ones are rejected with 403. */
  revoke(token: string): void;
  /** Token expired: connections close with 4401, new ones are rejected with 401. */
  expire(token: string): void;
  /** Append an event to the user stream and broadcast it to resumed connections. */
  publish(userId: string, draft: StreamEventDraft): StreamEvent;
  /** Append an extended stream event (e.g. `page.progress` or `tool.finished` with `artifact.page`) to the personal stream. */
  publishExtended(userId: string, draft: Record<string, unknown>, opts?: { cursor?: string | false }): Record<string, unknown>;
  /** Serve a snapshot instead of a gap when the cursor is older than `retainFrom`. */
  setRetainFrom(userId: string, cursorIndex: number, snapshot: Omit<StreamSnapshot, "type" | "cursor">): void;
  /** Append an event to a space thread stream (for subscribed connections). */
  publishThread(spaceId: string, threadId: string, draft: Record<string, unknown>): Record<string, unknown>;
  /** Serve a snapshot for a space thread instead of a gap when the cursor is stale. */
  setThreadRetainFrom(spaceId: string, threadId: string, cursorIndex: number, snapshot: Record<string, unknown>): void;
  /** Send a raw message to all connections of the user. */
  sendToUser(userId: string, payload: Record<string, unknown>): void;
  /** Publish a `quota.exceeded` stream event to personal chat or a Space thread. */
  publishQuotaExceeded(
    userId: string,
    quota: QuotaExceededDetail,
    opts?: { runId?: string; message?: string; spaceId?: string; threadId?: string },
  ): Record<string, unknown>;
  /** Send an immediate gateway `error { code: "quota_exceeded", quota }` frame to the user. */
  sendQuotaError(userId: string, quota: QuotaExceededDetail, opts?: { message?: string; ref?: string }): void;
  /** Targeted command to a device. */
  deviceCall(deviceId: string, call: Omit<DeviceCall, "type">): boolean;
  /** Drop all connections (without a close code, simulating a network failure). */
  drop(): void;
  /** Stop accepting connections; `start` resumes on the same port. */
  stop(): Promise<void>;
  start(): Promise<void>;
  close(): Promise<void>;
  /** Wait for a client message. */
  waitFor<T extends ClientMessage["type"]>(type: T, pred?: (m: Extract<ClientMessage, { type: T }>) => boolean, ms?: number): Promise<Extract<ClientMessage, { type: T }>>;
  /** Wait for a raw client message (including spaces/threads extensions). */
  waitForRaw(type: string, pred?: (m: Record<string, unknown>) => boolean, ms?: number): Promise<Record<string, unknown>>;
  /** Turn handler (e.g., respond with a stream). */
  onUserMessage?: (userId: string, m: Extract<ClientMessage, { type: "user.message" }>) => void;
  /** Raw message handler (for space/thread RPC and thread messages). */
  onConnector?: (command: Record<string, unknown>, space?: string) => unknown;
  onRawMessage?: (sender: { userId: string; connectionId: number }, m: Record<string, unknown>, reply: (payload: Record<string, unknown>) => void) => void;
  /** Configure built-in `search.query` and `search.context` responses. */
  configureSearch(cfg: MockSearchConfig | null): void;
  /** Configure built-in `conversations.*` responses (including `conflict` on `conversations.switch`). */
  configureConversations(cfg: MockConversationsConfig | null): void;
  /** Enable built-in in-memory binary file store for `files.*` (`encoding: "base64"`, `expectedSha256` -> `conflict`). */
  configureFiles(cfg: MockFilesConfig | null): Promise<void>;
  /** Seed or overwrite a file in the built-in mock file store. */
  putFile(path: string, content: Uint8Array | string, opts?: { spaceId?: string; mediaType?: string; author?: { user: string; agent?: string } }): MockStoredFile;
  /** Read a file from the built-in mock file store. */
  getFile(path: string, spaceId?: string): MockStoredFile | undefined;
}

const sendChecked = (ws: WebSocket, m: unknown) => {
  // Mock complies with the contract itself: everything it sends is a valid ServerMessage.
  ws.send(JSON.stringify(ServerMessage.parse(m)));
};

export async function startMockGateway(opts: { port?: number } = {}): Promise<MockGateway> {
  const pems = await generate([{ name: "commonName", value: "localhost" }], {
    notAfterDate: new Date(Date.now() + 2 * 86_400_000),
    keySize: 2048,
    extensions: [
      {
        name: "subjectAltName",
        altNames: [
          { type: 2, value: "localhost" },
          { type: 7, ip: "127.0.0.1" },
        ],
      },
    ],
  });
  const tokens = new Map<string, { session: MockSession; state: "ok" | "revoked" | "expired" }>();
  const streams = new Map<string, StreamEvent[]>();
  const retain = new Map<string, { from: number; snapshot: Omit<StreamSnapshot, "type" | "cursor"> }>();
  const conns = new Set<Conn>();
  const received: Received[] = [];
  let searchCfg: MockSearchConfig | null = null;
  let convCfg: MockConversationsConfig | null = null;
  let filesCfg: MockFilesConfig | null = null;
  const fileStore = new Map<string, MockStoredFile>();
  let fileHttpServer: HttpServer | null = null;
  let fileHttpPort = 0;
  let seq = 0;
  let nextConn = 1;

  const fileStoreKey = (path: string, spaceId?: string) => `${spaceId ?? ""}\0${path}`;
  const toSpaceFile = (f: MockStoredFile): SpaceFile => ({
    path: f.path,
    size: f.bytes.byteLength,
    mediaType: f.mediaType,
    createdAt: f.createdAt,
    sha256: f.sha256,
    author: f.author,
  });
  const ensureFileHttpServer = async () => {
    if (fileHttpServer) return;
    fileHttpServer = createHttpServer((req, res) => {
      const u = new URL(req.url ?? "/", "http://127.0.0.1");
      if (u.pathname !== "/download") {
        res.writeHead(404).end();
        return;
      }
      const path = u.searchParams.get("path") ?? "";
      const spaceId = u.searchParams.get("spaceId") || undefined;
      const stored = fileStore.get(fileStoreKey(path, spaceId));
      if (!stored) {
        res.writeHead(404).end();
        return;
      }
      res.writeHead(200, {
        "content-type": stored.mediaType,
        "content-length": String(stored.bytes.byteLength),
      });
      res.end(Buffer.from(stored.bytes));
    });
    await new Promise<void>((r) => fileHttpServer!.listen(0, "127.0.0.1", r));
    fileHttpPort = (fileHttpServer.address() as AddressInfo).port;
  };

  const streamOf = (u: string) => {
    let s = streams.get(u);
    if (!s) streams.set(u, (s = []));
    return s;
  };

  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: 20 * 1024 * 1024,
    handleProtocols: (p) => (p.has("megabrain.v1") ? "megabrain.v1" : false),
  });
  let server: Server;
  let port = opts.port ?? 0;

  const sendRaw = (ws: WebSocket, m: unknown) => {
    ws.send(JSON.stringify(m));
  };
  const isExtendedSpaceMsg = (m: Record<string, unknown>): boolean => {
    const t = m.type;
    if (
      t === "space.subscribe" ||
      t === "space.unsubscribe" ||
      t === "threads.list" ||
      t === "threads.create" ||
      t === "threads.read" ||
      t === "threads.delete" ||
      t === "threads.mark_read" ||
      t === "threads.readers" ||
      t === "threads.notify_mode" ||
      t === "spaces.unread.sync" ||
      t === "artifacts.pin" ||
      t === "search.query" ||
      t === "search.context" ||
      t === "context.blocks" ||
      t === "context.table" ||
      (typeof t === "string" && (t.startsWith("files.") || t.startsWith("conversations.") || t.startsWith("contexts.")))
    ) {
      return true;
    }
    return "spaceId" in m || "threadId" in m || "streamKey" in m;
  };
  const computeTotalByCategory = (hits: readonly SearchHit[]): SearchTotalByCategory => {
    let spaces = 0;
    let chats = 0;
    let threads = 0;
    let files = 0;
    for (const h of hits) {
      if (h.kind === "space") spaces += 1;
      else if (h.kind === "conversation" || h.kind === "personal_message") chats += 1;
      else if (h.kind === "thread" || h.kind === "thread_message") threads += 1;
      else if (h.kind === "file") files += 1;
    }
    return { spaces, chats, threads, files };
  };
  const replyLater = (ws: WebSocket, payload: Record<string, unknown>, delayMs: number) => {
    const send = () => {
      if (ws.readyState === ws.OPEN) sendRaw(ws, payload);
    };
    if (delayMs > 0) setTimeout(send, delayMs);
    else send();
  };
  const threadStoreKey = (spaceId: string, threadId: string) => `thread:${spaceId}:${threadId}`;
  const threadSubKey = (spaceId: string, threadId: string) => `${spaceId}:${threadId}`;

  const handleMessage = (c: Conn, raw: string) => {
    let rawObj: Record<string, unknown> | undefined;
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) rawObj = parsed as Record<string, unknown>;
    } catch {
      rawObj = undefined;
    }
    if (rawObj && isExtendedSpaceMsg(rawObj)) {
      received.push({ at: Date.now(), userId: c.session.userId, connectionId: c.id, message: rawObj as never });
      const type = rawObj.type;
      if (type === "space.subscribe" && typeof rawObj.spaceId === "string" && typeof rawObj.threadId === "string") {
        const subKey = threadSubKey(rawObj.spaceId, rawObj.threadId);
        const storeKey = threadStoreKey(rawObj.spaceId, rawObj.threadId);
        c.subscriptions.add(subKey);
        const s = streamOf(storeKey);
        const ret = retain.get(storeKey);
        const cursor = typeof rawObj.cursor === "string" ? rawObj.cursor : undefined;
        const idx = cursor ? s.findIndex((e) => e.cursor === cursor) : -1;
        if (ret && (cursor === undefined ? false : idx < ret.from)) {
          const last = s[s.length - 1];
          sendRaw(c.ws, {
            type: "stream.snapshot",
            streamKey: `space:${rawObj.spaceId}:thread:${rawObj.threadId}`,
            spaceId: rawObj.spaceId,
            threadId: rawObj.threadId,
            cursor: last?.cursor ?? "c0",
            ...ret.snapshot,
          });
        } else {
          for (const e of s.slice(idx + 1)) sendRaw(c.ws, e);
        }
      } else if (type === "space.unsubscribe" && typeof rawObj.spaceId === "string" && typeof rawObj.threadId === "string") {
        c.subscriptions.delete(threadSubKey(rawObj.spaceId, rawObj.threadId));
      } else if (type === "user.message") {
        mock.onUserMessage?.(c.session.userId, rawObj as never);
      } else if (type === "search.query" && searchCfg) {
        const requestId = typeof rawObj.requestId === "string" ? rawObj.requestId : "s-0";
        const delayMs = typeof searchCfg.delayMs === "function" ? searchCfg.delayMs(rawObj) : (searchCfg.delayMs ?? 0);
        const err = typeof searchCfg.error === "function" ? searchCfg.error(rawObj) : searchCfg.error;
        if (err) {
          replyLater(c.ws, { type: "error", code: err.code, message: err.message, ref: requestId }, delayMs);
        } else {
          const q = typeof rawObj.query === "string" ? rawObj.query.trim() : "";
          const qLower = q.toLowerCase();
          const spaceIdFilter = typeof rawObj.spaceId === "string" ? rawObj.spaceId : undefined;
          const typesFilter = Array.isArray(rawObj.types) ? new Set(rawObj.types as SearchHitKind[]) : null;
          const limit = typeof rawObj.limit === "number" ? rawObj.limit : 20;
          const offset = typeof rawObj.offset === "number" ? rawObj.offset : 0;
          const baseMatched = (searchCfg.hits ?? []).filter((h) => {
            if (spaceIdFilter && h.spaceId !== spaceIdFilter) return false;
            if (!qLower) return true;
            const hay = `${h.title} ${h.snippet} ${h.filePath ?? ""} ${h.spaceTitle ?? ""} ${h.threadTitle ?? ""} ${h.conversationTitle ?? ""}`.toLowerCase();
            return hay.includes(qLower);
          });
          const totalByCategory = computeTotalByCategory(baseMatched);
          const typed = typesFilter ? baseMatched.filter((h) => typesFilter.has(h.kind)) : baseMatched;
          const page = typed.slice(offset, offset + limit);
          replyLater(
            c.ws,
            {
              type: "search.results",
              requestId,
              query: q,
              totalByCategory,
              hits: page,
              hasMore: offset + page.length < typed.length,
            },
            delayMs,
          );
        }
      } else if (type === "search.context" && searchCfg) {
        const requestId = typeof rawObj.requestId === "string" ? rawObj.requestId : "s-0";
        const delayMs = typeof searchCfg.delayMs === "function" ? searchCfg.delayMs(rawObj) : (searchCfg.delayMs ?? 0);
        const err = typeof searchCfg.error === "function" ? searchCfg.error(rawObj) : searchCfg.error;
        if (err) {
          replyLater(c.ws, { type: "error", code: err.code, message: err.message, ref: requestId }, delayMs);
        } else {
          const scope = rawObj.scope === "space" ? "space" : "personal";
          const msgId = typeof rawObj.messageId === "string" ? rawObj.messageId : "";
          const found = (searchCfg.contexts ?? []).find(
            (e) =>
              e.scope === scope &&
              e.focusMessageId === msgId &&
              (scope === "space" ? e.spaceId === rawObj.spaceId && e.threadId === rawObj.threadId : e.conversationId === rawObj.conversationId),
          );
          if (!found) {
            replyLater(c.ws, { type: "error", code: "not_found", message: "context message not found", ref: requestId }, delayMs);
          } else {
            replyLater(
              c.ws,
              {
                type: "search.context.result",
                requestId,
                scope: found.scope,
                ...(found.spaceId ? { spaceId: found.spaceId } : {}),
                ...(found.conversationId ? { conversationId: found.conversationId } : {}),
                ...(found.threadId ? { threadId: found.threadId } : {}),
                focusMessageId: found.focusMessageId,
                messages: found.messages,
                hasOlder: found.hasOlder,
                hasNewer: found.hasNewer,
              },
              delayMs,
            );
          }
        }
      } else if (type === "conversations.list" && convCfg) {
        const requestId = typeof rawObj.requestId === "string" ? rawObj.requestId : "c-0";
        const list = convCfg.conversations ?? [];
        sendRaw(c.ws, {
          type: "conversations.listing",
          requestId,
          currentId: convCfg.currentId ?? list[0]?.id ?? "conv-default",
          conversations: list.map(({ id, title, updatedAt, messageCount }) => ({ id, title, updatedAt, messageCount })),
        });
      } else if (type === "conversations.read" && convCfg) {
        const requestId = typeof rawObj.requestId === "string" ? rawObj.requestId : "c-0";
        const cid = typeof rawObj.conversationId === "string" ? rawObj.conversationId : "";
        const found = (convCfg.conversations ?? []).find((x) => x.id === cid);
        if (!found) {
          sendRaw(c.ws, { type: "error", code: "not_found", message: "conversation not found", ref: requestId });
        } else {
          sendRaw(c.ws, { type: "conversations.transcript", requestId, conversationId: found.id, messages: found.messages });
        }
      } else if (type === "conversations.switch" && convCfg) {
        const requestId = typeof rawObj.requestId === "string" ? rawObj.requestId : "c-0";
        const cid = typeof rawObj.conversationId === "string" ? rawObj.conversationId : undefined;
        const conflict = typeof convCfg.switchConflict === "function" ? convCfg.switchConflict(cid) : Boolean(convCfg.switchConflict);
        if (conflict) {
          sendRaw(c.ws, { type: "error", code: "conflict", message: "active run in progress", ref: requestId });
        } else {
          const list = convCfg.conversations ?? [];
          const found = cid ? list.find((x) => x.id === cid) : list[0];
          if (cid && !found) {
            sendRaw(c.ws, { type: "error", code: "not_found", message: "conversation not found", ref: requestId });
          } else {
            const targetId = found?.id ?? cid ?? "conv-new";
            convCfg = { ...convCfg, currentId: targetId };
            sendRaw(c.ws, { type: "conversations.switched", requestId, conversationId: targetId, messages: found?.messages ?? [] });
          }
        }
      } else if (filesCfg?.enabled && typeof type === "string" && type.startsWith("files.")) {
        const requestId = typeof rawObj.requestId === "string" ? rawObj.requestId : "f-0";
        const spaceId = typeof rawObj.spaceId === "string" ? rawObj.spaceId : undefined;
        if (type === "files.list") {
          const prefix = typeof rawObj.prefix === "string" ? rawObj.prefix : "";
          const files = [...fileStore.values()]
            .filter((f) => (f.spaceId ?? undefined) === spaceId && (!prefix || f.path.startsWith(prefix)))
            .map(toSpaceFile);
          sendRaw(c.ws, { type: "files.listing", requestId, files });
        } else if (type === "files.download") {
          const path = typeof rawObj.path === "string" ? rawObj.path : "";
          const stored = fileStore.get(fileStoreKey(path, spaceId));
          if (!stored) {
            sendRaw(c.ws, { type: "error", code: "not_found", message: "file not found", ref: requestId });
          } else {
            const qs = new URLSearchParams({ path, ...(spaceId ? { spaceId } : {}) });
            sendRaw(c.ws, {
              type: "files.download.ready",
              requestId,
              url: `http://127.0.0.1:${fileHttpPort}/download?${qs.toString()}`,
              expiresAt: new Date(Date.now() + 60_000).toISOString(),
            });
          }
        } else if (type === "files.write") {
          const path = typeof rawObj.path === "string" ? rawObj.path : "";
          const content = typeof rawObj.content === "string" ? rawObj.content : "";
          const encoding = rawObj.encoding === "base64" ? "base64" : "utf8";
          const expectedSha256 = typeof rawObj.expectedSha256 === "string" ? rawObj.expectedSha256 : undefined;
          const mediaType = typeof rawObj.mediaType === "string" ? rawObj.mediaType : "application/octet-stream";
          if (spaceId && filesCfg.readonlySpaceIds?.includes(spaceId)) {
            sendRaw(c.ws, { type: "error", code: "forbidden", message: "viewer cannot write files", ref: requestId });
          } else {
            const existing = fileStore.get(fileStoreKey(path, spaceId));
            if (expectedSha256 && (!existing || existing.sha256.toLowerCase() !== expectedSha256.toLowerCase())) {
              sendRaw(c.ws, {
                type: "error",
                code: "conflict",
                message: existing ? `file was modified concurrently (currentSha256=${existing.sha256})` : "target file does not exist",
                ref: requestId,
              });
            } else {
              const bytes = encoding === "base64" ? new Uint8Array(Buffer.from(content, "base64")) : new TextEncoder().encode(content);
              if (bytes.byteLength > 10 * 1024 * 1024) {
                sendRaw(c.ws, { type: "error", code: "too_large", message: "file exceeds 10 MiB limit", ref: requestId });
              } else {
                const sha256 = createHash("sha256").update(bytes).digest("hex");
                const stored: MockStoredFile = {
                  path,
                  ...(spaceId ? { spaceId } : {}),
                  bytes,
                  sha256,
                  mediaType,
                  createdAt: new Date().toISOString(),
                  author: { user: c.session.userId },
                };
                fileStore.set(fileStoreKey(path, spaceId), stored);
                sendRaw(c.ws, { type: "files.written", requestId, file: toSpaceFile(stored) });
              }
            }
          }
        } else if (type === "files.delete") {
          const path = typeof rawObj.path === "string" ? rawObj.path : "";
          fileStore.delete(fileStoreKey(path, spaceId));
          sendRaw(c.ws, { type: "files.deleted", requestId, path });
        }
      }
      mock.onRawMessage?.({ userId: c.session.userId, connectionId: c.id }, rawObj, (p) => sendRaw(c.ws, p));
      return;
    }
    const r = parseClientMessage(raw);
    if (!r.ok) {
      sendChecked(c.ws, r.error);
      return;
    }
    const m = r.message;
    received.push({ at: Date.now(), userId: c.session.userId, connectionId: c.id, message: m });
    mock.onRawMessage?.({ userId: c.session.userId, connectionId: c.id }, m as unknown as Record<string, unknown>, (p) => sendRaw(c.ws, p));
    switch (m.type) {
      case "client.hello":
        if (c.session.deviceId && m.deviceId !== c.session.deviceId) {
          sendChecked(c.ws, { type: "error", code: "device_mismatch", message: "deviceId does not match the session token", ref: m.type });
          return;
        }
        c.deviceId = m.deviceId;
        return;
      case "stream.resume": {
        const s = streamOf(c.session.userId);
        const ret = retain.get(c.session.userId);
        const idx = m.cursor ? s.findIndex((e) => e.cursor === m.cursor) : -1;
        if (ret && (m.cursor === undefined ? false : idx < ret.from)) {
          const last = s[s.length - 1];
          sendChecked(c.ws, { type: "stream.snapshot", cursor: last?.cursor ?? "c0", ...ret.snapshot });
        } else {
          for (const e of s.slice(idx + 1)) {
            const rawE = e as unknown as Record<string, unknown>;
            if (rawE.type === "page.progress" || "artifact" in rawE) sendRaw(c.ws, rawE);
            else sendChecked(c.ws, e);
          }
        }
        c.resumed = true;
        return;
      }
      case "user.message":
        mock.onUserMessage?.(c.session.userId, m);
        return;
      default:
        return;
    }
  };

  const listen = async () => {
    server = createServer({ key: pems.private, cert: pems.cert });
    server.on("request", async (req, res) => {
      const token = req.headers.authorization?.slice(7);
      if (req.url !== "/v1/connectors" || !mock.onConnector || !token || tokens.get(token)?.state !== "ok") {
        res.writeHead(403).end();
        return;
      }
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk);
      const { command, space } = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      res.end(JSON.stringify(mock.onConnector(command, space)));
    });
    server.on("upgrade", (req, socket, head) => {
      const auth = req.headers.authorization;
      const token = auth?.startsWith("Bearer ") ? auth.slice(7) : undefined;
      const t = token ? tokens.get(token) : undefined;
      if (!t || t.state !== "ok") {
        const code = t?.state === "revoked" ? "403 Forbidden" : "401 Unauthorized";
        socket.end(`HTTP/1.1 ${code}\r\nconnection: close\r\ncontent-length: 0\r\n\r\n`);
        return;
      }
      wss.handleUpgrade(req, socket, head, (ws) => {
        const c: Conn = { id: nextConn++, ws, token: token as string, session: t.session, resumed: false, subscriptions: new Set() };
        conns.add(c);
        ws.on("message", (d) => handleMessage(c, d.toString()));
        ws.on("close", () => conns.delete(c));
      });
    });
    await new Promise<void>((r) => server.listen(port, "127.0.0.1", r));
    port = (server.address() as AddressInfo).port;
  };
  await listen();

  const closeWhere = (pred: (c: Conn) => boolean, code: number, errCode: "forbidden" | "auth_expired") => {
    for (const c of conns) {
      if (!pred(c)) continue;
      sendChecked(c.ws, { type: "error", code: errCode, message: errCode === "forbidden" ? "session revoked" : "session token expired" });
      c.ws.close(code, errCode);
    }
  };

  const mock: MockGateway = {
    get url() {
      return `wss://localhost:${port}/v1/connect`;
    },
    ca: pems.cert,
    received,
    connections: () => conns.size,
    addToken: (token, session) => void tokens.set(token, { session, state: "ok" }),
    revoke(token) {
      const t = tokens.get(token);
      if (t) t.state = "revoked";
      closeWhere((c) => c.token === token, 4403, "forbidden");
    },
    expire(token) {
      const t = tokens.get(token);
      if (t) t.state = "expired";
      closeWhere((c) => c.token === token, 4401, "auth_expired");
    },
    publish(userId, draft) {
      const e = { ...draft, cursor: `c${++seq}` } as StreamEvent;
      streamOf(userId).push(e);
      for (const c of conns) if (c.session.userId === userId && c.resumed) sendChecked(c.ws, e);
      return e;
    },
    publishExtended(userId, draft, pOpts) {
      const cursor = pOpts?.cursor === false ? undefined : (pOpts?.cursor ?? `c${++seq}`);
      const e = cursor !== undefined ? { ...draft, cursor } : { ...draft };
      if (cursor !== undefined) streamOf(userId).push(e as unknown as StreamEvent);
      for (const c of conns) if (c.session.userId === userId && c.resumed) sendRaw(c.ws, e);
      return e;
    },
    setRetainFrom(userId, cursorIndex, snapshot) {
      retain.set(userId, { from: cursorIndex, snapshot });
    },
    publishThread(spaceId, threadId, draft) {
      const subKey = threadSubKey(spaceId, threadId);
      const e = { ...draft, spaceId, threadId, streamKey: `space:${spaceId}:thread:${threadId}`, cursor: `c${++seq}` };
      streamOf(threadStoreKey(spaceId, threadId)).push(e as unknown as StreamEvent);
      for (const c of conns) if (c.subscriptions.has(subKey)) sendRaw(c.ws, e);
      return e;
    },
    setThreadRetainFrom(spaceId, threadId, cursorIndex, snapshot) {
      retain.set(threadStoreKey(spaceId, threadId), { from: cursorIndex, snapshot: snapshot as Omit<StreamSnapshot, "type" | "cursor"> });
    },
    sendToUser(userId, payload) {
      for (const c of conns) if (c.session.userId === userId) sendRaw(c.ws, payload);
    },
    publishQuotaExceeded(userId, quota, qOpts) {
      const draft: Record<string, unknown> = {
        type: "quota.exceeded",
        quota,
        ...(qOpts?.runId ? { runId: qOpts.runId } : {}),
        ...(qOpts?.message ? { message: qOpts.message } : {}),
      };
      const out =
        qOpts?.spaceId && qOpts?.threadId
          ? mock.publishThread(qOpts.spaceId, qOpts.threadId, draft)
          : mock.publishExtended(userId, draft);
      QuotaExceededEvent.parse(out);
      return out;
    },
    sendQuotaError(userId, quota, qOpts) {
      const frame = QuotaErrorMessage.parse({
        type: "error",
        code: "quota_exceeded",
        message: qOpts?.message ?? "Quota exceeded",
        ...(qOpts?.ref ? { ref: qOpts.ref } : {}),
        quota,
      });
      mock.sendToUser(userId, frame);
    },
    deviceCall(deviceId, call) {
      let sent = false;
      for (const c of conns) {
        if (c.deviceId === deviceId) {
          sendChecked(c.ws, { type: "device.call", ...call });
          sent = true;
        }
      }
      return sent;
    },
    drop() {
      for (const c of conns) c.ws.terminate();
    },
    async stop() {
      for (const c of conns) c.ws.terminate();
      await new Promise<void>((r) => server.close(() => r()));
    },
    start: listen,
    async close() {
      await mock.stop().catch(() => undefined);
      if (fileHttpServer) {
        await new Promise<void>((r) => fileHttpServer!.close(() => r()));
        fileHttpServer = null;
      }
      wss.close();
    },
    async waitFor(type, pred, ms = 5_000) {
      const deadline = Date.now() + ms;
      for (;;) {
        const hit = received.find((r) => r.message.type === type && (!pred || pred(r.message as never)));
        if (hit) return hit.message as never;
        if (Date.now() > deadline) throw new Error(`mock gateway: ${type} not received; got ${received.map((r) => r.message.type).join(",")}`);
        await new Promise((r) => setTimeout(r, 20));
      }
    },
    async waitForRaw(type, pred, ms = 5_000) {
      const deadline = Date.now() + ms;
      for (;;) {
        const hit = received.find((r) => {
          const msg = r.message as unknown as Record<string, unknown>;
          return msg.type === type && (!pred || pred(msg));
        });
        if (hit) return hit.message as unknown as Record<string, unknown>;
        if (Date.now() > deadline) throw new Error(`mock gateway: ${type} not received; got ${received.map((r) => r.message.type).join(",")}`);
        await new Promise((r) => setTimeout(r, 20));
      }
    },
    configureSearch(cfg) {
      searchCfg = cfg;
    },
    configureConversations(cfg) {
      convCfg = cfg;
    },
    async configureFiles(cfg) {
      filesCfg = cfg;
      if (cfg?.enabled) await ensureFileHttpServer();
    },
    putFile(path, content, fOpts) {
      const bytes = typeof content === "string" ? new TextEncoder().encode(content) : new Uint8Array(content);
      const sha256 = createHash("sha256").update(bytes).digest("hex");
      const stored: MockStoredFile = {
        path,
        ...(fOpts?.spaceId ? { spaceId: fOpts.spaceId } : {}),
        bytes,
        sha256,
        mediaType: fOpts?.mediaType ?? "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        createdAt: new Date().toISOString(),
        author: fOpts?.author ?? { user: "user:42" },
      };
      fileStore.set(fileStoreKey(path, fOpts?.spaceId), stored);
      return stored;
    },
    getFile(path, spaceId) {
      return fileStore.get(fileStoreKey(path, spaceId));
    },
  };
  return mock;
}
