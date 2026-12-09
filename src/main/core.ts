import { randomUUID } from "node:crypto";
import { PROTOCOL_VERSION, type ClientHello, type ClientMessage, type LocalToolName, type ServerMessage } from "@megabrain/contracts";
import { applyDialogEvent, emptyDialog, pendingApprovals, type Approval, type DialogEvent, type DialogState } from "../shared/dialog.js";
import type { ShownMessage } from "../shared/conversations.js";
import type { AppStatus, UiEvent } from "../shared/ui.js";
import { GatewayConnection, type ConnectionStatus } from "./gateway/connection.js";
import type { CursorStore } from "./gateway/cursor-store.js";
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
  readonly cursorFor: (account: { tenant: string; userId: string }) => CursorStore;
  readonly platform: Platform;
  readonly roots: RootsProvider;
  readonly device: DeviceCallHandler;
  readonly backoff?: { readonly baseMs?: number; readonly maxMs?: number };
  /** Ответы и ошибки файловых запросов (`files.*`). */
  readonly files?: RequestChannel;
  /** Диалоги пользователя (`conversations.*`, событие `conversation.switched`). */
  readonly conversations?: RequestChannel;
}

/**
 * Ядро main: сессия → соединение со шлюзом → лента диалога, задачи, уведомления, согласования; `device.call`
 * передаётся конвейеру локальных инструментов. Renderer видит только события `UiEvent`.
 */
export class ClientCore {
  private conn: GatewayConnection | undefined;
  private dialog: DialogState = emptyDialog();
  private connection: ConnectionStatus = { state: "idle", attempt: 0 };
  /** Неотправленные реплики: повтор — только по действию пользователя. */
  private readonly unsent = new Map<string, { text: string; attachments?: readonly string[] }>();
  /** Отправленные решения: `approval.decision` уходит ровно один раз. */
  private readonly decided = new Set<string>();

  constructor(private readonly o: ClientCoreOptions) {}

  get dialogState(): DialogState {
    return this.dialog;
  }

  status(): AppStatus {
    const s = this.o.session.snapshot();
    return {
      session: { state: s.state, ...(s.account ? { email: s.account.email } : {}), ...(s.reason ? { reason: s.reason } : {}), ephemeral: s.ephemeral },
      connection: this.connection.state,
      ...(this.connection.error ? { connectionError: this.connection.error } : {}),
      policy: s.policy ? { allowRoots: s.policy.allowRoots } : null,
    };
  }

