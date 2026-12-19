import { coversAgent, coversWorkspace, type AgentScope } from "./share-scope";
import { devicesForShare, type SeenDevice } from "./share-devices";
import { useMemo } from "react";
import type { DaemonClient } from "@ait/client/internal/daemon-client";
import type { ShareSetting, ShareListResponse } from "@ait/protocol/messages";
import type { HubAccountSnapshot } from "@ait/client/internal/hub";
import { useFetchQueries, useFetchQuery } from "@/data/query";
import { queryClient } from "@/data/query-client";
import { i18n } from "@/i18n/i18next";
import {
  getHostRuntimeStore,
  isSharedResourceHost,
  useHostRuntimeConnectionStatuses,
  useHosts,
  useHostRuntimeIsConnected,
} from "@/runtime/host-runtime";
import { soleShareRecipient, useAccountState } from "@/runtime/account-state";
import { useHubServices } from "@/runtime/hub-service-store";

export interface OutgoingShare {
  verifiedClients?: boolean;
  devices?: SeenDevice[];
  serverId: string;
  hostLabel: string;
  groupName: string | null;
  setting: ShareSetting;
}

/** One Host's answer. The Host label is joined at read time because it can be renamed. */
interface HostShare {
  verifiedClients?: boolean;
  devices?: SeenDevice[];
  visits: NonNullable<ShareListResponse["payload"]["timelineVisits"]>;
  groupName: string | null;
  setting: ShareSetting;
}

export interface OutgoingShares {
  /** Shares of the Hosts that are connected right now. */
  shares: OutgoingShare[];
  loading: boolean;
  error: Error | null;
}

const EMPTY_INCOMING_SHARES = [] as const;
const OUTGOING_SHARES_KEY = ["outgoing-shares"] as const;

function outgoingSharesKey(serverId: string) {
  return [...OUTGOING_SHARES_KEY, serverId] as const;
}

export function selectIncomingShares(snapshot: Pick<HubAccountSnapshot, "shares"> | null) {
  return snapshot?.shares ?? EMPTY_INCOMING_SHARES;
}

type HostAnswer = ShareListResponse["payload"];

async function fetchHostShares(
  serverId: string,
  client = getHostRuntimeStore().getClient(serverId),
): Promise<HostAnswer | null> {
  if (!client) throw new Error(i18n.t("sharing.hostUnavailable"));
  return client.listShares().catch((cause: unknown) => {
    const code = cause && typeof cause === "object" && "code" in cause ? cause.code : null;
    if (code === "not_implemented") return null;
    throw cause;
  });
}

/** Managers and list observers share one in-flight request and one complete Host answer. */
export async function loadHostShares(serverId: string, client: DaemonClient): Promise<HostAnswer> {
  const result = await queryClient.fetchQuery({
    queryKey: outgoingSharesKey(serverId),
    queryFn: () => fetchHostShares(serverId, client),
    staleTime: 0,
    retry: false,
  });
  if (!result) throw Object.assign(new Error("Sharing unavailable"), { code: "not_implemented" });
  return result;
}

function projectShares(result: HostAnswer | null): HostShare[] | null {
  if (!result) return null;
  const groupNames = new Map(result.groups.map((group) => [group.groupId, group.name]));
  return result.shares
    .filter((setting) => setting.state !== "revoked")
    .map((setting) => ({
      verifiedClients: result.verifiedClients === true,
      devices: devicesForShare(result, setting.shareId),
      visits: result.timelineVisits?.filter((visit) => visit.shareId === setting.shareId) ?? [],
      groupName: setting.groupId ? (groupNames.get(setting.groupId) ?? null) : null,
      setting,
    }));
}

function hostSharesQuery(serverId: string) {
  return {
    queryKey: outgoingSharesKey(serverId),
    queryFn: () => fetchHostShares(serverId),
    dataShape: "value" as const,
    staleTimeMs: 0,
    retry: false,
  };
}

/** One connected owner's Host. A null answer means sharing is unsupported. */
export function useHostShares(serverId: string, enabled: boolean) {
  return useFetchQuery({ ...hostSharesQuery(serverId), select: projectShares, enabled });
}

// The Host publishes an empty recipients array for people shares. Only the
// center knows how many people have actually accepted their invitations.
export function useSoleShareRecipient(serverId: string, setting: ShareSetting) {
  const center = useAccountState((state) => state.center);
  const accountId = useAccountState((state) => state.accountId);
  const shareId = setting.shareId;
  const eligible = Boolean(
    shareId &&
    accountId &&
    setting.state === "accepted" &&
    setting.audience === "people" &&
    !setting.groupId &&
    setting.recipients.length <= 1,
  );
  const query = useFetchQuery(
    {
      queryKey: [...outgoingSharesKey(serverId), "recipient", center, accountId, shareId],
      queryFn: () => (shareId ? soleShareRecipient(center, shareId) : null),
      enabled: eligible,
      dataShape: "value",
      staleTimeMs: 0,
      retry: false,
    },
    queryClient,
  );
  return eligible && !query.error && !query.isFetching ? (query.data ?? null) : null;
}

