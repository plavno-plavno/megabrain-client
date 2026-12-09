import { randomUUID } from "node:crypto";
import { ConversationSwitched, ConversationsReply, type ConversationList, type ShownMessage } from "../shared/conversations.js";

/** Ошибка операции с диалогом для интерфейса: код протокола (`conflict`, `not_found`, `offline`…) и сообщение. */
export class ConversationsError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "ConversationsError";
  }
}

export interface ConversationsOptions {
  /** Отправить сообщение в шлюз; false — нет связи. */
  readonly send: (m: Record<string, unknown>) => boolean;
  /** Текущий диалог сменился (событие потока): показать его. */
  readonly onSwitched: () => void;
  readonly timeoutMs?: number;
}

type Pending = { resolve: (r: ConversationsReply) => void; reject: (e: Error) => void; timer: NodeJS.Timeout };

/**
 * Диалоги пользователя через шлюз (спека `conversation`, «Прежние диалоги»): список, текст диалога, переключение.
 * Состояние диалогов — на сервере; клиент только показывает текущий и список.
 */
export class Conversations {
  private readonly pending = new Map<string, Pending>();

  constructor(private readonly o: ConversationsOptions) {}

  /** Сообщение шлюза: ответ `conversations.*` или событие `conversation.switched`. true — обработано. */
  onRaw(raw: unknown): boolean {
    const type = (raw as { type?: unknown } | null)?.type;
    if (type === "conversation.switched") {
      if (ConversationSwitched.safeParse(raw).success) this.o.onSwitched();
      return true;
    }
    if (typeof type !== "string" || !type.startsWith("conversations.")) return false;
    const r = ConversationsReply.safeParse(raw);
    if (!r.success) return true;
    const p = this.pending.get(r.data.requestId);
    if (p) {
      this.pending.delete(r.data.requestId);
      clearTimeout(p.timer);
      p.resolve(r.data);
    }
    return true;
  }

  /** `error` шлюза со ссылкой на ожидающий запрос. true — ошибка относится к диалогам. */
  onError(e: { code: string; message: string; ref?: string }): boolean {
    const p = e.ref ? this.pending.get(e.ref) : undefined;
    if (!p || !e.ref) return false;
    this.pending.delete(e.ref);
    clearTimeout(p.timer);
    p.reject(new ConversationsError(e.code, e.message));
    return true;
  }

  /** Связь потеряна или сессия закончилась: ожидающие запросы завершаются ошибкой. */
  abortAll(reason: string): void {
    for (const [id, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(new ConversationsError("unavailable", reason));
      this.pending.delete(id);
    }
  }

  async list(): Promise<ConversationList> {
    const r = await this.request({ type: "conversations.list" }, "conversations.listing");
    return { currentId: r.currentId, conversations: r.conversations };
  }

  async read(conversationId: string): Promise<{ conversationId: string; messages: ShownMessage[] }> {
    const r = await this.request({ type: "conversations.read", conversationId }, "conversations.transcript");
    return { conversationId: r.conversationId, messages: r.messages };
  }

  /** Сделать диалог текущим; без идентификатора — начать новый. */
  async switchTo(conversationId?: string): Promise<{ conversationId: string; messages: ShownMessage[] }> {
    const r = await this.request({ type: "conversations.switch", ...(conversationId ? { conversationId } : {}) }, "conversations.switched");
    return { conversationId: r.conversationId, messages: r.messages };
  }

  /** Текст текущего диалога: после смены диалога на другом устройстве или после переподключения. */
  async current(): Promise<{ conversationId: string; messages: ShownMessage[] }> {
    return this.read((await this.list()).currentId);
  }

  private request<T extends ConversationsReply["type"]>(m: { type: string } & Record<string, unknown>, expect: T): Promise<Extract<ConversationsReply, { type: T }>> {
    const requestId = `c-${randomUUID()}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        reject(new ConversationsError("timeout", "no response from the server"));
      }, this.o.timeoutMs ?? 45_000);
      this.pending.set(requestId, {
        resolve: (r) => (r.type === expect ? resolve(r as Extract<ConversationsReply, { type: T }>) : reject(new ConversationsError("internal", `unexpected ${r.type}`))),
        reject,
        timer,
      });
      if (!this.o.send({ ...m, requestId })) {
        clearTimeout(timer);
        this.pending.delete(requestId);
        reject(new ConversationsError("offline", "no connection to the server"));
      }
    });
  }
}
