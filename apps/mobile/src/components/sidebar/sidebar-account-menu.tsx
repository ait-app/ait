import { useCallback, useRef, useState } from "react";
import { Text, View } from "react-native";
import { ChevronsUpDown, CircleUserRound, Import, LogOut, Settings } from "lucide-react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuHint,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  useDropdownMenuClose,
} from "@/components/ui/dropdown-menu";
import { extraMutedIconColorMapping, mutedIconColorMapping } from "@/components/ui/icon-color";
import { Shortcut } from "@/components/ui/shortcut";
import { useShortcutKeys } from "@/hooks/use-shortcut-keys";
import { useToast } from "@/contexts/toast-context";
import { HostMonitorSidebar } from "@/host-monitor/sidebar-item";
import { useMonitorSelection } from "@/host-monitor/queries";
import { accountCommand, useAccountState } from "@/runtime/account-state";
import { ICON_SIZE } from "@/styles/theme";
import { formatPct } from "@/usage/format";
import { UsageSidebarItem, usePinnedUsagePeak } from "@/usage/sidebar-item";
import { type AccountExpiry, useAccountExpiry } from "./account-expiry";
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
 * The signed-in footer button: who is signed in and, beneath the name so it keeps the full
 * width, one line of status. It opens the menu that holds what the three footer buttons it
 * replaces used to do, and signs the account out.
 *
 * With `showStatus` (the desktop sidebar) the footer is this one row: the status line names the
 * host and the highest pinned usage, and the usage meters and host monitor that used to stack
 * above the footer open at the top of the menu instead. An expiry close enough to count down
 * still takes the line, in its warning colour. Without it (compact) the line is the expiry, and
 * the meters stay in the sidebar where the caller puts them.
 */
export function SidebarAccountMenu({
  showStatus = false,
  ...props
}: AccountMenuProps & { showStatus?: boolean }) {
  return showStatus ? <AccountMenuWithStatus {...props} /> : <AccountMenu {...props} />;
}

interface AccountMenuProps {
  onOpenSettings: () => void;
  onImportSession: () => void;
  /** Opens the page listing every host's version; without it the menu lists them inline. */
  onOpenVersions?: () => void;
}

// Its own component so the usage and host queries run only where the status is shown.
function AccountMenuWithStatus(props: AccountMenuProps) {
  const statusLabel = useAccountStatusLabel();
  return <AccountMenu {...props} statusLabel={statusLabel} showStatus />;
}

function AccountMenu({
  onOpenSettings,
  onImportSession,
  onOpenVersions,
  statusLabel = null,
  showStatus = false,
}: AccountMenuProps & { statusLabel?: string | null; showStatus?: boolean }) {
  const { t } = useTranslation();
  const accountName = useAccountState((state) => state.name);
  const expiry = useAccountExpiry();
  const settingsKeys = useShortcutKeys("toggle-settings");
  const [open, setOpen] = useState(false);
  const signOut = useSignOut();

  const name = accountName || t("sidebar.account.fallbackName");
  const expiryLabel = useExpiryLabel(expiry);
  const lineShowsStatus = statusLabel !== null && !isExpiryUrgent(expiry);
  const secondLine =
    lineShowsStatus && statusLabel !== null
      ? { text: statusLabel, style: styles.status, testID: "sidebar-account-status" }
      : expiryLabel
        ? { text: expiryLabel, style: expiryStyle(expiry), testID: "sidebar-account-expiry" }
        : null;

  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger
        style={({ hovered, pressed }) => [
          styles.trigger,
          (hovered || pressed || open) && styles.triggerActive,
        ]}
        testID="sidebar-account"
        accessibilityRole="button"
        accessibilityLabel={secondLine ? `${name}, ${secondLine.text}` : name}
      >
        <ThemedCircleUserRound size={ICON_SIZE.md} uniProps={mutedIconColorMapping} />
        <View style={styles.text}>
          <Text style={styles.name} numberOfLines={1} testID="sidebar-account-name">
            {name}
          </Text>
          {secondLine ? (
            <Text style={secondLine.style} numberOfLines={1} testID={secondLine.testID}>
              {secondLine.text}
            </Text>
          ) : null}
        </View>
        <ThemedChevronsUpDown size={ICON_SIZE.sm} uniProps={extraMutedIconColorMapping} />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        side="top"
        align="start"
        offset={8}
        width={280}
        testID="sidebar-account-menu"
      >
        {showStatus ? (
          <AccountMenuStatus name={name} expiryLabel={lineShowsStatus ? expiryLabel : null} />
        ) : null}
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
    </DropdownMenu>
  );
}

