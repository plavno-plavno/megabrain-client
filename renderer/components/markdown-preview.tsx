"use client";

import { useEffect, useState } from "react";
import { Download, ExternalLink, X } from "lucide-react";
import { api } from "@/lib/api";
import { useT } from "@/lib/i18n";
import { Markdown } from "@/lib/markdown";
import { Button } from "@/components/ui/button";
import { SpiralMark } from "@/components/ui/spring-logo";
import { fileName } from "@/lib/utils";

/** Можно ли показать файл в окне предпросмотра Markdown. */
export function isMarkdownPath(path: string): boolean {
  return /\.md$/i.test(path);
}

function previewErrorMessage(code: string, t: ReturnType<typeof useT>): string {
  if (code === "too_large") return t("Файл слишком большой для предпросмотра.");
  if (code === "unsupported") return t("Этот тип файла нельзя просмотреть.");
  return t("Не удалось загрузить файл.");
}

type PreviewState = { status: "loading" } | { status: "ready"; text: string } | { status: "error"; code: string };

/** Встроенная правая панель безопасного предпросмотра `.md`-файла пространства (split view, без модальных окон). */
export function FilePreviewPane({
  path,
  spaceId,
  onClose,
  onOpenExternal,
  onSave,
}: {
  path: string;
  spaceId?: string;
  onClose: () => void;
  onOpenExternal?: () => void;
  onSave?: () => void;
}) {
  const t = useT();
  const [state, setState] = useState<PreviewState>({ status: "loading" });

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
    const req = api()?.readSpaceMarkdown?.(path, spaceId);
    if (!req) {
      setState({ status: "error", code: "failed" });
      return () => {
        cancelled = true;
      };
    }
    void req.then(
      (r) => {
        if (cancelled) return;
        if (r.ok) setState({ status: "ready", text: r.value });
        else setState({ status: "error", code: r.error.code });
      },
      () => {
        if (!cancelled) setState({ status: "error", code: "failed" });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [path, spaceId]);

  return (
    <aside
      aria-label={fileName(path)}
      data-testid="file-preview-pane"
      className="flex h-full min-h-0 w-[60%] min-w-[320px] shrink-0 flex-col border-s border-border bg-card"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3">
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-sm font-semibold tracking-tight" data-testid="md-preview-title">
            {fileName(path)}
          </h2>
          <p className="truncate text-xs text-muted-foreground" title={path} data-testid="md-preview-path">
            {path}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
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
      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4 text-sm leading-relaxed">
        {state.status === "loading" ? (
          <div className="flex justify-center py-8" data-testid="md-preview-loading">
            <SpiralMark spin className="h-5 w-5" />
          </div>
        ) : state.status === "error" ? (
          <p className="text-sm text-red-300" data-testid="md-preview-error">
            {previewErrorMessage(state.code, t)}
          </p>
        ) : (
          <div data-testid="md-preview-content">
            <Markdown text={state.text} openLink={(url) => void api()?.openLink(url)} />
          </div>
        )}
      </div>
    </aside>
  );
}
