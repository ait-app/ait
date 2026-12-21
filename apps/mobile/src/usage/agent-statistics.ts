import type { AgentStatistics } from "@ait/protocol/messages";
import { useShallow } from "zustand/shallow";
import { useFetchQuery } from "@/data/query";
import { useHostRuntimeSnapshot } from "@/runtime/host-runtime";
import { useSessionStore } from "@/stores/session-store";

/** Shared by the opt-in status item and the open details. Never poll the history. */
export function useAgentStatistics(serverId: string, agentId: string, scope: "latest" | "history") {
  const host = useHostRuntimeSnapshot(serverId);
  const { running, turnId, lastActivity } = useSessionStore(
    useShallow((state) => {
      const session = state.sessions[serverId];
      const agent = session?.agents.get(agentId) ?? session?.agentDetails.get(agentId);
      const turn = agent?.turn;
      return {
        running: turn?.phase === "open" || agent?.status === "running",
        turnId: turn?.phase === "open" ? turn.turnId : null,
        lastActivity: agent?.lastActivityAt?.getTime(),
      };
    }),
  );
  const online = host?.connectionStatus === "online" && !!host.client;
  const query = useFetchQuery({
    queryKey: [
      "agentStatistics",
      serverId,
      host?.clientGeneration,
      host?.connectionEpoch,
      agentId,
      scope,
      turnId,
      running,
      running ? null : lastActivity,
    ],
    enabled: online,
    dataShape: "value",
    staleTimeMs: 0,
    gcTime: 0,
    retry: false,
    refetchInterval: running && scope === "latest" ? 3000 : false,
    queryFn: async ({ signal }) => {
      if (!host?.client) throw new Error("Host disconnected");
      const result = await host.client.getAgentStatistics({
        agentId,
        scope,
        ...(scope === "latest" && turnId ? { turnId } : {}),
      });
      if (signal.aborted) throw new Error("Statistics query cancelled");
      return result;
    },
  });
  return {
    data: online && !query.isError ? query.data : undefined,
    loading: online && query.isPending,
  };
}

export function generationRate(sample: NonNullable<AgentStatistics["generation"]>): string {
  return `≈ ${((sample.tokens * 1000) / sample.elapsedMs).toFixed(1)} tok/s`;
}
