/** @vitest-environment jsdom */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useCompactWebViewportZoomLock } from "./use-compact-web-viewport-zoom-lock";
import { useHoverSafeZone } from "./use-hover-safe-zone";

const env = vi.hoisted(() => ({ web: true }));

vi.mock("@/constants/platform", () => ({
  get isWeb() {
    return env.web;
  },
}));

const LOCKED =
  "width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover";
const UNLOCKED = "width=device-width, initial-scale=1, viewport-fit=cover";

function viewportMeta(): HTMLMetaElement | null {
  return document.head.querySelector<HTMLMetaElement>('meta[name="viewport"]');
}

beforeEach(() => {
  env.web = true;
});

afterEach(() => {
  cleanup();
  viewportMeta()?.remove();
});

describe("useCompactWebViewportZoomLock", () => {
  it("locks pinch zoom on a compact layout and releases it on a wide one", () => {
    const view = renderHook((compact: boolean) => useCompactWebViewportZoomLock(compact), {
      initialProps: true,
    });
    expect(viewportMeta()?.getAttribute("content")).toBe(LOCKED);

    view.rerender(false);
    expect(viewportMeta()?.getAttribute("content")).toBe(UNLOCKED);
    expect(document.head.querySelectorAll('meta[name="viewport"]')).toHaveLength(1);
  });

  it("removes the tag it created when unmounted", () => {
    const view = renderHook(() => useCompactWebViewportZoomLock(true));
    expect(viewportMeta()).not.toBeNull();

    view.unmount();

    expect(viewportMeta()).toBeNull();
  });

  it("restores the page's own viewport tag when unmounted", () => {
    const existing = document.createElement("meta");
    existing.name = "viewport";
    existing.setAttribute("content", "width=device-width");
    document.head.append(existing);

    const view = renderHook(() => useCompactWebViewportZoomLock(true));
    expect(existing.getAttribute("content")).toBe(LOCKED);

    view.unmount();
    expect(viewportMeta()).toBe(existing);
    expect(existing.getAttribute("content")).toBe("width=device-width");
  });

  it("leaves a viewport tag that had no content as the hook last set it", () => {
    const existing = document.createElement("meta");
    existing.name = "viewport";
    document.head.append(existing);

    const view = renderHook(() => useCompactWebViewportZoomLock(false));
    view.unmount();

    expect(viewportMeta()).toBe(existing);
    expect(existing.getAttribute("content")).toBe(UNLOCKED);
  });

  it("does not touch the document off the web", () => {
    env.web = false;

    renderHook(() => useCompactWebViewportZoomLock(true));

    expect(viewportMeta()).toBeNull();
  });
});

describe("useHoverSafeZone", () => {
  type HoverParams = Parameters<typeof useHoverSafeZone>[0];

  function element(rect: { left: number; right: number; top: number; bottom: number }) {
    return { getBoundingClientRect: () => rect };
  }

  // Trigger on the left, card to its right, with a 20px gap between them.
  const trigger = element({ left: 0, right: 100, top: 0, bottom: 20 });
  const content = element({ left: 120, right: 300, top: 0, bottom: 200 });

  function mount(overrides: Partial<HoverParams> = {}) {
    const onEnterSafeZone = vi.fn();
    const onLeaveSafeZone = vi.fn();
    const props: HoverParams = {
      enabled: true,
      triggerRef: { current: trigger } as unknown as HoverParams["triggerRef"],
      contentRef: { current: content } as unknown as HoverParams["contentRef"],
      onEnterSafeZone,
      onLeaveSafeZone,
      ...overrides,
    };
    const view = renderHook((current: HoverParams) => useHoverSafeZone(current), {
      initialProps: props,
    });
    return { view, props, onEnterSafeZone, onLeaveSafeZone };
  }

  function movePointer(clientX: number, clientY: number): void {
    document.dispatchEvent(new MouseEvent("pointermove", { clientX, clientY }));
  }

  it("keeps the hover alive over the trigger, the card and the gap between them", () => {
    const { onEnterSafeZone, onLeaveSafeZone } = mount();

    movePointer(50, 10);
    movePointer(110, 100);
    movePointer(200, 150);

    expect(onEnterSafeZone).toHaveBeenCalledTimes(3);
    expect(onLeaveSafeZone).not.toHaveBeenCalled();
  });

  it("reports leaving once, and entering again when the pointer comes back", () => {
    const { onEnterSafeZone, onLeaveSafeZone } = mount();

    movePointer(50, 400);
    movePointer(60, 400);
    expect(onLeaveSafeZone).toHaveBeenCalledOnce();

    movePointer(50, 10);
    expect(onEnterSafeZone).toHaveBeenCalledOnce();
    movePointer(50, 400);
    expect(onLeaveSafeZone).toHaveBeenCalledTimes(2);
  });

  it("treats the pointer leaving the window or the window losing focus as leaving", () => {
    const first = mount();
    window.dispatchEvent(new MouseEvent("pointerout", { relatedTarget: document.body }));
    expect(first.onLeaveSafeZone).not.toHaveBeenCalled();
    window.dispatchEvent(new MouseEvent("pointerout", { relatedTarget: null }));
    expect(first.onLeaveSafeZone).toHaveBeenCalledOnce();
    first.view.unmount();

    const second = mount();
    window.dispatchEvent(new Event("blur"));
    expect(second.onLeaveSafeZone).toHaveBeenCalledOnce();
  });

  it("counts a card that is not mounted yet as outside everything but the trigger", () => {
    const { onEnterSafeZone, onLeaveSafeZone } = mount({
      contentRef: { current: null } as HoverParams["contentRef"],
    });

    movePointer(50, 10);
    expect(onEnterSafeZone).toHaveBeenCalledOnce();

    movePointer(110, 10);
    expect(onLeaveSafeZone).toHaveBeenCalledOnce();
  });

  it("listens only while enabled, on the web, and mounted", () => {
    const disabled = mount({ enabled: false });
    movePointer(50, 400);
    expect(disabled.onLeaveSafeZone).not.toHaveBeenCalled();

    disabled.view.rerender({ ...disabled.props, enabled: true });
    movePointer(50, 400);
    expect(disabled.onLeaveSafeZone).toHaveBeenCalledOnce();

    disabled.view.unmount();
    window.dispatchEvent(new Event("blur"));
    movePointer(50, 10);
    expect(disabled.onEnterSafeZone).not.toHaveBeenCalled();

    env.web = false;
    const native = mount();
    movePointer(50, 400);
    expect(native.onLeaveSafeZone).not.toHaveBeenCalled();
  });
});
