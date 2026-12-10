"use client";

import { useCallback, useEffect, useState } from "react";
import { Check, Code2, Download, ExternalLink, Eye, Save, Wand2, X } from "lucide-react";
import { api, type SpaceFileView } from "@/lib/api";
import { useT } from "@/lib/i18n";
import { Markdown } from "@/lib/markdown";
import { cn, fileName, isTextPreviewablePath } from "@/lib/utils";
import { CodeEditor, languageForPath } from "@/components/code-editor";
import { Button } from "@/components/ui/button";
import { SpiralMark } from "@/components/ui/spring-logo";

export { isTextPreviewablePath };

/** Можно ли показать файл в режиме отрендеренного Markdown. */
export function isMarkdownPath(path: string): boolean {
  return /\.(md|markdown)$/i.test(path);
}

function previewErrorMessage(code: string, t: ReturnType<typeof useT>): string {
  if (code === "too_large") return t("Файл слишком большой для предпросмотра.");
  if (code === "unsupported") return t("Этот тип файла нельзя просмотреть.");
  return t("Не удалось загрузить файл.");
}

type PreviewState = { status: "loading" } | { status: "ready"; text: string } | { status: "error"; code: string };

/** Встроенная правая панель 60% просмотра и редактирования текстовых файлов и кода (split view, без модальных окон). */
export function FilePreviewPane({
  path,
  spaceId,
  canEdit = true,
  onClose,
  onOpenExternal,
  onSave,
  onSaved,
}: {
  path: string;
  spaceId?: string;
  canEdit?: boolean;
  onClose: () => void;
  onOpenExternal?: () => void;
  onSave?: () => void;
  onSaved?: (file: SpaceFileView) => void;
}) {
  const t = useT();
  const isMd = isMarkdownPath(path);
  const isJson = /\.json$/i.test(path);
  const lang = languageForPath(path);

  const [state, setState] = useState<PreviewState>({ status: "loading" });
  const [draft, setDraft] = useState("");
  const [mode, setMode] = useState<"preview" | "edit">(isMd ? "preview" : "edit");
  const [saving, setSaving] = useState(false);
  const [saveStatus, setSaveStatus] = useState<"idle" | "saved" | "error">("idle");
  const [saveError, setSaveError] = useState<string | null>(null);

  useEffect(() => {
    setMode(isMarkdownPath(path) ? "preview" : "edit");
    setSaving(false);
    setSaveStatus("idle");
    setSaveError(null);
  }, [path, spaceId]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  useEffect(() => {
    let cancelled = false;
    setState({ status: "loading" });
    setDraft("");
    const req = api()?.readSpaceText?.(path, spaceId) ?? api()?.readSpaceMarkdown?.(path, spaceId);
    if (!req) {
      setState({ status: "error", code: "failed" });
      return () => {
        cancelled = true;
      };
    }
    void req.then(
      (r) => {
        if (cancelled) return;
        if (r.ok) {
          setState({ status: "ready", text: r.value });
          setDraft(r.value);
        } else {
          setState({ status: "error", code: r.error.code });
        }
      },
      () => {
        if (!cancelled) setState({ status: "error", code: "failed" });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [path, spaceId]);

  const dirty = state.status === "ready" && draft !== state.text;

  let jsonError: string | null = null;
  if (isJson && state.status === "ready" && draft.trim().length > 0) {
    try {
      JSON.parse(draft);
    } catch (e) {
      jsonError = e instanceof Error ? e.message : t("Некорректный JSON");
    }
  }

  const handleFormatJson = () => {
    if (!isJson || !canEdit || state.status !== "ready") return;
    try {
      const formatted = JSON.stringify(JSON.parse(draft), null, 2);
      setDraft(formatted);
      setSaveStatus("idle");
      setSaveError(null);
    } catch {
      // Ошибка синтаксиса JSON уже показана под панелью.
    }
  };

  const handleSaveToSpace = useCallback(async () => {
    if (!canEdit || saving || !dirty || state.status !== "ready") return;
    const write = api()?.writeSpaceText;
    if (!write) return;
    setSaving(true);
    setSaveStatus("idle");
    setSaveError(null);
    try {
      const r = await write(path, draft, spaceId);
      if (r.ok) {
        setState({ status: "ready", text: draft });
        setSaveStatus("saved");
        onSaved?.(r.value);
      } else {
        setSaveStatus("error");
        setSaveError(r.error.code === "forbidden" ? t("Только просмотр: нет прав на изменение файла.") : t("Не удалось сохранить изменения."));
      }
    } catch {
      setSaveStatus("error");
      setSaveError(t("Не удалось сохранить изменения."));
    } finally {
      setSaving(false);
    }
  }, [canEdit, dirty, draft, onSaved, path, saving, spaceId, state.status, t]);

  return (
    <aside
      aria-label={fileName(path)}
      data-testid="file-preview-pane"
      className="flex h-full min-h-0 w-[60%] min-w-[320px] shrink-0 flex-col border-s border-border bg-card"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <h2 className="truncate text-sm font-semibold tracking-tight" data-testid="md-preview-title">
              {fileName(path)}
            </h2>
            <span className="shrink-0 rounded-full bg-accent px-2 py-0.5 font-mono text-[11px] text-muted-foreground" data-testid="editor-language">
              {lang.label}
            </span>
            {!canEdit ? (
              <span className="shrink-0 rounded-full border border-border px-2 py-0.5 text-[11px] text-muted-foreground" data-testid="editor-readonly-badge">
                {t("Только чтение")}
              </span>
            ) : null}
          </div>
          <p className="truncate text-xs text-muted-foreground" title={path} data-testid="md-preview-path">
            {path}
          </p>
        </div>
        <div className="flex flex-wrap shrink-0 items-center gap-1.5">
          {isMd && state.status === "ready" ? (
            <div className="flex items-center rounded-full border border-border bg-background p-0.5">
              <button
                type="button"
                onClick={() => setMode("preview")}
                data-testid="editor-mode-preview"
                className={cn(
                  "inline-flex h-7 items-center gap-1 rounded-full px-2.5 text-xs transition-colors",
                  mode === "preview" ? "bg-white text-black" : "text-muted-foreground hover:text-foreground",
                )}
              >
                <Eye className="h-3 w-3" /> {t("Предпросмотр")}
              </button>
              <button
                type="button"
                onClick={() => setMode("edit")}
                data-testid="editor-mode-edit"
                className={cn(
                  "inline-flex h-7 items-center gap-1 rounded-full px-2.5 text-xs transition-colors",
                  mode === "edit" ? "bg-white text-black" : "text-muted-foreground hover:text-foreground",
                )}
              >
                <Code2 className="h-3 w-3" /> {t("Код")}
              </button>
            </div>
          ) : null}
          {isJson && canEdit && state.status === "ready" ? (
            <Button
              variant="outline"
              onClick={handleFormatJson}
              disabled={jsonError !== null}
              data-testid="editor-format-json"
              className="h-8 px-2.5 text-xs"
            >
              <Wand2 className="h-3.5 w-3.5" /> {t("Форматировать")}
            </Button>
          ) : null}
          {canEdit && state.status === "ready" ? (
            <Button
              onClick={() => void handleSaveToSpace()}
              disabled={!dirty || saving}
              data-testid="editor-save-space"
              className="h-8 px-2.5 text-xs"
            >
              <Save className="h-3.5 w-3.5" /> {saving ? t("Сохранение…") : t("Сохранить в пространство")}
            </Button>
          ) : null}
          {onOpenExternal ? (
            <Button variant="outline" onClick={onOpenExternal} data-testid="md-preview-open-external" className="h-8 px-2.5 text-xs">
              <ExternalLink className="h-3.5 w-3.5" /> {t("Открыть в системе")}
            </Button>
          ) : null}
          {onSave ? (
            <Button variant="outline" onClick={onSave} data-testid="md-preview-save" className="h-8 px-2.5 text-xs">
              <Download className="h-3.5 w-3.5" /> {t("Сохранить")}
            </Button>
          ) : null}
          <button
            type="button"
            onClick={onClose}
            data-testid="md-preview-close"
            title={t("Закрыть")}
            aria-label={t("Закрыть")}
            className="rounded-full p-1.5 text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {jsonError || saveStatus !== "idle" ? (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-secondary/40 px-4 py-1.5 text-xs">
          {jsonError ? (
            <span className="truncate text-amber-300" data-testid="editor-json-error">
              JSON: {jsonError}
            </span>
          ) : (
            <span />
          )}
          {saveStatus === "saved" ? (
            <span className="inline-flex items-center gap-1 text-emerald-400" data-testid="editor-save-status">
              <Check className="h-3.5 w-3.5" /> {t("Сохранено")}
            </span>
          ) : saveStatus === "error" && saveError ? (
            <span className="text-red-300" data-testid="editor-save-error">
              {saveError}
            </span>
          ) : null}
        </div>
      ) : null}

      <div className="min-h-0 flex-1 overflow-hidden">
        {state.status === "loading" ? (
          <div className="flex justify-center py-8" data-testid="md-preview-loading">
            <SpiralMark spin className="h-5 w-5" />
          </div>
        ) : state.status === "error" ? (
          <p className="px-5 py-4 text-sm text-red-300" data-testid="md-preview-error">
            {previewErrorMessage(state.code, t)}
          </p>
        ) : isMd && mode === "preview" ? (
          <div className="h-full overflow-y-auto px-5 py-4 text-sm leading-relaxed" data-testid="md-preview-content">
            <Markdown text={draft} openLink={(url) => void api()?.openLink(url)} />
          </div>
        ) : (
          <CodeEditor
            value={draft}
            path={path}
            readOnly={!canEdit}
            onChange={(next) => {
              setDraft(next);
              setSaveStatus("idle");
              setSaveError(null);
            }}
            onSave={() => void handleSaveToSpace()}
          />
        )}
      </div>
    </aside>
  );
}
