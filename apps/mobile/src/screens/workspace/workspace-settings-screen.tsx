import { lazy, Suspense, useLayoutEffect, useRef, useState } from "react";
import { ScrollView, Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { BotLoadingSpinner } from "@/bots/loading";
import { SettingsCard, SettingsRow, SettingsSection } from "@/components/settings";
import { StatusBadge } from "@/components/ui/status-badge";
import { useAppSettings } from "@/hooks/use-settings";
import { getSharedHostScope } from "@/hosts/host-groups";
import { useHostFeature } from "@/runtime/host-features";
import {
  isSharedResourceHost,
  useHosts,
  useHostRuntimeConnectionStatus,
} from "@/runtime/host-runtime";
import type { WorkspaceDescriptor } from "@/stores/session-store";
import { useWorkspace } from "@/stores/session-store-hooks";
import { SuperWorkspaceProjectsSection } from "./super-workspace-projects-section";
import { IncomingSharing, OutgoingSharing } from "./workspace-sharing";

const WorkspaceBotSettings = lazy(() =>
  import("@/bots/workspace-bot-tab").then((module) => ({ default: module.WorkspaceBotSettings })),
);

function isolationLevel(workspace: WorkspaceDescriptor) {
  // Read-only takes precedence even if a Host supplies both isolation flags.
  if (workspace.readOnly) return "readOnly";
  const sandboxed = workspace.sandbox === "worktree_writes";
  if (workspace.isolatedDirectory) return sandboxed ? "sandboxedDirectory" : "isolatedDirectory";
  if (sandboxed) return "sandboxedWorktree";
  if (workspace.superWorkspace) return "superWorkspace";
  return workspace.workspaceKind === "worktree" ? "worktree" : "local";
}

function AgentIsolation({ workspace, guest }: { workspace: WorkspaceDescriptor; guest: boolean }) {
  const { t } = useTranslation();
  const level = isolationLevel(workspace);
  const tools = guest
    ? t("workspace.settings.guestTools")
    : level === "readOnly"
      ? t("workspace.settings.readOnlyTools")
      : level === "sandboxedWorktree" || level === "sandboxedDirectory"
        ? t("workspace.settings.sandboxTools")
        : null;
  return (
    <SettingsSection
      title={t("workspace.settings.isolation")}
      trailing={
        <StatusBadge
          label={
            level === "worktree"
              ? t("workspace.settings.worktree")
              : t(`newWorkspace.isolation.${level}`)
          }
        />
      }
    >
      <SettingsCard>
        <SettingsRow
          label={t("workspace.settings.writes")}
          hint={t(`workspace.settings.policy.${level === "superWorkspace" ? "local" : level}`)}
        />
        {tools ? <SettingsRow label={t("workspace.settings.tools")} hint={tools} /> : null}
        <SettingsRow
          label={t("workspace.settings.terminal")}
          hint={t("workspace.settings.terminalHint")}
        />
      </SettingsCard>
    </SettingsSection>
  );
}

export function WorkspaceSettingsScreen({
  serverId,
  workspaceId,
  botFocusRequestId,
  interactive,
  onOpenChat,
}: {
  serverId: string;
  workspaceId: string;
  botFocusRequestId?: number;
  interactive: boolean;
  onOpenChat: () => void;
}) {
  const { t } = useTranslation();
  const workspace = useWorkspace(serverId, workspaceId);
  const host = useHosts().find((candidate) => candidate.serverId === serverId);
  const status = useHostRuntimeConnectionStatus(serverId);
  const {
    settings: { experimentalFeatures },
  } = useAppSettings();
  const supportsBot = useHostFeature(serverId, "workspaceBots");
  const scroll = useRef<ScrollView>(null);
  const [botTop, setBotTop] = useState<number | null>(null);
  const lastRequest = useRef<number | undefined>(undefined);

  // Wait for the inline editor to mount. Subsequent layout changes must not
  // pull the user back to the heading while they edit fields further down.
  useLayoutEffect(() => {
    if (!interactive || lastRequest.current === botFocusRequestId) return;
    const y = botFocusRequestId ? botTop : 0;
    if (y === null || !scroll.current) return;
    scroll.current.scrollTo({ y, animated: false });
    lastRequest.current = botFocusRequestId;
  }, [interactive, botFocusRequestId, botTop]);

  if (!workspace || !host)
    return <Text style={styles.meta}>{t("workspace.route.recovery.unavailableTitle")}</Text>;
  const guest = isSharedResourceHost(host);
  const WorkspaceSharing = guest ? IncomingSharing : OutgoingSharing;
  const cwd = workspace.workspaceDirectory;
  const managesHost = !guest || getSharedHostScope(host) === "node";
  const showBot = experimentalFeatures && supportsBot && cwd && managesHost;
  const offline = status === "offline" || status === "error";
  return (
    <ScrollView
      ref={scroll}
      style={styles.page}
      testID="workspace-settings"
      contentContainerStyle={styles.content}
    >
      <View style={styles.identity}>
        <Text accessibilityRole="header" style={styles.name}>
          {workspace.name}
        </Text>
        <Text style={styles.meta}>
          {host.label} · {workspace.projectDisplayName}
        </Text>
        {cwd ? (
          <Text selectable style={styles.meta}>
            {cwd}
          </Text>
        ) : null}
      </View>
      <AgentIsolation workspace={workspace} guest={guest} />
      {workspace.superWorkspace ? (
        <SuperWorkspaceProjectsSection
          serverId={serverId}
          workspaceId={workspaceId}
          members={workspace.superWorkspace.members}
          online={status === "online"}
          canManage={managesHost}
        />
      ) : null}
      {status === "online" ? (
        <WorkspaceSharing workspace={workspace} host={host} interactive={interactive} />
      ) : (
        <SettingsSection title={t("workspace.settings.sharing")}>
          <Text style={styles.meta}>
            {t(offline ? "sharing.hostUnavailable" : "workspace.route.connecting")}
          </Text>
        </SettingsSection>
      )}
      {showBot && status === "online" ? (
        <Suspense fallback={<BotLoadingSpinner />}>
          <WorkspaceBotSettings
            serverId={serverId}
            workspaceId={workspaceId}
            cwd={cwd}
            interactive={interactive}
            onLayout={({ nativeEvent: { layout } }) => {
              // Retained tabs report a zero-sized layout while hidden.
              setBotTop(layout.height > 0 && layout.width > 0 ? layout.y : null);
            }}
            onConfigured={onOpenChat}
            onRemoved={() => scroll.current?.scrollTo({ y: botTop ?? 0, animated: false })}
          />
        </Suspense>
      ) : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create((theme) => ({
  page: { flex: 1, backgroundColor: theme.colors.surface0 },
  content: {
    padding: theme.spacing[4],
    paddingVertical: theme.spacing[6],
    width: "100%",
    maxWidth: 720,
    alignSelf: "center",
  },
  identity: { gap: theme.spacing[1], marginBottom: theme.spacing[6] },
  name: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize["2xl"],
    fontWeight: theme.fontWeight.semibold,
  },
  meta: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
}));
