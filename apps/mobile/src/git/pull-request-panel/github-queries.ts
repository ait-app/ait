import { useQuery, type QueryClient } from "@tanstack/react-query";
import {
  type CheckoutGithubBrowseRequest,
  CheckoutPrStatusSchema,
  PullRequestTimelineResponseSchema,
  type PullRequestTimelineResponse,
} from "@ait/protocol/messages";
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
type Saved<T> = { data: T; cachedAt: number };
type Initial = {
  list: Saved<{ items: GithubItem[] }>;
  reviews: { number: number; detail?: Saved<GithubItem>; timeline?: unknown }[];
};

// Only seed disk keys. The network queries and write guards remain independent.
export function restoreGithubView(cache: QueryClient, target: Source, data: unknown) {
  const identity = data as { scope?: string; initial?: Initial } | undefined;
  const scope = identity?.scope;
  const initial = identity?.initial;
  if (!scope || !initial?.list?.data?.items) return scope ?? null;
  const save = (part: string, id: string, value: unknown, time?: number) => {
    if (time)
      cache.setQueryData([...githubKey({ ...target, scope }, "pr", part, id), "disk"], {
        value,
        time,
      });
  };
  save("list", "all", initial.list.data, initial.list.cachedAt);
  for (const { number, detail, timeline } of initial.reviews) {
    const row = initial.list.data.items.find((item) => item.number === number);
    if (!row) continue;
    const status = CheckoutPrStatusSchema.safeParse(detail?.data?.prStatus);
    if (
      detail?.data?.url === row.url &&
      status.success &&
      status.data.url === row.url &&
      status.data.number === number
    )
      save("detail", row.url, { ...detail.data, prStatus: status.data }, detail.cachedAt);
    if (!timeline) continue;
    const parsed = PullRequestTimelineResponseSchema.shape.payload.safeParse(timeline);
    if (parsed.success && parsed.data.prNumber === number && parsed.data.summary?.url === row.url)
      save("timeline", row.url, parsed.data, parsed.data.cachedAt);
  }
  return scope;
}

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
    staleTime: Infinity,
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
    labels: (item?.labels ?? row.labels ?? []).map((l) => ({ ...l, color: l.color ?? "" })),
    assignees: (item?.assignees ?? row.assignees)?.map((a) => a.login) ?? [],
    threads: {},
    bots: [],
    issues: [],
  };
  return review;
}

export type PageRequest = Pick<
  CheckoutGithubBrowseRequest,
  "action" | "url" | "field" | "query" | "cursor" | "headSha"
>;

export function reviewPageQuery<T>(
  client: Client | null | undefined,
  source: Source,
  request: PageRequest,
) {
  const queryKey = githubKey(source, "pr", request.action, JSON.stringify(request));
  const read = async (snapshot: boolean) => {
    const result = await client?.checkoutGithubBrowse({
      ...request,
      kind: "pr",
      cwd: source.cwd,
      number: Number(request.url?.split("/").at(-1)),
      ...(snapshot ? { cacheOnly: true } : {}),
    });
    if (result?.error) throw Error(result.error.message);
    if (!result?.data) return null;
    return {
      value: result.data as { items: T[]; next?: string | null },
      time: result.cachedAt ?? Date.now(),
    };
  };
  return { queryKey, read };
}
