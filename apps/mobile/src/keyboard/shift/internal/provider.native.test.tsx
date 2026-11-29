/** @vitest-environment jsdom */
import React from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ViewStyle } from "react-native";
import { useKeyboardShift, useSettledKeyboardShift } from "./context";
import { useKeyboardStreamInset } from "./stream";

interface KeyboardEventLike {
  height: number;
  progress: number;
}

const mocks = vi.hoisted(() => ({
  os: "android" as "android" | "ios",
  insets: { top: 0, right: 0, bottom: 0, left: 0 },
  keyboard: { height: { value: 0 }, progress: { value: 0 } },
  handlers: null as null | {
    onStart: (event: KeyboardEventLike) => void;
    onEnd: (event: KeyboardEventLike) => void;
  },
  runFrame: () => undefined as void,
}));

vi.mock("react-native", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-native")>();
  return {
    ...actual,
    Platform: {
      ...actual.Platform,
      get OS() {
        return mocks.os;
      },
    },
  };
});
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => mocks.insets }));
vi.mock("react-native-keyboard-controller", () => ({
  useReanimatedKeyboardAnimation: () => mocks.keyboard,
  useGenericKeyboardHandler: (handlers: NonNullable<typeof mocks.handlers>) => {
    mocks.handlers = handlers;
  },
}));
// The UI thread is replaced by plain boxes: derived values recompute on read, and `runFrame`
// plays the animated reaction the way one frame would.
vi.mock("react-native-reanimated", async () => {
  const { useRef } = await import("react");
  return {
    useSharedValue: <T,>(initial: T) => useRef({ value: initial }).current,
    useDerivedValue: <T,>(derive: () => T) => ({
      get value() {
        return derive();
      },
    }),
    useAnimatedStyle: <T,>(factory: () => T) => factory(),
    useAnimatedReaction: <T,>(
      prepare: () => T,
      react: (current: T, previous: T | null) => void,
    ) => {
      const previous = useRef<T | null>(null);
      mocks.runFrame = () => {
        const current = prepare();
        react(current, previous.current);
        previous.current = current;
      };
    },
  };
});
vi.mock("react-native-worklets", () => ({
  scheduleOnRN: <Args extends unknown[]>(callback: (...args: Args) => void, ...args: Args) =>
    callback(...args),
}));

// The resolver prefers `provider.web.tsx`; name the native file outright.
const nativeProviderPath = "./provider.ts";
const { KeyboardShiftProvider, useKeyboardShiftStyle } = (await import(
  /* @vite-ignore */ nativeProviderPath
)) as typeof import("./provider");

interface Probe {
  settled: number;
  padding: ViewStyle;
  translate: ViewStyle;
  stream: ReturnType<typeof useKeyboardStreamInset>;
}

let probe: Probe | null = null;
let context: ReturnType<typeof useKeyboardShift> | null = null;

function ProbeView({ enabled }: { enabled?: boolean }) {
  context = useKeyboardShift();
  probe = {
    settled: useSettledKeyboardShift(),
    padding: useKeyboardShiftStyle({ mode: "padding", enabled }).style as ViewStyle,
    translate: useKeyboardShiftStyle({ mode: "translate", enabled }).style as ViewStyle,
    stream: useKeyboardStreamInset(),
  };
  return null;
}

function tree(enabled?: boolean) {
  return (
    <KeyboardShiftProvider>
      <ProbeView enabled={enabled} />
    </KeyboardShiftProvider>
  );
}

function frame() {
  act(() => {
    mocks.runFrame();
  });
}

/** The native animation reports the keyboard's height as a negative translation. */
function moveKeyboard(height: number, progress: number) {
  mocks.keyboard.height.value = -height;
  mocks.keyboard.progress.value = progress;
}

function start(height: number) {
  mocks.handlers?.onStart({ height, progress: height > 0 ? 1 : 0 });
}

function end(height: number, progress: number) {
  mocks.handlers?.onEnd({ height, progress });
}

beforeEach(() => {
  mocks.os = "android";
  mocks.insets = { top: 0, right: 0, bottom: 0, left: 0 };
  mocks.keyboard = { height: { value: 0 }, progress: { value: 0 } };
  mocks.handlers = null;
  probe = null;
  context = null;
});

