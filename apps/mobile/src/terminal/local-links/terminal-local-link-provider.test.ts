import { Terminal as HeadlessTerminal } from "@xterm/headless";
import type { IBufferCell, Terminal } from "@xterm/xterm";
import { describe, expect, it, vi } from "vitest";
import { createTerminalLocalFileLinkProvider } from "./terminal-local-link-provider";

describe("createTerminalLocalFileLinkProvider", () => {
  it("resolves before exposing a local file link", async () => {
    const terminal = createTerminal(["file.ts:42"]);
    const resolveLink = vi.fn(async () => ({ path: "/repo/src/file.ts", lineStart: 42 }));
    const openLink = vi.fn();
    const provider = createTerminalLocalFileLinkProvider(terminal, { resolveLink, openLink });

    const links = await provideLinks(provider, 1);

    expect(resolveLink).toHaveBeenCalledWith({
      text: "file.ts:42",
      path: "file.ts",
      lineStart: 42,
    });
    expect(links).toHaveLength(1);
    expect(links?.[0]?.text).toBe("file.ts:42");
  });

  it("decorates the full parsed link span", async () => {
    const terminal = createTerminal(["echo README.md:5"]);
    const provider = createTerminalLocalFileLinkProvider(terminal, {
      resolveLink: vi.fn(async () => ({ path: "/repo/README.md", lineStart: 5 })),
      openLink: vi.fn(),
    });

    const [link] = (await provideLinks(provider, 1)) ?? [];

    expect(link?.range).toEqual({
      start: { x: 6, y: 1 },
      end: { x: 16, y: 1 },
    });
  });

  it("opens resolved links with assistant-style disposition semantics", async () => {
    const terminal = createTerminal(["src/file.ts:42"]);
    const target = { path: "/repo/src/file.ts", lineStart: 42 };
    const openLink = vi.fn();
    const provider = createTerminalLocalFileLinkProvider(terminal, {
      resolveLink: vi.fn(async () => target),
      openLink,
    });

    const [link] = (await provideLinks(provider, 1)) ?? [];
    link?.activate({ preventDefault: vi.fn(), ctrlKey: true } as unknown as MouseEvent, link.text);

    expect(openLink).toHaveBeenCalledWith(target, "side", expect.anything());
  });

  it("does not expose unresolved candidates as links", async () => {
    const terminal = createTerminal(["missing.ts:42"]);
    const provider = createTerminalLocalFileLinkProvider(terminal, {
      resolveLink: vi.fn(async () => null),
      openLink: vi.fn(),
    });

    await expect(provideLinks(provider, 1)).resolves.toBeUndefined();
  });

  it("keeps resolving a line after a resolution failure", async () => {
    const terminal = createTerminal(["file.ts:42"]);
    const resolveLink = vi
      .fn()
      .mockRejectedValueOnce(new Error("lookup failed"))
      .mockResolvedValueOnce({ path: "/repo/src/file.ts", lineStart: 42 });
    const provider = createTerminalLocalFileLinkProvider(terminal, {
      resolveLink,
      openLink: vi.fn(),
    });

    await expect(provideLinks(provider, 1)).resolves.toBeUndefined();
    const links = await provideLinks(provider, 1);

    expect(resolveLink).toHaveBeenCalledTimes(2);
    expect(links).toHaveLength(1);
  });
});

