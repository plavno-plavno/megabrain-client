"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  Clock,
  Columns2,
  Download,
  FileBarChart2,
  FilePlus2,
  FileText,
  GitBranch,
  Globe,
  Inbox,
  LayoutDashboard,
  Paperclip,
  Presentation,
  RotateCw,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { api, type ArtifactDocMeta, type ArtifactDocVisualStatus, type ArtifactPageMeta, type ArtifactPageStatus, type DocTemplateId, type SpaceFileView } from "@/lib/api";
import { useI18n, useT } from "@/lib/i18n";
import { cn, fileName, isDocxPath, isHtmlPath } from "@/lib/utils";
import { DOC_VISUAL_STATUS_LABELS } from "../../src/shared/docx";
import { PAGE_STATUS_LABELS, pageKindLabel } from "../../src/shared/page-agent";
import { displaySpaceMemberName, resolveSpaceMember, type SpaceMemberView, type SpaceRole } from "../../src/shared/spaces";
import type { AttachmentEvent } from "../../src/shared/ui";
import { Button } from "@/components/ui/button";
import { SpiralMark } from "@/components/ui/spring-logo";
import type { FileNavigationTarget } from "@/components/historical-context";
import { FilePreviewPane, isTextPreviewablePath } from "@/components/markdown-preview";
import { FileIcon } from "@/components/file-icon";
import { Page } from "@/components/page";
import { UserAvatar } from "@/components/user-avatar";

/** Extracts file name from a workspace path. */
export { fileName };

/** Formats file size in KB/MB for display. */
export function formatSize(bytes: number, t: ReturnType<typeof useT>): string {
  if (bytes < 1024) return t("{n} Б", { n: bytes });
  if (bytes < 1024 * 1024) return t("{n} КБ", { n: Math.round(bytes / 1024) });
  return t("{n} МБ", { n: (bytes / 1024 / 1024).toFixed(1) });
}

/** Maps upload errors to human-readable messages. */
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

/** Checks whether a drag event contains files (including X11 `text/uri-list` and GNOME/GTK portal). */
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

/** Extracts files from DataTransfer (drag-and-drop and clipboard: `.files` or `.items`). */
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

/** Drag-and-drop and paste file handling for the entire chat area, preventing flicker across nested nodes. */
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
        // Ignore synthetic DataTransfer limitations in tests.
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

/** Open or save a workspace file; errors are passed to `onError`. */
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

/** Input box attachment pill: name, size, upload state, removal. */
export function AttachmentChip({ a, onRemove }: { a: AttachmentEvent; onRemove: () => void }) {
  const t = useT();
  return (
    <span
      className={cn(
        "anim-rise inline-flex items-center gap-2 rounded-full border px-3 py-1 text-xs",
        a.state === "failed" ? "max-w-full border-red-500/30 bg-red-500/10 text-danger" : "max-w-64 border-input bg-secondary text-foreground/85",
      )}
      data-testid="attachment"
      data-state={a.state}
      title={a.state === "failed" ? t(UPLOAD_ERRORS[a.error ?? ""] ?? "не удалось загрузить") : a.name}
    >
      {a.state === "uploading" ? <SpiralMark spin className="h-3 w-3" /> : <Paperclip className="h-3 w-3 shrink-0" />}
      <span className="truncate">{a.name}</span>
      <span className="shrink-0 text-muted-foreground">{a.state === "failed" ? t(UPLOAD_ERRORS[a.error ?? ""] ?? "ошибка") : formatSize(a.size, t)}</span>
      <button type="button" onClick={onRemove} aria-label={t("Убрать вложение")} className="rounded-full p-0.5 hover:bg-primary hover:text-primary-foreground" data-testid="attachment-remove">
        <X className="h-3 w-3" />
      </button>
    </span>
  );
}

