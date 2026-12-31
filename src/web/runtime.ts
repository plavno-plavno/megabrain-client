import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { WebSession } from "./auth.js";
import { storageAccess } from "./files.js";
import { ApprovalQueue } from "../main/approvals.js";
import { ClientCore, type ClientCoreOptions } from "../main/core.js";
import { Conversations } from "../main/conversations.js";
import { SpacesService } from "../main/spaces.js";
import { WorkspaceSearch } from "../main/search.js";
import { SpaceFiles } from "../main/space-files.js";
import { SpaceActions } from "../main/space-actions.js";
import { ByteLruCache } from "../main/byte-lru-cache.js";
import { UiEventCoalescer } from "../main/ui-event-coalescer.js";
import { CortexApi } from "../main/session/cortex-api.js";
import { fileResult, registerCloudCommands } from "../main/cloud-commands.js";
import { memoryMultiCursorStore } from "../main/gateway/cursor-store.js";
import { MAIN_INVOKE, validateInvoke } from "../shared/ipc.js";
import { isLanguage, isRtl, type Language } from "../shared/i18n.js";
import { isHtmlPath, PAGE_EDITABLE_MAX_BYTES } from "../shared/page-agent.js";
import type { UiEvent, UiSnapshot } from "../shared/ui.js";

export interface WebConfig {
  origin: string;
  cortex: string;
  gateway: string;
  storage: readonly string[];
}

const decision = z.tuple([z.string().min(1).max(600), z.enum(["approve", "reject"])]);

