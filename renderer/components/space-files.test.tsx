import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MegabrainApi, SpaceFileView } from "@/lib/api";
import { SpaceFilesPage } from "./space-files";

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

describe("SpaceFilesPage: совместный режим и роли", () => {
  afterEach(() => {
    cleanup();
    delete (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain;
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
    expect(userAuthors[0]).toContain("Иван Петров");
    expect(userAuthors[1]).toContain("Ольга Смирнова");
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

    const deletes = screen.getAllByTestId("space-delete");
    fireEvent.click(deletes[0]!);
    fireEvent.click(screen.getByTestId("space-delete-yes"));

    await waitFor(() => expect(deleteSpaceFile).toHaveBeenCalledWith("inbox/contract.pdf", "spc_1"));
    expect(screen.getAllByTestId("space-file")).toHaveLength(1);
  });

  it("collaborative-spaces-ui: Открытие и сохранение файла совместного пространства", async () => {
    const openSpaceFile = vi.fn(async () => ({ ok: true as const, value: undefined }));
    const saveSpaceFile = vi.fn(async () => ({ ok: true as const, value: true }));
    (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain = {
      listSpace: async () => ({ ok: true, value: sampleFiles }),
      openSpaceFile,
      saveSpaceFile,
      onEvent: () => () => undefined,
    };

    render(<SpaceFilesPage online spaceId="spc_1" spaceRole="viewer" />);
    await screen.findAllByTestId("space-file");

    fireEvent.click(screen.getAllByTestId("space-open")[0]!);
    fireEvent.click(screen.getAllByTestId("space-save")[0]!);

    expect(openSpaceFile).toHaveBeenCalledWith("inbox/contract.pdf", "spc_1");
    expect(saveSpaceFile).toHaveBeenCalledWith("inbox/contract.pdf", "spc_1");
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

  it("предпросмотр .md файла открывается справа inline без popup-окна, .pdf открывается внешне", async () => {
    const openSpaceFile = vi.fn(async () => ({ ok: true as const, value: undefined }));
    const saveSpaceFile = vi.fn(async () => ({ ok: true as const, value: true }));
    const readSpaceMarkdown = vi.fn(async () => ({ ok: true as const, value: "# Итоги\n\n- Готово **100%**" }));
    (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain = {
      listSpace: async () => ({ ok: true, value: sampleFiles }),
      openSpaceFile,
      saveSpaceFile,
      readSpaceMarkdown,
      onEvent: () => () => undefined,
    };

    render(<SpaceFilesPage online spaceId="spc_1" spaceRole="viewer" />);
    await screen.findAllByTestId("space-file");

    const openButtons = screen.getAllByTestId("space-open");
    fireEvent.click(openButtons[1]!);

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

    fireEvent.click(openButtons[0]!);
    expect(openSpaceFile).toHaveBeenCalledWith("inbox/contract.pdf", "spc_1");
    expect(screen.queryByTestId("file-preview-pane")).toBeNull();
  });
});
