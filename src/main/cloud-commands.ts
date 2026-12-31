import type { DirectCommand } from "../shared/direct.js";
import type { MainChannel } from "../shared/ipc.js";
import type { UiEvent } from "../shared/ui.js";
import type { SpaceRole } from "../shared/spaces.js";
import type { DocBlueprint, DocTemplateId } from "../shared/docx.js";
import type { SearchContextInput, SearchQueryInput } from "../shared/search.js";
import type { ClientCore, ClientCoreOptions } from "./core.js";
import { WorkspaceSearchError, type WorkspaceSearch } from "./search.js";
import type { SpaceActions } from "./space-actions.js";
import { SpaceFilesError, type SpaceFiles } from "./space-files.js";
import { SpacesError, type SpacesService } from "./spaces.js";
import { ConversationsError, type Conversations } from "./conversations.js";
import { CortexError, type CortexApi } from "./session/cortex-api.js";

interface Services {
  core: ClientCore;
  session: Pick<ClientCoreOptions["session"], "token">;
  spaceFiles: SpaceFiles;
  spaceActions: SpaceActions;
  spacesService: SpacesService;
  conversations: Conversations;
  workspaceSearch: WorkspaceSearch;
  cortex: CortexApi;
  emit: (e: UiEvent) => void;
  atlasDemo?: boolean;
}

const first = <T>(args: unknown) => (args as [T])[0];
const englishTitle = (text: string) => !/\p{Script=Cyrillic}/u.test(text);
/** File operation for the UI: result or error code (without throwing into renderer). */
export const fileResult = async <T>(fn: () => Promise<T>) => {
  try {
    return { ok: true as const, value: await fn() };
  } catch (e) {
    const code =
      e instanceof SpaceFilesError || e instanceof ConversationsError || e instanceof SpacesError || e instanceof WorkspaceSearchError || e instanceof CortexError
        ? e.code
        : "failed";
    return { ok: false as const, error: { code, message: e instanceof Error ? e.message : "failed" } };
  }
};

