// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import { ZoomableViewport } from "./index.web";
import type { ZoomableViewportProps } from "./types";

type ResizeCallback = (entries: { contentRect: { width: number; height: number } }[]) => void;
interface CanvasObserver {
  callback: ResizeCallback;
  observesCanvas: boolean;
  disconnected: boolean;
}
// react-native-web measures its own views with a ResizeObserver too; only the canvas one counts.
const observers: CanvasObserver[] = [];
const captured = new Set<number>();

beforeEach(async () => {
  await i18n.changeLanguage("en");
  // jsdom has no layout: the test reports the canvas size the browser would.
  vi.stubGlobal(
    "ResizeObserver",
    class {
      private readonly record: CanvasObserver;
      constructor(callback: ResizeCallback) {
        this.record = { callback, observesCanvas: false, disconnected: false };
        observers.push(this.record);
      }
      observe(target: Element) {
        if (target.getAttribute("data-testid") === "vp-canvas") this.record.observesCanvas = true;
      }
      unobserve() {}
      disconnect() {
        this.record.disconnected = true;
      }
    },
  );
  Object.assign(HTMLElement.prototype, {
    setPointerCapture: (id: number) => captured.add(id),
    hasPointerCapture: (id: number) => captured.has(id),
    releasePointerCapture: (id: number) => captured.delete(id),
  });
});
afterEach(() => {
  cleanup();
  observers.length = 0;
  captured.clear();
  vi.unstubAllGlobals();
  for (const key of ["setPointerCapture", "hasPointerCapture", "releasePointerCapture"]) {
    Reflect.deleteProperty(HTMLElement.prototype, key);
  }
});

function resize(width: number, height: number) {
  act(() => {
    for (const observer of observers) {
      if (observer.observesCanvas) observer.callback([{ contentRect: { width, height } }]);
    }
  });
}

function mount(props: Partial<ZoomableViewportProps> = {}) {
  const view = render(
    <ZoomableViewport
      accessibilityLabel="Diagram"
      contentSize={{ width: 300, height: 100 }}
      testID="vp"
      {...props}
    >
      <span>content</span>
    </ZoomableViewport>,
  );
  return view;
}

function canvas(): HTMLElement {
  return screen.getByTestId("vp-canvas");
}
function content(): HTMLElement {
  return canvas().firstElementChild as HTMLElement;
}
function button(label: string): HTMLElement {
  return screen.getByLabelText(label);
}

/** jsdom has no PointerEvent; React reads the pointer fields off whatever event arrives. */
function pointer(
  type: "pointerdown" | "pointermove" | "pointerup" | "pointercancel",
  init: { id: number; x: number; y: number; kind?: "mouse" | "touch"; button?: number },
) {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: init.x,
    clientY: init.y,
    button: init.button ?? 0,
  });
  Object.assign(event, { pointerId: init.id, pointerType: init.kind ?? "mouse" });
  act(() => {
    canvas().dispatchEvent(event);
  });
}

function wheel(init: WheelEventInit): WheelEvent {
  const event = new WheelEvent("wheel", { bubbles: true, cancelable: true, ...init });
  act(() => {
    canvas().dispatchEvent(event);
  });
  return event;
}

