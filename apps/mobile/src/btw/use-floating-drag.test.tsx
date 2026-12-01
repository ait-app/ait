/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import type {
  PanResponderCallbacks,
  PanResponderGestureState,
  GestureResponderEvent,
  PointerEvent as RNPointerEvent,
} from "react-native";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BtwDragBounds, BtwFloatingFrame } from "./floating-drag";
import { useBtwDrag, type BtwDragInput } from "./use-floating-drag";

const mocks = vi.hoisted(() => ({
  isWeb: true,
  responder: null as PanResponderCallbacks | null,
}));

vi.mock("@/constants/platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/constants/platform")>()),
  get isWeb() {
    return mocks.isWeb;
  },
}));

// Capture the responder configuration so a test can play a native touch gesture through it.
vi.mock("react-native", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-native")>();
  return {
    ...actual,
    PanResponder: {
      create: (config: PanResponderCallbacks) => {
        mocks.responder = config;
        return { panHandlers: { onResponderMove: vi.fn() } };
      },
    },
  };
});

const FRAME: BtwFloatingFrame = { left: 100, bottom: 200, width: 300, height: 400 };
const BOUNDS: BtwDragBounds = { minLeft: 10, maxLeft: 600, minTop: 20, maxTop: 300 };
const LAYOUT_HEIGHT = 800;
// The frame alone sits at top = 800 - 200 - 400.
const FRAME_TOP = 200;

function input(overrides: Partial<BtwDragInput> = {}): BtwDragInput {
  return { frame: FRAME, dragBounds: BOUNDS, layoutHeight: LAYOUT_HEIGHT, ...overrides };
}

function pointerDown(x: number, y: number): RNPointerEvent {
  return { nativeEvent: { clientX: x, clientY: y } } as unknown as RNPointerEvent;
}

function pointer(type: string, x = 0, y = 0): MouseEvent {
  return new MouseEvent(type, { clientX: x, clientY: y, cancelable: true });
}

function gesture(dx: number, dy: number): PanResponderGestureState {
  return { dx, dy } as PanResponderGestureState;
}

const touch = {} as GestureResponderEvent;

afterEach(() => {
  cleanup();
  mocks.isWeb = true;
  mocks.responder = null;
});

describe("useBtwDrag on the web", () => {
  it("draws the composer frame until the user drags the header", () => {
    const { result } = renderHook(() => useBtwDrag(input()));

    expect(result.current.frame).toEqual(FRAME);
    expect(result.current.dragging).toBe(false);
    expect(result.current.headerProps.style).toMatchObject({ cursor: "grab", touchAction: "none" });
  });

  it("treats tiny pointer movement as a click and larger movement as a clamped drag", () => {
    const { result } = renderHook(() => useBtwDrag(input()));

    act(() => result.current.headerProps.onPointerDown?.(pointerDown(50, 50)));
    act(() => {
      window.dispatchEvent(pointer("pointermove", 52, 51));
    });
    expect(result.current.dragging).toBe(false);
    expect(result.current.frame).toEqual(FRAME);

    const move = pointer("pointermove", 90, 70);
    act(() => {
      window.dispatchEvent(move);
    });
    expect(move.defaultPrevented).toBe(true);
    expect(result.current.dragging).toBe(true);
    expect(result.current.headerProps.style).toMatchObject({ cursor: "grabbing" });
    expect(result.current.frame).toEqual({
      ...FRAME,
      left: 140,
      bottom: LAYOUT_HEIGHT - (FRAME_TOP + 20) - FRAME.height,
    });

    act(() => {
      window.dispatchEvent(pointer("pointermove", 5000, -5000));
    });
    expect(result.current.frame).toEqual({
      ...FRAME,
      left: BOUNDS.maxLeft,
      bottom: LAYOUT_HEIGHT - BOUNDS.minTop - FRAME.height,
    });

    act(() => {
      window.dispatchEvent(pointer("pointerup"));
    });
    expect(result.current.dragging).toBe(false);

    act(() => {
      window.dispatchEvent(pointer("pointermove", 0, 0));
    });
    expect(result.current.frame?.left).toBe(BOUNDS.maxLeft);
  });

  it("starts the next drag from where the window was left and ends on pointer cancel", () => {
    const { result } = renderHook(() => useBtwDrag(input()));

    act(() => result.current.headerProps.onPointerDown?.(pointerDown(0, 0)));
    act(() => {
      window.dispatchEvent(pointer("pointermove", 50, 0));
      window.dispatchEvent(pointer("pointerup"));
    });
    expect(result.current.frame?.left).toBe(150);

    act(() => result.current.headerProps.onPointerDown?.(pointerDown(0, 0)));
    act(() => {
      window.dispatchEvent(pointer("pointermove", 10, 0));
    });
    expect(result.current.frame?.left).toBe(160);
    act(() => {
      window.dispatchEvent(pointer("pointercancel"));
    });
    expect(result.current.dragging).toBe(false);
  });

  it("reads raw DOM pointer events and ignores ones without coordinates", () => {
    const { result } = renderHook(() => useBtwDrag(input()));
    const raw = { pageX: 0, pageY: 0 } as unknown as RNPointerEvent;

    act(() => result.current.headerProps.onPointerDown?.(raw));
    act(() => {
      window.dispatchEvent(pointer("pointermove", 0, 30));
    });
    expect(result.current.frame?.bottom).toBe(LAYOUT_HEIGHT - (FRAME_TOP + 30) - FRAME.height);
    act(() => {
      window.dispatchEvent(pointer("pointerup"));
    });

    const before = result.current.frame;
    act(() => result.current.headerProps.onPointerDown?.({} as unknown as RNPointerEvent));
    act(() => {
      window.dispatchEvent(pointer("pointermove", 100, 100));
    });
    expect(result.current.frame).toEqual(before);
  });

  it("does not start a drag before the window has a frame and drag bounds", () => {
    const { result, rerender } = renderHook((props: BtwDragInput) => useBtwDrag(props), {
      initialProps: input({ frame: null }),
    });

    act(() => result.current.headerProps.onPointerDown?.(pointerDown(0, 0)));
    act(() => {
      window.dispatchEvent(pointer("pointermove", 100, 100));
    });
    expect(result.current.frame).toBeNull();
    expect(result.current.dragging).toBe(false);

    rerender(input({ dragBounds: null }));
    act(() => result.current.headerProps.onPointerDown?.(pointerDown(0, 0)));
    act(() => {
      window.dispatchEvent(pointer("pointermove", 100, 100));
    });
    expect(result.current.frame).toEqual(FRAME);
  });

  it("stops following the pointer when the drag bounds disappear mid-drag", () => {
    const { result, rerender } = renderHook((props: BtwDragInput) => useBtwDrag(props), {
      initialProps: input(),
    });

    act(() => result.current.headerProps.onPointerDown?.(pointerDown(0, 0)));
    rerender(input({ dragBounds: null }));
    act(() => {
      window.dispatchEvent(pointer("pointermove", 100, 100));
    });

    expect(result.current.dragging).toBe(false);
    expect(result.current.frame).toEqual(FRAME);
    act(() => {
      window.dispatchEvent(pointer("pointerup"));
    });
  });

  it("re-clamps the stored position against the resting bounds", () => {
    const { result, rerender } = renderHook((props: BtwDragInput) => useBtwDrag(props), {
      initialProps: input(),
    });
    act(() => result.current.headerProps.onPointerDown?.(pointerDown(0, 0)));
    act(() => {
      window.dispatchEvent(pointer("pointermove", 400, 0));
      window.dispatchEvent(pointer("pointerup"));
    });
    expect(result.current.frame?.left).toBe(500);

    rerender(input({ restingDragBounds: { ...BOUNDS, maxLeft: 250 } }));

    expect(result.current.frame?.left).toBe(250);
  });
});

