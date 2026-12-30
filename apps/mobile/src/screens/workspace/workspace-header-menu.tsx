import React, { useMemo } from "react";
import { View } from "react-native";
import { useTranslation } from "react-i18next";
import {
  Archive,
  Copy,
  CalendarClock,
  Ellipsis,
  FolderSync,
  Globe,
  Import as ImportIcon,
  Settings,
  Settings2,
} from "lucide-react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  extraMutedIconColorMapping,
  iconButtonChromeGlyphSize,
  iconButtonChromeStyle,
  useIconButtonChromeStyle,
} from "@/components/ui/icon-button-chrome";
import { mutedIconColorMapping } from "@/components/ui/icon-color";
import { Shortcut } from "@/components/ui/shortcut";
import { useShortcutKeys } from "@/hooks/use-shortcut-keys";
import {
  useWorkspaceScriptsMenuPages,
  type UseWorkspaceScriptsMenuPagesInput,
} from "@/screens/workspace/scripts/workspace-scripts-menu-pages";
import { useApplyDirectory } from "@/workspace/use-apply-directory";
import { useWorkspaceScreenArchive } from "@/workspace/use-workspace-screen-archive";
import { navigateToWorkspace } from "@/stores/navigation-active-workspace-store";

const ThemedEllipsis = withUnistyles(Ellipsis);
const ThemedArchive = withUnistyles(Archive);
const ThemedCopy = withUnistyles(Copy);
const ThemedCalendarClock = withUnistyles(CalendarClock);
const ThemedFolderSync = withUnistyles(FolderSync);
const ThemedGlobe = withUnistyles(Globe);
const ThemedImport = withUnistyles(ImportIcon);
const ThemedSettings = withUnistyles(Settings);
const ThemedSettings2 = withUnistyles(Settings2);

const MENU_NEW_BROWSER_ICON = <ThemedGlobe size={16} uniProps={mutedIconColorMapping} />;
const MENU_NEW_SCHEDULE_ICON = <ThemedCalendarClock size={16} uniProps={mutedIconColorMapping} />;
const MENU_IMPORT_ICON = <ThemedImport size={16} uniProps={mutedIconColorMapping} />;
const MENU_COPY_ICON = <ThemedCopy size={16} uniProps={mutedIconColorMapping} />;
const MENU_SETTINGS_ICON = <ThemedSettings size={16} uniProps={mutedIconColorMapping} />;
const MENU_SETUP_ICON = <ThemedSettings2 size={16} uniProps={mutedIconColorMapping} />;
const MENU_APPLY_ICON = <ThemedFolderSync size={16} uniProps={mutedIconColorMapping} />;
const MENU_ARCHIVE_ICON = <ThemedArchive size={16} uniProps={mutedIconColorMapping} />;
function WorkspaceHeaderMenuTriggerIcon() {
  return (
    <ThemedEllipsis
      size={iconButtonChromeGlyphSize("large")}
      uniProps={extraMutedIconColorMapping}
    />
  );
}

/** The ⋯ with a dot on it, for when something inside the menu needs looking at. */
function WorkspaceHeaderMenuAttentionTriggerIcon() {
  return (
    <View>
      <WorkspaceHeaderMenuTriggerIcon />
      <View style={styles.attentionDot} testID="workspace-header-menu-attention" />
    </View>
  );
}

/**
 * The compact header buttons draw at 32pt, under the 44pt touch minimum, and sit flush against
 * each other — so the slop can only grow vertically. Widening it would put two buttons' slop over
 * the same pixels, which is a worse miss than a small target.
 */
const COMPACT_HEADER_BUTTON_HIT_SLOP = { top: 8, bottom: 8 } as const;

/**
 * Actions that belong to the workspace itself rather than to a tab. Both header menus render them,
 * from the same callbacks, so the two surfaces can't drift.
 */
export interface WorkspaceHeaderWorkspaceActions {
  serverId: string;
  workspaceId: string;
  currentBranchName: string | null;
  showWorkspaceSetup: boolean;
  importAgentDisabled: boolean;
  copyPathDisabled: boolean;
  onOpenImportSheet: () => void;
  onCopyWorkspacePath: () => void;
  onCopyBranchName: () => void;
  onOpenSetupTab: () => void;
}

