import { afterEach, describe, expect, it, vi } from "vitest";
import {
  getDesktopHost,
  getDesktopWindowChromeMode,
  isElectronRuntime,
  isElectronRuntimeMac,
} from "./host";

function stubDesktop(host: unknown, userAgent = "Mozilla/5.0 (X11; Linux x86_64)"): void {
  vi.stubGlobal("window", { paseoDesktop: host });
  vi.stubGlobal("navigator", { userAgent });
}

afterEach(() => vi.unstubAllGlobals());

describe("desktop host detection", () => {
  it("returns the preload bridge when the page runs inside the desktop app", () => {
    const host = { platform: "linux" };
    stubDesktop(host);

    expect(getDesktopHost()).toBe(host);
    expect(isElectronRuntime()).toBe(true);
  });

  it("treats a missing or malformed bridge as a plain browser", () => {
    stubDesktop(undefined);
    expect(getDesktopHost()).toBeNull();
    stubDesktop("paseo");
    expect(getDesktopHost()).toBeNull();
    expect(isElectronRuntime()).toBe(false);
    expect(isElectronRuntimeMac()).toBe(false);
    expect(getDesktopWindowChromeMode()).toBeNull();
  });

  it("has no desktop host where there is no window at all", () => {
    vi.stubGlobal("window", undefined);

    expect(getDesktopHost()).toBeNull();
  });
});

describe("macOS detection", () => {
  it.each(["darwin", "Mac", "macOS"])("trusts the host platform %s", (platform) => {
    stubDesktop({ platform });

    expect(isElectronRuntimeMac()).toBe(true);
  });

  it("falls back to the user agent when the bridge does not report a platform", () => {
    stubDesktop({}, "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)");
    expect(isElectronRuntimeMac()).toBe(true);

    stubDesktop({ platform: "win32" }, "Mozilla/5.0 (Windows NT 10.0; Win64; x64)");
    expect(isElectronRuntimeMac()).toBe(false);
  });

  it("cannot identify macOS without a navigator", () => {
    vi.stubGlobal("window", { paseoDesktop: { platform: "darwin" } });
    vi.stubGlobal("navigator", undefined);

    expect(isElectronRuntimeMac()).toBe(false);
  });
});

describe("window chrome mode", () => {
  it.each(["native-mac", "custom-windows", "custom-linux"])(
    "uses the mode %s reported by the main process",
    (windowChromeMode) => {
      stubDesktop({ platform: "linux", windowChromeMode });

      expect(getDesktopWindowChromeMode()).toBe(windowChromeMode);
    },
  );

  it("derives the mode from the platform for desktop builds that predate the field", () => {
    stubDesktop({ platform: "darwin", windowChromeMode: "frameless" });
    expect(getDesktopWindowChromeMode()).toBe("native-mac");

    stubDesktop({ platform: "Linux" });
    expect(getDesktopWindowChromeMode()).toBe("custom-linux");

    stubDesktop({ platform: "win32" });
    expect(getDesktopWindowChromeMode()).toBe("custom-windows");

    stubDesktop({});
    expect(getDesktopWindowChromeMode()).toBe("custom-windows");
  });
});

describe("native platforms", () => {
  afterEach(() => {
    vi.doUnmock("react-native");
    vi.resetModules();
  });

  it("never reports a desktop host, even if a bridge-shaped global exists", async () => {
    vi.resetModules();
    vi.doMock("react-native", () => ({ Platform: { OS: "ios" } }));
    stubDesktop({ platform: "darwin" });
    const native = await import("./host");

    expect(native.getDesktopHost()).toBeNull();
    expect(native.isElectronRuntime()).toBe(false);
    expect(native.getDesktopWindowChromeMode()).toBeNull();
  });
});
