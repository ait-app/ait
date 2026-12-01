import { describe, expect, it } from "vitest";
import { detectTerminalLocalLinks } from "./terminal-local-link-parsing";

describe("detectTerminalLocalLinks", () => {
  it("detects VS Code-style filename and line suffixes", () => {
    expect(detectTerminalLocalLinks("file.ts:42")).toMatchObject([
      {
        path: { index: 0, text: "file.ts" },
        suffix: { row: 42, col: undefined, rowEnd: undefined },
      },
    ]);
  });

  it("detects line and column suffixes", () => {
    expect(detectTerminalLocalLinks("src/file.ts:42:7")).toMatchObject([
      {
        path: { index: 0, text: "src/file.ts" },
        suffix: { row: 42, col: 7, rowEnd: undefined },
      },
    ]);
  });

  it("detects quoted Python traceback paths", () => {
    expect(detectTerminalLocalLinks('  File "pkg/file.py", line 12')).toMatchObject([
      {
        path: { index: 8, text: "pkg/file.py" },
        suffix: { row: 12 },
      },
    ]);
  });

  it("detects paths without suffixes", () => {
    expect(detectTerminalLocalLinks("changed packages/app/src/file.ts")).toMatchObject([
      {
        path: { index: 8, text: "packages/app/src/file.ts" },
        suffix: undefined,
      },
    ]);
  });

  it("ignores a suffix with no path before it or only quotes", () => {
    expect(detectTerminalLocalLinks(":42")).toEqual([]);
    expect(detectTerminalLocalLinks("'' line 3")).toEqual([]);
  });

  it("also offers the path inside an opening bracket, but not after an empty pair", () => {
    expect(detectTerminalLocalLinks("x(src/a.ts:3")).toMatchObject([
      { path: { index: 0, text: "x(src/a.ts" }, suffix: { row: 3 } },
      { path: { index: 2, text: "src/a.ts" }, suffix: { row: 3 } },
    ]);
    expect(detectTerminalLocalLinks("fn()x.ts:3")).toMatchObject([
      { path: { index: 0, text: "fn()x.ts" }, suffix: { row: 3 } },
    ]);
  });

  it("keeps only the quote that matches a quoted suffix", () => {
    expect(detectTerminalLocalLinks("''file.ts',3")).toMatchObject([
      {
        prefix: { index: 1, text: "'" },
        path: { index: 2, text: "file.ts" },
        suffix: { row: 3 },
      },
    ]);
    expect(detectTerminalLocalLinks("'\"file.ts', line 3")).toMatchObject([
      { prefix: { index: 0, text: "'\"" }, path: { index: 2, text: "file.ts" } },
    ]);
  });

  it("detects line ranges with columns", () => {
    expect(detectTerminalLocalLinks("src/a.ts:3:4-5.6")).toMatchObject([
      { path: { text: "src/a.ts" }, suffix: { row: 3, col: 4, rowEnd: 5, colEnd: 6 } },
    ]);
  });

  it("strips the a/ and b/ markers from diff headers", () => {
    expect(detectTerminalLocalLinks("--- a/src/file.ts")).toMatchObject([
      { path: { index: 6, text: "src/file.ts" } },
    ]);
    expect(detectTerminalLocalLinks("+++ b/src/file.ts")).toMatchObject([
      { path: { index: 6, text: "src/file.ts" } },
    ]);
    expect(detectTerminalLocalLinks("diff --git a/x/y.ts b/x/y.ts")).toMatchObject([
      { path: { index: 13, text: "x/y.ts" } },
      { path: { index: 22, text: "x/y.ts" } },
    ]);
  });

  it("detects Windows paths and orders links by position", () => {
    expect(detectTerminalLocalLinks("see C:\\repo\\file.ts and lib/b.ts:9")).toMatchObject([
      { path: { index: 4, text: "C:\\repo\\file.ts" }, suffix: undefined },
      { path: { index: 24, text: "lib/b.ts" }, suffix: { row: 9 } },
    ]);
  });
});
