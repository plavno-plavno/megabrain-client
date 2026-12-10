"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Download, ExternalLink, FileImage, FileSpreadsheet, FileText, Inbox, Paperclip, Presentation, RotateCw, Sparkles, Trash2, Upload, X } from "lucide-react";
import { api, type SpaceFileView } from "@/lib/api";
import { useI18n, useT } from "@/lib/i18n";
import { cn, fileName } from "@/lib/utils";
import { displaySpaceMemberName, type SpaceMemberView, type SpaceRole } from "../../src/shared/spaces";
import type { AttachmentEvent } from "../../src/shared/ui";
import { Button } from "@/components/ui/button";
import { SpiralMark } from "@/components/ui/spring-logo";
import { FilePreviewPane, isTextPreviewablePath } from "@/components/markdown-preview";
import { Page } from "@/components/page";

/** Имя файла из пути пространства. */
export { fileName };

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
  forbidden: "нет прав на загрузку файлов",
  invalid_args: "неподдерживаемый файл",
  internal: "не удалось загрузить",
  timeout: "превышено время ожидания",
};

/** Проверяет, содержит ли событие перетаскивания файлы (включая X11 `text/uri-list` и портал GNOME/GTK). */
export function hasDraggedFiles(dt: DataTransfer | null | undefined): boolean {
  if (!dt) return false;
  const types = Array.from(dt.types ?? []);
  if (
    types.includes("Files") ||
    types.includes("text/uri-list") ||
    types.includes("application/vnd.portal.filetransfer") ||
    types.includes("application/vnd.portal.files")
  ) {
    return true;
  }
  return Array.from(dt.items ?? []).some((item) => item.kind === "file");
}

/** Извлекает файлы из DataTransfer (перетаскивание и буфер обмена: `.files` или `.items`). */
export function extractTransferFiles(dt: DataTransfer | null | undefined): File[] {
  if (!dt) return [];
  const direct = Array.from(dt.files ?? []);
  if (direct.length > 0) return direct;
  const fromItems: File[] = [];
  for (const item of Array.from(dt.items ?? [])) {
    if (item.kind !== "file") continue;
    const f = item.getAsFile();
    if (f) fromItems.push(f);
  }
  return fromItems;
}

/** Перетаскивание и вставка файлов для всей области чата с защитой от мигания на вложенных узлах. */
export function useFileDrop({
  enabled,
  target,
  onError,
  t,
}: {
  enabled: boolean;
  target?: { spaceId?: string; streamKey?: string };
  onError: (message: string | null) => void;
  t: ReturnType<typeof useT>;
}) {
  const [dragging, setDragging] = useState(false);
  const dragDepthRef = useRef(0);

  useEffect(() => {
    if (!enabled) {
      dragDepthRef.current = 0;
      setDragging(false);
    }
  }, [enabled]);

  const targetSpaceId = target?.spaceId;
  const targetStreamKey = target?.streamKey;
  const attachDroppedFiles = useCallback(
    async (files: readonly File[]) => {
      if (!enabled || files.length === 0) return;
      onError(null);
      try {
        const dropTarget = targetSpaceId || targetStreamKey ? { ...(targetSpaceId ? { spaceId: targetSpaceId } : {}), ...(targetStreamKey ? { streamKey: targetStreamKey } : {}) } : undefined;
        const ids = await api()?.attachDropped(Array.from(files), dropTarget);
        if (ids && ids.length === 0) {
          onError(t("Не удалось приложить файл. Выберите его через кнопку скрепки."));
        }
      } catch {
        onError(t("Не удалось приложить файл. Выберите его через кнопку скрепки."));
      }
    },
    [enabled, onError, t, targetSpaceId, targetStreamKey],
  );

  const dropHandlers = {
    onDragEnter: (e: React.DragEvent) => {
      if (!enabled || !hasDraggedFiles(e.dataTransfer)) return;
      e.preventDefault();
      dragDepthRef.current += 1;
      setDragging(true);
    },
    onDragOver: (e: React.DragEvent) => {
      if (!enabled || !hasDraggedFiles(e.dataTransfer)) return;
      e.preventDefault();
      try {
        e.dataTransfer.dropEffect = "copy";
      } catch {
        // Игнорируем ограничения синтетического DataTransfer в тестах.
      }
      setDragging(true);
    },
    onDragLeave: (e: React.DragEvent) => {
      if (!dragging && dragDepthRef.current === 0) return;
      if (!hasDraggedFiles(e.dataTransfer) && !dragging) return;
      dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
      if (dragDepthRef.current === 0) setDragging(false);
    },
    onDrop: (e: React.DragEvent) => {
      e.preventDefault();
      dragDepthRef.current = 0;
      setDragging(false);
      if (!enabled) return;
      const list = extractTransferFiles(e.dataTransfer);
      if (list.length > 0) void attachDroppedFiles(list);
      else if (hasDraggedFiles(e.dataTransfer)) onError(t("Не удалось приложить файл. Выберите его через кнопку скрепки."));
    },
  };

  const resetDragging = useCallback(() => {
    dragDepthRef.current = 0;
    setDragging(false);
  }, []);

  return { dragging, dropHandlers, attachDroppedFiles, resetDragging };
}