function WorkspaceHeaderWorkspaceActionItems({
  serverId,
  workspaceId,
  currentBranchName,
  showWorkspaceSetup,
  importAgentDisabled,
  copyPathDisabled,
  onOpenImportSheet,
  onCopyWorkspacePath,
  onCopyBranchName,
  onOpenSetupTab,
}: WorkspaceHeaderWorkspaceActions) {
  const { t } = useTranslation();
  return (
    <>
      <DropdownMenuItem
        testID="workspace-header-copy-path"
        leading={MENU_COPY_ICON}
        disabled={copyPathDisabled}
        onSelect={onCopyWorkspacePath}
      >
        {t("workspace.header.actions.copyPath")}
      </DropdownMenuItem>
      {currentBranchName ? (
        <DropdownMenuItem
          testID="workspace-header-copy-branch-name"
          leading={MENU_COPY_ICON}
          onSelect={onCopyBranchName}
        >
          {t("workspace.header.actions.copyBranchName")}
        </DropdownMenuItem>
      ) : null}
      <DropdownMenuItem
        testID="workspace-header-import-agent"
        leading={MENU_IMPORT_ICON}
        disabled={importAgentDisabled}
        onSelect={onOpenImportSheet}
      >
        {t("workspace.header.actions.importSession")}
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem
        testID="workspace-header-open-settings"
        leading={MENU_SETTINGS_ICON}
        onSelect={() =>
          navigateToWorkspace({ serverId, workspaceId, target: { kind: "settings" } })
        }
      >
        {t("workspace.settings.title")}
      </DropdownMenuItem>
      {showWorkspaceSetup ? (
        <DropdownMenuItem
          testID="workspace-header-show-setup"
          leading={MENU_SETUP_ICON}
          onSelect={onOpenSetupTab}
        >
          {t("workspace.header.actions.showSetup")}
        </DropdownMenuItem>
      ) : null}
    </>
  );
}

type WorkspaceHeaderApply = ReturnType<typeof useApplyDirectory>;

/** Only on an isolated directory. The menus call the hook for the same reason as for archive. */
function WorkspaceHeaderApplyItem({ applyDirectory }: { applyDirectory: WorkspaceHeaderApply }) {
  const { t } = useTranslation();
  if (!applyDirectory.isAvailable) return null;
  return (
    <>
      <DropdownMenuSeparator />
      <DropdownMenuItem
        testID="workspace-apply-directory-action"
        leading={MENU_APPLY_ICON}
        disabled={applyDirectory.isApplying}
        status={applyDirectory.isApplying ? "pending" : "idle"}
        pendingLabel={t("workspace.applyDirectory.applying")}
        onSelect={applyDirectory.apply}
      >
        {t("workspace.applyDirectory.action")}
      </DropdownMenuItem>
    </>
  );
}

type WorkspaceHeaderArchive = ReturnType<typeof useWorkspaceScreenArchive>;

/**
 * Archive closes the workspace, so it sits last in both header menus, behind its own separator.
 * The hook is called by the menus rather than here: they stay mounted, so the pending state
 * outlives the dropdown.
 */
function WorkspaceHeaderArchiveItem({ archive }: { archive: WorkspaceHeaderArchive }) {
  const { t } = useTranslation();
  const shortcutKeys = useShortcutKeys("archive-workspace");
  const trailing = useMemo(
    () => (shortcutKeys ? <Shortcut chord={shortcutKeys} /> : null),
    [shortcutKeys],
  );
  return (
    <>
      <DropdownMenuSeparator />
      <DropdownMenuItem
        testID="workspace-archive-action"
        leading={MENU_ARCHIVE_ICON}
        trailing={trailing}
        disabled={!archive.canArchive || archive.isArchiving}
        status={archive.isArchiving ? "pending" : "idle"}
        pendingLabel={t("workspace.header.actions.archiving")}
        onSelect={archive.archive}
      >
        {t("workspace.header.actions.archive")}
      </DropdownMenuItem>
    </>
  );
}

function workspaceHeaderMenuButtonStyle({
  hovered,
  pressed,
  open,
}: {
  hovered: boolean;
  pressed: boolean;
  open: boolean;
}) {
  return iconButtonChromeStyle({ size: "large", state: { hovered, pressed, open } });
}

/** Wide enough for "Archive workspace" beside its shortcut hint. */
const DESKTOP_MENU_WIDTH = 280;

/**
 * Wide layouts make tabs from the tab strip's `+` menu, so this one carries workspace actions only.
 */
