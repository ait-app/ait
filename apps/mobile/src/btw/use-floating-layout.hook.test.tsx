/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import type { View } from "react-native";
import { FloatingBoundaryProvider } from "@/components/ui/floating-boundary";
import type { Rect, Size } from "@/components/ui/menu/menu-anchor";
import {
  resolveBtwDragBounds,
  resolveBtwFloatingFrame,
  resolveBtwNativeLayout,
  useBtwFloatingLayout,
} from "./use-floating-layout";

const mocks = vi.hoisted(() => ({
  settledShift: 0,
  insets: { top: 0, right: 0, bottom: 0, left: 0 },
  measureElement: vi.fn(),
}));

// react-native-web sizes the window from the document element, which jsdom never lays out.
vi.mock("react-native", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-native")>()),
  useWindowDimensions: () => ({ width: 1024, height: 768, scale: 1, fontScale: 1 }),
}));
vi.mock("@/keyboard/shift", () => ({ useSettledKeyboardShift: () => mocks.settledShift }));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => mocks.insets }));
vi.mock("@/components/ui/menu/menu-anchor", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/ui/menu/menu-anchor")>()),
  measureElement: mocks.measureElement,
}));

class FakeResizeObserver {
  static instances: FakeResizeObserver[] = [];
  readonly observed: Element[] = [];
  disconnected = false;
  constructor(readonly notify: () => void) {
    FakeResizeObserver.instances.push(this);
  }
  observe(element: Element) {
    this.observed.push(element);
  }
  disconnect() {
    this.disconnected = true;
  }
}

class FakeVisualViewport extends EventTarget {
  offsetLeft = 0;
  offsetTop = 0;
  width = 1024;
  height = 768;
}

const WINDOW = { x: 0, y: 0, width: 1024, height: 768, layoutHeight: 768 };
const COMPOSER: Rect = { x: 200, y: 640, width: 600, height: 96 };

let scroller: HTMLElement;
let anchor: HTMLElement;
let anchorRef: { current: View | null };

interface HookProps {
  visible: boolean;
  version: number;
  modalSize: Size | null;
  keyboardLayoutShift: number;
}

function renderLayout(overrides: Partial<HookProps> = {}, boundaryRef?: { current: View | null }) {
  const initialProps: HookProps = {
    visible: true,
    version: 0,
    modalSize: null,
    keyboardLayoutShift: 0,
    ...overrides,
  };
  return renderHook(
    (props: HookProps) =>
      useBtwFloatingLayout(
        props.visible,
        anchorRef,
        props.version,
        props.modalSize,
        props.keyboardLayoutShift,
      ),
    {
      initialProps,
      wrapper: boundaryRef
        ? ({ children }: { children: ReactNode }) => (
            <FloatingBoundaryProvider boundaryRef={boundaryRef}>
              {children}
            </FloatingBoundaryProvider>
          )
        : undefined,
    },
  );
}

/** Lets the pending measurement promises resolve and commit. */
async function flushMeasurements() {
  await act(async () => {
    await Promise.resolve();
  });
}

