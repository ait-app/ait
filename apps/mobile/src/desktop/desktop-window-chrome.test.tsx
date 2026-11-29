/** @vitest-environment jsdom */
import React from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DesktopWindowBridge } from "@/desktop/host";

// The shared helper caches a positive answer for the whole process; these tests
// need to see the bridge appear and disappear.
vi.mock("@/constants/layout", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/constants/layout")>()),
  getIsElectronRuntime: () => Boolean(window.paseoDesktop),
}));

import {
  removeWindowChromeCorner,
  useCustomDesktopWindowControls,
  useHasWindowChromeObstruction,
  useOwnsWindowChromeCorner,
  useWindowChromeCorners,
  WindowChromeProvider,
  WindowChromeRegion,
  WindowChromeRootRegion,
  WindowChromeSafeArea,
} from "./desktop-window";

interface WindowFake {
  bridge: DesktopWindowBridge;
  isFullscreen: boolean;
  isMaximized: boolean;
  readFailure: Error | null;
  resize: () => Promise<void>;
  dispose: ReturnType<typeof vi.fn<() => void>>;
  subscriptions: number;
}

function installWindow(
  windowChromeMode: string,
  overrides: Partial<DesktopWindowBridge> = {},
): WindowFake {
  let onResize: (() => void) | undefined;
  const fake: WindowFake = {
    isFullscreen: false,
    isMaximized: false,
    readFailure: null,
    dispose: vi.fn<() => void>(),
    subscriptions: 0,
    resize: async () => {
      await act(async () => onResize?.());
    },
    bridge: {},
  };
  fake.bridge = {
    isFullscreen: async () => {
      if (fake.readFailure) throw fake.readFailure;
      return fake.isFullscreen;
    },
    isMaximized: async () => fake.isMaximized,
    onResized: async (handler) => {
      fake.subscriptions += 1;
      onResize = handler as () => void;
      return fake.dispose;
    },
    ...overrides,
  };
  window.paseoDesktop = {
    platform: "linux",
    windowChromeMode,
    window: { getCurrentWindow: () => fake.bridge },
  };
  return fake;
}

function Probe() {
  const controls = useCustomDesktopWindowControls();
  const state = {
    controls,
    topLeft: useHasWindowChromeObstruction("top-left"),
    topRight: useHasWindowChromeObstruction("top-right"),
  };
  return <output data-testid="probe">{JSON.stringify(state)}</output>;
}

function probe() {
  return JSON.parse(screen.getByTestId("probe").textContent ?? "{}") as {
    controls: { visible: boolean; mode: string | null; isMaximized: boolean };
    topLeft: boolean;
    topRight: boolean;
  };
}

async function renderProvider(children: React.ReactNode = <Probe />) {
  const view = render(<WindowChromeProvider>{children}</WindowChromeProvider>);
  await act(async () => {});
  return view;
}

function Corners({ id }: { id: string }) {
  const corners = useWindowChromeCorners();
  const ownsLeft = useOwnsWindowChromeCorner("top-left");
  const ownsRight = useOwnsWindowChromeCorner("top-right");
  return <output data-testid={id}>{`${corners}|${ownsLeft}|${ownsRight}`}</output>;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});