describe("createTerminalLocalFileLinkProvider over a real terminal buffer", () => {
  async function terminalWith(text: string, cols = 20): Promise<Terminal> {
    const terminal = new HeadlessTerminal({ cols, rows: 6, allowProposedApi: true });
    await new Promise<void>((resolve) => terminal.write(text, resolve));
    return terminal as unknown as Terminal;
  }

  function resolvingProvider(terminal: Terminal) {
    const resolveLink = vi.fn(async (source: { path: string }) => ({
      path: `/repo/${source.path}`,
    }));
    const openLink = vi.fn();
    const provider = createTerminalLocalFileLinkProvider(terminal, { resolveLink, openLink });
    return { provider, resolveLink, openLink };
  }

  it("joins soft-wrapped rows so a link split across them resolves on either row", async () => {
    const terminal = await terminalWith("x".repeat(15) + " src/wrapped/file.ts:12:3 done");
    const { provider, resolveLink } = resolvingProvider(terminal);

    const fromFirstRow = await provideLinks(provider, 1);
    const fromSecondRow = await provideLinks(provider, 2);

    expect(resolveLink).toHaveBeenCalledWith({
      text: "src/wrapped/file.ts:12:3",
      path: "src/wrapped/file.ts",
      lineStart: 12,
    });
    expect(fromFirstRow?.[0]?.range).toEqual({ start: { x: 17, y: 1 }, end: { x: 20, y: 2 } });
    expect(fromSecondRow?.[0]?.range).toEqual(fromFirstRow?.[0]?.range);
  });

  it("maps link ranges past wide characters", async () => {
    const terminal = await terminalWith("日本 src/a.ts:1");
    const { provider } = resolvingProvider(terminal);

    const [link] = (await provideLinks(provider, 1)) ?? [];

    expect(link?.range).toEqual({ start: { x: 6, y: 1 }, end: { x: 15, y: 1 } });
  });

  it("keeps a wide character pushed to the next row from shifting the range", async () => {
    // Nine columns, then a wide character that cannot fit in the last column and wraps.
    const terminal = await terminalWith("abcdefghi日 lib/x.ts:2", 10);
    const { provider } = resolvingProvider(terminal);

    const [link] = (await provideLinks(provider, 2)) ?? [];

    expect(link?.text).toBe("lib/x.ts:2");
    expect(link?.range).toEqual({ start: { x: 4, y: 2 }, end: { x: 3, y: 3 } });
  });

  it("formats line ranges and columns into the resolved link text", async () => {
    const terminal = await terminalWith("a.ts:3:4-5.6 b.ts line 7-9", 40);
    const { provider, resolveLink } = resolvingProvider(terminal);

    await provideLinks(provider, 1);

    expect(resolveLink.mock.calls.map(([source]) => source)).toEqual([
      { text: "a.ts:3:4-5:6", path: "a.ts", lineStart: 3, lineEnd: 5 },
      { text: "b.ts:7-9", path: "b.ts", lineStart: 7, lineEnd: 9 },
    ]);
  });

  it("opens with the main disposition for a plain click", async () => {
    const terminal = await terminalWith("src/a.ts", 40);
    const { provider, openLink } = resolvingProvider(terminal);
    const [link] = (await provideLinks(provider, 1)) ?? [];
    const event = { preventDefault: vi.fn() } as unknown as MouseEvent;

    link?.activate(event, link.text);

    expect(event.preventDefault).toHaveBeenCalled();
    expect(openLink).toHaveBeenCalledWith({ path: "/repo/src/a.ts" }, "main", event);
  });

  it("skips paths with trailing punctuation and stops after ten resolved links", async () => {
    const terminal = await terminalWith(
      "see src/a.ts. " + Array.from({ length: 12 }, (_, i) => `d/f${i}.ts`).join(" "),
      200,
    );
    const { provider, resolveLink } = resolvingProvider(terminal);

    const links = await provideLinks(provider, 1);

    expect(resolveLink.mock.calls.map(([source]) => source.path)).not.toContain("src/a.ts");
    expect(links).toHaveLength(10);
    expect(links?.at(-1)?.text).toBe("d/f9.ts");
  });

  it("returns no links for blank, missing, overlong or link-free lines", async () => {
    const terminal = await terminalWith(`plain words\r\n\r\n${"a/".repeat(260)}`, 600);
    const { provider, resolveLink } = resolvingProvider(terminal);

    await expect(provideLinks(provider, 1)).resolves.toBeUndefined();
    await expect(provideLinks(provider, 2)).resolves.toBeUndefined();
    await expect(provideLinks(provider, 3)).resolves.toBeUndefined();
    await expect(provideLinks(provider, 99)).resolves.toBeUndefined();
    expect(resolveLink).not.toHaveBeenCalled();

    const long = await terminalWith("x".repeat(2001), 2001);
    await expect(provideLinks(resolvingProvider(long).provider, 1)).resolves.toBeUndefined();
  });

  it("shares one in-flight resolution between concurrent requests for a line", async () => {
    const terminal = await terminalWith("src/a.ts", 40);
    let finish!: (target: { path: string }) => void;
    const resolveLink = vi.fn(
      () =>
        new Promise<{ path: string }>((resolve) => {
          finish = resolve;
        }),
    );
    const provider = createTerminalLocalFileLinkProvider(terminal, {
      resolveLink,
      openLink: vi.fn(),
    });

    const first = provideLinks(provider, 1);
    const second = provideLinks(provider, 1);
    await vi.waitFor(() => expect(resolveLink).toHaveBeenCalledOnce());
    finish({ path: "/repo/src/a.ts" });

    expect(await first).toHaveLength(1);
    expect(await second).toHaveLength(1);
    expect(resolveLink).toHaveBeenCalledOnce();
  });
});

