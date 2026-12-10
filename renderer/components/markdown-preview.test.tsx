import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MegabrainApi } from "@/lib/api";
import { FilePreviewPane } from "./markdown-preview";

describe("FilePreviewPane (CodeMirror 6 split editor)", () => {
  afterEach(() => {
    cleanup();
    delete (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain;
  });

  it("открывает .json с подсветкой CodeMirror 6 в правой 60% панели, форматирует и сохраняет в пространство", async () => {
    const readSpaceText = vi.fn(async () => ({ ok: true as const, value: '{"hello":"world","n":42}' }));
    const writeSpaceText = vi.fn(async (_p: string, content: string, _sid?: string) => ({
      ok: true as const,
      value: {
        path: "artifacts/r/data.json",
        size: content.length,
        mediaType: "application/json; charset=utf-8",
        createdAt: "2026-12-10T10:00:00.000Z",
        author: { user: "user:2" },
      },
    }));
    const onSaved = vi.fn();
    (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain = { readSpaceText, writeSpaceText };

    render(<FilePreviewPane path="artifacts/r/data.json" spaceId="spc_1" canEdit onClose={vi.fn()} onSaved={onSaved} />);

    const pane = await screen.findByTestId("file-preview-pane");
    expect(pane.className).toContain("w-[60%]");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByTestId("editor-language").textContent).toBe("JSON");

    const editorHost = await screen.findByTestId("code-editor");
    const editorRoot = editorHost.shadowRoot ?? editorHost;
    expect(editorHost.getAttribute("data-language")).toBe("JSON");
    expect(editorHost.getAttribute("data-readonly")).toBe("false");
    expect(editorRoot.querySelector(".cm-editor")).toBeTruthy();
    await waitFor(() => expect(editorRoot.querySelector(".tok-string, .tok-propertyName, .tok-number")).toBeTruthy());

    fireEvent.click(screen.getByTestId("editor-format-json"));
    const saveBtn = screen.getByTestId("editor-save-space") as HTMLButtonElement;
    expect(saveBtn.disabled).toBe(false);

    fireEvent.click(saveBtn);
    await waitFor(() =>
      expect(writeSpaceText).toHaveBeenCalledWith("artifacts/r/data.json", '{\n  "hello": "world",\n  "n": 42\n}', "spc_1"),
    );
    expect(await screen.findByTestId("editor-save-status")).toBeTruthy();
    expect(onSaved).toHaveBeenCalled();
  });

  it("переключает .md между предпросмотром и кодом CodeMirror 6 и блокирует редактирование для viewer", async () => {
    const readSpaceText = vi.fn(async () => ({ ok: true as const, value: "# Заголовок\n\nТекст" }));
    (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain = { readSpaceText };

    render(<FilePreviewPane path="docs/plan.md" spaceId="spc_1" canEdit={false} onClose={vi.fn()} />);

    expect(await screen.findByTestId("md-preview-content")).toBeTruthy();
    expect(screen.getByTestId("editor-readonly-badge")).toBeTruthy();
    expect(screen.queryByTestId("editor-save-space")).toBeNull();

    fireEvent.click(screen.getByTestId("editor-mode-edit"));
    const editorHost = await screen.findByTestId("code-editor");
    const editorRoot = editorHost.shadowRoot ?? editorHost;
    expect(editorHost.getAttribute("data-language")).toBe("Markdown");
    expect(editorHost.getAttribute("data-readonly")).toBe("true");
    expect(editorRoot.querySelector(".cm-editor")).toBeTruthy();
  });

  it("открывает .txt файл в CodeMirror 6 редакторе без переключения режима", async () => {
    const readSpaceText = vi.fn(async () => ({ ok: true as const, value: "line 1\nline 2" }));
    (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain = { readSpaceText };

    render(<FilePreviewPane path="inbox/notes.txt" spaceId="spc_1" canEdit onClose={vi.fn()} />);

    const editorHost = await screen.findByTestId("code-editor");
    const editorRoot = editorHost.shadowRoot ?? editorHost;
    expect(editorHost.getAttribute("data-language")).toBe("Plain Text");
    expect(editorRoot.textContent).toContain("line 1");
    expect(screen.queryByTestId("editor-mode-preview")).toBeNull();
  });
});
