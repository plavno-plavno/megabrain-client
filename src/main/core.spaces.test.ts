import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ClientCore, type Platform } from "./core.js";
import { memoryMultiCursorStore, type MultiCursorStore } from "./gateway/cursor-store.js";
import { CortexApi } from "./session/cortex-api.js";
import { OidcLogin } from "./session/oidc.js";
import { memorySecretStore } from "./session/secret-store.js";
import { SessionManager } from "./session/session-manager.js";
import { SpacesService } from "./spaces.js";
import { PERSONAL_STREAM_KEY, spaceStreamKey } from "../shared/spaces.js";
import type { UiEvent } from "../shared/ui.js";
import { startMockCortex, type MockCortex } from "../../test/mocks/mock-cortex.js";
import { startMockGateway, type MockGateway } from "../../test/mocks/mock-gateway.js";

const until = async (f: () => boolean, ms = 3000) => {
  const end = Date.now() + ms;
  while (!f()) {
    if (Date.now() > end) throw new Error("timeout");
    await new Promise((r) => setTimeout(r, 10));
  }
};

describe("ClientCore & SpacesService: мультипоточность и изоляция Spaces", () => {
  let cortex: MockCortex;
  let gw: MockGateway;
  let events: UiEvent[];
  let aborted: string[];
  let calls: string[];
  let shown: string[];
  let closed: string[];
  let cursors: MultiCursorStore;
  let spaces: SpacesService;
  let core: ClientCore;
  let history: import("./thread-cache.js").ThreadCache | undefined;
  let session: SessionManager;
  const userId = "user:42";

  beforeEach(async () => {
    cortex = await startMockCortex();
    gw = await startMockGateway();
    cortex.onSession = (token, s) => gw.addToken(token, s);
    events = [];
    aborted = [];
    calls = [];
    shown = [];
    closed = [];
    cursors = memoryMultiCursorStore();
    const secrets = memorySecretStore();
    const cortexApi = new CortexApi(cortex.url);
    const oidc: OidcLogin = new OidcLogin({
      cortexUrl: cortex.url,
      timeoutMs: 1000,
      openBrowser: async (url) => void oidc.deliver((await fetch(url, { redirect: "manual" })).headers.get("location") as string),
    });
    session = new SessionManager({
      secrets,
      deviceIds: secrets,
      cortex: cortexApi,
      oidc,
      device: { name: "SpacesTest", platform: "linux" },
    });
    spaces = new SpacesService({
      cortex: cortexApi,
      token: () => session.token,
      send: (m) => core.sendRequest(m),
      onSpaceRevoked: (n) => core.revokeSpace(n.spaceId, n.reason, n.role),
    });
    const platform: Platform = {
      notify: () => undefined,
      isFocused: () => true,
      emit: (e) => void events.push(e),
      showApproval: (a) => void shown.push(a.requestId),
      closeApproval: (id) => void closed.push(id),
    };
    history = undefined;
    core = new ClientCore({
      historyFor: () => history,
      gatewayUrl: gw.url,
      gatewayCa: gw.ca,
      session,
      cursorFor: () => cursors,
      platform,
      roots: { announced: () => [{ id: "r1", name: "Документы", path: "/home/u/Документы" }] },
      device: { handle: (c) => void calls.push(c.callId), abortAll: (r) => void aborted.push(r) },
      backoff: { baseMs: 20, maxMs: 50 },
      spaces,
      currentAuthor: () => ({ kind: "user", id: userId, name: "user42@example.com" }),
      canApprove: (a) => !a.spaceId || spaces.roleOf(a.spaceId) !== "viewer",
    });
    await session.login();
    await core.connect();
    await until(() => core.status().connection === "online");
  });

  afterEach(async () => {
    core.shutdown();
    await gw.close();
    await cortex.close();
  });

  it("waits for authorized history validation and combines it with live metadata", async () => {
    const spaceId="spc_sqlite", threadId="t", tag="c".repeat(64);
    history = { read:()=>({tag,messages:[{role:"user",text:"cached",id:"h",seq:9}]}),
      save:vi.fn(),drop:vi.fn(),clear:vi.fn() };
    await core.connect();
    await until(()=>core.status().connection==="online");
    const {dialog,streamKey}=await core.subscribeThread(spaceId,threadId);
    expect(dialog.items).toHaveLength(0);
    await gw.waitForRaw("space.subscribe",m=>m.historyTag===tag);
    expect(core.dialogStateFor(streamKey).items).toHaveLength(0);
    gw.sendToUser(userId,{type:"stream.snapshot",spaceId,threadId,cursor:"109-0",hasOlder:true,
      lastReadSeq:8,historyUnchanged:true,historyTag:tag,messages:[],tasks:[],pendingApprovals:[]});
    await until(()=>core.dialogStateFor(streamKey).historyBefore===9);
    expect(core.dialogStateFor(streamKey).items[0]).toMatchObject({text:"cached"});
    expect(core.dialogStateFor(streamKey).lastReadSeq).toBe(8);
    core.revokeSpace(spaceId,"member_removed");
    expect(history.drop).toHaveBeenCalledWith(spaceId);
    expect(core.dialogStateFor(streamKey).items).toHaveLength(0);
    await core.logout();
    expect(history.clear).toHaveBeenCalledOnce();
  });

  it("saves only the validated message page and re-requests a mismatched cache response",async()=>{
    const spaceId="spc_full",threadId="t",tag="b".repeat(64);
    history={read:()=>undefined,save:vi.fn(),drop:vi.fn(),clear:vi.fn()};
    await core.connect();
    await until(()=>core.status().connection==="online");
    const {streamKey}=await core.subscribeThread(spaceId,threadId);
    await gw.waitForRaw("space.subscribe",m=>m.historyTag==="miss");
    const snap={type:"stream.snapshot",spaceId,threadId,cursor:"111-0",historyTag:tag,hasOlder:false,tasks:[],pendingApprovals:[]};
    gw.sendToUser(userId,{...snap,historyUnchanged:true,messages:[]});
    await gw.waitForRaw("space.subscribe",m=>m.spaceId===spaceId && !m.historyTag);
    expect(await cursors.getFor(streamKey)).toBeUndefined();
    const messages=[{id:"h",role:"user",text:"updated",seq:1}];
    gw.sendToUser(userId,{...snap,messages});
    await vi.waitFor(()=>expect(history?.save).toHaveBeenCalledWith(spaceId,threadId,{tag,messages}));
    expect(core.dialogStateFor(streamKey).items[0]).toMatchObject({text:"updated"});
  });

  it("opens a bounded page, keeps an optimistic message and prepends without advancing the live cursor", async () => {
    const spaceId = "spc_hist", threadId = "th_hist";
    const {streamKey} = await core.subscribeThread(spaceId,threadId);
    const sub = await gw.waitForRaw("space.subscribe", (m) => m.spaceId===spaceId);
    expect(sub.pageSize).toBe(50);
    const {clientMessageId} = core.sendMessage("sent while opening",undefined,{spaceId,threadId});
    const message = (seq:number) => ({id:"row-"+seq,role:"user",seq,text:"message-"+seq});
    gw.sendToUser(userId,{type:"stream.snapshot",spaceId,threadId,cursor:"101-0",hasOlder:true,messages:[message(51)],
      tasks:[],pendingApprovals:[],artifacts:[{runId:"run",toolCallId:"tool1",tool:"doc.create",outcome:"ok",
        artifact:{path:"artifacts/a/file.docx",mediaType:"application/octet-stream",title:"file"}}]});
    await until(()=>core.dialogStateFor(streamKey).historyBefore===51);
    expect(core.dialogStateFor(streamKey).items.at(-1)).toMatchObject({kind:"user",id:clientMessageId,status:"sending"});
    expect(core.dialogStateFor(streamKey).items.some(it=>it.kind==="tool"&&it.artifact?.title==="file")).toBe(true);
    gw.onRawMessage=(_,m,reply)=>{
      if(m.type==="threads.read")reply({type:"thread.transcript",requestId:m.requestId,spaceId,threadId,hasOlder:false,messages:[message(50)]});
    };
    const load=()=>core.prependHistory(spaceId,threadId,51,()=>spaces.olderMessages(spaceId,threadId,51));
    expect(await load()).toBe(true);
    expect(await load()).toBe(false);
    expect(core.dialogStateFor(streamKey).items[0]?.id).toBe("row-50");
    expect(await cursors.getFor(streamKey)).toBe("101-0");
    gw.sendToUser(userId,{type:"thread.message",spaceId,threadId,cursor:"102-0",seq:52,
      messageId:clientMessageId,text:"sent while opening",author:{kind:"user",id:userId,name:"Owner"}});
    await until(()=>core.dialogStateFor(streamKey).items.some(it=>it.kind==="user"&&it.id===clientMessageId&&it.status==="sent"));
    expect(core.dialogStateFor(streamKey).items.filter(it=>it.id===clientMessageId)).toHaveLength(1);
    core.unsubscribeThread(spaceId,threadId);
    core.revokeSpace(spaceId,"member_removed");
    expect(core.dialogStateFor(streamKey).items).toHaveLength(0);
  });

  it("collaborative-spaces-ui: Параллельная подписка на личный harness и тред пространства", async () => {
    const sub = await core.subscribeThread("spc_1", "th_1");
    expect(sub.streamKey).toBe(spaceStreamKey("spc_1", "th_1"));
    await gw.waitForRaw("space.subscribe", (m) => m.spaceId === "spc_1" && m.threadId === "th_1");

    gw.publish(userId, { type: "assistant.message", responseId: "p-1", text: "личный ответ" });
    gw.publishThread("spc_1", "th_1", {
      type: "thread.message",
      messageId: "t-1",
      text: "привет коллеги",
      author: { kind: "user", id: "user:7", name: "Коллега" },
    });
    gw.publishThread("spc_1", "th_1", {
      type: "assistant.message",
      responseId: "t-2",
      text: "ответ агента треда",
      author: { kind: "agent", id: "agt_1", name: "Coder" },
    });

    await until(
      () => core.dialogState.items.length === 1 && core.dialogStateFor(sub.streamKey).items.length === 2,
    );

    expect(core.dialogState.items.map((i) => (i.kind === "assistant" ? i.text : ""))).toEqual(["личный ответ"]);
    const threadItems = core.dialogStateFor(sub.streamKey).items;
    expect(threadItems[0]).toMatchObject({
      kind: "user",
      id: "t-1",
      text: "привет коллеги",
      author: { kind: "user", id: "user:7", name: "Коллега" },
    });
    expect(threadItems[1]).toMatchObject({
      kind: "assistant",
      id: "t-2",
      text: "ответ агента треда",
      author: { kind: "agent", id: "agt_1", name: "Coder" },
    });
    expect(Object.keys(core.allDialogs())).toEqual(expect.arrayContaining([PERSONAL_STREAM_KEY, sub.streamKey]));
  });

  it("collaborative-spaces-ui: Независимое восстановление курсора при переподключении", async () => {
    const { streamKey } = await core.subscribeThread("spc_1", "th_1");
    await gw.waitForRaw("space.subscribe", (m) => m.spaceId === "spc_1" && m.threadId === "th_1");

    const p1 = gw.publish(userId, { type: "assistant.message", responseId: "p-1", text: "личное 1" });
    const t1 = gw.publishThread("spc_1", "th_1", {
      type: "thread.message",
      messageId: "t-1",
      text: "тред 1",
      author: { kind: "user", id: "user:7", name: "Коллега" },
    });
    await until(() => core.dialogState.items.length === 1 && core.dialogStateFor(streamKey).items.length === 1);
    expect(await cursors.getFor(PERSONAL_STREAM_KEY)).toBe(p1.cursor);
    expect(await cursors.getFor(streamKey)).toBe(t1.cursor);

    const beforeResumes = gw.received.length;
    gw.drop();
    await until(() => core.status().connection !== "online");

    gw.publish(userId, { type: "assistant.message", responseId: "p-2", text: "личное 2" });
    gw.publishThread("spc_1", "th_1", {
      type: "assistant.message",
      responseId: "t-2",
      text: "тред 2",
    });

    await until(() => core.status().connection === "online");
    await until(() => core.dialogState.items.length === 2 && core.dialogStateFor(streamKey).items.length === 2);

    const after = gw.received.slice(beforeResumes).map((r) => r.message as unknown as Record<string, unknown>);
    expect(after).toContainEqual(expect.objectContaining({ type: "stream.resume", cursor: p1.cursor }));
    expect(after).toContainEqual(expect.objectContaining({ type: "space.subscribe", spaceId: "spc_1", threadId: "th_1", cursor: t1.cursor }));
    expect(core.dialogState.items.map((i) => i.id)).toEqual(["p-1", "p-2"]);
    expect(core.dialogStateFor(streamKey).items.map((i) => i.id)).toEqual(["t-1", "t-2"]);
  });

  it("collaborative-spaces-ui: Отписка от треда и удаление прав участника", async () => {
    const { streamKey } = await core.subscribeThread("spc_1", "th_1");
    await gw.waitForRaw("space.subscribe", (m) => m.spaceId === "spc_1" && m.threadId === "th_1");

    core.unsubscribeThread("spc_1", "th_1", true);
    await gw.waitForRaw("space.unsubscribe", (m) => m.spaceId === "spc_1" && m.threadId === "th_1");
    expect(core.allDialogs()[streamKey]).toBeUndefined();

    gw.publishThread("spc_1", "th_1", { type: "assistant.message", responseId: "ignored", text: "после отписки" });
    await new Promise((r) => setTimeout(r, 40));
    expect(core.dialogStateFor(streamKey).items).toHaveLength(0);

    // Resubscription and member permission removal by the server (space.member_removed).
    await core.subscribeThread("spc_1", "th_2");
    await gw.waitForRaw("space.subscribe", (m) => m.spaceId === "spc_1" && m.threadId === "th_2");
    gw.publishThread("spc_1", "th_2", {
      type: "approval.request",
      requestId: "apr-spc",
      initiatedBy:userId,
      tool: "http.post",
      args: {},
      scope: "call",
      runId: "run-1",
      spaceId: "spc_1",
      threadId: "th_2",
    });
    await until(() => shown.includes("apr-spc"));

    gw.sendToUser(userId, { type: "space.member_removed", spaceId: "spc_1", userId });
    await until(() => closed.includes("apr-spc"));
    await gw.waitForRaw("space.unsubscribe", (m) => m.spaceId === "spc_1" && m.threadId === "th_2");

    expect(events).toContainEqual({ kind: "dialog.reset", streamKey: spaceStreamKey("spc_1", "th_2") });
    expect(events).toContainEqual({ kind: "space.revoked", spaceId: "spc_1", reason: "member_removed" });
    expect(core.allDialogs()[spaceStreamKey("spc_1", "th_2")]).toBeUndefined();
  });

  it("restores only my approvals in a closed thread, independent of the thread cursor", async()=>{
    const own={requestId:"r|1",tool:"mail.send",args:{subject:"demo"},scope:"call",runId:"r",spaceId:"spc_1",threadId:"th_2",initiatedBy:userId,at:new Date().toISOString()};
    const other={...own,requestId:"other",initiatedBy:"user:99"};
    const key=spaceStreamKey("spc_1","th_2");
    gw.sendToUser(userId,{type:"approval.inbox",items:[own,other]});
    await until(()=>core.approvalInbox.length===1);
    expect(core.pendingApprovals().map(a=>a.requestId)).toEqual(["r|1"]);
    expect(core.decide("other","approve")).toBe(false);
    expect(core.allDialogs()[key]?.approvals.other).toBeUndefined();
    expect(await cursors.getFor(key)).toBeFalsy();
    gw.sendToUser(userId,{type:"approval.inbox",items:[{...own,args:{},outcome:"approved"}]});
    await until(()=>closed.includes("r|1"));
    expect(core.pendingApprovals()).toHaveLength(0);
    expect(core.decide("r|1","approve")).toBe(false);
  });

  it("collaborative-spaces-ui: Запуск агента в пространстве не имеет доступа к локальным папкам", async () => {
    const deadline = new Date(Date.now() + 60_000).toISOString();
    gw.sendToUser(userId, {
      type: "device.call",
      callId: "dc-space-1",
      tool: "fs.list",
      args: { root: "r1", path: "." },
      deadline,
      spaceId: "spc_1",
      threadId: "th_1",
    });

    const denied = await gw.waitFor("device.result", (m) => m.callId === "dc-space-1");
    expect(denied).toMatchObject({
      type: "device.result",
      callId: "dc-space-1",
      ok: false,
      error: { code: "denied_by_policy" },
    });
    expect(calls).toEqual([]);

    // For the personal stream, local calls continue to work as before.
    expect(gw.deviceCall((await session.snapshot().deviceId) as string, { callId: "dc-personal-1", tool: "fs.list", args: { root: "r1", path: "." }, deadline })).toBe(true);
    await until(() => calls.includes("dc-personal-1"));
  });

  it("повтор неотправленной реплики в треде уходит с исходным clientMessageId и упоминаниями только по действию пользователя", async () => {
    const { streamKey } = await core.subscribeThread("spc_1", "th_1");
    gw.drop();
    await until(() => core.status().connection !== "online");

    const { clientMessageId, sent } = core.sendMessage("проверьте @coder", ["inbox/spec.pdf"], {
      spaceId: "spc_1",
      threadId: "th_1",
      mentions: ["agent:coder", "agent:harness", "user:3"],
    });
    expect(sent).toBe(false);
    expect(core.dialogStateFor(streamKey).items[0]).toMatchObject({ kind: "user", id: clientMessageId, addressedAgentIds: ["coder", "harness"], status: "failed" });

    await until(() => core.status().connection === "online");
    await new Promise((r) => setTimeout(r, 40));
    expect(gw.received.filter((r) => r.message.type === "user.message")).toHaveLength(0);

    expect(core.retryMessage(clientMessageId, streamKey)).toBe(true);
    const delivered = await gw.waitForRaw("user.message", (m) => m.clientMessageId === clientMessageId);
    expect(delivered).toMatchObject({
      type: "user.message",
      clientMessageId,
      text: "проверьте @coder",
      attachments: ["inbox/spec.pdf"],
      spaceId: "spc_1",
      threadId: "th_1",
      mentions: ["agent:coder", "agent:harness", "user:3"],
    });
  });

  it("SpacesService: CRUD пространств и участников через mock-cortex и треды/pin через mock-gateway", async () => {
    gw.onRawMessage = (_sender, m, reply) => {
      if (m.type === "threads.list") {
        reply({
          type: "threads.listing",
          requestId: m.requestId,
          spaceId: m.spaceId,
          threads: [{ id: "th_1", spaceId: m.spaceId, title: "Общий", updatedAt: "2026-12-10T10:00:00Z", messageCount: 0 }],
        });
      } else if (m.type === "threads.create") {
        reply({
          type: "thread.created",
          requestId: m.requestId,
          thread: { id: "th_new", spaceId: m.spaceId, title: m.title, updatedAt: "2026-12-10T10:00:00Z", messageCount: 0 },
        });
      } else if (m.type === "artifacts.pin") {
        reply({
          type: "artifact.pinned",
          requestId: m.requestId,
          spaceId: m.spaceId,
          artifactId: m.artifactId,
          pinned: m.pinned,
          pinnedBy: userId,
          pinnedAt: "2026-12-10T10:00:00Z",
          tags: m.tags ?? [],
        });
      }
    };

    const created = await spaces.createSpace({ title: "Product Alpha", description: "Команда" });
    expect(created.role).toBe("owner");
    expect((await spaces.listSpaces()).map((s) => s.id)).toContain(created.id);

    const added = await spaces.addMember(created.id, "user:7", "editor");
    expect(added.members.find((m) => m.userId === "user:7")?.role).toBe("editor");
    const updated = await spaces.updateMemberRole(created.id, "user:7", "viewer");
    expect(updated.members.find((m) => m.userId === "user:7")?.role).toBe("viewer");
    const removed = await spaces.removeMember(created.id, "user:7");
    expect(removed.members.some((m) => m.userId === "user:7")).toBe(false);

    const roster = await spaces.getRoster(created.id);
    expect(roster).toEqual({ spaceId: created.id, agents: [], connections: [] });

    const threads = await spaces.listThreads(created.id);
    expect(threads).toHaveLength(1);
    const newThread = await spaces.createThread(created.id, "Релиз");
    expect(newThread.title).toBe("Релиз");
    expect(spaces.threadTitleOf(created.id, "th_new")).toBe("Релиз");

    const pin = await spaces.pinArtifact({ spaceId: created.id, path: "artifacts/r/plan.md", pinned: true, tags: ["release"] });
    expect(pin).toMatchObject({ type: "artifact.pinned", spaceId: created.id, pinned: true, tags: ["release"] });
  });

  it("subscribeThread не передаёт сохранённый курсор, пока локальный диалог треда пуст, и передаёт после наполнения", async () => {
    const streamKey = spaceStreamKey("spc_hist", "th_hist");
    await cursors.setFor(streamKey, "999-0");

    await core.subscribeThread("spc_hist", "th_hist");
    const firstSub = await gw.waitForRaw("space.subscribe", (m) => m.spaceId === "spc_hist" && m.threadId === "th_hist");
    expect(firstSub.cursor).toBeUndefined();

    gw.publishThread("spc_hist", "th_hist", {
      type: "thread.message",
      messageId: "m-hist-1",
      text: "историческая реплика",
      author: { kind: "user", id: "user:2", name: "Иван" },
    });
    await until(() => core.dialogStateFor(streamKey).items.length === 1);

    await cursors.setFor(streamKey, "1001-0");
    await core.subscribeThread("spc_hist", "th_hist");
    const secondSub = await gw.waitForRaw(
      "space.subscribe",
      (m) => m.spaceId === "spc_hist" && m.threadId === "th_hist" && m.cursor === "1001-0",
    );
    expect(secondSub.cursor).toBe("1001-0");
  });
});
