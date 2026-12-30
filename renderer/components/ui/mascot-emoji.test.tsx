import { afterEach, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { MascotText } from "./mascot-emoji";

afterEach(cleanup);

it("renders the ten local emoji while preserving text for copying", () => {
  const text = "👋❤️😂🤔🥳👍⭐😮💻✅";
  const { container } = render(<MascotText text={text} />);
  expect(container.querySelectorAll("img")).toHaveLength(10);
  expect(container.textContent).toBe(text);
});

it("preserves modified and joined emoji without splitting their code points", () => {
  const text = "👍🏿 👩‍💻 ❤️‍🔥";
  const { container } = render(<MascotText text={text} />);
  expect(container.querySelector("img")).toBeNull();
  expect(container.textContent).toBe(text);
});
import { fireEvent, screen } from "@testing-library/react";
import EmojiLibrary from "./emoji-library";

it("offers eight groups and inserts a complete joined emoji", () => {
  const inserted: string[] = [];
  render(<EmojiLibrary insert={(s) => inserted.push(s)} />);
  expect(document.querySelectorAll("[aria-pressed]")).toHaveLength(8);
  fireEvent.click(screen.getByRole("button", { name: "👍" }));
  fireEvent.click(screen.getByRole("button", { name: "👩‍💻" }));
  expect(inserted).toEqual(["👩‍💻"]);
});
