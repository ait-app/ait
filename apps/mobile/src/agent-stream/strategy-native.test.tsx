/**
 * @vitest-environment jsdom
 */
import React, { act, createRef, type ReactElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { FlatListProps, NativeScrollEvent, NativeSyntheticEvent } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StreamItem } from "@/types/stream";
import type { StreamRenderInput, StreamViewportHandle } from "./strategy";
import { createNativeStreamStrategy } from "./strategy-native";
import { StreamTopOverlayProvider } from "./top-overlay";

const h = vi.hoisted(() => ({
  platform: "ios" as "ios" | "android",
  keyboardShift: 0,
  listProps: null as unknown,
  scrollToOffset: vi.fn(),
  dismissKeyboard: vi.fn(),
  blurTextInput: vi.fn(),
  focusedInput: null as unknown,
}));

// The strategy is a FlatList wired to scroll, layout and content-size callbacks. This
// list renders what the strategy hands it and lets a test fire those callbacks.
vi.mock("react-native", async (importOriginal) => {
  const native = await importOriginal<typeof import("react-native")>();
  const { createElement, forwardRef, useImperativeHandle } = await import("react");
  const FlatList = forwardRef(function HarnessFlatList(
    props: FlatListProps<StreamItem>,
    ref: React.Ref<unknown>,
  ) {
    h.listProps = props;
    useImperativeHandle(ref, () => ({ scrollToOffset: h.scrollToOffset }), []);
    const data = Array.from(props.data ?? []);
    return createElement(
      "div",
      { "data-testid": props.testID, "data-inverted": String(props.inverted) },
      createElement(
        "div",
        { "data-testid": "list-header" },
        props.ListHeaderComponent as ReactNode,
      ),
      data.map((item, index) =>
        createElement(
          "div",
          { key: props.keyExtractor?.(item, index), "data-row": item.id },
          props.renderItem?.({ item, index, separators: {} as never }),
        ),
      ),
      createElement(
        "div",
        { "data-testid": "list-footer" },
        props.ListFooterComponent as ReactNode,
      ),
    );
  });
  return {
    ...native,
    FlatList,
    Platform: {
      ...native.Platform,
      get OS() {
        return h.platform;
      },
    },
    Keyboard: { ...native.Keyboard, dismiss: h.dismissKeyboard },
    TextInput: Object.assign(native.TextInput, {
      State: {
        currentlyFocusedInput: () => h.focusedInput,
        blurTextInput: h.blurTextInput,
      },
    }),
  };
});
vi.mock("@/keyboard/shift", () => ({
  useKeyboardShift: () => ({
    shift: {
      get value() {
        return h.keyboardShift;
      },
    },
  }),
  useKeyboardStreamInset: () =>
    h.platform === "ios"
      ? { contentContainerPaddingBottom: 0, contentInset: { bottom: h.keyboardShift } }
      : { contentContainerPaddingBottom: h.keyboardShift, contentInset: undefined },
}));
vi.mock("@/components/ui/loading-spinner", () => ({ LoadingSpinner: () => null }));

type ScrollEvent = NativeSyntheticEvent<NativeScrollEvent>;

function listProps(): FlatListProps<StreamItem> {
  if (!h.listProps) throw new Error("The list was not rendered");
  return h.listProps as FlatListProps<StreamItem>;
}

function message(id: string): StreamItem {
  return {
    kind: "user_message",
    id,
    text: `Message ${id}`,
    timestamp: new Date("2026-04-20T00:00:00.000Z"),
  };
}

const VIEWPORT_HEIGHT = 600;
const CONTENT_HEIGHT = 3000;

/** A scroll event at `offsetY`; the inverted list rests at offset zero. */
function scrollEvent(offsetY: number, timeMs = 0, contentHeight = CONTENT_HEIGHT): ScrollEvent {
  return {
    timeStamp: timeMs,
    nativeEvent: {
      contentOffset: { x: 0, y: offsetY },
      contentSize: { width: 400, height: contentHeight },
      layoutMeasurement: { width: 400, height: VIEWPORT_HEIGHT },
      timestamp: timeMs,
    },
  } as unknown as ScrollEvent;
}

