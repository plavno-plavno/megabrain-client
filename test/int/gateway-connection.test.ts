import WebSocket from "ws";
import { PROTOCOL_VERSION, ServerMessage, type ClientHello } from "@megabrain/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GatewayConnection, type ConnectionStatus, type SessionInvalidReason } from "../../src/main/gateway/connection.js";
import { memoryCursorStore } from "../../src/main/gateway/cursor-store.js";
import { startMockGateway, type MockGateway } from "../mocks/mock-gateway.js";

const until = async (fn: () => boolean, ms = 5_000) => {
  const deadline = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > deadline) throw new Error("timeout");
    await new Promise((r) => setTimeout(r, 20));
  }
};

const hello = (roots: ClientHello["roots"] = [{ id: "r1", name: "Договоры", path: "/home/u/Договоры" }]): ClientHello => ({
  type: "client.hello",
  protocol: PROTOCOL_VERSION,
  deviceId: "dev-1",
  capabilities: roots.length ? ["fs.list", "fs.stat", "fs.search", "fs.read", "fs.upload"] : [],
  roots,
});

describe("mock-шлюз: контракт @megabrain/contracts (3.1)", () => {
  let gw: MockGateway;
  beforeEach(async () => {
    gw = await startMockGateway();
    gw.addToken("t1", { userId: "user:42", deviceId: "dev-1" });
  });
  afterEach(async () => gw.close());

  const raw = async (token: string) => {
    const ws = new WebSocket(gw.url, ["megabrain.v1"], { headers: { authorization: `Bearer ${token}` }, ca: gw.ca });
    const got: unknown[] = [];
    ws.on("message", (d) => got.push(JSON.parse(d.toString())));
    await new Promise((r, j) => {
      ws.once("open", r);
      ws.once("error", j);
    });
    return { ws, got };
  };

  it("неизвестный тип — unknown_type, нарушение схемы — invalid_message, как у шлюза core", async () => {
    const { ws, got } = await raw("t1");
    ws.send(JSON.stringify({ type: "foo.bar" }));
    ws.send(JSON.stringify({ type: "user.message", clientMessageId: "m1" }));
    ws.send("not json");
    await until(() => got.length === 3);
    expect(got.map((m) => (m as { code: string }).code)).toEqual(["unknown_type", "invalid_message", "invalid_message"]);
    for (const m of got) expect(ServerMessage.safeParse(m).success).toBe(true);
    ws.close();
  });

  it("недействительный токен отклоняется при подключении (401), отозванный — 403", async () => {
    await expect(raw("bad")).rejects.toThrow(/401/);
    gw.revoke("t1");
    await expect(raw("t1")).rejects.toThrow(/403/);
  });
});

