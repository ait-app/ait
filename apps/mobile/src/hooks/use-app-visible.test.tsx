/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => ({
  native: false,
  appState: "active",
  appStateListeners: new Set<() => void>(),
}));

vi.mock("react-native", () => ({
  AppState: {
    get currentState() {
      return env.appState;
    },
    addEventListener: (_event: string, listener: () => void) => {
      env.appStateListeners.add(listener);
      return { remove: () => env.appStateListeners.delete(listener) };
    },
  },
}));
vi.mock("@/constants/platform", () => ({
  get isWeb() {
    return !env.native;
  },
  get isNative() {
    return env.native;
  },
}));

let windowFocused = true;

function setWindowFocused(focused: boolean): void {
  windowFocused = focused;
  act(() => {
    window.dispatchEvent(new Event(focused ? "focus" : "blur"));
  });
}

function setDocumentVisible(visible: boolean): void {
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    value: visible ? "visible" : "hidden",
  });
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
}

function setAppState(state: string): void {
  env.appState = state;
  act(() => {
    for (const listener of env.appStateListeners) listener();
  });
}

/** The module tracks visibility from import time, so each test loads a fresh copy. */
async function loadHooks() {
  vi.resetModules();
  return import("./use-app-visible");
}

beforeEach(() => {
  env.native = false;
  env.appState = "active";
  env.appStateListeners.clear();
  windowFocused = true;
  vi.spyOn(document, "hasFocus").mockImplementation(() => windowFocused);
  Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("app visibility hooks", () => {
  it("separates a visible tab from one the user is actively looking at", async () => {
    const { useAppActivelyVisible, useAppVisible } = await loadHooks();
    const view = renderHook(() => ({ visible: useAppVisible(), active: useAppActivelyVisible() }));
    expect(view.result.current).toEqual({ visible: true, active: true });

    // Another window took focus: the tab is still on screen but not being used.
    setWindowFocused(false);
    expect(view.result.current).toEqual({ visible: true, active: false });

    setDocumentVisible(false);
    expect(view.result.current).toEqual({ visible: false, active: false });

    setDocumentVisible(true);
    setWindowFocused(true);
    expect(view.result.current).toEqual({ visible: true, active: true });
  });

  it("follows the app state reported by the platform", async () => {
    const { useAppActivelyVisible, useAppVisible } = await loadHooks();
    const view = renderHook(() => ({ visible: useAppVisible(), active: useAppActivelyVisible() }));

    setAppState("background");
    expect(view.result.current).toEqual({ visible: false, active: false });

    setAppState("active");
    expect(view.result.current).toEqual({ visible: true, active: true });
  });

  it("reflects a change that happened while nothing was mounted", async () => {
    const { useAppActivelyVisible, useAppVisible } = await loadHooks();
    const first = renderHook(() => useAppVisible());
    first.unmount();

    setDocumentVisible(false);

    const second = renderHook(() => ({
      visible: useAppVisible(),
      active: useAppActivelyVisible(),
    }));
    expect(second.result.current).toEqual({ visible: false, active: false });
  });

  it("starts from the state at load time", async () => {
    windowFocused = false;
    const { useAppActivelyVisible, useAppVisible } = await loadHooks();

    const view = renderHook(() => ({ visible: useAppVisible(), active: useAppActivelyVisible() }));

    expect(view.result.current).toEqual({ visible: true, active: false });
  });

  it("ignores window focus and tab visibility on a phone", async () => {
    env.native = true;
    const { useAppActivelyVisible, useAppVisible } = await loadHooks();
    const view = renderHook(() => ({ visible: useAppVisible(), active: useAppActivelyVisible() }));

    setWindowFocused(false);
    setDocumentVisible(false);
    expect(view.result.current).toEqual({ visible: true, active: true });

    setAppState("inactive");
    expect(view.result.current).toEqual({ visible: false, active: false });
  });
});
