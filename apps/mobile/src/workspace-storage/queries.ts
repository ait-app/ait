import { useCallback, useState } from "react";
import { CancelledError, skipToken, useQueryClient } from "@tanstack/react-query";
import type {
  WorkspaceStorage,
  WorkspaceStorageCompactOutcome,
  WorkspaceStorageDoctorOutcome,
} from "@ait/protocol/workspace-storage";
import { useFetchQuery } from "@/data/query";
import { useAppVisible } from "@/hooks/use-app-visible";
import { getSharedHostScope } from "@/hosts/host-groups";
import { useHostFeature } from "@/runtime/host-features";
import { getHostRuntimeStore, useHosts, useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { toErrorMessage } from "@/utils/error-messages";

/** While the host measures, its progress is read this often. */
const SCAN_POLL_MS = 1_000;

const storageQueryKey = (serverId: string) => ["workspace-storage", serverId] as const;

/**
 * The host's current or last storage scan, plus on-demand LayerFS Store compaction and health
 * checks. Reading measures nothing: `scan` starts one, and the host is polled only until that
 * scan completes. A scan another client started shows up here too.
 */
export function useWorkspaceStorage(serverId: string) {
  const visible = useAppVisible();
  const connected = useHostRuntimeIsConnected(serverId);
  const supported = useHostFeature(serverId, "workspaceStorage");
  const maintenanceSupported = useHostFeature(serverId, "workspaceStorageLayerFs");
  const host = useHosts().find((candidate) => candidate.serverId === serverId);
  const scope = host ? getSharedHostScope(host) : null;
  const queryClient = useQueryClient();
  const [starting, setStarting] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const [compacting, setCompacting] = useState(false);
  const [compactResult, setCompactResult] = useState<
    readonly WorkspaceStorageCompactOutcome[] | null
  >(null);
  const [compactError, setCompactError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [doctorResult, setDoctorResult] = useState<readonly WorkspaceStorageDoctorOutcome[] | null>(
    null,
  );
  const [doctorError, setDoctorError] = useState<string | null>(null);

  const query = useFetchQuery<WorkspaceStorage>({
    queryKey: storageQueryKey(serverId),
    queryFn: serverId
      ? async ({ signal }) => {
          const client = getHostRuntimeStore().getClient(serverId);
          if (!client) throw new Error("Host connection unavailable");
          const { requestId: _requestId, ...storage } = await client.getWorkspaceStorage();
          if (signal.aborted) throw new CancelledError();
          return storage;
        }
      : skipToken,
    enabled: visible && connected && supported,
    dataShape: "value",
    staleTimeMs: 0,
    refetchInterval: (current) => (current.state.data?.state === "scanning" ? SCAN_POLL_MS : false),
    refetchIntervalInBackground: false,
    retry: false,
  });

  const scan = useCallback(async () => {
    const client = getHostRuntimeStore().getClient(serverId);
    if (!client) return;
    setStarting(true);
    setScanError(null);
    try {
      const { requestId: _requestId, ...storage } = await client.scanWorkspaceStorage();
      queryClient.setQueryData<WorkspaceStorage>(storageQueryKey(serverId), storage);
    } catch (error) {
      setScanError(toErrorMessage(error));
    } finally {
      setStarting(false);
    }
  }, [queryClient, serverId]);

  const compact = useCallback(
    async (store?: string) => {
      const client = getHostRuntimeStore().getClient(serverId);
      if (!client) return;
      setCompacting(true);
      setCompactError(null);
      try {
        const result = await client.compactWorkspaceStorage(store ? { store } : {});
        setCompactResult(result.outcomes);
        if (result.layerfsStores) {
          queryClient.setQueryData<WorkspaceStorage>(storageQueryKey(serverId), (current) =>
            current ? { ...current, layerfsStores: result.layerfsStores } : current,
          );
        }
      } catch (error) {
        setCompactError(toErrorMessage(error));
      } finally {
        setCompacting(false);
      }
    },
    [queryClient, serverId],
  );

  const doctor = useCallback(
    async (store?: string) => {
      const client = getHostRuntimeStore().getClient(serverId);
      if (!client) return;
      setChecking(true);
      setDoctorError(null);
      try {
        const result = await client.doctorWorkspaceStorage(store ? { store } : {});
        setDoctorResult(result.outcomes);
      } catch (error) {
        setDoctorError(toErrorMessage(error));
      } finally {
        setChecking(false);
      }
    },
    [serverId],
  );

  return {
    storage: query.data ?? null,
    connected,
    supported,
    maintenanceSupported,
    /** A guest of one project or workspace: the host shows storage to whole-host operators only. */
    restricted: scope === "project" || scope === "workspace",
    /** The first read of this host's scan has not answered yet. */
    loading: query.isPending && query.fetchStatus === "fetching",
    /** A scan is being started or the host is measuring. */
    scanning: starting || query.data?.state === "scanning",
    error: scanError ?? (query.error ? toErrorMessage(query.error) : null),
    scan,
    compacting,
    compactResult,
    compactError,
    compact,
    checking,
    doctorResult,
    doctorError,
    doctor,
  };
}
