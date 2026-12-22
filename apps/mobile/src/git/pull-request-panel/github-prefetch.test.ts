import { it, expect, vi } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import { reviewPageQuery } from "./github-queries";
import { PrefetchQueue, prefetchCommits } from "./github-prefetch";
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

it("shares the first commits page with foreground reads and pins account and head", async () => {
  const cache = new QueryClient();
  const source = { serverId: "s", cwd: "/repo", scope: "account" };
  const url = "https://github.com/a/b/pull/7";
  const browse = vi.fn(async ({ cacheOnly }) =>
    cacheOnly ? { data: null } : { data: { items: [{ oid: "abc" }] } },
  );
  const client = { checkoutGithubBrowse: browse } as unknown as Parameters<
    typeof prefetchCommits
  >[1];
  await Promise.all([1, 2].map(() => prefetchCommits(cache, client, source, url, "abc")));
  const page = reviewPageQuery(client, source, {
    action: "commits",
    url,
    headSha: "abc",
    cursor: undefined,
  });
  expect(cache.getQueryData(page.queryKey)).toMatchObject({ value: { items: [{ oid: "abc" }] } });
  await prefetchCommits(cache, client, source, url, "abc");
  expect(browse).toHaveBeenCalledTimes(2);
  await prefetchCommits(cache, client, { ...source, scope: "other" }, url, "abc");
  await prefetchCommits(cache, client, source, url, "def");
  expect(browse).toHaveBeenCalledTimes(6);
  cache.clear();
});
