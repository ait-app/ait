import type { ManagedMcpAction, ManagedMcpResult } from "@ait/protocol/messages";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { StyleSheet } from "react-native-unistyles";
import { mcpServersQueryKey, useMcpServers } from "@/hooks/use-mcp-servers";
import { useHostRuntimeClient } from "@/runtime/host-runtime";
import { toErrorMessage } from "@/utils/error-messages";

export function useMcpSettings(serverId: string) {
  const client = useHostRuntimeClient(serverId);
  const cache = useQueryClient();
  const query = useMcpServers(serverId);
  const [pending, setPending] = useState<ManagedMcpAction["action"] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = async (action: ManagedMcpAction) => {
    if (!client || !query.isEnabled || pending) return;
    setPending(action.action);
    setError(null);
    try {
      const result = await client.manageMcpServers(action);
      // Only cache the redacted inventory. Previews and write-only inputs belong to the editor.
      const queryKey = mcpServersQueryKey(serverId);
      await cache.cancelQueries({ queryKey });
      cache.setQueryData<ManagedMcpResult>(queryKey, { servers: result.servers });
      return result;
    } catch (e) {
      setError(toErrorMessage(e));
    } finally {
      setPending(null);
    }
  };
  return { query, pending, error, run, clearError: () => setError(null) };
}

export const styles = StyleSheet.create((theme) => ({
  actions: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: theme.spacing[2] },
  fields: { gap: theme.spacing[3] },
  row: { flexDirection: "row", alignItems: "center", gap: theme.spacing[2] },
  field: { flex: 1, minWidth: 0 },
  server: {
    paddingVertical: theme.spacing[3],
    paddingHorizontal: theme.spacing[3],
    gap: theme.spacing[2],
  },
}));
