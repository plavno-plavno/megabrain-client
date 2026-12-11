import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MegabrainApi } from "@/lib/api";
import { PageProgressCard, type PageProgressDialogItem } from "./page-progress-card";

const PNG_DATA_URI = `data:image/png;base64,${Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).toString("base64")}`;

describe("PageProgressCard", () => {
  afterEach(() => {
    cleanup();
    delete (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain;
  });

  it("page-generation-progress: Отображение 6 фаз, текущей итерации, счётчиков проверок и оценки VLM", () => {
    const item: PageProgressDialogItem = {
      kind: "page_progress",
      id: "run_1",
      runId: "run_1",
      parentRunId: "parent_1",
      phase: "check",
      completedSteps: ["analyze", "plan", "generate", "behavior"],
      iteration: 2,
      maxIterations: 3,
      checks: { errors: 1, warnings: 2 },
      review: { overall: 4.5, pass: true },
      message: 'Проверка вёрстки <script>window.__xss=1</script> <img src=x onerror=alert(1)>',
    };

    const { container } = render(<PageProgressCard item={item} />);

    const steps = screen.getAllByTestId("page-progress-step");
    expect(steps).toHaveLength(6);
    expect(steps.map((s) => s.dataset.step)).toEqual(["analyze", "plan", "generate", "behavior", "check", "visual"]);
    expect(steps.map((s) => s.dataset.state)).toEqual(["done", "done", "done", "done", "active", "pending"]);

    expect(screen.getByTestId("page-progress-iteration").textContent).toContain("2 / 3");
    expect(screen.getByTestId("page-progress-checks").textContent).toContain("1");
    expect(screen.getByTestId("page-progress-checks").textContent).toContain("2");
    expect(screen.getByTestId("page-progress-review").textContent).toContain("4.5 / 5");

    // Untrusted message text is rendered strictly as text, never executed as HTML.
    expect(screen.getByTestId("page-progress-message").textContent).toContain("<script>window.__xss=1</script>");
    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector("img")).toBeNull();
  });

  it("page-generation-progress: Безопасное отображение миниатюры прогресса без ослабления CSP", async () => {
    const readPageThumbnail = vi.fn(async () => ({ ok: true as const, value: PNG_DATA_URI }));
    (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain = { readPageThumbnail };

    const { rerender } = render(
      <PageProgressCard
        spaceId="spc_1"
        item={{
          kind: "page_progress",
          id: "run_2",
          runId: "run_2",
          parentRunId: "parent_2",
          phase: "visual",
          completedSteps: ["analyze", "plan", "generate", "behavior", "check"],
          iteration: 1,
          maxIterations: 3,
          thumbnail: "artifacts/page-builder/run_2/thumb.png",
        }}
      />,
    );

    await waitFor(() => expect(readPageThumbnail).toHaveBeenCalledWith("artifacts/page-builder/run_2/thumb.png", "spc_1"));
    const img = (await screen.findByTestId("page-progress-thumbnail")) as HTMLImageElement;
    expect(img.src).toBe(PNG_DATA_URI);

    // Rejects SVG data URI and external http(s) URLs without rendering an <img>.
    rerender(
      <PageProgressCard
        item={{
          kind: "page_progress",
          id: "run_3",
          runId: "run_3",
          parentRunId: "parent_3",
          phase: "visual",
          completedSteps: ["analyze", "plan", "generate", "behavior", "check"],
          iteration: 1,
          maxIterations: 3,
          thumbnail: "data:image/svg+xml;base64,PHN2Zy8+",
        }}
      />,
    );
    expect(screen.queryByTestId("page-progress-thumbnail")).toBeNull();

    rerender(
      <PageProgressCard
        item={{
          kind: "page_progress",
          id: "run_4",
          runId: "run_4",
          parentRunId: "parent_4",
          phase: "visual",
          completedSteps: ["analyze", "plan", "generate", "behavior", "check"],
          iteration: 1,
          maxIterations: 3,
          thumbnail: "https://evil.example/thumb.png",
        }}
      />,
    );
    expect(screen.queryByTestId("page-progress-thumbnail")).toBeNull();
  });

  it("page-generation-progress: Сворачивание карточки при завершении и отображение ошибки при сбое", () => {
    const { rerender } = render(
      <PageProgressCard
        item={{
          kind: "page_progress",
          id: "run_done",
          runId: "run_done",
          parentRunId: "p1",
          phase: "done",
          completedSteps: ["analyze", "plan", "generate", "behavior", "check", "visual"],
          iteration: 2,
          maxIterations: 3,
          review: { overall: 4.6, pass: true },
          collapsed: true,
        }}
      />,
    );

    const card = screen.getByTestId("page-progress-card");
    expect(card.dataset.collapsed).toBe("true");
    expect(screen.queryByTestId("page-progress-steps")).toBeNull();

    // Clicking toggle expands to reveal all 6 completed steps.
    fireEvent.click(screen.getByTestId("page-progress-toggle"));
    expect(screen.getByTestId("page-progress-card").dataset.collapsed).toBe("false");
    expect(screen.getAllByTestId("page-progress-step")).toHaveLength(6);

    // Failed state stays expanded with error message.
    rerender(
      <PageProgressCard
        item={{
          kind: "page_progress",
          id: "run_fail",
          runId: "run_fail",
          parentRunId: "p2",
          phase: "failed",
          completedSteps: ["analyze", "plan"],
          iteration: 1,
          maxIterations: 3,
          message: "Ошибка сборки HTML-бандла",
          collapsed: false,
        }}
      />,
    );
    expect(screen.getByTestId("page-progress-card").dataset.phase).toBe("failed");
    expect(screen.getByTestId("page-progress-card").dataset.collapsed).toBe("false");
    expect(screen.getByTestId("page-progress-message").textContent).toContain("Ошибка сборки HTML-бандла");
  });
});