afterEach(() => {
  cleanup();
  delete window.paseoDesktop;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("WindowChromeProvider", () => {
  it("reports no chrome in a plain browser", async () => {
    await renderProvider();

    expect(probe()).toEqual({
      controls: { visible: false, mode: null, isMaximized: false },
      topLeft: false,
      topRight: false,
    });
  });

  it("shows custom window controls and follows maximize and fullscreen changes", async () => {
    const fake = installWindow("custom-windows");
    fake.isMaximized = true;

    await renderProvider();

    expect(probe()).toEqual({
      controls: { visible: true, mode: "custom-windows", isMaximized: true },
      topLeft: false,
      topRight: true,
    });

    fake.isMaximized = false;
    fake.isFullscreen = true;
    await fake.resize();

    expect(probe()).toEqual({
      controls: { visible: false, mode: "custom-windows", isMaximized: false },
      topLeft: false,
      topRight: false,
    });
  });

  it("reserves the traffic-light corner on macOS without custom controls", async () => {
    installWindow("native-mac", { isMaximized: undefined });

    await renderProvider();

    expect(probe()).toEqual({
      controls: { visible: false, mode: null, isMaximized: false },
      topLeft: true,
      topRight: false,
    });
  });

  it("connects once the desktop bridge shows up after first render", async () => {
    await renderProvider();
    expect(probe().controls.visible).toBe(false);

    const fake = installWindow("custom-linux");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250); // virtual time
    });

    expect(fake.subscriptions).toBe(1);
    expect(probe().controls).toEqual({ visible: true, mode: "custom-linux", isMaximized: false });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000); // virtual time
    });
    expect(fake.subscriptions).toBe(1);
  });

  it("warns once and gives up when the window bridge never becomes usable", async () => {
    const warned = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    installWindow("custom-windows", { onResized: undefined });

    await renderProvider();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(41 * 250); // virtual time
    });

    expect(warned).toHaveBeenCalledTimes(1);
    expect(warned).toHaveBeenCalledWith(
      "[DesktopWindow] Chrome bridge unavailable; window controls may overlap UI",
    );
    expect(vi.getTimerCount()).toBe(0);
    expect(probe().topRight).toBe(true);
  });

  it("retries after a failed resize subscription", async () => {
    const warned = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const fake = installWindow("custom-windows");
    const working = fake.bridge.onResized;
    let attempts = 0;
    fake.bridge.onResized = (handler) => {
      attempts += 1;
      if (attempts === 1) return Promise.reject(new Error("ipc not ready"));
      return working?.(handler) ?? fake.dispose;
    };
    fake.isMaximized = true;

    await renderProvider();
    expect(warned).toHaveBeenCalledWith(
      "[DesktopWindow] Failed to subscribe to resize",
      expect.any(Error),
    );
    expect(probe().controls.isMaximized).toBe(false);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(250); // virtual time
    });

    expect(attempts).toBe(2);
    expect(probe().controls.isMaximized).toBe(true);
  });

  it("keeps the last known state when the window state cannot be read", async () => {
    const warned = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const fake = installWindow("custom-windows");
    await renderProvider();

    fake.readFailure = new Error("window closed");
    await fake.resize();

    expect(warned).toHaveBeenCalledWith(
      "[DesktopWindow] Failed to read window state",
      expect.any(Error),
    );
    expect(probe().controls.visible).toBe(true);
  });

  it("stops listening for resizes on unmount, even if the subscription resolves late", async () => {
    const fake = installWindow("custom-windows");
    const view = await renderProvider();

    view.unmount();
    expect(fake.dispose).toHaveBeenCalledTimes(1);

    let resolveSubscription!: (dispose: () => void) => void;
    const late = installWindow("custom-windows", {
      onResized: () =>
        new Promise<() => void>((resolve) => {
          resolveSubscription = resolve;
        }),
    });
    const pending = await renderProvider();
    pending.unmount();
    await act(async () => resolveSubscription(late.dispose));

    expect(late.dispose).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("window chrome corner ownership", () => {
  it("narrows inherited corners per region and restarts them for a new root", async () => {
    await renderProvider(
      <>
        <Corners id="root" />
        <WindowChromeRegion corners="top-left">
          <Corners id="left" />
          <WindowChromeRegion corners="top-right">
            <Corners id="left-then-right" />
          </WindowChromeRegion>
          <WindowChromeRootRegion corners="top-right">
            <Corners id="new-root" />
          </WindowChromeRootRegion>
        </WindowChromeRegion>
      </>,
    );

    expect(screen.getByTestId("root").textContent).toBe("both|true|true");
    expect(screen.getByTestId("left").textContent).toBe("top-left|true|false");
    expect(screen.getByTestId("left-then-right").textContent).toBe("none|false|false");
    expect(screen.getByTestId("new-root").textContent).toBe("top-right|false|true");
  });

  it("owns no corners outside a provider", () => {
    render(<Corners id="orphan" />);

    expect(screen.getByTestId("orphan").textContent).toBe("none|false|false");
  });

  it("removes a single corner from a claim", () => {
    expect(removeWindowChromeCorner("both", "top-left")).toBe("top-right");
    expect(removeWindowChromeCorner("both", "top-right")).toBe("top-left");
    expect(removeWindowChromeCorner("top-left", "top-left")).toBe("none");
    expect(removeWindowChromeCorner("top-left", "top-right")).toBe("top-left");
    expect(removeWindowChromeCorner("none", "top-left")).toBe("none");
  });
});

describe("WindowChromeSafeArea", () => {
  function safeAreaStyle(testID: string): CSSStyleDeclaration {
    return window.getComputedStyle(screen.getByTestId(testID));
  }

  it("pads content away from the window controls it shares a row with", async () => {
    installWindow("custom-windows");

    await renderProvider(
      <>
        <WindowChromeSafeArea testID="inline" placement="inline" horizontalPadding={12} />
        <WindowChromeRegion corners="top-left">
          <WindowChromeSafeArea testID="left-only" placement="inline" />
        </WindowChromeRegion>
      </>,
    );

    expect(safeAreaStyle("inline").paddingLeft).toBe("12px");
    expect(safeAreaStyle("inline").paddingRight).toBe("150px");
    expect(safeAreaStyle("left-only").paddingRight).toBe("0px");
  });

  it("reserves a rail below the controls and collapses it when there are none", async () => {
    installWindow("custom-linux");

    await renderProvider(
      <>
        <WindowChromeSafeArea testID="below" placement="below" />
        <WindowChromeRegion corners="top-left">
          <WindowChromeSafeArea testID="unclaimed" placement="below" />
        </WindowChromeRegion>
      </>,
    );

    expect(safeAreaStyle("below").height).toBe("36px");
    expect(safeAreaStyle("unclaimed").height).toBe("0px");
  });
});
