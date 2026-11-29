/** @vitest-environment jsdom */
import { useBottomSheetModalInternal } from "@gorhom/bottom-sheet";
import React from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SheetHostScope } from "./host-scope";

interface ContainerLayout {
  height: number;
  offset: { top: number; bottom: number; left: number; right: number };
}

interface SheetInternal {
  hostName: string;
  stack: string;
  containerLayoutState?: { value: ContainerLayout };
}

const ROOT = vi.hoisted(() => ({ hostName: "root-host", stack: "app-wide sheet stack" }));

// What a sheet reads to decide where it draws: the nearest provider's value, or the app root's.
vi.mock("@gorhom/bottom-sheet", async () => {
  const { createContext, useContext } = await import("react");
  const Internal = createContext<unknown>(ROOT);
  return {
    BottomSheetModalInternalProvider: Internal.Provider,
    useBottomSheetModalInternal: () => useContext(Internal),
    INITIAL_CONTAINER_LAYOUT: { height: 0, offset: { top: 0, bottom: 0, left: 0, right: 0 } },
  };
});
vi.mock("@gorhom/portal", () => ({
  PortalHost: ({ name }: { name: string }) => <div data-testid="portal-host" data-name={name} />,
}));
vi.mock("react-native-reanimated", async () => {
  const { useRef } = await import("react");
  return {
    useSharedValue: <T,>(initial: T) =>
      useRef({
        value: initial,
        set(next: T) {
          this.value = next;
        },
      }).current,
  };
});

let seen: SheetInternal;

/** Stands in for a sheet presented from inside the scope. */
function Sheet() {
  seen = useBottomSheetModalInternal() as unknown as SheetInternal;
  return <span>sheet opener</span>;
}

/** Lays the scope's host out `height` tall with its top `pageY` below the window's. */
function layOutHost(height: number, pageY: number | undefined) {
  const host = screen.getByTestId("portal-host").parentElement as unknown as Record<
    string,
    unknown
  >;
  host.measure = (
    callback: (x: number, y: number, w: number, h: number, pageX: number, pageY?: number) => void,
  ) => callback(0, 0, 320, height, 0, pageY);
  const handler = host.__reactLayoutHandler;
  if (typeof handler !== "function") throw new Error("The host has no layout handler");
  act(() => handler({ nativeEvent: { layout: { x: 0, y: 0, width: 320, height } } }));
}

beforeEach(() => {
  vi.stubGlobal("React", React);
  Object.defineProperty(document.documentElement, "clientHeight", {
    configurable: true,
    value: 800,
  });
  Object.defineProperty(document.documentElement, "clientWidth", {
    configurable: true,
    value: 400,
  });
  window.dispatchEvent(new Event("resize"));
});

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(document.documentElement, "clientHeight");
  Reflect.deleteProperty(document.documentElement, "clientWidth");
  vi.unstubAllGlobals();
});

describe("SheetHostScope", () => {
  it("draws the sheets presented inside it in its own host, on the app-wide stack", () => {
    render(
      <SheetHostScope>
        <Sheet />
      </SheetHostScope>,
    );

    const hostName = screen.getByTestId("portal-host").dataset.name;
    expect(hostName).toMatch(/^sheet-host-/);
    expect(seen.hostName).toBe(hostName);
    expect(seen.hostName).not.toBe(ROOT.hostName);
    expect(seen.stack).toBe(ROOT.stack);
    expect(screen.getByText("sheet opener")).toBeTruthy();
  });

  it("gives each scope a host of its own", () => {
    render(
      <>
        <SheetHostScope>one</SheetHostScope>
        <SheetHostScope>two</SheetHostScope>
      </>,
    );

    const [first, second] = screen.getAllByTestId("portal-host").map((host) => host.dataset.name);
    expect(first).not.toBe(second);
  });

  it("sizes its sheets to the scope: its height, and its distance from the window's edges", () => {
    render(
      <SheetHostScope>
        <Sheet />
      </SheetHostScope>,
    );
    expect(seen.containerLayoutState?.value).toEqual({
      height: 0,
      offset: { top: 0, bottom: 0, left: 0, right: 0 },
    });

    layOutHost(500, 120);

    // The window is 800 tall: 120 above the scope and 180 below it.
    expect(seen.containerLayoutState?.value).toEqual({
      height: 500,
      offset: { top: 120, bottom: 180, left: 0, right: 0 },
    });
  });

  it("never reports a negative gap below a scope that runs past the window", () => {
    render(
      <SheetHostScope>
        <Sheet />
      </SheetHostScope>,
    );

    layOutHost(700, 300);

    expect(seen.containerLayoutState?.value.offset).toEqual({
      top: 300,
      bottom: 0,
      left: 0,
      right: 0,
    });
  });

  it("treats a host whose page position is unknown as sitting at the top", () => {
    render(
      <SheetHostScope>
        <Sheet />
      </SheetHostScope>,
    );

    layOutHost(500, undefined);

    expect(seen.containerLayoutState?.value.offset).toMatchObject({ top: 0, bottom: 300 });
  });

  it("applies the caller's style to the scope", () => {
    const { container } = render(
      <SheetHostScope style={{ maxHeight: 640 }}>content</SheetHostScope>,
    );

    expect((container.firstElementChild as HTMLElement).style.maxHeight).toBe("640px");
  });
});
