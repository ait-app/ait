/** @vitest-environment jsdom */
import React, { useRef } from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import type {
  FlatList,
  LayoutChangeEvent,
  NativeScrollEvent,
  NativeSyntheticEvent,
} from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OverlayFlatListScrollbar } from "./use-overlay-flat-list-scrollbar";
import { useOverlayFlatListScrollbar } from "./use-overlay-flat-list-scrollbar.web";

const scrollToOffset = vi.fn();
let scrollbar: OverlayFlatListScrollbar;

function List({ enabled, mounted = true }: { enabled: boolean; mounted?: boolean }) {
  const listRef = useRef<FlatList<string> | null>(
    mounted ? ({ scrollToOffset } as unknown as FlatList<string>) : null,
  );
  scrollbar = useOverlayFlatListScrollbar(listRef, { enabled });
  return <>{scrollbar.overlay}</>;
}

function layout(height: number) {
  act(() =>
    scrollbar.onLayout({
      nativeEvent: { layout: { x: 0, y: 0, width: 320, height } },
    } as LayoutChangeEvent),
  );
}

function scrolled(offset: number, viewport: number, content: number) {
  act(() =>
    scrollbar.onScroll({
      nativeEvent: {
        contentOffset: { x: 0, y: offset },
        layoutMeasurement: { width: 320, height: viewport },
        contentSize: { width: 320, height: content },
      },
    } as NativeSyntheticEvent<NativeScrollEvent>),
  );
}

function grab(): HTMLElement {
  return screen.getByTestId("workspace-overlay-scrollbar-grab");
}

/** jsdom has no PointerEvent; React and the window listeners only read the type and position. */
function pointer(target: EventTarget, type: string, clientY: number) {
  act(() => {
    target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientY }));
  });
}

beforeEach(() => {
  vi.stubGlobal("React", React);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("useOverlayFlatListScrollbar on web", () => {
  it("draws no scrollbar while it is turned off", () => {
    render(<List enabled={false} />);
    layout(200);
    act(() => scrollbar.onContentSizeChange(320, 1_000));

    expect(scrollbar.enabled).toBe(false);
    expect(scrollbar.overlay).toBeNull();
    expect(screen.queryByTestId("workspace-overlay-scrollbar")).toBeNull();
  });

  it("draws no scrollbar until the content is taller than the list", () => {
    render(<List enabled />);
    expect(screen.queryByTestId("workspace-overlay-scrollbar")).toBeNull();

    layout(200);
    act(() => scrollbar.onContentSizeChange(320, 200));
    expect(screen.queryByTestId("workspace-overlay-scrollbar")).toBeNull();

    act(() => scrollbar.onContentSizeChange(320, 1_000));
    expect(screen.getByTestId("workspace-overlay-scrollbar")).toBeTruthy();
  });

  it("sizes the thumb to the visible share and moves it with the scroll position", () => {
    render(<List enabled />);
    layout(200);
    act(() => scrollbar.onContentSizeChange(320, 1_000));

    // A fifth of the content is visible, so the thumb is a fifth of the track.
    expect(grab().style.height).toBe("40px");
    expect(grab().style.transform).toBe("translateY(0px)");

    scrolled(400, 200, 1_000);
    expect(grab().style.transform).toBe("translateY(80px)");

    scrolled(800, 200, 1_000);
    expect(grab().style.transform).toBe("translateY(160px)");
  });

  it("ignores the negative offsets of an overscroll bounce", () => {
    render(<List enabled />);

    scrolled(-30, 200, 1_000);

    expect(grab().style.transform).toBe("translateY(0px)");
  });

  it("scrolls the list as the thumb is dragged, and stops when the pointer is released", () => {
    render(<List enabled />);
    scrolled(400, 200, 1_000);

    pointer(grab(), "pointerdown", 100);
    expect(grab().style.cursor).toBe("grabbing");
    // The thumb travels 160 for 800 of content, so each pixel dragged scrolls five.
    pointer(window, "pointermove", 140);
    expect(scrollToOffset).toHaveBeenLastCalledWith({ offset: 600, animated: false });
    pointer(window, "pointermove", 60);
    expect(scrollToOffset).toHaveBeenLastCalledWith({ offset: 200, animated: false });
    pointer(window, "pointermove", 900);
    expect(scrollToOffset).toHaveBeenLastCalledWith({ offset: 800, animated: false });

    pointer(window, "pointerup", 900);
    expect(grab().style.cursor).toBe("grab");
    scrollToOffset.mockClear();
    pointer(window, "pointermove", 10);
    expect(scrollToOffset).not.toHaveBeenCalled();
  });

  it("stops a drag that the browser cancels", () => {
    render(<List enabled />);
    scrolled(400, 200, 1_000);

    pointer(grab(), "pointerdown", 100);
    pointer(window, "pointercancel", 100);
    pointer(window, "pointermove", 140);

    expect(scrollToOffset).not.toHaveBeenCalled();
  });

  it("does nothing on drag while the list is not mounted", () => {
    render(<List enabled mounted={false} />);
    scrolled(400, 200, 1_000);

    pointer(grab(), "pointerdown", 100);
    pointer(window, "pointermove", 140);

    expect(scrollToOffset).not.toHaveBeenCalled();
    expect(grab().style.cursor).toBe("grabbing");
  });
});

describe("useOverlayFlatListScrollbar off the web", () => {
  it("leaves scrolling to the platform's own scrollbar, even when asked to draw one", async () => {
    const native = await vi.importActual<typeof import("./use-overlay-flat-list-scrollbar")>(
      "./use-overlay-flat-list-scrollbar.tsx",
    );

    const result = native.useOverlayFlatListScrollbar<string>({ current: null }, { enabled: true });
    result.onContentSizeChange(320, 1_000);

    expect(result.enabled).toBe(false);
    expect(result.overlay).toBeNull();
  });
});
