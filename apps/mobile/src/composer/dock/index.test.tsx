/** @vitest-environment jsdom */
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Keyboard } from "react-native";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { StatusBarPlacementProvider } from "@/status-bar/placement";
import { ComposerDock, ComposerDockBackground, ComposerFullscreenBody } from "./index";
import { ComposerDock as NativeComposerDock } from "./index.native";
import { ComposerDockBackground as NativeDockBackground } from "./internal/background.native";
import {
  ComposerFullscreenBody as NativeFullscreenBody,
  ComposerFullscreenFooter as NativeFullscreenFooter,
} from "./internal/fullscreen.native";

const h = vi.hoisted(() => ({
  compact: false,
  layoutShift: 0,
  translate: [] as { enabled?: boolean; bottomClearance?: number }[],
  sharedValueListeners: new Set<() => void>(),
  insets: { top: 0, right: 0, bottom: 0, left: 0 },
}));

vi.mock("@/constants/layout", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/constants/layout")>()),
  useIsCompactFormFactor: () => h.compact,
}));
vi.mock("@/hooks/use-settings", () => ({
  useAppSettings: () => ({ settings: {} }),
  resolveContentMaxWidth: () => 640,
}));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => h.insets }));
vi.mock("@/keyboard/shift", async () => {
  const { View } = await import("react-native");
  return {
    useKeyboardShift: () => ({
      layoutShift: { value: h.layoutShift },
      bottomInset: { value: h.insets.bottom },
    }),
    KeyboardTranslateView: ({
      enabled,
      bottomClearance,
      ...props
    }: React.ComponentProps<typeof View> & { enabled?: boolean; bottomClearance?: number }) => {
      h.translate.push({ enabled, bottomClearance });
      return <View {...props} testID={props.testID ?? "keyboard-translate"} />;
    },
  };
});
vi.mock("react-native-reanimated", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-native-reanimated")>();
  const { View } = await import("react-native");
  const { useEffect, useMemo, useRef, useState } = await import("react");
  return {
    ...actual,
    default: { ...actual.default, View },
    // An animated style follows every shared value it reads; here it re-renders on any change.
    useAnimatedStyle: (factory: () => unknown) => {
      const [, setVersion] = useState(0);
      useEffect(() => {
        const listener = () => setVersion((version) => version + 1);
        h.sharedValueListeners.add(listener);
        return () => {
          h.sharedValueListeners.delete(listener);
        };
      }, []);
      return factory();
    },
    useAnimatedReaction: <T,>(prepare: () => T, react: (value: T) => void, deps: unknown[]) => {
      const value = prepare();
      const key = JSON.stringify(value);
      useEffect(() => react(value), [key, ...deps]);
    },
    useSharedValue: <T,>(initial: T) => {
      const current = useRef(initial);
      const [, setVersion] = useState(0);
      return useMemo(
        () => ({
          get value() {
            return current.current;
          },
          set value(next: T) {
            if (current.current === next) return;
            current.current = next;
            setVersion((version) => version + 1);
            for (const listener of h.sharedValueListeners) listener();
          },
        }),
        [],
      );
    },
  };
});

type LayoutObserver = { callback: ResizeObserverCallback; elements: Element[] };

// react-native-web keeps one ResizeObserver for every `onLayout`, created on first use.
const layoutObservers: LayoutObserver[] = [];
const originalResizeObserver = globalThis.ResizeObserver;

beforeAll(() => {
  globalThis.ResizeObserver = class {
    private entry: LayoutObserver;
    constructor(callback: ResizeObserverCallback) {
      this.entry = { callback, elements: [] };
      layoutObservers.push(this.entry);
    }
    observe(element: Element) {
      this.entry.elements.push(element);
    }
    unobserve(element: Element) {
      this.entry.elements = this.entry.elements.filter((candidate) => candidate !== element);
    }
    disconnect() {
      this.entry.elements = [];
    }
  } as unknown as typeof ResizeObserver;
});

