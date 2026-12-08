import { HostMonitorView } from "./view";
import { useHostMonitor } from "./use-host-monitor";

export function HostMonitorSidebar({ active }: { active: boolean }) {
  const monitor = useHostMonitor(active);
  if (!monitor) return null;
  return <HostMonitorView {...monitor} />;
}
