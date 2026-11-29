/** @vitest-environment jsdom */
import React, { type ReactNode } from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ViewStyle } from "react-native";
import { useKeyboardShift, useSettledKeyboardShift } from "./context";
import { KeyboardShiftProvider, useKeyboardShiftStyle } from "./provider.web";
import { useKeyboardStreamInset } from "./stream";
import { KeyboardTranslateView as FallbackTranslateView } from "./translate";
import { KeyboardTranslateView as AndroidTranslateView } from "./translate.android";

const mocks = vi.hoisted(() => ({ insets: { top: 0, right: 0, bottom: 0, left: 0 } }));

vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => mocks.insets }));
// Shared values become plain boxes and animated styles are computed on render, so the test reads
// what the next frame would draw without a UI thread.
vi.mock("react-native-reanimated", async () => {
  const { useRef } = await import("react");
  const { View } = await import("react-native");
  return {
    default: { View },
    useSharedValue: <T,>(initial: T) => useRef({ value: initial }).current,
    useAnimatedStyle: <T,>(factory: () => T) => factory(),
  };
});

interface Probe {
  shift: number;
  layoutShift: number;
  isMoving: boolean;
  bottomInset: number;
  settled: number;
  padding: ViewStyle;
  translate: ViewStyle;
  stream: ReturnType<typeof useKeyboardStreamInset>;
}

let probe: Probe | null = null;
let context: ReturnType<typeof useKeyboardShift> | null = null;

function ProbeView({ enabled = true }: { enabled?: boolean }) {
  context = useKeyboardShift();
  const settled = useSettledKeyboardShift();
  const padding = useKeyboardShiftStyle({ mode: "padding", enabled });
  const translate = useKeyboardShiftStyle({ mode: "translate", enabled });
  probe = {
    shift: context.shift.value,
    layoutShift: context.layoutShift.value,
    isMoving: context.isMoving.value,
    bottomInset: context.bottomInset.value,
    settled,
    padding: padding.style as ViewStyle,
    translate: translate.style as ViewStyle,
    stream: useKeyboardStreamInset(),
  };
  return null;
}

function renderProvider(children: ReactNode = <ProbeView />) {
  return render(<KeyboardShiftProvider>{children}</KeyboardShiftProvider>);
}

class FakeVisualViewport extends EventTarget {
  height = 800;
  offsetTop = 0;
}

let viewport: FakeVisualViewport;

function focusNew(tag: string, attributes: Record<string, string> = {}): HTMLElement {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
  element.tabIndex = 0;
  document.body.append(element);
  element.focus();
  return element;
}

/** The on-screen keyboard shrinks the visual viewport; the layout viewport keeps its height. */
function showKeyboard(height: number) {
  viewport.height = 800 - height;
  act(() => {
    viewport.dispatchEvent(new Event("resize"));
  });
}

