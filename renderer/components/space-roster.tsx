"use client";

import { Bot, Plug, ShieldAlert, ShieldCheck } from "lucide-react";
import type { SpaceAgentView, SpaceConnectionView } from "@/lib/api";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { OrchestratorAvatar } from "./user-avatar";
import { Page } from "@/components/page";

/** Registry of agents and MCP connections bound to the shared space. */
export function SpaceRosterPage({
  agents,
  connections,
}: {
  spaceId: string;
  agents: readonly SpaceAgentView[];
  connections: readonly SpaceConnectionView[];
}) {
  const t = useT();

  return (
    <Page testId="space-roster" title={t("Агенты и MCP")} lead={t("Агенты и внешние подключения, доступные участникам этого пространства.")}>
      <section className="space-y-3" data-testid="roster-agents">
        <h2 className="text-sm font-medium text-foreground/85">{t("Агенты")}</h2>
        {agents.length === 0 ? (
          <p className="rounded-2xl border border-border bg-card px-5 py-4 text-sm text-muted-foreground">{t("К этому пространству пока не привязаны агенты.")}</p>
        ) : (
          <ul className="overflow-hidden rounded-2xl border border-border bg-card">
            {agents.map((a) => (
              <li key={a.agentId} data-testid="roster-agent" className="flex items-center gap-3 border-b border-border px-5 py-3.5 last:border-b-0">
                <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-brand/15 text-brand">
                  {a.agentId === "harness" ? <OrchestratorAvatar /> : <Bot className="h-4 w-4" />}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">{a.agentId === "harness" ? t("Атлас") : a.title}</p>
                  <p className="truncate font-mono text-xs text-muted-foreground">
                    @{a.agentId === "harness" ? "Atlas" : a.agentId}
                    {a.currentVersion ? ` · v${a.currentVersion}` : ""}
                  </p>
                </div>
                <span
                  className={cn(
                    "rounded-full px-2.5 py-0.5 text-xs",
                    a.status === "active" ? "bg-emerald-500/15 text-success" : "bg-muted text-muted-foreground",
                  )}
                >
                  {a.status === "active" ? t("Активен") : t("Остановлен")}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="space-y-3" data-testid="roster-connections">
        <h2 className="text-sm font-medium text-foreground/85">{t("MCP-подключения")}</h2>
        {connections.length === 0 ? (
          <p className="rounded-2xl border border-border bg-card px-5 py-4 text-sm text-muted-foreground">{t("Нет подключённых MCP-источников.")}</p>
        ) : (
          <ul className="overflow-hidden rounded-2xl border border-border bg-card">
            {connections.map((c) => (
              <li key={c.connectionId} data-testid="roster-connection" className="flex items-center gap-3 border-b border-border px-5 py-3.5 last:border-b-0">
                <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-accent text-foreground/80">
                  <Plug className="h-4 w-4" />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">{c.title}</p>
                  <p className="truncate text-xs text-muted-foreground">
                    {c.kind} · {c.status === "open" ? t("Доступно") : t("Закрыто")}
                  </p>
                </div>
                <span
                  data-testid="connection-approval"
                  className={cn(
                    "inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs",
                    c.requiresApproval ? "bg-amber-500/15 text-warning" : "bg-emerald-500/15 text-success",
                  )}
                >
                  {c.requiresApproval ? <ShieldAlert className="h-3 w-3" /> : <ShieldCheck className="h-3 w-3" />}
                  {c.requiresApproval ? t("Требуется согласование") : t("Без согласования")}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </Page>
  );
}
