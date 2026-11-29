import { describe, expect, it, vi } from "vitest";
import { createHistoryStartSettleScheduler } from "./history-start-settle-scheduler";

describe("history start settle scheduler", () => {
  it("does not restart its countdown when geometry keeps changing", () => {
    const frames = new Map<number, () => void>();
    let nextFrameId = 1;
    const onFrame = vi.fn();
    const onSettle = vi.fn();
    const scheduler = createHistoryStartSettleScheduler({
      settleFrames: 2,
      requestFrame(callback) {
        const id = nextFrameId;
        nextFrameId += 1;
        frames.set(id, callback);
        return id;
      },
      cancelFrame: (id) => frames.delete(id),
      isSettling: () => true,
      isLoading: () => false,
      onFrame,
      onSettle,
    });
    const runNextFrame = () => {
      const next = frames.entries().next().value as [number, () => void] | undefined;
      if (!next) {
        throw new Error("Expected a scheduled settlement frame");
      }
      frames.delete(next[0]);
      next[1]();
    };

    scheduler.schedule();
    scheduler.schedule();
    runNextFrame();
    scheduler.schedule();
    runNextFrame();
    scheduler.schedule();
    runNextFrame();

    expect(onSettle).toHaveBeenCalledTimes(1);
    expect(onFrame).toHaveBeenCalledTimes(3);
    expect(frames.size).toBe(0);
  });

  function createHarness(state: { settling: boolean; loading: boolean }) {
    const frames = new Map<number, () => void>();
    let nextFrameId = 1;
    const onSettle = vi.fn();
    const scheduler = createHistoryStartSettleScheduler({
      settleFrames: 2,
      requestFrame(callback) {
        const id = nextFrameId;
        nextFrameId += 1;
        frames.set(id, callback);
        return id;
      },
      cancelFrame: (id) => frames.delete(id),
      isSettling: () => state.settling,
      isLoading: () => state.loading,
      onSettle,
    });
    const runNextFrame = () => {
      const next = frames.entries().next().value as [number, () => void] | undefined;
      if (!next) throw new Error("Expected a scheduled settlement frame");
      frames.delete(next[0]);
      next[1]();
    };
    return { frames, onSettle, scheduler, runNextFrame };
  }

  it("stops without settling once pagination has left the settling state", () => {
    const state = { settling: true, loading: false };
    const { frames, onSettle, scheduler, runNextFrame } = createHarness(state);

    scheduler.schedule();
    runNextFrame();
    state.settling = false;
    runNextFrame();

    expect(onSettle).not.toHaveBeenCalled();
    expect(frames.size).toBe(0);
  });

  it("holds its countdown while the page is still loading", () => {
    const state = { settling: true, loading: true };
    const { onSettle, scheduler, runNextFrame } = createHarness(state);

    scheduler.schedule();
    for (let frame = 0; frame < 5; frame += 1) runNextFrame();
    expect(onSettle).not.toHaveBeenCalled();

    state.loading = false;
    runNextFrame();
    runNextFrame();
    runNextFrame();
    expect(onSettle).toHaveBeenCalledTimes(1);
  });

  it("drops the pending frame when cancelled, and can be scheduled afresh", () => {
    const { frames, onSettle, scheduler, runNextFrame } = createHarness({
      settling: true,
      loading: false,
    });

    scheduler.schedule();
    runNextFrame();
    scheduler.cancel();
    expect(frames.size).toBe(0);

    // A fresh schedule counts its settle frames from the start again.
    scheduler.schedule();
    runNextFrame();
    runNextFrame();
    expect(onSettle).not.toHaveBeenCalled();
    runNextFrame();
    expect(onSettle).toHaveBeenCalledTimes(1);
  });
});
