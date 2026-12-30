"use client";
import { z } from "zod";
import { useT } from "@/lib/i18n";

const role = z.enum(["owner", "editor", "viewer"]);
const person = z.object({ name: z.string(), userId: z.string() });
const plan = z.strictObject({
  stamp: z.string(),
  actor: person,
  members: z.array(person.extend({ before: role.nullable(), after: role.nullable() })),
  space: z.object({ spaceId: z.string(), title: z.string() }).nullable(),
  thread: z.object({ id: z.string(), title: z.string() }).optional(),
  command: z.strictObject({
    op: z.enum(["create_space", "edit_space", "archive_space", "members", "create_thread", "rename_thread", "archive_thread", "post_message"]),
    title: z.string().optional(),
    description: z.string().optional(),
    text: z.string().optional(),
    spaceId: z.string().optional(),
    threadId: z.string().optional(),
    threads: z.array(z.string()).optional(),
    members: z.array(z.unknown()).optional(),
    changes: z.array(z.unknown()).optional(),
  }),
});

export function WorkspacePlanPreview({ args }: { args: string }) {
  const t = useT();
  let raw: unknown;
  try {
    raw = JSON.parse(args);
  } catch {
    raw = null;
  }
  const p = plan.safeParse(raw).data;
  const details = (
    <pre dir="ltr" data-testid="approval-args" className="whitespace-pre-wrap break-all text-xs">
      {args}
    </pre>
  );
  if (!p) return details;
  const roleName = (v: z.infer<typeof role> | null) => (v === "owner" ? t("Владелец") : v === "editor" ? t("Редактор") : v === "viewer" ? t("Наблюдатель") : t("Нет доступа"));
  const c = p.command;
  const heading = {
    create_space: t("Создать пространство"),
    edit_space: t("Изменить пространство"),
    archive_space: t("Архивировать пространство"),
    members: t("Изменить состав участников"),
    create_thread: t("Создать тред"),
    rename_thread: t("Переименовать тред"),
    archive_thread: t("Архивировать тред"),
    post_message: t("Отправить сообщение"),
  }[c.op];
  return (
    <section data-testid="workspace-plan" className="shrink-0 space-y-3 rounded-2xl border border-brand/25 bg-brand/5 px-5 py-4 text-sm break-words">
      <h2 className="font-semibold">{heading}</h2>
      {p.space && (
        <p>
          {t("Пространство")} · <bdi>{p.space.title}</bdi> <code className="text-xs">{p.space.spaceId}</code>
        </p>
      )}
      {p.thread && (
        <p>
          {t("Тред")} · <bdi>{p.thread.title}</bdi> <code className="text-xs">{p.thread.id}</code>
        </p>
      )}
      {c.title && (
        <p className="font-medium">
          {t("Название")} · <bdi>{c.title}</bdi>
        </p>
      )}
      {c.description !== undefined && (
        <p className="whitespace-pre-wrap">
          {t("Описание")} · {c.description || t("Очистить")}
        </p>
      )}
      <p>
        <bdi>{p.actor.name}</bdi> · {p.actor.userId}
        {c.op === "create_space" && " · " + t("Владелец")}
      </p>
      {p.members.length > 0 && (
        <div className="space-y-2 border-y border-border py-3">
          <p className="font-medium">{t("Права действуют во всём пространстве")}</p>
          {p.members.map((m) => (
            <div key={m.userId} className="flex flex-wrap justify-between gap-2">
              <div>
                <bdi>{m.name}</bdi> <code className="text-xs">{m.userId}</code>
              </div>
              <div>
                {roleName(m.before)} → <b className={!m.after || m.after === "owner" ? "text-amber-600" : ""}>{roleName(m.after)}</b>
              </div>
            </div>
          ))}
        </div>
      )}
      {c.threads?.map((title) => (
        <p key={title}>
          {t("Создать тред")} · <bdi>{title}</bdi>
        </p>
      ))}
      {c.text && (
        <blockquote className="whitespace-pre-wrap rounded-lg bg-background p-3" dir="auto">
          {c.text}
        </blockquote>
      )}
      {["archive_space", "archive_thread"].includes(c.op) && <p className="font-medium text-amber-600">{t("Архивация затронет всех участников")}</p>}
      <details>
        <summary className="cursor-pointer text-xs text-muted-foreground">{t("Параметры вызова")}</summary>
        {details}
      </details>
    </section>
  );
}
