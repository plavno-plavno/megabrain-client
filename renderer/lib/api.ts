/** Доступ к API preload. Типы — из общих модулей; вызовов Node.js здесь нет. */
import type { ApprovalView, AttachmentEvent, LanguageView, UiEvent, UiSnapshot } from "../../src/shared/ui";
import type { SpaceFile } from "../../src/shared/space-files";
import type { ConversationList, ConversationSummary } from "../../src/shared/conversations";
import type { OpEntry } from "../../src/main/device/oplog";

export type { ApprovalView, AttachmentEvent, LanguageView, OpEntry, UiEvent, UiSnapshot };
export type SpaceFileView = SpaceFile;
export type { ConversationList, ConversationSummary };

export type MailProvider = "google" | "microsoft";
export interface NotificationSettings {
  /** null — адреса нет: без номера WhatsApp и ящика уведомления приходят только в приложение. */
  email: string | null;
  phone: string | null;
  channel: "email" | "whatsapp";
  whatsappAvailable: boolean;
  mailbox: { provider: MailProvider; address: string; state: "connected" | "reauth_required" } | null;
  mailProviders: MailProvider[];
}
export type Result<T> = { ok: true; value: T } | { ok: false; error: { code: string; message: string; attemptsLeft?: number } };
export type PickResult = { kind: "added"; warnHome: boolean } | { kind: "cancelled" } | { kind: "denied"; category: string } | { kind: "policy" } | { kind: "duplicate" };

export interface MegabrainApi {
  login(): Promise<{ ok: boolean; reason?: { kind: string; message: string } }>;
  logout(): Promise<unknown>;
  getState(): Promise<UiSnapshot>;
  sendMessage(text: string, attachments?: string[]): Promise<{ clientMessageId: string; sent: boolean }>;
  listSpace(prefix?: "inbox/" | "docs/" | "artifacts/"): Promise<Result<SpaceFile[]>>;
  /** Системный диалог выбора файлов; ход загрузки — событиями `attachment`. */
  attachFiles(): Promise<string[]>;
  /** Перетащенные в окно файлы. */
  attachDropped(files: File[]): Promise<string[]>;
  openSpaceFile(path: string): Promise<Result<void>>;
  /** Диалоги пользователя: текущий и архив, новые сверху. */
  listConversations(): Promise<Result<ConversationList>>;
  /** Сделать диалог текущим; без идентификатора — начать новый. Лента меняется событием `dialog`. */
  switchConversation(conversationId?: string): Promise<Result<{ conversationId: string }>>;
  saveSpaceFile(path: string): Promise<Result<boolean>>;
  /** Удалить файл пространства (после подтверждения в интерфейсе). */
  deleteSpaceFile(path: string): Promise<Result<void>>;
  retryMessage(id: string): Promise<boolean>;
  cancelTask(taskId: string): Promise<boolean>;
  pickFolder(): Promise<PickResult>;
  closeFolder(rootId: string): Promise<boolean>;
  setFilesEnabled(enabled: boolean): Promise<boolean>;
  listOperations(): Promise<OpEntry[]>;
  getNotificationSettings(): Promise<Result<NotificationSettings>>;
  saveNotificationSettings(s: { channel: "email" | "whatsapp" }): Promise<Result<NotificationSettings>>;
  connectMailbox(provider: MailProvider): Promise<Result<true>>;
  disconnectMailbox(): Promise<Result<NotificationSettings>>;
  startPhoneVerification(phone: string): Promise<Result<{ verificationId: string; expiresAt: string }>>;
  confirmPhone(verificationId: string, code: string): Promise<Result<NotificationSettings>>;
  removePhone(): Promise<Result<NotificationSettings>>;
  requestTestNotification(): Promise<Result<{ queued: boolean }>>;
  getLanguage(): Promise<LanguageView>;
  openApproval(requestId: string): Promise<boolean>;
  openLink(url: string): Promise<boolean>;
  onEvent(listener: (e: UiEvent) => void): () => void;
}

export interface ApprovalApi {
  current(): Promise<ApprovalView | null>;
  decide(decision: "approve" | "reject"): Promise<boolean>;
  language(): Promise<string>;
  onChange(listener: () => void): () => void;
}

export const api = (): MegabrainApi | undefined => (globalThis as { megabrain?: MegabrainApi }).megabrain;
export const approvalApi = (): ApprovalApi | undefined => (globalThis as { megabrainApproval?: ApprovalApi }).megabrainApproval;
