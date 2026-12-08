import { useCallback, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import {
  ChevronsUpDown,
  CircleUserRound,
  Ellipsis,
  Import,
  LogOut,
  Settings,
} from "lucide-react-native";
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
import { useShortcutKeys } from "@/hooks/use-shortcut-keys";
import { useToast } from "@/contexts/toast-context";
import { accountCommand, useAccountState } from "@/runtime/account-state";
import { ICON_SIZE } from "@/styles/theme";
import { useHasPinnedUsage } from "@/usage/sidebar-item";
import { type AccountExpiry, useAccountExpiry } from "./account-expiry";
import { SidebarHelpMenuItems } from "./sidebar-help-menu";
import { SidebarMenuStatus } from "./sidebar-menu-status";

const ThemedChevronsUpDown = withUnistyles(ChevronsUpDown);
const ThemedCircleUserRound = withUnistyles(CircleUserRound);
const ThemedImport = withUnistyles(Import);
const ThemedEllipsis = withUnistyles(Ellipsis);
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
 * The signed-in footer button: who is signed in and how long the account has left, stacked so
 * the name keeps the full width. It opens the menu that holds what the three footer buttons it
 * replaces used to do, and signs the account out.
 *
 * With `showStatus` (the desktop sidebar) the usage meters and host monitor that used to stack
 * above the footer open at the top of the menu instead.
 *
 * With `onSignIn` the row is the signed-out one (desktop only, so it implies `showStatus`) and an
 * action, not a menu trigger: "Sign in" takes the name's place, there is no second line, and
 * pressing it calls `onSignIn`. The menu moves to a separate "more" icon button beside the row,
 * holding the status block, Settings, Import session and the help items; there is no Sign in or
 * Sign out item in it.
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
  /** Present only while signed out: what pressing the row does. */
  onSignIn?: () => void;
}

// Its own component so the usage and host queries run only where the status is shown. It stays
// mounted with the footer, so reading usage here loads the reports before the menu opens and the
// popover is measured with its usage line already in it; the menu reads the same query cache.
function AccountMenuWithStatus(props: AccountMenuProps) {
  const hasUsage = useHasPinnedUsage();
  return <AccountMenu {...props} hasUsage={hasUsage} showStatus />;
}

function AccountMenu({
  onOpenSettings,
  onImportSession,
  onOpenVersions,
  onSignIn,
  hasUsage = false,
  showStatus = false,
}: AccountMenuProps & {
  hasUsage?: boolean;
  showStatus?: boolean;
}) {
  const { t } = useTranslation();
  const accountName = useAccountState((state) => state.name);
  const expiry = useAccountExpiry();
  const settingsKeys = useShortcutKeys("toggle-settings");
  const [open, setOpen] = useState(false);
  const signOut = useSignOut();

  const signedOut = onSignIn !== undefined;

  const name = signedOut
    ? t("onlineService.signIn")
    : accountName || t("sidebar.account.fallbackName");
  const expiryLabel = useExpiryLabel(signedOut ? { kind: "unknown" } : expiry);
  const rowLabel = expiryLabel ? `${name}, ${expiryLabel}` : name;
  const rowContent = (
    <>
      <ThemedCircleUserRound size={ICON_SIZE.md} uniProps={mutedIconColorMapping} />
      <View style={styles.text}>
        <Text style={styles.name} numberOfLines={1} testID="sidebar-account-name">
          {name}
        </Text>
        {expiryLabel ? (
          <Text style={expiryStyle(expiry)} numberOfLines={1} testID="sidebar-account-expiry">
            {expiryLabel}
          </Text>
        ) : null}
      </View>
    </>
  );

  const content = (
    <DropdownMenuContent
      side="top"
      // The signed-out menu hangs off the small "more" button to the right of the row. Aligned to
      // the button's start it would spill out of the sidebar over the chat, so it aligns to the
      // button's end and the menu engine keeps it inside the window's left edge.
      align={signedOut ? "end" : "start"}
      offset={8}
      width={280}
      testID="sidebar-account-menu"
    >
      {showStatus ? <SidebarMenuStatus hasUsage={hasUsage} /> : null}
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
      {signedOut ? null : (
        <>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            testID="sidebar-account-sign-out"
            leading={signOutLeadingIcon}
            onSelect={signOut}
          >
            {t("onlineService.signOut")}
          </DropdownMenuItem>
        </>
      )}
    </DropdownMenuContent>
  );

  if (signedOut) {
    return (
      <>
        <Pressable
          style={({ hovered, pressed }) => [
            styles.trigger,
            (hovered || pressed) && styles.triggerActive,
          ]}
          testID="sidebar-account"
          accessibilityRole="button"
          accessibilityLabel={rowLabel}
          onPress={onSignIn}
        >
          {rowContent}
        </Pressable>
        <DropdownMenu open={open} onOpenChange={setOpen}>
          <DropdownMenuTrigger
            style={({ hovered, pressed }) => [
              styles.moreButton,
              (hovered || pressed || open) && styles.triggerActive,
            ]}
            testID="sidebar-account-more"
            accessibilityRole="button"
            accessibilityLabel={t("workspace.git.actions.moreActions")}
          >
            <ThemedEllipsis size={ICON_SIZE.sm} uniProps={mutedIconColorMapping} />
          </DropdownMenuTrigger>
          {content}
        </DropdownMenu>
      </>
    );
  }

  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger
        style={({ hovered, pressed }) => [
          styles.trigger,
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
  // Less than a week left is the part that is counted.
  if (expiry.kind === "days" || expiry.kind === "hours") return styles.expirySoon;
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
  moreButton: {
    width: 28,
    height: 28,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: theme.borderRadius.md,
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
