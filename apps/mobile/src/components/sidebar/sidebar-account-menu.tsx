import { useCallback, useRef, useState } from "react";
import { Text, View } from "react-native";
import { ChevronsUpDown, CircleUserRound, Import, LogOut, Settings } from "lucide-react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { extraMutedIconColorMapping, mutedIconColorMapping } from "@/components/ui/icon-color";
import { Shortcut } from "@/components/ui/shortcut";
import { StatusBadge } from "@/components/ui/status-badge";
import { useAccountPro } from "@/hooks/use-account-pro";
import { useShortcutKeys } from "@/hooks/use-shortcut-keys";
import { useToast } from "@/contexts/toast-context";
import { accountCommand, useAccountState } from "@/runtime/account-state";
import { ICON_SIZE } from "@/styles/theme";
import { SidebarHelpMenuItems } from "./sidebar-help-menu";

const ThemedChevronsUpDown = withUnistyles(ChevronsUpDown);
const ThemedCircleUserRound = withUnistyles(CircleUserRound);
const ThemedImport = withUnistyles(Import);
const ThemedLogOut = withUnistyles(LogOut);
const ThemedSettings = withUnistyles(Settings);
const settingsLeadingIcon = <ThemedSettings size={ICON_SIZE.sm} uniProps={mutedIconColorMapping} />;
const importLeadingIcon = <ThemedImport size={ICON_SIZE.sm} uniProps={mutedIconColorMapping} />;
const signOutLeadingIcon = <ThemedLogOut size={ICON_SIZE.sm} uniProps={mutedIconColorMapping} />;

/** Whether the account button replaces the footer's own Import, Help and Settings buttons. */
export function useIsAccountSignedIn(): boolean {
  return useAccountState((state) => state.status !== "logged_out");
}

/**
 * The signed-in footer button: who is signed in, and a Pro badge after the name when the account
 * has Pro. Without Pro it shows only the name; how long Pro lasts is in Settings. The name gives
 * way before the badge. It opens the menu that holds what the three footer buttons it replaces
 * used to do, and signs the account out.
 *
 * Host status and usage are not in the menu: desktop shows them in the status bar, and the
 * compact sidebar stacks them above its footer.
 */
export function SidebarAccountMenu({
  onOpenSettings,
  onImportSession,
  onOpenVersions,
  rowHeight,
}: {
  onOpenSettings: () => void;
  onImportSession: () => void;
  /** Opens the page listing every host's version; without it the menu lists them inline. */
  onOpenVersions?: () => void;
  /** Makes the row exactly this tall, as on the desktop footer, whose row matches the status bar. */
  rowHeight?: number;
}) {
  const { t } = useTranslation();
  const accountName = useAccountState((state) => state.name);
  const pro = useAccountPro() === "pro";
  const settingsKeys = useShortcutKeys("toggle-settings");
  const [open, setOpen] = useState(false);
  const signOut = useSignOut();

  const name = accountName || t("sidebar.account.fallbackName");
  const proLabel = t("onlineService.pro");
  const rowLabel = pro ? `${name}, ${proLabel}` : name;
  const inline = rowHeight !== undefined;
  const rowContent = (
    <>
      <ThemedCircleUserRound size={ICON_SIZE.md} uniProps={mutedIconColorMapping} />
      <View style={styles.text}>
        <Text style={styles.name} numberOfLines={1} testID="sidebar-account-name">
          {name}
        </Text>
        {pro ? (
          <View style={styles.badge} testID="sidebar-account-pro">
            <StatusBadge label={proLabel} variant="success" />
          </View>
        ) : null}
      </View>
    </>
  );

  const content = (
    <DropdownMenuContent
      side="top"
      align="start"
      offset={8}
      width={280}
      testID="sidebar-account-menu"
    >
      <DropdownMenuItem
        testID="sidebar-account-settings"
        leading={settingsLeadingIcon}
        trailing={settingsKeys ? <Shortcut chord={settingsKeys} /> : null}
        onSelect={onOpenSettings}
      >
        {t("sidebar.actions.settings")}
      </DropdownMenuItem>
      <DropdownMenuItem
        testID="sidebar-account-import-session"
        leading={importLeadingIcon}
        onSelect={onImportSession}
      >
        {t("importSession.title")}
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <SidebarHelpMenuItems onOpenVersions={onOpenVersions} />
      <DropdownMenuSeparator />
      <DropdownMenuItem
        testID="sidebar-account-sign-out"
        leading={signOutLeadingIcon}
        onSelect={signOut}
      >
        {t("onlineService.signOut")}
      </DropdownMenuItem>
    </DropdownMenuContent>
  );

  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger
        style={({ hovered, pressed }) => [
          styles.trigger,
          inline && [styles.triggerInline, { height: rowHeight }],
          (hovered || pressed || open) && styles.triggerActive,
        ]}
        testID="sidebar-account"
        accessibilityRole="button"
        accessibilityLabel={rowLabel}
      >
        {rowContent}
        <ThemedChevronsUpDown size={ICON_SIZE.sm} uniProps={extraMutedIconColorMapping} />
      </DropdownMenuTrigger>
      {content}
    </DropdownMenu>
  );
}

/** Signs out the way Settings does; the menu has closed by then, so a failure is reported as a toast. */
function useSignOut(): () => void {
  const { t } = useTranslation();
  const toast = useToast();
  const pending = useRef(false);

  return useCallback(() => {
    if (pending.current) return;
    pending.current = true;
    accountCommand("account_logout")
      .catch((error: unknown) => {
        toast.error(error instanceof Error ? error.message : t("onlineService.requestFailed"));
      })
      .finally(() => {
        pending.current = false;
      });
  }, [t, toast]);
}

const styles = StyleSheet.create((theme) => ({
  trigger: {
    flex: 1,
    minWidth: 0,
    minHeight: 32,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    paddingVertical: theme.spacing[1],
    paddingHorizontal: theme.spacing[2],
    borderRadius: theme.borderRadius.lg,
    userSelect: "none",
  },
  // The desktop row fills the footer's row exactly; its height comes from the status bar.
  triggerInline: {
    minHeight: 0,
    paddingVertical: 0,
  },
  triggerActive: {
    backgroundColor: theme.colors.surfaceSidebarHover,
  },
  // The name, then the Pro badge, between the icon and the chevron. The name ellipsizes first.
  text: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  name: {
    flexShrink: 1,
    minWidth: 0,
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.medium,
  },
  badge: {
    flexShrink: 0,
  },
}));