export function WorkspaceHeaderMenuDesktop({
  serverId,
  workspaceId,
  ...workspaceActions
}: WorkspaceHeaderWorkspaceActions) {
  const { t } = useTranslation();
  const applyDirectory = useApplyDirectory({ serverId, workspaceId });
  const archive = useWorkspaceScreenArchive({ serverId, workspaceId });
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        testID="workspace-header-menu-trigger"
        style={workspaceHeaderMenuButtonStyle}
        accessibilityRole="button"
        accessibilityLabel={t("workspace.header.actions.workspaceActions")}
      >
        <WorkspaceHeaderMenuTriggerIcon />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" width={DESKTOP_MENU_WIDTH} testID="workspace-header-menu">
        <WorkspaceHeaderWorkspaceActionItems
          serverId={serverId}
          workspaceId={workspaceId}
          {...workspaceActions}
        />
        <WorkspaceHeaderApplyItem applyDirectory={applyDirectory} />
        <WorkspaceHeaderArchiveItem archive={archive} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export interface WorkspaceHeaderMenuMobileProps extends WorkspaceHeaderWorkspaceActions {
  scripts: UseWorkspaceScriptsMenuPagesInput;
  showCreateBrowserTab: boolean;
  onCreateBrowser: () => void;
  onCreateSchedule: () => void;
}

/**
 * Compact layouts have no tab strip. New agent, New terminal and the terminal profiles sit in the
 * tab switcher's footer; the rarer launches stay here alongside the workspace actions.
 *
 * The header has no room for a scripts button either, so scripts are a page of this menu, and the
 * ⋯ carries a dot while a running service is unhealthy.
 */
export function WorkspaceHeaderMenuMobile({
  serverId,
  workspaceId,
  scripts,
  showCreateBrowserTab,
  onCreateBrowser,
  onCreateSchedule,
  ...workspaceActions
}: WorkspaceHeaderMenuMobileProps) {
  const { t } = useTranslation();
  const triggerStyle = useIconButtonChromeStyle({ size: "large" });
  const scriptsMenu = useWorkspaceScriptsMenuPages(scripts);
  const applyDirectory = useApplyDirectory({ serverId, workspaceId });
  const archive = useWorkspaceScreenArchive({ serverId, workspaceId });

  return (
    <DropdownMenu compactMode="sheet">
      <DropdownMenuTrigger
        testID="workspace-header-menu-trigger"
        style={triggerStyle}
        hitSlop={COMPACT_HEADER_BUTTON_HIT_SLOP}
        accessibilityRole="button"
        accessibilityLabel={
          scriptsMenu.needsAttention
            ? t("workspace.header.actions.workspaceActionsUnhealthy")
            : t("workspace.header.actions.workspaceActions")
        }
      >
        {scriptsMenu.needsAttention ? (
          <WorkspaceHeaderMenuAttentionTriggerIcon />
        ) : (
          <WorkspaceHeaderMenuTriggerIcon />
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        width={220}
        testID="workspace-header-menu"
        pages={scriptsMenu.pages}
        sheetTitle={t("workspace.header.actions.workspaceActions")}
      >
        {scriptsMenu.trigger}
        {showCreateBrowserTab ? (
          <DropdownMenuItem
            testID="workspace-header-new-browser"
            leading={MENU_NEW_BROWSER_ICON}
            onSelect={onCreateBrowser}
          >
            {t("workspace.header.actions.newBrowser")}
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuItem
          testID="workspace-header-new-schedule"
          leading={MENU_NEW_SCHEDULE_ICON}
          onSelect={onCreateSchedule}
        >
          {t("schedules.new")}
        </DropdownMenuItem>
        <WorkspaceHeaderWorkspaceActionItems
          serverId={serverId}
          workspaceId={workspaceId}
          {...workspaceActions}
        />
        <WorkspaceHeaderApplyItem applyDirectory={applyDirectory} />
        <WorkspaceHeaderArchiveItem archive={archive} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const ATTENTION_DOT_SIZE = 6;

const styles = StyleSheet.create((theme) => ({
  // Same red as the Scripts row's unhealthy ▶, so the dot and the row it leads to agree.
  attentionDot: {
    position: "absolute",
    top: -1,
    right: -2,
    width: ATTENTION_DOT_SIZE,
    height: ATTENTION_DOT_SIZE,
    borderRadius: theme.borderRadius.full,
    backgroundColor: theme.colors.palette.red[500],
  },
}));
