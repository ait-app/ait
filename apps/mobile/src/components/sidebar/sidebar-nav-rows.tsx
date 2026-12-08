import { SidebarHeaderRow } from "@/components/sidebar/sidebar-header-row";
import { useShortcutKeys } from "@/hooks/use-shortcut-keys";
import { canCreateWorktreeForProjectKind } from "@/projects/host-projects";
import { useHostFeature } from "@/runtime/host-features";
import {
  builtinSidebarNavLabelKey,
  builtinSidebarNavShortcutAction,
  type BuiltinSidebarNavId,
} from "@/sidebar-nav/model";
import { useSidebarNavItems } from "@/sidebar-nav/use-sidebar-nav-items";
import { useKeyboardShortcutsStore } from "@/stores/keyboard-shortcuts-store";
import { useActiveWorkspaceSelection } from "@/stores/navigation-active-workspace-store";
import { useWorkspace } from "@/stores/session-store-hooks";
import {
  buildBotsRoute,
  buildNewWorkspaceRoute,
  buildSchedulesRoute,
  buildTasksRoute,
  buildSessionsRoute,
} from "@/utils/host-routes";
import { router, usePathname, type Href } from "expo-router";
import {
  Bot,
  CalendarClock,
  History,
  LayoutDashboard,
  Plus,
  Search,
  Users,
} from "lucide-react-native";
import { memo, useCallback, useMemo, type ComponentType } from "react";
import { useTranslation } from "react-i18next";
import { View, type StyleProp, type ViewStyle } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useHubServices } from "@/runtime/hub-service-store";
import { useHasAnyShares } from "@/sharing/share-lists";
import { SidebarTaskCounts } from "@/task-board/sidebar-task-counts";

interface SidebarNavRowProps {
  onBeforeNavigate?: () => void;
}

interface SidebarNavRowsProps extends SidebarNavRowProps {
  /** Style for the group wrapper, which the sidebar owns. */
  style?: StyleProp<ViewStyle>;
}

/**
 * Top-level sidebar navigation, ordered and filtered by the user's
 * `sidebarNavItems` preference. The Shared row also needs something to show:
 * it is left out while both share lists are empty. Renders nothing — not even
 * the bordered group wrapper — when every item is hidden.
 */
export function SidebarNavRows({ style, onBeforeNavigate }: SidebarNavRowsProps) {
  const { items } = useSidebarNavItems();
  const hasAnyShares = useHasAnyShares();
  const visibleItems = useMemo(
    () => items.filter((item) => item.visible && (item.id !== "shared" || hasAnyShares)),
    [hasAnyShares, items],
  );

  if (visibleItems.length === 0) return null;

  const lastIndex = visibleItems.length - 1;
  return (
    <View style={style}>
      {visibleItems.map((item, index) => {
        const Row = BUILTIN_ROWS[item.id];
        if (item.id === "new-workspace") {
          // The button stands apart from the nav rows wherever the user has placed it: space
          // on each side that has a neighbour, none against the group's own edge.
          return (
            <View
              key={item.key}
              style={[
                index > 0 && styles.buttonSpacingBefore,
                index < lastIndex && styles.buttonSpacingAfter,
              ]}
            >
              <Row onBeforeNavigate={onBeforeNavigate} />
            </View>
          );
        }
        return <Row key={item.key} onBeforeNavigate={onBeforeNavigate} />;
      })}
    </View>
  );
}

const SidebarNewWorkspaceRow = memo(function SidebarNewWorkspaceRow({
  onBeforeNavigate,
}: SidebarNavRowProps) {
  const { t } = useTranslation();
  const shortcutKeys = useShortcutKeys(builtinSidebarNavShortcutAction("new-workspace"));
  const activeWorkspaceSelection = useActiveWorkspaceSelection();
  const activeWorkspaceServerId = activeWorkspaceSelection?.serverId ?? null;
  const activeWorkspaceId = activeWorkspaceSelection?.workspaceId ?? null;
  const activeWorkspace = useWorkspace(activeWorkspaceServerId, activeWorkspaceId);
  const supportsWorkspaceMultiplicity = useHostFeature(
    activeWorkspaceServerId,
    "workspaceMultiplicity",
  );
  const canUseActiveWorkspaceContext = Boolean(
    activeWorkspace &&
    (supportsWorkspaceMultiplicity || canCreateWorktreeForProjectKind(activeWorkspace.projectKind)),
  );

  const handlePress = useCallback(() => {
    onBeforeNavigate?.();
    router.push(
      activeWorkspaceServerId
        ? buildNewWorkspaceRoute(
            activeWorkspace && canUseActiveWorkspaceContext
              ? {
                  serverId: activeWorkspaceServerId,
                  sourceDirectory: activeWorkspace.projectRootPath,
                  projectId: activeWorkspace.projectId,
                }
              : { serverId: activeWorkspaceServerId },
          )
        : buildNewWorkspaceRoute(),
    );
  }, [activeWorkspace, activeWorkspaceServerId, canUseActiveWorkspaceContext, onBeforeNavigate]);

  return (
    <SidebarHeaderRow
      icon={Plus}
      label={t(builtinSidebarNavLabelKey("new-workspace"))}
      onPress={handlePress}
      testID="sidebar-global-new-workspace"
      variant="button"
      shortcutKeys={shortcutKeys}
    />
  );
});

