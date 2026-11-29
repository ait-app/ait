/** @vitest-environment jsdom */
import React, { createRef } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Text, type View } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PressHighlight } from "./press-highlight.native";
import type { PressHighlightProps } from "./press-highlight.types";

interface TapGesture {
  enabledValue: boolean;
  maxDistanceValue: number | null;
  cancelsOutside: boolean;
  begin: () => void;
  finalize: () => void;
}

const gestures = vi.hoisted(() => ({
  /** The tap gesture handed to the detector on the latest render, or null without a detector. */
  attached: null as unknown,
}));

// A tap gesture that records how it was configured and lets a test begin and end the touch.
vi.mock("react-native-gesture-handler", () => ({
  Gesture: {
    Tap: () => {
      const gesture = {
        enabledValue: true,
        maxDistanceValue: null as number | null,
        cancelsOutside: false,
        begin: () => {},
        finalize: () => {},
        enabled(value: boolean) {
          gesture.enabledValue = value;
          return gesture;
        },
        maxDistance(value: number) {
          gesture.maxDistanceValue = value;
          return gesture;
        },
        shouldCancelWhenOutside(value: boolean) {
          gesture.cancelsOutside = value;
          return gesture;
        },
        onBegin(callback: () => void) {
          gesture.begin = callback;
          return gesture;
        },
        onFinalize(callback: () => void) {
          gesture.finalize = callback;
          return gesture;
        },
      };
      return gesture;
    },
  },
  GestureDetector: ({ gesture, children }: { gesture: unknown; children: React.ReactNode }) => {
    gestures.attached = gesture;
    return children;
  },
}));
vi.mock("react-native-reanimated", async () => {
  const { View: NativeView } = await import("react-native");
  const { useRef } = await import("react");
  return {
    default: { View: NativeView },
    useSharedValue: <T,>(initial: T) => useRef({ value: initial }).current,
    useAnimatedStyle: <T,>(factory: () => T) => factory(),
  };
});
vi.mock("react-native-worklets", () => ({
  scheduleOnRN: <A extends unknown[]>(callback: (...args: A) => void, ...args: A) =>
    callback(...args),
}));

const HIGHLIGHT = { backgroundColor: "rgb(1, 2, 3)" };

function row(props: Partial<PressHighlightProps> = {}) {
  return (
    <PressHighlight testID="row" style={{ borderRadius: 8 }} {...props}>
      <Text>Open</Text>
    </PressHighlight>
  );
}

function tap(): TapGesture {
  if (!gestures.attached) throw new Error("No gesture detector was rendered");
  return gestures.attached as TapGesture;
}

/** The highlight overlay and the themed fill inside it; null when the row draws none. */
function highlight() {
  const overlay = screen.getByTestId("row").firstElementChild as HTMLElement | null;
  const fill = overlay?.firstElementChild as HTMLElement | null;
  return fill && fill.style.backgroundColor === HIGHLIGHT.backgroundColor
    ? { overlay, fill }
    : null;
}

beforeEach(() => {
  vi.stubGlobal("React", React);
  gestures.attached = null;
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("PressHighlight on native", () => {
  it("is a plain pressable when it has no highlight to paint", () => {
    const onPress = vi.fn();
    const ref = createRef<View>();
    render(
      <PressHighlight ref={ref} testID="row" onPress={onPress}>
        <Text>Open</Text>
      </PressHighlight>,
    );

    expect(gestures.attached).toBeNull();
    expect(highlight()).toBeNull();
    expect(ref.current).toBe(screen.getByTestId("row"));
    fireEvent.click(screen.getByTestId("row"));
    expect(onPress).toHaveBeenCalledOnce();
  });

  it("lays a hidden highlight over the row, painted as asked and shaped like the row", () => {
    render(row({ highlightStyle: HIGHLIGHT }));

    const painted = highlight();
    expect(painted?.overlay?.style.opacity).toBe("0");
    expect(painted?.fill.style.borderTopLeftRadius).toBe("8px");
    expect(screen.getByTestId("row").textContent).toBe("Open");
  });

  it("lets the highlight depart from the row's corners on purpose", () => {
    render(row({ highlightStyle: { ...HIGHLIGHT, borderRadius: 2 } }));

    expect(highlight()?.fill.style.borderTopLeftRadius).toBe("2px");
  });

  it("shows the highlight from finger-down until the touch ends or is cancelled", () => {
    const onHighlightChange = vi.fn();
    const props = { highlightStyle: HIGHLIGHT, onHighlightChange };
    const { rerender } = render(row(props));

    tap().begin();
    rerender(row(props));
    expect(onHighlightChange).toHaveBeenLastCalledWith(true);
    expect(highlight()?.overlay?.style.opacity).toBe("1");

    tap().finalize();
    rerender(row(props));
    expect(onHighlightChange).toHaveBeenLastCalledWith(false);
    expect(highlight()?.overlay?.style.opacity).toBe("0");
    expect(onHighlightChange).toHaveBeenCalledTimes(2);
  });

  it("gives up the highlight once the finger moves like a scroll or leaves the row", () => {
    render(row({ highlightStyle: HIGHLIGHT }));

    expect(tap()).toMatchObject({ enabledValue: true, maxDistanceValue: 8, cancelsOutside: true });
  });

  it("acknowledges nothing while disabled, and does not activate", () => {
    const onPress = vi.fn();
    render(row({ highlightStyle: HIGHLIGHT, disabled: true, onPress }));

    expect(tap().enabledValue).toBe(false);
    fireEvent.click(screen.getByTestId("row"));
    expect(onPress).not.toHaveBeenCalled();
  });

  it("still activates through the pressable, which owns the press", () => {
    const onPress = vi.fn();
    render(row({ highlightStyle: HIGHLIGHT, onPress }));

    fireEvent.click(screen.getByTestId("row"));

    expect(onPress).toHaveBeenCalledOnce();
  });

  it("keeps the highlight under children rendered from the press state", () => {
    render(
      <PressHighlight testID="row" highlightStyle={HIGHLIGHT}>
        {({ pressed }) => <Text>{pressed ? "pressed" : "resting"}</Text>}
      </PressHighlight>,
    );

    expect(highlight()).not.toBeNull();
    expect(screen.getByTestId("row").textContent).toBe("resting");
  });

  it("works without a listener for highlight changes", () => {
    const { rerender } = render(row({ highlightStyle: HIGHLIGHT }));

    tap().begin();
    rerender(row({ highlightStyle: HIGHLIGHT }));

    expect(highlight()?.overlay?.style.opacity).toBe("1");
  });
});
