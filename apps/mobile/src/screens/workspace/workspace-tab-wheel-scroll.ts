const LINE_WIDTH = 16;

export function attachWorkspaceTabWheelScroll(scroller: HTMLElement): () => void {
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  let destination: number | null = null;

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
    const extent = scroller.scrollWidth - scroller.clientWidth;
    if (extent <= 0) return;

    let delta = event.deltaY;
    if (mode === WheelEvent.DOM_DELTA_LINE) delta *= LINE_WIDTH;
    if (mode === WheelEvent.DOM_DELTA_PAGE) delta *= scroller.clientWidth;
    const rtl = getComputedStyle(scroller).direction === "rtl";
    if (rtl) delta = -delta;

    const position = scroller.scrollLeft;
    // Fine pixel input already carries the gesture's velocity and deceleration.
    const direct =
      reducedMotion.matches ||
      (mode === WheelEvent.DOM_DELTA_PIXEL && Math.abs(delta) < LINE_WIDTH);
    let start = position;
    if (!direct && destination !== null && Math.sign(destination - position) === Math.sign(delta)) {
      start = destination;
    }
    const target = Math.max(rtl ? -extent : 0, Math.min(rtl ? 0 : extent, start + delta));
    if (target === position) {
      cancelGlide();
      return;
    }
    event.preventDefault();
    if (direct) {
      clearDestination();
      scroller.scrollLeft = target;
    } else if (target !== destination) {
      destination = target;
      scroller.scroll({ left: target, behavior: "smooth" });
    }
  }

  scroller.addEventListener("wheel", onWheel, { passive: false });
  scroller.addEventListener("scrollend", clearDestination);
  scroller.addEventListener("pointerdown", cancelGlide);
  reducedMotion.addEventListener("change", cancelGlide);
  return () => {
    scroller.removeEventListener("wheel", onWheel);
    scroller.removeEventListener("scrollend", clearDestination);
    scroller.removeEventListener("pointerdown", cancelGlide);
    reducedMotion.removeEventListener("change", cancelGlide);
    cancelGlide();
  };
}
