/** @vitest-environment jsdom */
import React, { useRef, type ReactNode } from "react";
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HorizontalScrollProvider, useHorizontalScrollOptional } from "./horizontal-scroll-context";

// A shared value is a box that keeps its identity for the life of the component.
vi.mock("react-native-reanimated", () => ({
  useSharedValue: <T,>(initial: T) => useRef({ value: initial }).current,
}));

function wrapper({ children }: { children: ReactNode }) {
  return <HorizontalScrollProvider>{children}</HorizontalScrollProvider>;
}

function renderScroll() {
  const { result, rerender } = renderHook(() => useHorizontalScrollOptional(), { wrapper });
  const scroll = result.current;
  if (!scroll) throw new Error("The provider gave no context value");
  return { scroll, result, rerender };
}

afterEach(() => cleanup());

describe("HorizontalScrollProvider", () => {
  it("has no context outside the provider", () => {
    expect(renderHook(() => useHorizontalScrollOptional()).result.current).toBeNull();
  });

  it("reports whether any registered scroll view is away from its leading edge", () => {
    const { scroll } = renderScroll();
    expect(scroll.isAnyScrolledRight.value).toBe(false);

    scroll.registerScrollOffset("tabs", 0);
    scroll.registerScrollOffset("code", 40);
    expect(scroll.isAnyScrolledRight.value).toBe(true);

    scroll.registerScrollOffset("code", 0);
    expect(scroll.isAnyScrolledRight.value).toBe(false);
  });

  it("treats sub-pixel offsets as resting at the edge", () => {
    const { scroll } = renderScroll();

    scroll.registerScrollOffset("tabs", 1);
    expect(scroll.isAnyScrolledRight.value).toBe(false);

    scroll.registerScrollOffset("tabs", 1.5);
    expect(scroll.isAnyScrolledRight.value).toBe(true);
  });

  it("forgets a scroll view once it unregisters", () => {
    const { scroll } = renderScroll();
    scroll.registerScrollOffset("tabs", 120);
    scroll.registerScrollOffset("code", 30);

    scroll.unregisterScrollOffset("tabs");
    expect(scroll.isAnyScrolledRight.value).toBe(true);

    scroll.unregisterScrollOffset("code");
    expect(scroll.isAnyScrolledRight.value).toBe(false);
  });

  it("remembers for the whole gesture whether it began away from the edge", () => {
    const { scroll } = renderScroll();
    expect(scroll.activeGestureStartedScrolled.value).toBe(false);

    scroll.beginHorizontalGesture(64);
    expect(scroll.activeGestureStartedScrolled.value).toBe(true);
    // Scrolling back to the edge mid-gesture does not clear it; only the gesture's end does.
    scroll.registerScrollOffset("tabs", 0);
    expect(scroll.activeGestureStartedScrolled.value).toBe(true);

    scroll.endHorizontalGesture();
    expect(scroll.activeGestureStartedScrolled.value).toBe(false);
  });

  it("does not count a gesture that began at the leading edge", () => {
    const { scroll } = renderScroll();

    scroll.beginHorizontalGesture(1);

    expect(scroll.activeGestureStartedScrolled.value).toBe(false);
  });

  it("keeps one context value across renders, so consumers do not re-render", () => {
    const { scroll, result, rerender } = renderScroll();
    scroll.registerScrollOffset("tabs", 10);

    rerender();

    expect(result.current).toBe(scroll);
    expect(result.current?.isAnyScrolledRight.value).toBe(true);
  });
});
