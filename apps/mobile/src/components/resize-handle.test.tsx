// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ResizeHandle, type ResizeHandleProps } from "./resize-handle";

interface PanCallbacks {
  begin?: () => void;
  start?: () => void;
  update?: (event: { translationX: number; translationY: number }) => void;
  end?: () => void;
  finalize?: () => void;
  activeOffsetX?: number[];
  activeOffsetY?: number[];
  failOffsetX?: number[];
  failOffsetY?: number[];
}

const pan = vi.hoisted(() => ({ current: {} as PanCallbacks }));

vi.mock("react-native-gesture-handler", () => {
  function createPan() {
    const callbacks: PanCallbacks = {};
    const gesture = {
      callbacks,
      runOnJS: () => gesture,
      onBegin: (callback: PanCallbacks["begin"]) => ((callbacks.begin = callback), gesture),
      onStart: (callback: PanCallbacks["start"]) => ((callbacks.start = callback), gesture),
      onUpdate: (callback: PanCallbacks["update"]) => ((callbacks.update = callback), gesture),
      onEnd: (callback: PanCallbacks["end"]) => ((callbacks.end = callback), gesture),
      onFinalize: (callback: PanCallbacks["finalize"]) => (
        (callbacks.finalize = callback), gesture
      ),
      activeOffsetX: (offsets: number[]) => ((callbacks.activeOffsetX = offsets), gesture),
      activeOffsetY: (offsets: number[]) => ((callbacks.activeOffsetY = offsets), gesture),
      failOffsetX: (offsets: number[]) => ((callbacks.failOffsetX = offsets), gesture),
      failOffsetY: (offsets: number[]) => ((callbacks.failOffsetY = offsets), gesture),
    };
    return gesture;
  }
  return {
    Gesture: { Pan: createPan },
    GestureDetector: ({
      gesture,
      children,
    }: {
      gesture: { callbacks: PanCallbacks };
      children: React.ReactNode;
    }) => {
      pan.current = gesture.callbacks;
      return children;
    },
  };
});

function setFinePointer(matches: boolean) {
  vi.stubGlobal(
    "matchMedia",
    (media: string) =>
      ({ media, matches, addEventListener: vi.fn(), removeEventListener: vi.fn() }) as never,
  );
}

function pointer(type: string, init: { pointerId: number; clientX?: number; clientY?: number }) {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: init.clientX ?? 0,
    clientY: init.clientY ?? 0,
  });
  Object.defineProperty(event, "pointerId", { value: init.pointerId });
  return event;
}

function movePointer(
  type: string,
  init: { pointerId: number; clientX?: number; clientY?: number },
) {
  const event = pointer(type, init);
  act(() => {
    window.dispatchEvent(event);
  });
  return event;
}

function renderHandle(overrides: Partial<ResizeHandleProps> = {}) {
  const onPreviewResizeSplit = vi.fn();
  const onResizeSplit = vi.fn();
  const props: ResizeHandleProps = {
    testID: "handle",
    direction: "horizontal",
    groupId: "group-1",
    index: 0,
    sizes: [0.5, 0.5],
    containerSize: 1000,
    onPreviewResizeSplit,
    onResizeSplit,
    ...overrides,
  };
  const view = render(<ResizeHandle {...props} />);
  return {
    onPreviewResizeSplit,
    onResizeSplit,
    separator: screen.getByRole("separator"),
    rerender: (next: Partial<ResizeHandleProps>) =>
      view.rerender(<ResizeHandle {...props} {...next} />),
    unmount: view.unmount,
  };
}

