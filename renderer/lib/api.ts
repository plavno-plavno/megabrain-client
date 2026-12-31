import type { DirectCommand, DirectResponse } from "../../src/shared/direct";
/** Access to the preload API. Types come from shared modules; no Node.js calls here. */
import type { ApprovalView, AttachmentEvent, LanguageView, UiEvent, UiSnapshot } from "../../src/shared/ui";
import type {
  ArtifactDocMeta,
  ArtifactDocVisualStatus,
  DocBlueprint,
  DocFidelity,
  DocImportWarning,
  DocTemplateId,
  DocxCreateResult,
  DocxReadResult,
  DocxWriteResult,
} from "../../src/shared/docx";
import type {
  ArtifactPageMeta,
  ArtifactPageStatus,
  PagePreviewBounds,
  PagePreviewOpenResult,
  PagePreviewSourceResult,
  PagePreviewState,
  PageVerificationReport,
} from "../../src/shared/page-agent";
import type {
  ActiveContextChip,
  ActiveContextsResponse,
  ApprovalReason,
  CitationRef,
  ContextAnchor,
  ContextBlock,
  ContextBlocksReadOptions,
  ContextBlocksResponse,
  ContextTableResponse,
  ContextIndexingEvent,
  ContextLevel,
  ContextSensitivity,
  ContextMember,
  ContextMemberInput,
  ContextMemberRefType,
  ContextShareMode,
  ContextShareRecord,
  ContextShareTargetType,
  ContextSnapshotMember,
  ContextSnapshotRecord,
  IndexStatus,
  NamedContextDetail,
  NamedContextSummary,
  PreviewAnchor,
  SharedViaInfo,
} from "../../src/shared/context";
import type { SpaceFile, SpaceFilePreview } from "../../src/shared/space-files";
import type { ConversationList, ConversationSummary, ShownMessage } from "../../src/shared/conversations";
import type {
  SearchAuthor,
  SearchContextInput,
  SearchContextMessage,
  SearchContextResult,
  SearchFileSection,
  SearchHighlightRange,
  SearchHit,
  SearchHitKind,
  SearchQueryInput,
  SearchResults,
  SearchScope,
  SearchTotalByCategory,
} from "../../src/shared/search";
import type { DialogState } from "../../src/shared/dialog";
import type {
  DepartmentQuotaSummary,
  QuotaExceededDetail,
  QuotaScope,
  QuotaWindowKind,
  QuotaWindowState,
  UserQuotaSnapshot,
} from "../../src/shared/quotas";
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
  SpaceUnreadSummary,
  ThreadActivityEvent,
  ThreadNotifyMode,
  ThreadReaderView,
  ThreadReadWatermarkEvent,
  ThreadSummary,
} from "../../src/shared/spaces";
import type { OpEntry } from "../../src/main/device/oplog";

export type {
  ActiveContextChip,
  ActiveContextsResponse,
  ApprovalReason,
  ApprovalView,
  ArtifactDocMeta,
  ArtifactDocVisualStatus,
  ArtifactPageMeta,
  ArtifactPageStatus,
  AttachmentEvent,
  CitationRef,
  ContextAnchor,
  ContextBlock,
  ContextBlocksReadOptions,
  ContextBlocksResponse,
  ContextTableResponse,
  ContextIndexingEvent,
  ContextLevel,
  ContextSensitivity,
  ContextMember,
  ContextMemberInput,
  ContextMemberRefType,
  ContextShareMode,
  ContextShareRecord,
  ContextShareTargetType,
  ContextSnapshotMember,
  ContextSnapshotRecord,
  DialogState,
  DirectoryDepartment,
  DirectoryUser,
  DocBlueprint,
  DocFidelity,
  DocImportWarning,
  DocTemplateId,
  DocxCreateResult,
  DocxReadResult,
  DocxWriteResult,
  IndexStatus,
  LanguageView,
  MessageAuthor,
  NamedContextDetail,
  NamedContextSummary,
  OpEntry,
  PagePreviewBounds,
  PagePreviewOpenResult,
  PagePreviewSourceResult,
  PagePreviewState,
  PageVerificationReport,
  PreviewAnchor,
  SharedViaInfo,
  SpaceAgentView,
  SpaceConnectionView,
  SpaceDetails,
  SpaceDirectory,
  SpaceMemberView,
  SpaceRole,
  SpaceRoster,
  SpaceSummary,
  SpaceUnreadSummary,
  ThreadActivityEvent,
  ThreadNotifyMode,
  ThreadReaderView,
  ThreadReadWatermarkEvent,
  ThreadSummary,
  UiEvent,
  UiSnapshot,
};
export type SpaceFileView = SpaceFile;
export type {
  ConversationList,
  ConversationSummary,
  DepartmentQuotaSummary,
  QuotaExceededDetail,
  QuotaScope,
  QuotaWindowKind,
  QuotaWindowState,
  SearchAuthor,
  SearchContextInput,
  SearchContextMessage,
  SearchContextResult,
  SearchFileSection,
  SearchHighlightRange,
  SearchHit,
  SearchHitKind,
  SearchQueryInput,
  SearchResults,
  SearchScope,
  SearchTotalByCategory,
  ShownMessage,
  UserQuotaSnapshot,
};

