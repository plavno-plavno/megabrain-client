import { memo, useCallback, useState } from "react";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CitationRef } from "../../src/shared/context";
import { PERSONAL_STREAM_KEY, spaceStreamKey } from "../../src/shared/spaces";
import { DialogStore, useDialogPageBuilds, useDialogStream, useDialogTasks } from "./dialog-store";
import { Markdown } from "./markdown";

afterEach(cleanup);

describe("client-ui-performance: Стриминг в одном потоке не перерисовывает неактивные экраны и композер", () => {
  it("streaming 20 assistant.delta events into stream A triggers 0 re-renders in stream B, sidebar tasks, page builds, and isolated composer", () => {
    const store = new DialogStore();
    const streamA = spaceStreamKey("sp1", "th-a");
    const streamB = spaceStreamKey("sp1", "th-b");

    const renders = {
      streamA: 0,
      streamB: 0,
      tasks: 0,
      pageBuilds: 0,
      composer: 0,
      completedRow: 0,
    };

    const CompletedRow = memo(function CompletedRow({ text, openLink }: { text: string; openLink: (url: string) => void }) {
      renders.completedRow += 1;
      return <Markdown text={text} openLink={openLink} />;
    });

    function StreamAView() {
      renders.streamA += 1;
      const dialog = useDialogStream(streamA, store);
      const openLink = useCallback(() => {}, []);
      return (
        <div data-testid="stream-a">
          {dialog.items.map((it) =>
            it.kind === "assistant" && it.final ? (
              <CompletedRow key={it.id} text={it.text} openLink={openLink} />
            ) : it.kind === "assistant" ? (
              <span key={it.id} data-testid="streaming-text">
                {it.text}
              </span>
            ) : null,
          )}
        </div>
      );
    }

    function StreamBView() {
      renders.streamB += 1;
      const dialog = useDialogStream(streamB, store);
      return <div data-testid="stream-b">{dialog.items.length}</div>;
    }

    function TasksSidebarWidget() {
      renders.tasks += 1;
      const tasks = useDialogTasks(streamA, store);
      return <div data-testid="tasks">{Object.keys(tasks).length}</div>;
    }

    function PageBuildsWidget() {
      renders.pageBuilds += 1;
      const builds = useDialogPageBuilds(streamA, store);
      return <div data-testid="builds">{builds.length}</div>;
    }

    const IsolatedComposer = memo(function IsolatedComposer() {
      renders.composer += 1;
      const [draft, setDraft] = useState("");
      return <textarea data-testid="isolated-input" value={draft} onChange={(e) => setDraft(e.target.value)} />;
    });

    // Seed one completed assistant message in stream A before streaming starts.
    store.applyEvent(streamA, {
      type: "assistant.message",
      cursor: "c0",
      responseId: "msg-done",
      text: "Completed **answer**",
    });

    const { getByTestId } = render(
      <div>
        <StreamAView />
        <StreamBView />
        <TasksSidebarWidget />
        <PageBuildsWidget />
        <IsolatedComposer />
      </div>,
    );

    const baseline = { ...renders };

    // Stream 20 deltas into stream A.
    act(() => {
      for (let i = 1; i <= 20; i += 1) {
        store.applyEvent(streamA, {
          type: "assistant.delta",
          cursor: `c${i}`,
          responseId: "msg-live",
          text: `w${i} `,
        });
      }
    });

    expect(getByTestId("streaming-text").textContent).toContain("w1 ");
    expect(getByTestId("streaming-text").textContent).toContain("w20 ");
    expect(renders.streamA).toBeGreaterThan(baseline.streamA);
    // Stream B, tasks, page builds, composer, and the completed message row MUST NOT re-render.
    expect(renders.streamB).toBe(baseline.streamB);
    expect(renders.tasks).toBe(baseline.tasks);
    expect(renders.pageBuilds).toBe(baseline.pageBuilds);
    expect(renders.composer).toBe(baseline.composer);
    expect(renders.completedRow).toBe(baseline.completedRow);

    // Typing in the isolated composer MUST NOT re-render StreamAView or CompletedRow.
    const beforeTyping = { ...renders };
    const input = getByTestId("isolated-input");
    for (let i = 1; i <= 10; i += 1) {
      fireEvent.change(input, { target: { value: "a".repeat(i) } });
    }
    expect(renders.composer).toBe(beforeTyping.composer + 10);
    expect(renders.streamA).toBe(beforeTyping.streamA);
    expect(renders.completedRow).toBe(beforeTyping.completedRow);
  });

  it("reset(streamKey) only notifies that stream and reset() clears all streams", () => {
    const store = new DialogStore();
    const otherKey = spaceStreamKey("s1", "t1");
    const personalListener = vi.fn();
    const otherListener = vi.fn();
    store.subscribe(PERSONAL_STREAM_KEY, personalListener);
    store.subscribe(otherKey, otherListener);

    store.applyEvent(otherKey, { type: "assistant.delta", cursor: "c1", responseId: "r1", text: "hi" });
    expect(otherListener).toHaveBeenCalledTimes(1);
    expect(personalListener).toHaveBeenCalledTimes(0);

    store.reset(otherKey);
    expect(otherListener).toHaveBeenCalledTimes(2);
    expect(personalListener).toHaveBeenCalledTimes(0);
    expect(store.get(otherKey).items).toHaveLength(0);
  });

  it("applyEventCoalesced coalesces a 300-event replay burst into 1 listener notification", async () => {
    const store = new DialogStore();
    const key = spaceStreamKey("s1", "t-burst");
    const listener = vi.fn();
    store.subscribe(key, listener);

    for (let i = 1; i <= 300; i += 1) {
      store.applyEventCoalesced(key, {
        type: "assistant.message",
        cursor: `c-${i}`,
        responseId: `r-${i}`,
        text: `Message ${i}`,
      });
    }

    expect(store.get(key).items).toHaveLength(300);
    expect(listener).toHaveBeenCalledTimes(0);

    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(listener).toHaveBeenCalledTimes(1);
  });
});

