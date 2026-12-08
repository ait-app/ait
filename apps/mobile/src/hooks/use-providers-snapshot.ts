import { useCallback, useEffect, useMemo, useRef } from "react";
import { CancelledError, useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import type { AgentProvider, ProviderSnapshotEntry } from "@ait/protocol/agent-types";
import type { DaemonClient } from "@ait/client/internal/daemon-client";
import { useRetainedPanelActive } from "@/hooks/use-retained-panel-active";
import {
  getHostRuntimeStore,
  useHostRuntimeClient,
  useHostRuntimeIsConnected,
} from "@/runtime/host-runtime";
import { useSessionStore } from "@/stores/session-store";
import { useReplicaQuery } from "@/data/query";
import { queryClient as singletonQueryClient } from "@/data/query-client";
import {
  normalizeProvidersSnapshotCwd,
  providersSnapshotQueryKey,
  fetchProvidersSnapshot,
  refreshProvidersOnAccess,
} from "@/data/providers-snapshot";

export type ProvidersSnapshotClient = Pick<
  DaemonClient,
  "getProvidersSnapshot" | "refreshProvidersSnapshot"
>;

type SelectorOpenRefetchDecision = "refetch-stale" | "refetch-always";

/** Matches the host's catalog cache lifetime, after which a read re-discovers anyway. */
const ACCESS_REFRESH_MAX_AGE_MS = 60_000;

interface RefreshRequest {
  providers?: AgentProvider[];
  maxAgeMs?: number;
}

export function selectorOpenRefetchDecision(input: {
  entries: ProviderSnapshotEntry[] | undefined;
  selectedProvider: AgentProvider | null | undefined;
}): SelectorOpenRefetchDecision {
  if (!input.selectedProvider) {
    return "refetch-stale";
  }
  const selectedEntry = input.entries?.find((entry) => entry.provider === input.selectedProvider);
  if (!selectedEntry || selectedEntry.status === "loading") {
    return "refetch-always";
  }
  return "refetch-stale";
}

interface UseProvidersSnapshotResult {
  entries: ProviderSnapshotEntry[] | undefined;
  isLoading: boolean;
  isFetching: boolean;
  isRefreshing: boolean;
  error: string | null;
  supportsSnapshot: boolean;
  refresh: (providers?: AgentProvider[]) => Promise<void>;
  refetchIfStale: (selectedProvider?: AgentProvider | null) => void;
}

interface UseProvidersSnapshotOptions {
  enabled?: boolean;
  cwd?: string | null;
}

export function useProvidersSnapshot(
  serverId: string | null,
  options: UseProvidersSnapshotOptions = {},
): UseProvidersSnapshotResult {
  const { t } = useTranslation();
  const retainedPanelActive = useRetainedPanelActive();
  const queryClient = useQueryClient();
  const client = useHostRuntimeClient(serverId ?? "");
  const enabled = (options.enabled ?? true) && retainedPanelActive;
  const isConnected = useHostRuntimeIsConnected(serverId ?? "");
  const cwd = normalizeProvidersSnapshotCwd(options.cwd);
  const supportsSnapshot = useSessionStore(
    (state) => state.sessions[serverId ?? ""]?.serverInfo?.features?.providersSnapshot === true,
  );

  const queryKey = useMemo(() => providersSnapshotQueryKey(serverId, cwd), [cwd, serverId]);

  // A refresh started for one directory must stop publishing once this consumer
  // moves to another; the host-runtime subscription alone cannot see cwd changes.
  const scopeCwdRef = useRef(cwd);
  const scopeListenersRef = useRef(new Set<() => void>());
  useEffect(() => {
    scopeCwdRef.current = cwd;
    for (const notify of scopeListenersRef.current) notify();
  }, [cwd]);

  const snapshotQuery = useReplicaQuery<Awaited<ReturnType<typeof fetchProvidersSnapshot>>>({
    queryKey,
    // The content-hash cache already owns catalog and model identity.
    structuralSharing: false,
    enabled: Boolean(enabled && supportsSnapshot && serverId && client && isConnected),
    pushEvent: "provider.snapshot.update",
    // Lazy discovery must converge even if its completion push was missed.
    refetchInterval: (query) =>
      query.state.data?.refreshing?.length ||
      query.state.data?.entries.some((entry) => entry.status === "loading")
        ? 1_000
        : false,
    queryFn: async ({ signal }) => {
      if (!client || !serverId) {
        throw new Error(t("workspace.terminal.hostDisconnected"));
      }
      return fetchProvidersSnapshot({ client, serverId, cwd, queryClient, signal });
    },
  });

  const refreshMutation = useMutation({
    mutationFn: async ({ providers, maxAgeMs }: RefreshRequest = {}) => {
      if (!client || !serverId || !enabled || !isConnected || !supportsSnapshot) {
        return;
      }
      try {
        const scopeListeners = scopeListenersRef.current;
        const runtime = getHostRuntimeStore();
        const owner = runtime.getSnapshot(serverId);
        await refreshProvidersOnAccess({
          client,
          queryClient,
          serverId,
          cwd,
          providers,
          maxAgeMs,
          isCurrent: () => {
            const current = runtime.getSnapshot(serverId);
            return (
              current?.client === client &&
              current.connectionStatus === "online" &&
              current.connectionEpoch === owner?.connectionEpoch &&
              current.clientGeneration === owner?.clientGeneration
            );
          },
          isScopeCurrent: () => scopeCwdRef.current === cwd,
          subscribe: (notify) => {
            scopeListeners.add(notify);
            const unsubscribeHost = runtime.subscribe(serverId, notify);
            return () => {
              scopeListeners.delete(notify);
              unsubscribeHost();
            };
          },
        });
      } catch (error) {
        if (!(error instanceof CancelledError)) throw error;
      }
    },
  });
  const { mutateAsync: refreshSnapshot, isPending: isRefreshing } = refreshMutation;

  const refresh = useCallback(
    async (providers?: AgentProvider[]) => {
      await refreshSnapshot({ providers });
    },
    [refreshSnapshot],
  );

  const refetchIfStale = useCallback(
    (selectedProvider?: AgentProvider | null) => {
      if (enabled && supportsSnapshot && client && serverId && isConnected) {
        // Opening a selector re-discovers only catalogs older than the host's own cache
        // lifetime; the shown catalog stays in place while that happens.
        void refreshSnapshot({
          providers: selectedProvider ? [selectedProvider] : undefined,
          maxAgeMs: ACCESS_REFRESH_MAX_AGE_MS,
        }).catch(() => {
          // The shared snapshot retains candidates and projects the failure.
        });
        return;
      }
      const decision = selectorOpenRefetchDecision({
        entries: snapshotQuery.data?.entries,
        selectedProvider,
      });
      if (decision === "refetch-always") {
        void queryClient.refetchQueries({ queryKey, type: "active" });
        return;
      }
      void queryClient.refetchQueries({ queryKey, type: "active", stale: true });
    },
    [
      client,
      enabled,
      isConnected,
      queryClient,
      queryKey,
      refreshSnapshot,
      serverId,
      snapshotQuery.data?.entries,
      supportsSnapshot,
    ],
  );

  return {
    entries: snapshotQuery.data?.entries ?? undefined,
    isLoading: snapshotQuery.isLoading,
    isFetching: snapshotQuery.isFetching,
    isRefreshing,
    error:
      snapshotQuery.error instanceof Error
        ? snapshotQuery.error.message
        : refreshMutation.error instanceof Error
          ? refreshMutation.error.message
          : null,
    supportsSnapshot,
    refresh,
    refetchIfStale,
  };
}

export function prefetchProvidersSnapshot(
  serverId: string,
  client: DaemonClient,
  options: { cwd?: string | null } = {},
): void {
  const cwd = normalizeProvidersSnapshotCwd(options.cwd);
  const queryKey = providersSnapshotQueryKey(serverId, cwd);
  void singletonQueryClient.prefetchQuery({
    queryKey,
    staleTime: Infinity,
    structuralSharing: false,
    queryFn: ({ signal }) =>
      fetchProvidersSnapshot({
        client,
        serverId,
        cwd,
        queryClient: singletonQueryClient,
        signal,
      }),
  });
}
