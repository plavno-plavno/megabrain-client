import type { HistoryPage, ThreadCache } from "./thread-cache.js";
import { ApprovalInbox, type InboxItem } from "../shared/approval-inbox.js";
import { randomUUID } from "node:crypto";
import { PROTOCOL_VERSION, type ClientHello, type LocalToolName, type ServerMessage } from "@megabrain/contracts";
import { ContextIndexingEvent, type ContextIndexingEvent as ContextIndexingEventType } from "../shared/context.js";
import { applyDialogEvent, emptyDialog, pendingApprovals, type Approval, type DialogEvent, type DialogState } from "../shared/dialog.js";
import type { ShownMessage } from "../shared/conversations.js";
import {
  PERSONAL_STREAM_KEY,
  computeOtherReadWatermark,
  parseSpaceStreamKey,
  spaceStreamKey,
  type MessageAuthor,
  type SpaceRole,
  type SpaceUnreadSummary,
  type ThreadActivityEvent,
  type ThreadNotifyMode,
  type ThreadReadWatermarkEvent,
} from "../shared/spaces.js";
import type { AppStatus, UiEvent } from "../shared/ui.js";
import type { QuotaExceededDetail } from "../shared/quotas.js";
import { GatewayConnection, type ConnectionStatus, type GatewayMessage, type GatewayThreadSubscription } from "./gateway/connection.js";
import { asMultiCursorStore, type CursorStore, type MultiCursorStore } from "./gateway/cursor-store.js";
import type { SessionManager } from "./session/session-manager.js";
import { tr } from "./i18n.js";

/** Phase 1 file tools (spec `local-fs-tools`). */
export const STAGE1_TOOLS: readonly LocalToolName[] = ["fs.list", "fs.stat", "fs.search", "fs.read", "fs.upload"];

/** OS capabilities provided by Electron (mocked in tests). */
export interface Platform {
  /** OS system notification; `onClick` focuses the application. */
  notify(title: string, body: string, onClick?: () => void): void;
  /** Whether the application window is focused. */
  isFocused(): boolean;
  /** Event for the UI. */
  emit(e: UiEvent): void;
  /** Show the approval window for a request (managed by main). */
  showApproval(a: Approval): void;
  /** Display the unread message count on the app badge / tray. */
  setBadgeCount?(count: number): void;
  /** Request to close the approval window (decided on another device, cancelled, expired). */
  closeApproval(requestId: string): void;
}

/** Shared folders and file access: advertised in `client.hello` (group 6, 7.4). */
export interface RootsProvider {
  /** Active folders (accessible, when permitted by policy and file access is enabled). */
  announced(): ClientHello["roots"];
}

/** Handling of `device.call` (group 8). */
export interface DeviceCallHandler {
  handle(call: Extract<ServerMessage, { type: "device.call" }>, send: (m: import("@megabrain/contracts").DeviceResult) => boolean): void;
  /** Session ended: in-flight calls are aborted, new ones are not executed. */
  abortAll(reason: string): void;
}

/** Responses and errors for out-of-stream requests (`files.*`, `conversations.*`). */
export interface RequestChannel {
  onRaw(raw: unknown): boolean;
  onError(e: { code: string; message: string; ref?: string }): boolean;
  abortAll(reason: string): void;
}

