// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  dispatchTopWebOverlayKeyDown,
  hasActiveWebOverlay,
  useWebOverlayRegistration,
} from "./overlay-root";

describe("useWebOverlayRegistration", () => {
  let opener: HTMLButtonElement;
  let input: HTMLInputElement;
  let scope: HTMLDivElement;

  beforeEach(() => {
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
      callback(0);
      return 0;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});

    opener = document.createElement("button");
    input = document.createElement("input");
    scope = document.createElement("div");
    scope.tabIndex = -1;
    scope.append(input);
    document.body.append(opener, scope);
    opener.focus();
    expect(document.activeElement).toBe(opener);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    document.body.replaceChildren();
  });

  it("does not restore opener focus when an active overlay scope detaches", () => {
    const { result, unmount } = renderHook(() =>
      useWebOverlayRegistration({ active: true, layer: 20, onKeyDown: () => false }),
    );

    act(() => result.current(scope));
    const openerFocus = vi.spyOn(opener, "focus");
    input.focus();
    expect(document.activeElement).toBe(input);

    act(() => result.current(null));

    expect(openerFocus).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(input);
    unmount();
  });

  it("restores opener focus when an overlay closes", () => {
    const { result, rerender, unmount } = renderHook(
      ({ active }: { active: boolean }) =>
        useWebOverlayRegistration({ active, layer: 20, onKeyDown: () => false }),
      { initialProps: { active: true } },
    );

    act(() => result.current(scope));
    const openerFocus = vi.spyOn(opener, "focus");
    input.focus();
    expect(document.activeElement).toBe(input);

    act(() => rerender({ active: false }));

    expect(openerFocus).toHaveBeenCalled();
    unmount();
  });

  it("restores opener focus when an active overlay unmounts after its scope detaches", () => {
    const { result, unmount } = renderHook(() =>
      useWebOverlayRegistration({ active: true, layer: 20, onKeyDown: () => false }),
    );

    act(() => result.current(scope));
    const openerFocus = vi.spyOn(opener, "focus");
    input.focus();
    expect(document.activeElement).toBe(input);

    act(() => result.current(null));
    expect(openerFocus).not.toHaveBeenCalled();

    unmount();

    expect(openerFocus).toHaveBeenCalled();
  });

  it("leaves Safari post-composition Enter (keyCode 229) with the focused editor", () => {
    const onKeyDown = vi.fn(() => true);
    const { result, unmount } = renderHook(() =>
      useWebOverlayRegistration({ active: true, layer: 20, onKeyDown }),
    );
    act(() => result.current(scope));

    const event = new KeyboardEvent("keydown", { key: "Enter", keyCode: 229, bubbles: true });
    expect(dispatchTopWebOverlayKeyDown(event)).toBe(false);
    expect(onKeyDown).not.toHaveBeenCalled();

    const plainEnter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true });
    expect(dispatchTopWebOverlayKeyDown(plainEnter)).toBe(true);
    expect(onKeyDown).toHaveBeenCalledTimes(1);
    unmount();
  });

  it("leaves IME composition keys with the focused editor", () => {
    const event = new KeyboardEvent("keydown", { key: "Process", bubbles: true });
    expect(dispatchTopWebOverlayKeyDown(event)).toBe(false);
    expect(event.defaultPrevented).toBe(false);
  });
});

