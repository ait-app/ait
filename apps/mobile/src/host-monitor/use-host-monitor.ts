import { useCallback, useState } from "react";
import { newestHostSnapshot } from "./model";
import { useHostStats, type useMonitorSelection } from "./queries";
import type { HostMonitorViewProps } from "./view";

export type MonitorSelection = ReturnType<typeof useMonitorSelection>;

/**
 * One host monitor's state: which host it follows, whether its details are open, and its samples.
 * While the details are closed it reads the summary; while they are open, the history instead, so
 * a host never has two monitor reads in flight. `active` false stops both, as does a hidden page
 * or an offline host (see `useHostStats`).
 */
export function useHostMonitor(
  active: boolean,
  selection: MonitorSelection,
): HostMonitorViewProps | null {
  const [open, setOpen] = useState(false);
  const serverId = selection.host?.serverId ?? "";
  const summary = useHostStats(serverId, false, active && !open);
  const detail = useHostStats(serverId, true, active && open);
  const query = open ? detail : summary;
  const refetch = query.refetch;
  const onRetry = useCallback(() => {
    void refetch();
  }, [refetch]);
  if (!selection.host) return null;
  return {
    host: selection.host,
    hosts: selection.hosts,
    picked: selection.picked,
    onSelect: selection.select,
    open: open && active,
    onOpenChange: setOpen,
    connected: query.connected,
    supported: query.supported,
    restricted: query.restricted,
    failed: query.isError,
    snapshot: query.restricted ? undefined : newestHostSnapshot(summary.data, detail.data),
    onRetry,
  };
}