describe("соединение со шлюзом", () => {
  let gw: MockGateway;
  let conn: GatewayConnection | undefined;
  const statuses: ConnectionStatus[] = [];
  const shown: string[] = [];
  let invalid: SessionInvalidReason | undefined;
  let token: string | undefined = "t1";
  let roots: ClientHello["roots"] = [{ id: "r1", name: "Договоры", path: "/home/u/Договоры" }];

  const open = (o: { ca?: string | null } = {}) => {
    conn = new GatewayConnection({
      url: gw.url,
      token: () => token,
      hello: () => hello(roots),
      cursor: memoryCursorStore(),
      onMessage: (m) => {
        if ("cursor" in m && typeof m.cursor === "string" && m.type !== "stream.snapshot") shown.push(m.cursor);
        if (m.type === "device.call") shown.push(`call:${m.callId}`);
      },
      onStatus: (s) => statuses.push(s),
      onSessionInvalid: (r) => (invalid = r),
      ...(o.ca === null ? {} : { ca: o.ca ?? gw.ca }),
      backoff: { baseMs: 50, maxMs: 400 },
    });
    conn.start();
    return conn;
  };

  beforeEach(async () => {
    gw = await startMockGateway();
    gw.addToken("t1", { userId: "user:42", deviceId: "dev-1" });
    statuses.length = 0;
    shown.length = 0;
    invalid = undefined;
    token = "t1";
    roots = [{ id: "r1", name: "Договоры", path: "/home/u/Договоры" }];
  });
  afterEach(async () => {
    conn?.stop();
    await gw.close();
  });

  it("gateway-connection: Подключение с открытыми папками — client.hello с deviceId, инструментами этапа и папками, затем stream.resume", async () => {
    open();
    const h = await gw.waitFor("client.hello");
    expect(h).toEqual(hello());
    await gw.waitFor("stream.resume");
    const types = gw.received.map((r) => r.message.type);
    expect(types.indexOf("client.hello")).toBeLessThan(types.indexOf("stream.resume"));
  });

  it("gateway-connection: Открытых папок нет — client.hello с пустым roots и без файловых инструментов", async () => {
    roots = [];
    open();
    const h = await gw.waitFor("client.hello");
    expect(h.roots).toEqual([]);
    expect(h.capabilities).toEqual([]);
  });

  it("gateway-connection: Работа за корпоративным файрволом — device.call приходит по уже открытому исходящему соединению", async () => {
    open();
    await gw.waitFor("stream.resume");
    expect(gw.deviceCall("dev-1", { callId: "k1", tool: "fs.list", args: { root: "r1", path: "" }, deadline: new Date(Date.now() + 25_000).toISOString() })).toBe(true);
    await until(() => shown.includes("call:k1"));
  });

  it("gateway-connection: Сертификат шлюза не прошёл проверку — соединение не устанавливается, состояние сообщает об ошибке сертификата", async () => {
    open({ ca: null });
    await until(() => statuses.some((s) => s.state === "cert_error"));
    expect(statuses.some((s) => s.state === "online")).toBe(false);
    expect(gw.received).toHaveLength(0);
  });

  it("gateway-connection: Кратковременный разрыв связи — stream.resume с курсором, без пропущенных и повторно показанных событий", async () => {
    open();
    await gw.waitFor("stream.resume");
    for (let i = 0; i < 3; i += 1) gw.publish("user:42", { type: "assistant.delta", responseId: "r1", text: `часть ${i}` });
    await until(() => shown.length === 3);
    gw.drop();
    // Response continues while the client is offline.
    gw.publish("user:42", { type: "assistant.delta", responseId: "r1", text: "часть 3" });
    gw.publish("user:42", { type: "assistant.message", responseId: "r1", text: "часть 0часть 1часть 2часть 3" });
    await until(() => gw.received.filter((r) => r.message.type === "stream.resume").length === 2);
    const resumes = gw.received.filter((r) => r.message.type === "stream.resume").map((r) => r.message);
    expect(resumes[1]).toEqual({ type: "stream.resume", cursor: "c3" });
    await until(() => shown.length === 5);
    expect(shown).toEqual(["c1", "c2", "c3", "c4", "c5"]);
    expect(statuses.some((s) => s.state === "offline")).toBe(true);
  });

  it("gateway-connection: Сервер недоступен длительно — состояние «нет связи», попытки с ограниченной сверху задержкой", async () => {
    open();
    await gw.waitFor("stream.resume");
    await gw.stop();
    await until(() => statuses.filter((s) => s.state === "offline").length >= 5, 10_000);
    const delays = statuses.filter((s) => s.state === "offline").map((s) => s.retryInMs as number);
    expect(Math.max(...delays)).toBeLessThanOrEqual(400);
    expect(delays[delays.length - 1]).toBeGreaterThan(delays[0] as number);
    await gw.start();
    await until(() => conn?.online === true, 5_000);
  });

  it("gateway-connection: Устройство отозвано администратором — переподключение прекращено, сессия объявлена недействительной", async () => {
    open();
    await gw.waitFor("stream.resume");
    gw.revoke("t1");
    await until(() => invalid !== undefined);
    expect(invalid).toBe("revoked");
    const before = gw.received.length;
    await new Promise((r) => setTimeout(r, 600));
    expect(gw.received.length).toBe(before);
    expect(conn?.state.state).toBe("unauthorized");
  });

  it("истёкший токен закрывает соединение кодом 4401 — без повторов", async () => {
    open();
    await gw.waitFor("stream.resume");
    gw.expire("t1");
    await until(() => invalid !== undefined);
    expect(invalid).toBe("expired");
  });

  it("conversation: Получен снимок диалога — курсор из снимка, поток продолжается с него", async () => {
    for (let i = 0; i < 3; i += 1) gw.publish("user:42", { type: "assistant.delta", responseId: "r0", text: `${i}` });
    gw.setRetainFrom("user:42", 2, { messages: [{ role: "assistant", id: "r0", text: "итог" }], pendingApprovals: [], tasks: [] });
    const seen: string[] = [];
    conn = new GatewayConnection({
      url: gw.url,
      token: () => token,
      hello: () => hello(roots),
      cursor: memoryCursorStore("c1"),
      onMessage: (m) => void seen.push(m.type === "stream.snapshot" ? `snapshot@${m.cursor}` : (m as { cursor: string }).cursor),
      ca: gw.ca,
    });
    conn.start();
    await until(() => seen.length === 1);
    expect(seen).toEqual(["snapshot@c3"]);
    gw.publish("user:42", { type: "assistant.message", responseId: "r1", text: "новое" });
    await until(() => seen.length === 2);
    expect(seen[1]).toBe("c4");
  });
});
