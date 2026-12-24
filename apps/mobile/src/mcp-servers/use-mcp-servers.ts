import { useCallback, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import type { DaemonClient } from "@ait/client/internal/daemon-client";
import type { McpSnapshot } from "@ait/protocol/messages";
import { useFetchQuery } from "@/data/query";
import { useHostFeature } from "@/runtime/host-features";
import {
  isSharedResourceServerId,
  useHostRuntimeClient,
  useHostRuntimeIsConnected,
} from "@/runtime/host-runtime";
import { toErrorMessage } from "@/utils/error-messages";
import { showAlert } from "@/utils/show-alert";

export interface McpServersState {
  connected: boolean;
  /** Connected to a Host whose owner may manage its MCP servers. */
  available: boolean;
  snapshot: McpSnapshot | null;
  /** The last read failed; `snapshot` then holds the one before it. */
  error: Error | null;
  refreshing: boolean;
  /** A change is being written; every other change waits for it. */
  busy: boolean;
  refresh: () => Promise<void>;
  setEnabled: (input: { name: string; provider: string; enabled: boolean }) => Promise<void>;
  remove: (name: string) => Promise<void>;
  /** Resolves to the failure message, or null once saved. */
  save: (input: Parameters<DaemonClient["saveMcpServer"]>[0]) => Promise<string | null>;
  /** Never cached: a definition belongs to the open editor only. */
  getDefinition: (name: string, provider?: string) => ReturnType<DaemonClient["getMcpServer"]>;
}

export function useMcpServers(serverId: string): McpServersState {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const client = useHostRuntimeClient(serverId);
  const connected = useHostRuntimeIsConnected(serverId);
  const supported = useHostFeature(serverId, "mcpServerManagement");
  const available =
    client !== null && connected && supported && !isSharedResourceServerId(serverId);
  const queryKey = useMemo(() => ["host", serverId, "mcp-servers"] as const, [serverId]);
  const query = useFetchQuery<McpSnapshot, Error>({
    queryKey,
    queryFn: () => {
      if (!client) throw new Error(t("settings.mcp.unavailable"));
      return client.listMcpServers();
    },
    enabled: available,
    retry: false,
    dataShape: "value",
    staleTimeMs: 0,
  });
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const refetch = query.refetch;

  // Not a react-query mutation: its cache would keep the variables, which carry secrets.
  const change = useCallback(
    async (write: (target: DaemonClient) => Promise<McpSnapshot>): Promise<string | null> => {
      if (!client || !available || busyRef.current) return t("settings.mcp.unavailable");
      busyRef.current = true;
      setBusy(true);
      try {
        const { providers, servers } = await write(client);
        await queryClient.cancelQueries({ queryKey });
        queryClient.setQueryData<McpSnapshot>(queryKey, { providers, servers });
        return null;
      } catch (error) {
        await refetch();
        return toErrorMessage(error);
      } finally {
        busyRef.current = false;
        setBusy(false);
      }
    },
    [available, client, queryClient, queryKey, refetch, t],
  );

  /** For a change with no form to show its failure in. */
  const changeOrAlert = useCallback(
    async (write: (target: DaemonClient) => Promise<McpSnapshot>) => {
      if (busyRef.current) return;
      const message = await change(write);
      if (message !== null) showAlert(t("settings.mcp.updateFailed"), message);
    },
    [change, t],
  );

  const refresh = useCallback(async () => {
    if (available) await refetch();
  }, [available, refetch]);
  const setEnabled = useCallback(
    async (input: { name: string; provider: string; enabled: boolean }) => {
      await changeOrAlert((target) => target.setMcpServerEnabled(input));
    },
    [changeOrAlert],
  );
  const remove = useCallback(
    async (name: string) => {
      await changeOrAlert((target) => target.removeMcpServer(name));
    },
    [changeOrAlert],
  );
  const save = useCallback<McpServersState["save"]>(
    (input) => change((target) => target.saveMcpServer(input)),
    [change],
  );
  const getDefinition = useCallback(
    async (name: string, provider?: string) => {
      if (!client) throw new Error(t("settings.mcp.unavailable"));
      return client.getMcpServer(name, provider);
    },
    [client, t],
  );

  return {
    connected,
    available,
    snapshot: query.data ?? null,
    error: query.error,
    refreshing: query.isFetching,
    busy,
    refresh,
    setEnabled,
    remove,
    save,
    getDefinition,
  };
}