let root: Root | null = null;
let container: HTMLDivElement | null = null;
let frames = new Map<number, FrameRequestCallback>();
let nextFrameId = 0;

/** Runs queued animation frames, including the ones they schedule, up to `count` rounds. */
function runFrames(count = 12) {
  for (let round = 0; round < count && frames.size > 0; round += 1) {
    const callbacks = [...frames.values()];
    frames.clear();
    act(() => callbacks.forEach((callback) => callback(round * 16)));
  }
}

interface Harness {
  input: StreamRenderInput;
  viewportRef: React.RefObject<StreamViewportHandle | null>;
  onNearBottomChange: ReturnType<typeof vi.fn<(value: boolean) => void>>;
  onNearHistoryStart: ReturnType<typeof vi.fn<() => boolean | Promise<boolean>>>;
  rerender(overrides?: Partial<StreamRenderInput>, topOverlayInset?: number): void;
}

const strategy = createNativeStreamStrategy();

function mount(overrides: Partial<StreamRenderInput> = {}, topOverlayInset = 0): Harness {
  const viewportRef = createRef<StreamViewportHandle | null>();
  const onNearBottomChange = vi.fn<(value: boolean) => void>();
  const onNearHistoryStart = vi.fn<() => boolean | Promise<boolean>>().mockReturnValue(true);
  const harness: Harness = {
    viewportRef,
    onNearBottomChange,
    onNearHistoryStart,
    input: {
      agentId: "agent-1",
      segments: { historyVirtualized: [], historyMounted: [message("m1")], liveHead: [] },
      boundary: { hasVirtualizedHistory: false, hasMountedHistory: true, hasLiveHead: false },
      renderers: {
        renderHistoryVirtualizedRow: (item) => <span>virtualized {item.id}</span>,
        renderHistoryMountedRow: (item) => <span>history {item.id}</span>,
        renderLiveHeadRow: (item) => <span>live {item.id}</span>,
        renderLiveAuxiliary: () => null,
      },
      listEmptyComponent: <span>Nothing here yet</span>,
      viewportRef,
      routeBottomAnchorRequest: null,
      isAuthoritativeHistoryReady: true,
      onNearBottomChange,
      onNearHistoryStart,
      isLoadingOlderHistory: false,
      hasOlderHistory: false,
      olderHistoryProgressKey: null,
      listStyle: null,
      baseListContentContainerStyle: null,
      contentMaxWidth: 820,
      ...overrides,
    },
    rerender(next = {}, inset = topOverlayInset) {
      harness.input = { ...harness.input, ...next };
      act(() =>
        root?.render(
          <StreamTopOverlayProvider value={inset}>
            {strategy.render(harness.input) as ReactElement}
          </StreamTopOverlayProvider>,
        ),
      );
    },
  };
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  harness.rerender();
  return harness;
}

/** Gives the list a measured viewport and content, as the first native layout pass does. */
function measure(contentHeight = CONTENT_HEIGHT) {
  act(() => {
    listProps().onLayout?.({
      nativeEvent: { layout: { x: 0, y: 0, width: 400, height: VIEWPORT_HEIGHT } },
    } as never);
    listProps().onContentSizeChange?.(400, contentHeight);
  });
  runFrames();
}

function scrollTo(offsetY: number, timeMs = 0) {
  act(() => listProps().onScroll?.(scrollEvent(offsetY, timeMs)));
}

/** A user drag from the current position to `offsetY`, released without momentum. */
function dragTo(offsetY: number) {
  act(() => listProps().onScrollBeginDrag?.(scrollEvent(0)));
  scrollTo(offsetY);
  act(() => listProps().onScrollEndDrag?.(scrollEvent(offsetY)));
  runFrames();
}

function testId(id: string): HTMLElement | null {
  return container?.querySelector<HTMLElement>(`[data-testid="${id}"]`) ?? null;
}