describe("useBtwDrag on native", () => {
  it("claims the touch only once it moves past the drag threshold", () => {
    mocks.isWeb = false;
    const { result } = renderHook(() => useBtwDrag(input()));
    const responder = mocks.responder!;

    expect(result.current.headerProps).toHaveProperty("onResponderMove");
    expect(responder.onStartShouldSetPanResponder?.(touch, gesture(0, 0))).toBe(false);
    expect(responder.onMoveShouldSetPanResponder?.(touch, gesture(2, 3))).toBe(false);
    expect(responder.onMoveShouldSetPanResponder?.(touch, gesture(4, 0))).toBe(true);
    expect(responder.onMoveShouldSetPanResponderCapture?.(touch, gesture(0, -4))).toBe(true);
    expect(responder.onPanResponderTerminationRequest?.(touch, gesture(0, 0))).toBe(false);
  });

  it("moves the window by the gesture delta and resets when released or terminated", () => {
    mocks.isWeb = false;
    const { result } = renderHook(() => useBtwDrag(input()));
    const responder = mocks.responder!;

    act(() => responder.onPanResponderGrant?.(touch, gesture(0, 0)));
    act(() => responder.onPanResponderMove?.(touch, gesture(-30, 40)));
    expect(result.current.dragging).toBe(true);
    expect(result.current.frame).toEqual({
      ...FRAME,
      left: 70,
      bottom: LAYOUT_HEIGHT - (FRAME_TOP + 40) - FRAME.height,
    });

    act(() => responder.onPanResponderRelease?.(touch, gesture(0, 0)));
    expect(result.current.dragging).toBe(false);
    act(() => responder.onPanResponderMove?.(touch, gesture(100, 0)));
    expect(result.current.frame?.left).toBe(70);

    act(() => responder.onPanResponderGrant?.(touch, gesture(0, 0)));
    act(() => responder.onPanResponderMove?.(touch, gesture(10, 0)));
    expect(result.current.frame?.left).toBe(80);
    act(() => responder.onPanResponderTerminate?.(touch, gesture(0, 0)));
    expect(result.current.dragging).toBe(false);
  });

  it("ignores a grant before the window has a frame", () => {
    mocks.isWeb = false;
    const { result } = renderHook(() => useBtwDrag(input({ frame: null })));
    const responder = mocks.responder!;

    act(() => responder.onPanResponderGrant?.(touch, gesture(0, 0)));
    act(() => responder.onPanResponderMove?.(touch, gesture(50, 50)));

    expect(result.current.dragging).toBe(false);
    expect(result.current.frame).toBeNull();
  });
});