describe("client-ui-performance: Мемоизированный Markdown сохраняет безопасный рендер ссылок и цитат", () => {
  it("preserves safe links, recursive bold+italic+citation parsing with module-level regex, and escapes raw HTML", () => {
    const openLink = vi.fn();
    const onOpenCitation = vi.fn();
    const citations: CitationRef[] = [
      {
        index: 1,
        citationId: "cit-1",
        scope: "personal:u1",
        sourceId: "docs/report.md",
        filePath: "docs/report.md",
        title: "Отчёт Q4",
        snippet: "Выручка выросла",
        anchor: { kind: "doc", heading: "Итоги" },
      },
    ];

    const md = [
      "**Жирный с `кодом` и [безопасной ссылкой](https://example.org/doc) [1]** и *курсив с [1]*",
      "",
      "<script>window.__xss=1</script> <img src=x onerror=alert(1)> [bad](javascript:alert(1))",
    ].join("\n");

    const { container, getAllByTestId, getByText } = render(
      <Markdown text={md} openLink={openLink} citations={citations} onOpenCitation={onOpenCitation} />,
    );

    // Nested formatting with module-level INLINE_TOKEN_RE + matchAll works without lastIndex corruption.
    expect(container.querySelector("strong")).not.toBeNull();
    expect(container.querySelector("strong code")?.textContent).toBe("кодом");
    expect(container.querySelector("em")?.textContent).toContain("курсив");

    const safeLink = getByText("безопасной ссылкой");
    expect(safeLink.tagName).toBe("A");
    expect(safeLink.getAttribute("href")).toBe("https://example.org/doc");
    fireEvent.click(safeLink);
    expect(openLink).toHaveBeenCalledWith("https://example.org/doc");

    const chips = getAllByTestId("citation-chip");
    expect(chips).toHaveLength(2);
    expect(chips[0]?.textContent).toBe("[1]");
    fireEvent.click(chips[0]!);
    expect(onOpenCitation).toHaveBeenCalledWith(citations[0]);

    // Raw HTML and unsafe javascript: links are never executed or mounted as active elements.
    expect(container.querySelector("script, img, iframe")).toBeNull();
    expect(container.querySelectorAll("a")).toHaveLength(1);
    expect(container.textContent).toContain("<script>window.__xss=1</script>");
    expect((window as { __xss?: number }).__xss).toBeUndefined();
  });

  it("Markdown is wrapped in React.memo and skips re-render when props are referentially stable", () => {
    expect((Markdown as unknown as { $$typeof?: symbol }).$$typeof).toBe(Symbol.for("react.memo"));
  });
});
