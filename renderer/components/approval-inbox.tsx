"use client";

import { useState } from "react";
import { ArrowUpRight, CheckCheck, ShieldCheck, UserPlus, ListChecks } from "lucide-react";
import { api, type SpaceSummary } from "@/lib/api";
import { useI18n } from "@/lib/i18n";
import type { InboxItem, InviteDecision } from "../../src/shared/approval-inbox";
import type {useReviews} from "@/lib/use-reviews";
import { Button } from "./ui/button";
import { Page } from "./page";


const outcomes = { approved: "разрешено", rejected: "отклонено", withdrawn: "снято", expired: "истекло" };
const tabs = ["Требуют моего решения", "Ожидаю согласования", "История"] as const;

export function ApprovalList({
  items,
  reviews,
  spaces,
  go,
}: {
  items: readonly InboxItem[];
  reviews: ReturnType<typeof useReviews>;
  spaces?: SpaceSummary[];
  go: (spaceId: string, threadId?: string) => void;
}) {
  const { t, locale } = useI18n();
  const [tab, setTab] = useState(0);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState(false);
  const [confirm, setConfirm] = useState("");
  const when = (date: string) => new Date(date).toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" });
  async function decide(id: string, action: () => Promise<{ ok: boolean } | undefined> | undefined) {
    setError(false);
    setBusy(id);
    try {
      if (!(await action())?.ok) throw new Error();
    } catch {
      setError(true);
    } finally {
      setConfirm("");
      setBusy("");
      window.dispatchEvent(new Event("reviews.refresh"));
    }
  }
  const requests = items.filter((a) => tab === (a.outcome ? 2 : 0)).sort((a, b) => b.at.localeCompare(a.at));
  const invites = reviews?.invites.filter((r) => tab === (r.status === "pending" ? (r.forMe ? 0 : 1) : 2)) ?? [];
  const jobs = tab === 0 ? (reviews?.jobs ?? []) : [];
  const card = "flex flex-wrap items-center gap-4 rounded-2xl border border-border bg-card p-4 text-sm";
  const detail = "mt-1 text-xs leading-5 text-muted-foreground";
  return (
    <Page testId="approval-list" title={t("Согласования")} wide>
      <div className="flex flex-wrap gap-1 border-b border-border pb-2">
        {tabs.map((label, index) => (
          <button
            type="button"
            key={label}
            aria-pressed={tab === index}
            onClick={() => {
              setTab(index);
              setConfirm("");
              setError(false);
            }}
            className="rounded-lg px-3 py-2 text-sm text-muted-foreground hover:bg-accent/50 aria-pressed:bg-accent aria-pressed:text-foreground"
          >
            {t(label)}
          </button>
        ))}
      </div>
      {(reviews?.failed || error) && (
        <p role="alert" className="text-sm text-destructive">
          {t(error ? "Запрос больше недоступен." : "Не удалось обновить поручения")}
        </p>
      )}
      <div className="space-y-3">
        {requests.map((a) => {
          const name = spaces?.find((s) => s.id === a.spaceId)?.title ?? a.spaceTitle ?? a.spaceId;
          return (
            <article key={a.requestId} className={card}>
              <ShieldCheck className="size-5 text-brand" />
              <div className="min-w-0 flex-1 break-words">
                <div className="font-medium">
                  {a.agent?.id === "harness" ? t("Атлас") : a.agent?.id} · <span dir="ltr">{a.tool}</span>
                </div>
                <div className={detail}>
                  {a.spaceId ? (
                    <button type="button" onClick={() => go(a.spaceId!, a.threadId)} className="inline-flex items-center gap-1 hover:underline">
                      {name} / {a.threadTitle ?? a.threadId}
                      <ArrowUpRight className="size-3" />
                    </button>
                  ) : (
                    t("Личный диалог")
                  )}{" "}
                  · {when(a.at)}
                </div>
                {a.expiresAt && !a.outcome && (
                  <div className={detail}>
                    {t("Действует до")} {when(a.expiresAt)}
                  </div>
                )}
              </div>
              {a.outcome ? <span>{t(outcomes[a.outcome])}</span> : <Button onClick={() => void api()?.openApproval(a.requestId)}>{t("Рассмотреть")}</Button>}
            </article>
          );
        })}
        {invites.map((r) => {
          const act = (decision: InviteDecision["decision"]) => void decide(r.id, () => api()?.reviewInvitation({ spaceId: r.spaceId, requestId: r.id, decision }));
          return (
            <article key={r.id} className={card}>
              <UserPlus className="size-5 text-brand" />
              <div className="min-w-48 flex-1 break-words">
                <b>{r.title}</b> · {t("Приглашение в пространство")}
                <div className="mt-1">
                  {r.target} · {t(r.role === "editor" ? "Редактор" : "Наблюдатель")}
                </div>
                <div className={detail}>
                  {r.requester} → {r.reviewer} · {when(r.decidedAt ?? r.createdAt)}
                </div>
                {r.status === "pending" && (
                  <div className={detail}>
                    {t("Действует до")} {when(r.expiresAt)}
                  </div>
                )}
              </div>
              {r.status !== "pending" ? (
                <span>{t(outcomes[r.status])}</span>
              ) : r.forMe ? (
                <>
                  <Button variant="outline" disabled={!!busy} onClick={() => act("reject")}>
                    {t("Отклонить")}
                  </Button>
                  <Button disabled={!!busy} onClick={() => act("approve")}>
                    {t("Пригласить")}
                  </Button>
                </>
              ) : (
                <Button variant="outline" disabled={!!busy} onClick={() => act("withdraw")}>
                  {t("Отозвать")}
                </Button>
              )}
            </article>
          );
        })}
        {jobs.map((j) => (
          <article key={j.id} className={card}>
            <ListChecks className="size-5 text-brand" />
            <div className="min-w-0 flex-1 break-words">
              <b>Jobs · {j.title}</b>
              <div className={detail}>
                {t("Записать")} {j.approval?.value} → {j.approval?.destination} / {j.source?.object}
              </div>
            </div>
            {confirm === j.id + "-" + j.revision ? (
              <>
                <Button variant="outline" onClick={() => setConfirm("")}>
                  {t("Отмена")}
                </Button>
                <Button disabled={!!busy} onClick={() => void decide(j.id, () => api()?.controlRecurring({ id: j.id, revision: j.revision, command: "approve" }))}>
                  {t("Подтвердить")}
                </Button>
              </>
            ) : (
              <Button onClick={() => setConfirm(j.id + "-" + j.revision)}>{t("Рассмотреть")}</Button>
            )}
          </article>
        ))}
        {!requests.length && !invites.length && !jobs.length && (
          <div className="flex flex-col items-center gap-3 py-14 text-center text-sm text-muted-foreground">
            <CheckCheck className="size-8 text-brand" />
            {t(!reviews ? "Загрузка…" : tab === 0 ? "Нет запросов, ожидающих решения." : tab === 1 ? "Нет отправленных запросов" : "История пока пуста")}
          </div>
        )}
      </div>
    </Page>
  );
}
