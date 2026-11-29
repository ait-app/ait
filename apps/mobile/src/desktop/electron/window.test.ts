import { afterEach, describe, expect, it, vi } from "vitest";
import type { DesktopWindowBridge } from "@/desktop/host";
import {
  closeDesktopWindow,
  getDesktopWindow,
  minimizeDesktopWindow,
  toggleDesktopMaximize,
  updateDesktopWindowChrome,
} from "./window";

function stubWindowBridge(getCurrentWindow: unknown): void {
  vi.stubGlobal("window", { paseoDesktop: { window: { getCurrentWindow } } });
}

afterEach(() => vi.unstubAllGlobals());

describe("desktop window bridge", () => {
  it("forwards window commands to the current desktop window", async () => {
    const current = {
      minimize: vi.fn(async () => undefined),
      close: vi.fn(async () => undefined),
      toggleMaximize: vi.fn(async () => undefined),
      updateChrome: vi.fn(async () => undefined),
    } satisfies DesktopWindowBridge;
    stubWindowBridge(() => current);

    expect(getDesktopWindow()).toBe(current);
    await minimizeDesktopWindow();
    await toggleDesktopMaximize();
    await updateDesktopWindowChrome({ backgroundColor: "#101010", trafficLightOffsetY: 4 });
    await closeDesktopWindow();

    expect(current.minimize).toHaveBeenCalledTimes(1);
    expect(current.toggleMaximize).toHaveBeenCalledTimes(1);
    expect(current.updateChrome).toHaveBeenCalledWith({
      backgroundColor: "#101010",
      trafficLightOffsetY: 4,
    });
    expect(current.close).toHaveBeenCalledTimes(1);
  });

  it("has no window outside the desktop app or when the bridge throws", () => {
    vi.stubGlobal("window", {});
    expect(getDesktopWindow()).toBeNull();

    stubWindowBridge("not-a-function");
    expect(getDesktopWindow()).toBeNull();

    stubWindowBridge(() => {
      throw new Error("window destroyed");
    });
    expect(getDesktopWindow()).toBeNull();

    stubWindowBridge(() => undefined);
    expect(getDesktopWindow()).toBeNull();
  });

  it("ignores commands the current window does not support", async () => {
    stubWindowBridge(() => ({}));

    await expect(
      Promise.all([
        minimizeDesktopWindow(),
        closeDesktopWindow(),
        toggleDesktopMaximize(),
        updateDesktopWindowChrome({ backgroundColor: "#fff" }),
      ]),
    ).resolves.toEqual([undefined, undefined, undefined, undefined]);
  });
});
