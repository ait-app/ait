// @vitest-environment jsdom
import React from "react";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { usePanelStore, type MobilePanelView } from "@/stores/panel-store";

const WIDTH = 300;

interface Touch {
  absoluteX: number;
  absoluteY: number;
}

interface StateManager {
  activate: ReturnType<typeof vi.fn>;
  fail: ReturnType<typeof vi.fn>;
}

interface FakePan {
  ref: { current: unknown } | null;
  simultaneousWith: { current: unknown } | null;
  isEnabled: boolean | undefined;
  manual: boolean | undefined;
  touchesDown: (event: { changedTouches: Touch[] }) => void;
  touchesMove: (
    event: { changedTouches: Touch[]; numberOfTouches: number },
    stateManager: StateManager,
  ) => void;
  start: () => void;
  update: (event: { translationX: number }) => void;
  end: (event: { translationX: number; velocityX: number }, success: boolean) => void;
}

const h = vi.hoisted(() => {
  const reactions = new Set<() => void>();
  const pending: Array<() => void> = [];
  const state = { instant: true, web: false };
  function makeShared<T>(initial: T) {
    let current = initial;
    const apply = (next: T) => {
      current = next;
      for (const reaction of reactions) reaction();
    };
    return {
      get value(): T {
        return current;
      },
      set value(next: T) {
        const timing = next as unknown as { timingTo?: T } | null;
        if (timing && typeof timing === "object" && "timingTo" in timing) {
          const settle = () => apply(timing.timingTo as T);
          if (state.instant) settle();
          else pending.push(settle);
          return;
        }
        apply(next);
      },
    };
  }
  return {
    reactions,
    pending,
    state,
    makeShared,
    timings: [] as Array<{ to: number; duration: number }>,
    cancelAnimation: null as unknown as (value: unknown) => void,
    dismissKeyboard: null as unknown as () => void,
    scroll: null as {
      isAnyScrolledRight: { value: boolean };
      activeGestureStartedScrolled: { value: boolean };
    } | null,
    systemBack: null as unknown,
  };
});

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: { getItem: async () => null, setItem: async () => {} },
}));
vi.mock("react-native", async (importOriginal) => {
  const original = await importOriginal<typeof import("react-native")>();
  return {
    ...original,
    useWindowDimensions: () => ({ width: 300, height: 600, scale: 1, fontScale: 1 }),
    Keyboard: { ...original.Keyboard, dismiss: () => h.dismissKeyboard() },
  };
});
vi.mock("react-native-gesture-handler", () => ({
  Gesture: {
    Pan: () => {
      const pan: Record<string, unknown> = { ref: null, simultaneousWith: null };
      const chain =
        (apply: (value: never) => void) =>
        (value: never): unknown => {
          apply(value);
          return pan;
        };
      Object.assign(pan, {
        withRef: chain((ref) => (pan.ref = ref)),
        simultaneousWithExternalGesture: chain((ref) => (pan.simultaneousWith = ref)),
        enabled: chain((value) => (pan.isEnabled = value)),
        manualActivation: chain((value) => (pan.manual = value)),
        onTouchesDown: chain((handler) => (pan.touchesDown = handler)),
        onTouchesMove: chain((handler) => (pan.touchesMove = handler)),
        onStart: chain((handler) => (pan.start = handler)),
        onUpdate: chain((handler) => (pan.update = handler)),
        onEnd: chain((handler) => (pan.end = handler)),
      });
      return pan;
    },
  },
}));
vi.mock("react-native-reanimated", async () => {
  const { useEffect, useRef } = await import("react");
  return {
    useSharedValue: <T,>(initial: T) => {
      const ref = useRef<ReturnType<typeof h.makeShared<T>> | null>(null);
      ref.current ??= h.makeShared(initial);
      return ref.current;
    },
    // Runs the reaction whenever a shared value is written, as the UI runtime would.
    useAnimatedReaction: <T,>(prepare: () => T, react: (value: T) => void, deps: unknown[]) => {
      useEffect(() => {
        const run = () => react(prepare());
        h.reactions.add(run);
        return () => {
          h.reactions.delete(run);
        };
        // oxlint-disable-next-line react-hooks/exhaustive-deps -- mirrors the hook's own dependency list
      }, deps);
    },
    withTiming: (to: number, config: { duration: number }) => {
      h.timings.push({ to, duration: config.duration });
      return { timingTo: to };
    },
    cancelAnimation: (value: unknown) => h.cancelAnimation(value),
    Easing: { bezier: () => (progress: number) => progress },
  };
});
vi.mock("react-native-worklets", () => ({
  scheduleOnRN: (callback: (...args: unknown[]) => void, ...args: unknown[]) => callback(...args),
  scheduleOnUI: (callback: (...args: unknown[]) => void, ...args: unknown[]) => callback(...args),
}));
vi.mock("@/constants/platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/constants/platform")>()),
  get isWeb() {
    return h.state.web;
  },
  get isNative() {
    return !h.state.web;
  },
}));
vi.mock("@/contexts/horizontal-scroll-context", () => ({
  useHorizontalScrollOptional: () => h.scroll,
}));
vi.mock("./system-back", () => ({
  useSystemPanelBack: (input: unknown) => {
    h.systemBack = input;
  },
}));

