import { ShareCommand } from "./file-sharing.js";
import { DirectCommand } from "./direct.js";
import {ActionInput} from "./interactions.js";
import { TaskCommand } from "./recurring.js";
import { LANGUAGES } from "./i18n.js";
import { InviteProposal, InviteDecision } from "./approval-inbox.js";
import { z } from "zod";
import {
  ContextEntityId,
  ContextMemberInput,
  ContextMemberRefType,
  ContextShareMode,
  ContextShareTargetType,
} from "./context.js";
import { DocxCreateInput, DocxReadInput, DocxWriteInput } from "./docx.js";
import { PagePreviewBounds, PagePreviewId, SpacePath } from "./page-agent.js";
import { SearchContextInput, SearchQueryInput } from "./search.js";
import { Mention, SpaceId, SpaceRole, ThreadId, ThreadNotifyMode } from "./spaces.js";

/**
 * IPC surface (design, decision 2; task 2.3). Renderer receives only these methods; main validates
 * every call against a schema. There are no methods to read files, retrieve tokens, or send arbitrary requests to the gateway.
 */
/** Path in the user's space or a shared space (excluding the system section). */
const spacePath = SpacePath;

const streamKeySchema = z.string().min(1).max(300);
const shortText = z.string().trim().min(1).max(200);
const memberUserId = z.string().min(1).max(200);

