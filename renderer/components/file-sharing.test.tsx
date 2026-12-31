import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ShareButton, ShareComposer } from "./file-sharing";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function open(sensitivity: string) {
  const fileShares = vi
    .fn()
    .mockResolvedValueOnce({
      ok: true,
      value: {
        file: { fileId: "pinned", sensitivity, size: 10, sha256: "a".repeat(64) },
        policy: { external: true, links: true, domains: [], maxDays: 30 },
      },
    })
    .mockResolvedValue({ ok: true, value: { state: "active" } });
  vi.stubGlobal("megabrain", { fileShares, direct: async () => ({ ok: true, value: { peers: [{ id: "user:42", name: "Аня" }] } }) });
  render(
    <>
      <ShareComposer />
      <ShareButton path="artifacts/run/file.md" spaceId="s" />
    </>,
  );
  fireEvent.click(screen.getByTestId("share-file"));
  const mode = (await screen.findByLabelText("Доступ")) as HTMLSelectElement;
  return { fileShares, mode };
}
it("defaults to email verification and binds confirmation to the described version", async () => {
  const { fileShares, mode } = await open("public");
  expect(mode.value).toBe("email");
  expect(mode.options[2]?.disabled).toBe(false);
  expect(fileShares).toHaveBeenCalledTimes(1);
  fireEvent.change(screen.getByLabelText("Email"), { target: { value: "guest@example.org" } });
  fireEvent.click(screen.getByRole("button", { name: "Отправить" }));
  await screen.findByText("Доступ предоставлен");
  expect(fileShares).toHaveBeenLastCalledWith(expect.objectContaining({ op: "create", mode: "email", spaceId: "s", fileId: "pinned", days: 7, email: "guest@example.org" }));
});
it("limits confidential files to internal recipients", async () => {
  const { fileShares, mode } = await open("confidential");
  expect(mode.value).toBe("internal");
  expect(mode.options[1]?.disabled).toBe(true);
  expect(mode.options[2]?.disabled).toBe(true);
  fireEvent.change(screen.getByLabelText("Сотрудник"), { target: { value: "42" } });
  fireEvent.click(screen.getByRole("button", { name: "Отправить" }));
  await screen.findByText("Доступ предоставлен");
  expect(fileShares).toHaveBeenLastCalledWith(expect.objectContaining({ recipient: 42, mode: "internal", days: undefined }));
});
