import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DialogState } from "../../src/shared/dialog";
import type { SpaceAgentView } from "@/lib/api";
import { SpaceThreadView } from "./space-thread";
import en from "@/lib/i18n/en.json";
import { translate } from "../../src/shared/i18n";
import { formatToolStep, groupDialogItems, ToolActivityLine } from "./tool-activity";

afterEach(() => {
  cleanup();
});

const agents: SpaceAgentView[] = [{ agentId: "harness", title: "Оркестратор", status: "active" }];

describe("ToolActivityLine и сворачивание фоновых шагов", () => {
  it("localizes the activity while keeping the attached filename intact", () => {
    const item = { kind: "tool" as const, id: "t", tool: "context.read@1", summary: "Читает фрагмент Delivery schedule.csv" };
    expect(formatToolStep(item, (s) => translate(en, s), true)).toBe("Reading excerpt from Delivery schedule.csv");
    expect(formatToolStep(item, (s) => s, true)).toBe(item.summary);
  });

  it("сворачивает 9 подряд вызовов space.read@1 в одну строку с числом шагов и раскрывает по клику", () => {
    const tools = Array.from({ length: 9 }, (_, i) => ({
      kind: "tool" as const,
      id: `tc_${i + 1}`,
      tool: "space.read@1",
      outcome: "ok" as const,
    }));
    const dialog: DialogState = {
      items: [
        { kind: "user", id: "u1", text: "разбери этот файл", status: "sent", seq: 1 },
        ...tools,
        {
          kind: "assistant",
          id: "a1",
          text: "Разобрал файл целиком.",
          final: true,
          author: { kind: "agent", id: "harness", name: "Оркестратор", agentVersion: 9 },
          seq: 2,
        },
      ],
      tasks: {},
      approvals: {},
    };

    render(
      <SpaceThreadView
        spaceId="spc_1"
        threadId="th_1"
        threadTitle="Концепт"
        spaceRole="editor"
        agents={agents}
        dialog={dialog}
        attachments={[]}
        online
        onRemoveAttachment={vi.fn()}
        onSent={vi.fn()}
      />,
    );

    const statusLines = screen.getAllByTestId("thread-tool");
    expect(statusLines).toHaveLength(1);
    expect(statusLines[0]?.getAttribute("data-outcome")).toBe("ok");
    expect(statusLines[0]?.textContent).toContain("Прочитан файл");
    expect(statusLines[0]?.textContent).toContain("9 шагов");
    expect(screen.queryByTestId("thread-tool-details")).toBeNull();

    fireEvent.click(statusLines[0]!);
    const details = screen.getByTestId("thread-tool-details");
    expect(details.textContent).toContain("×9");
    expect(details.textContent).toContain("space.read@1");
  });

  it("обновляет одну строку в реальном времени при появлении нового активного шага", () => {
    const step1 = [
      { kind: "tool" as const, id: "t1", tool: "space.list@1", summary: "Просматривает inbox", outcome: "ok" as const },
      { kind: "tool" as const, id: "t2", tool: "space.read@1", summary: "Читает файл megabrain2-concept.md" },
    ];
    const { rerender } = render(<ToolActivityLine tools={step1} testId="thread-tool" />);

    const line1 = screen.getByTestId("thread-tool");
    expect(line1.getAttribute("data-outcome")).toBe("running");
    expect(line1.textContent).toContain("Читает файл megabrain2-concept.md");
    expect(line1.textContent).toContain("шаг 2");

    const step2 = [
      { kind: "tool" as const, id: "t1", tool: "space.list@1", summary: "Просматривает inbox", outcome: "ok" as const },
      { kind: "tool" as const, id: "t2", tool: "space.read@1", summary: "Читает файл megabrain2-concept.md", outcome: "ok" as const },
      { kind: "tool" as const, id: "t3", tool: "doc.parse@1", summary: "Разбирает документ plan.pdf" },
    ];
    rerender(<ToolActivityLine tools={step2} testId="thread-tool" />);

    const lines = screen.getAllByTestId("thread-tool");
    expect(lines).toHaveLength(1);
    expect(lines[0]?.getAttribute("data-outcome")).toBe("running");
    expect(lines[0]?.textContent).toContain("Разбирает документ plan.pdf");
    expect(lines[0]?.textContent).toContain("шаг 3");
  });

  it("оставляет готовую карточку ArtifactCard отдельной от свёрнутой группы инструментов", () => {
    const entries = groupDialogItems([
      { kind: "tool", id: "t1", tool: "space.read@1", outcome: "ok" },
      { kind: "tool", id: "t2", tool: "space.read@1", outcome: "ok" },
      {
        kind: "tool",
        id: "t3",
        tool: "space.save_artifact@1",
        outcome: "ok",
        artifact: { path: "artifacts/r/report.md", title: "Итоговый отчёт", mediaType: "text/markdown" },
      },
    ]);
    expect(entries).toHaveLength(2);
    expect(entries[0]?.kind).toBe("tool-group");
    expect(entries[1]).toMatchObject({ kind: "item", item: { id: "t3" } });
  });
});
