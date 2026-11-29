/** @vitest-environment jsdom */
import type { Virtualizer } from "@tanstack/react-virtual";
import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StreamItem } from "@/types/stream";
import { useScrollToMessage } from "./use-scroll-to-message.web";

const CONTAINER_TOP = 100;
/** The gap the hook leaves between the top of the viewport and the message it lands on. */
const TOP_INSET = 8;

let container: HTMLElement;
let rowOffsets: Map<string, number>;
let frames: Map<number, FrameRequestCallback>;
let nextFrameId: number;

/** jsdom lays nothing out, so each row sits at a set offset inside the scrolled content. */
function mountRow(messageId: string, offset: number) {
  const row = document.createElement("div");
  row.setAttribute("data-message-id", messageId);
  row.getBoundingClientRect = () =>
    ({ top: CONTAINER_TOP + (rowOffsets.get(messageId) ?? 0) - container.scrollTop }) as DOMRect;
  rowOffsets.set(messageId, offset);
  container.append(row);
  return row;
}

function runFrame() {
  const queued = [...frames.values()];
  frames.clear();
  for (const callback of queued) callback(0);
}

function message(id: string, extra: Partial<StreamItem> = {}): StreamItem {
  return {
    kind: "user_message",
    id,
    text: id,
    timestamp: new Date("2026-04-20T00:00:00.000Z"),
    ...extra,
  } as StreamItem;
}

function mount(overrides: { active?: boolean; historyVirtualized?: StreamItem[] } = {}) {
  const calls = {
    scrollToIndex: vi.fn(),
    cancelPendingStickToBottom: vi.fn(),
    setFollowOutput: vi.fn((_: boolean) => true),
    onNearBottomChange: vi.fn(),
  };
  const initialProps = { active: overrides.active ?? true };
  const view = renderHook(
    ({ active }: { active: boolean }) =>
      useScrollToMessage({
        active,
        scrollContainerRef: { current: container },
        rowVirtualizer: { scrollToIndex: calls.scrollToIndex } as unknown as Virtualizer<
          HTMLElement,
          Element
        >,
        historyVirtualized: overrides.historyVirtualized ?? [],
        cancelPendingStickToBottom: calls.cancelPendingStickToBottom,
        setFollowOutput: calls.setFollowOutput,
        onNearBottomChange: calls.onNearBottomChange,
      }),
    { initialProps },
  );
  return { ...view, calls };
}

