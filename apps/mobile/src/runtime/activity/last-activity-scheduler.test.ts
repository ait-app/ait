import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { scheduleAgentLastActivityFlush } from "./last-activity-scheduler";

describe("scheduleAgentLastActivityFlush", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("flushes on the next animation frame when the platform has one", () => {
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) =>
      frames.push(callback),
    );
    const flush = vi.fn();

    scheduleAgentLastActivityFlush(flush);
    vi.advanceTimersByTime(1_000);
    expect(flush).not.toHaveBeenCalled();

    frames[0]?.(0);
    expect(flush).toHaveBeenCalledTimes(1);
  });

  it("cancels the pending frame", () => {
    const cancelled: number[] = [];
    vi.stubGlobal("requestAnimationFrame", () => 42);
    vi.stubGlobal("cancelAnimationFrame", (handle: number) => cancelled.push(handle));

    scheduleAgentLastActivityFlush(() => {}).cancel();

    expect(cancelled).toEqual([42]);
  });

  it("tolerates cancelling where frames cannot be cancelled", () => {
    vi.stubGlobal("requestAnimationFrame", () => 42);
    vi.stubGlobal("cancelAnimationFrame", undefined);

    expect(() => scheduleAgentLastActivityFlush(() => {}).cancel()).not.toThrow();
  });

  describe("without animation frames", () => {
    beforeEach(() => {
      vi.stubGlobal("requestAnimationFrame", undefined);
    });

    it("flushes after one frame's worth of time by default", () => {
      const flush = vi.fn();

      scheduleAgentLastActivityFlush(flush);
      vi.advanceTimersByTime(15);
      expect(flush).not.toHaveBeenCalled();

      vi.advanceTimersByTime(1);
      expect(flush).toHaveBeenCalledTimes(1);
    });

    it("honours a custom interval", () => {
      const flush = vi.fn();

      scheduleAgentLastActivityFlush(flush, 250);
      vi.advanceTimersByTime(249);
      expect(flush).not.toHaveBeenCalled();

      vi.advanceTimersByTime(1);
      expect(flush).toHaveBeenCalledTimes(1);
    });

    it("never flushes once cancelled", () => {
      const flush = vi.fn();

      scheduleAgentLastActivityFlush(flush).cancel();
      vi.advanceTimersByTime(1_000);

      expect(flush).not.toHaveBeenCalled();
    });
  });
});