describe("web zoomable viewport", () => {
  it("fits the content to the measured canvas, keeping its aspect ratio", () => {
    mount();
    expect(content().style.width).toBe("0px");

    // An empty measurement (a hidden pane) is not a size.
    resize(0, 0);
    expect(content().style.width).toBe("0px");

    resize(600, 400);
    expect(content().style.width).toBe("600px");
    expect(content().style.height).toBe("200px");
    expect(content().style.transform).toBe("translate3d(0px, 0px, 0) scale(1)");
    expect(canvas().getAttribute("role")).toBe("img");
    expect(canvas().getAttribute("aria-label")).toBe("Diagram");
  });

  it("zooms from the toolbar and enables only the steps that can still change the view", () => {
    mount({ minScale: 1 });
    resize(600, 400);
    expect(button("Zoom out").getAttribute("aria-disabled")).toBe("true");
    expect(button("Reset view").getAttribute("aria-disabled")).toBe("true");

    fireEvent.click(button("Zoom in"));
    expect(content().style.transform).toBe("translate3d(0px, 0px, 0) scale(1.25)");
    expect(button("Zoom out").getAttribute("aria-disabled")).toBeNull();
    expect(button("Reset view").getAttribute("aria-disabled")).toBeNull();

    fireEvent.click(button("Zoom out"));
    expect(content().style.transform).toBe("translate3d(0px, 0px, 0) scale(1)");

    for (let step = 0; step < 12; step++) fireEvent.click(button("Zoom in"));
    expect(content().style.transform).toContain("scale(8)");
    expect(button("Zoom in").getAttribute("aria-disabled")).toBe("true");

    fireEvent.click(button("Reset view"));
    expect(content().style.transform).toBe("translate3d(0px, 0px, 0) scale(1)");
  });

  it("does nothing from the toolbar before the canvas has a size", () => {
    mount();
    fireEvent.click(button("Zoom in"));
    expect(content().style.transform).toBe("translate3d(0px, 0px, 0) scale(1)");
  });

  it("leaves a plain wheel to the page and zooms around the pointer with a modifier", () => {
    mount();
    resize(600, 400);

    const scroll = wheel({ deltaY: -100, clientX: 0, clientY: 0 });
    expect(scroll.defaultPrevented).toBe(false);
    expect(content().style.transform).toBe("translate3d(0px, 0px, 0) scale(1)");

    const zoom = wheel({ deltaY: -100, clientX: 0, clientY: 0, ctrlKey: true });
    expect(zoom.defaultPrevented).toBe(true);
    // The point under the pointer stays put horizontally; vertically the content still fits.
    expect(content().style.transform).toBe("translate3d(75px, 0px, 0) scale(1.25)");

    wheel({ deltaY: 100, clientX: 300, clientY: 200, metaKey: true });
    expect(content().style.transform).toBe("translate3d(0px, 0px, 0) scale(1)");
  });

  it("zooms on every wheel when the viewport owns the whole surface", () => {
    mount({ wheelActivation: "always" });
    resize(600, 400);
    const zoom = wheel({ deltaY: -100, clientX: 300, clientY: 200 });
    expect(zoom.defaultPrevented).toBe(true);
    expect(content().style.transform).toBe("translate3d(0px, 0px, 0) scale(1.25)");
  });

  it("drags zoomed content within its bounds and shows the grab cursor", () => {
    mount();
    resize(600, 400);
    expect(canvas().style.cursor).toBe("default");
    fireEvent.click(button("Zoom in"));
    expect(canvas().style.cursor).toBe("grab");

    pointer("pointerdown", { id: 1, x: 100, y: 100 });
    expect(canvas().style.cursor).toBe("grabbing");
    expect(captured.has(1)).toBe(true);
    pointer("pointermove", { id: 1, x: 150, y: 130 });
    expect(content().style.transform).toBe("translate3d(50px, 0px, 0) scale(1.25)");
    // The content is 750px wide in a 600px canvas: it can move 75px either way and no further.
    pointer("pointermove", { id: 1, x: 900, y: 100 });
    expect(content().style.transform).toBe("translate3d(75px, 0px, 0) scale(1.25)");
    // Another pointer's movement is not part of this drag.
    pointer("pointermove", { id: 9, x: 0, y: 0 });
    expect(content().style.transform).toBe("translate3d(75px, 0px, 0) scale(1.25)");

    pointer("pointerup", { id: 1, x: 900, y: 100 });
    expect(canvas().style.cursor).toBe("grab");
    expect(captured.has(1)).toBe(false);
  });

  it("ignores secondary mouse buttons", () => {
    mount();
    resize(600, 400);
    fireEvent.click(button("Zoom in"));
    pointer("pointerdown", { id: 1, x: 100, y: 100, button: 2 });
    pointer("pointermove", { id: 1, x: 150, y: 100 });
    expect(content().style.transform).toBe("translate3d(0px, 0px, 0) scale(1.25)");
    expect(canvas().style.cursor).toBe("grab");
  });

  it("pinches around the midpoint of two fingers and hands the drag to the finger that stays", () => {
    mount();
    resize(600, 400);
    pointer("pointerdown", { id: 1, x: 200, y: 200, kind: "touch" });
    pointer("pointerdown", { id: 2, x: 400, y: 200, kind: "touch" });
    pointer("pointermove", { id: 2, x: 500, y: 200, kind: "touch" });
    expect(content().style.transform).toBe("translate3d(-25px, 0px, 0) scale(1.5)");

    pointer("pointerup", { id: 2, x: 500, y: 200, kind: "touch" });
    pointer("pointermove", { id: 1, x: 260, y: 200, kind: "touch" });
    expect(content().style.transform).toBe("translate3d(35px, 0px, 0) scale(1.5)");
    pointer("pointercancel", { id: 1, x: 260, y: 200, kind: "touch" });
    expect(canvas().style.cursor).toBe("grab");
  });

  it("resets on double click and whenever the content changes size", () => {
    const view = mount();
    resize(600, 400);
    fireEvent.click(button("Zoom in"));
    fireEvent.doubleClick(canvas());
    expect(content().style.transform).toBe("translate3d(0px, 0px, 0) scale(1)");

    fireEvent.click(button("Zoom in"));
    view.rerender(
      <ZoomableViewport
        accessibilityLabel="Diagram"
        contentSize={{ width: 100, height: 100 }}
        testID="vp"
      >
        <span>content</span>
      </ZoomableViewport>,
    );
    expect(content().style.transform).toBe("translate3d(0px, 0px, 0) scale(1)");
    expect(content().style.width).toBe("400px");
  });

  it("reports a click beside the content, but not one on it or one that ends a drag", () => {
    const onPressOutsideContent = vi.fn();
    mount({ onPressOutsideContent });
    // Clicks before the first measurement have nothing to be outside of.
    fireEvent.click(canvas(), { clientX: 300, clientY: 20 });
    expect(onPressOutsideContent).not.toHaveBeenCalled();

    resize(600, 400);
    // The fitted content is the 600x200 band in the middle of the 600x400 canvas.
    fireEvent.click(canvas(), { clientX: 300, clientY: 200 });
    expect(onPressOutsideContent).not.toHaveBeenCalled();
    fireEvent.click(canvas(), { clientX: 300, clientY: 20 });
    expect(onPressOutsideContent).toHaveBeenCalledTimes(1);

    pointer("pointerdown", { id: 1, x: 300, y: 20 });
    pointer("pointermove", { id: 1, x: 320, y: 20 });
    pointer("pointerup", { id: 1, x: 320, y: 20 });
    fireEvent.click(canvas(), { clientX: 320, clientY: 20 });
    expect(onPressOutsideContent).toHaveBeenCalledTimes(1);
    // Only the click that ended the drag is swallowed.
    fireEvent.click(canvas(), { clientX: 320, clientY: 20 });
    expect(onPressOutsideContent).toHaveBeenCalledTimes(2);
  });

  it("keeps the controls out of the way until the viewport is hovered, focused or touched", () => {
    const onPress = vi.fn();
    mount({ actions: [{ icon: () => null, label: "Fullscreen", onPress, testID: "extra" }] });
    resize(600, 400);
    const hidden = () => button("Zoom in").style.opacity === "0";
    expect(hidden()).toBe(true);

    fireEvent.mouseEnter(canvas());
    expect(hidden()).toBe(false);
    fireEvent.mouseLeave(canvas());
    expect(hidden()).toBe(true);

    fireEvent.focus(button("Zoom in"));
    expect(hidden()).toBe(false);
    fireEvent.blur(button("Zoom in"));
    expect(hidden()).toBe(true);

    pointer("pointerdown", { id: 1, x: 10, y: 10, kind: "touch" });
    pointer("pointerup", { id: 1, x: 10, y: 10, kind: "touch" });
    expect(hidden()).toBe(false);

    fireEvent.click(screen.getByTestId("extra"));
    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it("stops observing the canvas when it unmounts", () => {
    const view = mount();
    const canvasObservers = () => observers.filter((observer) => observer.observesCanvas);
    expect(canvasObservers().map((observer) => observer.disconnected)).toEqual([false]);
    view.unmount();
    expect(canvasObservers().map((observer) => observer.disconnected)).toEqual([true]);
  });
});
