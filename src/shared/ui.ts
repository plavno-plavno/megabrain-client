/** События main → renderer и состояние для интерфейса. Токена и путей открытых папок за пределами экрана папок здесь нет. */
import type { DialogEvent, DialogState } from "./dialog.js";
import type { Language } from "./i18n.js";
import type { SpaceRole } from "./spaces.js";

export type SessionView = {
  readonly state: "signed_out" | "signing_in" | "signed_in";
  readonly email?: string;
  readonly reason?: { readonly kind: string; readonly message: string };
  /** Хранилище ключей недоступно: вход потребуется после перезапуска. */
  readonly ephemeral: boolean;
};

export interface AppStatus {
  readonly session: SessionView;
  readonly connection: "idle" | "connecting" | "online" | "offline" | "cert_error" | "unauthorized";
  readonly connectionError?: string;
  /** Признаки политики для интерфейса; null — политика не получена (локальных инструментов нет). */
  readonly policy: { readonly allowRoots: boolean; readonly canCreateSpace?: boolean } | null;
}

export type UiEvent =
  | { readonly kind: "status"; readonly status: AppStatus }
  | { readonly kind: "dialog"; readonly event: DialogEvent; readonly streamKey?: string }
  | { readonly kind: "dialog.reset"; readonly streamKey?: string }
  /** Текущий диалог сменился или в нём появились реплики: обновить список диалогов. */
  | { readonly kind: "conversations" }
  | { readonly kind: "spaces.updated"; readonly spaceId?: string; readonly reason?: string }
  | { readonly kind: "space.revoked"; readonly spaceId: string; readonly reason: "member_removed" | "role_changed" | "archived" | "forbidden"; readonly role?: SpaceRole }
  | { readonly kind: "roots"; readonly roots: readonly RootView[]; readonly filesEnabled: boolean }
  | { readonly kind: "error"; readonly code: string; readonly message: string }
  | { readonly kind: "language"; readonly language: Language; readonly rtl: boolean }
  | AttachmentEvent;

/** Ход загрузки вложения: путь в пространстве появляется, когда файл принят. */
export interface AttachmentEvent {
  readonly kind: "attachment";
  readonly id: string;
  readonly name: string;
  readonly size: number;
  readonly state: "uploading" | "ready" | "failed";
  readonly path?: string;
  readonly error?: string;
  readonly streamKey?: string;
  readonly spaceId?: string;
}

/** Язык интерфейса для окна. */
export interface LanguageView {
  readonly language: Language;
  readonly rtl: boolean;
}

export interface RootView {
  readonly id: string;
  readonly name: string;
  readonly path: string;
  readonly available: boolean;
}

export interface UiSnapshot {
  readonly status: AppStatus;
  readonly dialog: DialogState;
  readonly dialogs?: Readonly<Record<string, DialogState>>;
  readonly roots: readonly RootView[];
  readonly filesEnabled: boolean;
}

/** Что показывает окно согласования (под управлением main): фактические аргументы и полный путь. */
export type ApprovalView =
  | {
      readonly kind: "server";
      readonly requestId: string;
      readonly tool: string;
      /** Фактические аргументы вызова в читаемом виде. */
      readonly args: string;
      readonly scope: "call" | "session";
      readonly runId: string;
      /** Агент, запросивший вызов (идентификатор и версия). */
      readonly agent?: string;
      readonly spaceId?: string;
      readonly spaceName?: string;
      readonly threadId?: string;
      readonly threadName?: string;
      readonly initiatedBy?: string;
    }
  | { readonly kind: "upload"; readonly requestId: string; readonly rootName: string; readonly absPath: string; readonly size: number; readonly target: string };
