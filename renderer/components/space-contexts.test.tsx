import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { NamedContextDetail, NamedContextSummary } from "@/lib/api";
import { SpaceContextsPage } from "./space-contexts";
import { SpaceWorkspace } from "./space-workspace";

const ML_JARGON_RE = /вектор|чанк|\brag\b|эмбеддинг|\bvlm\b|\bocr\b/i;

afterEach(() => {
  cleanup();
  delete (globalThis as { megabrain?: unknown }).megabrain;
});

const NOW = "2026-12-14T10:00:00.000Z";

function makeSummary(overrides: Partial<NamedContextSummary> = {}): NamedContextSummary {
  return {
    id: "ctx_1",
    level: "space",
    scopeId: "shared:spc_a",
    spaceId: "spc_a",
    name: "Тендер Ромашка",
    description: "Основные документы тендера",
    isDefault: false,
    verified: false,
    memberCount: 1,
    shareCount: 1,
    createdBy: "u1",
    updatedAt: NOW,
    ...overrides,
  };
}

describe("space-context-ui (Stage 3): SpaceContextsPage и вкладка «Контексты»", () => {
  it("создаёт контекст, добавляет файл, убирает ссылку без удаления файла из Space, отзывает шаринг и открывает файл в 60% сплит-панели без dialog", async () => {
    const deleteSpaceFile = vi.fn();
    const readSpaceBlocks = vi.fn().mockResolvedValue({
      ok: true,
      value: {
        path: "docs/contract.pdf",
        mediaType: "application/pdf",
        totalPages: 3,
        blocks: [{ blockIndex: 0, parentId: "p1", sectionPath: "Page 1", text: "Договор поставки", anchor: { kind: "pdf", page: 1 } }],
      },
    });
    const listContexts = vi.fn().mockResolvedValue({
      ok: true,
      value: [
        makeSummary(),
        makeSummary({
          id: "ctx_in",
          scopeId: "shared:spc_ext",
          spaceId: "spc_ext",
          name: "Прайс партнёра",
          memberCount: 1,
          shareCount: 0,
          sharedVia: {
            shareId: "shr_in",
            mode: "snapshot",
            snapshotId: "snap_in",
            snapshotAt: NOW,
            targetType: "space",
            targetId: "spc_a",
            grantedBy: "u2",
          },
        }),
      ],
    });
    const details: Record<string, NamedContextDetail> = {
      ctx_1: {
        ...makeSummary(),
        readOnly: false,
        members: [
          {
            refType: "file",
            refScope: "shared:spc_a",
            refId: "docs/temp.pdf",
            addedBy: "u1",
            addedAt: NOW,
          },
        ],
        shares: [
          {
            id: "shr_1",
            contextId: "ctx_1",
            mode: "snapshot",
            snapshotId: "snap_1",
            snapshotAt: NOW,
            targetType: "space",
            targetId: "spc_b",
            permissions: ["search", "read"],
            canReshare: false,
            grantedBy: "u1",
            createdAt: NOW,
          },
        ],
      },
      ctx_in: {
        ...makeSummary({
          id: "ctx_in",
          scopeId: "shared:spc_ext",
          spaceId: "spc_ext",
          name: "Прайс партнёра",
          sharedVia: {
            shareId: "shr_in",
            mode: "snapshot",
            snapshotId: "snap_in",
            snapshotAt: NOW,
            targetType: "space",
            targetId: "spc_a",
            grantedBy: "u2",
          },
        }),
        readOnly: true,
        members: [
          {
            refType: "file",
            refScope: "shared:spc_ext",
            refId: "docs/contract.pdf",
            pinnedVersion: "v1",
            addedBy: "u2",
            addedAt: NOW,
          },
        ],
      },
    };

    const createContext = vi.fn().mockImplementation(async ({ name, description }: { name: string; description?: string }) => {
      const created: NamedContextDetail = {
        ...makeSummary({ id: "ctx_new", name, description: description ?? "", memberCount: 0, shareCount: 0 }),
        readOnly: false,
        members: [],
        shares: [],
      };
      details.ctx_new = created;
      return { ok: true, value: created };
    });
    const addContextMembers = vi.fn().mockResolvedValue({
      ok: true,
      value: [
        { refType: "file", refScope: "shared:spc_a", refId: "docs/temp.pdf", addedBy: "u1", addedAt: NOW },
        { refType: "file", refScope: "shared:spc_a", refId: "docs/contract.pdf", addedBy: "u1", addedAt: NOW },
      ],
    });
    const removeContextMember = vi.fn().mockResolvedValue({
      ok: true,
      value: [{ refType: "file", refScope: "shared:spc_a", refId: "docs/contract.pdf", addedBy: "u1", addedAt: NOW }],
    });
    const revokeContextShare = vi.fn().mockResolvedValue({ ok: true, value: { contextId: "ctx_1", shareId: "shr_1" } });

    (globalThis as { megabrain?: unknown }).megabrain = {
      listContexts,
      getContext: vi.fn().mockImplementation(async ({ contextId }: { contextId: string }) => ({
        ok: true,
        value: details[contextId],
      })),
      createContext,
      addContextMembers,
      removeContextMember,
      revokeContextShare,
      listSpace: vi.fn().mockResolvedValue({
        ok: true,
        value: [
          { path: "docs/contract.pdf", size: 1024, mediaType: "application/pdf", createdAt: NOW, author: { user: "u1" } },
          { path: "docs/temp.pdf", size: 512, mediaType: "application/pdf", createdAt: NOW, author: { user: "u1" } },
        ],
      }),
      readSpaceBlocks,
      deleteSpaceFile,
    };

    const { container, getAllByTestId, getByTestId, queryByTestId } = render(
      <SpaceContextsPage
        spaceId="spc_a"
        spaceRole="editor"
        online={true}
        threads={[{ id: "thr_1", spaceId: "spc_a", title: "#pricing", messageCount: 2, updatedAt: NOW }]}
        spaces={[
          { id: "spc_a", title: "Space A", description: "", status: "active", role: "editor", unreadCount: 0, activeRunsCount: 0 },
          { id: "spc_b", title: "Space B", description: "", status: "active", role: "editor", unreadCount: 0, activeRunsCount: 0 },
        ]}
      />,
    );

    await waitFor(() => expect(getByTestId("context-detail-name").textContent).toBe("Тендер Ромашка"));
    expect(container.textContent ?? "").not.toMatch(ML_JARGON_RE);
    expect(container.querySelectorAll("[style]")).toHaveLength(0);

    // Add file docs/contract.pdf
    fireEvent.click(getByTestId("context-add-file-submit"));
    await waitFor(() => expect(addContextMembers).toHaveBeenCalledTimes(1));

    // Remove link to docs/temp.pdf -> never calls deleteSpaceFile
    const removeButtons = getAllByTestId("context-member-remove");
    fireEvent.click(removeButtons[0]!);
    await waitFor(() => expect(removeContextMember).toHaveBeenCalledTimes(1));
    expect(deleteSpaceFile).not.toHaveBeenCalled();

    // Revoke share shr_1 -> immediately disappears
    fireEvent.click(getByTestId("context-share-revoke"));
    await waitFor(() => expect(revokeContextShare).toHaveBeenCalledWith({ contextId: "ctx_1", shareId: "shr_1", spaceId: "spc_a" }));
    await waitFor(() => expect(queryByTestId("context-share-item")).toBeNull());

    // Switch to incoming shared snapshot context and click file member -> opens w-[60%] FilePreviewPane with sourceScope & versionId, 0 dialogs
    fireEvent.click(getByTestId("context-shared-item"));
    await waitFor(() => expect(getByTestId("context-detail-name").textContent).toBe("Прайс партнёра"));
    fireEvent.click(getByTestId("context-member-open-file"));

    await waitFor(() => expect(getByTestId("pdf-page-text")).toBeTruthy());
    expect(readSpaceBlocks).toHaveBeenCalledWith("docs/contract.pdf", "spc_a", {
      sourceScope: "shared:spc_ext",
      versionId: "v1",
    });
    expect(getByTestId("file-preview-pane").className).toContain("w-[60%]");
    expect(container.querySelectorAll('[role="dialog"]')).toHaveLength(0);
    expect(container.querySelectorAll(".fixed.inset-0")).toHaveLength(0);

    // Create a new context via inline form
    fireEvent.click(getByTestId("context-create-toggle"));
    fireEvent.change(getByTestId("context-create-name"), { target: { value: "Бюджет Q1" } });
    fireEvent.click(getByTestId("context-create-submit"));
    await waitFor(() => expect(createContext).toHaveBeenCalledWith({ spaceId: "spc_a", name: "Бюджет Q1" }));
  });

  it("скрывает все кнопки мутации для роли viewer", async () => {
    const detail: NamedContextDetail = {
      ...makeSummary(),
      readOnly: false,
      members: [{ refType: "file", refScope: "shared:spc_a", refId: "docs/contract.pdf", addedBy: "u1", addedAt: NOW }],
      shares: [
        {
          id: "shr_1",
          contextId: "ctx_1",
          mode: "live",
          targetType: "space",
          targetId: "spc_b",
          permissions: ["search", "read"],
          canReshare: false,
          grantedBy: "u1",
          createdAt: NOW,
        },
      ],
    };
    (globalThis as { megabrain?: unknown }).megabrain = {
      listContexts: vi.fn().mockResolvedValue({ ok: true, value: [makeSummary()] }),
      getContext: vi.fn().mockResolvedValue({ ok: true, value: detail }),
    };

    const { getByTestId, queryByTestId } = render(
      <SpaceContextsPage spaceId="spc_a" spaceRole="viewer" online={true} threads={[]} />,
    );

    await waitFor(() => expect(getByTestId("context-detail-name")).toBeTruthy());
    expect(queryByTestId("context-create-toggle")).toBeNull();
    expect(queryByTestId("context-share-btn")).toBeNull();
    expect(queryByTestId("context-add-member-controls")).toBeNull();
    expect(queryByTestId("context-member-remove")).toBeNull();
    expect(queryByTestId("context-share-revoke")).toBeNull();
  });

  it("SpaceWorkspace рендерит вкладку «Контексты» и переключается на SpaceContextsPage", async () => {
    (globalThis as { megabrain?: unknown }).megabrain = {
      getSpace: vi.fn().mockResolvedValue({
        ok: true,
        value: {
          id: "spc_a",
          title: "Q4 Ромашка",
          description: "",
          role: "owner",
          members: [],
          agents: [],
          connections: [],
          updatedAt: NOW,
        },
      }),
      listThreads: vi.fn().mockResolvedValue({ ok: true, value: [] }),
      listContexts: vi.fn().mockResolvedValue({ ok: true, value: [] }),
      listSpace: vi.fn().mockResolvedValue({ ok: true, value: [] }),
      onEvent: () => () => {},
    };

    const { getByTestId } = render(
      <SpaceWorkspace
        spaceId="spc_a"
        online={true}
        dialogs={{}}
        attachments={[]}
        onThreadLoaded={() => {}}
        onRemoveAttachment={() => {}}
        onSent={() => {}}
      />,
    );

    await waitFor(() => expect(getByTestId("space-tab-contexts")).toBeTruthy());
    fireEvent.click(getByTestId("space-tab-contexts"));
    await waitFor(() => expect(getByTestId("space-contexts")).toBeTruthy());
  });

  it("Stage 5 (2.3): выделяет org-контексты в read-only секцию даже для owner, показывает expiresAt на шарингах и открывает org .docx в w-[60%] через readSpaceBlocks", async () => {
    const readDocx = vi.fn().mockRejectedValue(new Error("must not call readDocx for org .docx"));
    const readSpaceBlocks = vi.fn().mockResolvedValue({
      ok: true,
      value: {
        path: "docs/hr-handbook.docx",
        mediaType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        verified: true,
        expiresAt: "2099-08-15T00:00:00.000Z",
        blocks: [
          {
            blockIndex: 0,
            parentId: "b1",
            sectionPath: "Раздел 1",
            text: "Единый корпоративный регламент компании.",
            anchor: { kind: "doc", heading: "Раздел 1" },
          },
        ],
      },
    });
    const ownWithExpiringShare = makeSummary({
      id: "ctx_own",
      name: "Мои заметки",
      shareCount: 1,
    });
    const coSummary = makeSummary({
      id: "ctx_co",
      level: "company",
      scopeId: "company:acme",
      spaceId: undefined,
      name: "База знаний компании",
      verified: true,
      expiresAt: "2099-08-15T00:00:00.000Z",
      memberCount: 1,
      shareCount: 0,
    });
    const deptSummary = makeSummary({
      id: "ctx_dept",
      level: "department",
      scopeId: "dept:7",
      spaceId: undefined,
      departmentName: "Продажи",
      name: "Скрипты продаж",
      verified: true,
      memberCount: 2,
      shareCount: 0,
    });

    const details: Record<string, NamedContextDetail> = {
      ctx_own: {
        ...ownWithExpiringShare,
        readOnly: false,
        members: [],
        shares: [
          {
            id: "shr_exp",
            contextId: "ctx_own",
            mode: "live",
            targetType: "space",
            targetId: "spc_b",
            permissions: ["search", "read"],
            canReshare: false,
            grantedBy: "u1",
            expiresAt: "2099-05-01T00:00:00.000Z",
            createdAt: NOW,
          },
        ],
      },
      ctx_co: {
        ...coSummary,
        // Even if server omits/mis-sets readOnly=false, UI must enforce read-only for org contexts
        readOnly: false,
        members: [
          {
            refType: "file",
            refScope: "company:acme",
            refId: "docs/hr-handbook.docx",
            label: "Корпоративный справочник",
            addedBy: "curator:1",
            addedAt: NOW,
          },
        ],
      },
      ctx_dept: {
        ...deptSummary,
        readOnly: true,
        members: [],
      },
    };

    (globalThis as { megabrain?: unknown }).megabrain = {
      listContexts: vi.fn().mockResolvedValue({ ok: true, value: [ownWithExpiringShare, coSummary, deptSummary] }),
      getContext: vi.fn().mockImplementation(async ({ contextId }: { contextId: string }) => ({
        ok: true,
        value: details[contextId],
      })),
      listSpace: vi.fn().mockResolvedValue({ ok: true, value: [] }),
      readDocx,
      readSpaceBlocks,
    };

    const { container, getAllByTestId, getByTestId, queryByTestId } = render(
      <SpaceContextsPage
        spaceId="spc_a"
        spaceRole="owner"
        online={true}
        threads={[]}
        spaces={[{ id: "spc_b", title: "Space B", description: "", status: "active", role: "owner", unreadCount: 0, activeRunsCount: 0 }]}
      />,
    );

    await waitFor(() => expect(getByTestId("contexts-org-list")).toBeTruthy());
    // Active share displays expiresAt
    await waitFor(() => expect(getByTestId("context-share-item").textContent).toContain("01.05.2099"));

    const orgItems = getAllByTestId("context-org-item");
    expect(orgItems).toHaveLength(2);
    expect(getByTestId("contexts-org-list").textContent).toContain("Контексты компании и департаментов");
    expect(orgItems[0]?.textContent).toContain("База знаний компании");
    expect(orgItems[0]?.textContent).toContain("Проверено");
    expect(orgItems[1]?.textContent).toContain("Продажи");

    // Select company context -> strictly read-only even for space owner
    fireEvent.click(orgItems[0]!);
    await waitFor(() => expect(getByTestId("context-detail-name").textContent).toBe("База знаний компании"));
    expect(queryByTestId("context-share-btn")).toBeNull();
    expect(queryByTestId("context-add-member-controls")).toBeNull();
    expect(queryByTestId("context-member-remove")).toBeNull();
    expect(queryByTestId("context-shares-section")).toBeNull();

    // Open org .docx file -> routes through readSpaceBlocks in w-[60%] with badges, no external/save, no dialog
    fireEvent.click(getByTestId("context-member-open-file"));
    await waitFor(() => expect(getByTestId("document-preview")).toBeTruthy());
    expect(readDocx).not.toHaveBeenCalled();
    expect(readSpaceBlocks).toHaveBeenCalledWith("docs/hr-handbook.docx", "spc_a", {
      sourceScope: "company:acme",
    });
    const pane = getByTestId("file-preview-pane");
    expect(pane.className).toContain("w-[60%]");
    expect(pane.textContent).toContain("Компания");
    expect(pane.textContent).toContain("Проверено");
    expect(pane.textContent).toContain("15.08.2099");
    expect(queryByTestId("md-preview-open-external")).toBeNull();
    expect(queryByTestId("md-preview-save")).toBeNull();
    expect(container.querySelectorAll('[role="dialog"]')).toHaveLength(0);
    expect(container.querySelectorAll("[style]")).toHaveLength(0);
  });
});
