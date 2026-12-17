/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { attachHorizontalWheelScroll, type HorizontalScrollEdges } from "./horizontal-wheel-scroll";

function createScroller({
  clientWidth = 200,
  scrollWidth = 500,
  scrollLeft = 0,
  direction = "ltr",
  withScrollMethod = false,
}: {
  clientWidth?: number;
  scrollWidth?: number;
  scrollLeft?: number;
  direction?: "ltr" | "rtl";
  withScrollMethod?: boolean;
} = {}) {
  const el = document.createElement("div");
  el.style.direction = direction;
  let position = scrollLeft;
  Object.defineProperty(el, "clientWidth", { configurable: true, get: () => clientWidth });
  Object.defineProperty(el, "scrollWidth", { configurable: true, get: () => scrollWidth });
  Object.defineProperty(el, "scrollLeft", {
    configurable: true,
    get: () => position,
    set: (value: number) => {
      position = value;
    },
  });
  const scrollSpy = vi.fn((options?: ScrollToOptions | number) => {
    if (typeof options === "object" && options && typeof options.left === "number") {
      position = options.left;
    }
  });
  if (withScrollMethod) {
    el.scroll = scrollSpy as unknown as HTMLElement["scroll"];
  }
  document.body.append(el);
  return { el, scrollSpy };
}

function dispatchWheel(
  el: HTMLElement,
  init: Partial<WheelEventInit> & { deltaY?: number; deltaX?: number },
) {
  const event = new WheelEvent("wheel", {
    cancelable: true,
    deltaMode: WheelEvent.DOM_DELTA_PIXEL,
    ...init,
  });
  el.dispatchEvent(event);
  return event;
}

afterEach(() => {
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("attachHorizontalWheelScroll", () => {
  it("translates vertical wheel events into horizontal scroll and clamps to bounds", () => {
    const { el, scrollSpy } = createScroller({ withScrollMethod: true });
    const controls = attachHorizontalWheelScroll(el);

    const fine = dispatchWheel(el, { deltaY: 8 });
    expect(fine.defaultPrevented).toBe(true);
    expect(el.scrollLeft).toBe(8);
    expect(scrollSpy).not.toHaveBeenCalled();

    const coarse = dispatchWheel(el, { deltaY: 120 });
    expect(coarse.defaultPrevented).toBe(true);
    expect(scrollSpy).toHaveBeenCalledWith({ left: 128, behavior: "smooth" });

    const clamp = dispatchWheel(el, { deltaY: 900 });
    expect(clamp.defaultPrevented).toBe(true);
    expect(scrollSpy).toHaveBeenLastCalledWith({ left: 300, behavior: "smooth" });

    const atEnd = dispatchWheel(el, { deltaY: 40 });
    expect(atEnd.defaultPrevented).toBe(false);

    controls.dispose();
  });

  it("ignores modified, already-prevented, or horizontal-dominant wheel events", () => {
    const { el } = createScroller({ scrollLeft: 50 });
    const controls = attachHorizontalWheelScroll(el);

    for (const init of [
      { deltaY: 40, ctrlKey: true },
      { deltaY: 40, metaKey: true },
      { deltaY: 40, shiftKey: true },
      { deltaY: 10, deltaX: 20 },
    ]) {
      const event = dispatchWheel(el, init);
      expect(event.defaultPrevented).toBe(false);
      expect(el.scrollLeft).toBe(50);
    }

    const prevented = new WheelEvent("wheel", { cancelable: true, deltaY: 40 });
    prevented.preventDefault();
    el.dispatchEvent(prevented);
    expect(el.scrollLeft).toBe(50);

    controls.dispose();
  });

  it("supports line and page wheel units, step(), and prefers-reduced-motion", () => {
    vi.spyOn(window, "matchMedia").mockImplementation(
      (query) =>
        ({
          media: query,
          matches: true,
          onchange: null,
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
          addListener: vi.fn(),
          removeListener: vi.fn(),
          dispatchEvent: vi.fn(),
        }) as unknown as MediaQueryList,
    );
    const { el, scrollSpy } = createScroller({
      clientWidth: 200,
      scrollWidth: 800,
      withScrollMethod: true,
    });
    const controls = attachHorizontalWheelScroll(el);

    dispatchWheel(el, { deltaY: 3, deltaMode: WheelEvent.DOM_DELTA_LINE });
    expect(el.scrollLeft).toBe(48);

    dispatchWheel(el, { deltaY: 1, deltaMode: WheelEvent.DOM_DELTA_PAGE });
    expect(el.scrollLeft).toBe(248);

    controls.step(52);
    expect(el.scrollLeft).toBe(300);
    expect(scrollSpy).not.toHaveBeenCalled();

    controls.dispose();
  });

  it("tracks LTR and RTL edges and cleans up listeners on dispose", () => {
    const edges: HorizontalScrollEdges[] = [];
    const { el } = createScroller({ clientWidth: 200, scrollWidth: 500, direction: "rtl" });
    const controls = attachHorizontalWheelScroll(el, (next) => edges.push(next));

    expect(edges.at(-1)).toEqual({ left: true, right: false, rtl: true });

    const wheel = dispatchWheel(el, { deltaY: 100 });
    expect(wheel.defaultPrevented).toBe(true);
    expect(el.scrollLeft).toBe(-100);
    el.dispatchEvent(new Event("scroll"));
    expect(edges.at(-1)).toEqual({ left: true, right: true, rtl: true });

    el.scrollLeft = -300;
    controls.syncEdges();
    expect(edges.at(-1)).toEqual({ left: false, right: true, rtl: true });

    controls.dispose();
    const afterDispose = dispatchWheel(el, { deltaY: -50 });
    expect(afterDispose.defaultPrevented).toBe(false);
    expect(el.scrollLeft).toBe(-300);
  });
});
