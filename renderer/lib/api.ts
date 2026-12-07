/** Доступ к API preload. Типы — из общих модулей; вызовов Node.js здесь нет. */
import type { ApprovalView, UiEvent, UiSnapshot } from "../../src/shared/ui";
import type { OpEntry } from "../../src/main/device/oplog";

export type { ApprovalView, OpEntry, UiEvent, UiSnapshot };

export interface NotificationSettings {
  email: string;
  phone: string | null;
  channel: "email" | "whatsapp";
}
type Result<T> = { ok: true; value: T } | { ok: false; error: { code: string; message: string } };
export type PickResult = { kind: "added"; warnHome: boolean } | { kind: "cancelled" } | { kind: "denied"; category: string } | { kind: "policy" } | { kind: "duplicate" };

export interface MegabrainApi {
  login(): Promise<{ ok: boolean; reason?: { kind: string; message: string } }>;
  logout(): Promise<unknown>;
  getState(): Promise<UiSnapshot>;
  sendMessage(text: string): Promise<{ clientMessageId: string; sent: boolean }>;
  retryMessage(id: string): Promise<boolean>;
  cancelTask(taskId: string): Promise<boolean>;
  pickFolder(): Promise<PickResult>;
  closeFolder(rootId: string): Promise<boolean>;
  setFilesEnabled(enabled: boolean): Promise<boolean>;
  listOperations(): Promise<OpEntry[]>;
  getNotificationSettings(): Promise<Result<NotificationSettings>>;
  saveNotificationSettings(s: { phone: string | null; channel: "email" | "whatsapp" }): Promise<Result<NotificationSettings>>;
  openApproval(requestId: string): Promise<boolean>;
  openLink(url: string): Promise<boolean>;
  onEvent(listener: (e: UiEvent) => void): () => void;
}

export interface ApprovalApi {
  current(): Promise<ApprovalView | null>;
  decide(decision: "approve" | "reject"): Promise<boolean>;
  onChange(listener: () => void): () => void;
}

export const api = (): MegabrainApi | undefined => (globalThis as { megabrain?: MegabrainApi }).megabrain;
export const approvalApi = (): ApprovalApi | undefined => (globalThis as { megabrainApproval?: ApprovalApi }).megabrainApproval;
