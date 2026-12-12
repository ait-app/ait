import { Fragment, useCallback, useState, type ReactNode } from "react";
import { View, type LayoutChangeEvent } from "react-native";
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
import { MenuLabel } from "@/components/ui/menu";
import { formatVersionWithPrefix } from "@/desktop/updates/desktop-updates";
import { useAppSettings } from "@/hooks/use-settings";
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
import { resolveSessionItems, SessionItems, useFocusedAgentUsage } from "./session-group";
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
  const Row = coarse ? TouchRow : Fragment;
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
  const usageSources = useUsageSummary();
  const hasTasks = shown("tasks");
  const hasUsage = shown("usage") && usageSources.length > 0;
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
          <Row>
            <View style={[styles.zone, !coarse && styles.shrink]}>
              <HostGroup
                showCpu={shown("cpu")}
                showMemory={shown("memory")}
                showDisk={shown("disk") && density.disk}
                showNetwork={shown("network")}
              />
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
            </View>
            <View style={styles.spacer} />
            <View style={styles.zone}>
              <SessionItems
                usage={sessionUsage}
                showContext={shown("context")}
                showCost={shown("sessionCost")}
              />
              {hasTasks ? (
                <>
                  {hasSession ? <StatusBarSeparator /> : null}
                  <TasksItems />
                </>
              ) : null}
              {hasUsage ? (
                <UsageItems
                  sources={usageSources}
                  mode={density.usageMode}
                  leadingSeparator={hasSession || hasTasks}
                />
              ) : null}
              {shown("appVersion") ? (
                <AppVersionItem leadingSeparator={hasSession || hasTasks || hasUsage} />
              ) : null}
            </View>
          </Row>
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

/** On unfolded phones the fixed-width readings alone can exceed the content column. */
function TouchRow({ children }: { children: ReactNode }) {
  const boundary = useHorizontalScrollBoundary();
  return (
    <View style={styles.touchRow}>
      <Animated.ScrollView
        horizontal
        testID="status-bar-scroll"
        contentContainerStyle={styles.touchContent}
        showsHorizontalScrollIndicator={false}
        alwaysBounceHorizontal={false}
        keyboardShouldPersistTaps="handled"
        onLayout={boundary.onLayout}
        onContentSizeChange={boundary.onContentSizeChange}
        onScroll={boundary.onScroll}
        scrollEventThrottle={16}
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
  touchRow: { flex: 1, minWidth: 0, alignSelf: "stretch" },
  touchContent: { flexGrow: 1, flexDirection: "row", alignItems: "center" },
  zone: {
    flexShrink: 0,
    flexDirection: "row",
    alignItems: "center",
  },
  // On desktop the branch name ellipsizes before anything on the right moves.
  shrink: { flexShrink: 1, minWidth: 0 },
  spacer: { flexGrow: 1, flexShrink: 1, minWidth: 8 },
}));