const {
  useCloseAgentListGesture,
  useCloseFileExplorerGesture,
  useFileExplorerCloseGestureRef,
  useOpenAgentListGesture,
  useOpenFileExplorerGesture,
} = await import("./gestures");
const {
  MobilePanelsProvider,
  useBlockMobilePanelOpenGestures,
  useIsMobilePanelActive,
  useMobilePanelsRuntime,
} = await import("./provider");

function select(target: MobilePanelView): void {
  usePanelStore.setState((state) => ({
    mobilePanel: { target, revision: state.mobilePanel.revision + 1 },
  }));
}

function selected(): MobilePanelView {
  return usePanelStore.getState().mobilePanel.target;
}

/** Renders a hook inside the provider, next to the runtime and the published active panel. */
function mount<T>(useSubject: () => T) {
  return renderHook(
    () => {
      const subject = useSubject();
      const runtime = useMobilePanelsRuntime();
      const active = (["agent", "agent-list", "file-explorer"] as const).filter((panel) =>
        // oxlint-disable-next-line react-hooks/rules-of-hooks -- fixed three-element list
        useIsMobilePanelActive(panel),
      );
      return { subject, runtime, active: active[0] };
    },
    { wrapper: MobilePanelsProvider },
  );
}

function pan(gesture: unknown): FakePan {
  return gesture as FakePan;
}

function stateManager(): StateManager {
  return { activate: vi.fn(), fail: vi.fn() };
}

/** A one-finger drag from `from` to `to`, as far as deciding whether the pan activates. */
function drag(gesture: FakePan, from: Touch, to: Touch): StateManager {
  const manager = stateManager();
  gesture.touchesDown({ changedTouches: [from] });
  gesture.touchesMove({ changedTouches: [to], numberOfTouches: 1 }, manager);
  return manager;
}

function finishAnimations(): void {
  act(() => {
    for (const settle of h.pending.splice(0)) settle();
  });
}

