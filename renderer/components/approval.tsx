"use client";

import { useCallback, useEffect, useState } from "react";
import { approvalApi, type ApprovalView } from "@/lib/api";
import { Button } from "@/components/ui/button";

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
  if (view === null) return <main className="p-6 text-muted-foreground">Нет запросов, ожидающих решения.</main>;
  return (
    <main className="flex h-full flex-col gap-4 p-6" data-testid="approval">
      {view.kind === "server" ? (
        <>
          <h1 className="text-lg font-semibold">Агент просит разрешения</h1>
          <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-2 text-sm">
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
            <pre data-testid="approval-args" className="max-h-72 overflow-auto rounded bg-muted p-3 font-mono text-xs whitespace-pre-wrap">
              {view.args}
            </pre>
          </div>
        </>
      ) : (
        <>
          <h1 className="text-lg font-semibold">Отправить файл в пространство?</h1>
          <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-2 text-sm">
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
        <Button variant="outline" disabled={busy} onClick={() => void decide("reject")} data-testid="approval-reject">
          Отклонить
        </Button>
        <Button disabled={busy} onClick={() => void decide("approve")} data-testid="approval-approve">
          Разрешить
        </Button>
      </div>
    </main>
  );
}