async function nextFrame() {
  await act(async () => {
    vi.advanceTimersToNextFrame();
    await Promise.resolve();
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  mocks.settledShift = 0;
  mocks.insets = { top: 0, right: 0, bottom: 0, left: 0 };
  mocks.measureElement.mockReset().mockImplementation(async () => COMPOSER);
  FakeResizeObserver.instances = [];
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
  scroller = document.createElement("div");
  anchor = document.createElement("div");
  scroller.append(anchor);
  document.body.append(scroller);
  anchorRef = { current: anchor as unknown as View };
});

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("useBtwFloatingLayout on web", () => {
  it("has no frame while hidden and measures nothing", () => {
    const { result } = renderLayout({ visible: false });

    expect(result.current).toEqual({ frame: null, dragBounds: null, layoutHeight: 0 });
    expect(mocks.measureElement).not.toHaveBeenCalled();
  });

  it("places the window above the measured composer and bounds its drag to the viewport", async () => {
    const { result } = renderLayout();
    expect(result.current.frame).toBeNull();

    await flushMeasurements();

    const frame = resolveBtwFloatingFrame(COMPOSER, WINDOW, 0);
    expect(mocks.measureElement).toHaveBeenCalledWith(anchor);
    expect(result.current).toEqual({
      frame,
      dragBounds: resolveBtwDragBounds(WINDOW, 0, frame),
      layoutHeight: 768,
    });
    expect(frame.bottom).toBeGreaterThan(768 - COMPOSER.y);
  });

  it("keeps below the status-bar inset", async () => {
    mocks.insets = { top: 40, right: 0, bottom: 0, left: 0 };
    mocks.measureElement.mockResolvedValue({ ...COMPOSER, y: 300 });
    const { result } = renderLayout();
    await flushMeasurements();

    expect(result.current.frame).toEqual(
      resolveBtwFloatingFrame({ ...COMPOSER, y: 300 }, WINDOW, 40),
    );
    expect(result.current.dragBounds?.minTop).toBe(
      resolveBtwDragBounds(WINDOW, 40, COMPOSER).minTop,
    );
  });

  it("follows the composer when one of its ancestors resizes, scrolls, or the window resizes", async () => {
    const { result } = renderLayout();
    await flushMeasurements();
    const observer = FakeResizeObserver.instances[0]!;
    expect(observer.observed).toContain(anchor);
    expect(observer.observed).toContain(scroller);
    expect(observer.observed).toContain(document.body);

    const moves: Rect[] = [
      { ...COMPOSER, y: 600 },
      { ...COMPOSER, y: 560 },
      { ...COMPOSER, y: 520 },
    ];
    mocks.measureElement.mockResolvedValue(moves[0]);
    observer.notify();
    await nextFrame();
    expect(result.current.frame).toEqual(resolveBtwFloatingFrame(moves[0]!, WINDOW, 0));

    mocks.measureElement.mockResolvedValue(moves[1]);
    scroller.dispatchEvent(new Event("scroll"));
    await nextFrame();
    expect(result.current.frame).toEqual(resolveBtwFloatingFrame(moves[1]!, WINDOW, 0));

    mocks.measureElement.mockResolvedValue(moves[2]);
    window.dispatchEvent(new Event("resize"));
    await nextFrame();
    expect(result.current.frame).toEqual(resolveBtwFloatingFrame(moves[2]!, WINDOW, 0));
  });

  it("opens beside a docked sidebar and follows the content as the sidebar resizes", async () => {
    // The content column is drawn outside the composer's own ancestors, as through a portal.
    const column = document.createElement("div");
    document.body.append(column);
    let content: Rect = { x: 0, y: 0, width: 704, height: 768 };
    mocks.measureElement.mockImplementation(async (element: unknown) =>
      element === column ? content : COMPOSER,
    );
    const { result } = renderLayout({}, { current: column as unknown as View });
    await flushMeasurements();

    const frame = resolveBtwFloatingFrame(COMPOSER, WINDOW, 0, content);
    expect(frame.left).toBe(312);
    expect(result.current).toEqual({
      frame,
      // The sidebar only moves where the window opens; a drag may still cross it.
      dragBounds: resolveBtwDragBounds(WINDOW, 0, frame),
      layoutHeight: 768,
    });

    const observer = FakeResizeObserver.instances[0]!;
    expect(observer.observed).toContain(column);
    content = { ...content, width: 1024 };
    observer.notify();
    await nextFrame();
    expect(result.current.frame).toEqual(resolveBtwFloatingFrame(COMPOSER, WINDOW, 0));
  });

  it("waits a frame for a content column whose ref is not attached yet", async () => {
    const column = document.createElement("div");
    const content: Rect = { x: 0, y: 0, width: 704, height: 768 };
    mocks.measureElement.mockImplementation(async (element: unknown) =>
      element === column ? content : COMPOSER,
    );
    const boundaryRef: { current: View | null } = { current: null };
    const { result } = renderLayout({}, boundaryRef);
    await flushMeasurements();
    expect(mocks.measureElement).not.toHaveBeenCalled();
    expect(result.current.frame).toBeNull();

    boundaryRef.current = column as unknown as View;
    await nextFrame();
    expect(result.current.frame).toEqual(resolveBtwFloatingFrame(COMPOSER, WINDOW, 0, content));
    expect(FakeResizeObserver.instances.at(-1)!.observed).toContain(column);
  });

  it("opens at the window edge while the content column is not laid out", async () => {
    const column = document.createElement("div");
    mocks.measureElement.mockImplementation(async (element: unknown) =>
      element === column ? { x: 0, y: 0, width: 0, height: 0 } : COMPOSER,
    );
    const { result } = renderLayout({}, { current: column as unknown as View });
    await flushMeasurements();

    expect(result.current.frame).toEqual(resolveBtwFloatingFrame(COMPOSER, WINDOW, 0));
  });

  it("ignores scrolling in a part of the page that does not hold the composer", async () => {
    const elsewhere = document.createElement("div");
    document.body.append(elsewhere);
    renderLayout();
    await flushMeasurements();
    await nextFrame();
    const measuredBefore = mocks.measureElement.mock.calls.length;

    elsewhere.dispatchEvent(new Event("scroll"));
    await nextFrame();

    expect(mocks.measureElement.mock.calls.length).toBe(measuredBefore);
  });

  it("lays out inside the visual viewport when the page is pinch-zoomed or a keyboard covers it", async () => {
    const visual = new FakeVisualViewport();
    visual.offsetTop = 20;
    visual.height = 460;
    vi.stubGlobal("visualViewport", visual);
    mocks.measureElement.mockResolvedValue({ ...COMPOSER, y: 380 });
    const { result } = renderLayout();
    await flushMeasurements();

    const viewport = { x: 0, y: 20, width: 1024, height: 460, layoutHeight: 768 };
    const frame = resolveBtwFloatingFrame({ ...COMPOSER, y: 380 }, viewport, 0);
    expect(result.current).toEqual({
      frame,
      dragBounds: resolveBtwDragBounds(viewport, 0, frame),
      layoutHeight: 768,
    });

    visual.height = 700;
    visual.offsetTop = 0;
    mocks.measureElement.mockResolvedValue(COMPOSER);
    visual.dispatchEvent(new Event("resize"));
    await nextFrame();
    expect(result.current.frame).toEqual(
      resolveBtwFloatingFrame(COMPOSER, { ...viewport, y: 0, height: 700 }, 0),
    );
  });

  it("keeps the last frame when a measurement is unusable or arrives out of date", async () => {
    const { result, rerender } = renderLayout();
    await flushMeasurements();
    const settled = result.current.frame;

    mocks.measureElement.mockResolvedValue({ ...COMPOSER, y: Number.NaN });
    window.dispatchEvent(new Event("resize"));
    await nextFrame();
    expect(result.current.frame).toEqual(settled);

    // A slow measurement that resolves after a newer one must not win.
    let resolveSlow: (rect: Rect) => void = () => undefined;
    mocks.measureElement.mockReturnValueOnce(
      new Promise<Rect>((resolve) => {
        resolveSlow = resolve;
      }),
    );
    window.dispatchEvent(new Event("resize"));
    await nextFrame();
    mocks.measureElement.mockResolvedValue({ ...COMPOSER, y: 500 });
    rerender({ visible: true, version: 1, modalSize: null, keyboardLayoutShift: 0 });
    await flushMeasurements();
    await act(async () => {
      resolveSlow({ ...COMPOSER, y: 100 });
    });

    expect(result.current.frame).toEqual(
      resolveBtwFloatingFrame({ ...COMPOSER, y: 500 }, WINDOW, 0),
    );
  });

  it("drops its frame and stops watching the page once hidden", async () => {
    const { result, rerender } = renderLayout();
    await flushMeasurements();
    const observer = FakeResizeObserver.instances[0]!;
    expect(result.current.frame).not.toBeNull();

    rerender({ visible: false, version: 0, modalSize: null, keyboardLayoutShift: 0 });

    expect(result.current).toEqual({ frame: null, dragBounds: null, layoutHeight: 0 });
    expect(observer.disconnected).toBe(true);
    const measuredBefore = mocks.measureElement.mock.calls.length;
    window.dispatchEvent(new Event("resize"));
    scroller.dispatchEvent(new Event("scroll"));
    await nextFrame();
    expect(mocks.measureElement.mock.calls.length).toBe(measuredBefore);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("waits for the composer to mount before measuring", async () => {
    anchorRef.current = null;
    const { result } = renderLayout();
    await flushMeasurements();
    expect(mocks.measureElement).not.toHaveBeenCalled();
    expect(result.current.frame).toBeNull();

    anchorRef.current = anchor as unknown as View;
    await nextFrame();
    expect(result.current.frame).toEqual(resolveBtwFloatingFrame(COMPOSER, WINDOW, 0));
  });

  it("lays out inside a modal root of known size, reserving the keyboard's space", async () => {
    mocks.insets = { top: 24, right: 0, bottom: 16, left: 0 };
    const modalSize = { width: 400, height: 800 };
    const { result, rerender } = renderLayout({ modalSize, keyboardLayoutShift: 0 });
    await flushMeasurements();
    expect(result.current).toEqual(resolveBtwNativeLayout(COMPOSER, modalSize, mocks.insets, 0));

    rerender({ visible: true, version: 0, modalSize, keyboardLayoutShift: 300 });
    const withKeyboard = resolveBtwNativeLayout(COMPOSER, modalSize, mocks.insets, 300);
    expect(result.current).toEqual(withKeyboard);
    expect(result.current.dragBounds?.maxTop).toBeLessThan(
      result.current.restingDragBounds?.maxTop ?? 0,
    );
  });
});
