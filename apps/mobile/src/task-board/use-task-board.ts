import { useCallback, useMemo } from "react";
import { useShallow } from "zustand/shallow";
import { useAgentDirectoryDemand } from "@/hooks/use-aggregated-agents";
import {
  getHostRuntimeStore,
  isSharedResourceHost,
  useHosts,
  useHostRuntimeConnectionStatuses,
} from "@/runtime/host-runtime";
import { useSessionStore } from "@/stores/session-store";
import { buildTaskBoard, type TaskBoardHost } from "./model";

// The sidebar, status bar and board share an immutable host-list snapshot.
// Keep only its latest projection and release it when the host list goes away.
const boards = new WeakMap<
  ReturnType<typeof useHosts>,
  {
    agents: (TaskBoardHost["agents"] | undefined)[];
    workspaces: (TaskBoardHost["workspaces"] | undefined)[];
    model: ReturnType<typeof buildTaskBoard> & { hasCachedAgents: boolean };
  }
>();

/** Read the shared directory snapshot without starting a second directory demand. */
export function useTaskBoardModel() {
  const hosts = useHosts();
  const hostIds = useMemo(() => hosts.map((host) => host.serverId), [hosts]);
  const agentMaps = useSessionStore(
    useShallow((state) => hostIds.map((id) => state.sessions[id]?.agents)),
  );
  const workspaceMaps = useSessionStore(
    useShallow((state) => hostIds.map((id) => state.sessions[id]?.workspaces)),
  );
  const model = useMemo(() => {
    const cached = boards.get(hosts);
    if (
      cached &&
      hosts.every(
        (_, i) => cached.agents[i] === agentMaps[i] && cached.workspaces[i] === workspaceMaps[i],
      )
    )
      return cached.model;
    const inputs: TaskBoardHost[] = hosts.map((host, index) => ({
      serverId: host.serverId,
      label: host.label,
      shared: isSharedResourceHost(host),
      agents: agentMaps[index] ?? new Map(),
      workspaces: workspaceMaps[index] ?? new Map(),
    }));
    const board = {
      ...buildTaskBoard(inputs),
      // The tree also drops agents of archiving workspaces; they are still loaded data.
      hasCachedAgents: inputs.some((input) =>
        [...input.agents.values()].some((agent) => !agent.archivedAt),
      ),
    };
    boards.set(hosts, { agents: agentMaps, workspaces: workspaceMaps, model: board });
    return board;
  }, [agentMaps, workspaceMaps, hosts]);
  return { ...model, hosts, hostIds };
}

/** Directory demand is shared with the sidebar; no per-agent history subscriptions. */
export function useTaskBoard() {
  const model = useTaskBoardModel();
  const { hosts, hostIds } = model;
  const { loading, refreshAll } = useAgentDirectoryDemand(hostIds);
  const statuses = useHostRuntimeConnectionStatuses(hostIds);
  // The directory hook subscribes to runtime changes, including errors while a
  // connection remains online. Do not present failed loads as an empty board.
  const unavailableHosts = hosts.filter((host) => {
    const snapshot = getHostRuntimeStore().getSnapshot(host.serverId);
    return (
      statuses.get(host.serverId) !== "online" ||
      Boolean(snapshot?.agentDirectoryError || snapshot?.workspaceDirectoryError)
    );
  });
  const allUnavailable = hosts.length > 0 && unavailableHosts.length === hosts.length;
  const connecting = hosts.some((host) => statuses.get(host.serverId) === "connecting");
  const refresh = useCallback(() => {
    const runtime = getHostRuntimeStore();
    for (const host of hosts) {
      if (runtime.getSnapshot(host.serverId)?.connectionStatus !== "online")
        runtime.retryConnection(host.serverId);
    }
    refreshAll();
  }, [hosts, refreshAll]);
  return {
    ...model,
    hosts,
    statuses,
    unavailableHosts,
    allUnavailable,
    isInitialLoad: loading && !model.hasCachedAgents && (!allUnavailable || connecting),
    refresh,
  };
}
