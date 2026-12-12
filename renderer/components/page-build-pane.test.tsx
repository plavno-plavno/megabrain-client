import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { applyDialogEvent, emptyDialog, type DialogState } from "../../src/shared/dialog";
import { PageBuildPane, usePageBuildPreview } from "./page-build-pane";
import { PageProgressCard } from "./page-progress-card";

const base = { type: "page.progress", runId: "one", parentRunId: "parent", maxIterations: 6, iteration: 5 } as const;
const checked = applyDialogEvent(emptyDialog(), {
  ...base, cursor: "1", phase: "check", message: "Проверены экраны", checks: { errors: 0, warnings: 0 },
  thumbnail: "data:image/png;base64,iVBORw0KGgo=",
});
const next = applyDialogEvent(checked, {
  ...base, cursor: "2", phase: "generate", iteration: 6, message: "Сборка <script>bad()</script>",
});

function Host({ dialog }: { dialog: DialogState }) {
  const pane = usePageBuildPreview(dialog.items);
  return <>
    {dialog.items.map((item) => item.kind === "page_progress" &&
      <PageProgressCard key={item.id} item={item} onInspect={() => pane.open(item.runId)} />)}
    {pane.item && <PageBuildPane progress={pane.item} onClose={pane.close} />}
  </>;
}

describe("Build preview", () => {
  afterEach(cleanup);
  it("shows a compiled draft before any checks, reveals the actual plan and supports zoom", () => {
    const planned = applyDialogEvent(emptyDialog(), { ...base, phase: "plan",
      plan: { title: "Выручка", sections: ["Динамика продаж", "Крупнейшие клиенты"] } });
    const draft = applyDialogEvent(planned, { ...base, phase: "generate", message: "Собрано",
      thumbnail: "data:image/jpeg;base64,/9j/AA==" });
    render(<Host dialog={draft} />);
    const card = screen.getByTestId("page-progress-card");
    expect(card.textContent).toContain("Выручка");
    fireEvent.click(card.querySelector("summary")!);
    expect(card.querySelector("details")?.open).toBe(true);
    expect(card.textContent).toContain("Крупнейшие клиенты");
    const pane = screen.getByTestId("page-build-pane");
    expect(pane.querySelector("img")?.getAttribute("src")).toContain("data:image/jpeg");
    fireEvent.click(screen.getByRole("button", { name: "Увеличить" }));
    expect(pane.querySelector("img")?.className).toContain("max-w-none");
    expect(screen.queryByTestId("page-progress-checks")).toBeNull();
    expect(screen.getAllByTestId("page-progress-step").filter(n => n.dataset.state === "active")).toHaveLength(1);
  });
  it("separates scenario failures from technical checks until the next edit", () => {
    const tested = applyDialogEvent(checked, { ...base, phase: "behavior", behavior: { passed: 3, total: 5 } });
    const failed = applyDialogEvent(tested, { ...base, phase: "failed", message: "Ошибка клика" });
    const { rerender } = render(<Host dialog={failed} />);
    expect(screen.getAllByText("Сценарии 3 из 5").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Ошибки: 0").length).toBeGreaterThan(0);
    rerender(<Host dialog={applyDialogEvent(failed, { ...base, phase: "generate", message: "Правка" })} />);
    expect(screen.queryByText("Сценарии 3 из 5")).toBeNull();
  });
  it("keeps the last screenshot labelled with its actual build and displays safe progress history", () => {
    const { rerender } = render(<Host dialog={checked} />);
    rerender(<Host dialog={next} />);
    const pane = screen.getByTestId("page-build-pane");
    expect(pane.className).toContain("w-[60%]");
    expect(pane.textContent).toContain("Снимок сборки №5");
    expect(pane.textContent).toContain("6 / 6");
    expect(pane.textContent).toContain("Проверены экраны");
    expect(pane.querySelector("img")?.src).toContain("data:image/png");
    expect(pane.querySelector("script")).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("keeps the page and hover frames separate and discards stale hover evidence on rebuild", () => {
    const hover = "data:image/png;base64,iVBORw0KGgoAAA==";
    const proof = applyDialogEvent(checked, { ...base, phase: "behavior", cursor: "hover", thumbnail: hover });
    const { rerender } = render(<Host dialog={proof} />);
    const pane = screen.getByTestId("page-build-pane");
    fireEvent.click(screen.getByRole("button", { name: "При наведении" }));
    expect(pane.querySelector("img")?.getAttribute("src")).toBe(hover);
    fireEvent.click(screen.getByRole("button", { name: "Страница" }));
    expect(pane.querySelector("img")?.getAttribute("src")).not.toBe(hover);
    rerender(<Host dialog={applyDialogEvent(proof, { ...base, phase: "generate", iteration: 6, cursor: "new" })} />);
    expect(screen.queryByRole("button", { name: "При наведении" })).toBeNull();
  });

  it("respects close, reopens from chat, and keeps completion visible without opening historical builds", () => {
    const { rerender, unmount } = render(<Host dialog={checked} />);
    fireEvent.click(screen.getByRole("button", { name: "Закрыть" }));
    rerender(<Host dialog={next} />);
    expect(screen.queryByTestId("page-build-pane")).toBeNull();
    fireEvent.click(screen.getByTestId("page-progress-inspect"));
    const done = applyDialogEvent(next, { ...base, cursor: "3", phase: "done", iteration: 6, message: "Готово" });
    rerender(<Host dialog={done} />);
    expect(screen.getByTestId("page-build-pane").textContent).toContain("Готово");
    unmount();
    render(<Host dialog={done} />);
    expect(screen.queryByTestId("page-build-pane")).toBeNull();
  });
});
