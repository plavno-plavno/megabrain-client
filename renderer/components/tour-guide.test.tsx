import { act, cleanup, render, renderHook, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionView } from "../../src/shared/ui";
import { useFirstTour } from "@/lib/use-first-tour";
import { TourButton, TourGuide } from "./tour-guide";

const account: SessionView = { tenant: "one", userId: "user:2", state: "signed_in", ephemeral: false };
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
});

describe("first tour in the renderer", () => {
  it("isolates progress across tenants, users and logout without storing email", () => {
    const { result, rerender } = renderHook(useFirstTour, { initialProps: account });
    act(() => {
      result.current.send("start");
      result.current.send("choosePrompt");
    });
    expect(result.current.scene).toBe("composer");
    rerender({ ...account, tenant: "two" });
    expect(result.current.phase).toBe("new");
    act(() => result.current.send("skip"));
    rerender({ ...account, userId: "user:3" });
    expect(result.current.phase).toBe("new");
    rerender({ ...account, state: "signed_out" });
    expect(result.current.available).toBe(false);
    rerender({ ...account, userId: undefined, email: "demo@example.com" });
    act(() => result.current.send("start"));
    expect(result.current.available).toBe(false);
    expect(localStorage.length).toBe(2);
    rerender(account);
    expect(result.current.phase).toBe("paused");
    act(() => result.current.send("resume"));
    expect(result.current.scene).toBe("composer");
    rerender({ ...account, tenant: "two" });
    expect(result.current.phase).toBe("skipped");
  });

  it("works in memory when browser storage is blocked", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("blocked"); });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("blocked"); });
    const { result } = renderHook(() => useFirstTour(account));
    act(() => {
      result.current.send("start");
      result.current.send("choosePrompt");
      result.current.send("pause");
      result.current.send("resume");
    });
    expect(result.current.scene).toBe("composer");
  });

  it("supports keyboard actions, hints, feedback and pause without form submission", async () => {
    const user = userEvent.setup();
    const submit = vi.fn();
    function Lesson() {
      const tour = useFirstTour(account);
      if (tour.phase !== "active") return <button onClick={() => tour.send("start")}>Begin</button>;
      return (
        <form onSubmit={submit}>
          <TourGuide tour={tour} chapterTitle="Demo" message={tour.scene} hintLabel="Help" hint="Try this"
            retry="Try again" atlas="Ready" />
          <TourButton tour={tour} action="choosePrompt">Prompt</TourButton>
          <TourButton tour={tour} action="sendExample">Send</TourButton>
          <TourButton tour={tour} action="openSpace">Open</TourButton>
          <TourButton tour={tour} action="openThread">Thread</TourButton>
          <TourButton tour={tour} action="findReschedule">New date</TourButton>
          <TourButton tour={tour} action="tryAgain">Old date</TourButton>
        </form>
      );
    }
    render(<Lesson />);
    const button = (name: string) => screen.getByRole("button", { name });
    await user.click(button("Begin"));
    expect(button("Send").hasAttribute("disabled")).toBe(true);
    expect(button("Prompt").classList.contains("ring-brand")).toBe(true);
    button("Help").focus();
    await user.keyboard("{Enter}");
    expect(screen.getByRole("status").textContent).toBe("Try this");
    for (const name of ["Prompt", "Send", "Open", "Thread"]) await user.click(button(name));
    expect(button("New date").className).toEqual(button("Old date").className);
    await user.click(button("Old date"));
    expect(screen.getByRole("status").textContent).toBe("Try again");
    await user.click(button("New date"));
    expect(screen.getByRole("status").textContent).toBe("");
    await user.click(button("Назад"));
    expect(screen.getByText("messages")).toBeTruthy();
    await user.click(button("Приостановить"));
    expect(screen.queryByRole("status")).toBeNull();
    expect(submit).not.toHaveBeenCalled();
  });
});
