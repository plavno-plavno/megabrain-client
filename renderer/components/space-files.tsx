"use client";

import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  Bot,
  CheckCircle2,
  Hash,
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
import {
  api,
  type ArtifactDocMeta,
  type ArtifactDocVisualStatus,
  type ArtifactPageMeta,
  type ArtifactPageStatus,
  type DocTemplateId,
  type IndexStatus,
  type PreviewAnchor,
  type SpaceFileView,
} from "@/lib/api";
import { useT } from "@/lib/i18n";
import { cn, fileName, isDocxPath, isHtmlPath, isImagePath, isPdfPath, isTabularPath, isTextPreviewablePath } from "@/lib/utils";
import { contextIndexKey } from "../../src/shared/context";
import { DOC_VISUAL_STATUS_LABELS } from "../../src/shared/docx";
import { PAGE_STATUS_LABELS, pageKindLabel } from "../../src/shared/page-agent";
import { displaySpaceMemberName, resolveSpaceMember, type SpaceMemberView, type SpaceRole, type ThreadSummary } from "../../src/shared/spaces";
import type { AttachmentEvent } from "../../src/shared/ui";
import { Button } from "@/components/ui/button";
import { SpiralMark } from "@/components/ui/spring-logo";
import type { FileNavigationTarget } from "@/components/historical-context";
import { FileIcon } from "@/components/file-icon";
import { ShareButton, ShareLists } from "./file-sharing";
import { FileCollection } from "./file-collection";
import { Page } from "@/components/page";
import { UserAvatar } from "@/components/user-avatar";