/** Observe the same Host cache as the share manager, without polling sibling Hosts. */
function useSharesWhere(
  serverId: string,
  covers: (setting: ShareSetting) => boolean,
  refreshes: boolean,
) {
  const online = useHostRuntimeIsConnected(serverId);
  const result = useFetchQuery(
    {
      ...hostSharesQuery(serverId),
      enabled: online,
      // The Host has no outgoing-share event. Only the visible owner action refreshes
      // this Host's cache. The direct-write banner observes the same answer.
      staleTimeMs: 15_000,
      refetchOnWindowFocus: refreshes ? "always" : false,
      refetchInterval: (query) => (refreshes && query.state.data !== null ? 15_000 : false),
      select: (result) =>
        (projectShares(result) ?? [])
          .filter(({ setting }) => covers(setting))
          // Visits carry a share ID only. A broader grant cannot identify the session being watched.
          .map((row) => (row.setting.resourceKind === "agent" ? row : { ...row, visits: [] })),
    },
    queryClient,
  );
  return online ? (result.data ?? []) : [];
}

export function useAgentShares(serverId: string, agentId: string, scope?: AgentScope) {
  return useSharesWhere(
    serverId,
    (setting) => coversAgent(setting, agentId, scope),
    Boolean(scope),
  );
}

/**
 * The accepted grants in force for a workspace: every one that covers it, and the one for the
 * session in view. A task-only grant counts here; the workspace is shared even if no session is.
 */
export function useWorkspaceShares(
  serverId: string,
  workspace: { id: string; projectId?: string },
  agentId?: string,
) {
  return useSharesWhere(
    serverId,
    (setting) =>
      setting.state === "accepted" &&
      (setting.resourceKind === "agent"
        ? setting.resourceKey === agentId
        : coversWorkspace(setting, workspace)),
    true,
  );
}

/**
 * What the user shares from their own Hosts. Each connected Host is asked separately, so one
 * unreachable daemon does not hide the shares of every other Host.
 */
export function useOutgoingShares(): OutgoingShares {
  const hosts = useHosts();
  const ownerHosts = useMemo(() => hosts.filter((host) => !isSharedResourceHost(host)), [hosts]);
  const serverIds = useMemo(() => ownerHosts.map((host) => host.serverId), [ownerHosts]);
  const statuses = useHostRuntimeConnectionStatuses(serverIds);
  const results = useFetchQueries(
    ownerHosts.map((host) => ({
      ...hostSharesQuery(host.serverId),
      enabled: statuses.get(host.serverId) === "online",
    })),
  );

  const shares: OutgoingShare[] = [];
  let loading = false;
  let error: Error | null = null;
  ownerHosts.forEach((host, index) => {
    const result = results[index];
    // A disconnected Host keeps its last answer in the cache; that answer is not current.
    if (!result || statuses.get(host.serverId) !== "online") return;
    loading ||= result.isFetching;
    error ??= result.error;
    for (const share of projectShares(result.data ?? null) ?? []) {
      shares.push({ serverId: host.serverId, hostLabel: host.label, ...share });
    }
  });
  return { shares, loading, error };
}

/** True when either share list has an entry: shared with the user, or shared by the user. */
export function useHasAnyShares(): boolean {
  const hasIncoming = useHubServices((state) => selectIncomingShares(state.snapshot).length > 0);
  const hasOutgoing = useOutgoingShares().shares.length > 0;
  return hasIncoming || hasOutgoing;
}

/** Asks connected Hosts again. Pass a Host to limit the reload to it. */
export function refreshOutgoingShares(serverId?: string): void {
  void queryClient.invalidateQueries({
    queryKey: serverId ? outgoingSharesKey(serverId) : OUTGOING_SHARES_KEY,
  });
}

/** Drops a share the Host confirmed as removed, without waiting for another list request. */
export async function forgetOutgoingShare(serverId: string, settingId: string): Promise<void> {
  const queryKey = outgoingSharesKey(serverId);
  // A list request started before the removal must not restore the stopped share.
  await queryClient.cancelQueries({ queryKey });
  queryClient.setQueryData<HostAnswer | null>(
    queryKey,
    (current) =>
      current && {
        ...current,
        shares: current.shares.filter((setting) => setting.settingId !== settingId),
      },
  );
}