/** Only platform-independent commands. Native operations stay in Electron main. */
export function registerCloudCommands(
  handle: (channel: MainChannel, fn: (args: unknown) => unknown) => void,
  { core, session, spaceFiles, spaceActions, spacesService, conversations, workspaceSearch, cortex, emit, atlasDemo }: Services,
) {
  const withToken = async <T>(fn: (token: string) => Promise<T>) => {
    const token = session.token;
    if (!token) return { ok: false as const, error: { code: "signed_out", message: "Войдите в учётную запись" } };
    try {
      return { ok: true as const, value: await fn(token) };
    } catch (e) {
      const err = e instanceof CortexError ? e : undefined;
      return {
        ok: false as const,
        error: {
          code: err?.code ?? "failed",
          message: err?.message ?? "Не удалось выполнить запрос",
          ...(err?.attemptsLeft !== undefined ? { attemptsLeft: err.attemptsLeft } : {}),
        },
      };
    }
  };
  handle("dialog.send", (a) => {
    const m = first<{ webMessageId?: string; text: string; attachments?: string[]; spaceId?: string; threadId?: string; mentions?: string[] }>(a);
    return core.sendMessage(m.text, m.attachments, m.spaceId && m.threadId ? { spaceId: m.spaceId, threadId: m.threadId, mentions: m.mentions } : undefined, m.webMessageId);
  });
  handle("space.list", (a) => {
    const m = first<{ prefix?: string; spaceId?: string }>(a);
    return fileResult(() => spaceFiles.list(m.prefix, m.spaceId));
  });
  handle("space.readMarkdown", (a) => {
    const m = first<{ path: string; spaceId?: string }>(a);
    return fileResult(() => spaceActions.readMarkdown(m.path, m.spaceId));
  });
  handle("space.readPreview", (a) => {
    const m = first<{ path: string; spaceId?: string }>(a);
    return fileResult(() => spaceActions.readPreview(m.path, m.spaceId));
  });
  handle("space.readBlocks", (a) => {
    const m = first<{
      path: string;
      spaceId?: string;
      sourceScope?: string;
      versionId?: string;
      threadId?: string;
      conversationId?: string;
    }>(a);
    return fileResult(() =>
      spaceActions.readBlocks(m.path, m.spaceId, {
        ...(m.sourceScope ? { sourceScope: m.sourceScope } : {}),
        ...(m.versionId ? { versionId: m.versionId } : {}),
        ...(m.threadId ? { threadId: m.threadId } : {}),
        ...(m.conversationId ? { conversationId: m.conversationId } : {}),
      }),
    );
  });
  handle("space.readTable", (a) => {
    const m = first<{
      path: string;
      spaceId?: string;
      sourceScope?: string;
      versionId?: string;
      threadId?: string;
      conversationId?: string;
    }>(a);
    return fileResult(() =>
      spaceActions.readTable(m.path, m.spaceId, {
        ...(m.sourceScope ? { sourceScope: m.sourceScope } : {}),
        ...(m.versionId ? { versionId: m.versionId } : {}),
        ...(m.threadId ? { threadId: m.threadId } : {}),
        ...(m.conversationId ? { conversationId: m.conversationId } : {}),
      }),
    );
  });
  handle("contexts.list", (a) => {
    const m = Array.isArray(a) && a.length > 0 ? first<{ spaceId?: string; includeShared?: boolean }>(a) : undefined;
    return fileResult(() => spaceFiles.listContexts(m));
  });
  handle("contexts.active", (a) => {
    const m = Array.isArray(a) && a.length > 0 ? first<{ spaceId?: string; threadId?: string; conversationId?: string }>(a) : undefined;
    return fileResult(() => spaceFiles.activeContexts(m));
  });
  handle("contexts.get", (a) => {
    const m = first<{ contextId: string; spaceId?: string; threadId?: string; conversationId?: string }>(a);
    return fileResult(() => spaceFiles.getContext(m));
  });
  handle("contexts.create", (a) => {
    const m = first<{
      spaceId?: string;
      name: string;
      description?: string;
      threadId?: string;
      members?: import("../shared/context.js").ContextMemberInput[];
    }>(a);
    return fileResult(() => spaceFiles.createContext(m));
  });
  handle("contexts.update", (a) => {
    const m = first<{ contextId: string; spaceId?: string; name?: string; description?: string; archive?: boolean }>(a);
    return fileResult(() => spaceFiles.updateContext(m));
  });
  handle("contexts.addMembers", (a) => {
    const m = first<{ contextId: string; spaceId?: string; members: import("../shared/context.js").ContextMemberInput[] }>(a);
    return fileResult(() => spaceFiles.addContextMembers(m));
  });
  handle("contexts.removeMember", (a) => {
    const m = first<{
      contextId: string;
      spaceId?: string;
      refType: import("../shared/context.js").ContextMemberRefType;
      refScope: string;
      refId: string;
    }>(a);
    return fileResult(() => spaceFiles.removeContextMember(m));
  });
  handle("contexts.share", (a) => {
    const m = first<{
      contextId: string;
      spaceId?: string;
      mode: import("../shared/context.js").ContextShareMode;
      targetType: import("../shared/context.js").ContextShareTargetType;
      targetId: string;
      expiresAt?: string;
    }>(a);
    return fileResult(() => spaceFiles.shareContext(m));
  });
  handle("contexts.revokeShare", (a) => {
    const m = first<{ contextId: string; shareId: string; spaceId?: string }>(a);
    return fileResult(() => spaceFiles.revokeContextShare(m));
  });
  handle("space.readText", (a) => {
    const m = first<{ path: string; spaceId?: string }>(a);
    return fileResult(() => spaceActions.readText(m.path, m.spaceId));
  });
  handle("space.writeText", (a) => {
    const m = first<{ path: string; content: string; spaceId?: string }>(a);
    return fileResult(() => spaceActions.writeText(m.path, m.content, m.spaceId));
  });
  handle("space.delete", (a) => {
    const m = first<{ path: string; spaceId?: string }>(a);
    return fileResult(async () => {
      spaceActions.invalidateCache(m.path, m.spaceId);
      try {
        await spaceFiles.delete(m.path, m.spaceId);
      } finally {
        spaceActions.invalidateCache(m.path, m.spaceId);
      }
    });
  });
  handle("conversations.list", () =>
    fileResult(async () => {
      // A saved cursor only resumes new events. On a cold start the selected transcript is still empty.
      const before = core.dialogState;
      const list = await conversations.list();
      if (!before.items.length && before === core.dialogState && list.conversations.some((c) => c.id === list.currentId && c.messageCount > 0)) {
        void conversations
          .read(list.currentId)
          .then(({ messages }) => {
            // A stream event or local switch during the read takes priority over this snapshot.
            if (messages.length && before === core.dialogState) core.showConversation(messages);
          })
          .catch(() => undefined);
      }
      if (!atlasDemo) return list;
      return { ...list, conversations: list.conversations.filter((c) => c.id === list.currentId || englishTitle(c.title)) };
    }),
  );
  handle("conversations.action", (a) => fileResult(() => conversations.action(first<import("../shared/interactions.js").ActionInput>(a))));
  handle("conversations.switch", (a) =>
    fileResult(async () => {
      const id = first<{ conversationId?: string }>(a).conversationId;
      const r = await conversations.switchTo(id);
      core.showConversation(r.messages);
      return { conversationId: r.conversationId, messages: r.messages };
    }),
  );
  handle("dialog.retry", (a) => {
    const m = first<{ clientMessageId: string; streamKey?: string }>(a);
    return core.retryMessage(m.clientMessageId, m.streamKey);
  });
  handle("spaces.list", () =>
    fileResult(async () => {
      const list = await spacesService.listSpaces();
      return atlasDemo ? list.filter((s) => englishTitle(s.title)) : list;
    }),
  );
  handle("spaces.get", (a) => fileResult(() => spacesService.getSpace(first<{ spaceId: string }>(a).spaceId)));
  handle("spaces.create", (a) =>
    fileResult(async () => {
      const created = await spacesService.createSpace(first<{ title: string; description?: string }>(a));
      emit({ kind: "spaces.updated", spaceId: created.id });
      return created;
    }),
  );
  handle("spaces.members.list", (a) => fileResult(() => spacesService.listMembers(first<{ spaceId: string }>(a).spaceId)));
  handle("spaces.members.add", (a) =>
    fileResult(() => {
      const m = first<{ spaceId: string; subjectId: string; role: SpaceRole }>(a);
      return spacesService.addMember(m.spaceId, m.subjectId, m.role);
    }),
  );
  handle("spaces.members.updateRole", (a) =>
    fileResult(() => {
      const m = first<{ spaceId: string; userId: string; role: SpaceRole }>(a);
      return spacesService.updateMemberRole(m.spaceId, m.userId, m.role);
    }),
  );
  handle("spaces.members.remove", (a) =>
    fileResult(() => {
      const m = first<{ spaceId: string; userId: string }>(a);
      return spacesService.removeMember(m.spaceId, m.userId);
    }),
  );
  handle("spaces.roster.get", (a) => fileResult(() => spacesService.getRoster(first<{ spaceId: string }>(a).spaceId)));
  handle("fileShares.command", (a) => withToken(async (token) => {
    const command = first<import("../shared/file-sharing.js").ShareCommand>(a);
    const result = await cortex.fileShares(token, command);
    if (session.token !== token) throw new Error("Session changed");
    if (command.op === "action" && command.action === "download" && result.name && result.bytes !== undefined) {
      await spaceActions.saveShared(result.name, result.bytes);
      return {};
    }
    return result;
  }));
  handle("direct.command", (a) => withToken<unknown>((token) => cortex.direct(token, first<DirectCommand>(a))));
  handle("spaces.directory", (a) => {
    const req = Array.isArray(a) && a.length > 0 ? first<{ q?: string; departmentId?: number }>(a) : undefined;
    return fileResult(() => spacesService.getDirectory(req));
  });
  handle("threads.list", (a) =>
    fileResult(async () => {
      const list = await spacesService.listThreads(first<{ spaceId: string }>(a).spaceId);
      core.rememberThreadModes(list);
      return list;
    }),
  );
  handle("threads.create", (a) =>
    fileResult(() => {
      const m = first<{ spaceId: string; title: string }>(a);
      return spacesService.createThread(m.spaceId, m.title);
    }),
  );
  handle("threads.older", (a) => fileResult(() => {
    const m = first<{ spaceId: string; threadId: string; beforeSeq: number }>(a);
    return core.prependHistory(m.spaceId, m.threadId, m.beforeSeq,
      () => spacesService.olderMessages(m.spaceId, m.threadId, m.beforeSeq));
  }));
  handle("threads.open", (a) =>
    fileResult(() => {
      const m = first<{ spaceId: string; threadId: string }>(a);
      return core.subscribeThread(m.spaceId, m.threadId);
    }),
  );
  handle("threads.close", (a) =>
    fileResult(async () => {
      const m = first<{ spaceId: string; threadId: string }>(a);
      core.unsubscribeThread(m.spaceId, m.threadId);
    }),
  );
  handle("threads.delete", (a) =>
    fileResult(async () => {
      const m = first<{ spaceId: string; threadId: string }>(a);
      await spacesService.deleteThread(m.spaceId, m.threadId);
      core.unsubscribeThread(m.spaceId, m.threadId, true);
    }),
  );
  handle("spaces.unreadSync", () =>
    fileResult(async () => {
      const spaces = await spacesService.syncUnread();
      core.applyUnreadSnapshot(spaces);
      return spaces;
    }),
  );
  handle("threads.markRead", (a) =>
    fileResult(async () => {
      const m = first<{ spaceId: string; threadId: string; seq: number }>(a);
      spacesService.markThreadRead(m.spaceId, m.threadId, m.seq);
    }),
  );
  handle("threads.readers", (a) =>
    fileResult(() => {
      const m = first<{ spaceId: string; threadId: string; seq: number }>(a);
      return spacesService.listThreadReaders(m.spaceId, m.threadId, m.seq);
    }),
  );
  handle("threads.setNotifyMode", (a) =>
    fileResult(async () => {
      const m = first<{ spaceId: string; threadId: string; mode: "all" | "mentions" | "muted" }>(a);
      await spacesService.setThreadNotifyMode(m.spaceId, m.threadId, m.mode);
      core.setThreadNotifyModeLocal(m.spaceId, m.threadId, m.mode);
      void spacesService
        .syncUnread()
        .then((s) => core.applyUnreadSnapshot(s))
        .catch(() => undefined);
    }),
  );
  handle("ui.setActiveView", (a) => {
    core.setActiveView(first<{ focused: boolean; screen: string; spaceId?: string; threadId?: string }>(a));
  });
  handle("artifacts.pin", (a) =>
    fileResult(() => spacesService.pinArtifact(first<{ spaceId: string; path: string; pinned: boolean; artifactId?: string; threadId?: string; tags?: string[] }>(a))),
  );
  handle("task.cancel", (a) => core.cancelTask(first<{ taskId: string }>(a).taskId));
  handle("reviews.list",()=>withToken(token=>cortex.invitationReviews(token)));
  handle("reviews.propose",args=>withToken(token=>cortex.reviewAction(token,first<import("../shared/approval-inbox.js").InviteProposal>(args))));
  handle("reviews.decide",args=>withToken(async token=>{
    const input=first<import("../shared/approval-inbox.js").InviteDecision>(args);
    const response=await cortex.reviewAction(token,input);
    if(input.decision==="approve")emit({kind:"spaces.updated",spaceId:input.spaceId});
    return response;
  }));
  handle("recurring.list", (a) => withToken((t) => cortex.listRecurring(t, first<number>(a))));
  handle("recurring.control", (a) => withToken((t) => cortex.controlRecurring(t, first<import("../shared/recurring.js").TaskCommand>(a))));
  handle("settings.getNotifications", () => withToken((t) => cortex.getNotifications(t)));
  handle("settings.saveNotifications", (a) => withToken((t) => cortex.saveNotifications(t, first<{ channel: "email" | "whatsapp" }>(a))));
  handle("settings.disconnectMailbox", () => withToken((t) => cortex.disconnectMailbox(t)));
  handle("settings.startPhoneVerification", (a) => withToken((t) => cortex.startPhoneVerification(t, String(first<{ phone: string }>(a).phone ?? ""))));
  handle("settings.confirmPhone", (a) => {
    const { verificationId, code } = first<{ verificationId: string; code: string }>(a);
    return withToken((t) => cortex.confirmPhone(t, String(verificationId ?? ""), String(code ?? "")));
  });
  handle("settings.removePhone", () => withToken((t) => cortex.removePhone(t)));
  handle("settings.testNotification", () => withToken((t) => cortex.requestTestNotification(t)));
  handle("pagePreview.readReport", (a) => {
    const m = first<{ path: string; spaceId?: string }>(a);
    return fileResult(() => spaceActions.readReport(m.path, m.spaceId));
  });
  handle("pagePreview.readThumbnail", (a) => {
    const m = first<{ path: string; spaceId?: string }>(a);
    return fileResult(() => spaceActions.readThumbnail(m.path, m.spaceId));
  });
  handle("search.query", (a) => {
    const m = first<SearchQueryInput>(a);
    return fileResult(() => workspaceSearch.query(m));
  });
  handle("search.context", (a) => {
    const m = first<SearchContextInput>(a);
    return fileResult(() => workspaceSearch.context(m));
  });
  handle("files.readDocx", (a) => {
    const m = first<{ path: string; spaceId?: string }>(a);
    return fileResult(() => spaceActions.readDocx(m.path, m.spaceId));
  });
  handle("files.writeDocx", (a) => {
    const m = first<{ path: string; blueprint: DocBlueprint; expectedSha256?: string; spaceId?: string }>(a);
    return fileResult(() => spaceActions.writeDocx(m.path, m.blueprint, m.expectedSha256, m.spaceId));
  });
  handle("files.createDocx", (a) => {
    const m = first<{ name: string; title?: string; template?: DocTemplateId; spaceId?: string }>(a);
    return fileResult(() => spaceActions.createDocx(m));
  });
  handle("quotas.get", async () => {
    const token = session.token;
    if (!token) return null;
    try {
      return await cortex.getQuotas(token);
    } catch {
      return null;
    }
  });

  return { withToken };
}
