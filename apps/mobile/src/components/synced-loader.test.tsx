/** @vitest-environment jsdom */
import React from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RetainedPanelActiveContext } from "@/hooks/use-retained-panel-active";
import { SyncedLoader } from "./synced-loader";

const motion = vi.hoisted(() => ({ reduced: false }));
const clockMode = vi.hoisted(() => ({ native: false }));

vi.mock("@/components/synced-loader-clock", async () => {
  const native = await vi.importActual<typeof import("./synced-loader-clock")>(
    "./synced-loader-clock.ts",
  );
  const web = await vi.importActual<typeof import("./synced-loader-clock.web")>(
    "./synced-loader-clock.web.ts",
  );
  return {
    useSyncedLoaderStep: (active: boolean, reduced: boolean) =>
      (clockMode.native ? native : web).useSyncedLoaderStep(active, reduced),
  };
});

// Shared values that notify listeners and re-render their readers, standing in for the UI thread.
vi.mock("react-native-reanimated", async () => {
  const { View } = await import("react-native");
  const { useMemo, useState } = await import("react");
  function makeMutable<T>(initial: T, onChange?: () => void) {
    let current = initial;
    const listeners = new Map<number, (value: T) => void>();
    return {
      get value() {
        return current;
      },
      set value(next: T) {
        if (current === next) return;
        current = next;
        onChange?.();
        for (const listener of listeners.values()) listener(next);
      },
      addListener: (id: number, listener: (value: T) => void) => listeners.set(id, listener),
      removeListener: (id: number) => listeners.delete(id),
    };
  }
  return {
    default: { View },
    makeMutable,
    useAnimatedStyle: (factory: () => unknown) => factory(),
    useReducedMotion: () => motion.reduced,
    useSharedValue: <T,>(initial: T) => {
      const [, setVersion] = useState(0);
      return useMemo(() => makeMutable(initial, () => setVersion((version) => version + 1)), []);
    },
  };
});
vi.mock("react-native-worklets", () => ({
  scheduleOnUI: <Args extends unknown[]>(worklet: (...args: Args) => void, ...args: Args) =>
    worklet(...args),
}));

const STEP_MS = 950 / 6;
const STEP_0 = ["1", "0", "0.78", "0", "0.56", "0.34"];
const STEP_1 = ["0.78", "1", "0.56", "0", "0.34", "0"];
const STEP_3 = ["0.34", "0.56", "0", "0.78", "0", "1"];

function dots(container: HTMLElement): HTMLElement[] {
  const grid = container.firstElementChild?.firstElementChild as HTMLElement;
  return Array.from(grid.children) as HTMLElement[];
}

function opacities(container: HTMLElement): string[] {
  return dots(container).map((dot) => dot.style.opacity);
}

