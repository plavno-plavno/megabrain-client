import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { queryCache } from "@/lib/query-cache";
import { ContextBar } from "./context-bar";
import { ContextMetaBadges, formatExpiryDate, inferContextLevelFromScope, isContextExpired } from "./context-meta-badges";

const ML_JARGON_RE = /вектор|чанк|\brag\b|эмбеддинг|\bvlm\b|\bocr\b/i;

afterEach(() => {
  cleanup();
  queryCache.clear();
  delete (globalThis as { megabrain?: unknown }).megabrain;
});

describe("space-context-ui (Stage 3): ContextBar", () => {
  it("показывает базовые чипы Space, снимок с датой DD.MM, скрывает пустой Департамент и не содержит ML-жаргона", async () => {
    const getActiveContexts = vi.fn().mockResolvedValue({
      ok: true,
      value: {
        items: [
          {
            kind: "named",
            id: "ctx_1",
            contextId: "ctx_1",
            shareId: "shr_1",
            label: "Тендер Ромашка",
            mode: "snapshot",
            snapshotAt: "2026-12-14T09:00:00.000Z",
          },
        ],
        hasDepartmentContext: false,
        hasCompanyContext: true,
      },
    });
    const getContext = vi.fn().mockResolvedValue({
      ok: true,
      value: {
        id: "ctx_1",
        level: "space",
        scopeId: "shared:spc_a",
        spaceId: "spc_a",
        name: "Тендер Ромашка",
        description: "Договоры",
        isDefault: false,
        verified: false,
        memberCount: 1,
        shareCount: 0,
        createdBy: "u1",
        updatedAt: "2026-12-14T09:00:00.000Z",
        readOnly: true,
        members: [
          {
            refType: "file",
            refScope: "shared:spc_a",
            refId: "docs/contract.pdf",
            pinnedVersion: "v1",
            addedBy: "u1",
            addedAt: "2026-12-14T09:00:00.000Z",
          },
        ],
      },
    });
    (globalThis as { megabrain?: unknown }).megabrain = {
      getActiveContexts,
      getContext,
      listSpaces: vi.fn().mockResolvedValue({ ok: true, value: [] }),
      listContexts: vi.fn().mockResolvedValue({ ok: true, value: [] }),
    };

    const onOpenFile = vi.fn();
    const { container, getByTestId, queryByTestId } = render(
      <ContextBar
        spaceId="spc_b"
        spaceTitle="Q4 Ромашка"
        threadId="thr_pricing"
        threadTitle="#pricing"
        online={true}
        canAttach={true}
        onOpenFile={onOpenFile}
      />,
    );

    await waitFor(() => expect(getByTestId("context-chip-named")).toBeTruthy());
    const barText = getByTestId("context-bar").textContent ?? "";
    expect(barText).toContain("Тред");
    expect(barText).toContain("Q4 Ромашка");
    expect(barText).toContain("Тендер Ромашка · снимок от 14.12");
    expect(barText).toContain("Компания");
    expect(queryByTestId("context-chip-department")).toBeNull();
    expect(getByTestId("context-bar-add")).toBeTruthy();
    expect(barText).not.toMatch(ML_JARGON_RE);
    expect(container.querySelectorAll("[style]")).toHaveLength(0);

    // Click named context chip -> opens inline source list (no dialog), clicking file calls onOpenFile
    fireEvent.click(getByTestId("context-chip-named"));
    await waitFor(() => expect(getByTestId("context-bar-source-file")).toBeTruthy());
    expect(container.querySelectorAll('[role="dialog"]')).toHaveLength(0);
    fireEvent.click(getByTestId("context-bar-source-file"));
    expect(onOpenFile).toHaveBeenCalledWith({
      path: "docs/contract.pdf",
      spaceId: "spc_b",
      sourceScope: "shared:spc_a",
      versionId: "v1",
    });
  });

  it("показывает чип Департамент только когда hasDepartmentContext = true, и открывает диалог подключения по [+]", async () => {
    const getActiveContexts = vi.fn().mockResolvedValue({
      ok: true,
      value: {
        items: [{ kind: "department", id: "dept:7", label: "Департамент продаж" }],
        hasDepartmentContext: true,
        hasCompanyContext: false,
      },
    });
    const listContexts = vi.fn().mockResolvedValue({
      ok: true,
      value: [
        {
          id: "ctx_personal",
          level: "personal",
          scopeId: "personal:u1",
          name: "Личные регламенты",
          description: "",
          isDefault: false,
          verified: false,
          memberCount: 2,
          shareCount: 0,
          createdBy: "u1",
          updatedAt: "2026-12-14T09:00:00.000Z",
        },
      ],
    });
    (globalThis as { megabrain?: unknown }).megabrain = {
      getActiveContexts,
      listContexts,
      listSpaces: vi.fn().mockResolvedValue({ ok: true, value: [] }),
      shareContext: vi.fn().mockResolvedValue({
        ok: true,
        value: {
          id: "shr_2",
          contextId: "ctx_personal",
          mode: "live",
          targetType: "user",
          targetId: "u1",
          permissions: ["search", "read"],
          canReshare: false,
          grantedBy: "u1",
          createdAt: "2026-12-14T10:00:00.000Z",
        },
      }),
    };

    const { getByTestId, queryByTestId } = render(
      <ContextBar selfUserId="u1" online={true} canAttach={true} />,
    );

    await waitFor(() => expect(getByTestId("context-chip-department")).toBeTruthy());
    expect(getByTestId("context-chip-department").textContent).toContain("Департамент продаж");
    expect(queryByTestId("context-chip-company")).toBeNull();
    expect(getByTestId("context-bar").textContent).toContain("Этот чат");
    expect(getByTestId("context-bar").textContent).toContain("Мои файлы");

    // Click [+] opens ShareContextDialog in attach-here mode
    fireEvent.click(getByTestId("context-bar-add"));
    await waitFor(() => expect(getByTestId("share-context-dialog")).toBeTruthy());
    expect(getByTestId("share-mode-live")).toBeTruthy();
    expect(getByTestId("share-mode-snapshot")).toBeTruthy();
  });

  it("мягко деградирует в офлайне и при ошибке contexts.active без падения рендера", async () => {
    const getActiveContexts = vi.fn().mockRejectedValue(new Error("offline"));
    (globalThis as { megabrain?: unknown }).megabrain = { getActiveContexts };

    const { getByTestId, queryByTestId } = render(
      <ContextBar spaceId="spc_1" spaceTitle="Продажи" threadId="thr_1" online={false} canAttach={true} />,
    );

    expect(getByTestId("context-bar").textContent).toContain("Тред");
    expect(getByTestId("context-bar").textContent).toContain("Продажи");
    expect(queryByTestId("context-chip-department")).toBeNull();
    expect((getByTestId("context-bar-add") as HTMLButtonElement).disabled).toBe(true);
    expect(getActiveContexts).not.toHaveBeenCalled();

    cleanup();
    const onlineErr = render(
      <ContextBar spaceId="spc_1" spaceTitle="Продажи" threadId="thr_1" online={true} canAttach={true} />,
    );
    await waitFor(() => expect(getActiveContexts).toHaveBeenCalledTimes(1));
    expect(onlineErr.getByTestId("context-bar").textContent).toContain("Продажи");
  });
});

