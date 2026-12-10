import { z } from "zod";
import { Mention, SpaceId, SpaceRole, ThreadId } from "./spaces.js";

/**
 * Поверхность IPC (design, решение 2; задача 2.3). Renderer получает только эти методы; каждый вызов main
 * проверяет по схеме. Методов чтения файлов, получения токена и произвольной отправки в шлюз нет.
 */
/** Путь в пространстве пользователя или общем пространстве (без служебного раздела). */
const spacePath = z
  .string()
  .min(1)
  .max(1024)
  .regex(/^(inbox|docs|artifacts)\//)
  .refine((p) => !p.split("/").some((s) => s === ".." || s === "."));

const streamKeySchema = z.string().min(1).max(300);
const shortText = z.string().trim().min(1).max(200);
const memberUserId = z.string().min(1).max(200);

export const MAIN_INVOKE = {
  /** Начать вход через SSO в системном браузере. */
  "session.login": z.tuple([]),
  /** Выйти: токен удаляется из хранилища ключей, соединение закрывается. */
  "session.logout": z.tuple([]),
  /** Текущее состояние для интерфейса: сессия, связь, папки, признаки политики. */
  "state.get": z.tuple([]),
  /** Отправить реплику в личный harness или в тред общего пространства. */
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
  /** Повторить неотправленную реплику (только по действию пользователя). */
  "dialog.retry": z.tuple([z.object({ clientMessageId: z.string().min(1).max(200), streamKey: streamKeySchema.optional() }).strict()]),
  /** Остановить задачу. */
  "task.cancel": z.tuple([z.object({ taskId: z.string().min(1).max(512) }).strict()]),
  /** Открыть папку: путь выбирает пользователь в системном диалоге, который открывает main. */
  "roots.pick": z.tuple([]),
  /** Закрыть открытую папку. */
  "roots.close": z.tuple([z.object({ rootId: z.string().min(1).max(100) }).strict()]),
  /** Выключатель доступа к файлам. */
  "files.setEnabled": z.tuple([z.object({ enabled: z.boolean() }).strict()]),
  /** Журнал локальных операций. */
  "opslog.list": z.tuple([]),
  /** Настройки внешнего канала уведомлений (хранятся в профиле cortex). */
  "settings.getNotifications": z.tuple([]),
  "settings.saveNotifications": z.tuple([z.object({ channel: z.enum(["email", "whatsapp"]) }).strict()]),
  /** Мастер уведомлений: вход в ящик Gmail или Outlook (в системном браузере), подтверждение номера кодом, пробное уведомление. */
  "settings.connectMailbox": z.tuple([z.object({ provider: z.enum(["google", "microsoft"]) }).strict()]),
  "settings.disconnectMailbox": z.tuple([]),
  "settings.startPhoneVerification": z.tuple([z.object({ phone: z.string().min(1).max(32) }).strict()]),
  "settings.confirmPhone": z.tuple([z.object({ verificationId: z.string().uuid(), code: z.string().regex(/^\d{6}$/) }).strict()]),
  "settings.removePhone": z.tuple([]),
  "settings.testNotification": z.tuple([]),
  /** Язык интерфейса: из профиля в cortex, до входа — последний известный или язык ОС. Смена приходит событием `language`. */
  "settings.getLanguage": z.tuple([]),
  /** Открыть ожидающий запрос согласования в окне согласования. */
  "approval.open": z.tuple([z.object({ requestId: z.string().min(1).max(600) }).strict()]),
  /** Файлы пространства (личного или общего): список раздела, приложить файл, открыть, сохранить, удалить. */
  "space.list": z.tuple([z.object({ prefix: z.enum(["inbox/", "docs/", "artifacts/"]).optional(), spaceId: SpaceId.optional() }).strict()]),
  "space.attachPick": z.union([
    z.tuple([]),
    z.tuple([z.object({ spaceId: SpaceId.optional(), streamKey: streamKeySchema.optional() }).strict()]),
  ]),
  /** Пути перетащенных файлов: их вычисляет preload из объектов File события drop, renderer пути не задаёт. */
  "space.attachPaths": z.tuple([
    z.object({ paths: z.array(z.string().min(1).max(4096)).min(1).max(10), spaceId: SpaceId.optional(), streamKey: streamKeySchema.optional() }).strict(),
  ]),
  /** Вложения из памяти (скриншоты/файлы из буфера обмена или перетаскивания без пути на диске). */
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
      })
      .strict(),
  ]),
  "space.open": z.tuple([z.object({ path: spacePath, spaceId: SpaceId.optional() }).strict()]),
  "space.readMarkdown": z.tuple([z.object({ path: spacePath, spaceId: SpaceId.optional() }).strict()]),
  "space.readText": z.tuple([z.object({ path: spacePath, spaceId: SpaceId.optional() }).strict()]),
  "space.writeText": z.tuple([z.object({ path: spacePath, content: z.string().max(2_000_000), spaceId: SpaceId.optional() }).strict()]),
  "conversations.list": z.tuple([]),
  "conversations.switch": z.tuple([z.object({ conversationId: z.string().min(1).max(100).optional() }).strict()]),
  "space.save": z.tuple([z.object({ path: spacePath, spaceId: SpaceId.optional() }).strict()]),
  "space.delete": z.tuple([z.object({ path: spacePath, spaceId: SpaceId.optional() }).strict()]),
  /** Совместные пространства, участники, ростер, треды и закрепление артефактов (collaborative-spaces-ui). */
  "spaces.list": z.tuple([]),
  "spaces.get": z.tuple([z.object({ spaceId: SpaceId }).strict()]),
  "spaces.create": z.tuple([z.object({ title: shortText, description: z.string().max(2000).optional() }).strict()]),
  "spaces.members.list": z.tuple([z.object({ spaceId: SpaceId }).strict()]),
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
  "spaces.directory": z.union([
    z.tuple([]),
    z.tuple([z.object({ q: z.string().max(200).optional(), departmentId: z.number().int().positive().optional() }).strict()]),
  ]),
  "threads.list": z.tuple([z.object({ spaceId: SpaceId }).strict()]),
  "threads.create": z.tuple([z.object({ spaceId: SpaceId, title: shortText }).strict()]),
  "threads.open": z.tuple([z.object({ spaceId: SpaceId, threadId: ThreadId }).strict()]),
  "threads.close": z.tuple([z.object({ spaceId: SpaceId, threadId: ThreadId }).strict()]),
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
  /** Открыть ссылку из диалога во внешнем браузере (только http/https). */
  "link.open": z.tuple([z.object({ url: z.string().url().max(4096) }).strict()]),
} as const;

/** Окно согласования получает отдельный, ещё более узкий набор. */
export const APPROVAL_INVOKE = {
  "approval.current": z.tuple([]),
  "approval.decide": z.tuple([z.object({ decision: z.enum(["approve", "reject"]) }).strict()]),
  /** Язык интерфейса (тот же, что у главного окна). */
  "approval.language": z.tuple([]),
} as const;

export type MainChannel = keyof typeof MAIN_INVOKE;
export type ApprovalChannel = keyof typeof APPROVAL_INVOKE;

/** Канал событий main → renderer. */
export const UI_EVENT_CHANNEL = "ui.event";

export class IpcValidationError extends Error {}

/** Проверка вызова IPC: неизвестный канал и аргументы вне схемы отклоняются. */
export function validateInvoke<T extends Record<string, z.ZodType>>(table: T, channel: string, args: unknown[]): z.infer<T[keyof T]> {
  if (!Object.hasOwn(table, channel)) throw new IpcValidationError(`unknown channel: ${channel}`);
  const r = (table[channel as keyof T] as z.ZodType).safeParse(args);
  if (!r.success) throw new IpcValidationError(`invalid arguments for ${channel}`);
  return r.data as z.infer<T[keyof T]>;
}
