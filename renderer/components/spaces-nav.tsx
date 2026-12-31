"use client";

import { useEffect, useState, useRef, type FormEvent } from "react";
import { Plus, Users } from "lucide-react";
import { api, type SpaceSummary } from "@/lib/api";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { usePagePreviewOcclude } from "@/components/page-preview-occlusion";
import { Button } from "@/components/ui/button";

/** Shared spaces sidebar and modal for creating a new space. */
export function SpacesNav({
  online,
  activeSpaceId,
  canCreate,
  version = 0,
  unreadBySpace,
  onPrepare,
  onSelect,
  onSpacesChange,
}: {
  online: boolean;
  activeSpaceId: string | null;
  canCreate: boolean;
  version?: number;
  unreadBySpace?: Readonly<Record<string, { unreadCount: number; unreadMentions: number }>>;
  onSpacesChange?: (spaces: SpaceSummary[]) => void;
  onPrepare?: (spaceId: string) => void;
  onSelect: (spaceId: string) => void;
}) {
  const t = useT();
  const [loaded, setSpaces] = useState<SpaceSummary[]>();
  const spaces = loaded ?? [];
  useEffect(() => { if (loaded) onSpacesChange?.(loaded); }, [onSpacesChange, loaded]);
  const [modalOpen, setModalOpen] = useState(false);
  usePagePreviewOcclude(modalOpen);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const hover = useRef<number | undefined>(undefined);
  const cancelHover = () => window.clearTimeout(hover.current);
  useEffect(() => () => window.clearTimeout(hover.current), [online, version, activeSpaceId]);
  const generation = useRef(0);
  useEffect(() => {
    if (!online) return;
    let pending = false;
    const refresh = async () => {
      if (pending) return;
      const seq = ++generation.current;
      pending = true;
      try {
        const r = await api()?.listSpaces();
        if (r?.ok && seq === generation.current) setSpaces(r.value);
      } catch {
        // Preserve the last known list on a temporary connection failure.
      } finally {
        pending = false;
      }
    };
    const visible = () => {
      if (!document.hidden) void refresh();
    };
    void refresh();
    const timer = window.setInterval(visible, 30_000);
    window.addEventListener("focus", visible);
    document.addEventListener("visibilitychange", visible);
    return () => {
      generation.current++;
      window.clearInterval(timer);
      window.removeEventListener("focus", visible);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [online, version]);

  const submitCreate = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = title.trim();
    if (!trimmed || creating) return;
    setCreating(true);
    setError(null);
    const res = await api()?.createSpace({ title: trimmed, ...(description.trim() ? { description: description.trim() } : {}) });
    setCreating(false);
    if (res?.ok) {
      generation.current++;
      const created = res.value;
      const summary: SpaceSummary = {
        id: created.id,
        ...(created.slug ? { slug: created.slug } : {}),
        title: created.title,
        description: created.description,
        status: created.status,
        role: created.role,
        unreadCount: 0,
        activeRunsCount: 0,
      };
      setSpaces((prev) => (prev?.some((s) => s.id === summary.id) ? prev : [...(prev ?? []), summary]));
      setTitle("");
      setDescription("");
      setModalOpen(false);
      onSelect(created.id);
    } else if (res) {
      setError(res.error.message || t("Не удалось создать пространство."));
    }
  };

  return (
    <div data-testid="spaces-nav" className="space-y-1.5">
      <div className="flex items-center justify-between px-3">
        <p className="text-xs text-muted-foreground light:font-semibold light:text-foreground">{t("Пространства")}</p>
        <button
          type="button"
          disabled={!canCreate}
          onClick={() => {
            if (!canCreate) return;
            setError(null);
            setModalOpen(true);
          }}
          data-atlas="new-space" data-testid="space-create-btn"
          title={canCreate ? t("Новое пространство") : t("Нет права создавать пространства")}
          aria-label={canCreate ? t("Новое пространство") : t("Нет права создавать пространства")}
          className="rounded-full p-1 text-muted-foreground transition-[background-color,color,transform] duration-500 hover:rotate-90 hover:bg-primary hover:text-primary-foreground disabled:pointer-events-none disabled:opacity-40"
        >
          <Plus className="h-3.5 w-3.5" />
        </button>
      </div>
      {!canCreate ? (
        <p className="px-3 text-[11px] text-muted-foreground" data-testid="space-create-hint">
          {t("Создание пространств недоступно")}
        </p>
      ) : null}

      {spaces.length === 0 ? (
        <p className="px-3 py-1 text-sm text-muted-foreground" data-testid="spaces-empty">
          {t("Нет пространств")}
        </p>
      ) : (
        spaces.map((sp) => {
          const active = activeSpaceId === sp.id;
          const live = unreadBySpace?.[sp.id];
          const unreadCount = live !== undefined ? live.unreadCount : sp.unreadCount;
          const unreadMentions = live?.unreadMentions ?? 0;
          return (
            <button
              key={sp.id}
              type="button"
              onPointerEnter={() => {
                cancelHover();
                if (!active && online && onPrepare) hover.current = window.setTimeout(() => onPrepare(sp.id), 110);
              }}
              onPointerLeave={cancelHover}
              onClick={() => { cancelHover(); onSelect(sp.id); }}
              data-manual-nav data-testid="space-nav-item"
              data-space-id={sp.id}
              aria-current={active ? "page" : undefined}
              className={cn(
                "nav-item nav-entry flex h-8 w-full items-center gap-2 rounded-lg px-3 text-start text-sm transition-colors",
                active ? "bg-accent text-accent-foreground" : "text-foreground/75 hover:bg-accent/50 hover:text-foreground",
              )}
            >
              <Users className="h-3.5 w-3.5 shrink-0 dark:text-muted-foreground" />
              <span className={cn("min-w-0 flex-1 truncate", unreadCount > 0 && !active && "font-semibold text-foreground")}>{sp.title}</span>
              {unreadMentions > 0 ? (
                <span data-testid="space-mentions-badge" className="shrink-0 rounded-full bg-sky-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-info">
                  @
                </span>
              ) : null}
              {unreadCount > 0 ? (
                <span data-testid="space-badge" className="shrink-0 min-w-[18px] rounded-full bg-sky-700 px-1.5 py-0.5 text-center text-[10px] font-semibold tabular-nums text-white">
                  {unreadCount}
                </span>
              ) : null}
            </button>
          );
        })
      )}

      {modalOpen ? (
        <div className="fixed inset-0 z-50 grid place-items-center bg-black/60 p-4" role="dialog" aria-modal="true" data-testid="create-space-modal">
          <form onSubmit={(e) => void submitCreate(e)} className="w-full max-w-md space-y-4 rounded-2xl border border-border bg-card p-6 shadow-2xl">
            <h2 className="text-lg font-semibold tracking-tight">{t("Новое пространство")}</h2>
            <div className="space-y-1.5">
              <label htmlFor="create-space-title" className="block text-xs text-muted-foreground">
                {t("Название")}
              </label>
              <input
                id="create-space-title"
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                required
                placeholder={t("Например, Отдел продаж")}
                data-testid="create-space-title"
                className="h-9 w-full rounded-xl border border-input bg-background px-3 text-sm outline-none focus:border-foreground/40"
              />
            </div>
            <div className="space-y-1.5">
              <label htmlFor="create-space-description" className="block text-xs text-muted-foreground">
                {t("Описание")}
              </label>
              <textarea
                id="create-space-description"
                rows={2}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder={t("Кратко о целях команды (необязательно)")}
                data-testid="create-space-description"
                className="w-full resize-none rounded-xl border border-input bg-background p-3 text-sm outline-none focus:border-foreground/40"
              />
            </div>
            {error ? (
              <p className="text-xs text-danger" data-testid="create-space-error">
                {error}
              </p>
            ) : null}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => setModalOpen(false)} disabled={creating} data-testid="create-space-cancel">
                {t("Отмена")}
              </Button>
              <Button type="submit" disabled={creating || !title.trim()} data-testid="create-space-submit">
                {t("Создать")}
              </Button>
            </div>
          </form>
        </div>
      ) : null}
    </div>
  );
}
