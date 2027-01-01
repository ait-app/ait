import { useEffect } from "react";
import { prefetchCommits, unmetered } from "./github-prefetch";
import { useGithubVisible } from "./github-events";
import type { Summary } from "./review-model";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { useHostRuntimeClient } from "@/runtime/host-runtime";
import { reviewPageQuery, useGithubRead, type PageRequest, type Source } from "./github-queries";

function usePageClient(source: Source, enabled: boolean) {
  const { cwd, serverId } = source;
  const client = useHostRuntimeClient(serverId);
  const identity = useQuery({
    queryKey: ["github-identity", serverId, cwd],
    enabled: enabled && !!client && !source.scope,
    retry: false,
    gcTime: 0,
    refetchOnMount: "always",
    queryFn: async () => {
      const result = await client?.checkoutGithubBrowse({ cwd, kind: "pr", action: "identity" });
      return (result?.data as { scope?: string } | undefined)?.scope ?? null;
    },
  });
  const scope = source.scope ?? identity.data ?? undefined;
  return { client, scope, ready: enabled && !!client && (!!source.scope || !identity.isPending) };
}
export function useReviewPageData<T>(source: Source, request: PageRequest, enabled = true) {
  const { client, scope, ready } = usePageClient(source, enabled);
  const page = reviewPageQuery<T>(client, { ...source, scope }, request);
  return useGithubRead(page.queryKey, ready, !!scope, page.read);
}

export function useWorkspaceCommitPrefetch(source: Source, summary: Summary, enabled: boolean) {
  const visible = useGithubVisible();
  const rate = summary.quota;
  const allow = !!(
    enabled &&
    visible &&
    unmetered() &&
    rate &&
    rate.limit > 0 &&
    rate.remaining * 5 >= rate.limit
  );
  const { scope, client } = usePageClient(source, allow);
  const cache = useQueryClient();
  const { serverId, cwd } = source;
  const { url, headSha } = summary;
  useEffect(() => {
    if (allow && client && scope && headSha) {
      void prefetchCommits(cache, client, { serverId, cwd, scope }, url, headSha).catch(
        () => undefined,
      );
    }
  }, [allow, client, scope, cache, serverId, cwd, url, headSha]);
}
