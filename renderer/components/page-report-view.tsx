"use client";

import { AlertTriangle, CheckCircle2, Eye, Layers, RefreshCw, ShieldCheck, XCircle } from "lucide-react";
import { PAGE_STATUS_LABELS, pageKindLabel, type ArtifactPageMeta, type ArtifactPageStatus, type PageVerificationReport } from "../../src/shared/page-agent";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { SpiralMark } from "@/components/ui/spring-logo";

function statusTone(status: ArtifactPageStatus): string {
  switch (status) {
    case "passed":
      return "border-emerald-500/30 bg-emerald-500/10 text-emerald-300";
    case "passed_with_warnings":
      return "border-amber-500/30 bg-amber-500/10 text-amber-200";
    case "best_effort":
      return "border-orange-500/30 bg-orange-500/10 text-orange-200";
  }
}

function formatBytes(bytes: number | undefined, t: ReturnType<typeof useT>): string | null {
  if (bytes === undefined) return null;
  if (bytes < 1024) return t("{n} Б", { n: bytes });
  if (bytes < 1024 * 1024) return t("{n} КБ", { n: Math.round(bytes / 1024) });
  return t("{n} МБ", { n: (bytes / 1024 / 1024).toFixed(1) });
}

function issueText(issue: string | { id?: string; severity?: string; impact?: string; rule?: string; message?: string; description?: string; help?: string; detail?: string }): string {
  if (typeof issue === "string") return issue;
  const parts = [issue.rule ?? issue.id, issue.message ?? issue.description ?? issue.help ?? issue.detail].filter(Boolean);
  return parts.join(": ") || "—";
}

function findingText(finding: string | { severity?: string; area?: string; message?: string; detail?: string }): string {
  if (typeof finding === "string") return finding;
  const prefix = [finding.area, finding.severity].filter(Boolean).join(" · ");
  const body = finding.message ?? finding.detail ?? "";
  return prefix && body ? `${prefix}: ${body}` : body || prefix || "—";
}

/**
 * Inline verification report view rendered inside the 60% right split pane (`FilePreviewPane`).
 * Never renders a modal (`role="dialog"` / `fixed inset-0`), and renders all untrusted `.report.json` strings as plain text.
 */