beforeEach(() => {
  vi.stubGlobal("React", React);
  h.reactions.clear();
  h.pending.length = 0;
  h.timings.length = 0;
  h.state.instant = true;
  h.state.web = false;
  h.cancelAnimation = vi.fn();
  h.dismissKeyboard = vi.fn();
  h.scroll = null;
  h.systemBack = null;
  usePanelStore.setState({ mobilePanel: { target: "agent", revision: 0 } });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("MobilePanelsProvider", () => {
  it("refuses to hand out its runtime outside the provider", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});

    expect(() => renderHook(() => useMobilePanelsRuntime())).toThrow(
      "useMobilePanelsRuntime must be used within MobilePanelsProvider",
    );
  });

  it("starts on the panel the store has selected", () => {
    usePanelStore.setState({ mobilePanel: { target: "agent-list", revision: 3 } });
    const { result } = mount(() => null);

    expect(result.current.active).toBe("agent-list");
    expect(result.current.runtime.position.value).toBe(-1);
    expect(result.current.runtime.windowWidth).toBe(WIDTH);
  });

  it("slides to a newly selected panel and activates it only once the slide lands", () => {
    h.state.instant = false;
    const { result } = mount(() => null);

    act(() => select("file-explorer"));

    expect(h.timings).toEqual([{ to: 1, duration: 220 }]);
    expect(result.current.active).toBe("agent");
    expect(result.current.runtime.position.value).toBe(0);

    finishAnimations();

    expect(result.current.active).toBe("file-explorer");
    expect(result.current.runtime.position.value).toBe(1);
  });

  it("dismisses the keyboard when a side panel takes over on native, not for the agent", () => {
    mount(() => null);

    act(() => select("agent-list"));
    expect(h.dismissKeyboard).toHaveBeenCalledTimes(1);

    act(() => select("agent"));
    expect(h.dismissKeyboard).toHaveBeenCalledTimes(1);
  });

  it("leaves the keyboard alone on web", () => {
    h.state.web = true;
    const { result } = mount(() => null);

    act(() => select("agent-list"));

    expect(result.current.active).toBe("agent-list");
    expect(h.dismissKeyboard).not.toHaveBeenCalled();
  });

  it("does not activate a panel the selection has already moved away from", () => {
    h.state.instant = false;
    const { result } = mount(() => null);

    act(() => select("agent-list"));
    act(() => select("agent"));
    finishAnimations();

    expect(result.current.active).toBe("agent");
    expect(result.current.runtime.position.value).toBe(0);
    expect(h.dismissKeyboard).not.toHaveBeenCalled();
  });

  it("ignores store changes that do not touch the mobile selection", () => {
    mount(() => null);

    act(() => {
      usePanelStore.setState({});
    });

    expect(h.timings).toEqual([]);
  });

  it("stops following the store once it unmounts", () => {
    const { unmount } = mount(() => null);
    unmount();

    select("agent-list");

    expect(h.timings).toEqual([]);
  });

  it("blocks open gestures while any blocker is active", () => {
    const { result } = mount(() => null);
    const { runtime } = result.current;
    const sheet = Symbol("sheet");
    const menu = Symbol("menu");

    act(() => {
      runtime.setOpenGestureBlocked(sheet, true);
      runtime.setOpenGestureBlocked(menu, true);
    });
    expect(runtime.openGesturesBlocked.value).toBe(true);

    act(() => runtime.setOpenGestureBlocked(sheet, false));
    expect(runtime.openGesturesBlocked.value).toBe(true);

    act(() => runtime.setOpenGestureBlocked(menu, false));
    expect(runtime.openGesturesBlocked.value).toBe(false);
  });

  it("blocks and releases open gestures through the hook", () => {
    const { result, rerender, unmount } = renderHook(
      (blocked: boolean) => {
        useBlockMobilePanelOpenGestures(blocked);
        return useMobilePanelsRuntime();
      },
      { wrapper: MobilePanelsProvider, initialProps: true },
    );
    const runtime = result.current;
    expect(runtime.openGesturesBlocked.value).toBe(true);

    rerender(false);
    expect(runtime.openGesturesBlocked.value).toBe(false);

    rerender(true);
    unmount();
    expect(runtime.openGesturesBlocked.value).toBe(false);
  });
});

