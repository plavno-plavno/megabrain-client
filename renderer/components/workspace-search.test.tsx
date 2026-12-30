import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { emptyDialog } from "../../src/shared/dialog";
import { App } from "@/components/app";
import { PagePreviewOcclusionProvider, usePagePreviewOccluded } from "@/components/page-preview-occlusion";
import { SEARCH_DEBOUNCE_MS, splitHighlights, WorkspaceSearchPalette } from "@/components/workspace-search";
import { I18nProvider } from "@/lib/i18n";
import type { MegabrainApi, Result, SearchHit, SearchQueryInput, SearchResults, UiEvent, UiSnapshot } from "@/lib/api";

function installMockApi(overrides: Partial<MegabrainApi> = {}) {
  const listeners = new Set<(e: UiEvent) => void>();
  const searchWorkspace = vi.fn(
    async (_req: SearchQueryInput): Promise<Result<SearchResults>> => ({
      ok: true,
      value: {
        query: _req.query,
        totalByCategory: { spaces: 0, chats: 0, threads: 0, files: 0 },
        hits: [],
        hasMore: false,
      },
    }),
  );
  const api: Partial<MegabrainApi> = {
    searchWorkspace,
    onEvent: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    ...overrides,
  };
  (globalThis as { megabrain?: unknown }).megabrain = api;
  return {
    searchWorkspace: api.searchWorkspace as ReturnType<typeof vi.fn>,
    emit: (e: UiEvent) => {
      for (const fn of [...listeners]) fn(e);
    },
  };
}

const makeHit = (over: Partial<SearchHit> & { id: string; kind: SearchHit["kind"] }): SearchHit => ({
  scope: over.kind === "space" || over.kind === "thread" || over.kind === "thread_message" ? "space" : "personal",
  title: `Title ${over.id}`,
  snippet: `Snippet ${over.id}`,
  titleHighlights: [],
  snippetHighlights: [],
  updatedAt: "2026-12-10T10:00:00Z",
  score: 1,
  ...over,
});

function OcclusionProbe() {
  const occluded = usePagePreviewOccluded();
  return <span data-testid="occlusion-probe" data-occluded={String(occluded)} />;
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  delete (globalThis as { megabrain?: unknown }).megabrain;
  document.documentElement.dir = "ltr";
  document.documentElement.lang = "ru";
});