beforeEach(() => {
  Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", {
    value: true,
    configurable: true,
  });
  h.platform = "ios";
  h.keyboardShift = 0;
  h.focusedInput = null;
  frames = new Map();
  nextFrameId = 0;
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    nextFrameId += 1;
    frames.set(nextFrameId, callback);
    return nextFrameId;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => {
    frames.delete(id);
  });
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  container?.remove();
  container = null;
  h.listProps = null;
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("native stream strategy ordering", () => {
  it("orders the stream newest-first for its inverted list", () => {
    const items = [message("old"), message("new")];
    expect(strategy.orderTail(items).map((item) => item.id)).toEqual(["new", "old"]);
    expect(strategy.orderHead(items).map((item) => item.id)).toEqual(["new", "old"]);
    expect(items.map((item) => item.id)).toEqual(["old", "new"]);
    expect(strategy.getFlatListInverted()).toBe(true);
    expect(strategy.getFrameChildOrder()).toBe("footer-then-content");
  });

  it("treats the inverted list's zero offset as the bottom", () => {
    const metrics = { contentHeight: 3000, viewportHeight: 600, threshold: 32 };
    expect(strategy.isNearBottom({ ...metrics, offsetY: 32 })).toBe(true);
    expect(strategy.isNearBottom({ ...metrics, offsetY: 33 })).toBe(false);
  });
});

describe("native stream viewport layout", () => {
  it("renders history rows in the list, and the live head and auxiliary in its header", () => {
    mount({
      segments: {
        historyVirtualized: [message("v1")],
        historyMounted: [message("m1")],
        liveHead: [message("live-1")],
      },
      boundary: { hasVirtualizedHistory: true, hasMountedHistory: true, hasLiveHead: true },
      renderers: {
        renderHistoryVirtualizedRow: (item) => <span>virtualized {item.id}</span>,
        renderHistoryMountedRow: (item) => <span>history {item.id}</span>,
        renderLiveHeadRow: (item) => <span>live {item.id}</span>,
        renderLiveAuxiliary: () => <span>working</span>,
      },
    });

    expect(testId("agent-chat-scroll")?.dataset.inverted).toBe("true");
    expect(
      Array.from(container?.querySelectorAll("[data-row]") ?? []).map((row) => row.textContent),
    ).toEqual(["history v1", "history m1"]);
    expect(testId("list-header")?.textContent).toBe("live live-1working");
    expect(container?.textContent).not.toContain("Nothing here yet");
  });

  it("shows the empty component only when there is no history, head or auxiliary", () => {
    const harness = mount({
      segments: { historyVirtualized: [], historyMounted: [], liveHead: [] },
      boundary: { hasVirtualizedHistory: false, hasMountedHistory: false, hasLiveHead: false },
    });
    expect(testId("list-header")?.textContent).toBe("Nothing here yet");

    harness.rerender({
      renderers: { ...harness.input.renderers, renderLiveAuxiliary: () => <span>working</span> },
    });
    expect(testId("list-header")?.textContent).toBe("working");
  });

  it("reserves the floating header's height above the oldest message", () => {
    mount({}, 44);
    const slot = testId("older-history-slot");
    expect(slot?.parentElement?.style.paddingTop).toBe("44px");
    expect(testId("load-older-history-spinner")).toBeNull();
  });

  it("applies the keyboard as a content inset on iOS and as padding on Android", () => {
    h.keyboardShift = 300;
    mount();
    expect(listProps().contentInset).toEqual({ bottom: 300 });
    expect(listProps().scrollIndicatorInsets).toEqual({ bottom: 300 });
    expect(listProps().contentContainerStyle).toEqual([null, { paddingBottom: 0 }]);
    act(() => root?.unmount());

    h.platform = "android";
    mount();
    expect(listProps().contentInset).toBeUndefined();
    expect(listProps().contentContainerStyle).toEqual([null, { paddingBottom: 300 }]);
  });
});

