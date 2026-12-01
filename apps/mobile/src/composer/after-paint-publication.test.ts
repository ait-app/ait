import { afterEach, describe, expect, it, vi } from "vitest";
import { AfterPaintPublication, type AfterPaintScheduler } from "./after-paint-publication";

function createManualScheduler(): AfterPaintScheduler & {
  run: () => void;
  scheduledCount: () => number;
} {
  let callbacks: Array<() => void> = [];
  return {
    schedule: (callback) => {
      callbacks.push(callback);
      return () => {
        callbacks = callbacks.filter((candidate) => candidate !== callback);
      };
    },
    run: () => {
      const scheduled = callbacks;
      callbacks = [];
      for (const callback of scheduled) callback();
    },
    scheduledCount: () => callbacks.length,
  };
}

describe("AfterPaintPublication", () => {
  it("publishes the latest staged value once after paint", () => {
    const scheduler = createManualScheduler();
    const published: string[] = [];
    const publication = new AfterPaintPublication(
      (value: string) => published.push(value),
      scheduler,
    );

    publication.stage("a");
    publication.stage("ab");
    publication.stage("abc");

    expect(scheduler.scheduledCount()).toBe(1);
    expect(published).toEqual([]);
    scheduler.run();
    expect(published).toEqual(["abc"]);
  });

  it("flushes synchronously and cancels the scheduled publication", () => {
    const scheduler = createManualScheduler();
    const published: string[] = [];
    const publication = new AfterPaintPublication(
      (value: string) => published.push(value),
      scheduler,
    );

    publication.stage("draft");
    publication.flush();
    scheduler.run();

    expect(published).toEqual(["draft"]);
  });

  it("cancels pending text before a draft is cleared", () => {
    const scheduler = createManualScheduler();
    const published: string[] = [];
    const publication = new AfterPaintPublication(
      (value: string) => published.push(value),
      scheduler,
    );

    publication.stage("sent text");
    publication.cancel();
    scheduler.run();

    expect(published).toEqual([]);
  });
});

describe("AfterPaintPublication default scheduler", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("publishes on the next microtask where there are no animation frames", async () => {
    vi.stubGlobal("window", undefined);
    const published: string[] = [];
    const publication = new AfterPaintPublication((value: string) => published.push(value));

    publication.stage("typed");
    expect(published).toEqual([]);
    await Promise.resolve();
    expect(published).toEqual(["typed"]);

    publication.stage("discarded");
    publication.cancel();
    await Promise.resolve();
    expect(published).toEqual(["typed"]);
  });

  it("publishes in a task after the next frame and cancels both steps", () => {
    const frames = new Map<number, () => void>();
    const timeouts = new Map<number, () => void>();
    let nextId = 1;
    const fakeWindow = {
      requestAnimationFrame: vi.fn((callback: () => void) => {
        frames.set(nextId, callback);
        return nextId++;
      }),
      cancelAnimationFrame: vi.fn((id: number) => frames.delete(id)),
      setTimeout: vi.fn((callback: () => void) => {
        timeouts.set(nextId, callback);
        return nextId++;
      }),
      clearTimeout: vi.fn((id: number) => timeouts.delete(id)),
    };
    vi.stubGlobal("window", fakeWindow);
    const runAll = (queue: Map<number, () => void>) => {
      const callbacks = [...queue.values()];
      queue.clear();
      for (const callback of callbacks) callback();
    };
    const published: string[] = [];
    const publication = new AfterPaintPublication((value: string) => published.push(value));

    publication.stage("after paint");
    runAll(frames);
    expect(published).toEqual([]);
    runAll(timeouts);
    expect(published).toEqual(["after paint"]);

    publication.stage("cancelled before its task");
    runAll(frames);
    publication.cancel();
    expect(fakeWindow.cancelAnimationFrame).toHaveBeenCalled();
    expect(fakeWindow.clearTimeout).toHaveBeenCalled();
    expect(timeouts.size).toBe(0);

    publication.flush();
    expect(published).toEqual(["after paint"]);
  });
});