/**
 * The top of the desktop account menu: the account's expiry when the footer line is showing
 * status instead, then the pinned usage meters and the host monitor that the footer used to
 * stack. Each part draws only when it has something to show.
 */
function AccountMenuStatus({ name, expiryLabel }: { name: string; expiryLabel: string | null }) {
  const close = useDropdownMenuClose();
  const hasUsage = usePinnedUsagePeak() !== null;
  const hasHost = useMonitorSelection().host !== null;
  if (!expiryLabel && !hasUsage && !hasHost) return null;
  return (
    <>
      {expiryLabel ? (
        <DropdownMenuHint trailing={expiryLabel} testID="sidebar-account-menu-expiry">
          {name}
        </DropdownMenuHint>
      ) : null}
      {hasUsage || hasHost ? (
        <View style={styles.menuStatus} testID="sidebar-account-menu-status">
          <UsageSidebarItem onBeforeNavigate={close} />
          {/* Mounted only while the menu is open, so it polls only while it can be seen. */}
          <HostMonitorSidebar active />
        </View>
      ) : null}
      <DropdownMenuSeparator />
    </>
  );
}

/** "workstation · usage 64%": the host the sidebar is watching and the highest pinned usage. */
function useAccountStatusLabel(): string | null {
  const { t } = useTranslation();
  const hostLabel = useMonitorSelection().host?.label ?? null;
  const peak = usePinnedUsagePeak();
  const usage = peak === null ? null : t("sidebar.account.usage", { percent: formatPct(peak) });
  const parts = [hostLabel, usage].filter((part): part is string => Boolean(part));
  return parts.length > 0 ? parts.join(" · ") : null;
}

/** Less than a week left is the part that is counted, and worth the footer's only line. */
function isExpiryUrgent(expiry: AccountExpiry): boolean {
  return expiry.kind === "expired" || expiry.kind === "days" || expiry.kind === "hours";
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

function useExpiryLabel(expiry: AccountExpiry): string | null {
  const { t } = useTranslation();
  switch (expiry.kind) {
    case "unknown":
      return null;
    case "never":
      return t("sidebar.account.expiry.never");
    case "months":
      return t("sidebar.account.expiry.months");
    case "weeks":
      return t("sidebar.account.expiry.weeks");
    case "days":
      return t("sidebar.account.expiry.days", { count: expiry.count });
    case "hours":
      return t("sidebar.account.expiry.hours", { count: expiry.count });
    case "expired":
      return t("sidebar.account.expiry.expired");
  }
}

function expiryStyle(expiry: AccountExpiry) {
  if (expiry.kind === "expired") return styles.expiryExpired;
  if (isExpiryUrgent(expiry)) return styles.expirySoon;
  return styles.expiry;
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
  triggerActive: {
    backgroundColor: theme.colors.surfaceSidebarHover,
  },
  // Name over expiry, sharing the full width between the icon and the chevron.
  text: {
    flex: 1,
    minWidth: 0,
    justifyContent: "center",
  },
  name: {
    minWidth: 0,
    lineHeight: 18,
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.medium,
  },
  expiry: {
    minWidth: 0,
    lineHeight: 15,
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  status: {
    minWidth: 0,
    lineHeight: 15,
    color: theme.colors.foregroundExtraMuted,
    fontSize: theme.fontSize.sm,
    fontVariant: ["tabular-nums"],
  },
  menuStatus: {
    gap: theme.spacing[1],
    paddingBottom: theme.spacing[1],
  },
  expirySoon: {
    minWidth: 0,
    lineHeight: 15,
    color: theme.colors.statusWarning,
    fontSize: theme.fontSize.sm,
  },
  expiryExpired: {
    minWidth: 0,
    lineHeight: 15,
    color: theme.colors.statusDanger,
    fontSize: theme.fontSize.sm,
  },
}));