/** Открыть или сохранить файл пространства; ошибка — в `onError`. */
export function useSpaceFileActions(onError: (message: string) => void, spaceId?: string) {
  const t = useT();
  const report = useCallback(
    (r: { ok: boolean; error?: { code: string } } | undefined) => {
      if (r && !r.ok) onError(r.error?.code === "unsupported" ? t("Этот тип файла можно только сохранить.") : t("Не удалось получить файл."));
    },
    [onError, t],
  );
  return {
    open: (path: string) => void api()?.openSpaceFile(path, spaceId).then(report),
    save: (path: string) => void api()?.saveSpaceFile(path, spaceId).then(report),
  };
}

/** Вложение в поле ввода: имя, размер, состояние загрузки, удаление. */
export function AttachmentChip({ a, onRemove }: { a: AttachmentEvent; onRemove: () => void }) {
  const t = useT();
  return (
    <span
      className={cn(
        "anim-rise inline-flex items-center gap-2 rounded-full border px-3 py-1 text-xs",
        a.state === "failed" ? "max-w-full border-red-500/30 bg-red-500/10 text-red-200" : "max-w-64 border-input bg-secondary text-foreground/85",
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

/** Значок по типу файла. */
function fileIcon(f: SpaceFileView): typeof FileText {
  if (f.author.agent) return Sparkles;
  if (/spreadsheet|excel|csv/.test(f.mediaType) || /\.(xlsx?|csv)$/i.test(f.path)) return FileSpreadsheet;
  if (f.mediaType.startsWith("image/")) return FileImage;
  if (/presentation|powerpoint/.test(f.mediaType) || /\.pptx?$/i.test(f.path)) return Presentation;
  return FileText;
}

const SECTIONS: readonly { prefix: "inbox/" | "docs/" | "artifacts/"; label: string; icon: typeof Inbox }[] = [
  { prefix: "inbox/", label: "Входящие", icon: Inbox },
  { prefix: "artifacts/", label: "Результаты агентов", icon: Sparkles },
  { prefix: "docs/", label: "Документы", icon: FileText },
];

/** Экран «Файлы»: личное или совместное пространство на платформе — входящие, результаты агентов, документы. */
export function SpaceFilesPage({
  online,
  spaceId,
  spaceRole,
  members,
}: {
  online: boolean;
  spaceId?: string;
  spaceRole?: SpaceRole;
  members?: readonly SpaceMemberView[];
}) {
  const { t, locale } = useI18n();
  const [section, setSection] = useState<(typeof SECTIONS)[number]["prefix"]>("inbox/");
  const [files, setFiles] = useState<SpaceFileView[] | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const actions = useSpaceFileActions(setMsg, spaceId);
  const canWrite = !spaceId || spaceRole === "owner" || spaceRole === "editor";
  const { dropHandlers } = useFileDrop({
    enabled: canWrite && online,
    target: spaceId ? { spaceId } : undefined,
    onError: setMsg,
    t,
  });
  /** Файл, удаление которого ждёт подтверждения в его строке, и файл, который удаляется сейчас. */
  const [confirming, setConfirming] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [previewPath, setPreviewPath] = useState<string | null>(null);
  const remove = (path: string) => {
    if (!canWrite) return;
    setDeleting(path);
    setMsg(null);
    void api()
      ?.deleteSpaceFile(path, spaceId)
      .then((r) => {
        setDeleting(null);
        setConfirming(null);
        if (r.ok) setFiles((prev) => prev?.filter((x) => x.path !== path) ?? prev);
        else setMsg(t("Не удалось удалить файл."));
      });
  };
  const load = useCallback(() => {
    setFiles(null);
    setMsg(null);
    void api()
      ?.listSpace(section, spaceId)
      .then((r) => {
        if (r.ok) setFiles(r.value);
        else {
          setFiles([]);
          setMsg(t("Не удалось получить список файлов."));
        }
      });
  }, [section, spaceId, t]);
  useEffect(() => {
    if (online) load();
  }, [load, online]);
  // Загруженный через «Загрузить» файл появляется в списке входящих нужного пространства.
  useEffect(
    () =>
      api()?.onEvent((e) => {
        if (e.kind === "attachment" && e.state === "ready" && section === "inbox/" && (spaceId ? e.spaceId === spaceId : !e.spaceId)) {
          load();
        }
      }),
    [load, section, spaceId],
  );
  useEffect(() => {
    setConfirming(null);
    setPreviewPath(null);
  }, [section, spaceId]);

  return (
    <div className="flex h-full min-h-0" data-testid="space-files-split">
      <div className="min-h-0 min-w-0 flex-1">
        <Page
          testId="space-files"
          title={spaceId ? t("Файлы и ресурсы") : t("Файлы")}
          lead={
            spaceId
              ? t("Общие документы, загруженные участниками файлы и результаты работы агентов этого пространства.")
              : t("Ваше пространство на платформе: загруженные файлы и результаты работы агентов.")
          }
        >
      <div className="space-y-4" {...dropHandlers}>
      <div className="flex items-center gap-2">
        <div role="tablist" className="flex min-w-0 flex-1 flex-wrap gap-1">
          {SECTIONS.map(({ prefix, label, icon: Icon }) => (
            <button
              key={prefix}
              type="button"
              role="tab"
              onClick={() => setSection(prefix)}
              data-testid={`space-section-${prefix.slice(0, -1)}`}
              aria-pressed={section === prefix}
              aria-selected={section === prefix}
              className={cn(
                "inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-sm whitespace-nowrap transition-colors duration-500",
                section === prefix ? "bg-white text-black" : "text-foreground/70 hover:bg-accent hover:text-foreground",
              )}
            >
              <Icon className="h-3.5 w-3.5" /> {t(label)}
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={load}
          disabled={!online}
          data-testid="space-refresh"
          title={t("Обновить")}
          aria-label={t("Обновить")}
          className="shrink-0 rounded-full p-2 text-muted-foreground transition-[background-color,color,transform] duration-500 hover:rotate-180 hover:bg-white hover:text-black disabled:pointer-events-none disabled:opacity-40"
        >
          <RotateCw className="h-4 w-4" />
        </button>
      </div>
      {!online ? <p className="text-sm text-muted-foreground">{t("Нет связи с сервером: файлы недоступны.")}</p> : null}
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
        {files?.map((f) => {
          const Icon = fileIcon(f);
          return (
            <li key={f.path} className="row-hover flex items-center gap-2 border-b border-border pe-3 last:border-b-0" data-testid="space-file">
              <button
                type="button"
                onClick={() => (isTextPreviewablePath(f.path) ? setPreviewPath(f.path) : actions.open(f.path))}
                data-testid="space-open"
                title={t("Открыть")}
                className="flex min-w-0 flex-1 items-center gap-4 py-3 ps-5 text-start"
              >
                <span className={cn("row-thumb grid h-9 w-9 shrink-0 place-items-center rounded-full", f.author.agent ? "bg-brand/20" : "bg-accent")}>
                  <Icon className={cn("h-4 w-4", f.author.agent ? "text-brand" : "text-muted-foreground")} />
                </span>
                <span className="row-title min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium" title={f.path}>
                    {fileName(f.path)}
                  </span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {formatSize(f.size, t)} · {new Date(f.createdAt).toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" })}
                    {spaceId && f.author.user ? (
                      <span data-testid="file-author-user"> · {displaySpaceMemberName(members, f.author.user, f.author.user)}</span>
                    ) : null}
                    {f.author.agent ? <span data-testid="file-author-agent"> · {t("агент {agent}", { agent: f.author.agent })}</span> : null}
                  </span>
                </span>
              </button>
              {canWrite && confirming === f.path ? (
                <span className="anim-rise flex shrink-0 items-center gap-2" data-testid="space-delete-confirm">
                  <span className="text-xs text-muted-foreground">{t("Удалить файл?")}</span>
                  <Button variant="destructive" onClick={() => remove(f.path)} disabled={deleting !== null} data-testid="space-delete-yes">
                    {deleting === f.path ? <SpiralMark spin className="h-3.5 w-3.5" /> : t("Удалить")}
                  </Button>
                  <Button variant="ghost" onClick={() => setConfirming(null)} disabled={deleting !== null} data-testid="space-delete-no">
                    {t("Отмена")}
                  </Button>
                </span>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => actions.save(f.path)}
                    data-testid="space-save"
                    title={t("Сохранить")}
                    aria-label={t("Сохранить")}
                    className="shrink-0 rounded-full p-2 text-muted-foreground transition-[background-color,color] duration-500 hover:bg-white hover:text-black"
                  >
                    <Download className="h-4 w-4" />
                  </button>
                  {canWrite ? (
                    <button
                      type="button"
                      onClick={() => setConfirming(f.path)}
                      disabled={!online}
                      data-testid="space-delete"
                      title={t("Удалить")}
                      aria-label={t("Удалить")}
                      className="shrink-0 rounded-full p-2 text-muted-foreground transition-[background-color,color] duration-500 hover:bg-red-500 hover:text-white disabled:pointer-events-none disabled:opacity-40"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  ) : null}
                </>
              )}
            </li>
          );
        })}
      </ul>
      {msg ? (
        <p className="text-sm text-red-300" data-testid="space-msg">
          {msg}
        </p>
      ) : null}
      {canWrite ? (
        <Button onClick={() => void api()?.attachFiles(spaceId ? { spaceId } : undefined)} disabled={!online} data-testid="space-upload">
          <Upload className="h-4 w-4" /> {t("Загрузить")}
        </Button>
      ) : null}
      </div>
        </Page>
      </div>
      {previewPath ? (
        <FilePreviewPane
          path={previewPath}
          spaceId={spaceId}
          canEdit={canWrite}
          onClose={() => setPreviewPath(null)}
          onOpenExternal={() => actions.open(previewPath)}
          onSave={() => actions.save(previewPath)}
          onSaved={load}
        />
      ) : null}
    </div>
  );
}