  /** Сессия появилась (вход или повторный запуск): открыть соединение. */
  async connect(): Promise<void> {
    const s = this.o.session.snapshot();
    if (s.state !== "signed_in" || !s.account || !s.deviceId) return;
    this.conn?.stop();
    const deviceId = s.deviceId;
    this.conn = new GatewayConnection({
      url: this.o.gatewayUrl,
      ...(this.o.gatewayCa ? { ca: this.o.gatewayCa } : {}),
      token: () => this.o.session.token,
      hello: () => this.hello(deviceId),
      cursor: this.o.cursorFor(s.account),
      onMessage: (m) => this.onServerMessage(m),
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

  sendMessage(text: string, attachments?: readonly string[]): { clientMessageId: string; sent: boolean } {
    const id = `m-${randomUUID()}`;
    const att = attachments?.length ? attachments : undefined;
    this.applyLocal({ type: "local.user", id, text, status: "sending", ...(att ? { attachments: att } : {}) });
    return { clientMessageId: id, sent: this.trySend(id, { text, ...(att ? { attachments: att } : {}) }) };
  }

  /** Запрос в шлюз вне потока диалога (`files.*`, `conversations.*`); false — нет связи. */
  sendRequest(m: Record<string, unknown>): boolean {
    return this.conn?.send(m as unknown as ClientMessage) ?? false;
  }

  /**
   * Показать текущий диалог, полученный с сервера (переключение или смена на другом устройстве): лента заменяется
   * его репликами, ожидающие согласования и задачи остаются.
   */
  showConversation(messages: readonly ShownMessage[]): void {
    const pendingNow = pendingApprovals(this.dialog).map(({ outcome: _o, ...a }) => a);
    this.unsent.clear();
    this.apply({ type: "stream.snapshot", cursor: "0-0", messages: [...messages], pendingApprovals: pendingNow, tasks: Object.values(this.dialog.tasks) });
    this.o.platform.emit({ kind: "conversations" });
  }

  private channels(): RequestChannel[] {
    return [this.o.files, this.o.conversations].filter((c): c is RequestChannel => c !== undefined);
  }

  /** Ручной повтор неотправленной реплики с тем же идентификатором (повтор не создаёт второй реплики на сервере). */
  retryMessage(clientMessageId: string): boolean {
    const msg = this.unsent.get(clientMessageId);
    if (msg === undefined) return false;
    this.applyLocal({ type: "local.status", id: clientMessageId, status: "sending" });
    return this.trySend(clientMessageId, msg);
  }

  private trySend(id: string, msg: { text: string; attachments?: readonly string[] }): boolean {
    // `attachments` — поле протокола шлюза (contracts 0.2); выпуск 0.1 его не описывает.
    const sent = this.conn?.send({ type: "user.message", clientMessageId: id, ...msg } as ClientMessage) ?? false;
    if (sent) this.unsent.delete(id);
    else this.unsent.set(id, msg);
    this.applyLocal({ type: "local.status", id, status: sent ? "sent" : "failed" });
    return sent;
  }

  /** Отмена задачи — только по явному действию пользователя; статус меняется по `task.update` сервера. */
  cancelTask(taskId: string): boolean {
    return this.conn?.send({ type: "task.cancel", taskId }) ?? false;
  }

  /** Решение пользователя в окне согласования: ровно один раз на запрос. */
  decide(requestId: string, decision: "approve" | "reject"): boolean {
    const a = this.dialog.approvals[requestId];
    if (!a || a.outcome !== undefined || this.decided.has(requestId)) return false;
    const sent = this.conn?.send({ type: "approval.decision", requestId, decisionId: `d-${randomUUID()}`, decision }) ?? false;
    if (sent) this.decided.add(requestId);
    return sent;
  }

  pendingApprovals(): Approval[] {
    return pendingApprovals(this.dialog).filter((a) => !this.decided.has(a.requestId));
  }

  /** Выход пользователя: локальные вызовы прекращаются, соединение закрывается, токен удаляется. */
  async logout(): Promise<void> {
    this.o.device.abortAll("signed out");
    for (const c of this.channels()) c.abortAll("signed out");
    this.conn?.stop();
    this.conn = undefined;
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
    await this.o.session.invalidate(reason);
    this.resetDialog();
  }

  private resetDialog(): void {
    this.dialog = emptyDialog();
    this.unsent.clear();
    this.decided.clear();
    this.o.platform.emit({ kind: "dialog.reset" });
    this.emitStatus();
  }

  private onServerMessage(m: ServerMessage): void {
    switch (m.type) {
      case "device.call":
        // Локальный вызов — только в действующей сессии; результат уходит по тому же соединению.
        if (this.o.session.snapshot().state !== "signed_in") return;
        this.o.device.handle(m, (r) => this.conn?.send(r) ?? false);
        return;
      case "error":
        if (this.channels().some((c) => c.onError(m))) return;
        this.o.platform.emit({ kind: "error", code: m.code, message: m.message });
        return;
      default:
        this.apply(m);
    }
  }

  private apply(e: DialogEvent): void {
    const before = this.dialog;
    this.dialog = applyDialogEvent(this.dialog, e);
    this.o.platform.emit({ kind: "dialog", event: e });
    const p = this.o.platform;
    switch (e.type) {
      case "approval.request":
        if (!before.approvals[e.requestId]) {
          p.showApproval(this.dialog.approvals[e.requestId] as Approval);
          if (!p.isFocused()) p.notify(tr("Нужно согласование"), tr("{tool}: требуется ваше решение", { tool: e.tool }));
        }
        return;
      case "approval.resolved":
        p.closeApproval(e.requestId);
        return;
      case "notification":
        if (!p.isFocused()) p.notify(e.title, e.body);
        return;
      case "stream.snapshot":
        for (const a of pendingApprovals(before)) if (!this.dialog.approvals[a.requestId] || this.dialog.approvals[a.requestId]?.outcome) p.closeApproval(a.requestId);
        // После перезапуска или долгого разрыва ожидающие запросы приходят в снимке — окно открывается для них.
        for (const a of pendingApprovals(this.dialog)) if (!before.approvals[a.requestId] && !this.decided.has(a.requestId)) p.showApproval(a);
        return;
      default:
        return;
    }
  }

  private applyLocal(e: Extract<DialogEvent, { type: "local.user" | "local.status" }>): void {
    this.dialog = applyDialogEvent(this.dialog, e);
    this.o.platform.emit({ kind: "dialog", event: e });
  }

  private emitStatus(): void {
    this.o.platform.emit({ kind: "status", status: this.status() });
  }
}
