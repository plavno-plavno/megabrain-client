import WebSocket from "ws";
import { ServerMessage, StreamEvent, type ClientHello, type ClientMessage } from "@megabrain/contracts";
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

export type GatewayMessage = ServerMessage | ThreadMessageEvent;

export interface GatewayThreadSubscription {
  readonly spaceId: string;
  readonly threadId: string;
  readonly streamKey: string;
}

export interface GatewayConnectionOptions {
  readonly url: string;
  /** Токен берётся в момент подключения; без токена соединение не открывается. */
  readonly token: () => string | undefined;
  /** `client.hello` собирается в момент отправки: актуальные папки и инструменты. */
  readonly hello: () => ClientHello;
  readonly cursor: CursorStore | MultiCursorStore;
  /** Активные подписки тредов пространств для восстановления при открытии соединения. */
  readonly subscriptions?: () => readonly GatewayThreadSubscription[];
  /** Обработка сообщения шлюза. Курсор события сохраняется после успешной обработки. */
  readonly onMessage: (m: GatewayMessage, streamKey: string) => void | Promise<void>;
  /** Сообщение вне потока диалога (ответы `files.*`, `threads.*`): true — обработано, дальше не идёт. */
  readonly onRaw?: (raw: unknown) => boolean;
  readonly onStatus?: (s: ConnectionStatus) => void;
  /** Шлюз отклонил токен: переподключение прекращено (спека «Реакция на недействительную сессию»). */
  readonly onSessionInvalid?: (reason: SessionInvalidReason) => void;
  /** Доверенный сертификат (только тесты и пилот со своим УЦ). */
  readonly ca?: string;
  readonly backoff?: { readonly baseMs?: number; readonly maxMs?: number };
}

const CERT_ERRORS = /CERT|SELF_SIGNED|UNABLE_TO_VERIFY|ALTNAME|UNABLE_TO_GET_ISSUER/;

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
 * Единственное соединение main со шлюзом: исходящий wss, `client.hello` → `stream.resume { cursor }` +
 * восстановление активных `space.subscribe { spaceId, threadId, cursor }`, переподключение с нарастающей
 * задержкой, повторно доставленные события не показываются второй раз в каждом потоке.
 * Входящих соединений клиент не принимает (спека `gateway-connection`).
 */
export class GatewayConnection {
  private ws: WebSocket | undefined;
  private attempt = 0;
  private timer: NodeJS.Timeout | undefined;
  private running = false;
  private status: ConnectionStatus = { state: "idle", attempt: 0 };
  private queue: Promise<void> = Promise.resolve();
  /** Последние обработанные курсоры по `streamKey`: повтор после переподключения не показывается дважды. */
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

  /** Сбросить дедупликацию потока при повторном чтении истории треда в пустой локальный диалог. */
  forgetStream(streamKey: string): void {
    this.seenByStream.delete(streamKey);
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.attempt = 0;
    this.connect();
  }

  /** Закрыть соединение и прекратить переподключение (выход, отзыв сессии). */
  stop(): void {
    this.running = false;
    clearTimeout(this.timer);
    this.timer = undefined;
    const ws = this.ws;
    this.ws = undefined;
    if (ws && ws.readyState !== WebSocket.CLOSED) ws.close(1000, "client stop");
    this.setStatus({ state: "idle", attempt: 0 });
  }

  /** Отправить сообщение; false — соединения нет (реплика помечается неотправленной). */
  send(m: ClientMessage): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN || this.status.state !== "online") return false;
    this.ws.send(JSON.stringify(m));
    return true;
  }

  /** Отправить расширенное сообщение протокола (`space.subscribe`, `threads.*`, `user.message` в Space и др.). */
  sendRaw(m: Record<string, unknown>): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN || this.status.state !== "online") return false;
    this.ws.send(JSON.stringify(m));
    return true;
  }

  /** Повторный `client.hello` при смене папок, политики или выключателя доступа к файлам. */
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
        ws.send(JSON.stringify({ type: "stream.resume", ...(personalCursor ? { cursor: personalCursor } : {}) } satisfies ClientMessage));
        for (const sub of this.o.subscriptions?.() ?? []) {
          const cur = await this.cursorStore.getFor(sub.streamKey);
          ws.send(JSON.stringify({ type: "space.subscribe", spaceId: sub.spaceId, threadId: sub.threadId, ...(cur ? { cursor: cur } : {}) }));
        }
      })();
    });
    ws.on("message", (data) => {
      let parsed: GatewayMessage;
      let raw: unknown;
      try {
        raw = JSON.parse(data.toString());
        // Ответы `files.*`, `threads.*` и события доступа — в обработчики каналов.
        if (this.o.onRaw?.(raw)) return;
        if ((raw as { type?: unknown } | null)?.type === "thread.message") {
          const tm = ThreadMessageEvent.safeParse(raw);
          if (!tm.success) return;
          parsed = withExtensions(tm.data, raw);
        } else {
          parsed = withExtensions(ServerMessage.parse(raw), raw);
        }
      } catch {
        // Сообщение вне контракта не обрабатывается. Исключение — `device.call` с неизвестным инструментом
        // (например, `fs.write`): сервер получает отказ «инструмент не поддерживается», а не ждёт таймаута.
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
    if (m.type === "thread.message") {
      const seen = this.seenSet(streamKey);
      if (seen.has(m.cursor)) return;
      await this.o.onMessage(m, streamKey);
      this.remember(streamKey, m.cursor);
      await this.cursorStore.setFor(streamKey, m.cursor);
      return;
    }
    const streamed = StreamEvent.safeParse(m);
    if (streamed.success) {
      const seen = this.seenSet(streamKey);
      if (seen.has(streamed.data.cursor)) return;
      await this.o.onMessage(m, streamKey);
      this.remember(streamKey, streamed.data.cursor);
      await this.cursorStore.setFor(streamKey, streamed.data.cursor);
      return;
    }
    await this.o.onMessage(m, streamKey);
    if (m.type === "stream.snapshot") {
      this.seenByStream.get(streamKey)?.clear();
      await this.cursorStore.setFor(streamKey, m.cursor);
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