describe("native stream viewport scrolling", () => {
  it("reports whether the reader is near the bottom as they scroll", () => {
    const harness = mount();
    measure();
    harness.onNearBottomChange.mockClear();

    scrollTo(400);
    scrollTo(10);

    expect(harness.onNearBottomChange.mock.calls).toEqual([[false], [true]]);
  });

  it("jumps to the bottom on request, animating only a jump within rendered history", () => {
    const harness = mount();
    measure();
    dragTo(1200);
    h.scrollToOffset.mockClear();
    harness.onNearBottomChange.mockClear();

    act(() => harness.viewportRef.current?.scrollToBottom());
    runFrames();

    // 1200 is inside the overscan the list keeps mounted below a 600pt viewport.
    expect(h.scrollToOffset).toHaveBeenCalledWith({ offset: 0, animated: true });
    expect(harness.onNearBottomChange).toHaveBeenCalledWith(true);

    dragTo(9000);
    h.scrollToOffset.mockClear();
    act(() => harness.viewportRef.current?.scrollToBottom("jump-to-bottom"));
    runFrames();

    expect(h.scrollToOffset).toHaveBeenCalledWith({ offset: 0, animated: false });
  });

  it("drops its viewport handle when it unmounts", () => {
    const harness = mount();
    expect(harness.viewportRef.current).not.toBeNull();

    act(() => root?.unmount());

    expect(harness.viewportRef.current).toBeNull();
  });

  it("follows new content while resting at the bottom, and stops once the reader scrolls away", () => {
    const harness = mount();
    measure();
    h.scrollToOffset.mockClear();

    act(() => listProps().onContentSizeChange?.(400, CONTENT_HEIGHT + 200));
    runFrames();
    expect(h.scrollToOffset).toHaveBeenCalledWith({ offset: 0, animated: false });

    dragTo(1200);
    h.scrollToOffset.mockClear();
    act(() => listProps().onContentSizeChange?.(400, CONTENT_HEIGHT + 400));
    harness.rerender({
      segments: { ...harness.input.segments, liveHead: [message("live-2")] },
    });
    runFrames();

    expect(h.scrollToOffset).not.toHaveBeenCalled();
  });

  it("keeps the bottom pinned through a viewport resize announced by the screen", () => {
    const harness = mount();
    measure();
    h.scrollToOffset.mockClear();

    act(() => harness.viewportRef.current?.prepareForViewportChange());
    act(() =>
      listProps().onLayout?.({
        nativeEvent: { layout: { x: 0, y: 0, width: 400, height: VIEWPORT_HEIGHT - 250 } },
      } as never),
    );
    runFrames();

    expect(h.scrollToOffset).toHaveBeenCalledWith({ offset: 0, animated: false });
  });

  it("leaves Android's visible-content maintenance off only while pinned to the bottom", () => {
    h.platform = "android";
    mount();
    measure();
    expect(listProps().maintainVisibleContentPosition).toBeUndefined();

    dragTo(1200);

    expect(listProps().maintainVisibleContentPosition).toEqual({
      minIndexForVisible: 0,
      autoscrollToTopThreshold: 0,
    });
  });

  it("settles a flick when its momentum ends, and ignores momentum it did not start", () => {
    h.platform = "android";
    mount();
    measure();

    // Android emits momentum-end after a programmatic correction; no gesture owns it.
    act(() => listProps().onMomentumScrollEnd?.(scrollEvent(1200)));
    runFrames();
    expect(listProps().maintainVisibleContentPosition).toBeUndefined();

    act(() => listProps().onScrollBeginDrag?.(scrollEvent(0)));
    scrollTo(1200);
    act(() => listProps().onScrollEndDrag?.(scrollEvent(600)));
    act(() => listProps().onMomentumScrollBegin?.(scrollEvent(600)));
    // Momentum took over, so the deferred drag-end no longer settles the gesture.
    expect(frames.size).toBe(0);
    act(() => listProps().onMomentumScrollEnd?.(scrollEvent(1200)));

    expect(listProps().maintainVisibleContentPosition).toBeDefined();
  });
});