describe("opening the agent list by swiping", () => {
  const start = { absoluteX: 5, absoluteY: 100 };

  it("configures a manually activated pan on the left-open ref and wires system Back", () => {
    h.scroll = {
      isAnyScrolledRight: { value: false },
      activeGestureStartedScrolled: { value: false },
    };
    const { result } = mount(() => useOpenAgentListGesture(true));
    const gesture = pan(result.current.subject);

    expect(gesture.ref).toBe(result.current.runtime.leftOpenGestureRef);
    expect(gesture.isEnabled).toBe(true);
    expect(gesture.manual).toBe(true);
    expect(h.systemBack).toMatchObject({
      enabled: true,
      fileExplorerOpener: result.current.runtime.fileExplorerOpener,
      openGesturesBlocked: result.current.runtime.openGesturesBlocked,
      scrolledRight: h.scroll.isAnyScrolledRight,
    });
  });

  it("passes the disabled state to the pan", () => {
    const { result } = mount(() => useOpenAgentListGesture(false));

    expect(pan(result.current.subject).isEnabled).toBe(false);
  });

  it("activates on a rightward drag", () => {
    const { result } = mount(() => useOpenAgentListGesture(true));

    const manager = drag(pan(result.current.subject), start, { absoluteX: 30, absoluteY: 102 });

    expect(manager.activate).toHaveBeenCalledTimes(1);
    expect(manager.fail).not.toHaveBeenCalled();
  });

  it("keeps waiting while the drag is too short to tell", () => {
    const { result } = mount(() => useOpenAgentListGesture(true));

    const manager = drag(pan(result.current.subject), start, { absoluteX: 12, absoluteY: 101 });

    expect(manager.activate).not.toHaveBeenCalled();
    expect(manager.fail).not.toHaveBeenCalled();
  });

  it.each([
    ["a vertical drag", { absoluteX: 8, absoluteY: 160 }],
    ["a leftward drag", { absoluteX: -20, absoluteY: 100 }],
  ])("gives way to %s", (_name, to) => {
    const { result } = mount(() => useOpenAgentListGesture(true));

    const manager = drag(pan(result.current.subject), start, to);

    expect(manager.fail).toHaveBeenCalledTimes(1);
    expect(manager.activate).not.toHaveBeenCalled();
  });

  it("gives way to a second finger and to a move that carries no touch", () => {
    const { result } = mount(() => useOpenAgentListGesture(true));
    const gesture = pan(result.current.subject);
    const twoFingers = stateManager();
    const noTouch = stateManager();

    gesture.touchesDown({ changedTouches: [] });
    gesture.touchesMove(
      { changedTouches: [{ absoluteX: 40, absoluteY: 100 }], numberOfTouches: 2 },
      twoFingers,
    );
    gesture.touchesMove({ changedTouches: [], numberOfTouches: 1 }, noTouch);

    expect(twoFingers.fail).toHaveBeenCalledTimes(1);
    expect(noTouch.fail).toHaveBeenCalledTimes(1);
  });

  it("gives way while open gestures are blocked", () => {
    const { result } = mount(() => useOpenAgentListGesture(true));
    act(() => result.current.runtime.setOpenGestureBlocked(Symbol("sheet"), true));

    const manager = drag(pan(result.current.subject), start, { absoluteX: 30, absoluteY: 100 });

    expect(manager.fail).toHaveBeenCalledTimes(1);
  });

  it("gives way to content that is scrolled horizontally", () => {
    h.scroll = {
      isAnyScrolledRight: { value: true },
      activeGestureStartedScrolled: { value: false },
    };
    const { result } = mount(() => useOpenAgentListGesture(true));

    const manager = drag(pan(result.current.subject), start, { absoluteX: 30, absoluteY: 100 });

    expect(manager.fail).toHaveBeenCalledTimes(1);
  });

  it("gives way while another panel is open", () => {
    usePanelStore.setState({ mobilePanel: { target: "file-explorer", revision: 1 } });
    const { result } = mount(() => useOpenAgentListGesture(true));

    const manager = drag(pan(result.current.subject), start, { absoluteX: 30, absoluteY: 100 });

    expect(manager.fail).toHaveBeenCalledTimes(1);
  });

  it("starts only from the left edge on web", () => {
    h.state.web = true;
    const { result } = mount(() => useOpenAgentListGesture(true));
    const gesture = pan(result.current.subject);

    const fromMiddle = drag(
      gesture,
      { absoluteX: 80, absoluteY: 100 },
      { absoluteX: 110, absoluteY: 100 },
    );
    const fromEdge = drag(gesture, start, { absoluteX: 30, absoluteY: 100 });

    expect(fromMiddle.fail).toHaveBeenCalledTimes(1);
    expect(fromEdge.activate).toHaveBeenCalledTimes(1);
  });

  it("follows the finger, then opens the list when dragged past a third of the screen", () => {
    const { result } = mount(() => useOpenAgentListGesture(true));
    const gesture = pan(result.current.subject);
    const { runtime } = result.current;

    act(() => gesture.start());
    expect(h.cancelAnimation).toHaveBeenCalledWith(runtime.position);

    act(() => gesture.update({ translationX: 150 }));
    expect(runtime.position.value).toBe(-0.5);

    const midDrag = stateManager();
    gesture.touchesMove(
      { changedTouches: [{ absoluteX: 5, absoluteY: 400 }], numberOfTouches: 1 },
      midDrag,
    );
    expect(midDrag.fail).not.toHaveBeenCalled();

    act(() => gesture.update({ translationX: 900 }));
    expect(runtime.position.value).toBe(-1);

    act(() => gesture.end({ translationX: 101, velocityX: 0 }, true));

    expect(selected()).toBe("agent-list");
    expect(result.current.active).toBe("agent-list");
  });

  it("opens on a fast fling even when the drag was short", () => {
    const { result } = mount(() => useOpenAgentListGesture(true));
    const gesture = pan(result.current.subject);

    act(() => gesture.start());
    act(() => gesture.end({ translationX: 20, velocityX: 501 }, true));

    expect(selected()).toBe("agent-list");
  });

  it("springs back when the drag ends short or is cancelled", () => {
    const { result } = mount(() => useOpenAgentListGesture(true));
    const gesture = pan(result.current.subject);
    const { runtime } = result.current;

    act(() => gesture.start());
    act(() => gesture.update({ translationX: 60 }));
    act(() => gesture.end({ translationX: 60, velocityX: 0 }, true));

    expect(selected()).toBe("agent");
    expect(runtime.position.value).toBe(0);

    act(() => gesture.start());
    act(() => gesture.update({ translationX: 200 }));
    act(() => gesture.end({ translationX: 200, velocityX: 900 }, false));

    expect(selected()).toBe("agent");
    expect(runtime.position.value).toBe(0);
  });

  it("drops a drag that a panel selection overtook", () => {
    const { result } = mount(() => useOpenAgentListGesture(true));
    const gesture = pan(result.current.subject);
    const { runtime } = result.current;

    act(() => gesture.start());
    act(() => select("file-explorer"));
    act(() => gesture.update({ translationX: 150 }));
    act(() => gesture.end({ translationX: 290, velocityX: 0 }, true));

    expect(selected()).toBe("file-explorer");
    expect(runtime.position.value).toBe(1);
  });

  it("does not move for a drag that never began", () => {
    usePanelStore.setState({ mobilePanel: { target: "agent-list", revision: 1 } });
    const { result } = mount(() => useOpenAgentListGesture(true));
    const gesture = pan(result.current.subject);

    act(() => gesture.start());
    act(() => gesture.update({ translationX: 150 }));
    act(() => gesture.end({ translationX: 290, velocityX: 0 }, true));

    expect(h.cancelAnimation).not.toHaveBeenCalled();
    expect(result.current.runtime.position.value).toBe(-1);
    expect(selected()).toBe("agent-list");
  });
});

