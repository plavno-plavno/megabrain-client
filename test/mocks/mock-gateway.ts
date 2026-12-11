/**
 * Mock megabrain-core gateway (task 3.1): client↔gateway protocol per `@megabrain/contracts` 0.1.0 schemas.
 * wss with self-signed certificate, token from `Authorization: Bearer`, `megabrain.v1` subprotocol,
 * event stream with cursors and snapshot, targeted `device.call`, session revocation and expiration, on-demand disconnect.
 * Logs received client messages.
 */
import { createServer, type Server } from "node:https";
import type { AddressInfo } from "node:net";
import { generate } from "selfsigned";
import { WebSocketServer, type WebSocket } from "ws";
import { parseClientMessage, ServerMessage, type ClientMessage, type DeviceCall, type StreamEvent, type StreamEventDraft, type StreamSnapshot } from "@megabrain/contracts";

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
  onRawMessage?: (sender: { userId: string; connectionId: number }, m: Record<string, unknown>, reply: (payload: Record<string, unknown>) => void) => void;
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
  let seq = 0;
  let nextConn = 1;

  const streamOf = (u: string) => {
    let s = streams.get(u);
    if (!s) streams.set(u, (s = []));
    return s;
  };

  const wss = new WebSocketServer({ noServer: true, handleProtocols: (p) => (p.has("megabrain.v1") ? "megabrain.v1" : false) });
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
      t === "artifacts.pin" ||
      (typeof t === "string" && t.startsWith("files."))
    ) {
      return true;
    }
    return "spaceId" in m || "threadId" in m || "streamKey" in m;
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
  };
  return mock;
}
