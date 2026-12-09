import { z } from "zod";

/**
 * Поверхность IPC (design, решение 2; задача 2.3). Renderer получает только эти методы; каждый вызов main
 * проверяет по схеме. Методов чтения файлов, получения токена и произвольной отправки в шлюз нет.
 */
/** Путь в пространстве пользователя (без служебного раздела). */
const spacePath = z
  .string()
  .min(1)
  .max(1024)
  .regex(/^(inbox|docs|artifacts)\//)
  .refine((p) => !p.split("/").some((s) => s === ".." || s === "."));

export const MAIN_INVOKE = {
  /** Начать вход через SSO в системном браузере. */
  "session.login": z.tuple([]),
  /** Выйти: токен удаляется из хранилища ключей, соединение закрывается. */
  "session.logout": z.tuple([]),
  /** Текущее состояние для интерфейса: сессия, связь, папки, признаки политики. */
  "state.get": z.tuple([]),
  /** Отправить реплику. */
  "dialog.send": z.tuple([z.object({ text: z.string().min(1).max(32_000), attachments: z.array(spacePath).max(10).optional() }).strict()]),
  /** Повторить неотправленную реплику (только по действию пользователя). */
  "dialog.retry": z.tuple([z.object({ clientMessageId: z.string().min(1).max(200) }).strict()]),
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
  /** Файлы пространства: список раздела, приложить файл (системный диалог или перетаскивание), открыть, сохранить. */
  "space.list": z.tuple([z.object({ prefix: z.enum(["inbox/", "docs/", "artifacts/"]).optional() }).strict()]),
  "space.attachPick": z.tuple([]),
  /** Пути перетащенных файлов: их вычисляет preload из объектов File события drop, renderer пути не задаёт. */
  "space.attachPaths": z.tuple([z.object({ paths: z.array(z.string().min(1).max(4096)).min(1).max(10) }).strict()]),
  "space.open": z.tuple([z.object({ path: spacePath }).strict()]),
  "conversations.list": z.tuple([]),
  "conversations.switch": z.tuple([z.object({ conversationId: z.string().min(1).max(100).optional() }).strict()]),
  "space.save": z.tuple([z.object({ path: spacePath }).strict()]),
  "space.delete": z.tuple([z.object({ path: spacePath }).strict()]),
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
