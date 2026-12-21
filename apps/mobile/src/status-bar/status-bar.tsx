import { Fragment, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ScrollView, View, type LayoutChangeEvent } from "react-native";
import Animated from "react-native-reanimated";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import {
  HorizontalScrollBoundaryShades,
  useHorizontalScrollBoundary,
} from "@/components/ui/horizontal-scroll-boundary";
import { attachHorizontalWheelScroll } from "@/components/ui/horizontal-wheel-scroll";
import { MenuLabel } from "@/components/ui/menu";
import { isWeb } from "@/constants/platform";
import { formatVersionWithPrefix } from "@/desktop/updates/desktop-updates";
import { useAppSettings } from "@/hooks/use-settings";
import { useMonitorSelection } from "@/host-monitor/queries";
import { useActiveWorkspaceSelection } from "@/stores/navigation-active-workspace-store";
import { useUsageSummary } from "@/usage/sidebar-item";
import { resolveAppVersion } from "@/utils/app-version";
import { HostGroup } from "./host-group";
import {
  isStatusBarItemShown,
  STATUS_BAR_ITEM_GROUPS,
  type StatusBarItem as StatusBarItemKey,
} from "./items";
import { resolveStatusBarDensity } from "./model";
import { BAR_BORDER_WIDTH, useStatusBarMetrics } from "./metrics";
import {
  StatusBarCard,
  StatusBarCoarseContext,
  StatusBarItem,
  StatusBarSeparator,
  StatusBarValue,
} from "./parts";
import {
  SessionSpeed,
  resolveSessionItems,
  SessionItems,
  useFocusedAgentUsage,
} from "./session-group";
import { TasksItems } from "./tasks-items";
import { UsageItems } from "./usage-items";
import { WorkspaceGroup } from "./workspace-group";

/**
 * The bar along the bottom of the desktop app's content area: beside the sidebar, and left of
 * the explorer panel when that is open. `placement.tsx` decides which column mounts it.
 * Left: the host and the active workspace. Right: the focused session, every task, plan usage.
 * Right-clicking it chooses which items show. The app does not mount it on compact layouts.
 */
export function StatusBar() {
  const { t } = useTranslation();
  const { settings, updateSettings } = useAppSettings();
  const items = settings.statusBarItems;
  const { coarse, frameStyle } = useStatusBarMetrics();
  const [width, setWidth] = useState<number | null>(null);
  const handleLayout = useCallback((event: LayoutChangeEvent) => {
    setWidth(event.nativeEvent.layout.width);
  }, []);
  const density = resolveStatusBarDensity(width, settings.statusBarUsageMode);
  const workspace = useActiveWorkspaceSelection();
  const shown = (item: StatusBarItemKey) => isStatusBarItemShown(items, item);
  // Each right-zone group knows here whether it draws, so a hairline only ever sits between two.
  const sessionUsage = useFocusedAgentUsage(workspace?.serverId ?? null);
  const session = resolveSessionItems(sessionUsage);
  const hasSession =
    (shown("context") && session.percentage !== null) || (shown("sessionCost") && !!session.cost);
  const selection = useMonitorSelection();
  const usageServerId = shown("usage") ? (selection.host?.serverId ?? null) : null;
  const usageSources = useUsageSummary(usageServerId);
  const hasTasks = shown("tasks");
  const hasUsage = usageServerId !== null && usageSources.length > 0;
  const toggle = useCallback(
    (item: StatusBarItemKey) => {
      void updateSettings({ statusBarItems: { ...items, [item]: !items[item] } });
    },
    [items, updateSettings],
  );

  return (
    <StatusBarCoarseContext.Provider value={coarse}>
      <ContextMenu>
        <ContextMenuTrigger
          contextOnly
          enabledOnMobile={false}
          testID="status-bar"
          accessibilityLabel={t("statusBar.label")}
          onLayout={handleLayout}
          style={[styles.bar, frameStyle]}
        >
          <StatusBarRow>
            <View style={styles.zone}>
              <HostGroup
                selection={selection}
                showCpu={shown("cpu")}
                showMemory={shown("memory")}
                showDisk={shown("disk") && density.disk}
                showNetwork={shown("network")}
              />
            </View>
            {workspace ? (
              <WorkspaceGroup
                serverId={workspace.serverId}
                workspaceId={workspace.workspaceId}
                showBranch={shown("branch")}
                showSync={shown("sync") && density.sync}
                showDiff={shown("diff")}
                showPr={shown("pr")}
              />
            ) : null}
            <View style={styles.spacer} />
            <View style={styles.zone}>
              <SessionItems
                usage={sessionUsage}
                showContext={shown("context")}
                showCost={shown("sessionCost")}
              />
              {shown("generationSpeed") && workspace ? (
                <SessionSpeed serverId={workspace.serverId} />
              ) : null}
              {hasTasks ? (
                <>
                  {hasSession ? <StatusBarSeparator /> : null}
                  <TasksItems />
                </>
              ) : null}
              {hasUsage ? (
                <UsageItems
                  serverId={usageServerId}
                  sources={usageSources}
                  mode={density.usageMode}
                  leadingSeparator={hasSession || hasTasks}
                />
              ) : null}
              {shown("appVersion") ? (
                <AppVersionItem leadingSeparator={hasSession || hasTasks || hasUsage} />
              ) : null}
            </View>
          </StatusBarRow>
        </ContextMenuTrigger>
        <ContextMenuContent width={240} testID="status-bar-menu">
          {STATUS_BAR_ITEM_GROUPS.map((group, index) => (
            <Fragment key={group.group}>
              {index > 0 ? <ContextMenuSeparator /> : null}
              <MenuLabel>{t(`statusBar.menu.groups.${group.group}`)}</MenuLabel>
              {group.items.map((item) => (
                <ContextMenuItem
                  key={item}
                  testID={`status-bar-menu-${item}`}
                  showSelectedCheck
                  selected={shown(item)}
                  disabled={item === "host"}
                  closeOnSelect={false}
                  onSelect={() => toggle(item)}
                >
                  {itemLabel(item, t)}
                </ContextMenuItem>
              ))}
            </Fragment>
          ))}
        </ContextMenuContent>
      </ContextMenu>
    </StatusBarCoarseContext.Provider>
  );
}

