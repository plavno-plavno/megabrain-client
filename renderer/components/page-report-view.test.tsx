import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PageVerificationReport } from "@/lib/api";
import { PageReportView } from "./page-report-view";

describe("PageReportView (inline verification report)", () => {
  afterEach(() => {
    cleanup();
  });

  it("html-page-preview: Просмотр статуса проверки и сводки из сопроводительного .report.json", () => {
    const report: PageVerificationReport = {
      status: "passed_with_warnings",
      kind: "presentation",
      iterations: 2,
      maxIterations: 3,
      manifest: { title: "Квартальный обзор Q4", kind: "presentation", description: "Основные показатели" },
      build: { electron: "45.7.0", bytes: 48_000, sandboxVersion: "1.2.0" },
      checks: {
        errors: 0,
        warnings: 1,
        axe: { violations: 0, passes: 31 },
        viewports: [{ name: "desktop", width: 1280, height: 720, pass: true, warnings: 1, detail: "Небольшой отступ" }],
      },
      behave: {
        pass: true,
        passed: 2,
        failed: 0,
        scenarios: [
          { name: "Переход на следующий слайд по ArrowRight", pass: true },
          { name: "Переключение фильтра графика", pass: true },
        ],
      },
      visual: {
        overall: 4.5,
        pass: true,
        summary: "Хорошая читаемость и контраст.",
        scores: { hierarchy: 4.6, contrast: 4.8 },
        findings: ['<script>window.__xss=1</script> Замечание <img src="x" onerror="window.__xss=2">'],
      },
    };

    const { container } = render(
      <PageReportView report={report} loading={false} error={null} electronVersion="45.7.0" />,
    );

    expect(screen.getByTestId("page-report-view")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(container.querySelector(".fixed.inset-0")).toBeNull();
    expect(screen.getByTestId("report-status-badge").dataset.status).toBe("passed_with_warnings");
    expect(screen.getByTestId("report-iterations").textContent).toBe("2 / 3");
    expect(screen.getByTestId("report-electron").textContent).toContain("45.7.0");
    expect(screen.getByTestId("report-axe").textContent).toContain("31");
    expect(screen.getByTestId("report-behave").textContent).toContain("Переход на следующий слайд");
    expect(screen.getByTestId("report-vlm-overall").textContent).toBe("4.5 / 5");

    // XSS payloads are rendered strictly as text, never injected as DOM tags.
    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector("img")).toBeNull();
    expect(screen.getByTestId("report-visual-findings").textContent).toContain("<script>window.__xss=1</script>");
  });

  it("поддерживает альтернативный ключ checks.results и показывает ошибку при недоступном отчёте", () => {
    const { rerender } = render(
      <PageReportView
        report={{
          status: "passed",
          checks: {
            errors: 0,
            warnings: 0,
            results: [{ id: "r1", name: "No horizontal overflow", pass: true }],
          },
        }}
        loading={false}
        error={null}
      />,
    );
    expect(screen.getByTestId("report-check-list").textContent).toContain("No horizontal overflow");

    const onRetry = vi.fn();
    rerender(<PageReportView report={null} loading={false} error="Отчёт проверки недоступен или повреждён." onRetry={onRetry} />);
    expect(screen.getByTestId("page-report-error")).toBeTruthy();
    fireEvent.click(screen.getByTestId("page-report-retry"));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});