/** One ClientCore per tab: selections, active threads, pending RPCs and cursors never cross tabs. */
export function createTab(config: WebConfig, auth: WebSession, end: () => void, publish: (packet: unknown) => void) {
  const webMessagePrefix = "m-" + randomUUID() + "-";
  let lastSend = 0;
  const deviceId = "web-" + randomUUID();
  const session: ClientCoreOptions["session"] = {
    get token() {
      return auth.token || undefined;
    },
    snapshot: () => ({
      state: auth.token ? "signed_in" : "signed_out",
      account: auth.account,
      deviceId,
      ephemeral: false,
      policy: { allowRoots: false, allowWrite: false, uploadFileTypes: [] },
    }),
    logout: async () => end(),
    invalidate: async () => end(),
  };
  const cortex = new CortexApi(config.cortex);
  const events = new UiEventCoalescer((event) => publish({ event }));
  const emit = (e: UiEvent) => events.emit(e);
  let avatar: { avatarUrl?: string | null; customAvatar?: boolean } = {};
  let language: Language = "en";
  const locale = () => ({ language, rtl: isRtl(language) });
  const send = (m: Record<string, unknown>): boolean => core.sendRequest(m);
  const storage = storageAccess(config.storage);
  const spaceFiles = new SpaceFiles({ send, executor: storage.executor, uploadFileTypes: () => cortex.uploadFileTypes(auth.token) });
  const spaceActions = new SpaceActions({
    files: spaceFiles,
    emit,
    fetch: storage.fetch,
    tempDir: tmpdir,
    downloadsDir: tmpdir,
    cache: new ByteLruCache({ maxBytes: 0 }),
    pickFiles: async () => [],
    pickSavePath: async () => undefined,
    openPath: async () => "unsupported",
  });
  const syncUnread = (): void => {
    void spacesService
      .syncUnread()
      .then((v) => core.applyUnreadSnapshot(v))
      .catch(() => undefined);
  };
  const spacesService: SpacesService = new SpacesService({
    cortex,
    send,
    token: () => session.token,
    onThreadActivity: (e) => core.handleThreadActivity(e),
    onSpaceRevoked: (e) => core.revokeSpace(e.spaceId, e.reason, e.role),
    onThreadReadWatermark: (e) => core.handleThreadReadWatermark(e),
    onThreadDeletedActivity: syncUnread,
  });
  const workspaceSearch = new WorkspaceSearch({ send });
  const conversations: Conversations = new Conversations({
    send,
    onSwitched: () => {
      void conversations
        .current()
        .then((r) => core.showConversation(r.messages))
        .catch(() => undefined);
    },
  });
  const canDecide = (a: { spaceId?: string;initiatedBy?:string }) => !a.spaceId || (!!a.initiatedBy && a.initiatedBy===auth.account.userId && spacesService.roleOf(a.spaceId)!=="viewer");
  const approvalChanged = () => publish({ approval: approvals.current() });
  const approvals: ApprovalQueue = new ApprovalQueue({ show: approvalChanged, close: approvalChanged }, (id, d) => core.decide(id, d), { canDecide });
  const cursor = memoryMultiCursorStore();
  let closed = false;
  const reconnect = () => {
    if (!closed && auth.token) void core.connect();
  };
  const core: ClientCore = new ClientCore({
    session,
    gatewayUrl: config.gateway,
    cursorFor: () => cursor,
    avatar: () => avatar,
    files: spaceFiles,
    conversations,
    spaces: spacesService,
    search: workspaceSearch,
    onSyncUnread: syncUnread,
    currentAuthor: (id) => ({
      kind: "user",
      id: auth.account.userId,
      name: spacesService.memberOf(id, auth.account.userId)?.name ?? auth.account.email,
      role: spacesService.roleOf(id),
    }),
    canApprove: canDecide,
    spaceTitleOf: (id) => spacesService.titleOf(id),
    threadTitleOf: (id, t) => spacesService.threadTitleOf(id, t),
    platform: { emit, notify: () => {}, isFocused: () => true, showApproval: (a) => approvals.addServer(a), closeApproval: (id) => approvals.remove(id) },
    roots: { announced: () => [] },
    device: { handle: () => {}, abortAll: () => {} },
  });
  const commands = new Map<string, (args: unknown) => unknown>();
  const { withToken } = registerCloudCommands((key, handler) => commands.set(key, handler), {
    core,
    cortex,
    conversations,
    session,
    spaceActions,
    spaceFiles,
    workspaceSearch,
    spacesService,
    emit,
  });
  commands.set("state.get", (): UiSnapshot & { webMessagePrefix: string } => ({ webMessagePrefix, status: core.status(), dialog: core.dialogState, dialogs: core.allDialogs(), inbox:core.approvalInbox, filesEnabled: false, roots: [] }));
  commands.set("connectors.command", async (args) => {
    const url = new URL("/v1/connectors", config.gateway);
    url.protocol = url.protocol === "wss:" ? "https:" : "http:";
    const response = await fetch(url, {
      method: "POST",
      body: JSON.stringify((args as unknown[])[0]),
      redirect: "error",
      signal: AbortSignal.timeout(26000),
      headers: { "content-type": "application/json", authorization: "Bearer " + auth.token },
    });
    if (!response.ok) throw Error("Connector unavailable");
    return response.json();
  });
  commands.set("settings.getLanguage", locale);
  commands.set("settings.setLanguage", (args) =>
    withToken(async (token) => {
      const selected = (args as [Language])[0];
      const result = await cortex.setLanguage(token, selected);
      if (result.language !== selected) throw new Error("Language not saved");
      language = selected;
      emit({ kind: "language", ...locale() });
      return locale();
    }),
  );
  commands.set("settings.setAvatar", (args) =>
    withToken(async (token) => {
      avatar = await cortex.setAvatar(token, (args as [string | null])[0]);
      emit({ kind: "status", status: core.status() });
      return avatar;
    }),
  );
  commands.set("settings.connectMailbox", (args) => withToken((token) => cortex.startMailbox(token, (args as [{ provider: "google" | "microsoft" }])[0].provider)));
  commands.set("approval.open", (args) => {
    const request = core.pendingApprovals().find((a) => a.requestId === (args as [{ requestId: string }])[0].requestId);
    if (!request || !canDecide(request)) return false;
    approvals.reopen(request);
    return true;
  });
  commands.set("pagePreview.readSource", (args) =>
    fileResult(async () => {
      const { path, spaceId } = (args as [{ path: string; spaceId?: string }])[0];
      if (!isHtmlPath(path)) throw new Error("Unsupported format");
      const data = await spaceActions.downloadHtml(path, spaceId);
      return { text: new TextDecoder().decode(data), bytes: data.byteLength, editable: data.byteLength <= PAGE_EDITABLE_MAX_BYTES };
    }),
  );
  commands.set("space.attachBuffers", (args) => {
    const { files, ...target } = (args as z.infer<(typeof MAIN_INVOKE)["space.attachBuffers"]>)[0];
    return spaceActions.attachBuffers(files, target);
  });
  commands.set("fileShares.command", (args) =>
    withToken((token) => cortex.fileShares(token, (args as z.infer<(typeof MAIN_INVOKE)["fileShares.command"]>)[0])),
  );
  commands.set("space.save", (args) =>
    fileResult(async () => {
      const { path, spaceId } = (args as [{ path: string; spaceId?: string }])[0];
      return Buffer.from(await spaceActions.download(path, spaceId, 50 * 1024 * 1024)).toString("base64");
    }),
  );
  return {
    async start() {
      const settings = await cortex.getSettings(auth.token).catch(() => null);
      if (settings && isLanguage(settings.language)) language = settings.language;
      if (settings) avatar = { avatarUrl: settings.avatarUrl, customAvatar: settings.customAvatar };
      if (closed || !auth.token) return;
      auth.reauthorize.add(reconnect);
      await core.connect();
    },
    invoke(channel: string, args: unknown[], requestId?: number) {
      if (!auth.token) throw new Error("Session ended");
      if (channel === "approval.decide") {
        const [id, answer] = decision.parse(args);
        return approvals.current()?.requestId === id && approvals.decide(answer);
      }
      const handler = commands.get(channel);
      if (!handler) throw new Error("Unsupported channel");
      const parsed = validateInvoke(MAIN_INVOKE, channel, args);
      if (channel === "dialog.send" && requestId !== undefined) {
        // Only this tab can mint IDs under its server-issued prefix. Never accept IDs from IPC.
        if (requestId <= lastSend) throw new Error("Duplicate send");
        lastSend = requestId;
        return handler([{ ...(parsed as [object])[0], webMessageId: webMessagePrefix + requestId }]);
      }
      return handler(parsed);
    },
    close() {
      closed = true;
      auth.reauthorize.delete(reconnect);
      events.dispose();
      core.shutdown();
      spaceActions.clearCache();
    },
  };
}
