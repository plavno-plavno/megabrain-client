/** Events from main to renderer and UI state. Tokens and opened folder paths outside the folders screen are omitted here. */
import type { ApprovalReason, IndexStatus } from "./context.js";
import type { DialogEvent, DialogState } from "./dialog.js";
import type { Language } from "./i18n.js";
import type { PagePreviewState } from "./page-agent.js";
import type { QuotaExceededDetail } from "./quotas.js";
import type {
  SpaceRole,
  SpaceUnreadSummary,
  ThreadActivityEvent,
  ThreadReadWatermarkEvent,
} from "./spaces.js";

export type SessionView = {
  readonly state: "signed_out" | "signing_in" | "signed_in";
  readonly waitingForBrowser?: boolean;
  readonly userId?: string;
  readonly tenant?: string;
  readonly email?: string;
  readonly avatarUrl?: string | null;
  readonly customAvatar?: boolean;
  readonly reason?: { readonly kind: string; readonly message: string };
  /** Keychain unavailable: sign-in will be required after restart. */
  readonly ephemeral: boolean;
};

export interface AppStatus {
  readonly session: SessionView;
  readonly connection: "idle" | "connecting" | "online" | "offline" | "cert_error" | "unauthorized";
  readonly connectionError?: string;
  /** Policy flags for UI; null means policy has not been received (no local tools). */
  readonly policy: { readonly allowRoots: boolean; readonly canCreateSpace?: boolean } | null;
}

export type ClientUpdate = { version: string; phase: "downloading" | "ready" | "retry" };

export type UiEvent =
  | { readonly kind:"approval.inbox"; readonly items: readonly import("./approval-inbox.js").InboxItem[] }
  | { readonly kind: "sound"; readonly cue: "message" | "notice"; readonly id: string }
  | { readonly kind: "client.update"; readonly update: ClientUpdate }
  | { readonly kind: "status"; readonly status: AppStatus }
  | { readonly kind: "dialog"; readonly event: DialogEvent; readonly streamKey?: string }
  | { readonly kind: "dialog.reset"; readonly streamKey?: string }
  /** Current conversation changed or received new messages: refresh conversation list. */
  | { readonly kind: "conversations" }
  | { readonly kind: "spaces.updated"; readonly spaceId?: string; readonly reason?: string }
  | { readonly kind: "space.revoked"; readonly spaceId: string; readonly reason: "member_removed" | "role_changed" | "archived" | "forbidden"; readonly role?: SpaceRole }
  | { readonly kind: "roots"; readonly roots: readonly RootView[]; readonly filesEnabled: boolean }
  | { readonly kind: "error"; readonly code: string; readonly message: string; readonly quota?: QuotaExceededDetail }
  | { readonly kind: "language"; readonly language: Language; readonly rtl: boolean }
  | { readonly kind: "unread.snapshot"; readonly spaces: readonly SpaceUnreadSummary[] }
  | { readonly kind: "thread.activity"; readonly event: ThreadActivityEvent; readonly announce?: boolean }
  | { readonly kind: "thread.read_watermark"; readonly event: ThreadReadWatermarkEvent }
  | { readonly kind: "navigate"; readonly spaceId: string; readonly threadId?: string; readonly focusMessageId?: string }
  | { readonly kind: "pagePreview.state"; readonly previewId: string; readonly state: PagePreviewState; readonly reason?: string }
  | { readonly kind: "pagePreview.escape"; readonly previewId: string }
  | { readonly kind: "context.indexing"; readonly spaceId?: string; readonly path: string; readonly status: IndexStatus; readonly error?: string }
  | { readonly kind: "shortcut.search" }
  | AttachmentEvent;

/** Attachment upload progress: space path is populated once the file is accepted. */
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

/** UI language for the window. */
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
  readonly inbox?: readonly import("./approval-inbox.js").InboxItem[];
  readonly status: AppStatus;
  readonly dialog: DialogState;
  readonly dialogs?: Readonly<Record<string, DialogState>>;
  readonly roots: readonly RootView[];
  readonly filesEnabled: boolean;
}

/** What the approval window displays (controlled by main): actual arguments and full path. */
export type ApprovalView =
  | {
      readonly kind: "server";
      readonly requestId: string;
      readonly tool: string;
      /** Actual call arguments in human-readable form. */
      readonly args: string;
      readonly scope: "call" | "session";
      readonly runId: string;
      /** Reason why approval was triggered (`untrusted_context` shows a Space-document warning banner). */
      readonly reason?: ApprovalReason;
      /** Agent that requested the call (ID and version). */
      readonly agent?: string;
      readonly spaceId?: string;
      readonly spaceName?: string;
      readonly threadId?: string;
      readonly threadName?: string;
      readonly initiatedBy?: string;
      readonly expiresAt?: string;
    }
  | { readonly kind: "upload"; readonly requestId: string; readonly rootName: string; readonly absPath: string; readonly size: number; readonly target: string };

export interface LockView {
  signedIn: boolean;
  locked: boolean;
  configured: boolean;
  minutes: number;
  retryAt: number;
}