describe("WorkspaceSearchPalette (3.1)", () => {
  it("workspace-search-ui: Скрытие активного HTML-предпросмотра при открытии палитры поиска", () => {
    installMockApi();
    const { rerender } = render(
      <PagePreviewOcclusionProvider>
        <OcclusionProbe />
        <WorkspaceSearchPalette open={false} online onClose={vi.fn()} onSelect={vi.fn()} />
      </PagePreviewOcclusionProvider>,
    );
    expect(screen.getByTestId("occlusion-probe").dataset.occluded).toBe("false");

    rerender(
      <PagePreviewOcclusionProvider>
        <OcclusionProbe />
        <WorkspaceSearchPalette open={true} online onClose={vi.fn()} onSelect={vi.fn()} />
      </PagePreviewOcclusionProvider>,
    );
    expect(screen.getByTestId("occlusion-probe").dataset.occluded).toBe("true");
    const dlg = screen.getByRole("dialog");
    expect(dlg.getAttribute("aria-modal")).toBe("true");

    rerender(
      <PagePreviewOcclusionProvider>
        <OcclusionProbe />
        <WorkspaceSearchPalette open={false} online onClose={vi.fn()} onSelect={vi.fn()} />
      </PagePreviewOcclusionProvider>,
    );
    expect(screen.getByTestId("occlusion-probe").dataset.occluded).toBe("false");
  });

  it("workspace-search-ui: Дебаунс ввода и игнорирование устаревшего ответа сервера", async () => {
    vi.useFakeTimers();
    const pending: { query: string; resolve: (r: Result<SearchResults>) => void }[] = [];
    const { searchWorkspace } = installMockApi({
      searchWorkspace: vi.fn(
        (req: SearchQueryInput) =>
          new Promise<Result<SearchResults>>((resolve) => {
            pending.push({ query: req.query, resolve });
          }),
      ),
    });

    render(<WorkspaceSearchPalette open online onClose={vi.fn()} onSelect={vi.fn()} />);
    const input = screen.getByTestId("workspace-search-input");

    // Rapid typing triggers only one request after debounce (~180 ms)
    fireEvent.change(input, { target: { value: "д" } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
    expect(searchWorkspace).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { value: "дог" } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SEARCH_DEBOUNCE_MS);
    });
    expect(searchWorkspace).toHaveBeenCalledTimes(1);
    expect(searchWorkspace).toHaveBeenLastCalledWith(expect.objectContaining({ query: "дог" }));

    // Second query sent before first resolves
    fireEvent.change(input, { target: { value: "договор" } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SEARCH_DEBOUNCE_MS);
    });
    expect(searchWorkspace).toHaveBeenCalledTimes(2);
    expect(pending).toHaveLength(2);

    // Newer response resolves first
    await act(async () => {
      pending[1]!.resolve({
        ok: true,
        value: {
          query: "договор",
          totalByCategory: { spaces: 0, chats: 1, threads: 0, files: 0 },
          hits: [makeHit({ id: "fresh", kind: "personal_message", title: "Актуальный договор" })],
          hasMore: false,
        },
      });
    });
    expect(screen.getByText("Актуальный договор")).toBeTruthy();

    // Stale response resolves later and must NOT overwrite fresh results
    await act(async () => {
      pending[0]!.resolve({
        ok: true,
        value: {
          query: "дог",
          totalByCategory: { spaces: 0, chats: 1, threads: 0, files: 0 },
          hits: [makeHit({ id: "stale", kind: "personal_message", title: "Устаревший ответ" })],
          hasMore: false,
        },
      });
    });
    expect(screen.getByText("Актуальный договор")).toBeTruthy();
    expect(screen.queryByText("Устаревший ответ")).toBeNull();
  });

  it("workspace-search-ui: Фильтрация выдачи по категориям со счетчиками", async () => {
    const { searchWorkspace } = installMockApi({
      searchWorkspace: vi.fn(async (req: SearchQueryInput): Promise<Result<SearchResults>> => {
        const allHits: SearchHit[] = [
          makeHit({ id: "h-sp", kind: "space", spaceId: "spc_1", title: "Проект Ромашка" }),
          makeHit({ id: "h-ch", kind: "personal_message", conversationId: "c-1", messageId: "m-1", title: "Чат Ромашка" }),
          makeHit({ id: "h-th", kind: "thread_message", spaceId: "spc_1", threadId: "t-1", messageId: "m-2", title: "Тред Ромашка" }),
          makeHit({ id: "h-fi", kind: "file", filePath: "docs/romashka.md", section: "docs/", title: "Файл Ромашка" }),
        ];
        const filtered = req.types ? allHits.filter((h) => req.types!.includes(h.kind)) : allHits;
        return {
          ok: true,
          value: {
            query: req.query,
            totalByCategory: { spaces: 1, chats: 1, threads: 1, files: 1 },
            hits: filtered,
            hasMore: false,
          },
        };
      }),
    });

    render(<WorkspaceSearchPalette open online onClose={vi.fn()} onSelect={vi.fn()} />);
    fireEvent.change(screen.getByTestId("workspace-search-input"), { target: { value: "Ромашка" } });

    await waitFor(() => expect(screen.getAllByTestId("search-hit")).toHaveLength(4));
    expect(screen.getByTestId("search-tab-count-all").textContent).toBe("4");
    expect(screen.getByTestId("search-tab-count-chats").textContent).toBe("1");
    expect(screen.getByTestId("search-tab-count-spaces").textContent).toBe("2");
    expect(screen.getByTestId("search-tab-count-files").textContent).toBe("1");

    fireEvent.click(screen.getByTestId("search-tab-files"));
    await waitFor(() => expect(screen.getAllByTestId("search-hit")).toHaveLength(1));
    expect(searchWorkspace).toHaveBeenLastCalledWith(expect.objectContaining({ types: ["file"] }));
    expect(screen.getByText("Файл Ромашка")).toBeTruthy();

    fireEvent.click(screen.getByTestId("search-tab-chats"));
    await waitFor(() =>
      expect(searchWorkspace).toHaveBeenLastCalledWith(expect.objectContaining({ types: ["conversation", "personal_message"] })),
    );

    fireEvent.click(screen.getByTestId("search-tab-spaces"));
    await waitFor(() =>
      expect(searchWorkspace).toHaveBeenLastCalledWith(expect.objectContaining({ types: ["space", "thread", "thread_message"] })),
    );
  });

  it("workspace-search-ui: Ограничение поиска текущим пространством", async () => {
    const { searchWorkspace } = installMockApi();
    const { rerender } = render(<WorkspaceSearchPalette open online activeSpaceId={null} onClose={vi.fn()} onSelect={vi.fn()} />);
    expect(screen.queryByTestId("search-scope-space")).toBeNull();

    rerender(
      <WorkspaceSearchPalette open online activeSpaceId="spc_alpha" activeSpaceTitle="Альфа" onClose={vi.fn()} onSelect={vi.fn()} />,
    );
    const checkbox = screen.getByTestId("search-scope-space") as HTMLInputElement;
    expect(checkbox.checked).toBe(false);

    fireEvent.change(screen.getByTestId("workspace-search-input"), { target: { value: "отчёт" } });
    await waitFor(() => expect(searchWorkspace).toHaveBeenCalledTimes(1));
    expect(searchWorkspace.mock.calls[0]?.[0]).not.toHaveProperty("spaceId");

    fireEvent.click(checkbox);
    await waitFor(() => expect(searchWorkspace).toHaveBeenCalledTimes(2));
    expect(searchWorkspace.mock.calls[1]?.[0]).toMatchObject({ query: "отчёт", spaceId: "spc_alpha" });

    fireEvent.click(checkbox);
    await waitFor(() => expect(searchWorkspace).toHaveBeenCalledTimes(3));
    expect(searchWorkspace.mock.calls[2]?.[0]).not.toHaveProperty("spaceId");
  });

  it("workspace-search-ui: Подгрузка дополнительных результатов при наличии следующей страницы", async () => {
    const { searchWorkspace } = installMockApi({
      searchWorkspace: vi.fn(async (req: SearchQueryInput): Promise<Result<SearchResults>> => {
        if ((req.offset ?? 0) === 0) {
          return {
            ok: true,
            value: {
              query: req.query,
              totalByCategory: { spaces: 0, chats: 3, threads: 0, files: 0 },
              hits: [
                makeHit({ id: "h-1", kind: "personal_message", title: "Первое" }),
                makeHit({ id: "h-2", kind: "personal_message", title: "Второе" }),
              ],
              hasMore: true,
            },
          };
        }
        return {
          ok: true,
          value: {
            query: req.query,
            totalByCategory: { spaces: 0, chats: 3, threads: 0, files: 0 },
            // Includes duplicate h-2 to verify deduplication
            hits: [
              makeHit({ id: "h-2", kind: "personal_message", title: "Второе" }),
              makeHit({ id: "h-3", kind: "personal_message", title: "Третье" }),
            ],
            hasMore: false,
          },
        };
      }),
    });

    render(<WorkspaceSearchPalette open online onClose={vi.fn()} onSelect={vi.fn()} />);
    fireEvent.change(screen.getByTestId("workspace-search-input"), { target: { value: "тест" } });

    await waitFor(() => expect(screen.getByTestId("search-load-more")).toBeTruthy());
    expect(screen.getAllByTestId("search-hit")).toHaveLength(2);

    fireEvent.click(screen.getByTestId("search-load-more"));
    await waitFor(() => expect(screen.getAllByTestId("search-hit")).toHaveLength(3));
    expect(searchWorkspace).toHaveBeenLastCalledWith(expect.objectContaining({ offset: 2 }));
    expect(screen.queryByTestId("search-load-more")).toBeNull();
  });

  it("workspace-search-ui: Безопасная подсветка совпадений по диапазонам сервера", async () => {
    // Pure splitHighlights normalization: overlapping, out-of-bounds, inverted
    expect(
      splitHighlights("Привет мир", [
        { start: 2, end: 5 },
        { start: 4, end: 7 },
        { start: -10, end: 1 },
        { start: 8, end: 5 },
        { start: 9, end: 999 },
      ]),
    ).toEqual([
      { text: "П", matched: true },
      { text: "р", matched: false },
      { text: "ивет ", matched: true },
      { text: "ми", matched: false },
      { text: "р", matched: true },
    ]);

    installMockApi({
      searchWorkspace: vi.fn(async (): Promise<Result<SearchResults>> => ({
        ok: true,
        value: {
          query: "кварц",
          totalByCategory: { spaces: 0, chats: 1, threads: 0, files: 0 },
          hits: [
            makeHit({
              id: "h-mark",
              kind: "personal_message",
              title: "Отчёт Кварц Q4",
              snippet: "Проверка Кварц и ещё кварц",
              titleHighlights: [
                { start: 6, end: 11 },
                { start: 8, end: 11 }, // overlapping
              ],
              snippetHighlights: [
                { start: 9, end: 14 },
                { start: 21, end: 100 }, // clamped
              ],
            }),
          ],
          hasMore: false,
        },
      })),
    });

    render(<WorkspaceSearchPalette open online onClose={vi.fn()} onSelect={vi.fn()} />);
    fireEvent.change(screen.getByTestId("workspace-search-input"), { target: { value: "кварц" } });

    await waitFor(() => expect(screen.getAllByTestId("search-hit")).toHaveLength(1));
    const marks = screen.getByTestId("workspace-search-dialog").querySelectorAll("mark");
    expect(Array.from(marks).map((m) => m.textContent)).toEqual(["Кварц", "Кварц", "кварц"]);
  });

  it("workspace-search-ui: Нейтрализация HTML-разметки и скриптов в заголовках и сниппетах", async () => {
    const xssTitle = '<img src=x onerror=alert(1)>';
    const xssSnippet = '<script>alert("xss")</script> текст';
    installMockApi({
      searchWorkspace: vi.fn(async (): Promise<Result<SearchResults>> => ({
        ok: true,
        value: {
          query: "alert",
          totalByCategory: { spaces: 0, chats: 1, threads: 0, files: 0 },
          hits: [
            makeHit({
              id: "h-xss",
              kind: "personal_message",
              title: xssTitle,
              snippet: xssSnippet,
              titleHighlights: [{ start: 19, end: 24 }],
              snippetHighlights: [{ start: 8, end: 13 }],
            }),
          ],
          hasMore: false,
        },
      })),
    });

    render(<WorkspaceSearchPalette open online onClose={vi.fn()} onSelect={vi.fn()} />);
    fireEvent.change(screen.getByTestId("workspace-search-input"), { target: { value: "alert" } });

    await waitFor(() => expect(screen.getAllByTestId("search-hit")).toHaveLength(1));
    const dialog = screen.getByTestId("workspace-search-dialog");
    expect(dialog.querySelector("img")).toBeNull();
    expect(dialog.querySelector("script")).toBeNull();
    expect(screen.getByTestId("search-hit-title").textContent).toBe(xssTitle);
    expect(screen.getByTestId("search-hit-snippet").textContent).toBe(xssSnippet);

    // Ensure source never uses dangerouslySetInnerHTML
    const src = readFileSync(join(process.cwd(), "renderer/components/workspace-search.tsx"), "utf8");
    expect(src).not.toContain("dangerouslySetInnerHTML");
  });

  it("workspace-search-ui: Перемещение по результатам и выбор клавишами клавиатуры", async () => {
    const onClose = vi.fn();
    const onSelect = vi.fn();
    const hit1 = makeHit({ id: "h-1", kind: "personal_message", title: "Первый чат" });
    const hit2 = makeHit({ id: "h-2", kind: "personal_message", title: "Второй чат" });
    installMockApi({
      searchWorkspace: vi.fn(async (): Promise<Result<SearchResults>> => ({
        ok: true,
        value: {
          query: "чат",
          totalByCategory: { spaces: 0, chats: 2, threads: 0, files: 0 },
          hits: [hit1, hit2],
          hasMore: false,
        },
      })),
    });

    render(<WorkspaceSearchPalette open online onClose={onClose} onSelect={onSelect} />);
    const input = screen.getByTestId("workspace-search-input");
    fireEvent.change(input, { target: { value: "чат" } });
    await waitFor(() => expect(screen.getAllByTestId("search-hit")).toHaveLength(2));

    const dialog = screen.getByTestId("workspace-search-dialog");
    expect(screen.getAllByTestId("search-hit")[0]?.dataset.active).toBe("true");

    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(screen.getAllByTestId("search-hit")[1]?.dataset.active).toBe("true");

    fireEvent.keyDown(input, { key: "ArrowUp" });
    expect(screen.getAllByTestId("search-hit")[0]?.dataset.active).toBe("true");

    // Tab moves focus across palette controls (clear button, tabs)
    fireEvent.keyDown(dialog, { key: "Tab" });
    expect(document.activeElement).not.toBe(input);

    // Move back to input, select second hit, press Enter
    input.focus();
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onSelect).toHaveBeenCalledWith(hit2, "чат");
    expect(onClose).toHaveBeenCalled();
  });

  it("workspace-search-ui: Отображение пустого состояния, загрузки и отсутствия совпадений", async () => {
    let resolveSearch!: (r: Result<SearchResults>) => void;
    installMockApi({
      searchWorkspace: vi.fn(
        () =>
          new Promise<Result<SearchResults>>((resolve) => {
            resolveSearch = resolve;
          }),
      ),
    });

    render(<WorkspaceSearchPalette open online onClose={vi.fn()} onSelect={vi.fn()} />);
    expect(screen.getByTestId("search-state-empty-query")).toBeTruthy();

    fireEvent.change(screen.getByTestId("workspace-search-input"), { target: { value: "несуществующее" } });
    expect(screen.queryByTestId("search-state-no-results")).toBeNull();
    await waitFor(() => expect(screen.getByTestId("search-state-loading")).toBeTruthy());
    expect(screen.queryByTitle("Нолик")).toBeNull();

    await act(async () => {
      resolveSearch({
        ok: true,
        value: {
          query: "несуществующее",
          totalByCategory: { spaces: 0, chats: 0, threads: 0, files: 0 },
          hits: [],
          hasMore: false,
        },
      });
    });
    expect(screen.getByTestId("search-state-no-results").contains(screen.getByTitle("Нолик"))).toBe(true);
    fireEvent.change(screen.getByTestId("workspace-search-input"), { target: { value: "новое" } });
    expect(screen.queryByTitle("Нолик")).toBeNull();
  });

  it("workspace-search-ui: Обработка отсутствия связи и ошибки сервера в палитре", async () => {
    const searchMock = vi
      .fn<MegabrainApi["searchWorkspace"]>()
      .mockResolvedValueOnce({ ok: false, error: { code: "internal", message: "search backend failed" } })
      .mockResolvedValueOnce({
        ok: true,
        value: {
          query: "отчёт",
          totalByCategory: { spaces: 0, chats: 1, threads: 0, files: 0 },
          hits: [makeHit({ id: "h-ok", kind: "personal_message", title: "Найден после повтора" })],
          hasMore: false,
        },
      });
    installMockApi({ searchWorkspace: searchMock });

    const { rerender } = render(<WorkspaceSearchPalette open online={false} onClose={vi.fn()} onSelect={vi.fn()} />);
    fireEvent.change(screen.getByTestId("workspace-search-input"), { target: { value: "отчёт" } });
    await waitFor(() => expect(screen.getByTestId("search-state-error").dataset.errorCode).toBe("offline"));

    // Back online -> retry triggers server error -> retry again succeeds
    rerender(<WorkspaceSearchPalette open online={true} onClose={vi.fn()} onSelect={vi.fn()} />);
    fireEvent.click(screen.getByTestId("search-retry"));
    await waitFor(() => expect(screen.getByTestId("search-state-error").dataset.errorCode).toBe("internal"));
    expect(screen.getByText("search backend failed")).toBeTruthy();
    expect(screen.queryByTitle("Нолик")).toBeNull();

    fireEvent.click(screen.getByTestId("search-retry"));
    await waitFor(() => expect(screen.getByText("Найден после повтора")).toBeTruthy());
  });

  it("workspace-search-ui: Сброс контекста поиска при отзыве пространства или выходе из сессии", async () => {
    const onClose = vi.fn();
    const { emit, searchWorkspace } = installMockApi({
      searchWorkspace: vi.fn(async (req: SearchQueryInput): Promise<Result<SearchResults>> => ({
        ok: true,
        value: {
          query: req.query,
          totalByCategory: { spaces: 0, chats: 1, threads: 0, files: 0 },
          hits: [makeHit({ id: "h-1", kind: "personal_message", title: "Результат" })],
          hasMore: false,
        },
      })),
    });

    render(<WorkspaceSearchPalette open online activeSpaceId="spc_revoked" onClose={onClose} onSelect={vi.fn()} />);
    fireEvent.click(screen.getByTestId("search-scope-space"));
    fireEvent.change(screen.getByTestId("workspace-search-input"), { target: { value: "запрос" } });
    await waitFor(() => expect(searchWorkspace).toHaveBeenCalledWith(expect.objectContaining({ spaceId: "spc_revoked" })));

    // Revoking active space resets scope toggle, shows notice, and re-runs globally
    act(() => {
      emit({ kind: "space.revoked", spaceId: "spc_revoked", reason: "member_removed" });
    });
    expect((screen.getByTestId("search-scope-space") as HTMLInputElement).checked).toBe(false);
    expect(screen.getByTestId("search-revoked-notice")).toBeTruthy();
    await waitFor(() => expect(searchWorkspace).toHaveBeenCalledTimes(2));
    expect(searchWorkspace.mock.calls[1]?.[0]).not.toHaveProperty("spaceId");

    // Sign-out closes palette and clears results from memory
    act(() => {
      emit({
        kind: "status",
        status: { session: { state: "signed_out", ephemeral: false }, connection: "idle", policy: null },
      });
    });
    expect(onClose).toHaveBeenCalled();
    expect((screen.getByTestId("workspace-search-input") as HTMLInputElement).value).toBe("");
    expect(screen.queryByTestId("search-hit")).toBeNull();
  });

  it("workspace-search-ui: Корректное отображение палитры поиска в режиме RTL", async () => {
    installMockApi({
      searchWorkspace: vi.fn(async (): Promise<Result<SearchResults>> => ({
        ok: true,
        value: {
          query: "تقرير",
          totalByCategory: { spaces: 0, chats: 0, threads: 0, files: 1 },
          hits: [
            makeHit({
              id: "h-rtl",
              kind: "file",
              filePath: "docs/q4-report.md",
              section: "docs/",
              title: "تقرير الربع الرابع",
              snippet: "ملخص المبيعات",
              titleHighlights: [{ start: 0, end: 5 }],
              snippetHighlights: [],
            }),
          ],
          hasMore: false,
        },
      })),
    });

    render(
      <I18nProvider lang="ar">
        <WorkspaceSearchPalette open online activeSpaceId="spc_1" onClose={vi.fn()} onSelect={vi.fn()} />
      </I18nProvider>,
    );

    await waitFor(() => expect(document.documentElement.dir).toBe("rtl"));
    fireEvent.change(screen.getByTestId("workspace-search-input"), { target: { value: "تقرير" } });
    await waitFor(() => expect(screen.getAllByTestId("search-hit")).toHaveLength(1));

    // Verify logical CSS classes (no hardcoded physical ml-/mr-/pl-/pr-/text-left/text-right)
    const src = readFileSync(join(process.cwd(), "renderer/components/workspace-search.tsx"), "utf8");
    expect(src).not.toMatch(/\b(?:ml|mr|pl|pr|left|right)-\d/);
    expect(src).not.toMatch(/\btext-(?:left|right)\b/);
    expect(src).toContain("ms-auto");
    expect(src).toContain("text-start");
    expect(screen.getByTestId("search-hit-meta").getAttribute("dir")).toBe("ltr");
  });
});