describe("native stream viewport history paging", () => {
  // Offset at which the reader is at the visual top of the inverted list.
  const HISTORY_START_OFFSET = CONTENT_HEIGHT - VIEWPORT_HEIGHT;
  const pagedHistory = { hasOlderHistory: true, olderHistoryProgressKey: "page-1" };

  it("loads older history when a drag reaches the start, and shows a spinner meanwhile", () => {
    const harness = mount(pagedHistory);
    measure();
    scrollTo(HISTORY_START_OFFSET);
    // Reaching the start by layout alone does not page; the reader has to move.
    expect(harness.onNearHistoryStart).not.toHaveBeenCalled();

    act(() => listProps().onScrollBeginDrag?.(scrollEvent(HISTORY_START_OFFSET)));

    expect(harness.onNearHistoryStart).toHaveBeenCalledTimes(1);
    expect(testId("load-older-history-spinner")).not.toBeNull();

    // Further scrolling during the load does not request the same page again.
    scrollTo(HISTORY_START_OFFSET - 10);
    expect(harness.onNearHistoryStart).toHaveBeenCalledTimes(1);
  });

  it("pages again once the loaded page has settled and the reader is still at the start", () => {
    const harness = mount(pagedHistory);
    measure();
    scrollTo(HISTORY_START_OFFSET);
    act(() => listProps().onScrollBeginDrag?.(scrollEvent(HISTORY_START_OFFSET)));
    harness.rerender({ isLoadingOlderHistory: true });

    // The page arrives: the progress key moves on and the content grows above the reader.
    harness.rerender({ isLoadingOlderHistory: false, olderHistoryProgressKey: "page-2" });
    expect(testId("load-older-history-spinner")).not.toBeNull();
    runFrames();

    expect(harness.onNearHistoryStart).toHaveBeenCalledTimes(2);
  });

  it("hides the spinner when the loader declines to start", async () => {
    const harness = mount(pagedHistory);
    harness.onNearHistoryStart.mockResolvedValue(false);
    measure();
    scrollTo(HISTORY_START_OFFSET);

    await act(async () => {
      listProps().onScrollBeginDrag?.(scrollEvent(HISTORY_START_OFFSET));
    });

    expect(harness.onNearHistoryStart).toHaveBeenCalledTimes(1);
    expect(testId("load-older-history-spinner")).toBeNull();
  });

  it("does not page when there is no older history or the reader is far from the start", () => {
    const withoutOlder = mount({ hasOlderHistory: false, olderHistoryProgressKey: "page-1" });
    measure();
    scrollTo(HISTORY_START_OFFSET);
    act(() => listProps().onScrollBeginDrag?.(scrollEvent(HISTORY_START_OFFSET)));
    expect(withoutOlder.onNearHistoryStart).not.toHaveBeenCalled();
    act(() => root?.unmount());

    const farFromStart = mount(pagedHistory);
    measure();
    scrollTo(200);
    act(() => listProps().onScrollBeginDrag?.(scrollEvent(200)));
    expect(farFromStart.onNearHistoryStart).not.toHaveBeenCalled();
  });

  it("forgets an in-flight page when the list moves to another agent", () => {
    const harness = mount(pagedHistory);
    measure();
    scrollTo(HISTORY_START_OFFSET);
    act(() => listProps().onScrollBeginDrag?.(scrollEvent(HISTORY_START_OFFSET)));
    expect(testId("load-older-history-spinner")).not.toBeNull();

    harness.rerender({ agentId: "agent-2" });

    expect(testId("load-older-history-spinner")).toBeNull();
  });
});

describe("native stream viewport keyboard dismissal", () => {
  /** A fast downward flick: 300 points in 100ms. */
  function flick() {
    act(() => listProps().onScrollBeginDrag?.(scrollEvent(0, 1_000)));
    scrollTo(150, 1_050);
    act(() => listProps().onScrollEndDrag?.(scrollEvent(300, 1_100)));
  }

  it("dismisses an open software keyboard on a fast flick, blurring the focused input", () => {
    h.keyboardShift = 280;
    h.focusedInput = { id: "composer" };
    mount();
    measure();

    flick();

    expect(h.blurTextInput).toHaveBeenCalledWith(h.focusedInput);
    expect(h.dismissKeyboard).toHaveBeenCalledTimes(1);
  });

  it("leaves focus alone when no software keyboard is taking space", () => {
    h.keyboardShift = 0;
    h.focusedInput = { id: "composer" };
    mount();
    measure();

    flick();

    expect(h.blurTextInput).not.toHaveBeenCalled();
    expect(h.dismissKeyboard).not.toHaveBeenCalled();
  });

  it("does not dismiss on a slow drag", () => {
    h.keyboardShift = 280;
    mount();
    measure();

    act(() => listProps().onScrollBeginDrag?.(scrollEvent(0, 1_000)));
    scrollTo(20, 1_200);
    act(() => listProps().onScrollEndDrag?.(scrollEvent(40, 1_400)));

    expect(h.dismissKeyboard).not.toHaveBeenCalled();
  });
});
