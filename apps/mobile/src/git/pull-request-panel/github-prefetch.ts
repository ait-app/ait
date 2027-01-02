import { useMemo, useEffect, useState } from "react";
import { Platform } from "react-native";
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import type { GithubItem } from "./github";
import {
  githubKey,
  reviewPageQuery,
  detailRead,
  timelineRead,
  type Source,
} from "./github-queries";

type Task = { key: string; group: string; work: () => Promise<void> };
type Rate = { remaining: number; limit: number };
export class PrefetchQueue {
  private active = new Set<string>();
  private waiting: Task[] = [];
  private enabled = false;
  budget(rate?: Rate) {
    this.enabled = !!rate && rate.limit > 0 && rate.remaining * 5 >= rate.limit;
    if (!this.enabled) this.waiting = [];
  }
  cancel(group: string) {
    this.waiting = this.waiting.filter((t) => t.group !== group);
  }
  add(task: Task) {
    if (!this.enabled || this.active.has(task.key)) return;
    if (task.group === "idle") {
      if (!this.waiting.some((t) => t.key === task.key)) this.waiting.push(task);
    } else {
      this.waiting = this.waiting.filter((t) => t.key !== task.key);
      this.waiting.unshift(task);
    }
    this.start();
  }
  private start() {
    while (this.enabled && this.active.size < 2 && this.waiting.length) {
      const task = this.waiting.shift()!;
      this.active.add(task.key);
      void task
        .work()
        .catch(() => undefined)
        .finally(() => {
          this.active.delete(task.key);
          this.start();
        });
    }
  }
}

export function unmetered() {
  // Unknown native connections can be cellular.
  if (Platform.OS !== "web" || typeof navigator === "undefined") return false;
  const network = (navigator as Navigator & { connection?: { type?: string; saveData?: boolean } })
    .connection;
  return (
    !network?.saveData &&
    network?.type !== "cellular" &&
    (!/Android|iPhone|iPad/i.test(navigator.userAgent) || network?.type === "wifi")
  );
}
type Client = Parameters<typeof detailRead>[0];
type Summary = NonNullable<Awaited<ReturnType<typeof timelineRead>>>["value"]["summary"];
export async function prefetchCommits(
  cache: QueryClient,
  client: Client,
  source: Source,
  url: string,
  headSha: string,
) {
  const { queryKey, read } = reviewPageQuery(client, source, { action: "commits", url, headSha });
  await cache.prefetchQuery({
    queryKey,
    staleTime: 60000,
    gcTime: 1800000,
    retry: false,
    queryFn: async () => {
      const disk = await read(true);
      if (disk && Date.now() - disk.time < 60000) return disk;
      const fresh = await read(false);
      if (!fresh) throw Error("Missing commits");
      return fresh;
    },
  });
}
export function useGithubPrefetch(
  client: Client | null | undefined,
  { serverId, cwd, scope }: Source,
  rows: GithubItem[] | undefined,
  active: GithubItem | undefined,
  summary: Summary,
  canReadCommits: boolean,
) {
  const cache = useQueryClient();
  const source = useMemo(() => ({ cwd, serverId, scope }), [cwd, serverId, scope]);
  const queue = useMemo(() => new PrefetchQueue(), [source]);
  const [hover, setHover] = useState<GithubItem>();
  const enabled = !!client && !!scope && !!rows?.length && unmetered();
  const budget = useQuery({
    queryKey: githubKey(source, "pr", "budget"),
    enabled,
    staleTime: 60000,
    retry: false,
    refetchInterval: 60000,
    queryFn: async () => {
      const result = await client?.checkoutGithubBrowse({ cwd, kind: "pr", action: "budget" });
      return (result?.data as { allow?: boolean })?.allow === true;
    },
  });
  const allow = enabled && budget.data && !budget.error;
  useEffect(() => {
    queue.budget(allow ? (summary?.quota ?? { remaining: 1, limit: 1 }) : undefined);
    return () => queue.budget();
  }, [queue, allow, summary?.quota]);
  useEffect(() => {
    if (!client || !allow || !rows) return;
    function prepare(row: GithubItem, group: string) {
      if (!client || row.url === active?.url) return;
      for (const part of ["detail", "timeline"] as const) {
        const queryKey = githubKey(source, "pr", part, row.url);
        queue.add({
          key: JSON.stringify(queryKey),
          group,
          work: async () => {
            const fresh = () => {
              const state = cache.getQueryState(queryKey);
              return (
                state &&
                (state.fetchStatus === "fetching" ||
                  (!state.isInvalidated && Date.now() - state.dataUpdatedAt < 60000))
              );
            };
            if (fresh()) return;
            const read = (disk: boolean) =>
              part === "detail"
                ? detailRead(client, source, "pr", row, disk)
                : timelineRead(client, source, row, disk);
            const disk = await read(true);
            if (fresh() || (disk && Date.now() - disk.time < 60000)) return;
            await cache.prefetchQuery({
              queryKey,
              staleTime: 60000,
              gcTime: 1800000,
              retry: false,
              queryFn: async () => {
                const data = await read(false);
                if (!data) throw Error("Missing review");
                if ("summary" in data.value && data.value.summary?.quota)
                  queue.budget(data.value.summary.quota);
                return data;
              },
            });
          },
        });
      }
    }
    const idle = () => rows.slice(0, 3).forEach((row) => prepare(row, "idle"));
    const id =
      typeof requestIdleCallback === "function" ? requestIdleCallback(idle) : setTimeout(idle, 0);
    const timer = hover ? setTimeout(() => prepare(hover, "hover"), 150) : undefined;
    return () => {
      if (typeof cancelIdleCallback === "function") cancelIdleCallback(Number(id));
      else clearTimeout(id);
      clearTimeout(timer);
      queue.cancel("hover");
      queue.cancel("idle");
    };
  }, [client, cache, allow, rows, active?.url, source, queue, hover, summary?.quota]);
  useEffect(() => {
    if (!allow || !client || !active || !summary?.headSha || !summary.baseSha) return;
    const params = {
      cwd,
      prNumber: active.number,
      expectedUrl: summary.url,
      headSha: summary.headSha,
      baseSha: summary.baseSha,
    };
    const queryKey = ["pr-files", serverId, scope, params];
    queue.add({
      key: JSON.stringify(queryKey),
      group: "files",
      work: () =>
        cache.prefetchQuery({
          queryKey,
          staleTime: Infinity,
          gcTime: 1800000,
          retry: false,
          queryFn: async () => {
            const result = await client.checkoutPrDiff(params);
            if (result.error) throw Error(result.error.message);
            return result;
          },
        }),
    });
    return () => queue.cancel("files");
  }, [queue, allow, client, active, summary, cache, cwd, serverId, scope]);
  useEffect(() => {
    if (
      !canReadCommits ||
      !allow ||
      !client ||
      !active ||
      !summary?.headSha ||
      summary.url !== active.url
    )
      return;
    const { url, headSha } = summary;
    queue.add({
      key: JSON.stringify(["commits", url, headSha]),
      group: "commits",
      work: () => prefetchCommits(cache, client, source, url, headSha),
    });
    return () => queue.cancel("commits");
  }, [canReadCommits, allow, client, active, summary, source, queue, cache]);
  return setHover;
}
