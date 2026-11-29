/** @vitest-environment jsdom */
import React from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Animated } from "react-native";
import { KeyboardTranslateView } from "./translate.ios";

const mocks = vi.hoisted(() => ({
  insets: { top: 0, right: 0, bottom: 34, left: 0 },
  keyboard: null as null | { height: unknown; progress: unknown },
}));

// react-native-web has no `useAnimatedValue`; build it from the Animated it does ship.
vi.mock("react-native", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-native")>();
  const { useRef } = await import("react");
  return {
    ...actual,
    useAnimatedValue: (initial: number) => useRef(new actual.Animated.Value(initial)).current,
  };
});
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => mocks.insets }));
vi.mock("react-native-keyboard-controller", () => ({
  useKeyboardAnimation: () => mocks.keyboard,
}));

let height: Animated.Value;
let progress: Animated.Value;

/** The native animation reports an open keyboard as a negative height and a progress of one. */
function moveKeyboard(openHeight: number, openProgress: number) {
  act(() => {
    height.setValue(-openHeight);
    progress.setValue(openProgress);
  });
}

function translateY(testID: string): string {
  return screen.getByTestId(testID).style.transform;
}

beforeEach(() => {
  mocks.insets = { top: 0, right: 0, bottom: 34, left: 0 };
  height = new Animated.Value(0);
  progress = new Animated.Value(0);
  mocks.keyboard = { height, progress };
});

afterEach(() => {
  cleanup();
});

describe("iOS KeyboardTranslateView", () => {
  it("rests in place, then rises with the keyboard less the home-indicator inset", () => {
    render(
      <KeyboardTranslateView testID="composer">
        <span>composer</span>
      </KeyboardTranslateView>,
    );
    expect(screen.getByTestId("composer").textContent).toBe("composer");
    expect(translateY("composer")).toBe("translateY(0px)");

    moveKeyboard(336, 1);
    expect(translateY("composer")).toBe("translateY(-302px)");

    moveKeyboard(168, 0.5);
    expect(translateY("composer")).toBe("translateY(-151px)");
  });

  it("lets the keyboard fill the clearance below the view before moving it", () => {
    render(
      <>
        <KeyboardTranslateView bottomClearance={100} testID="cleared">
          <span />
        </KeyboardTranslateView>
        <KeyboardTranslateView bottomClearance={500} testID="roomy">
          <span />
        </KeyboardTranslateView>
      </>,
    );

    moveKeyboard(336, 1);

    expect(translateY("cleared")).toBe("translateY(-202px)");
    // More room than keyboard: the view never moves down past its resting position.
    expect(translateY("roomy")).toBe("translateY(0px)");
  });

  it("stays put while disabled and resumes following the keyboard when re-enabled", () => {
    const view = render(
      <KeyboardTranslateView enabled={false} testID="composer">
        <span />
      </KeyboardTranslateView>,
    );
    moveKeyboard(336, 1);
    expect(translateY("composer")).toBe("translateY(0px)");

    act(() => {
      view.rerender(
        <KeyboardTranslateView enabled testID="composer">
          <span />
        </KeyboardTranslateView>,
      );
    });
    expect(translateY("composer")).toBe("translateY(-302px)");
  });
});
