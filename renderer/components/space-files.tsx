"use client";

import { useCallback, useEffect, useState } from "react";
import { Download, ExternalLink, FileText, Inbox, Paperclip, RotateCw, Sparkles, Upload, X } from "lucide-react";
import { api, type SpaceFileView } from "@/lib/api";
import { useI18n, useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { AttachmentEvent } from "../../src/shared/ui";
import { Button } from "@/components/ui/button";
import { SpiralMark } from "@/components/ui/spring-logo";
import { Page } from "@/components/page";

/** Имя файла из пути пространства. */
export const fileName = (path: string): string => path.split("/").filter(Boolean).pop() ?? path;

/** Размер в КБ/МБ для подписи. */
export function formatSize(bytes: number, t: ReturnType<typeof useT>): string {
  if (bytes < 1024) return t("{n} Б", { n: bytes });
  if (bytes < 1024 * 1024) return t("{n} КБ", { n: Math.round(bytes / 1024) });
  return t("{n} МБ", { n: (bytes / 1024 / 1024).toFixed(1) });
}

/** Ошибки загрузки — понятным текстом. */
const UPLOAD_ERRORS: Record<string, string> = {
  denied_by_policy: "тип файла запрещён политикой устройства",
  too_large: "файл слишком большой",
  conflict: "не хватает места в пространстве",
  offline: "нет связи",
  unavailable: "хранилище недоступно",
  not_found: "файл не найден",
  outside_roots: "файл в закрытом расположении",
};

/** Открыть или сохранить файл пространства; ошибка — в `onError`. */
export function useSpaceFileActions(onError: (message: string) => void) {
  const t = useT();
  const report = useCallback(
    (r: { ok: boolean; error?: { code: string } } | undefined) => {
      if (r && !r.ok) onError(r.error?.code === "unsupported" ? t("Этот тип файла можно только сохранить.") : t("Не удалось получить файл."));
    },
    [onError, t],
  );
  return {
    open: (path: string) => void api()?.openSpaceFile(path).then(report),
    save: (path: string) => void api()?.saveSpaceFile(path).then(report),
  };
}

/** Вложение в поле ввода: имя, размер, состояние загрузки, удаление. */
export function AttachmentChip({ a, onRemove }: { a: AttachmentEvent; onRemove: () => void }) {
  const t = useT();
  return (
    <span
      className={cn(
        "anim-rise inline-flex max-w-64 items-center gap-2 rounded-full border px-3 py-1 text-xs",
        a.state === "failed" ? "border-red-500/30 bg-red-500/10 text-red-200" : "border-input bg-secondary text-foreground/85",
      )}
      data-testid="attachment"
      data-state={a.state}
      title={a.state === "failed" ? t(UPLOAD_ERRORS[a.error ?? ""] ?? "не удалось загрузить") : a.name}
    >
      {a.state === "uploading" ? <SpiralMark spin className="h-3 w-3" /> : <Paperclip className="h-3 w-3 shrink-0" />}
      <span className="truncate">{a.name}</span>
      <span className="shrink-0 text-muted-foreground">{a.state === "failed" ? t(UPLOAD_ERRORS[a.error ?? ""] ?? "ошибка") : formatSize(a.size, t)}</span>
      <button type="button" onClick={onRemove} aria-label={t("Убрать вложение")} className="rounded-full p-0.5 hover:bg-white hover:text-black" data-testid="attachment-remove">
        <X className="h-3 w-3" />
      </button>
    </span>
  );
}

/** Файлы, приложенные к отправленной реплике. */
export function SentAttachments({ paths, onOpen }: { paths: readonly string[]; onOpen: (path: string) => void }) {
  return (
    <div className="mt-2 flex flex-wrap gap-1.5">
      {paths.map((p) => (
        <button
          key={p}
          type="button"
          onClick={() => onOpen(p)}
          className="inline-flex max-w-full items-center gap-1.5 rounded-full bg-black/25 px-2.5 py-1 text-xs text-foreground/85 hover:bg-white hover:text-black"
          data-testid="sent-attachment"
          title={p}
        >
          <Paperclip className="h-3 w-3 shrink-0" />
          <span className="truncate">{fileName(p)}</span>
        </button>
      ))}
    </div>
  );
}

/** Карточка артефакта, который сохранил агент. */
export function ArtifactCard({ title, path, onOpen, onSave }: { title: string; path: string; onOpen: () => void; onSave: () => void }) {
  const t = useT();
  return (
    <div className="anim-rise row-hover ms-10 flex items-center gap-3 rounded-2xl border border-border bg-card px-4 py-3 text-sm" data-testid="artifact">
      <span className="row-thumb grid h-9 w-9 shrink-0 place-items-center rounded-full bg-brand/20">
        <Sparkles className="h-4 w-4 text-brand" />
      </span>
      <div className="row-title min-w-0 flex-1">
        <p className="truncate font-medium">{title}</p>
        <p className="truncate text-xs text-muted-foreground" title={path}>
          {fileName(path)}
        </p>
      </div>
      <Button variant="outline" onClick={onOpen} data-testid="artifact-open">
        <ExternalLink className="h-3.5 w-3.5" /> {t("Открыть")}
      </Button>
      <Button variant="outline" onClick={onSave} data-testid="artifact-save">
        <Download className="h-3.5 w-3.5" /> {t("Сохранить")}
      </Button>
    </div>
  );
}

const SECTIONS: readonly { prefix: "inbox/" | "docs/" | "artifacts/"; label: string; icon: typeof Inbox }[] = [
  { prefix: "inbox/", label: "Входящие", icon: Inbox },
  { prefix: "artifacts/", label: "Результаты агентов", icon: Sparkles },
  { prefix: "docs/", label: "Документы", icon: FileText },
];

/** Экран «Файлы»: пространство пользователя на платформе — входящие, результаты агентов, документы. */
export function SpaceFilesPage({ online }: { online: boolean }) {
  const { t, locale } = useI18n();
  const [section, setSection] = useState<(typeof SECTIONS)[number]["prefix"]>("inbox/");
  const [files, setFiles] = useState<SpaceFileView[] | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const actions = useSpaceFileActions(setMsg);
  const load = useCallback(() => {
    setFiles(null);
    setMsg(null);
    void api()
      ?.listSpace(section)
      .then((r) => {
        if (r.ok) setFiles(r.value);
        else {
          setFiles([]);
          setMsg(t("Не удалось получить список файлов."));
        }
      });
  }, [section, t]);
  useEffect(() => {
    if (online) load();
  }, [load, online]);
  // Загруженный через «Загрузить» файл появляется в списке входящих.
  useEffect(
    () =>
      api()?.onEvent((e) => {
        if (e.kind === "attachment" && e.state === "ready" && section === "inbox/") load();
      }),
    [load, section],
  );

  return (
    <Page testId="space-files" title={t("Файлы")} lead={t("Ваше пространство на платформе: загруженные файлы и результаты работы агентов.")}>
      <div className="flex flex-wrap items-center gap-2">
        {SECTIONS.map(({ prefix, label, icon: Icon }) => (
          <button
            key={prefix}
            type="button"
            onClick={() => setSection(prefix)}
            data-testid={`space-section-${prefix.slice(0, -1)}`}
            aria-pressed={section === prefix}
            className={cn(
              "inline-flex h-9 items-center gap-2 rounded-full border px-4 text-sm transition-colors duration-500",
              section === prefix ? "border-white bg-white text-black" : "border-input text-foreground/70 hover:text-foreground",
            )}
          >
            <Icon className="h-4 w-4" /> {t(label)}
          </button>
        ))}
        <span className="ms-auto flex gap-2">
          <Button variant="outline" onClick={load} disabled={!online} data-testid="space-refresh" aria-label={t("Обновить")}>
            <RotateCw className="h-3.5 w-3.5" />
          </Button>
          <Button onClick={() => void api()?.attachFiles()} disabled={!online} data-testid="space-upload">
            <Upload className="h-4 w-4" /> {t("Загрузить")}
          </Button>
        </span>
      </div>
      {!online ? <p className="text-sm text-muted-foreground">{t("Нет связи с сервером: файлы недоступны.")}</p> : null}
      {msg ? (
        <p className="text-sm text-red-300" data-testid="space-msg">
          {msg}
        </p>
      ) : null}
      <ul className="overflow-hidden rounded-2xl border border-border bg-card">
        {files === null && online ? (
          <li className="flex justify-center px-5 py-6">
            <SpiralMark spin className="h-5 w-5" />
          </li>
        ) : null}
        {files?.length === 0 ? (
          <li className="px-5 py-6 text-center text-sm text-muted-foreground" data-testid="space-empty">
            {t("Здесь пока пусто.")}
          </li>
        ) : null}
        {files?.map((f) => (
          <li key={f.path} className="row-hover flex items-center gap-4 border-b border-border px-5 py-3 last:border-b-0" data-testid="space-file">
            <span className="row-thumb grid h-9 w-9 shrink-0 place-items-center rounded-full bg-accent">
              <FileText className="h-4 w-4 text-muted-foreground" />
            </span>
            <div className="row-title min-w-0 flex-1">
              <p className="truncate text-sm font-medium" title={f.path}>
                {fileName(f.path)}
              </p>
              <p className="truncate text-xs text-muted-foreground">
                {formatSize(f.size, t)} · {new Date(f.createdAt).toLocaleString(locale)}
                {f.author.agent ? ` · ${t("агент {agent}", { agent: f.author.agent })}` : ""}
              </p>
            </div>
            <Button variant="outline" onClick={() => actions.open(f.path)} data-testid="space-open">
              <ExternalLink className="h-3.5 w-3.5" /> {t("Открыть")}
            </Button>
            <Button variant="outline" onClick={() => actions.save(f.path)} data-testid="space-save">
              <Download className="h-3.5 w-3.5" /> {t("Сохранить")}
            </Button>
          </li>
        ))}
      </ul>
    </Page>
  );
}
