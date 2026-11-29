/** @vitest-environment jsdom */
import React from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GestureType } from "react-native-gesture-handler";
import { SidebarResizeHandle } from "./sidebar-resize-handle";

const pointer = vi.hoisted(() => ({ fine: true, gestures: [] as unknown[] }));

vi.mock("@/hooks/use-fine-pointer", () => ({ useHasFinePointer: () => pointer.fine }));
vi.mock("react-native-gesture-handler", () => ({
  GestureDetector: ({ gesture, children }: { gesture: unknown; children: React.ReactNode }) => {
    pointer.gestures.push(gesture);
    return <>{children}</>;
  },
}));

const gesture = { name: "resize-pan" } as unknown as GestureType;

// React Native Web listens for the native enter/leave events, which do not bubble.
function hover(element: HTMLElement, entering: boolean) {
  const kind = typeof window.PointerEvent === "function" ? "pointer" : "mouse";
  const event = new MouseEvent(`${kind}${entering ? "enter" : "leave"}`);
  Object.assign(event, { pointerType: "mouse" });
  act(() => {
    element.dispatchEvent(event);
  });
}

function advance(ms: number) {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  pointer.fine = true;
  pointer.gestures.length = 0;
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("sidebar resize handle with a fine pointer", () => {
  it("straddles the sidebar edge with a hairline-wide resize strip bound to the gesture", () => {
    render(<SidebarResizeHandle edge="right" gesture={gesture} pressed={false} testID="resize" />);
    const handle = screen.getByTestId("resize");
    expect(handle.style.width).toBe("10px");
    expect(handle.style.right).toBe("-5px");
    expect(handle.style.left).toBe("");
    expect(handle.style.cursor).toBe("col-resize");
    expect(pointer.gestures).toEqual([gesture]);
    expect(screen.queryByTestId("resize-grip")).toBeNull();
  });

  it("anchors to the left edge for a right-hand sidebar", () => {
    render(<SidebarResizeHandle edge="left" gesture={gesture} pressed={false} testID="resize" />);
    const handle = screen.getByTestId("resize");
    expect(handle.style.left).toBe("-5px");
    expect(handle.style.right).toBe("");
  });

  it("highlights only after the pointer rests on it, and clears on leaving", () => {
    render(<SidebarResizeHandle edge="right" gesture={gesture} pressed={false} testID="resize" />);
    const handle = screen.getByTestId("resize");

    hover(handle, true);
    advance(99);
    expect(screen.queryByTestId("resize-highlight")).toBeNull();
    advance(1);
    expect(screen.getByTestId("resize-highlight")).toBeTruthy();

    hover(handle, false);
    expect(screen.queryByTestId("resize-highlight")).toBeNull();
  });

  it("does not highlight when the pointer only passes over it", () => {
    render(<SidebarResizeHandle edge="right" gesture={gesture} pressed={false} testID="resize" />);
    const handle = screen.getByTestId("resize");
    hover(handle, true);
    advance(50);
    hover(handle, false);
    advance(500);
    expect(screen.queryByTestId("resize-highlight")).toBeNull();
  });
});

describe("sidebar resize handle on touch", () => {
  beforeEach(() => {
    pointer.fine = false;
  });

  it("is a thumb-sized separator inside the sidebar with a hidden grip", () => {
    render(<SidebarResizeHandle edge="right" gesture={gesture} pressed={false} testID="resize" />);
    const target = screen.getByTestId("resize");
    expect(target.getAttribute("role")).toBe("separator");
    expect(target.getAttribute("aria-orientation")).toBe("vertical");
    expect(target.style.width).toBe("24px");
    expect(target.style.height).toBe("88px");
    const layer = target.parentElement as HTMLElement;
    expect(layer.style.right).toBe("0px");
    expect(layer.style.width).toBe("24px");
    expect(pointer.gestures).toEqual([gesture]);

    const grip = screen.getByTestId("resize-grip");
    expect(grip.style.opacity).toBe("0");
    expect(grip.style.alignSelf).toBe("flex-end");
  });

  it("shows the grip while pressed and hugs the left edge for a right-hand sidebar", () => {
    render(<SidebarResizeHandle edge="left" gesture={gesture} pressed testID="resize" />);
    const grip = screen.getByTestId("resize-grip");
    expect(grip.style.opacity).toBe("0.3");
    expect(grip.style.alignSelf).toBe("flex-start");
    expect((screen.getByTestId("resize").parentElement as HTMLElement).style.left).toBe("0px");
  });
});
