import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { Noli } from "./noli";

afterEach(cleanup);

it.each(["wave", "hello", "nap", "search", "team"] as const)("restarts the wave on every press and restores %s", (pose) => {
  render(<Noli pose={pose} />);
  const cat = screen.getByRole("button", { name: "Помахать Нолику" });
  const still = screen.getByTitle("Нолик");
  fireEvent.click(cat);
  const first = cat.querySelector(".noli-wave");
  expect(first?.getAttribute("src")).toBe(`/media/noli-${pose === "hello" ? "wave" : pose}.webp`);
  fireEvent.click(cat);
  const second = cat.querySelector(".noli-wave")!;
  expect(second).not.toBe(first);
  // React selects the prefixed event when jsdom has no AnimationEvent constructor.
  fireEvent(second, new Event("AnimationEvent" in window ? "animationend" : "webkitAnimationEnd", { bubbles: true }));
  expect(cat.querySelector(".noli-wave")).toBeNull();
  expect(still.closest("picture")?.classList.contains("invisible")).toBe(false);
});

it("supports keyboard activation without submitting a form", async () => {
  const user = userEvent.setup();
  const submit = vi.fn();
  render(<form onSubmit={submit}><Noli pose="wave" /></form>);
  const cat = screen.getByRole("button");
  cat.focus();
  await user.keyboard("{Enter}");
  const first = cat.querySelector(".noli-wave");
  expect(first).toBeTruthy();
  await user.keyboard(" ");
  expect(cat.querySelector(".noli-wave")).not.toBe(first);
  expect(submit).not.toHaveBeenCalled();
});
