import { useState } from "react";
import { useTranslation } from "react-i18next";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { RefreshCw } from "lucide-react-native";
import type { ShareResourceKind, ShareSetting } from "@ait/protocol/messages";
import { SettingsCard, SettingsRow, SettingsSection } from "@/components/settings";
import {
  ShareManagerSheet,
  type ShareResourceTarget,
} from "@/components/sharing/share-manager-sheet";
import { Button } from "@/components/ui/button";
import { StatusBadge } from "@/components/ui/status-badge";
import { useIsCompactFormFactor } from "@/constants/layout";
import { useHostShares } from "@/sharing/share-lists";
import { useGuestShare } from "@/sharing/use-viewer-share";
import type { WorkspaceDescriptor } from "@/stores/session-store";
import type { HostProfile } from "@/types/host-connection";

interface WorkspaceSharingProps {
  host: HostProfile;
  workspace: WorkspaceDescriptor;
  interactive: boolean;
}

function coversWorkspace(
  share: Pick<ShareSetting, "resourceKind" | "resourceKey">,
  workspace: WorkspaceDescriptor,
): boolean {
  switch (share.resourceKind) {
    case "workspace":
      return share.resourceKey === workspace.id;
    case "project":
      return share.resourceKey === workspace.projectId;
    case "node":
      return true;
    case "agent":
      return false;
  }
}

function AccessDetails({ owner, scopes }: { owner: boolean; scopes: ShareResourceKind[] }) {
  const { t } = useTranslation();
  return (
    <SettingsSection title={t("workspace.settings.permissions")} flush>
      <SettingsCard>
        {owner ? (
          <SettingsRow
            label={t("workspace.settings.owner")}
            hint={t("workspace.settings.ownerHint")}
          />
        ) : (
          <SettingsRow label={t("workspace.settings.guest")} />
        )}
        {scopes.includes("workspace") || scopes.includes("project") ? (
          <SettingsRow
            label={t("workspace.settings.scopedGuest")}
            hint={t("workspace.settings.scopedGuestHint")}
          />
        ) : null}
        {scopes.includes("project") ? (
          <SettingsRow
            label={t("workspace.settings.projectGuest")}
            hint={t("workspace.settings.projectGuestHint")}
          />
        ) : null}
        {scopes.includes("node") ? (
          <SettingsRow
            label={t("workspace.settings.nodeGuest")}
            hint={t("workspace.settings.nodeGuestHint")}
          />
        ) : null}
      </SettingsCard>
    </SettingsSection>
  );
}

export function IncomingSharing({ host, workspace }: WorkspaceSharingProps) {
  const { t } = useTranslation();
  const guest = useGuestShare(host.serverId);
  const grant = guest && coversWorkspace(guest, workspace) ? guest : undefined;
  return (
    <>
      <SettingsSection title={t("workspace.settings.sharing")}>
        <SettingsCard>
          {grant ? (
            <SettingsRow
              label={grant.groupName ?? grant.groupId ?? t("workspace.settings.direct")}
              hint={t(`sharing.scope.${grant.resourceKind}`)}
            >
              <StatusBadge
                label={
                  grant.permission === "operate"
                    ? t("workspace.settings.operate")
                    : t(`sharing.permission.${grant.permission}`)
                }
              />
            </SettingsRow>
          ) : (
            <SettingsRow label={t("sharing.loadError")} />
          )}
        </SettingsCard>
      </SettingsSection>
      {grant?.permission === "operate" ? (
        <AccessDetails owner={false} scopes={[grant.resourceKind]} />
      ) : null}
    </>
  );
}

function ShareRow({ setting, groupName }: { setting: ShareSetting; groupName: string | null }) {
  const { t } = useTranslation();
  const accepted = setting.state === "accepted";
  const rejected = setting.state === "rejected";
  const details = [t(`sharing.scope.${setting.resourceKind}`)];
  if (setting.audience === "members") {
    details.push(t("workspace.settings.members", { total: setting.recipients.length }));
    if (setting.missingRecipients.length) {
      details.push(t("workspace.settings.missing", { total: setting.missingRecipients.length }));
    }
  }
  if (accepted) {
    details.push(
      setting.permission === "operate"
        ? t("workspace.settings.operate")
        : t(
            `sharing.permission.${typeof setting.permission === "string" ? setting.permission : "custom"}`,
          ),
    );
  }
  return (
    <SettingsRow
      label={groupName ?? t("workspace.settings.direct")}
      hint={details.join(" · ")}
      error={rejected && setting.code ? setting.code : null}
    >
      <StatusBadge
        variant={accepted ? "success" : rejected ? "error" : "warning"}
        label={
          accepted
            ? t("sharing.status.shared")
            : rejected
              ? t("workspace.settings.rejected")
              : t("sharing.status.waiting")
        }
      />
    </SettingsRow>
  );
}

export function OutgoingSharing({ host, workspace, interactive }: WorkspaceSharingProps) {
  const { t } = useTranslation();
  const compact = useIsCompactFormFactor();
  const query = useHostShares(host.serverId, interactive);
  const [target, setTarget] = useState<ShareResourceTarget | null>(null);
  const shares = query.isSuccess
    ? (query.data?.filter(({ setting }) => coversWorkspace(setting, workspace)) ?? [])
    : [];
  const openManager = () =>
    setTarget({
      serverId: host.serverId,
      resourceKind: "workspace",
      resourceKey: workspace.id,
      displayName: workspace.name,
      projectName: workspace.projectDisplayName,
    });
  return (
    <>
      <SettingsSection
        title={t("workspace.settings.sharing")}
        trailing={
          <View style={styles.actions}>
            <Button
              variant="ghost"
              size="sm"
              leftIcon={RefreshCw}
              style={styles.refresh}
              accessibilityLabel={t("sharing.refresh")}
              disabled={query.isFetching}
              loading={query.isFetching}
              onPress={() => void query.refetch()}
            />
            {query.isSuccess && query.data !== null ? (
              <Button
                variant="outline"
                size="sm"
                onPress={openManager}
                accessibilityLabel={t("workspace.settings.manage")}
              >
                {t(compact ? "sharing.action" : "workspace.settings.manage")}
              </Button>
            ) : null}
          </View>
        }
      >
        <SettingsCard>
          {query.isPending ? (
            <SettingsRow label={t("sharing.loading")} />
          ) : query.isError ? (
            <SettingsRow label={t("sharing.loadError")} />
          ) : query.data === null ? (
            <SettingsRow label={t("sharing.unsupported")} />
          ) : shares.length ? (
            shares.map((share) => <ShareRow key={share.setting.settingId} {...share} />)
          ) : (
            <SettingsRow
              label={t(query.isFetching ? "sharing.loading" : "workspace.settings.private")}
            />
          )}
        </SettingsCard>
      </SettingsSection>
      <AccessDetails
        owner
        scopes={shares
          .filter(({ setting }) => setting.state === "accepted" && setting.permission === "operate")
          .map(({ setting }) => setting.resourceKind)}
      />
      <ShareManagerSheet
        visible={target !== null}
        target={target}
        onClose={() => setTarget(null)}
      />
    </>
  );
}

const styles = StyleSheet.create((theme) => ({
  actions: { flexDirection: "row", alignItems: "center", gap: theme.spacing[2] },
  refresh: { width: 36, paddingHorizontal: 0 },
}));