describe("space-context-ui (Stage 5): ContextMetaBadges и адаптивный интерактивный ContextBar", () => {
  it("утилиты inferContextLevelFromScope, isContextExpired и formatExpiryDate корректно обрабатывают уровни и сроки", () => {
    expect(inferContextLevelFromScope("company:acme")).toBe("company");
    expect(inferContextLevelFromScope("dept:7")).toBe("department");
    expect(inferContextLevelFromScope("shared:spc_1")).toBe("space");
    expect(inferContextLevelFromScope("personal:u1")).toBe("personal");
    expect(inferContextLevelFromScope("shared:spc_1", "company")).toBe("company");

    const now = Date.parse("2026-12-17T12:00:00.000Z");
    expect(isContextExpired("2026-12-01T00:00:00.000Z", undefined, now)).toBe(true);
    expect(isContextExpired("2027-06-01T00:00:00.000Z", undefined, now)).toBe(false);
    expect(isContextExpired(undefined, true, now)).toBe(true);
    expect(formatExpiryDate("2027-06-01T00:00:00.000Z")).toBe("01.06.2027");
    expect(formatExpiryDate("bad-date")).toBeNull();
  });

  it("ContextMetaBadges рендерит «Проверено» + уровень для актуального и «Устарело» (без «Проверено») для просроченного", () => {
    const { getByTestId, queryByTestId, rerender, container } = render(
      <ContextMetaBadges
        scope="company:acme"
        verified={true}
        expiresAt="2099-05-10T00:00:00.000Z"
        showExpiryDate
      />,
    );
    expect(getByTestId("context-level-badge").textContent).toContain("Компания");
    expect(getByTestId("context-verified-badge").textContent).toContain("Проверено");
    expect(getByTestId("context-expires-badge").textContent).toContain("10.05.2099");
    expect(queryByTestId("context-expired-badge")).toBeNull();
    expect(container.querySelectorAll("[style]")).toHaveLength(0);

    rerender(
      <ContextMetaBadges
        scope="dept:7"
        departmentName="Продажи"
        verified={true}
        expiresAt="2020-01-01T00:00:00.000Z"
      />,
    );
    expect(getByTestId("context-level-badge").textContent).toContain("Продажи");
    expect(getByTestId("context-expired-badge").textContent).toContain("Устарело");
    expect(queryByTestId("context-verified-badge")).toBeNull();
  });

  it("рендерит несколько чипов Департамента по ancestors[] и чип Компании с «Проверено», раскрывает read-only источники и пробрасывает метаданные в onOpenFile", async () => {
    const getActiveContexts = vi.fn().mockResolvedValue({
      ok: true,
      value: {
        items: [
          {
            kind: "department",
            id: "ctx_dept_comm",
            contextId: "ctx_dept_comm",
            label: "Коммерция",
            departmentName: "Коммерция",
            sourceScope: "dept:2",
            verified: true,
          },
          {
            kind: "department",
            id: "ctx_dept_sales",
            contextId: "ctx_dept_sales",
            label: "Продажи",
            departmentName: "Продажи",
            sourceScope: "dept:7",
            verified: true,
            expiresAt: "2099-06-01T00:00:00.000Z",
          },
          {
            kind: "company",
            id: "ctx_co",
            contextId: "ctx_co",
            label: "Компания",
            sourceScope: "company:acme",
            verified: true,
          },
          {
            kind: "named",
            id: "ctx_old",
            contextId: "ctx_old",
            label: "Архивный прайс",
            mode: "live",
            verified: true,
            expiresAt: "2020-01-01T00:00:00.000Z",
          },
        ],
        hasDepartmentContext: true,
        hasCompanyContext: true,
      },
    });
    const getContext = vi.fn().mockResolvedValue({
      ok: true,
      value: {
        id: "ctx_dept_sales",
        level: "department",
        scopeId: "dept:7",
        departmentName: "Продажи",
        name: "Регламенты продаж",
        description: "Актуальные скрипты и договоры",
        isDefault: true,
        verified: true,
        expiresAt: "2099-06-01T00:00:00.000Z",
        memberCount: 1,
        shareCount: 0,
        createdBy: "curator:1",
        updatedAt: "2026-12-16T09:00:00.000Z",
        readOnly: true,
        members: [
          {
            refType: "file",
            refScope: "dept:7",
            refId: "docs/playbook.docx",
            label: "Плейбук продаж",
            addedBy: "curator:1",
            addedAt: "2026-12-16T09:00:00.000Z",
          },
        ],
      },
    });
    (globalThis as { megabrain?: unknown }).megabrain = {
      getActiveContexts,
      getContext,
      listSpaces: vi.fn().mockResolvedValue({ ok: true, value: [] }),
      listContexts: vi.fn().mockResolvedValue({ ok: true, value: [] }),
    };

    const onOpenFile = vi.fn();
    const { container, getAllByTestId, getByTestId } = render(
      <ContextBar
        spaceId="spc_sales"
        spaceTitle="Сделки Q4"
        threadId="thr_1"
        online={true}
        canAttach={true}
        onOpenFile={onOpenFile}
      />,
    );

    await waitFor(() => expect(getAllByTestId("context-chip-department")).toHaveLength(2));
    const deptChips = getAllByTestId("context-chip-department");
    expect(deptChips[0]!.textContent).toContain("Коммерция");
    expect(deptChips[1]!.textContent).toContain("Продажи");
    expect(deptChips[1]!.textContent).toContain("Проверено");

    const coChip = getByTestId("context-chip-company");
    expect(coChip.textContent).toContain("Компания");
    expect(coChip.textContent).toContain("Проверено");

    // Expired named chip shows "Устарело" and hides "Проверено"
    const oldChip = getByTestId("context-chip-named");
    expect(oldChip.textContent).toContain("Устарело");
    expect(oldChip.textContent).not.toContain("Проверено");

    expect(getByTestId("context-bar").textContent).not.toMatch(ML_JARGON_RE);
    expect(container.querySelectorAll("[style]")).toHaveLength(0);

    // Click "Продажи" department chip -> opens inline read-only source panel (no dialog, no "Живая ссылка")
    fireEvent.click(deptChips[1]!);
    await waitFor(() => expect(getByTestId("context-bar-source-file")).toBeTruthy());
    const sourcesPanel = getByTestId("context-chip-sources");
    expect(sourcesPanel.textContent).toContain("Только чтение");
    expect(sourcesPanel.textContent).not.toContain("Живая ссылка");
    expect(sourcesPanel.textContent).toContain("Проверено");
    expect(sourcesPanel.textContent).toContain("01.06.2099");
    expect(container.querySelectorAll('[role="dialog"]')).toHaveLength(0);

    // Click file -> forwards sourceScope + org curation metadata to onOpenFile
    fireEvent.click(getByTestId("context-bar-source-file"));
    expect(onOpenFile).toHaveBeenCalledWith({
      path: "docs/playbook.docx",
      spaceId: "spc_sales",
      sourceScope: "dept:7",
      verified: true,
      contextLevel: "department",
      departmentName: "Продажи",
      expiresAt: "2099-06-01T00:00:00.000Z",
    });
  });

  it("кэширует getActiveContexts в пределах 10s TTL при повторном монтировании и сбрасывает кэш при refreshNonce", async () => {
    const getActiveContexts = vi.fn().mockResolvedValue({
      ok: true,
      value: { items: [], hasDepartmentContext: false, hasCompanyContext: true },
    });
    (globalThis as { megabrain?: unknown }).megabrain = { getActiveContexts };

    const first = render(<ContextBar spaceId="spc_cache" threadId="thr_cache" online={true} />);
    await waitFor(() => expect(first.getByTestId("context-chip-company")).toBeTruthy());
    expect(getActiveContexts).toHaveBeenCalledTimes(1);
    first.unmount();

    // Remounting same thread within 10s TTL serves from queryCache (0 extra IPC calls).
    const second = render(<ContextBar spaceId="spc_cache" threadId="thr_cache" online={true} />);
    await waitFor(() => expect(second.getByTestId("context-chip-company")).toBeTruthy());
    expect(getActiveContexts).toHaveBeenCalledTimes(1);

    // Explicit refreshNonce invalidates and re-fetches.
    second.rerender(<ContextBar spaceId="spc_cache" threadId="thr_cache" online={true} refreshNonce={1} />);
    await waitFor(() => expect(getActiveContexts).toHaveBeenCalledTimes(2));
  });
});
