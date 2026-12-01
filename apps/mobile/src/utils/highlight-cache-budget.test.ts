import { beforeEach, describe, expect, it, vi } from "vitest";

const highlight = vi.hoisted(() => vi.fn());
vi.mock("@ait/highlight", () => ({ highlightCode: highlight }));

beforeEach(() => {
  vi.resetModules();
  highlight.mockReset();
  highlight.mockImplementation((code: string) => [[{ text: code, style: null }]]);
});

describe("highlight cache budgets", () => {
  it("evicts old large blocks by total source size while keeping recently read blocks", async () => {
    const { tokenizeToLines } = await import("./highlight-cache");
    const code = (id: number) => `${id}:` + "x".repeat(90_000);
    const oldest = tokenizeToLines(code(0), "ts");
    const recent = tokenizeToLines(code(1), "ts");
    for (let id = 2; id < 11; id++) tokenizeToLines(code(id), "ts");
    expect(tokenizeToLines(code(1), "ts")).toBe(recent);
    tokenizeToLines(code(11), "ts");
    expect(tokenizeToLines(code(1), "ts")).toBe(recent);
    expect(tokenizeToLines(code(0), "ts")).not.toBe(oldest);
  });

  it("bounds token objects even when the source strings are small", async () => {
    highlight.mockImplementation(() => [
      Array.from({ length: 40_000 }, () => ({ text: "x", style: null })),
    ]);
    const { tokenizeToLines } = await import("./highlight-cache");
    const first = tokenizeToLines("first", "ts");
    const second = tokenizeToLines("second", "ts");
    tokenizeToLines("third", "ts");
    expect(tokenizeToLines("second", "ts")).toBe(second);
    expect(tokenizeToLines("first", "ts")).not.toBe(first);
  });

  it("counts empty line arrays and renders oversized results without retaining them", async () => {
    const { tokenizeToLines } = await import("./highlight-cache");
    const small = tokenizeToLines("small", "ts");
    highlight.mockImplementation(() => Array.from({ length: 100_001 }, () => []));
    const large = tokenizeToLines("many lines", "ts");
    expect(large).toHaveLength(100_001);
    expect(tokenizeToLines("many lines", "ts")).not.toBe(large);
    expect(tokenizeToLines("small", "ts")).toBe(small);
  });

  it("still limits the number of tiny entries", async () => {
    const { tokenizeToLines } = await import("./highlight-cache");
    const first = tokenizeToLines("0", "ts");
    for (let id = 1; id <= 200; id++) tokenizeToLines(String(id), "ts");
    expect(tokenizeToLines("0", "ts")).not.toBe(first);
  });
});
