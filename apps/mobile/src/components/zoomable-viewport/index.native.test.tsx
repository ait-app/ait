// @vitest-environment jsdom
import type { ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LayoutChangeEvent, StyleProp, ViewStyle } from "react-native";
import { i18n } from "@/i18n/i18next";
import type { ZoomableViewportProps } from "./types";

type Handler = (event: Record<string, number>, success?: boolean) => void;
interface RecordedGesture {
  kind: "pan" | "pinch" | "tap";
  taps?: number;
  handlers: Record<string, Handler>;
}

const native = vi.hoisted(() => ({
  gestures: [] as RecordedGesture[],
  onLayout: undefined as ((event: LayoutChangeEvent) => void) | undefined,
}));

vi.mock("react-native", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-native")>();
  return {
    ...actual,
    // A View that exposes the resolved style, and lets the test deliver the layout jsdom lacks.
    View: (props: {
      children?: ReactNode;
      onLayout?: (event: LayoutChangeEvent) => void;
      style?: StyleProp<ViewStyle>;
      testID?: string;
      accessibilityLabel?: string;
    }) => {
      if (props.onLayout) native.onLayout = props.onLayout;
      return (
        <div
          aria-label={props.accessibilityLabel}
          data-style={JSON.stringify(actual.StyleSheet.flatten(props.style) ?? {})}
          data-testid={props.testID}
        >
          {props.children}
        </div>
      );
    },
  };
});
vi.mock("react-native-gesture-handler", () => {
  function gesture(kind: RecordedGesture["kind"]) {
    const record: RecordedGesture = { kind, handlers: {} };
    native.gestures.push(record);
    const builder: Record<string, (value: unknown) => unknown> = new Proxy(
      {},
      {
        get: (_target, name: string) => (value: unknown) => {
          if (typeof value === "function") record.handlers[name] = value as Handler;
          if (name === "numberOfTaps") record.taps = value as number;
          return builder;
        },
      },
    );
    return builder;
  }
  return {
    Gesture: {
      Pan: () => gesture("pan"),
      Pinch: () => gesture("pinch"),
      Tap: () => gesture("tap"),
      Exclusive: (...gestures: unknown[]) => gestures,
      Simultaneous: (...gestures: unknown[]) => gestures,
    },
    GestureDetector: ({ children }: { children: ReactNode }) => children,
  };
});
vi.mock("react-native-reanimated", async () => {
  const React = await import("react");
  const { View } = await import("react-native");
  return {
    default: { View },
    runOnJS: <T,>(callback: T) => callback,
    useAnimatedStyle: (style: () => object) => style(),
    // A shared value that re-renders on write, so the animated style can be read back.
    useSharedValue: <T,>(initial: T) => {
      const [, rerender] = React.useReducer((count: number) => count + 1, 0);
      const ref = React.useRef<{ value: T } | null>(null);
      if (!ref.current) {
        let current = initial;
        ref.current = {
          get value() {
            return current;
          },
          set value(next: T) {
            current = next;
            rerender();
          },
        };
      }
      return ref.current;
    },
  };
});

// A bare `./index` import resolves to the web build under Vitest; this loads the native one.
const { ZoomableViewport } = await vi.importActual<typeof import("./index")>("./index.tsx");

beforeEach(async () => {
  await i18n.changeLanguage("en");
});
afterEach(() => {
  cleanup();
  native.gestures.length = 0;
  native.onLayout = undefined;
});

function mount(props: Partial<ZoomableViewportProps> = {}) {
  return render(
    <ZoomableViewport
      accessibilityLabel="Diagram"
      contentSize={{ width: 300, height: 100 }}
      testID="vp"
      {...props}
    >
      <span>content</span>
    </ZoomableViewport>,
  );
}

function layout(width: number, height: number) {
  act(() => native.onLayout?.({ nativeEvent: { layout: { width, height } } } as LayoutChangeEvent));
}

/** The gesture as the last render configured it. */
function gesture(kind: RecordedGesture["kind"], taps?: number): Record<string, Handler> {
  const found = native.gestures.findLast((entry) => entry.kind === kind && entry.taps === taps);
  if (!found) throw new Error(`no ${kind} gesture`);
  return new Proxy(found.handlers, {
    get:
      (handlers, name: string): Handler =>
      (event, success) =>
        act(() => handlers[name](event, success)),
  });
}

function styleOf(element: Element | null | undefined): Record<string, unknown> {
  return JSON.parse(element?.getAttribute("data-style") ?? "{}") as Record<string, unknown>;
}
function frame() {
  return screen.getByTestId("vp-canvas").firstElementChild;
}
/** What the user sees: the fitted frame's offset and the content's scale. */
function view() {
  const [x, y] = styleOf(frame()).transform as [{ translateX: number }, { translateY: number }];
  const [scale] = styleOf(frame()?.firstElementChild).transform as [{ scale: number }];
  return { x: x.translateX, y: y.translateY, scale: scale.scale };
}
function button(label: string) {
  return screen.getByLabelText(label);
}

