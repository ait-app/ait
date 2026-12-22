import { it, expect, vi } from "vitest";
import { PrefetchQueue } from "./github-prefetch";
it("limits background reads to two, shares keys and cancels queued hover work", async () => {
  const queue = new PrefetchQueue();
  queue.budget({ remaining: 20, limit: 100 });
  const gate = Promise.withResolvers<void>();
  const work = vi.fn(() => gate.promise);
  const done = Promise.withResolvers<void>();
  for (const key of ["a", "a", "b", "c", "c"]) queue.add({ key, work, group: "idle" });
  queue.add({ key: "d", group: "hover", work });
  queue.cancel("hover");
  queue.add({ key: "e", group: "idle", work: async () => done.resolve() });
  expect(work).toHaveBeenCalledTimes(2);
  gate.resolve();
  await done.promise;
  expect(work).toHaveBeenCalledTimes(3);
});
it("drops queued work below the quota floor", async () => {
  const queue = new PrefetchQueue();
  const gate = Promise.withResolvers<void>();
  const work = vi.fn(() => gate.promise);
  queue.budget({ remaining: 21, limit: 100 });
  for (const key of ["a", "b", "c"]) queue.add({ key, work, group: "idle" });
  queue.budget({ remaining: 19, limit: 100 });
  gate.resolve();
  await gate.promise;
  queue.add({ key: "d", group: "hover", work });
  expect(work).toHaveBeenCalledTimes(2);
});