describe("closing the agent list by swiping", () => {
  beforeEach(() => {
    usePanelStore.setState({ mobilePanel: { target: "agent-list", revision: 1 } });
  });

  it("hands out the left-close ref with its pan", () => {
    const { result } = mount(() => useCloseAgentListGesture());

    expect(result.current.subject.gestureRef).toBe(result.current.runtime.leftCloseGestureRef);
    expect(pan(result.current.subject.gesture).ref).toBe(
      result.current.runtime.leftCloseGestureRef,
    );
    expect(pan(result.current.subject.gesture).manual).toBe(true);
  });

  it("activates on a leftward drag and gives way to a rightward or two-finger one", () => {
    const { result } = mount(() => useCloseAgentListGesture());
    const gesture = pan(result.current.subject.gesture);
    const from = { absoluteX: 200, absoluteY: 100 };

    expect(drag(gesture, from, { absoluteX: 170, absoluteY: 100 }).activate).toHaveBeenCalled();
    expect(drag(gesture, from, { absoluteX: 230, absoluteY: 100 }).fail).toHaveBeenCalled();
    expect(drag(gesture, from, { absoluteX: 195, absoluteY: 101 }).fail).not.toHaveBeenCalled();

    const twoFingers = stateManager();
    gesture.touchesMove(
      { changedTouches: [{ absoluteX: 170, absoluteY: 100 }], numberOfTouches: 2 },
      twoFingers,
    );
    expect(twoFingers.fail).toHaveBeenCalledTimes(1);
  });

  it("gives way while the list is not the open panel", () => {
    usePanelStore.setState({ mobilePanel: { target: "agent", revision: 2 } });
    const { result } = mount(() => useCloseAgentListGesture());

    const manager = drag(
      pan(result.current.subject.gesture),
      { absoluteX: 200, absoluteY: 100 },
      { absoluteX: 170, absoluteY: 100 },
    );

    expect(manager.fail).toHaveBeenCalledTimes(1);
  });

  it("follows the finger and closes the list when dragged far enough", () => {
    const { result } = mount(() => useCloseAgentListGesture());
    const gesture = pan(result.current.subject.gesture);
    const { runtime } = result.current;

    act(() => gesture.start());
    act(() => gesture.update({ translationX: -150 }));
    expect(runtime.position.value).toBe(-0.5);

    const midDrag = stateManager();
    gesture.touchesMove(
      { changedTouches: [{ absoluteX: 10, absoluteY: 100 }], numberOfTouches: 1 },
      midDrag,
    );
    expect(midDrag.activate).not.toHaveBeenCalled();

    act(() => gesture.end({ translationX: -101, velocityX: 0 }, true));

    expect(selected()).toBe("agent");
    expect(result.current.active).toBe("agent");
  });

  it("closes on a fast leftward fling and stays open after a short drag", () => {
    const { result } = mount(() => useCloseAgentListGesture());
    const gesture = pan(result.current.subject.gesture);

    act(() => gesture.start());
    act(() => gesture.end({ translationX: -40, velocityX: 0 }, true));
    expect(selected()).toBe("agent-list");
    expect(result.current.runtime.position.value).toBe(-1);

    act(() => gesture.start());
    act(() => gesture.end({ translationX: -10, velocityX: -501 }, true));
    expect(selected()).toBe("agent");
  });
});

