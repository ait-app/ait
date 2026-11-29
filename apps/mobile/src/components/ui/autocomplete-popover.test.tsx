/** @vitest-environment jsdom */
import React, { useRef } from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { View } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import type { AutocompleteOption } from "./autocomplete";
import { AutocompletePopover } from "./autocomplete-popover";
import {
  FloatingPanelPortalHost,
  FloatingPanelPortalHostNameProvider,
  measureFloatingPanelPortalHost,
} from "./floating-panel-portal";

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

const env = vi.hoisted(() => ({
  shift: { value: 0 },
  isMoving: { value: false },
  /** The keyboard-motion reaction the popover registered last. */
  onKeyboardMotion: null as ((moving: boolean, wasMoving: boolean | null) => void) | null,
  rects: new Map<string, unknown>(),
  measured: [] as string[],
}));

vi.mock("@gorhom/portal", () => ({
  Portal: ({ hostName, children }: { hostName: string; children: React.ReactNode }) => (
    <div data-testid="portal" data-host-name={hostName}>
      {children}
    </div>
  ),
  PortalHost: ({ name }: { name: string }) => <div data-testid={`portal-host-${name}`} />,
}));
vi.mock("react-native-reanimated", async () => {
  const { View: NativeView } = await import("react-native");
  const { useRef: useReactRef } = await import("react");
  return {
    default: { View: NativeView },
    useSharedValue: <T,>(initial: T) => useReactRef({ value: initial }).current,
    useAnimatedStyle: <T,>(factory: () => T) => factory(),
    useAnimatedReaction: (
      _prepare: () => boolean,
      react: (moving: boolean, wasMoving: boolean | null) => void,
    ) => {
      env.onKeyboardMotion = react;
    },
  };
});
vi.mock("react-native-worklets", () => ({ scheduleOnRN: (callback: () => void) => callback() }));
vi.mock("@/keyboard/shift", () => ({
  useKeyboardShift: () => ({ shift: env.shift, isMoving: env.isMoving }),
}));
// Elements answer with the rectangle a test gave them, by the name they carry.
vi.mock("@/components/ui/menu/menu-anchor", () => ({
  measureElement: (element: HTMLElement) => {
    const name = element.dataset.floatingPanelHost ? "host" : (element.dataset.testid ?? "");
    env.measured.push(name);
    return Promise.resolve(env.rects.get(name));
  },
}));

const OPTIONS: AutocompleteOption[] = [
  { id: "plan", label: "/plan", kind: "command" },
  { id: "review", label: "/review", kind: "command" },
];

function setRect(name: string, rect: Rect) {
  env.rects.set(name, rect);
}

function Harness({
  host = true,
  hostName,
  ...popover
}: Partial<React.ComponentProps<typeof AutocompletePopover>> & {
  host?: boolean;
  hostName?: string;
}) {
  const anchorRef = useRef<View>(null);
  const content = (
    <>
      <View ref={anchorRef} testID="anchor" />
      <AutocompletePopover
        visible
        anchorRef={anchorRef}
        options={OPTIONS}
        selectedIndex={0}
        onSelect={() => {}}
        {...popover}
      />
    </>
  );
  return (
    <>
      {host ? <FloatingPanelPortalHost name={hostName} /> : null}
      {hostName ? (
        <FloatingPanelPortalHostNameProvider hostName={hostName}>
          {content}
        </FloatingPanelPortalHostNameProvider>
      ) : (
        content
      )}
    </>
  );
}

/** Lets the pending measurements resolve and the popover take its position. */
async function settle() {
  await act(async () => {});
}

function popover(): HTMLElement | null {
  return screen.queryByTestId("composer-autocomplete-popover");
}

