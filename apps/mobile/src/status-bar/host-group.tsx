import { ArrowDown, ArrowUp, Cpu, HardDrive, MemoryStick, RotateCw } from "lucide-react-native";
import { Pressable, View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import { DropdownMenu } from "@/components/ui/dropdown-menu";
import {
  bytes,
  memoryPercent,
  percent,
  reportsMemoryPressure,
  resolveHostMonitorState,
} from "@/host-monitor/model";
import { useHostMonitor, type MonitorSelection } from "@/host-monitor/use-host-monitor";
import { HostMonitorDetailsMenu } from "@/host-monitor/view";
import { getHostRuntimeStore, useHostRuntimeConnectionStatus } from "@/runtime/host-runtime";
import { diskUsedPercent, isCpuAlert, systemDisk } from "./model";
import { ICON_SIZE, StatusBarCard, StatusBarItem, StatusBarValue, type CardLine } from "./parts";

interface HostGroupProps {
  showCpu: boolean;
  showMemory: boolean;
  showDisk: boolean;
  showNetwork: boolean;
}

/**
 * The host and its numbers. Every item opens the same host details, anchored to the host name
 * and opening upward. Mounted only with the bar, so the summary polls only while the bar shows;
 * `useHostStats` also pauses it while the page is hidden or the host is offline.
 */
export function HostGroup({
  selection,
  ...items
}: HostGroupProps & { selection: MonitorSelection }) {
  const monitor = useHostMonitor(true, selection);
  if (!monitor) return null;
  return <HostGroupItems monitor={monitor} {...items} />;
}

function HostGroupItems({
  monitor,
  showCpu,
  showMemory,
  showDisk,
  showNetwork,
}: HostGroupProps & { monitor: NonNullable<ReturnType<typeof useHostMonitor>> }) {
  const { t } = useTranslation();
  const { theme } = useUnistyles();
  const connection = useHostRuntimeConnectionStatus(monitor.host.serverId);
  const { state, stale } = resolveHostMonitorState(monitor);
  const snapshot = monitor.snapshot;
  const current = stale ? undefined : snapshot?.current;
  const cpu = current?.cpuPercent ?? null;
  const memory = current ? memoryPercent(current) : null;
  const memoryPressure = reportsMemoryPressure(current);
  const disk = stale ? null : systemDisk(snapshot);
  const diskUsed = diskUsedPercent(disk);
  // A host still connecting is not offline yet: it stays neutral until the connection fails.
  const offline = state === "offline" && connection !== "connecting";
  const hostLabel = monitor.host.label;
  const openDetails = () => monitor.onOpenChange(true);
  const action = t("statusBar.host.action");
  const cardDisabled = monitor.open;
  const dotColor = offline
    ? theme.colors.statusDotDanger
    : state
      ? theme.colors.foregroundMuted
      : theme.colors.statusDotSuccess;
  // Why a number is missing, when it is: the same wording the details use.
  const missingLine: CardLine | null =
    state === null || state === "loading"
      ? null
      : { text: t(state === "offline" ? "hostMonitor.offline" : `hostMonitor.${state}`) };
  const muted = theme.colors.foregroundMuted;

  return (
    <DropdownMenu open={monitor.open} onOpenChange={monitor.onOpenChange} compactMode="sheet">
      <StatusBarItem
        id="host"
        zone="left"
        menuTrigger
        cardDisabled={cardDisabled}
        accessibilityLabel={`${t("hostMonitor.title")}: ${hostLabel}`}
        content={
          <StatusBarCard
            headline={
              offline
                ? t("workspace.route.hostOffline", { hostName: hostLabel })
                : state === "offline"
                  ? `${hostLabel} · ${t("common.connectionStatus.connecting")}`
                  : t("statusBar.host.connected", { host: hostLabel })
            }
            lines={[
              offline ? { text: t("statusBar.host.offlineDetail"), tone: "danger" } : null,
              !offline && state && state !== "offline" && state !== "loading"
                ? { text: t(`hostMonitor.${state}`) }
                : null,
              !offline && snapshot
                ? {
                    text: [
                      snapshot.platform,
                      t("hostMonitor.cores", { count: snapshot.cpuCount }),
                      snapshot.uptimeSeconds === null
                        ? null
                        : t("statusBar.host.uptime", {
                            hours: Math.floor(snapshot.uptimeSeconds / 3600),
                          }),
                    ]
                      .filter(Boolean)
                      .join(" · "),
                  }
                : null,
            ]}
            action={action}
          />
        }
      >
        <View style={[styles.dot, { backgroundColor: dotColor }]} />
        <StatusBarValue strong tone={offline ? "danger" : null}>
          {hostLabel}
        </StatusBarValue>
      </StatusBarItem>
      {offline ? (
        <Pressable
          testID="status-bar-host-reconnect"
          accessibilityRole="button"
          accessibilityLabel={t("statusBar.host.reconnect")}
          onPress={() => getHostRuntimeStore().retryConnection(monitor.host.serverId)}
          style={({ hovered }) => [styles.reconnect, hovered && styles.reconnectHovered]}
        >
          <RotateCw size={ICON_SIZE} color={muted} />
        </Pressable>
      ) : null}
      {showCpu ? (
        <StatusBarItem
          id="cpu"
          zone="left"
          onPress={openDetails}
          cardDisabled={cardDisabled}
          accessibilityLabel={`CPU ${percent(cpu)}`}
          content={
            <StatusBarCard
              headline={t("statusBar.cpu.headline", { value: percent(cpu) })}
              lines={[
                isCpuAlert(cpu) ? { text: t("statusBar.cpu.high"), tone: "danger" } : null,
                snapshot ? { text: t("hostMonitor.cores", { count: snapshot.cpuCount }) } : null,
                missingLine,
              ]}
              action={action}
            />
          }
        >
          <Cpu size={ICON_SIZE} color={muted} />
          <StatusBarValue tone={isCpuAlert(cpu) ? "danger" : null}>{percent(cpu)}</StatusBarValue>
        </StatusBarItem>
      ) : null}
      {showMemory ? (
        <StatusBarItem
          id="memory"
          zone="left"
          onPress={openDetails}
          cardDisabled={cardDisabled}
          accessibilityLabel={`${t(memoryPressure ? "hostMonitor.memoryPressure" : "hostMonitor.memory")} ${percent(memory)}`}
          content={
            <StatusBarCard
              headline={t(
                memoryPressure ? "statusBar.memory.pressureHeadline" : "statusBar.memory.headline",
                { value: percent(memory) },
              )}
              lines={[
                current
                  ? {
                      text: `${bytes(current.memoryUsedBytes)} / ${bytes(current.memoryTotalBytes)}`,
                    }
                  : null,
                missingLine,
              ]}
              action={action}
            />
          }
        >
          <MemoryStick size={ICON_SIZE} color={muted} />
          <StatusBarValue>{percent(memory)}</StatusBarValue>
        </StatusBarItem>
      ) : null}
      {showDisk ? (
        <StatusBarItem
          id="disk"
          zone="left"
          onPress={openDetails}
          cardDisabled={cardDisabled}
          accessibilityLabel={`${t("hostMonitor.disk")} ${percent(diskUsed)}`}
          content={
            <StatusBarCard
              headline={t("statusBar.disk.headline", { value: percent(diskUsed) })}
              lines={[
                disk
                  ? {
                      text: t("hostMonitor.free", {
                        free: bytes(disk.availableBytes),
                        total: bytes(disk.totalBytes),
                      }),
                    }
                  : null,
                missingLine,
              ]}
              action={action}
            />
          }
        >
          <HardDrive size={ICON_SIZE} color={muted} />
          <StatusBarValue>{percent(diskUsed)}</StatusBarValue>
        </StatusBarItem>
      ) : null}
      {showNetwork ? (
        <StatusBarItem
          id="network"
          zone="left"
          onPress={openDetails}
          cardDisabled={cardDisabled}
          accessibilityLabel={t("hostMonitor.network")}
          content={
            <StatusBarCard
              headline={t("hostMonitor.network")}
              lines={[
                current
                  ? {
                      text: `${t("hostMonitor.download")} ${rate(current.rxBytesPerSecond)} · ${t("hostMonitor.upload")} ${rate(current.txBytesPerSecond)}`,
                    }
                  : null,
                missingLine,
              ]}
              action={action}
            />
          }
        >
          <ArrowDown size={ICON_SIZE} color={muted} />
          <StatusBarValue>{rate(current?.rxBytesPerSecond ?? null)}</StatusBarValue>
          <ArrowUp size={ICON_SIZE} color={muted} />
          <StatusBarValue>{rate(current?.txBytesPerSecond ?? null)}</StatusBarValue>
        </StatusBarItem>
      ) : null}
      <HostMonitorDetailsMenu {...monitor} side="top" align="start" offset={6} />
    </DropdownMenu>
  );
}

function rate(value: number | null): string {
  return value === null ? "—" : `${bytes(value)}/s`;
}

const styles = StyleSheet.create((theme) => ({
  dot: { width: 6, height: 6, borderRadius: 3, flexShrink: 0 },
  reconnect: {
    alignSelf: "center",
    padding: 4,
    borderRadius: theme.borderRadius.md,
    flexShrink: 0,
  },
  reconnectHovered: { backgroundColor: theme.colors.surfaceSidebarHover },
}));