afterEach(() => {
  cleanup();
});

describe("native KeyboardShiftProvider", () => {
  it("reserves the keyboard's space when it starts opening and publishes the shift once it lands", () => {
    render(tree());
    frame();
    expect(probe?.settled).toBe(0);

    start(300);
    expect(context?.layoutShift.value).toBe(300);
    expect(context?.isMoving.value).toBe(true);

    // Frames during the motion follow the keyboard but never publish.
    moveKeyboard(150, 0.5);
    frame();
    expect(context?.shift.value).toBe(150);
    expect(probe?.settled).toBe(0);

    moveKeyboard(300, 1);
    end(300, 1);
    expect(context?.isMoving.value).toBe(false);
    frame();

    expect(probe?.settled).toBe(300);
    expect(probe?.padding).toEqual({ paddingBottom: 300 });
    expect(probe?.translate).toEqual({ transform: [{ translateY: -300 }] });
    expect(probe?.stream).toEqual({ contentContainerPaddingBottom: 300, contentInset: undefined });

    // A settled frame with nothing new does not publish again.
    const settledProbe = probe;
    frame();
    expect(probe === settledProbe).toBe(true);
  });

  it("keeps the space reserved until a closing keyboard has finished", () => {
    render(tree());
    start(300);
    moveKeyboard(300, 1);
    end(300, 1);
    frame();

    start(0);
    frame();
    expect(context?.layoutShift.value).toBe(300);
    expect(context?.isMoving.value).toBe(true);
    expect(probe?.settled).toBe(300);

    moveKeyboard(0, 0);
    end(0, 0);
    expect(context?.layoutShift.value).toBe(0);
    frame();
    expect(probe?.settled).toBe(0);
    // Android leaves the animation values to the native driver.
    expect(mocks.keyboard.height.value).toBe(-0);
  });

  it("measures above the home indicator and keeps the inset in padding mode", () => {
    mocks.insets = { top: 0, right: 0, bottom: 34, left: 0 };
    const view = render(tree());
    start(300);
    expect(context?.layoutShift.value).toBe(266);
    moveKeyboard(300, 1);
    end(300, 1);
    frame();

    expect(context?.bottomInset.value).toBe(34);
    expect(probe?.settled).toBe(266);
    expect(probe?.padding).toEqual({ paddingBottom: 300 });

    view.rerender(tree(false));
    expect(probe?.padding).toEqual({ paddingBottom: 0 });
    expect(probe?.translate).toEqual({ transform: [{ translateY: 0 }] });

    // A rotated device reports a new inset; the next measurement uses it.
    mocks.insets = { top: 0, right: 0, bottom: 0, left: 0 };
    view.rerender(tree());
    expect(context?.bottomInset.value).toBe(0);
    expect(context?.shift.value).toBe(300);
  });

  it("does not treat the iOS accessory bar as a keyboard", () => {
    mocks.os = "ios";
    render(tree());

    start(60);
    expect(context?.layoutShift.value).toBe(0);
    moveKeyboard(60, 1);
    end(60, 1);
    frame();

    expect(context?.shift.value).toBe(0);
    expect(probe?.settled).toBe(0);
  });

  it("uses a content inset for the iOS stream and zeroes stale animation values when the keyboard hides", () => {
    mocks.os = "ios";
    render(tree());
    start(336);
    moveKeyboard(336, 1);
    end(336, 1);
    frame();
    expect(probe?.stream).toEqual({
      contentContainerPaddingBottom: 0,
      contentInset: { bottom: 336 },
    });
    // A visible keyboard's values are the native driver's to keep.
    expect(mocks.keyboard.height.value).toBe(-336);

    // iOS can end a dismissal with the last frame's height still in the animation values.
    start(0);
    moveKeyboard(12, 0.04);
    frame();
    end(0, 0);
    frame();

    expect(mocks.keyboard.height.value).toBe(0);
    expect(mocks.keyboard.progress.value).toBe(0);
    expect(context?.shift.value).toBe(0);
    expect(probe?.settled).toBe(0);
    expect(probe?.stream.contentInset).toEqual({ bottom: 0 });
  });
});
