import { randomUUID } from "node:crypto";
import { PROTOCOL_VERSION, type ClientHello, type LocalToolName, type ServerMessage } from "@megabrain/contracts";
import { applyDialogEvent, emptyDialog, pendingApprovals, type Approval, type DialogEvent, type DialogState } from "../shared/dialog.js";
import type { ShownMessage } from "../shared/conversations.js";
import { PERSONAL_STREAM_KEY, spaceStreamKey, type MessageAuthor, type SpaceRole } from "../shared/spaces.js";
import type { AppStatus, UiEvent } from "../shared/ui.js";
import { GatewayConnection, type ConnectionStatus, type GatewayMessage, type GatewayThreadSubscription } from "./gateway/connection.js";
import { asMultiCursorStore, type CursorStore, type MultiCursorStore } from "./gateway/cursor-store.js";
import type { SessionManager } from "./session/session-manager.js";
import { tr } from "./i18n.js";

/** Файловые инструменты этапа 1 (спека `local-fs-tools`). */
export const STAGE1_TOOLS: readonly LocalToolName[] = ["fs.list", "fs.stat", "fs.search", "fs.read", "fs.upload"];

/** Возможности ОС, которые даёт Electron (в тестах подменяются). */
export interface Platform {
  /** Системное уведомление ОС; `onClick` — переход в приложение. */
  notify(title: string, body: string, onClick?: () => void): void;
  /** Окно приложения в фокусе. */
  isFocused(): boolean;
  /** Событие для интерфейса. */
  emit(e: UiEvent): void;
  /** Показать окно согласования для запроса (под управлением main). */
  showApproval(a: Approval): void;
  /** Запрос снят (решён на другом устройстве, отменён, истёк) — закрыть его окно. */
  closeApproval(requestId: string): void;
}

/** Открытые папки и доступ к файлам: объявляются в `client.hello` (группа 6, 7.4). */
export interface RootsProvider {
  /** Действующие папки (доступные, при разрешении политики и включённом доступе к файлам). */
  announced(): ClientHello["roots"];
}

/** Обработка `device.call` (группа 8). */
export interface DeviceCallHandler {
  handle(call: Extract<ServerMessage, { type: "device.call" }>, send: (m: import("@megabrain/contracts").DeviceResult) => boolean): void;
  /** Сессия закончилась: идущие вызовы прерываются, новые не исполняются. */
  abortAll(reason: string): void;
}

/** Ответы на запросы вне потока диалога (`files.*`, `conversations.*`) и их ошибки. */
export interface RequestChannel {
  onRaw(raw: unknown): boolean;
  onError(e: { code: string; message: string; ref?: string }): boolean;
  abortAll(reason: string): void;
}

export interface ClientCoreOptions {
  readonly gatewayUrl: string;
  readonly gatewayCa?: string;
  readonly session: SessionManager;
  readonly cursorFor: (account: { tenant: string; userId: string }) => CursorStore | MultiCursorStore;
  readonly platform: Platform;
  readonly roots: RootsProvider;
  readonly device: DeviceCallHandler;
  readonly backoff?: { readonly baseMs?: number; readonly maxMs?: number };
  /** Ответы и ошибки файловых запросов (`files.*`). */
  readonly files?: RequestChannel;
  /** Диалоги пользователя (`conversations.*`, событие `conversation.switched`). */
  readonly conversations?: RequestChannel;
  /** Пространства и треды (`threads.*`, `artifacts.pin`, события доступа). */
  readonly spaces?: RequestChannel;
  /** Профиль автора текущей сессии для локального оптимистичного рендера реплики в треде. */
  readonly currentAuthor?: (spaceId: string) => MessageAuthor | undefined;
  /** Проверка права принять решение по согласованию (например, запрет для viewer). */
  readonly canApprove?: (a: Approval) => boolean;
}

interface UnsentMessage {
  readonly streamKey: string;
  readonly text: string;
  readonly attachments?: readonly string[];
  readonly spaceId?: string;
  readonly threadId?: string;
  readonly mentions?: readonly string[];
}