describe("top overlay keyboard and focus ownership", () => {
  let outside: HTMLButtonElement;
  let scope: HTMLDivElement;
  let first: HTMLButtonElement;
  let middle: HTMLInputElement;
  let last: HTMLButtonElement;

  beforeEach(() => {
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
      callback(0);
      return 0;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
    // jsdom lays nothing out, so every element would count as not rendered.
    vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue([
      {},
    ] as unknown as DOMRectList);

    outside = document.createElement("button");
    scope = document.createElement("div");
    scope.tabIndex = -1;
    first = document.createElement("button");
    middle = document.createElement("input");
    last = document.createElement("button");
    const disabled = document.createElement("button");
    disabled.disabled = true;
    const hidden = document.createElement("button");
    hidden.setAttribute("aria-hidden", "true");
    scope.append(first, middle, disabled, hidden, last);
    document.body.append(outside, scope);
    outside.focus();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    document.body.replaceChildren();
  });

  function register(
    element: HTMLElement,
    options: {
      layer?: number;
      onKeyDown?: (event: KeyboardEvent) => boolean;
      manageFocus?: boolean;
    } = {},
  ) {
    const view = renderHook(() =>
      useWebOverlayRegistration({
        active: true,
        layer: options.layer ?? 20,
        onKeyDown: options.onKeyDown ?? (() => false),
        manageFocus: options.manageFocus,
      }),
    );
    act(() => view.result.current(element));
    return view;
  }

  const tab = (shiftKey = false) =>
    new KeyboardEvent("keydown", { key: "Tab", shiftKey, bubbles: true, cancelable: true });

  it("moves focus into the overlay when it opens", () => {
    expect(hasActiveWebOverlay()).toBe(false);
    const { unmount } = register(scope);

    expect(hasActiveWebOverlay()).toBe(true);
    expect(document.activeElement === first).toBe(true);
    unmount();
    expect(hasActiveWebOverlay()).toBe(false);
  });

  it("prefers the first enabled menu item over the first focusable element", () => {
    const disabledItem = document.createElement("div");
    disabledItem.tabIndex = 0;
    disabledItem.dataset.menuItem = "true";
    disabledItem.dataset.menuDisabled = "true";
    const item = document.createElement("div");
    item.tabIndex = 0;
    item.dataset.menuItem = "true";
    scope.append(disabledItem, item);

    const { unmount } = register(scope);
    expect(document.activeElement === item).toBe(true);
    unmount();
  });

  it("focuses the overlay itself when it has nothing focusable", () => {
    const empty = document.createElement("div");
    empty.tabIndex = -1;
    document.body.append(empty);

    const { unmount } = register(empty);
    expect(document.activeElement === empty).toBe(true);

    // Tab pressed while focus sits outside comes back to the overlay as well.
    outside.focus();
    const event = tab();
    expect(dispatchTopWebOverlayKeyDown(event)).toBe(true);
    expect(event.defaultPrevented).toBe(true);
    expect(document.activeElement === empty).toBe(true);
    unmount();
  });

  it("wraps Tab from the last control to the first and Shift+Tab back again", () => {
    const { unmount } = register(scope);

    last.focus();
    const forward = tab();
    expect(dispatchTopWebOverlayKeyDown(forward)).toBe(true);
    expect(forward.defaultPrevented).toBe(true);
    expect(document.activeElement === first).toBe(true);

    const backward = tab(true);
    expect(dispatchTopWebOverlayKeyDown(backward)).toBe(true);
    expect(document.activeElement === last).toBe(true);
    unmount();
  });

  it("leaves Tab between controls inside the overlay to the browser", () => {
    const onKeyDown = vi.fn(() => false);
    const { unmount } = register(scope, { onKeyDown });

    middle.focus();
    const event = tab();
    expect(dispatchTopWebOverlayKeyDown(event)).toBe(false);
    expect(event.defaultPrevented).toBe(false);
    expect(document.activeElement === middle).toBe(true);
    expect(onKeyDown).toHaveBeenCalledExactlyOnceWith(event);
    unmount();
  });

  it("pulls focus back when it escapes the top overlay", async () => {
    const { unmount } = register(scope);

    outside.focus();
    expect(document.activeElement === outside).toBe(true);
    await Promise.resolve();
    expect(document.activeElement === first).toBe(true);

    // Focus moving within the overlay is left alone.
    middle.focus();
    await Promise.resolve();
    expect(document.activeElement === middle).toBe(true);
    unmount();
  });

  it("neither traps nor moves focus for an overlay that does not manage it", async () => {
    const onKeyDown = vi.fn(() => true);
    const { unmount } = register(scope, { manageFocus: false, onKeyDown });
    expect(document.activeElement === outside).toBe(true);

    const event = tab();
    expect(dispatchTopWebOverlayKeyDown(event)).toBe(true);
    expect(event.defaultPrevented).toBe(false);
    expect(onKeyDown).toHaveBeenCalledExactlyOnceWith(event);

    last.focus();
    outside.focus();
    await Promise.resolve();
    expect(document.activeElement === outside).toBe(true);
    unmount();
  });

  it("gives keys only to the highest overlay, and to the newest among equals", () => {
    const upper = document.createElement("div");
    upper.tabIndex = -1;
    const newest = document.createElement("div");
    newest.tabIndex = -1;
    document.body.append(upper, newest);
    const lowKeys = vi.fn(() => true);
    const upperKeys = vi.fn(() => true);
    const newestKeys = vi.fn(() => true);

    const low = register(scope, { layer: 20, onKeyDown: lowKeys });
    const high = register(upper, { layer: 40, onKeyDown: upperKeys });
    const equal = register(newest, { layer: 40, onKeyDown: newestKeys });

    const escape = () => new KeyboardEvent("keydown", { key: "Escape", bubbles: true });
    expect(dispatchTopWebOverlayKeyDown(escape())).toBe(true);
    expect(newestKeys).toHaveBeenCalledTimes(1);

    equal.unmount();
    expect(dispatchTopWebOverlayKeyDown(escape())).toBe(true);
    expect(upperKeys).toHaveBeenCalledTimes(1);

    high.unmount();
    expect(dispatchTopWebOverlayKeyDown(escape())).toBe(true);
    expect(lowKeys).toHaveBeenCalledTimes(1);
    low.unmount();
  });

  it("routes window key presses to the top overlay and hides handled ones from later listeners", () => {
    const onKeyDown = vi.fn((event: KeyboardEvent) => event.key === "Escape");
    const { unmount } = register(scope, { onKeyDown });
    const later = vi.fn();
    window.addEventListener("keydown", later, true);

    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(onKeyDown).toHaveBeenCalledTimes(1);
    expect(later).not.toHaveBeenCalled();

    window.dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true }));
    expect(later).toHaveBeenCalledTimes(1);

    expect(onKeyDown).toHaveBeenCalledTimes(2);

    unmount();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(onKeyDown).toHaveBeenCalledTimes(2);
    expect(later).toHaveBeenCalledTimes(2);
    window.removeEventListener("keydown", later, true);
  });
});