afterAll(() => {
  globalThis.ResizeObserver = originalResizeObserver;
});

/** Gives an element a size and position, then delivers the layout event react-native-web would. */
function layout(element: Element, rect: { width: number; height: number; x?: number; y?: number }) {
  const left = rect.x ?? 0;
  const top = rect.y ?? 0;
  Object.defineProperties(element, {
    offsetWidth: { configurable: true, value: rect.width },
    offsetHeight: { configurable: true, value: rect.height },
    offsetLeft: { configurable: true, value: left },
    offsetTop: { configurable: true, value: top },
  });
  vi.spyOn(element, "getBoundingClientRect").mockReturnValue({
    x: left,
    y: top,
    left,
    top,
    width: rect.width,
    height: rect.height,
    right: left + rect.width,
    bottom: top + rect.height,
    toJSON: () => rect,
  } as DOMRect);
  vi.useFakeTimers();
  try {
    for (const observer of layoutObservers) {
      if (!observer.elements.includes(element)) continue;
      observer.callback(
        [{ target: element } as unknown as ResizeObserverEntry],
        observer as unknown as ResizeObserver,
      );
    }
    act(() => {
      vi.runAllTimers(); // virtual time
    });
  } finally {
    vi.useRealTimers();
  }
}

beforeEach(() => {
  vi.stubGlobal("React", React);
  h.compact = false;
  h.layoutShift = 0;
  h.translate = [];
  h.insets = { top: 0, right: 0, bottom: 0, left: 0 };
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function isHidden(element: Element): boolean {
  for (let node: Element | null = element; node; node = node.parentElement) {
    if (window.getComputedStyle(node).display === "none") return true;
  }
  return false;
}

const content = <p data-testid="content">conversation</p>;
const composer = <p data-testid="composer">composer</p>;
const overlay = <p data-testid="overlay">overlay</p>;

describe("ComposerDock on the web", () => {
  it("stacks the conversation, the composer and an overlay in that order", () => {
    const view = render(<ComposerDock>{[content, composer, overlay]}</ComposerDock>);

    expect(view.container.textContent).toBe("conversationcomposeroverlay");
    const slot = screen.getByTestId("composer").parentElement as HTMLElement;
    expect(slot.style.position).not.toBe("fixed");
  });

  it("pins a fullscreen composer to the part of the dock the visible viewport shows", () => {
    vi.stubGlobal("innerWidth", 800);
    vi.stubGlobal("innerHeight", 600);
    const view = render(<ComposerDock fullscreen>{[content, composer]}</ComposerDock>);
    const surface = view.container.firstElementChild as HTMLElement;
    const slot = screen.getByTestId("composer").parentElement as HTMLElement;
    expect(slot.style.position).toBe("fixed");

    layout(surface, { width: 500, height: 900, x: 100, y: 50 });
    act(() => {
      window.dispatchEvent(new Event("resize"));
    });

    expect(slot.style.top).toBe("50px");
    expect(slot.style.left).toBe("100px");
    expect(slot.style.width).toBe("500px");
    expect(slot.style.height).toBe("550px");

    view.rerender(<ComposerDock>{[content, composer]}</ComposerDock>);
    const inlineSlot = screen.getByTestId("composer").parentElement as HTMLElement;
    expect(inlineSlot.style.position).not.toBe("fixed");
    expect(inlineSlot.style.top).toBe("");
  });

  it("centres a setup form above the composer and keeps the same tree in fullscreen", () => {
    const view = render(<ComposerDock centered>{[content, composer, overlay]}</ComposerDock>);
    expect(view.container.textContent).toBe("conversationcomposeroverlay");
    const before = screen.getByTestId("composer");

    view.rerender(
      <ComposerDock centered fullscreen>
        {[content, composer, overlay]}
      </ComposerDock>,
    );

    expect(screen.getByTestId("composer") === before).toBe(true);
    expect((before.parentElement as HTMLElement).style.position).toBe("fixed");
  });

  it("bounds the inline composer by the measured dock height, leaving room on compact screens", () => {
    h.compact = true;
    const view = render(<ComposerDock>{[content, composer]}</ComposerDock>);
    const surface = view.container.firstElementChild as HTMLElement;
    const slot = screen.getByTestId("composer").parentElement as HTMLElement;
    expect(slot.style.maxHeight).toBe("");

    layout(surface, { width: 400, height: 1000 });

    expect(slot.style.maxHeight).toBe("600px");
  });

  it("lays the editing region out to fill a fullscreen composer", () => {
    const view = render(
      <ComposerFullscreenBody fullscreen>
        <span>editor</span>
      </ComposerFullscreenBody>,
    );
    const body = view.container.firstElementChild as HTMLElement;
    const fullscreenClass = body.className;

    view.rerender(
      <ComposerFullscreenBody fullscreen={false}>
        <span>editor</span>
      </ComposerFullscreenBody>,
    );

    expect(view.container.textContent).toBe("editor");
    expect((view.container.firstElementChild as HTMLElement).className).not.toBe(fullscreenClass);
  });

  it("uses an inert background behind the conversation", () => {
    const dismiss = vi.spyOn(Keyboard, "dismiss");
    render(<ComposerDockBackground testID="background" />);

    fireEvent.click(screen.getByTestId("background"));

    expect(dismiss).not.toHaveBeenCalled();
  });
});

describe("ComposerDock on native", () => {
  it("lets the status bar own the gesture inset until the device folds", () => {
    h.insets.bottom = 24;
    h.layoutShift = 300;
    const dock = (enabled: boolean) => (
      <StatusBarPlacementProvider enabled={enabled}>
        <NativeComposerDock>{[content, composer]}</NativeComposerDock>
      </StatusBarPlacementProvider>
    );
    const view = render(dock(true));
    layout(screen.getByTestId("composer-viewport"), { width: 532, height: 705 });
    const surface = screen.getByTestId("composer").parentElement!;
    expect(surface.style.paddingBottom).toBe("0px");
    // The 53 dp frame already includes 24 dp excluded by the keyboard shift.
    expect(h.translate.at(-1)?.bottomClearance).toBe(29);
    expect(screen.getByTestId("composer-viewport-content").style.maxHeight).toBe("429px");

    view.rerender(dock(false));
    expect(surface.style.paddingBottom).toBe("24px");
    expect(h.translate.at(-1)?.bottomClearance).toBe(0);
    expect(screen.getByTestId("composer-viewport-content").style.maxHeight).toBe("400px");
  });

  it("keeps the fullscreen editor and its send row above the same keyboard edge", () => {
    h.insets.bottom = 24;
    h.layoutShift = 300;
    const view = render(
      <StatusBarPlacementProvider enabled>
        <NativeFullscreenBody fullscreen>
          <NativeFullscreenFooter />
        </NativeFullscreenBody>
      </StatusBarPlacementProvider>,
    );
    expect((view.container.firstElementChild as HTMLElement).style.marginBottom).toBe("271px");
    expect(h.translate.at(-1)?.bottomClearance).toBe(29);
  });

  it("counts the bar once when the keyboard reaches a centered form", () => {
    h.insets.bottom = 24;
    h.layoutShift = 400;
    render(
      <StatusBarPlacementProvider enabled>
        <NativeComposerDock centered>{[content, composer]}</NativeComposerDock>
      </StatusBarPlacementProvider>,
    );
    layout(screen.getByTestId("composer-viewport"), { width: 800, height: 1000 });
    layout(screen.getByTestId("keyboard-translate"), { width: 640, height: 400, y: 300 });
    expect(h.translate.at(-1)?.bottomClearance).toBe(329);
    expect(screen.getAllByTestId("composer-viewport-content")[0].style.maxHeight).toBe("624px");
  });

  it("translates the docked surface with the keyboard and pads the composer above the home indicator", () => {
    h.insets = { top: 40, right: 0, bottom: 34, left: 0 };
    const view = render(<NativeComposerDock>{[content, composer, overlay]}</NativeComposerDock>);

    expect(view.container.textContent).toBe("conversationcomposeroverlay");
    expect(h.translate.at(-1)).toMatchObject({ enabled: true });
    expect((screen.getByTestId("composer").parentElement as HTMLElement).style.paddingBottom).toBe(
      "34px",
    );
    expect(
      screen.getByTestId("composer-dock-content").contains(screen.getByTestId("content")),
    ).toBe(true);
  });

  it("caps the composer by the measured viewport, less the keyboard, and fills it in fullscreen", () => {
    h.compact = true;
    h.layoutShift = 300;
    const view = render(<NativeComposerDock>{[content, composer]}</NativeComposerDock>);
    const slot = screen.getByTestId("composer-viewport-content");
    expect(slot.style.maxHeight).toBe("");

    layout(screen.getByTestId("composer-viewport"), { width: 400, height: 805 });
    expect(slot.style.maxHeight).toBe("300px");

    h.insets = { top: 40, right: 0, bottom: 34, left: 0 };
    view.rerender(<NativeComposerDock fullscreen>{[content, composer]}</NativeComposerDock>);

    expect(screen.getByTestId("composer-viewport-content").style.maxHeight).toBe("805px");
    expect(h.translate.at(-1)).toMatchObject({ enabled: false });
    const surface = screen.getByTestId("composer").parentElement as HTMLElement;
    expect(surface.style.paddingTop).toBe("40px");
    expect(surface.style.paddingBottom).toBe("34px");
  });

  it("moves a centred form only once the keyboard reaches its resting bottom", () => {
    h.insets = { top: 0, right: 0, bottom: 20, left: 0 };
    const view = render(
      <NativeComposerDock centered>{[content, composer, overlay]}</NativeComposerDock>,
    );
    expect(h.translate.at(-1)).toMatchObject({ enabled: true, bottomClearance: 0 });

    layout(screen.getByTestId("composer-viewport"), { width: 800, height: 1000 });
    layout(screen.getByTestId("keyboard-translate"), { width: 640, height: 400, y: 300 });

    expect(h.translate.at(-1)).toMatchObject({ bottomClearance: 280 });
    expect(screen.getByTestId("keyboard-translate").style.maxWidth).toBe("640px");

    view.rerender(
      <NativeComposerDock centered fullscreen>
        {[content, composer, overlay]}
      </NativeComposerDock>,
    );
    expect(h.translate.at(-1)).toMatchObject({ enabled: false });
    expect(isHidden(screen.getByTestId("content"))).toBe(true);
    expect(isHidden(screen.getByTestId("composer"))).toBe(false);
  });

  it("reserves the keyboard's space under a fullscreen editor and lets the footer ride it", () => {
    h.layoutShift = 280;
    const view = render(
      <NativeFullscreenBody fullscreen>
        <span>editor</span>
      </NativeFullscreenBody>,
    );
    expect((view.container.firstElementChild as HTMLElement).style.marginBottom).toBe("280px");

    view.rerender(
      <NativeFullscreenBody fullscreen={false}>
        <span>editor</span>
      </NativeFullscreenBody>,
    );
    expect((view.container.firstElementChild as HTMLElement).style.marginBottom).toBe("0px");

    view.rerender(
      <NativeFullscreenFooter testID="footer">
        <span>send</span>
      </NativeFullscreenFooter>,
    );
    expect(screen.getByTestId("footer").textContent).toBe("send");
  });

  it("dismisses the keyboard when the background behind the conversation is tapped", () => {
    const dismiss = vi.spyOn(Keyboard, "dismiss").mockImplementation(() => undefined);
    render(<NativeDockBackground testID="background" />);

    fireEvent.click(screen.getByTestId("background"));

    expect(dismiss).toHaveBeenCalledTimes(1);
  });
});