const LazyFilePreviewPane = lazy(() => import("@/components/markdown-preview").then((m) => ({ default: m.FilePreviewPane })));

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
  if (types.includes("Files") || types.includes("text/uri-list") || types.includes("application/vnd.portal.filetransfer") || types.includes("application/vnd.portal.files")) {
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

/** Subtle indexing status indicator for workspace files, artifacts, and attachment pills (zero ML jargon). */
export function IndexStatusBadge({ status, compact = false }: { status?: IndexStatus; compact?: boolean }) {
  const t = useT();
  if (!status) return null;
  if (status === "queued" || status === "indexing") {
    return (
      <span
        data-testid="index-status-badge"
        data-index-status={status}
        className={cn(
          "inline-flex shrink-0 items-center gap-1 rounded-full border border-sky-500/30 bg-sky-500/10 text-info",
          compact ? "px-1.5 py-0 text-[10px]" : "px-2 py-0.5 text-[11px]",
        )}
      >
        <SpiralMark spin className="size-2.5 shrink-0" />
        <span>{t("Индексируется")}</span>
      </span>
    );
  }
  if (status === "ready") {
    return (
      <span
        data-testid="index-status-badge"
        data-index-status="ready"
        className={cn(
          "inline-flex shrink-0 items-center gap-1 rounded-full border border-emerald-500/25 bg-emerald-500/10 text-success",
          compact ? "px-1.5 py-0 text-[10px]" : "px-2 py-0.5 text-[11px]",
        )}
      >
        <CheckCircle2 className="size-2.5 shrink-0" />
        <span>{t("Готово к поиску")}</span>
      </span>
    );
  }
  return (
    <span
      data-testid="index-status-badge"
      data-index-status="failed"
      className={cn(
        "inline-flex shrink-0 items-center gap-1 rounded-full border border-red-500/30 bg-red-500/10 text-danger",
        compact ? "px-1.5 py-0 text-[10px]" : "px-2 py-0.5 text-[11px]",
      )}
    >
      <AlertCircle className="size-2.5 shrink-0" />
      <span>{t("Не удалось проиндексировать")}</span>
    </span>
  );
}

/** Drag-and-drop and paste file handling for the entire chat area, preventing flicker across nested nodes. */
export function useFileDrop({
  enabled,
  target,
  onError,
  t,
}: {
  enabled: boolean;
  target?: { spaceId?: string; streamKey?: string; originThreadId?: string };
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
  const targetOriginThreadId = target?.originThreadId;
  const attachDroppedFiles = useCallback(
    async (files: readonly File[]) => {
      if (!enabled || files.length === 0) return;
      onError(null);
      try {
        const dropTarget =
          targetSpaceId || targetStreamKey || targetOriginThreadId
            ? {
                ...(targetSpaceId ? { spaceId: targetSpaceId } : {}),
                ...(targetStreamKey ? { streamKey: targetStreamKey } : {}),
                ...(targetOriginThreadId ? { originThreadId: targetOriginThreadId } : {}),
              }
            : undefined;
        const ids = await api()?.attachDropped(Array.from(files), dropTarget);
        if (ids && ids.length === 0) {
          onError(t("Не удалось приложить файл. Выберите его через кнопку скрепки."));
        }
      } catch {
        onError(t("Не удалось приложить файл. Выберите его через кнопку скрепки."));
      }
    },
    [enabled, onError, t, targetOriginThreadId, targetSpaceId, targetStreamKey],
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

/** Input box attachment pill: name, size, upload state, indexing status, removal. */
export function AttachmentChip({ a, indexStatus, onRemove }: { a: AttachmentEvent; indexStatus?: IndexStatus; onRemove: () => void }) {
  const t = useT();
  return (
    <span
      className={cn(
        "anim-rise inline-flex items-center gap-2 rounded-full border px-3 py-1 text-xs",
        a.state === "failed" ? "max-w-full border-red-500/30 bg-red-500/10 text-danger" : "max-w-96 border-input bg-secondary text-foreground/85",
      )}
      data-testid="attachment"
      data-state={a.state}
      title={a.state === "failed" ? t(UPLOAD_ERRORS[a.error ?? ""] ?? "не удалось загрузить") : a.name}
    >
      {a.state === "uploading" ? <SpiralMark spin className="h-3 w-3" /> : <Paperclip className="h-3 w-3 shrink-0" />}
      <span className="truncate">{a.name}</span>
      <span className="shrink-0 text-muted-foreground">{a.state === "failed" ? t(UPLOAD_ERRORS[a.error ?? ""] ?? "ошибка") : formatSize(a.size, t)}</span>
      {a.state === "ready" && indexStatus ? <IndexStatusBadge status={indexStatus} compact /> : null}
      <button
        type="button"
        onClick={onRemove}
        aria-label={t("Убрать вложение")}
        className="rounded-full p-0.5 hover:bg-primary hover:text-primary-foreground"
        data-testid="attachment-remove"
      >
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
  spaceId,
  title,
  path,
  mediaType,
  page,
  doc,
  indexStatus,
  onOpen,
  onSave,
}: {
  spaceId?: string;
  title: string;
  path: string;
  mediaType?: string;
  page?: ArtifactPageMeta;
  doc?: ArtifactDocMeta;
  indexStatus?: IndexStatus;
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
            {indexStatus ? <IndexStatusBadge status={indexStatus} /> : null}
          </span>
          <span className="block truncate text-xs text-muted-foreground">{fileName(path)}</span>
        </span>
      </button>
      <ShareButton path={path} spaceId={spaceId}/>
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
  threads,
  targetFile,
  indexStatusByKey,
  onReviseWithAgent,
}: {
  online: boolean;
  spaceId?: string;
  spaceRole?: SpaceRole;
  members?: readonly SpaceMemberView[];
  threads?: readonly ThreadSummary[];
  targetFile?: FileNavigationTarget | null;
  indexStatusByKey?: Readonly<Record<string, IndexStatus>>;
  onReviseWithAgent?: (docPath: string) => void;
}) {
  const t = useT();
  const [shared,setShared]=useState<{name:string;body:React.ReactNode}>();
  const [section, setSection] = useState<(typeof SECTIONS)[number]["prefix"]>(() => targetFile?.section ?? "inbox/");
  const [files, setFiles] = useState<SpaceFileView[] | null>(null);
  const [localIndexStatus, setLocalIndexStatus] = useState<Readonly<Record<string, IndexStatus>>>({});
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
  const [previewTarget, setPreviewTarget] = useState<{
    path: string;
    page?: ArtifactPageMeta;
    reportPath?: string;
    searchQuery?: string;
    anchor?: PreviewAnchor;
  } | null>(null);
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
        if (r.ok) {
          setFiles((prev) => prev?.filter((x) => x.path !== path) ?? prev);
          setPreviewTarget((prev) => (prev?.path === path ? null : prev));
        } else setMsg(t("Не удалось удалить файл."));
      });
  };
  const loadVersion = useRef(0);
  const load = useCallback(() => {
    const version = ++loadVersion.current;
    setFiles(null);
    setMsg(null);
    void api()
      ?.listSpace(section, spaceId)
      .then((r) => {
        if (version !== loadVersion.current) return;
        if (r.ok) setFiles(r.value);
        else {
          setFiles([]);
          setMsg(t("Не удалось получить список файлов."));
        }
      });
  }, [section, spaceId, t]);
  useEffect(() => {
    if (online) load();
    return () => {
      loadVersion.current++;
    };
  }, [load, online]);
  // File uploaded via "Upload" appears in the inbox list of the target workspace; live indexing badges update reactively.
  useEffect(
    () =>
      api()?.onEvent((e) => {
        if (e.kind === "attachment" && e.state === "ready" && section === "inbox/" && (spaceId ? e.spaceId === spaceId : !e.spaceId)) {
          load();
        } else if (e.kind === "context.indexing" && (spaceId ? e.spaceId === spaceId : !e.spaceId)) {
          const key = contextIndexKey(e.path, e.spaceId);
          setLocalIndexStatus((prev) => ({ ...prev, [key]: e.status }));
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
    <div className="preview-split relative flex h-full min-h-0 overflow-clip rtl:flex-row-reverse" data-testid="space-files-split">
      <div className="@container min-h-0 min-w-0 flex-1" {...dropHandlers}>
        <Page
          testId="space-files"
          wide
          title={spaceId ? t("Файлы и ресурсы") : t("Файлы")}
          actions={
            canWrite ? (
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  className="min-h-10 min-w-10 rounded-xl px-2 @md:px-4"
                  aria-label={t("Загрузить")}
                  title={t("Загрузить")}
                  onClick={() => void api()?.attachFiles(spaceId ? { spaceId } : undefined)}
                  disabled={!online}
                  data-atlas="upload" data-testid="space-upload"
                >
                  <Upload className="h-4 w-4" /> <span className="hidden @md:inline">{t("Загрузить")}</span>
                </Button>
                {section === "docs/" ? (
                  <Button
                    className="min-h-10 min-w-10 rounded-xl px-2 @lg:px-4"
                    aria-label={t("Новый документ Word")}
                    title={t("Новый документ Word")}
                    variant="outline"
                    onClick={() => {
                      setMsg(null);
                      setNewDocxOpen((v) => !v);
                    }}
                    disabled={!online}
                    data-testid="space-new-docx"
                  >
                    <FilePlus2 className="h-4 w-4" /> <span className="hidden @lg:inline">{t("Новый документ Word")}</span>
                  </Button>
                ) : null}
              </div>
            ) : undefined
          }
        >
          <div className="space-y-3 @md:space-y-5">
            {!spaceId && <ShareLists preview={value=>{setPreviewTarget(null);setShared(value)}}/>}
            <div className="flex items-center gap-2 border-b border-border">
              <div role="tablist" className="flex min-w-0 flex-1 gap-x-2 @lg:flex-wrap @lg:gap-x-4 @xl:gap-x-6">
                {SECTIONS.map(({ prefix, label, icon: Icon }) => (
                  <button
                    type="button"
                    key={prefix}
                    role="tab"
                    aria-label={t(label)}
                    title={t(label)}
                    onClick={() => setSection(prefix)}
                    data-testid={`space-section-${prefix.slice(0, -1)}`}
                    aria-selected={section === prefix}
                    className={cn(
                      "inline-flex min-h-10 min-w-0 items-center justify-center gap-2 border-b-2 py-2 text-sm font-medium transition-colors",
                      section === prefix ? "border-brand text-brand" : "min-w-9 shrink-0 border-transparent text-muted-foreground hover:text-foreground",
                    )}
                  >
                    <Icon className="size-4 shrink-0" />
                    <span className={section === prefix ? "truncate" : "hidden @lg:inline"}>{t(label)}</span>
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
            {canWrite && section === "docs/" && newDocxOpen ? (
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
                  className="h-8 min-w-0 flex-1 rounded-lg border border-input bg-background px-2.5 text-sm outline-none focus:border-foreground/50"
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
            {!online ? <p className="text-sm text-muted-foreground">{t("Нет связи с сервером: файлы недоступны.")}</p> : null}
            {msg ? (
              <p className="text-sm text-danger" data-testid="space-msg">
                {msg}
              </p>
            ) : null}
            <FileCollection
              files={files}
              key={targetFile?.nonce}
              showStatus={online && !msg}
              canUploadHere={canWrite && section === "inbox/"}
              threads={spaceId ? (threads ?? []) : undefined}
              onFilter={() => setConfirming(null)}
            >
              {(f, time, thread) => {
                const author = spaceId && f.author.user ? resolveSpaceMember(members, f.author.user) : undefined;
                const authorName = spaceId && f.author.user ? displaySpaceMemberName(members, f.author.user, f.author.user) : "";
                const selected = previewTarget?.path === f.path;
                const key = contextIndexKey(f.path, spaceId);
                const fileIndexStatus = localIndexStatus[key] ?? indexStatusByKey?.[key] ?? f.indexStatus;
                return (
                  <li
                    key={f.path}
                    data-testid="space-file"
                    data-file-path={f.path}
                    className={cn(
                      "group flex min-w-0 flex-col rounded-2xl border transition-colors @md:flex-row @md:items-center",
                      selected ? "border-brand bg-brand/5" : "border-border bg-card hover:border-input",
                      confirming === f.path && "flex-wrap",
                    )}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        if (isTextPreviewablePath(f.path) || isDocxPath(f.path) || isPdfPath(f.path) || isImagePath(f.path) || isTabularPath(f.path) || f.path.startsWith("artifacts/")) {
                          setShared(undefined);
                          const paired = findPairedReportPath(f.path);
                          setPreviewTarget({ path: f.path, ...(paired ? { reportPath: paired } : {}) });
                        } else {
                          actions.open(f.path);
                        }
                      }}
                      data-testid="space-open"
                      title={t("Открыть")}
                      aria-pressed={selected}
                      className="grid min-w-0 flex-1 grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-2 rounded-2xl px-3 py-3 text-start @md:gap-x-4 @md:p-4 @2xl:grid-cols-[auto_minmax(0,1fr)_auto]"
                    >
                      <FileIcon path={f.path} mediaType={f.mediaType} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[15px] font-semibold leading-snug" dir="auto" title={f.path}>
                          {fileName(f.path)}
                        </span>
                        <span className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-muted-foreground">
                          {time && (
                            <time dateTime={f.createdAt} className="tabular-nums">
                              {time}
                            </time>
                          )}
                          <span className="whitespace-nowrap">{formatSize(f.size, t)}</span>
                          {authorName && (
                            <span data-testid="file-author-user" className="inline-flex min-w-0 max-w-full items-center gap-1.5">
                              <UserAvatar name={authorName} email={author?.email} avatarUrl={author?.avatarUrl} seed={f.author.user} size="xs" />
                              <span className="truncate">{authorName}</span>
                            </span>
                          )}
                          {f.author.agent && (
                            <span data-testid="file-author-agent" className="inline-flex min-w-0 max-w-full items-center gap-1.5">
                              <Bot className="size-3.5 shrink-0" />
                              <span className="truncate">{t("агент {agent}", { agent: f.author.agent })}</span>
                            </span>
                          )}
                          {fileIndexStatus ? <IndexStatusBadge status={fileIndexStatus} /> : null}
                        </span>
                      </span>
                      {thread && (
                        <span
                          data-testid="file-thread-label"
                          title={thread}
                          className="col-start-2 flex w-fit max-w-full @2xl:col-start-3 @2xl:max-w-40 items-center gap-1 rounded-md bg-secondary px-2 py-1 text-xs font-medium text-accent-foreground"
                        >
                          <Hash className="size-3 shrink-0" />
                          <span className="truncate">{thread}</span>
                        </span>
                      )}
                    </button>
                    {canWrite && confirming === f.path ? (
                      <span className="anim-rise flex flex-wrap items-center justify-end gap-2 p-2" data-testid="space-delete-confirm">
                        <span className="text-xs text-muted-foreground">{t("Удалить файл?")}</span>
                        <Button variant="destructive" onClick={() => remove(f.path)} disabled={deleting !== null} data-testid="space-delete-yes">
                          {deleting === f.path ? <SpiralMark spin className="h-3.5 w-3.5" /> : t("Удалить")}
                        </Button>
                        <Button variant="ghost" onClick={() => setConfirming(null)} disabled={deleting !== null} data-testid="space-delete-no">
                          {t("Отмена")}
                        </Button>
                      </span>
                    ) : (
                      <span className="flex items-center gap-1 px-2 pb-2 self-end @md:self-center @md:pb-0 @md:pe-3">
                        {canWrite && <ShareButton path={f.path} spaceId={spaceId}/>}
                        <button
                          type="button"
                          onClick={() => actions.save(f.path)}
                          data-testid="space-save"
                          title={t("Сохранить")}
                          aria-label={t("Сохранить")}
                          className="shrink-0 rounded-full p-2 text-muted-foreground transition-[background-color,color] duration-200 hover:bg-accent hover:text-foreground"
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
                            className="shrink-0 rounded-full p-2 text-muted-foreground transition-[background-color,color] duration-200 hover:bg-red-600 hover:text-white disabled:pointer-events-none disabled:opacity-40"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        ) : null}
                      </span>
                    )}
                  </li>
                );
              }}
            </FileCollection>
          </div>
        </Page>
      </div>
      {!previewTarget && shared && <Suspense fallback={null}><LazyFilePreviewPane lesson={shared} onClose={()=>setShared(undefined)}/></Suspense>}
      {previewTarget ? (
        <Suspense
          fallback={
            <aside className="flex h-full min-h-0 w-[60%] min-w-0 shrink-0 items-center justify-center border-s border-border bg-card">
              <SpiralMark spin className="h-5 w-5" />
            </aside>
          }
        >
          <LazyFilePreviewPane
            path={previewTarget.path}
            spaceId={spaceId}
            canEdit={canWrite}
            page={previewTarget.page}
            reportPath={previewTarget.reportPath}
            highlightQuery={previewTarget.searchQuery}
            anchor={previewTarget.anchor}
            onClose={() => setPreviewTarget(null)}
            onOpenExternal={() => actions.open(previewTarget.path)}
            onSave={() => actions.save(previewTarget.path)}
            onSaved={load}
            onPathChange={(nextPath, page) => {
              setPreviewTarget({ path: nextPath, page });
              load();
            }}
            onReviseWithAgent={canWrite ? onReviseWithAgent : undefined}
          />
        </Suspense>
      ) : null}
    </div>
  );
}
