import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { QuotaExceededDetail, UserQuotaSnapshot } from "../../src/shared/quotas";
import { QuotaIndicator } from "./quota-indicator";
import { QuotaExceededCard, QuotaLockBanner } from "./quota-exceeded-banner";

function makeSnapshot(overrides: Partial<UserQuotaSnapshot> = {}): UserQuotaSnapshot {
  return {
    sessionWindowHours: 5,
    timezone: "UTC",
    session: {
      window: "session",
      limit: 1_000_000,
      bonus: 0,
      effectiveLimit: 1_000_000,
      used: 650_000,
      remaining: 350_000,
      percent: 65,
      windowStart: "2026-12-13T10:00:00.000Z",
      resetsAt: "2026-12-13T15:00:00.000Z",
      exhausted: false,
    },
    weekly: {
      window: "weekly",
      limit: 10_000_000,
      bonus: 0,
      effectiveLimit: 10_000_000,
      used: 2_800_000,
      remaining: 7_200_000,
      percent: 28,
      windowStart: "2026-12-07T00:00:00.000Z",
      resetsAt: "2026-12-14T00:00:00.000Z",
      exhausted: false,
    },
    department: {
      departmentId: 7,
      departmentName: "Отдел продаж",
      session: {
        window: "session",
        limit: null,
        bonus: 0,
        effectiveLimit: null,
        used: 0,
        remaining: null,
        percent: null,
        windowStart: null,
        resetsAt: null,
        exhausted: false,
      },
      weekly: {
        window: "weekly",
        limit: 50_000_000,
        bonus: 0,
        effectiveLimit: 50_000_000,
        used: 21_000_000,
        remaining: 29_000_000,
        percent: 42,
        windowStart: "2026-12-07T00:00:00.000Z",
        resetsAt: "2026-12-14T00:00:00.000Z",
        exhausted: false,
      },
    },
    tenant: null,
    blocked: false,
    blockedBy: null,
    ...overrides,
  };
}