beforeEach(() => {
  vi.stubGlobal("React", React);
  setFinePointer(true);
  document.body.style.cursor = "";
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("ResizeHandle with a mouse", () => {
  it("previews the split while the pointer moves and commits it on release", () => {
    const { separator, onPreviewResizeSplit, onResizeSplit } = renderHandle();
    document.body.style.cursor = "text";

    const down = pointer("pointerdown", { pointerId: 1, clientX: 400 });
    fireEvent(separator, down);
    expect(down.defaultPrevented).toBe(true);
    expect(document.body.style.cursor).toBe("col-resize");
    expect(screen.getByTestId("handle-highlight")).toBeTruthy();

    const move = movePointer("pointermove", { pointerId: 1, clientX: 500 });
    expect(move.defaultPrevented).toBe(true);
    expect(onPreviewResizeSplit).toHaveBeenLastCalledWith("group-1", [0.6, 0.4]);
    expect(onResizeSplit).not.toHaveBeenCalled();

    movePointer("pointerup", { pointerId: 1, clientX: 500 });
    expect(onResizeSplit).toHaveBeenCalledWith("group-1", [0.6, 0.4]);
    expect(document.body.style.cursor).toBe("text");
    expect(screen.queryByTestId("handle-highlight")).toBeNull();

    // The window listeners are gone: later movement resizes nothing.
    movePointer("pointermove", { pointerId: 1, clientX: 900 });
    expect(onPreviewResizeSplit).toHaveBeenCalledTimes(1);
  });

  it("measures a vertical split along the y axis", () => {
    const { separator, onPreviewResizeSplit } = renderHandle({
      direction: "vertical",
      containerSize: 500,
    });
    expect(separator.getAttribute("aria-orientation")).toBe("horizontal");

    fireEvent(separator, pointer("pointerdown", { pointerId: 1, clientX: 10, clientY: 200 }));
    expect(document.body.style.cursor).toBe("row-resize");
    movePointer("pointermove", { pointerId: 1, clientX: 400, clientY: 150 });
    expect(onPreviewResizeSplit).toHaveBeenLastCalledWith("group-1", [0.4, 0.6]);
    movePointer("pointercancel", { pointerId: 1 });
  });

  it("commits nothing for a click that never moved", () => {
    const { separator, onPreviewResizeSplit, onResizeSplit } = renderHandle();
    fireEvent(separator, pointer("pointerdown", { pointerId: 1, clientX: 400 }));
    movePointer("pointerup", { pointerId: 1, clientX: 400 });
    expect(onPreviewResizeSplit).not.toHaveBeenCalled();
    expect(onResizeSplit).not.toHaveBeenCalled();
  });

  it("ignores other pointers and a repeated press of the dragging pointer", () => {
    const { separator, onPreviewResizeSplit, onResizeSplit } = renderHandle();
    fireEvent(separator, pointer("pointerdown", { pointerId: 1, clientX: 400 }));
    const repeated = pointer("pointerdown", { pointerId: 1, clientX: 700 });
    fireEvent(separator, repeated);
    expect(repeated.defaultPrevented).toBe(false);

    movePointer("pointermove", { pointerId: 2, clientX: 900 });
    movePointer("pointerup", { pointerId: 2, clientX: 900 });
    expect(onPreviewResizeSplit).not.toHaveBeenCalled();
    expect(screen.getByTestId("handle-highlight")).toBeTruthy();

    // The drag still measures from the first press, not the repeated one.
    movePointer("pointermove", { pointerId: 1, clientX: 300 });
    expect(onPreviewResizeSplit).toHaveBeenLastCalledWith("group-1", [0.4, 0.6]);
    movePointer("pointerup", { pointerId: 1, clientX: 300 });
    expect(onResizeSplit).toHaveBeenCalledTimes(1);
  });

  it("does not start a drag before the container has been measured", () => {
    const { separator } = renderHandle({ containerSize: 0 });
    const down = pointer("pointerdown", { pointerId: 1, clientX: 400 });
    fireEvent(separator, down);
    expect(down.defaultPrevented).toBe(false);
    expect(document.body.style.cursor).toBe("");
    expect(screen.queryByTestId("handle-highlight")).toBeNull();
  });

  it("captures the pointer for the drag and releases it afterwards", () => {
    const { separator } = renderHandle();
    const captured = new Set<number>();
    Object.assign(separator, {
      setPointerCapture: vi.fn((id: number) => captured.add(id)),
      hasPointerCapture: vi.fn((id: number) => captured.has(id)),
      releasePointerCapture: vi.fn((id: number) => captured.delete(id)),
    });

    fireEvent(separator, pointer("pointerdown", { pointerId: 7, clientX: 400 }));
    expect(captured.has(7)).toBe(true);
    movePointer("pointerup", { pointerId: 7, clientX: 400 });
    expect(captured.has(7)).toBe(false);
  });

  it("undoes horizontal page scroll caused by dragging past the viewport edge", () => {
    const scrollTo = vi.fn();
    vi.stubGlobal("scrollTo", scrollTo);
    const { separator } = renderHandle();
    fireEvent(separator, pointer("pointerdown", { pointerId: 1, clientX: 400 }));
    expect(scrollTo).not.toHaveBeenCalled();

    vi.stubGlobal("scrollX", 24);
    vi.stubGlobal("scrollY", 80);
    movePointer("pointermove", { pointerId: 1, clientX: 2000 });
    expect(scrollTo).toHaveBeenCalledWith(0, 80);
    movePointer("pointerup", { pointerId: 1, clientX: 2000 });
  });

  it("highlights after the pointer has rested on it for a moment, not on a pass-over", () => {
    vi.useFakeTimers();
    const { separator } = renderHandle();

    fireEvent.pointerEnter(separator);
    act(() => {
      vi.advanceTimersByTime(149); // virtual time
    });
    expect(screen.queryByTestId("handle-highlight")).toBeNull();
    fireEvent.pointerLeave(separator);
    act(() => {
      vi.advanceTimersByTime(500); // virtual time
    });
    expect(screen.queryByTestId("handle-highlight")).toBeNull();

    fireEvent.pointerEnter(separator);
    act(() => {
      vi.advanceTimersByTime(150); // virtual time
    });
    expect(screen.getByTestId("handle-highlight")).toBeTruthy();
    fireEvent.pointerLeave(separator);
    expect(screen.queryByTestId("handle-highlight")).toBeNull();
  });

  it("centres the hit strip on the divider unless it is aligned to the end", () => {
    const centred = renderHandle();
    expect(centred.separator.style.left).toBe("-5px");
    expect(centred.separator.style.cursor).toBe("col-resize");
    centred.rerender({ hitAreaAlignment: "end" });
    expect(screen.getByRole("separator").style.left).toBe("0px");

    centred.rerender({ direction: "vertical" });
    expect(screen.getByRole("separator").style.top).toBe("-5px");
    expect(screen.getByRole("separator").style.cursor).toBe("row-resize");
    centred.rerender({ direction: "vertical", hitAreaAlignment: "end" });
    expect(screen.getByRole("separator").style.top).toBe("0px");
  });
});

describe("ResizeHandle with touch", () => {
  beforeEach(() => setFinePointer(false));

  it("resizes from a horizontal pan and only commits when the pan ends", () => {
    const { onPreviewResizeSplit, onResizeSplit, separator } = renderHandle();
    const grip = separator.firstElementChild as HTMLElement;
    expect(grip.style.opacity).toBe("0.12");

    act(() => pan.current.begin?.());
    expect(grip.style.opacity).toBe("0.3");
    act(() => pan.current.start?.());
    act(() => pan.current.update?.({ translationX: -200, translationY: 999 }));
    expect(onPreviewResizeSplit).toHaveBeenLastCalledWith("group-1", [0.3, 0.7]);
    expect(onResizeSplit).not.toHaveBeenCalled();

    act(() => pan.current.end?.());
    act(() => pan.current.finalize?.());
    expect(onResizeSplit).toHaveBeenCalledWith("group-1", [0.3, 0.7]);
    expect(grip.style.opacity).toBe("0.12");

    // A finished pan has no drag left to move.
    act(() => pan.current.update?.({ translationX: 300, translationY: 0 }));
    expect(onPreviewResizeSplit).toHaveBeenCalledTimes(1);
  });

  it("needs sideways intent to activate and gives way to vertical scrolling", () => {
    renderHandle();
    expect(pan.current.activeOffsetX).toEqual([-6, 6]);
    expect(pan.current.failOffsetY).toEqual([-12, 12]);
    expect(pan.current.activeOffsetY).toBeUndefined();
  });

  it("pans a vertical split along the y axis", () => {
    const { onPreviewResizeSplit, separator } = renderHandle({
      direction: "vertical",
      containerSize: 400,
    });
    expect(pan.current.activeOffsetY).toEqual([-6, 6]);
    expect(pan.current.failOffsetX).toEqual([-12, 12]);
    expect(separator.style.top).toBe("-12px");

    act(() => pan.current.start?.());
    act(() => pan.current.update?.({ translationX: 999, translationY: 40 }));
    expect(onPreviewResizeSplit).toHaveBeenLastCalledWith("group-1", [0.6, 0.4]);
  });

  it("ignores pan movement until the container has a size", () => {
    const { onPreviewResizeSplit } = renderHandle({ containerSize: 0 });
    act(() => pan.current.start?.());
    act(() => pan.current.update?.({ translationX: 50, translationY: 0 }));
    expect(onPreviewResizeSplit).not.toHaveBeenCalled();
  });

  it("keeps the thumb strip inside the pane when aligned to the end", () => {
    const view = renderHandle();
    expect(view.separator.style.left).toBe("-12px");
    view.rerender({ hitAreaAlignment: "end" });
    expect(screen.getByRole("separator").style.left).toBe("0px");
    view.rerender({ direction: "vertical", hitAreaAlignment: "end" });
    expect(screen.getByRole("separator").style.top).toBe("0px");
  });
});
