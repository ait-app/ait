import { useMemo, useCallback, useEffect, useRef, useSyncExternalStore } from "react";
import equal from "fast-deep-equal";
import { useShallow } from "zustand/shallow";
import { useSessionStore } from "@/stores/session-store";
import type { AgentDirectoryEntry } from "@/types/agent-directory";
import type { Agent } from "@/stores/session-store";
import { getHostRuntimeStore, useHosts } from "@/runtime/host-runtime";

export interface AggregatedAgent extends AgentDirectoryEntry {
  serverId: string;
  serverLabel: string;
}

interface AggregatedAgentsResult {
  agents: AggregatedAgent[];
  isInitialLoad: boolean;
  refreshAll: () => void;
}

/** The board needs directory freshness and errors, not a second sorted list of every agent. */
export function useAgentDirectoryDemand(
  serverIds: readonly string[],
  demand = true,
  enabled = true,
) {
  "use no memo"; // Directory snapshots change without changing the runtime reference.
  const runtime = getHostRuntimeStore();
  useEffect(() => {
    if (!demand) return;
    const releases = serverIds.map((serverId) => runtime.acquireDirectoryDemand(serverId));
    return () => releases.forEach((release) => release());
  }, [demand, runtime, serverIds]);
  // A directory error can change while a host stays online. Keep the version
  // subscription separate from the expensive row projection below.
  useSyncExternalStore(
    useCallback(
      (notify: () => void) => (enabled ? runtime.subscribeAll(notify) : () => {}),
      [enabled, runtime],
    ),
    () => (enabled ? runtime.getVersion() : 0),
    () => 0,
  );
  const loading =
    enabled &&
    serverIds.some((id) => {
      const status = runtime.getSnapshot(id)?.agentDirectoryStatus ?? "initial_loading";
      return status === "initial_loading" || status === "revalidating";
    });
  const refreshAll = useCallback(() => {
    if (!demand) return;
    for (const serverId of serverIds) void runtime.refreshDirectories(serverId);
  }, [demand, runtime, serverIds]);

  return { loading, refreshAll };
}

export function useAggregatedAgents(options?: {
  includeArchived?: boolean;
  demand?: boolean;
  /** A closed picker has no consumer, even for cached rows. */
  enabled?: boolean;
}): AggregatedAgentsResult {
  const daemons = useHosts();
  const includeArchived = options?.includeArchived ?? false;
  const enabled = options?.enabled ?? true;
  const demand = enabled && (options?.demand ?? true);
  const serverIds = useMemo(() => daemons.map((daemon) => daemon.serverId), [daemons]);
  const { loading, refreshAll } = useAgentDirectoryDemand(serverIds, demand, enabled);
  const sessionAgents = useSessionStore(
    useShallow((state) => {
      const result: Record<string, Map<string, Agent> | undefined> = {};
      if (!enabled) return result;
      for (const [serverId, session] of Object.entries(state.sessions)) {
        result[serverId] = session.agents;
      }
      return result;
    }),
  );

  // Keyed by "serverId:agentId" — reuse the previous AggregatedAgent object when
  // none of its fields changed, so downstream memo/shallow comparisons can bail early.
  const prevAgentsRef = useRef<Map<string, AggregatedAgent>>(new Map());
  // Preserved sorted array — returned as-is when every element kept its identity
  // and order, so callers using reference equality skip re-renders entirely.
  const prevSortedRef = useRef<AggregatedAgent[]>([]);

  const agents = useMemo(() => {
    const allAgents: AggregatedAgent[] = [];
    const serverLabelById = new Map(
      daemons.map((daemon) => [daemon.serverId, daemon.label] as const),
    );

    // Derive agent directory from all sessions
    for (const [serverId, agents] of Object.entries(sessionAgents)) {
      if (!agents || agents.size === 0) {
        continue;
      }
      const serverLabel = serverLabelById.get(serverId) ?? serverId;
      for (const agent of agents.values()) {
        if (!includeArchived && agent.archivedAt) {
          continue;
        }
        const nextAgent: AggregatedAgent = {
          management: agent.management,
          id: agent.id,
          serverId,
          serverLabel,
          title: agent.title ?? null,
          status: agent.status,
          turn: agent.turn,
          lastActivityAt: agent.lastActivityAt,
          cwd: agent.cwd,
          workspaceId: agent.workspaceId,
          provider: agent.provider,
          pendingPermissionCount: agent.pendingPermissions.length,
          requiresAttention: agent.requiresAttention,
          attentionReason: agent.attentionReason,
          attentionTimestamp: agent.attentionTimestamp,
          archivedAt: agent.archivedAt,
          createdAt: agent.createdAt,
          labels: agent.labels,
          projectPlacement: agent.projectPlacement,
        };
        const cacheKey = `${serverId}:${agent.id}`;
        const prev = prevAgentsRef.current.get(cacheKey);
        // Preserve object identity when fields are unchanged so callers can use
        // reference equality (useShallow, memo) to skip re-renders.
        allAgents.push(prev !== undefined && equal(prev, nextAgent) ? prev : nextAgent);
      }
    }

    // Sort by: running agents first, then by most recent activity
    allAgents.sort((left, right) => {
      const leftRunning = left.turn.phase === "open";
      const rightRunning = right.turn.phase === "open";
      if (leftRunning && !rightRunning) {
        return -1;
      }
      if (!leftRunning && rightRunning) {
        return 1;
      }
      const leftTime = left.lastActivityAt.getTime();
      const rightTime = right.lastActivityAt.getTime();
      return rightTime - leftTime;
    });

    // Update the identity cache for the next render pass.
    const nextCache = new Map<string, AggregatedAgent>();
    for (const agent of allAgents) {
      nextCache.set(`${agent.serverId}:${agent.id}`, agent);
    }
    prevAgentsRef.current = nextCache;

    // If every element kept its reference identity and the order is the same,
    // return the previous array so downstream reference comparisons can bail.
    const prevSorted = prevSortedRef.current;
    const stableAgents =
      allAgents.length === prevSorted.length &&
      allAgents.every((agent, i) => agent === prevSorted[i])
        ? prevSorted
        : allAgents;
    prevSortedRef.current = stableAgents;

    return stableAgents;
  }, [daemons, includeArchived, sessionAgents]);

  return {
    agents,
    isInitialLoad: loading && agents.length === 0,
    refreshAll,
  };
}