describe("QuotaIndicator & QuotaExceededBanner", () => {
  afterEach(() => {
    cleanup();
  });

  it("quota-indicator-ui: Отображение активного сессионного окна, недельного лимита и отдела", () => {
    const onRefresh = vi.fn();
    const { container } = render(<QuotaIndicator snapshot={makeSnapshot()} compact={false} onRefresh={onRefresh} />);

    const trigger = screen.getByTestId("quota-indicator");
    expect(trigger.getAttribute("data-percent")).toBe("65");
    expect(trigger.getAttribute("data-tone")).toBe("ok");

    fireEvent.click(trigger);
    expect(onRefresh).toHaveBeenCalledTimes(1);

    const popover = screen.getByTestId("quota-popover");
    expect(screen.getByTestId("quota-row-session").textContent).toContain("65%");
    expect(screen.getByTestId("quota-row-weekly").textContent).toContain("28%");
    expect(screen.getByTestId("quota-row-department").textContent).toContain("Отдел продаж");
    expect(screen.getByTestId("quota-row-department").textContent).toContain("42%");

    // Zero inline `style=` attributes anywhere (strict CSP).
    expect(container.querySelectorAll("[style]").length).toBe(0);
    expect(popover.querySelectorAll("progress").length).toBeGreaterThanOrEqual(3);

    fireEvent.click(screen.getByTestId("quota-refresh"));
    expect(onRefresh).toHaveBeenCalledTimes(2);
  });

  it("quota-indicator-ui: Предупреждение при приближении к лимиту", () => {
    const snap = makeSnapshot({
      session: {
        window: "session",
        limit: 1_000_000,
        bonus: 0,
        effectiveLimit: 1_000_000,
        used: 850_000,
        remaining: 150_000,
        percent: 85,
        windowStart: "2026-12-13T10:00:00.000Z",
        resetsAt: "2026-12-13T15:00:00.000Z",
        exhausted: false,
      },
    });
    render(<QuotaIndicator snapshot={snap} compact={false} onRefresh={vi.fn()} />);
    const trigger = screen.getByTestId("quota-indicator");
    expect(trigger.getAttribute("data-tone")).toBe("warn");
    expect(trigger.getAttribute("data-percent")).toBe("85");
  });

  it("quota-indicator-ui: Неактивное сессионное окно до первого запроса", () => {
    const snap = makeSnapshot({
      session: {
        window: "session",
        limit: 1_000_000,
        bonus: 0,
        effectiveLimit: 1_000_000,
        used: 0,
        remaining: 1_000_000,
        percent: 0,
        windowStart: null,
        resetsAt: null,
        exhausted: false,
      },
      department: null,
    });
    render(<QuotaIndicator snapshot={snap} compact={false} onRefresh={vi.fn()} />);
    fireEvent.click(screen.getByTestId("quota-indicator"));
    const sessionRow = screen.getByTestId("quota-row-session");
    expect(sessionRow.textContent).toContain("0%");
    expect(sessionRow.textContent).toContain("Отсчёт с первого запроса");
  });

  it("скрывает индикатор при отсутствии снимка или при полностью безлимитной политике", () => {
    const { container, rerender } = render(<QuotaIndicator snapshot={null} compact={false} onRefresh={vi.fn()} />);
    expect(container.firstChild).toBeNull();

    rerender(
      <QuotaIndicator
        snapshot={makeSnapshot({
          session: {
            window: "session",
            limit: null,
            bonus: 0,
            effectiveLimit: null,
            used: 0,
            remaining: null,
            percent: null,
            windowStart: null,
            resetsAt: null,
            exhausted: false,
          },
          weekly: {
            window: "weekly",
            limit: null,
            bonus: 0,
            effectiveLimit: null,
            used: 0,
            remaining: null,
            percent: null,
            windowStart: null,
            resetsAt: null,
            exhausted: false,
          },
          department: null,
          tenant: null,
        })}
        compact={false}
        onRefresh={vi.fn()}
      />,
    );
    expect(container.firstChild).toBeNull();
  });

  it("quota-indicator-ui: Автоматическая разблокировка по таймеру и ручная проверка статуса", () => {
    const onCheck = vi.fn();
    const quota: QuotaExceededDetail = {
      scope: "department",
      window: "weekly",
      limit: 5_000_000,
      used: 5_000_000,
      remaining: 0,
      resetsAt: new Date(Date.now() + 3_600_000).toISOString(),
      departmentName: "Отдел продаж",
    };

    const { container } = render(
      <>
        <QuotaExceededCard quota={quota} onCheckStatus={onCheck} />
        <QuotaLockBanner quota={quota} onCheckStatus={onCheck} />
      </>,
    );

    expect(container.querySelectorAll("[style]").length).toBe(0);
    expect(screen.getByTestId("quota-exceeded-card").textContent).toContain("Отдел продаж");
    expect(screen.getByTestId("quota-exceeded-card").textContent).toContain("Недельный лимит");
    expect(screen.getByTestId("quota-lock-banner").textContent).toContain("Отдел продаж");

    fireEvent.click(screen.getByTestId("quota-lock-check"));
    fireEvent.click(screen.getByTestId("quota-check-status"));
    expect(onCheck).toHaveBeenCalledTimes(2);
  });

  it("корректно рендерит QuotaExceededCard с пустой строкой departmentName и remaining: 0", () => {
    const quota: QuotaExceededDetail = {
      scope: "department",
      window: "session",
      limit: 1_000_000,
      used: 1_000_000,
      remaining: 0,
      resetsAt: new Date(Date.now() + 3_600_000).toISOString(),
      departmentName: "",
    };
    render(<QuotaExceededCard quota={quota} />);
    const card = screen.getByTestId("quota-exceeded-card");
    expect(card.textContent).toContain("Исчерпан бюджет отдела");
    expect(card.textContent).not.toContain("«»");
  });
});
