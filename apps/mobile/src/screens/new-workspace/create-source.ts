import type { CreateWorkspaceRequestOptions } from "@ait/client/internal/daemon-client";
import type { WorkspaceIsolation } from "@/create-agent-preferences/preferences";
import type { PickerCheckoutRequest } from "../new-workspace-picker-item";
import { createsWorktree } from "./isolation";

type WorkspaceCreateSource = CreateWorkspaceRequestOptions["source"];

/** What the host creates the workspace from. Ids are those of the selected host's projects. */
export function buildWorkspaceCreateSource(input: {
  isolation: WorkspaceIsolation;
  projectId: string;
  sourceDirectory: string;
  checkoutRequest: PickerCheckoutRequest | undefined;
  superWorkspaceProjectIds: string[];
}): WorkspaceCreateSource {
  const { isolation, projectId, sourceDirectory } = input;
  // Only reachable when the host advertises `workspaceSuper`; older daemons reject the kind.
  if (isolation === "super-workspace") {
    return { kind: "super_workspace", projectIds: input.superWorkspaceProjectIds };
  }
  if (createsWorktree(isolation)) {
    return {
      kind: "worktree",
      cwd: sourceDirectory,
      projectId,
      ...input.checkoutRequest,
      ...(isolation === "sandboxed-worktree" ? { sandbox: "worktree_writes" } : {}),
    };
  }
  return {
    kind: "directory",
    path: sourceDirectory,
    projectId,
    // Only reachable when the host advertises `workspaceReadOnly`; older daemons ignore
    // the field and would create an unconfined local workspace.
    ...(isolation === "readonly" ? { sandbox: "read_only" } : {}),
  };
}

/** Names the new directory and branch of every source that creates one. */
export function withWorktreeSlug(
  source: WorkspaceCreateSource,
  worktreeSlug: string,
): WorkspaceCreateSource {
  return source.kind === "directory" ? source : { ...source, worktreeSlug };
}