function advance(ms: number) {
  act(() => {
    vi.advanceTimersByTime(ms); // virtual time
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(950 * 1000);
  motion.reduced = false;
  clockMode.native = false;
});

afterEach(() => {
  cleanup();
  // Let the shared clock notice that no loader is left and stop.
  vi.advanceTimersByTime(50); // virtual time
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe.each(["native", "web"])("synced loader (%s)", (platform) => {
  beforeEach(() => {
    clockMode.native = platform === "native";
  });
  it("draws six dots in a two-column grid that fills the requested size", () => {
    const { container } = render(<SyncedLoader size={20} color="#ff0000" />);
    const box = container.firstElementChild as HTMLElement;
    const grid = box.firstElementChild as HTMLElement;
    expect(box.style.width).toBe("20px");
    expect(box.style.height).toBe("20px");
    // gap = round(20 * 0.12) = 2, dot = (20 - 2 * 2) / 3
    const dot = 16 / 3;
    expect(Number.parseFloat(grid.style.height)).toBeCloseTo(20);
    expect(Number.parseFloat(grid.style.width)).toBeCloseTo(dot * 2 + 2);

    const all = dots(container);
    expect(all).toHaveLength(6);
    expect(all.every((element) => element.style.backgroundColor === "rgb(255, 0, 0)")).toBe(true);
    expect(all.map((element) => Number.parseFloat(element.style.left))).toEqual([
      0,
      expect.closeTo(dot + 2),
      0,
      expect.closeTo(dot + 2),
      0,
      expect.closeTo(dot + 2),
    ]);
    expect(Number.parseFloat(all[4]!.style.top)).toBeCloseTo((dot + 2) * 2);
  });

  it("never draws dots smaller than two points", () => {
    const { container } = render(<SyncedLoader size={4} color="#000" />);
    expect(dots(container)[0]?.style.width).toBe("2px");
  });

  it("advances the dot pattern with the clock", () => {
    const { container } = render(<SyncedLoader color="#000" />);
    expect(opacities(container)).toEqual(STEP_0);
    advance(STEP_MS + 20);
    expect(opacities(container)).toEqual(STEP_1);
    advance(STEP_MS * 2);
    expect(opacities(container)).toEqual(STEP_3);
  });

  it("keeps every loader on the same frame, whenever it mounted", () => {
    const first = render(<SyncedLoader color="#000" />);
    advance(STEP_MS + 20);
    const second = render(<SyncedLoader color="#000" />);
    expect(opacities(second.container)).toEqual(opacities(first.container));
    advance(STEP_MS * 2);
    expect(opacities(first.container)).toEqual(STEP_3);
    expect(opacities(second.container)).toEqual(STEP_3);
  });

  it("freezes while its retained panel is inactive and catches up when it returns", () => {
    const tree = (active: boolean) => (
      <RetainedPanelActiveContext value={active}>
        <SyncedLoader color="#000" />
      </RetainedPanelActiveContext>
    );
    const view = render(tree(true));
    advance(STEP_MS + 20);
    expect(opacities(view.container)).toEqual(STEP_1);

    view.rerender(tree(false));
    advance(STEP_MS * 2);
    expect(opacities(view.container)).toEqual(STEP_1);

    view.rerender(tree(true));
    expect(opacities(view.container)).toEqual(STEP_3);
  });

  it("restarts the shared clock for a loader mounted after all others left", () => {
    const first = render(<SyncedLoader color="#000" />);
    first.unmount();
    advance(STEP_MS + 20);
    expect(vi.getTimerCount()).toBe(0);

    const second = render(<SyncedLoader color="#000" />);
    expect(opacities(second.container)).toEqual(STEP_1);
    advance(STEP_MS * 2);
    expect(opacities(second.container)).toEqual(STEP_3);
  });

  it("holds the first frame when reduced motion is on", () => {
    motion.reduced = true;
    vi.setSystemTime(950 * 1000 + STEP_MS * 3 + 20);
    const { container } = render(<SyncedLoader color="#000" />);
    expect(opacities(container)).toEqual(STEP_0);
    advance(STEP_MS * 2);
    expect(opacities(container)).toEqual(STEP_0);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("web loader scheduling", () => {
  function expectPendingWakeups(count: 0 | 1) {
    // jsdom queues a rendering update for the next frame after DOM changes.
    advance(Math.ceil(1000 / 60)); // virtual time
    expect(vi.getTimerCount()).toBe(count);
  }

  it("shares six step wakeups per cycle instead of polling every display frame", () => {
    const timeout = vi.spyOn(globalThis, "setTimeout");
    const frame = vi.spyOn(globalThis, "requestAnimationFrame");
    const first = render(<SyncedLoader color="#000" />);
    const second = render(<SyncedLoader color="#000" />);
    timeout.mockClear();
    advance(950); // virtual time
    expect(timeout).toHaveBeenCalledTimes(6);
    expect(frame).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(1);
    first.unmount();
    second.unmount();
    expectPendingWakeups(0);
  });

  it("stops when the document is hidden and resynchronizes when visible", () => {
    let visibility = "visible";
    vi.spyOn(document, "visibilityState", "get").mockImplementation(
      () => visibility as DocumentVisibilityState,
    );
    const view = render(<SyncedLoader color="#000" />);
    advance(STEP_MS + 20); // virtual time
    visibility = "hidden";
    act(() => document.dispatchEvent(new Event("visibilitychange")));
    expectPendingWakeups(0);
    advance(STEP_MS * 2); // virtual time
    expect(opacities(view.container)).toEqual(STEP_1);
    visibility = "visible";
    act(() => document.dispatchEvent(new Event("visibilitychange")));
    expect(opacities(view.container)).toEqual(STEP_3);
    expectPendingWakeups(1);
  });

  it("removes its visibility listener when the last hidden loader leaves", () => {
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    const remove = vi.spyOn(document, "removeEventListener");
    const view = render(<SyncedLoader color="#000" />);
    expectPendingWakeups(0);
    view.unmount();
    expect(remove).toHaveBeenCalledWith("visibilitychange", expect.any(Function));
    expectPendingWakeups(0);
  });
});