export const MAIN_INVOKE = {
  "lock.state": z.tuple([]),
  "lock.now": z.tuple([]),
  "lock.unlock": z.tuple([z.string().min(1).max(256)]),
  "lock.setup": z.tuple([z.object({
    password: z.string().max(256),
    next: z.string().max(256),
    minutes: z.union([z.literal(0), z.literal(1), z.literal(5), z.literal(15), z.literal(30)]),
  }).strict()]),
  /** Start SSO sign-in in the system browser. */
  "session.login": z.tuple([]),
  "session.cancelLogin": z.tuple([]),
  "session.copyLoginLink": z.tuple([]),
  /** Sign out: removes the token from the keychain and closes the connection. */
  "session.logout": z.tuple([]),
  /** Current UI state: session, connection, folders, policy flags. */
  "state.get": z.tuple([]),
  "update.get": z.tuple([]),
  "update.restart": z.tuple([z.string().regex(/^\d{1,8}\.\d{1,8}\.\d{1,8}$/)]),
  /** Send a message to the personal harness or a shared space thread. */
  "dialog.send": z.tuple([
    z
      .object({
        text: z.string().min(1).max(32_000),
        attachments: z.array(spacePath).max(10).optional(),
        spaceId: SpaceId.optional(),
        threadId: ThreadId.optional(),
        mentions: z.array(Mention).max(20).optional(),
      })
      .strict(),
  ]),
  /** Retry an unsent message (only on user action). */
  "dialog.retry": z.tuple([z.object({ clientMessageId: z.string().min(1).max(200), streamKey: streamKeySchema.optional() }).strict()]),
  "recurring.list": z.tuple([z.number().int().min(0).max(100000)]),
  "recurring.control": z.tuple([TaskCommand]),
  /** Stop the task. */
  "task.cancel": z.tuple([z.object({ taskId: z.string().min(1).max(512) }).strict()]),
  /** Open a folder: the user selects the path in a system dialog opened by main. */
  "roots.pick": z.tuple([]),
  /** Close an opened folder. */
  "roots.close": z.tuple([z.object({ rootId: z.string().min(1).max(100) }).strict()]),
  /** File access kill switch. */
  "files.setEnabled": z.tuple([z.object({ enabled: z.boolean() }).strict()]),
  /** Local operations log. */
  "opslog.list": z.tuple([]),
  /** External notification channel settings (stored in the cortex profile). */
  "settings.getNotifications": z.tuple([]),
  "settings.saveNotifications": z.tuple([z.object({ channel: z.enum(["email", "whatsapp"]) }).strict()]),
  /** Notifications wizard: sign in to Gmail or Outlook mailbox (in system browser), verify phone number with code, send test notification. */
  "settings.connectMailbox": z.tuple([z.object({ provider: z.enum(["google", "microsoft"]) }).strict()]),
  "settings.disconnectMailbox": z.tuple([]),
  "settings.startPhoneVerification": z.tuple([z.object({ phone: z.string().min(1).max(32) }).strict()]),
  "settings.confirmPhone": z.tuple([z.object({ verificationId: z.string().uuid(), code: z.string().regex(/^\d{6}$/) }).strict()]),
  "settings.removePhone": z.tuple([]),
  "settings.testNotification": z.tuple([]),
  /** UI language: from cortex profile, or last known / OS language before sign-in. Changes arrive via the `language` event. */
  "settings.getLanguage": z.tuple([]),
  "settings.setAvatar": z.tuple([z.string().max(80000).regex(/^data:image\/webp;base64,[A-Za-z0-9+/]+=*$/).nullable()]),
  "settings.setLanguage": z.tuple([z.enum(LANGUAGES)]),
  /** Open a pending approval request in the approval window. */
  "approval.open": z.tuple([z.object({ requestId: z.string().min(1).max(600) }).strict()]),
  /** Space files (personal or shared): list section, attach file, open, save, delete. */
  "space.list": z.tuple([z.object({ prefix: z.enum(["inbox/", "docs/", "artifacts/"]).optional(), spaceId: SpaceId.optional() }).strict()]),
  "space.attachPick": z.union([
    z.tuple([]),
    z.tuple([z.object({ spaceId: SpaceId.optional(), streamKey: streamKeySchema.optional(), originThreadId: ThreadId.optional() }).strict()]),
  ]),
  /** Paths of dropped files: computed by preload from File objects of the drop event; renderer never supplies paths. */
  "space.attachPaths": z.tuple([
    z
      .object({
        paths: z.array(z.string().min(1).max(4096)).min(1).max(10),
        spaceId: SpaceId.optional(),
        streamKey: streamKeySchema.optional(),
        originThreadId: ThreadId.optional(),
      })
      .strict(),
  ]),
  /** In-memory attachments (screenshots/files from clipboard or drag-and-drop without an on-disk path). */
  "space.attachBuffers": z.tuple([
    z
      .object({
        files: z
          .array(
            z
              .object({
                name: z.string().min(1).max(255),
                data: z.instanceof(Uint8Array).refine((b) => b.byteLength <= 50 * 1024 * 1024),
              })
              .strict(),
          )
          .min(1)
          .max(10),
        spaceId: SpaceId.optional(),
        streamKey: streamKeySchema.optional(),
        originThreadId: ThreadId.optional(),
      })
      .strict(),
  ]),
  "space.open": z.tuple([z.object({ path: spacePath, spaceId: SpaceId.optional() }).strict()]),
  "space.readMarkdown": z.tuple([z.object({ path: spacePath, spaceId: SpaceId.optional() }).strict()]),
  "space.readText": z.tuple([z.object({ path: spacePath, spaceId: SpaceId.optional() }).strict()]),
  "space.readPreview": z.tuple([z.object({ path: spacePath, spaceId: SpaceId.optional() }).strict()]),
  "space.readBlocks": z.tuple([
    z
      .object({
        path: spacePath,
        spaceId: SpaceId.optional(),
        sourceScope: ContextEntityId.optional(),
        versionId: ContextEntityId.optional(),
        threadId: ThreadId.optional(),
        conversationId: ContextEntityId.optional(),
      })
      .strict(),
  ]),
  "space.readTable": z.tuple([
    z
      .object({
        path: spacePath,
        spaceId: SpaceId.optional(),
        sourceScope: ContextEntityId.optional(),
        versionId: ContextEntityId.optional(),
        threadId: ThreadId.optional(),
        conversationId: ContextEntityId.optional(),
      })
      .strict(),
  ]),
  /** Named contexts and live/snapshot sharing (`space-context-stage-3`). */
  "contexts.list": z.union([
    z.tuple([]),
    z.tuple([z.object({ spaceId: SpaceId.optional(), includeShared: z.boolean().optional() }).strict()]),
  ]),
  "contexts.active": z.union([
    z.tuple([]),
    z.tuple([
      z
        .object({
          spaceId: SpaceId.optional(),
          threadId: ThreadId.optional(),
          conversationId: ContextEntityId.optional(),
        })
        .strict(),
    ]),
  ]),
  "contexts.get": z.tuple([
    z
      .object({
        contextId: ContextEntityId,
        spaceId: SpaceId.optional(),
        threadId: ThreadId.optional(),
        conversationId: ContextEntityId.optional(),
      })
      .strict(),
  ]),
  "contexts.create": z.tuple([
    z
      .object({
        spaceId: SpaceId.optional(),
        name: shortText,
        description: z.string().max(2000).optional(),
        threadId: ThreadId.optional(),
        members: z.array(ContextMemberInput).max(200).optional(),
      })
      .strict(),
  ]),
  "contexts.update": z.tuple([
    z
      .object({
        contextId: ContextEntityId,
        spaceId: SpaceId.optional(),
        name: shortText.optional(),
        description: z.string().max(2000).optional(),
        archive: z.boolean().optional(),
      })
      .strict(),
  ]),
  "contexts.addMembers": z.tuple([
    z
      .object({
        contextId: ContextEntityId,
        spaceId: SpaceId.optional(),
        members: z.array(ContextMemberInput).min(1).max(200),
      })
      .strict(),
  ]),
  "contexts.removeMember": z.tuple([
    z
      .object({
        contextId: ContextEntityId,
        spaceId: SpaceId.optional(),
        refType: ContextMemberRefType,
        refScope: ContextEntityId,
        refId: z
          .string()
          .min(1)
          .max(1024)
          .refine((v) => !v.includes("..") && !v.includes("\0")),
      })
      .strict(),
  ]),
  "contexts.share": z.tuple([
    z
      .object({
        contextId: ContextEntityId,
        spaceId: SpaceId.optional(),
        mode: ContextShareMode,
        targetType: ContextShareTargetType,
        targetId: z
          .string()
          .min(1)
          .max(300)
          .refine((v) => !v.includes("..") && !v.includes("\0")),
        expiresAt: z.iso.datetime().optional(),
      })
      .strict(),
  ]),
  "contexts.revokeShare": z.tuple([
    z
      .object({
        contextId: ContextEntityId,
        shareId: ContextEntityId,
        spaceId: SpaceId.optional(),
      })
      .strict(),
  ]),
  "space.writeText": z.tuple([z.object({ path: spacePath, content: z.string().max(2_000_000), spaceId: SpaceId.optional() }).strict()]),
  "conversations.list": z.tuple([]),
  "conversations.action":z.tuple([ActionInput]),
  "conversations.switch": z.tuple([z.object({ conversationId: z.string().min(1).max(100).optional() }).strict()]),
  "space.save": z.tuple([z.object({ path: spacePath, spaceId: SpaceId.optional() }).strict()]),
  "space.delete": z.tuple([z.object({ path: spacePath, spaceId: SpaceId.optional() }).strict()]),
  /** Collaborative spaces, members, roster, threads, and artifact pinning (collaborative-spaces-ui). */
  "spaces.list": z.tuple([]),
  "spaces.get": z.tuple([z.object({ spaceId: SpaceId }).strict()]),
  "spaces.create": z.tuple([z.object({ title: shortText, description: z.string().max(2000).optional() }).strict()]),
  "spaces.members.list": z.tuple([z.object({ spaceId: SpaceId }).strict()]),
  "reviews.list":z.tuple([]),
  "reviews.propose":z.tuple([InviteProposal]),
  "reviews.decide":z.tuple([InviteDecision]),
  "spaces.members.add": z.tuple([
    z
      .object({
        spaceId: SpaceId,
        subjectType: z.literal("user").default("user"),
        subjectId: memberUserId,
        role: SpaceRole,
      })
      .strict(),
  ]),
  "spaces.members.updateRole": z.tuple([z.object({ spaceId: SpaceId, userId: memberUserId, role: SpaceRole }).strict()]),
  "spaces.members.remove": z.tuple([z.object({ spaceId: SpaceId, userId: memberUserId }).strict()]),
  "spaces.roster.get": z.tuple([z.object({ spaceId: SpaceId }).strict()]),
  "fileShares.command": z.tuple([ShareCommand]),
  "direct.command": z.tuple([DirectCommand]),
  "spaces.directory": z.union([
    z.tuple([]),
    z.tuple([z.object({ q: z.string().max(200).optional(), departmentId: z.number().int().positive().optional() }).strict()]),
  ]),
  "threads.list": z.tuple([z.object({ spaceId: SpaceId }).strict()]),
  "threads.create": z.tuple([z.object({ spaceId: SpaceId, title: shortText }).strict()]),
  "threads.older": z.tuple([z.object({ spaceId: SpaceId, threadId: ThreadId, beforeSeq: z.number().int().positive() }).strict()]),
  "threads.open": z.tuple([z.object({ spaceId: SpaceId, threadId: ThreadId }).strict()]),
  "threads.close": z.tuple([z.object({ spaceId: SpaceId, threadId: ThreadId }).strict()]),
  "threads.delete": z.tuple([z.object({ spaceId: SpaceId, threadId: ThreadId }).strict()]),
  "spaces.unreadSync": z.tuple([]),
  "threads.markRead": z.tuple([z.object({ spaceId: SpaceId, threadId: ThreadId, seq: z.number().int().nonnegative() }).strict()]),
  "threads.readers": z.tuple([z.object({ spaceId: SpaceId, threadId: ThreadId, seq: z.number().int().positive() }).strict()]),
  "threads.setNotifyMode": z.tuple([z.object({ spaceId: SpaceId, threadId: ThreadId, mode: ThreadNotifyMode }).strict()]),
  "ui.setActiveView": z.tuple([
    z
      .object({
        focused: z.boolean(),
        screen: z.string().min(1).max(100),
        spaceId: SpaceId.optional(),
        threadId: ThreadId.optional(),
      })
      .strict(),
  ]),
  "artifacts.pin": z.tuple([
    z
      .object({
        spaceId: SpaceId,
        path: spacePath,
        pinned: z.boolean(),
        artifactId: z.string().min(1).max(200).optional(),
        threadId: ThreadId.optional(),
        tags: z.array(z.string().min(1).max(100)).max(50).optional(),
      })
      .strict(),
  ]),
  /** Open a link from a conversation in the external browser (http/https only). */
  "connectors.command": z.tuple([z.object({ space: z.string().regex(/^[\w-]{1,64}$/).optional(), command: z.record(z.string(), z.unknown()) }).strict()]),
  "link.open": z.tuple([z.object({ url: z.string().url().max(4096) }).strict()]),
  /** Isolated HTML page preview (`WebContentsView` managed in main). */
  "pagePreview.open": z.tuple([
    z
      .object({
        path: spacePath,
        spaceId: SpaceId.optional(),
        expectedSha256: z.string().regex(/^[a-f0-9]{64}$/i).optional(),
        reportPath: spacePath.optional(),
      })
      .strict(),
  ]),
  "pagePreview.setBounds": z.tuple([z.object({ previewId: PagePreviewId, bounds: PagePreviewBounds }).strict()]),
  "pagePreview.setVisible": z.tuple([z.object({ previewId: PagePreviewId, visible: z.boolean() }).strict()]),
  "pagePreview.reload": z.tuple([z.object({ previewId: PagePreviewId }).strict()]),
  "pagePreview.focus": z.tuple([z.object({ previewId: PagePreviewId }).strict()]),
  "pagePreview.close": z.tuple([z.object({ previewId: PagePreviewId }).strict()]),
  "pagePreview.readSource": z.tuple([z.object({ path: spacePath, spaceId: SpaceId.optional() }).strict()]),
  "pagePreview.readReport": z.tuple([z.object({ path: spacePath, spaceId: SpaceId.optional() }).strict()]),
  "pagePreview.openInBrowser": z.tuple([
    z.object({ path: spacePath, spaceId: SpaceId.optional(), confirmed: z.literal(true) }).strict(),
  ]),
  "pagePreview.readThumbnail": z.tuple([z.object({ path: spacePath, spaceId: SpaceId.optional() }).strict()]),
  /** Server-side workspace search and historical message context (`workspace-search-ui`). */
  "search.query": z.tuple([SearchQueryInput]),
  "search.context": z.tuple([SearchContextInput]),
  /** Structured Word (`.docx`) document reading, writing, and creation (parsed/compiled only in main). */
  "files.readDocx": z.tuple([DocxReadInput]),
  "files.writeDocx": z.tuple([DocxWriteInput]),
  "files.createDocx": z.tuple([DocxCreateInput]),
  /** User's renewable weighted token quotas snapshot (`GET /api/v1/me/quotas`). */
  "quotas.get": z.tuple([]),
} as const;

/** The approval window receives a separate, even narrower set. */
export const APPROVAL_INVOKE = {
  "approval.current": z.tuple([]),
  "approval.decide": z.tuple([z.object({requestId:z.string().min(1).max(600), decision: z.enum(["approve", "reject"]) }).strict()]),
  /** UI language (same as the main window). */
  "approval.language": z.tuple([]),
} as const;

export type MainChannel = keyof typeof MAIN_INVOKE;
export type ApprovalChannel = keyof typeof APPROVAL_INVOKE;

/** Event channel from main to renderer. */
export const UI_EVENT_CHANNEL = "ui.event";

export class IpcValidationError extends Error {}

/** IPC call validation: unknown channels and out-of-schema arguments are rejected. */
export function validateInvoke<T extends Record<string, z.ZodType>>(table: T, channel: string, args: unknown[]): z.infer<T[keyof T]> {
  if (!Object.hasOwn(table, channel)) throw new IpcValidationError(`unknown channel: ${channel}`);
  const r = (table[channel as keyof T] as z.ZodType).safeParse(args);
  if (!r.success) throw new IpcValidationError(`invalid arguments for ${channel}`);
  return r.data as z.infer<T[keyof T]>;
}