function installAppApi(signedIn: boolean) {
  const listeners = new Set<(e: UiEvent) => void>();
  const snapshot: UiSnapshot = {
    status: {
      session: { state: signedIn ? "signed_in" : "signed_out", userId: "user:42", email: "user@example.org", ephemeral: false },
      connection: signedIn ? "online" : "idle",
      policy: { allowRoots: true, canCreateSpace: true },
    },
    dialog: emptyDialog(),
    roots: [],
    filesEnabled: true,
  };
  const api: Partial<MegabrainApi> = {
    getState: async () => snapshot,
    onEvent: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    listConversations: async () => ({ ok: true, value: { currentId: "c1", conversations: [] } }),
    listSpaces: async () => ({
      ok: true,
      value: [{ id: "spc_1", title: "Команда", description: "", status: "active", role: "owner", unreadCount: 0, activeRunsCount: 0 }],
    }),
    getSpace: async () => ({
      ok: true,
      value: {
        id: "spc_1",
        title: "Команда",
        description: "",
        status: "active",
        role: "owner",
        members: [],
        agents: [],
        connections: [],
      },
    }),
    listThreads: async () => ({ ok: true, value: [] }),
    listSpace: async () => ({ ok: true, value: [] }),
    listOperations: async () => [],
    getNotificationSettings: async () => ({
      ok: true,
      value: { email: null, phone: null, channel: "email", whatsappAvailable: false, mailbox: null, mailProviders: [] },
    }),
    syncUnread: async () => ({ ok: true, value: [] }),
    setActiveView: async () => undefined,
    searchWorkspace: async (req) => ({
      ok: true,
      value: { query: req.query, totalByCategory: { spaces: 0, chats: 0, threads: 0, files: 0 }, hits: [], hasMore: false },
    }),
  };
  (globalThis as { megabrain?: unknown }).megabrain = api;
  return {
    emit: (e: UiEvent) => {
      for (const fn of [...listeners]) fn(e);
    },
  };
}