function provideLinks(
  provider: ReturnType<typeof createTerminalLocalFileLinkProvider>,
  bufferLineNumber: number,
) {
  return new Promise<Parameters<Parameters<typeof provider.provideLinks>[1]>[0]>((resolve) => {
    provider.provideLinks(bufferLineNumber, resolve);
  });
}

function createTerminal(lines: string[]): Terminal {
  const bufferLines = lines.map((line) => new FakeBufferLine(line));
  return {
    cols: 80,
    buffer: {
      active: {
        length: bufferLines.length,
        getLine: (index: number) => bufferLines[index],
        getNullCell: () => new FakeBufferCell(""),
      },
    },
  } as unknown as Terminal;
}

class FakeBufferLine {
  readonly isWrapped = false;
  readonly length: number;

  constructor(private readonly text: string) {
    this.length = text.length;
  }

  getCell(x: number, cell?: IBufferCell): IBufferCell | undefined {
    const value = this.text[x] ?? "";
    if (cell instanceof FakeBufferCell) {
      cell.setValue(value);
      return cell as unknown as IBufferCell;
    }
    return new FakeBufferCell(value) as unknown as IBufferCell;
  }

  translateToString(): string {
    return this.text;
  }
}

class FakeBufferCell {
  constructor(private value: string) {}

  setValue(value: string): void {
    this.value = value;
  }

  getChars(): string {
    return this.value;
  }

  getWidth(): number {
    return this.value ? 1 : 0;
  }

  getCode(): number {
    return this.value.codePointAt(0) ?? 0;
  }

  getFgColorMode(): number {
    return 0;
  }

  getBgColorMode(): number {
    return 0;
  }

  getFgColor(): number {
    return 0;
  }

  getBgColor(): number {
    return 0;
  }

  isAttributeDefault(): boolean {
    return true;
  }

  isFgDefault(): boolean {
    return true;
  }

  isBgDefault(): boolean {
    return true;
  }

  isFgRGB(): boolean {
    return false;
  }

  isBgRGB(): boolean {
    return false;
  }

  isFgPalette(): boolean {
    return false;
  }

  isBgPalette(): boolean {
    return false;
  }

  isBold(): boolean {
    return false;
  }

  isItalic(): boolean {
    return false;
  }

  isDim(): boolean {
    return false;
  }

  isUnderline(): boolean {
    return false;
  }

  isBlink(): boolean {
    return false;
  }

  isInverse(): boolean {
    return false;
  }

  isInvisible(): boolean {
    return false;
  }

  isStrikethrough(): boolean {
    return false;
  }

  isOverline(): boolean {
    return false;
  }
}
