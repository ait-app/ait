/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TEXT_REVEAL_FRAME_INTERVAL_MS } from "@/agent-stream/text-reveal";
import { useRevealedText, type MarkdownPhase } from "./use-revealed-text";

interface Props {
  text: string;
  phase: MarkdownPhase;
}

const frames = new Map<number, FrameRequestCallback>();
let nextHandle = 1;

/** Runs the single pending animation frame at `timestamp`. */
function runFrame(timestamp: number): void {
  const [handle, callback] = [...frames.entries()][0] ?? [];
  if (handle === undefined || !callback) throw new Error("No animation frame is pending");
  frames.delete(handle);
  act(() => callback(timestamp));
}

function mount(initial: Props) {
  return renderHook((props: Props) => useRevealedText(props.text, props.phase), {
    initialProps: initial,
  });
}

const OPENING = "The quick brown fox";
const GROWN = `${OPENING} jumps over the lazy dog and keeps running for a while.`;

beforeEach(() => {
  frames.clear();
  nextHandle = 1;
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    const handle = nextHandle++;
    frames.set(handle, callback);
    return handle;
  });
  vi.stubGlobal("cancelAnimationFrame", (handle: number) => {
    frames.delete(handle);
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("useRevealedText", () => {
  it("shows text whole on first sight and schedules nothing", () => {
    const streaming = mount({ text: OPENING, phase: "streaming" });
    expect(streaming.result.current).toBe(OPENING);
    expect(frames.size).toBe(0);

    const complete = mount({ text: GROWN, phase: "complete" });
    expect(complete.result.current).toBe(GROWN);
    expect(frames.size).toBe(0);
  });

  it("releases newly streamed text a frame at a time until it has caught up", () => {
    const view = mount({ text: OPENING, phase: "streaming" });

    view.rerender({ text: GROWN, phase: "streaming" });
    expect(view.result.current).toBe(OPENING);
    expect(frames.size).toBe(1);

    const seen: string[] = [view.result.current];
    let timestamp = 1_000;
    while (frames.size > 0) {
      runFrame(timestamp);
      timestamp += TEXT_REVEAL_FRAME_INTERVAL_MS;
      seen.push(view.result.current);
      if (seen.length > 500) throw new Error("The reveal never settled");
    }

    expect(view.result.current).toBe(GROWN);
    // Paced: more than one step, each one extending the previous without rewriting it.
    expect(seen.length).toBeGreaterThan(3);
    for (let index = 1; index < seen.length; index += 1) {
      const previous = seen[index - 1] ?? "";
      const current = seen[index] ?? "";
      expect(GROWN.startsWith(current)).toBe(true);
      expect(current.length).toBeGreaterThanOrEqual(previous.length);
    }
    expect(seen[1]?.length).toBeGreaterThan(OPENING.length);
    expect(seen[1]?.length).toBeLessThan(GROWN.length);
  });

  it("skips display frames that arrive faster than sixty a second", () => {
    const view = mount({ text: OPENING, phase: "streaming" });
    view.rerender({ text: GROWN, phase: "streaming" });

    runFrame(1_000);
    const afterFirst = view.result.current;

    // A 120Hz display delivers the next frame after ~8ms: too soon to commit again.
    runFrame(1_008);
    expect(view.result.current).toBe(afterFirst);
    expect(frames.size).toBe(1);

    runFrame(1_000 + Math.ceil(TEXT_REVEAL_FRAME_INTERVAL_MS));
    expect(view.result.current.length).toBeGreaterThan(afterFirst.length);
  });

  it("reveals everything at once when the turn completes", () => {
    const view = mount({ text: OPENING, phase: "streaming" });
    view.rerender({ text: GROWN, phase: "streaming" });
    runFrame(1_000);
    expect(view.result.current).not.toBe(GROWN);

    view.rerender({ text: GROWN, phase: "complete" });

    expect(view.result.current).toBe(GROWN);
    expect(frames.size).toBe(0);
  });

  it("holds back half of a flag until the rest of it streams in", () => {
    const flag = "\u{1F1EF}\u{1F1F5}";
    const half = `Hi ${flag.slice(0, 2)}`;
    const view = mount({ text: half, phase: "streaming" });
    expect(view.result.current).toBe("Hi ");

    view.rerender({ text: half, phase: "complete" });
    expect(view.result.current).toBe(half);
  });

  it("restarts from the new text when the slot is reused for a shorter message", () => {
    const view = mount({ text: GROWN, phase: "streaming" });

    view.rerender({ text: "Short", phase: "streaming" });

    expect(view.result.current).toBe("Short");
    expect(frames.size).toBe(0);
  });

  it("cancels its pending frame when unmounted", () => {
    const view = mount({ text: OPENING, phase: "streaming" });
    view.rerender({ text: GROWN, phase: "streaming" });
    expect(frames.size).toBe(1);

    view.unmount();

    expect(frames.size).toBe(0);
  });

  it("shows arrivals whole where there is no frame clock", () => {
    vi.stubGlobal("requestAnimationFrame", undefined);
    const view = mount({ text: OPENING, phase: "streaming" });

    view.rerender({ text: GROWN, phase: "streaming" });

    expect(view.result.current).toBe(GROWN);
  });
});