/**
 * Ядро main: сессия → соединение со шлюзом → ленты личного диалога и тредов пространств, задачи,
 * уведомления, согласования; `device.call` передаётся конвейеру локальных инструментов (изолированно от Spaces).
 */
export class ClientCore {
  private conn: GatewayConnection | undefined;
  private cursorStore: MultiCursorStore | undefined;
  private readonly dialogs = new Map<string, DialogState>([[PERSONAL_STREAM_KEY, emptyDialog()]]);
  private readonly activeThreads = new Map<string, GatewayThreadSubscription>();
  private connection: ConnectionStatus = { state: "idle", attempt: 0 };
  /** Неотправленные реплики по `clientMessageId`: повтор — только по действию пользователя. */
  private readonly unsent = new Map<string, UnsentMessage>();
  /** Отправленные решения: `approval.decision` уходит ровно один раз. */
  private readonly decided = new Set<string>();

  constructor(private readonly o: ClientCoreOptions) {}

  get dialogState(): DialogState {
    return this.dialogStateFor(PERSONAL_STREAM_KEY);
  }

  dialogStateFor(streamKey: string): DialogState {
    return this.dialogs.get(streamKey) ?? emptyDialog();
  }

  allDialogs(): Record<string, DialogState> {
    return Object.fromEntries(this.dialogs.entries());
  }

  status(): AppStatus {
    const s = this.o.session.snapshot();
    const policy = s.policy as { allowRoots: boolean; canCreateSpace?: boolean } | null;
    return {
      session: { state: s.state, ...(s.account ? { email: s.account.email } : {}), ...(s.reason ? { reason: s.reason } : {}), ephemeral: s.ephemeral },
      connection: this.connection.state,
      ...(this.connection.error ? { connectionError: this.connection.error } : {}),
      policy: policy ? { allowRoots: policy.allowRoots, ...(policy.canCreateSpace !== undefined ? { canCreateSpace: policy.canCreateSpace } : {}) } : null,
    };
  }

  /** Сессия появилась (вход или повторный запуск): открыть соединение. */
  async connect(): Promise<void> {
    const s = this.o.session.snapshot();
    if (s.state !== "signed_in" || !s.account || !s.deviceId) return;
    this.conn?.stop();
    const deviceId = s.deviceId;
    this.cursorStore = asMultiCursorStore(this.o.cursorFor(s.account));
    this.conn = new GatewayConnection({
      url: this.o.gatewayUrl,
      ...(this.o.gatewayCa ? { ca: this.o.gatewayCa } : {}),
      token: () => this.o.session.token,
      hello: () => this.hello(deviceId),
      cursor: this.cursorStore,
      subscriptions: () => [...this.activeThreads.values()],
      onMessage: (m, streamKey) => this.onServerMessage(m, streamKey),
      onRaw: (raw: unknown) => this.channels().some((c) => c.onRaw(raw)),
      onStatus: (st) => {
        if (st.state !== "online") for (const c of this.channels()) c.abortAll("connection lost");
        this.connection = st;
        this.emitStatus();
      },
      onSessionInvalid: (reason) => void this.endSession(reason),
      ...(this.o.backoff ? { backoff: this.o.backoff } : {}),
    });
    this.conn.start();
    this.emitStatus();
  }

  /** `client.hello`: инструменты объявляются только при непустом списке действующих папок. */
  hello(deviceId: string): ClientHello {
    const roots = this.o.session.snapshot().policy?.allowRoots ? this.o.roots.announced() : [];
    return { type: "client.hello", protocol: PROTOCOL_VERSION, deviceId, capabilities: roots.length > 0 ? [...STAGE1_TOOLS] : [], roots };
  }

  /** Повторный `client.hello` при изменении папок, политики или выключателя доступа к файлам. */
  announce(): void {
    this.conn?.sendHello();
    this.emitStatus();
  }

