/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useIosHardwareKeyboardSubmit } from "./use-ios-hardware-keyboard-submit";
import { useKeyboardVisibility } from "./use-keyboard-visibility.native";

const native = vi.hoisted(() => ({
  submitListeners: new Set<() => void>(),
  submitEnabled: [] as boolean[],
  keyboardVisible: false,
  keyboardListeners: new Map<string, Set<() => void>>(),
}));

vi.mock("@/native/ios-hardware-keyboard-submit", () => ({
  setHardwareKeyboardSubmitEnabled: (enabled: boolean) => {
    native.submitEnabled.push(enabled);
  },
  addHardwareKeyboardSubmitListener: (handler: () => void) => {
    native.submitListeners.add(handler);
    return { remove: () => native.submitListeners.delete(handler) };
  },
}));
vi.mock("react-native-keyboard-controller", () => ({
  KeyboardController: { isVisible: () => native.keyboardVisible },
  KeyboardEvents: {
    addListener: (event: string, listener: () => void) => {
      const listeners = native.keyboardListeners.get(event) ?? new Set<() => void>();
      listeners.add(listener);
      native.keyboardListeners.set(event, listeners);
      return { remove: () => listeners.delete(listener) };
    },
  },
}));

function pressHardwareReturn(): void {
  for (const listener of native.submitListeners) listener();
}

function emitKeyboard(event: "keyboardWillShow" | "keyboardDidHide", visible: boolean): void {
  native.keyboardVisible = visible;
  act(() => {
    for (const listener of native.keyboardListeners.get(event) ?? []) listener();
  });
}

function keyboardListenerCount(): number {
  return [...native.keyboardListeners.values()].reduce((sum, set) => sum + set.size, 0);
}

beforeEach(() => {
  native.submitListeners.clear();
  native.submitEnabled.length = 0;
  native.keyboardVisible = false;
  native.keyboardListeners.clear();
});

afterEach(cleanup);

describe("useIosHardwareKeyboardSubmit", () => {
  it("submits on the hardware return key while enabled", () => {
    const onSubmit = vi.fn();
    renderHook(() => useIosHardwareKeyboardSubmit({ isEnabled: true, onSubmit }));

    expect(native.submitEnabled).toEqual([true]);
    pressHardwareReturn();

    expect(onSubmit).toHaveBeenCalledOnce();
  });

  it("always calls the latest submit callback", () => {
    const stale = vi.fn();
    const current = vi.fn();
    const view = renderHook(
      (onSubmit: () => void) => useIosHardwareKeyboardSubmit({ isEnabled: true, onSubmit }),
      { initialProps: stale },
    );

    view.rerender(current);
    pressHardwareReturn();

    expect(stale).not.toHaveBeenCalled();
    expect(current).toHaveBeenCalledOnce();
    // Swapping the callback is not a reason to re-arm the native listener.
    expect(native.submitEnabled).toEqual([true]);
  });

  it("releases the native listener when disabled or unmounted", () => {
    const onSubmit = vi.fn();
    const view = renderHook(
      (isEnabled: boolean) => useIosHardwareKeyboardSubmit({ isEnabled, onSubmit }),
      { initialProps: false },
    );
    expect(native.submitListeners.size).toBe(0);
    expect(native.submitEnabled).toEqual([]);

    view.rerender(true);
    expect(native.submitListeners.size).toBe(1);

    view.rerender(false);
    expect(native.submitListeners.size).toBe(0);
    expect(native.submitEnabled).toEqual([true, false]);

    view.rerender(true);
    view.unmount();
    expect(native.submitListeners.size).toBe(0);
    expect(native.submitEnabled).toEqual([true, false, true, false]);
  });
});

describe("useKeyboardVisibility on native", () => {
  it("tracks the keyboard as it opens and closes", () => {
    const view = renderHook(() => useKeyboardVisibility());
    expect(view.result.current).toBe(false);

    emitKeyboard("keyboardWillShow", true);
    expect(view.result.current).toBe(true);

    emitKeyboard("keyboardDidHide", false);
    expect(view.result.current).toBe(false);

    view.unmount();
    expect(keyboardListenerCount()).toBe(0);
  });

  it("reports hidden while disabled, whatever the keyboard is doing", () => {
    native.keyboardVisible = true;
    const view = renderHook((enabled: boolean) => useKeyboardVisibility(enabled), {
      initialProps: false,
    });
    expect(view.result.current).toBe(false);

    view.rerender(true);
    expect(view.result.current).toBe(true);
  });
});