function settle() {
  act(() => {
    vi.advanceTimersByTime(100);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  mocks.insets = { top: 0, right: 0, bottom: 0, left: 0 };
  viewport = new FakeVisualViewport();
  vi.stubGlobal("visualViewport", viewport);
  vi.stubGlobal("innerHeight", 800);
  probe = null;
  context = null;
});

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("web KeyboardShiftProvider", () => {
  it("shifts by the height the keyboard covers and publishes it once the motion settles", () => {
    renderProvider();
    focusNew("textarea");

    showKeyboard(300);
    expect(context?.shift.value).toBe(300);
    expect(context?.layoutShift.value).toBe(300);
    expect(context?.isMoving.value).toBe(true);
    expect(probe?.settled).toBe(0);

    act(() => {
      vi.advanceTimersByTime(99);
    });
    expect(probe?.settled).toBe(0);
    settle();

    expect(probe).toMatchObject({ shift: 300, layoutShift: 300, isMoving: false, settled: 300 });
    expect(probe?.padding).toEqual({ paddingBottom: 300 });
    expect(probe?.translate).toEqual({ transform: [{ translateY: -300 }] });
    // An inverted list on a non-iOS platform pads its content rather than using a content inset.
    expect(probe?.stream).toEqual({ contentContainerPaddingBottom: 300, contentInset: undefined });
  });

  it("restarts the settle window on every viewport change, then returns to rest", () => {
    renderProvider();
    focusNew("input", { type: "text" });

    showKeyboard(200);
    act(() => {
      vi.advanceTimersByTime(60);
    });
    showKeyboard(320);
    act(() => {
      vi.advanceTimersByTime(60);
    });
    expect(probe?.settled).toBe(0);
    settle();
    expect(probe?.settled).toBe(320);

    showKeyboard(0);
    expect(context?.isMoving.value).toBe(true);
    settle();
    expect(probe).toMatchObject({ shift: 0, settled: 0, isMoving: false });
    expect(probe?.padding).toEqual({ paddingBottom: 0 });
  });

  it("only treats a covered viewport as a keyboard while a text entry is focused", () => {
    renderProvider();

    showKeyboard(300);
    expect(context?.shift.value).toBe(0);

    for (const type of ["checkbox", "radio", "button", "submit", "reset", "file", "hidden"]) {
      focusNew("input", { type });
      showKeyboard(300);
      expect(context?.shift.value).toBe(0);
    }
    focusNew("button");
    showKeyboard(300);
    expect(context?.shift.value).toBe(0);

    // Focus alone is enough to re-measure: the keyboard is already up when the field takes focus.
    act(() => {
      focusNew("input", { type: "email" });
    });
    expect(context?.shift.value).toBe(300);

    act(() => {
      (document.activeElement as HTMLElement).blur();
    });
    expect(context?.shift.value).toBe(0);
  });

  it("ignores a browser toolbar-sized change and discounts the page scrolled under the keyboard", () => {
    renderProvider();
    focusNew("textarea");

    showKeyboard(100);
    expect(context?.shift.value).toBe(0);
    expect(context?.isMoving.value).toBe(false);

    viewport.height = 500;
    viewport.offsetTop = 60;
    act(() => {
      viewport.dispatchEvent(new Event("scroll"));
    });
    expect(context?.shift.value).toBe(240);
  });

  it("measures above the home-indicator inset and keeps that inset in padding mode", () => {
    mocks.insets = { top: 0, right: 0, bottom: 34, left: 0 };
    const view = renderProvider();
    focusNew("textarea");
    showKeyboard(300);
    settle();

    expect(probe).toMatchObject({ bottomInset: 34, shift: 266 });
    expect(probe?.padding).toEqual({ paddingBottom: 300 });

    view.rerender(
      <KeyboardShiftProvider>
        <ProbeView enabled={false} />
      </KeyboardShiftProvider>,
    );
    expect(probe?.padding).toEqual({ paddingBottom: 0 });
    expect(probe?.translate).toEqual({ transform: [{ translateY: 0 }] });
  });

  it("follows window resizes and stays at rest where there is no visual viewport", () => {
    vi.stubGlobal("visualViewport", undefined);
    renderProvider();
    focusNew("textarea");

    act(() => {
      window.dispatchEvent(new Event("resize"));
    });
    settle();

    expect(probe).toMatchObject({ shift: 0, settled: 0, isMoving: false });
  });

  it("stops listening and drops the pending settle when unmounted", () => {
    const view = renderProvider();
    focusNew("textarea");
    showKeyboard(300);
    const shared = context;
    view.unmount();

    viewport.height = 800;
    viewport.dispatchEvent(new Event("resize"));
    window.dispatchEvent(new Event("resize"));
    vi.advanceTimersByTime(1000);

    expect(shared?.shift.value).toBe(300);
    expect(shared?.isMoving.value).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("keyboard shift consumers", () => {
  it("refuse to read the keyboard shift outside the provider", () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    function ShiftReader() {
      useKeyboardShift();
      return null;
    }
    function SettledReader() {
      useSettledKeyboardShift();
      return null;
    }

    expect(() => render(<ShiftReader />)).toThrow(
      "useKeyboardShift must be used inside KeyboardShiftProvider",
    );
    expect(() => render(<SettledReader />)).toThrow(
      "useSettledKeyboardShift must be used inside KeyboardShiftProvider",
    );
    logged.mockRestore();
  });

  it("leaves the view in place on platforms without an animated keyboard", () => {
    render(
      <FallbackTranslateView enabled bottomClearance={40} testID="fallback">
        <span>composer</span>
      </FallbackTranslateView>,
    );

    const view = screen.getByTestId("fallback");
    expect(view.textContent).toBe("composer");
    expect(view.style.transform).toBe("");
    expect(view.hasAttribute("enabled")).toBe(false);
    expect(view.hasAttribute("bottomclearance")).toBe(false);
  });

  it("lifts the Android view by the shift beyond the clearance below it", () => {
    function Views() {
      // Subscribing to the settled shift re-renders these once the keyboard stops moving.
      useSettledKeyboardShift();
      return (
        <>
          <AndroidTranslateView testID="plain">
            <span>composer</span>
          </AndroidTranslateView>
          <AndroidTranslateView bottomClearance={120} testID="cleared">
            <span />
          </AndroidTranslateView>
          <AndroidTranslateView bottomClearance={400} testID="roomy">
            <span />
          </AndroidTranslateView>
          <AndroidTranslateView enabled={false} testID="disabled">
            <span />
          </AndroidTranslateView>
        </>
      );
    }
    renderProvider(<Views />);
    focusNew("textarea");
    showKeyboard(300);
    settle();

    expect(screen.getByTestId("plain").textContent).toBe("composer");
    expect(screen.getByTestId("plain").style.transform).toBe("translateY(-300px)");
    expect(screen.getByTestId("cleared").style.transform).toBe("translateY(-180px)");
    expect(screen.getByTestId("roomy").style.transform).toBe("translateY(0px)");
    expect(screen.getByTestId("disabled").style.transform).toBe("translateY(0px)");
  });
});