describe("opening the file explorer by swiping", () => {
  const start = { absoluteX: 290, absoluteY: 100 };

  function openExplorer(): void {
    select("file-explorer");
  }

  it("registers how to open the explorer while enabled, and withdraws it afterwards", () => {
    const onOpen = vi.fn();
    const { result, unmount } = mount(() => useOpenFileExplorerGesture({ enabled: true, onOpen }));
    const { runtime } = result.current;
    const gesture = pan(result.current.subject);

    expect(runtime.fileExplorerOpener.current).toBe(onOpen);
    expect(gesture.ref).toBe(runtime.rightOpenGestureRef);
    expect(gesture.simultaneousWith).toBe(runtime.leftOpenGestureRef);
    expect(gesture.isEnabled).toBe(true);

    unmount();
    expect(runtime.fileExplorerOpener.current).toBeNull();
  });

  it("registers nothing while disabled", () => {
    const { result } = mount(() => useOpenFileExplorerGesture({ enabled: false, onOpen: vi.fn() }));

    expect(result.current.runtime.fileExplorerOpener.current).toBeNull();
    expect(pan(result.current.subject).isEnabled).toBe(false);
  });

  it("activates on a leftward drag and gives way otherwise", () => {
    const { result } = mount(() =>
      useOpenFileExplorerGesture({ enabled: true, onOpen: openExplorer }),
    );
    const gesture = pan(result.current.subject);

    expect(drag(gesture, start, { absoluteX: 260, absoluteY: 100 }).activate).toHaveBeenCalled();
    expect(drag(gesture, start, { absoluteX: 320, absoluteY: 100 }).fail).toHaveBeenCalled();

    const noTouch = stateManager();
    gesture.touchesMove({ changedTouches: [], numberOfTouches: 1 }, noTouch);
    expect(noTouch.fail).toHaveBeenCalledTimes(1);

    act(() => result.current.runtime.setOpenGestureBlocked(Symbol("sheet"), true));
    expect(drag(gesture, start, { absoluteX: 260, absoluteY: 100 }).fail).toHaveBeenCalled();
  });

  it("starts only from the right edge on web", () => {
    h.state.web = true;
    const { result } = mount(() =>
      useOpenFileExplorerGesture({ enabled: true, onOpen: openExplorer }),
    );
    const gesture = pan(result.current.subject);

    const fromMiddle = drag(
      gesture,
      { absoluteX: 200, absoluteY: 100 },
      { absoluteX: 170, absoluteY: 100 },
    );
    const fromEdge = drag(gesture, start, { absoluteX: 260, absoluteY: 100 });

    expect(fromMiddle.fail).toHaveBeenCalledTimes(1);
    expect(fromEdge.activate).toHaveBeenCalledTimes(1);
  });

  it("follows the finger and opens the explorer when dragged far enough", () => {
    const onOpen = vi.fn(openExplorer);
    const { result } = mount(() => useOpenFileExplorerGesture({ enabled: true, onOpen }));
    const gesture = pan(result.current.subject);

    act(() => gesture.start());
    act(() => gesture.update({ translationX: -150 }));
    expect(result.current.runtime.position.value).toBe(0.5);

    const midDrag = stateManager();
    gesture.touchesMove(
      { changedTouches: [{ absoluteX: 290, absoluteY: 400 }], numberOfTouches: 1 },
      midDrag,
    );
    expect(midDrag.fail).not.toHaveBeenCalled();

    act(() => gesture.end({ translationX: -101, velocityX: 0 }, true));

    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(selected()).toBe("file-explorer");
    expect(result.current.active).toBe("file-explorer");
  });

  it("opens on a fast leftward fling and springs back after a short drag", () => {
    const onOpen = vi.fn(openExplorer);
    const { result } = mount(() => useOpenFileExplorerGesture({ enabled: true, onOpen }));
    const gesture = pan(result.current.subject);

    act(() => gesture.start());
    act(() => gesture.end({ translationX: -30, velocityX: 0 }, true));
    expect(onOpen).not.toHaveBeenCalled();
    expect(result.current.runtime.position.value).toBe(0);

    act(() => gesture.start());
    act(() => gesture.end({ translationX: -30, velocityX: -501 }, true));
    expect(onOpen).toHaveBeenCalledTimes(1);
  });
});

