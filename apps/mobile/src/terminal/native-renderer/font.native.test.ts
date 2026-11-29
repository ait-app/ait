import { afterEach, describe, expect, it, vi } from "vitest";

type Os = "ios" | "android" | "web";

async function loadResolver(os: Os) {
  vi.resetModules();
  vi.doMock("react-native", () => ({
    Platform: {
      OS: os,
      select: <T>(options: { ios?: T; android?: T; default?: T }) =>
        (os === "web" ? undefined : options[os]) ?? options.default,
    },
  }));
  const module = await import("./font.native");
  return module.resolveNativeTerminalFontFamily;
}

describe("resolveNativeTerminalFontFamily", () => {
  afterEach(() => {
    vi.doUnmock("react-native");
    vi.resetModules();
  });

  it("picks the first family in the stack that iOS ships", async () => {
    const resolve = await loadResolver("ios");

    expect(resolve("'JetBrains Mono', \"Courier New\", Menlo")).toBe("Courier New");
    expect(resolve("  Menlo  ")).toBe("Menlo");
    expect(resolve("Fira Code, courier")).toBe("courier");
  });

  it("maps the system monospace names iOS cannot load by name onto Menlo", async () => {
    const resolve = await loadResolver("ios");

    expect(resolve("SF Mono")).toBe("Menlo");
    expect(resolve("SFMono-Regular, Courier")).toBe("Menlo");
    expect(resolve("ui-monospace")).toBe("Menlo");
  });

  it("falls back to Menlo on iOS when nothing in the stack is installed", async () => {
    const resolve = await loadResolver("ios");

    expect(resolve("Fira Code, 'Hack Nerd Font'")).toBe("Menlo");
    // The Android generic family is not an iOS font.
    expect(resolve("monospace")).toBe("Menlo");
    // The default stack contains "SF Mono", which resolves through the alias.
    expect(resolve(undefined)).toBe("Menlo");
    expect(resolve("   ")).toBe("Menlo");
  });

  it("only accepts the generic monospace families on Android", async () => {
    const resolve = await loadResolver("android");

    expect(resolve("Menlo, sans-serif-monospace, monospace")).toBe("sans-serif-monospace");
    expect(resolve("JetBrains Mono, Monospace")).toBe("Monospace");
    expect(resolve("Menlo, Courier New")).toBe("monospace");
    expect(resolve(undefined)).toBe("monospace");
  });

  it("uses the generic monospace family on other platforms", async () => {
    const resolve = await loadResolver("web");

    expect(resolve("Menlo, monospace")).toBe("monospace");
    expect(resolve("Menlo, sans-serif-monospace")).toBe("monospace");
    expect(resolve(", ,")).toBe("monospace");
  });
});
