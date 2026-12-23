import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MegabrainApi, SpaceFileView } from "@/lib/api";
import { ArtifactCard, SpaceFilesPage } from "./space-files";

const sampleFiles: SpaceFileView[] = [
  {
    path: "inbox/contract.pdf",
    size: 2048,
    mediaType: "application/pdf",
    createdAt: "2026-12-10T10:00:00Z",
    author: { user: "Иван Петров" },
  },
  {
    path: "artifacts/r/summary.md",
    size: 512,
    mediaType: "text/markdown",
    createdAt: "2026-12-10T10:05:00Z",
    author: { user: "Ольга Смирнова", agent: "sales-report" },
  },
];

function fileCard(name: string) {
  return within(screen.getByText(name).closest("li")!);
}

describe("SpaceFilesPage: совместный режим и роли", () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    delete (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain;
  });

  it("показывает спящего Нолика только в пустой папке и учитывает право загрузки", async () => {
    (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain = {
      listSpace: async () => ({ ok: true, value: [] }),
      onEvent: () => () => undefined,
    };
    const { rerender } = render(<SpaceFilesPage online spaceId="s" spaceRole="editor" />);
    const empty = await screen.findByTestId("space-empty");
    expect(empty.textContent).toContain("Добавьте файл");
    const cat = within(empty).getByTitle("Нолик");
    expect(cat.getAttribute("src")).toBe("/media/cat-nap.webp");
    expect(cat.closest("picture")?.querySelector("source")?.media).toBe("(prefers-reduced-motion: no-preference)");
    rerender(<SpaceFilesPage online spaceId="s" spaceRole="viewer" />);
    expect(empty.textContent).toBe("Здесь пока пусто.");
    fireEvent.change(screen.getByTestId("file-search"), { target: { value: "отчёт" } });
    expect(screen.queryByTitle("Нолик")).toBeNull();
    expect(empty.textContent).toBe("Файлы не найдены");
  });

  it("при ошибке списка файлов не показывает пустую папку", async () => {
    (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain = {
      listSpace: async () => ({ ok: false, error: { code: "offline", message: "offline" } }),
      onEvent: () => () => undefined,
    };
    render(<SpaceFilesPage online />);
    await screen.findByTestId("space-msg");
    expect(screen.queryByTestId("space-empty")).toBeNull();
  });

  it("фильтрует по местным календарным дням, включая обе границы диапазона в обратном порядке", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 11, 14, 12));
    const files = [7, 8, 9, 14].map((day) => ({
      ...sampleFiles[0]!,
      path: `inbox/${day}.pdf`,
      createdAt: new Date(2026, 11, day, day === 8 ? 0 : 23, day === 8 ? 0 : 59).toISOString(),
      ...(day === 9 ? { originThreadId: "t1" } : {}),
    }));
    (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain = {
      listSpace: async () => ({ ok: true, value: files }),
      onEvent: () => () => undefined,
    };
    render(<SpaceFilesPage online spaceId="spc_1" />);
    await screen.findAllByTestId("space-file");
    const paths = () => screen.getAllByTestId("space-file").map((row) => row.dataset.filePath);
    fireEvent.click(screen.getByTestId("file-period"));
    fireEvent.click(screen.getByText("За 7 дней"));
    expect(paths()).toEqual(["inbox/14.pdf", "inbox/9.pdf", "inbox/8.pdf"]);
    fireEvent.click(screen.getByTestId("file-period"));
    const menu = screen.getByTestId("file-period-menu");
    fireEvent.click(menu.querySelector('[data-day="2026-12-09"]')!);
    fireEvent.click(menu.querySelector('[data-day="2026-12-08"]')!);
    expect(paths()).toEqual(["inbox/9.pdf", "inbox/8.pdf"]);
    fireEvent.click(screen.getByTestId("file-thread"));
    fireEvent.click(screen.getByText("Без треда"));
    expect(paths()).toEqual(["inbox/8.pdf"]);
    fireEvent.click(screen.getByTestId("file-reset"));
    expect(paths()).toHaveLength(4);
  });

  it("не показывает запоздавший ответ предыдущей вкладки", async () => {
    let resolveInbox!: (result: { ok: true; value: SpaceFileView[] }) => void;
    const inbox = new Promise<{ ok: true; value: SpaceFileView[] }>((resolve) => {
      resolveInbox = resolve;
    });
    (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain = {
      listSpace: async (prefix) => (prefix === "inbox/" ? inbox : { ok: true as const, value: [sampleFiles[1]!] }),
      onEvent: () => () => undefined,
    };
    render(<SpaceFilesPage online />);
    expect(screen.queryByTestId("file-thread")).toBeNull();
    fireEvent.click(screen.getByTestId("space-section-artifacts"));
    await screen.findByText("summary.md");
    await act(async () => resolveInbox({ ok: true, value: [sampleFiles[0]!] }));
    expect(screen.getByTestId("space-file").dataset.filePath).toBe("artifacts/r/summary.md");
  });

  it("collaborative-spaces-ui: Отображение автора-пользователя и автора-агента в списке файлов", async () => {
    (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain = {
      listSpace: async () => ({ ok: true, value: sampleFiles }),
      onEvent: () => () => undefined,
    };

    render(<SpaceFilesPage online spaceId="spc_1" spaceRole="editor" />);
    const rows = await screen.findAllByTestId("space-file");
    expect(rows).toHaveLength(2);

    const userAuthors = screen.getAllByTestId("file-author-user").map((n) => n.textContent);
    expect(userAuthors[1]).toContain("Иван Петров");
    expect(userAuthors[0]).toContain("Ольга Смирнова");
    expect(screen.getByTestId("file-author-agent").textContent).toContain("sales-report");
  });

  it("collaborative-spaces-ui: Загрузка файла в совместное пространство и удаление с подтверждением", async () => {
    const attachFiles = vi.fn(async () => ["att-1"]);
    const deleteSpaceFile = vi.fn(async () => ({ ok: true as const, value: undefined }));
    (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain = {
      listSpace: async () => ({ ok: true, value: sampleFiles }),
      attachFiles,
      deleteSpaceFile,
      onEvent: () => () => undefined,
    };

    render(<SpaceFilesPage online spaceId="spc_1" spaceRole="editor" />);
    await screen.findAllByTestId("space-file");

    fireEvent.click(screen.getByTestId("space-upload"));
    expect(attachFiles).toHaveBeenCalledWith({ spaceId: "spc_1" });

    fireEvent.click(fileCard("contract.pdf").getByTestId("space-delete"));
    fireEvent.click(screen.getByTestId("space-delete-yes"));

    await waitFor(() => expect(deleteSpaceFile).toHaveBeenCalledWith("inbox/contract.pdf", "spc_1"));
    expect(screen.getAllByTestId("space-file")).toHaveLength(1);
  });

  it("collaborative-spaces-ui: Открытие и сохранение файла совместного пространства", async () => {
    const openSpaceFile = vi.fn(async () => ({ ok: true as const, value: undefined }));
    const saveSpaceFile = vi.fn(async () => ({ ok: true as const, value: true }));
    const readSpaceBlocks = vi.fn(async () => ({
      ok: true as const,
      value: {
        path: "inbox/contract.pdf",
        mediaType: "application/pdf",
        totalPages: 1,
        blocks: [{ blockIndex: 0, parentId: "p1", sectionPath: "Page 1", text: "Договор", anchor: { kind: "pdf" as const, page: 1 } }],
      },
    }));
    (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain = {
      listSpace: async () => ({ ok: true, value: sampleFiles }),
      openSpaceFile,
      saveSpaceFile,
      readSpaceBlocks,
      onEvent: () => () => undefined,
    };

    render(<SpaceFilesPage online spaceId="spc_1" spaceRole="viewer" />);
    await screen.findAllByTestId("space-file");

    fireEvent.click(fileCard("contract.pdf").getByTestId("space-save"));
    expect(saveSpaceFile).toHaveBeenCalledWith("inbox/contract.pdf", "spc_1");

    // Stage 1: clicking .pdf opens inline 60% FilePreviewPane, with "Open in system" button in header
    fireEvent.click(fileCard("contract.pdf").getByTestId("space-open"));
    const pane = await screen.findByTestId("file-preview-pane");
    expect(pane.className).toContain("w-[60%]");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(readSpaceBlocks).toHaveBeenCalledWith("inbox/contract.pdf", "spc_1");
    expect(openSpaceFile).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("md-preview-open-external"));
    expect(openSpaceFile).toHaveBeenCalledWith("inbox/contract.pdf", "spc_1");
  });

  it("collaborative-spaces-ui: Режим только чтения в браузере файлов для viewer", async () => {
    (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain = {
      listSpace: async () => ({ ok: true, value: sampleFiles }),
      onEvent: () => () => undefined,
    };

    render(<SpaceFilesPage online spaceId="spc_1" spaceRole="viewer" />);
    await screen.findAllByTestId("space-file");

    expect(screen.queryByTestId("space-upload")).toBeNull();
    expect(screen.queryAllByTestId("space-delete")).toHaveLength(0);
    expect(screen.getAllByTestId("space-open")).toHaveLength(2);
    expect(screen.getAllByTestId("space-save")).toHaveLength(2);
  });

  it("предпросмотр .md и .pdf файлов открывается справа inline без popup-окна с кнопкой «Открыть в системе»", async () => {
    const openSpaceFile = vi.fn(async () => ({ ok: true as const, value: undefined }));
    const saveSpaceFile = vi.fn(async () => ({ ok: true as const, value: true }));
    const readSpaceMarkdown = vi.fn(async () => ({ ok: true as const, value: "# Итоги\n\n- Готово **100%**" }));
    const readSpaceBlocks = vi.fn(async () => ({
      ok: true as const,
      value: {
        path: "inbox/contract.pdf",
        mediaType: "application/pdf",
        totalPages: 2,
        blocks: [{ blockIndex: 0, parentId: "p1", sectionPath: "Page 1", text: "Контракт PDF", anchor: { kind: "pdf" as const, page: 1 } }],
      },
    }));
    (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain = {
      listSpace: async () => ({ ok: true, value: sampleFiles }),
      openSpaceFile,
      saveSpaceFile,
      readSpaceMarkdown,
      readSpaceBlocks,
      onEvent: () => () => undefined,
    };

    render(<SpaceFilesPage online spaceId="spc_1" spaceRole="viewer" />);
    await screen.findAllByTestId("space-file");

    fireEvent.click(fileCard("summary.md").getByTestId("space-open"));

    const pane = await screen.findByTestId("file-preview-pane");
    expect(pane.tagName).toBe("ASIDE");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(readSpaceMarkdown).toHaveBeenCalledWith("artifacts/r/summary.md", "spc_1");
    expect(openSpaceFile).not.toHaveBeenCalled();

    await screen.findByText("Итоги");
    expect(pane.textContent).toContain("Готово");
    expect(pane.textContent).toContain("100%");

    fireEvent.click(screen.getByTestId("md-preview-open-external"));
    expect(openSpaceFile).toHaveBeenCalledWith("artifacts/r/summary.md", "spc_1");

    fireEvent.click(screen.getByTestId("md-preview-save"));
    expect(saveSpaceFile).toHaveBeenCalledWith("artifacts/r/summary.md", "spc_1");

    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("file-preview-pane")).toBeNull());

    fireEvent.click(fileCard("contract.pdf").getByTestId("space-open"));
    const pdfPane = await screen.findByTestId("file-preview-pane");
    expect(pdfPane.className).toContain("w-[60%]");
    expect(pdfPane.getAttribute("data-preview-kind")).toBe("pdf");
    expect(screen.queryByRole("dialog")).toBeNull();
    await screen.findByTestId("pdf-page-text");
    fireEvent.click(screen.getByTestId("md-preview-open-external"));
    expect(openSpaceFile).toHaveBeenCalledWith("inbox/contract.pdf", "spc_1");
  });

  it.each([
    ["report.PDF", "application/octet-stream", "PDF"],
    ["contract.docx", "application/octet-stream", "DOCX"],
    ["table.xlsx", "application/octet-stream", "XLSX"],
    ["slides.pptx", "application/octet-stream", "PPTX"],
    ["notes.md", "text/markdown", "MD"],
    ["summary", "application/pdf; charset=binary", "PDF"],
  ])("показывает формат %s и открывает артефакт по клику на иконку или с клавиатуры", async (name, mediaType, label) => {
    const user = userEvent.setup();
    const onOpen = vi.fn();
    const onSave = vi.fn();
    render(<ArtifactCard title="Итоги" path={`artifacts/r/${name}`} mediaType={mediaType} onOpen={onOpen} onSave={onSave} />);
    const card = screen.getByRole("button", { name: /Итоги/ });
    expect(screen.queryByText("Открыть")).toBeNull();
    expect(card.querySelector("button")).toBeNull();
    const icon = screen.getByText(label);
    expect(card.contains(icon)).toBe(true);
    fireEvent.click(icon);
    card.focus();
    await user.keyboard("{Enter} ");
    expect(onOpen).toHaveBeenCalledTimes(3);
    fireEvent.click(screen.getByTestId("artifact-save"));
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onOpen).toHaveBeenCalledTimes(3);
  });

  it("показывает значок файла агента и открывает его справа только для чтения", async () => {
    const path = "artifacts/r/report.pdf";
    const openSpaceFile = vi.fn();
    const readSpacePreview = vi.fn(async () => ({ ok: true as const, value: { kind: "document" as const, text: "Выручка выросла." } }));
    (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain = {
      listSpace: async () => ({ ok: true, value: [{ ...sampleFiles[1]!, path, mediaType: "application/pdf" }] }),
      openSpaceFile,
      readSpacePreview,
      onEvent: () => () => undefined,
    };
    render(<SpaceFilesPage online spaceId="spc_1" spaceRole="editor" />);
    fireEvent.click(await screen.findByText("PDF"));
    expect((await screen.findByTestId("document-preview")).textContent).toBe("Выручка выросла.");
    expect(readSpacePreview).toHaveBeenCalledWith(path, "spc_1");
    expect(openSpaceFile).not.toHaveBeenCalled();
    expect(screen.getByTestId("file-preview-pane").classList.contains("w-[60%]")).toBe(true);
    expect(screen.getByTestId("editor-readonly-badge")).toBeTruthy();
    expect(screen.queryByTestId("editor-save-space")).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("page-generation-progress: Отображение типа страницы и бейджа статуса проверки в карточке артефакта", () => {
    const onOpen = vi.fn();
    const onSave = vi.fn();
    render(
      <ArtifactCard
        title="Презентация Q4"
        path="artifacts/page-builder/r1/deck.html"
        page={{
          sha256: "a".repeat(64),
          status: "passed_with_warnings",
          electron: "45.7.0",
          reportPath: "artifacts/page-builder/r1/deck.report.json",
          kind: "presentation",
        }}
        onOpen={onOpen}
        onSave={onSave}
      />,
    );

    expect(screen.getByTestId("artifact-page-kind").textContent).toBe("Презентация");
    expect(screen.getByTestId("artifact-page-status").dataset.status).toBe("passed_with_warnings");
    expect(screen.queryByText("Открыть")).toBeNull();
    expect(screen.getByTestId("artifact-save")).toBeTruthy();

    // Clicking the card opens preview; clicking Save does not also trigger Open.
    fireEvent.click(screen.getByTestId("artifact"));
    expect(onOpen).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId("artifact-save"));
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it("автообнаруживает парный .report.json для HTML-файла в artifacts/ при открытии из SpaceFilesPage", async () => {
    const openPagePreview = vi.fn(async () => ({
      ok: true as const,
      value: { previewId: "p-0123456789abcdef", electronVersion: "45.7.0", sha256: "b".repeat(64), bytes: 1024 },
    }));
    const readPageReport = vi.fn(async () => ({
      ok: true as const,
      value: { status: "passed" as const, kind: "dashboard", build: { electron: "45.7.0" } },
    }));
    const setPagePreviewBounds = vi.fn(async () => true);
    const setPagePreviewVisible = vi.fn(async () => true);
    const closePagePreview = vi.fn(async () => true);

    (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain = {
      listSpace: async () => ({
        ok: true,
        value: [
          {
            path: "artifacts/page-builder/r1/dash.html",
            size: 1024,
            mediaType: "text/html",
            createdAt: "2026-12-11T10:00:00Z",
            author: { user: "user:1", agent: "page-builder" },
          },
          {
            path: "artifacts/page-builder/r1/dash.report.json",
            size: 512,
            mediaType: "application/json",
            createdAt: "2026-12-11T10:00:01Z",
            author: { user: "user:1", agent: "page-builder" },
          },
        ],
      }),
      openPagePreview,
      readPageReport,
      setPagePreviewBounds,
      setPagePreviewVisible,
      closePagePreview,
      onEvent: () => () => undefined,
    };

    render(<SpaceFilesPage online spaceId="spc_1" spaceRole="editor" />);
    const openButtons = await screen.findAllByTestId("space-open");
    fireEvent.click(openButtons[1]!);

    await waitFor(() =>
      expect(openPagePreview).toHaveBeenCalledWith({
        path: "artifacts/page-builder/r1/dash.html",
        spaceId: "spc_1",
        reportPath: "artifacts/page-builder/r1/dash.report.json",
      }),
    );
    expect(screen.getByTestId("html-mode-report")).toBeTruthy();
    expect(await screen.findByTestId("html-status-badge")).toBeTruthy();
  });

  it("workspace-search-ui: Открытие личного текстового файла в правой сплит-панели на 60 процентов", async () => {
    const listSpace = vi.fn(async (prefix?: string) => ({
      ok: true as const,
      value:
        prefix === "docs/"
          ? [
              {
                path: "docs/contract.md",
                size: 256,
                mediaType: "text/markdown",
                createdAt: "2026-12-11T10:00:00Z",
                author: { user: "user:42" },
              },
            ]
          : [],
    }));
    const readSpaceText = vi.fn(async () => ({
      ok: true as const,
      value: "# Договор Ромашка\n\nКлючевое условие Ромашка в пункте 3.",
    }));

    (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain = {
      listSpace,
      readSpaceText,
      onEvent: () => () => undefined,
    };

    const { rerender } = render(<SpaceFilesPage online />);
    await waitFor(() => expect(listSpace).toHaveBeenCalledWith("inbox/", undefined));

    // Programmatic targetFile switches section from inbox/ to docs/ WITHOUT resetting previewTarget
    rerender(<SpaceFilesPage online targetFile={{ nonce: 1, path: "docs/contract.md", section: "docs/", searchQuery: "Ромашка" }} />);

    await waitFor(() => expect(screen.getByTestId("space-section-docs").getAttribute("aria-selected")).toBe("true"));
    const pane = await screen.findByTestId("file-preview-pane");
    expect(pane.className).toContain("w-[60%]");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(pane.className).not.toContain("fixed");
    expect(pane.className).not.toContain("inset-0");

    // Markdown preview safely highlights search query with <mark> spans
    const md = await screen.findByTestId("md-preview-content");
    const marks = md.querySelectorAll('mark[data-search-match="true"]');
    expect(marks.length).toBeGreaterThanOrEqual(2);
    expect(marks[0]?.textContent).toBe("Ромашка");
  });

  it("workspace-search-ui: Сохранение левой панели файлов интерактивной и восстановление ширины при закрытии", async () => {
    const listSpace = vi.fn(async () => ({
      ok: true as const,
      value: [
        {
          path: "docs/first.md",
          size: 120,
          mediaType: "text/markdown",
          createdAt: "2026-12-11T10:00:00Z",
          author: { user: "user:42" },
        },
        {
          path: "docs/second.md",
          size: 240,
          mediaType: "text/markdown",
          createdAt: "2026-12-11T10:05:00Z",
          author: { user: "user:42" },
        },
      ],
    }));
    const readSpaceText = vi.fn(async (path: string) => ({
      ok: true as const,
      value: `# Содержимое ${path}`,
    }));

    (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain = {
      listSpace,
      readSpaceText,
      onEvent: () => () => undefined,
    };

    render(<SpaceFilesPage online targetFile={{ nonce: 2, path: "docs/first.md", section: "docs/", searchQuery: "Содержимое" }} />);

    const split = screen.getByTestId("space-files-split");
    expect(split.className).toContain("flex");
    const pane = await screen.findByTestId("file-preview-pane");
    expect(pane.className).toContain("w-[60%]");
    expect(screen.queryByRole("dialog")).toBeNull();

    // Left file list remains visible and interactive: clicking second file switches preview
    const openBtns = await screen.findAllByTestId("space-open");
    expect(openBtns).toHaveLength(2);
    fireEvent.click(openBtns[0]!);
    await waitFor(() => expect(screen.getByTestId("md-preview-title").textContent).toBe("second.md"));

    // Closing preview removes right split pane and restores left pane to full flex-1 width
    fireEvent.click(screen.getByTestId("md-preview-close"));
    expect(screen.queryByTestId("file-preview-pane")).toBeNull();
    expect(screen.getByTestId("space-files")).toBeTruthy();
    expect(split.children).toHaveLength(1);
  });

  it("docx-editor-ui: Отображение карточки Word-артефакта со статистикой и статусом проверки", () => {
    const onOpen = vi.fn();
    const onSave = vi.fn();
    render(
      <ArtifactCard
        title="Коммерческое предложение"
        path="artifacts/harness/r1/proposal.docx"
        mediaType="application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        doc={{
          pageCount: 5,
          wordCount: 1420,
          sectionsCount: 4,
          fidelity: "lossless",
          visualStatus: "passed",
        }}
        onOpen={onOpen}
        onSave={onSave}
      />,
    );

    expect(screen.getByTestId("artifact-doc-meta").textContent).toContain("Word · 5 стр. · 1420 слов");
    expect(screen.getByTestId("artifact-doc-status").textContent).toContain("Проверено");
    expect(screen.getByTestId("artifact-doc-status").getAttribute("data-status")).toBe("passed");
    fireEvent.click(screen.getByTestId("artifact"));
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it("docx-editor-ui: Создание нового документа Word в разделе docs и немедленное открытие редактора", async () => {
    const createdBlueprint = {
      version: 1 as const,
      meta: { title: "Квартальный план" },
      page: { size: "A4" as const, orientation: "portrait" as const, margins: "normal" as const },
      headerFooter: {},
      theme: "corporate" as const,
      blocks: [{ id: "b_1", type: "heading" as const, level: 1 as const, runs: [{ text: "Квартальный план" }] }],
    };
    let listed: Array<{ path: string; size: number; mediaType: string; createdAt: string; author: { user: string } }> = [];
    const listSpace = vi.fn(async () => ({ ok: true as const, value: listed }));
    const createDocx = vi.fn(async (_req: { name: string; template?: string; spaceId?: string }) => {
      const file = {
        path: "docs/kvartalnyy-plan.docx",
        size: 3200,
        mediaType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        createdAt: "2026-12-12T10:00:00Z",
        sha256: "c".repeat(64),
        author: { user: "user:42" },
      };
      listed = [file];
      return {
        ok: true as const,
        value: {
          file,
          blueprint: createdBlueprint,
          sha256: "c".repeat(64),
          wordCount: 2,
          sectionsCount: 1,
          estimatedPages: 1,
        },
      };
    });
    const readDocx = vi.fn(async () => ({
      ok: true as const,
      value: {
        blueprint: createdBlueprint,
        sha256: "c".repeat(64),
        fidelity: "lossless" as const,
        warnings: [],
        wordCount: 2,
        sectionsCount: 1,
        estimatedPages: 1,
        size: 3200,
      },
    }));

    (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain = {
      listSpace,
      createDocx,
      readDocx,
      onEvent: () => () => undefined,
    };

    render(<SpaceFilesPage online spaceId="spc_1" spaceRole="editor" />);
    fireEvent.click(screen.getByTestId("space-section-docs"));
    const newBtn = await screen.findByTestId("space-new-docx");
    fireEvent.click(newBtn);

    fireEvent.change(screen.getByTestId("space-new-docx-name"), { target: { value: "Квартальный план" } });
    fireEvent.change(screen.getByTestId("space-new-docx-template"), { target: { value: "report" } });
    fireEvent.click(screen.getByTestId("space-new-docx-submit"));

    await waitFor(() =>
      expect(createDocx).toHaveBeenCalledWith({
        name: "Квартальный план",
        title: "Квартальный план",
        template: "report",
        spaceId: "spc_1",
      }),
    );

    const pane = await screen.findByTestId("file-preview-pane");
    expect(pane.className).toContain("w-[60%]");
    expect(pane.getAttribute("data-docx-editor")).toBe("true");
    await screen.findByTestId("docx-sheet");
    expect(screen.getByTestId("md-preview-path").textContent).toBe("docs/kvartalnyy-plan.docx");
  });

  it("docx-editor-ui: Скрытие кнопки создания документа Word для роли наблюдателя", async () => {
    const listSpace = vi.fn(async () => ({ ok: true as const, value: [] }));
    (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain = {
      listSpace,
      onEvent: () => () => undefined,
    };

    render(<SpaceFilesPage online spaceId="spc_1" spaceRole="viewer" />);
    fireEvent.click(screen.getByTestId("space-section-docs"));
    await waitFor(() => expect(listSpace).toHaveBeenCalledWith("docs/", "spc_1"));
    expect(screen.queryByTestId("space-new-docx")).toBeNull();
  });
});
