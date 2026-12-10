/** Доступ к API preload. Типы — из общих модулей; вызовов Node.js здесь нет. */
import type { ApprovalView, AttachmentEvent, LanguageView, UiEvent, UiSnapshot } from "../../src/shared/ui";
import type { SpaceFile } from "../../src/shared/space-files";
import type { ConversationList, ConversationSummary } from "../../src/shared/conversations";
import type { DialogState } from "../../src/shared/dialog";
import type {
  DirectoryDepartment,
  DirectoryUser,
  MessageAuthor,
  SpaceAgentView,
  SpaceConnectionView,
  SpaceDetails,
  SpaceDirectory,
  SpaceMemberView,
  SpaceRole,
  SpaceRoster,
  SpaceSummary,
  ThreadSummary,
} from "../../src/shared/spaces";
import type { OpEntry } from "../../src/main/device/oplog";

export type {
  ApprovalView,
  AttachmentEvent,
  DialogState,
  DirectoryDepartment,
  DirectoryUser,
  LanguageView,
  MessageAuthor,
  OpEntry,
  SpaceAgentView,
  SpaceConnectionView,
  SpaceDetails,
  SpaceDirectory,
  SpaceMemberView,
  SpaceRole,
  SpaceRoster,
  SpaceSummary,
  ThreadSummary,
  UiEvent,
  UiSnapshot,
};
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
  sendMessage(text: string, attachments?: string[], space?: { spaceId?: string; threadId?: string; mentions?: string[] }): Promise<{ clientMessageId: string; sent: boolean }>;
  listSpace(prefix?: "inbox/" | "docs/" | "artifacts/", spaceId?: string): Promise<Result<SpaceFile[]>>;
  /** Системный диалог выбора файлов; ход загрузки — событиями `attachment`. */
  attachFiles(space?: { spaceId?: string; streamKey?: string }): Promise<string[]>;
  /** Перетащенные в окно файлы. */
  attachDropped(files: File[], space?: { spaceId?: string; streamKey?: string }): Promise<string[]>;
  openSpaceFile(path: string, spaceId?: string): Promise<Result<void>>;
  readSpaceMarkdown(path: string, spaceId?: string): Promise<Result<string>>;
  readSpaceText(path: string, spaceId?: string): Promise<Result<string>>;
  writeSpaceText(path: string, content: string, spaceId?: string): Promise<Result<SpaceFile>>;
  /** Диалоги пользователя: текущий и архив, новые сверху. */
  listConversations(): Promise<Result<ConversationList>>;
  /** Сделать диалог текущим; без идентификатора — начать новый. Лента меняется событием `dialog`. */
  switchConversation(conversationId?: string): Promise<Result<{ conversationId: string }>>;
  saveSpaceFile(path: string, spaceId?: string): Promise<Result<boolean>>;
  /** Удалить файл пространства (после подтверждения в интерфейсе). */
  deleteSpaceFile(path: string, spaceId?: string): Promise<Result<void>>;
  retryMessage(id: string, streamKey?: string): Promise<boolean>;
  listSpaces(): Promise<Result<SpaceSummary[]>>;
  getSpace(spaceId: string): Promise<Result<SpaceDetails>>;
  createSpace(req: { title: string; description?: string }): Promise<Result<SpaceDetails>>;
  listSpaceMembers(spaceId: string): Promise<Result<SpaceMemberView[]>>;
  addSpaceMember(req: { spaceId: string; subjectType?: "user"; subjectId: string; role: SpaceRole }): Promise<Result<SpaceDetails>>;
  updateSpaceMemberRole(req: { spaceId: string; userId: string; role: SpaceRole }): Promise<Result<SpaceDetails>>;
  removeSpaceMember(req: { spaceId: string; userId: string }): Promise<Result<SpaceDetails>>;
  getSpaceRoster(spaceId: string): Promise<Result<SpaceRoster>>;
  listSpaceDirectory(req?: { q?: string; departmentId?: number }): Promise<Result<SpaceDirectory>>;
  listThreads(spaceId: string): Promise<Result<ThreadSummary[]>>;
  createThread(req: { spaceId: string; title: string }): Promise<Result<ThreadSummary>>;
  openThread(req: { spaceId: string; threadId: string }): Promise<Result<{ streamKey: string; dialog: DialogState }>>;
  closeThread(req: { spaceId: string; threadId: string }): Promise<Result<void>>;
  pinArtifact(req: { spaceId: string; path: string; pinned: boolean; artifactId?: string; threadId?: string; tags?: string[] }): Promise<Result<unknown>>;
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