  /** Открыть тред пространства и подписаться на его поток по сохранённому курсору. */
  async subscribeThread(spaceId: string, threadId: string): Promise<{ streamKey: string; dialog: DialogState }> {
    const streamKey = spaceStreamKey(spaceId, threadId);
    const existing = this.dialogs.get(streamKey);
    const hasItems = (existing?.items.length ?? 0) > 0;
    if (!existing) this.dialogs.set(streamKey, emptyDialog());
    this.activeThreads.set(streamKey, { spaceId, threadId, streamKey });
    if (this.conn?.online) {
      if (hasItems) {
        const cursor = await this.cursorStore?.getFor(streamKey);
        this.conn.sendRaw({ type: "space.subscribe", spaceId, threadId, ...(cursor ? { cursor } : {}) });
      } else {
        this.conn.forgetStream(streamKey);
        this.conn.sendRaw({ type: "space.subscribe", spaceId, threadId });
      }
    }
    return { streamKey, dialog: this.dialogStateFor(streamKey) };
  }

  /** Отписаться от треда пространства и при необходимости сбросить локальное состояние/курсор. */
  unsubscribeThread(spaceId: string, threadId: string, clearCursor = false): void {
    const streamKey = spaceStreamKey(spaceId, threadId);
    this.activeThreads.delete(streamKey);
    this.conn?.sendRaw({ type: "space.unsubscribe", spaceId, threadId });
    if (clearCursor) {
      void this.cursorStore?.clearFor(streamKey);
      this.dialogs.delete(streamKey);
      this.o.platform.emit({ kind: "dialog.reset", streamKey });
    }
  }

  /** Обработка отзыва прав или архивации пространства. */
  revokeSpace(spaceId: string, reason: "member_removed" | "role_changed" | "archived" | "forbidden", role?: SpaceRole): void {
    const dropStreams = reason === "member_removed" || reason === "archived" || reason === "forbidden";
    for (const [streamKey, sub] of [...this.activeThreads.entries()]) {
      if (sub.spaceId !== spaceId) continue;
      const st = this.dialogs.get(streamKey);
      if (st && (dropStreams || role === "viewer")) {
        for (const a of pendingApprovals(st)) this.o.platform.closeApproval(a.requestId);
      }
      if (dropStreams) {
        this.activeThreads.delete(streamKey);
        this.conn?.sendRaw({ type: "space.unsubscribe", spaceId, threadId: sub.threadId });
        void this.cursorStore?.clearFor(streamKey);
        this.dialogs.delete(streamKey);
        for (const [mid, u] of [...this.unsent.entries()]) {
          if (u.streamKey === streamKey) this.unsent.delete(mid);
        }
        this.o.platform.emit({ kind: "dialog.reset", streamKey });
      }
    }
    this.o.platform.emit({ kind: "space.revoked", spaceId, reason, ...(role ? { role } : {}) });
  }

  sendMessage(
    text: string,
    attachments?: readonly string[],
    space?: { readonly spaceId?: string; readonly threadId?: string; readonly mentions?: readonly string[] },
  ): { clientMessageId: string; sent: boolean } {
    const id = `m-${randomUUID()}`;
    const att = attachments?.length ? attachments : undefined;
    const isSpace = Boolean(space?.spaceId && space?.threadId);
    const streamKey = isSpace ? spaceStreamKey(space!.spaceId!, space!.threadId!) : PERSONAL_STREAM_KEY;
    const mentions = isSpace && space?.mentions?.length ? space.mentions : undefined;
    const author = isSpace ? this.o.currentAuthor?.(space!.spaceId!) : undefined;
    this.applyLocal(
      {
        type: "local.user",
        id,
        text,
        status: "sending",
        ...(att ? { attachments: att } : {}),
        ...(author ? { author } : {}),
      },
      streamKey,
    );
    const msg: UnsentMessage = {
      streamKey,
      text,
      ...(att ? { attachments: att } : {}),
      ...(isSpace ? { spaceId: space!.spaceId, threadId: space!.threadId } : {}),
      ...(mentions ? { mentions } : {}),
    };
    return { clientMessageId: id, sent: this.trySend(id, msg) };
  }

  /** Запрос в шлюз вне потока диалога (`files.*`, `conversations.*`, `threads.*`, `artifacts.pin`); false — нет связи. */
  sendRequest(m: Record<string, unknown>): boolean {
    return this.conn?.sendRaw(m) ?? false;
  }

