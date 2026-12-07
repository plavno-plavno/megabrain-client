import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const doc = readFileSync(new URL("../../docs/architecture.md", import.meta.url), "utf8");
const section = (title: string) => {
  const start = doc.indexOf(title);
  const end = doc.indexOf("\n### ", start + title.length);
  return doc.slice(start, end === -1 ? doc.indexOf("\n## ", start + title.length) : end);
};
const rows = (s: string) => [...s.matchAll(/^\| `(\w+)` \| `([\w.]+)`/gm)].map((m) => [m[1], m[2]] as const);
const apiOf = (file: string) => {
  const src = readFileSync(new URL(file, import.meta.url), "utf8");
  const body = src.slice(src.indexOf("const api = {"), src.indexOf("};", src.indexOf("const api = {")));
  return [...body.matchAll(/^ {2}(\w+): (?:\([^)]*\)[^=]*=> )?(?:invoke|ipcRenderer\.invoke)?\(?"?([\w.]+)?/gm)].map((m) => m[1]);
};

describe("docs/architecture.md (2.4)", () => {
  it("документ перечисляет все методы preload renderer'а — список совпадает с кодом", () => {
    expect(
      rows(section("### window.megabrain\n"))
        .map(([m]) => m)
        .sort(),
    ).toEqual(apiOf("../preload/preload.ts").sort());
  });
  it("документ перечисляет методы preload окна согласования", () => {
    expect(
      rows(section("### window.megabrainApproval"))
        .map(([m]) => m)
        .sort(),
    ).toEqual(apiOf("../preload/approval-preload.ts").sort());
  });
});