beforeEach(() => {
  rowOffsets = new Map();
  frames = new Map();
  nextFrameId = 0;
  container = document.createElement("div");
  container.getBoundingClientRect = () => ({ top: CONTAINER_TOP }) as DOMRect;
  Object.defineProperty(container, "clientHeight", { configurable: true, value: 500 });
  Object.defineProperty(container, "scrollHeight", { configurable: true, value: 5_000 });
  document.body.append(container);
  vi.stubGlobal("CSS", { escape: (value: string) => value.replace(/["\\]/g, "\\$&") });
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
    nextFrameId += 1;
    frames.set(nextFrameId, callback);
    return nextFrameId;
  });
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation((id) => {
    frames.delete(id);
  });
});

afterEach(() => {
  container.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("useScrollToMessage", () => {
  it("scrolls a mounted message to the top of the viewport and stops following output", () => {
    mountRow("m1", 0);
    mountRow("m2", 900);
    const { result, calls } = mount();

    result.current.scrollToMessage("m2");

    expect(container.scrollTop).toBe(900 - TOP_INSET);
    expect(calls.cancelPendingStickToBottom).toHaveBeenCalledTimes(1);
    expect(calls.setFollowOutput).toHaveBeenCalledWith(false);
    expect(calls.onNearBottomChange).toHaveBeenCalledWith(false);
    expect(calls.scrollToIndex).not.toHaveBeenCalled();
    expect(result.current.isJumpSettling()).toBe(true);

    // Two frames in which the message holds its position end the settle.
    runFrame();
    expect(result.current.isJumpSettling()).toBe(true);
    runFrame();
    expect(result.current.isJumpSettling()).toBe(false);
    expect(frames.size).toBe(0);
  });

  it("re-lands on the message when content above it changes height while settling", () => {
    mountRow("m2", 900);
    const { result } = mount();
    result.current.scrollToMessage("m2");

    // An image above finishes loading and pushes the message down.
    rowOffsets.set("m2", 1_140);
    runFrame();

    expect(container.scrollTop).toBe(1_140 - TOP_INSET);
    expect(result.current.isJumpSettling()).toBe(true);
  });

  it("asks the virtualizer for a message that is not mounted, then lands on it as it mounts", () => {
    const history = [
      message("m1"),
      message("a1:block:0", { kind: "assistant_message", blockGroupId: "a1" } as never),
      message("a1:block:1", { kind: "assistant_message", blockGroupId: "a1" } as never),
    ];
    const { result, calls } = mount({ historyVirtualized: history });

    result.current.scrollToMessage("a1");

    // An assistant message is addressed by its message id; its first block row is its top.
    expect(calls.scrollToIndex).toHaveBeenCalledWith(1, { align: "start" });
    expect(calls.onNearBottomChange).toHaveBeenCalledWith(false);
    expect(result.current.isJumpSettling()).toBe(true);

    runFrame();
    expect(container.scrollTop).toBe(0);

    mountRow("a1", 2_000);
    runFrame();
    expect(container.scrollTop).toBe(2_000 - TOP_INSET);
  });

  it("does not start a jump to a message it cannot find", () => {
    mountRow("m1", 0);
    const { result, calls } = mount({ historyVirtualized: [message("m1")] });

    result.current.scrollToMessage("missing");

    expect(calls.scrollToIndex).not.toHaveBeenCalled();
    expect(calls.onNearBottomChange).not.toHaveBeenCalled();
    expect(result.current.isJumpSettling()).toBe(false);
    expect(container.scrollTop).toBe(0);
  });

  it("ignores jumps while its panel is hidden, and abandons one in flight when hidden", () => {
    mountRow("m2", 900);
    const hidden = mount({ active: false });
    hidden.result.current.scrollToMessage("m2");
    expect(container.scrollTop).toBe(0);
    expect(hidden.calls.setFollowOutput).not.toHaveBeenCalled();
    hidden.unmount();

    const view = mount();
    view.result.current.scrollToMessage("m2");
    expect(view.result.current.isJumpSettling()).toBe(true);

    view.rerender({ active: false });

    expect(view.result.current.isJumpSettling()).toBe(false);
    expect(frames.size).toBe(0);
  });

  it.each([
    ["a wheel scroll", () => new Event("wheel")],
    ["a touch", () => new Event("touchstart")],
    ["a scrolling key", () => new KeyboardEvent("keydown", { key: "PageDown" })],
  ])("hands the viewport back to the reader on %s", (_label, createEvent) => {
    mountRow("m2", 900);
    const { result } = mount();
    result.current.scrollToMessage("m2");

    container.dispatchEvent(createEvent());

    expect(result.current.isJumpSettling()).toBe(false);
    rowOffsets.set("m2", 1_500);
    runFrame();
    expect(container.scrollTop).toBe(900 - TOP_INSET);
  });

  it("keeps settling through a key that does not scroll", () => {
    mountRow("m2", 900);
    const { result } = mount();
    result.current.scrollToMessage("m2");

    container.dispatchEvent(new KeyboardEvent("keydown", { key: "a" }));

    expect(result.current.isJumpSettling()).toBe(true);
  });

  it("settles on the occurrence a caller landed on rather than on the message's top", () => {
    mountRow("m2", 900);
    const { result } = mount();
    const abort = new AbortController();
    // The occurrence sits 300px into the message.
    const targetTop = vi.fn(() => CONTAINER_TOP + 1_200 - container.scrollTop);

    result.current.scrollToMessage("m2", { signal: abort.signal, targetTop });
    runFrame();

    expect(targetTop).toHaveBeenCalled();
    expect(container.scrollTop).toBe(1_200 - TOP_INSET);

    abort.abort();
    expect(result.current.isJumpSettling()).toBe(false);
  });

  it("stops listening to an occurrence once a newer jump replaces it", () => {
    mountRow("m1", 300);
    mountRow("m2", 900);
    const { result } = mount();
    const first = new AbortController();
    result.current.scrollToMessage("m1", {
      signal: first.signal,
      targetTop: () => CONTAINER_TOP + 300 - container.scrollTop,
    });

    result.current.scrollToMessage("m2");
    first.abort();

    expect(result.current.isJumpSettling()).toBe(true);
    runFrame();
    expect(container.scrollTop).toBe(900 - TOP_INSET);
  });

  it("cancels a pending settle when it unmounts", () => {
    mountRow("m2", 900);
    const { result, unmount } = mount();
    result.current.scrollToMessage("m2");
    expect(frames.size).toBe(1);

    unmount();

    expect(frames.size).toBe(0);
  });
});
