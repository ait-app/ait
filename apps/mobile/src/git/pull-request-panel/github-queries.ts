import { useQuery } from "@tanstack/react-query";
import { CheckoutPrStatusSchema, type PullRequestTimelineResponse } from "@ait/protocol/messages";
import type { useHostRuntimeClient } from "@/runtime/host-runtime";
import { mapPrPaneData } from "./data";
import type { GithubItem, GithubKind } from "./github";

type Timeline = PullRequestTimelineResponse["payload"];
type Client = NonNullable<ReturnType<typeof useHostRuntimeClient>>;
export type Source = { serverId: string; cwd: string; scope?: string };
type Snapshot<T> = { value: T; time: number };
export const githubKey = (source: Source, kind: GithubKind, part: string, identifier?: string) => [
  "github-work",
  source.serverId,
  source.cwd,
  source.scope,
  kind,
  part,
  identifier,
];
export function useGithubRead<T>(
  key: unknown[],
  enabled: boolean,
  persist: boolean,
  read: (snapshot: boolean) => Promise<Snapshot<T> | null>,
) {
  const live = useQuery({
    queryKey: key,
    enabled,
    staleTime: 60000,
    gcTime: 30 * 60000,
    refetchOnMount: true,
    retry: false,
    queryFn: async () => {
      const value = await read(false);
      if (!value) throw new Error("GitHub returned no data");
      return value;
    },
  });
  const snapshot = useQuery({
    queryKey: [...key, "disk"],
    enabled: enabled && persist && !live.data,
    gcTime: 0,
    retry: false,
    queryFn: () => read(true),
  });
  const value = live.data ?? snapshot.data;
  return {
    data: value?.value,
    dataUpdatedAt: value?.time,
    refetch: live.refetch,
    isFetching: live.isFetching,
    error: live.error,
    stale: !live.data || !!live.error || (live.isStale && live.isFetching),
  };
}

export async function detailRead(
  client: Client,
  source: Source,
  kind: GithubKind,
  active: GithubItem,
  snapshot = false,
) {
  const result = await client.checkoutGithubBrowse({
    cwd: source.cwd,
    kind,
    action: "detail",
    number: active.number,
    ...(snapshot ? { cacheOnly: true } : {}),
  });
  if (result.error) throw new Error(result.error.message);
  if (!result.data && snapshot) return null;
  const item = result.data as GithubItem;
  if (item?.url !== active.url || item.number !== active.number)
    throw new Error("GitHub item changed");
  if (kind === "pr") {
    const status = CheckoutPrStatusSchema.parse(item.prStatus);
    if (status.url !== active.url || status.number !== active.number)
      throw new Error("GitHub pull request changed");
    item.prStatus = status;
  }
  return { value: item, time: result.cachedAt ?? Date.now() };
}
export async function timelineRead(
  client: Client,
  source: Source,
  active: GithubItem,
  snapshot = false,
) {
  const [, , , repoOwner, repoName] = active.url.split("/");
  const result = await client.pullRequestTimeline({
    cwd: source.cwd,
    repoOwner,
    repoName,
    prNumber: active.number,
    ...(snapshot ? { cacheOnly: true } : {}),
  });
  if (result.error) throw new Error(result.error.message);
  if (!result.summary && snapshot) return null;
  if (result.summary?.url !== active.url || result.prNumber !== active.number)
    throw new Error("GitHub timeline changed");
  return { value: result, time: result.cachedAt ?? Date.now() };
}

export function displayReview(
  row: GithubItem,
  item: GithubItem | undefined,
  timeline: Timeline | undefined,
) {
  const status =
    item?.prStatus ??
    CheckoutPrStatusSchema.parse({
      ...row,
      state: row.state.toLowerCase(),
      isMerged: row.state === "MERGED",
      baseRefName: "",
      headRefName: "",
      checks: row.checkStatuses?.map((status) => ({ name: "CI", status, url: null })),
    });
  const review = mapPrPaneData(status, timeline);
  if (!review) return null;
  // A partial header is never a write target. Keep the same conversation scroll view
  // as the description and the actual timeline arrive independently.
  review.summary ??= {
    url: row.url,
    author: (item ?? row).author?.login ?? null,
    body: item?.body ?? null,
    headSha: status.headSha ?? "",
    baseSha: "",
    updatedAt: row.updatedAt ?? "",
    changedFiles: 0,
    additions: 0,
    deletions: 0,
    reviewers: row.reviewers ?? {},
    labels: (row.labels ?? []).map((l) => ({ ...l, color: l.color ?? "" })),
    assignees: row.assignees?.map((a) => a.login) ?? [],
    threads: {},
    bots: [],
    issues: [],
  };
  return review;
}