describe("App — точки входа палитры поиска (3.2)", () => {
  it("workspace-search-ui: Открытие палитры по сочетанию Cmd или Ctrl и K с любого экрана", async () => {
    // Before sign-in: Cmd/Ctrl+K must NOT open search palette
    installAppApi(false);
    render(<App />);
    await screen.findByTestId("login");
    fireEvent.keyDown(window, { key: "k", code: "KeyK", ctrlKey: true });
    expect(screen.queryByTestId("workspace-search-dialog")).toBeNull();
    cleanup();

    // After sign-in: works across all screens (dialog, files, folders, log, settings, space) + shortcut.search event
    const { emit } = installAppApi(true);
    render(<App />);
    await screen.findByTestId("nav-dialog");

    const screenTestIds = ["nav-dialog", "nav-files", "nav-folders", "nav-log", "nav-settings"] as const;
    for (const navId of screenTestIds) {
      if (navId === "nav-settings") fireEvent.click(await screen.findByTestId("user-settings"));
      fireEvent.click(screen.getByTestId(navId));
      fireEvent.keyDown(window, { key: "k", code: "KeyK", ctrlKey: true });
      const dlg = await screen.findByRole("dialog");
      expect(dlg.getAttribute("aria-modal")).toBe("true");
      expect(document.activeElement).toBe(screen.getByTestId("workspace-search-input"));
      fireEvent.keyDown(screen.getByTestId("workspace-search-input"), { key: "Escape" });
      expect(screen.queryByTestId("workspace-search-dialog")).toBeNull();
    }

    // Inside collaborative space + Cmd+K (metaKey) and non-Latin physical KeyK
    const spaceBtn = await screen.findByTestId("space-nav-item");
    fireEvent.click(spaceBtn);
    await screen.findByTestId("space-workspace");
    fireEvent.keyDown(window, { key: "л", code: "KeyK", metaKey: true });
    expect(await screen.findByTestId("workspace-search-dialog")).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByTestId("workspace-search-input"));
    fireEvent.keyDown(screen.getByTestId("workspace-search-input"), { key: "Escape" });
    expect(screen.queryByTestId("workspace-search-dialog")).toBeNull();

    // Trigger via main-process shortcut.search event (from HTML WebContentsView)
    act(() => emit({ kind: "shortcut.search" }));
    expect(await screen.findByTestId("workspace-search-dialog")).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByTestId("workspace-search-input"));
  });

  it("workspace-search-ui: Открытие палитры по кнопке поиска в развернутом и компактном меню", async () => {
    localStorage.clear();
    installAppApi(true);
    render(<App />);

    // Expanded sidebar: button with label and shortcut badge
    const searchBtn = await screen.findByTestId("nav-search");
    expect(screen.getByTestId("nav-search-shortcut")).toBeTruthy();
    fireEvent.click(searchBtn);
    expect(await screen.findByTestId("workspace-search-dialog")).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByTestId("workspace-search-input"));
    fireEvent.keyDown(screen.getByTestId("workspace-search-input"), { key: "Escape" });
    expect(screen.queryByTestId("workspace-search-dialog")).toBeNull();

    // Compact sidebar: icon-only button still opens palette and focuses input
    fireEvent.click(screen.getByTestId("sidebar-toggle"));
    expect(screen.getByTestId("sidebar").dataset.compact).toBe("true");
    expect(screen.queryByTestId("nav-search-shortcut")).toBeNull();
    fireEvent.click(screen.getByTestId("nav-search"));
    expect(await screen.findByTestId("workspace-search-dialog")).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByTestId("workspace-search-input"));
  });

  it("client-ui-performance: Стабильная подписка WorkspaceSearchPalette без переподписки на каждый ввод", async () => {
    const listeners = new Set<(e: UiEvent) => void>();
    const unsubscribe = vi.fn();
    const onEvent = vi.fn((fn: (e: UiEvent) => void) => {
      listeners.add(fn);
      return () => {
        unsubscribe();
        listeners.delete(fn);
      };
    });
    const searchWorkspace = vi.fn(
      async (req: SearchQueryInput): Promise<Result<SearchResults>> => ({
        ok: true,
        value: {
          query: req.query,
          totalByCategory: { spaces: 0, chats: 0, threads: 0, files: 0 },
          hits: [],
          hasMore: false,
        },
      }),
    );
    installMockApi({ onEvent, searchWorkspace });

    const onClose = vi.fn();
    const { rerender, unmount } = render(
      <WorkspaceSearchPalette open online activeSpaceId="spc_1" onClose={onClose} onSelect={vi.fn()} />,
    );
    expect(onEvent).toHaveBeenCalledTimes(1);
    expect(unsubscribe).toHaveBeenCalledTimes(0);

    const input = screen.getByTestId("workspace-search-input");
    const chars = "договор123";
    for (let i = 1; i <= chars.length; i += 1) {
      fireEvent.change(input, { target: { value: chars.slice(0, i) } });
    }
    // Switching category and activeSpaceId must also keep the single IPC subscription stable.
    fireEvent.click(screen.getByTestId("search-tab-files"));
    rerender(<WorkspaceSearchPalette open online activeSpaceId="spc_2" onClose={onClose} onSelect={vi.fn()} />);

    expect(onEvent).toHaveBeenCalledTimes(1);
    expect(unsubscribe).toHaveBeenCalledTimes(0);

    // The single subscription still reacts to space.revoked with the latest state via ref.
    act(() => {
      for (const fn of [...listeners]) {
        fn({ kind: "space.revoked", spaceId: "spc_2", reason: "member_removed" });
      }
    });
    await waitFor(() => expect(screen.getByTestId("search-revoked-notice")).toBeTruthy());

    // And sign-out still resets state and closes palette cleanly.
    act(() => {
      for (const fn of [...listeners]) {
        fn({
          kind: "status",
          status: {
            connection: "idle",
            session: { state: "signed_out", ephemeral: false },
            policy: null,
          },
        });
      }
    });
    expect(onClose).toHaveBeenCalledTimes(1);

    unmount();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });
});
