/** @vitest-environment jsdom */
import type { ComponentProps, ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { LayoutChangeEvent } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BtwFloatingSurface, useBtwDragHandle } from "@/components/btw-floating-surface";

interface Frame {
  left: number;
  top: number;
  width: number;
  height: number;
}

const mocks = vi.hoisted(() => ({
  frame: { left: 10, top: 20, width: 300, height: 200 } as Frame | null,
  layoutArgs: [] as unknown[],
  layoutShift: { value: 0 },
  onViewportLayout: null as null | ((event: LayoutChangeEvent) => void),
  bottomClearance: null as number | null,
  modal: null as null | { onRequestClose: () => void; animationType: string },
  headerProps: { "data-drag-handle": "yes" },
}));

// This file exercises the native presentation; the web portal is covered where it is used.
vi.mock("@/constants/platform", () => ({ isWeb: false, isNative: true }));
vi.mock("react-native", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-native")>();
  return {
    ...actual,
    // jsdom has no layout engine: the test reports the modal viewport's size.
    View: ({ onLayout, ...props }: ComponentProps<typeof actual.View>) => {
      if (onLayout) mocks.onViewportLayout = onLayout;
      return <actual.View {...props} />;
    },
    Modal: ({
      children,
      onRequestClose,
      animationType,
    }: {
      children: ReactNode;
      onRequestClose: () => void;
      animationType: string;
    }) => {
      mocks.modal = { onRequestClose, animationType };
      return <div data-testid="native-modal">{children}</div>;
    },
  };
});
vi.mock("@/btw/use-floating-layout", () => ({
  useBtwFloatingLayout: (...args: unknown[]) => {
    mocks.layoutArgs = args;
    return mocks.frame;
  },
  btwKeyboardClearance: (frame: Frame, safeBottom: number) => frame.height + safeBottom + 1,
}));
vi.mock("@/btw/use-floating-drag", () => ({
  useBtwDrag: (frame: Frame | null) => ({ frame, headerProps: mocks.headerProps }),
}));
vi.mock("@/keyboard/shift", () => ({
  useKeyboardShift: () => ({ layoutShift: mocks.layoutShift }),
  KeyboardTranslateView: ({
    children,
    bottomClearance,
  }: {
    children: ReactNode;
    bottomClearance: number;
  }) => {
    mocks.bottomClearance = bottomClearance;
    return <div data-testid="keyboard-translate">{children}</div>;
  },
}));
// Runs the reaction after each render with the value the worklet would have read.
vi.mock("react-native-reanimated", async () => {
  const { useEffect, useRef } = await import("react");
  return {
    useAnimatedReaction: <T,>(prepare: () => T, react: (next: T, previous: T | null) => void) => {
      const previous = useRef<T | null>(null);
      useEffect(() => {
        const next = prepare();
        react(next, previous.current);
        previous.current = next;
      });
    },
  };
});
vi.mock("react-native-worklets", () => ({
  scheduleOnRN: <T,>(callback: (value: T) => void, value: T) => callback(value),
}));

function Header() {
  // The handle props are React Native responder props; a DOM element shows what was spread.
  const handle = useBtwDragHandle() as Record<string, unknown>;
  return <header data-testid="header" {...handle} />;
}

function surface(visible: boolean, handlers = { onClose: vi.fn(), onSubmit: vi.fn() }) {
  return (
    <BtwFloatingSurface visible={visible} anchorRef={{ current: null }} {...handlers}>
      <Header />
      <p>Side question</p>
    </BtwFloatingSurface>
  );
}

function reportViewport(width: number, height: number) {
  act(() => {
    mocks.onViewportLayout?.({ nativeEvent: { layout: { width, height } } } as LayoutChangeEvent);
  });
}

beforeEach(() => {
  mocks.frame = { left: 10, top: 20, width: 300, height: 200 };
  mocks.layoutShift = { value: 0 };
  mocks.modal = null;
  mocks.bottomClearance = null;
  mocks.onViewportLayout = null;
});

afterEach(cleanup);

describe("side question window on native", () => {
  it("renders nothing while hidden", () => {
    const { container } = render(surface(false));
    expect(container.innerHTML).toBe("");
    expect(mocks.modal).toBeNull();
  });

  it("shows the window in a modal and closes it on the hardware back action", () => {
    const handlers = { onClose: vi.fn(), onSubmit: vi.fn() };
    render(surface(true, handlers));
    expect(screen.getByTestId("native-modal").textContent).toBe("Side question");
    expect(mocks.modal?.animationType).toBe("slide");
    mocks.modal?.onRequestClose();
    expect(handlers.onClose).toHaveBeenCalledOnce();
    expect(handlers.onSubmit).not.toHaveBeenCalled();
  });

  it("gives the window header the props that drag the window", () => {
    render(surface(true));
    expect(screen.getByTestId("header").dataset.dragHandle).toBe("yes");
  });

  it("gives a header outside any window nothing to spread", () => {
    render(<Header />);
    expect(Object.keys(screen.getByTestId("header").dataset)).toEqual(["testid"]);
  });

  it("lays the window out against the measured modal viewport", () => {
    render(surface(true));
    expect(mocks.layoutArgs[3]).toBeNull();
    reportViewport(390, 800);
    expect(mocks.layoutArgs[3]).toEqual({ width: 390, height: 800 });
    // A zero-sized report during a transition is not a measurement.
    reportViewport(0, 800);
    reportViewport(390, 0);
    expect(mocks.layoutArgs[3]).toEqual({ width: 390, height: 800 });
    const measured = mocks.layoutArgs[3];
    reportViewport(390, 800);
    expect(mocks.layoutArgs[3]).toBe(measured);
  });

  it("follows the keyboard and keeps the window clear of it", () => {
    const view = render(surface(true));
    expect(mocks.layoutArgs[4]).toBe(0);
    // Window height plus the bottom inset (zero here), from the layout module's clearance rule.
    expect(mocks.bottomClearance).toBe(201);
    mocks.layoutShift = { value: 280 };
    view.rerender(surface(true));
    expect(mocks.layoutArgs[4]).toBe(280);
  });

  it("asks for no clearance before the window has a frame", () => {
    mocks.frame = null;
    render(surface(true));
    expect(mocks.bottomClearance).toBe(0);
    expect(screen.queryByText("Side question")).toBeNull();
  });

  it("forgets the measured viewport and keyboard shift once hidden", () => {
    mocks.layoutShift = { value: 120 };
    const view = render(surface(true));
    reportViewport(390, 800);
    expect(mocks.layoutArgs.slice(3)).toEqual([{ width: 390, height: 800 }, 120]);
    view.rerender(surface(false));
    expect(mocks.layoutArgs.slice(3)).toEqual([null, 0]);
    expect(screen.queryByTestId("native-modal")).toBeNull();
  });

  it("does not treat keys inside the window as overlay shortcuts", () => {
    const handlers = { onClose: vi.fn(), onSubmit: vi.fn() };
    render(surface(true, handlers));
    fireEvent.keyDown(screen.getByText("Side question"), { key: "Escape" });
    expect(handlers.onClose).not.toHaveBeenCalled();
  });
});
