import { SUPER_WORKSPACE_MAX_PROJECTS, type SuperWorkspace } from "@ait/protocol/super-workspace";
import { Plus, Trash2 } from "lucide-react-native";
import { useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { View } from "react-native";
import { SettingsCard, SettingsRow, SettingsSection } from "@/components/settings";
import { Button } from "@/components/ui/button";
import { Combobox } from "@/components/ui/combobox";
import { getHostProjectId, useHostProjects } from "@/projects/host-projects";
import { useHostFeature } from "@/runtime/host-features";
import { confirmDialog } from "@/utils/confirm-dialog";
import {
  superWorkspaceMemberOptions,
  useSuperWorkspaceMemberEdits,
} from "./super-workspace-members";

type Member = SuperWorkspace["members"][number];

interface SuperWorkspaceProjectsSectionProps {
  serverId: string;
  workspaceId: string;
  members: readonly Member[];
  online: boolean;
  /** The owner and whole-Host guests: a member is a checkout of another project. */
  canManage: boolean;
}

/** The projects a super workspace spans, each with its own worktree in the workspace directory. */
export function SuperWorkspaceProjectsSection({
  serverId,
  workspaceId,
  members,
  online,
  canManage,
}: SuperWorkspaceProjectsSectionProps) {
  const { t } = useTranslation();
  const supportsEditing = useHostFeature(serverId, "workspaceSuperMembers");
  const serverIds = useMemo(() => [serverId], [serverId]);
  const projects = useHostProjects(serverIds);
  const { pending, edit } = useSuperWorkspaceMemberEdits(serverId, workspaceId);
  const canEdit = online && canManage && supportsEditing;
  const isFull = members.length >= SUPER_WORKSPACE_MAX_PROJECTS;

  const projectName = (member: Member) =>
    projects.find((project) => getHostProjectId(project, serverId) === member.projectId)
      ?.projectName ?? member.name;

  const removeMember = async (member: Member) => {
    const confirmed = await confirmDialog({
      title: t("workspace.settings.projects.removeTitle", { project: projectName(member) }),
      message: t("workspace.settings.projects.removeMessage", {
        directory: member.name,
        branch: member.branch,
      }),
      confirmLabel: t("sidebar.project.confirmations.removeConfirm"),
      cancelLabel: t("common.actions.cancel"),
      destructive: true,
    });
    if (confirmed) edit({ kind: "remove", projectId: member.projectId });
  };

  return (
    <SettingsSection
      title={t("workspace.settings.projects.title")}
      testID="super-workspace-projects"
      trailing={
        canEdit ? (
          <AddProject
            options={superWorkspaceMemberOptions({ projects, serverId, members })}
            disabled={isFull || pending !== null}
            loading={pending?.kind === "add"}
            onAdd={(projectId) => edit({ kind: "add", projectId })}
          />
        ) : null
      }
    >
      <SettingsCard>
        {members.map((member) => (
          <SettingsRow
            key={member.projectId}
            label={projectName(member)}
            hint={`${member.name} · ${member.branch}`}
            testID={`super-workspace-project-${member.projectId}`}
          >
            {canEdit ? (
              <Button
                variant="ghost"
                size="sm"
                leftIcon={Trash2}
                loading={pending?.kind === "remove" && pending.projectId === member.projectId}
                disabled={pending !== null || members.length === 1}
                onPress={() => void removeMember(member)}
                accessibilityLabel={t("workspace.settings.projects.remove", {
                  project: projectName(member),
                })}
              />
            ) : null}
          </SettingsRow>
        ))}
        {online && canManage && !supportsEditing ? (
          <SettingsRow key="update-host" label={t("workspace.settings.projects.updateHost")} />
        ) : null}
        {canEdit && isFull ? (
          <SettingsRow
            key="full"
            label={t("workspace.settings.projects.full", { limit: SUPER_WORKSPACE_MAX_PROJECTS })}
          />
        ) : null}
      </SettingsCard>
    </SettingsSection>
  );
}

function AddProject({
  options,
  disabled,
  loading,
  onAdd,
}: {
  options: ReturnType<typeof superWorkspaceMemberOptions>;
  disabled: boolean;
  loading: boolean;
  onAdd: (projectId: string) => void;
}) {
  const { t } = useTranslation();
  const anchorRef = useRef<View>(null);
  const [open, setOpen] = useState(false);
  const label = t("sidebar.actions.addProject");
  return (
    <View ref={anchorRef} collapsable={false}>
      <Button
        variant="outline"
        size="sm"
        leftIcon={Plus}
        disabled={disabled}
        loading={loading}
        onPress={() => setOpen(true)}
        testID="super-workspace-add-project"
      >
        {label}
      </Button>
      <Combobox
        options={options}
        value=""
        onSelect={onAdd}
        searchable
        searchPlaceholder={t("newWorkspace.projectPicker.searchPlaceholder")}
        emptyText={t("newWorkspace.projectPicker.empty")}
        title={label}
        open={open}
        onOpenChange={setOpen}
        anchorRef={anchorRef}
        desktopPlacement="bottom-start"
        desktopMinWidth={280}
      />
    </View>
  );
}