export type MailProvider = "google" | "microsoft";
export interface NotificationSettings {
  /** null means no address: without a WhatsApp number or mailbox, notifications go only to the app. */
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
  readonly capabilities?: {
    browserLogin: boolean;
    localFiles: boolean;
    localLock: boolean;
    nativePreview: boolean;
    embeddedApprovals: boolean;
  };
  getClientUpdate(): Promise<import("../../src/shared/ui").ClientUpdate | undefined>;
  restartForUpdate(version: string): Promise<boolean>;
  cancelLogin(): Promise<void>;
  copyLoginLink(): Promise<boolean>;
  login(): Promise<{ ok: boolean; reason?: { kind: string; message: string } }>;
  logout(): Promise<unknown>;
  lockState(): Promise<import("../../src/shared/ui").LockView>;
  lockNow(): Promise<void>;
  unlock(password: string): Promise<boolean>;
  setLock(password: string, next: string, minutes: number): Promise<boolean>;
  onLock(callback: (state: import("../../src/shared/ui").LockView) => void): () => void;
  getState(): Promise<UiSnapshot>;
  sendMessage(text: string, attachments?: string[], space?: { spaceId?: string; threadId?: string; mentions?: string[] }): Promise<{ clientMessageId: string; sent: boolean }>;
  listSpace(prefix?: "inbox/" | "docs/" | "artifacts/", spaceId?: string): Promise<Result<SpaceFile[]>>;
  /** System file picker dialog; upload progress is reported via `attachment` events. */
  attachFiles(space?: { spaceId?: string; streamKey?: string; originThreadId?: string }): Promise<string[]>;
  /** Files dropped into the window. */
  attachDropped(files: File[], space?: { spaceId?: string; streamKey?: string; originThreadId?: string }): Promise<string[]>;
  openSpaceFile(path: string, spaceId?: string): Promise<Result<void>>;
  readSpaceMarkdown(path: string, spaceId?: string): Promise<Result<string>>;
  readSpacePreview(path: string, spaceId?: string): Promise<Result<SpaceFilePreview>>;
  readSpaceBlocks(path: string, spaceId?: string, opts?: ContextBlocksReadOptions): Promise<Result<ContextBlocksResponse>>;
  readSpaceTable(path: string, spaceId?: string, opts?: ContextBlocksReadOptions): Promise<Result<ContextTableResponse>>;
  listContexts(req?: { spaceId?: string; includeShared?: boolean }): Promise<Result<NamedContextSummary[]>>;
  getActiveContexts(req?: { spaceId?: string; threadId?: string; conversationId?: string }): Promise<Result<ActiveContextsResponse>>;
  getContext(req: { contextId: string; spaceId?: string; threadId?: string; conversationId?: string }): Promise<Result<NamedContextDetail>>;
  createContext(req: { spaceId?: string; name: string; description?: string; threadId?: string; members?: ContextMemberInput[] }): Promise<Result<NamedContextDetail>>;
  updateContext(req: { contextId: string; spaceId?: string; name?: string; description?: string; archive?: boolean }): Promise<Result<NamedContextSummary>>;
  addContextMembers(req: { contextId: string; spaceId?: string; members: ContextMemberInput[] }): Promise<Result<ContextMember[]>>;
  removeContextMember(req: { contextId: string; spaceId?: string; refType: ContextMemberRefType; refScope: string; refId: string }): Promise<Result<ContextMember[]>>;
  shareContext(req: { contextId: string; spaceId?: string; mode: ContextShareMode; targetType: ContextShareTargetType; targetId: string; expiresAt?: string }): Promise<Result<ContextShareRecord>>;
  revokeContextShare(req: { contextId: string; shareId: string; spaceId?: string }): Promise<Result<{ contextId: string; shareId: string }>>;
  readSpaceText(path: string, spaceId?: string): Promise<Result<string>>;
  writeSpaceText(path: string, content: string, spaceId?: string): Promise<Result<SpaceFile>>;
  /** User dialogs: active and archived, newest first. */
  listConversations(): Promise<Result<ConversationList>>;
  /** Set the active dialog; omit the ID to start a new one. The feed updates via a `dialog` event. */
  messageAction?(input:import("../../src/shared/interactions").ActionInput):Promise<Result<import("../../src/shared/interactions").ActionResult>>;
  switchConversation(conversationId?: string): Promise<Result<{ conversationId: string; messages?: ShownMessage[] }>>;
  saveSpaceFile(path: string, spaceId?: string): Promise<Result<boolean>>;
  /** Delete a space file (after UI confirmation). */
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
  fileShares(command: import("../../src/shared/file-sharing").ShareCommand): Promise<Result<import("../../src/shared/file-sharing").ShareResponse>>;
  direct<C extends DirectCommand>(command: C): Promise<Result<DirectResponse<C>>>;
  listSpaceDirectory(req?: { q?: string; departmentId?: number }): Promise<Result<SpaceDirectory>>;
  listThreads(spaceId: string): Promise<Result<ThreadSummary[]>>;
  createThread(req: { spaceId: string; title: string }): Promise<Result<ThreadSummary>>;
  olderMessages(req: { spaceId: string; threadId: string; beforeSeq: number }): Promise<Result<boolean>>;
  openThread(req: { spaceId: string; threadId: string }): Promise<Result<{ streamKey: string; dialog: DialogState }>>;
  closeThread(req: { spaceId: string; threadId: string }): Promise<Result<void>>;
  deleteThread(req: { spaceId: string; threadId: string }): Promise<Result<void>>;
  syncUnread(): Promise<Result<SpaceUnreadSummary[]>>;
  markThreadRead(req: { spaceId: string; threadId: string; seq: number }): Promise<Result<void>>;
  listThreadReaders(req: { spaceId: string; threadId: string; seq: number }): Promise<Result<ThreadReaderView[]>>;
  setThreadNotifyMode(req: { spaceId: string; threadId: string; mode: ThreadNotifyMode }): Promise<Result<void>>;
  setActiveView(req: { focused: boolean; screen: string; spaceId?: string; threadId?: string }): Promise<void>;
  pinArtifact(req: { spaceId: string; path: string; pinned: boolean; artifactId?: string; threadId?: string; tags?: string[] }): Promise<Result<unknown>>;
  invitationReviews():Promise<Result<import("../../src/shared/approval-inbox").InviteReview[]>>;
  proposeInvitation(req:import("../../src/shared/approval-inbox").InviteProposal):Promise<Result<{ok:true}>>;
  reviewInvitation(req:import("../../src/shared/approval-inbox").InviteDecision):Promise<Result<{ok:true}>>;
  listRecurring(page: number): Promise<Result<import("../../src/shared/recurring").RecurringTask[]>>;
  controlRecurring(input: import("../../src/shared/recurring").TaskCommand): Promise<Result<{ ok: true }>>;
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
  setAvatar(avatar: string | null): Promise<Result<{ avatarUrl: string | null; customAvatar: boolean }>>;
  setLanguage(language: import("../../src/shared/i18n").Language): Promise<Result<LanguageView>>;
  openApproval(requestId: string): Promise<boolean>;
  connectors?(command: Record<string, unknown>, space?: string): Promise<unknown>;
  openLink(url: string): Promise<boolean>;
  openPagePreview(req: { path: string; spaceId?: string; expectedSha256?: string; reportPath?: string }): Promise<Result<PagePreviewOpenResult>>;
  setPagePreviewBounds(req: { previewId: string; bounds: PagePreviewBounds }): Promise<boolean>;
  setPagePreviewVisible(req: { previewId: string; visible: boolean }): Promise<boolean>;
  reloadPagePreview(previewId: string): Promise<boolean>;
  focusPagePreview(previewId: string): Promise<boolean>;
  closePagePreview(previewId: string): Promise<boolean>;
  readPageSource(path: string, spaceId?: string): Promise<Result<PagePreviewSourceResult>>;
  readPageReport(path: string, spaceId?: string): Promise<Result<PageVerificationReport>>;
  openPageInBrowser(req: { path: string; spaceId?: string; confirmed: true }): Promise<Result<void>>;
  readPageThumbnail(path: string, spaceId?: string): Promise<Result<string>>;
  searchWorkspace(req: SearchQueryInput): Promise<Result<SearchResults>>;
  getSearchContext(req: SearchContextInput): Promise<Result<SearchContextResult>>;
  readDocx(path: string, spaceId?: string): Promise<Result<DocxReadResult>>;
  writeDocx(req: { path: string; blueprint: DocBlueprint; expectedSha256?: string; spaceId?: string }): Promise<Result<DocxWriteResult>>;
  createDocx(req: { name: string; title?: string; template?: DocTemplateId; spaceId?: string }): Promise<Result<DocxCreateResult>>;
  getQuotas(): Promise<UserQuotaSnapshot | null>;
  onEvent(listener: (e: UiEvent) => void): () => void;
}

export interface ApprovalApi {
  current(): Promise<ApprovalView | null>;
  decide(decision: "approve" | "reject",requestId:string): Promise<boolean>;
  language(): Promise<string>;
  onChange(listener: () => void): () => void;
}

export const api = (): MegabrainApi | undefined => (globalThis as { megabrain?: MegabrainApi }).megabrain;
export const approvalApi = (): ApprovalApi | undefined => (globalThis as { megabrainApproval?: ApprovalApi }).megabrainApproval;
