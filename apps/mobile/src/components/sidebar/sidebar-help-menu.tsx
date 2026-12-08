import { groupHosts } from "@/hosts/host-groups";
import { useCallback, useState } from "react";
import { Text, View } from "react-native";
import { Activity, CircleHelp, Gift, Info, Keyboard, LogIn } from "lucide-react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { GitHubIcon } from "@/components/icons/github-icon";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuHint,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { foregroundIconColorMapping, mutedIconColorMapping } from "@/components/ui/icon-color";
import { useAppDiagnosticStore } from "@/diagnostics/store";
import { useKeyboardShortcutsAvailable } from "@/keyboard/availability";
import { getHostRuntimeStore, useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { useKeyboardShortcutsStore } from "@/stores/keyboard-shortcuts-store";
import { useSessionStore } from "@/stores/session-store";
import { ICON_SIZE } from "@/styles/theme";
import type { HostProfile } from "@/types/host-connection";
import { formatVersionWithPrefix } from "@/desktop/updates/desktop-updates";
import { resolveAppVersion } from "@/utils/app-version";
import { openChangelog } from "@/changelog";
import { openExternalUrl } from "@/utils/open-external-url";

const GITHUB_ISSUE_URL = "https://github.com/ait-app/ait/issues/new";
const ThemedActivity = withUnistyles(Activity);
const ThemedCircleHelp = withUnistyles(CircleHelp);
const ThemedGift = withUnistyles(Gift);
const ThemedInfo = withUnistyles(Info);
const ThemedLogIn = withUnistyles(LogIn);
const ThemedKeyboard = withUnistyles(Keyboard);
const ThemedGitHubIcon = withUnistyles(GitHubIcon);
const diagnosticLeadingIcon = (
  <ThemedActivity size={ICON_SIZE.sm} uniProps={mutedIconColorMapping} />
);
const signInLeadingIcon = <ThemedLogIn size={ICON_SIZE.sm} uniProps={mutedIconColorMapping} />;
const shortcutsLeadingIcon = (
  <ThemedKeyboard size={ICON_SIZE.sm} uniProps={mutedIconColorMapping} />
);
const githubLeadingIcon = <ThemedGitHubIcon size={ICON_SIZE.sm} uniProps={mutedIconColorMapping} />;
const changelogLeadingIcon = <ThemedGift size={ICON_SIZE.sm} uniProps={mutedIconColorMapping} />;
const versionsLeadingIcon = <ThemedInfo size={ICON_SIZE.sm} uniProps={mutedIconColorMapping} />;

function HostVersionHint({ host }: { host: HostProfile }) {
  const { t } = useTranslation();
  const isConnected = useHostRuntimeIsConnected(host.serverId);
  const daemonVersion = useSessionStore(
    (state) => state.sessions[host.serverId]?.serverInfo?.version ?? null,
  );
  const version = isConnected
    ? formatVersionWithPrefix(daemonVersion)
    : t("settings.about.offline");

  return (
    <DropdownMenuHint
      style={styles.versionHint}
      trailing={version}
      testID={`sidebar-help-host-version-${host.serverId}`}
    >
      {host.label}
    </DropdownMenuHint>
  );
}

/** The app's version and every host's daemon version, one hint row each. */
function VersionList() {
  const { t } = useTranslation();
  const version = formatVersionWithPrefix(resolveAppVersion());
  // The menu opens above its trigger. Keep its rows in place while presence updates arrive.
  // Its contents mount again on the next open, picking up the latest host list.
  const [hosts] = useState(() => groupHosts(getHostRuntimeStore().getHosts()));
  return (
    <View style={styles.versionList}>
      <DropdownMenuHint style={styles.versionHint} trailing={version} testID="sidebar-help-version">
        {t("sidebar.help.appName")}
      </DropdownMenuHint>
      {hosts.map((host) => (
        <HostVersionHint key={host.serverId} host={host} />
      ))}
    </View>
  );
}

/**
 * The help entries and the versions, shared by every sidebar menu that offers them. Given
 * `onOpenVersions`, the versions are one entry that opens the page listing them (Settings ›
 * About) instead of a row per host, which keeps a menu with many hosts short.
 */
export function SidebarHelpMenuItems({ onOpenVersions }: { onOpenVersions?: () => void } = {}) {
  const { t } = useTranslation();
  const shortcutsAvailable = useKeyboardShortcutsAvailable();
  const openAppDiagnostic = useAppDiagnosticStore((state) => state.open);
  const setShortcutsDialogOpen = useKeyboardShortcutsStore((state) => state.setShortcutsDialogOpen);

  const openKeyboardShortcuts = useCallback(() => {
    setShortcutsDialogOpen(true);
  }, [setShortcutsDialogOpen]);

  const openGitHubIssue = useCallback(() => {
    void openExternalUrl(GITHUB_ISSUE_URL);
  }, []);

  return (
    <>
      <DropdownMenuLabel>{t("sidebar.help.sectionHelp")}</DropdownMenuLabel>
      {shortcutsAvailable ? (
        <DropdownMenuItem
          testID="sidebar-help-shortcuts"
          leading={shortcutsLeadingIcon}
          onSelect={openKeyboardShortcuts}
        >
          {t("sidebar.help.shortcuts")}
        </DropdownMenuItem>
      ) : null}
      <DropdownMenuItem
        testID="sidebar-help-changelog"
        leading={changelogLeadingIcon}
        onSelect={openChangelog}
      >
        {t("sidebar.help.whatsNew")}
      </DropdownMenuItem>
      <DropdownMenuItem
        testID="sidebar-help-diagnostics"
        leading={diagnosticLeadingIcon}
        onSelect={openAppDiagnostic}
      >
        {t("sidebar.help.diagnostics")}
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuLabel>{t("sidebar.help.reportIssue")}</DropdownMenuLabel>
      <DropdownMenuItem
        testID="sidebar-help-github"
        leading={githubLeadingIcon}
        onSelect={openGitHubIssue}
      >
        {t("sidebar.help.github")}
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      {onOpenVersions ? (
        <DropdownMenuItem
          testID="sidebar-help-versions"
          leading={versionsLeadingIcon}
          onSelect={onOpenVersions}
        >
          {t("sidebar.help.versions")}
        </DropdownMenuItem>
      ) : (
        <VersionList />
      )}
    </>
  );
}

export function SidebarHelpMenu({ onSignIn }: { onSignIn?: () => void } = {}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);

  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <Tooltip delayDuration={300} enabledOnDesktop={!open}>
        <TooltipTrigger asChild>
          <View>
            <DropdownMenuTrigger
              style={styles.trigger}
              testID="sidebar-help"
              accessibilityRole="button"
              accessibilityLabel={t("sidebar.help.trigger")}
            >
              {({ hovered }) => (
                <ThemedCircleHelp
                  size={ICON_SIZE.md}
                  uniProps={hovered ? foregroundIconColorMapping : mutedIconColorMapping}
                />
              )}
            </DropdownMenuTrigger>
          </View>
        </TooltipTrigger>
        <TooltipContent side="top" align="center" offset={8}>
          <Text style={styles.tooltipText}>{t("sidebar.help.trigger")}</Text>
        </TooltipContent>
      </Tooltip>
      <DropdownMenuContent side="top" align="end" offset={8} width={280} testID="sidebar-help-menu">
        {onSignIn ? (
          <>
            <DropdownMenuItem
              testID="sidebar-help-sign-in"
              leading={signInLeadingIcon}
              onSelect={onSignIn}
            >
              {t("onlineService.signIn")}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
          </>
        ) : null}
        <SidebarHelpMenuItems />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const styles = StyleSheet.create((theme) => ({
  trigger: {
    width: 28,
    height: 28,
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: theme.spacing[1],
    paddingHorizontal: theme.spacing[1],
  },
  tooltipText: {
    fontSize: theme.fontSize.base,
    color: theme.colors.popoverForeground,
  },
  versionList: {
    gap: theme.spacing[1],
    paddingVertical: theme.spacing[2],
  },
  versionHint: {
    paddingVertical: 0,
  },
}));
