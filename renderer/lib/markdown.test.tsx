import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { isSafeUrl, Markdown } from "./markdown";

afterEach(cleanup);

const XSS = [
  "<script>window.__pwned = 1</script>",
  '<img src=x onerror="window.__pwned=1">',
  "[нажми](javascript:window.__pwned=1)",
  "[нажми](data:text/html,<script>alert(1)</script>)",
  '<a href="javascript:alert(1)">x</a>',
  '<iframe src="https://evil.example"></iframe>',
  "<svg onload=alert(1)>",
  "**<b onmouseover=alert(1)>жирный</b>**",
  "`<script>alert(1)</script>`",
  "```\n<script>alert(1)</script>\n```",
  "[x](vbscript:msgbox(1))",
  "<style>body{display:none}</style>",
];

describe("conversation: В ответе есть активная разметка; local-access-security: Вредоносный текст в ответе модели — безопасное отображение вывода модели (4.3)", () => {
  it.each(XSS)("строка не исполняется и не создаёт HTML-элементов: %s", (s) => {
    const { container } = render(<Markdown text={s} openLink={() => {}} />);
    expect(container.querySelector("script, img, iframe, svg, style, b")).toBeNull();
    for (const a of container.querySelectorAll("a")) expect(a.getAttribute("href")).toMatch(/^https?:/);
    for (const el of container.querySelectorAll("*")) for (const attr of el.getAttributeNames()) expect(attr.startsWith("on")).toBe(false);
    expect((window as { __pwned?: number }).__pwned).toBeUndefined();
  });

  it("conversation: В ответе есть ссылка — разметка: жирный, курсив, код, списки, ссылка http(s) открывается через main", () => {
    const open = vi.fn();
    const { container, getByText } = render(<Markdown text={"**Итог**: *5* шт., `M8`\n\n- один\n- два\n\n[отчёт](https://example.com/r)"} openLink={open} />);
    expect(container.querySelector("strong")?.textContent).toBe("Итог");
    expect(container.querySelector("em")?.textContent).toBe("5");
    expect(container.querySelectorAll("li")).toHaveLength(2);
    getByText("отчёт").click();
    expect(open).toHaveBeenCalledWith("https://example.com/r");
  });

  it("isSafeUrl пропускает только http и https", () => {
    expect(isSafeUrl("https://a.example/x")).toBe(true);
    expect(isSafeUrl("javascript:alert(1)")).toBe(false);
    expect(isSafeUrl("file:///etc/passwd")).toBe(false);
  });
});

describe("conversation: В ответе есть таблица — таблицы, цитаты и разделители", () => {
  const ANSWER = "Всего 57 шт (P-1001):\n\n| Склад | Кол-во |\n|---|---:|\n| Москва | **42** |\n| Санкт-Петербург | 15 |\n| Екатеринбург | 0 |";
  it("таблица GFM — элемент table с заголовком, строками и выравниванием", () => {
    const { container } = render(<Markdown text={ANSWER} openLink={() => {}} />);
    const table = container.querySelector("table");
    expect(table).not.toBeNull();
    expect([...container.querySelectorAll("th")].map((x) => x.textContent)).toEqual(["Склад", "Кол-во"]);
    const rows = [...container.querySelectorAll("tbody tr")].map((r) => [...r.querySelectorAll("td")].map((x) => x.textContent));
    expect(rows).toEqual([
      ["Москва", "42"],
      ["Санкт-Петербург", "15"],
      ["Екатеринбург", "0"],
    ]);
    expect(container.querySelector("tbody td strong")?.textContent).toBe("42");
    expect((container.querySelectorAll("td")[1] as HTMLElement).style.textAlign).toBe("right");
    expect(container.textContent).not.toContain("|---|");
  });
  it("разметка в ячейке не исполняется", () => {
    const { container } = render(<Markdown text={"| a | b |\n|---|---|\n| <img src=x onerror=alert(1)> | [x](javascript:alert(1)) |"} openLink={() => {}} />);
    expect(container.querySelector("img, script")).toBeNull();
    expect(container.querySelector("a")).toBeNull();
  });
  it("строка с | без строки-разделителя — обычный абзац", () => {
    const { container } = render(<Markdown text={"a | b"} openLink={() => {}} />);
    expect(container.querySelector("table")).toBeNull();
    expect(container.textContent).toBe("a | b");
  });
  it("цитата и разделитель", () => {
    const { container } = render(<Markdown text={"> Важно: данных нет\n\n---\n\nДальше"} openLink={() => {}} />);
    expect(container.querySelector("blockquote")?.textContent).toBe("Важно: данных нет");
    expect(container.querySelector("hr")).not.toBeNull();
    expect(container.textContent).not.toContain("---");
  });
});