  /**
   * Показать текущий диалог, полученный с сервера (переключение или смена на другом устройстве): лента заменяется
   * его репликами, ожидающие согласования и задачи остаются.
   */
  showConversation(messages: readonly ShownMessage[]): void {
    const personal = this.dialogStateFor(PERSONAL_STREAM_KEY);
    const pendingNow = pendingApprovals(personal).map(({ outcome: _o, ...a }) => a);
    for (const [mid, u] of [...this.unsent.entries()]) {
      if (u.streamKey === PERSONAL_STREAM_KEY) this.unsent.delete(mid);
    }
    this.apply(
      { type: "stream.snapshot", cursor: "0-0", messages: [...messages], pendingApprovals: pendingNow, tasks: Object.values(personal.tasks) },
      PERSONAL_STREAM_KEY,
    );
    this.o.platform.emit({ kind: "conversations" });
  }

  private channels(): RequestChannel[] {
    return [this.o.files, this.o.conversations, this.o.spaces].filter((c): c is RequestChannel => c !== undefined);
  }

  /** Ручной повтор неотправленной реплики с тем же идентификатором (повтор не создаёт второй реплики на сервере). */
  retryMessage(clientMessageId: string, streamKey?: string): boolean {
    const msg = this.unsent.get(clientMessageId);
    if (msg === undefined || (streamKey !== undefined && msg.streamKey !== streamKey)) return false;
    this.applyLocal({ type: "local.status", id: clientMessageId, status: "sending" }, msg.streamKey);
    return this.trySend(clientMessageId, msg);
  }

  private trySend(id: string, msg: UnsentMessage): boolean {
    const payload: Record<string, unknown> = {
      type: "user.message",
      clientMessageId: id,
      text: msg.text,
      ...(msg.attachments?.length ? { attachments: msg.attachments } : {}),
      ...(msg.spaceId ? { spaceId: msg.spaceId } : {}),
      ...(msg.threadId ? { threadId: msg.threadId } : {}),
      ...(msg.mentions?.length ? { mentions: msg.mentions } : {}),
    };
    const sent = this.conn?.sendRaw(payload) ?? false;
    if (sent) this.unsent.delete(id);
    else this.unsent.set(id, msg);
    this.applyLocal({ type: "local.status", id, status: sent ? "sent" : "failed" }, msg.streamKey);
    return sent;
  }

  /** Отмена задачи — только по явному действию пользователя; статус меняется по `task.update` сервера. */
  cancelTask(taskId: string): boolean {
    return this.conn?.send({ type: "task.cancel", taskId }) ?? false;
  }

  /** Решение пользователя в окне согласования: ровно один раз на запрос и не для роли viewer. */
  decide(requestId: string, decision: "approve" | "reject"): boolean {
    let found: Approval | undefined;
    for (const d of this.dialogs.values()) {
      if (d.approvals[requestId]) {
        found = d.approvals[requestId];
        break;
      }
    }
    if (!found || found.outcome !== undefined || this.decided.has(requestId)) return false;
    if (this.o.canApprove && !this.o.canApprove(found)) return false;
    const sent = this.conn?.send({ type: "approval.decision", requestId, decisionId: `d-${randomUUID()}`, decision }) ?? false;
    if (sent) this.decided.add(requestId);
    return sent;
  }

  pendingApprovals(): Approval[] {
    const out: Approval[] = [];
    for (const d of this.dialogs.values()) {
      for (const a of pendingApprovals(d)) {
        if (!this.decided.has(a.requestId)) out.push(a);
      }
    }
    return out;
  }

  /** Выход пользователя: локальные вызовы прекращаются, соединение закрывается, токен удаляется. */
  async logout(): Promise<void> {
    this.o.device.abortAll("signed out");
    for (const c of this.channels()) c.abortAll("signed out");
    this.conn?.stop();
    this.conn = undefined;
    this.cursorStore = undefined;
    await this.o.session.logout();
    this.resetDialog();
  }

  /** Закрытие приложения: соединение закрывается, задачи не отменяются (спека «Задача не зависит от клиента»). */
  shutdown(): void {
    this.o.device.abortAll("app closing");
    this.conn?.stop();
  }