export function PageReportView({
  report,
  loading,
  error,
  pageMeta,
  electronVersion,
  onRetry,
}: {
  report: PageVerificationReport | null;
  loading: boolean;
  error: string | null;
  pageMeta?: ArtifactPageMeta;
  electronVersion?: string;
  onRetry?: () => void;
}) {
  const t = useT();

  if (loading) {
    return (
      <div className="flex h-full items-center justify-center p-6" data-testid="page-report-loading">
        <SpiralMark spin className="h-5 w-5" />
      </div>
    );
  }

  if (error || !report) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center" data-testid="page-report-error">
        <AlertTriangle className="h-6 w-6 text-amber-300" />
        <p className="max-w-md text-sm text-muted-foreground">{error ?? t("Отчёт проверки недоступен или повреждён.")}</p>
        {onRetry ? (
          <Button variant="outline" onClick={onRetry} data-testid="page-report-retry" className="h-8 px-3 text-xs">
            <RefreshCw className="h-3.5 w-3.5" /> {t("Повторить")}
          </Button>
        ) : null}
      </div>
    );
  }

  const effectiveStatus = report.status ?? pageMeta?.status;
  const effectiveKind = report.kind ?? report.manifest?.kind ?? pageMeta?.kind;
  const reportElectron = report.build?.electron ?? report.electron ?? pageMeta?.electron;
  const checkEntries = report.checks?.viewports ?? report.checks?.results ?? [];
  const axe = report.checks?.axe;
  const behave = report.behave;
  const visual = report.visual;
  const sizeLabel = formatBytes(report.build?.bytes, t);

  return (
    <div className="h-full overflow-y-auto px-5 py-4 text-sm" data-testid="page-report-view">
      <div className="space-y-4">
        {/* Summary overview */}
        <section className="rounded-xl border border-border bg-background/60 p-4" data-testid="report-summary">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold">{report.manifest?.title ?? report.title ?? t("Сводка проверки")}</h3>
              {report.manifest?.description ? (
                <p className="mt-0.5 text-xs text-muted-foreground">{report.manifest.description}</p>
              ) : null}
            </div>
            {effectiveStatus ? (
              <span
                data-testid="report-status-badge"
                data-status={effectiveStatus}
                className={cn("inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-medium", statusTone(effectiveStatus))}
              >
                <ShieldCheck className="h-3.5 w-3.5" />
                {t(PAGE_STATUS_LABELS[effectiveStatus])}
              </span>
            ) : null}
          </div>

          <dl className="mt-3 grid grid-cols-2 gap-3 text-xs sm:grid-cols-4">
            <div className="rounded-lg border border-border/70 bg-card/60 px-3 py-2">
              <dt className="text-muted-foreground">{t("Тип страницы")}</dt>
              <dd className="mt-0.5 font-medium" data-testid="report-kind">
                {t(pageKindLabel(effectiveKind))}
              </dd>
            </div>
            {report.iterations !== undefined ? (
              <div className="rounded-lg border border-border/70 bg-card/60 px-3 py-2">
                <dt className="text-muted-foreground">{t("Итерации")}</dt>
                <dd className="mt-0.5 font-mono font-medium" data-testid="report-iterations">
                  {report.maxIterations !== undefined ? `${report.iterations} / ${report.maxIterations}` : String(report.iterations)}
                </dd>
              </div>
            ) : null}
            {reportElectron ? (
              <div className="rounded-lg border border-border/70 bg-card/60 px-3 py-2">
                <dt className="text-muted-foreground">{t("Версия Electron")}</dt>
                <dd className="mt-0.5 font-mono font-medium" data-testid="report-electron">
                  {reportElectron}
                  {electronVersion && electronVersion !== reportElectron ? ` (${electronVersion})` : ""}
                </dd>
              </div>
            ) : null}
            {sizeLabel || report.build?.sandboxVersion ? (
              <div className="rounded-lg border border-border/70 bg-card/60 px-3 py-2">
                <dt className="text-muted-foreground">{t("Сборка")}</dt>
                <dd className="mt-0.5 font-mono font-medium" data-testid="report-build">
                  {[sizeLabel, report.build?.sandboxVersion ? `v${report.build.sandboxVersion}` : null].filter(Boolean).join(" · ")}
                </dd>
              </div>
            ) : null}
          </dl>
        </section>

        {/* Layout & axe checks */}
        {report.checks ? (
          <section className="rounded-xl border border-border bg-background/60 p-4" data-testid="report-checks">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                <Layers className="h-3.5 w-3.5" /> {t("Проверки вёрстки и доступности")}
              </h3>
              <div className="flex items-center gap-2 text-xs">
                {report.checks.errors !== undefined ? (
                  <span className={cn("font-mono", report.checks.errors > 0 ? "text-red-300" : "text-emerald-300")}>
                    {t("Ошибки: {n}", { n: report.checks.errors })}
                  </span>
                ) : null}
                {report.checks.warnings !== undefined ? (
                  <span className={cn("font-mono", report.checks.warnings > 0 ? "text-amber-200" : "text-muted-foreground")}>
                    {t("Предупреждения: {n}", { n: report.checks.warnings })}
                  </span>
                ) : null}
              </div>
            </div>

            {axe ? (
              <div className="mt-3 rounded-lg border border-border/70 bg-card/60 px-3 py-2 text-xs" data-testid="report-axe">
                <div className="flex flex-wrap items-center gap-3">
                  <span className="font-medium">axe-core</span>
                  {axe.violations !== undefined ? (
                    <span className={cn("font-mono", axe.violations > 0 ? "text-red-300" : "text-emerald-300")}>
                      {t("Нарушения: {n}", { n: axe.violations })}
                    </span>
                  ) : null}
                  {axe.passes !== undefined ? (
                    <span className="font-mono text-muted-foreground">{t("Пройдено: {n}", { n: axe.passes })}</span>
                  ) : null}
                </div>
                {axe.issues && axe.issues.length > 0 ? (
                  <ul className="mt-2 space-y-1 text-muted-foreground">
                    {axe.issues.map((iss, idx) => (
                      <li key={idx} className="break-words">
                        • {issueText(iss)}
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>
            ) : null}

            {checkEntries.length > 0 ? (
              <ul className="mt-3 space-y-2" data-testid="report-check-list">
                {checkEntries.map((item, idx) => {
                  const passed = item.pass ?? item.ok ?? (item.status ? item.status === "passed" || item.status === "ok" : undefined);
                  const label = item.name ?? item.viewport ?? item.id ?? `#${idx + 1}`;
                  const dims = item.width && item.height ? `${item.width}×${item.height}` : null;
                  return (
                    <li key={idx} className="rounded-lg border border-border/70 bg-card/60 px-3 py-2 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="flex items-center gap-1.5 font-medium">
                          {passed === false ? (
                            <XCircle className="h-3.5 w-3.5 shrink-0 text-red-400" />
                          ) : (
                            <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                          )}
                          <span>{label}</span>
                          {dims ? <span className="font-mono text-muted-foreground">{dims}</span> : null}
                        </span>
                        <span className="flex flex-wrap items-center gap-2 font-mono text-[11px] text-muted-foreground">
                          {item.errors !== undefined ? <span>{t("Ошибки: {n}", { n: item.errors })}</span> : null}
                          {item.warnings !== undefined ? <span>{t("Предупреждения: {n}", { n: item.warnings })}</span> : null}
                          {item.axeViolations !== undefined ? <span>axe: {item.axeViolations}</span> : null}
                        </span>
                      </div>
                      {item.detail ?? item.message ? (
                        <p className="mt-1 break-words text-muted-foreground">{item.detail ?? item.message}</p>
                      ) : null}
                      {item.issues && item.issues.length > 0 ? (
                        <ul className="mt-1 space-y-0.5 text-muted-foreground">
                          {item.issues.map((iss, j) => (
                            <li key={j} className="break-words">
                              • {issueText(iss)}
                            </li>
                          ))}
                        </ul>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            ) : null}
          </section>
        ) : null}

        {/* Behavioral scenarios */}
        {behave ? (
          <section className="rounded-xl border border-border bg-background/60 p-4" data-testid="report-behave">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{t("Поведенческие сценарии")}</h3>
              {behave.passed !== undefined || behave.failed !== undefined ? (
                <span className="font-mono text-xs text-muted-foreground">
                  {t("Пройдено: {n}", { n: behave.passed ?? 0 })}
                  {behave.failed !== undefined ? ` · ${t("Ошибки: {n}", { n: behave.failed })}` : ""}
                </span>
              ) : null}
            </div>
            {behave.scenarios && behave.scenarios.length > 0 ? (
              <ul className="mt-3 space-y-1.5">
                {behave.scenarios.map((sc, idx) => {
                  const ok = sc.pass ?? sc.ok ?? sc.status === "passed";
                  return (
                    <li key={idx} className="rounded-lg border border-border/70 bg-card/60 px-3 py-2 text-xs">
                      <div className="flex items-center gap-1.5 font-medium">
                        {ok ? (
                          <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                        ) : (
                          <XCircle className="h-3.5 w-3.5 shrink-0 text-red-400" />
                        )}
                        <span className="break-words">{sc.name}</span>
                      </div>
                      {sc.detail ?? sc.error ? (
                        <p className="mt-1 break-words text-muted-foreground">{sc.detail ?? sc.error}</p>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            ) : null}
          </section>
        ) : null}

        {/* Visual / VLM review */}
        {visual ? (
          <section className="rounded-xl border border-border bg-background/60 p-4" data-testid="report-visual">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                <Eye className="h-3.5 w-3.5" /> {t("Визуальная оценка VLM")}
              </h3>
              {visual.overall !== undefined ? (
                <span
                  data-testid="report-vlm-overall"
                  className={cn(
                    "rounded-full border px-2 py-0.5 font-mono text-xs font-medium",
                    visual.pass === false ? "border-amber-500/30 bg-amber-500/10 text-amber-200" : "border-emerald-500/30 bg-emerald-500/10 text-emerald-300",
                  )}
                >
                  {visual.overall.toFixed(1)} / 5
                </span>
              ) : null}
            </div>
            {visual.summary ? <p className="mt-2 break-words text-xs text-foreground/85">{visual.summary}</p> : null}
            {visual.scores && Object.keys(visual.scores).length > 0 ? (
              <dl className="mt-3 grid grid-cols-2 gap-2 text-xs">
                {Object.entries(visual.scores).map(([k, v]) => (
                  <div key={k} className="flex items-center justify-between rounded-lg border border-border/70 bg-card/60 px-2.5 py-1.5">
                    <dt className="truncate text-muted-foreground">{k}</dt>
                    <dd className="ms-2 shrink-0 font-mono font-medium">{v.toFixed(1)}</dd>
                  </div>
                ))}
              </dl>
            ) : null}
            {visual.criteria && visual.criteria.length > 0 ? (
              <ul className="mt-3 space-y-1.5 text-xs">
                {visual.criteria.map((c, idx) => (
                  <li key={idx} className="rounded-lg border border-border/70 bg-card/60 px-3 py-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium">{c.name}</span>
                      <span className="font-mono">{c.score.toFixed(1)} / 5</span>
                    </div>
                    {c.comment ? <p className="mt-1 break-words text-muted-foreground">{c.comment}</p> : null}
                  </li>
                ))}
              </ul>
            ) : null}
            {visual.findings && visual.findings.length > 0 ? (
              <ul className="mt-3 space-y-1 text-xs text-muted-foreground" data-testid="report-visual-findings">
                {visual.findings.map((f, idx) => (
                  <li key={idx} className="break-words">
                    • {findingText(f)}
                  </li>
                ))}
              </ul>
            ) : null}
          </section>
        ) : null}
      </div>
    </div>
  );
}
