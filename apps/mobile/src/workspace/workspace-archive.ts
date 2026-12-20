import type { ArchiveWarning } from "@ait/protocol/messages";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import {
  clearWorkspaceArchivePending,
  markWorkspaceArchivePending,
} from "@/contexts/session-workspace-upserts";
import { useSessionStore, type WorkspaceDescriptor } from "@/stores/session-store";
import { resolveWorkspaceMapKeyByIdentity } from "@/utils/workspace-identity";

export interface WorkspaceArchiveTarget {
  serverId: string;
  workspaceId: string;
}

interface WorkspaceArchiveClient {
  archiveWorkspace: (
    workspaceId: string,
    requestId?: string,
    options?: { confirmedWarnings?: ArchiveWarning[] },
  ) => Promise<{ error: string | null; warnings?: ArchiveWarning[] }>;
}

interface OptimisticWorkspaceArchiveSnapshot {
  workspace: WorkspaceDescriptor | null;
}

function hideWorkspaceOptimistically(
  workspace: WorkspaceArchiveTarget,
): OptimisticWorkspaceArchiveSnapshot {
  const workspaces = useSessionStore.getState().sessions[workspace.serverId]?.workspaces;
  const workspaceKey = resolveWorkspaceMapKeyByIdentity({
    workspaces,
    workspaceId: workspace.workspaceId,
  });
  const snapshot = workspaceKey ? (workspaces?.get(workspaceKey) ?? null) : null;
  markWorkspaceArchivePending({
    serverId: workspace.serverId,
    workspaceId: workspace.workspaceId,
  });
  getHostRuntimeStore().removeWorkspaceSnapshot(workspace.serverId, workspace.workspaceId);
  return { workspace: snapshot };
}

function restoreOptimisticallyHiddenWorkspace(input: {
  serverId: string;
  workspaceId: string;
  snapshot: OptimisticWorkspaceArchiveSnapshot;
}): void {
  clearWorkspaceArchivePending({
    serverId: input.serverId,
    workspaceId: input.workspaceId,
  });
  if (input.snapshot.workspace) {
    getHostRuntimeStore().acceptWorkspaceSnapshots(input.serverId, [input.snapshot.workspace]);
  }
}

/** Returns the daemon's current risks after restoring a refused Workspace. */
export async function archiveWorkspaceOptimistically(input: {
  client: WorkspaceArchiveClient;
  workspace: WorkspaceArchiveTarget;
  confirmedWarnings?: ArchiveWarning[];
}): Promise<ArchiveWarning[] | undefined> {
  const snapshot = hideWorkspaceOptimistically(input.workspace);
  let archived = false;
  try {
    const result = await input.client.archiveWorkspace(
      input.workspace.workspaceId,
      undefined,
      input.confirmedWarnings ? { confirmedWarnings: input.confirmedWarnings } : undefined,
    );
    if (result.warnings?.length) return result.warnings;
    if (result.error) throw new Error(result.error);
    archived = true;
    return undefined;
  } finally {
    if (!archived) restoreOptimisticallyHiddenWorkspace({ ...input.workspace, snapshot });
  }
}
