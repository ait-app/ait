const LINE_WIDTH = 16;

export interface HorizontalScrollEdges {
  left: boolean;
  right: boolean;
  rtl: boolean;
}

/**
 * Translates vertical mouse-wheel ticks into horizontal scrolling for a web scroll container
 * and optionally reports whether content remains hidden past either edge.
 */
export function attachHorizontalWheelScroll(
  scroller: HTMLElement,
  onEdgesChange?: (edges: HorizontalScrollEdges) => void,
) {
  const reducedMotion =
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(prefers-reduced-motion: reduce)")
      : null;
  let destination: number | null = null;
  let edges: HorizontalScrollEdges | undefined;

  function bounds() {
    const rtl = getComputedStyle(scroller).direction === "rtl";
    const extent = Math.max(0, scroller.scrollWidth - scroller.clientWidth);
    return { min: rtl ? -extent : 0, max: rtl ? 0 : extent, rtl };
  }

  function syncEdges() {
    if (!onEdgesChange) return;
    const { min, max, rtl } = bounds();
    const position = scroller.scrollLeft;
    // Browser zoom can leave scrollLeft a fraction of a CSS pixel from the limit.
    const left = position - min > 0.5;
    const right = max - position > 0.5;
    if (edges?.left === left && edges.right === right && edges.rtl === rtl) return;
    edges = { left, right, rtl };
    onEdgesChange(edges);
  }

  function clearDestination() {
    destination = null;
  }

  function cancelGlide() {
    if (destination !== null) {
      if (typeof scroller.scroll === "function") {
        scroller.scroll({ left: scroller.scrollLeft, behavior: "instant" });
      }
      clearDestination();
    }
  }

  function onWheel(event: WheelEvent) {
    const mode = event.deltaMode;
    if (
      event.defaultPrevented ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      Math.abs(event.deltaY) <= Math.abs(event.deltaX)
    ) {
      cancelGlide();
      return;
    }
    let delta = event.deltaY;
    if (mode === WheelEvent.DOM_DELTA_LINE) delta *= LINE_WIDTH;
    if (mode === WheelEvent.DOM_DELTA_PAGE) delta *= scroller.clientWidth;
    const { min, max, rtl } = bounds();
    // Fine pixel input already carries the gesture's velocity and deceleration.
    const fine = mode === WheelEvent.DOM_DELTA_PIXEL && Math.abs(delta) < LINE_WIDTH;
    if (scrollBy(rtl ? -delta : delta, min, max, Boolean(reducedMotion?.matches) || fine)) {
      event.preventDefault();
    }
  }

  function scrollBy(delta: number, min: number, max: number, direct: boolean) {
    const position = scroller.scrollLeft;
    let start = position;
    if (!direct && destination !== null && Math.sign(destination - position) === Math.sign(delta)) {
      start = destination;
    }
    const target = Math.max(min, Math.min(max, start + delta));
    if (target === position) {
      cancelGlide();
      return false;
    }
    if (direct || typeof scroller.scroll !== "function") {
      clearDestination();
      scroller.scrollLeft = target;
    } else if (target !== destination) {
      destination = target;
      scroller.scroll({ left: target, behavior: "smooth" });
    }
    return true;
  }

  syncEdges();
  if (onEdgesChange) scroller.addEventListener("scroll", syncEdges);
  scroller.addEventListener("wheel", onWheel, { passive: false });
  scroller.addEventListener("scrollend", clearDestination);
  scroller.addEventListener("pointerdown", cancelGlide);
  reducedMotion?.addEventListener?.("change", cancelGlide);
  return {
    syncEdges,
    step(delta: number) {
      const { min, max } = bounds();
      scrollBy(delta, min, max, Boolean(reducedMotion?.matches));
    },
    dispose() {
      if (onEdgesChange) scroller.removeEventListener("scroll", syncEdges);
      scroller.removeEventListener("wheel", onWheel);
      scroller.removeEventListener("scrollend", clearDestination);
      scroller.removeEventListener("pointerdown", cancelGlide);
      reducedMotion?.removeEventListener?.("change", cancelGlide);
      cancelGlide();
    },
  };
}
