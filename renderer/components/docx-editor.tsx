"use client";
import { ShareButton } from "./file-sharing";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { EditorContent, useEditor } from "@tiptap/react";
import {
  AlertTriangle,
  AlignCenter,
  AlignJustify,
  AlignLeft,
  AlignRight,
  Bold,
  Check,
  Code,
  Code2,
  Columns3,
  Copy,
  Download,
  FilePlus2,
  FileText,
  Highlighter,
  Image as ImageIcon,
  Italic,
  Link2,
  List,
  ListChecks,
  ListOrdered,
  ListTree,
  MessageSquarePlus,
  Minus,
  Printer,
  Quote,
  Redo2,
  RefreshCw,
  Rows3,
  Save,
  Scissors,
  SlidersHorizontal,
  Sparkles,
  Strikethrough,
  Table as TableIcon,
  Underline as UnderlineIcon,
  Undo2,
  X,
} from "lucide-react";
import {
  DOC_IMPORT_WARNING_LABELS,
  DOCX_MAX_IMAGE_BYTES,
  isSafeDocLink,
  isSafeDocxRasterDataUri,
  type DocBlueprint,
  type DocCalloutTone,
  type DocFidelity,
  type DocHeaderFooter,
  type DocImportWarning,
  type DocPage,
  type DocTheme,
} from "../../src/shared/docx";
import { countWords } from "../../src/shared/docx-kit/stats";
import { api, type SpaceFileView } from "@/lib/api";
import { useT } from "@/lib/i18n";
import { cn, fileName } from "@/lib/utils";
import * as docxBridge from "@/components/docx-blueprint-tiptap";
import type { DocHeadingOutlineItem } from "@/components/docx-blueprint-tiptap";
import { useArtifactUpdate } from "./use-artifact-update";
import { usePagePreviewOccluded } from "@/components/page-preview-occlusion";
import { Button } from "@/components/ui/button";
import { SpiralMark } from "@/components/ui/spring-logo";

export interface DocxEditorPaneProps {
  readonly path: string;
  readonly spaceId?: string;
  readonly canEdit?: boolean;
  readonly highlightQuery?: string;
  readonly anchorHeading?: string;
  readonly anchorQuote?: string;
  readonly onClose: () => void;
  readonly onSave?: () => void;
  readonly onSaved?: (file: SpaceFileView) => void;
  readonly onPathChange?: (nextPath: string) => void;
  readonly onReviseWithAgent?: (docPath: string) => void;
}

type LoadStatus = "loading" | "ready" | "error";

type PendingAction = { kind: "close" } | { kind: "switch"; nextPath: string };

const CYR_MAP: Readonly<Record<string, string>> = {
  а: "a", б: "b", в: "v", г: "g", д: "d", е: "e", ё: "e", ж: "zh", з: "z", и: "i", й: "y",
  к: "k", л: "l", м: "m", н: "n", о: "o", п: "p", р: "r", с: "s", т: "t", у: "u", ф: "f",
  х: "h", ц: "ts", ч: "ch", ш: "sh", щ: "sch", ъ: "", ы: "y", ь: "", э: "e", ю: "yu", я: "ya",
};

function slugBaseFromPath(p: string): string {
  const base = fileName(p).replace(/\.docx$/i, "");
  let translit = "";
  for (const ch of base.toLowerCase()) {
    translit += CYR_MAP[ch] ?? ch;
  }
  const slug = translit
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[-_]+|[-_]+$/g, "")
    .slice(0, 64);
  return slug || "document";
}

function docxErrorMessage(code: string, t: ReturnType<typeof useT>): string {
  if (code === "too_large") return t("Документ Word превышает ограничение 10 МБ.");
  if (code === "invalid_docx") return t("Файл повреждён или не является безопасным документом Word (.docx).");
  if (code === "forbidden") return t("Только просмотр: нет прав на изменение файла.");
  if (code === "not_found") return t("Документ не найден.");
  return t("Не удалось загрузить документ Word.");
}

const STATS_DEBOUNCE_MS = 300;

interface DocMetaSnapshot {
  readonly page: DocPage;
  readonly theme: DocTheme;
  readonly headerFooter: DocHeaderFooter;
}

function metaEquals(a: DocMetaSnapshot, b: DocMetaSnapshot): boolean {
  return (
    a.theme === b.theme &&
    a.page.size === b.page.size &&
    a.page.orientation === b.page.orientation &&
    a.page.margins === b.page.margins &&
    (a.headerFooter.headerText ?? "") === (b.headerFooter.headerText ?? "") &&
    (a.headerFooter.footerText ?? "") === (b.headerFooter.footerText ?? "") &&
    Boolean(a.headerFooter.showPageNumbers) === Boolean(b.headerFooter.showPageNumbers)
  );
}

type ProseMirrorDoc = NonNullable<ReturnType<typeof useEditor>>["state"]["doc"];

function computeDocMetrics(
  doc: ProseMirrorDoc,
  page: DocPage,
): { outline: DocHeadingOutlineItem[]; wordCount: number; charCount: number; estimatedPages: number } {
  const outline: DocHeadingOutlineItem[] = [];
  let words = 0;
  let chars = 0;
  let breaks = 0;
  doc.descendants((node) => {
    if (node.type.name === "heading") {
      const rawLevel = Number(node.attrs?.level ?? 1);
      const level: 1 | 2 | 3 = rawLevel === 1 || rawLevel === 2 || rawLevel === 3 ? rawLevel : 3;
      const text = node.textContent.trim();
      if (text) {
        outline.push({ index: outline.length, level, text });
      }
    } else if (node.type.name === "pageBreak") {
      breaks += 1;
    } else if (node.isText && node.text) {
      chars += node.text.length;
      words += countWords(node.text);
    }
    return true;
  });
  const baseByMargins = page.margins === "narrow" ? 460 : page.margins === "wide" ? 300 : 380;
  const wordsPerPage = page.orientation === "landscape" ? Math.round(baseByMargins * 1.15) : baseByMargins;
  const fromWords = Math.max(1, Math.ceil(words / wordsPerPage));
  const estimatedPages = Math.max(1, breaks + 1, fromWords + breaks);
  return { outline, wordCount: words, charCount: chars, estimatedPages };
}

function renderHeaderFooterPreview(text: string | undefined, estimatedPages: number): string {
  if (!text) return "";
  return text.replace(/\{page\}/g, "1").replace(/\{pages\}/g, String(estimatedPages));
}

/**
 * Built-in Word (.docx) editor strictly inside the 60% right-hand split pane (`w-[60%]`, no modals/dialogs).
 * Uses pure-MIT TipTap Core with `injectCSS: false` and static CSS classes compatible with strict `style-src 'self'`.
 */
