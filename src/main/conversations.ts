import { randomUUID } from "node:crypto";
import { ConversationSwitched, ConversationsReply, type ConversationList, type ShownMessage } from "../shared/conversations.js";

/** Conversation operation error for the UI: protocol code (`conflict`, `not_found`, `offline`…) and message. */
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
  /** Send a message to the gateway; false if disconnected. */
  readonly send: (m: Record<string, unknown>) => boolean;
  /** Current conversation changed (stream event): display it. */
  readonly onSwitched: () => void;
  readonly timeoutMs?: number;
}

type Pending = { resolve: (r: ConversationsReply) => void; reject: (e: Error) => void; timer: NodeJS.Timeout };

/**
 * User conversations via the gateway (spec `conversation`, "Previous conversations"): list, transcript, switching.
 * Conversation state lives on the server; the client only displays the current conversation and the list.
 */
export class Conversations {
  private readonly pending = new Map<string, Pending>();

  constructor(private readonly o: ConversationsOptions) {}

  /** Gateway message: `conversations.*` response or `conversation.switched` event. Returns true if handled. */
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

  /** Gateway `error` referencing a pending request. Returns true if the error belongs to conversations. */
  onError(e: { code: string; message: string; ref?: string }): boolean {
    const p = e.ref ? this.pending.get(e.ref) : undefined;
    if (!p || !e.ref) return false;
    this.pending.delete(e.ref);
    clearTimeout(p.timer);
    p.reject(new ConversationsError(e.code, e.message));
    return true;
  }

  /** Connection lost or session ended: pending requests fail with an error. */
  abortAll(reason: string): void {
    for (const [id, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(new ConversationsError("unavailable", reason));
      this.pending.delete(id);
    }
  }

  async action(input:import("../shared/interactions.js").ActionInput) {
    const target=input.target??{conversationId:input.originConversationId??(await this.list()).currentId};
    const result=await this.request({type:"conversations.action",target,action:input.action},"conversations.result");
    return {...(result.error?{error:result.error}:{}),...(result.history?{history:result.history}:{})};
  }

  async list(): Promise<ConversationList> {
    const r = await this.request({ type: "conversations.list" }, "conversations.listing");
    return { currentId: r.currentId, conversations: r.conversations };
  }

  async read(conversationId: string): Promise<{ conversationId: string; messages: ShownMessage[] }> {
    const r = await this.request({ type: "conversations.read", conversationId }, "conversations.transcript");
    return { conversationId: r.conversationId, messages: r.messages };
  }

  /** Set the current conversation; without an ID, starts a new one. */
  async switchTo(conversationId?: string): Promise<{ conversationId: string; messages: ShownMessage[] }> {
    const r = await this.request({ type: "conversations.switch", ...(conversationId ? { conversationId } : {}) }, "conversations.switched");
    return { conversationId: r.conversationId, messages: r.messages };
  }

  /** Current conversation transcript: fetched after switching on another device or reconnecting. */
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