function SidebarHistoryRow({ onBeforeNavigate }: SidebarNavRowProps) {
  const { t } = useTranslation();
  const pathname = usePathname();
  const handlePress = useCallback(() => {
    onBeforeNavigate?.();
    router.push(buildSessionsRoute());
  }, [onBeforeNavigate]);

  return (
    <SidebarHeaderRow
      icon={History}
      label={t(builtinSidebarNavLabelKey("history"))}
      onPress={handlePress}
      isActive={pathname.includes("/sessions")}
      testID="sidebar-sessions"
      variant="compact"
    />
  );
}

function SidebarSearchRow({ onBeforeNavigate }: SidebarNavRowProps) {
  const { t } = useTranslation();
  const shortcutKeys = useShortcutKeys(builtinSidebarNavShortcutAction("search"));
  const setCommandCenterOpen = useKeyboardShortcutsStore((state) => state.setCommandCenterOpen);
  const handlePress = useCallback(() => {
    onBeforeNavigate?.();
    setCommandCenterOpen(true);
  }, [onBeforeNavigate, setCommandCenterOpen]);

  return (
    <SidebarHeaderRow
      icon={Search}
      label={t(builtinSidebarNavLabelKey("search"))}
      onPress={handlePress}
      testID="sidebar-search"
      variant="compact"
      shortcutKeys={shortcutKeys}
    />
  );
}

function SidebarTasksRow({ onBeforeNavigate }: SidebarNavRowProps) {
  const { t } = useTranslation();
  const pathname = usePathname();
  const handlePress = useCallback(() => {
    onBeforeNavigate?.();
    router.push(buildTasksRoute());
  }, [onBeforeNavigate]);
  return (
    <SidebarHeaderRow
      icon={LayoutDashboard}
      label={t("taskBoard.title")}
      trailing={<SidebarTaskCounts />}
      onPress={handlePress}
      isActive={pathname === "/tasks"}
      testID="sidebar-tasks"
      variant="compact"
    />
  );
}

function SidebarSchedulesRow({ onBeforeNavigate }: SidebarNavRowProps) {
  const { t } = useTranslation();
  const pathname = usePathname();
  const handlePress = useCallback(() => {
    onBeforeNavigate?.();
    router.push(buildSchedulesRoute());
  }, [onBeforeNavigate]);

  return (
    <SidebarHeaderRow
      icon={CalendarClock}
      label={t(builtinSidebarNavLabelKey("schedules"))}
      onPress={handlePress}
      isActive={pathname.includes("/schedules")}
      testID="sidebar-schedules"
      variant="compact"
    />
  );
}

function SidebarSharedRow({ onBeforeNavigate }: SidebarNavRowProps) {
  const { t } = useTranslation();
  const pathname = usePathname();
  const count = useHubServices(
    (state) => new Set(state.snapshot?.shares?.map((share) => share.hostId)).size,
  );
  const handlePress = useCallback(() => {
    onBeforeNavigate?.();
    router.push("/shared" as Href);
  }, [onBeforeNavigate]);

  return (
    <SidebarHeaderRow
      icon={Users}
      label={t(builtinSidebarNavLabelKey("shared"))}
      trailingText={count > 0 ? String(count) : null}
      onPress={handlePress}
      isActive={pathname.includes("/shared")}
      testID="sidebar-shared-with-me"
      variant="compact"
    />
  );
}

function SidebarBotsRow({ onBeforeNavigate }: SidebarNavRowProps) {
  const { t } = useTranslation();
  const pathname = usePathname();
  const handlePress = useCallback(() => {
    onBeforeNavigate?.();
    router.push(buildBotsRoute());
  }, [onBeforeNavigate]);

  return (
    <SidebarHeaderRow
      icon={Bot}
      label={t(builtinSidebarNavLabelKey("bots"))}
      onPress={handlePress}
      isActive={pathname === "/bots"}
      testID="sidebar-bots"
      variant="compact"
    />
  );
}

const BUILTIN_ROWS: Record<BuiltinSidebarNavId, ComponentType<SidebarNavRowProps>> = {
  "new-workspace": SidebarNewWorkspaceRow,
  tasks: SidebarTasksRow,
  history: SidebarHistoryRow,
  search: SidebarSearchRow,
  shared: SidebarSharedRow,
  schedules: SidebarSchedulesRow,
  bots: SidebarBotsRow,
};

const styles = StyleSheet.create((theme) => ({
  buttonSpacingBefore: {
    marginTop: theme.spacing[2],
  },
  buttonSpacingAfter: {
    marginBottom: theme.spacing[2],
  },
}));