/**
 * Holds all status bar items on a single horizontally scrollable row so narrow columns first
 * truncate shrinkable items (such as the branch name) and then scroll instead of overlapping.
 */
function StatusBarRow({ children }: { children: ReactNode }) {
  const scrollRef = useRef<ScrollView>(null);
  const boundary = useHorizontalScrollBoundary();
  const { sync } = boundary;

  useEffect(() => {
    if (!isWeb) return;
    const raw = scrollRef.current;
    const candidate =
      (raw as { getScrollableNode?: () => unknown } | null)?.getScrollableNode?.() ?? raw;
    if (!(candidate instanceof HTMLElement)) return;
    const scroller = candidate;

    const syncOverflow = () => {
      const viewport = scroller.clientWidth;
      const content = scroller.scrollWidth;
      const rtl = getComputedStyle(scroller).direction === "rtl";
      const maxOffset = Math.max(0, content - viewport);
      const offset = rtl
        ? Math.max(0, Math.min(maxOffset, maxOffset + scroller.scrollLeft))
        : Math.max(0, Math.min(maxOffset, scroller.scrollLeft));
      sync({ viewport, content, offset });
    };

    const wheel = attachHorizontalWheelScroll(scroller);
    const content = scroller.firstElementChild;
    const resizeObserver =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => {
            wheel.syncEdges();
            syncOverflow();
          })
        : null;
    const observeNodes = () => {
      if (!resizeObserver) return;
      resizeObserver.disconnect();
      resizeObserver.observe(scroller);
      if (content) {
        resizeObserver.observe(content);
        for (const child of Array.from(content.children)) {
          resizeObserver.observe(child);
        }
      }
    };
    observeNodes();
    const mutationObserver =
      content && typeof MutationObserver !== "undefined"
        ? new MutationObserver(() => {
            observeNodes();
            wheel.syncEdges();
            syncOverflow();
          })
        : null;
    if (content && mutationObserver) {
      mutationObserver.observe(content, { childList: true });
    }
    scroller.addEventListener("scroll", syncOverflow, { passive: true });
    syncOverflow();

    return () => {
      wheel.dispose();
      scroller.removeEventListener("scroll", syncOverflow);
      resizeObserver?.disconnect();
      mutationObserver?.disconnect();
    };
  }, [sync]);

  return (
    <View style={styles.row}>
      <Animated.ScrollView
        ref={scrollRef}
        horizontal
        testID="status-bar-scroll"
        contentContainerStyle={styles.rowContent}
        showsHorizontalScrollIndicator={false}
        alwaysBounceHorizontal={false}
        keyboardShouldPersistTaps="handled"
        onLayout={isWeb ? undefined : boundary.onLayout}
        onContentSizeChange={isWeb ? undefined : boundary.onContentSizeChange}
        onScroll={isWeb ? undefined : boundary.onScroll}
        scrollEventThrottle={isWeb ? undefined : 16}
      >
        {children}
      </Animated.ScrollView>
      <HorizontalScrollBoundaryShades
        visible
        backdrop="sidebar"
        leftStyle={boundary.leftShadeStyle}
        rightStyle={boundary.rightShadeStyle}
        testIDPrefix="status-bar-overflow"
      />
    </View>
  );
}

function itemLabel(item: StatusBarItemKey, t: ReturnType<typeof useTranslation>["t"]): string {
  switch (item) {
    case "memory":
      return t("hostMonitor.memory");
    case "disk":
      return t("hostMonitor.disk");
    case "network":
      return t("hostMonitor.network");
    case "generationSpeed":
      return t("contextWindow.speed");
    case "context":
      return t("contextWindow.title");
    case "usage":
      return t("sidebar.sections.usage");
    default:
      return t(`statusBar.menu.items.${item}`);
  }
}

function AppVersionItem({ leadingSeparator }: { leadingSeparator: boolean }) {
  const { t } = useTranslation();
  const version = formatVersionWithPrefix(resolveAppVersion());
  const headline = t("statusBar.appVersion.headline", { version });
  return (
    <>
      {leadingSeparator ? <StatusBarSeparator /> : null}
      <StatusBarItem
        id="app-version"
        zone="right"
        accessibilityLabel={headline}
        content={<StatusBarCard headline={headline} />}
      >
        <StatusBarValue muted>{version}</StatusBarValue>
      </StatusBarItem>
    </>
  );
}

const styles = StyleSheet.create((theme) => ({
  bar: {
    flexShrink: 0,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: theme.spacing[1],
    borderTopWidth: BAR_BORDER_WIDTH,
    borderTopColor: theme.colors.border,
    backgroundColor: theme.colors.surfaceSidebar,
    overflow: "hidden",
  },
  row: { flex: 1, minWidth: 0, alignSelf: "stretch" },
  rowContent: { flexGrow: 1, flexShrink: 1, flexDirection: "row", alignItems: "center" },
  zone: {
    flexShrink: 0,
    flexDirection: "row",
    alignItems: "center",
  },
  spacer: { flexGrow: 1, flexShrink: 1, minWidth: 8 },
}));