export function DocxEditorPane({
  path,
  spaceId,
  canEdit = true,
  highlightQuery,
  anchorHeading,
  anchorQuote,
  onClose,
  onSave,
  onSaved,
  onPathChange,
  onReviseWithAgent,
}: DocxEditorPaneProps) {
  const t = useT();
  const occluded = usePagePreviewOccluded();

  const [activePath, setActivePath] = useState(path);
  const [loadStatus, setLoadStatus] = useState<LoadStatus>("loading");
  const [loadErrorCode, setLoadErrorCode] = useState<string>("failed");
  const [sha256, setSha256] = useState<string>("");
  const [fidelity, setFidelity] = useState<DocFidelity>("lossless");
  const [warnings, setWarnings] = useState<readonly DocImportWarning[]>([]);
  const [baseBlueprint, setBaseBlueprint] = useState<DocBlueprint | null>(null);
  const [dirty, setDirty] = useState(false);

  const [page, setPage] = useState<DocPage>({ size: "A4", orientation: "portrait", margins: "normal" });
  const [theme, setTheme] = useState<DocTheme>("corporate");
  const [headerFooter, setHeaderFooter] = useState<DocHeaderFooter>({});

  const [outline, setOutline] = useState<readonly DocHeadingOutlineItem[]>([]);
  const [outlineOpen, setOutlineOpen] = useState(false);
  const [pageSetupOpen, setPageSetupOpen] = useState(false);
  const [linkBarOpen, setLinkBarOpen] = useState(false);
  const [linkInput, setLinkInput] = useState("");
  const [linkError, setLinkError] = useState<string | null>(null);
  const [calloutBarOpen, setCalloutBarOpen] = useState(false);
  const [calloutTone, setCalloutTone] = useState<DocCalloutTone>("info");
  const [calloutTitle, setCalloutTitle] = useState("");
  const [imageError, setImageError] = useState<string | null>(null);

  const [saving, setSaving] = useState(false);
  const [saveStatus, setSaveStatus] = useState<"idle" | "saved" | "error">("idle");
  const [saveError, setSaveError] = useState<string | null>(null);
  const [conflictActive, setConflictActive] = useState(false);
  const [pendingAction, setPendingAction] = useState<PendingAction | null>(null);
  const [wordCount, setWordCount] = useState(0);
  const [charCount, setCharCount] = useState(0);
  const [estimatedPages, setEstimatedPages] = useState(1);
  const [loadNonce, setLoadNonce] = useState(0);

  const sheetRef = useRef<HTMLDivElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const baseBlueprintRef = useRef<DocBlueprint | null>(null);
  const savedDocRef = useRef<ProseMirrorDoc | null>(null);
  const savedMetaRef = useRef<DocMetaSnapshot | null>(null);
  const statsTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const pageRef = useRef(page);
  const themeRef = useRef(theme);
  const headerFooterRef = useRef(headerFooter);
  const dirtyRef = useRef(dirty);
  const activePathRef = useRef(activePath);
  const lastPropPathRef = useRef(path);
  const effectiveHighlight = (anchorQuote?.trim() || highlightQuery?.trim() || "");
  const highlightQueryRef = useRef(effectiveHighlight);
  const skipNextLoadPathRef = useRef<string | null>(null);

  baseBlueprintRef.current = baseBlueprint;
  pageRef.current = page;
  themeRef.current = theme;
  headerFooterRef.current = headerFooter;
  dirtyRef.current = dirty;
  activePathRef.current = activePath;
  highlightQueryRef.current = effectiveHighlight;

  const clearStatsTimer = useCallback(() => {
    if (statsTimerRef.current !== undefined) {
      clearTimeout(statsTimerRef.current);
      statsTimerRef.current = undefined;
    }
  }, []);

  useEffect(() => clearStatsTimer, [clearStatsTimer]);

  const extensions = useMemo(
    () =>
      docxBridge.createDocxEditorExtensions({
        pageBreakLabel: t("Разрыв страницы"),
        tocDefaultTitle: t("Оглавление"),
        initialHighlightQuery: highlightQueryRef.current ?? "",
      }),
    [],
  );

  const buildCurrentBlueprint = useCallback((docJson: ReturnType<NonNullable<typeof editor>["getJSON"]>): DocBlueprint | null => {
    const base = baseBlueprintRef.current;
    if (!base) return null;
    const mergedBase: DocBlueprint = {
      ...base,
      page: pageRef.current,
      theme: themeRef.current,
      headerFooter: headerFooterRef.current,
    };
    return docxBridge.tiptapToBlueprint(docJson, mergedBase);
  }, []);

  const recomputeDirty = useCallback((doc: ProseMirrorDoc) => {
    const savedDoc = savedDocRef.current;
    const savedMeta = savedMetaRef.current;
    if (!savedDoc || !savedMeta) return;
    const docChanged = !doc.eq(savedDoc);
    const metaChanged = !metaEquals(
      { page: pageRef.current, theme: themeRef.current, headerFooter: headerFooterRef.current },
      savedMeta,
    );
    const isDirty = docChanged || metaChanged;
    setDirty((prev) => (prev === isDirty ? prev : isDirty));
    if (isDirty) {
      setSaveStatus((prev) => (prev === "idle" ? prev : "idle"));
      setSaveError((prev) => (prev === null ? prev : null));
    }
  }, []);

  const scheduleStatsUpdate = useCallback(
    (ed: NonNullable<typeof editor>) => {
      clearStatsTimer();
      statsTimerRef.current = setTimeout(() => {
        statsTimerRef.current = undefined;
        if (ed.isDestroyed) return;
        const metrics = computeDocMetrics(ed.state.doc, pageRef.current);
        setOutline(metrics.outline);
        setWordCount(metrics.wordCount);
        setCharCount(ed.storage.characterCount?.characters?.() ?? metrics.charCount);
        setEstimatedPages(metrics.estimatedPages);
      }, STATS_DEBOUNCE_MS);
    },
    [clearStatsTimer],
  );

  const syncStatsAndDirty = useCallback(
    (ed: NonNullable<typeof editor>) => {
      recomputeDirty(ed.state.doc);
      scheduleStatsUpdate(ed);
    },
    [recomputeDirty, scheduleStatsUpdate],
  );

  const editor = useEditor({
    immediatelyRender: false,
    injectCSS: false,
    editable: canEdit,
    extensions,
    content: { type: "doc", content: [{ type: "paragraph" }] },
    onUpdate: ({ editor: ed }) => {
      syncStatsAndDirty(ed);
    },
  });

  useEffect(() => {
    if (editor && editor.isEditable !== canEdit) {
      editor.setEditable(canEdit);
    }
  }, [canEdit, editor]);

  useArtifactUpdate(activePath, spaceId, () => {
    if (dirty || saving) setConflictActive(true);
    else setLoadNonce((n) => n + 1);
  });

  // Intercept prop path changes when dirty to show the inline unsaved-changes guard (no window.confirm).
  useEffect(() => {
    if (path === lastPropPathRef.current) return;
    lastPropPathRef.current = path;
    if (path === activePathRef.current) return;
    if (dirtyRef.current) {
      setPendingAction({ kind: "switch", nextPath: path });
    } else {
      setPendingAction(null);
      setActivePath(path);
    }
  }, [path]);

  useEffect(() => setOutlineOpen(false), [activePath, spaceId]);

  // Load `.docx` blueprint from main process (raw bytes never touch renderer).
  useEffect(() => {
    if (!editor) return undefined;
    if (skipNextLoadPathRef.current === activePath) {
      skipNextLoadPathRef.current = null;
      return undefined;
    }
    let cancelled = false;
    setLoadStatus("loading");
    setLoadErrorCode("failed");
    setSaveStatus("idle");
    setSaveError(null);
    setConflictActive(false);
    setDirty(false);
    setPendingAction(null);

    const readFn = api()?.readDocx;
    if (!readFn) {
      setLoadStatus("error");
      setLoadErrorCode("unavailable");
      return undefined;
    }

    void readFn(activePath, spaceId).then(
      (res) => {
        if (cancelled) return;
        if (!res.ok) {
          setLoadStatus("error");
          setLoadErrorCode(res.error.code);
          return;
        }
        const bp = res.value.blueprint;
        setBaseBlueprint(bp);
        baseBlueprintRef.current = bp;
        setPage(bp.page);
        pageRef.current = bp.page;
        setTheme(bp.theme);
        themeRef.current = bp.theme;
        setHeaderFooter(bp.headerFooter);
        headerFooterRef.current = bp.headerFooter;
        setSha256(res.value.sha256);
        setFidelity(res.value.fidelity);
        setWarnings(res.value.warnings);
        setWordCount(res.value.wordCount);
        setEstimatedPages(res.value.estimatedPages);
        setLoadStatus("ready");

        clearStatsTimer();
        const tiptapDoc = docxBridge.blueprintToTiptap(bp);
        editor.commands.setContent(tiptapDoc, { emitUpdate: false });
        savedDocRef.current = editor.state.doc;
        savedMetaRef.current = { page: bp.page, theme: bp.theme, headerFooter: bp.headerFooter };
        const metrics = computeDocMetrics(editor.state.doc, bp.page);
        setOutline(metrics.outline);
        setCharCount(editor.storage.characterCount?.characters?.() ?? metrics.charCount);
        const hq = highlightQueryRef.current;
        if (hq?.trim()) {
          editor.view.dispatch(editor.state.tr.setMeta(docxBridge.SEARCH_HIGHLIGHT_PLUGIN_KEY, hq));
        }
      },
      () => {
        if (!cancelled) {
          setLoadStatus("error");
          setLoadErrorCode("failed");
        }
      },
    );

    return () => {
      cancelled = true;
    };
  }, [activePath, spaceId, editor, loadNonce]);

  // Synchronize search/citation highlight decorations & scroll to matching quote or heading anchor.
  useEffect(() => {
    if (!editor || loadStatus !== "ready") return;
    editor.view.dispatch(editor.state.tr.setMeta(docxBridge.SEARCH_HIGHLIGHT_PLUGIN_KEY, effectiveHighlight));
    const headingTarget = anchorHeading?.trim().toLowerCase();
    if (!effectiveHighlight && !headingTarget) return;
    const raf = typeof requestAnimationFrame === "function" ? requestAnimationFrame : (cb: () => void) => setTimeout(cb, 0);
    raf(() => {
      if (effectiveHighlight) {
        const firstMatch = sheetRef.current?.querySelector<HTMLElement>('[data-search-match="true"]');
        if (firstMatch) {
          firstMatch.scrollIntoView?.({ block: "center" });
          return;
        }
      }
      if (headingTarget) {
        const headings = sheetRef.current?.querySelectorAll<HTMLElement>("h1, h2, h3, h4");
        const matched = headings
          ? Array.from(headings).find((el) => (el.textContent ?? "").trim().toLowerCase().includes(headingTarget))
          : undefined;
        matched?.scrollIntoView?.({ block: "center" });
      }
    });
  }, [anchorHeading, editor, effectiveHighlight, loadStatus]);

  // Recalculate dirty/stats when page setup, theme, or header/footer change.
  const applyMetaUpdate = useCallback(
    (next: { page?: DocPage; theme?: DocTheme; headerFooter?: DocHeaderFooter }) => {
      if (next.page) {
        pageRef.current = next.page;
        setPage(next.page);
      }
      if (next.theme) {
        themeRef.current = next.theme;
        setTheme(next.theme);
      }
      if (next.headerFooter) {
        headerFooterRef.current = next.headerFooter;
        setHeaderFooter(next.headerFooter);
      }
      if (editor) syncStatsAndDirty(editor);
    },
    [editor, syncStatsAndDirty],
  );

  const performWrite = useCallback(
    async (targetPath: string, opts: { expectedSha256?: string; switchPath?: boolean } = {}): Promise<boolean> => {
      if (!canEdit || !editor || saving || loadStatus !== "ready") return false;
      const writeFn = api()?.writeDocx;
      if (!writeFn) return false;
      const bp = buildCurrentBlueprint(editor.getJSON());
      if (!bp) return false;

      setSaving(true);
      setSaveStatus("idle");
      setSaveError(null);
      try {
        const res = await writeFn({
          path: targetPath,
          blueprint: bp,
          ...(opts.expectedSha256 ? { expectedSha256: opts.expectedSha256 } : {}),
          ...(spaceId ? { spaceId } : {}),
        });
        if (res.ok) {
          clearStatsTimer();
          savedDocRef.current = editor.state.doc;
          savedMetaRef.current = { page: bp.page, theme: bp.theme, headerFooter: bp.headerFooter };
          const metrics = computeDocMetrics(editor.state.doc, bp.page);
          setOutline(metrics.outline);
          setCharCount(editor.storage.characterCount?.characters?.() ?? metrics.charCount);
          setBaseBlueprint(bp);
          setSha256(res.value.sha256);
          setDirty(false);
          setConflictActive(false);
          setFidelity("lossless");
          setWarnings([]);
          setSaveStatus("saved");
          setWordCount(res.value.wordCount);
          setEstimatedPages(res.value.estimatedPages);
          if (opts.switchPath && targetPath !== activePathRef.current) {
            skipNextLoadPathRef.current = targetPath;
            lastPropPathRef.current = targetPath;
            setActivePath(targetPath);
            onPathChange?.(targetPath);
          }
          onSaved?.(res.value.file);
          return true;
        }
        if (res.error.code === "conflict") {
          setConflictActive(true);
          setSaveStatus("error");
          setSaveError(t("Файл был изменён другим пользователем или агентом."));
          return false;
        }
        setSaveStatus("error");
        setSaveError(
          res.error.code === "forbidden"
            ? t("Только просмотр: нет прав на изменение файла.")
            : res.error.code === "too_large"
              ? t("Документ Word превышает ограничение 10 МБ.")
              : t("Не удалось сохранить документ."),
        );
        return false;
      } catch {
        setSaveStatus("error");
        setSaveError(t("Не удалось сохранить документ."));
        return false;
      } finally {
        setSaving(false);
      }
    },
    [buildCurrentBlueprint, canEdit, editor, loadStatus, onPathChange, onSaved, saving, spaceId, t],
  );

  const isArtifact = activePath.startsWith("artifacts/");

  const handleSaveInPlace = useCallback(
    () => performWrite(activePath, { expectedSha256: sha256 || undefined }),
    [activePath, performWrite, sha256],
  );

  const handleSaveToDocs = useCallback(() => {
    const slug = slugBaseFromPath(activePath);
    return performWrite(`docs/${slug}.docx`, { switchPath: true });
  }, [activePath, performWrite]);

  const handleSaveEditedCopy = useCallback(() => {
    const slug = slugBaseFromPath(activePath);
    return performWrite(`docs/${slug}-edited.docx`, { switchPath: true });
  }, [activePath, performWrite]);

  const handleConflictCopy = useCallback(() => {
    const slug = slugBaseFromPath(activePath);
    const stamp = Date.now().toString(36);
    return performWrite(`docs/${slug}-copy-${stamp}.docx`, { switchPath: true });
  }, [activePath, performWrite]);

  const handleConflictOverwrite = useCallback(
    () => performWrite(activePath, { expectedSha256: undefined }),
    [activePath, performWrite],
  );

  const handleConflictReload = useCallback(() => {
    setConflictActive(false);
    setDirty(false);
    setLoadNonce((n) => n + 1);
  }, []);

  const handlePrimarySave = useCallback(() => {
    if (isArtifact) return handleSaveToDocs();
    return handleSaveInPlace();
  }, [handleSaveInPlace, handleSaveToDocs, isArtifact]);

  const requestClose = useCallback(() => {
    if (dirtyRef.current) {
      setPendingAction({ kind: "close" });
      return;
    }
    onClose();
  }, [onClose]);

  // Global keyboard shortcuts: Cmd/Ctrl+S and Escape (respecting occluded & defaultPrevented).
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && (e.key.toLowerCase() === "s" || e.code === "KeyS")) {
        if (!canEdit || loadStatus !== "ready") return;
        e.preventDefault();
        void handlePrimarySave();
        return;
      }
      if (e.key === "Escape") {
        if (e.defaultPrevented || occluded) return;
        if (pageSetupOpen) {
          setPageSetupOpen(false);
          return;
        }
        if (linkBarOpen) {
          setLinkBarOpen(false);
          return;
        }
        if (calloutBarOpen) {
          setCalloutBarOpen(false);
          return;
        }
        requestClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [calloutBarOpen, canEdit, handlePrimarySave, linkBarOpen, loadStatus, occluded, pageSetupOpen, requestClose]);

  const handleUnsavedDecision = async (choice: "save" | "discard" | "cancel") => {
    const action = pendingAction;
    if (!action) return;
    if (choice === "cancel") {
      setPendingAction(null);
      return;
    }
    if (choice === "save") {
      const ok = await handlePrimarySave();
      if (!ok) return;
    }
    setPendingAction(null);
    setDirty(false);
    if (action.kind === "close") {
      onClose();
    } else {
      setActivePath(action.nextPath);
    }
  };

  const handleApplyLink = () => {
    if (!editor) return;
    const trimmed = linkInput.trim();
    if (!trimmed) {
      editor.chain().focus().unsetLink().run();
      setLinkBarOpen(false);
      setLinkError(null);
      return;
    }
    if (!isSafeDocLink(trimmed)) {
      setLinkError(t("Разрешены только ссылки http:, https: и mailto:."));
      return;
    }
    editor.chain().focus().extendMarkRange("link").setLink({ href: trimmed }).run();
    setLinkBarOpen(false);
    setLinkInput("");
    setLinkError(null);
  };

  const insertTopLevelBlock = useCallback(
    (content: Record<string, unknown>) => {
      if (!editor) return;
      const { selection } = editor.state;
      const pos = selection.$to.depth >= 1 ? selection.$to.after(1) : selection.to;
      editor.chain().focus().insertContentAt(pos, content).run();
    },
    [editor],
  );

  const handleInsertCallout = () => {
    insertTopLevelBlock({
      type: "callout",
      attrs: { tone: calloutTone, title: calloutTitle.trim() || null },
      content: [{ type: "paragraph", content: [{ type: "text", text: t("Текст выноски") }] }],
    });
    setCalloutBarOpen(false);
    setCalloutTitle("");
  };

  const handleImageSelected = (file: File | undefined) => {
    setImageError(null);
    if (!file || !editor) return;
    if (!/^image\/(png|jpeg|webp)$/i.test(file.type)) {
      setImageError(t("Поддерживаются только изображения PNG, JPEG и WebP (SVG запрещён)."));
      return;
    }
    if (file.size > DOCX_MAX_IMAGE_BYTES) {
      setImageError(t("Размер изображения не должен превышать 2 МБ."));
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const uri = typeof reader.result === "string" ? reader.result : "";
      if (!isSafeDocxRasterDataUri(uri)) {
        setImageError(t("Поддерживаются только изображения PNG, JPEG и WebP (SVG запрещён)."));
        return;
      }
      insertTopLevelBlock({
        type: "image",
        attrs: { src: uri, alt: file.name, widthPct: 75, align: "center" },
      });
    };
    reader.readAsDataURL(file);
  };

  const scrollToHeading = (item: DocHeadingOutlineItem) => {
    const headings = sheetRef.current?.querySelectorAll<HTMLElement>("h1, h2, h3, h4");
    const el = headings?.[item.index];
    el?.scrollIntoView?.({ block: "center" });
  };

  const handleDownload = () => {
    if (onSave) {
      onSave();
      return;
    }
    void api()?.saveSpaceFile?.(activePath, spaceId);
  };

  const handlePrint = () => {
    window.print();
  };

  const sheetClasses = cn(
    "docx-sheet",
    page.size === "Letter" ? "docx-size-letter" : "docx-size-a4",
    page.orientation === "landscape" ? "docx-orient-landscape" : "docx-orient-portrait",
    page.margins === "narrow" ? "docx-margins-narrow" : page.margins === "wide" ? "docx-margins-wide" : "docx-margins-normal",
    theme === "minimal" ? "docx-theme-minimal" : theme === "legal" ? "docx-theme-legal" : "docx-theme-corporate",
  );

  const currentBlockStyle = editor?.isActive("heading", { level: 1 })
    ? "h1"
    : editor?.isActive("heading", { level: 2 })
      ? "h2"
      : editor?.isActive("heading", { level: 3 })
        ? "h3"
        : "p";

  const showImportBanner = loadStatus === "ready" && fidelity === "imported";
  const inTable = Boolean(editor?.isActive("table"));

  return (
    <aside
      aria-label={fileName(activePath)}
      data-testid="file-preview-pane"
      data-docx-editor="true"
      data-path={activePath}
      data-fidelity={fidelity}
      data-anchor-heading={anchorHeading ?? ""}
      className="flex h-full min-h-0 w-[60%] min-w-0 shrink-0 flex-col border-s border-border bg-card"
    >
      {/* Header */}
      <div className="docx-print-hide flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2.5">
        <div className="min-w-0 flex-1 basis-40">
          <div className="flex flex-wrap items-center gap-2">
            <FileText className="h-4 w-4 shrink-0 text-blue-600 dark:text-blue-400" />
            <h2 className="truncate text-sm font-semibold tracking-tight" data-testid="md-preview-title">
              {fileName(activePath)}
            </h2>
            <span className="shrink-0 rounded-full bg-accent px-2 py-0.5 font-mono text-[11px] text-muted-foreground" data-testid="editor-language">
              DOCX
            </span>
            {!canEdit ? (
              <span
                className="shrink-0 rounded-full border border-border px-2 py-0.5 text-[11px] text-muted-foreground"
                data-testid="editor-readonly-badge"
              >
                {t("Только чтение")}
              </span>
            ) : null}
            {dirty ? (
              <span className="shrink-0 rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] text-warning" data-testid="docx-dirty-badge">
                {t("Не сохранено")}
              </span>
            ) : null}
          </div>
          <p className="truncate text-xs text-muted-foreground" title={activePath} data-testid="md-preview-path">
            {activePath}
          </p>
        </div>

        <div className="flex max-w-full shrink-0 flex-wrap items-center gap-1.5">
          {canEdit && loadStatus === "ready" ? (
            isArtifact ? (
              <>
                <Button
                  onClick={() => void handleSaveToDocs()}
                  disabled={saving}
                  data-testid="docx-save-to-docs"
                  className="h-8 px-2.5 text-xs"
                >
                  <FilePlus2 className="h-3.5 w-3.5" /> {saving ? t("Сохранение…") : t("Сохранить в docs/")}
                </Button>
                <Button
                  variant="outline"
                  onClick={() => void handleSaveInPlace()}
                  disabled={!dirty || saving}
                  data-testid="docx-save-in-place"
                  className="h-8 px-2.5 text-xs"
                >
                  <Save className="h-3.5 w-3.5" /> {t("Сохранить на месте")}
                </Button>
              </>
            ) : (
              <Button
                onClick={() => void handleSaveInPlace()}
                disabled={!dirty || saving}
                data-testid="docx-save"
                className="h-8 px-2.5 text-xs"
              >
                <Save className="h-3.5 w-3.5" /> {saving ? t("Сохранение…") : t("Сохранить")}
              </Button>
            )
          ) : null}

          {onReviseWithAgent && loadStatus === "ready" ? (
            <Button
              variant="outline"
              onClick={() => onReviseWithAgent(activePath)}
              data-testid="docx-revise-with-agent"
              className="h-8 px-2.5 text-xs"
            >
              <MessageSquarePlus className="h-3.5 w-3.5" /> {t("Доработать с агентом")}
            </Button>
          ) : null}

          <button
            type="button"
            onClick={() => setOutlineOpen((v) => !v)}
            data-testid="docx-outline-toggle"
            aria-pressed={outlineOpen}
            title={t("Структура документа")}
            aria-label={t("Структура документа")}
            className={cn(
              "inline-flex h-8 items-center gap-1 rounded-lg border border-border px-2 text-xs transition-colors",
              outlineOpen ? "bg-accent text-accent-foreground" : "text-muted-foreground hover:bg-accent hover:text-foreground",
            )}
          >
            <ListTree className="h-3.5 w-3.5" />
          </button>

          {canEdit && loadStatus === "ready" ? (
            <button
              type="button"
              onClick={() => setPageSetupOpen((v) => !v)}
              data-testid="docx-page-setup-toggle"
              aria-pressed={pageSetupOpen}
              title={t("Параметры страницы")}
              aria-label={t("Параметры страницы")}
              className={cn(
                "inline-flex h-8 items-center gap-1 rounded-lg border border-border px-2 text-xs transition-colors",
                pageSetupOpen ? "bg-accent text-accent-foreground" : "text-muted-foreground hover:bg-accent hover:text-foreground",
              )}
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
            </button>
          ) : null}

          {onSave && <ShareButton path={path} spaceId={spaceId}/>}
          <Button variant="outline" onClick={handleDownload} data-testid="docx-download" className="h-8 px-2.5 text-xs">
            <Download className="h-3.5 w-3.5" /> {t("Скачать .docx")}
          </Button>
          <Button variant="outline" onClick={handlePrint} data-testid="docx-print" className="h-8 px-2.5 text-xs">
            <Printer className="h-3.5 w-3.5" /> {t("Печать / PDF")}
          </Button>
          <button
            type="button"
            onClick={requestClose}
            data-testid="md-preview-close"
            title={t("Закрыть")}
            aria-label={t("Закрыть")}
            className="rounded-full p-1.5 text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Inline unsaved-changes confirmation guard (never uses window.confirm) */}
      {pendingAction ? (
        <div
          data-testid="docx-unsaved-guard"
          className="docx-print-hide flex flex-wrap items-center justify-between gap-2 border-b border-amber-500/30 bg-amber-500/15 px-4 py-2 text-xs"
        >
          <span className="flex items-center gap-2 font-medium text-warning">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
            {t("Есть несохранённые изменения. Сохранить перед выходом?")}
          </span>
          <div className="flex items-center gap-1.5">
            <Button
              onClick={() => void handleUnsavedDecision("save")}
              disabled={saving}
              data-testid="docx-unsaved-save"
              className="h-7 px-2.5 text-xs"
            >
              {t("Сохранить")}
            </Button>
            <Button
              variant="outline"
              onClick={() => void handleUnsavedDecision("discard")}
              disabled={saving}
              data-testid="docx-unsaved-discard"
              className="h-7 px-2.5 text-xs"
            >
              {t("Отбросить")}
            </Button>
            <Button
              variant="ghost"
              onClick={() => void handleUnsavedDecision("cancel")}
              disabled={saving}
              data-testid="docx-unsaved-cancel"
              className="h-7 px-2.5 text-xs"
            >
              {t("Отмена")}
            </Button>
          </div>
        </div>
      ) : null}

      {/* Non-blocking amber import banner for external .docx files */}
      {showImportBanner ? (
        <div
          data-testid="docx-import-warning-banner"
          className="docx-print-hide flex flex-wrap items-center justify-between gap-2 border-b border-amber-500/30 bg-amber-500/10 px-4 py-2 text-xs text-warning"
        >
          <div className="min-w-0 flex-1 space-y-0.5">
            <div className="flex items-center gap-1.5 font-medium">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              <span>{t("Внешний документ Word импортирован. Рекомендуем сохранить редактируемую копию в docs/.")}</span>
            </div>
            {warnings.length > 0 ? (
              <ul className="list-disc ps-5 text-[11px] opacity-90" data-testid="docx-import-warnings-list">
                {warnings.map((w) => (
                  <li key={w} data-warning={w}>
                    {t(DOC_IMPORT_WARNING_LABELS[w])}
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
          {canEdit ? (
            <Button
              variant="outline"
              onClick={() => void handleSaveEditedCopy()}
              disabled={saving}
              data-testid="docx-import-save-copy"
              className="h-7 shrink-0 px-2.5 text-xs"
            >
              <Copy className="h-3 w-3" /> {t("Сохранить как копию")}
            </Button>
          ) : null}
        </div>
      ) : null}

      {/* Inline version conflict banner (optimistic concurrency on expectedSha256) */}
      {conflictActive ? (
        <div
          data-testid="docx-conflict-banner"
          className="docx-print-hide flex flex-wrap items-center justify-between gap-2 border-b border-red-500/30 bg-red-500/10 px-4 py-2 text-xs"
        >
          <span className="flex items-center gap-1.5 font-medium text-danger">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
            {t("Конфликт версий: файл был обновлён на сервере. Ваши правки сохранены в редакторе.")}
          </span>
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              variant="outline"
              onClick={handleConflictReload}
              disabled={saving}
              data-testid="docx-conflict-reload"
              className="h-7 px-2.5 text-xs"
            >
              <RefreshCw className="h-3 w-3" /> {t("Загрузить последнюю")}
            </Button>
            <Button
              variant="outline"
              onClick={() => void handleConflictCopy()}
              disabled={saving}
              data-testid="docx-conflict-copy"
              className="h-7 px-2.5 text-xs"
            >
              <Copy className="h-3 w-3" /> {t("Сохранить как копию")}
            </Button>
            <Button
              variant="destructive"
              onClick={() => void handleConflictOverwrite()}
              disabled={saving}
              data-testid="docx-conflict-overwrite"
              className="h-7 px-2.5 text-xs"
            >
              {t("Перезаписать")}
            </Button>
          </div>
        </div>
      ) : null}

      {/* Save status / image error bar */}
      {saveStatus !== "idle" || imageError ? (
        <div className="docx-print-hide flex items-center justify-between gap-2 border-b border-border bg-secondary/40 px-4 py-1 text-xs">
          {imageError ? (
            <span className="text-danger" data-testid="docx-image-error">
              {imageError}
            </span>
          ) : (
            <span />
          )}
          {saveStatus === "saved" ? (
            <span className="inline-flex items-center gap-1 text-success" data-testid="docx-save-status">
              <Check className="h-3.5 w-3.5" /> {t("Сохранено")}
            </span>
          ) : saveStatus === "error" && saveError && !conflictActive ? (
            <span className="text-danger" data-testid="docx-save-error">
              {saveError}
            </span>
          ) : null}
        </div>
      ) : null}

      {/* Formatting Toolbar (hidden for viewer) */}
      {canEdit && loadStatus === "ready" && editor ? (
        <div
          data-testid="docx-toolbar"
          role="toolbar"
          aria-label={t("Панель форматирования")}
          className="docx-print-hide flex shrink-0 flex-wrap items-center gap-1 border-b border-border bg-background/80 px-3 py-1.5"
        >
          <ToolbarBtn
            onClick={() => editor.chain().focus().undo().run()}
            disabled={!editor.can().undo()}
            title={t("Отменить")}
            testId="docx-btn-undo"
          >
            <Undo2 className="h-3.5 w-3.5" />
          </ToolbarBtn>
          <ToolbarBtn
            onClick={() => editor.chain().focus().redo().run()}
            disabled={!editor.can().redo()}
            title={t("Повторить")}
            testId="docx-btn-redo"
          >
            <Redo2 className="h-3.5 w-3.5" />
          </ToolbarBtn>

          <span className="mx-0.5 h-4 w-px bg-border" />

          <select
            aria-label={t("Стиль абзаца")}
            data-testid="docx-block-style"
            value={currentBlockStyle}
            onChange={(e) => {
              const v = e.target.value;
              if (v === "p") editor.chain().focus().setParagraph().run();
              else if (v === "h1") editor.chain().focus().setHeading({ level: 1 }).run();
              else if (v === "h2") editor.chain().focus().setHeading({ level: 2 }).run();
              else if (v === "h3") editor.chain().focus().setHeading({ level: 3 }).run();
            }}
            className="h-7 rounded-md border border-border bg-card px-2 text-xs text-foreground outline-none"
          >
            <option value="p">{t("Обычный")}</option>
            <option value="h1">{t("Заголовок 1")}</option>
            <option value="h2">{t("Заголовок 2")}</option>
            <option value="h3">{t("Заголовок 3")}</option>
          </select>

          <span className="mx-0.5 h-4 w-px bg-border" />

          <ToolbarBtn onClick={() => editor.chain().focus().toggleBold().run()} active={editor.isActive("bold")} title={t("Жирный")} testId="docx-btn-bold">
            <Bold className="h-3.5 w-3.5" />
          </ToolbarBtn>
          <ToolbarBtn onClick={() => editor.chain().focus().toggleItalic().run()} active={editor.isActive("italic")} title={t("Курсив")} testId="docx-btn-italic">
            <Italic className="h-3.5 w-3.5" />
          </ToolbarBtn>
          <ToolbarBtn
            onClick={() => editor.chain().focus().toggleUnderline().run()}
            active={editor.isActive("underline")}
            title={t("Подчёркнутый")}
            testId="docx-btn-underline"
          >
            <UnderlineIcon className="h-3.5 w-3.5" />
          </ToolbarBtn>
          <ToolbarBtn onClick={() => editor.chain().focus().toggleStrike().run()} active={editor.isActive("strike")} title={t("Зачёркнутый")} testId="docx-btn-strike">
            <Strikethrough className="h-3.5 w-3.5" />
          </ToolbarBtn>
          <ToolbarBtn onClick={() => editor.chain().focus().toggleCode().run()} active={editor.isActive("code")} title={t("Встроенный код")} testId="docx-btn-code">
            <Code className="h-3.5 w-3.5" />
          </ToolbarBtn>
          <ToolbarBtn
            onClick={() => editor.chain().focus().toggleHighlight().run()}
            active={editor.isActive("highlight")}
            title={t("Выделение маркером")}
            testId="docx-btn-highlight"
          >
            <Highlighter className="h-3.5 w-3.5" />
          </ToolbarBtn>
          <ToolbarBtn
            onClick={() => {
              setLinkError(null);
              setLinkInput(String(editor.getAttributes("link").href ?? ""));
              setLinkBarOpen((v) => !v);
            }}
            active={editor.isActive("link") || linkBarOpen}
            title={t("Вставить ссылку")}
            testId="docx-btn-link"
          >
            <Link2 className="h-3.5 w-3.5" />
          </ToolbarBtn>

          <span className="mx-0.5 h-4 w-px bg-border" />

          <ToolbarBtn
            onClick={() => editor.chain().focus().toggleBulletList().run()}
            active={editor.isActive("bulletList")}
            title={t("Маркированный список")}
            testId="docx-btn-bullet-list"
          >
            <List className="h-3.5 w-3.5" />
          </ToolbarBtn>
          <ToolbarBtn
            onClick={() => editor.chain().focus().toggleOrderedList().run()}
            active={editor.isActive("orderedList")}
            title={t("Нумерованный список")}
            testId="docx-btn-ordered-list"
          >
            <ListOrdered className="h-3.5 w-3.5" />
          </ToolbarBtn>
          <ToolbarBtn
            onClick={() => editor.chain().focus().toggleTaskList().run()}
            active={editor.isActive("taskList")}
            title={t("Чек-лист")}
            testId="docx-btn-task-list"
          >
            <ListChecks className="h-3.5 w-3.5" />
          </ToolbarBtn>

          <span className="mx-0.5 h-4 w-px bg-border" />

          <ToolbarBtn
            onClick={() => editor.chain().focus().setTextAlign("left").run()}
            active={editor.isActive({ textAlign: "left" })}
            title={t("По левому краю")}
            testId="docx-btn-align-left"
          >
            <AlignLeft className="h-3.5 w-3.5" />
          </ToolbarBtn>
          <ToolbarBtn
            onClick={() => editor.chain().focus().setTextAlign("center").run()}
            active={editor.isActive({ textAlign: "center" })}
            title={t("По центру")}
            testId="docx-btn-align-center"
          >
            <AlignCenter className="h-3.5 w-3.5" />
          </ToolbarBtn>
          <ToolbarBtn
            onClick={() => editor.chain().focus().setTextAlign("right").run()}
            active={editor.isActive({ textAlign: "right" })}
            title={t("По правому краю")}
            testId="docx-btn-align-right"
          >
            <AlignRight className="h-3.5 w-3.5" />
          </ToolbarBtn>
          <ToolbarBtn
            onClick={() => editor.chain().focus().setTextAlign("justify").run()}
            active={editor.isActive({ textAlign: "justify" })}
            title={t("По ширине")}
            testId="docx-btn-align-justify"
          >
            <AlignJustify className="h-3.5 w-3.5" />
          </ToolbarBtn>

          <span className="mx-0.5 h-4 w-px bg-border" />

          <ToolbarBtn
            onClick={() => editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()}
            title={t("Вставить таблицу")}
            testId="docx-btn-insert-table"
          >
            <TableIcon className="h-3.5 w-3.5" />
          </ToolbarBtn>
          {inTable ? (
            <>
              <ToolbarBtn onClick={() => editor.chain().focus().addRowAfter().run()} title={t("Добавить строку")} testId="docx-btn-table-add-row">
                <Rows3 className="h-3.5 w-3.5" />
              </ToolbarBtn>
              <ToolbarBtn onClick={() => editor.chain().focus().deleteRow().run()} title={t("Удалить строку")} testId="docx-btn-table-del-row">
                <Minus className="h-3.5 w-3.5" />
              </ToolbarBtn>
              <ToolbarBtn onClick={() => editor.chain().focus().addColumnAfter().run()} title={t("Добавить столбец")} testId="docx-btn-table-add-col">
                <Columns3 className="h-3.5 w-3.5" />
              </ToolbarBtn>
              <ToolbarBtn onClick={() => editor.chain().focus().deleteColumn().run()} title={t("Удалить столбец")} testId="docx-btn-table-del-col">
                <X className="h-3.5 w-3.5" />
              </ToolbarBtn>
              <ToolbarBtn
                onClick={() => editor.chain().focus().toggleHeaderRow().run()}
                title={t("Строка заголовка таблицы")}
                testId="docx-btn-table-toggle-header"
              >
                <span className="font-mono text-[10px] font-bold">TH</span>
              </ToolbarBtn>
            </>
          ) : null}

          <ToolbarBtn
            onClick={() => setCalloutBarOpen((v) => !v)}
            active={calloutBarOpen || editor.isActive("callout")}
            title={t("Выноска Callout")}
            testId="docx-btn-callout"
          >
            <Sparkles className="h-3.5 w-3.5" />
          </ToolbarBtn>
          <ToolbarBtn
            onClick={() => {
              if (editor.isActive("callout") || editor.isActive("table")) {
                insertTopLevelBlock({ type: "blockquote", content: [{ type: "paragraph" }] });
              } else {
                editor.chain().focus().toggleBlockquote().run();
              }
            }}
            active={editor.isActive("blockquote")}
            title={t("Цитата")}
            testId="docx-btn-blockquote"
          >
            <Quote className="h-3.5 w-3.5" />
          </ToolbarBtn>
          <ToolbarBtn
            onClick={() => {
              if (editor.isActive("callout") || editor.isActive("table") || editor.isActive("blockquote")) {
                insertTopLevelBlock({ type: "codeBlock" });
              } else {
                editor.chain().focus().toggleCodeBlock().run();
              }
            }}
            active={editor.isActive("codeBlock")}
            title={t("Блок кода")}
            testId="docx-btn-code-block"
          >
            <Code2 className="h-3.5 w-3.5" />
          </ToolbarBtn>
          <ToolbarBtn
            onClick={() => insertTopLevelBlock({ type: "toc", attrs: { title: t("Оглавление"), maxLevel: 3 } })}
            title={t("Оглавление")}
            testId="docx-btn-toc"
          >
            <ListTree className="h-3.5 w-3.5" />
          </ToolbarBtn>
          <ToolbarBtn
            onClick={() => insertTopLevelBlock({ type: "pageBreak" })}
            title={t("Разрыв страницы")}
            testId="docx-btn-page-break"
          >
            <Scissors className="h-3.5 w-3.5" />
          </ToolbarBtn>
          <ToolbarBtn
            onClick={() => imageInputRef.current?.click()}
            title={t("Вставить изображение")}
            testId="docx-btn-image"
          >
            <ImageIcon className="h-3.5 w-3.5" />
          </ToolbarBtn>
          <input
            ref={imageInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            className="hidden"
            data-testid="docx-image-input"
            onChange={(e) => {
              handleImageSelected(e.target.files?.[0]);
              e.target.value = "";
            }}
          />
        </div>
      ) : null}

      {/* Inline Link bar */}
      {canEdit && linkBarOpen ? (
        <div data-testid="docx-link-bar" className="docx-print-hide flex flex-wrap items-center gap-2 border-b border-border bg-secondary/40 px-4 py-2 text-xs">
          <input
            type="url"
            value={linkInput}
            onChange={(e) => {
              setLinkInput(e.target.value);
              setLinkError(null);
            }}
            placeholder="https://example.com"
            data-testid="docx-link-input"
            className="h-7 min-w-48 flex-1 rounded-md border border-input bg-background px-2 text-xs outline-none"
          />
          <Button onClick={handleApplyLink} data-testid="docx-link-apply" className="h-7 px-2.5 text-xs">
            {t("Применить")}
          </Button>
          <Button variant="ghost" onClick={() => setLinkBarOpen(false)} className="h-7 px-2 text-xs">
            {t("Отмена")}
          </Button>
          {linkError ? (
            <span className="w-full text-danger" data-testid="docx-link-error">
              {linkError}
            </span>
          ) : null}
        </div>
      ) : null}

      {/* Inline Callout bar */}
      {canEdit && calloutBarOpen ? (
        <div data-testid="docx-callout-bar" className="docx-print-hide flex flex-wrap items-center gap-2 border-b border-border bg-secondary/40 px-4 py-2 text-xs">
          <select
            aria-label={t("Тип выноски")}
            data-testid="docx-callout-tone"
            value={calloutTone}
            onChange={(e) => setCalloutTone(e.target.value as DocCalloutTone)}
            className="h-7 rounded-md border border-border bg-background px-2 text-xs"
          >
            <option value="info">{t("Информация")}</option>
            <option value="warning">{t("Предупреждение")}</option>
            <option value="success">{t("Успех")}</option>
            <option value="note">{t("Заметка")}</option>
          </select>
          <input
            type="text"
            value={calloutTitle}
            onChange={(e) => setCalloutTitle(e.target.value)}
            placeholder={t("Заголовок выноски (необязательно)")}
            data-testid="docx-callout-title"
            className="h-7 min-w-40 flex-1 rounded-md border border-input bg-background px-2 text-xs outline-none"
          />
          <Button onClick={handleInsertCallout} data-testid="docx-callout-insert" className="h-7 px-2.5 text-xs">
            {t("Вставить")}
          </Button>
          <Button variant="ghost" onClick={() => setCalloutBarOpen(false)} className="h-7 px-2 text-xs">
            {t("Отмена")}
          </Button>
        </div>
      ) : null}

      {/* Inline Page Setup panel (never a modal dialog) */}
      {canEdit && pageSetupOpen && loadStatus === "ready" ? (
        <div
          data-testid="docx-page-setup-panel"
          className="docx-print-hide flex flex-wrap items-center gap-3 border-b border-border bg-secondary/40 px-4 py-2 text-xs"
        >
          <label className="flex items-center gap-1.5">
            <span className="text-muted-foreground">{t("Формат")}</span>
            <select
              data-testid="docx-page-size"
              value={page.size}
              onChange={(e) => applyMetaUpdate({ page: { ...page, size: e.target.value as DocPage["size"] } })}
              className="h-7 rounded-md border border-border bg-background px-2 text-xs"
            >
              <option value="A4">A4</option>
              <option value="Letter">Letter</option>
            </select>
          </label>
          <label className="flex items-center gap-1.5">
            <span className="text-muted-foreground">{t("Ориентация")}</span>
            <select
              data-testid="docx-page-orientation"
              value={page.orientation}
              onChange={(e) => applyMetaUpdate({ page: { ...page, orientation: e.target.value as DocPage["orientation"] } })}
              className="h-7 rounded-md border border-border bg-background px-2 text-xs"
            >
              <option value="portrait">{t("Книжная")}</option>
              <option value="landscape">{t("Альбомная")}</option>
            </select>
          </label>
          <label className="flex items-center gap-1.5">
            <span className="text-muted-foreground">{t("Поля")}</span>
            <select
              data-testid="docx-page-margins"
              value={page.margins}
              onChange={(e) => applyMetaUpdate({ page: { ...page, margins: e.target.value as DocPage["margins"] } })}
              className="h-7 rounded-md border border-border bg-background px-2 text-xs"
            >
              <option value="normal">{t("Обычные")}</option>
              <option value="narrow">{t("Узкие")}</option>
              <option value="wide">{t("Широкие")}</option>
            </select>
          </label>
          <label className="flex items-center gap-1.5">
            <span className="text-muted-foreground">{t("Тема")}</span>
            <select
              data-testid="docx-page-theme"
              value={theme}
              onChange={(e) => applyMetaUpdate({ theme: e.target.value as DocTheme })}
              className="h-7 rounded-md border border-border bg-background px-2 text-xs"
            >
              <option value="corporate">{t("Корпоративная")}</option>
              <option value="minimal">{t("Минималистичная")}</option>
              <option value="legal">{t("Юридическая")}</option>
            </select>
          </label>
        </div>
      ) : null}

      {/* Main editor workspace: Collapsible Outline + Paper Sheet */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {loadStatus === "loading" ? (
          <div className="flex flex-1 items-center justify-center py-8" data-testid="md-preview-loading">
            <SpiralMark spin className="h-5 w-5" />
          </div>
        ) : loadStatus === "error" ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center" data-testid="docx-error" data-code={loadErrorCode}>
            <AlertTriangle className="h-6 w-6 text-danger" />
            <p className="max-w-md text-sm text-danger">{docxErrorMessage(loadErrorCode, t)}</p>
            <Button variant="outline" onClick={() => setLoadNonce((n) => n + 1)} className="h-8 px-3 text-xs">
              <RefreshCw className="h-3.5 w-3.5" /> {t("Повторить")}
            </Button>
          </div>
        ) : (
          <>
            {outlineOpen ? (
              <nav
                aria-label={t("Структура документа")}
                data-testid="docx-outline"
                className="docx-print-hide w-52 shrink-0 overflow-y-auto border-e border-border bg-background/70 p-3 text-xs"
              >
                <p className="mb-2 font-semibold text-muted-foreground">{t("Структура документа")}</p>
                {outline.length === 0 ? (
                  <p className="text-muted-foreground">{t("Заголовков пока нет.")}</p>
                ) : (
                  <ul className="space-y-1">
                    {outline.map((h, idx) => (
                      <li key={`${h.index}-${idx}`}>
                        <button
                          type="button"
                          onClick={() => scrollToHeading(h)}
                          data-testid="docx-outline-item"
                          data-level={h.level}
                          className={cn(
                            "block w-full truncate rounded-md py-1 pe-2 text-start text-foreground/85 transition-colors hover:bg-accent hover:text-foreground",
                            h.level === 1 ? "ps-2 font-medium" : h.level === 2 ? "ps-4" : "ps-6 text-muted-foreground",
                          )}
                        >
                          {h.text}
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </nav>
            ) : null}

            <div className="docx-editor-scroll min-h-0 flex-1 overflow-y-auto p-5">
              <div
                ref={sheetRef}
                data-testid="docx-sheet"
                data-size={page.size}
                data-orientation={page.orientation}
                data-margins={page.margins}
                data-theme={theme}
                className={sheetClasses}
              >
                {/* Header band */}
                <div className="docx-header-band" data-testid="docx-header-band">
                  {canEdit ? (
                    <input
                      type="text"
                      dir="auto"
                      value={headerFooter.headerText ?? ""}
                      onChange={(e) =>
                        applyMetaUpdate({
                          headerFooter: {
                            ...headerFooter,
                            headerText: e.target.value || undefined,
                          },
                        })
                      }
                      placeholder={t("Верхний колонтитул…")}
                      aria-label={t("Верхний колонтитул")}
                      data-testid="docx-header-input"
                      className="w-full bg-transparent text-xs text-slate-600 outline-none placeholder:text-slate-400"
                    />
                  ) : (
                    <span dir="auto">{renderHeaderFooterPreview(headerFooter.headerText, estimatedPages)}</span>
                  )}
                </div>

                {/* TipTap Editor Content */}
                <div className="docx-editor flex-1" data-testid="docx-editor-content">
                  <EditorContent editor={editor} />
                </div>

                {/* Footer band */}
                <div className="docx-footer-band" data-testid="docx-footer-band">
                  {canEdit ? (
                    <>
                      <input
                        type="text"
                        dir="auto"
                        value={headerFooter.footerText ?? ""}
                        onChange={(e) =>
                          applyMetaUpdate({
                            headerFooter: {
                              ...headerFooter,
                              footerText: e.target.value || undefined,
                            },
                          })
                        }
                        placeholder={t("Нижний колонтитул ({page} / {pages})…")}
                        aria-label={t("Нижний колонтитул")}
                        data-testid="docx-footer-input"
                        className="min-w-0 flex-1 bg-transparent text-xs text-slate-600 outline-none placeholder:text-slate-400"
                      />
                      <label className="docx-print-hide inline-flex shrink-0 items-center gap-1.5 text-[11px] text-slate-500">
                        <input
                          type="checkbox"
                          checked={Boolean(headerFooter.showPageNumbers)}
                          onChange={(e) => {
                            const checked = e.target.checked;
                            const nextFooter = checked && !headerFooter.footerText ? "{page} / {pages}" : headerFooter.footerText;
                            applyMetaUpdate({
                              headerFooter: {
                                ...headerFooter,
                                showPageNumbers: checked,
                                footerText: nextFooter,
                              },
                            });
                          }}
                          data-testid="docx-page-numbers-toggle"
                        />
                        <span>{t("Номера страниц")}</span>
                      </label>
                    </>
                  ) : (
                    <span dir="auto" className="ms-auto">
                      {renderHeaderFooterPreview(
                        headerFooter.footerText ?? (headerFooter.showPageNumbers ? "{page} / {pages}" : ""),
                        estimatedPages,
                      )}
                    </span>
                  )}
                </div>
              </div>
            </div>
          </>
        )}
      </div>

      {/* Bottom stats status bar */}
      {loadStatus === "ready" ? (
        <div
          data-testid="docx-stats-bar"
          className="docx-print-hide flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-border bg-background/80 px-4 py-1.5 text-[11px] text-muted-foreground"
        >
          <div className="flex flex-wrap items-center gap-3">
            <span data-testid="docx-stat-words">{t("Слов: {n}", { n: wordCount })}</span>
            <span data-testid="docx-stat-chars">{t("Символов: {n}", { n: charCount })}</span>
            <span data-testid="docx-stat-pages">{t("Стр. (оценка): {n}", { n: estimatedPages })}</span>
          </div>
          <span data-testid="docx-stat-fidelity">
            {fidelity === "lossless" ? t("Без потерь") : t("Импортирован")}
          </span>
        </div>
      ) : null}
    </aside>
  );
}

function ToolbarBtn({
  onClick,
  active,
  disabled,
  title,
  testId,
  children,
}: {
  onClick: () => void;
  active?: boolean;
  disabled?: boolean;
  title: string;
  testId: string;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-pressed={active}
      title={title}
      aria-label={title}
      data-testid={testId}
      className={cn(
        "grid h-7 w-7 place-items-center rounded-md text-xs transition-colors disabled:opacity-40",
        active ? "bg-primary text-primary-foreground" : "text-foreground/80 hover:bg-accent hover:text-foreground",
      )}
    >
      {children}
    </button>
  );
}
