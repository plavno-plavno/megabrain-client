"use client";

import { useCallback, useEffect, useState } from "react";
import { approvalApi, type ApprovalView } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { FileUp, ShieldCheck } from "lucide-react";

const size = (n: number) => (n < 1024 ? `${n} Б` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} КБ` : `${(n / 1024 / 1024).toFixed(1)} МБ`);

/** Окно согласования: фактические параметры вызова, область одобрения, одно решение. */
export function ApprovalScreen() {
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
    await approvalApi()?.decide(d);
    load();
  };

  if (view === undefined) return null;
  if (view === null) return <main className="grid h-full place-items-center bg-background p-6 text-sm text-muted-foreground">Нет запросов, ожидающих решения.</main>;
  return (
    <main className="flex h-full flex-col gap-5 bg-background p-6 text-foreground" data-testid="approval">
      {view.kind === "server" ? (
        <>
          <div className="flex items-center gap-3">
            <span className="grid h-10 w-10 place-items-center rounded-xl bg-brand/15 text-brand">
              <ShieldCheck className="h-5 w-5" />
            </span>
            <h1 className="font-serif text-xl tracking-tight">Агент просит разрешения</h1>
          </div>
          <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-2.5 rounded-2xl border border-border bg-card/60 px-5 py-4 text-sm">
            <dt className="text-muted-foreground">Инструмент</dt>
            <dd data-testid="approval-tool" className="font-mono">
              {view.tool}
            </dd>
            {view.agent ? (
              <>
                <dt className="text-muted-foreground">Агент</dt>
                <dd>{view.agent}</dd>
              </>
            ) : null}
            <dt className="text-muted-foreground">Область</dt>
            <dd data-testid="approval-scope">{view.scope === "session" ? "Разрешение действует до конца этого запуска агента" : "Только этот вызов"}</dd>
          </dl>
          <div>
            <p className="mb-1 text-sm text-muted-foreground">Параметры вызова</p>
            <pre data-testid="approval-args" className="max-h-72 overflow-auto rounded-xl border border-border bg-sidebar p-4 font-mono text-xs whitespace-pre-wrap">
              {view.args}
            </pre>
          </div>
        </>
      ) : (
        <>
          <div className="flex items-center gap-3">
            <span className="grid h-10 w-10 place-items-center rounded-xl bg-brand/15 text-brand">
              <FileUp className="h-5 w-5" />
            </span>
            <h1 className="font-serif text-xl tracking-tight">Отправить файл в пространство?</h1>
          </div>
          <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-2.5 rounded-2xl border border-border bg-card/60 px-5 py-4 text-sm">
            <dt className="text-muted-foreground">Файл</dt>
            <dd data-testid="approval-path" className="font-mono break-all">
              {view.absPath}
            </dd>
            <dt className="text-muted-foreground">Папка</dt>
            <dd>{view.rootName}</dd>
            <dt className="text-muted-foreground">Размер</dt>
            <dd data-testid="approval-size">{size(view.size)}</dd>
            <dt className="text-muted-foreground">Куда</dt>
            <dd data-testid="approval-target" className="font-mono">
              {view.target}
            </dd>
          </dl>
        </>
      )}
      <div className="mt-auto flex justify-end gap-2">
        <Button variant="outline" className="h-10 rounded-xl px-5" disabled={busy} onClick={() => void decide("reject")} data-testid="approval-reject">
          Отклонить
        </Button>
        <Button className="h-10 rounded-xl px-5" disabled={busy} onClick={() => void decide("approve")} data-testid="approval-approve">
          Разрешить
        </Button>
      </div>
    </main>
  );
}
