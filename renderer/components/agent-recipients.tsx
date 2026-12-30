import { ArrowRight, Bot } from "lucide-react";
import { useT } from "@/lib/i18n";
import { OrchestratorAvatar } from "./user-avatar";
import type { Reference } from "./thread-references";

export const ATLAS_ID = "harness";

export function AgentRecipients({ ids, references }: {
  ids?: readonly string[];
  references?: ReadonlyMap<string, Reference>;
}) {
  const t = useT();
  if (!ids?.length) return null;
  return (
    <span data-testid="agent-recipients" className="inline-flex max-w-full flex-wrap items-center gap-1">
      <ArrowRight aria-hidden="true" className="size-3.5 text-muted-foreground rtl:rotate-180" />
      <span className="sr-only">{t("Для агента:")} </span>
      {ids.map((id) => {
        const name = id === ATLAS_ID ? t("Атлас") : references?.get("@" + id)?.label ?? "@" + id;
        return (
          <span key={id} title={name} className="inline-flex max-w-full items-center gap-1 rounded-full bg-brand/10 px-2 py-0.5 text-xs font-medium text-brand">
            {id === ATLAS_ID ? <OrchestratorAvatar size="xs" /> : <Bot aria-hidden="true" className="size-3.5 shrink-0" />}
            <span className="truncate">{name}</span>
          </span>
        );
      })}
    </span>
  );
}
