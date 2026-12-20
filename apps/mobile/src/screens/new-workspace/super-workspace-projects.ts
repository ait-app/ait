import { SUPER_WORKSPACE_MAX_PROJECTS } from "@ait/protocol/super-workspace";
import { useCallback, useMemo, useState } from "react";
import type { ComboboxOption } from "@/components/ui/combobox";
import {
  getHostProjectId,
  getWorktreeSupportForHostProject,
  type HostProjectListItem,
} from "@/projects/host-projects";
import { isSuperWorkspaceProject } from "@/projects/workspace-structure";
import type { WorktreeSupport } from "./isolation";
import { computeProjectOptionData } from "./project-picker";

/** The selected host's Git projects. The live status decides for the one project it was read for. */
export function superWorkspaceCandidates(input: {
  projects: readonly HostProjectListItem[];
  serverId: string;
  selectedProject: HostProjectListItem | null;
  selectedWorktreeSupport: WorktreeSupport;
}): HostProjectListItem[] {
  const { serverId } = input;
  const selectedId = input.selectedProject
    ? getHostProjectId(input.selectedProject, serverId)
    : null;
  return input.projects.filter((project) => {
    const projectId = getHostProjectId(project, serverId);
    if (!projectId || isSuperWorkspaceProject(project)) return false;
    const support =
      projectId === selectedId
        ? input.selectedWorktreeSupport
        : getWorktreeSupportForHostProject({ project, serverId });
    return support === "supported";
  });
}

/**
 * The members in the order they were picked. Until the user picks, and when none of the picks
 * exist on this host, the selected project stands in if it can be a member.
 */
export function resolveSuperWorkspaceMembers(input: {
  candidates: readonly HostProjectListItem[];
  serverId: string;
  selectedProject: HostProjectListItem | null;
  pickedViewKeys: readonly string[] | null;
}): HostProjectListItem[] {
  const { candidates, serverId, selectedProject, pickedViewKeys } = input;
  if (pickedViewKeys) {
    const picked = pickedViewKeys.flatMap(
      (viewKey) => candidates.find((project) => project.viewKey === viewKey) ?? [],
    );
    if (picked.length > 0 || pickedViewKeys.length === 0) return picked;
  }
  const selectedId = selectedProject ? getHostProjectId(selectedProject, serverId) : null;
  if (!selectedId) return [];
  return candidates
    .filter((project) => getHostProjectId(project, serverId) === selectedId)
    .slice(0, 1);
}

/** Adds or removes one project. A full workspace keeps its members. */
export function toggleSuperWorkspaceMember(
  members: readonly HostProjectListItem[],
  project: HostProjectListItem,
): readonly HostProjectListItem[] {
  if (members.some((member) => member.viewKey === project.viewKey)) {
    return members.filter((member) => member.viewKey !== project.viewKey);
  }
  return members.length < SUPER_WORKSPACE_MAX_PROJECTS ? [...members, project] : members;
}

export interface SuperWorkspaceProjects {
  members: readonly HostProjectListItem[];
  options: ComboboxOption[];
  isSelected: (optionId: string) => boolean;
  /** True when the workspace is full, so only members can still be pressed. */
  isFull: boolean;
  /** Toggles one project and returns the members that result. */
  toggle: (optionId: string) => readonly HostProjectListItem[];
}

export function useSuperWorkspaceProjects(input: {
  projects: readonly HostProjectListItem[];
  serverId: string;
  selectedProject: HostProjectListItem | null;
  selectedWorktreeSupport: WorktreeSupport;
}): SuperWorkspaceProjects {
  const { projects, serverId, selectedProject, selectedWorktreeSupport } = input;
  const [pickedViewKeys, setPickedViewKeys] = useState<readonly string[] | null>(null);
  const candidates = useMemo(
    () =>
      superWorkspaceCandidates({ projects, serverId, selectedProject, selectedWorktreeSupport }),
    [projects, selectedProject, selectedWorktreeSupport, serverId],
  );
  const members = useMemo(
    () => resolveSuperWorkspaceMembers({ candidates, serverId, selectedProject, pickedViewKeys }),
    [candidates, pickedViewKeys, selectedProject, serverId],
  );
  const { options, projectByOptionId } = useMemo(
    () => computeProjectOptionData(candidates),
    [candidates],
  );
  const isSelected = useCallback(
    (optionId: string) => {
      const viewKey = projectByOptionId.get(optionId)?.viewKey;
      return members.some((member) => member.viewKey === viewKey);
    },
    [members, projectByOptionId],
  );
  const toggle = useCallback(
    (optionId: string) => {
      const project = projectByOptionId.get(optionId);
      if (!project) return members;
      const next = toggleSuperWorkspaceMember(members, project);
      setPickedViewKeys(next.map((member) => member.viewKey));
      return next;
    },
    [members, projectByOptionId],
  );
  return useMemo(
    () => ({
      members,
      options,
      isSelected,
      isFull: members.length >= SUPER_WORKSPACE_MAX_PROJECTS,
      toggle,
    }),
    [isSelected, members, options, toggle],
  );
}