/** Files attached to a sent message. */
export function SentAttachments({ paths, onOpen }: { paths: readonly string[]; onOpen: (path: string) => void }) {
  return (
    <div className="mt-2 flex flex-wrap gap-1.5">
      {paths.map((p) => (
        <button
          key={p}
          type="button"
          onClick={() => onOpen(p)}
          className="inline-flex max-w-full items-center gap-1.5 rounded-full bg-foreground/[0.08] px-2.5 py-1 text-xs text-foreground/85 hover:bg-primary hover:text-primary-foreground"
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

function pageKindIcon(kind: string | undefined): typeof Sparkles {
  switch (kind?.toLowerCase()) {
    case "presentation":
      return Presentation;
    case "dashboard":
      return LayoutDashboard;
    case "diagram":
      return GitBranch;
    case "report":
      return FileBarChart2;
    case "comparison":
    case "comparison-matrix":
      return Columns2;
    case "timeline":
      return Clock;
    default:
      return Globe;
  }
}

function pageStatusClass(status: ArtifactPageStatus): string {
  switch (status) {
    case "passed":
      return "border-emerald-500/30 bg-emerald-500/10 text-success";
    case "passed_with_warnings":
      return "border-amber-500/30 bg-amber-500/10 text-warning";
    case "best_effort":
      return "border-orange-500/30 bg-orange-500/10 text-caution";
  }
}

function docStatusClass(status: ArtifactDocVisualStatus): string {
  switch (status) {
    case "passed":
      return "border-emerald-500/30 bg-emerald-500/10 text-success";
    case "warnings":
      return "border-amber-500/30 bg-amber-500/10 text-warning";
    case "skipped":
      return "border-border bg-muted/50 text-muted-foreground";
  }
}

/** Card for an artifact saved by the agent (supports extended HTML page and Word document metadata). */
export function ArtifactCard({
  title,
  path,
  mediaType,
  page,
  doc,
  onOpen,
  onSave,
}: {
  title: string;
  path: string;
  mediaType?: string;
  page?: ArtifactPageMeta;
  doc?: ArtifactDocMeta;
  onOpen: () => void;
  onSave: () => void;
}) {
  const t = useT();
  const PageIcon = pageKindIcon(page?.kind);
  return (
    <div className="artifact-card chat-card anim-rise row-hover relative ms-10 flex items-center gap-3 rounded-2xl border border-border bg-card px-4 py-3 text-sm">
      <button
        type="button"
        className="artifact-preview static flex min-w-0 flex-1 cursor-pointer items-center gap-3 text-start outline-none after:absolute after:inset-0 after:rounded-2xl focus-visible:after:ring-2 focus-visible:after:ring-ring"
        data-testid="artifact"
        data-page-kind={page?.kind ?? ""}
        data-page-status={page?.status ?? ""}
        data-doc-fidelity={doc?.fidelity ?? ""}
        data-doc-visual-status={doc?.visualStatus ?? ""}
        onClick={onOpen}
        title={path}
      >
        <FileIcon path={path} mediaType={mediaType} />
        <span className="row-title min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-1.5">
            <span className="truncate font-medium">{title}</span>
            {page ? (
              <>
                <span data-testid="artifact-page-kind" className="inline-flex items-center gap-1 rounded-full bg-accent px-2 py-0.5 text-[11px] text-accent-foreground">
                  <PageIcon className="size-3 shrink-0" />
                  {t(pageKindLabel(page.kind))}
                </span>
                <span
                  data-testid="artifact-page-status"
                  data-status={page.status}
                  className={cn("inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium", pageStatusClass(page.status))}
                >
                  <ShieldCheck className="size-3 shrink-0" />
                  {t(PAGE_STATUS_LABELS[page.status])}
                </span>
              </>
            ) : null}
            {doc ? (
              <>
                <span
                  data-testid="artifact-doc-meta"
                  className="inline-flex items-center gap-1 rounded-full bg-blue-500/10 px-2 py-0.5 text-[11px] font-medium text-blue-700 dark:text-blue-300"
                >
                  <FileText className="size-3 shrink-0" />
                  {doc.pageCount !== undefined
                    ? t("Word · {pages} стр. · {words} слов", { pages: doc.pageCount, words: doc.wordCount })
                    : t("Word · {words} слов", { words: doc.wordCount })}
                </span>
                {doc.visualStatus ? (
                  <span
                    data-testid="artifact-doc-status"
                    data-status={doc.visualStatus}
                    className={cn("inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium", docStatusClass(doc.visualStatus))}
                  >
                    <ShieldCheck className="size-3 shrink-0" />
                    {t(DOC_VISUAL_STATUS_LABELS[doc.visualStatus])}
                  </span>
                ) : null}
              </>
            ) : null}
          </span>
          <span className="block truncate text-xs text-muted-foreground">{fileName(path)}</span>
        </span>
      </button>
      <Button variant="outline" className="artifact-save relative z-10" onClick={onSave} data-testid="artifact-save">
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

/** Files screen: personal or shared platform workspace — inbox, agent outputs, and documents. */
export function SpaceFilesPage({
  online,
  spaceId,
  spaceRole,
  members,
  targetFile,
  onReviseWithAgent,
}: {
  online: boolean;
  spaceId?: string;
  spaceRole?: SpaceRole;
  members?: readonly SpaceMemberView[];
  targetFile?: FileNavigationTarget | null;
  onReviseWithAgent?: (docPath: string) => void;
}) {
  const { t, locale } = useI18n();
  const [section, setSection] = useState<(typeof SECTIONS)[number]["prefix"]>(() => targetFile?.section ?? "inbox/");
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
  /** File awaiting inline deletion confirmation, and file currently being deleted. */
  const [confirming, setConfirming] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [previewTarget, setPreviewTarget] = useState<{ path: string; reportPath?: string; searchQuery?: string } | null>(null);
  const [newDocxOpen, setNewDocxOpen] = useState(false);
  const [newDocxName, setNewDocxName] = useState("");
  const [newDocxTemplate, setNewDocxTemplate] = useState<DocTemplateId>("blank");
  const [creatingDocx, setCreatingDocx] = useState(false);
  const lastHandledFileNonceRef = useRef<number | null>(null);
  const suppressNextSectionResetRef = useRef(false);
  const prevSpaceIdRef = useRef(spaceId);
  const prevSectionRef = useRef(section);
  const findPairedReportPath = useCallback(
    (htmlPath: string): string | undefined => {
      if (!isHtmlPath(htmlPath) || !files) return undefined;
      const candidate = htmlPath.replace(/\.html?$/i, ".report.json");
      return files.some((x) => x.path === candidate) ? candidate : undefined;
    },
    [files],
  );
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
  // File uploaded via "Upload" appears in the inbox list of the target workspace.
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
    const spaceChanged = prevSpaceIdRef.current !== spaceId;
    const sectionChanged = prevSectionRef.current !== section;
    prevSpaceIdRef.current = spaceId;
    prevSectionRef.current = section;
    if (!spaceChanged && !sectionChanged) return;
    setConfirming(null);
    if (suppressNextSectionResetRef.current && !spaceChanged) {
      suppressNextSectionResetRef.current = false;
      return;
    }
    setPreviewTarget(null);
  }, [section, spaceId]);

  useEffect(() => {
    if (!targetFile || lastHandledFileNonceRef.current === targetFile.nonce) return;
    lastHandledFileNonceRef.current = targetFile.nonce;
    setConfirming(null);
    if (targetFile.section !== section) {
      suppressNextSectionResetRef.current = true;
      setSection(targetFile.section);
    }
    setPreviewTarget({
      path: targetFile.path,
      ...(targetFile.reportPath ? { reportPath: targetFile.reportPath } : {}),
      ...(targetFile.searchQuery ? { searchQuery: targetFile.searchQuery } : {}),
    });
  }, [section, targetFile]);

  // Enrich HTML preview with paired `.report.json` once the section file listing finishes loading.
  useEffect(() => {
    if (!previewTarget || previewTarget.reportPath || !isHtmlPath(previewTarget.path)) return;
    const paired = findPairedReportPath(previewTarget.path);
    if (paired) {
      setPreviewTarget((curr) => (curr && curr.path === previewTarget.path && !curr.reportPath ? { ...curr, reportPath: paired } : curr));
    }
  }, [findPairedReportPath, previewTarget]);

  const handleCreateDocx = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canWrite || !online || creatingDocx) return;
    const trimmed = newDocxName.trim();
    if (!trimmed) return;
    const createFn = api()?.createDocx;
    if (!createFn) return;
    setCreatingDocx(true);
    setMsg(null);
    try {
      const res = await createFn({
        name: trimmed,
        title: trimmed.replace(/\.docx$/i, "").trim(),
        template: newDocxTemplate,
        ...(spaceId ? { spaceId } : {}),
      });
      if (res.ok) {
        setNewDocxOpen(false);
        setNewDocxName("");
        setNewDocxTemplate("blank");
        load();
        setPreviewTarget({ path: res.value.file.path });
      } else {
        setMsg(res.error.code === "forbidden" ? t("Только просмотр: нет прав на изменение файла.") : t("Не удалось создать документ Word."));
      }
    } catch {
      setMsg(t("Не удалось создать документ Word."));
    } finally {
      setCreatingDocx(false);
    }
  };

  return (
    <div className="flex h-full min-h-0 rtl:flex-row-reverse" data-testid="space-files-split">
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
                section === prefix ? "bg-primary text-primary-foreground" : "text-foreground dark:text-foreground/70 hover:bg-accent hover:text-foreground",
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
          className="shrink-0 rounded-full p-2 text-muted-foreground transition-[background-color,color,transform] duration-500 hover:rotate-180 hover:bg-primary hover:text-primary-foreground disabled:pointer-events-none disabled:opacity-40"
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
          return (
            <li key={f.path} className="row-hover flex items-center gap-2 border-b border-border pe-3 last:border-b-0" data-testid="space-file">
              <button
                type="button"
                onClick={() => {
                  if (isTextPreviewablePath(f.path) || isDocxPath(f.path) || f.path.startsWith("artifacts/")) {
                    const paired = findPairedReportPath(f.path);
                    setPreviewTarget({ path: f.path, ...(paired ? { reportPath: paired } : {}) });
                  } else {
                    actions.open(f.path);
                  }
                }}
                data-testid="space-open"
                title={t("Открыть")}
                className="flex min-w-0 flex-1 items-center gap-4 py-3 ps-5 text-start"
              >
                <FileIcon path={f.path} mediaType={f.mediaType} />
                <span className="row-title min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium" title={f.path}>
                    {fileName(f.path)}
                  </span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {formatSize(f.size, t)} · {new Date(f.createdAt).toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" })}
                    {spaceId && f.author.user ? (
                      (() => {
                        const authorMember = resolveSpaceMember(members, f.author.user);
                        const authorName = displaySpaceMemberName(members, f.author.user, f.author.user);
                        return (
                          <span data-testid="file-author-user" className="inline-flex items-center gap-1 align-middle">
                            <span>·</span>
                            <UserAvatar
                              name={authorName}
                              email={authorMember?.email}
                              avatarUrl={authorMember?.avatarUrl}
                              seed={f.author.user}
                              size="xs"
                            />
                            <span>{authorName}</span>
                          </span>
                        );
                      })()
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
                    className="shrink-0 rounded-full p-2 text-muted-foreground transition-[background-color,color] duration-500 hover:bg-primary hover:text-primary-foreground"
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
                      className="shrink-0 rounded-full p-2 text-muted-foreground transition-[background-color,color] duration-500 hover:bg-red-600 hover:text-white disabled:pointer-events-none disabled:opacity-40"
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
        <p className="text-sm text-danger" data-testid="space-msg">
          {msg}
        </p>
      ) : null}
      {canWrite ? (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <Button onClick={() => void api()?.attachFiles(spaceId ? { spaceId } : undefined)} disabled={!online} data-testid="space-upload">
              <Upload className="h-4 w-4" /> {t("Загрузить")}
            </Button>
            {section === "docs/" ? (
              <Button
                variant="outline"
                onClick={() => {
                  setMsg(null);
                  setNewDocxOpen((v) => !v);
                }}
                disabled={!online}
                data-testid="space-new-docx"
              >
                <FilePlus2 className="h-4 w-4" /> {t("Новый документ Word")}
              </Button>
            ) : null}
          </div>
          {section === "docs/" && newDocxOpen ? (
            <form
              onSubmit={(e) => void handleCreateDocx(e)}
              data-testid="space-new-docx-form"
              className="flex flex-wrap items-center gap-2 rounded-2xl border border-border bg-card p-3 text-xs"
            >
              <input
                type="text"
                value={newDocxName}
                onChange={(e) => setNewDocxName(e.target.value)}
                placeholder={t("Название документа…")}
                aria-label={t("Название документа")}
                data-testid="space-new-docx-name"
                className="h-8 min-w-48 flex-1 rounded-lg border border-input bg-background px-2.5 text-sm outline-none focus:border-foreground/50"
              />
              <select
                value={newDocxTemplate}
                onChange={(e) => setNewDocxTemplate(e.target.value as DocTemplateId)}
                aria-label={t("Шаблон документа")}
                data-testid="space-new-docx-template"
                className="h-8 rounded-lg border border-border bg-background px-2 text-xs"
              >
                <option value="blank">{t("Пустой документ")}</option>
                <option value="memo">{t("Служебная записка")}</option>
                <option value="report">{t("Аналитический отчёт")}</option>
                <option value="meeting_notes">{t("Протокол встречи")}</option>
              </select>
              <Button type="submit" disabled={creatingDocx || !newDocxName.trim() || !online} data-testid="space-new-docx-submit" className="h-8 px-3 text-xs">
                {creatingDocx ? <SpiralMark spin className="h-3.5 w-3.5" /> : t("Создать")}
              </Button>
              <Button
                type="button"
                variant="ghost"
                onClick={() => setNewDocxOpen(false)}
                disabled={creatingDocx}
                data-testid="space-new-docx-cancel"
                className="h-8 px-2.5 text-xs"
              >
                {t("Отмена")}
              </Button>
            </form>
          ) : null}
        </div>
      ) : null}
      </div>
        </Page>
      </div>
      {previewTarget ? (
        <FilePreviewPane
          path={previewTarget.path}
          spaceId={spaceId}
          canEdit={canWrite}
          reportPath={previewTarget.reportPath}
          highlightQuery={previewTarget.searchQuery}
          onClose={() => setPreviewTarget(null)}
          onOpenExternal={() => actions.open(previewTarget.path)}
          onSave={() => actions.save(previewTarget.path)}
          onSaved={load}
          onPathChange={(nextPath) => {
            setPreviewTarget({ path: nextPath });
            load();
          }}
          onReviseWithAgent={canWrite ? onReviseWithAgent : undefined}
        />
      ) : null}
    </div>
  );
}
