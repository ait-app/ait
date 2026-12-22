import { useQuery } from "@tanstack/react-query";
import type { CheckoutGithubBrowseRequest } from "@ait/protocol/messages";
import { useHostRuntimeClient } from "@/runtime/host-runtime";
import { githubKey, useGithubRead, type Source } from "./github-queries";

type PageRequest = Pick<
  CheckoutGithubBrowseRequest,
  "action" | "url" | "field" | "query" | "cursor" | "headSha"
>;
export function useReviewPageData<T>(source: Source, request: PageRequest, enabled = true) {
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
  const key = githubKey({ ...source, scope }, "pr", request.action, JSON.stringify(request));
  const read = useGithubRead(
    [...key],
    enabled && !!client && (!!source.scope || !identity.isPending),
    !!scope,
    async (snapshot) => {
      const result = await client?.checkoutGithubBrowse({
        ...request,
        kind: "pr",
        cwd,
        number: Number(request.url?.split("/").at(-1)),
        ...(snapshot ? { cacheOnly: true } : {}),
      });
      if (result?.error) throw Error(result.error.message);
      if (!result?.data) return null;
      return {
        value: result.data as { items: T[]; next?: string | null },
        time: result.cachedAt ?? Date.now(),
      };
    },
  );
  return read;
}