  private async endSession(reason: "expired" | "revoked" | "unauthorized"): Promise<void> {
    this.o.device.abortAll(`session ${reason}`);
    this.conn?.stop();
    this.conn = undefined;
    this.cursorStore = undefined;
    await this.o.session.invalidate(reason);
    this.resetDialog();
  }

  private resetDialog(): void {
    this.dialogs.clear();
    this.dialogs.set(PERSONAL_STREAM_KEY, emptyDialog());
    this.activeThreads.clear();
    this.unsent.clear();
    this.decided.clear();
    this.o.platform.emit({ kind: "dialog.reset" });
    this.emitStatus();
  }

  private onServerMessage(m: GatewayMessage, streamKey: string): void {
    switch (m.type) {
      case "device.call":
        // Локальный вызов — только в действующей сессии и только для личного потока (изоляция Spaces от fs.*).
        if (this.o.session.snapshot().state !== "signed_in") return;
        if ((m as { spaceId?: unknown }).spaceId !== undefined || streamKey !== PERSONAL_STREAM_KEY) {
          this.conn?.send({
            type: "device.result",
            callId: m.callId,
            ok: false,
            error: { code: "denied_by_policy", message: "device tools are isolated from collaborative spaces" },
          });
          return;
        }
        this.o.device.handle(m, (r) => this.conn?.send(r) ?? false);
        return;
      case "error":
        if (this.channels().some((c) => c.onError(m))) return;
        if (m.code === "forbidden" && m.ref === "space.subscribe") {
          for (const sub of this.activeThreads.values()) {
            this.o.platform.emit({ kind: "space.revoked", spaceId: sub.spaceId, reason: "forbidden" });
          }
        }
        this.o.platform.emit({ kind: "error", code: m.code, message: m.message });
        return;
      default:
        this.apply(m, streamKey);
    }
  }

  private apply(e: DialogEvent, streamKey: string = PERSONAL_STREAM_KEY): void {
    const before = this.dialogStateFor(streamKey);
    const next = applyDialogEvent(before, e);
    this.dialogs.set(streamKey, next);
    this.o.platform.emit({ kind: "dialog", event: e, ...(streamKey !== PERSONAL_STREAM_KEY ? { streamKey } : {}) });
    const p = this.o.platform;
    switch (e.type) {
      case "approval.request":
        if (!before.approvals[e.requestId]) {
          const a = next.approvals[e.requestId] as Approval;
          if (!this.o.canApprove || this.o.canApprove(a)) {
            p.showApproval(a);
            if (!p.isFocused()) p.notify(tr("Нужно согласование"), tr("{tool}: требуется ваше решение", { tool: e.tool }));
          }
        }
        return;
      case "approval.resolved":
        p.closeApproval(e.requestId);
        return;
      case "notification":
        if (!p.isFocused()) p.notify(e.title, e.body);
        return;
      case "stream.snapshot":
        for (const a of pendingApprovals(before)) if (!next.approvals[a.requestId] || next.approvals[a.requestId]?.outcome) p.closeApproval(a.requestId);
        // После перезапуска или долгого разрыва ожидающие запросы приходят в снимке — окно открывается для них.
        for (const a of pendingApprovals(next)) {
          if (!before.approvals[a.requestId] && !this.decided.has(a.requestId) && (!this.o.canApprove || this.o.canApprove(a))) {
            p.showApproval(a);
          }
        }
        return;
      default:
        return;
    }
  }

  private applyLocal(e: Extract<DialogEvent, { type: "local.user" | "local.status" }>, streamKey: string = PERSONAL_STREAM_KEY): void {
    const next = applyDialogEvent(this.dialogStateFor(streamKey), e);
    this.dialogs.set(streamKey, next);
    this.o.platform.emit({ kind: "dialog", event: e, ...(streamKey !== PERSONAL_STREAM_KEY ? { streamKey } : {}) });
  }

  private emitStatus(): void {
    this.o.platform.emit({ kind: "status", status: this.status() });
  }
}
