import { useMutation, useMutationState } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import type { SuperWorkspace } from "@ait/protocol/super-workspace";
import type { ComboboxOption } from "@/components/ui/combobox";
import { useToast } from "@/contexts/toast-context";
import {
  getHostProjectId,
  getHostProjectSourceDirectory,
  type HostProjectListItem,
} from "@/projects/host-projects";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { superWorkspaceCandidates } from "@/screens/new-workspace/super-workspace-projects";
import { normalizeWorkspaceDescriptor } from "@/stores/session-store";
import { toErrorMessage } from "@/utils/error-messages";

export interface SuperWorkspaceMemberEdit {
  kind: "add" | "remove";
  projectId: string;
}

/** The host's Git projects that can still join, as picker options keyed by project ID. */
export function superWorkspaceMemberOptions(input: {
  projects: readonly HostProjectListItem[];
  serverId: string;
  members: Readonly<SuperWorkspace["members"]>;
}): ComboboxOption[] {
  const { projects, serverId } = input;
  const memberIds = new Set(input.members.map((member) => member.projectId));
  return superWorkspaceCandidates({
    projects,
    serverId,
    selectedProject: null,
    selectedWorktreeSupport: "unknown",
  }).flatMap((project) => {
    const id = getHostProjectId(project, serverId);
    if (!id || memberIds.has(id)) return [];
    const description = getHostProjectSourceDirectory(project, serverId) ?? undefined;
    return [{ id, label: project.projectName, description }];
  });
}

/**
 * Adds and removes the members of one super workspace. `pending` is the edit in flight, also when
 * it was started before the settings page was last mounted.
 */
export function useSuperWorkspaceMemberEdits(serverId: string, workspaceId: string) {
  const { t } = useTranslation();
  const toast = useToast();
  const mutationKey = ["super-workspace-members", serverId, workspaceId];
  const [pending = null] = useMutationState({
    filters: { mutationKey, status: "pending" },
    select: (mutation) => mutation.state.variables as SuperWorkspaceMemberEdit,
  });
  const { mutate } = useMutation({
    mutationKey,
    retry: false,
    // The host may be reachable without the internet.
    networkMode: "always",
    mutationFn: async ({ kind, projectId }: SuperWorkspaceMemberEdit) => {
      const client = getHostRuntimeStore().getClient(serverId);
      if (!client) throw new Error(t("sidebar.workspace.toasts.hostDisconnected"));
      const input = { workspaceId, projectId };
      const payload = await (kind === "add"
        ? client.addSuperWorkspaceMember(input)
        : client.removeSuperWorkspaceMember(input));
      if (payload.error || !payload.workspace) {
        throw new Error(payload.error ?? t("workspace.settings.projects.failed"));
      }
      getHostRuntimeStore().acceptWorkspaceSnapshots(serverId, [
        normalizeWorkspaceDescriptor(payload.workspace),
      ]);
    },
    onError: (error) => toast.error(toErrorMessage(error)),
  });
  return { pending, edit: mutate };
}