describe("closing the file explorer by swiping", () => {
  const from = { absoluteX: 60, absoluteY: 100 };

  beforeEach(() => {
    usePanelStore.setState({ mobilePanel: { target: "file-explorer", revision: 1 } });
  });

  it("shares its ref with the explorer's own content", () => {
    const { result } = mount(() => ({
      close: useCloseFileExplorerGesture(),
      ref: useFileExplorerCloseGestureRef(),
    }));

    expect(result.current.subject.close.gestureRef).toBe(result.current.subject.ref);
    expect(pan(result.current.subject.close.gesture).ref).toBe(result.current.subject.ref);
    expect(result.current.subject.ref).toBe(result.current.runtime.rightCloseGestureRef);
  });

  it("activates on a rightward drag and gives way otherwise", () => {
    const { result } = mount(() => useCloseFileExplorerGesture());
    const gesture = pan(result.current.subject.gesture);

    expect(drag(gesture, from, { absoluteX: 90, absoluteY: 100 }).activate).toHaveBeenCalled();
    expect(drag(gesture, from, { absoluteX: 30, absoluteY: 100 }).fail).toHaveBeenCalled();
    expect(drag(gesture, from, { absoluteX: 65, absoluteY: 101 }).fail).not.toHaveBeenCalled();

    const twoFingers = stateManager();
    gesture.touchesMove(
      { changedTouches: [{ absoluteX: 90, absoluteY: 100 }], numberOfTouches: 2 },
      twoFingers,
    );
    expect(twoFingers.fail).toHaveBeenCalledTimes(1);
  });

  it("gives way to a drag that began on horizontally scrolled content", () => {
    h.scroll = {
      isAnyScrolledRight: { value: false },
      activeGestureStartedScrolled: { value: true },
    };
    const { result } = mount(() => useCloseFileExplorerGesture());

    const manager = drag(pan(result.current.subject.gesture), from, {
      absoluteX: 90,
      absoluteY: 100,
    });

    expect(manager.fail).toHaveBeenCalledTimes(1);
  });

  it("follows the finger and closes the explorer when dragged far enough", () => {
    const { result } = mount(() => useCloseFileExplorerGesture());
    const gesture = pan(result.current.subject.gesture);

    act(() => gesture.start());
    act(() => gesture.update({ translationX: 150 }));
    expect(result.current.runtime.position.value).toBe(0.5);

    const midDrag = stateManager();
    gesture.touchesMove(
      { changedTouches: [{ absoluteX: 10, absoluteY: 100 }], numberOfTouches: 1 },
      midDrag,
    );
    expect(midDrag.fail).not.toHaveBeenCalled();

    act(() => gesture.end({ translationX: 101, velocityX: 0 }, true));

    expect(selected()).toBe("agent");
    expect(result.current.active).toBe("agent");
  });

  it("closes on a fast rightward fling and stays open after a short drag", () => {
    const { result } = mount(() => useCloseFileExplorerGesture());
    const gesture = pan(result.current.subject.gesture);

    act(() => gesture.start());
    act(() => gesture.end({ translationX: 40, velocityX: 0 }, true));
    expect(selected()).toBe("file-explorer");
    expect(result.current.runtime.position.value).toBe(1);

    act(() => gesture.start());
    act(() => gesture.end({ translationX: 10, velocityX: 501 }, true));
    expect(selected()).toBe("agent");
  });
});