describe("native zoomable viewport", () => {
  it("draws nothing until it knows its size, then fits the content", () => {
    mount();
    expect(frame()).toBeNull();
    fireEvent.click(button("Zoom in"));
    expect(frame()).toBeNull();

    // A zero layout (a collapsed parent) is not a size.
    layout(0, 0);
    expect(frame()).toBeNull();

    layout(600, 400);
    expect(styleOf(frame())).toMatchObject({ width: 600, height: 200 });
    expect(view()).toEqual({ x: 0, y: 0, scale: 1 });
    expect(screen.getByLabelText("Diagram").textContent).toBe("content");
  });

  it("zooms from the toolbar within the scale limits", () => {
    mount({ minScale: 1 });
    layout(600, 400);
    expect(button("Zoom out").getAttribute("aria-disabled")).toBe("true");
    expect(button("Reset view").getAttribute("aria-disabled")).toBe("true");

    fireEvent.click(button("Zoom in"));
    expect(view()).toEqual({ x: 0, y: 0, scale: 1.25 });
    fireEvent.click(button("Zoom out"));
    expect(view().scale).toBe(1);

    for (let step = 0; step < 12; step++) fireEvent.click(button("Zoom in"));
    expect(view().scale).toBe(8);
    expect(button("Zoom in").getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(button("Reset view"));
    expect(view()).toEqual({ x: 0, y: 0, scale: 1 });
  });

  it("pans zoomed content only as far as its overflow", () => {
    mount({ minScale: 1 });
    layout(600, 400);

    // At the fitted scale there is nothing to pan.
    gesture("pan").onBegin({});
    gesture("pan").onUpdate({ translationX: 50, translationY: 30 });
    expect(view()).toEqual({ x: 0, y: 0, scale: 1 });

    fireEvent.click(button("Zoom in"));
    gesture("pan").onBegin({});
    gesture("pan").onUpdate({ translationX: 50, translationY: 30 });
    // 750px of content in 600px: 75px either way. Vertically it still fits.
    expect(view()).toEqual({ x: 50, y: 0, scale: 1.25 });
    gesture("pan").onUpdate({ translationX: -500, translationY: 0 });
    expect(view()).toEqual({ x: -75, y: 0, scale: 1.25 });
  });

  it("pinches around the point between the fingers", () => {
    mount();
    layout(600, 400);
    const pinch = () => gesture("pinch");
    pinch().onTouchesDown({ numberOfTouches: 2 });
    pinch().onBegin({ numberOfPointers: 2 });
    pinch().onUpdate({ scale: 2, focalX: 300, focalY: 200, numberOfPointers: 2 });
    expect(view()).toEqual({ x: 0, y: 0, scale: 2 });

    // The fingers drift right while pinched: the content follows them.
    pinch().onUpdate({ scale: 2, focalX: 350, focalY: 200, numberOfPointers: 2 });
    expect(view()).toEqual({ x: 50, y: 0, scale: 2 });

    // Android reports one more update after a finger lifts, centred on the finger that stays.
    pinch().onTouchesUp({ numberOfTouches: 1 });
    pinch().onUpdate({ scale: 3, focalX: 10, focalY: 10, numberOfPointers: 1 });
    expect(view()).toEqual({ x: 50, y: 0, scale: 2 });

    // The toolbar learns the new scale when the gesture ends.
    expect(button("Reset view").getAttribute("aria-disabled")).toBe("true");
    pinch().onFinalize({});
    expect(button("Reset view").getAttribute("aria-disabled")).toBeNull();
  });

  it("keeps a pinch inside the scale limits", () => {
    mount({ minScale: 1 });
    layout(600, 400);
    const pinch = () => gesture("pinch");
    pinch().onBegin({ numberOfPointers: 2 });
    pinch().onUpdate({ scale: 100, focalX: 300, focalY: 200, numberOfPointers: 2 });
    expect(view().scale).toBe(8);
    pinch().onUpdate({ scale: 0.01, focalX: 300, focalY: 200, numberOfPointers: 2 });
    expect(view()).toEqual({ x: 0, y: 0, scale: 1 });
  });

  it("resets on a completed double tap", () => {
    mount();
    layout(600, 400);
    fireEvent.click(button("Zoom in"));
    gesture("tap", 2).onEnd({}, false);
    expect(view().scale).toBe(1.25);
    gesture("tap", 2).onEnd({}, true);
    expect(view()).toEqual({ x: 0, y: 0, scale: 1 });
  });

  it("reports a tap beside the content, not one on it or one that was cancelled", () => {
    const onPressOutsideContent = vi.fn();
    mount({ onPressOutsideContent });
    gesture("tap", 1).onEnd({ x: 300, y: 20 }, true);
    expect(onPressOutsideContent).not.toHaveBeenCalled();

    layout(600, 400);
    // The fitted content is the 600x200 band in the middle of the 600x400 canvas.
    gesture("tap", 1).onEnd({ x: 300, y: 200 }, true);
    gesture("tap", 1).onEnd({ x: 300, y: 20 }, false);
    expect(onPressOutsideContent).not.toHaveBeenCalled();
    gesture("tap", 1).onEnd({ x: 300, y: 20 }, true);
    expect(onPressOutsideContent).toHaveBeenCalledTimes(1);
  });

  it("returns to the fitted view when the content changes size", () => {
    const rendered = mount();
    layout(600, 400);
    fireEvent.click(button("Zoom in"));
    rendered.rerender(
      <ZoomableViewport
        accessibilityLabel="Diagram"
        contentSize={{ width: 100, height: 100 }}
        testID="vp"
      >
        <span>content</span>
      </ZoomableViewport>,
    );
    expect(view()).toEqual({ x: 0, y: 0, scale: 1 });
    expect(styleOf(frame())).toMatchObject({ width: 400, height: 400 });
  });
});
