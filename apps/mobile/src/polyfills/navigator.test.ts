import { afterEach, describe, expect, it, vi } from "vitest";
import { polyfillNavigator } from "./navigator";

const current = () => (globalThis as unknown as { navigator: Record<string, unknown> }).navigator;

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("polyfillNavigator", () => {
  it.each([undefined, null, "not an object"])("creates a navigator when it is %s", (missing) => {
    vi.stubGlobal("navigator", missing);
    polyfillNavigator();
    expect(current()).toEqual({ userAgent: "ReactNative", platform: "" });
  });

  it("fills only the fields the native navigator lacks", () => {
    const native = { product: "ReactNative", userAgent: 42 };
    vi.stubGlobal("navigator", native);

    polyfillNavigator();

    expect(current()).toBe(native);
    expect(native).toEqual({ product: "ReactNative", userAgent: "ReactNative", platform: "" });
  });

  it("leaves a browser navigator untouched", () => {
    const browser = { userAgent: "Mozilla/5.0", platform: "MacIntel" };
    vi.stubGlobal("navigator", browser);

    polyfillNavigator();

    expect(browser).toEqual({ userAgent: "Mozilla/5.0", platform: "MacIntel" });
  });
});
