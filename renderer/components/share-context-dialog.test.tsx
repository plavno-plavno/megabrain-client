import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { queryCache } from "@/lib/query-cache";
import { PagePreviewOcclusionProvider, usePagePreviewOccluded } from "./page-preview-occlusion";
import { ShareContextDialog } from "./share-context-dialog";

const ML_JARGON_RE = /вектор|чанк|\brag\b|эмбеддинг|\bvlm\b|\bocr\b/i;

afterEach(() => {
  cleanup();
  queryCache.clear();
  delete (globalThis as { megabrain?: unknown }).megabrain;
});

function OcclusionProbe() {
  const occluded = usePagePreviewOccluded();
  return <span data-testid="occlusion-probe">{String(occluded)}</span>;
}

describe("space-context-ui (Stage 3): ShareContextDialog", () => {
  it("вызывает usePagePreviewOcclude(open), отправляет mode='snapshot' и не использует inline style или ML-жаргон", async () => {
    const shareContext = vi.fn().mockResolvedValue({
      ok: true,
      value: {
        id: "shr_1",
        contextId: "ctx_1",
        mode: "snapshot",
        snapshotId: "snap_1",
        snapshotAt: "2026-12-14T12:00:00.000Z",
        targetType: "space",
        targetId: "spc_b",
        permissions: ["search", "read"],
        canReshare: false,
        grantedBy: "u1",
        createdAt: "2026-12-14T12:00:00.000Z",
      },
    });
    (globalThis as { megabrain?: unknown }).megabrain = {
      listSpaces: vi.fn().mockResolvedValue({
        ok: true,
        value: [
          { id: "spc_a", title: "Space A", role: "owner", memberCount: 2, threadCount: 1, updatedAt: "2026-12-14T00:00:00.000Z" },
          { id: "spc_b", title: "Space B", role: "editor", memberCount: 3, threadCount: 2, updatedAt: "2026-12-14T00:00:00.000Z" },
        ],
      }),
      shareContext,
    };

    const onClose = vi.fn();
    const onShared = vi.fn();

    const { container, getByTestId, rerender } = render(
      <PagePreviewOcclusionProvider>
        <OcclusionProbe />
        <ShareContextDialog
          open={true}
          mode="share-out"
          context={{ id: "ctx_1", name: "Тендер Ромашка", spaceId: "spc_a", scopeId: "shared:spc_a" }}
          onClose={onClose}
          onShared={onShared}
        />
      </PagePreviewOcclusionProvider>,
    );

    await waitFor(() => expect(getByTestId("occlusion-probe").textContent).toBe("true"));
    await waitFor(() => expect(getByTestId("share-target-space")).toBeTruthy());

    // Zero inline style="..." and zero ML jargon
    expect(container.querySelectorAll("[style]")).toHaveLength(0);
    expect(getByTestId("share-context-dialog").textContent ?? "").not.toMatch(ML_JARGON_RE);

    // Select snapshot mode and submit
    fireEvent.click(getByTestId("share-mode-snapshot"));
    fireEvent.click(getByTestId("share-context-submit"));

    await waitFor(() => expect(shareContext).toHaveBeenCalledTimes(1));
    expect(shareContext).toHaveBeenCalledWith({
      contextId: "ctx_1",
      spaceId: "spc_a",
      mode: "snapshot",
      targetType: "space",
      targetId: "spc_b",
    });
    expect(onShared).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);

    // Closing dialog releases page-preview occlusion back to false
    rerender(
      <PagePreviewOcclusionProvider>
        <OcclusionProbe />
        <ShareContextDialog
          open={false}
          mode="share-out"
          context={{ id: "ctx_1", name: "Тендер Ромашка", spaceId: "spc_a", scopeId: "shared:spc_a" }}
          onClose={onClose}
          onShared={onShared}
        />
      </PagePreviewOcclusionProvider>,
    );
    await waitFor(() => expect(getByTestId("occlusion-probe").textContent).toBe("false"));
  });

  it("в режиме share-out поддерживает шаринг в конкретный тред формата spaceId/threadId", async () => {
    const shareContext = vi.fn().mockResolvedValue({
      ok: true,
      value: {
        id: "shr_t",
        contextId: "ctx_1",
        mode: "live",
        targetType: "thread",
        targetId: "spc_b/thr_pricing",
        permissions: ["search", "read"],
        canReshare: false,
        grantedBy: "u1",
        createdAt: "2026-12-14T12:00:00.000Z",
      },
    });
    (globalThis as { megabrain?: unknown }).megabrain = {
      listSpaces: vi.fn().mockResolvedValue({
        ok: true,
        value: [{ id: "spc_b", title: "Space B", role: "editor", memberCount: 2, threadCount: 1, updatedAt: "2026-12-14T00:00:00.000Z" }],
      }),
      listThreads: vi.fn().mockResolvedValue({
        ok: true,
        value: [{ id: "thr_pricing", title: "#pricing", messageCount: 3, updatedAt: "2026-12-14T00:00:00.000Z" }],
      }),
      shareContext,
    };

    const { getByTestId } = render(
      <ShareContextDialog
        open={true}
        mode="share-out"
        context={{ id: "ctx_1", name: "Тендер Ромашка", spaceId: "spc_a", scopeId: "shared:spc_a" }}
        onClose={() => {}}
      />,
    );

    await waitFor(() => expect(getByTestId("share-target-space")).toBeTruthy());
    fireEvent.click(getByTestId("share-target-kind-thread"));
    await waitFor(() => expect(getByTestId("share-target-thread")).toBeTruthy());
    fireEvent.click(getByTestId("share-context-submit"));

    await waitFor(() => expect(shareContext).toHaveBeenCalledTimes(1));
    expect(shareContext).toHaveBeenCalledWith({
      contextId: "ctx_1",
      spaceId: "spc_a",
      mode: "live",
      targetType: "thread",
      targetId: "spc_b/thr_pricing",
    });
  });

  it("Stage 5 (2.3): в режиме attach-here исключает контексты уровня department и company из пикера", async () => {
    const now = "2026-12-16T00:00:00.000Z";
    (globalThis as { megabrain?: unknown }).megabrain = {
      listSpaces: vi.fn().mockResolvedValue({
        ok: true,
        value: [{ id: "spc_a", title: "Space A", role: "owner", memberCount: 2, threadCount: 1, updatedAt: now }],
      }),
      listContexts: vi.fn().mockResolvedValue({
        ok: true,
        value: [
          {
            id: "ctx_space",
            level: "space",
            scopeId: "shared:spc_a",
            spaceId: "spc_a",
            name: "Тендер Ромашка",
            description: "",
            isDefault: false,
            verified: false,
            memberCount: 2,
            shareCount: 0,
            createdBy: "u1",
            updatedAt: now,
          },
          {
            id: "ctx_dept",
            level: "department",
            scopeId: "dept:7",
            name: "Регламенты продаж",
            description: "",
            isDefault: true,
            verified: true,
            memberCount: 3,
            shareCount: 0,
            createdBy: "curator:1",
            updatedAt: now,
          },
          {
            id: "ctx_co",
            level: "company",
            scopeId: "company:acme",
            name: "Стандарты компании",
            description: "",
            isDefault: true,
            verified: true,
            memberCount: 5,
            shareCount: 0,
            createdBy: "curator:1",
            updatedAt: now,
          },
        ],
      }),
    };

    const { getByTestId } = render(
      <ShareContextDialog
        open={true}
        mode="attach-here"
        attachTarget={{ targetType: "thread", targetId: "spc_a/thr_1", label: "Space A / #general", currentSpaceId: "spc_a" }}
        onClose={() => {}}
      />,
    );

    await waitFor(() => expect(getByTestId("attach-context-select")).toBeTruthy());
    const select = getByTestId("attach-context-select") as HTMLSelectElement;
    const optionValues = Array.from(select.options).map((o) => o.value);
    expect(optionValues).toEqual(["ctx_space"]);
    expect(select.textContent).toContain("Тендер Ромашка");
    expect(select.textContent).not.toContain("Регламенты продаж");
    expect(select.textContent).not.toContain("Стандарты компании");
  });

  it("client-ui-performance: SWR/TTL-кэш устраняет всплеск 1+N запросов listContexts и инвалидируется после мутаций", async () => {
    const now = "2026-12-18T00:00:00.000Z";
    const twelveSpaces = Array.from({ length: 12 }, (_, i) => ({
      id: `spc_${i + 1}`,
      title: `Space ${i + 1}`,
      role: "editor" as const,
      memberCount: 2,
      threadCount: 1,
      updatedAt: now,
    }));

    let inFlight = 0;
    let maxInFlight = 0;
    const listSpaces = vi.fn().mockResolvedValue({ ok: true, value: twelveSpaces });
    const listContexts = vi.fn(async (opts?: { spaceId?: string }) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((r) => setTimeout(r, 5));
      inFlight -= 1;
      return {
        ok: true as const,
        value: opts?.spaceId === "spc_1"
          ? [
              {
                id: "ctx_1",
                level: "space" as const,
                scopeId: "shared:spc_1",
                spaceId: "spc_1",
                name: "Тендер Альфа",
                description: "",
                isDefault: false,
                verified: false,
                memberCount: 1,
                shareCount: 0,
                createdBy: "u1",
                updatedAt: now,
              },
            ]
          : [],
      };
    });
    const shareContext = vi.fn().mockResolvedValue({
      ok: true,
      value: {
        id: "shr_new",
        contextId: "ctx_1",
        mode: "live",
        targetType: "thread",
        targetId: "spc_1/thr_1",
        permissions: ["search", "read"],
        canReshare: false,
        grantedBy: "u1",
        createdAt: now,
      },
    });
    (globalThis as { megabrain?: unknown }).megabrain = { listSpaces, listContexts, shareContext };

    const baseProps = {
      mode: "attach-here" as const,
      attachTarget: { targetType: "thread" as const, targetId: "spc_1/thr_1", label: "Space 1 / #general", currentSpaceId: "spc_1" },
      onClose: vi.fn(),
    };

    // 1. First open: fetches personal + 12 spaces with concurrency capped <= 4.
    const { getByTestId, rerender } = render(<ShareContextDialog {...baseProps} open={true} />);
    await waitFor(() => expect(getByTestId("attach-context-select")).toBeTruthy());
    expect(listSpaces).toHaveBeenCalledTimes(1);
    expect(listContexts).toHaveBeenCalledTimes(13);
    expect(maxInFlight).toBeLessThanOrEqual(4);

    // 2. Close and re-open within 15s TTL -> 0 additional listSpaces / listContexts calls!
    rerender(<ShareContextDialog {...baseProps} open={false} />);
    rerender(<ShareContextDialog {...baseProps} open={true} />);
    await waitFor(() => expect(getByTestId("attach-context-select")).toBeTruthy());
    expect(listSpaces).toHaveBeenCalledTimes(1);
    expect(listContexts).toHaveBeenCalledTimes(13);

    // 3. Submit shareContext mutation -> invalidates `contexts:` prefix so next open refreshes listContexts.
    fireEvent.click(getByTestId("share-context-submit"));
    await waitFor(() => expect(shareContext).toHaveBeenCalledTimes(1));

    rerender(<ShareContextDialog {...baseProps} open={false} />);
    rerender(<ShareContextDialog {...baseProps} open={true} />);
    await waitFor(() => expect(listContexts).toHaveBeenCalledTimes(26));
    // `spaces:list` remains cached (still 1 call).
    expect(listSpaces).toHaveBeenCalledTimes(1);
  });
});
