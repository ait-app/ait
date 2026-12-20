import { useCallback, useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import {
  getDesktopDaemonLogs,
  getDesktopDaemonStatus,
  shouldUseDesktopDaemon,
  type DesktopDaemonLogs,
  type DesktopDaemonStatus,
} from "@/desktop/daemon/desktop-daemon";
import { listenToDesktopEvent } from "@/desktop/electron/events";
import { useDesktopIpcQueryErrorToast } from "@/desktop/hooks/desktop-ipc-error";

const DAEMON_STATUS_QUERY_KEY = ["desktopDaemonStatus"] as const;

interface DaemonStatusData {
  status: DesktopDaemonStatus;
  logs: DesktopDaemonLogs;
}

export function useDaemonStatus() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const enabled = shouldUseDesktopDaemon();

  const query = useQuery<DaemonStatusData, Error>({
    queryKey: DAEMON_STATUS_QUERY_KEY,
    enabled,
    staleTime: 30_000,
    refetchOnMount: "always",
    retry: false,
    queryFn: async () => {
      const [status, logs] = await Promise.all([getDesktopDaemonStatus(), getDesktopDaemonLogs()]);
      return { status, logs };
    },
  });
  useEffect(() => {
    if (!enabled) return;
    // The desktop retries adopting a kept daemon (ADR-207) and restarts an adopted one on an
    // updated binary (ADR-341) by itself.
    const unsubscribe = listenToDesktopEvent("desktop-daemon-status-changed", () => {
      // A read already in flight may have sampled the daemon before the change, and an
      // invalidation alone would wait for a first load to finish, so that read is dropped.
      void queryClient
        .cancelQueries({ queryKey: DAEMON_STATUS_QUERY_KEY })
        .then(() => queryClient.invalidateQueries({ queryKey: DAEMON_STATUS_QUERY_KEY }));
    }).catch(() => undefined);
    return () => {
      void unsubscribe.then((stop) => stop?.());
    };
  }, [enabled, queryClient]);
  useDesktopIpcQueryErrorToast({
    error: query.error,
    message: t("desktop.daemon.loadFailed"),
    logLabel: "[DesktopDaemon] Failed to load daemon status",
  });

  const setStatus = useCallback(
    (status: DesktopDaemonStatus) => {
      queryClient.setQueryData<DaemonStatusData>(DAEMON_STATUS_QUERY_KEY, (prev) =>
        prev ? { ...prev, status } : undefined,
      );
    },
    [queryClient],
  );

  const refetch = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: DAEMON_STATUS_QUERY_KEY });
  }, [queryClient]);

  return {
    data: query.data ?? null,
    isLoading: query.isLoading,
    error: query.error instanceof Error ? query.error.message : null,
    setStatus,
    refetch,
  };
}
