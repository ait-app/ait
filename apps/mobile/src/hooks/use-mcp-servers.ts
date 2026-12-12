import { skipToken, useQuery } from "@tanstack/react-query";
import type { ManagedMcpScope } from "@ait/protocol/messages";
import { useHostFeature } from "@/runtime/host-features";
import {
  isSharedResourceServerId,
  useHostRuntimeClient,
  useHostRuntimeIsConnected,
} from "@/runtime/host-runtime";

export const mcpServersQueryKey = (serverId: string) => ["mcp-servers", serverId] as const;

export function mcpProjectDefault(scope: ManagedMcpScope, projectId: string) {
  if (scope.mode === "manual") return false;
  const listed = scope.projectIds.includes(projectId);
  return scope.mode === "all" ? !listed : listed;
}

/** Settings and new Agent drafts share only the Host's redacted inventory. */
export function useMcpServers(serverId: string, enabled = true) {
  const client = useHostRuntimeClient(serverId);
  const connected = useHostRuntimeIsConnected(serverId);
  const supported = useHostFeature(serverId, "managedMcpServers");
  return useQuery({
    queryKey: mcpServersQueryKey(serverId),
    enabled,
    queryFn:
      serverId && client && connected && supported && !isSharedResourceServerId(serverId)
        ? () => client.manageMcpServers({ action: "list" })
        : skipToken,
    retry: false,
  });
}
