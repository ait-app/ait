import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => ({ web: true, setString: vi.fn(async (_text: string) => true) }));
vi.mock("@/constants/platform", () => ({
  get isWeb() {
    return env.web;
  },
}));
vi.mock("expo-clipboard", () => ({ setStringAsync: env.setString }));

const { getDefaultMarkdownClipboardEnvironment } =
  await import("./rich-clipboard-default-environment");

class FakeClipboardItem {
  static supports?: (type: string) => boolean;
  constructor(readonly data: Record<string, unknown>) {}
}

let write: ReturnType<typeof vi.fn>;

beforeEach(() => {
  env.web = true;
  env.setString.mockClear();
  write = vi.fn(async () => undefined);
  FakeClipboardItem.supports = undefined;
  vi.stubGlobal("navigator", { clipboard: { write } });
  vi.stubGlobal("ClipboardItem", FakeClipboardItem);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("getDefaultMarkdownClipboardEnvironment", () => {
  it("writes plain text through the Expo clipboard", async () => {
    await getDefaultMarkdownClipboardEnvironment().writePlainText("hello");
    expect(env.setString).toHaveBeenCalledWith("hello");
  });

  it("writes rich content through the browser clipboard", async () => {
    const writer = getDefaultMarkdownClipboardEnvironment().richWriter;
    expect(writer?.supportsHtml()).toBe(true);
    const data = { "text/html": new Blob(["<b>x</b>"]), "text/plain": new Blob(["x"]) };
    await writer?.write(data);
    expect(write).toHaveBeenCalledWith([expect.any(FakeClipboardItem)]);
    const [items] = write.mock.calls[0] as [FakeClipboardItem[]];
    expect(items[0]?.data).toBe(data);
  });

  it("asks the browser whether HTML clipboard items are supported", () => {
    FakeClipboardItem.supports = (type) => type !== "text/html";
    expect(getDefaultMarkdownClipboardEnvironment().richWriter?.supportsHtml()).toBe(false);
  });

  it("has no rich writer off the web or without the async clipboard API", () => {
    env.web = false;
    expect(getDefaultMarkdownClipboardEnvironment().richWriter).toBeNull();

    env.web = true;
    vi.stubGlobal("navigator", { clipboard: {} });
    expect(getDefaultMarkdownClipboardEnvironment().richWriter).toBeNull();

    vi.stubGlobal("navigator", { clipboard: { write } });
    vi.stubGlobal("ClipboardItem", undefined);
    expect(getDefaultMarkdownClipboardEnvironment().richWriter).toBeNull();
  });
});