beforeEach(async () => {
  await i18n.changeLanguage("en");
  vi.stubGlobal("React", React);
  // The animation-frame remeasure repeats the first one; tests drive measuring through settle().
  vi.stubGlobal("requestAnimationFrame", () => 1);
  vi.stubGlobal("cancelAnimationFrame", () => {});
  env.shift.value = 0;
  env.isMoving.value = false;
  env.onKeyboardMotion = null;
  env.rects = new Map();
  env.measured = [];
  setRect("host", { x: 280, y: 40, width: 800, height: 700 });
  setRect("anchor", { x: 300, y: 600, width: 480, height: 44 });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("AutocompletePopover", () => {
  it("sits above its anchor, as wide as the anchor, in the floating panel host's coordinates", async () => {
    render(<Harness />);
    expect(popover()).toBeNull();

    await settle();

    const node = popover();
    expect(node?.style.position).toBe("absolute");
    expect(node?.style.left).toBe("20px");
    expect(node?.style.width).toBe("480px");
    // The anchor's top is 560 below the host's; the popover ends 12 above it.
    expect(node?.style.bottom).toBe("152px");
    // It may grow up to the top of the host, less the same gap at both ends.
    expect(node?.style.maxHeight).toBe("536px");
    expect(node?.textContent).toBe("/plan/review");
    expect(screen.getByTestId("portal").dataset.hostName).toBe("content-floating-panels");
  });

  it("passes selection and states through to the list", async () => {
    const onSelect = vi.fn();
    const { rerender } = render(<Harness onSelect={onSelect} selectedIndex={1} />);
    await settle();

    act(() => screen.getByText("/review").click());
    expect(onSelect).toHaveBeenCalledExactlyOnceWith(OPTIONS[1]);

    rerender(<Harness options={[]} selectedIndex={-1} emptyText="No commands" />);
    await settle();
    expect(popover()?.textContent).toBe("No commands");

    rerender(<Harness options={[]} selectedIndex={-1} isLoading loadingText="Searching" />);
    await settle();
    expect(popover()?.textContent).toBe("Searching");

    rerender(<Harness options={[]} selectedIndex={-1} errorMessage="offline" />);
    await settle();
    expect(popover()?.textContent).toBe("Error: offline");
  });

  it("stays closed while hidden, and does not measure anything", async () => {
    render(<Harness visible={false} />);
    await settle();

    expect(popover()).toBeNull();
    expect(env.measured).toEqual([]);
  });

  it("stays closed while there are options but none is selected yet", async () => {
    render(<Harness selectedIndex={-1} />);
    await settle();

    expect(popover()).toBeNull();
    expect(env.measured).toEqual([]);
  });

  it("closes when it is hidden again", async () => {
    const { rerender } = render(<Harness />);
    await settle();
    expect(popover()).not.toBeNull();

    rerender(<Harness visible={false} />);
    await settle();

    expect(popover()).toBeNull();
  });

  it("drops a measurement that resolves after it was hidden", async () => {
    const { rerender } = render(<Harness />);
    // Hidden before the first measurement has resolved.
    rerender(<Harness visible={false} />);
    await settle();
    expect(popover()).toBeNull();

    // Showing it again positions it from a fresh measurement.
    setRect("anchor", { x: 400, y: 500, width: 300, height: 44 });
    rerender(<Harness />);
    await settle();
    expect(popover()?.style.left).toBe("120px");
    expect(popover()?.style.width).toBe("300px");
  });

  it("stays closed when no floating panel host is mounted to place it in", async () => {
    render(<Harness host={false} />);
    await settle();

    expect(popover()).toBeNull();
  });

  it("follows the anchor once the keyboard has finished moving", async () => {
    render(<Harness />);
    await settle();
    expect(popover()?.style.bottom).toBe("152px");

    // The keyboard opened: the composer, and with it the anchor, moved up by 300.
    setRect("anchor", { x: 300, y: 300, width: 480, height: 44 });
    env.shift.value = 300;
    act(() => env.onKeyboardMotion?.(true, false));
    await settle();
    expect(popover()?.style.bottom).toBe("152px");

    act(() => env.onKeyboardMotion?.(false, true));
    await settle();

    expect(popover()?.style.bottom).toBe("452px");
    expect(popover()?.style.maxHeight).toBe("236px");
  });

  it("never asks for a negative height when the anchor is at the top of the host", async () => {
    setRect("anchor", { x: 300, y: 50, width: 480, height: 44 });
    render(<Harness />);
    await settle();

    expect(popover()?.style.maxHeight).toBe("0px");
  });

  it("opens in the host its surroundings name", async () => {
    setRect("host", { x: 0, y: 0, width: 400, height: 900 });
    render(<Harness hostName="sidebar-panels" />);
    await settle();

    expect(screen.getByTestId("portal").dataset.hostName).toBe("sidebar-panels");
    expect(screen.getByTestId("portal-host-sidebar-panels")).toBeTruthy();
    expect(popover()?.style.left).toBe("300px");
  });
});

describe("FloatingPanelPortalHost", () => {
  it("can be measured by name while mounted, and not after it unmounts", async () => {
    const { unmount } = render(<FloatingPanelPortalHost name="panels" />);

    await expect(measureFloatingPanelPortalHost("panels")).resolves.toEqual({
      x: 280,
      y: 40,
      width: 800,
      height: 700,
    });
    await expect(measureFloatingPanelPortalHost("other")).resolves.toBeNull();

    unmount();
    await expect(measureFloatingPanelPortalHost("panels")).resolves.toBeNull();
  });

  it("keeps a newer host registered when the one it replaced unmounts", async () => {
    const first = render(<FloatingPanelPortalHost name="panels" />);
    render(<FloatingPanelPortalHost name="panels" />);

    first.unmount();

    await expect(measureFloatingPanelPortalHost("panels")).resolves.not.toBeNull();
  });
});
