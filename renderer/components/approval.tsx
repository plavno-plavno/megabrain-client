"use client";

import { WorkspacePlanPreview } from "./workspace-plan";
import { TaskPlanPreview } from "./task-plan";
import { useCallback, useEffect, useState } from "react";
import { approvalApi, type ApprovalView } from "@/lib/api";
import { useLightTheme } from "@/lib/appearance";
import { Button } from "@/components/ui/button";
import { FileUp, ShieldCheck, TriangleAlert } from "lucide-react";
import { useT, type T } from "@/lib/i18n";

const size = (n: number, t: T) => (n < 1024 ? t("{n} Б", { n }) : n < 1024 * 1024 ? t("{n} КБ", { n: (n / 1024).toFixed(1) }) : t("{n} МБ", { n: (n / 1024 / 1024).toFixed(1) }));

/** Approval dialog: actual call arguments, approval scope, single decision. */
export function ApprovalScreen() {
  useLightTheme();
  const t = useT();
  const [view, setView] = useState<ApprovalView | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => {
    void approvalApi()
      ?.current()
      .then((v) => {
        setView(v);
        setBusy(false);
      });
  }, []);
  useEffect(() => {
    load();
    return approvalApi()?.onChange(load);
  }, [load]);

  const decide = async (d: "approve" | "reject") => {
    setBusy(true);
    if (view) await approvalApi()?.decide(d,view.requestId);
    load();
  };

  if (view === undefined) return null;
  if (view === null) return <main className="grid h-full place-items-center bg-background p-6 text-sm text-muted-foreground">{t("Нет запросов, ожидающих решения.")}</main>;
  return (
    <main className="flex h-screen flex-col overflow-hidden bg-background text-foreground" data-testid="approval">
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-6">
        {view.kind === "server" ? (
          <>
            <div className="flex shrink-0 items-center gap-3">
              <span className="grid h-10 w-10 place-items-center rounded-xl bg-brand/15 text-brand">
                <ShieldCheck className="h-5 w-5" />
              </span>
              <h1 className="font-serif text-xl tracking-tight">{t("Агент просит разрешения")}</h1>
            </div>
            {view.reason === "untrusted_context" ? (
              <div
                role="alert"
                data-testid="approval-untrusted-context"
                className="flex shrink-0 items-start gap-3 rounded-2xl border border-amber-500/35 bg-amber-500/12 px-4 py-3 text-sm text-warning"
              >
                <TriangleAlert className="mt-0.5 h-5 w-5 shrink-0" />
                <div className="min-w-0 space-y-1 text-start">
                  <p className="font-semibold text-foreground">{t("В этом ходе агент читал документы из контекста пространства")}</p>
                  <p className="text-xs leading-relaxed text-foreground/85">
                    {t("Перед подтверждением проверьте параметры вызова: текст документов мог повлиять на аргументы внешнего действия.")}
                  </p>
                </div>
              </div>
            ) : null}
            <dl className="grid shrink-0 grid-cols-[max-content_1fr] gap-x-4 gap-y-2.5 rounded-2xl border border-border bg-card/60 px-5 py-4 text-sm">
              {view.spaceName ? (
                <>
                  <dt className="text-muted-foreground">{t("Пространство")}</dt>
                  <dd data-testid="approval-space">{view.spaceName}</dd>
                </>
              ) : null}
              {view.threadName ? (
                <>
                  <dt className="text-muted-foreground">{t("Тред")}</dt>
                  <dd data-testid="approval-thread">{view.threadName}</dd>
                </>
              ) : null}
              {view.initiatedBy ? (
                <>
                  <dt className="text-muted-foreground">{t("Инициатор")}</dt>
                  <dd data-testid="approval-initiator">{view.expiresAt?t("Вы"):view.initiatedBy}</dd>
                </>
              ) : null}
              <dt className="text-muted-foreground">{t("Инструмент")}</dt>
              <dd dir="ltr" data-testid="approval-tool" className="font-mono">
                {view.tool}
              </dd>
              {view.agent ? (
                <>
                  <dt className="text-muted-foreground">{t("Агент")}</dt>
                  <dd>{view.agent}</dd>
                </>
              ) : null}
              <dt className="text-muted-foreground">{t("Область")}</dt>
              {view.expiresAt && <dd>{t("Действует до")} {new Date(view.expiresAt).toLocaleString()}</dd>}
              <dd data-testid="approval-scope">{view.scope === "session" ? t("Разрешение действует до конца этого запуска агента") : t("Только этот вызов")}</dd>
            </dl>
            {view.tool === "workspace_apply" ? <WorkspacePlanPreview args={view.args} /> : view.tool === "create_task" ? <TaskPlanPreview args={view.args} /> : <div className="flex min-h-0 flex-1 flex-col">
              <p className="mb-1 shrink-0 text-sm text-muted-foreground">{t("Параметры вызова")}</p>
              <pre dir="ltr" data-testid="approval-args" className="min-h-24 flex-1 overflow-auto rounded-xl border border-border bg-sidebar p-4 font-mono text-xs whitespace-pre-wrap break-words">
                {view.args}
              </pre>
            </div>}
          </>
        ) : (
          <>
            <div className="flex shrink-0 items-center gap-3">
              <span className="grid h-10 w-10 place-items-center rounded-xl bg-brand/15 text-brand">
                <FileUp className="h-5 w-5" />
              </span>
              <h1 className="font-serif text-xl tracking-tight">{t("Отправить файл в пространство?")}</h1>
            </div>
            <dl className="grid shrink-0 grid-cols-[max-content_1fr] gap-x-4 gap-y-2.5 rounded-2xl border border-border bg-card/60 px-5 py-4 text-sm">
              <dt className="text-muted-foreground">{t("Файл")}</dt>
              <dd dir="ltr" data-testid="approval-path" className="font-mono break-all">
                {view.absPath}
              </dd>
              <dt className="text-muted-foreground">{t("Папка")}</dt>
              <dd>{view.rootName}</dd>
              <dt className="text-muted-foreground">{t("Размер")}</dt>
              <dd data-testid="approval-size">{size(view.size, t)}</dd>
              <dt className="text-muted-foreground">{t("Куда")}</dt>
              <dd dir="ltr" data-testid="approval-target" className="font-mono">
                {view.target}
              </dd>
            </dl>
          </>
        )}
      </div>
      <div className="flex shrink-0 justify-end gap-2 border-t border-border bg-background px-6 py-4" data-testid="approval-actions">
        <Button variant="outline" className="h-10 rounded-xl px-5" disabled={busy} onClick={() => void decide("reject")} data-testid="approval-reject">
          {t("Отклонить")}
        </Button>
        <Button className="h-10 rounded-xl px-5" disabled={busy} onClick={() => void decide("approve")} data-testid="approval-approve">
          {t("Разрешить")}
        </Button>
      </div>
    </main>
  );
}