export interface ClientCoreOptions {
  readonly avatar?: () => { avatarUrl?: string | null; customAvatar?: boolean };
  readonly gatewayUrl: string;
  readonly gatewayCa?: string;
  readonly session: Pick<SessionManager, "snapshot" | "token" | "logout" | "invalidate">;
  readonly historyFor?: (account: {tenant:string;userId:string}) => ThreadCache | undefined;
  readonly cursorFor: (account: { tenant: string; userId: string }) => CursorStore | MultiCursorStore;
  readonly platform: Platform;
  readonly roots: RootsProvider;
  readonly device: DeviceCallHandler;
  readonly backoff?: { readonly baseMs?: number; readonly maxMs?: number };
  /** Responses and errors for file requests (`files.*`). */
  readonly files?: RequestChannel;
  /** User conversations (`conversations.*`, `conversation.switched` event). */
  readonly conversations?: RequestChannel;
  /** Spaces and threads (`threads.*`, `artifacts.pin`, access events). */
  readonly spaces?: RequestChannel;
  /** Server-side workspace search (`search.query`, `search.context`). */
  readonly search?: RequestChannel;
  /** Current session author profile for optimistic local rendering of a thread message. */
  readonly currentAuthor?: (spaceId: string) => MessageAuthor | undefined;
  /** Permission check for making an approval decision (e.g., forbidden for viewer). */
  readonly canApprove?: (a: Approval) => boolean;
  /** Human-readable Space name by spaceId for OS notifications. */
  readonly spaceTitleOf?: (spaceId: string) => string | undefined;
  /** Human-readable thread name by `(spaceId, threadId)` for OS notifications. */
  readonly threadTitleOf?: (spaceId: string, threadId: string) => string | undefined;
  /** Callback invoked when summary counters need to be synced after a server/connection event. */
  readonly onSyncUnread?: () => void;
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
 * Main process core: session -> gateway connection -> personal conversation and space thread feeds, tasks,
 * notifications, approvals; `device.call` is routed to the local tools pipeline (isolated from Spaces).
 */
export class ClientCore {
  private conn: GatewayConnection | undefined;
  private history?: ThreadCache;
  private readonly candidates = new Map<string, HistoryPage>();
  private cursorStore: MultiCursorStore | undefined;
  private readonly dialogs = new Map<string, DialogState>([[PERSONAL_STREAM_KEY, emptyDialog()]]);
  private readonly activeThreads = new Map<string, GatewayThreadSubscription>();
  private onlineSince = 0;
  private inbox?: InboxItem[];
  get approvalInbox(): readonly InboxItem[] { return this.inbox ?? []; }
  private connection: ConnectionStatus = { state: "idle", attempt: 0 };
  /** Unsent messages keyed by `clientMessageId`: retries occur only on explicit user action. */
  private readonly unsent = new Map<string, UnsentMessage>();
  /** Submitted decisions: `approval.decision` is sent exactly once. */
  private readonly decided = new Set<string>();
  private readonly unreadBySpace = new Map<string, SpaceUnreadSummary>();
  private readonly threadNotifyModes = new Map<string, ThreadNotifyMode>();
  private readonly notifyBurst = new Map<string, number>();
  private windowFocused = true;
  private activeView: { screen: string; spaceId?: string; threadId?: string } = { screen: "dialog" };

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
      session: {
        state: s.state,
        ...(s.waitingForBrowser ? { waitingForBrowser: true } : {}),
        ...(s.state === "signed_in" ? this.o.avatar?.() : {}),
        ...(s.account ? { userId: s.account.userId, tenant: s.account.tenant, email: s.account.email } : {}),
        ...(s.reason ? { reason: s.reason } : {}),
        ephemeral: s.ephemeral,
      },
      connection: this.connection.state,
      ...(this.connection.error ? { connectionError: this.connection.error } : {}),
      policy: policy ? { allowRoots: policy.allowRoots, ...(policy.canCreateSpace !== undefined ? { canCreateSpace: policy.canCreateSpace } : {}) } : null,
    };
  }

  /** Session established (login or relaunch): open connection. */
  async connect(): Promise<void> {
    const s = this.o.session.snapshot();
    if (s.state !== "signed_in" || !s.account || !s.deviceId) return;
    this.conn?.stop();
    const deviceId = s.deviceId;
    this.candidates.clear();
    this.history = this.o.historyFor?.(s.account);
    this.cursorStore = asMultiCursorStore(this.o.cursorFor(s.account));
    this.conn = new GatewayConnection({
      url: this.o.gatewayUrl,
      ...(this.o.gatewayCa ? { ca: this.o.gatewayCa } : {}),
      token: () => this.o.session.token,
      hello: () => this.hello(deviceId),
      cursor: this.cursorStore,
      subscriptions: () => [...this.activeThreads.values()].map(sub => ({...sub, resume: this.canResume(sub.streamKey)})),
      onMessage: (m, streamKey) => this.onServerMessage(m, streamKey),
      onRaw: (raw: unknown) => this.onRawMessage(raw),
      onStatus: (st) => {
        if (st.state !== "online") for (const c of this.channels()) c.abortAll("connection lost");
        const becameOnline = st.state === "online" && this.connection.state !== "online";
        if (becameOnline) { this.onlineSince = Date.now(); this.decided.clear(); }
        this.connection = st;
        this.emitStatus();
        if (becameOnline) this.o.onSyncUnread?.();
      },
      onSessionInvalid: (reason) => void this.endSession(reason),
      ...(this.o.backoff ? { backoff: this.o.backoff } : {}),
    });
    this.conn.start();
    this.emitStatus();
  }

  /** `client.hello`: tools are declared only when the list of active folders is non-empty. */
  hello(deviceId: string): ClientHello {
    const roots = this.o.session.snapshot().policy?.allowRoots ? this.o.roots.announced() : [];
    return { type: "client.hello", protocol: PROTOCOL_VERSION, deviceId, capabilities: roots.length > 0 ? [...STAGE1_TOOLS] : [], roots };
  }

  /** Re-send `client.hello` when folders, policy, or the file access toggle changes. */
  announce(): void {
    this.conn?.sendHello();
    this.emitStatus();
  }

  private canResume(key: string): boolean {
    return this.dialogs.get(key)?.items.some(i => i.kind === "assistant" || (i.kind === "user" && i.status === "sent")) ?? false;
  }

  /** Open a space thread and subscribe to its stream using the saved cursor. */
  async subscribeThread(spaceId: string, threadId: string): Promise<{ streamKey: string; dialog: DialogState }> {
    const streamKey = spaceStreamKey(spaceId, threadId);
    const existing = this.dialogs.get(streamKey);
    const hasItems = this.canResume(streamKey);
    // The in-memory live cursor takes precedence over an older persisted page.
    this.dialogs.delete(streamKey);
    this.dialogs.set(streamKey, existing ?? emptyDialog());
    const active = { spaceId, threadId, streamKey };
    this.activeThreads.set(streamKey, active);
    if (this.conn?.online) {
      if (hasItems) {
        const cursor = await this.cursorStore?.getFor(streamKey);
        if (this.activeThreads.get(streamKey) !== active || !this.conn?.online) return { streamKey, dialog: emptyDialog() };
        this.conn.sendRaw({ type: "space.subscribe", pageSize: 50, spaceId, threadId, ...(cursor ? { cursor } : {}) });
      } else {
        this.conn.forgetStream(streamKey);
        const cached = this.history?.read(spaceId, threadId);
        if (cached) this.candidates.set(streamKey,cached);
        else this.candidates.delete(streamKey);
        this.conn.sendRaw({ type: "space.subscribe", pageSize: 50, spaceId, threadId,
          ...(this.history ? {historyTag: cached?.tag ?? "miss"} : {}) });
      }
    }
    return { streamKey, dialog: this.dialogStateFor(streamKey) };
  }

  async prependHistory(spaceId: string, threadId: string, beforeSeq: number,
    fetchPage: () => Promise<Extract<import("../shared/spaces.js").ThreadsReply, { type: "thread.transcript" }>>) {
    const key = spaceStreamKey(spaceId, threadId);
    const active = this.activeThreads.get(key);
    const valid = () => this.activeThreads.get(key) === active && this.dialogs.get(key)?.historyBefore === beforeSeq;
    if (!active || !valid()) return false;
    const page = await fetchPage();
    if (!valid()) return false;
    this.apply({ type: "local.history", beforeSeq, page: {
      ...page, type: "stream.snapshot", cursor: "0-0", tasks: [], pendingApprovals: [],
    } }, key);
    return true;
  }

  /** Unsubscribe from a space thread and optionally reset local state/cursor. */
  unsubscribeThread(spaceId: string, threadId: string, clearCursor = false): void {
    const streamKey = spaceStreamKey(spaceId, threadId);
    this.activeThreads.delete(streamKey);
    this.candidates.delete(streamKey);
    if (clearCursor) this.history?.drop(spaceId,threadId);
    this.conn?.sendRaw({ type: "space.unsubscribe", spaceId, threadId });
    if (!clearCursor) {
      let inactive = 0;
      for (const [key, dialog] of [...this.dialogs.entries()].reverse()) {
        if (key === PERSONAL_STREAM_KEY || this.activeThreads.has(key)) continue;
        if (dialog.items.some(it => it.kind === "user" && it.status !== "sent") || pendingApprovals(dialog).length) continue;
        if (++inactive <= 10 && dialog.items.length <= 500) continue;
        this.dialogs.delete(key);
        this.conn?.forgetStream(key);
        this.o.platform.emit({kind:"dialog.reset", streamKey:key});
      }
    }
    if (clearCursor) {
      void this.cursorStore?.clearFor(streamKey);
      this.dialogs.delete(streamKey);
      this.o.platform.emit({ kind: "dialog.reset", streamKey });
    }
  }

  /** Handle permission revocation or space archival. */
  revokeSpace(spaceId: string, reason: "member_removed" | "role_changed" | "archived" | "forbidden", role?: SpaceRole): void {
    if (this.inbox && (reason !== "role_changed" || role === "viewer")) this.syncApprovals(this.inbox.filter(r=>r.spaceId!==spaceId));
    this.history?.drop(spaceId);
    const dropStreams = reason === "member_removed" || reason === "archived" || reason === "forbidden";
    for (const [streamKey, sub] of [...this.activeThreads.entries()]) {
      if (sub.spaceId !== spaceId) continue;
      this.candidates.delete(streamKey);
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
    if (dropStreams) {
      for (const key of this.dialogs.keys()) {
        if (parseSpaceStreamKey(key)?.spaceId !== spaceId) continue;
        this.dialogs.delete(key);
        void this.cursorStore?.clearFor(key);
        this.o.platform.emit({kind:"dialog.reset", streamKey:key});
      }
    }
    this.o.platform.emit({ kind: "space.revoked", spaceId, reason, ...(role ? { role } : {}) });
  }

  sendMessage(
    text: string,
    attachments?: readonly string[],
    space?: { readonly spaceId?: string; readonly threadId?: string; readonly mentions?: readonly string[] },
    id = `m-${randomUUID()}`,
  ): { clientMessageId: string; sent: boolean } {
    const att = attachments?.length ? attachments : undefined;
    const isSpace = Boolean(space?.spaceId && space?.threadId);
    const streamKey = isSpace ? spaceStreamKey(space!.spaceId!, space!.threadId!) : PERSONAL_STREAM_KEY;
    const mentions = isSpace && space?.mentions?.length ? space.mentions : undefined;
    const addressedAgentIds = [...new Set(mentions?.filter((m) => m.startsWith("agent:")).map((m) => m.slice(6)))];
    const author = isSpace ? this.o.currentAuthor?.(space!.spaceId!) : undefined;
    this.applyLocal(
      {
        type: "local.user",ts:new Date().toISOString(),
        id,
        text,
        status: "sending",
        ...(att ? { attachments: att } : {}),
        ...(addressedAgentIds.length ? { addressedAgentIds } : {}),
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

  /** Send an out-of-band gateway request (`files.*`, `conversations.*`, `threads.*`, `artifacts.pin`); returns false if disconnected. */
  sendRequest(m: Record<string, unknown>): boolean {
    return this.conn?.sendRaw(m) ?? false;
  }

  /**
   * Display the current conversation fetched from the server (switched locally or on another device): the feed
   * is replaced with its messages, while pending approvals and tasks remain.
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
    return [this.o.files, this.o.conversations, this.o.spaces, this.o.search].filter((c): c is RequestChannel => c !== undefined);
  }

  /** Handles out-of-band gateway events (including `context.indexing`) before channel dispatch. */
  private syncApprovals(rows: InboxItem[]): void {
    const self = this.o.session.snapshot().account?.userId;
    const before = this.inbox ?? [];
    this.inbox = rows.filter(a=>a.initiatedBy===self).map(a=>{
      if(!a.spaceId) return a;
      const spaceTitle=this.o.spaceTitleOf?.(a.spaceId);
      const threadTitle=a.threadId && this.o.threadTitleOf?.(a.spaceId,a.threadId);
      return {...a,...(spaceTitle?{spaceTitle}:{}),...(threadTitle?{threadTitle}:{})};
    });
    const stream = (a: InboxItem) => a.spaceId && a.threadId ? spaceStreamKey(a.spaceId,a.threadId) : PERSONAL_STREAM_KEY;
    for(const a of before) {
      if(a.outcome) continue;
      const next=this.inbox.find(b=>b.requestId===a.requestId);
      if(next && !next.outcome) continue;
      this.decided.delete(a.requestId);
      this.apply({type:"approval.resolved",cursor:"0-0",requestId:a.requestId,outcome:next?.outcome??"withdrawn"},stream(a));
    }
    for(const a of this.inbox) {
      if(a.outcome || before.some(b=>b.requestId===a.requestId)) continue;
      const request={...a,type:"approval.request" as const,cursor:Date.parse(a.at)+"-0"};
      this.apply(request,stream(a));
    }
    this.o.platform.emit({kind:"approval.inbox",items:this.inbox});
  }

  private onRawMessage(raw: unknown): boolean {
    if ((raw as {type?:unknown}|null)?.type==="approval.inbox") {
      const parsed=ApprovalInbox.safeParse(raw);
      if(parsed.success && this.o.session.snapshot().state==="signed_in") this.syncApprovals(parsed.data.items);
      return true;
    }
    if ((raw as { type?: unknown } | null)?.type === "context.indexing") {
      const parsed = ContextIndexingEvent.safeParse(raw);
      if (parsed.success) this.handleContextIndexing(parsed.data);
      return true;
    }
    return this.channels().some((c) => c.onRaw(raw));
  }

  /** Broadcasts a real-time indexing status update (`queued`/`indexing`/`ready`/`failed`) to the renderer. */
  handleContextIndexing(ev: ContextIndexingEventType): void {
    this.o.platform.emit({
      kind: "context.indexing",
      ...(ev.spaceId ? { spaceId: ev.spaceId } : {}),
      path: ev.path,
      status: ev.status,
      ...(ev.error ? { error: ev.error } : {}),
    });
  }

  /** Manual retry of an unsent message with the same ID (retrying does not create a duplicate message on the server). */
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
    const isSpace = Boolean(msg.spaceId && msg.threadId);
    const sent = this.conn?.sendRaw(payload) ?? false;
    if (sent) this.unsent.delete(id);
    else this.unsent.set(id, msg);
    // For Space threads, `"sent"` (✓) confirmation arrives only from the server along with `seq`.
    if (!sent) this.applyLocal({ type: "local.status", id, status: "failed" }, msg.streamKey);
    else if (!isSpace) this.applyLocal({ type: "local.status", id, status: "sent" }, msg.streamKey);
    return sent;
  }

  /** Task cancellation occurs only on explicit user action; status updates via server `task.update`. */
  cancelTask(taskId: string): boolean {
    return this.conn?.send({ type: "task.cancel", taskId }) ?? false;
  }

  /** User decision in the approval dialog: sent exactly once per request and disallowed for the viewer role. */
  decide(requestId: string, decision: "approve" | "reject"): boolean {
    let found: Approval | undefined=this.inbox?.find(a=>a.requestId===requestId);
    if (!this.inbox) for (const d of this.dialogs.values()) {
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
    if(this.inbox) return this.inbox.filter(a=>!a.outcome&&!this.decided.has(a.requestId));
    const out: Approval[] = [];
    for (const d of this.dialogs.values()) {
      for (const a of pendingApprovals(d)) {
        if (!this.decided.has(a.requestId)) out.push(a);
      }
    }
    return out;
  }

  /** Flush any debounced cursors to disk with a defensive upper-bound timeout. */
  async flushCursors(timeoutMs = 2_000): Promise<void> {
    const work = this.conn ? this.conn.flushCursors() : (this.cursorStore?.flush?.() ?? Promise.resolve());
    if (timeoutMs <= 0) {
      await work.catch(() => undefined);
      return;
    }
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        work.catch(() => undefined),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, timeoutMs);
          timer.unref?.();
        }),
      ]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  /** User sign-out: local calls stop, connection closes, cursors flush, and token is removed. */
  async logout(): Promise<void> {
    this.o.device.abortAll("signed out");
    for (const c of this.channels()) c.abortAll("signed out");
    this.conn?.stop();
    await this.flushCursors();
    this.conn = undefined;
    this.cursorStore = undefined;
    await this.o.session.logout();
    this.resetDialog();
  }

  /** App close: connection closes, tasks are not cancelled (spec "Task is client-independent"). */
  shutdown(): void {
    this.o.device.abortAll("app closing");
    for (const c of this.channels()) c.abortAll("app closing");
    this.conn?.stop();
  }

  private async endSession(reason: "expired" | "revoked" | "unauthorized"): Promise<void> {
    this.o.device.abortAll(`session ${reason}`);
    for (const c of this.channels()) c.abortAll(`session ${reason}`);
    this.conn?.stop();
    await this.flushCursors();
    this.conn = undefined;
    this.cursorStore = undefined;
    await this.o.session.invalidate(reason);
    this.resetDialog();
  }

  private resetDialog(): void {
    this.candidates.clear();
    this.history?.clear();
    this.history = undefined;
    this.inbox=undefined;
    this.dialogs.clear();
    this.dialogs.set(PERSONAL_STREAM_KEY, emptyDialog());
    this.activeThreads.clear();
    this.unsent.clear();
    this.decided.clear();
    this.unreadBySpace.clear();
    this.threadNotifyModes.clear();
    this.notifyBurst.clear();
    this.o.platform.setBadgeCount?.(0);
    this.o.platform.emit({ kind: "dialog.reset" });
    this.emitStatus();
  }

  setWindowFocused(focused: boolean): void {
    this.windowFocused = focused;
  }

  setActiveView(view: { screen: string; focused: boolean; spaceId?: string; threadId?: string }): void {
    this.windowFocused = view.focused;
    this.activeView = {
      screen: view.screen,
      ...(view.spaceId ? { spaceId: view.spaceId } : {}),
      ...(view.threadId ? { threadId: view.threadId } : {}),
    };
  }

  rememberThreadModes(threads: readonly { spaceId: string; id: string; notifyMode?: ThreadNotifyMode }[]): void {
    for (const th of threads) {
      if (th.notifyMode) this.threadNotifyModes.set(spaceStreamKey(th.spaceId, th.id), th.notifyMode);
    }
  }

  setThreadNotifyModeLocal(spaceId: string, threadId: string, mode: ThreadNotifyMode): void {
    this.threadNotifyModes.set(spaceStreamKey(spaceId, threadId), mode);
  }

  applyUnreadSnapshot(spaces: readonly SpaceUnreadSummary[]): void {
    this.unreadBySpace.clear();
    for (const s of spaces) this.unreadBySpace.set(s.spaceId, s);
    this.o.platform.emit({ kind: "unread.snapshot", spaces });
    this.refreshDockBadge();
  }

  handleThreadActivity(ev: ThreadActivityEvent): void {
    const selfId = this.o.session.snapshot().account?.userId;
    const key = spaceStreamKey(ev.spaceId, ev.threadId);
    const mode = ev.notifyMode ?? this.threadNotifyModes.get(key) ?? "all";
    const own = !!selfId && ev.author.id === selfId;

    const readingNow =
      this.windowFocused &&
      this.activeView.screen === `space:${ev.spaceId}` &&
      this.activeView.spaceId === ev.spaceId &&
      this.activeView.threadId === ev.threadId;

    const isMentioned = Boolean(selfId && ev.mentionedUserIds.includes(selfId));
    // The ephemeral activity event reaches both open and background threads.
    // Never sound the persisted thread.message a second time during history sync.
    const audible = !own && (mode === "all" || (mode === "mentions" && isMentioned));
    if (audible) this.o.platform.emit({ kind: "sound", cue: "message", id: JSON.stringify([key, ev.messageId]) });
    const shouldNotify = audible && !readingNow;
    const inApp = shouldNotify && this.o.platform.isFocused();
    this.o.platform.emit({ kind: "thread.activity", event: ev, ...(inApp ? { announce: true } : {}) });
    if (own) return;
    if (!readingNow) {
      const prev = this.unreadBySpace.get(ev.spaceId) ?? { spaceId: ev.spaceId, unreadCount: 0, unreadMentions: 0 };
      const addUnread = mode === "muted" ? 0 : mode === "mentions" ? (isMentioned ? 1 : 0) : 1;
      const addMention = isMentioned ? 1 : 0;
      if (addUnread > 0 || addMention > 0) {
        this.unreadBySpace.set(ev.spaceId, {
          spaceId: ev.spaceId,
          unreadCount: prev.unreadCount + addUnread,
          unreadMentions: prev.unreadMentions + addMention,
          latestMsgAt: ev.ts,
        });
        this.o.platform.emit({ kind: "unread.snapshot", spaces: [...this.unreadBySpace.values()] });
        this.refreshDockBadge();
      }
    }

    if (shouldNotify && !inApp) {
      const now = Date.now();
      const last = this.notifyBurst.get(key) ?? 0;
      if (now - last >= 4000) {
        this.notifyBurst.set(key, now);
        const spTitle = this.o.spaceTitleOf?.(ev.spaceId);
        const thTitle = this.o.threadTitleOf?.(ev.spaceId, ev.threadId);
        const title = spTitle && thTitle ? `${spTitle} · ${thTitle}` : thTitle ?? spTitle ?? tr("Новое сообщение");
        const body = ev.preview ? `${ev.author.name}: ${ev.preview}` : ev.author.name;
        this.o.platform.notify(title, body, () => {
          this.o.platform.emit({ kind: "navigate", spaceId: ev.spaceId, threadId: ev.threadId, focusMessageId: ev.messageId });
        });
      }
    }
  }

  handleThreadReadWatermark(ev: ThreadReadWatermarkEvent): void {
    const selfId = this.o.session.snapshot().account?.userId;
    this.o.platform.emit({ kind: "thread.read_watermark", event: ev });
    const streamKey = spaceStreamKey(ev.spaceId, ev.threadId);
    if (this.dialogs.has(streamKey) || this.activeThreads.has(streamKey)) {
      const other = computeOtherReadWatermark(selfId, ev.maxReadSeq, ev.maxReadByUser, ev.secondReadSeq);
      this.applyLocal(
        {
          type: "local.watermark",
          ...(selfId && ev.readerUserId === selfId ? { lastReadSeq: ev.readerLastReadSeq } : {}),
          otherReadWatermark: other,
        },
        streamKey,
      );
    }
    if (selfId && ev.readerUserId === selfId) {
      this.o.onSyncUnread?.();
    }
  }

  private refreshDockBadge(): void {
    let total = 0;
    for (const s of this.unreadBySpace.values()) total += s.unreadCount;
    this.o.platform.setBadgeCount?.(total);
  }

  private onServerMessage(m: GatewayMessage, streamKey: string): void | false {
    if (m.type === "approval.request") {
      const request=m as Approval;
      if(this.inbox || ((request.spaceId || streamKey !== PERSONAL_STREAM_KEY) && (!request.initiatedBy || request.initiatedBy!==this.o.session.snapshot().account?.userId))) return;
    }
    if(m.type==="stream.snapshot"){
      const ext = m as typeof m & {spaceId?:string; threadId?:string; historyTag?:string; historyUnchanged?:boolean};
      const sub = this.activeThreads.get(streamKey);
      const candidate = this.candidates.get(streamKey);
      this.candidates.delete(streamKey);
      if (ext.historyTag || ext.historyUnchanged) {
        if (!sub || sub.spaceId !== ext.spaceId || sub.threadId !== ext.threadId) return false;
        if (ext.historyUnchanged) {
          if (!candidate || candidate.tag !== ext.historyTag || m.messages.length) {
            // A transient disconnect or rapid switch may have discarded the matching page.
            this.conn?.sendRaw({type:"space.subscribe",pageSize:50,spaceId:sub.spaceId,threadId:sub.threadId});
            return false;
          }
          m = {...m,messages:candidate.messages};
        } else if (ext.historyTag && this.history && m.messages.length) {
          const history = this.history;
          const page = {tag:ext.historyTag,messages:m.messages};
          setImmediate(() => {
            if (this.history === history && this.activeThreads.get(streamKey) === sub)
              history.save(sub.spaceId,sub.threadId,page);
          });
        }
      }
      const pending = this.inbox ? this.inbox.filter(a=>!a.outcome && (a.spaceId && a.threadId ? spaceStreamKey(a.spaceId,a.threadId) : PERSONAL_STREAM_KEY)===streamKey)
        : m.pendingApprovals.filter(a=>streamKey===PERSONAL_STREAM_KEY || (a as Approval).initiatedBy===this.o.session.snapshot().account?.userId);
      this.apply({...m,pendingApprovals:pending},streamKey);
      return;
    }
    switch (m.type) {
      case "device.call":
        // Local calls are allowed only in an active session and only for the personal stream (isolating Spaces from fs.*).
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
      case "error": {
        if(m.ref==="approval.decision"){
          this.decided.clear();
          this.o.platform.emit({kind:"error",code:m.code,message:tr(m.code==="timeout"?"Не удалось подтвердить решение. Проверьте статус запроса.":"Запрос больше недоступен.")});
          return;
        }
        if (this.channels().some((c) => c.onError(m))) return;
        if (m.code === "forbidden" && m.ref === "space.subscribe") {
          for (const spaceId of new Set([...this.activeThreads.values()].map(sub => sub.spaceId))) {
            this.revokeSpace(spaceId,"forbidden");
          }
        }
        const quota = (m as { quota?: QuotaExceededDetail }).quota;
        this.o.platform.emit({ kind: "error", code: m.code, message: m.message, ...(quota ? { quota } : {}) });
        return;
      }
      default:
        this.apply(m, streamKey);
    }
  }

  private soundLive(cue: "message" | "notice", id: string, event: { cursor: string }, ts?: string): void {
    // Redis stream cursors include the server timestamp. Ignore backlog on resume.
    const sent = /^\d{13}-\d+$/.test(event.cursor) ? Number(event.cursor.split("-")[0]) : Date.parse(ts ?? "");
    if (Number.isFinite(sent) && sent < this.onlineSince - 2000) return;
    this.o.platform.emit({ kind: "sound", cue, id });
  }

  private apply(e: DialogEvent, streamKey: string = PERSONAL_STREAM_KEY): void {
    const before = this.dialogStateFor(streamKey);
    const next = applyDialogEvent(before, e);
    this.dialogs.set(streamKey, next);
    this.o.platform.emit({ kind: "dialog", event: e, ...(streamKey !== PERSONAL_STREAM_KEY ? { streamKey } : {}) });
    const p = this.o.platform;
    switch (e.type) {
      case "assistant.message":
        if (streamKey === PERSONAL_STREAM_KEY && !before.items.some(i => i.kind === "assistant" && i.id === e.responseId && i.final)) {
          this.soundLive("message", "assistant/" + e.responseId, e, (e as { ts?: string }).ts);
        }
        return;
      case "approval.request":
        if (!before.approvals[e.requestId]) {
          const a = next.approvals[e.requestId] as Approval;
          if (!this.o.canApprove || this.o.canApprove(a)) {
            this.soundLive("notice", "approval/" + e.requestId, e);
            if (!a.spaceId || !this.inbox) p.showApproval(a);
            if (!p.isFocused()) p.notify(tr("Нужно согласование"), tr("{tool}: требуется ваше решение", { tool: e.tool }));
          }
        }
        return;
      case "approval.resolved":
        p.closeApproval(e.requestId);
        return;
      case "notification":
        this.soundLive("notice", "result/" + e.notificationId, e);
        if (!p.isFocused()) p.notify(e.title, e.body);
        return;
      case "stream.snapshot":
        for (const a of pendingApprovals(before)) if (!next.approvals[a.requestId] || next.approvals[a.requestId]?.outcome) p.closeApproval(a.requestId);
        // After a restart or prolonged disconnect, pending requests arrive in the snapshot — the dialog opens for them.
        for (const a of pendingApprovals(next)) {
          if (!(a.spaceId && this.inbox) && !before.approvals[a.requestId] && !this.decided.has(a.requestId) && (!this.o.canApprove || this.o.canApprove(a))) {
            p.showApproval(a);
          }
        }
        return;
      default:
        return;
    }
  }

  private applyLocal(
    e: Extract<DialogEvent, { type: "local.user" | "local.status" | "local.watermark" }>,
    streamKey: string = PERSONAL_STREAM_KEY,
  ): void {
    this.apply(e, streamKey);
  }

  private emitStatus(): void {
    this.o.platform.emit({ kind: "status", status: this.status() });
  }
}
