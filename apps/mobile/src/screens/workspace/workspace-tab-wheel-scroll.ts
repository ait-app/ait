const LINE_WIDTH = 16;

export interface WorkspaceTabScrollEdges {
  left: boolean;
  right: boolean;
  rtl: boolean;
}

export function attachWorkspaceTabScroll(
  scroller: HTMLElement,
  onEdgesChange: (edges: WorkspaceTabScrollEdges) => void,
) {
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  let destination: number | null = null;

  let edges: WorkspaceTabScrollEdges | undefined;

  function bounds() {
    const rtl = getComputedStyle(scroller).direction === "rtl";
    const extent = scroller.scrollWidth - scroller.clientWidth;
    return { min: rtl ? -extent : 0, max: rtl ? 0 : extent, rtl };
  }

  function syncEdges() {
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
      scroller.scroll({ left: scroller.scrollLeft, behavior: "instant" });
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
    if (scrollBy(rtl ? -delta : delta, min, max, reducedMotion.matches || fine)) {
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
    if (direct) {
      clearDestination();
      scroller.scrollLeft = target;
    } else if (target !== destination) {
      destination = target;
      scroller.scroll({ left: target, behavior: "smooth" });
    }
    return true;
  }

  syncEdges();
  scroller.addEventListener("scroll", syncEdges);
  scroller.addEventListener("wheel", onWheel, { passive: false });
  scroller.addEventListener("scrollend", clearDestination);
  scroller.addEventListener("pointerdown", cancelGlide);
  reducedMotion.addEventListener("change", cancelGlide);
  return {
    syncEdges,
    step(delta: number) {
      const { min, max } = bounds();
      scrollBy(delta, min, max, reducedMotion.matches);
    },
    dispose() {
      scroller.removeEventListener("scroll", syncEdges);
      scroller.removeEventListener("wheel", onWheel);
      scroller.removeEventListener("scrollend", clearDestination);
      scroller.removeEventListener("pointerdown", cancelGlide);
      reducedMotion.removeEventListener("change", cancelGlide);
      cancelGlide();
    },
  };
}
